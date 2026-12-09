// Turning a Portrait photo's parts into a diorama's layers, on a small working grid (long side
// GRID px) where every step costs a millisecond or two of JavaScript:
//   - the person matte and the sky matte, sampled onto the grid
//   - the background without the person: push-pull fill of the colours outside the (dilated) person,
//     the "hole" the person leaves when you look around them
//   - the sky without the foreground: push-pull fill of the sky, so the sky can drift behind it
//   - two disparity fields: the background's (person removed and filled, skyline extended, smoothed)
//     and the person's (from the matte's interior only, extended outward, smoothed: a gentle relief
//     so faces never bend at their edges)
// Each step is a generator stage, so the caller can spread the work over frames.

import type { DepthMap, Matte } from "./source.ts";

export const GRID = 320;
/** the background's depth behind the subject, at most (card heights) */
export const DEPTH_BACK = 0.24;
/** how far anything but the person may stand in front of the window */
const FRONT_MAX = 0.04;
/** the steepest jump inside the background, at most (card heights of depth across ~3 % of the picture) */
const JUMP_MAX = 0.11;

/** The current slice's end (performance.now() ms): loops yield once past it. Set by the caller. */
let deadline = Infinity;
export function sliceUntil(t: number) { deadline = t; }
const late = () => performance.now() > deadline;
type Steps<T> = Generator<string | void, T, void>;

export interface Prepared {
  gw: number;
  gh: number;
  /** RGBA8 sRGB: the background with the person filled in */
  fill: Uint8Array;
  /** RGBA8 sRGB: the sky extended under the skyline (null: no sky) */
  skyFill: Uint8Array | null;
  /** RGBA float: background disparity, person disparity, person coverage, sky behind the person */
  pack: Float32Array;
  /** the subject's disparity (the window plane) */
  dp: number;
  /** a far background disparity (10th percentile) */
  far: number;
  /** a near disparity (98th percentile of the background) */
  near: number;
  personFrac: number;
  skyFrac: number;
  hasPerson: boolean;
  hasSky: boolean;
  /** a cut-out derived from the depth (grid resolution, 0..255) when the photo has no person matte */
  derived: Uint8Array | null;
  /** disparity → depth behind the subject (kbg) and in front of it (kfg), card heights */
  kbg: number;
  kfg: number;
}

export interface PrepInput {
  /** the picture at gw×gh, RGBA8 */
  small: Uint8ClampedArray;
  gw: number;
  gh: number;
  depth: DepthMap;
  person?: Matte;
  sky?: Matte;
}

function matteRows(m: Matte, out: Float32Array, gw: number, gh: number, y0: number, y1: number) {
  const sx = m.width / gw, sy = m.height / gh, d = m.data, mw = m.width, mh = m.height;
  for (let y = y0; y < y1; y++) {
    const r0 = Math.min(mh - 1, Math.floor((y + 1 / 6) * sy)) * mw;
    const r1 = Math.min(mh - 1, Math.floor((y + 0.5) * sy)) * mw;
    const r2 = Math.min(mh - 1, Math.floor((y + 5 / 6) * sy)) * mw;
    for (let x = 0; x < gw; x++) {
      const c0 = Math.min(mw - 1, Math.floor((x + 1 / 6) * sx));
      const c1 = Math.min(mw - 1, Math.floor((x + 0.5) * sx));
      const c2 = Math.min(mw - 1, Math.floor((x + 5 / 6) * sx));
      const s = d[r0 + c0] + d[r0 + c1] + d[r0 + c2] + d[r1 + c0] + d[r1 + c1] + d[r1 + c2] + d[r2 + c0] + d[r2 + c1] + d[r2 + c2];
      out[y * gw + x] = s / (9 * 255);
    }
  }
}
/** Sample a matte (0..255) onto the grid as coverage 0..1, averaging a 3×3 pattern per cell. */
function* matteToGrid(m: Matte, gw: number, gh: number): Steps<Float32Array> {
  const out = new Float32Array(gw * gh);
  for (let y = 0; y < gh; y += CHUNK) { matteRows(m, out, gw, gh, y, Math.min(gh, y + CHUNK)); if (late()) yield; }
  return out;
}

/** Bilinear resample of the disparity onto the grid (averaging 2×2 samples per cell). */
function depthToGrid(dm: DepthMap, gw: number, gh: number): Float32Array {
  const out = new Float32Array(gw * gh);
  const W = dm.width, H = dm.height, d = dm.data;
  const sample = (fx: number, fy: number) => {
    const x = Math.max(0, Math.min(W - 1.001, fx)), y = Math.max(0, Math.min(H - 1.001, fy));
    const x0 = x | 0, y0 = y | 0, tx = x - x0, ty = y - y0, i = y0 * W + x0;
    const a = d[i], b = d[i + 1], c = d[i + W], e = d[i + W + 1];
    return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + e * tx) * ty;
  };
  const sx = W / gw, sy = H / gh;
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
    let s = 0;
    for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) s += sample((x + 0.25 + i * 0.5) * sx - 0.5, (y + 0.25 + j * 0.5) * sy - 0.5);
    const v = s / 4;
    out[y * gw + x] = v === v ? Math.max(0, Math.min(1, v)) : 0;
  }
  return out;
}

// The hot loops live in plain functions (JavaScriptCore optimises generator bodies poorly); the
// generators call them a few rows at a time and yield when the slice is over.
const CHUNK = 24;

function morphH(src: Float32Array, dst: Float32Array, w: number, r: number, dilate: boolean, y0: number, y1: number) {
  for (let y = y0; y < y1; y++) {
    const o = y * w;
    for (let x = 0; x < w; x++) {
      const a = x - r < 0 ? 0 : x - r, b = x + r > w - 1 ? w - 1 : x + r;
      let v = src[o + a];
      if (dilate) { for (let k = a + 1; k <= b; k++) { const s = src[o + k]; if (s > v) v = s; } }
      else { for (let k = a + 1; k <= b; k++) { const s = src[o + k]; if (s < v) v = s; } }
      dst[o + x] = v;
    }
  }
}
function morphV(src: Float32Array, dst: Float32Array, w: number, h: number, r: number, dilate: boolean, y0: number, y1: number) {
  for (let y = y0; y < y1; y++) {
    const a = y - r < 0 ? 0 : y - r, b = y + r > h - 1 ? h - 1 : y + r;
    for (let x = 0; x < w; x++) {
      let v = src[a * w + x];
      if (dilate) { for (let k = a + 1; k <= b; k++) { const s = src[k * w + x]; if (s > v) v = s; } }
      else { for (let k = a + 1; k <= b; k++) { const s = src[k * w + x]; if (s < v) v = s; } }
      dst[y * w + x] = v;
    }
  }
}
/** Separable max (dilate) or min (erode) filter of radius r. */
function* morph(src: Float32Array, w: number, h: number, r: number, dilate: boolean): Steps<Float32Array> {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y += CHUNK) { morphH(src, tmp, w, r, dilate, y, Math.min(h, y + CHUNK)); if (late()) yield; }
  for (let y = 0; y < h; y += CHUNK) { morphV(tmp, out, w, h, r, dilate, y, Math.min(h, y + CHUNK)); if (late()) yield; }
  return out;
}

function boxH(a: Float32Array, tmp: Float32Array, w: number, r: number, y0: number, y1: number) {
  const norm = 1 / (2 * r + 1);
  for (let y = y0; y < y1; y++) {
    const o = y * w;
    let s = 0;
    for (let k = -r; k <= r; k++) s += a[o + (k < 0 ? 0 : k > w - 1 ? w - 1 : k)];
    for (let x = 0; x < w; x++) {
      tmp[x] = s * norm;
      const add = x + r + 1 > w - 1 ? w - 1 : x + r + 1, sub = x - r < 0 ? 0 : x - r;
      s += a[o + add] - a[o + sub];
    }
    for (let x = 0; x < w; x++) a[o + x] = tmp[x];
  }
}
function boxV(a: Float32Array, tmp: Float32Array, w: number, h: number, r: number, x0: number, x1: number) {
  const norm = 1 / (2 * r + 1);
  for (let x = x0; x < x1; x++) {
    let s = 0;
    for (let k = -r; k <= r; k++) s += a[(k < 0 ? 0 : k > h - 1 ? h - 1 : k) * w + x];
    for (let y = 0; y < h; y++) {
      tmp[y] = s * norm;
      const add = y + r + 1 > h - 1 ? h - 1 : y + r + 1, sub = y - r < 0 ? 0 : y - r;
      s += a[add * w + x] - a[sub * w + x];
    }
    for (let y = 0; y < h; y++) a[y * w + x] = tmp[y];
  }
}
/** Box blur of radius r along both axes, `passes` times (3 ≈ a Gaussian). In place. */
export function* blur(a: Float32Array, w: number, h: number, r: number, passes = 3): Steps<Float32Array> {
  if (r < 1) return a;
  const tmp = new Float32Array(Math.max(w, h));
  for (let p = 0; p < passes; p++) {
    for (let y = 0; y < h; y += CHUNK * 2) { boxH(a, tmp, w, r, y, Math.min(h, y + CHUNK * 2)); if (late()) yield; }
    for (let x = 0; x < w; x += CHUNK * 2) { boxV(a, tmp, w, h, r, x, Math.min(w, x + CHUNK * 2)); if (late()) yield; }
  }
  return a;
}

function pullRows(ld: Float32Array, lw: number, lh: number, d: Float32Array, nw: number, S: number, y0: number, y1: number) {
  for (let y = y0; y < y1; y++) {
    const r0 = 2 * y * lw, r1 = (2 * y + 1 < lh ? 2 * y + 1 : 2 * y) * lw;
    for (let x = 0; x < nw; x++) {
      const x0 = 2 * x, x1 = x0 + 1 < lw ? x0 + 1 : x0;
      const a = (r0 + x0) * S, b = (r0 + x1) * S, c = (r1 + x0) * S, e = (r1 + x1) * S, o = (y * nw + x) * S;
      for (let k = 0; k < S; k++) d[o + k] = (ld[a + k] + ld[b + k] + ld[c + k] + ld[e + k]) * 0.25;
    }
  }
}
function pushRows(ld: Float32Array, lw: number, up: Float32Array, out: Float32Array, uw: number, uh: number, nc: number, S: number,
  cx0: Int32Array, cx1: Int32Array, ctx: Float32Array, y0: number, y1: number) {
  for (let y = y0; y < y1; y++) {
    let fy = (y + 0.5) / 2 - 0.5;
    if (fy < 0) fy = 0; else if (fy > uh - 1) fy = uh - 1;
    const yy = Math.floor(fy), ty = fy - yy;
    const ro0 = yy * uw * nc, ro1 = (yy + 1 < uh ? yy + 1 : yy) * uw * nc;
    for (let x = 0; x < lw; x++) {
      const k = y * lw + x, ki = k * S, ko = k * nc;
      let a = ld[ki + nc];
      if (a > 1) a = 1;
      const tx = ctx[x], w00 = (1 - tx) * (1 - ty), w01 = tx * (1 - ty), w10 = (1 - tx) * ty, w11 = tx * ty;
      const i00 = ro0 + cx0[x], i01 = ro0 + cx1[x], i10 = ro1 + cx0[x], i11 = ro1 + cx1[x];
      for (let c = 0; c < nc; c++) {
        out[ko + c] = ld[ki + c] + (1 - a) * (up[i00 + c] * w00 + up[i01 + c] * w01 + up[i10 + c] * w10 + up[i11 + c] * w11);
      }
    }
  }
}
function interleave(chans: Float32Array[], weight: Float32Array, d: Float32Array, S: number, i0: number, i1: number) {
  const nc = chans.length;
  for (let i = i0; i < i1; i++) {
    const o = i * S, wt = weight[i];
    for (let c = 0; c < nc; c++) d[o + c] = chans[c][i] * wt;
    d[o + nc] = wt;
  }
}
/**
 * Push-pull fill: every channel's value where `weight` is 1 kept, smoothly interpolated from the
 * surroundings where it is 0 (a pyramid of weighted averages, then composited back down).
 */
export function* pushPull(chans: Float32Array[], weight: Float32Array, w: number, h: number): Steps<Float32Array[]> {
  const nc = chans.length, S = nc + 1; // interleaved: nc premultiplied channels, then the weight
  const n0 = w * h;
  type Level = { w: number; h: number; d: Float32Array };
  const levels: Level[] = [];
  {
    const d = new Float32Array(n0 * S);
    for (let i = 0; i < n0; i += CHUNK * w) { interleave(chans, weight, d, S, i, Math.min(n0, i + CHUNK * w)); if (late()) yield; }
    levels.push({ w, h, d });
  }
  // pull: halve until one pixel, averaging premultiplied values
  for (;;) {
    const L = levels[levels.length - 1];
    if (L.w <= 1 && L.h <= 1) break;
    const nw = (L.w + 1) >> 1, nh = (L.h + 1) >> 1;
    const d = new Float32Array(nw * nh * S);
    for (let y = 0; y < nh; y += CHUNK) { pullRows(L.d, L.w, L.h, d, nw, S, y, Math.min(nh, y + CHUNK)); if (late()) yield; }
    levels.push({ w: nw, h: nh, d });
  }
  // push: from the top down, each level = its own premultiplied value + (1 - weight) × the coarser
  // level upsampled (bilinear); `up` holds un-premultiplied values, nc interleaved
  let up: Float32Array;
  {
    const T = levels[levels.length - 1];
    up = new Float32Array(nc);
    const a = T.d[nc];
    for (let c = 0; c < nc; c++) up[c] = a > 1e-6 ? T.d[c] / a : 0;
  }
  for (let l = levels.length - 2; l >= 0; l--) {
    const L = levels[l], U = levels[l + 1];
    const cx0 = new Int32Array(L.w), cx1 = new Int32Array(L.w), ctx = new Float32Array(L.w);
    for (let x = 0; x < L.w; x++) {
      const fx = Math.max(0, Math.min(U.w - 1, (x + 0.5) / 2 - 0.5));
      const x0 = Math.floor(fx);
      cx0[x] = x0 * nc; cx1[x] = Math.min(U.w - 1, x0 + 1) * nc; ctx[x] = fx - x0;
    }
    const out = new Float32Array(L.w * L.h * nc);
    for (let y = 0; y < L.h; y += CHUNK) { pushRows(L.d, L.w, up, out, U.w, U.h, nc, S, cx0, cx1, ctx, y, Math.min(L.h, y + CHUNK)); if (late()) yield; }
    up = out;
  }
  const res: Float32Array[] = [];
  for (let c = 0; c < nc; c++) res.push(new Float32Array(n0));
  deinterleave(up, res, n0);
  return res;
}
function deinterleave(up: Float32Array, res: Float32Array[], n0: number) {
  const nc = res.length;
  for (let c = 0; c < nc; c++) { const o = res[c]; for (let i = 0; i < n0; i++) o[i] = up[i * nc + c]; }
}

/** The p-th percentile (0..1) of values in [0, 1] where mask > 0.5 (NaN when none). */
function percentile(v: Float32Array, mask: Float32Array | null, p: number): number {
  const bins = new Uint32Array(1024);
  let n = 0;
  for (let i = 0; i < v.length; i++) {
    if (mask && mask[i] <= 0.5) continue;
    bins[Math.max(0, Math.min(1023, Math.floor(v[i] * 1024)))]++;
    n++;
  }
  if (!n) return NaN;
  const want = p * n;
  let s = 0;
  for (let b = 0; b < 1024; b++) { s += bins[b]; if (s >= want) return (b + 0.5) / 1024; }
  return 1;
}

/** Otsu's threshold on values in [0, 1]. */
function otsu(v: Float32Array): number {
  const bins = new Float64Array(256);
  for (let i = 0; i < v.length; i++) bins[Math.max(0, Math.min(255, Math.floor(v[i] * 256)))]++;
  let sum = 0;
  for (let b = 0; b < 256; b++) sum += b * bins[b];
  let wB = 0, sumB = 0, best = 0, thr = 128;
  for (let b = 0; b < 256; b++) {
    wB += bins[b];
    if (!wB) continue;
    const wF = v.length - wB;
    if (!wF) break;
    sumB += b * bins[b];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) { best = between; thr = b; }
  }
  return (thr + 0.5) / 256;
}

/** Prepare a diorama; a generator so the caller can run it a stage at a time. */
export function* prepare(inp: PrepInput): Generator<string | void, Prepared, void> {
  const { gw, gh, small } = inp;
  const n = gw * gh;
  const disp = depthToGrid(inp.depth, gw, gh);
  yield "p1";
  let person = inp.person ? yield* matteToGrid(inp.person, gw, gh) : null;
  const sky = inp.sky ? yield* matteToGrid(inp.sky, gw, gh) : null;
  yield "p2";
  let personFrac = 0, skyFrac = 0;
  if (person) for (let i = 0; i < n; i++) personFrac += person[i];
  if (sky) for (let i = 0; i < n; i++) skyFrac += sky[i];
  personFrac /= n; skyFrac /= n;
  if (personFrac < 0.004) person = null;
  const hasSky = !!sky && skyFrac > 0.01;
  // no person matte (older portraits, pets, things): when the near subject stands clearly apart
  // from what is behind it, its cut-out comes from the depth itself (soft, at grid resolution);
  // otherwise the photo stays one relief layer
  let derived: Uint8Array | null = null;
  if (!person) {
    const thr = otsu(disp);
    let fn = 0, fs = 0, bs = 0;
    for (let i = 0; i < n; i++) { if (disp[i] > thr) { fn++; fs += disp[i]; } else bs += disp[i]; }
    const frac = fn / n, gap = fn && fn < n ? fs / fn - bs / (n - fn) : 0;
    if (gap > 0.24 && frac > 0.04 && frac < 0.6) {
      const sm = Float32Array.from(disp);
      yield* blur(sm, gw, gh, 1, 2);
      person = new Float32Array(n);
      derived = new Uint8Array(n);
      const lo = thr - 0.03, hi = thr + 0.05;
      for (let i = 0; i < n; i++) {
        const t = Math.max(0, Math.min(1, (sm[i] - lo) / (hi - lo)));
        person[i] = t * t * (3 - 2 * t);
        derived[i] = Math.round(person[i] * 255);
      }
      personFrac = frac;
    }
  }
  const hasPerson = !!person;
  let dp: number;
  if (person) {
    const core = yield* morph(person, gw, gh, 2, false);
    dp = percentile(disp, core, 0.5);
    if (!(dp === dp)) dp = percentile(disp, person, 0.5);
  } else {
    const thr = otsu(disp);
    const fg = new Float32Array(n);
    for (let i = 0; i < n; i++) fg[i] = disp[i] > thr ? 1 : 0;
    dp = percentile(disp, fg, 0.5);
    if (!(dp === dp)) dp = percentile(disp, null, 0.8);
  }
  yield "p3";

  // colours, the person dilated out of the background's weights
  const R = new Float32Array(n), Gc = new Float32Array(n), B = new Float32Array(n);
  for (let i = 0; i < n; i++) { R[i] = small[i * 4]; Gc[i] = small[i * 4 + 1]; B[i] = small[i * 4 + 2]; }
  const wBg = new Float32Array(n).fill(1);
  if (person) {
    // grown by one grid pixel (≈12 px of a 4K photo): the matte's soft edge and the colour it
    // bleeds into the background stay out of the fill, the background right next to it (often
    // darker: the person's shadow, a near wall) stays in
    const grown = yield* morph(person, gw, gh, 1, true);
    for (let i = 0; i < n; i++) { const v = 1 - Math.min(1, grown[i] * 4); wBg[i] = v * v; }
  }
  const [fr, fg, fb] = yield* pushPull([R, Gc, B], wBg, gw, gh);
  const fill = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    fill[i * 4] = fr[i]; fill[i * 4 + 1] = fg[i]; fill[i * 4 + 2] = fb[i]; fill[i * 4 + 3] = 255;
  }
  yield "p4";

  let skyFill: Uint8Array | null = null;
  /** how much of the hole behind the person is sky (the sky going on behind a head) */
  let skyBehind: Float32Array | null = null;
  if (hasSky) {
    const wSky = yield* morph(sky!, gw, gh, 1, false);
    for (let i = 0; i < n; i++) wSky[i] = wSky[i] > 0.6 ? wSky[i] : 0;
    const [sr, sg, sb] = yield* pushPull([R, Gc, B], wSky, gw, gh);
    skyFill = new Uint8Array(n * 4);
    for (let i = 0; i < n; i++) {
      skyFill[i * 4] = sr[i]; skyFill[i * 4 + 1] = sg[i]; skyFill[i * 4 + 2] = sb[i]; skyFill[i * 4 + 3] = 255;
    }
    yield "p5";
    // behind the person, where the sky goes on behind them (a head against the sky), the hole is
    // sky: its fill follows the sky's own fill instead of an average of sky and land
    if (person) {
      // skylines run across and a sky's colour changes with height: along each row, the sky's
      // coverage and colour are interpolated over the hole from its two sides (one side when the
      // hole reaches the picture's edge), then softened
      const behind = new Float32Array(n), hr = new Float32Array(n), hg = new Float32Array(n), hb = new Float32Array(n);
      const colAt = (i: number, c: number) => (sky![i] > 0.5 ? small[i * 4 + c] : c === 0 ? sr[i] : c === 1 ? sg[i] : sb[i]);
      for (let y = 0; y < gh; y++) {
        const o = y * gw;
        let x = 0;
        while (x < gw) {
          const i0 = o + x;
          if (wBg[i0] >= 0.5) { behind[i0] = sky![i0]; hr[i0] = sr[i0]; hg[i0] = sg[i0]; hb[i0] = sb[i0]; x++; continue; }
          const x0 = x;
          while (x < gw && wBg[o + x] < 0.5) x++;
          const li = x0 > 1 ? o + x0 - 2 : -1, ri = x < gw - 1 ? o + x + 1 : -1;
          for (let xx = x0; xx < x; xx++) {
            const f = (xx - x0 + 1) / (x - x0 + 1), i = o + xx;
            const a = li < 0 ? ri : li, b = ri < 0 ? li : ri, t = li < 0 || ri < 0 ? 0 : f;
            if (a < 0) { behind[i] = 0; hr[i] = sr[i]; hg[i] = sg[i]; hb[i] = sb[i]; continue; }
            behind[i] = sky![a] + (sky![b] - sky![a]) * t;
            hr[i] = colAt(a, 0) + (colAt(b, 0) - colAt(a, 0)) * t;
            hg[i] = colAt(a, 1) + (colAt(b, 1) - colAt(a, 1)) * t;
            hb[i] = colAt(a, 2) + (colAt(b, 2) - colAt(a, 2)) * t;
          }
        }
        if ((y & 15) === 0) yield "p6";
      }
      yield* blur(behind, gw, gh, 2, 2);
      yield* blur(hr, gw, gh, 2, 2);
      yield* blur(hg, gw, gh, 2, 2);
      yield* blur(hb, gw, gh, 2, 2);
      skyBehind = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const t = Math.max(0, Math.min(1, (behind[i] - 0.3) / 0.4)) * (1 - wBg[i]);
        skyBehind[i] = t;
        if (t <= 0) continue;
        const o = i * 4;
        fill[o] += (hr[i] - fill[o]) * t; fill[o + 1] += (hg[i] - fill[o + 1]) * t; fill[o + 2] += (hb[i] - fill[o + 2]) * t;
        skyFill![o] += (hr[i] - skyFill![o]) * t; skyFill![o + 1] += (hg[i] - skyFill![o + 1]) * t; skyFill![o + 2] += (hb[i] - skyFill![o + 2]) * t;
      }
    }
  }

  // the background's disparity: no person, no sky (the skyline extended into it), smoothed
  const wD = new Float32Array(n).fill(1);
  if (person) {
    const grown = yield* morph(person, gw, gh, 3, true);
    for (let i = 0; i < n; i++) wD[i] = grown[i] > 0.05 ? 0 : 1;
  }
  if (hasSky) {
    const grown = yield* morph(sky!, gw, gh, 1, true);
    for (let i = 0; i < n; i++) if (grown[i] > 0.3) wD[i] = 0;
  }
  let [bgD] = yield* pushPull([disp], wD, gw, gh);
  // smoothed well: a depth jump inside the background (a door frame against the room behind it)
  // becomes a gentle slope rather than a tear when you look around it
  yield* blur(bgD, gw, gh, 4);
  const far = percentile(bgD, wD, 0.1) || 0;
  const near = percentile(bgD, wD, 0.98) || dp;
  // behind the person, the background stays behind the person
  if (person) {
    const halo = yield* morph(person, gw, gh, 6, true);
    yield* blur(halo, gw, gh, 3, 2);
    for (let i = 0; i < n; i++) {
      const cap = dp - 0.06;
      if (bgD[i] > cap) bgD[i] = bgD[i] + (cap - bgD[i]) * Math.min(1, halo[i] * 1.5);
    }
  }
  yield "p7";

  // the person's disparity: the matte's interior only, extended outward, smoothed, clamped
  let pD: Float32Array;
  if (person) {
    const core = yield* morph(person, gw, gh, 2, false);
    const wP = new Float32Array(n);
    for (let i = 0; i < n; i++) wP[i] = core[i] > 0.85 ? 1 : 0;
    [pD] = yield* pushPull([disp], wP, gw, gh);
    yield* blur(pD, gw, gh, 4);
    for (let i = 0; i < n; i++) pD[i] = Math.max(dp - 0.12, Math.min(dp + 0.12, pD[i]));
  } else {
    pD = new Float32Array(n).fill(dp);
  }
  yield "p8";

  const pack = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    pack[i * 4] = bgD[i];
    pack[i * 4 + 1] = pD[i];
    pack[i * 4 + 2] = person ? person[i] : 0;
    pack[i * 4 + 3] = skyBehind ? skyBehind[i] : 0;
  }
  // how deep the background may be (card heights): behind the subject up to DEPTH_BACK, in front of
  // it at most FRONT_MAX (nothing that isn't the person should stand far out of the window); then
  // scaled down when the background has steep jumps of its own, so that the slide across the
  // steepest one stays small (its local range of depth, 98th percentile, over 9 grid pixels)
  let kbg = Math.min(1.4, DEPTH_BACK / Math.max(0.12, dp - far));
  let kfg = Math.min(kbg, FRONT_MAX / Math.max(0.05, near - dp));
  {
    const t = new Float32Array(n);
    for (let i = 0; i < n; i++) { const d = pack[i * 4] - dp; t[i] = d < 0 ? kbg * d : kfg * d; }
    const hi = yield* morph(t, gw, gh, 4, true), lo = yield* morph(t, gw, gh, 4, false);
    const range = new Float32Array(n), mask = new Float32Array(n);
    for (let i = 0; i < n; i++) { range[i] = Math.min(1, (hi[i] - lo[i]) / 0.5); mask[i] = wD[i] > 0.5 ? 1 : 0; }
    const r98 = (percentile(range, mask, 0.98) || 0) * 0.5;
    const scale = r98 > JUMP_MAX ? JUMP_MAX / r98 : 1;
    kbg *= scale; kfg *= scale;
  }
  return { gw, gh, fill, skyFill, pack, dp, far, near, personFrac, skyFrac: hasSky ? skyFrac : 0, hasPerson, hasSky, derived, kbg, kfg };
}
