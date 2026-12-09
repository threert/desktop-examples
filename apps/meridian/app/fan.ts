// An open place: its photos rise from the ground into a slowly turning helix of cards, oldest at
// the bottom, the one in focus facing you. Scrolling winds the helix through time; a click opens
// the photo.
import type { Card } from "./cards.ts";
import type { Model } from "./data.ts";
import { clamp, cross, easeInOut, frame, norm, type V3 } from "./geo.ts";
import type { GlobeCamera } from "./camera.ts";

const PER_TURN = 13;
const WINDOW = 18;
const BELOW = 11;

export class Fan {
  open = false;
  items: Uint32Array = new Uint32Array(0);
  place: V3 = [0, 0, 1];
  /** focus (float index) and where it eases to */
  f = 0;
  target = 0;
  /** opening 0..1 (closing runs it back) */
  k = 0;
  private dir = 0;
  u = 0.02;
  hover = -1;
  private cards: Card[] = [];
  private heading = 0;

  constructor(private m: Model) {}

  show(items: Uint32Array, place: V3, cam: GlobeCamera, startAt?: number) {
    this.items = items;
    this.place = [...place];
    this.open = true;
    this.dir = 1;
    this.k = 0;
    this.u = clamp(cam.dist * 0.16, 0.0025, 0.05);
    // start at the newest photo (or the one asked for)
    this.target = this.f = startAt ?? Math.max(0, items.length - 1);
    this.heading = cam.heading;
    this.cards = [];
  }
  close() { if (this.open) { this.open = false; this.dir = -1; } }
  get visible() { return this.open || this.k > 0; }

  /** the camera view for the open place */
  view(cam: GlobeCamera) {
    return { center: this.place, dist: this.u * 5.4, heading: cam.heading, lift: this.u * 0.8, tiltBias: 1.2 };
  }

  scroll(d: number) {
    const n = this.items.length;
    this.target = clamp(this.target + d, 0, Math.max(0, n - 1));
  }
  snap() { this.target = Math.round(this.target); }

  /** lay the cards out for this frame; true while moving */
  step(dt: number, cam: GlobeCamera): boolean {
    let busy = false;
    if (this.dir !== 0) {
      this.k = clamp(this.k + this.dir * dt / (this.dir > 0 ? 1.1 : 0.55), 0, 1);
      if (this.k === 0 || this.k === 1) this.dir = 0;
      busy = true;
    }
    const df = this.target - this.f;
    if (Math.abs(df) > 1e-4) { this.f += df * (1 - Math.exp(-dt / 0.09)); busy = true; } else this.f = this.target;
    this.heading = cam.heading;
    this.layout(cam);
    return busy;
  }

  get list(): Card[] { return this.cards; }

  private layout(cam: GlobeCamera) {
    const out = this.cards;
    out.length = 0;
    if (this.k <= 0) return;
    const P = this.place;
    const { east, north } = frame(P);
    const ch = Math.cos(this.heading), sh = Math.sin(this.heading);
    // b: toward the camera along the ground; r: to the right on screen
    const fwd: V3 = [north[0] * ch + east[0] * sh, north[1] * ch + east[1] * sh, north[2] * ch + east[2] * sh];
    const b: V3 = [-fwd[0], -fwd[1], -fwd[2]];
    const r = norm(cross(fwd, P));
    const u = this.u;
    const rho = 0.9 * u, half = 0.2 * u, dy = 0.064 * u, y0 = u * 1.0;
    const dth = (Math.PI * 2) / PER_TURN;
    const n = this.items.length;
    const i0 = Math.max(0, Math.floor(this.f - BELOW)), i1 = Math.min(n - 1, Math.ceil(this.f + WINDOW));
    for (let i = i0; i <= i1; i++) {
      const rel = i - this.f;
      const dist = Math.abs(rel);
      // the rise: cards near the focus first, each from the ground
      const open = easeInOut(clamp(this.k * 1.7 - dist * 0.025, 0, 1));
      if (open <= 0) continue;
      const th = rel * dth;
      const s = Math.sin(th), c = Math.cos(th);
      const y = (y0 + rel * dy) * open;
      const R = rho * (0.35 + 0.65 * open);
      const nx = r[0] * s + b[0] * c, ny = r[1] * s + b[1] * c, nz = r[2] * s + b[2] * c;
      const center: [number, number, number] = [
        P[0] * (1 + y) + nx * R, P[1] * (1 + y) + ny * R, P[2] * (1 + y) + nz * R,
      ];
      const tx = r[0] * c - b[0] * s, ty = r[1] * c - b[1] * s, tz = r[2] * c - b[2] * s;
      const scale = half * (0.4 + 0.6 * open) * (dist < 0.5 ? 1 + (0.5 - dist) * 0.25 : 1);
      const back = 0.5 + 0.5 * c; // cards on the far side of the helix are dimmer
      const edge = rel < 0 ? clamp((BELOW - dist) / 3, 0, 1) : clamp((WINDOW - dist) / 6, 0, 1);
      const alpha = edge * open * (0.3 + 0.7 * back);
      const item = this.items[i];
      out.push({
        item,
        c: center,
        r: [tx * scale, ty * scale, tz * scale],
        u: [P[0] * scale, P[1] * scale, P[2] * scale],
        alpha,
        est: this.m.est[item] === 1,
        hi: i === this.hover ? 1 : 0,
      });
    }
    void cam;
  }

  /** which card is under a screen point (nearest first) */
  pick(cam: GlobeCamera, x: number, y: number): { index: number; rect: [number, number, number, number] } | null {
    let best: { index: number; rect: [number, number, number, number]; z: number } | null = null;
    const s: [number, number, number] = [0, 0, 0];
    for (const c of this.cards) {
      if (c.alpha < 0.3) continue;
      const pts: [number, number][] = [];
      let z = 0;
      for (const [a, bb] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        cam.project([c.c[0] + c.r[0] * a + c.u[0] * bb, c.c[1] + c.r[1] * a + c.u[1] * bb, c.c[2] + c.r[2] * a + c.u[2] * bb], s);
        pts.push([s[0], s[1]]);
        z += s[2];
      }
      if (!inQuad(pts, x, y)) continue;
      if (!best || z < best.z) {
        const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
        const x0 = Math.min(...xs), y0 = Math.min(...ys);
        best = { index: this.items.indexOf(c.item), rect: [x0, y0, Math.max(...xs) - x0, Math.max(...ys) - y0], z };
      }
    }
    return best ? { index: best.index, rect: best.rect } : null;
  }
}

function inQuad(p: [number, number][], x: number, y: number) {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const [ax, ay] = p[i], [bx, by] = p[(i + 1) % 4];
    const c = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
    if (c !== 0) { const sg = Math.sign(c); if (sign && sg !== sign) return false; sign = sg; }
  }
  return true;
}
