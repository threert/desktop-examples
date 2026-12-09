// Ported from Pocketling by Kevin Ngo (https://x.com/kevin_t_ngo), https://github.com/kevintngo/pocketling, MIT.
//
// The keys' rubbery tick, synthesized with Web Audio (upstream's src/device/sound.ts, unchanged but for
// `enabled`): a short band-passed noise click over a falling sine thump, through a gentle compressor.
// ThreeRT's runtime provides AudioContext natively (runtime/js/net.ts over the net crate's mixer);
// headless runs (tests, recordings) stay silent.
export class Sound {
  /** off headless: tests and offline recordings don't play through the speakers */
  enabled = true;
  ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noise: AudioBuffer | null = null;

  start() {
    if (!this.enabled) return;
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    const AC = globalThis.AudioContext ?? (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const ctx = new AC({ latencyHint: 'interactive' });
    this.ctx = ctx;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14; comp.ratio.value = 4; comp.attack.value = 0.002; comp.release.value = 0.12;
    const master = ctx.createGain();
    master.gain.value = 0.8;
    master.connect(comp).connect(ctx.destination);
    this.master = master;
    const len = Math.floor(ctx.sampleRate * 0.05);
    this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    if (ctx.state === 'suspended') void ctx.resume();
  }

  tick(down: boolean, pitch = 1) {
    const ctx = this.ctx, out = this.master;
    if (!ctx || !out || !this.noise || ctx.state !== 'running') return;
    const t = ctx.currentTime + 0.002;
    const amp = down ? 0.55 : 0.22;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass'; bp.frequency.value = (down ? 2300 : 3400) * pitch; bp.Q.value = 2.5;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(amp, t + 0.0012);
    g.gain.exponentialRampToValueAtTime(0.001, t + (down ? 0.018 : 0.012));
    src.connect(bp).connect(g).connect(out);
    src.start(t, Math.random() * 0.02, 0.03);
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime((down ? 210 : 320) * pitch, t);
    o.frequency.exponentialRampToValueAtTime((down ? 120 : 220) * pitch, t + 0.03);
    const og = ctx.createGain();
    og.gain.setValueAtTime(0, t);
    og.gain.linearRampToValueAtTime(amp * (down ? 0.9 : 0.35), t + 0.002);
    og.gain.exponentialRampToValueAtTime(0.001, t + (down ? 0.04 : 0.025));
    o.connect(og).connect(out);
    o.start(t);
    o.stop(t + 0.06);
  }

  suspend() { if (this.ctx?.state === 'running') void this.ctx.suspend(); }
  resume() { if (this.ctx?.state === 'suspended') void this.ctx.resume(); }
}
