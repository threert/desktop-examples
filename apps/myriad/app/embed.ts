// Similarity: which pictures look alike, as one number per star — its place on a ring (`arm`, 0..1)
// where neighbours look alike. Vectors (Vision feature prints projected to 64 dimensions, or before
// those arrive, each thumbnail's 4×4 colour layout) are clustered with k-means; the clusters are
// ordered around the ring so that neighbouring clusters are close; each gets an arc proportional to
// its size; inside its arc a picture sits nearer the neighbour it resembles more.
//
// Everything here is cooperative: generators that yield every few thousand operations, run by
// `Work` inside a time budget per frame (or per idle tick), so nothing blocks a frame.

import { Work, at, began, over } from "./coop.ts";
export { Work };

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const EMB = 64;

/** A fixed random projection from `dim` to EMB dimensions (Johnson–Lindenstrauss). */
export class Projection {
  readonly m: Float32Array;
  constructor(readonly dim: number, seed = 7) {
    const r = rng(seed);
    this.m = new Float32Array(dim * EMB);
    for (let k = 0; k < this.m.length; k++) {
      // Achlioptas: ±√3 with probability 1/6 each
      const u = r();
      this.m[k] = u < 1 / 6 ? 1.732 : u < 2 / 6 ? -1.732 : 0;
    }
  }
  /** project src[so..so+dim) into dst[do..do+EMB), L2-normalised */
  apply(src: Float32Array, so: number, dst: Float32Array, dof: number) {
    const D = this.dim, m = this.m;
    let len = 0;
    for (let e = 0; e < EMB; e++) dst[dof + e] = 0;
    for (let d = 0; d < D; d++) {
      const v = src[so + d];
      if (v === 0) continue;
      const row = d * EMB;
      for (let e = 0; e < EMB; e++) dst[dof + e] += v * m[row + e];
    }
    for (let e = 0; e < EMB; e++) len += dst[dof + e] * dst[dof + e];
    const s = len > 0 ? 1 / Math.sqrt(len) : 0;
    for (let e = 0; e < EMB; e++) dst[dof + e] *= s;
  }
}

export interface ArmResult { arm: Float32Array; clusters: number; ms: number }

/**
 * The ring. `vec`: n×dim; `valid[i]` = 0 for stars without a vector (they take the arm of the
 * nearest valid star before them in time). Calls `done` with the result.
 */
export function* arms(vec: Float32Array, dim: number, n: number, valid: Uint8Array | null, k: number, done: (r: ArmResult) => void): Generator<void, void, void> {
  const t0 = performance.now();
  began(); at("init");
  const ok: number[] = [];
  for (let i = 0; i < n; i++) if (!valid || valid[i]) ok.push(i);
  if (ok.length < k * 3) {
    const arm = new Float32Array(n);
    for (let i = 0; i < n; i++) arm[i] = (i * 0.618034) % 1;
    done({ arm, clusters: 0, ms: performance.now() - t0 });
    return;
  }
  const r = rng(1234);
  // the sample k-means learns from
  const S = Math.min(ok.length, 6000);
  const sample = new Int32Array(S);
  for (let s = 0; s < S; s++) sample[s] = ok[Math.floor(((s + r() * 0.999) / S) * ok.length)];
  const dist2 = (i: number, c: Float32Array, co: number) => {
    let s = 0;
    const o = i * dim;
    for (let d = 0; d < dim; d++) { const x = vec[o + d] - c[co + d]; s += x * x; }
    return s;
  };
  at("kmeans++");
  const C = new Float32Array(k * dim);
  C.set(vec.subarray(sample[0] * dim, sample[0] * dim + dim), 0);
  const best = new Float64Array(S).fill(Infinity);
  for (let c = 1; c < k; c++) {
    let sum = 0;
    for (let s = 0; s < S; s++) { const d = dist2(sample[s], C, (c - 1) * dim); if (d < best[s]) best[s] = d; sum += best[s]; if ((s & 7) === 7 && over()) { yield; began(); } }
    let pick = r() * sum, chosen = S - 1;
    for (let s = 0; s < S; s++) { pick -= best[s]; if (pick <= 0) { chosen = s; break; } }
    C.set(vec.subarray(sample[chosen] * dim, sample[chosen] * dim + dim), c * dim);
    yield; began();
  }
  at("lloyd");
  const lab = new Int32Array(S);
  for (let it = 0; it < 14; it++) {
    for (let s = 0; s < S; s++) {
      let bc = 0, bd = Infinity;
      for (let c = 0; c < k; c++) { const d = dist2(sample[s], C, c * dim); if (d < bd) { bd = d; bc = c; } }
      lab[s] = bc;
      if ((s & 7) === 7 && over()) { yield; began(); }
    }
    const sum = new Float64Array(k * dim), cnt = new Int32Array(k);
    for (let s = 0; s < S; s++) {
      const o = sample[s] * dim, c = lab[s];
      cnt[c]++;
      for (let d = 0; d < dim; d++) sum[c * dim + d] += vec[o + d];
      if ((s & 255) === 255 && over()) { yield; began(); }
    }
    for (let c = 0; c < k; c++) if (cnt[c]) for (let d = 0; d < dim; d++) C[c * dim + d] = sum[c * dim + d] / cnt[c];
    yield; began();
  }
  at("assign");
  const cl = new Int32Array(n).fill(-1);
  const dists = new Float32Array(n * k);
  const size = new Int32Array(k);
  for (let j = 0; j < ok.length; j++) {
    const i = ok[j];
    let bc = 0, bd = Infinity;
    for (let c = 0; c < k; c++) { const d = dist2(i, C, c * dim); dists[i * k + c] = d; if (d < bd) { bd = d; bc = c; } }
    cl[i] = bc; size[bc]++;
    if ((j & 7) === 7 && over()) { yield; began(); }
  }
  at("order");
  const cd = (a: number, b: number) => { let s = 0; for (let d = 0; d < dim; d++) { const x = C[a * dim + d] - C[b * dim + d]; s += x * x; } return Math.sqrt(s); };
  const live: number[] = [];
  for (let c = 0; c < k; c++) if (size[c] > 0) live.push(c);
  const order = [live[0]];
  const used = new Set(order);
  while (order.length < live.length) {
    const last = order[order.length - 1];
    let bc = -1, bd = Infinity;
    for (const c of live) if (!used.has(c)) { const d = cd(last, c); if (d < bd) { bd = d; bc = c; } }
    order.push(bc); used.add(bc);
  }
  const L = order.length;
  for (let pass = 0; pass < 8; pass++) {
    let improved = false;
    for (let a = 0; a < L - 1; a++) for (let b = a + 2; b < L; b++) {
      const a1 = order[a], a2 = order[a + 1], b1 = order[b], b2 = order[(b + 1) % L];
      if (a1 === b2) continue;
      if (cd(a1, b1) + cd(a2, b2) < cd(a1, a2) + cd(b1, b2) - 1e-6) {
        for (let i = a + 1, j = b; i < j; i++, j--) { const t = order[i]; order[i] = order[j]; order[j] = t; }
        improved = true;
      }
    }
    if (!improved) break;
  }
  yield; began();
  at("arcs");
  // arcs: width ∝ size^0.8. The ring splits into a few major arms where neighbouring clusters
  // differ most (dark lanes between them, where most of the gap goes) and small gaps inside an arm
  const G = Math.max(2, Math.min(6, Math.round(L / 4)));
  const jump = order.map((c, j) => ({ j, d: cd(c, order[(j + 1) % L]) })).sort((a, b) => b.d - a.d);
  const major = new Set(jump.slice(0, G).map((x) => x.j));
  const GAP = 0.4;
  const majorGap = (GAP * 0.85) / G, minorGap = L > G ? (GAP * 0.15) / (L - G) : 0;
  const wsum = order.reduce((s, c) => s + Math.pow(size[c], 0.8), 0);
  const start = new Float32Array(k), width = new Float32Array(k), pos = new Int32Array(k), armOf = new Int32Array(k);
  let a0 = r(), armNo = 0;
  order.forEach((c, j) => {
    pos[c] = j;
    armOf[c] = armNo;
    width[c] = (Math.pow(size[c], 0.8) / wsum) * (1 - GAP);
    start[c] = a0;
    a0 += width[c] + (major.has(j) ? majorGap : minorGap);
    if (major.has(j)) armNo++;
  });
  // each major arm's span, to pack its stars toward the arm's middle
  const armStart = new Float32Array(G + 1).fill(Infinity), armEnd = new Float32Array(G + 1).fill(-Infinity);
  order.forEach((c) => { const a = armOf[c] % (G + 1); armStart[a] = Math.min(armStart[a], start[c]); armEnd[a] = Math.max(armEnd[a], start[c] + width[c]); });
  const pack = (x: number, c: number) => {
    const a = armOf[c] % (G + 1), s0 = armStart[a], s1 = armEnd[a], mid = (s0 + s1) / 2, half = (s1 - s0) / 2;
    if (!(half > 0)) return x;
    const u = (x - mid) / half;
    return mid + half * Math.sign(u) * Math.pow(Math.abs(u), 1.5);
  };
  at("inside");
  // inside an arc: sorted by (distance to the previous cluster − distance to the next)
  const members: number[][] = Array.from({ length: k }, () => []);
  for (const i of ok) members[cl[i]].push(i);
  yield; began();
  const arm = new Float32Array(n);
  for (const c of live) {
    const prev = order[(pos[c] - 1 + L) % L], next = order[(pos[c] + 1) % L];
    const list = members[c];
    // sort by score without a comparator: (quantised score, index) packed into one float
    const keyed = new Float64Array(list.length);
    for (let j = 0; j < list.length; j++) {
      const i = list[j];
      const sc = Math.sqrt(dists[i * k + prev]) - Math.sqrt(dists[i * k + next]);
      keyed[j] = Math.round((Math.max(-8, Math.min(8, sc)) + 8) * 65536) * 1048576 + j;
      if ((j & 63) === 63 && over()) { yield; began(); }
    }
    keyed.sort();
    yield; began();
    for (let j = 0; j < keyed.length; j++) { arm[list[keyed[j] % 1048576]] = ((pack(start[c] + width[c] * ((j + 0.5) / keyed.length), c) % 1) + 1) % 1; if ((j & 255) === 255 && over()) { yield; began(); } }
    yield; began();
  }
  at("rest");
  let last = ok.length ? arm[ok[0]] : 0;
  for (let i = 0; i < n; i++) { if (cl[i] >= 0) last = arm[i]; else arm[i] = (last + (i * 0.618034 % 1) * 0.02) % 1; }
  at("done");
  done({ arm, clusters: L, ms: performance.now() - t0 });
  at("");
}

/** Colour layout descriptors → vectors for k-means: gamma-ish, the mean weighted in. */
export function* colourVectors(desc: Float32Array, mean: Float32Array, n: number, out: Float32Array): Generator<void, void, void> {
  for (let i = 0; i < n; i++) {
    for (let d = 0; d < 48; d++) out[i * 51 + d] = Math.sqrt(Math.max(0, desc[i * 48 + d])) * 0.5;
    for (let d = 0; d < 3; d++) out[i * 51 + 48 + d] = Math.sqrt(Math.max(0, mean[i * 3 + d])) * 2;
    if ((i & 63) === 63 && over()) { yield; began(); }
  }
}
