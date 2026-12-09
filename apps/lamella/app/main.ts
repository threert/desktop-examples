// Lamella: a soap film stretched across your screen, as a screensaver.
//
// A soap film is a sheet of water a few hundred nanometres thick. Light reflected by its front and
// its back interferes, and the film's colour is its thickness: black where it is thinnest, then
// silver, gold, amber, crimson, blue… Under tungsten light the first of those colours are
// ThreeRT's own. Here the film is a live fluid: it drains under gravity, thin film rises from the
// bottom in plumes, and it reflects a studio and your own desktop picture.
//
//   left alone       the film forms over your desktop, drains, swirls, and keeps changing
//   move the mouse   your pointer stirs it (and, moving fast, blows it thin)
//   click / a key    it bursts from where you are, back to the desktop
//
// The saver window (hosts/desktop, kind "saver"): `--idle <s>` waits hidden until the Mac has been
// left alone that long; without it the film forms at once and a click quits. `--scene launch` is
// the launch film's 35 s take (launch.ts). Nothing is drawn while it waits or while the screen is
// covered; while it shows it draws at the display's rate.
import * as THREE from "three/webgpu";
import { canvas, desktop, emit, onInput, sys, type Input } from "./host.ts";
import { filmLut } from "./spectrum.ts";
import { DEFAULT_PARAMS, FilmSim } from "./sim.ts";
import { FilmView, type ViewState } from "./view.ts";
import { LAUNCH, launchParams, launchPointer } from "./launch.ts";

const info = desktop.info();
const os = (globalThis as any).ThreeRT?.os as {
  has(p: string): boolean;
  wallpaper(o?: { maxSize?: number }): Promise<{ image: ImageBitmap | null } | null>;
  appearance(): { accent: [number, number, number]; reduceMotion: boolean };
  screens(): { maxFps: number }[];
  idleSeconds(): number;
} | undefined;
const now = () => performance.now() / 1000;
const STEP = 1 / 120;
const WARM = 10;    // s of film simulated out of sight before it shows
const FORM = 2.2;   // s: the film forms
const BURST = 0.95; // s: it bursts
const launch = info.scene === "launch";
/** where the page draws: nothing is behind the window headless or in a development window */
const drawsDesktop = info.window === "headless" || info.window === "window";

function stopLoop(renderer: THREE.WebGPURenderer) {
  // three r187's render() (re)starts its own rAF loop: stop it, frames are ours to ask for
  (renderer as unknown as { _animation?: { stop(): void } })._animation?.stop();
}

/** The desktop picture: this Mac's own when the saver runs on its screen; a stock picture shipped
 *  for recordings (resources/desk-wallpaper.jpg, see tools/desk.sh); else a plain gradient. Never
 *  the user's own picture in a headless render. */
async function wallpaper(): Promise<{ tex: THREE.Texture; blur: THREE.Texture; aspect: number; source: string }> {
  let image: ImageBitmap | null = null, source = "gradient";
  if (!info.headless && os?.has("wallpaper")) {
    image = (await os.wallpaper({ maxSize: 3840 }).catch(() => null))?.image ?? null;
    if (image) source = "os";
  }
  if (!image) {
    const bin = desktop.readBinary("desk-wallpaper.jpg");
    if (bin) {
      const bytes = new Uint8Array(bin);
      image = await createImageBitmap({ type: "image/jpeg", size: bytes.length, arrayBuffer: () => Promise.resolve(bytes.slice().buffer) } as unknown as Blob,
        { premultiplyAlpha: "none", colorSpaceConversion: "none" }).catch(() => null);
      if (image) source = "stock";
    }
  }
  let tex: THREE.Texture;
  let src: CanvasImageSource;
  if (image) {
    tex = new THREE.Texture(image as unknown as HTMLImageElement);
    src = image;
  } else {
    const c = new OffscreenCanvas(1024, 640);
    const g = c.getContext("2d")!;
    const gr = g.createLinearGradient(0, 0, 1024, 640);
    // a calm graphite desk, lighter towards the bottom right
    gr.addColorStop(0, "#202226"); gr.addColorStop(0.6, "#44464b"); gr.addColorStop(1, "#7d776d");
    g.fillStyle = gr; g.fillRect(0, 0, 1024, 640);
    tex = new THREE.CanvasTexture(c as unknown as HTMLCanvasElement);
    src = c;
  }
  const sw = (src as ImageBitmap).width, sh = (src as ImageBitmap).height;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.flipY = false;
  tex.needsUpdate = true;
  // the light it gives: the picture shrunk by halves to a few dozen texels (each halving averages)
  let cur: CanvasImageSource = src, w = sw, h = sh;
  while (w > 48) {
    const nw = Math.max(48, Math.round(w / 2)), nh = Math.max(2, Math.round(h * nw / w));
    const c = new OffscreenCanvas(nw, nh);
    const g = c.getContext("2d")!;
    g.imageSmoothingEnabled = true;
    g.drawImage(cur, 0, 0, nw, nh);
    cur = c; w = nw; h = nh;
  }
  const blur = new THREE.CanvasTexture(cur as unknown as HTMLCanvasElement);
  blur.colorSpace = THREE.SRGBColorSpace;
  blur.generateMipmaps = false;
  blur.minFilter = blur.magFilter = THREE.LinearFilter;
  blur.wrapS = blur.wrapT = THREE.ClampToEdgeWrapping;
  blur.flipY = false;
  return { tex, blur, aspect: sw / sh, source };
}

/** where the pointer was, over time (page seconds), so each simulation step gets its own stretch */
class Track {
  private pts: { t: number; x: number; y: number }[] = [];
  add(t: number, x: number, y: number) {
    this.pts.push({ t, x, y });
    if (this.pts.length > 32) this.pts.shift();
  }
  clear() { this.pts.length = 0; }
  at(t: number): { x: number; y: number } | null {
    const p = this.pts;
    if (!p.length || t < p[0].t) return null;
    for (let i = p.length - 1; i >= 0; i--) {
      if (p[i].t <= t) {
        const n = p[i + 1];
        if (!n) return p[i];
        const k = (t - p[i].t) / Math.max(1e-6, n.t - p[i].t);
        return { x: p[i].x + (n.x - p[i].x) * k, y: p[i].y + (n.y - p[i].y) * k };
      }
    }
    return null;
  }
  get last() { return this.pts[this.pts.length - 1] ?? null; }
}

type Phase = "waiting" | "desk" | "forming" | "live" | "bursting" | "after";

async function main() {
  const t0 = now();
  let W = window.innerWidth, H = window.innerHeight;
  const dpr = window.devicePixelRatio || 1;
  const renderer = new THREE.WebGPURenderer({ canvas, antialias: false, alpha: true });
  renderer.setPixelRatio(dpr);
  renderer.setSize(W, H, false);
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace; // the shader writes sRGB itself
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.setClearColor(0x000000, 0);
  await renderer.init();

  const wall = await wallpaper();
  const app = os?.has("appearance") && !info.headless ? os.appearance() : null;
  const accent = new THREE.Color().setRGB(...(app?.accent ?? [0.0, 0.48, 1.0]), THREE.SRGBColorSpace);
  const reduceMotion = !!app?.reduceMotion;
  const maxFps = (os?.has("screens") && !info.headless ? os.screens()[0]?.maxFps : 0) || 120;

  const sim = new FilmSim(W / H);
  const lut = filmLut();
  const view = new FilmView(sim, lut, wall.tex, wall.blur);
  view.layout(W, H, renderer.getPixelRatio(), wall.aspect);
  view.drawDesktop = drawsDesktop;
  console.log(`[lamella] ${W}x${H}@${dpr} sim ${sim.VW}x${sim.VH} / ${sim.TW}x${sim.TH}, wallpaper ${wall.source}, ` +
    `${maxFps} Hz, scene ${info.scene ?? "-"}, idle ${info.idle ?? "-"}, ${((now() - t0) * 1000).toFixed(0)} ms`);

  const state: ViewState = {
    time: 0, keyI: 0.5, fillI: 0.09, stripI: 0.9, accent, backDim: 0.014, bulge: 0.05, ripple: 0.0016, exposure: 1,
    bloom: { o: new THREE.Vector2(0.5, 0.5), r: 0, dim: 0, thick: 0.28 },
    burst: { o: new THREE.Vector2(0.5, 0.5), r: 0, age: 0, thick: 0.18 },
    cursor: { x: 0, y: 0, scale: 0, alpha: 0 },
    seed: 0,
  };
  const farthest = (o: THREE.Vector2) => {
    const asp = W / H;
    let m = 0;
    for (const [x, y] of [[0, 0], [1, 0], [0, 1], [1, 1]]) m = Math.max(m, Math.hypot((x - o.x) * asp, y - o.y));
    return m + 0.04;
  };

  // ---- the life of the film
  let phase: Phase = "waiting", phaseAt = now();
  let filmAt = now();   // page time of the film's step 0
  let simTime = 0;      // seconds of film simulated
  let seed = launch ? LAUNCH.seed : Math.floor(Math.random() * 1000);
  const track = new Track();
  let pointerSeen = false;
  const setPhase = (p: Phase, at = now()) => { phase = p; phaseAt = at; };

  /** A film, run for WARM seconds out of sight (the GPU does ~1200 steps in a few hundred ms). */
  let prepared = false;
  function prepare() {
    const t = performance.now();
    sim.params.top = DEFAULT_PARAMS.top;
    sim.reset(renderer, seed);
    sim.warm(renderer, WARM, STEP);
    prepared = true;
    console.log(`[lamella] film ${seed} prepared: ${WARM} s in ${(performance.now() - t).toFixed(0)} ms of JS`);
  }
  /** `at`: page time it starts (the take: exactly on its cue, whatever the frame timing) */
  function form(origin: THREE.Vector2, at = now()) {
    if (!prepared) prepare();
    prepared = false;
    filmAt = at - WARM; simTime = WARM;
    state.bloom.o.copy(origin);
    state.bloom.r = 0; state.bloom.dim = 0;
    state.burst.r = 0;
    track.clear();
    setPhase("forming", at);
    kick();
  }
  function burst(origin: THREE.Vector2, at = now()) {
    if (phase !== "live" && phase !== "forming") return;
    state.burst.o.copy(origin);
    state.burst.r = 0; state.burst.age = 0;
    if (!drawsDesktop) desktop.setOpaque(false);
    setPhase("bursting", at);
    kick();
  }
  function gone() {
    setPhase("after");
    if (launch) return; // the take keeps the desktop on screen until its end
    if (info.idle != null) {
      desktop.setCursorVisible(true);
      desktop.show(false);
      setPhase("waiting");
      seed = Math.floor(Math.random() * 1000);
      waitForIdle();
    } else desktop.quit();
  }

  // ---- input: the pointer stirs; a click or a key bursts the film
  const uvOf = (x: number, y: number) => new THREE.Vector2(x / W, y / H);
  onInput((e: Input) => {
    if (phase === "waiting" || phase === "after" || phase === "desk") return;
    // the take plays by itself; Escape cuts it short
    if (launch) { if (e.kind === "key" && e.key === "Escape") finishTake(); return; }
    if (e.kind === "move") {
      // the first move after the saver appears only says where the pointer is
      track.add(now(), e.x / W, e.y / H);
      pointerSeen = true;
    } else if (e.kind === "down") {
      burst(uvOf(e.x, e.y));
    } else if (e.kind === "key") {
      const p = track.last;
      burst(p ? new THREE.Vector2(p.x, p.y) : new THREE.Vector2(0.5, 0.5));
    } else if (e.kind === "wheel") {
      const p = track.last;
      if (p) track.add(now(), p.x + e.dx / W * 0.5, p.y + e.dy / H * 0.5);
    }
  });

  // ---- waiting for the Mac to be left alone (--idle)
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  function waitForIdle() {
    if (idleTimer) clearTimeout(idleTimer);
    const need = info.idle ?? 300;
    const idle = os?.has("idleSeconds") ? os.idleSeconds() : need;
    if (idle >= need) {
      idleTimer = null;
      desktop.show(true);
      desktop.setCursorVisible(false);
      const c = desktop.cursor();
      form(c ? uvOf(c[0], c[1]) : new THREE.Vector2(0.5, 0.5));
      return;
    }
    // nothing can happen before the rest of the wait has passed: sleep until then
    idleTimer = setTimeout(waitForIdle, Math.max(500, (need - idle) * 1000));
  }

  // ---- frames
  let rafPending = false, frames = 0;
  const perf = { sim: [] as number[], render: [] as number[], frame: [] as number[], steps: 0 };
  const recordPerf = info.window !== "headless" || info.test;
  function kick() { if (!rafPending) { rafPending = true; requestAnimationFrame(frame); } }

  // adaptive resolution: if frames come late (the GPU can't keep up), draw fewer pixels
  let scale = 1, slowRun = 0, fastRun = 0, lastT = 0;
  const governor = !info.recording && info.window !== "headless";
  function govern(dt: number) {
    if (!governor || phase !== "live") return;
    const budget = 1 / maxFps;
    if (dt > budget * 1.45) slowRun++; else slowRun = Math.max(0, slowRun - 0.25);
    if (dt < budget * 1.1) fastRun++; else fastRun = 0;
    if (slowRun > 24 && scale > 0.55) { scale = Math.max(0.55, scale * 0.85); apply(); slowRun = 0; }
    else if (fastRun > maxFps * 6 && scale < 1) { scale = Math.min(1, scale / 0.9); apply(); fastRun = 0; }
  }
  function apply() {
    renderer.setPixelRatio(dpr * scale);
    renderer.setSize(W, H, false);
    view.layout(W, H, dpr * scale, wall.aspect);
    console.log(`[lamella] render scale ${scale.toFixed(2)}`);
  }

  function frame() {
    rafPending = false;
    const t = now();
    const tf = performance.now();
    if (lastT) govern(t - lastT);
    lastT = t;

    // left alone for minutes the film would settle into one look: its profile breathes slowly
    // (periods of a minute or more), bringing the colour bands up and letting them drain again
    if (!launch && phase !== "waiting") {
      const ft = t - filmAt;
      sim.params.bottom = DEFAULT_PARAMS.bottom + 0.1 * Math.sin(ft * 2 * Math.PI / 83) + 0.05 * Math.sin(ft * 2 * Math.PI / 37 + 1);
      sim.params.gamma = DEFAULT_PARAMS.gamma + 0.35 * Math.sin(ft * 2 * Math.PI / 61 + 2);
      sim.params.regen = DEFAULT_PARAMS.regen + 0.08 * Math.sin(ft * 2 * Math.PI / 47);
    }
    // the take: its own clock from the first frame
    if (launch) {
      const lt = t - launchStart;
      const lp = launchParams(lt);
      Object.assign(sim.params, lp.sim);
      state.keyI = lp.keyI; state.fillI = lp.fillI; state.stripI = lp.stripI; state.exposure = lp.exposure; state.backDim = lp.backDim;
      if (phase === "desk" && lt >= LAUNCH.form) form(new THREE.Vector2(...LAUNCH.origin), launchStart + LAUNCH.form);
      // the drawn pointer (the simulation reads the same path per step: launchPointer)
      const p = launchPointer(lt);
      if (p) state.cursor = { x: p.x * W * dpr, y: p.y * H * dpr, scale: 1.45 * dpr, alpha: p.alpha };
      else state.cursor.alpha = 0;
      if (lt >= LAUNCH.burst && (phase === "live" || phase === "forming")) {
        const q = launchPointer(LAUNCH.burst)!;
        burst(new THREE.Vector2(q.x, q.y), launchStart + LAUNCH.burst);
      }
      if (lt >= LAUNCH.end) { finishTake(); return; }
    }

    // forming / bursting: their own clocks
    const pt = t - phaseAt;
    if (phase === "forming") {
      const k = Math.min(1, pt / FORM);
      state.bloom.r = farthest(state.bloom.o) * (1 - (1 - k) ** 2.4);
      state.bloom.dim = Math.min(1, Math.max(0, (k - 0.1) / 0.8)) ** 1.3;
      if (k >= 1) {
        state.bloom.r = -1;
        if (!drawsDesktop) desktop.setOpaque(true);
        setPhase("live");
      }
    } else if (phase === "bursting") {
      const k = Math.min(1, pt / (BURST * 0.72));
      state.burst.r = farthest(state.burst.o) * (1 - (1 - k) ** 1.6) + pt * 0.05;
      state.burst.age = pt;
      if (pt >= BURST) gone();
    } else if (phase === "live") {
      state.bloom.r = -1;
    }

    // the simulation, on its own fixed clock
    const s0 = performance.now();
    if (phase === "forming" || phase === "live" || phase === "bursting") {
      const target = t - filmAt;
      let n = 0;
      while (simTime + STEP <= target && n < (launch ? 24 : 4)) {
        // the pointer's stretch for this step: the take's scripted path, or the real pointer's track
        const ta = filmAt + simTime, tb = ta + STEP;
        const a = launch ? launchPointer(ta - launchStart) : track.at(ta), b = launch ? launchPointer(tb - launchStart) : track.at(tb);
        if (a && b && (pointerSeen || launch) && (a.x !== b.x || a.y !== b.y)) {
          const v = new THREE.Vector2((b.x - a.x) / STEP, (b.y - a.y) / STEP);
          const sp = Math.hypot(v.x * W / H, v.y);
          if (sp > 1.6) v.multiplyScalar(1.6 / sp);
          sim.pointer(new THREE.Vector2(a.x, a.y), new THREE.Vector2(b.x, b.y), v, 0.32, Math.min(0.45, Math.max(0, (sp - 0.5) * 0.6)), 0.055);
        } else sim.pointer(null, null, new THREE.Vector2(), 0, 0);
        sim.step(renderer, simTime, STEP);
        simTime += STEP; n++;
      }
      // far behind (a stall): skip ahead; the take never skips (it catches up instead)
      if (!launch && simTime + STEP <= target) simTime = target - STEP;
      perf.steps += n;
    }
    const s1 = performance.now();

    if (phase === "after" || phase === "desk" || phase === "waiting") {
      // the desktop as it is: transparent (or the picture where nothing is behind the window)
      state.bloom.r = 0; state.bloom.dim = 0; state.burst.r = 0;
    }
    state.time = t - filmAt;
    state.seed = seed;
    view.update(state);
    view.render(renderer);
    stopLoop(renderer);
    const s2 = performance.now();
    frames++;
    if (recordPerf && frames > 30) {
      perf.sim.push(s1 - s0); perf.render.push(s2 - s1); perf.frame.push(s2 - tf);
      if (perf.frame.length > 20000) { perf.sim.splice(0, 10000); perf.render.splice(0, 10000); perf.frame.splice(0, 10000); }
    }
    if (frames === 1) console.log(`[lamella] first frame ${((now() - t0) * 1000).toFixed(0)} ms after boot`);
    // next frame: while the film lives, and through the take's closing desktop
    if (phase === "desk" || phase === "forming" || phase === "live" || phase === "bursting" || (phase === "after" && launch)) kick();
  }

  // ---- the take
  let launchStart = now();
  function finishTake() {
    desktop.setCursorVisible(true);
    console.log(`[lamella] take done at ${(now() - launchStart).toFixed(2)} s, ${frames} frames`);
    if (info.recording) desktop.record?.(false);
    desktop.quit();
  }

  // ---- stats for --stats-json
  const pct = (v: number[], p: number) => { if (!v.length) return null; const s = [...v].sort((a, b) => a - b); return +s[Math.round((s.length - 1) * p)].toFixed(3); };
  const summary = (v: number[]) => ({ n: v.length, p50: pct(v, 0.5), p90: pct(v, 0.9), p99: pct(v, 0.99), max: pct(v, 1) });
  (globalThis as any).__desktop_stats = () => JSON.stringify({
    frames, steps: perf.steps, scale, sim: [sim.VW, sim.VH, sim.TW, sim.TH],
    js_ms: { sim: summary(perf.sim), render: summary(perf.render), frame: summary(perf.frame) },
  });

  // ---- start
  desktop.setFps(maxFps);
  if (launch) {
    // the film runs its first seconds before the take's clock starts
    prepare();
    launchStart = now();
    if (info.recording) desktop.record?.(true);
    desktop.setCursorVisible(false);
    setPhase("desk");
    kick();
  } else if (info.idle != null) {
    // draw one (empty) frame, hidden, so the window is ready; then wait
    phase = "waiting";
    kick();
    waitForIdle();
  } else {
    desktop.setCursorVisible(false);
    const c = desktop.cursor();
    form(c && !drawsDesktop ? uvOf(c[0], c[1]) : new THREE.Vector2(0.5, 0.5));
  }

  window.addEventListener("resize", () => {
    W = window.innerWidth; H = window.innerHeight;
    renderer.setSize(W, H, false);
    view.layout(W, H, renderer.getPixelRatio(), wall.aspect);
  });

  // test hooks (apps/lamella/tests/*.js)
  (globalThis as any).__lamella = {
    get phase() { return phase; }, get frames() { return frames; }, get simTime() { return simTime; },
    sim, view, state, emit, form, burst: (x: number, y: number) => burst(new THREE.Vector2(x, y)),
    shot: (path: string) => sys.shot(path),
    reduceMotion,
  };
}

const boot = main().catch((e) => {
  console.error(`[lamella] ${e?.stack ?? e}`);
  sys.exit(1);
});
(globalThis as any).__lamella_boot = boot;
