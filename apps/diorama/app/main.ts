// Diorama · 景深 — step into your Portrait photos.
//
// Every Portrait photo becomes a small lit stage seen through a rounded window: the background as a
// relief from the photo's depth, the person cut out by their matte and standing in the window, the
// sky (when the photo has one) far behind and breathing. Look around them with the pointer; drag to
// move a lamp through the scene; pinch to step closer; swipe, scroll or use the arrow keys to travel
// along the row of stages. At rest the frame is the photo itself, pixel for pixel; the app draws
// nothing while nothing moves.
//
//   ← →, swipe, scroll     the previous / next stage (a camera move, not a cut)
//   pointer                look around (parallax)
//   drag                   move the light (L turns it off and on)
//   pinch, ↑ ↓, scroll ↕   step closer / back off to see the whole row
//   space                  play: a slow slideshow
//   return, click          play a Live Photo
//   F, ⌃⌘F                 full screen;  esc  back to the stage / leave full screen
//
// --scene demo            the synthetic stages (no photo access needed)
// --scene pace[,demo]     an autoplay run for --stats-json pacing that quits after ~12 s
import * as THREE from "three/webgpu";
import * as TSL from "three/tsl";
// TSL's typings fight shader-style code: the nodes are typed loosely here
const { vec3, mix, smoothstep, length, screenUV, uniform, float, vec2 } = TSL as any;
import { canvas, desktop, onInput, onQuit, photos, standardKeys, sys, emit, Mod, PHOTOS_SETTINGS_URL, type Input } from "../../../packages/shell/index.ts";
import { Card, grid, matteTexture, prepTextures, DEPTH_BACK } from "./card.ts";
import { prepare, sliceUntil, GRID, type Prepared } from "./prep.ts";
import { TiledUpload, LiveStream, emptyTexture, recycle, marks, markPerf, gpuBudget, gpuRoom, gpuSpend, gpuFull } from "./upload.ts";
import { PhotoSource, SubsetSource, type Source, type Picture, type LiveFrames, type PhotoParts } from "./source.ts";
import { DemoSource, demoLog } from "./demo.ts";
import { Hud, rrect, wrap, keycap } from "./hud.ts";
import { FONT, PALETTE, drawMark, langOf, t as tr, formatDate, type StringKey } from "./brand.ts";
import { Shelf } from "./shelf.ts";
import { YearLabels } from "./labels.ts";

const info = desktop.info();
const sceneFlags = new Set((info.scene ?? "").split(/[,+ ]/).filter(Boolean));
// the system's language, or --scene zh / en
const lang = sceneFlags.has("zh") ? "zh" : sceneFlags.has("en") ? "en" : langOf(info.locale);
const T = (k: StringKey) => tr(lang, k);
const flags = sceneFlags;
const now = () => performance.now();
if (flags.has("perf")) { demoLog(true); markPerf(true); }
const clamp = (x: number, a: number, b: number) => (x < a ? a : x > b ? b : x);
const smooth = (x: number) => { const t = clamp(x, 0, 1); return t * t * (3 - 2 * t); };

const FOV = 30;
const GAP = 0.42;
const SLOTS = 6;
const BUDGET_MS = 1.4;   // main-thread work per frame while animating (a frame's JS stays under ~4 ms)
const GPU_BYTES = 6 << 20; // what loading may write to the GPU per frame while animating
const ZOOM_MIN = 0.16, ZOOM_MAX = 2.6;

/** critically damped spring, implicit Euler (stable at any dt) */
function spring(x: number, v: number, target: number, omega: number, dt: number): [number, number] {
  const f = 1 + 2 * dt * omega, oo = omega * omega, hoo = dt * oo, hhoo = dt * hoo;
  const inv = 1 / (f + hhoo);
  return [(f * x + dt * v + hhoo * target) * inv, (v + hoo * (target - x)) * inv];
}

function stopLoop(renderer: THREE.WebGPURenderer) {
  // three r187's render() can (re)start its own rAF loop: frames are ours to ask for
  (renderer as unknown as { _animation?: { stop(): void } })._animation?.stop();
}

interface Slot {
  card: Card;
  k: number;
  gen: number;
  state: "empty" | "loading" | "ready";
  fade: number;
  relief: number;
  prep: Prepared | null;
  own: THREE.Texture[];      // textures this slot created (disposed when it moves on)
  photo: THREE.Texture | null;
  photoSize: number;
  hires: "no" | "loading" | "done";
  tiled: TiledUpload | null;
  readyAt: number;
  ambient: THREE.Color;
  live: LiveStream | null;
  /** the depth layers are in (else the picture shows flat) */
  deep: boolean;
  deepAt: number;
  /** its Live Photo played once already (no automatic replay) */
  livePlayed: boolean;
  /** the depth its relief spans, front to back (card heights) */
  depthSpan: number;
  /** iCloud download of its picture, 0..1 (-1: none under way) */
  progress: number;
  liveState: "none" | "loading" | "ready" | "playing" | "done";
  tilt: boolean;
}

async function main() {
  const t0 = now();
  let W = window.innerWidth, H = window.innerHeight;
  const dpr = window.devicePixelRatio || 1;
  const renderer = new THREE.WebGPURenderer({ canvas, antialias: false });
  renderer.setPixelRatio(dpr);
  renderer.setSize(W, H, false);
  await renderer.init();
  renderer.autoClear = false;

  // ---------------------------------------------------------------- scene, camera, backdrop
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(FOV, W / H, 0.02, 200);
  const ambient = uniform(new THREE.Color(PALETTE.night));
  const night = new THREE.Color(PALETTE.night);
  {
    const d = length(screenUV.sub(0.5).mul(vec2(1.0, 0.8)));
    const glow = float(1).sub(smoothstep(0.05, 0.75, d));
    scene.backgroundNode = mix(vec3(night.r, night.g, night.b), ambient.mul(0.3), glow.mul(glow));
  }

  // ---------------------------------------------------------------- overlay
  const hud = new Hud(W, H, dpr);
  const splash = hud.add((g, p, st: { sub: string }) => {
    drawMark(g, p.w / 2, 72, 120);
    g.textAlign = "center"; g.textBaseline = "alphabetic";
    g.fillStyle = PALETTE.paper;
    g.font = `300 30px ${FONT}`;
    g.letterSpacing = "6px";
    g.fillText(lang === "zh" ? "景 深" : "DIORAMA", p.w / 2 + 3, 180);
    g.letterSpacing = "0px";
    g.font = `400 13px ${FONT}`;
    g.fillStyle = "rgba(159,176,212,0.8)";
    g.fillText(st.sub, p.w / 2, 208);
  });
  const panel = hud.add((g, p, st: { title: string; body: string; buttons: [string, string][] }) => {
    rrect(g, 0.5, 0.5, p.w - 1, p.h - 1, 22, "rgba(14,20,36,0.86)", "rgba(159,176,212,0.18)");
    drawMark(g, p.w / 2, 66, 92);
    g.textAlign = "center"; g.textBaseline = "alphabetic";
    g.fillStyle = PALETTE.paper;
    g.font = `600 20px ${FONT}`;
    g.fillText(st.title, p.w / 2, 146);
    g.font = `400 14px ${FONT}`;
    g.fillStyle = "rgba(243,236,224,0.78)";
    const lines = wrap(g, st.body, p.w - 72);
    lines.forEach((l, i) => g.fillText(l, p.w / 2, 176 + i * 21));
    let bx = p.w / 2 - st.buttons.length * 105 + 5;
    for (const [id, label] of st.buttons) {
      const primary = id === st.buttons[0][0];
      rrect(g, bx, p.h - 62, 200, 38, 19, primary ? PALETTE.amber : "rgba(255,255,255,0.08)", primary ? undefined : "rgba(255,255,255,0.2)");
      g.fillStyle = primary ? "#1a1208" : PALETTE.paper;
      g.font = `600 14px ${FONT}`;
      g.textBaseline = "middle";
      g.fillText(label, bx + 100, p.h - 43);
      g.textBaseline = "alphabetic";
      p.chips.push({ id, x: bx, y: p.h - 62, w: 200, h: 38 });
      bx += 210;
    }
  });
  const caption = hud.add((g, p, st: { date: string; live: boolean; pos: string; demo: boolean; loading: boolean }) => {
    g.textAlign = "left"; g.textBaseline = "middle";
    let x = 0;
    g.font = `500 15px ${FONT}`;
    g.fillStyle = "rgba(243,236,224,0.92)";
    g.shadowColor = "rgba(0,0,0,0.6)"; g.shadowBlur = 8;
    g.fillText(st.date, x, 16);
    x += g.measureText(st.date).width + 12;
    g.shadowBlur = 0;
    if (st.live) {
      g.font = `700 10px ${FONT}`;
      const w = g.measureText(T("live")).width + 14;
      rrect(g, x, 7, w, 18, 9, "rgba(255,179,90,0.18)", "rgba(255,179,90,0.6)");
      g.fillStyle = PALETTE.amber;
      g.textAlign = "center";
      g.fillText(T("live"), x + w / 2, 16.5);
      g.textAlign = "left";
      x += w + 12;
    }
    g.font = `400 13px ${FONT}`;
    g.fillStyle = "rgba(159,176,212,0.75)";
    g.fillText(st.pos, x, 16.5);
    if (st.demo) {
      g.fillStyle = "rgba(255,179,90,0.8)";
      g.fillText(T("demo"), 0, 40);
    }
  });
  const hint = hud.add((g, p) => {
    rrect(g, 0.5, 0.5, p.w - 1, p.h - 1, (p.h - 1) / 2, "rgba(10,14,26,0.72)", "rgba(255,255,255,0.10)");
    const items: [string, string][] = [["← →", T("hintBrowse")], ["", T("hintLight")], ["", T("hintZoom")], [T("keySpace"), T("hintPlay")]];
    let x = 18;
    g.textBaseline = "middle";
    for (const [key, label] of items) {
      if (key) x += keycap(g, x, p.h / 2, key, FONT) + 7;
      g.font = `500 13px ${FONT}`;
      g.fillStyle = "rgba(243,236,224,0.85)";
      g.textAlign = "left";
      g.fillText(label, x, p.h / 2 + 0.5);
      x += g.measureText(label).width + 22;
    }
  });
  // loading: a turning arc; downloading from iCloud: a ring that fills (progress < 0: unknown)
  const spinner = hud.add((g, p, st: { progress: number }) => {
    const r = p.w / 2 - 3, a0 = -Math.PI / 2;
    g.lineWidth = 2.2; g.lineCap = "round";
    g.strokeStyle = "rgba(255,255,255,0.14)";
    g.beginPath(); g.arc(p.w / 2, p.h / 2, r, 0, Math.PI * 2); g.stroke();
    g.strokeStyle = "rgba(255,179,90,0.92)";
    g.beginPath();
    if (st.progress < 0) g.arc(p.w / 2, p.h / 2, r, 0, Math.PI * 1.4);
    else g.arc(p.w / 2, p.h / 2, r, a0, a0 + Math.PI * 2 * Math.max(0.04, st.progress));
    g.stroke();
  });
  spinner.draw(22, 22, { progress: -1 });

  // the light, as a small warm glow where it hangs
  const orb = (() => {
    const c = new OffscreenCanvas(128, 128);
    const g = c.getContext("2d")!;
    const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    gr.addColorStop(0, "rgba(255,250,235,1)");
    gr.addColorStop(0.08, "rgba(255,222,170,0.95)");
    gr.addColorStop(0.25, "rgba(255,170,90,0.35)");
    gr.addColorStop(1, "rgba(255,140,70,0)");
    g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
    const tex = new THREE.CanvasTexture(c as unknown as HTMLCanvasElement);
    tex.colorSpace = THREE.SRGBColorSpace;
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, blending: THREE.AdditiveBlending, depthTest: false, depthWrite: false, opacity: 0 }));
    s.renderOrder = 10;
    s.scale.set(0.16, 0.16, 1);
    return s;
  })();
  scene.add(orb);

  // ---------------------------------------------------------------- frames on demand
  let frameQueued = false;
  /** until everything below is set up, frames only show the overlay (the splash) */
  let booted = false;
  /** a frame is running (its jobs are budgeted; it decides at its end what comes next) */
  let inFrame = false;
  let lastT = now();
  let lastFrameAt = 0;
  /** what kept the last frame going (line numbers; --scene perf) */
  const busyWhy: number[] = [];
  const why = (line: number) => { busyWhy.push(line); return true; };
  let frames = 0;
  const wake = () => {
    if (frameQueued) return;
    frameQueued = true;
    requestAnimationFrame(frame);
  };
  addEventListener("resize", () => {
    W = window.innerWidth; H = window.innerHeight;
    renderer.setSize(W, H, false);
    camera.aspect = W / H;
    camera.updateProjectionMatrix();
    hud.resize(W, H);
    layoutHud();
    wake();
  });

  // first frame: the splash, right away
  renderer.setClearColor(new THREE.Color(PALETTE.night), 1);
  splash.draw(320, 230, { sub: T("subtitle") });
  splash.place(W / 2, H / 2 - 10);
  splash.show(true, 9);
  wake();

  // ---------------------------------------------------------------- the world (once a source is chosen)
  let source: Source | null = null;
  let n = 0;
  let xs = new Float64Array(0);
  const geos = { back: grid(150, 150), person: grid(120, 120), sky: grid(2, 2) };
  const slots: Slot[] = [];
  for (let i = 0; i < SLOTS; i++) {
    const card = new Card(geos);
    card.group.visible = false;
    scene.add(card.group);
    slots.push({
      card, k: -1, gen: 0, state: "empty", fade: 0, relief: 0, prep: null, own: [], photo: null, photoSize: 0, hires: "no",
      tiled: null, readyAt: 0, deep: false, deepAt: 0, livePlayed: false, depthSpan: DEPTH_BACK, progress: -1, ambient: new THREE.Color(PALETTE.ink), live: null, liveState: "none", tilt: false,
    });
  }
  // compile the pipelines during the splash: the layers (every slot shares them), the shelf, the
  // light, and the mip-chain blit for sRGB pictures
  for (const s of slots) s.card.group.visible = true;
  const shelf = new Shelf(8192);
  scene.add(shelf.mesh);
  const years = new YearLabels();
  scene.add(years.group);
  orb.visible = true;
  await renderer.compileAsync(scene, camera).catch(() => {});
  for (const s of slots) s.card.group.visible = false;
  orb.visible = false;
  {
    const t = emptyTexture(renderer, 8, 8, true);
    (renderer as any).backend.generateMipmaps(t);
    t.dispose();
  }
  const tCompiled = now() - t0;

  // camera state
  const S = {
    s: 0, sv: 0, sTarget: 0,
    zoom: 1, zv: 0, zoomTarget: 1,
    par: new THREE.Vector2(), parV: new THREE.Vector2(), parTarget: new THREE.Vector2(),
    breathT: 0, breathing: false,
    lightOn: false, lightAmt: 0, light: new THREE.Vector3(0.18, 0.22, 0.42),
    pointerIn: false, px: W / 2, py: H / 2,
    autoplay: false, autoNext: 0,
    lastInput: now(),
    captionUntil: 0,
    hintUntil: 0,
  };
  const tanH = Math.tan((FOV / 2) * Math.PI / 180);
  const fitDist = (k: number) => {
    const a = source ? source.aspect(k) : 0.75;
    return Math.max(1 / (0.84 * 2 * tanH), a / (0.88 * 2 * tanH * (W / H)));
  };

  const config = (() => { try { return JSON.parse(desktop.readConfig() ?? "{}"); } catch { return {}; } })() as { last?: string; hinted?: boolean };
  const saveConfig = () => desktop.writeConfig(JSON.stringify(config));

  function layout(src: Source) {
    n = src.count;
    xs = new Float64Array(n);
    for (let k = 1; k < n; k++) xs[k] = xs[k - 1] + src.aspect(k - 1) / 2 + GAP + src.aspect(k) / 2;
  }

  async function start(src: Source, startAt = 0) {
    const ts = now();
    source = src;
    layout(src);
    const t1 = now();
    shelf.setup(n, (k) => src.aspect(k), xs);
    const t2 = now();
    years.set(n, (k) => src.time(k), xs, dpr);
    const t3 = now();
    for (const s of slots) releaseSlot(s);
    if (flags.has("perf")) console.log(`[perf] start: layout ${(t1 - ts).toFixed(1)} ms, shelf ${(t2 - t1).toFixed(1)} ms, years ${(t3 - t2).toFixed(1)} ms, slots ${(now() - t3).toFixed(1)} ms`);
    S.s = S.sTarget = clamp(startAt, 0, n - 1);
    S.sv = 0;
    S.zoom = S.zoomTarget = flags.has("overview") ? 0.3 : 1;
    panel.show(false, 6);
    // every photo's thumbnail, once the first stage is up (it goes to the GPU a tile at a time)
    (async () => {
      const t0 = now();
      while (source === src && !focusSlot() && now() - t0 < 8000) await new Promise((r) => setTimeout(r, 100));
      const th = await src.thumbs(n > 2000 ? 48 : 64);
      if (!th || source !== src) return;
      const up = new TiledUpload(renderer, th.image);
      await job(() => up.step(1.5) || source !== src, "thumbs");
      (th.image as any).close?.();
      if (source !== src) { up.texture.dispose(); return; }
      if (flags.has("perf")) marks.push("thumbs");
      shelf.setThumbs(up.texture, th, n);
      wake();
    })().catch((e) => console.log(`[diorama] thumbs failed: ${e}`));
    // the caption's first text layout (fonts) costs ~10 ms: here, before frames resume, not in one
    lastFocus = focusIndex();
    updateCaption();
    showCaption(4500);
    if ((!config.hinted || flags.has("hint")) && !flags.has("nohint")) {
      S.hintUntil = now() + 9000;
      config.hinted = true;
      if (src.kind === "photos") saveConfig();
    }
    wake();
  }

  // ---------------------------------------------------------------- slots: loading a diorama
  const jobs: { run: () => boolean; name?: string }[] = [];   // main-thread work, a slice at a time
  let idleTimer = 0;
  const slow: string[] = [];
  function runJobs(budget: number) {
    const t = now();
    while (jobs.length && now() - t < budget && !gpuFull()) {
      const j = jobs[0];
      const tj = now();
      if (j.run()) jobs.shift();
      const ms = now() - tj;
      if (ms > 4 && flags.has("perf")) slow.push(`job ${(j as any).name ?? "?"} ${ms.toFixed(1)}`);
    }
    // between frames only when no frames are coming (inside a frame, the frame's end decides)
    if (jobs.length && !frameQueued && !inFrame && !idleTimer) idleTimer = setTimeout(() => { idleTimer = 0; if (frameQueued) return; gpuBudget(Infinity); runJobs(8); }, 0) as unknown as number;
  }
  function job(run: () => boolean, name = ""): Promise<void> {
    // run by the next frame (within its budgets), or right away when no frames are coming
    return new Promise((resolve) => { jobs.push({ name, run: () => { const done = run(); if (done) resolve(); return done; } } as any); if (!frameQueued && !inFrame && !idleTimer) idleTimer = setTimeout(() => { idleTimer = 0; if (frameQueued) return; gpuBudget(Infinity); runJobs(8); }, 0) as unknown as number; });
  }

  function releaseSlot(s: Slot) {
    if (s.k >= 0) shelf.show(s.k, true);
    s.gen++;
    s.k = -1; s.state = "empty"; s.fade = 0; s.relief = 0; s.prep = null; s.hires = "no"; s.tiled = null; s.progress = -1;
    s.card.clear();
    s.card.group.visible = false;
    for (const t of s.own) recycle(t);
    s.own = [];
    s.photo = null; s.photoSize = 0;
    s.live?.dispose();
    s.deep = false;
    s.livePlayed = false;
    s.live = null; s.liveState = "none"; s.tilt = false;
  }

  /** the picture size stage k wants: its long side as drawn at rest, with room to step closer */
  const wantSize = (k: number) => {
    const a = source ? source.aspect(k) : 0.75;
    const hPx = Math.min(0.84 * H, (0.88 * W) / a) * dpr;
    return Math.min(4096, Math.max(1280, Math.ceil(Math.max(hPx, hPx * a) * 1.6)));
  };
  /** loads still working for a card that is wanted (a released slot's load no longer counts,
   *  though the OS may still be fetching its original) */
  /** cards whose picture could not be had (not retried for half a minute; the shelf card stays) */
  const failedAt = new Map<number, number>();
  const loadsInFlight = () => slots.reduce((c, s) => c + (s.k >= 0 && (s.state === "loading" || (s.state === "ready" && !s.deep && !s.tilt)) ? 1 : 0), 0);

  async function loadSlot(s: Slot, k: number) {
    const src = source!;
    const gen = ++s.gen;
    s.k = k; s.state = "loading"; s.fade = 0; s.relief = 0; s.hires = "no"; s.deep = false;
    s.card.group.position.set(xs[k], 0, 0);
    const tl = now();
    try {
      // the depth and mattes (from the original: on an iCloud library they may take a second)...
      const partsP = src.parts(k).catch(() => ({ depth: null }) as PhotoParts);
      // ...the picture for the screen, and a small one (the working grid) the OS scales
      // (most originals live in iCloud: what this Mac has at screen size, else its preview, else
      // the original; a sharper one follows in refine())
      const firstPicture = async () => {
        if (src.kind !== "photos") return src.picture(k, wantSize(k), true);
        try { return await src.picture(k, wantSize(k), true); } catch { /* not on this Mac */ }
        try { return await src.picture(k, 1280, true); } catch { /* no preview either */ }
        return src.picture(k, wantSize(k), false, (f) => { if (gen === s.gen) { s.progress = f; wake(); } });
      };
      const [pic, tiny] = await Promise.all([firstPicture(), src.picture(k, GRID, true).catch(() => src.picture(k, GRID, false))]);
      if (gen !== s.gen) { (pic as any).close?.(); (tiny as any).close?.(); return; }
      s.progress = -1;
      const tFetched = now();
      const a = pic.width / pic.height;
      const gw = a >= 1 ? GRID : Math.round(GRID * a), gh = a >= 1 ? Math.round(GRID / a) : GRID;
      let small: Uint8ClampedArray;
      {
        const c = new OffscreenCanvas(gw, gh);
        const g = c.getContext("2d")!;
        g.imageSmoothingQuality = "high";
        g.drawImage(tiny as any, 0, 0, gw, gh);
        small = g.getImageData(0, 0, gw, gh).data;
        (tiny as any).close?.();
      }
      // the stage's mean colour tints the room
      {
        let r = 0, g = 0, b = 0, cnt = 0;
        for (let i = 0; i < small.length; i += 28) { r += small[i]; g += small[i + 1]; b += small[i + 2]; cnt++; }
        s.ambient.setRGB(r / cnt / 255, g / cnt / 255, b / cnt / 255, THREE.SRGBColorSpace);
      }
      // 1. the picture, flat, as soon as it is on the GPU
      const up = new TiledUpload(renderer, pic);
      s.tiled = up;
      await job(() => up.step(1.5) || gen !== s.gen, "upload");
      const picSize = `${pic.width}x${pic.height}`;
      (pic as any).close?.();
      if (gen !== s.gen) { up.texture.dispose(); return; }
      const tUp = now();
      s.own.push(up.texture);
      s.photo = up.texture;
      s.photoSize = up.size;
      const c = s.card;
      c.clear();
      c.setPhoto(up.texture);
      c.U.aspect.value = src.aspect(k);
      c.U.hasPerson.value = 0;
      c.U.hasSky.value = 0;
      c.U.relief.value = 0;
      c.sky.visible = false;
      c.person.visible = false;
      c.group.visible = true;
      s.state = "ready";
      s.readyAt = now();
      wake();
      // the sharper original, when the Mac only had a preview
      if (src.kind === "photos" && s.photoSize < wantSize(k) * 0.9) refine(s, k, gen);

      // 2. the depth: layers, then the relief grows in
      const parts = await partsP;
      if (gen !== s.gen) return;
      const tParts = now();
      // the depth belongs to the original's frame: a cropped or rotated edit no longer matches it
      if (parts.depth) {
        const da = parts.depth.width / parts.depth.height, pa = a;
        if (Math.abs(da / pa - 1) > 0.02) {
          if (flags.has("debug") || info.test) console.log(`[diorama] card ${k}: depth frame ${da.toFixed(3)} vs picture ${pa.toFixed(3)} (an edit): flat`);
          parts.depth = null;
        }
      }
      s.tilt = !parts.depth;
      if (!parts.depth) {
        wake();
        if (flags.has("debug") || info.test) console.log(`[diorama] card ${k}: ${picSize}, no depth`);
        return;
      }
      if (flags.has("nomatte")) { parts.person = undefined; parts.sky = undefined; }
      const gen2 = prepare({ small, gw, gh, depth: parts.depth, person: parts.person, sky: parts.sky });
      let prep: Prepared | null = null;
      let prepCpu = 0;
      let lastMark = "start";
      await job(() => {
        const t0 = now();
        sliceUntil(t0 + 1.6);
        const r = gen2.next();
        const ms = now() - t0;
        prepCpu += ms;
        if (ms > 3 && flags.has("perf")) console.log(`[perf] prep slice ${ms.toFixed(1)} ms after ${lastMark} until ${r.done ? "done" : r.value ?? "(inner)"}`);
        if (!r.done && r.value) lastMark = r.value;
        if (r.done) { prep = r.value; return true; }
        return gen !== s.gen;
      }, "prep");
      if (gen !== s.gen || !prep) return;
      const p = prep as Prepared;
      const tPrep = now();
      const tx = prepTextures(p);
      const person = parts.person && p.hasPerson ? matteTexture(parts.person) : p.derived ? matteTexture({ width: p.gw, height: p.gh, data: p.derived }) : null;
      const sky = parts.sky && p.hasSky ? matteTexture(parts.sky) : null;
      const fresh = [tx.fill, tx.pack, ...[tx.skyFill, person, sky].filter((t): t is THREE.DataTexture => !!t)];
      // each texture to the GPU in its own slice (a matte is 3 MB and builds a mip chain), before
      // anything draws with it
      let next = 0;
      await job(() => {
        if (gen !== s.gen) return true;
        const t = fresh[next], img = t.image as { data: ArrayBufferView };
        const bytes = img.data.byteLength * (t.generateMipmaps ? 1.34 : 1);
        if (!gpuRoom(bytes)) return false;
        renderer.initTexture(t);
        gpuSpend(bytes);
        next++;
        if (flags.has("perf")) marks.push(`init tex ${next}`);
        return next >= fresh.length;
      }, "textures");
      if (gen !== s.gen) { for (const t of fresh) t.dispose(); return; }
      s.own.push(...fresh);
      s.prep = p;
      c.setTextures({ photo: s.photo!, fill: tx.fill, skyFill: tx.skyFill, pack: tx.pack, person, sky });
      c.U.dp.value = p.dp;
      c.U.kbg.value = p.kbg;
      c.U.kfg.value = p.kfg;
      s.depthSpan = p.kbg * Math.max(0, p.dp - p.far) + p.kfg * Math.max(0, p.near - p.dp);
      c.U.skyT.value = -DEPTH_BACK * 1.35;
      c.U.hasPerson.value = p.hasPerson ? 1 : 0;
      c.U.hasSky.value = p.hasSky ? 1 : 0;
      c.U.texel.value.set(1 / p.gw, 1 / p.gh);
      if (parts.person) c.U.mtexel.value.set(1 / parts.person.width, 1 / parts.person.height);
      else if (p.derived) c.U.mtexel.value.set(1 / p.gw, 1 / p.gh);
      c.U.mLod.value = Math.max(0, Math.min(5, Math.log2((parts.person ? parts.person.width : p.gw) / 110)));
      c.sky.visible = p.hasSky;
      c.person.visible = p.hasPerson;
      s.deep = true;
      s.deepAt = now();
      if (flags.has("perf")) marks.push(`deep ${k}`);
      if (flags.has("debug") || info.test) console.log(`[diorama] card ${k}: ${picSize} picture ${(tFetched - tl).toFixed(0)} ms + upload ${(tUp - tFetched).toFixed(0)} ms, depth +${(tParts - tUp).toFixed(0)} ms, prep ${(tPrep - tParts).toFixed(0)} ms (${prepCpu.toFixed(0)} ms cpu); person ${p.hasPerson ? (p.personFrac * 100).toFixed(0) + "%" + (p.derived ? " (from depth)" : "") : "-"} sky ${p.hasSky ? (p.skyFrac * 100).toFixed(0) + "%" : "-"} dp ${p.dp.toFixed(2)} far ${p.far.toFixed(2)} near ${p.near.toFixed(2)} kbg ${p.kbg.toFixed(2)} kfg ${p.kfg.toFixed(2)} mattes [${parts.person ? "person" : ""}${parts.sky ? " sky" : ""}]`);
      wake();
    } catch (e) {
      console.log(`[diorama] card ${k} failed: ${e}`);
      // the picture is up: it stays, flat; otherwise the slot is free again (the shelf card shows)
      if (gen === s.gen) { if (s.state === "ready") s.tilt = true; else { failedAt.set(k, now()); releaseSlot(s); } }
    } finally {
      wake();
    }
  }

  async function refine(s: Slot, k: number, gen: number) {
    s.hires = "loading";
    wake();
    try {
      const pic = await source!.picture(k, wantSize(k), false, (f) => { if (gen === s.gen) { s.progress = f; wake(); } });
      s.progress = -1;
      if (gen !== s.gen) { (pic as any).close?.(); return; }
      if (Math.max(pic.width, pic.height) <= s.photoSize) { (pic as any).close?.(); s.hires = "done"; return; }
      const up = new TiledUpload(renderer, pic);
      await job(() => up.step(1.5) || gen !== s.gen);
      (pic as any).close?.();
      if (gen !== s.gen) { up.texture.dispose(); return; }
      const old = s.photo;
      if (flags.has("perf")) marks.push(`refined ${k}`);
      s.card.setPhoto(up.texture);
      s.own.push(up.texture);
      if (old) { recycle(old); s.own = s.own.filter((t) => t !== old); }
      s.photo = up.texture;
      s.photoSize = up.size;
    } catch (e) {
      console.log(`[diorama] refine ${k} failed: ${e}`);
    } finally {
      if (gen === s.gen) s.hires = "done";
      wake();
    }
  }

  /** keep the slots on the cards around where the camera is going */
  function schedule() {
    if (!source || !n) return;
    const c = Math.round(S.sTarget);
    const dir = S.sTarget >= S.s ? 1 : -1;
    const want: number[] = [];
    const push = (k: number) => { if (k >= 0 && k < n && !want.includes(k)) want.push(k); };
    push(c);
    const zoomedOut = S.zoom < 0.6;
    // a row no longer than the pool stays loaded whole
    for (let i = 1; want.length < SLOTS && i < n; i++) { push(c + dir * i); push(c - dir * i); if (!zoomedOut && i >= 2 && n > SLOTS) break; }
    // slots on cards no longer wanted are free
    for (const s of slots) if (s.k >= 0 && !want.includes(s.k)) releaseSlot(s);
    for (const k of want) {
      if (loadsInFlight() >= 2) break;
      if (slots.some((s) => s.k === k)) continue;
      if (now() - (failedAt.get(k) ?? -1e9) < 30000) continue;
      const free = slots.find((s) => s.k < 0);
      if (!free) break;
      loadSlot(free, k);
    }
  }

  // ---------------------------------------------------------------- live photos
  async function playLive(s: Slot, play = true) {
    if (!source || s.state !== "ready" || !source.isLive(s.k)) return;
    if (s.liveState === "loading" || s.liveState === "playing") return;
    if (s.live) { if (play) { s.live.pos = 0; s.liveState = "playing"; wake(); } return; }
    s.liveState = "loading";
    wake();
    const gen = s.gen;
    const fr = await source.live(s.k, 960).catch(() => null);
    if (gen !== s.gen) { fr?.frames.forEach((f) => (f as any).close?.()); return; }
    if (!fr || fr.frames.length < 2) { s.liveState = "done"; return; }
    if (flags.has("perf")) marks.push(`live ${fr.frames.length} frames`);
    s.live = new LiveStream(renderer, fr.frames, fr.fps);
    // fetched ahead (play = false): it waits, ready, until asked
    s.liveState = play ? "playing" : "ready";
    wake();
  }
  /** a Live Photo's frame for this display frame; true while it plays or fades */
  function stepLive(s: Slot, dt: number): boolean {
    const U = s.card.U;
    const L = s.live;
    if (!L || s.liveState !== "playing") {
      if (U.liveMix.value > 0) { U.liveMix.value = Math.max(0, U.liveMix.value - dt / 0.3); return true; }
      // played: let the frames go (≈100 MB of pictures); a click fetches them again
      if (L && s.liveState === "done") { s.card.setLive(null, null); L.dispose(); s.live = null; s.liveState = "none"; s.livePlayed = true; }
      return false;
    }
    const r = L.step(dt, 1.8);
    if (r) {
      s.card.setLive(r[0], r[1]);
      U.liveBlend.value = r[2];
      const t = L.pos / L.fps, dur = (L.length - 1) / L.fps;
      // in over the first 0.2 s, back to the still over the last 0.35 s
      U.liveMix.value = Math.max(0, Math.min(1, t / 0.2, (dur - t) / 0.35));
      if (L.ended) s.liveState = "done";
    }
    return true;
  }

  // ---------------------------------------------------------------- navigation
  const focusIndex = () => clamp(Math.round(S.s), 0, Math.max(0, n - 1));
  const focusSlot = () => slots.find((s) => s.k === focusIndex() && s.state === "ready") ?? null;
  /** loads wait a moment after a travel starts: the camera gets going first */
  let scheduleAfter = 0;
  function go(k: number) {
    if (!n) return;
    const kk = clamp(Math.round(k), 0, n - 1);
    if (kk !== Math.round(S.sTarget)) { showCaption(3500); scheduleAfter = now() + 160; }
    S.sTarget = kk;
    S.breathing = false;
    wake();
  }
  function showCaption(ms: number) { S.captionUntil = now() + ms; wake(); }
  function setZoom(z: number) { S.zoomTarget = clamp(z, ZOOM_MIN, ZOOM_MAX); wake(); }

  // ---------------------------------------------------------------- input
  let down: { x: number; y: number; moved: boolean } | null = null;
  let scrub: { active: boolean; base: number; acc: number; ignore: boolean; endedAt: number; vel: number; lastT: number } = { active: false, base: 0, acc: 0, ignore: false, endedAt: -1e9, vel: 0, lastT: 0 };
  let pinchAt = 0;
  let cursor = "default";
  const pxPerUnit = () => H / (2 * tanH * (fitDist(focusIndex()) / S.zoom));
  /** the light from a pointer position: on a plane in front of the focused stage */
  function lightFromPointer(x: number, y: number) {
    const k = focusIndex();
    const ndc = new THREE.Vector3((x / W) * 2 - 1, -(y / H) * 2 + 1, 0.5).unproject(camera);
    const dir = ndc.sub(camera.position).normalize();
    const zPlane = 0.42;
    const tt = (zPlane - camera.position.z) / dir.z;
    const hit = camera.position.clone().addScaledVector(dir, tt);
    S.light.set(hit.x - xs[k], hit.y, zPlane);
  }
  /** which card is under the pointer (overview clicks) */
  function cardAt(x: number, y: number): number {
    const ndc = new THREE.Vector3((x / W) * 2 - 1, -(y / H) * 2 + 1, 0.5).unproject(camera);
    const dir = ndc.sub(camera.position).normalize();
    const tt = -camera.position.z / dir.z;
    const hit = camera.position.clone().addScaledVector(dir, tt);
    if (Math.abs(hit.y) > 0.5) return -1;
    let best = -1, bd = Infinity;
    for (let k = Math.max(0, focusIndex() - 40); k < Math.min(n, focusIndex() + 40); k++) {
      const d = Math.abs(hit.x - xs[k]);
      if (d < source!.aspect(k) / 2 + 0.05 && d < bd) { bd = d; best = k; }
    }
    return best;
  }

  onInput((e: Input) => {
    S.lastInput = now();
    switch (e.kind) {
      case "move": {
        S.px = e.x; S.py = e.y; S.pointerIn = true;
        S.parTarget.set(clamp((e.x / W) * 2 - 1, -1, 1), clamp(-((e.y / H) * 2 - 1), -1, 1));
        if (down) {
          if (!down.moved && Math.hypot(e.x - down.x, e.y - down.y) > 4) { down.moved = true; desktop.setCursor("grabbing"); }
          if (down.moved) { S.lightOn = true; lightFromPointer(e.x, e.y); }
        }
        if (now() > S.captionUntil - 1500) showCaption(2500);
        if (!down && source) {
          const k = cardAt(e.x, e.y);
          const want = hud.hit(e.x, e.y) || (k >= 0 && (k !== focusIndex() || source.isLive(k))) ? "pointer" : "default";
          if (want !== cursor) { cursor = want; desktop.setCursor(want); }
        }
        wake();
        break;
      }
      case "leave": S.pointerIn = false; S.parTarget.set(0, 0); wake(); break;
      case "down": down = { x: e.x, y: e.y, moved: false }; break;
      case "up": {
        const d = down; down = null;
        if (d?.moved) { desktop.setCursor("default"); cursor = "default"; }
        if (!d || d.moved) break;
        const hit = hud.hit(e.x, e.y);
        if (hit) { onChip(hit); break; }
        if (!source) break;
        const k = cardAt(e.x, e.y);
        if (k >= 0 && k !== focusIndex()) { go(k); if (S.zoomTarget < 0.6) setZoom(1); break; }
        if (S.zoomTarget < 0.6) { setZoom(1); break; }
        const fs = focusSlot();
        if (fs && source.isLive(fs.k)) playLive(fs);
        break;
      }
      case "wheel": {
        if (!source) break;
        if (e.lines) {
          // a mouse wheel: a notch is a step
          if (Math.abs(e.dy) > 0) go(Math.round(S.sTarget) + (e.dy < 0 ? 1 : -1));
          break;
        }
        const t = now();
        if (e.phase === "start") {
          // momentum right after a lift is the system's inertia: ours does that job
          if (t - scrub.endedAt < 60) { scrub.ignore = true; break; }
          scrub = { active: true, base: S.sTarget, acc: 0, ignore: false, endedAt: -1e9, vel: 0, lastT: t };
          break;
        }
        if (scrub.ignore) { if (e.phase === "end" || e.phase === "cancel") scrub.ignore = false; break; }
        if (e.phase === "move" && scrub.active) {
          if (Math.abs(e.dy) > Math.abs(e.dx) * 1.2 && Math.abs(scrub.acc) < 4) {
            setZoom(S.zoomTarget * Math.exp(e.dy * 0.006));
          } else {
            const du = -e.dx / pxPerUnit();
            const step = du / ((xs[Math.min(n - 1, focusIndex() + 1)] - xs[Math.max(0, focusIndex() - 1)]) / 2 || 1);
            scrub.acc += e.dx;
            S.sTarget = clamp(S.sTarget + step, -0.35, n - 0.65);
            const dt = Math.max(1, t - scrub.lastT);
            scrub.vel = scrub.vel * 0.6 + (step / dt * 1000) * 0.4;
            scrub.lastT = t;
          }
          S.breathing = false;
          wake();
        } else if (e.phase === "end" || e.phase === "cancel") {
          if (scrub.active) {
            const flick = Math.abs(scrub.vel) > 1.2 ? Math.sign(scrub.vel) * 0.5 : 0;
            go(Math.round(S.sTarget + flick));
          }
          scrub.active = false; scrub.endedAt = t;
        }
        break;
      }
      case "pinch": setZoom(S.zoomTarget * (1 + e.delta)); pinchAt = now(); break;
      case "smartzoom": setZoom(S.zoomTarget > 1.2 ? 1 : 1.8); break;
      case "key": {
        if (e.mods & Mod.cmd) break;
        const k = e.key;
        if (k === "ArrowRight") go(Math.round(S.sTarget) + 1);
        else if (k === "ArrowLeft") go(Math.round(S.sTarget) - 1);
        // ↑ ↓ step: the row ↔ the stage ↔ closer (between the row and the stage there is nothing to stop at)
        else if (k === "ArrowUp") setZoom(S.zoomTarget < 0.95 ? 1 : S.zoomTarget * 1.3);
        else if (k === "ArrowDown") setZoom(S.zoomTarget > 1.05 ? Math.max(1, S.zoomTarget / 1.3) : 0.28);
        else if (k === "Home") go(0);
        else if (k === "End") go(n - 1);
        else if (k === " " || k === "Space") {
          S.autoplay = !S.autoplay;
          S.autoNext = now() + 2500;
          if (!S.autoplay) S.parTarget.set(0, 0);
          showCaption(2500);
        }
        else if (k.toLowerCase() === "l") { S.lightOn = !S.lightOn; }
        else if (k === "Enter" || k === "Return") { const fs = focusSlot(); if (fs) playLive(fs); }
        else if (k === "Escape") { if (Math.abs(S.zoomTarget - 1) > 0.01) setZoom(1); else desktop.setFullscreen(false); }
        else if (k === "?" || k.toLowerCase() === "h") { S.hintUntil = now() + 6000; }
        else if (k.toLowerCase() === "o") setZoom(S.zoomTarget < 0.6 ? 1 : 0.28);
        wake();
        break;
      }
      case "focus": case "visibility": wake(); break;
    }
  });
  standardKeys();
  onQuit(() => {
    if (source instanceof PhotoSource && n) { config.last = source.id(focusIndex()); saveConfig(); }
  });

  function onChip(id: string) {
    if (id === "allow") {
      photos.requestAccess().then((a) => { chooseSource(a); });
    } else if (id === "settings") {
      desktop.openURL(PHOTOS_SETTINGS_URL);
    } else if (id === "demo") {
      const demo = new DemoSource();
      demo.warm().then(() => start(demo));
    }
  }

  // ---------------------------------------------------------------- the frame
  const lastPos = new THREE.Vector3(NaN, NaN, NaN);
  const ambGoal = new THREE.Color();
  const camPos = new THREE.Vector3();
  const target = new THREE.Vector3();
  const tmp = new THREE.Vector3();
  let animT = 0;

  function frame() {
    inFrame = true;
    try { frameBody(); } finally { inFrame = false; }
  }
  function frameBody() {
    frameQueued = false;
    const t = now();
    const dt = Math.min(0.05, Math.max(0.001, (t - lastT) / 1000));
    lastT = t;
    frames++;
    if (flags.has("perf") && marks.length) { console.log(`[perf] frame ${frames}: ${marks.join(", ")}`); marks.length = 0; }
    if (flags.has("perf") && lastFrameAt && t - lastFrameAt > 12.5) console.log(`[perf] gap ${(t - lastFrameAt).toFixed(1)} ms before frame ${frames}: the previous frame's JS ${lastFrameJs.toFixed(1)} ms, outside frames ${(t - lastFrameEnd).toFixed(1)} ms`);
    lastFrameAt = t;
    let busy = false;
    busyWhy.length = 0;
    if (!booted) {
      busy = hud.update(dt);
      renderer.clear();
      renderer.render(hud.scene, hud.camera);
      stopLoop(renderer);
      if (busy) wake();
      return;
    }


    // this frame's share of GPU writes (Live frames first, then loading)
    gpuBudget(GPU_BYTES);

    // autoplay and the pacing run
    if (S.autoplay && source && n) {
      busy = why(735);
      if (t > S.autoNext) {
        S.autoNext = t + (flags.has("pace") ? 2600 : 6500);
        go(Math.round(S.sTarget) + 1 < n ? Math.round(S.sTarget) + 1 : 0);
      }
      const a = (t - t0) / 1000;
      S.parTarget.set(Math.sin(a * 0.45) * 0.6, Math.sin(a * 0.31 + 1) * 0.4);
    }

    // the camera
    if (source && n) {
      [S.s, S.sv] = spring(S.s, S.sv, S.sTarget, scrub.active ? 22 : 5.2, dt);
      if (Math.abs(S.s - S.sTarget) < 1e-4 && Math.abs(S.sv) < 1e-3) { S.s = S.sTarget; S.sv = 0; } else busy = why(747);
      if (!scrub.active && t - pinchAt > 350 && S.zoomTarget > 0.6 && S.zoomTarget < 0.92) S.zoomTarget = 1;
      [S.zoom, S.zv] = spring(S.zoom, S.zv, S.zoomTarget, 7, dt);
      if (Math.abs(S.zoom - S.zoomTarget) < 1e-4 && Math.abs(S.zv) < 1e-3) { S.zoom = S.zoomTarget; S.zv = 0; } else busy = why(750);
      const px = spring(S.par.x, S.parV.x, S.parTarget.x, 4.5, dt), py = spring(S.par.y, S.parV.y, S.parTarget.y, 4.5, dt);
      S.par.set(px[0], py[0]); S.parV.set(px[1], py[1]);
      if (S.par.distanceTo(S.parTarget) < 1e-4 && S.parV.length() < 1e-3) { S.par.copy(S.parTarget); S.parV.set(0, 0); } else busy = why(753);

      const sc = clamp(S.s, 0, n - 1);
      const k0 = Math.floor(sc), k1 = Math.min(n - 1, k0 + 1), f = sc - k0;
      const x = xs[k0] + (xs[k1] - xs[k0]) * f + (S.s - sc) * (GAP + 0.5);
      const dfit = fitDist(k0) + (fitDist(k1) - fitDist(k0)) * f;
      // a breath: after arriving, a slow push in (then rest)
      const settled = Math.abs(S.s - S.sTarget) < 0.002 && Math.abs(S.sv) < 0.01;
      const fsl = focusSlot();
      if (settled && fsl && !S.breathing && S.breathT === 0) { S.breathing = true; S.breathT = 0; }
      if (!settled) { S.breathing = false; S.breathT = 0; }
      if (S.breathing) { S.breathT += dt; busy = why(764); if (S.breathT > 11) S.breathing = false; }
      const breath = 1 + 0.03 * smooth(S.breathT / 11);
      const pull = 1 + 0.2 * Math.min(1, Math.abs(S.sv) * 0.55);
      const dist = (dfit * pull) / (S.zoom * breath);
      const att = clamp(S.zoom, 0, 1) * (S.autoplay ? 1 : 1);
      const yaw = S.par.x * 4.2 * att * Math.PI / 180, pitch = S.par.y * 2.8 * att * Math.PI / 180;
      // stepped closer: the pointer also pans across the picture
      const pan = Math.max(0, 1 - 1 / S.zoom);
      target.set(x + S.par.x * pan * 0.5 * (source.aspect(focusIndex())), S.par.y * pan * 0.4, 0);
      camPos.set(target.x + dist * Math.sin(yaw) * Math.cos(pitch), target.y + dist * Math.sin(pitch), dist * Math.cos(yaw) * Math.cos(pitch));
      camera.position.copy(camPos);
      camera.lookAt(target);
      camera.updateMatrixWorld();
      if (!camPos.equals(lastPos)) busy = why(777);
      lastPos.copy(camPos);

      // the light
      const lightGoal = S.lightOn ? 1 : 0;
      S.lightAmt += (lightGoal - S.lightAmt) * (1 - Math.exp(-dt * 5));
      if (Math.abs(S.lightAmt - lightGoal) < 0.002) S.lightAmt = lightGoal; else busy = why(783);
      orb.position.set(xs[focusIndex()] + S.light.x, S.light.y, S.light.z);
      (orb.material as THREE.SpriteMaterial).opacity = S.lightAmt * (down?.moved ? 1 : 0.75) * clamp(S.zoom * 1.5 - 0.3, 0, 1);
      orb.visible = S.lightAmt > 0.01;

      const tSch = now();
      if (t >= scheduleAfter) schedule();
      perfAcc.sched = now() - tSch;

      // each slot: fade, relief budget, uniforms
      const halfW = dist * tanH * (W / H);
      ambGoal.set(PALETTE.ink);
      animT += dt;
      for (const s of slots) {
        if (s.k < 0) continue;
        const c = s.card;
        if (s.state === "ready") {
          const fadeGoal = 1;
          s.fade = Math.min(fadeGoal, s.fade + dt / 0.45);
          if (s.fade < 1) busy = why(800);
          if (s.fade >= 1) shelf.show(s.k, false);
          // relief grows in after the picture is there: the photo steps into depth
          const grow = s.deep ? smooth(((t - s.deepAt) / 1000 - 0.1) / 1.2) : 0;
          if (s.deep && grow < 1) busy = why(804);
          tmp.copy(camera.position).sub(c.group.position);
          c.U.cam.value.copy(tmp);
          c.U.d0.value = fitDist(s.k);
          // the reveal budget: how far the background may slide past the person, in card heights
          const tanT = Math.hypot(tmp.x, tmp.y) / Math.max(0.05, tmp.z);
          // (stepped closer, the same slide covers more of the screen)
          const budget = 0.045 / Math.max(1e-4, Math.max(0.05, s.depthSpan) * tanT * Math.max(1, S.zoom));
          const reliefGoal = Math.min(1, budget) * grow;
          s.relief += (reliefGoal - s.relief) * (1 - Math.exp(-dt * 10));
          c.U.relief.value = s.relief;
          c.U.tilt.value = s.tilt ? 0.0 : 0;
          c.U.fade.value = smooth(s.fade);
          c.U.glowLod.value = Math.max(0, Math.log2(s.photoSize || 1024) - 2.5);
          const d = Math.abs(xs[s.k] - camera.position.x) / Math.max(0.3, halfW);
          const zoomedOut = smooth((0.7 - S.zoom) / 0.4);
          c.U.bright.value = 1 - (1 - (0.34 + 0.5 * zoomedOut)) * smooth((d - 0.12) / 0.8);
          c.U.glow.value = 0.2 * smooth(s.fade) * c.U.bright.value * (1 - 0.6 * S.lightAmt) * (1 - 0.7 * zoomedOut);
          const travel = Math.min(1, Math.abs(S.sv) * 0.8);
          // crisp at rest (the photo as it is); the background softens while travelling and as you
          // step closer (your eye on the person); the neighbours stay soft
          const closer = smooth((S.zoom - 1) / 0.8);
          c.U.dof.value = (s.k === focusIndex() ? Math.min(0.6, 0.45 * travel + 0.4 * closer) : 0.5) * (1 - zoomedOut);
          c.U.focus.value = 0;
          c.U.light.value.copy(S.light);
          c.U.lightAmt.value = S.lightAmt;
          // the sky moves while the camera breathes in (and in the slideshow), easing out before it ends
          const skyGoal = ((S.breathing && S.breathT < 8.5) || S.autoplay) && s.k === focusIndex() ? 1 : 0;
          c.U.skyAnim.value += (skyGoal - c.U.skyAnim.value) * (1 - Math.exp(-dt * (skyGoal ? 1.2 : 2.2)));
          if (c.U.skyAnim.value < 0.02 && !skyGoal) c.U.skyAnim.value = 0; else busy = why(829);
          c.U.time.value = animT;
          if (stepLive(s, dt)) busy = why(831);
          if (s.k === focusIndex()) ambGoal.copy(s.ambient);
          // a Live Photo plays once when you arrive
          if (s.k === focusIndex() && settled && source.isLive(s.k) && (s.liveState === "none" || s.liveState === "ready") && !s.livePlayed && (s.deep || s.tilt) && t - Math.max(s.readyAt, s.deepAt) > 900 && !flags.has("nolive")) playLive(s);
        }
      }
      // the room takes the stage's colour
      const amb = ambient.value as THREE.Color;
      const before = amb.r + amb.g + amb.b;
      amb.lerp(ambGoal, 1 - Math.exp(-dt * 2.5));
      if (Math.abs(amb.r + amb.g + amb.b - before) > 1e-4) busy = why(841);

      {
        shelf.U.camX.value = camera.position.x;
        shelf.U.halfW.value = halfW;
        shelf.U.dimFar.value = 0.3 + 0.45 * smooth((0.7 - S.zoom) / 0.4);
        if (years.show(smooth((0.62 - S.zoom) / 0.25))) busy = why(847);
        if ((shelf.U.fade.value as number) < 1) { shelf.U.fade.value = Math.min(1, (shelf.U.fade.value as number) + dt / 0.6); busy = why(848); }
      }
      const tCap = now();
      if (focusIndex() !== lastFocus) { lastFocus = focusIndex(); updateCaption(); }
      perfAcc.cap = now() - tCap;
    }

    // loading work, after the slots (a playing Live photo gets the GPU budget first)
    runJobs(BUDGET_MS);
    if (jobs.length) busy = why(731);
    // the overlay
    const fsl = focusSlot();
    const loadingSlot = slots.find((s) => s.k === focusIndex());
    const loadingFocus = !!source && n > 0 && (!fsl || fsl.hires === "loading" || fsl.liveState === "loading" || (!!loadingSlot && loadingSlot.progress >= 0));
    caption.show(!!source && n > 0 && (t < S.captionUntil || S.autoplay) && panel.goal === 0, 4);
    hint.show(t < S.hintUntil && !!source, 3);
    if (splash.goal === 1 && (panel.goal === 1 || (source && (fsl || t - t0 > 5000)))) splash.show(false, 3);
    spinner.show(loadingFocus && t - t0 > 900, 5);
    const prog = loadingSlot?.progress ?? -1;
    spinner.draw(22, 22, { progress: prog < 0 ? -1 : Math.round(prog * 20) / 20 });
    if (spinner.opacity > 0) { spinner.mat.rotation = prog < 0 ? -t / 160 : 0; if (prog < 0) busy = why(860); }
    if (t < S.captionUntil || t < S.hintUntil) busy = why(861);
    const tHud = now();
    const hudMoving = hud.update(dt);
    perfAcc.hud = now() - tHud;
    if (hudMoving) busy = why(862);

    const tr0 = now();
    renderer.clear();
    renderer.render(scene, camera);
    if (hud.visible) renderer.render(hud.scene, hud.camera);
    stopLoop(renderer);
    if (flags.has("perf")) {
      const total = now() - t, rend = now() - tr0;
      if (total > 6) console.log(`[perf] frame ${frames} ${total.toFixed(1)} ms (render ${rend.toFixed(1)}, schedule ${perfAcc.sched.toFixed(1)}, caption ${perfAcc.cap.toFixed(1)}, hud ${perfAcc.hud.toFixed(1)}) ${slow.join(", ")}`);
      slow.length = 0;
      perfAcc.n++; perfAcc.total += total; perfAcc.render += rend; perfAcc.jobs += tr0 - t;
      if (t - perfAcc.since > 2000) {
        const info2 = (renderer as any).info?.render;
        console.log(`[perf] last ${perfAcc.n} frames: JS ${(perfAcc.total / perfAcc.n).toFixed(2)} ms (render ${(perfAcc.render / perfAcc.n).toFixed(2)}), frame to frame ${((t - perfAcc.since) / perfAcc.n).toFixed(2)} ms, draws ${info2?.drawCalls ?? "?"}`);
        perfAcc.n = 0; perfAcc.total = 0; perfAcc.render = 0; perfAcc.jobs = 0; perfAcc.since = t;
      }
    }

    if (busy || down || scrub.active) wake();
    else if (jobs.length) { gpuBudget(Infinity); runJobs(8); }
    lastFrameEnd = now();
    lastFrameJs = lastFrameEnd - t;
  }
  let lastFrameEnd = 0, lastFrameJs = 0;
  const perfAcc = { n: 0, total: 0, render: 0, jobs: 0, since: 0, sched: 0, cap: 0, hud: 0 };
  let lastFocus = -1;

  function updateCaption() {
    if (!source || !n) return;
    const k = focusIndex();
    caption.draw(Math.min(560, W - 48), 50, {
      date: formatDate(source.time(k), lang), live: source.isLive(k),
      pos: `${(k + 1).toLocaleString()} / ${n.toLocaleString()}`, demo: source.kind === "demo", loading: false,
    });
  }
  function layoutHud() {
    splash.place(W / 2, H / 2 - 10);
    panel.place(W / 2, H / 2);
    caption.place(26, H - 14, 0, 1);
    const hw = Math.min(W - 40, lang === "zh" ? 470 : 560);
    hint.draw(hw, 40);
    // beside the caption when there is room, above it otherwise
    hint.place(W / 2, W / 2 - hw / 2 > 300 ? H - 30 : H - 82);
    spinner.place(W - 36, H - 36);
    updateCaption();
  }
  layoutHud();
  booted = true;
  wake();

  // ---------------------------------------------------------------- choosing the source
  function showPanel(title: string, body: string, buttons: [string, string][]) {
    panel.draw(460, 330, { title, body, buttons });
    panel.show(true, 5);
    splash.show(false, 6);
    wake();
  }
  async function chooseSource(access: string) {
    if (access === "authorized" || access === "limited") {
      if (openingLibrary) return;
      openingLibrary = true;
      stopWatching?.(); stopWatching = null;
      const tl = now();
      const lib = await photos.library();
      const tLib = now();
      const src = new PhotoSource(photos, lib);
      if (flags.has("perf")) console.log(`[perf] library ${(tLib - tl).toFixed(0)} ms (native ${lib.elapsed.toFixed(0)}), source ${(now() - tLib).toFixed(1)} ms`);
      console.log(`[diorama] library ${lib.count} assets, ${src.count} portraits, ${(now() - tl).toFixed(0)} ms`);
      if (!src.count) {
        showPanel(T("emptyTitle"), T("emptyBody"), [["demo", T("demoButton")]]);
        return;
      }
      const last = config.last ? src.find(config.last) : -1;
      await start(src, last >= 0 ? last : 0);
    } else {
      if (access === "notDetermined") showPanel(T("askTitle"), T("askBody"), [["allow", T("askButton")], ["demo", T("demoButton")]]);
      else showPanel(T("deniedTitle"), T("deniedBody"), [["settings", T("settingsButton")], ["demo", T("demoButton")]]);
      // when the answer comes (the prompt, or a switch in System Settings), move on by itself
      if (!stopWatching && photos.watchAccess) {
        stopWatching = photos.watchAccess((a) => {
          if (a !== "authorized" && a !== "limited") return;
          stopWatching?.(); stopWatching = null;
          if (!source || source.kind === "demo") chooseSource(a);
        });
      }
    }
  }
  let stopWatching: (() => void) | null = null;
  let openingLibrary = false;

  (globalThis as any).__diorama = {
    get state() { return S; }, get source() { return source; }, slots, go, setZoom, emit, playLive, focusSlot, focusIndex,
    get frames() { return frames; }, busyWhy, get down() { return down; }, get scrub() { return scrub; }, get jobs() { return jobs.length; }, tCompiled,
    ready: (k: number) => slots.some((s) => s.k === k && s.state === "ready" && s.fade >= 1),
    setLight(x: number, y: number, on = true) { S.lightOn = on; lightFromPointer(x, y); wake(); },
    pointer(x: number, y: number) { emit({ kind: "move", x, y }); },
    autoplay(on: boolean) { S.autoplay = on; S.autoNext = now() + 1500; wake(); },
    camera, renderer, wake, scene, shelf, years, hud,
    /** show only photos `ks` of the library, as a short row (recordings, slideshows) */
    showOnly(ks: number[]) { const base = source instanceof SubsetSource ? source.base : source; if (base) return start(new SubsetSource(base, ks), 0); },
    /** fetch stage k's Live frames now, to play later without a wait */
    prefetchLive(k: number) { const s = slots.find((x) => x.k === k && x.state === "ready"); if (s) playLive(s, false); },
    /** time prepare()'s sections on stage k's parts (runs synchronously: tests only) */
    async benchPrep(k: number, runs = 5) {
      const src = source!;
      const parts = await src.parts(k);
      const tiny = await src.picture(k, GRID, true);
      const a = tiny.width / tiny.height;
      const gw = a >= 1 ? GRID : Math.round(GRID * a), gh = a >= 1 ? Math.round(GRID / a) : GRID;
      const c = new OffscreenCanvas(gw, gh);
      const g = c.getContext("2d")!;
      g.drawImage(tiny as any, 0, 0, gw, gh);
      const small = g.getImageData(0, 0, gw, gh).data;
      const out: Record<string, number[]> = {};
      for (let r = 0; r < runs; r++) {
        sliceUntil(Infinity);
        const gen = prepare({ small, gw, gh, depth: parts.depth!, person: parts.person, sky: parts.sky });
        let mark = "start", t = now();
        for (;;) {
          const res = gen.next();
          if (res.done || res.value) {
            const label = `${mark}→${res.done ? "end" : res.value}`;
            (out[label] ??= []).push(now() - t);
            if (res.done) break;
            mark = res.value as string; t = now();
          }
        }
      }
      return Object.entries(out).map(([k2, v]) => `${k2} ${(v.reduce((x, y) => x + y, 0) / v.length).toFixed(2)}`).join(", ");
    },
  };

  if (flags.has("demo") || !photos?.available) {
    const demo = new DemoSource(flags.has("many") ? 10 : 1);
    await demo.warm();
    await start(demo);
  } else {
    const a = photos.access();
    await chooseSource(a === "notDetermined" && !info.test ? await photos.requestAccess() : a);
  }
  if (flags.has("pace")) {
    S.autoplay = true;
    S.autoNext = now() + 1200;
    setTimeout(() => desktop.quit(), 12500);
  }
  console.log(`[diorama] up in ${(now() - t0).toFixed(0)} ms (pipelines ${tCompiled.toFixed(0)} ms)`);
}

main().catch((e) => { console.error(`[diorama] ${e?.stack ?? e}`); if (desktop.info().test) sys.exit(1); });
