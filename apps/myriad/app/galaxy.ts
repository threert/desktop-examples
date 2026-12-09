// The galaxy's data: which photos are stars, what is known about each (from the library, from
// the cache, from the 16 px atlas, from Vision), and the background work that learns the rest.
// No rendering here: main.ts turns this into pixels.
import { PhotoFlag, type PhotoAnalysis, type PhotoLibrary } from "../../../packages/shell/index.ts";
import type { Provider } from "./source.ts";
import { emptySaved, type Saved } from "./cache.ts";
import { EMB, Projection, Work, arms, colourVectors } from "./embed.ts";
import { began, mark, over } from "./coop.ts";
import { emptyModel, type Model } from "./layout.ts";

export const MAX_STARS = 65536; // the 16 px pool: 4096 × 4096

export class Galaxy {
  n = 0;
  saved: Saved = emptySaved(0);
  model: Model = emptyModel(0);
  /** star → snapshot index (valid once `attach` resolved) */
  asset: Uint32Array = new Uint32Array(0);
  attached = false;
  /** float copies of what the cache keeps quantised */
  emb = new Float32Array(0);
  desc = new Float32Array(0);
  lib: PhotoLibrary | null = null;
  readonly work = new Work();
  private proj: Projection | null = null;
  progress = { analysed: 0, total: 0, running: false, coloured: 0 };
  counts = { photos: 0, videos: 0, located: 0, favourites: 0, first: NaN, last: NaN };
  /** something the picture depends on changed: "arms" (new similarity), "colours", "faces", "stars" */
  onChange: (what: "arms" | "colours" | "faces" | "stars" | "cells") => void = () => {};
  /** copy part of an atlas image into the 16 px pool: (image, cell k of the image → pool cell) */
  onCells: (img: ImageBitmap, cols: number, map: { k: number; cell: number }[]) => void = () => {};
  /** the pool's mip 2 (4×4 texels a cell) for these cells, once their mips are rebuilt */
  readCells: (cells: Uint32Array) => Promise<{ rows: [number, number]; data: Uint8Array; stride: number }> = () => Promise.reject(new Error("no pool"));
  dirty = false;
  private stopped = false;
  /** Vision waits between chunks while this says so (a photo being opened wants PhotoKit first) */
  paused: () => boolean = () => false;

  constructor(public provider: Provider | null) {}

  stop() { this.stopped = true; }

  /** start from what the cache remembers (before the library is read) */
  fromSaved(s: Saved) {
    this.saved = s;
    this.setN(s.n);
    this.fillModel();
  }

  private setN(n: number) {
    this.n = n;
    this.model = emptyModel(n);
    this.emb = new Float32Array(n * EMB);
    this.desc = new Float32Array(n * 48);
  }

  /** model arrays from the saved arrays */
  private fillModel() {
    const s = this.saved, m = this.model, n = this.n;
    m.time.set(s.time); m.flags.set(s.flags); m.lat.set(s.lat); m.lon.set(s.lon);
    m.faces.set(s.faces); m.faceArea.set(s.faceArea); m.aes.set(s.aes); m.util.set(s.util); m.arm.set(s.arm);
    for (let i = 0; i < n; i++) {
      if (s.state[i] >= 1) {
        for (let c = 0; c < 3; c++) m.mean[i * 3 + c] = s.mean[i * 3 + c] / 255;
        for (let d = 0; d < 48; d++) this.desc[i * 48 + d] = s.desc[i * 48 + d] / 255;
      }
      if (s.state[i] >= 2) for (let d = 0; d < EMB; d++) this.emb[i * EMB + d] = s.emb[i * EMB + d] / 127;
    }
    this.count();
  }

  private count() {
    const m = this.model;
    let v = 0, loc = 0, fav = 0;
    for (let i = 0; i < this.n; i++) {
      if (m.flags[i] & PhotoFlag.video) v++;
      if (m.lat[i] === m.lat[i]) loc++;
      if (m.flags[i] & PhotoFlag.favorite) fav++;
    }
    let first = NaN, last = NaN;
    for (let i = 0; i < this.n; i++) if (m.time[i] === m.time[i]) { first = m.time[i]; break; }
    for (let i = this.n - 1; i >= 0; i--) if (m.time[i] === m.time[i]) { last = m.time[i]; break; }
    this.counts = { photos: this.n - v, videos: v, located: loc, favourites: fav, first, last };
  }

  /**
   * Read the library and line the stars up with it (keeping what the cache knew about each id).
   * Resolves with true when the set of stars changed.
   */
  async attach(): Promise<boolean> {
    const prov = this.provider!;
    const lib = await prov.library();
    this.lib = lib;
    let list = lib.select({ without: ["screenshot", "hidden"] });
    if (list.length > MAX_STARS) list = list.slice(list.length - MAX_STARS);
    const n = list.length;
    const old = this.saved;
    const byId = new Map<string, number>();
    old.ids.forEach((id, j) => byId.set(id, j));
    const same = n === old.n && old.ids.every((id, j) => id === lib.ids[list[j]] && old.modified[j] === lib.modified[list[j]]);
    this.asset = list;
    this.attached = true;
    if (same) {
      // refresh facts that may have changed without a new modification date (favourites)
      for (let k = 0; k < n; k++) { const i = list[k]; old.flags[k] = lib.flags[i]; this.model.flags[k] = lib.flags[i]; }
      this.count();
      return false;
    }
    const s = emptySaved(n);
    s.armKind = old.armKind;
    // the cached atlas keeps its layout (without it the next launch could not use the cache at all)
    s.atlasCols = old.atlasCols; s.atlasRows = old.atlasRows;
    const usedCells = new Uint8Array(MAX_STARS);
    const keep: number[] = [];
    for (let k = 0; k < n; k++) {
      const i = list[k];
      s.ids[k] = lib.ids[i];
      s.modified[k] = lib.modified[i];
      s.time[k] = lib.time[i];
      s.flags[k] = lib.flags[i];
      s.lat[k] = lib.lat[i]; s.lon[k] = lib.lon[i];
      s.aspect[k] = lib.width[i] && lib.height[i] ? lib.width[i] / lib.height[i] : 1;
      const j = byId.get(lib.ids[i]);
      if (j !== undefined && old.modified[j] === lib.modified[i] && old.state[j] >= 1) {
        s.cell[k] = old.cell[j]; usedCells[old.cell[j]] = 1;
        s.state[k] = old.state[j];
        s.cached[k] = old.cached[j];
        s.mean.set(old.mean.subarray(j * 3, j * 3 + 3), k * 3);
        s.desc.set(old.desc.subarray(j * 48, j * 48 + 48), k * 48);
        s.emb.set(old.emb.subarray(j * EMB, j * EMB + EMB), k * EMB);
        s.faces[k] = old.faces[j]; s.faceArea[k] = old.faceArea[j]; s.aes[k] = old.aes[j]; s.util[k] = old.util[j];
        s.arm[k] = old.arm[j];
        keep.push(k);
      } else s.cell[k] = 0xffffffff;
    }
    // cells for the new stars: free ones first
    let next = 0;
    for (let k = 0; k < n; k++) {
      if (s.cell[k] !== 0xffffffff) continue;
      while (next < MAX_STARS && usedCells[next]) next++;
      s.cell[k] = next; usedCells[next] = 1;
    }
    this.saved = s;
    this.setN(n);
    this.fillModel();
    // arms for new stars until the similarity is learned: the time-neighbour's, nudged
    if (keep.length) {
      let last = s.arm[keep[0]];
      const kept = new Uint8Array(n);
      for (const k of keep) kept[k] = 1;
      for (let k = 0; k < n; k++) { if (kept[k]) last = s.arm[k]; else { s.arm[k] = (last + ((k * 0.618034) % 1) * 0.05) % 1; this.model.arm[k] = s.arm[k]; } }
    } else {
      for (let k = 0; k < n; k++) { s.arm[k] = (k * 0.618034) % 1; this.model.arm[k] = s.arm[k]; }
    }
    this.dirty = true;
    return true;
  }

  /** stars whose 16 px picture is not in the cached atlas */
  missingCells(): number[] {
    const out: number[] = [];
    for (let k = 0; k < this.n; k++) if (!this.saved.cached[k]) out.push(k);
    return out;
  }

  /** every star's cell = its index (before fetching the whole atlas again) */
  compactCells() {
    for (let k = 0; k < this.n; k++) { this.saved.cell[k] = k; this.saved.cached[k] = 0; }
  }

  /**
   * Draw the 16 px pictures of `stars`, copy them into the pool and read their colours. A first
   * launch (`all`) asks for the whole library in four concurrent parts (under a second for 40k
   * pictures, against ~2.4 s in one call) and resolves with the parts, cell-aligned, for the cache.
   */
  async fetchCells(stars: number[], all: boolean): Promise<{ img: ImageBitmap; cell0: number }[] | null> {
    const prov = this.provider!;
    if (!stars.length) return null;
    // a first launch (`all`): slices of 10 rows (2,560 photos), oldest first, four in flight, so
    // real colours sweep through the galaxy from its core outward within a second; otherwise
    // chunks of 4,096
    const per = all ? 2560 : 4096, IN_FLIGHT = all ? 4 : 1;
    const parts: number[][] = [];
    for (let s0 = 0; s0 < stars.length; s0 += per) parts.push(stars.slice(s0, s0 + per));
    const kept: { img: ImageBitmap; cell0: number }[] = [];
    const colouring: Promise<void>[] = [];
    let next = 0;
    const lane = async () => {
      while (next < parts.length && !this.stopped) {
        const chunk = parts[next++];
        const a = await prov.atlas(Uint32Array.from(chunk, (k) => this.asset[k]), { cell: 16, cols: 256 });
        const img = a.image as unknown as ImageBitmap;
        // cells PhotoKit could not draw keep their placeholder (and are asked for again next launch)
        const got = chunk.filter((_, j) => !a.missing.has(j));
        this.onCells(img, a.cols, chunk.map((k, j) => ({ k: j, cell: this.saved.cell[k] })).filter((m) => !a.missing.has(m.k)));
        if (a.missing.size) console.log(`[myriad] ${a.missing.size} of ${chunk.length} pictures missing from the atlas`);
        // colours from the GPU's own downsampling: mip 2 of the pool holds each cell as 4×4 texels
        if (got.length) {
          const cells = Uint32Array.from(got, (k) => this.saved.cell[k]);
          colouring.push(this.readCells(cells).then((mip) => new Promise<void>((resolve) => this.work.add("colours", this.coloursFrom(got, mip, resolve)))).then(() => { this.progress.coloured += got.length; }));
        }
        if (all) { kept.push({ img, cell0: this.saved.cell[chunk[0]] }); for (const k of got) this.saved.cached[k] = 1; }
        else img.close?.();
      }
    };
    await Promise.all(Array.from({ length: Math.min(IN_FLIGHT, parts.length) }, lane));
    await Promise.all(colouring);
    this.dirty = true;
    this.onChange("colours");
    return all ? kept.sort((p, q) => p.cell0 - q.cell0) : null;
  }

  private *coloursFrom(part: number[], mip: { rows: [number, number]; data: Uint8Array; stride: number }, done: () => void): Generator<void, void, void> {
    const s = this.saved, m = this.model;
    for (let j = 0; j < part.length; j++) {
      const k = part[j], cell = s.cell[k];
      const cx = (cell % 256) * 4, cy = Math.floor(cell / 256) * 4 - mip.rows[0];
      let mr = 0, mg = 0, mb = 0;
      for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
        const p = (cy + y) * mip.stride + (cx + x) * 4;
        const R = mip.data[p], G = mip.data[p + 1], B = mip.data[p + 2];
        const o = k * 48 + (y * 4 + x) * 3;
        s.desc[o] = R; s.desc[o + 1] = G; s.desc[o + 2] = B;
        this.desc[o] = R / 255; this.desc[o + 1] = G / 255; this.desc[o + 2] = B / 255;
        mr += R; mg += G; mb += B;
      }
      m.mean[k * 3] = mr / 4080; m.mean[k * 3 + 1] = mg / 4080; m.mean[k * 3 + 2] = mb / 4080;
      s.mean[k * 3] = Math.round(mr / 16); s.mean[k * 3 + 1] = Math.round(mg / 16); s.mean[k * 3 + 2] = Math.round(mb / 16);
      s.state[k] = Math.max(s.state[k], 1);
      if ((j & 255) === 255 && over()) { yield; began(); }
    }
    done();
  }

  /** arms from the colours (first launch, before Vision has seen anything) */
  armsFromColours(done: () => void) {
    const vec = new Float32Array(this.n * 51);
    const self = this;
    this.work.add("arms(colour)", (function* () {
      yield* colourVectors(self.desc, self.model.mean, self.n, vec);
      yield* arms(vec, 51, self.n, self.saved.state, 18, (r) => {
        self.model.arm.set(r.arm); self.saved.arm.set(r.arm); self.saved.armKind = 1; self.dirty = true;
        console.log(`[myriad] colour arms: ${r.clusters} clusters in ${r.ms.toFixed(0)} ms`);
        done();
      });
    })());
  }

  /** arms from Vision feature prints (`partial`: not all analysed yet; armKind stays below 2) */
  armsFromFeatures(done: () => void, partial = false) {
    const valid = new Uint8Array(this.n);
    for (let i = 0; i < this.n; i++) valid[i] = this.saved.state[i] >= 2 && this.emb[i * EMB] === this.emb[i * EMB] && hasVec(this.emb, i) ? 1 : 0;
    this.work.add("arms(features)", arms(this.emb, EMB, this.n, valid, 22, (r) => {
      this.model.arm.set(r.arm); this.saved.arm.set(r.arm); if (!partial) this.saved.armKind = 2; this.dirty = true;
      console.log(`[myriad] similarity arms${partial ? " (partial)" : ""}: ${r.clusters} clusters in ${r.ms.toFixed(0)} ms`);
      done();
    }));
  }

  /** new stars in a learned galaxy: the arm of the most similar star already placed */
  *placeNew(stars: number[], done: () => void): Generator<void, void, void> {
    const placed: number[] = [];
    const isNew = new Uint8Array(this.n);
    for (const k of stars) isNew[k] = 1;
    for (let i = 0; i < this.n; i++) if (!isNew[i] && this.saved.state[i] >= 2 && hasVec(this.emb, i)) placed.push(i);
    if (!placed.length) { done(); return; }
    for (const k of stars) {
      if (!hasVec(this.emb, k)) continue;
      let best = -1, bd = -Infinity;
      for (let j = 0; j < placed.length; j++) {
        const i = placed[j];
        let dot = 0;
        for (let d = 0; d < EMB; d++) dot += this.emb[i * EMB + d] * this.emb[k * EMB + d];
        if (dot > bd) { bd = dot; best = i; }
        if ((j & 4095) === 4095) yield;
      }
      if (best >= 0) { const a = (this.model.arm[best] + (Math.random() - 0.5) * 0.003 + 1) % 1; this.model.arm[k] = a; this.saved.arm[k] = a; }
      yield;
    }
    this.dirty = true;
    done();
  }

  /** Vision over every star not yet analysed, in an order spread over the whole library;
   *  `onBatch(fraction done)` after each batch */
  async analyse(onBatch: (done: number) => void): Promise<void> {
    const prov = this.provider!;
    const todo: number[] = [];
    for (let k = 0; k < this.n; k++) if (this.saved.state[k] < 2) todo.push(k);
    this.progress.total = this.n;
    this.progress.analysed = this.n - todo.length;
    if (!todo.length) return;
    // bit-reversed order: every prefix samples the whole span of time
    const bits = Math.ceil(Math.log2(todo.length + 1));
    const order: number[] = [];
    for (let r = 0; r < 1 << bits; r++) {
      let x = r, y = 0;
      for (let b = 0; b < bits; b++) { y = (y << 1) | (x & 1); x >>= 1; }
      if (y < todo.length) order.push(todo[y]);
    }
    this.progress.running = true;
    // two calls in flight (Vision runs them side by side: ~290 photos/s for feature prints and
    // faces on an M3 Max); aesthetics, four times slower, come in a second pass
    const CHUNK = 32;
    let next = 0;
    const lane = async () => {
      while (next < order.length && !this.stopped) {
        while (this.paused() && !this.stopped) await new Promise((r) => setTimeout(r, 120));
        const part = order.slice(next, next + CHUNK);
        next += CHUNK;
        let a: PhotoAnalysis;
        try {
          a = await prov.analyze(Uint32Array.from(part, (k) => this.asset[k]), { features: ["featurePrint", "faces"], batch: 32 });
          mark("analysis arrived");
        } catch (e) {
          console.log(`[myriad] analyse failed: ${(e as Error).message}`);
          for (const k of part) this.saved.state[k] = 2;
          continue;
        }
        await new Promise<void>((resolve) => this.work.add("store", this.store(part, a, resolve)));
        this.progress.analysed += part.length;
        onBatch(this.progress.analysed / Math.max(1, this.progress.total));
      }
    };
    await Promise.all([lane(), lane(), lane()]);
    this.progress.running = false;
  }

  /** Vision's aesthetics for every star that has none yet (a slower second pass) */
  async aesthetics(onBatch: (done: number) => void): Promise<number> {
    const prov = this.provider!;
    const todo: number[] = [];
    for (let k = 0; k < this.n; k++) if (!(this.model.aes[k] === this.model.aes[k]) && this.saved.state[k] >= 2) todo.push(k);
    let done = 0;
    for (let s0 = 0; s0 < todo.length && !this.stopped; s0 += 32) {
      while (this.paused() && !this.stopped) await new Promise((r) => setTimeout(r, 120));
      const part = todo.slice(s0, s0 + 32);
      try {
        const a = await prov.analyze(Uint32Array.from(part, (k) => this.asset[k]), { features: ["aesthetics"], batch: 32 });
        part.forEach((k, j) => {
          const v = a.aesthetics ? a.aesthetics[j] : NaN;
          this.model.aes[k] = this.saved.aes[k] = v === v ? v : 0;
          this.model.util[k] = this.saved.util[k] = a.utility ? a.utility[j] : 0;
        });
      } catch { part.forEach((k) => { this.model.aes[k] = this.saved.aes[k] = 0; }); }
      done += part.length;
      this.dirty = true;
      onBatch(done / todo.length);
    }
    return todo.length;
  }

  private *store(part: number[], a: PhotoAnalysis, done: () => void): Generator<void, void, void> {
    const fp = a.featurePrint;
    if (fp && (!this.proj || this.proj.dim !== fp.dim) && fp.dim !== EMB) this.proj = new Projection(fp.dim);
    for (let j = 0; j < part.length; j++) {
      const k = part[j];
      const s = this.saved, m = this.model;
      if (a.ok[j] && fp) {
        if (fp.dim === EMB) {
          let len = 0;
          for (let d = 0; d < EMB; d++) len += fp.data[j * EMB + d] ** 2;
          const inv = len > 0 ? 1 / Math.sqrt(len) : 0;
          for (let d = 0; d < EMB; d++) this.emb[k * EMB + d] = fp.data[j * EMB + d] * inv;
        } else this.proj!.apply(fp.data, j * fp.dim, this.emb, k * EMB);
        for (let d = 0; d < EMB; d++) s.emb[k * EMB + d] = Math.max(-127, Math.min(127, Math.round(this.emb[k * EMB + d] * 127)));
      }
      const faces = a.faces ? a.faces[j] : 0;
      s.faces[k] = m.faces[k] = a.ok[j] ? faces : 0;
      s.faceArea[k] = m.faceArea[k] = a.faceArea ? a.faceArea[j] : 0;
      if (a.aesthetics) { const ae = a.aesthetics[j]; s.aes[k] = m.aes[k] = ae; s.util[k] = m.util[k] = a.utility ? a.utility[j] : 0; }
      s.state[k] = 2;
      if (over()) { yield; began(); }
    }
    this.dirty = true;
    done();
  }
}

function hasVec(emb: Float32Array, i: number) {
  for (let d = 0; d < 4; d++) if (emb[i * EMB + d] !== 0) return true;
  return false;
}
