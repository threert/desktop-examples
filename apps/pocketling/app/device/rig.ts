// Ported from Pocketling by Kevin Ngo (https://x.com/kevin_t_ngo), https://github.com/kevintngo/pocketling, MIT.
const TAU = Math.PI * 2;
const PITCH_MAX = 0.75;

export class Rig {
  yaw = 0; pitch = 0;
  private vy = 0; private vp = 0;
  ty = 0; tp = 0;
  private tvy = 0; private tvp = 0;
  dragging = false;
  idle = 10;
  leanX = 0; leanY = 0;
  private lx = 0; private ly = 0;
  sway = true;
  /** desktop port: the idle sway's strength, easing to `swayTarget` (0 while the pet dozes, so a
   *  resting toy is still and its lit frame can be reused) */
  swayAmp = 1;
  swayTarget = 1;
  private t = 0;
  out = { yaw: 0, pitch: 0, roll: 0 };
  spin = 0;

  drag(dYaw: number, dPitch: number) {
    this.ty += dYaw;
    this.tp = Math.max(-PITCH_MAX, Math.min(PITCH_MAX, this.tp + dPitch));
    this.idle = 0;
  }
  release(vYaw: number, vPitch: number) {
    this.dragging = false;
    this.tvy = Math.max(-25, Math.min(25, vYaw));
    this.tvp = Math.max(-8, Math.min(8, vPitch));
    this.idle = 0;
  }
  grab() {
    this.dragging = true;
    this.tvy = 0; this.tvp = 0;
    this.idle = 0;
  }
  kick(yaw: number, pitch: number) { this.vy += yaw; this.vp += pitch; }

  update(dt: number): boolean {
    this.t += dt;
    if (!this.dragging) {
      this.idle += dt;
      this.ty += this.tvy * dt;
      this.tp += this.tvp * dt;
      const fr = Math.exp(-dt * 2.6);
      this.tvy *= fr; this.tvp *= fr;
      if (this.tp > PITCH_MAX) { this.tp = PITCH_MAX; this.tvp = 0; }
      if (this.tp < -PITCH_MAX) { this.tp = -PITCH_MAX; this.tvp = 0; }
      if (this.idle > 2.2) {
        const k = 1 - Math.exp(-dt * 2.2 * Math.min(1, (this.idle - 2.2) * 1.5));
        const home = Math.round(this.ty / TAU) * TAU;
        this.ty += (home - this.ty) * k;
        this.tp += (0 - this.tp) * k;
      }
    }
    const steps = Math.max(1, Math.ceil(dt / (1 / 240)));
    const h = dt / steps;
    const w = 13, z = 0.62;
    for (let i = 0; i < steps; i++) {
      this.vy += (w * w * (this.ty - this.yaw) - 2 * z * w * this.vy) * h;
      this.vp += (w * w * (this.tp - this.pitch) - 2 * z * w * this.vp) * h;
      this.yaw += this.vy * h;
      this.pitch += this.vp * h;
    }
    const lk = 1 - Math.exp(-dt * 4);
    this.lx += (this.leanX - this.lx) * lk;
    this.ly += (this.leanY - this.ly) * lk;
    let sy = 0, sp = 0, sr = 0;
    const ampWas = this.swayAmp;
    if (this.swayAmp !== this.swayTarget) {
      this.swayAmp += (this.swayTarget - this.swayAmp) * (1 - Math.exp(-dt * 1.6));
      if (Math.abs(this.swayTarget - this.swayAmp) < 0.002) this.swayAmp = this.swayTarget;
    }
    if (this.sway && this.swayAmp > 0) {
      const t = this.t, k = this.swayAmp;
      sy = k * (0.016 * Math.sin(t * 0.47) + 0.009 * Math.sin(t * 0.83 + 1.3));
      sp = k * (0.011 * Math.sin(t * 0.39 + 2.1) + 0.006 * Math.sin(t * 0.71 + 0.4));
      sr = k * 0.007 * Math.sin(t * 0.29 + 0.7);
    }
    this.out.yaw = this.yaw + sy + this.lx * 0.075;
    this.out.pitch = this.pitch + sp + this.ly * 0.06;
    this.out.roll = sr;
    this.spin = Math.hypot(this.vy, this.vp);
    const moving = this.spin > 1e-3 || Math.abs(this.ty - this.yaw) > 1e-4 || Math.abs(this.tp - this.pitch) > 1e-4 ||
      Math.abs(this.leanX - this.lx) > 1e-4 || Math.abs(this.leanY - this.ly) > 1e-4;
    // upstream returns `moving || this.sway` (60 frames a second for the idle sway); a desktop pet
    // draws only when something moved: the sway rides along with the frames that happen anyway
    // a fading sway moves the toy: frames until it has settled
    return moving || ampWas !== this.swayAmp;
  }
}
