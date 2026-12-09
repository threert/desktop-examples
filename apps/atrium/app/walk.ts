// Walking: a visitor at eye height whose speed eases in and out (no lurches), who looks around by
// dragging (with a little inertia), walks with the keys or a two-finger scroll (which keeps gliding
// when the fingers lift, and slows gently), can't pass through walls or benches, and can be led:
// a glide along a smooth path through the doorways to a pose (a picture to look at, a spot on the
// floor, the next stop of the tour). Also: which rooms the camera can see (through the doorways).
import * as THREE from "three/webgpu";
import { EYE, S, type Plan, roomAt } from "./plan.ts";

const WALK = 1.45, RUN = 3.2;          // m/s
const RADIUS = 0.32;
const PITCH_MAX = 0.75;

export interface Pose { x: number; z: number; yaw: number; pitch: number }

interface Glide {
  pts: THREE.Vector2[];
  lens: number[];
  total: number;
  t: number;
  dur: number;
  yaw0: number; yaw1: number; pitch0: number; pitch1: number;
  /** follow the path's heading while moving (long walks), else turn evenly */
  heading: boolean;
  done?: () => void;
}

export class Walker {
  // the first view: from the atrium's south side, the sculpture, the north wall's picture and the sun
  x = 2 * S - 4.5; z = 2 * S + 10;
  yaw = -0.25; pitch = 0.06;
  vx = 0; vz = 0;
  /** look velocities (rad/s): drag and scroll inertia */
  yawVel = 0; pitchVel = 0;
  /** scroll walking: forward speed set by the fingers, then coasting */
  scrollVel = 0;
  scrolling = false;
  /** when the last scroll event came (ms): fingers resting on the pad send none */
  scrollAt = 0;
  keys = new Set<string>();
  run = false;
  bob = false;
  private bobPhase = 0;
  glide: Glide | null = null;
  /** extra eye height for a glide that wants it */
  y = EYE;
  constructor(private plan: Plan, private obstacles: number[][]) {}

  get moving(): boolean {
    return !!this.glide || Math.abs(this.vx) + Math.abs(this.vz) > 0.004 || Math.abs(this.yawVel) > 0.002 || Math.abs(this.pitchVel) > 0.002 ||
      Math.abs(this.scrollVel) > 0.004 || this.keys.size > 0;
  }

  stop() { this.vx = this.vz = this.yawVel = this.pitchVel = this.scrollVel = 0; this.glide = null; }

  /** a drag or scroll turn: radians now, and the inertia that keeps going after release */
  look(dyaw: number, dpitch: number) {
    this.glide = null;
    this.yaw += dyaw;
    this.pitch = Math.max(-PITCH_MAX, Math.min(PITCH_MAX, this.pitch + dpitch));
  }
  /** after a drag: keep turning at this rate, slowing */
  fling(yawRate: number, pitchRate: number) {
    this.yawVel = Math.max(-3, Math.min(3, yawRate));
    this.pitchVel = Math.max(-2, Math.min(2, pitchRate));
  }

  update(dt: number): boolean {
    dt = Math.min(dt, 1 / 20);
    if (this.glide) return this.updateGlide(dt);
    // keys: a wanted velocity, eased towards
    let f = 0, s = 0, turn = 0;
    const k = this.keys;
    if (k.has("w") || k.has("ArrowUp")) f += 1;
    if (k.has("s") || k.has("ArrowDown")) f -= 1;
    if (k.has("d")) s += 1;
    if (k.has("a")) s -= 1;
    if (k.has("ArrowLeft") || k.has("q")) turn += 1;
    if (k.has("ArrowRight") || k.has("e")) turn -= 1;
    const speed = this.run ? RUN : WALK;
    const fx = -Math.sin(this.yaw), fz = -Math.cos(this.yaw);
    const rx = Math.cos(this.yaw), rz = -Math.sin(this.yaw);
    let wx = (fx * f + rx * s) * speed, wz = (fz * f + rz * s) * speed;
    const wl = Math.hypot(wx, wz);
    if (wl > speed) { wx *= speed / wl; wz *= speed / wl; }
    // scroll walking adds along the view; fingers resting on the pad (no events) stop it quickly,
    // fingers lifted let it coast
    const resting = this.scrolling && performance.now() - this.scrollAt > 70;
    if (resting) { this.scrollVel *= Math.exp(-dt / 0.06); this.yawVel *= Math.exp(-dt / 0.06); }
    else if (!this.scrolling) this.scrollVel = slow(this.scrollVel, dt, 0.42, 0.7);
    if (Math.abs(this.scrollVel) < 0.004) this.scrollVel = 0;
    wx += fx * this.scrollVel; wz += fz * this.scrollVel;
    const ease = 1 - Math.exp(-dt / (wl > 0 ? 0.22 : this.scrolling ? 0.1 : 0.16));
    this.vx += (wx - this.vx) * ease;
    this.vz += (wz - this.vz) * ease;
    if (wx === 0 && wz === 0) {
      // a gentle but finite stop: friction on top of the easing
      const sp = Math.hypot(this.vx, this.vz), ns = Math.max(0, sp - 1.4 * dt);
      const k = sp > 0 ? ns / sp : 0;
      this.vx *= k; this.vz *= k;
    }
    // turning: keys set a rate; drag/scroll inertia decays
    if (turn) this.yawVel += (turn * 1.5 - this.yawVel) * (1 - Math.exp(-dt / 0.15));
    else if (!this.scrolling) this.yawVel = slow(this.yawVel, dt, 0.2, 0.9);
    this.pitchVel = slow(this.pitchVel, dt, 0.16, 0.9);
    if (Math.abs(this.yawVel) < 0.002) this.yawVel = 0;
    if (Math.abs(this.pitchVel) < 0.002) this.pitchVel = 0;
    this.yaw += this.yawVel * dt;
    this.pitch = Math.max(-PITCH_MAX, Math.min(PITCH_MAX, this.pitch + this.pitchVel * dt));
    this.move(this.vx * dt, this.vz * dt);
    const sp = Math.hypot(this.vx, this.vz);
    if (this.bob && sp > 0.05) this.bobPhase += dt * sp * 5.6;
    this.y = 1.62 + (this.bob ? Math.sin(this.bobPhase) * 0.018 * Math.min(1, sp / WALK) : 0);
    return this.moving;
  }

  /** move with collisions: slide along walls and benches */
  move(dx: number, dz: number) {
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dz) / 0.1));
    for (let k = 0; k < steps; k++) {
      this.x += dx / steps; this.z += dz / steps;
      for (let it = 0; it < 2; it++) {
        for (const s of this.plan.segments) this.push(s[0], s[1], s[2], s[3]);
        for (const b of this.obstacles) {
          const cx = Math.max(b[0], Math.min(b[2], this.x)), cz = Math.max(b[1], Math.min(b[3], this.z));
          const ex = this.x - cx, ez = this.z - cz, d = Math.hypot(ex, ez);
          if (d < RADIUS && d > 1e-6) { this.x = cx + (ex / d) * RADIUS; this.z = cz + (ez / d) * RADIUS; }
        }
      }
    }
    // never outside the building
    this.x = Math.max(0.5, Math.min(4 * S - 0.5, this.x));
    this.z = Math.max(0.5, Math.min(4 * S - 0.5, this.z));
  }

  private push(ax: number, az: number, bx: number, bz: number) {
    const ex = bx - ax, ez = bz - az;
    const l2 = ex * ex + ez * ez;
    const t = Math.max(0, Math.min(1, ((this.x - ax) * ex + (this.z - az) * ez) / l2));
    const px = ax + ex * t, pz = az + ez * t;
    const dx = this.x - px, dz = this.z - pz, d = Math.hypot(dx, dz);
    if (d < RADIUS && d > 1e-6) { this.x = px + (dx / d) * RADIUS; this.z = pz + (dz / d) * RADIUS; }
  }

  /** Lead the visitor to a pose along a path through the doorways. */
  glideTo(to: Pose, opts: { speed?: number; minDur?: number; heading?: boolean; done?: () => void } = {}) {
    const pts = this.route(this.x, this.z, to.x, to.z);
    const lens = [0];
    for (let k = 1; k < pts.length; k++) lens.push(lens[k - 1] + pts[k].distanceTo(pts[k - 1]));
    const total = lens[lens.length - 1];
    const yaw1 = this.yaw + wrap(to.yaw - this.yaw);
    const turn = Math.abs(yaw1 - this.yaw);
    const dur = Math.max(opts.minDur ?? 0.9, total / (opts.speed ?? 1.25) + 0.5, turn * 0.7);
    this.vx = this.vz = this.yawVel = this.pitchVel = this.scrollVel = 0;
    this.glide = { pts, lens, total, t: 0, dur, yaw0: this.yaw, yaw1, pitch0: this.pitch, pitch1: to.pitch, heading: opts.heading ?? total > 3.5, done: opts.done };
  }

  private updateGlide(dt: number): boolean {
    const g = this.glide!;
    g.t = Math.min(g.dur, g.t + dt);
    const u = g.t / g.dur;
    // smooth start and stop (quintic), constant speed in between
    const s = u * u * u * (u * (u * 6 - 15) + 10);
    const at = this.along(g, s * g.total);
    this.x = at.x; this.z = at.y;
    if (g.heading && g.total > 0.5) {
      // look where you walk, then turn to the goal for the last stretch
      const ahead = this.along(g, Math.min(g.total, s * g.total + 1.2));
      const hx = ahead.x - at.x, hz = ahead.y - at.y;
      const hyaw = Math.hypot(hx, hz) > 0.05 ? Math.atan2(-hx, -hz) : g.yaw1;
      const w = smooth(0.0, 0.18, u) * (1 - smooth(0.62, 0.95, u));
      const end = smooth(0.62, 1.0, u);
      const base = g.yaw0 + wrap(hyaw - g.yaw0);
      const walkYaw = g.yaw0 + (base - g.yaw0) * w;
      this.yaw = walkYaw + (g.yaw1 - walkYaw) * end;
      // keep yaw continuous with the final one
      this.yaw = g.yaw1 + wrap(this.yaw - g.yaw1);
    } else {
      this.yaw = g.yaw0 + (g.yaw1 - g.yaw0) * s;
    }
    this.pitch = g.pitch0 + (g.pitch1 - g.pitch0) * s;
    this.y = EYE;
    if (g.t >= g.dur) {
      this.yaw = g.yaw1;
      this.glide = null;
      g.done?.();
    }
    return true;
  }

  private along(g: Glide, d: number): THREE.Vector2 {
    // Catmull-Rom through the points, sampled by arc length (approximately: per segment)
    let k = 1;
    while (k < g.lens.length - 1 && g.lens[k] < d) k++;
    const l0 = g.lens[k - 1], l1 = g.lens[k];
    const t = l1 > l0 ? (d - l0) / (l1 - l0) : 1;
    const p0 = g.pts[Math.max(0, k - 2)], p1 = g.pts[k - 1], p2 = g.pts[k], p3 = g.pts[Math.min(g.pts.length - 1, k + 1)];
    const t2 = t * t, t3 = t2 * t;
    const f = (a: number, b: number, c: number, e: number) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - e) * t2 + (-a + 3 * b - 3 * c + e) * t3);
    return new THREE.Vector2(f(p0.x, p1.x, p2.x, p3.x), f(p0.y, p1.y, p2.y, p3.y));
  }

  /** points from here to there: through the centres of the doorways between the rooms */
  route(x0: number, z0: number, x1: number, z1: number): THREE.Vector2[] {
    const a = roomAt(this.plan, x0, z0), b = roomAt(this.plan, x1, z1);
    const pts = [new THREE.Vector2(x0, z0)];
    if (a >= 0 && b >= 0 && a !== b) {
      // breadth-first over the rooms
      const prev = new Map<number, { room: number; door: number }>();
      const q = [a];
      const seen = new Set([a]);
      while (q.length) {
        const r = q.shift()!;
        if (r === b) break;
        for (const d of this.plan.rooms[r].doors) {
          const door = this.plan.doors[d];
          const n = door.a === r ? door.b : door.a;
          if (seen.has(n)) continue;
          seen.add(n);
          prev.set(n, { room: r, door: d });
          q.push(n);
        }
      }
      const doors: number[] = [];
      for (let r = b; r !== a && prev.has(r); r = prev.get(r)!.room) doors.unshift(prev.get(r)!.door);
      for (const id of doors) {
        const d = this.plan.doors[id];
        // approach square-on: a point before and after the opening
        const last = pts[pts.length - 1];
        const [nx, nz] = d.along === "z" ? [1, 0] : [0, 1];
        const side = Math.sign((last.x - d.x) * nx + (last.y - d.z) * nz) || 1;
        pts.push(new THREE.Vector2(d.x + nx * side * 0.9, d.z + nz * side * 0.9));
        pts.push(new THREE.Vector2(d.x - nx * side * 0.9, d.z - nz * side * 0.9));
      }
    }
    pts.push(new THREE.Vector2(x1, z1));
    // drop points that nearly coincide (but keep two: a glide on the spot turns, or just waits)
    const out = pts.filter((p, k) => k === 0 || p.distanceTo(pts[k - 1]) > 0.05);
    if (out.length < 2) out.push(new THREE.Vector2(x1, z1));
    return out;
  }

  apply(cam: THREE.PerspectiveCamera) {
    cam.position.set(this.x, this.y, this.z);
    cam.rotation.set(this.pitch, this.yaw, 0, "YXZ");
    cam.updateMatrixWorld();
  }
}

export const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
/** ease a speed towards rest: exponential (time constant tau) plus constant friction, so it ends */
const slow = (v: number, dt: number, tau: number, friction: number) => {
  const m = Math.max(0, Math.abs(v) * Math.exp(-dt / tau) - friction * dt);
  return Math.sign(v) * m;
};
const smooth = (a: number, b: number, x: number) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// ------------------------------------------------------------------------------ visibility

const _v = new THREE.Vector4();

/** Rooms seen from the camera: its own, and those whose doorways show through the doorways before. */
export function visibleRooms(plan: Plan, cam: THREE.PerspectiveCamera): Set<number> {
  const out = new Set<number>();
  const here = roomAt(plan, cam.position.x, cam.position.z);
  if (here < 0) { plan.rooms.forEach((r) => out.add(r.id)); return out; }
  out.add(here);
  const vp = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
  type Box = [number, number, number, number];
  const stack: { room: number; box: Box; depth: number; from: number }[] = [{ room: here, box: [-1, -1, 1, 1], depth: 0, from: -1 }];
  while (stack.length) {
    const { room, box, depth, from } = stack.pop()!;
    if (depth > 5) continue;
    for (const id of plan.rooms[room].doors) {
      if (id === from) continue;
      const d = plan.doors[id];
      const next = d.a === room ? d.b : d.a;
      // the doorway's rectangle on screen
      const hw = d.w / 2;
      const pts = d.along === "z"
        ? [[d.x, 0, d.z - hw], [d.x, 0, d.z + hw], [d.x, d.h, d.z - hw], [d.x, d.h, d.z + hw]]
        : [[d.x - hw, 0, d.z], [d.x + hw, 0, d.z], [d.x - hw, d.h, d.z], [d.x + hw, d.h, d.z]];
      let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9, behind = 0;
      for (const p of pts) {
        _v.set(p[0], p[1], p[2], 1).applyMatrix4(vp);
        if (_v.w <= 0.05) { behind++; continue; }
        const sx = _v.x / _v.w, sy = _v.y / _v.w;
        x0 = Math.min(x0, sx); x1 = Math.max(x1, sx); y0 = Math.min(y0, sy); y1 = Math.max(y1, sy);
      }
      const near = Math.hypot(cam.position.x - d.x, cam.position.z - d.z) < 1.6;
      if (behind === 4 && !near) continue;
      if (behind > 0 || near) { x0 = -1; y0 = -1; x1 = 1; y1 = 1; }
      const nb: Box = [Math.max(box[0], x0), Math.max(box[1], y0), Math.min(box[2], x1), Math.min(box[3], y1)];
      if (nb[0] >= nb[2] || nb[1] >= nb[3]) continue;
      out.add(next);
      stack.push({ room: next, box: nb, depth: depth + 1, from: id });
    }
  }
  return out;
}
