// The curator: which rooms the museum has (one per year, "earlier" for the sparse first years,
// trips as side rooms when there is space) and, for each, its pictures ranked best first.
//
// Two passes. The first is instant, from the library's columns alone (favourites, edits, Live and
// Portrait photos, spread over the year's events). The second asks Vision (aesthetics, feature
// prints, faces) about a pool of candidates per room and re-ranks: no utility pictures, near
// duplicates removed by feature-print distance, a balance of people and places, at most a few
// pictures from one event. Vision's answers are cached per asset (desktop cache), so later
// launches re-rank instantly and only look at new photos.
import { PhotoFlag, type PhotoAnalysis } from "../../../packages/shell/index.ts";
import type { Source, Album } from "./source.ts";

export interface Exhibit {
  key: string;
  /** "2019", "earlier", a trip's title */
  title: string;
  kind: "year" | "earlier" | "trip" | "half";
  year: number;
  start: number; end: number;
  /** library indices, best first */
  ranked: number[];
  /** candidates in the room's pool (for the analysis pass) */
  pool: Uint32Array;
  /** the photos the room draws from */
  members: number;
  analysed: boolean;
}

export interface Scores {
  aesthetics: number; utility: number; faces: number; faceArea: number;
  /** unit-length feature print, int8 */
  fp: Int8Array | null;
}

const ROOMS = 12;
const POOL = 150;
const MIN_YEAR = 40;

const yearOf = (t: number) => new Date(t).getFullYear();

function prescore(src: Source, i: number, r: number): number {
  const f = src.flags[i];
  let s = r * 0.15;
  if (f & PhotoFlag.favorite) s += 2;
  if (f & PhotoFlag.edited) s += 0.45;
  if (f & PhotoFlag.portrait) s += 0.25;
  if (f & PhotoFlag.hdr) s += 0.1;
  if (f & PhotoFlag.live) s += 0.1;
  if (f & PhotoFlag.burst) s -= 0.6;
  if (f & PhotoFlag.panorama) s += 0.2;
  if (src.lat[i] === src.lat[i]) s += 0.15;
  const mp = (src.width[i] * src.height[i]) / 1e6;
  if (mp < 1.5) s -= 0.8;
  return s;
}

function hash(i: number) {
  let x = (i + 1) * 2654435761;
  x ^= x >>> 15; x = Math.imul(x, 2246822519); x ^= x >>> 13;
  return (x >>> 0) / 4294967296;
}

/** events: runs of photos less than 3 h apart, within one day (a long trip is many events) */
function events(src: Source, list: number[]): Int32Array {
  const ev = new Int32Array(src.count).fill(-1);
  let e = 0, last = -Infinity, lastDay = "";
  for (const i of list) {
    const d = new Date(src.time[i]);
    const day = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
    if (src.time[i] - last > 3 * 3600e3 || day !== lastDay) e++;
    ev[i] = e;
    last = src.time[i];
    lastDay = day;
  }
  return ev;
}

/** The rooms and their instant ranking. */
export function planExhibits(src: Source, albums: Album[]): { exhibits: Exhibit[]; event: Int32Array } {
  const cand = Array.from(src.candidates()).filter((i) => src.time[i] === src.time[i] && src.width[i] > 0 && src.height[i] > 0)
    .filter((i) => { const a = src.width[i] / src.height[i]; return a > 0.3 && a < 4; });
  cand.sort((a, b) => src.time[a] - src.time[b]);
  const event = events(src, cand);
  const byYear = new Map<number, number[]>();
  for (const i of cand) { const y = yearOf(src.time[i]); if (!byYear.has(y)) byYear.set(y, []); byYear.get(y)!.push(i); }
  const years = [...byYear.keys()].sort((a, b) => a - b);

  type Group = { title: string; kind: Exhibit["kind"]; year: number; list: number[] };
  let groups: Group[] = [];
  let earlier: number[] = [];
  let k = 0;
  // sparse first years become one "earlier" room
  while (k < years.length - 1 && byYear.get(years[k])!.length < MIN_YEAR) earlier = earlier.concat(byYear.get(years[k++])!);
  if (earlier.length) groups.push({ title: "earlier", kind: "earlier", year: years[0], list: earlier });
  for (; k < years.length; k++) groups.push({ title: String(years[k]), kind: "year", year: years[k], list: byYear.get(years[k])! });
  while (groups.length > ROOMS) {
    // too many years: fold the oldest into "earlier"
    const [a, b] = groups;
    groups.splice(0, 2, { title: "earlier", kind: "earlier", year: a.year, list: a.list.concat(b.list) });
  }

  // trips as side rooms: your albums that span a few days to a few weeks
  if (groups.length < ROOMS && albums.length) {
    const inCand = new Uint8Array(src.count);
    for (const i of cand) inCand[i] = 1;
    const found = albums
      .filter((a) => a.kind === "album" && a.start != null && a.end != null && a.end - a.start < 50 * 86400e3 && a.end - a.start > 18 * 3600e3)
      .map((a) => ({ a, list: Array.from(a.members).filter((i) => inCand[i]) }))
      .filter((t) => t.list.length >= 24)
      .sort((x, y) => y.list.length - x.list.length);
    // albums overlap (a trip and a day of it, two people's albums of one trip): the larger claims
    // its photos first; an album mostly inside a trip already taken is that trip again
    const claimed = new Uint8Array(src.count);
    const trips: { a: Album; list: number[] }[] = [];
    for (const t of found) {
      if (trips.length >= ROOMS - groups.length) break;
      const own = t.list.filter((i) => !claimed[i]);
      if (own.length < 24 || own.length < t.list.length * 0.6) continue;
      for (const i of own) claimed[i] = 1;
      trips.push({ a: t.a, list: own });
    }
    for (const t of trips) {
      t.list.sort((a, b) => src.time[a] - src.time[b]);
      groups.push({ title: t.a.title, kind: "trip", year: yearOf(src.time[t.list[0]]), list: t.list });
    }
    groups.sort((a, b) => src.time[a.list[0]] - src.time[b.list[0]] || (a.kind === "trip" ? 1 : -1));
  }
  // still room to spare: split the fullest years into halves
  while (groups.length < ROOMS) {
    let best = -1;
    groups.forEach((g, gi) => { if (g.kind === "year" && g.list.length >= 2 * MIN_YEAR && (best < 0 || g.list.length > groups[best].list.length)) best = gi; });
    if (best < 0) break;
    const g = groups[best];
    const mid = g.list.length >> 1;
    groups.splice(best, 1,
      { title: `${g.title}`, kind: "half", year: g.year, list: g.list.slice(0, mid) },
      { title: `${g.title}`, kind: "half", year: g.year, list: g.list.slice(mid) });
  }

  // a photo hangs once: trip rooms take theirs out of the year rooms
  const inTrip = new Uint8Array(src.count);
  for (const g of groups) if (g.kind === "trip") for (const i of g.list) inTrip[i] = 1;

  const exhibits: Exhibit[] = groups.map((g) => {
    const list = g.kind === "trip" ? g.list : g.list.filter((i) => !inTrip[i]);
    return {
      key: `${g.kind}:${g.title}:${src.time[list[0]] ?? 0}`, title: g.title, kind: g.kind, year: g.year,
      start: src.time[list[0]] ?? 0, end: src.time[list[list.length - 1]] ?? 0,
      ranked: [], pool: poolOf(src, list, event, POOL), members: list.length, analysed: false,
    };
  });
  for (const e of exhibits) e.ranked = quickRank(src, e.pool, event);
  return { exhibits, event };
}

/** The candidates worth asking Vision about: favourites, then the best of each event, spread over time. */
function poolOf(src: Source, list: number[], event: Int32Array, max: number): Uint32Array {
  const byEvent = new Map<number, number[]>();
  for (const i of list) { const e = event[i]; if (!byEvent.has(e)) byEvent.set(e, []); byEvent.get(e)!.push(i); }
  const lanes = [...byEvent.values()].map((l) => l.sort((a, b) => prescore(src, b, hash(b)) - prescore(src, a, hash(a))));
  const out: number[] = [];
  const seen = new Set<number>();
  // favourites first (capped), then round-robin over events, best of each first
  for (const i of list) if (src.flags[i] & PhotoFlag.favorite && out.length < max * 0.5) { out.push(i); seen.add(i); }
  for (let round = 0; out.length < max; round++) {
    let any = false;
    for (const lane of lanes) {
      if (round < lane.length) {
        any = true;
        const i = lane[round];
        if (!seen.has(i)) { out.push(i); seen.add(i); if (out.length >= max) break; }
      }
    }
    if (!any) break;
  }
  return Uint32Array.from(out);
}

/** Before Vision: by prescore, at most two per event. */
function quickRank(src: Source, pool: Uint32Array, event: Int32Array): number[] {
  const list = Array.from(pool).sort((a, b) => prescore(src, b, hash(b)) - prescore(src, a, hash(a)));
  const perEvent = new Map<number, number>();
  const out: number[] = [];
  for (const i of list) {
    const c = perEvent.get(event[i]) ?? 0;
    if (c >= 2) continue;
    perEvent.set(event[i], c + 1);
    out.push(i);
  }
  return out;
}

/** With Vision's scores: aesthetics + favourites, no utility pictures, no near duplicates, people/places balance. */
export function visionRank(src: Source, pool: Uint32Array, event: Int32Array, scores: (i: number) => Scores | undefined, trip: boolean,
  stats?: { utility: number; similar: number; people: number; kept: number }): number[] {
  const all = Array.from(pool).map((i) => {
    const s = scores(i);
    let v = s && s.aesthetics === s.aesthetics ? s.aesthetics : 0;
    if (src.flags[i] & PhotoFlag.favorite) v += 0.75;
    if (src.flags[i] & PhotoFlag.edited) v += 0.12;
    if (src.flags[i] & PhotoFlag.burst) v -= 0.2;
    if ((src.width[i] * src.height[i]) / 1e6 < 1.5) v -= 0.4;
    // a face that fills a sliver of the frame is a crowd or a passer-by: neither portrait nor view
    return { i, v, s, people: !!s && s.faces > 0 && s.faceArea > 0.012 };
  });
  const items = all.filter((x) => !x.s || !x.s.utility).sort((a, b) => b.v - a.v);
  const out: typeof items = [];
  const taken = new Set<number>();
  const perEvent = new Map<number, number>();
  let people = 0;
  for (const x of items) {
    if (out.length >= 40) break;
    // (a person let in early, below, comes round again here)
    if (taken.has(x.i)) continue;
    const c = perEvent.get(event[x.i]) ?? 0;
    if (c >= (trip ? 6 : 3)) continue;
    // balance: keep people between about a third and two thirds of the room
    const share = out.length ? people / out.length : 0.5;
    if (out.length >= 4 && x.people && share > 0.62) continue;
    if (out.length >= 4 && !x.people && share < 0.3 && items.some((y) => y.people && !out.includes(y))) {
      // let a person through first if one is close behind
      const alt = items.find((y) => y.people && !taken.has(y.i) && y.v > x.v - 0.35 && (perEvent.get(event[y.i]) ?? 0) < (trip ? 6 : 3));
      if (alt && !tooClose(alt, out)) { out.push(alt); taken.add(alt.i); people++; perEvent.set(event[alt.i], (perEvent.get(event[alt.i]) ?? 0) + 1); }
    }
    if (tooClose(x, out)) { if (stats) stats.similar++; continue; }
    out.push(x);
    taken.add(x.i);
    if (x.people) people++;
    perEvent.set(event[x.i], c + 1);
  }
  if (stats) { stats.utility = all.length - items.length; stats.people = people; stats.kept = out.length; }
  return out.map((x) => x.i);
}

function tooClose(x: { s?: Scores }, picked: { s?: Scores }[]): boolean {
  const a = x.s?.fp;
  if (!a) return false;
  let aa = 0;
  for (let d = 0; d < a.length; d++) aa += a[d] * a[d];
  for (const y of picked) {
    const b = y.s?.fp;
    if (!b) continue;
    let dot = 0, bb = 0;
    for (let d = 0; d < a.length; d++) { dot += a[d] * b[d]; bb += b[d] * b[d]; }
    // cosine similarity above ~0.9 is the same moment twice
    if (dot > 0.9 * Math.sqrt(aa * bb)) return true;
  }
  return false;
}

/** The four atrium pieces: the best of all, from different rooms, landscapes preferred. */
export function pickHeroes(src: Source, exhibits: Exhibit[], scores: (i: number) => Scores | undefined): number[] {
  const all: { i: number; v: number; room: number }[] = [];
  exhibits.forEach((e, room) => e.ranked.slice(0, 6).forEach((i, k) => {
    const s = scores(i);
    const a = src.width[i] / src.height[i];
    let v = (s && s.aesthetics === s.aesthetics ? s.aesthetics : 0) + (src.flags[i] & PhotoFlag.favorite ? 0.6 : 0) - k * 0.05;
    if (a < 1.2 || a > 2.4) v -= 0.6;
    if (s && s.faces > 0 && s.faceArea > 0.05) v -= 0.15;
    all.push({ i, v, room });
  }));
  all.sort((a, b) => b.v - a.v);
  const out: number[] = [];
  const used = new Set<number>();
  for (const x of all) { if (used.has(x.room)) continue; used.add(x.room); out.push(x.i); if (out.length === 4) break; }
  return out;
}

// --------------------------------------------------------------------------------- score cache

export class ScoreCache {
  private map = new Map<string, Scores>();
  dirty = false;
  constructor(private read: () => ArrayBuffer | null, private write: (b: ArrayBuffer) => boolean) {
    const buf = read();
    if (!buf) return;
    try {
      const dv = new DataView(buf);
      const jsonLen = dv.getUint32(0, true);
      const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, jsonLen))) as { v: number; dim: number; ids: string[]; a: number[]; u: number[]; f: number[]; fa: number[] };
      if (head.v !== 1) return;
      let off = (4 + jsonLen + 7) & ~7;
      head.ids.forEach((id, k) => {
        const fp = head.dim ? new Int8Array(buf.slice(off + k * head.dim, off + (k + 1) * head.dim)) : null;
        this.map.set(id, { aesthetics: head.a[k] ?? NaN, utility: head.u[k], faces: head.f[k], faceArea: head.fa[k], fp });
      });
    } catch { this.map.clear(); }
  }
  get(id: string) { return this.map.get(id); }
  has(id: string) { return this.map.has(id); }
  get size() { return this.map.size; }
  add(ids: string[], a: PhotoAnalysis) {
    const dim = a.featurePrint?.dim ?? 0;
    ids.forEach((id, k) => {
      if (!a.ok[k]) { this.map.set(id, { aesthetics: NaN, utility: 0, faces: 0, faceArea: 0, fp: null }); return; }
      let fp: Int8Array | null = null;
      if (dim) {
        const v = a.featurePrint!.data.subarray(k * dim, (k + 1) * dim);
        let n = 0;
        for (let d = 0; d < dim; d++) n += v[d] * v[d];
        n = Math.sqrt(n) || 1;
        fp = new Int8Array(dim);
        for (let d = 0; d < dim; d++) fp[d] = Math.max(-127, Math.min(127, Math.round((v[d] / n) * 127)));
      }
      this.map.set(id, { aesthetics: a.aesthetics?.[k] ?? NaN, utility: a.utility?.[k] ?? 0, faces: a.faces?.[k] ?? 0, faceArea: a.faceArea?.[k] ?? 0, fp });
    });
    this.dirty = true;
  }
  save() {
    if (!this.dirty) return;
    // one feature-print size per file: the newest one's (scores of another size, from another
    // Vision revision or another library, are dropped and scored again when needed)
    let dim = 0;
    for (const v of this.map.values()) if (v.fp) dim = v.fp.length;
    for (const [id, v] of this.map) if (v.fp && v.fp.length !== dim) this.map.delete(id);
    const ids = [...this.map.keys()];
    const vals = ids.map((id) => this.map.get(id)!);
    const head = new TextEncoder().encode(JSON.stringify({ v: 1, dim, ids, a: vals.map((v) => (v.aesthetics === v.aesthetics ? +v.aesthetics.toFixed(4) : null)), u: vals.map((v) => v.utility), f: vals.map((v) => v.faces), fa: vals.map((v) => +v.faceArea.toFixed(4)) }));
    const off = (4 + head.length + 7) & ~7;
    const out = new Uint8Array(off + ids.length * dim);
    new DataView(out.buffer).setUint32(0, head.length, true);
    out.set(head, 4);
    vals.forEach((v, k) => { if (v.fp && dim) out.set(new Uint8Array(v.fp.buffer, v.fp.byteOffset, dim), off + k * dim); });
    if (this.write(out.buffer)) this.dirty = false;
  }
}
