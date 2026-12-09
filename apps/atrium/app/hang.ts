// Hanging: which of a room's ranked pictures fit its walls, and where each goes. Pictures hang in
// one line at eye level in time order around the room (clockwise from the entrance), each framed
// with a white mat, sized by its aspect; the room's best picture is hung larger. The split of the
// line over the walls' solid spans minimises the fullest span (a small linear partition).
import { type Plan, type Room, type Wall, RING } from "./plan.ts";

export interface Placement {
  /** library index */
  index: number;
  room: number;
  wall: Wall;
  /** centre along the wall face, and height */
  t: number; y: number;
  /** the picture itself, m */
  w: number; h: number;
  /** mat border and frame molding, m */
  mat: number; frame: number;
  /** world position of the picture's centre (on the wall face) */
  x: number; z: number;
  /** order in the room (time order) and overall */
  k: number; serial: number;
  feature: boolean;
  hero: boolean;
}

export const FRAME = 0.032;
/** between frames: room for the placard (0.12 + 0.21 m) and air either side of it */
const GAP = 0.62;
const MARGIN = 0.4;
const CENTER_Y = 1.55;
const FEATURE = 1.42;

function size(aspect: number, scale: number): [number, number] {
  let w: number, h: number;
  if (aspect >= 1.15) { h = 0.86 * scale; w = h * aspect; if (w > 2.1 * scale) { w = 2.1 * scale; h = w / aspect; } }
  else if (aspect <= 0.87) { h = 1.1 * scale; w = h * aspect; }
  else { h = 0.96 * scale; w = h * aspect; }
  return [w, h];
}
const matOf = (w: number, h: number) => 0.07 + 0.07 * Math.min(w, h);
const outer = (w: number, h: number) => w + 2 * (matOf(w, h) + FRAME);

/** the walls of a gallery in walking order: starting right after the door you come in by */
function wallOrder(plan: Plan, room: Room): Wall[] {
  const prevCell = RING[(room.ring + RING.length - 1) % RING.length];
  const prev = plan.cellRoom[prevCell[1]][prevCell[0]];
  const order = ["n", "e", "s", "w"];
  let start = 0;
  room.walls.forEach((w, i) => { if (w.doors.some((d) => { const door = plan.doors[d.door]; return door.a === prev || door.b === prev; })) start = i; });
  // the entrance wall's span right of the door comes first, so begin with that wall
  return order.map((_, i) => room.walls[(start + i) % 4]);
}

interface Span { wall: Wall; t0: number; t1: number; usable: number }

/**
 * Hang a gallery: `ranked` are library indices, best first; `aspect(i)` their width/height.
 * `time(i)` orders the line. Returns as many as fit (at most `max`).
 */
export function hangGallery(plan: Plan, room: Room, ranked: number[], aspect: (i: number) => number, time: (i: number) => number, max = 24): Placement[] {
  const walls = wallOrder(plan, room);
  const spans: Span[] = [];
  for (const w of walls) {
    // the entrance wall: the span right of the door first, then the one left of it at the end
    for (const s of w.spans) spans.push({ wall: w, t0: s.t0 + MARGIN, t1: s.t1 - MARGIN, usable: s.t1 - s.t0 - 2 * MARGIN });
  }
  // rotate so the first span is the one right of the entrance door
  const first = spans.findIndex((s) => s.wall === walls[0] && s.t0 > (walls[0].doors[0]?.t ?? -1));
  const ordered = first > 0 ? spans.slice(first).concat(spans.slice(0, first)) : spans;
  const usable = ordered.filter((s) => s.usable > 0.9);

  let best: { picks: number[]; split: number[] } | null = null;
  for (let K = Math.min(max, ranked.length); K >= 1; K--) {
    const picks = ranked.slice(0, K);
    const featured = picks[0];
    const line = picks.slice().sort((a, b) => time(a) - time(b));
    const widths = line.map((i) => { const [w, h] = size(aspect(i), i === featured ? FEATURE : 1); return outer(w, h); });
    const split = partition(widths, usable.map((s) => s.usable));
    if (split) { best = { picks: line, split }; break; }
  }
  if (!best) return [];
  const out: Placement[] = [];
  let k = 0;
  const featured = ranked[0];
  usable.forEach((s, si) => {
    const from = best!.split[si], to = best!.split[si + 1];
    const group = best!.picks.slice(from, to);
    if (!group.length) return;
    const sizes = group.map((i) => size(aspect(i), i === featured ? FEATURE : 1));
    const widths = sizes.map(([w, h]) => outer(w, h));
    const total = widths.reduce((a, b) => a + b, 0);
    // spread evenly, but never closer than GAP: then the group is centred and the ends take the rest
    let gap = (s.usable - total) / (group.length + 1), end = gap;
    if (gap < GAP && group.length > 1) { gap = GAP; end = (s.usable - total - (group.length - 1) * GAP) / 2; }
    let t = s.t0 + end;
    group.forEach((i, g) => {
      const [w, h] = sizes[g];
      const c = t + widths[g] / 2;
      out.push(place(i, room, s.wall, c, CENTER_Y + (i === featured ? 0.08 : 0), w, h, k++, i === featured, false));
      t += widths[g] + gap;
    });
  });
  return out;
}

/** Split `widths` (in order) over spans so no span overflows; minimises the fullest one. */
function partition(widths: number[], caps: number[]): number[] | null {
  const n = widths.length, m = caps.length;
  if (!m) return null;
  const pre = [0];
  for (const w of widths) pre.push(pre[pre.length - 1] + w);
  const load = (a: number, b: number, s: number) => {
    const c = b - a;
    if (!c) return 0;
    const need = pre[b] - pre[a] + (c - 1) * GAP;
    return need / caps[s];
  };
  // dp[s][j]: the best worst-load placing the first j pictures in the first s spans
  const INF = 1e9;
  const dp = Array.from({ length: m + 1 }, () => new Float64Array(n + 1).fill(INF));
  const cut = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
  dp[0][0] = 0;
  for (let s = 1; s <= m; s++) {
    for (let j = 0; j <= n; j++) {
      for (let i = 0; i <= j; i++) {
        if (dp[s - 1][i] >= INF) continue;
        // an even spread reads better than a crammed one
        if (j - i > 6) continue;
        const v = Math.max(dp[s - 1][i], load(i, j, s - 1));
        if (v < dp[s][j]) { dp[s][j] = v; cut[s][j] = i; }
      }
    }
  }
  if (dp[m][n] > 1) return null;
  const split = new Array(m + 1);
  split[m] = n;
  for (let s = m; s > 0; s--) split[s - 1] = cut[s][split[s]];
  return split;
}

function place(i: number, room: Room, w: Wall, t: number, y: number, pw: number, ph: number, k: number, feature: boolean, hero: boolean): Placement {
  return {
    index: i, room: room.id, wall: w, t, y, w: pw, h: ph, mat: hero ? 0.16 : matOf(pw, ph), frame: hero ? 0.05 : FRAME,
    x: w.x0 + w.dx * t, z: w.z0 + w.dz * t, k, serial: 0, feature, hero,
  };
}

/** The atrium: one large picture in the middle of each side, best first. */
export function hangAtrium(plan: Plan, heroes: number[], aspect: (i: number) => number): Placement[] {
  const room = plan.atrium;
  const out: Placement[] = [];
  heroes.slice(0, 4).forEach((i, k) => {
    const w = room.walls[k];
    // the widest span is the middle one
    const s = w.spans.reduce((a, b) => (b.t1 - b.t0 > a.t1 - a.t0 ? b : a));
    const a = aspect(i);
    let ph = 3.2, pw = ph * a;
    const maxW = s.t1 - s.t0 - 2.6;
    if (pw > maxW) { pw = maxW; ph = pw / a; }
    out.push(place(i, room, w, (s.t0 + s.t1) / 2, Math.max(2.5, 0.75 + ph / 2 + 0.3), pw, ph, k, true, true));
  });
  return out;
}
