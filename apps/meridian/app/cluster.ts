// Places at every zoom: a hierarchy of clusters on the sphere, built bottom-up the way map
// "superclusters" are (greedy merging within a radius that doubles per level), so each cluster at
// level L has one parent at level L-1 and the view can blend between two neighbouring levels.
import type { Model } from "./data.ts";

/** level 0 merges within R0 radians (≈2500 km); each level halves it */
export const R0 = 0.4;
export const LMAX = 15;

export interface Level {
  n: number;
  /** unit centroid xyz */
  pos: Float32Array;
  weight: Uint32Array;
  /** how many of the photos have an estimated place */
  est: Uint32Array;
  /** index of the parent in the level above (-1 at level 0) */
  parent: Int32Array;
  /** oldest and newest photo, days since 2000-01-01 */
  first: Float32Array;
  last: Float32Array;
  /** the item shown for the cluster (a favourite, or the middle one) */
  cover: Uint32Array;
  /** where it is densest: the position of its heaviest member, all the way down (for names) */
  peak: Float32Array;
}

export interface Hierarchy {
  levels: Level[];
  /** per level: cluster index of each placed item (index into model.placed) */
  member: Int32Array[];
}

export const DAY0 = Date.UTC(2000, 0, 1);
export const toDay = (ms: number) => (ms - DAY0) / 86400e3;

export function radiusOf(level: number) { return R0 / Math.pow(2, level); }

export function build(m: Model, favorite: (k: number) => boolean): Hierarchy {
  const N = m.placed.length;
  const levels: Level[] = new Array(LMAX + 1);
  const member: Int32Array[] = new Array(LMAX + 1);
  // the points of the level below: start from the photos themselves
  let px = new Float64Array(N * 3), pw = new Float64Array(N), pe = new Float64Array(N);
  let pf = new Float32Array(N), pl = new Float32Array(N);
  let pcover = new Uint32Array(N);
  let pscore = new Float64Array(N);
  let ppeak = new Float32Array(N * 3);
  for (let j = 0; j < N; j++) {
    const k = m.placed[j];
    px[j * 3] = m.pos[k * 3]; px[j * 3 + 1] = m.pos[k * 3 + 1]; px[j * 3 + 2] = m.pos[k * 3 + 2];
    pw[j] = 1; pe[j] = m.est[k];
    pf[j] = pl[j] = toDay(m.time[k]);
    pcover[j] = k;
    pscore[j] = (favorite(k) ? 2 : 0) + (m.est[k] ? 0 : 1);
    ppeak[j * 3] = px[j * 3]; ppeak[j * 3 + 1] = px[j * 3 + 1]; ppeak[j * 3 + 2] = px[j * 3 + 2];
  }
  // which point of the level below each photo belongs to
  let pointOf = new Int32Array(N);
  for (let j = 0; j < N; j++) pointOf[j] = j;
  let np = N;

  for (let L = LMAX; L >= 0; L--) {
    const r = radiusOf(L), r2 = r * r;
    const inv = 1 / r;
    const grid = new Map<number, number[]>();
    const key = (x: number, y: number, z: number) => (Math.floor(x * inv) + 65536) + (Math.floor(y * inv) + 65536) * 131072 + (Math.floor(z * inv) + 65536) * 17179869184;
    for (let i = 0; i < np; i++) {
      const kk = key(px[i * 3], px[i * 3 + 1], px[i * 3 + 2]);
      const b = grid.get(kk);
      if (b) b.push(i); else grid.set(kk, [i]);
    }
    // heaviest points first: they become the centres
    const order = new Uint32Array(np);
    for (let i = 0; i < np; i++) order[i] = i;
    order.sort((a, b) => pw[b] - pw[a]);
    const assigned = new Int32Array(np).fill(-1);
    const cx: number[] = [], cw: number[] = [], ce: number[] = [], cf: number[] = [], cl: number[] = [], cc: number[] = [], cs: number[] = [], cp: number[] = [];
    for (let oi = 0; oi < np; oi++) {
      const i = order[oi];
      if (assigned[i] >= 0) continue;
      const c = cw.length;
      const x = px[i * 3], y = px[i * 3 + 1], z = px[i * 3 + 2];
      const ix = Math.floor(x * inv), iy = Math.floor(y * inv), iz = Math.floor(z * inv);
      let sx = 0, sy = 0, sz = 0, sw = 0, se = 0, f = Infinity, l = -Infinity, cover = pcover[i], best = -1, heavy = -1, hw = -1;
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
        const b = grid.get((ix + dx + 65536) + (iy + dy + 65536) * 131072 + (iz + dz + 65536) * 17179869184);
        if (!b) continue;
        for (const q of b) {
          if (assigned[q] >= 0) continue;
          const ddx = px[q * 3] - x, ddy = px[q * 3 + 1] - y, ddz = px[q * 3 + 2] - z;
          if (ddx * ddx + ddy * ddy + ddz * ddz > r2) continue;
          assigned[q] = c;
          const w = pw[q];
          sx += px[q * 3] * w; sy += px[q * 3 + 1] * w; sz += px[q * 3 + 2] * w;
          sw += w; se += pe[q];
          if (pf[q] < f) f = pf[q];
          if (pl[q] > l) l = pl[q];
          if (w > hw) { hw = w; heavy = q; }
          const sc = pscore[q] + Math.log2(1 + w) * 0.01;
          if (sc > best) { best = sc; cover = pcover[q]; }
        }
      }
      const len = Math.hypot(sx, sy, sz) || 1;
      cx.push(sx / len, sy / len, sz / len);
      cw.push(sw); ce.push(se); cf.push(f); cl.push(l); cc.push(cover); cs.push(best);
      cp.push(ppeak[heavy * 3], ppeak[heavy * 3 + 1], ppeak[heavy * 3 + 2]);
    }
    const n = cw.length;
    const lv: Level = {
      n, pos: Float32Array.from(cx), weight: Uint32Array.from(cw), est: Uint32Array.from(ce), parent: new Int32Array(n).fill(-1),
      first: Float32Array.from(cf), last: Float32Array.from(cl), cover: Uint32Array.from(cc), peak: Float32Array.from(cp),
    };
    // the level below learns its parents; the photos learn their cluster here
    if (L < LMAX) {
      const below = levels[L + 1];
      for (let i = 0; i < np; i++) below.parent[i] = assigned[i];
    }
    const mem = new Int32Array(N);
    for (let j = 0; j < N; j++) mem[j] = assigned[pointOf[j]];
    member[L] = mem;
    pointOf = mem;
    levels[L] = lv;
    px = Float64Array.from(cx); pw = Float64Array.from(cw); pe = Float64Array.from(ce);
    pf = Float32Array.from(cf); pl = Float32Array.from(cl); pcover = Uint32Array.from(cc); pscore = Float64Array.from(cs); ppeak = Float32Array.from(cp);
    np = n;
  }
  return { levels, member };
}

/** items (model indices, time order) of cluster c at level L */
export function itemsOf(h: Hierarchy, m: Model, L: number, c: number): Uint32Array {
  const mem = h.member[L];
  let n = 0;
  for (let j = 0; j < mem.length; j++) if (mem[j] === c) n++;
  const out = new Uint32Array(n);
  for (let j = 0, k = 0; j < mem.length; j++) if (mem[j] === c) out[k++] = m.placed[j];
  return out;
}
