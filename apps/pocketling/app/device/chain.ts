// Ported from Pocketling by Kevin Ngo (https://x.com/kevin_t_ngo), https://github.com/kevintngo/pocketling, MIT.
import {
  CylinderGeometry, InstancedMesh, Material, Matrix4, Mesh, Object3D, Quaternion, SphereGeometry, Vector3, DynamicDrawUsage,
  CapsuleGeometry,
} from 'three/webgpu';

const R = 0.12;
const PITCH = 0.33;
const GRAVITY = -981;
const MAX_BEND = (40 * Math.PI) / 180;
const MIN_SPAN = 2 * PITCH * Math.cos(MAX_BEND / 2);
const CLASP_LEN = 0.62;
const CLASP_R = 0.16;
const H = 1 / 240;
const MAX_STEPS = 24;
const DAMP = Math.exp(-H * 1.6);
const STICK = 10 * H * H;
const V_SLEEP = 0.12, T_SLEEP = 0.4, W_SLEEP = 0.05, W_WAKE = 0.1, A_WAKE = 2, G_WAKE = 0.05;
const ONE = new Vector3(1, 1, 1);

export class Chain {
  readonly group = new Object3D();
  private readonly n: number;
  private readonly p: Float32Array;
  private readonly q: Float32Array;
  private readonly s0: Float32Array;
  readonly o: Float32Array;
  private readonly rel: Float32Array;
  private readonly w: Float32Array;
  private readonly rest: Float32Array;
  private readonly clasp: number;
  private readonly balls: InstancedMesh;
  private readonly links: InstancedMesh;
  private readonly barrel: Mesh;
  private readonly local = new Vector3();
  private readonly tmp = new Vector3();
  private readonly m = new Matrix4();
  private readonly inv = new Matrix4();
  private readonly dev = new Matrix4();
  private readonly carry = new Matrix4();
  private readonly quat = new Quaternion();
  private readonly up = new Vector3(0, 1, 0);
  private readonly pinA: Vector3;
  private readonly pinB: Vector3;
  motion = 0;
  asleep = false;
  private calm = 0;
  private acc = 0;
  private frames = 0;
  private readonly qa = new Quaternion();
  private readonly ta = new Vector3();
  private readonly qb = new Quaternion();
  private readonly tb = new Vector3();
  private readonly qs = new Quaternion();
  private readonly ts = new Vector3();
  private readonly qf = new Quaternion();
  private readonly qi = new Quaternion();
  private readonly sc = new Vector3();
  private readonly hole = new Vector3();
  private readonly holePrev = new Vector3();
  private readonly holeVel = new Vector3();
  private readonly grav = new Vector3();
  private readonly gSleep = new Vector3();

  constructor(material: Material, anchor: { x: number; y: number; z: number }, private readonly sdf: (x: number, y: number, z: number) => number, count: number) {
    this.n = count;
    this.p = new Float32Array(count * 3);
    this.q = new Float32Array(count * 3);
    this.o = new Float32Array(count * 3);
    this.s0 = new Float32Array(count * 3);
    this.rel = new Float32Array(count * 3);
    this.w = new Float32Array(count).fill(1);
    this.rest = new Float32Array(count).fill(PITCH);
    this.pinA = new Vector3(anchor.x - 0.12, anchor.y - 0.06, 0.07);
    this.pinB = new Vector3(anchor.x + 0.12, anchor.y - 0.06, -0.07);
    this.w[0] = 0; this.w[count - 1] = 0;
    this.rest[count - 1] = 0.25;
    this.clasp = Math.round(count * 0.5) + 3;
    this.rest[this.clasp] = CLASP_LEN;
    this.w[this.clasp] = this.w[this.clasp + 1] = 0.35;

    const ballGeo = new SphereGeometry(R, 18, 12);
    const linkGeo = new CylinderGeometry(0.03, 0.03, 1, 6, 1, true);
    this.balls = new InstancedMesh(ballGeo, material, count);
    this.links = new InstancedMesh(linkGeo, material, count);
    this.barrel = new Mesh(new CapsuleGeometry(CLASP_R, CLASP_LEN - 2 * CLASP_R + 0.12, 6, 18), material);
    this.balls.instanceMatrix.setUsage(DynamicDrawUsage);
    this.links.instanceMatrix.setUsage(DynamicDrawUsage);
    this.balls.frustumCulled = false;
    this.links.frustumCulled = false;
    this.barrel.frustumCulled = false;
    this.group.add(this.balls, this.links, this.barrel);
  }

  reset(device: Matrix4, settle: number) {
    const a = this.pinA, b = this.pinB, n = this.n;
    for (let i = 0; i < n; i++) {
      const s = i / (n - 1);
      const x = a.x + (b.x - a.x) * s - 0.5 * Math.sin(2 * Math.PI * s);
      const y = a.y - 2.3 * (1 - Math.cos(2 * Math.PI * s)) / 2;
      const z = a.z + (b.z - a.z) * s;
      this.tmp.set(x, y, z).applyMatrix4(device);
      this.p.set([this.tmp.x, this.tmp.y, this.tmp.z], i * 3);
      this.q.set([this.tmp.x, this.tmp.y, this.tmp.z], i * 3);
      this.o.set([this.tmp.x, this.tmp.y, this.tmp.z], i * 3);
    }
    this.asleep = false;
    this.frames = 0;
    this.calm = 0;
    this.acc = 0;
    for (let s = 0; s < settle * 120; s++) this.step(device, 1 / 120);
    if (!this.asleep) this.sleep(device);
    this.frames = 0;
  }

  step(device: Matrix4, dt: number) {
    const n = this.n, p = this.p, q = this.q, o = this.o, rel = this.rel;
    if (!(dt > 0) && this.frames > 0) return;
    device.decompose(this.tb, this.qb, this.sc);
    const hole = this.hole.copy(this.pinA).add(this.pinB).multiplyScalar(0.5).applyMatrix4(device);
    let spin = 0, accel = 0;
    if (this.frames === 0 || dt <= 0) {
      this.qa.copy(this.qb); this.ta.copy(this.tb); this.qf.copy(this.qb);
      this.holeVel.set(0, 0, 0);
    } else {
      spin = (2 * Math.acos(Math.min(1, Math.abs(this.qf.dot(this.qb))))) / dt;
      this.tmp.copy(hole).sub(this.holePrev).divideScalar(dt);
      if (this.frames > 1) accel = this.tmp.distanceTo(this.holeVel) / dt;
      this.holeVel.copy(this.tmp);
      this.qf.copy(this.qb);
    }
    this.holePrev.copy(hole);
    this.frames++;
    const g = this.grav.set(0, -1, 0).applyQuaternion(this.qi.copy(this.qb).invert());

    if (this.asleep) {
      if (spin > W_WAKE || accel > A_WAKE || g.angleTo(this.gSleep) > G_WAKE) this.wake(device, dt);
      else {
        for (let i = 0; i < n; i++) {
          const k = i * 3;
          const v = this.local.set(rel[k], rel[k + 1], rel[k + 2]).applyMatrix4(device);
          p[k] = q[k] = o[k] = v.x; p[k + 1] = q[k + 1] = o[k + 1] = v.y; p[k + 2] = q[k + 2] = o[k + 2] = v.z;
        }
        this.qa.copy(this.qb); this.ta.copy(this.tb);
        this.acc = 0;
        this.motion = 0;
        return;
      }
    }

    this.acc += dt;
    let steps = Math.floor(this.acc / H + 1e-9);
    if (steps > MAX_STEPS) { this.acc = MAX_STEPS * H; steps = MAX_STEPS; }
    const span = this.acc;
    if (steps > 0) this.inv.compose(this.ta, this.qa, ONE).invert();
    for (let s = 1; s <= steps; s++) {
      const f = (s * H) / span;
      this.qs.slerpQuaternions(this.qa, this.qb, f);
      this.ts.lerpVectors(this.ta, this.tb, f);
      this.dev.compose(this.ts, this.qs, ONE);
      this.carry.multiplyMatrices(this.dev, this.inv);
      this.inv.copy(this.dev).invert();
      this.substep();
    }
    if (steps > 0) {
      const f = (steps * H) / span;
      this.qa.slerp(this.qb, f);
      this.ta.lerp(this.tb, f);
      this.acc = Math.max(0, span - steps * H);
    }

    const ex = this.acc / H, s0 = this.s0;
    this.inv.copy(device).invert();
    let moved = 0;
    for (let i = 1; i < n - 1; i++) {
      const k = i * 3;
      const v = this.local.set(p[k] + (p[k] - s0[k]) * ex, p[k + 1] + (p[k + 1] - s0[k + 1]) * ex, p[k + 2] + (p[k + 2] - s0[k + 2]) * ex)
        .applyMatrix4(this.inv);
      this.outside(v, i);
      moved = Math.max(moved, Math.hypot(v.x - rel[k], v.y - rel[k + 1], v.z - rel[k + 2]));
      rel[k] = v.x; rel[k + 1] = v.y; rel[k + 2] = v.z;
      v.applyMatrix4(device);
      o[k] = v.x; o[k + 1] = v.y; o[k + 2] = v.z;
    }
    const A = this.local.copy(this.pinA).applyMatrix4(device);
    o[0] = A.x; o[1] = A.y; o[2] = A.z;
    const B = this.local.copy(this.pinB).applyMatrix4(device);
    const last = (n - 1) * 3;
    o[last] = B.x; o[last + 1] = B.y; o[last + 2] = B.z;

    const speed = dt > 0 ? moved / dt : 0;
    this.motion = speed / 60;
    if (speed < V_SLEEP && spin < W_SLEEP && accel < A_WAKE) this.calm += dt;
    else this.calm = 0;
    if (this.calm > T_SLEEP) this.sleep(device);
  }

  private sleep(device: Matrix4) {
    const n = this.n, p = this.p, q = this.q, o = this.o, rel = this.rel;
    this.inv.copy(device).invert();
    for (let i = 0; i < n; i++) {
      const k = i * 3;
      const v = this.local.set(o[k], o[k + 1], o[k + 2]).applyMatrix4(this.inv);
      rel[k] = v.x; rel[k + 1] = v.y; rel[k + 2] = v.z;
      p[k] = q[k] = o[k]; p[k + 1] = q[k + 1] = o[k + 1]; p[k + 2] = q[k + 2] = o[k + 2];
    }
    this.s0.set(p);
    device.decompose(this.tb, this.qb, this.sc);
    this.gSleep.set(0, -1, 0).applyQuaternion(this.qi.copy(this.qb).invert());
    this.asleep = true;
    this.calm = 0;
    this.motion = 0;
  }

  private wake(device: Matrix4, dt: number) {
    const n = this.n, p = this.p, q = this.q, s0 = this.s0, rel = this.rel;
    const r = dt > 0 ? H / dt : 0;
    for (let i = 1; i < n - 1; i++) {
      const k = i * 3;
      const v = this.local.set(rel[k], rel[k + 1], rel[k + 2]).applyMatrix4(device);
      q[k] = p[k] - (v.x - p[k]) * r; q[k + 1] = p[k + 1] - (v.y - p[k + 1]) * r; q[k + 2] = p[k + 2] - (v.z - p[k + 2]) * r;
      s0[k] = q[k]; s0[k + 1] = q[k + 1]; s0[k + 2] = q[k + 2];
    }
    this.asleep = false;
    this.calm = 0;
    this.acc = 0;
  }

  private substep() {
    const n = this.n, p = this.p, q = this.q, w = this.w;
    const last = (n - 1) * 3;
    this.s0.set(p);
    for (let i = 1; i < n - 1; i++) {
      const k = i * 3;
      const c = this.tmp.set(p[k], p[k + 1], p[k + 2]).applyMatrix4(this.carry);
      const cx = c.x - p[k], cy = c.y - p[k + 1], cz = c.z - p[k + 2];
      let rx = p[k] - q[k] - cx, ry = p[k + 1] - q[k + 1] - cy, rz = p[k + 2] - q[k + 2] - cz;
      const sp = Math.hypot(rx, ry, rz);
      const keep = sp > 0 ? Math.max(0, sp * DAMP - STICK) / sp : 0;
      rx *= keep; ry *= keep; rz *= keep;
      q[k] = p[k]; q[k + 1] = p[k + 1]; q[k + 2] = p[k + 2];
      p[k] += cx + rx; p[k + 1] += cy + ry + GRAVITY * H * H; p[k + 2] += cz + rz;
    }
    const A = this.local.copy(this.pinA).applyMatrix4(this.dev);
    q[0] = p[0]; q[1] = p[1]; q[2] = p[2];
    p[0] = A.x; p[1] = A.y; p[2] = A.z;
    const B = this.local.copy(this.pinB).applyMatrix4(this.dev);
    q[last] = p[last]; q[last + 1] = p[last + 1]; q[last + 2] = p[last + 2];
    p[last] = B.x; p[last + 1] = B.y; p[last + 2] = B.z;
    for (let it = 0; it < 8; it++) {
      for (let i = 0; i < n - 1; i++) this.link(i, i + 1, this.rest[i], 0.88);
      for (let i = 1; i < n - 1; i++) this.spread(i - 1, i + 1, i === this.clasp || i === this.clasp + 1 ? this.rest[i - 1] + this.rest[i] - 0.02 : MIN_SPAN);
      for (let i = 1; i < n - 1; i++) this.collide(i);
      if (it % 2 === 0) {
        for (let i = 1; i < n - 1; i++)
          for (let j = i + 2; j < n; j++) {
            const a = i * 3, b = j * 3;
            const dx = p[b] - p[a], dy = p[b + 1] - p[a + 1], dz = p[b + 2] - p[a + 2];
            const d2 = dx * dx + dy * dy + dz * dz;
            if (d2 >= 4 * R * R || d2 < 1e-10) continue;
            const d = Math.sqrt(d2), sum = w[i] + w[j] || 1, c = (2 * R - d) / d;
            p[a] -= dx * c * (w[i] / sum); p[a + 1] -= dy * c * (w[i] / sum); p[a + 2] -= dz * c * (w[i] / sum);
            p[b] += dx * c * (w[j] / sum); p[b + 1] += dy * c * (w[j] / sum); p[b + 2] += dz * c * (w[j] / sum);
          }
      }
    }
  }

  private link(i: number, j: number, len: number, slack: number) {
    const p = this.p, w = this.w, a = i * 3, b = j * 3;
    const dx = p[b] - p[a], dy = p[b + 1] - p[a + 1], dz = p[b + 2] - p[a + 2];
    const d = Math.hypot(dx, dy, dz) || 1e-6;
    const target = d > len ? len : d < len * slack ? len * slack : d;
    if (target === d) return;
    const sum = w[i] + w[j];
    if (sum === 0) return;
    const c = (d - target) / d;
    p[a] += dx * c * (w[i] / sum); p[a + 1] += dy * c * (w[i] / sum); p[a + 2] += dz * c * (w[i] / sum);
    p[b] -= dx * c * (w[j] / sum); p[b + 1] -= dy * c * (w[j] / sum); p[b + 2] -= dz * c * (w[j] / sum);
  }

  private spread(i: number, j: number, min: number) {
    const p = this.p, w = this.w, a = i * 3, b = j * 3;
    const dx = p[b] - p[a], dy = p[b + 1] - p[a + 1], dz = p[b + 2] - p[a + 2];
    const d = Math.hypot(dx, dy, dz) || 1e-6;
    if (d >= min) return;
    const sum = w[i] + w[j];
    if (sum === 0) return;
    const c = ((d - min) / d) * 0.5;
    p[a] += dx * c * (w[i] / sum); p[a + 1] += dy * c * (w[i] / sum); p[a + 2] += dz * c * (w[i] / sum);
    p[b] -= dx * c * (w[j] / sum); p[b + 1] -= dy * c * (w[j] / sum); p[b + 2] -= dz * c * (w[j] / sum);
  }

  private outside(l: Vector3, i: number) {
    const r = i === this.clasp || i === this.clasp + 1 ? CLASP_R : R;
    const d = this.sdf(l.x, l.y, l.z) - r;
    if (d >= 0) return false;
    const e = 0.01;
    const gx = this.sdf(l.x + e, l.y, l.z) - this.sdf(l.x - e, l.y, l.z);
    const gy = this.sdf(l.x, l.y + e, l.z) - this.sdf(l.x, l.y - e, l.z);
    const gz = this.sdf(l.x, l.y, l.z + e) - this.sdf(l.x, l.y, l.z - e);
    const gl = Math.hypot(gx, gy, gz) || 1;
    l.x -= (gx / gl) * d; l.y -= (gy / gl) * d; l.z -= (gz / gl) * d;
    return true;
  }

  private collide(i: number) {
    const p = this.p, k = i * 3;
    const l = this.local.set(p[k], p[k + 1], p[k + 2]).applyMatrix4(this.inv);
    if (!this.outside(l, i)) return;
    l.applyMatrix4(this.dev);
    const q = this.q;
    p[k] = l.x; p[k + 1] = l.y; p[k + 2] = l.z;
    q[k] += (p[k] - q[k]) * 0.15; q[k + 1] += (p[k + 1] - q[k + 1]) * 0.15; q[k + 2] += (p[k + 2] - q[k + 2]) * 0.15;
  }

  /** desktop port: the window jumped (another display, put back where it was): carry the chain
   *  along instead of letting it whip across the gap */
  shift(dx: number, dy: number) {
    for (const a of [this.p, this.q, this.o, this.s0]) for (let i = 0; i < a.length; i += 3) { a[i] += dx; a[i + 1] += dy; }
    this.holePrev.x += dx; this.holePrev.y += dy;
    this.ta.x += dx; this.ta.y += dy;
  }

  sync() {
    const p = this.o, n = this.n, c = this.clasp;
    const dir = new Vector3(), mid = new Vector3(), s = new Vector3(1, 1, 1);
    const hidden = new Matrix4().makeScale(0, 0, 0);
    for (let i = 0; i < n; i++) {
      if (i === c || i === c + 1) this.balls.setMatrixAt(i, hidden);
      else { this.m.makeTranslation(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]); this.balls.setMatrixAt(i, this.m); }
      if (i === n - 1) { this.links.setMatrixAt(i, hidden); continue; }
      const j = i + 1;
      dir.set(p[j * 3] - p[i * 3], p[j * 3 + 1] - p[i * 3 + 1], p[j * 3 + 2] - p[i * 3 + 2]);
      const len = dir.length() || 1e-6;
      mid.set(p[i * 3] + dir.x / 2, p[i * 3 + 1] + dir.y / 2, p[i * 3 + 2] + dir.z / 2);
      this.quat.setFromUnitVectors(this.up, dir.multiplyScalar(1 / len));
      if (i === c) {
        this.barrel.position.copy(mid);
        this.barrel.quaternion.copy(this.quat);
        this.links.setMatrixAt(i, hidden);
        continue;
      }
      s.set(1, len, 1);
      this.m.compose(mid, this.quat, s);
      this.links.setMatrixAt(i, this.m);
    }
    this.balls.instanceMatrix.needsUpdate = true;
    this.links.instanceMatrix.needsUpdate = true;
  }
}
