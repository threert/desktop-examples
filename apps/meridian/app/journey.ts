// The journey through the photos: stays ("visits": consecutive photos within ~30 km), the moves
// between them, the home regions (where the most distinct days were photographed) and the trips
// (runs of days away from home).
import type { Model } from "./data.ts";
import { angle, EARTH_KM } from "./geo.ts";

export interface Visit {
  /** range in model.placed */
  from: number;
  to: number;
  start: number;
  end: number;
  pos: [number, number, number];
  count: number;
}

export interface Move { a: number; b: number; km: number }

export interface Trip {
  start: number;
  end: number;
  /** range in model.placed */
  from: number;
  to: number;
  count: number;
  /** visits (indices into journey.visits) */
  visits: number[];
  /** farthest distance from home, km */
  reach: number;
  km: number;
  days: number;
}

export interface Journey {
  visits: Visit[];
  /** visit index for each placed photo */
  visitOf: Uint32Array;
  moves: Move[];
  homes: [number, number, number][];
  trips: Trip[];
}

const STAY_KM = 30;
const COS_STAY = Math.cos(STAY_KM / EARTH_KM);
const HOME_KM = 90;
const DAY = 86400e3;

export function buildJourney(m: Model): Journey {
  const P = m.placed;
  const visits: Visit[] = [];
  const visitOf = new Uint32Array(P.length);
  let cur: Visit | null = null;
  let sx = 0, sy = 0, sz = 0;
  const c: [number, number, number] = [0, 0, 0];
  for (let j = 0; j < P.length; j++) {
    const k = P[j];
    const x = m.pos[k * 3], y = m.pos[k * 3 + 1], z = m.pos[k * 3 + 2];
    if (cur) {
      const l = Math.hypot(sx, sy, sz);
      c[0] = sx / l; c[1] = sy / l; c[2] = sz / l;
      if (c[0] * x + c[1] * y + c[2] * z < COS_STAY) { cur.pos = [c[0], c[1], c[2]]; cur = null; }
    }
    if (!cur) {
      cur = { from: j, to: j + 1, start: m.time[k], end: m.time[k], pos: [x, y, z], count: 0 };
      visits.push(cur);
      sx = sy = sz = 0;
    }
    sx += x; sy += y; sz += z;
    cur.to = j + 1; cur.end = m.time[k]; cur.count++;
    visitOf[j] = visits.length - 1;
  }
  if (cur) { const l = Math.hypot(sx, sy, sz) || 1; cur.pos = [sx / l, sy / l, sz / l]; }
  dropGlitches(visits, visitOf);

  const moves: Move[] = [];
  for (let i = 1; i < visits.length; i++) moves.push({ a: i - 1, b: i, km: angle(visits[i - 1].pos, visits[i].pos) * EARTH_KM });

  // home regions: stays grouped within HOME_KM, ranked by distinct days photographed
  const groups: { pos: [number, number, number]; sum: [number, number, number]; days: Set<number> }[] = [];
  const cosHome = Math.cos(HOME_KM / EARTH_KM);
  for (const v of visits) {
    let g = groups.find((g) => g.pos[0] * v.pos[0] + g.pos[1] * v.pos[1] + g.pos[2] * v.pos[2] > cosHome);
    if (!g) { g = { pos: [...v.pos], sum: [0, 0, 0], days: new Set() }; groups.push(g); }
    for (let j = v.from; j < v.to; j++) g.days.add(Math.floor(m.time[P[j]] / DAY));
    g.sum[0] += v.pos[0] * v.count; g.sum[1] += v.pos[1] * v.count; g.sum[2] += v.pos[2] * v.count;
  }
  groups.sort((a, b) => b.days.size - a.days.size);
  const allDays = new Set<number>();
  for (let j = 0; j < P.length; j++) allDays.add(Math.floor(m.time[P[j]] / DAY));
  const homes = groups
    .filter((g, i) => i === 0 || (g.days.size >= 40 && g.days.size >= allDays.size * 0.06))
    .map((g) => { const l = Math.hypot(...g.sum) || 1; return [g.sum[0] / l, g.sum[1] / l, g.sum[2] / l] as [number, number, number]; });

  const awayKm = (v: Visit) => Math.min(...homes.map((h) => angle(h, v.pos) * EARTH_KM));
  const trips: Trip[] = [];
  let t: Trip | null = null;
  const close = () => {
    if (!t) return;
    t.days = Math.max(1, Math.round((t.end - t.start) / DAY + 0.5));
    if (t.count >= 12 && (t.end - t.start > DAY * 0.7 || t.reach > 300)) trips.push(t);
    t = null;
  };
  visits.forEach((v, i) => {
    const away = awayKm(v);
    if (away <= HOME_KM) { close(); return; }
    if (t && v.start - t.end > 4 * DAY) close();
    if (!t) t = { start: v.start, end: v.end, from: v.from, to: v.to, count: 0, visits: [], reach: 0, km: 0, days: 0 };
    if (t.visits.length) t.km += angle(visits[t.visits[t.visits.length - 1]].pos, v.pos) * EARTH_KM;
    t.visits.push(i);
    t.end = v.end; t.to = v.to; t.count += v.count;
    t.reach = Math.max(t.reach, away);
  });
  close();
  return { visits, visitOf, moves, homes, trips };
}

/**
 * A stay of one or two photos far away between two stays at the same place, all within a day, is a
 * GPS glitch (a fix from the wrong side of the world), not a trip: fold it into its neighbours.
 */
function dropGlitches(visits: Visit[], visitOf: Uint32Array) {
  const cos = Math.cos(STAY_KM / EARTH_KM), far = Math.cos(300 / EARTH_KM);
  const d = (a: Visit, b: Visit) => a.pos[0] * b.pos[0] + a.pos[1] * b.pos[1] + a.pos[2] * b.pos[2];
  for (let i = 1; i + 1 < visits.length; i++) {
    const a = visits[i - 1], v = visits[i], b = visits[i + 1];
    if (v.count > 2 || b.start - a.end > DAY || d(a, b) < cos || d(a, v) > far) continue;
    // a + v + b become one stay at a's place
    a.to = b.to; a.end = b.end; a.count += v.count + b.count;
    visits.splice(i, 2);
    i--;
  }
  // re-index photos to stays
  visits.forEach((v, k) => { for (let j = v.from; j < v.to; j++) visitOf[j] = k; });
}

/** the visit at or before time `ms` (binary search), -1 before the first */
export function visitAt(j: Journey, ms: number): number {
  let lo = 0, hi = j.visits.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (j.visits[mid].start <= ms) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}
