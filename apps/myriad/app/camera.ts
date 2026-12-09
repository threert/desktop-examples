// Flying: an orbit around a target point on the galaxy's plane, with inertia everywhere.
// Drag turns (and keeps turning when you let go), a trackpad's two fingers move across the galaxy
// (macOS's own momentum carries on after the fingers lift), pinch / wheel / ⌘-scroll dive toward
// the point under the pointer, rotate twists. Every input moves a goal; the camera eases to it.
import * as THREE from "three/webgpu";

export class Flyer {
  readonly camera: THREE.PerspectiveCamera;
  target = new THREE.Vector3();
  az = 0.35;
  el = 0.95;
  dist = 330;
  // goals
  private gTarget = new THREE.Vector3();
  private gDist = 330;
  private gAz = 0.35;
  private gEl = 0.95;
  // inertia (per second)
  private vAz = 0;
  private vEl = 0;
  private vZoom = 0; // log-distance per second
  private zoomAt = new THREE.Vector3();
  private dragging = false;
  private lastX = 0;
  private lastY = 0;
  private lastMoveT = 0;
  private dragVAz = 0;
  private dragVEl = 0;
  private pinchT = 0;
  private flight: { t0: number; dur: number; from: { t: THREE.Vector3; d: number; az: number; el: number }; to: { t: THREE.Vector3; d: number; az: number; el: number } } | null = null;
  minDist = 1.2;
  maxDist = 1100;
  W = 1;
  H = 1;
  /** world point under the pointer for zooms (set by the app from picking; else the plane) */
  pointAt: ((x: number, y: number) => THREE.Vector3 | null) | null = null;
  moved = false;
  /** the middle of the current shape (zooming far out drifts back to it) */
  home = new THREE.Vector3();

  constructor(aspect: number) {
    this.camera = new THREE.PerspectiveCamera(42, aspect, 0.05, 6000);
    this.gTarget.copy(this.target);
    this.apply();
  }

  resize(W: number, H: number) {
    this.W = W; this.H = H;
    this.camera.aspect = W / H;
    this.camera.updateProjectionMatrix();
  }

  /** css px per world unit at distance 1 */
  get projScale() { return this.H / (2 * Math.tan((this.camera.fov * Math.PI) / 360)); }

  private apply() {
    const c = Math.cos(this.el), s = Math.sin(this.el);
    this.camera.position.set(this.target.x + this.dist * c * Math.sin(this.az), this.target.y + this.dist * s, this.target.z + this.dist * c * Math.cos(this.az));
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(this.target);
    this.camera.near = Math.max(0.03, this.dist * 0.004);
    this.camera.far = this.dist + 3000;
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
  }

  /** the point on the plane through the target under screen (x, y) */
  planePoint(x: number, y: number): THREE.Vector3 | null {
    const ndc = new THREE.Vector2((x / this.W) * 2 - 1, -(y / this.H) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -this.target.y);
    const p = new THREE.Vector3();
    if (!ray.ray.intersectPlane(plane, p)) return null;
    if (p.distanceTo(this.camera.position) > this.dist * 6) return null;
    return p;
  }

  private zoomToward(x: number, y: number, factor: number) {
    const f = Math.min(Math.max(factor, this.minDist / this.gDist), this.maxDist / this.gDist);
    // a homothety about the point under the pointer keeps that point where it is on screen
    const p = this.pointAt?.(x, y) ?? this.planePoint(x, y);
    if (p) this.gTarget.sub(p).multiplyScalar(f).add(p);
    this.gDist *= f;
    // far out, drift back toward the middle of what is shown
    if (f > 1 && this.gDist > 200) this.gTarget.lerp(this.home, Math.min(1, (f - 1) * 0.6));
    this.flight = null;
  }

  // ---- input
  down(x: number, y: number) {
    this.dragging = true;
    this.lastX = x; this.lastY = y; this.lastMoveT = performance.now();
    this.vAz = this.vEl = 0; this.dragVAz = this.dragVEl = 0;
    this.gAz = this.az; this.gEl = this.el;
    this.flight = null;
  }
  move(x: number, y: number) {
    if (!this.dragging) return;
    const t = performance.now(), dt = Math.max(1, t - this.lastMoveT) / 1000;
    const dAz = -(x - this.lastX) * 0.0052, dEl = (y - this.lastY) * 0.0045;
    this.gAz += dAz; this.gEl = Math.min(1.53, Math.max(-1.45, this.gEl + dEl));
    const k = Math.min(1, dt * 18);
    this.dragVAz += (dAz / dt - this.dragVAz) * k;
    this.dragVEl += (dEl / dt - this.dragVEl) * k;
    this.lastX = x; this.lastY = y; this.lastMoveT = t;
    if (Math.abs(dAz) + Math.abs(dEl) > 0) this.moved = true;
  }
  up() {
    if (!this.dragging) return;
    this.dragging = false;
    // a flick keeps turning, never by more than about half a turn
    if (performance.now() - this.lastMoveT < 60) {
      const cap = 3.2, sp = Math.hypot(this.dragVAz, this.dragVEl);
      const f = sp > cap ? cap / sp : 1;
      this.vAz = this.dragVAz * f; this.vEl = this.dragVEl * f;
    }
  }
  get isDragging() { return this.dragging; }

  wheel(dx: number, dy: number, lines: boolean, zoom: boolean, x: number, y: number) {
    this.flight = null;
    if (lines || zoom) {
      this.zoomToward(x, y, Math.exp(-dy * (lines ? 0.0042 : 0.006)));
      return;
    }
    // two fingers: move across the galaxy; the content under the fingers follows them (one px of
    // finger is one px of the plane at the target's depth)
    const k = (this.gDist * 2 * Math.tan((this.camera.fov * Math.PI) / 360)) / Math.max(1, this.H);
    const right = new THREE.Vector3(Math.cos(this.az), 0, -Math.sin(this.az));
    const fwd = new THREE.Vector3(-Math.sin(this.az), 0, -Math.cos(this.az));
    const up = Math.abs(Math.sin(this.el)) > 0.97 ? 1 : 1 / Math.max(0.35, Math.abs(Math.sin(this.el)));
    this.gTarget.addScaledVector(right, -dx * k).addScaledVector(fwd, dy * k * Math.min(up, 2.2));
    this.vAz *= 0.5; this.vEl *= 0.5;
  }
  pinch(delta: number, x: number, y: number) {
    const f = Math.exp(-delta * 1.6);
    this.zoomToward(x, y, f);
    const t = performance.now();
    const dt = Math.max(4, t - this.pinchT) / 1000;
    this.pinchT = t;
    // pinches glide on a little after the fingers stop (at most ~1.4× more)
    this.vZoom = Math.max(-2.6, Math.min(2.6, this.vZoom * 0.5 + 0.25 * (Math.log(f) / dt)));
    this.zoomAt.set(x, y, 0);
  }
  twist(deg: number) { this.gAz -= (deg * Math.PI) / 180; this.flight = null; }
  smartZoom(x: number, y: number) { this.zoomToward(x, y, this.gDist > 40 ? 0.3 : 3); }
  key(dx: number, dy: number, dz: number) {
    this.flight = null;
    this.gAz += dx * 0.12; this.gEl = Math.min(1.53, Math.max(-1.45, this.gEl + dy * 0.1));
    if (dz) this.zoomToward(this.W / 2, this.H / 2, Math.exp(dz * 0.25));
  }

  /** fly to a framing (ease over `dur` s) */
  flyTo(t: THREE.Vector3, d: number, az = this.az, el = this.el, dur = 1.6) {
    // turn the short way round
    let a = az;
    while (a - this.az > Math.PI) a -= Math.PI * 2;
    while (a - this.az < -Math.PI) a += Math.PI * 2;
    this.flight = { t0: performance.now(), dur: dur * 1000, from: { t: this.target.clone(), d: this.dist, az: this.az, el: this.el }, to: { t: t.clone(), d, az: a, el } };
    this.vAz = this.vEl = this.vZoom = 0;
  }
  get flying() { return !!this.flight; }

  /** advance by dt seconds; true while anything still moves */
  update(dt: number): boolean {
    let moving = false;
    if (this.flight) {
      const f = this.flight;
      const k = Math.min(1, (performance.now() - f.t0) / f.dur);
      const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
      // distance moves in log space, with a little pull-back mid-flight over long moves
      const span = f.from.t.distanceTo(f.to.t);
      const hop = Math.sin(Math.PI * e) * Math.min(span * 0.35, 120);
      this.gDist = Math.exp(Math.log(f.from.d) + (Math.log(f.to.d) - Math.log(f.from.d)) * e) + hop;
      this.gTarget.lerpVectors(f.from.t, f.to.t, e);
      this.gAz = f.from.az + (f.to.az - f.from.az) * e;
      this.gEl = f.from.el + (f.to.el - f.from.el) * e;
      this.target.copy(this.gTarget); this.dist = this.gDist; this.az = this.gAz; this.el = this.gEl;
      if (k >= 1) this.flight = null;
      this.apply();
      return true;
    }
    // inertia
    if (!this.dragging && (Math.abs(this.vAz) > 1e-4 || Math.abs(this.vEl) > 1e-4)) {
      this.gAz += this.vAz * dt; this.gEl = Math.min(1.53, Math.max(-1.45, this.gEl + this.vEl * dt));
      const decay = Math.exp(-dt * 4.2);
      this.vAz *= decay; this.vEl *= decay;
      if (Math.abs(this.vAz) < 0.002 && Math.abs(this.vEl) < 0.002) this.vAz = this.vEl = 0;
      moving = true;
    }
    if (Math.abs(this.vZoom) > 1e-3 && performance.now() - this.pinchT > 70) {
      this.zoomToward(this.zoomAt.x, this.zoomAt.y, Math.exp(this.vZoom * dt));
      this.vZoom *= Math.exp(-dt * 8);
      if (Math.abs(this.vZoom) < 0.02) this.vZoom = 0;
      moving = true;
    }
    this.gDist = Math.min(this.maxDist, Math.max(this.minDist, this.gDist));
    // ease to the goals (drags follow closely, zooms and moves glide)
    const kd = 1 - Math.exp(-dt * (this.dragging ? 40 : 14));
    const kz = 1 - Math.exp(-dt * 12);
    const kt = kz;
    const ld = Math.log(this.dist), lg = Math.log(this.gDist);
    const dAz = this.gAz - this.az, dEl = this.gEl - this.el;
    if (Math.abs(lg - ld) > 1e-4 || this.target.distanceToSquared(this.gTarget) > 1e-8 * this.dist * this.dist || Math.abs(dAz) > 1e-5 || Math.abs(dEl) > 1e-5) moving = true;
    this.dist = Math.exp(ld + (lg - ld) * kz);
    this.target.lerp(this.gTarget, kt);
    this.az += dAz * kd; this.el += dEl * kd;
    if (!moving) { this.dist = this.gDist; this.target.copy(this.gTarget); this.az = this.gAz; this.el = this.gEl; }
    this.apply();
    return moving || this.dragging;
  }

  /** set everything at once (no easing); `jumped` tells the app the view changed */
  jumped = false;
  jump(t: THREE.Vector3, d: number, az: number, el: number) {
    this.jumped = true;
    this.target.copy(t); this.gTarget.copy(t);
    this.dist = this.gDist = d; this.az = this.gAz = az; this.el = this.gEl = el;
    this.vAz = this.vEl = this.vZoom = 0; this.flight = null;
    this.apply();
  }

  state() { return { t: this.target.toArray(), d: this.dist, az: this.az, el: this.el }; }
}
