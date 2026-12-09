// Where each star goes, per lens. Every layout returns n×4 floats (x, y, z, weight): the disc lies in
// the XZ plane, y is up; weight 1 = a full star, 0 = dust (dimmed and small).
//
// Galaxy: time winds outward (radius by time rank, oldest at the core, a dark lane between years);
// the angle is the star's place on a ring of similar pictures (`arm`, 0..1, see embed.ts), twisted
// into spiral arms. Seasons: one turn of a spiral per year, January at the top. Places: the world
// map (longitude × latitude), each place a ball of its photos. Colour: a colour solid (hue around,
// saturation out, lightness up). People: two galaxies, photos with people and photos without.
import { PhotoFlag } from "../../../packages/shell/index.ts";
import { began, over } from "./coop.ts";

/** layouts are generators (they yield between short steps): `Gen<Shape>` */
type Gen<T> = Generator<void, T, void>;
const Y = (i: number) => (i & 255) === 255 && over();

export const R = 120;
const TWIST = 3.1;

export interface Model {
  n: number;
  time: Float64Array;
  flags: Uint32Array;
  lat: Float32Array;
  lon: Float32Array;
  /** mean sRGB 0..1 (n×3); NaN until the colours are read */
  mean: Float32Array;
  /** position on the ring of similar pictures, 0..1 */
  arm: Float32Array;
  /** faces found (−1: not analysed yet) */
  faces: Int16Array;
  faceArea: Float32Array;
  /** Vision's aesthetics −1..1 (NaN unknown) */
  aes: Float32Array;
  util: Uint8Array;
}

export function emptyModel(n: number): Model {
  return {
    n, time: new Float64Array(n), flags: new Uint32Array(n), lat: new Float32Array(n), lon: new Float32Array(n),
    mean: new Float32Array(n * 3).fill(NaN), arm: new Float32Array(n), faces: new Int16Array(n).fill(-1), faceArea: new Float32Array(n),
    aes: new Float32Array(n).fill(NaN), util: new Uint8Array(n),
  };
}

export function hash(i: number, salt = 0): number {
  let x = (Math.imul(i ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(salt + 0x632be5ab, 0xc2b2ae35)) >>> 0;
  x ^= x >>> 16; x = Math.imul(x, 0x7feb352d) >>> 0;
  x ^= x >>> 15; x = Math.imul(x, 0x846ca68b) >>> 0;
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}
/** roughly normal, mean 0, sd 1 */
function gauss(i: number, salt: number) {
  return (hash(i, salt) + hash(i, salt + 1) + hash(i, salt + 2) + hash(i, salt + 3) - 2) * 1.73;
}

export interface Ring { year: number; r: number; count: number; label: number }
export interface Shape { pos: Float32Array; rings: Ring[]; centre: [number, number, number]; extent: number; delays: Float32Array }

function yearOf(t: number) { return new Date(t).getFullYear(); }

/** Year boundaries over the stars (sorted by time): first index of each year. */
export function years(m: Model): { year: number; start: number; count: number }[] {
  const out: { year: number; start: number; count: number }[] = [];
  let cur = NaN;
  for (let i = 0; i < m.n; i++) {
    const t = m.time[i];
    const y = t === t ? yearOf(t) : cur === cur ? cur : 1970;
    if (y !== cur) { out.push({ year: y, start: i, count: 0 }); cur = y; }
    out[out.length - 1].count++;
  }
  return out;
}

function weightOf(m: Model, i: number) {
  const f = m.flags[i];
  if (f & PhotoFlag.video) return 0.3;
  if (m.util[i]) return 0.55;
  return 1;
}

/** the radius of rank position u (0..1) in the galaxy */
function galaxyR(u: number) { return R * (0.03 + 0.97 * Math.pow(u, 0.8)); }

/** the galaxy (or one of several, centred at cx with radius scale s, over a subset) */
function* spiral(m: Model, pos: Float32Array, subset: Uint32Array | null, cx: number, s: number, rings: Ring[] | null): Gen<void> {
  // (a plain loop: Uint32Array.from with a mapping function took ~6 ms over 40k stars)
  let list = subset;
  if (!list) { list = new Uint32Array(m.n); for (let i = 0; i < m.n; i++) list[i] = i; }
  const n = list.length;
  if (!n) return;
  // ranks with a gap at each new year
  let yearsSeen = 0, prevY = NaN;
  const yr = new Int32Array(n);
  for (let k = 0; k < n; k++) {
    const t = m.time[list[k]];
    const y = t === t ? yearOf(t) : prevY;
    if (y !== prevY) { if (k > 0) yearsSeen++; prevY = y; }
    yr[k] = yearsSeen;
    if (Y(k)) { yield; began(); }
  }
  const gap = Math.max(4, n * 0.0045);
  const total = n + yearsSeen * gap;
  let ringStart = 0;
  for (let k = 0; k < n; k++) {
    const i = list[k];
    const u = (k + yr[k] * gap + 0.5) / total;
    const r = galaxyR(u) * s + (hash(i, 3) - 0.5) * 0.7 * s;
    const th = m.arm[i] * Math.PI * 2 + TWIST * (r / (R * s));
    const bulge = 1 + 9 * Math.exp(-Math.pow(r / (R * s * 0.11), 2));
    pos[i * 4] = cx + Math.cos(th) * r;
    pos[i * 4 + 1] = gauss(i, 11) * (0.9 + 0.6 * (r / (R * s))) * bulge * s;
    pos[i * 4 + 2] = Math.sin(th) * r;
    pos[i * 4 + 3] = weightOf(m, i);
    if (rings && (k === n - 1 || yr[k + 1] !== yr[k])) {
      const t = m.time[list[ringStart]];
      const count = k - ringStart + 1;
      const uIn = (ringStart + yr[k] * gap) / total, uOut = (k + 1 + yr[k] * gap) / total;
      rings.push({ year: t === t ? yearOf(t) : 0, r: galaxyR((k + 1 + yr[k] * gap + gap / 2) / total) * s, count, label: galaxyR((uIn + uOut) / 2) * s });
      ringStart = k + 1;
    }
    if (Y(k)) { yield; began(); }
  }
}

export function* galaxy(m: Model): Gen<Shape> {
  const pos = new Float32Array(m.n * 4);
  const rings: Ring[] = [];
  yield* spiral(m, pos, null, 0, 1, rings);
  return { pos, rings, centre: [0, 0, 0], extent: R, delays: yield* radialDelays(m, pos) };
}

export function* favourites(m: Model): Gen<Shape> {
  const g = yield* galaxy(m);
  for (let i = 0; i < m.n; i++) {
    const fav = (m.flags[i] & PhotoFlag.favorite) !== 0;
    g.pos[i * 4 + 3] = fav ? 1.25 : 0;
    if (fav) g.pos[i * 4 + 1] += 2.5;
  }
  return g;
}

export function* seasons(m: Model): Gen<Shape> {
  const pos = new Float32Array(m.n * 4);
  const ys = years(m);
  const max = Math.max(1, ...ys.map((y) => y.count));
  // radial room per year: more photos, a wider band
  const widths = ys.map((y) => 0.25 + 0.75 * Math.sqrt(y.count / max));
  const sum = widths.reduce((a, b) => a + b, 0);
  const inner = R * 0.12, span = R * 0.95 - inner;
  const rings: Ring[] = [];
  let r0 = inner;
  for (let k = 0; k < ys.length; k++) {
    const y = ys[k];
    const w = (widths[k] / sum) * span;
    const j0 = new Date(y.year, 0, 1).getTime(), j1 = new Date(y.year + 1, 0, 1).getTime();
    for (let i = y.start; i < y.start + y.count; i++) {
      const t = m.time[i];
      const f = t === t ? (t - j0) / (j1 - j0) : hash(i, 5);
      const th = -Math.PI / 2 + f * Math.PI * 2;
      const r = r0 + w * (0.08 + 0.84 * f) + (hash(i, 7) - 0.5) * w * 0.5;
      pos[i * 4] = Math.cos(th) * r;
      pos[i * 4 + 1] = gauss(i, 13) * (0.6 + Math.min(3, y.count / 2500));
      pos[i * 4 + 2] = Math.sin(th) * r;
      pos[i * 4 + 3] = weightOf(m, i);
      if (Y(i)) { yield; began(); }
    }
    rings.push({ year: y.year, r: r0 + w, count: y.count, label: r0 + w * 0.5 });
    r0 += w;
  }
  return { pos, rings, centre: [0, 0, 0], extent: R, delays: yield* radialDelays(m, pos) };
}

export function* places(m: Model): Gen<Shape & { located: number }> {
  const pos = new Float32Array(m.n * 4);
  const K = 2; // world units per degree
  const cells = new Map<number, number[]>();
  let located = 0;
  for (let i = 0; i < m.n; i++) {
    const la = m.lat[i], lo = m.lon[i];
    if (!(la === la) || (la === 0 && lo === 0)) continue;
    located++;
    const key = Math.round(la * 4) * 4000 + Math.round(lo * 4);
    let c = cells.get(key);
    if (!c) cells.set(key, (c = []));
    c.push(i);
    if (Y(i)) { yield; began(); }
  }
  let best = 0, cx = 0, cz = 0;
  for (const list of cells.values()) {
    let sx = 0, sz = 0;
    for (const i of list) { sx += m.lon[i]; sz += m.lat[i]; }
    const X = (sx / list.length) * K, Z = -(sz / list.length) * K;
    // a ball per place: the k-th photo at radius ∝ cbrt(k) along a Fibonacci spiral
    for (let k = 0; k < list.length; k++) {
      const i = list[k];
      const rr = 0.62 * Math.cbrt(k + 1);
      const yy = 1 - (2 * (k + 0.5)) / list.length;
      const ring = Math.sqrt(Math.max(0, 1 - yy * yy));
      const th = k * 2.399963;
      const jitter = Math.min(1.5, 0.4 * Math.sqrt(list.length));
      pos[i * 4] = X + Math.cos(th) * ring * rr + (hash(i, 21) - 0.5) * jitter;
      pos[i * 4 + 1] = yy * rr * 0.7;
      pos[i * 4 + 2] = Z + Math.sin(th) * ring * rr + (hash(i, 22) - 0.5) * jitter;
      pos[i * 4 + 3] = weightOf(m, i);
      if (Y(k)) { yield; began(); }
    }
    if (list.length > best) { best = list.length; cx = X; cz = Z; }
    if (over()) { yield; began(); }
  }
  // photos without a place: a faint halo around the world, by time
  for (let i = 0; i < m.n; i++) {
    const la = m.lat[i], lo = m.lon[i];
    if (la === la && !(la === 0 && lo === 0)) continue;
    const th = (i / Math.max(1, m.n)) * Math.PI * 2 * 3 + hash(i, 23) * 0.2;
    const r = 400 + hash(i, 24) * 30;
    pos[i * 4] = Math.cos(th) * r;
    pos[i * 4 + 1] = -30 + gauss(i, 25) * 6;
    pos[i * 4 + 2] = Math.sin(th) * r * 0.5;
    pos[i * 4 + 3] = 0;
    if (Y(i)) { yield; began(); }
  }
  const delays = new Float32Array(m.n);
  for (let i = 0; i < m.n; i++) { delays[i] = hash(i, 31); if (Y(i)) { yield; began(); } }
  return { pos, rings: [], centre: [cx, 0, cz], extent: 160, delays, located };
}

export function* colour(m: Model): Gen<Shape> {
  const pos = new Float32Array(m.n * 4);
  for (let i = 0; i < m.n; i++) {
    let r = m.mean[i * 3], g = m.mean[i * 3 + 1], b = m.mean[i * 3 + 2];
    if (!(r === r)) { r = g = b = 0.5; }
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
    let h = 0;
    if (d > 1e-5) h = mx === r ? ((g - b) / d + 6) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h /= 6;
    const s = d / Math.max(1e-5, 1 - Math.abs(2 * l - 1));
    const sat = Math.min(1, Math.pow(Math.min(1, s * 1.15), 0.7));
    const th = h * Math.PI * 2 + (hash(i, 41) - 0.5) * 0.03;
    const rad = (0.06 + 0.94 * sat) * R * 0.85 + (hash(i, 42) - 0.5) * 2;
    pos[i * 4] = Math.cos(th) * rad;
    pos[i * 4 + 1] = (l - 0.5) * R * 1.1 + (hash(i, 43) - 0.5) * 1.5;
    pos[i * 4 + 2] = Math.sin(th) * rad;
    pos[i * 4 + 3] = weightOf(m, i);
    if (Y(i)) { yield; began(); }
  }
  return { pos, rings: [], centre: [0, 0, 0], extent: R, delays: yield* radialDelays(m, pos) };
}

export function* people(m: Model): Gen<Shape & { withFaces: number; known: number }> {
  const pos = new Float32Array(m.n * 4);
  const a: number[] = [], b: number[] = [];
  let known = 0;
  for (let i = 0; i < m.n; i++) {
    if (m.faces[i] >= 0) known++;
    if (m.faces[i] > 0 && m.faceArea[i] > 0.012) a.push(i); else b.push(i);
  }
  yield* spiral(m, pos, Uint32Array.from(a), -R * 0.62, 0.55, null);
  yield* spiral(m, pos, Uint32Array.from(b), R * 0.62, 0.55, null);
  for (let i = 0; i < m.n; i++) if (m.faces[i] < 0) pos[i * 4 + 3] *= 0.35;
  const d = new Float32Array(m.n);
  for (let i = 0; i < m.n; i++) { d[i] = hash(i, 51) * 0.5 + 0.5 * Math.min(1, Math.hypot(pos[i * 4] - (pos[i * 4] < 0 ? -R * 0.62 : R * 0.62), pos[i * 4 + 2]) / (R * 0.55)); if (Y(i)) { yield; began(); } }
  return { pos, rings: [], centre: [0, 0, 0], extent: R * 1.2, delays: d, withFaces: a.length, known };
}

function* radialDelays(m: Model, pos: Float32Array): Gen<Float32Array> {
  const d = new Float32Array(m.n);
  for (let i = 0; i < m.n; i++) { d[i] = 0.7 * Math.min(1, Math.hypot(pos[i * 4], pos[i * 4 + 2]) / R) + 0.3 * hash(i, 61); if (Y(i)) { yield; began(); } }
  return d;
}

/** the star's size in world units (aesthetics make good pictures a little larger) */
export function sizeOf(m: Model, i: number) {
  const a = m.aes[i];
  return 0.9 * (a === a ? 1 + 0.28 * Math.max(-1, Math.min(1, a)) : 1);
}
