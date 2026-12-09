// Thumbnails on the GPU: one 4000 px texture of 25 x 25 square slots, filled from `atlas` batches
// (one batch in flight, copied cell by cell into free slots), least-recently-used slots recycled.
import * as THREE from "three/webgpu";
import type { Model } from "./data.ts";

export const CELL = 160;
export const SLOTS_X = 25;
export const SIZE = CELL * SLOTS_X;
const BATCH = 30;

export class Thumbs {
  rt: THREE.RenderTarget;
  get texture() { return this.rt.texture; }
  /** item -> slot */
  private slotOf = new Map<number, number>();
  private itemIn: Int32Array;
  private used: Float64Array;
  private wanted = new Map<number, number>();
  private busy = false;
  private frame = 0;
  private free: number[] = [];
  onLoad: () => void = () => {};
  loaded = 0;

  constructor(private renderer: THREE.WebGPURenderer, private m: Model) {
    this.rt = new THREE.RenderTarget(SIZE, SIZE, { depthBuffer: false, generateMipmaps: false });
    this.rt.texture.colorSpace = THREE.SRGBColorSpace;
    this.rt.texture.minFilter = THREE.LinearFilter;
    this.rt.texture.magFilter = THREE.LinearFilter;
    const n = SLOTS_X * SLOTS_X;
    this.itemIn = new Int32Array(n).fill(-1);
    this.used = new Float64Array(n);
    for (let i = n - 1; i >= 0; i--) this.free.push(i);
    // allocate the GPU texture now (a clear to the night colour)
    const r = renderer;
    const prev = r.getRenderTarget();
    r.setRenderTarget(this.rt);
    r.setClearColor(0x10141c, 1);
    r.clear();
    r.setRenderTarget(prev);
    r.setClearColor(0x05070d, 1);
  }

  /** uv rect of an item's slot, or null while it loads (asks for it) */
  uv(item: number, priority = 0): [number, number, number, number] | null {
    const s = this.slotOf.get(item);
    if (s !== undefined) {
      this.used[s] = this.frame;
      const x = s % SLOTS_X, y = Math.floor(s / SLOTS_X);
      // [u0, v at the card's bottom, u1, v at its top]: render targets are sampled top-down
      return [x / SLOTS_X, (y + 1) / SLOTS_X, (x + 1) / SLOTS_X, y / SLOTS_X];
    }
    if (this.failed.has(item)) return null;
    const p = this.wanted.get(item);
    if (p === undefined || priority > p) this.wanted.set(item, priority + this.frame * 1e-6);
    return null;
  }
  has(item: number) { return this.slotOf.has(item); }

  /** once per frame: start the next batch */
  pump() {
    this.frame++;
    if (this.busy || !this.wanted.size) return;
    const list = [...this.wanted.entries()].sort((a, b) => b[1] - a[1]).slice(0, BATCH).map((e) => e[0]);
    for (const k of list) this.wanted.delete(k);
    // drop stale wishes (asked for long ago and not since)
    if (this.wanted.size > 400) this.wanted.clear();
    this.busy = true;
    const libIdx = Uint32Array.from(list.map((k) => this.m.lib[k]));
    const cols = 6;
    this.m.src.atlas(libIdx, CELL, cols).then(({ image, missing }) => {
      try { this.place(list, cols, image, missing); } catch (e) { console.error(`[meridian] thumbnails: ${(e as Error)?.stack ?? e}`); }
      this.busy = false;
      this.onLoad();
    }, (e) => {
      console.error(`[meridian] thumbnails: ${e}`);
      this.busy = false;
    });
  }

  /** items the library has no picture for (they keep the placeholder; not asked for again) */
  private failed = new Set<number>();

  private place(list: number[], cols: number, image: { width: number; height: number; close?(): void }, missing: ReadonlySet<number>) {
    (globalThis as any).__mark?.(`thumbs${list.length}`);
    {
      const tex = new THREE.Texture(image as any);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.generateMipmaps = false;
      tex.minFilter = THREE.LinearFilter;
      tex.flipY = false;
      tex.needsUpdate = true;
      const box = new THREE.Box2();
      const dst = new THREE.Vector2();
      list.forEach((item, k) => {
        if (missing.has(k)) { this.failed.add(item); return; }
        if (this.slotOf.has(item)) return;
        const s = this.take();
        if (s < 0) return;
        const sx = (k % cols) * CELL, sy = Math.floor(k / cols) * CELL;
        box.min.set(sx, sy); box.max.set(sx + CELL, sy + CELL);
        dst.set((s % SLOTS_X) * CELL, Math.floor(s / SLOTS_X) * CELL);
        this.renderer.copyTextureToTexture(tex, this.rt.texture, box, dst);
        this.slotOf.set(item, s);
        this.itemIn[s] = item;
        this.used[s] = this.frame;
        this.loaded++;
      });
      tex.dispose();
      (image as any).close?.();
    }
  }

  private take(): number {
    if (this.free.length) return this.free.pop()!;
    // least recently used, not used this frame or the last
    let best = -1, bestT = Infinity;
    for (let s = 0; s < this.used.length; s++) if (this.used[s] < bestT && this.used[s] < this.frame - 1) { bestT = this.used[s]; best = s; }
    if (best < 0) return -1;
    const old = this.itemIn[best];
    if (old >= 0) this.slotOf.delete(old);
    return best;
  }

  get pending() { return this.busy || this.wanted.size > 0; }
}
