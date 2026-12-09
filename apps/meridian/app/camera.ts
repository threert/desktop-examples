// The globe camera: a point on the Earth to look at, a distance, a heading and a tilt that grows as
// you come close (so the stacks of photos stand up on the horizon). Direct manipulation (the
// point you grab stays under the cursor), inertia, zoom about the cursor, and fly-to arcs that
// rise and come down again (van Wijk-style) for long hops.
import * as THREE from "three/webgpu";
import { angle, approach, clamp, cross, dot, easeInOut, frame, norm, rotate, slerp, type V3 } from "./geo.ts";

export const MIN_DIST = 0.0045;
export const MAX_DIST = 5.2;
const FOV = 34;

export interface View { center: V3; dist: number; heading: number; tilt: number; lift?: number; tiltBias?: number }

export function autoTilt(dist: number) {
  const k = 1 - clamp((Math.log(dist) - Math.log(0.012)) / (Math.log(0.6) - Math.log(0.012)), 0, 1);
  return k * k * (3 - 2 * k) * 0.95;
}

export class GlobeCamera {
  camera = new THREE.PerspectiveCamera(FOV, 1, 0.01, 10);
  center: V3 = [0, 0, 1];
  dist = 2.8;
  heading = 0;
  /** extra tilt on top of the automatic one (trip replay, an open place) */
  tiltBias = 0;
  /** look at a point this high above the centre (world units) */
  lift = 0;
  width = 1;
  height = 1;
  /** angular velocity of the drag inertia: axis * rad/s */
  private spin: V3 = [0, 0, 0];
  private fly: { from: View; to: View; t: number; dur: number; peak: number; done?: () => void } | null = null;
  private follow: { target: V3; dist: number; tau: number; heading?: number } | null = null;
  private zoomVel = 0;
  private zoomAt: [number, number] | null = null;
  private samples: { t: number; v: V3 }[] = [];
  private grab: V3 | null = null;

  get tilt() { return clamp(autoTilt(this.dist) + this.tiltBias, 0, 1.45); }
  get moving() { return !!this.fly || !!this.follow || Math.hypot(...this.spin) > 1e-4 || Math.abs(this.zoomVel) > 1e-3; }
  get flying() { return !!this.fly; }
  /** eased progress of the current flight (1 when none) */
  get flyT() { return this.fly ? easeInOut(this.fly.t) : 1; }

  resize(w: number, h: number) {
    this.width = w; this.height = h;
    this.camera.aspect = w / h;
    this.update();
  }

  /** place the three.js camera from the view state */
  update() {
    const c = this.center;
    const { east, north } = frame(c);
    const ch = Math.cos(this.heading), sh = Math.sin(this.heading);
    const f: V3 = [north[0] * ch + east[0] * sh, north[1] * ch + east[1] * sh, north[2] * ch + east[2] * sh];
    const t = this.tilt, ct = Math.cos(t), st = Math.sin(t);
    const d = this.dist;
    const cam = this.camera;
    const L = 1 + this.lift;
    const o = [c[0] * L, c[1] * L, c[2] * L];
    cam.position.set(o[0] + d * (c[0] * ct - f[0] * st), o[1] + d * (c[1] * ct - f[1] * st), o[2] + d * (c[2] * ct - f[2] * st));
    cam.up.set(f[0] * ct + c[0] * st, f[1] * ct + c[1] * st, f[2] * ct + c[2] * st);
    cam.lookAt(o[0], o[1], o[2]);
    const r = cam.position.length();
    const h = Math.max(1e-6, r - 1);
    const horizon = Math.sqrt(Math.max(0, r * r - 1));
    cam.near = clamp(h * 0.3, 2e-5, 0.5);
    cam.far = horizon + 0.6;
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
    this.vp.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
  }

  /** radians of ground per CSS pixel at the centre of the view */
  groundPerPx() {
    const g = (2 * this.dist * Math.tan((FOV * Math.PI) / 360)) / this.height;
    return Math.min(g, Math.PI / this.height);
  }

  private ray = new THREE.Ray();
  private ndc = new THREE.Vector3();
  /** the point of the globe under a CSS pixel, or null (space) */
  pick(x: number, y: number, out: V3 = [0, 0, 0]): V3 | null {
    const cam = this.camera;
    this.ndc.set((x / this.width) * 2 - 1, -(y / this.height) * 2 + 1, 0.5).unproject(cam);
    this.ray.origin.copy(cam.position);
    this.ray.direction.copy(this.ndc).sub(cam.position).normalize();
    const o = this.ray.origin, d = this.ray.direction;
    const b = o.dot(d), c = o.lengthSq() - 1;
    const disc = b * b - c;
    if (disc < 0) return null;
    const s = -b - Math.sqrt(disc);
    if (s < 0) return null;
    out[0] = o.x + d.x * s; out[1] = o.y + d.y * s; out[2] = o.z + d.z * s;
    return norm(out);
  }

  /** screen position (CSS px) of a world point; z > 1 when behind (inline view-projection: this
   *  runs for thousands of places per pick or label pass) */
  private vp = new THREE.Matrix4();
  project(p: ArrayLike<number>, out: [number, number, number] = [0, 0, 0]) {
    const e = this.vp.elements, x = p[0], y = p[1], z = p[2];
    const w = e[3] * x + e[7] * y + e[11] * z + e[15];
    const iw = 1 / w;
    out[0] = ((e[0] * x + e[4] * y + e[8] * z + e[12]) * iw + 1) * 0.5 * this.width;
    out[1] = (1 - (e[1] * x + e[5] * y + e[9] * z + e[13]) * iw) * 0.5 * this.height;
    out[2] = w > 0 ? (e[2] * x + e[6] * y + e[10] * z + e[14]) * iw : 2;
    return out;
  }
  /** is a point on the globe facing the camera (not behind the horizon)? */
  facing(p: ArrayLike<number>) {
    const c = this.camera.position;
    return p[0] * (c.x - p[0]) + p[1] * (c.y - p[1]) + p[2] * (c.z - p[2]) > 0;
  }

  // ---------------------------------------------------------------------------------- input

  stop() { this.spin = [0, 0, 0]; this.fly = null; this.follow = null; this.zoomVel = 0; }

  beginDrag(x: number, y: number) {
    this.stop();
    this.samples = [];
    this.grab = this.pick(x, y);
  }
  drag(x: number, y: number, dx: number, dy: number, now: number) {
    const before: V3 = [...this.center];
    const hit = this.grab ? this.pick(x, y) : null;
    if (this.grab && hit) {
      const axis = cross(hit, this.grab);
      const l = Math.hypot(...axis);
      if (l > 1e-12) this.center = norm(rotate(this.center, [axis[0] / l, axis[1] / l, axis[2] / l], angle(hit, this.grab)));
    } else {
      this.pan(dx, dy);
      this.grab = null;
    }
    this.update();
    // the rotation this move made, for the inertia
    const ax = cross(before, this.center);
    const l = Math.hypot(...ax);
    const a = angle(before, this.center);
    this.samples.push({ t: now, v: l > 1e-12 ? [ax[0] / l * a, ax[1] / l * a, ax[2] / l * a] : [0, 0, 0] });
    while (this.samples.length && now - this.samples[0].t > 90) this.samples.shift();
  }
  endDrag(now: number) {
    this.grab = null;
    const s = this.samples.filter((q) => now - q.t < 90);
    if (s.length >= 2) {
      const span = Math.max(16, now - s[0].t) / 1000;
      const v: V3 = [0, 0, 0];
      for (const q of s.slice(1)) { v[0] += q.v[0]; v[1] += q.v[1]; v[2] += q.v[2]; }
      this.spin = [v[0] / span, v[1] / span, v[2] / span];
    }
    this.samples = [];
  }

  /** move the view by screen pixels (trackpad scroll, keyboard) */
  pan(dx: number, dy: number) {
    const g = this.groundPerPx();
    const { east, north } = frame(this.center);
    const ch = Math.cos(this.heading), sh = Math.sin(this.heading);
    const f: V3 = [north[0] * ch + east[0] * sh, north[1] * ch + east[1] * sh, north[2] * ch + east[2] * sh];
    const r = cross(f, this.center);
    // dragging content right moves the view left
    const mx = -dx * g, my = dy * g;
    const v: V3 = [-r[0] * mx + f[0] * my, -r[1] * mx + f[1] * my, -r[2] * mx + f[2] * my];
    const l = Math.hypot(...v);
    if (l < 1e-12) return;
    const axis = norm(cross(this.center, v));
    this.center = norm(rotate(this.center, axis, l));
    this.fly = null; this.follow = null;
    this.update();
  }

  /** zoom by a factor (< 1 in) keeping the point under (x, y) still */
  zoom(factor: number, x?: number, y?: number) {
    this.fly = null; this.follow = null;
    const at = x !== undefined && y !== undefined ? this.pick(x, y) : null;
    this.dist = clamp(this.dist * factor, MIN_DIST, MAX_DIST);
    this.update();
    if (at) {
      for (let i = 0; i < 2; i++) {
        const now = this.pick(x!, y!);
        if (!now) break;
        const axis = cross(now, at);
        const l = Math.hypot(...axis);
        if (l < 1e-12) break;
        this.center = norm(rotate(this.center, [axis[0] / l, axis[1] / l, axis[2] / l], angle(now, at)));
        this.update();
      }
    }
  }
  /** a zoom with momentum (mouse wheel notches) */
  zoomImpulse(v: number, x: number, y: number) { this.zoomVel += v; this.zoomAt = [x, y]; }

  rotateHeading(rad: number) { this.heading += rad; this.update(); }

  // ---------------------------------------------------------------------------------- motion

  flyTo(to: Partial<View> & { center: V3 }, done?: () => void, speed = 1, duration?: number) {
    const from: View = { center: [...this.center], dist: this.dist, heading: this.heading, tilt: this.tilt, lift: this.lift, tiltBias: this.tiltBias };
    const target: View = { center: to.center, dist: clamp(to.dist ?? this.dist, MIN_DIST, MAX_DIST), heading: to.heading ?? this.heading, tilt: 0, lift: to.lift ?? 0, tiltBias: to.tiltBias ?? 0 };
    const a = angle(from.center, target.center);
    const peak = Math.max(from.dist, target.dist, Math.min(3, a * 1.25));
    const dur = clamp(0.7 + 0.55 * Math.log2(1 + a * 6) + 0.18 * Math.abs(Math.log(target.dist / from.dist)), 0.6, 2.6) / speed;
    // shortest way round for the heading
    let dh = target.heading - from.heading;
    dh = ((dh + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
    target.heading = from.heading + dh;
    this.spin = [0, 0, 0]; this.follow = null; this.zoomVel = 0;
    this.fly = { from, to: target, t: 0, dur: duration ?? dur, peak, done };
  }

  /** keep easing toward a moving target (journey playback) */
  followTo(target: V3, dist: number, tau = 0.5, heading?: number) {
    this.fly = null; this.spin = [0, 0, 0];
    this.follow = { target, dist: clamp(dist, MIN_DIST, MAX_DIST), tau, heading };
  }
  unfollow() { this.follow = null; }

  /** advance animations by dt seconds; true while anything moves */
  step(dt: number): boolean {
    let moved = false;
    if (this.fly) {
      const f = this.fly;
      f.t = Math.min(1, f.t + dt / f.dur);
      const e = easeInOut(f.t);
      this.center = slerp(f.from.center, f.to.center, e);
      const l0 = Math.log(f.from.dist), l1 = Math.log(f.to.dist), lp = Math.log(f.peak);
      const base = l0 + (l1 - l0) * e;
      const bump = Math.max(0, lp - Math.max(l0, l1)) * 4 * e * (1 - e);
      this.dist = Math.exp(base + bump);
      this.heading = f.from.heading + (f.to.heading - f.from.heading) * e;
      this.lift = f.from.lift! + (f.to.lift! - f.from.lift!) * e;
      this.tiltBias = f.from.tiltBias! + (f.to.tiltBias! - f.from.tiltBias!) * e;
      moved = true;
      if (f.t >= 1) { this.fly = null; f.done?.(); }
    } else if (this.follow) {
      const f = this.follow;
      const k = approach(dt, f.tau);
      const a = angle(this.center, f.target);
      this.center = a > 1e-9 ? slerp(this.center, f.target, k) : this.center;
      this.dist = Math.exp(Math.log(this.dist) + (Math.log(f.dist) - Math.log(this.dist)) * approach(dt, f.tau * 1.4));
      if (f.heading !== undefined) this.heading += (f.heading - this.heading) * k;
      moved = true;
      // arrived: stop following (a resting view draws no frames)
      if (a < this.groundPerPx() * 0.05 && Math.abs(Math.log(this.dist / f.dist)) < 2e-3 && (f.heading === undefined || Math.abs(f.heading - this.heading) < 1e-4)) this.follow = null;
    }
    const w = Math.hypot(...this.spin);
    if (w > 1e-4) {
      const axis: V3 = [this.spin[0] / w, this.spin[1] / w, this.spin[2] / w];
      this.center = norm(rotate(this.center, axis, w * dt));
      const decay = Math.exp(-dt / 0.42);
      this.spin = [this.spin[0] * decay, this.spin[1] * decay, this.spin[2] * decay];
      // stop when it no longer moves a pixel a frame
      if (w * dt < this.groundPerPx() * 0.05) this.spin = [0, 0, 0];
      moved = true;
    }
    if (Math.abs(this.zoomVel) > 1e-3) {
      const z = this.zoomVel * dt;
      this.zoom(Math.exp(-z), this.zoomAt?.[0], this.zoomAt?.[1]);
      this.zoomVel *= Math.exp(-dt / 0.12);
      if (Math.abs(this.zoomVel) < 0.02) this.zoomVel = 0;
      moved = true;
    }
    if (moved) this.update();
    return moved || this.moving;
  }

  view(): View { return { center: [...this.center], dist: this.dist, heading: this.heading, tilt: this.tilt, lift: this.lift, tiltBias: this.tiltBias }; }
}

export { dot };
