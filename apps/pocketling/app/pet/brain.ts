// Ported from Pocketling by Kevin Ngo (https://x.com/kevin_t_ngo), https://github.com/kevintngo/pocketling, MIT.
import { Matrix3, Matrix4, Quaternion, Vector3 } from 'three/webgpu';
import { EYE, neutralPose, neutralProps } from './pose';
import type { Pose, Props } from './pose';
import { Care, GAINS, THRESH } from './care';
import type { Mood } from './care';
import { CAM, clampWalk, groundY, MOUND_R, project, rayAt, RES } from './world';

export const FPS = 12;
const DT = 1 / FPS;
const TAU = Math.PI * 2;
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const rnd = (a: number, b: number) => a + Math.random() * (b - a);
const irnd = (a: number, b: number) => Math.floor(rnd(a, b + 1));
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

const HOP: [number, number][] = [
  [0.88, 0], [0.8, 0], [1.17, 0.05], [1.1, 0.12], [1.03, 0.155], [1.0, 0.165], [1.03, 0.14], [1.09, 0.07],
  [0.79, 0], [1.07, 0], [0.97, 0], [1.0, 0],
];

class Faller {
  p = new Vector3();
  v = new Vector3();
  rest = false;
  impact = -1;
  bounces = 0;
  spin = new Quaternion();
  contain = true;
  constructor(public radius: number, public bounce: number, public roll = false) {}
  step(): boolean {
    let hit = false;
    const n = 6, h = DT / n;
    for (let i = 0; i < n; i++) {
      if (this.rest) break;
      this.v.y -= 6.5 * h;
      this.p.addScaledVector(this.v, h);
      const g = groundY(this.p.x, this.p.z) + (this.roll ? this.radius : 0);
      if (this.p.y < g) {
        this.p.y = g;
        if (this.v.y < -0.35) {
          this.v.y *= -this.bounce; hit = true; this.bounces++;
          const k = this.roll ? 0.55 : 0.8;
          this.v.x *= k; this.v.z *= k;
        }
        else {
          this.v.y = 0;
          const rim = Math.hypot(this.p.x / 0.56, this.p.z / 0.42);
          const k = Math.max(0, 1 - (this.roll ? (rim > 1 ? 9 : 3) : 8) * h);
          this.v.x *= k; this.v.z *= k;
          if (Math.hypot(this.v.x, this.v.z) < 0.03) { this.rest = true; this.v.set(0, 0, 0); }
        }
      }
      if (this.contain && this.p.y < groundY(this.p.x, this.p.z) + this.radius + 0.05) {
        const ex = this.p.x / 0.56, ez = this.p.z / 0.42, k = Math.hypot(ex, ez);
        if (k > 1) {
          const nx = ex / k / 0.56, nz = ez / k / 0.42, nl = Math.hypot(nx, nz);
          const vn = (this.v.x * nx + this.v.z * nz) / nl;
          if (vn > 0) { this.v.x -= (1.3 * vn * nx) / nl; this.v.z -= (1.3 * vn * nz) / nl; }
          this.p.x /= k; this.p.z /= k;
        }
      }
      if (this.roll) {
        const sp = Math.hypot(this.v.x, this.v.z);
        if (sp > 1e-4) {
          _ax.set(this.v.z, 0, -this.v.x).normalize();
          _q.setFromAxisAngle(_ax, (sp * h) / this.radius);
          this.spin.premultiply(_q);
        }
      }
    }
    if (hit) this.impact = 0;
    else if (this.impact >= 0) this.impact++;
    return hit;
  }
  launch(vx: number, vy: number, vz: number) { this.v.set(vx, vy, vz); this.rest = false; }
}
const _ax = new Vector3();
const _q = new Quaternion();

interface Action {
  name: string;
  f: number;
  step(b: Brain): boolean;
  end?(b: Brain): void;
  soft?: boolean;
}

interface Finger {
  on: boolean; u: number; v: number; down: number; path: number; rub: number; lastRub: number;
  startedOnBody: boolean;
}

export class Brain {
  pose: Pose = neutralPose();
  props: Props = neutralProps();
  frame = 0;
  x = 0;
  z = 0.03;
  yaw = 0.35;
  act: Action | null = null;
  mood: Mood = 'content';

  gx = 0; gy = 0; gtx = 0; gty = 0; nextLook = 20;
  noLook = false; noBlink = false;
  blinkF = -1; nextBlink = 40;
  flop = 0; flopV = 0; tailW = 0; tailV = 0;
  prevSq = 1; prevHop = 0; prevVy = 0; prevYaw = 0.35;
  walkPh = 0;
  nextIdle = 50;
  tiltRoll = 0; tiltPitch = 0; leanR = 0; leanP = 0; dizzyMeter = 0;
  finger: Finger = { on: false, u: 0, v: 0, down: 0, path: 0, rub: 0, lastRub: -99, startedOnBody: false };
  petting = false;
  lastPetJoy = -999;
  bubbleT = 0;
  egg: { cracks: number; hatch: number; wobT: number; wobA: number; next: number; selfWobs: number } | null = null;

  constructor(public care: Care) {
    this.mood = care.mood();
    if (!care.hatched) {
      this.egg = { cracks: 0, hatch: -1, wobT: -99, wobA: 0, next: 18, selfWobs: 0 };
      this.x = -0.16; this.z = 0;
    }
  }

  start(a: Action) {
    this.act?.end?.(this);
    this.act = a;
  }

  step() {
    this.frame++;
    this.mood = this.care.mood();
    const p = this.pose;
    Object.assign(p, neutralPose());
    p.footL = [0, 0, 0];
    p.footR = [0, 0, 0];
    this.noLook = this.noBlink = false;
    this.props.bubble = 0;
    this.props.bubblePop = 0;
    this.props.dizzy = 0;
    const bu = this.props.burst;
    if (bu.age >= 0 && ++bu.age > 9) bu.age = -1;
    if (this.egg) {
      this.eggStep(p);
      if (this.egg) return;
      Object.assign(p, neutralPose());
      p.footL = [0, 0, 0];
      p.footR = [0, 0, 0];
    }
    this.baseline(p);
    if (this.act) {
      const a = this.act;
      const done = a.step(this);
      a.f++;
      if (done && this.act === a) { a.end?.(this); this.act = null; }
    } else this.idle(p);
    this.finish(p);
  }

  private baseline(p: Pose) {
    const t = this.frame * DT;
    p.x = this.x; p.z = this.z; p.yaw = this.yaw;
    const asleep = this.mood === 'asleep';
    const breath = Math.sin((t * TAU) / (asleep ? 3.6 : 2.4));
    p.sq = 1 + (asleep ? 0.035 : 0.018) * breath;
    let horn = 0.42;
    switch (this.mood) {
      case 'happy': horn = 0.3; p.mouthCurve = 0.7; break;
      case 'content': horn = 0.42; p.mouthCurve = 0.3; break;
      case 'hungry': horn = 0.95; p.sq -= 0.06; p.pitch = 0.08; p.mouthCurve = -0.55; p.armL = p.armR = -0.3; break;
      case 'tired': horn = 0.88; p.sq -= 0.05; p.lid = 0.62; p.roll = 0.06 * Math.sin(t * 1.4); p.pitch = 0.05 + 0.03 * Math.sin(t * 0.7); p.mouthOpen = 0.1; p.mouthWide = 0.7; p.mouthCurve = 0; p.gazeY = -0.3; break;
      case 'neglected': horn = 1.2; p.sq -= 0.1; p.pitch = 0.1; p.lid = 0.32; p.mouthCurve = -0.7; p.tailLift = -0.25; p.armL = p.armR = -0.35; p.gazeY = -0.4; break;
      case 'asleep': horn = 0.86; p.sq -= 0.08; p.eyeMode = EYE.sleep; p.mouthCurve = 0.25; p.armL = p.armR = -0.2; p.tailLift = -0.2; break;
    }
    p.hornL = p.hornR = horn;
  }

  homeYaw(): number {
    if (this.mood === 'neglected') return this.x >= 0 ? 0.85 : -0.85;
    if (this.mood === 'asleep') return this.x > 0.1 ? -0.2 : 0.2;
    if (this.mood === 'tired') return this.x > 0.08 ? -0.2 : 0.2;
    return this.x > 0.08 ? -0.38 : 0.38;
  }

  private idle(p: Pose) {
    const t = this.frame * DT;
    const f = this.finger;
    if (f.on && !this.petting && !f.startedOnBody && this.mood !== 'asleep' && this.mood !== 'neglected') {
      const w = this.fingerWorld(f.u, f.v);
      this.lookAt(w.look);
      const want = Math.atan2(w.look.x - this.x, w.look.z - this.z);
      this.turnToward(lerp(this.yaw, want, 0.6), 0.25);
      if (this.frame - f.down > 7 && w.ground) {
        const [tx, tz] = clampWalk(w.ground[0], w.ground[1]);
        if (Math.hypot(tx - this.x, tz - this.z) > 0.08) this.start(new WalkTo(tx, tz, 0.36, 2.8, true));
      }
      return;
    }
    this.turnToward(this.homeYaw() + (this.mood === 'neglected' ? 0 : this.gx * 0.22), this.mood === 'neglected' ? 0.12 : 0.1);
    if (Math.abs(wrap(this.homeYaw() - this.yaw)) > 0.25 && this.mood !== 'asleep') this.stepPose(0.45);
    this.lookIdle();
    if (this.mood === 'happy') {
      const k = Math.sin(t * TAU * 1.15);
      p.hop += Math.max(0, k) * 0.016;
      p.sq += 0.04 * k;
      p.mouthWide = 1.15;
      if (this.frame % 50 < 6) { p.eyeMode = EYE.happy; p.blush = 0.4; this.noBlink = true; }
    }
    if (this.mood === 'asleep') this.sleepBubble();
    if (--this.nextIdle <= 0) this.idleFidget();
  }

  private idleFidget() {
    const m = this.mood;
    const r = Math.random();
    const wander = () => {
      const a = rnd(0, TAU), k = rnd(0.4, 1);
      const [tx, tz] = clampWalk(Math.cos(a) * 0.36 * k, Math.sin(a) * 0.2 * k);
      return new WalkTo(tx, tz, m === 'hungry' ? 0.2 : 0.3, m === 'happy' ? 2.8 : 2.4);
    };
    switch (m) {
      case 'happy':
        this.start(r < 0.4 ? new Hop(r < 0.12 ? 2 : 1) : r < 0.75 ? wander() : new LookAround());
        this.nextIdle = irnd(36, 72);
        break;
      case 'content':
        this.start(r < 0.4 ? wander() : r < 0.7 ? new LookAround() : new WeightShift());
        this.nextIdle = irnd(48, 110);
        break;
      case 'hungry':
        this.start(r < 0.6 ? new Rumble() : r < 0.8 ? new WeightShift() : wander());
        this.nextIdle = irnd(48, 84);
        break;
      case 'tired':
        this.start(r < 0.6 ? new Yawn() : new Nod());
        this.nextIdle = irnd(48, 84);
        break;
      case 'neglected':
        this.start(r < 0.7 ? new GlanceBack() : new WeightShift());
        this.nextIdle = irnd(72, 140);
        break;
      case 'asleep':
        if (r < 0.3) this.start(new Stir());
        this.nextIdle = irnd(180, 360);
        break;
    }
  }

  private lookIdle() {
    if (this.frame < this.nextLook) return;
    const r = Math.random();
    if (this.mood === 'asleep') { this.gtx = 0; this.gty = 0; }
    else if (this.mood === 'hungry' && r < 0.35) { this.gtx = rnd(-0.2, 0.2); this.gty = -1; }
    else if (this.mood === 'neglected') { this.gtx = rnd(-0.6, 0.6); this.gty = rnd(-0.8, -0.3); }
    else if (r < 0.45) this.lookAt(CAM.pos);
    else { this.gtx = rnd(-1, 1); this.gty = rnd(-0.6, 0.5); }
    this.nextLook = this.frame + irnd(16, 46);
  }

  private sleepBubble() {
    const period = 3.6 * FPS, n = 3, cycle = n * period + 14;
    const c = this.bubbleT++ % cycle;
    if (c >= n * period + 1) return;
    if (c >= n * period) { this.props.bubble = 0.085; this.props.bubblePop = 1; return; }
    const breath = Math.sin((this.frame * DT * TAU) / 3.6);
    this.props.bubble = 0.028 + 0.045 * (c / (n * period)) + 0.014 * breath;
  }

  private eggStep(p: Pose) {
    const e = this.egg!;
    p.x = this.x; p.z = this.z; p.yaw = 0.35;
    p.sq = 1 + 0.012 * Math.sin((this.frame * DT * TAU) / 2.4);
    if (e.hatch < 0 && this.care.lights && this.frame >= e.next) {
      e.selfWobs++;
      this.wobble(0.09 + 0.02 * e.selfWobs);
      if (e.selfWobs === 2 || e.selfWobs >= 4) this.crack();
      e.next = this.frame + irnd(24, 36);
    }
    const k = this.frame - e.wobT;
    if (k < 20) p.roll = e.wobA * Math.sin(k * 1.6) * Math.exp(-k * 0.2);
    if (e.hatch >= 0) {
      const h = e.hatch++;
      p.roll = (h % 2 ? 1 : -1) * (0.05 + 0.012 * h);
      p.sq *= 1 + 0.05 * Math.sin(h * 2.1);
      if (h >= 9) { this.hatchOut(); return; }
    }
    this.props.egg = 1 + Math.min(1, e.cracks / 3);
  }

  private wobble(a: number) {
    const e = this.egg!;
    e.wobT = this.frame;
    e.wobA = a * (Math.random() < 0.5 ? -1 : 1);
  }

  private crack() {
    const e = this.egg!;
    if (e.hatch >= 0) return;
    e.cracks++;
    if (e.cracks >= 3) e.hatch = 0;
  }

  knock() {
    const e = this.egg;
    if (!e || e.hatch >= 0 || this.frame - e.wobT < 4) return;
    this.wobble(0.2);
    this.crack();
  }

  private hatchOut() {
    const gy = groundY(this.x, this.z);
    Object.assign(this.props.burst, { age: 0, x: this.x, y: gy + 0.3, z: this.z });
    this.props.egg = 0;
    this.egg = null;
    this.care.hatched = true;
    this.care.save();
    this.yaw = 0.3;
    this.start(new Hatch(this.x, this.z));
  }

  recover() {
    this.act = null;
    this.x = 0; this.z = 0.03; this.yaw = this.prevYaw = 0.35;
    this.gx = this.gy = this.gtx = this.gty = 0;
    this.flop = this.flopV = this.tailW = this.tailV = 0;
    this.prevSq = 1; this.prevHop = 0; this.prevVy = 0;
    this.walkPh = 0;
    this.tiltRoll = this.tiltPitch = this.leanR = this.leanP = 0;
    this.dizzyMeter = 0;
    this.finger.on = false;
    const fresh = neutralProps();
    fresh.egg = this.props.egg;
    this.props = fresh;
    if (!Number.isFinite(this.frame)) this.frame = 0;
  }

  private finish(p: Pose) {
    const vy = p.hop - this.prevHop;
    const ay = vy - this.prevVy;
    this.flopV += -this.flop * 0.42 - this.flopV * 0.36 - (p.sq - this.prevSq) * 1.5 - ay * 5;
    this.flop = clamp(this.flop + this.flopV, -0.5, 0.7);
    p.hornL = clamp(p.hornL + this.flop, 0.05, 1.6);
    p.hornR = clamp(p.hornR + this.flop, 0.05, 1.6);
    const dyaw = wrap(p.yaw - this.prevYaw);
    this.tailV += -this.tailW * 0.4 - this.tailV * 0.3 - dyaw * 1.4;
    this.tailW = clamp(this.tailW + this.tailV, -1, 1);
    p.tail += this.tailW;
    this.prevSq = p.sq; this.prevHop = p.hop; this.prevVy = vy; this.prevYaw = p.yaw;

    if (this.frame >= this.nextBlink) {
      this.blinkF = 0;
      this.nextBlink = this.frame + (Math.random() < 0.2 ? 5 : irnd(30, 72));
    }
    if (this.blinkF >= 0) {
      const seq = [0.5, 0, 0.55];
      if (!this.noBlink && p.eyeMode === EYE.open) p.eyeOpen = Math.min(p.eyeOpen, seq[this.blinkF]);
      if (++this.blinkF >= seq.length) this.blinkF = -1;
    }
    if (!this.noLook) {
      this.gx += (this.gtx - this.gx) * 0.65;
      this.gy += (this.gty - this.gy) * 0.65;
    }
    p.gazeX = clamp(p.gazeX + this.gx, -1, 1);
    p.gazeY = clamp(p.gazeY + this.gy, -1, 1);
    this.leanR += (this.tiltRoll - this.leanR) * 0.45;
    this.leanP += (this.tiltPitch - this.leanP) * 0.45;
    p.roll += this.leanR;
    p.pitch += this.leanP;
    for (const h of this.props.hearts) {
      if (!h.on) continue;
      h.age++;
      h.y += 0.03;
      h.x += Math.sin(h.age * 1.4) * 0.008;
      h.size = h.age < 3 ? [0.05, 0.085, 0.1][h.age] : h.age > 12 ? h.size * 0.72 : 0.1;
      if (h.age > 16) h.on = false;
    }
  }

  turnToward(target: number, rate: number): boolean {
    const d = wrap(target - this.yaw);
    this.yaw = wrap(this.yaw + clamp(d, -rate, rate));
    this.pose.yaw = this.yaw;
    return Math.abs(d) <= rate;
  }

  walkStep(tx: number, tz: number, speed: number, cadence: number): boolean {
    const dx = tx - this.x, dz = tz - this.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 0.015) return true;
    const want = Math.atan2(dx, dz);
    const aligned = this.turnToward(want, 0.32) || Math.abs(wrap(want - this.yaw)) < 0.7;
    this.walkPh += TAU * cadence * DT * 0.5;
    if (aligned) {
      const v = Math.min(speed * DT, dist);
      [this.x, this.z] = clampWalk(this.x + (dx / dist) * v, this.z + (dz / dist) * v);
      this.pose.x = this.x; this.pose.z = this.z;
      this.stepPose(1);
    } else this.stepPose(0.5);
    if (Math.hypot(tx - this.x, tz - this.z) > dist - 1e-4 && dist < 0.05) return true;
    return false;
  }

  stepPose(amount: number) {
    const p = this.pose, ph = this.walkPh;
    const s = Math.sin(ph), c = Math.cos(ph);
    p.footL = [Math.max(0, s) * 0.05 * amount, c * 0.045 * amount, Math.max(0, s) * 0.5 * amount];
    p.footR = [Math.max(0, -s) * 0.05 * amount, -c * 0.045 * amount, Math.max(0, -s) * 0.5 * amount];
    p.roll += -s * 0.1 * amount;
    p.hop += Math.abs(s) * 0.016 * amount;
    p.sq += -0.035 * Math.cos(2 * ph) * amount;
    p.swingL = c * 0.6 * amount;
    p.swingR = -c * 0.6 * amount;
    p.armL += 0.15 * amount; p.armR += 0.15 * amount;
  }

  hopPose(f: number, scale = 1): boolean {
    if (f >= HOP.length) return true;
    const [s, h] = HOP[f];
    this.pose.sq *= lerp(1, s, scale);
    this.pose.hop += h * scale;
    if (h > 0.08) { this.pose.armL += 0.7 * scale; this.pose.armR += 0.7 * scale; }
    return false;
  }

  lookAt(w: Vector3) {
    const hx = w.x - this.x, hy = w.y - (groundY(this.x, this.z) + 0.42), hz = w.z - this.z;
    const c = Math.cos(-this.yaw), s = Math.sin(-this.yaw);
    const lx = c * hx + s * hz, lz = -s * hx + c * hz;
    this.gtx = clamp(Math.atan2(lx, Math.max(lz, 0.05)) / 0.9, -1, 1);
    this.gty = clamp(Math.atan2(hy, Math.hypot(lx, lz)) / 0.6, -1, 1);
  }

  spawnHeart(side = Math.random() < 0.5 ? -1 : 1) {
    const h = this.props.hearts.find((x) => !x.on);
    if (!h) return;
    const c = Math.cos(this.yaw), s = Math.sin(this.yaw);
    const lx = side * 0.28, lz = 0.05;
    h.on = true;
    h.x = this.x + c * lx + s * lz;
    h.z = this.z - s * lx + c * lz;
    h.y = groundY(this.x, this.z) + 0.62;
    h.size = 0.05;
    h.age = 0;
  }

  clearProps() {
    this.props.berry.on = false;
    this.props.ball.on = false;
  }

  fingerWorld(u: number, v: number) {
    const d = rayAt(u, v, new Vector3());
    const toCre = Math.hypot(this.x - CAM.pos.x, groundY(this.x, this.z) + 0.4 - CAM.pos.y, this.z - CAM.pos.z);
    const look = CAM.pos.clone().addScaledVector(d, toCre - 1.4);
    let ground: [number, number] | null = null;
    const t = (0.12 - CAM.pos.y) / d.y;
    if (t > 0) {
      const gx = CAM.pos.x + d.x * t, gz = CAM.pos.z + d.z * t;
      if ((gx / (MOUND_R.x * 0.8)) ** 2 + (gz / (MOUND_R.z * 0.8)) ** 2 < 1) ground = [gx, gz];
    }
    return { look, ground };
  }

  onBody(u: number, v: number): boolean {
    const c = new Vector3(this.x, groundY(this.x, this.z) + this.pose.hop + 0.34 * this.pose.sq, this.z);
    const pr = project(c);
    const r = 0.4 / (pr.depth * CAM.pix);
    const dx = u * RES - pr.x, dy = v * RES - pr.y;
    return Math.hypot(dx / r, dy / (r * 1.05)) < 1;
  }

  feed() {
    if (this.egg) { this.knock(); return; }
    if (this.mood === 'asleep') { this.start(new Stir()); return; }
    if (this.act && !this.act.soft) return;
    this.start(this.care.food > THRESH.full ? new Eat(this, true) : new Eat(this, false));
  }

  play() {
    if (this.egg) { this.knock(); return; }
    if (this.mood === 'asleep') { this.start(new Stir()); return; }
    if (this.act && !this.act.soft) return;
    this.start(this.care.energy < THRESH.exhausted ? new Yawn(true) : new Play(this));
  }

  lights() {
    this.care.lights = !this.care.lights;
    this.clearProps();
    this.mood = this.care.mood();
    this.bubbleT = 0;
    if (this.egg) return;
    this.start(this.care.lights ? new Wake() : new Settle());
  }

  greet() { if (!this.egg) this.start(new Greet()); }

  dizzy() { if (this.egg) { this.knock(); return; } if (this.mood !== 'asleep') this.start(new Dizzy()); else this.start(new Stir()); }

  touch(phase: string, u: number, v: number) {
    const f = this.finger;
    if (this.egg) { if (phase === 'down') this.knock(); return; }
    const body = this.onBody(u, v);
    if (phase === 'down') {
      Object.assign(f, { on: true, u, v, down: this.frame, path: 0, rub: 0, lastRub: -99, startedOnBody: body });
      return;
    }
    if (!f.on) return;
    const d = Math.hypot(u - f.u, v - f.v);
    f.path += d;
    f.u = u; f.v = v;
    if (phase === 'move') {
      if (body && d > 0.002) {
        f.rub += d;
        f.lastRub = this.frame;
        if (f.rub > 0.05 && !(this.act instanceof Petted) && (!this.act || this.act.soft)) this.start(new Petted());
      }
      return;
    }
    f.on = false;
    const short = this.frame - f.down < 8 && f.path < 0.03;
    if (phase === 'up' && short) {
      if (body) {
        if (this.mood === 'asleep') this.start(new Stir());
        else if (!this.act || this.act.soft) this.start(new Boop());
      } else if (this.mood !== 'asleep' && this.mood !== 'neglected' && (!this.act || this.act.soft)) {
        const w = this.fingerWorld(u, v);
        if (w.ground) { const [tx, tz] = clampWalk(w.ground[0], w.ground[1]); this.start(new WalkTo(tx, tz, 0.34, 2.8, true)); }
      }
    }
  }
}

class WalkTo implements Action {
  name = 'walk'; f = 0; soft = true; settle = -1;
  constructor(public tx: number, public tz: number, public speed = 0.3, public cadence = 2.4, public faceCam = false) {}
  step(b: Brain) {
    if (this.settle >= 0) {
      const s = [0.93, 1.04, 0.99][this.settle++];
      b.pose.sq *= s;
      if (this.faceCam) b.lookAt(CAM.pos);
      return this.settle >= 3;
    }
    if (b.finger.on && !b.finger.startedOnBody) {
      const w = b.fingerWorld(b.finger.u, b.finger.v);
      if (w.ground) [this.tx, this.tz] = clampWalk(w.ground[0], w.ground[1]);
      b.lookAt(w.look);
    } else b.lookAt(new Vector3(this.tx, groundY(this.tx, this.tz) + 0.3, this.tz).addScaledVector(new Vector3(Math.sin(b.yaw), 0, Math.cos(b.yaw)), 0.5));
    if (b.walkStep(this.tx, this.tz, this.speed, this.cadence) || this.f > 120) this.settle = 0;
    return false;
  }
}

class Hop implements Action {
  name = 'hop'; f = 0; soft = true;
  constructor(public n = 1, public scale = 1) {}
  step(b: Brain) {
    const k = this.f % HOP.length, i = Math.floor(this.f / HOP.length);
    if (i >= this.n) return true;
    b.hopPose(k, this.scale);
    if (k >= 2 && k <= 8) { b.pose.eyeMode = EYE.happy; b.noBlink = true; }
    return false;
  }
}

class LookAround implements Action {
  name = 'look'; f = 0; soft = true;
  side = Math.random() < 0.5 ? -1 : 1;
  step(b: Brain) {
    const f = this.f;
    b.noLook = true;
    const ph = f < 10 ? this.side : f < 22 ? -this.side : 0;
    b.gtx = ph; b.gty = rnd(-0.1, 0.3);
    b.gx += (b.gtx - b.gx) * 0.65; b.gy += (b.gty - b.gy) * 0.65;
    b.pose.yaw += ph * 0.35 * Math.min(1, (f % 12) / 3);
    if (f === 10 || f === 22) b.pose.sq *= 0.97;
    return f >= 28;
  }
}

class WeightShift implements Action {
  name = 'shift'; f = 0; soft = true;
  side = Math.random() < 0.5 ? -1 : 1;
  step(b: Brain) {
    const k = Math.sin((Math.min(this.f, 10) / 10) * Math.PI);
    b.pose.roll += this.side * 0.09 * k;
    const foot: [number, number, number] = [0.035 * k, 0.01, 0.3 * k];
    if (this.side > 0) b.pose.footR = foot; else b.pose.footL = foot;
    b.pose.sq *= 1 - 0.03 * k;
    return this.f >= 11;
  }
}

class Rumble implements Action {
  name = 'rumble'; f = 0; soft = true;
  step(b: Brain) {
    const f = this.f, p = b.pose;
    b.noLook = true;
    b.gtx = 0; b.gty = -1;
    b.gx += (b.gtx - b.gx) * 0.65; b.gy += (b.gty - b.gy) * 0.65;
    p.pitch += 0.08;
    p.armL = p.armR = -0.55;
    p.swingL = p.swingR = 0.9;
    if (f >= 5 && f < 13) {
      p.sq *= f % 2 ? 0.95 : 1.02;
      p.roll += f % 2 ? 0.035 : -0.035;
      p.mouthCurve = -0.9;
    }
    return f >= 20;
  }
}

class Yawn implements Action {
  name = 'yawn'; f = 0; soft = true;
  constructor(public refusing = false) {}
  step(b: Brain) {
    const f = this.f, p = b.pose;
    b.noBlink = true;
    const k = f < 3 ? f / 3 : f < 12 ? 1 : Math.max(0, 1 - (f - 12) / 4);
    p.sq *= 1 + 0.09 * k;
    p.pitch -= 0.12 * k;
    p.mouthOpen = k;
    p.mouthWide = 1 + 0.2 * k;
    p.tongue = k > 0.6 ? 1 : 0;
    p.armL += 0.9 * k; p.armR += 0.9 * k;
    if (k > 0.3) p.eyeMode = EYE.squeeze;
    if (f > 15) { p.lid = Math.max(p.lid, 0.6); p.sq *= 0.96; }
    if (this.refusing && f > 15) { p.hornL += 0.3; p.hornR += 0.3; }
    return f >= 22;
  }
}

class Nod implements Action {
  name = 'nod'; f = 0; soft = true;
  step(b: Brain) {
    const f = this.f, p = b.pose;
    const k = f < 8 ? f / 8 : f < 12 ? 1 : f === 12 ? -0.4 : 0;
    p.pitch += 0.22 * k;
    p.lid = Math.max(p.lid, 0.55 + 0.45 * Math.max(0, k));
    if (k >= 1) { p.eyeOpen = 0; }
    if (f === 12) { p.sq *= 1.06; p.eyeSize = 1.08; }
    return f >= 16;
  }
}

class GlanceBack implements Action {
  name = 'glance'; f = 0; soft = true;
  step(b: Brain) {
    const f = this.f, p = b.pose;
    const k = f < 4 ? f / 4 : f < 18 ? 1 : Math.max(0, 1 - (f - 18) / 4);
    p.yaw -= Math.sign(b.yaw) * 0.85 * k;
    b.noLook = true;
    if (k > 0.5) { b.lookAt(CAM.pos); b.gx += (b.gtx - b.gx) * 0.65; b.gy += (b.gty - b.gy) * 0.65; }
    p.mouthCurve = -0.8;
    p.lid = 0.25;
    return f >= 22;
  }
}

class Stir implements Action {
  name = 'stir'; f = 0; soft = true;
  step(b: Brain) {
    const f = this.f, p = b.pose;
    const k = Math.sin((Math.min(f, 10) / 10) * Math.PI);
    p.sq *= 1 - 0.06 * k;
    p.roll += 0.06 * k * (f % 4 < 2 ? 1 : -1);
    p.mouthCurve = f < 6 ? -0.3 : 0.6;
    if (b.mood !== 'asleep') return true;
    return f >= 12;
  }
}

class Boop implements Action {
  name = 'boop'; f = 0; soft = true;
  step(b: Brain) {
    const f = this.f, p = b.pose;
    const sq = [0.84, 0.9, 1.07, 1.02, 0.99, 1, 1, 1, 1, 1][f] ?? 1;
    p.sq *= sq;
    b.noBlink = true;
    if (f < 2) p.eyeMode = EYE.squeeze;
    else if (f < 5) { p.eyeSize = 1.12; b.lookAt(CAM.pos); }
    else p.mouthCurve = 0.8;
    if (f === 3) b.care.add({ joy: 0.01 });
    return f >= 9;
  }
}

class Petted implements Action {
  name = 'petted'; f = 0; soft = false;
  step(b: Brain) {
    const f = this.f, p = b.pose;
    const fingerRubbing = b.finger.on && b.frame - b.finger.lastRub < 10;
    b.petting = fingerRubbing || f < 18;
    if (!b.petting) { b.petting = false; return true; }
    if (b.mood === 'asleep') {
      p.mouthCurve = 1;
      p.blush = 0.6;
      p.sq *= f % 4 < 2 ? 0.96 : 0.98;
      return f >= 14 && !fingerRubbing;
    }
    b.noBlink = true;
    p.eyeMode = EYE.happy;
    p.blush = 1;
    p.mouthCurve = 1;
    p.sq *= (f < 2 ? [0.9, 0.85][f] : f % 4 < 2 ? 0.86 : 0.9);
    p.roll += (b.finger.u - 0.5) * 0.25 * (f % 8 < 4 ? 1 : 0.6);
    p.hornL += f % 4 < 2 ? -0.12 : 0.05;
    p.hornR += f % 4 < 2 ? 0.05 : -0.12;
    p.armL += 0.35; p.armR += 0.35;
    if (f === 4) b.spawnHeart(-1);
    if (f === 13 || (f > 13 && f % 20 === 13)) b.spawnHeart(1);
    if (b.frame - b.lastPetJoy > 36) { b.care.add(GAINS.pet); b.lastPetJoy = b.frame; }
    return false;
  }
  end(b: Brain) { b.petting = false; }
}

class Dizzy implements Action {
  name = 'dizzy'; f = 0; soft = false;
  step(b: Brain) {
    const f = this.f, p = b.pose;
    b.noBlink = true; b.noLook = true;
    if (f < 30) {
      p.eyeMode = EYE.spiral;
      p.spin = -f * 1.1;
      p.roll += 0.15 * Math.sin(f * 0.9);
      p.pitch += 0.09 * Math.cos(f * 0.9);
      p.yaw += 0.22 * Math.sin(f * 0.45);
      p.sq *= 1 + 0.04 * Math.sin(f * 1.8);
      p.mouthOpen = 0.25;
      p.mouthCurve = f % 4 < 2 ? 0.8 : -0.8;
      p.hornL += 0.25 * Math.sin(f * 0.9); p.hornR -= 0.25 * Math.sin(f * 0.9);
      b.props.dizzy = 1 + f * 0.55;
      return false;
    }
    const k = f - 30;
    p.roll += [0.12, -0.12, 0.08, -0.06, 0, 0, 0, 0][k] ?? 0;
    p.eyeMode = k < 3 ? EYE.squeeze : EYE.open;
    return k >= 7;
  }
}

class Greet implements Action {
  name = 'greet'; f = 0; soft = true;
  step(b: Brain) {
    const f = this.f, p = b.pose;
    const low = b.mood === 'hungry' || b.mood === 'neglected' || b.mood === 'tired';
    const n = low ? 12 : 24;
    b.noBlink = true;
    b.lookAt(CAM.pos);
    b.turnToward(low ? 0.3 : b.homeYaw() * 0.5, 0.25);
    if (f < n) {
      b.hopPose(f % 12, low ? 0.55 : f < 12 ? 1 : 0.8);
      p.eyeMode = EYE.happy;
      p.mouthCurve = 1;
      p.blush = 0.5;
      if (f === 6) b.spawnHeart(-1);
      return false;
    }
    return f >= n + 2;
  }
}

class Hatch implements Action {
  name = 'hatch'; f = 0; soft = false;
  lx: number; lz: number;
  constructor(public ex: number, public ez: number) {
    [this.lx, this.lz] = clampWalk(ex + 0.4, ez + 0.1);
  }
  end(b: Brain) { b.props.shell.on = false; }
  step(b: Brain) {
    const f = this.f, p = b.pose, sh = b.props.shell;
    const ex = this.ex, ez = this.ez, gy = groundY(ex, ez);
    b.noBlink = true;

    sh.on = f < 30;
    sh.s = f < 26 ? 1 : Math.max(0.05, 1 - (f - 25) / 4);
    const CAP = [[0.14, -0.5, -0.02, 0], [0.26, -1.1, -0.06, -0.04], [0.31, -1.7, -0.12, -0.09], [0.29, -2.2, -0.18, -0.14],
      [0.2, -2.6, -0.24, -0.2], [0.06, -2.95, -0.28, -0.26], [-0.31, -3.14, -0.3, -0.3]];
    const [up, rx, dx, dz] = CAP[Math.min(f, CAP.length - 1)];
    const rock = f >= 6 ? 0.14 * Math.sin((f - 6) * 1.8) * Math.exp(-(f - 6) * 0.35) : 0;
    Object.assign(sh.cap, { x: ex + dx, y: gy + 0.43 + up, z: ez + dz, rx: rx + rock, rz: 0.15 * Math.min(1, f / 4), px: 0, py: 0.43 });
    const tip = f < 12 ? 0 : f < 16 ? Math.min(1.42, 0.09 * (f - 11) ** 2) : [1.42, 1.3, 1.42, 1.38][f - 16] ?? 1.42;
    const wob = f < 4 ? 0.09 * Math.sin(f * 2.2) * (1 - f / 4) : 0;
    Object.assign(sh.cup, { x: ex - 0.17, y: gy + 0.06, z: ez, rx: 0, rz: tip + wob, px: -0.17, py: 0.06 });

    if (f < 8) {
      const [sc, hop, sq, l] = [[0.5, 0.09, 0.9, 0], [0.66, 0.2, 1.14, 0.12], [0.82, 0.28, 1.08, 0.4], [0.93, 0.24, 1.0, 0.7],
        [1, 0.1, 0.96, 0.92], [1, 0, 0.8, 1], [1, 0, 1.08, 1], [1, 0, 0.98, 1]][f];
      p.scale = sc;
      p.hop += hop;
      p.sq *= sq;
      b.x = lerp(ex, this.lx, l);
      b.z = lerp(ez, this.lz, l);
      p.x = b.x; p.z = b.z;
      p.eyeMode = f < 5 ? EYE.squeeze : EYE.open;
      p.armL = p.armR = f < 5 ? 0.9 : 0.1;
      p.mouthOpen = f < 4 ? 0.5 : 0;
      return false;
    }
    if (f < 20) {
      b.lookAt(CAM.pos);
      p.eyeSize = 1.15;
      p.eyeOpen = [1, 1, 1, 0.5, 0, 0.5, 1, 1, 1, 0.5, 0, 0.5][f - 8];
      p.mouthOpen = 0.18;
      p.mouthWide = 0.6;
      p.hornL -= 0.15; p.hornR -= 0.15;
      return false;
    }
    if (f < 32) {
      b.hopPose(f - 20);
      p.eyeMode = EYE.happy;
      p.mouthCurve = 1;
      p.blush = 0.6;
      if (f === 23) b.spawnHeart(1);
      return false;
    }
    return f >= 33;
  }
}

class Settle implements Action {
  name = 'settle'; f = 0; soft = false;
  step(b: Brain) {
    const f = this.f, p = b.pose;
    b.turnToward(b.homeYaw(), 0.12);
    if (f < 16) {
      const k = f < 3 ? f / 3 : f < 9 ? 1 : Math.max(0, 1 - (f - 9) / 4);
      p.mouthOpen = k;
      p.tongue = k > 0.6 ? 1 : 0;
      p.eyeMode = k > 0.3 ? EYE.squeeze : EYE.sleep;
      p.sq *= 1 + 0.08 * k;
      p.armL += 0.8 * k; p.armR += 0.8 * k;
      return false;
    }
    const k = Math.min(1, (f - 16) / 6);
    p.sq *= lerp(1.04, 1, k);
    return f >= 24;
  }
}

class Wake implements Action {
  name = 'wake'; f = 0; soft = false;
  step(b: Brain) {
    const f = this.f, p = b.pose;
    b.noBlink = true;
    if (f < 2) { p.eyeMode = EYE.squeeze; p.sq *= 0.9; return false; }
    if (f < 10) {
      const k = Math.min(1, (f - 1) / 3);
      p.eyeMode = EYE.squeeze;
      p.sq *= 1 + 0.17 * k;
      p.armL += 1.3 * k; p.armR += 1.3 * k;
      p.pitch -= 0.12 * k;
      p.mouthOpen = 0.8 * k;
      p.tongue = 1;
      p.hornL -= 0.2 * k; p.hornR -= 0.2 * k;
      return false;
    }
    if (f < 13) { p.sq *= 0.92 + (f - 10) * 0.03; p.eyeMode = EYE.sleep; return false; }
    if (f < 15) { p.eyeOpen = f === 13 ? 0.45 : 0.8; return false; }
    if (f < 23) { p.roll += [0.08, -0.08, 0.06, -0.05, 0.03, 0, 0, 0][f - 15]; b.lookAt(CAM.pos); return false; }
    return true;
  }
}

class Eat implements Action {
  name = 'eat'; f = 0; soft = false;
  berry = new Faller(0.07, 0.42);
  phase: 'drop' | 'walk' | 'bite' | 'gulp' | 'joy' | 'shake' | 'poof' = 'drop';
  pf = 0;
  notice = -1;
  bites = 0;
  sx = 0; sz = 0;
  constructor(b: Brain, public refuse: boolean) {
    const side = b.x > 0.05 ? -1 : b.x < -0.05 ? 1 : Math.random() < 0.5 ? -1 : 1;
    let bx = b.x + side * rnd(0.2, 0.28), bz = b.z + rnd(0.34, 0.4);
    const k = Math.hypot(bx / 0.5, bz / 0.44);
    if (k > 1) { bx /= k; bz /= k; }
    this.berry.p.set(bx, groundY(bx, bz) + 1.9, bz);
    Object.assign(b.props.berry, { on: true, x: bx, y: this.berry.p.y, z: bz, sq: 1, bites: 0, scale: 1.25 });
  }
  go(ph: Eat['phase']) { this.phase = ph; this.pf = 0; }
  step(b: Brain) {
    const P = b.props.berry, p = b.pose, be = this.berry;
    const hit = be.step();
    P.x = be.p.x; P.y = be.p.y; P.z = be.p.z;
    P.sq = be.impact === 0 ? 0.62 : be.impact === 1 ? 1.18 : be.impact === 2 ? 0.95 : 1;
    P.biteYaw = Math.atan2(b.x - P.x, b.z - P.z);
    const berryAt = new Vector3(P.x, P.y + 0.07, P.z);
    if (this.phase !== 'bite' && this.phase !== 'gulp' && this.phase !== 'joy') { b.lookAt(berryAt); b.noLook = false; }
    if (hit && be.bounces === 1) this.notice = 0;
    this.pf++;
    switch (this.phase) {
      case 'drop': {
        if (this.notice >= 0 && this.notice < HOP.length) {
          b.hopPose(this.notice++, 0.55);
          p.eyeSize = 1.15;
          b.turnToward(Math.atan2(P.x - b.x, P.z - b.z), 0.2);
        } else if (this.notice < 0 && be.p.y < 1.3) {
          p.eyeSize = 1.1;
          p.hornL -= 0.15; p.hornR -= 0.15;
        }
        if (be.rest && this.notice >= HOP.length) {
          if (this.refuse) { this.go('shake'); break; }
          const dx = b.x - P.x, dz = b.z - P.z, d = Math.hypot(dx, dz) || 1;
          [this.sx, this.sz] = clampWalk(P.x + (dx / d) * 0.34, P.z + (dz / d) * 0.34);
          this.go('walk');
        }
        return false;
      }
      case 'walk': {
        const arrived = b.walkStep(this.sx, this.sz, 0.34, 2.8);
        p.eyeSize = 1.1;
        if (arrived || this.pf > 90) {
          if (b.turnToward(Math.atan2(P.x - b.x, P.z - b.z), 0.3)) this.go('bite');
          else b.stepPose(0.4);
        }
        return false;
      }
      case 'bite': {
        const k = (this.pf - 1) % 9;
        const row = [
          [-0.06, 1.04, 0.55, 0], [-0.13, 1.08, 1.0, 0], [0.27, 0.88, 0, 0.08], [0.16, 0.93, 0, 0.04],
          [0.08, 1.04, 0, 0], [0.08, 0.95, 0, 0], [0.06, 1.04, 0, 0], [0.06, 0.96, 0, 0], [0.02, 1.0, 0, 0],
        ][k];
        b.noBlink = true;
        p.pitch += row[0];
        p.sq *= row[1];
        p.mouthOpen = row[2];
        p.mouthWide = 1.25;
        const fx = Math.sin(b.yaw) * row[3], fz = Math.cos(b.yaw) * row[3];
        p.x += fx; p.z += fz;
        if (k < 2) { p.eyeSize = 1.15; p.hornL -= 0.1; p.hornR -= 0.1; }
        else if (k === 2) {
          p.eyeMode = EYE.squeeze;
          this.bites++;
          P.bites = this.bites;
          if (this.bites >= 3) P.on = false;
        } else {
          p.eyeMode = EYE.happy;
          p.blush = 0.7;
          p.mouthCurve = k % 2 ? 1 : -0.6;
          p.mouthWide = 0.8;
          p.roll += k % 2 ? 0.05 : -0.05;
          p.hornL += k % 2 ? 0.12 : -0.05; p.hornR += k % 2 ? -0.05 : 0.12;
        }
        if (k >= 4) P.sq = 1;
        else if (k === 2 || k === 3) P.sq = 0.88;
        if (k === 8 && this.bites >= 3) this.go('gulp');
        return false;
      }
      case 'gulp': {
        const k = this.pf - 1;
        p.sq *= [1.1, 1.13, 0.94, 1.0][k] ?? 1;
        p.eyeMode = k < 2 ? EYE.squeeze : EYE.open;
        if (k === 0) b.care.add(GAINS.feed);
        if (k >= 3) this.go('joy');
        return false;
      }
      case 'joy': {
        const k = this.pf - 1;
        b.lookAt(CAM.pos);
        b.hopPose(k, 0.8);
        p.eyeMode = EYE.happy;
        p.mouthCurve = 1;
        p.blush = 0.5;
        b.noBlink = true;
        if (k === 4) b.spawnHeart();
        return k >= HOP.length;
      }
      case 'shake': {
        const k = this.pf - 1;
        b.noBlink = true;
        if (k < 6) { b.turnToward(Math.atan2(P.x - b.x, P.z - b.z), 0.2); p.eyeSize = 1.05; return false; }
        const j = k - 6;
        const yaws = [0.4, 0.4, -0.4, -0.4, 0.34, 0.34, -0.3, -0.3, 0.14, 0];
        if (j < yaws.length) {
          b.turnToward(b.homeYaw() * 0.4, 0.3);
          p.yaw += yaws[j];
          p.eyeMode = EYE.squeeze;
          p.mouthCurve = -0.9;
          p.armL += 0.5; p.armR += 0.5;
          p.sq *= j % 2 ? 0.97 : 1.0;
          return false;
        }
        p.mouthCurve = -0.4;
        if (j > 14) this.go('poof');
        return false;
      }
      case 'poof': {
        const k = this.pf - 1;
        P.scale = [1.0, 0.62, 0.25][k] ?? 0;
        if (k >= 3) { P.on = false; return true; }
        return false;
      }
    }
    return false;
  }
  end(b: Brain) { b.props.berry.on = false; }
}

class Play implements Action {
  name = 'play'; f = 0; soft = false;
  ball = new Faller(0.1, 0.42, true);
  phase: 'throw' | 'chase' | 'butt' | 'away' | 'joy' = 'throw';
  pf = 0;
  hits = 0;
  notice = -1;
  next: [number, number];
  constructor(b: Brain) {
    const side = b.x > 0 ? -1 : 1;
    const land = Play.spot(b.x + side * 0.3, b.z + 0.3);
    this.next = Play.spot(-side * rnd(0.22, 0.4), rnd(0.2, 0.36));
    const from = new Vector3(side * 1.15, 1.7, rnd(0.05, 0.25));
    this.ball.p.copy(from);
    const T = 0.85;
    const gy = groundY(land[0], land[1]) + 0.1;
    this.ball.v.set((land[0] - from.x) / T, (gy - from.y + 0.5 * 6.5 * T * T) / T, (land[1] - from.z) / T);
    Object.assign(b.props.ball, { on: true, x: from.x, y: from.y, z: from.z, r: 0.1 });
  }
  static spot(x: number, z: number): [number, number] {
    z = clamp(z, -0.05, 0.36);
    const k = Math.hypot(x / 0.48, z / 0.38);
    return k > 1 ? [x / k, z / k] : [x, z];
  }
  go(ph: Play['phase']) { this.phase = ph; this.pf = 0; }
  syncBall(b: Brain) {
    const B = b.props.ball, ba = this.ball;
    B.x = ba.p.x; B.y = ba.p.y; B.z = ba.p.z;
    _m3.setFromMatrix4(_m4.makeRotationFromQuaternion(ba.spin));
    B.rot = _m3.toArray();
    if (Math.abs(ba.p.x) > 2 || ba.p.z < -1.6 || ba.p.z > 1.6) B.on = false;
  }
  step(b: Brain) {
    const p = b.pose, ba = this.ball;
    const hit = ba.step();
    this.syncBall(b);
    this.pf++;
    const at = ba.p;
    if (this.phase !== 'joy') b.lookAt(at);
    if (hit && ba.bounces === 1 && this.hits === 0) this.notice = 0;
    if (this.f > 12 * 25) return true;
    switch (this.phase) {
      case 'throw': {
        if (this.notice >= 0 && this.notice < HOP.length) {
          b.hopPose(this.notice++, 0.7);
          p.eyeSize = 1.15;
          if (this.notice > 2 && this.notice < 9) p.eyeMode = EYE.happy;
          b.turnToward(Math.atan2(at.x - b.x, at.z - b.z), 0.2);
        } else if (this.notice < 0) p.eyeSize = 1.1;
        if (this.notice >= HOP.length && ba.bounces >= 1) this.go('chase');
        return false;
      }
      case 'chase': {
        const dx = at.x - b.x, dz = at.z - b.z, d = Math.hypot(dx, dz) || 1;
        let ax = this.next[0] - at.x, az = this.next[1] - at.z + 0.3;
        const al = Math.hypot(ax, az) || 1;
        ax /= al; az /= al;
        const [tx, tz] = clampWalk(at.x - ax * 0.37, at.z - az * 0.37);
        const arrived = b.walkStep(tx, tz, 0.55, 3.4);
        p.eyeSize = 1.1;
        p.mouthCurve = 0.8;
        const close = d < 0.42 && Math.hypot(tx - b.x, tz - b.z) < 0.06;
        if ((arrived || close) && (ba.rest || Math.hypot(ba.v.x, ba.v.z) < 0.25) && at.y < groundY(at.x, at.z) + 0.16) {
          if (b.turnToward(Math.atan2(dx, dz), 0.35)) this.go('butt');
        }
        if (this.pf > 12 * 6) this.go('butt');
        return false;
      }
      case 'butt': {
        const k = this.pf - 1;
        const row = [[-0.2, 0.88, 0], [-0.26, 0.84, -0.02], [0.42, 1.1, 0.1], [0.3, 1.04, 0.07], [0.1, 0.96, 0.02], [0.0, 1.02, 0]][k];
        if (!row) {
          this.go(this.hits >= 3 ? 'joy' : 'chase');
          return false;
        }
        p.pitch += row[0];
        p.sq *= row[1];
        p.x += Math.sin(b.yaw) * row[2];
        p.z += Math.cos(b.yaw) * row[2];
        p.eyeMode = k < 2 ? EYE.open : k < 4 ? EYE.squeeze : EYE.happy;
        p.eyeSize = k < 2 ? 1.12 : 1;
        p.hornL -= k >= 2 && k < 4 ? 0.25 : 0; p.hornR -= k >= 2 && k < 4 ? 0.25 : 0;
        b.noBlink = true;
        if (k === 2) {
          this.hits++;
          const fx = Math.sin(b.yaw);
          if (this.hits >= 3) {
            ba.contain = false;
            const out = Math.sign(at.x + fx * 0.3) || 1;
            ba.launch(out * 2.3, 2.9, -0.7);
          } else {
            const [lx, lz] = this.next;
            const T = 0.62;
            ba.launch((lx - at.x) / T, 2.0, (lz - at.z) / T);
            this.next = Play.spot(Math.sign(at.x || 1) * rnd(0.22, 0.4), rnd(0.2, 0.36));
          }
        }
        return false;
      }
      case 'joy': {
        const k = this.pf - 1;
        if (k < 8) { b.lookAt(at); p.eyeSize = 1.1; return false; }
        b.lookAt(CAM.pos);
        b.turnToward(b.homeYaw(), 0.2);
        b.hopPose((k - 8) % HOP.length, 0.9);
        p.eyeMode = EYE.happy;
        p.mouthCurve = 1;
        b.noBlink = true;
        if (k === 10) b.care.add(GAINS.play);
        return k >= 8 + HOP.length * 2;
      }
    }
    return false;
  }
  end(b: Brain) { b.props.ball.on = false; }
}

const _m3 = new Matrix3();
const _m4 = new Matrix4();
