// Pictures reach the GPU a tile at a time. The runtime copies an image's pixels on the main thread
// (≈2 ns a pixel, with spikes when it allocates), so a 12-megapixel photo written whole is a long frame. Textures
// are created empty, filled by TileCopy within a time budget per frame, and get their mip chain at
// the end. Live Photos stream through a ring of three such textures.
import * as THREE from "three/webgpu";
import type { Picture } from "./source.ts";

const TILE_PX = 1 << 19; // ≈1 ms of copying per tile

/** What a frame may write to the GPU (bytes): texture tiles, mip chains and data textures share it,
 *  so a stage arriving spreads its GPU work over frames instead of stacking it in one. The first
 *  item of a frame always fits; once something doesn't, the frame's loading work stops. */
let gpuLeft = Infinity, gpuUsed = 0, gpuBlocked = false;
export function gpuBudget(bytes: number) { gpuLeft = bytes; gpuUsed = 0; gpuBlocked = false; }
export function gpuRoom(bytes: number): boolean {
  const ok = gpuUsed === 0 || bytes <= gpuLeft;
  if (!ok) gpuBlocked = true;
  return ok;
}
export function gpuSpend(bytes: number) { gpuLeft -= bytes; gpuUsed += bytes; }
/** nothing more goes to the GPU this frame */
export function gpuFull() { return gpuBlocked || gpuLeft <= 0; }

/** perf markers (main.ts prints them with the frame they happened in) */
export const marks: string[] = [];
export let markOn = false;
export function markPerf(on: boolean) { markOn = on; }
const mark = (m: string) => { if (markOn) marks.push(m); };

/** Textures given back for reuse, by size: most photos in a library share their dimensions, and a
 *  12-megapixel texture is cheaper to refill than to allocate. */
const pool = new Map<string, THREE.Texture[]>();
const POOL_PER_SIZE = 1;
export function recycle(tex: THREE.Texture) {
  const img = tex.image as { width: number; height: number } | undefined;
  const key = img ? `${img.width}x${img.height}:${tex.generateMipmaps ? 1 : 0}` : "";
  const list = pool.get(key) ?? [];
  if (!key || list.length >= POOL_PER_SIZE || !(tex as any).isPooled) { tex.dispose(); return; }
  list.push(tex);
  pool.set(key, list);
}

/** A GPU texture of the given size with no pixels yet (sRGB, mirrored wrap). */
export function emptyTexture(renderer: THREE.WebGPURenderer, w: number, h: number, mipmaps: boolean): THREE.Texture {
  const reused = pool.get(`${w}x${h}:${mipmaps ? 1 : 0}`)?.pop();
  if (reused) { mark(`reuse ${w}x${h}`); return reused; }
  mark(`alloc ${w}x${h}${mipmaps ? "+mips" : ""}`);
  const tex = new THREE.Texture({ width: w, height: h } as unknown as HTMLImageElement);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.flipY = false;
  tex.generateMipmaps = mipmaps;
  tex.minFilter = mipmaps ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = THREE.MirroredRepeatWrapping;
  tex.anisotropy = mipmaps ? 4 : 1;
  tex.mipmapsAutoUpdate = false;
  tex.source.dataReady = false;
  tex.needsUpdate = true;
  renderer.initTexture(tex);
  (tex as any).isPooled = true;
  return tex;
}

/** Copies a picture into an existing texture of its size, a tile at a time. */
export class TileCopy {
  private next = 0;
  private tiles: [number, number, number, number][] = [];
  done = false;
  constructor(private renderer: THREE.WebGPURenderer, readonly texture: THREE.Texture, private pic: Picture) {
    const w = pic.width, h = pic.height;
    const rows = Math.max(16, Math.floor(TILE_PX / Math.max(1, w)));
    for (let y = 0; y < h; y += rows) this.tiles.push([0, y, w, Math.min(rows, h - y)]);
  }
  /** Copy tiles for up to `budgetMs`; true when the texture is complete. */
  step(budgetMs: number): boolean {
    if (this.done) return true;
    const backend = (this.renderer as any).backend;
    const gpu: GPUTexture = backend.get(this.texture).texture;
    const device: GPUDevice = backend.device;
    const t0 = performance.now();
    while (this.next < this.tiles.length) {
      const [x, y, w, h] = this.tiles[this.next];
      if (!gpuRoom(w * h * 4)) return false;
      this.next++;
      device.queue.copyExternalImageToTexture({ source: this.pic as any, origin: [x, y] }, { texture: gpu, origin: [x, y, 0] }, [w, h]);
      gpuSpend(w * h * 4);
      if (performance.now() - t0 > budgetMs) return false;
    }
    if (this.texture.generateMipmaps) {
      // the mip chain: a third more than the picture, written by the GPU in one go
      const bytes = (this.pic.width * this.pic.height * 4) / 3;
      if (!gpuRoom(bytes)) return false;
      backend.generateMipmaps(this.texture);
      gpuSpend(bytes);
      mark(`mips ${this.pic.width}x${this.pic.height}`);
    }
    this.done = true;
    return true;
  }
  get progress() { return this.tiles.length ? this.next / this.tiles.length : 1; }
}

/** A new mipmapped texture for a picture, filled a tile at a time. */
export class TiledUpload {
  readonly texture: THREE.Texture;
  readonly size: number;
  private copy: TileCopy;
  constructor(renderer: THREE.WebGPURenderer, pic: Picture) {
    this.size = Math.max(pic.width, pic.height);
    this.texture = emptyTexture(renderer, pic.width, pic.height, true);
    this.copy = new TileCopy(renderer, this.texture, pic);
  }
  step(budgetMs: number) { return this.copy.step(budgetMs); }
  get done() { return this.copy.done; }
  get progress() { return this.copy.progress; }
}

/**
 * A Live Photo's frames streamed through three textures: the frame showing, the next (to blend
 * toward at display rate), and one being written. The clock waits for a frame that isn't there yet
 * instead of skipping it.
 */
export class LiveStream {
  readonly textures: THREE.Texture[];
  private holds = [-1, -1, -1];
  private copying: { slot: number; frame: number; copy: TileCopy } | null = null;
  pos = 0;
  constructor(private renderer: THREE.WebGPURenderer, readonly frames: Picture[], readonly fps: number) {
    const w = frames[0].width, h = frames[0].height;
    this.textures = [0, 1, 2].map(() => emptyTexture(renderer, w, h, false));
  }
  get length() { return this.frames.length; }
  private slotOf(f: number) { return this.holds.indexOf(f); }
  /** Upload what is needed next within `budgetMs`; advance by `dt` s if the frames are there.
   *  Returns [texture now, texture next, blend] once the first two frames are in. */
  step(dt: number, budgetMs: number): [THREE.Texture, THREE.Texture, number] | null {
    const n = this.frames.length;
    const f0 = Math.min(n - 1, Math.floor(this.pos));
    const want = [f0, Math.min(n - 1, f0 + 1), Math.min(n - 1, f0 + 2)];
    const t0 = performance.now();
    for (let guard = 0; guard < 3 && performance.now() - t0 < budgetMs; guard++) {
      if (!this.copying) {
        const missing = want.find((f) => this.slotOf(f) < 0);
        if (missing === undefined) break;
        let slot = this.holds.findIndex((f) => !want.includes(f));
        if (slot < 0) break;
        this.holds[slot] = -1;
        this.copying = { slot, frame: missing, copy: new TileCopy(this.renderer, this.textures[slot], this.frames[missing]) };
      }
      const c = this.copying;
      if (c.copy.step(budgetMs - (performance.now() - t0))) { this.holds[c.slot] = c.frame; this.copying = null; }
      else break;
    }
    const a = this.slotOf(f0), b = this.slotOf(want[1]);
    if (a < 0 || b < 0) return null;
    this.pos = Math.min(n - 1, this.pos + dt * this.fps);
    return [this.textures[a], this.textures[b], this.pos - Math.floor(this.pos)];
  }
  get ended() { return this.pos >= this.frames.length - 1; }
  dispose() {
    for (const t of this.textures) t.dispose();
    for (const f of this.frames) (f as any).close?.();
  }
}
