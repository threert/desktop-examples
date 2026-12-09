// Texture pools and the pictures that stream into them.
//
// Each tier is one GPU texture of square cells (a render target's texture, so it has every mip
// level and can be written by copy). Pictures arrive as atlases (one OSImage of many cells) and are
// copied cell by cell with `queue.copyExternalImageToTexture`, a few per frame within a time budget;
// a pool's mips are rebuilt once per frame after it changed. L1/L2 slots are recycled least-recently
// wanted first. The wanted set comes from a pass over the stars that measures each one's size on
// screen (every few frames while the view moves).
import * as THREE from "three/webgpu";
import type { Provider } from "./source.ts";
import { NEAR, Stars, TIER } from "./stars.ts";
import { mark } from "./coop.ts";

type Img = ImageBitmap;

export class Pool {
  readonly rt: THREE.RenderTarget;
  readonly cols: number;
  readonly rows: number;
  readonly slots: number;
  dirty = false;
  /** `mips`: keep a mip chain (rebuilt by `finish`); without, the shader filters minified cells itself */
  constructor(readonly renderer: THREE.WebGPURenderer, readonly cell: number, readonly width: number, readonly height: number, readonly name: string, readonly mips = true) {
    const minFilter = mips ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
    this.rt = new THREE.RenderTarget(width, height, { depthBuffer: false, generateMipmaps: mips, minFilter, magFilter: THREE.LinearFilter, colorSpace: THREE.SRGBColorSpace });
    const t = this.rt.texture;
    t.name = name;
    t.generateMipmaps = mips;
    t.minFilter = minFilter;
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 1;
    renderer.initRenderTarget(this.rt);
    this.cols = width / cell;
    this.rows = height / cell;
    this.slots = this.cols * this.rows;
  }
  get texture() { return this.rt.texture; }
  private gpu(): GPUTexture { return (this.renderer.backend as any).get(this.rt.texture).texture; }
  private queue(): GPUQueue { return (this.renderer.backend as any).device.queue; }
  /** copy a w×h region of `img` at (sx, sy) to slot (or pixel position dx, dy) */
  copy(img: Img, sx: number, sy: number, w: number, h: number, dx: number, dy: number) {
    this.queue().copyExternalImageToTexture({ source: img as any, origin: { x: sx, y: sy } }, { texture: this.gpu(), origin: { x: dx, y: dy } }, { width: w, height: h });
    this.dirty = true;
  }
  copySlot(img: Img, sx: number, sy: number, slot: number) {
    this.copy(img, sx, sy, this.cell, this.cell, (slot % this.cols) * this.cell, Math.floor(slot / this.cols) * this.cell);
  }
  /** read rows [y0, y0 + h) of mip `level` back from the GPU: RGBA8 bytes, `stride` bytes a row */
  async readMip(level: number, y0: number, h: number): Promise<{ data: Uint8Array; stride: number; width: number }> {
    const device: GPUDevice = (this.renderer.backend as any).device;
    const G = globalThis as any;
    const width = this.width >> level;
    const stride = Math.ceil((width * 4) / 256) * 256;
    const buf = device.createBuffer({ size: stride * h, usage: G.GPUBufferUsage.COPY_DST | G.GPUBufferUsage.MAP_READ });
    const enc = device.createCommandEncoder();
    enc.copyTextureToBuffer({ texture: this.gpu(), mipLevel: level, origin: { x: 0, y: y0 } }, { buffer: buf, bytesPerRow: stride }, { width, height: h });
    device.queue.submit([enc.finish()]);
    await buf.mapAsync(G.GPUMapMode.READ);
    const data = new Uint8Array(buf.getMappedRange()).slice();
    buf.unmap();
    buf.destroy();
    return { data, stride, width };
  }
  /** rebuild the mips when the pool changed */
  finish() {
    if (!this.dirty) return;
    this.dirty = false;
    if (this.mips) (this.renderer.backend as any).generateMipmaps(this.rt.texture);
  }
  dispose() { this.rt.dispose(); }
}

interface Job { img: Img; cells: { k: number; star: number; slot: number }[]; cols: number; cell: number; next: number; tier: 1 | 2; gen: number }

export class Streamer {
  readonly pools: [Pool | null, Pool, Pool];
  /** per tier: slot → star (-1 free) */
  private owner: Int32Array[];
  /** per tier: slot → when last wanted (frame pass number) */
  private wantedAt: Float64Array[];
  /** per tier: star → slot (-1) */
  private slotOf: Int32Array[] = [new Int32Array(0), new Int32Array(0), new Int32Array(0)];
  /** per tier: star → requested and not yet arrived */
  private pending: Uint8Array[] = [new Uint8Array(0), new Uint8Array(0), new Uint8Array(0)];
  private inflight = [0, 0, 0];
  private jobs: Job[] = [];
  private pass = 0;
  private gen = 0;
  /** the stars measured on the last pass: index, screen x, y (css px), size (css px), depth */
  readonly seen = { n: 0, idx: new Int32Array(0), x: new Float32Array(0), y: new Float32Array(0), px: new Float32Array(0), depth: new Float32Array(0) };
  stats = { l1: 0, l2: 0, uploads: 0, requests: 0, ms: 0, loopMax: 0, wantMax: 0 };
  enabled = true;
  /** no new requests for now (a photo is open: PhotoKit serves it first) */
  hold = false;

  /** star index → library index (what the provider calls an asset) */
  asset: Uint32Array = new Uint32Array(0);

  constructor(readonly renderer: THREE.WebGPURenderer, readonly stars: Stars, readonly provider: () => Provider | null, l1: Pool, l2: Pool) {
    this.pools = [null, l1, l2];
    this.owner = [new Int32Array(0), new Int32Array(l1.slots).fill(-1), new Int32Array(l2.slots).fill(-1)];
    this.wantedAt = [new Float64Array(0), new Float64Array(l1.slots), new Float64Array(l2.slots)];
  }

  /** a new set of stars (indices change): forget every slot */
  reset(n: number, asset: Uint32Array) {
    this.gen++;
    this.asset = asset;
    for (const t of [1, 2]) {
      this.free[t] = Array.from({ length: this.owner[t].length }, (_, k) => this.owner[t].length - 1 - k);
      this.lru[t] = []; this.lruPass[t] = -1;
      this.owner[t].fill(-1);
      this.wantedAt[t].fill(0);
      this.slotOf[t] = new Int32Array(n).fill(-1);
      this.pending[t] = new Uint8Array(n);
    }
    for (const j of this.jobs) j.img.close?.();
    this.jobs = [];
    const s = this.seen;
    s.idx = new Int32Array(n); s.x = new Float32Array(n); s.y = new Float32Array(n); s.px = new Float32Array(n); s.depth = new Float32Array(n);
    s.n = 0;
    for (let i = 0; i < n; i++) { this.stars.lod[i * 4] = -1; this.stars.lod[i * 4 + 1] = -1; }
    this.stars.touch("L");
  }

  // per-star measurements from the last sweep: screen x, y (css px), size (css px, 0 = off screen or
  // too small), depth
  private mx = new Float32Array(0);
  private my = new Float32Array(0);
  private mpx = new Float32Array(0);
  private md = new Float32Array(0);
  private cursor = 0;
  private view = { m: new Float32Array(16), v: new Float32Array(16), W: 1, H: 1, projScale: 1 };

  private setView(camera: THREE.PerspectiveCamera, W: number, H: number, projScale: number) {
    const m = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).elements;
    this.view.m.set(m); this.view.v.set(camera.matrixWorldInverse.elements);
    this.view.W = W; this.view.H = H; this.view.projScale = projScale;
  }

  /** measure stars [a, b) with the current view (the morph's curve inlined, straight lines) */
  private measure(a: number, b: number, now: number) {
    const st = this.stars, n = st.n;
    if (this.mpx.length < n) { this.mx = new Float32Array(n); this.my = new Float32Array(n); this.mpx = new Float32Array(n); this.md = new Float32Array(n); }
    const { m, v, W, H, projScale } = this.view;
    const A = st.posA, B = st.posB, meta = st.meta;
    const morphing = st.morphing, t0 = st.morphStart, dur = st.morphDur, spread = st.morphSpread;
    const m0 = m[0], m1 = m[1], m3 = m[3], m4 = m[4], m5 = m[5], m7 = m[7], m8 = m[8], m9 = m[9], m11 = m[11], m12 = m[12], m13 = m[13], m15 = m[15];
    const v2 = v[2], v6 = v[6], v10 = v[10], v14 = v[14];
    const hidden = st.uHidden.value as number;
    const focus = st.uFocus.value as number, nearA = focus * NEAR[0], nearB = focus * NEAR[1];
    const mx = this.mx, my = this.my, mpx = this.mpx, md = this.md;
    for (let i = a; i < b; i++) {
      const j = i * 4;
      let x = B[j], y = B[j + 1], z = B[j + 2], w = B[j + 3];
      if (morphing) {
        let k = (now - t0 - meta[j + 1] * spread) / dur;
        k = k < 0 ? 0 : k > 1 ? 1 : k;
        if (k < 1) {
          const e = k * k * k * (k * (k * 6 - 15) + 10);
          x = A[j] + (x - A[j]) * e; y = A[j + 1] + (y - A[j + 1]) * e; z = A[j + 2] + (z - A[j + 2]) * e; w = A[j + 3] + (w - A[j + 3]) * e;
        }
      }
      mpx[i] = 0;
      const depth = -(v2 * x + v6 * y + v10 * z + v14);
      if (depth < 0.05) continue;
      // (the shader's shrink near the eye)
      let near = 1;
      if (depth < nearB) { const u = Math.max(0, (depth - nearA) / (nearB - nearA)); near = u * u * (3 - 2 * u); }
      const px = (meta[j + 2] * (w * 0.6 + 0.4) * projScale * near) / depth;
      if (px < 2.5 || i === hidden) continue;
      const cw = m3 * x + m7 * y + m11 * z + m15;
      const sx = ((m0 * x + m4 * y + m8 * z + m12) / cw * 0.5 + 0.5) * W;
      const sy = (0.5 - (m1 * x + m5 * y + m9 * z + m13) / cw * 0.5) * H;
      if (sx < -px || sy < -px || sx > W + px || sy > H + px) continue;
      mx[i] = sx; my[i] = sy; mpx[i] = px; md[i] = depth;
    }
  }

  /** While the view moves: a third of the stars a frame; a finished sweep decides what to stream. */
  step(camera: THREE.PerspectiveCamera, W: number, H: number, projScale: number, now: number) {
    const n = this.stars.n;
    if (!n) return;
    const tS = performance.now();
    if (this.cursor === 0) this.setView(camera, W, H, projScale);
    const chunk = Math.ceil(n / 3);
    const b = Math.min(n, this.cursor + chunk);
    this.measure(this.cursor, b, now);
    this.cursor = b >= n ? 0 : b;
    const tLoop = performance.now() - tS;
    if (tLoop > this.stats.loopMax) this.stats.loopMax = +tLoop.toFixed(2);
    if (this.cursor === 0) this.decide(now);
  }

  /** Measure every star at once and decide (a click, the view settling). */
  survey(camera: THREE.PerspectiveCamera, W: number, H: number, projScale: number, now: number) {
    const n = this.stars.n;
    if (!n) return;
    this.setView(camera, W, H, projScale);
    this.measure(0, n, now);
    this.cursor = 0;
    this.decide(now);
  }

  private decide(now: number) {
    const st = this.stars, n = st.n;
    this.pass++;
    const s = this.seen, mpx = this.mpx;
    const want1: number[] = [], want2: number[] = [];
    let k = 0;
    for (let i = 0; i < n; i++) {
      const px = mpx[i];
      if (px === 0) continue;
      s.idx[k] = i; s.x[k] = this.mx[i]; s.y[k] = this.my[i]; s.px[k] = px; s.depth[k] = this.md[i]; k++;
      if (px > 11) want1.push(i);
      if (px > 58) want2.push(i);
    }
    s.n = k;
    if (!this.enabled || this.hold || !this.provider()) return;
    const tW = performance.now();
    this.want(1, want1, mpx, now);
    this.want(2, want2, mpx, now);
    const tWant = performance.now() - tW;
    if (tWant > this.stats.wantMax) this.stats.wantMax = +tWant.toFixed(2);
  }

  private want(tier: 1 | 2, list: number[], pxOf: Float32Array, now: number) {
    const slotOf = this.slotOf[tier], pend = this.pending[tier], wantedAt = this.wantedAt[tier];
    const batch = tier === 1 ? 64 : 12, maxInflight = tier === 1 ? 3 : 2;
    const need = (maxInflight - this.inflight[tier]) * batch;
    // what is shown keeps its slot; what is missing is asked for, biggest on screen first
    const buckets: number[][] = [];
    let missing = 0;
    for (const i of list) {
      const sl = slotOf[i];
      if (sl >= 0) { wantedAt[sl] = this.pass; continue; }
      if (pend[i] || need <= 0) continue;
      const b = Math.min(47, Math.max(0, Math.floor(Math.log2(pxOf[i]) * 6)));
      (buckets[b] ??= []).push(i);
      missing++;
    }
    if (!missing || need <= 0) return;
    const pick: number[] = [];
    for (let b = buckets.length - 1; b >= 0 && pick.length < need; b--) {
      const bk = buckets[b];
      if (!bk) continue;
      for (const i of bk) { pick.push(i); if (pick.length >= need) break; }
    }
    // never take more slots than the pool can hold without evicting what is on screen now
    const room = this.free[tier].length >= pick.length ? pick.length : this.free[tier].length + this.evictable(tier);
    const take = Math.min(pick.length, room);
    for (let s0 = 0; s0 < take && this.inflight[tier] < maxInflight; s0 += batch) this.request(tier, pick.slice(s0, Math.min(take, s0 + batch)), now);
  }

  /** free slots per tier (a stack) and, when they run out, the least recently wanted ones */
  private free: number[][] = [[], [], []];
  private lru: number[][] = [[], [], []];
  private lruPass = [-1, -1, -1];
  private evictable(tier: 1 | 2): number {
    if (this.lruPass[tier] !== this.pass) {
      this.lruPass[tier] = this.pass;
      const owner = this.owner[tier], wantedAt = this.wantedAt[tier];
      // (when last wanted, slot) packed in one float: a typed sort, newest first so pop() takes the oldest
      const keys = new Float64Array(owner.length);
      let n = 0;
      for (let s = 0; s < owner.length; s++) if (owner[s] >= 0 && wantedAt[s] < this.pass) keys[n++] = -(wantedAt[s] * 65536) - (65535 - s);
      const k = keys.subarray(0, n).sort();
      const list = new Array<number>(n);
      for (let j = 0; j < n; j++) list[j] = 65535 - ((-k[j]) % 65536);
      this.lru[tier] = list;
    }
    return this.lru[tier].length;
  }
  private allocSlot(tier: 1 | 2): number {
    const f = this.free[tier];
    if (f.length) return f.pop()!;
    this.evictable(tier);
    const owner = this.owner[tier], wantedAt = this.wantedAt[tier];
    while (this.lru[tier].length) {
      const s = this.lru[tier].pop()!;
      if (owner[s] < 0 || wantedAt[s] >= this.pass) continue;
      const old = owner[s];
      this.slotOf[tier][old] = -1;
      this.stars.setLod(old, tier, -1, 0);
      owner[s] = -1;
      return s;
    }
    return -1;
  }

  private request(tier: 1 | 2, stars: number[], now: number) {
    const prov = this.provider();
    if (!prov) return;
    const cells: Job["cells"] = [];
    for (const i of stars) {
      const slot = this.allocSlot(tier);
      if (slot < 0) break;
      this.owner[tier][slot] = -2;
      this.pending[tier][i] = 1;
      cells.push({ k: cells.length, star: i, slot });
    }
    if (!cells.length) return;
    const cell = TIER[tier].cell;
    const cols = Math.min(cells.length, tier === 1 ? 8 : 4);
    const gen = this.gen;
    this.inflight[tier]++;
    this.stats.requests++;
    const indices = Uint32Array.from(cells, (c) => this.asset[c.star]);
    prov.atlas(indices, { cell, cols }).then((a) => {
      mark(`atlas L${tier} arrived`);
      this.inflight[tier]--;
      if (gen !== this.gen) { (a.image as any).close?.(); return; }
      this.jobs.push({ img: a.image as unknown as Img, cells, cols: a.cols, cell, next: 0, tier, gen });
    }, () => {
      this.inflight[tier]--;
      if (gen !== this.gen) return;
      for (const c of cells) { this.owner[tier][c.slot] = -1; this.pending[tier][c.star] = 0; this.free[tier].push(c.slot); }
    });
    void now;
  }

  get busy() { return this.jobs.length > 0 || this.inflight[1] + this.inflight[2] > 0; }

  /** Copy arrived pictures into the pools for up to `budget` ms. Returns true if anything changed. */
  pump(now: number, budget: number): boolean {
    if (!this.jobs.length) return false;
    const t0 = performance.now();
    let did = false;
    while (this.jobs.length && performance.now() - t0 < budget) {
      const j = this.jobs[0];
      const c = j.cells[j.next++];
      const pool = this.pools[j.tier]!;
      pool.copySlot(j.img, (c.k % j.cols) * j.cell, Math.floor(c.k / j.cols) * j.cell, c.slot);
      this.owner[j.tier][c.slot] = c.star;
      this.wantedAt[j.tier][c.slot] = this.pass;
      this.slotOf[j.tier][c.star] = c.slot;
      this.pending[j.tier][c.star] = 0;
      this.stars.setLod(c.star, j.tier, c.slot, now);
      this.stats.uploads++;
      did = true;
      if (j.next >= j.cells.length) { this.jobs.shift(); (j.img as any).close?.(); }
    }
    this.stats.ms += performance.now() - t0;
    if (did) {
      this.pools[1].finish();
      this.pools[2].finish();
      this.stars.flushLod();
    }
    let l1 = 0, l2 = 0;
    for (const o of this.owner[1]) if (o >= 0) l1++;
    for (const o of this.owner[2]) if (o >= 0) l2++;
    this.stats.l1 = l1; this.stats.l2 = l2;
    return did;
  }

  /** the star under (x, y) css px: the nearest of those it falls on, or -1 */
  pick(x: number, y: number, slop = 0): number {
    const s = this.seen;
    let best = -1, bestD = Infinity;
    for (let j = 0; j < s.n; j++) {
      const h = s.px[j] / 2 + slop;
      if (Math.abs(s.x[j] - x) <= h && Math.abs(s.y[j] - y) <= h && s.depth[j] < bestD) { bestD = s.depth[j]; best = s.idx[j]; }
    }
    return best;
  }

  /** slot of star i in a tier (-1) */
  slot(tier: 1 | 2, i: number) { return this.slotOf[tier][i] ?? -1; }
}
