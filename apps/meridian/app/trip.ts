// Trip replay: a flight along the trip's route. At each stop the camera settles over the place and
// a fan of its photos rises from the ground (Live Photos play on their cards); then the photos
// sink and a comet carries the camera along the arc to the next stop.
import * as THREE from "three/webgpu";
import type { Card } from "./cards.ts";
import type { Model } from "./data.ts";
import { isFavorite, isLive } from "./data.ts";
import type { Gazetteer } from "./gazetteer.ts";
import { angle, clamp, cross, easeInOut, frame, norm, type V3 } from "./geo.ts";
import type { Journey, Trip } from "./journey.ts";
import { arcPoint } from "./arcs.ts";
import type { GlobeCamera } from "./camera.ts";

export interface Stop { visit: number; pos: V3; items: number[]; shown: number[]; start: number; end: number; name: string }

const MAX_STOPS = 16;
const PER_STOP = 9;

/** a trip's title: its two biggest stops' names */
export function tripTitle(m: Model, j: Journey, t: Trip, gaz: Gazetteer): string {
  const vs = [...t.visits].sort((a, b) => j.visits[b].count - j.visits[a].count);
  const names: string[] = [];
  for (const v of vs) {
    const p = j.visits[v].pos;
    const n = gaz.nameAt(p[0], p[1], p[2], 45, 200)?.name;
    if (n && !names.includes(n)) names.push(n);
    if (names.length >= 2) break;
  }
  void m;
  return names.join(" · ") || "—";
}

export function stopsOf(m: Model, j: Journey, t: Trip, gaz: Gazetteer): Stop[] {
  let vis = [...t.visits];
  if (vis.length > MAX_STOPS) {
    const keep = new Set([...vis].sort((a, b) => j.visits[b].count - j.visits[a].count).slice(0, MAX_STOPS));
    vis = vis.filter((v) => keep.has(v));
  }
  const stops: Stop[] = vis.map((v) => {
    const vv = j.visits[v];
    const p = vv.pos;
    return { visit: v, pos: [...p] as V3, items: [], shown: [], start: vv.start, end: vv.end, name: gaz.nameAt(p[0], p[1], p[2], 40, 160)?.name ?? "" };
  });
  // every photo of the trip goes to the nearest kept stop in time order
  for (let jj = t.from; jj < t.to; jj++) {
    const k = m.placed[jj];
    const tm = m.time[k];
    let s = 0;
    for (let i = 0; i < stops.length; i++) if (stops[i].start <= tm) s = i;
    stops[s].items.push(k);
  }
  for (const st of stops) {
    const fav = st.items.filter((k) => isFavorite(m, k));
    const rest = st.items.filter((k) => !isFavorite(m, k));
    const pick: number[] = fav.slice(0, 3);
    const need = PER_STOP - pick.length;
    for (let i = 0; i < need && rest.length; i++) pick.push(rest[Math.floor(((i + 0.5) / need) * rest.length)]);
    st.shown = [...new Set(pick)].sort((a, b) => m.time[a] - m.time[b]);
  }
  return stops.filter((s) => s.items.length);
}

type Phase = "intro" | "stay" | "fly" | "end";

export class Replay {
  active = false;
  paused = false;
  stops: Stop[] = [];
  i = 0;
  phase: Phase = "intro";
  t = 0;
  title = "";
  trip: Trip | null = null;
  /** card rise for the current stop 0..1, and the leaving stop's sink */
  private cards: Card[] = [];
  private rise = 0;
  private live: { item: number; frames: { width: number; height: number; close?(): void }[]; fps: number; t: number } | null = null;
  private liveTok = 0;
  /** where the comet is (null when not flying) */
  comet: V3 | null = null;
  /** arcs.cur value for the trip's progress */
  cur = 0;
  onStop: (s: Stop, i: number) => void = () => {};
  u = 0.012;
  private orbit = 0;

  constructor(private m: Model, private j: Journey, private gaz: Gazetteer) {}

  start(trip: Trip, cam: GlobeCamera) {
    this.trip = trip;
    this.stops = stopsOf(this.m, this.j, trip, this.gaz);
    this.title = tripTitle(this.m, this.j, trip, this.gaz);
    this.active = true; this.paused = false;
    this.i = 0; this.t = 0; this.rise = 0; this.orbit = 0;
    this.phase = "intro";
    const s = this.stops[0];
    if (!s) { this.active = false; return; }
    this.cur = s.visit;
    cam.flyTo(this.stopView(s, cam.heading), undefined, 1, 2.4);
    this.onStop(s, 0);
  }

  stop() { this.active = false; this.stopLive(); this.cards = []; this.comet = null; }

  private stopView(s: Stop, heading: number) {
    return { center: s.pos, dist: this.u * 3.7, heading, lift: this.u * 0.72, tiltBias: 1.08 };
  }

  /** jump to the next / previous stop */
  skip(d: number, cam: GlobeCamera) {
    const n = clamp(this.i + d, 0, this.stops.length - 1);
    if (n === this.i && this.phase !== "fly") return;
    this.stopLive();
    this.i = n;
    this.phase = "stay";
    this.t = 0; this.rise = 0;
    this.comet = null;
    this.cur = this.stops[n].visit;
    cam.flyTo(this.stopView(this.stops[n], cam.heading), undefined, 1, 1.2);
    this.onStop(this.stops[n], n);
  }

  private dwell(s: Stop) { return clamp(2.6 + s.shown.length * 0.45, 3.2, 7.5); }

  step(dt: number, cam: GlobeCamera): boolean {
    if (!this.active) return false;
    if (this.paused) { this.layout(); return false; }
    this.t += dt;
    const s = this.stops[this.i];
    switch (this.phase) {
      case "intro":
        if (!cam.flying) { this.phase = "stay"; this.t = 0; }
        break;
      case "stay": {
        this.rise = Math.min(1, this.rise + dt / 1.4);
        // a slow turn around the place
        this.orbit += dt * 0.05;
        if (!cam.flying) cam.heading += dt * 0.05, cam.update();
        if (!this.live && this.t > 1.2) this.startLive(s);
        if (this.t > this.dwell(s)) {
          this.stopLive();
          if (this.i + 1 >= this.stops.length) { this.phase = "end"; this.t = 0; break; }
          this.phase = "fly"; this.t = 0;
          const nxt = this.stops[this.i + 1];
          const a = angle(s.pos, nxt.pos);
          const dur = clamp(1.4 + Math.log2(1 + a * 60) * 0.55, 1.6, 4.2);
          cam.flyTo(this.stopView(nxt, cam.heading), undefined, 1, dur);
        }
        break;
      }
      case "fly": {
        this.rise = Math.max(0, this.rise - dt / 0.5);
        const nxt = this.stops[this.i + 1];
        const e = cam.flyT;
        this.comet = arcPoint(s.pos, nxt.pos, e);
        // the arcs: moves from this stop's visit to the next one's
        this.cur = s.visit + (nxt.visit - s.visit) * e;
        if (!cam.flying) {
          this.i++; this.phase = "stay"; this.t = 0; this.rise = 0; this.comet = null;
          this.cur = nxt.visit;
          this.onStop(nxt, this.i);
        }
        break;
      }
      case "end":
        this.rise = Math.max(0, this.rise - dt / 1.2);
        if (this.t > 1.5) this.active = false;
        break;
    }
    this.layout();
    if (this.live) {
      this.live.t += dt;
    }
    return true;
  }

  private startLive(s: Stop) {
    if ((globalThis as any).__noLive) { this.live = { item: -1, frames: [], fps: 1, t: 0 }; return; }
    const item = s.shown.find((k) => isLive(this.m, k));
    if (item === undefined) { this.live = { item: -1, frames: [], fps: 1, t: 0 }; return; }
    const tok = ++this.liveTok;
    this.live = { item: -1, frames: [], fps: 15, t: 0 };
    this.m.src.live(this.m.lib[item], 384).then((f) => {
      if (tok !== this.liveTok || !f || !f.frames.length) return;
      this.live = { item, frames: f.frames as any, fps: f.fps || 15, t: 0 };
    }, () => {});
  }
  private stopLive() {
    this.liveTok++;
    if (this.live) for (const f of this.live.frames) f.close?.();
    this.live = null;
  }
  /** the Live Photo frame to show now, if any */
  liveFrame(): { item: number; frame: { width: number; height: number } } | null {
    const l = this.live;
    if (!l || l.item < 0 || !l.frames.length) return null;
    const n = l.frames.length;
    // play forward, hold, then loop
    const cycle = n / l.fps + 1.2;
    const t = l.t % cycle;
    const f = Math.min(n - 1, Math.floor(t * l.fps));
    return { item: l.item, frame: l.frames[f] };
  }

  get list(): Card[] { return this.cards; }

  private layout() {
    const out = this.cards;
    out.length = 0;
    const s = this.stops[this.i];
    if (!s || this.rise <= 0) return;
    const P = s.pos;
    const { east, north } = frame(P);
    // face the camera's heading direction
    const h = this.camHeading;
    const ch = Math.cos(h), sh = Math.sin(h);
    const fwd: V3 = [north[0] * ch + east[0] * sh, north[1] * ch + east[1] * sh, north[2] * ch + east[2] * sh];
    const r = norm(cross(fwd, P));
    const u = this.u;
    const n = s.shown.length;
    const half = 0.17 * u;
    s.shown.forEach((item, k) => {
      const phi = n > 1 ? ((k / (n - 1)) - 0.5) * 2.0 : 0;
      const delay = k * 0.07;
      const e = easeInOut(clamp((this.rise - delay) / (1 - delay * 0.9), 0, 1));
      if (e <= 0) return;
      const R = 0.78 * u;
      const x = Math.sin(phi) * R, y = (0.22 + Math.cos(phi) * 0.62) * u * e;
      const depth = (1 - Math.cos(phi)) * 0.25 * u;
      const c: [number, number, number] = [
        P[0] * (1 + y) + r[0] * x * e + fwd[0] * depth, P[1] * (1 + y) + r[1] * x * e + fwd[1] * depth, P[2] * (1 + y) + r[2] * x * e + fwd[2] * depth,
      ];
      const tilt = -phi * 0.35;
      const tr: V3 = [r[0] * Math.cos(tilt) + fwd[0] * Math.sin(tilt), r[1] * Math.cos(tilt) + fwd[1] * Math.sin(tilt), r[2] * Math.cos(tilt) + fwd[2] * Math.sin(tilt)];
      const sc = half * (0.3 + 0.7 * e);
      out.push({ item, c, r: [tr[0] * sc, tr[1] * sc, tr[2] * sc], u: [P[0] * sc, P[1] * sc, P[2] * sc], alpha: e, est: this.m.est[item] === 1, hi: 0 });
    });
  }
  camHeading = 0;
}

export { THREE };
