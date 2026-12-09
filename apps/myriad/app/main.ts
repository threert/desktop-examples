// Myriad · 万象 — every photo you have taken, as one living galaxy you fly through.
//
// main.ts is the app shell: the renderer and the frame loop (frames only while something moves),
// input, the lenses, the overlay, the first-run / denied / empty screens, the photo view, the
// autoplay tour, the cache and the test hooks. The galaxy's data lives in galaxy.ts, the GPU
// star system in stars.ts, streaming pictures in pools.ts, layouts in layout.ts.
import * as THREE from "three/webgpu";
import { float, uniform, uv, vec4 } from "three/tsl";
import { Mod, PHOTOS_SETTINGS_URL, PhotoFlag, canvas, desktop, emit, onInput, onQuit, photos, standardKeys, sys, type Input } from "../../../packages/shell/index.ts";
import { ACCENT, INK, T, TEXT, TEXT_DIM, TEXT_FAINT, fmtCount, fmtDate, zh } from "./brand.ts";
import * as cache from "./cache.ts";
import { at, began, crumb, mark, over } from "./coop.ts";
import { Flyer } from "./camera.ts";
import { Galaxy, MAX_STARS } from "./galaxy.ts";
import { Hud, font, glass, pill, type Panel } from "./hud.ts";
import * as L from "./layout.ts";
import { drawMark, ramp } from "./mark.ts";
import { Pool, Streamer } from "./pools.ts";
import { demoProvider, photoProvider, type Provider } from "./source.ts";
import { Stars, TIER } from "./stars.ts";
import { Viewer } from "./viewer.ts";

const info = desktop.info();
// --scene name[,flag...]: flags for measurements (noglow, nomsaa)
const FLAGS = new Set((info.scene ?? "").split(",").slice(1));
const SCENE = (info.scene ?? "").split(",")[0];
const DEMO = SCENE.startsWith("demo") || SCENE === "readme";
const TOUR = SCENE.endsWith("tour");
/** --scene demo-input / input: plays a script of synthetic input events through the app's own handlers */
const PLAY = SCENE.endsWith("input");
const now = () => performance.now();
const T0 = now();
const log = (s: string) => console.log(`[myriad] ${s}`);

type Lens = "galaxy" | "seasons" | "places" | "colour" | "people" | "favourites";
const LENSES: Lens[] = ["galaxy", "seasons", "places", "colour", "people", "favourites"];
const LENS_WORD: Record<Lens, string> = { galaxy: "galaxy", seasons: "calendar", places: "places", colour: "colour", people: "people", favourites: "favourites" };

standardKeys();

function stopLoop(renderer: THREE.WebGPURenderer) {
  // three r187's render() (re)starts its own rAF loop: stop it, frames are ours to ask for
  (renderer as unknown as { _animation?: { stop(): void } })._animation?.stop();
}

async function main() {
  let W = innerWidth, H = innerHeight;
  let dpr = Math.min(2, devicePixelRatio || 1);
  // 2× MSAA: enough for the thumbnails' rounded corners (alpha to coverage) on a retina display,
  // and half the GPU's bandwidth of 4× (`msaa4` for comparison)
  const renderer = new THREE.WebGPURenderer({ canvas, antialias: !FLAGS.has("nomsaa"), samples: FLAGS.has("nomsaa") ? 0 : FLAGS.has("msaa4") ? 4 : 2 });
  renderer.setPixelRatio(dpr);
  renderer.setSize(W, H, false);
  renderer.setClearColor(INK, 1);
  await renderer.init();

  // ---------------------------------------------------------------- scene, pools, stars, overlay
  const world = new THREE.Scene();
  world.background = new THREE.Color(INK);
  const pool0 = new Pool(renderer, 16, 4096, 4096, "L0");
  const pool1 = new Pool(renderer, TIER[1].cell, TIER[1].size, TIER[1].size, "L1", false);
  const pool2 = new Pool(renderer, TIER[2].cell, TIER[2].size, TIER[2].size, "L2", false);
  const stars = new Stars(pool0.texture, pool1.texture, pool2.texture);
  stars.uL0Grid.value.set(256, 256, 1 / 256, 1 / 256);
  world.add(stars.group);
  if (FLAGS.has("noglow")) stars.glow.visible = false;
  const NOSTREAM = FLAGS.has("nostream");
  const flyer = new Flyer(W / H);
  flyer.resize(W, H);
  const hud = new Hud(W, H, dpr);
  const viewer = new Viewer();
  viewer.resize(W, H);
  let provider: Provider | null = null;
  const streamer = new Streamer(renderer, stars, () => provider, pool1, pool2);
  let galaxy: Galaxy | null = null;
  const rings = new RingLines();
  world.add(rings.lines);

  // ---------------------------------------------------------------- frame loop
  let rafPending = false, lastT = now(), frames = 0, firstFrameAt = 0;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  const perf = { frames: 0, js: 0, survey: 0, render: 0, work: 0, max: 0 };
  /** the slowest frames with what they spent (ms): js, survey, pump, l0, work, overlay, render */
  const slow: number[][] = [];
  /** per-frame timings while profiling (tests): [t, js, survey, pump, l0, work, overlay, render, uploads so far] */
  let flog: number[][] | null = null;
  let surveyIn = 0, settleSurvey = 0;
  let wantFrames = 0; // frames still wanted for fades that are not tracked elsewhere
  let primed = false;
  let fpsNow = 0;
  function setFps(f: number) { if (f !== fpsNow) { fpsNow = f; desktop.setFps(f); } }
  function kick() {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(frame);
  }
  function idle() {
    // background learning while no frames run
    if (idleTimer || rafPending) return;
    if (!galaxy?.work.pending && !l0Jobs.length) return;
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (rafPending) return;
      const tw = now();
      pumpL0(6);
      galaxy?.work.run(8);
      perf.work += now() - tw;
      idle();
    }, 2);
  }
  const clock = () => (now() - T0) / 1000;

  // ---------------------------------------------------------------- the 16 px pool's uploads
  interface L0Job { img: ImageBitmap; cols: number; runs: { k: number; cell: number; len: number }[]; next: number; close: boolean }
  const l0Jobs: L0Job[] = [];
  /** when each 16 px cell got its picture (s, −1 never) and which star shows it */
  const cellAt = new Float32Array(MAX_STARS).fill(-1);
  let starOfCell = new Int32Array(MAX_STARS).fill(-1);
  let metaDirty = false;
  function queueCells(img: ImageBitmap, cols: number, map: { k: number; cell: number }[], close = false) {
    // runs of cells that sit side by side in both the image and the pool copy as one rectangle
    const runs: L0Job["runs"] = [];
    for (const m of map) {
      const r = runs[runs.length - 1];
      if (r && r.len < 64 && m.k === r.k + r.len && m.cell === r.cell + r.len && m.k % cols !== 0 && m.cell % 256 !== 0) r.len++;
      else runs.push({ k: m.k, cell: m.cell, len: 1 });
    }
    if (!runs.length) { if (close) img.close?.(); return; }
    l0Jobs.push({ img, cols, runs, next: 0, close });
    kick();
  }
  // cells copied whose mips are not rebuilt yet; the pool's mips are rebuilt at most every 150 ms
  const l0Fresh: number[] = [];
  let firstColours = false;
  let l0MipAt = 0;
  function pumpL0(budget: number) {
    if (!l0Jobs.length && !l0Fresh.length) return false;
    const t0 = now();
    while (l0Jobs.length && now() - t0 < budget) {
      const j = l0Jobs[0];
      const r = j.runs[j.next++];
      pool0.copy(j.img, (r.k % j.cols) * 16, Math.floor(r.k / j.cols) * 16, r.len * 16, 16, (r.cell % 256) * 16, Math.floor(r.cell / 256) * 16);
      for (let c = r.cell; c < r.cell + r.len; c++) l0Fresh.push(c);
      if (j.next >= j.runs.length) { l0Jobs.shift(); if (j.close) j.img.close?.(); }
    }
    if (l0Fresh.length && (now() - l0MipAt > 150 || !l0Jobs.length)) {
      pool0.finish();
      l0MipAt = now();
      // a star's colour fades in once its cell's mips are right
      const tc = clock();
      if (!firstColours) { firstColours = true; log(`first colours ${(now() - T0).toFixed(0)} ms after boot`); }
      for (const c of l0Fresh) {
        cellAt[c] = tc;
        const i = starOfCell[c];
        if (i >= 0 && i < stars.n) { stars.meta[i * 4 + 3] = tc; metaDirty = true; }
      }
      l0Fresh.length = 0;
    }
    if (metaDirty) { metaDirty = false; stars.touch("M"); }
    return true;
  }

  // ---------------------------------------------------------------- lenses and shapes
  let lens: Lens = "galaxy";
  let shape: L.Shape | null = null;
  let introDone = false;
  function computeShape(l: Lens): Generator<void, L.Shape, void> {
    const m = galaxy!.model;
    switch (l) {
      case "seasons": return L.seasons(m);
      case "places": return L.places(m);
      case "colour": return L.colour(m);
      case "people": return L.people(m);
      case "favourites": return L.favourites(m);
      default: return L.galaxy(m);
    }
  }
  function sizes() {
    const g = galaxy!;
    for (let i = 0; i < g.n; i++) stars.meta[i * 4 + 2] = L.sizeOf(g.model, i);
  }
  function framing(l: Lens, s: L.Shape) {
    if (l === "places") return { t: new THREE.Vector3(...s.centre), d: 150, az: 0, el: 1.05 };
    if (l === "colour") return { t: new THREE.Vector3(0, 0, 0), d: 250, az: flyer.az, el: 0.42 };
    if (l === "people") return { t: new THREE.Vector3(0, 0, 0), d: 330, az: 0, el: 1.0 };
    if (l === "seasons") return { t: new THREE.Vector3(0, 0, 0), d: 300, az: 0, el: 1.05 };
    return { t: new THREE.Vector3(0, 0, -10), d: 335, az: flyer.az, el: 0.95 };
  }
  /** reshape the galaxy for lens `l` (glide), optionally flying the camera to frame it; the layout
   *  is computed in short steps over the next frames, then the glide starts */
  let shapeToken = 0, shapeLens: Lens = "galaxy";
  function reshape(l: Lens, fly: boolean, o: { dur?: number; intro?: boolean } = {}) {
    const g = galaxy;
    if (!g || !g.n) return;
    lens = l;
    drawLensBar();
    g.work.cancel("shape");
    const token = ++shapeToken;
    g.work.addFirst("shape", (function* () {
      at("compute");
      const s = yield* computeShape(l);
      at("sizes");
      for (let i = 0; i < g.n; i++) { stars.meta[i * 4 + 2] = L.sizeOf(g.model, i); if ((i & 1023) === 1023 && over()) { yield; began(); } }
      // a glide still under way: where each star will be a moment from now, worked out in steps
      let from: Float32Array | undefined;
      if (stars.morphing) {
        at("from");
        const tA = clock() + 0.04, tmp = [0, 0, 0, 0];
        from = new Float32Array(g.n * 4);
        for (let i = 0; i < g.n; i++) { stars.at(i, tA, tmp); from[i * 4] = tmp[0]; from[i * 4 + 1] = tmp[1]; from[i * 4 + 2] = tmp[2]; from[i * 4 + 3] = tmp[3]; if ((i & 255) === 255 && over()) { yield; began(); } }
      }
      (s as any).from = from;
      if (token !== shapeToken || g !== galaxy) return;
      at("apply");
      applyShape(s, l, fly, o);
    })());
    kick();
  }
  function applyShape(s: L.Shape, l: Lens, fly: boolean, o: { dur?: number; intro?: boolean }) {
    const prev = shapeLens;
    shapeLens = l;
    shape = s;
    stars.touch("M");
    const from = (s as any).from as Float32Array | undefined;
    if (o.intro) stars.morphTo(s.pos, clock(), { delays: s.delays, dur: 2.2, spread: 1.0, polar: 1, lift: 2, from });
    else {
      const polar = l === "places" || prev === "places" || l === "people" || prev === "people" ? 0 : 1;
      stars.morphTo(s.pos, clock(), { delays: s.delays, polar, dur: o.dur ?? 1.9, spread: 0.9, lift: polar ? 3 : 8, from });
    }
    rings.set(s.rings, l);
    flyer.home.set(...s.centre);
    if (fly) { const f = framing(l, s); flyer.flyTo(f.t, f.d, f.az, f.el, 1.9); }
    labelsFor(s, l);
    drawLensBar();
    kick();
  }

  // ---------------------------------------------------------------- overlay panels
  // dark fades behind the overlay at the top and bottom edges: shader quads, no textures
  const shade = (top: boolean) => {
    const op = uniform(0);
    const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthTest: false, depthWrite: false });
    mat.colorNode = vec4(0.0015, 0.0018, 0.004, 1);
    const v = top ? uv().y : float(1).sub(uv().y);
    mat.opacityNode = v.mul(v).mul(0.8).mul(op);
    const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
    m.renderOrder = -1;
    hud.scene.add(m);
    return { m, op, goal: 0, h: top ? 64 : 160, top };
  };
  const shades = [shade(true), shade(false)];
  function updateShades(dt: number, on: boolean) {
    let moving = false;
    for (const s of shades) {
      s.goal = on ? 1 : 0;
      const v = s.op.value as number;
      const nv = v + (s.goal - v) * (1 - Math.exp(-dt * 3));
      s.op.value = Math.abs(nv - s.goal) < 0.004 ? s.goal : nv;
      if (s.op.value !== v) moving = true;
      s.m.scale.set(W, s.h, 1);
      s.m.position.set(W / 2, s.top ? -s.h / 2 : -(H - s.h / 2), 0);
      s.m.visible = (s.op.value as number) > 0.002;
    }
    return moving;
  }
  const title = hud.add((g, p) => {
    g.textBaseline = "middle";
    drawMark(g as any, 11, p.h / 2, 10, 1, 0.95);
    g.font = font(600, 13);
    g.fillStyle = TEXT_DIM;
    g.fillText("Myriad", 27, p.h / 2 + 0.5);
    const w = g.measureText("Myriad").width;
    g.font = font(400, 13);
    g.fillStyle = TEXT_FAINT;
    g.fillText("万象", 27 + w + 6, p.h / 2 + 0.5);
  });
  const status = hud.add((g, p, st: { lines: string[]; progress: number; label: string }) => {
    g.textBaseline = "alphabetic";
    g.font = font(500, 12.5);
    g.fillStyle = TEXT_DIM;
    st.lines.forEach((l, k) => g.fillText(l, 0, 16 + k * 18));
    if (st.progress >= 0) {
      const y = 16 + st.lines.length * 18 - 4;
      g.fillStyle = TEXT_FAINT;
      g.font = font(500, 11.5);
      g.fillText(st.label, 0, y + 10);
      const bw = 180, by = y + 18;
      pill(g, 0, by, bw, 3, "rgba(255,255,255,0.10)");
      const gr = g.createLinearGradient(0, 0, bw, 0);
      gr.addColorStop(0, ramp(0.2)); gr.addColorStop(1, ramp(0.8));
      pill(g, 0, by, Math.max(3, bw * st.progress), 3, gr as any);
    }
  });
  const lensBar = hud.add((g, p, st: { active: Lens; enabled: Record<string, boolean> }) => {
    glass(g, 0, 0, p.w, p.h, p.h / 2);
    let x = 6;
    g.textBaseline = "middle";
    for (let k = 0; k < LENSES.length; k++) {
      const l = LENSES[k];
      const label = (l === "favourites" ? "★ " : "") + T(LENS_WORD[l]);
      g.font = font(600, 12.5);
      const w = g.measureText(label).width + 26;
      const on = st.active === l, en = st.enabled[l] !== false;
      if (on) pill(g, x, 5, w, p.h - 10, "rgba(255,200,114,0.16)", "rgba(255,200,114,0.35)");
      g.fillStyle = on ? ACCENT : en ? TEXT_DIM : TEXT_FAINT;
      g.fillText(label, x + 13, p.h / 2 + 0.5);
      p.chips.push({ id: "lens:" + l, x, y: 0, w, h: p.h });
      x += w + 2;
    }
  });
  const tip = hud.add((g, p, st: { date: string; badge: string }) => {
    glass(g, 0, 0, p.w, p.h, 8);
    g.textBaseline = "middle";
    g.font = font(600, 12);
    g.fillStyle = TEXT;
    g.fillText(st.date, 10, p.h / 2 + 0.5);
    if (st.badge) { const w = g.measureText(st.date).width; g.fillStyle = ACCENT; g.font = font(600, 10.5); g.fillText(st.badge, 16 + w, p.h / 2 + 0.5); }
  }, 5);
  const screen = hud.add((g, p, st: { kind: string; grow: number; buttons: [string, string][]; title: string; body: string; sub: string }) => {
    const cx = p.w / 2;
    drawMark(g as any, cx, 118, 96, st.grow, st.kind === "denied" ? 0.55 : 1);
    g.textAlign = "center";
    g.textBaseline = "alphabetic";
    if (st.kind === "splash") {
      g.font = font(650, 30);
      g.fillStyle = TEXT;
      g.fillText("Myriad", cx, 262);
      g.font = font(400, 17);
      g.fillStyle = TEXT_DIM;
      g.fillText("万 象", cx, 290);
      if (st.sub) { g.font = font(500, 12.5); g.fillStyle = TEXT_FAINT; g.fillText(st.sub, cx, 330); }
      return;
    }
    g.font = font(650, 22);
    g.fillStyle = TEXT;
    g.fillText(st.title, cx, 258);
    g.font = font(400, 14);
    g.fillStyle = TEXT_DIM;
    wrap(g, st.body, cx, 288, Math.min(440, p.w - 40), 21);
    let x = cx - st.buttons.reduce((s, b) => s + measure(g, b[1]) + 36, 0) / 2 - (st.buttons.length - 1) * 6;
    st.buttons.forEach(([id, label], k) => {
      g.font = font(600, 14);
      const w = g.measureText(label).width + 36;
      pill(g, x, 350, w, 36, k === 0 ? "rgba(255,200,114,0.92)" : "rgba(255,255,255,0.08)", k === 0 ? undefined : "rgba(255,255,255,0.16)");
      g.fillStyle = k === 0 ? "#1a1208" : TEXT;
      g.textBaseline = "middle";
      g.fillText(label, x + w / 2, 368.5);
      g.textBaseline = "alphabetic";
      p.chips.push({ id, x, y: 350, w, h: 36 });
      x += w + 12;
    });
  }, 10);
  const caption = hud.add((g, p, st: { date: string; badges: string[]; note: string; spin: number; prog: number }) => {
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.font = font(600, 13.5);
    const line = st.date + (st.badges.length ? "   " : "");
    const w = g.measureText(line).width;
    let bw = 0;
    g.font = font(700, 10.5);
    for (const b of st.badges) bw += g.measureText(b).width + 16 + 6;
    let x = p.w / 2 - (w + bw) / 2;
    g.textAlign = "left";
    g.font = font(600, 13.5);
    g.fillStyle = TEXT;
    g.fillText(line, x, 14);
    x += w;
    for (const b of st.badges) {
      g.font = font(700, 10.5);
      const bwid = g.measureText(b).width + 16;
      pill(g, x, 5, bwid, 18, "rgba(255,255,255,0.12)");
      g.fillStyle = b === "★" ? ACCENT : TEXT;
      g.fillText(b, x + 8, 14.5);
      if (b === T("live")) p.chips.push({ id: "replay", x, y: 0, w: bwid, h: 28 });
      x += bwid + 6;
    }
    if (st.note) {
      g.textAlign = "center";
      g.font = font(500, 11.5);
      g.fillStyle = TEXT_DIM;
      const nw = g.measureText(st.note).width;
      const ring = st.spin >= 0 || st.prog >= 0;
      g.fillText(st.note, p.w / 2 + (ring ? 9 : 0), 36);
      if (ring) {
        const sx = p.w / 2 - nw / 2 - 6, sy = 36;
        g.strokeStyle = "rgba(255,255,255,0.18)"; g.lineWidth = 1.6;
        g.beginPath(); g.arc(sx, sy, 5, 0, Math.PI * 2); g.stroke();
        g.strokeStyle = ACCENT;
        g.beginPath();
        if (st.prog >= 0) g.arc(sx, sy, 5, -Math.PI / 2, -Math.PI / 2 + Math.max(0.15, st.prog) * Math.PI * 2);
        else g.arc(sx, sy, 5, st.spin, st.spin + 1.7);
        g.stroke();
      }
    }
  }, 6);
  const hint = hud.add((g, p, st: { text: string }) => {
    g.textAlign = "right";
    g.textBaseline = "middle";
    g.font = font(500, 11.5);
    g.fillStyle = TEXT_FAINT;
    g.fillText(st.text, p.w, p.h / 2);
  });
  // the drawn pointer of the recordings (tests/rec, __myriad.pointer): a headless frame has no
  // system cursor; a ring spreads where it clicks
  let pointerOn = false, clickAt = -1e9;
  const pointer = hud.add((g, p, st: { ring: number }) => {
    const x = 32, y = 32;
    if (st.ring >= 0) {
      g.beginPath();
      g.arc(x, y, 5 + st.ring * 17, 0, Math.PI * 2);
      g.strokeStyle = `rgba(255,200,114,${((1 - st.ring) * 0.85).toFixed(3)})`;
      g.lineWidth = 2;
      g.stroke();
    }
    g.save();
    g.translate(x, y);
    g.beginPath();
    g.moveTo(0, 0); g.lineTo(0, 17.5); g.lineTo(4.2, 13.7); g.lineTo(7.1, 20.3); g.lineTo(10.2, 19); g.lineTo(7.4, 12.5); g.lineTo(12.8, 12.5); g.closePath();
    g.lineJoin = "round";
    g.shadowColor = "rgba(0,0,0,0.5)"; g.shadowBlur = 5; g.shadowOffsetY = 1.5;
    g.lineWidth = 3; g.strokeStyle = "#fff"; g.stroke();
    g.shadowColor = "rgba(0,0,0,0)";
    g.fillStyle = "#000"; g.fill();
    g.restore();
  }, 20);
  pointer.passive = true;
  const yearLabels: Panel[] = [];
  const makeLabel = () => hud.add((g, p, st: { text: string; sub: string; big: boolean; id: string }) => {
    if (st.id) p.chips.push({ id: st.id, x: 0, y: 0, w: p.w, h: p.h });
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.font = font(650, st.big ? 15 : 12);
    g.fillStyle = "rgba(245,238,223,0.78)";
    g.fillText(st.text, p.w / 2, st.sub ? 9 : p.h / 2);
    if (st.sub) { g.font = font(500, 9.5); g.fillStyle = TEXT_FAINT; g.fillText(st.sub, p.w / 2, 23); }
  }, 1);
  // made up front (during the splash), not when a lens first needs them
  for (let k = 0; k < 32; k++) yearLabels.push(makeLabel());
  let labelData: { text: string; r: number; sub: string; x?: number; z?: number; big?: boolean }[] = [];
  function labelsFor(s: L.Shape, l: Lens) {
    labelData = [];
    if (l === "galaxy" || l === "seasons" || l === "favourites") {
      for (const r of [...s.rings].reverse()) if (r.count > 0) labelData.push({ text: String(r.year), r: r.label, sub: fmtCount(r.count) });
      if (l === "seasons") {
        const months = zh ? ["1月", "2月", "3月", "4月", "5月", "6月", "7月", "8月", "9月", "10月", "11月", "12月"] : ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
        const rOut = (s.rings[s.rings.length - 1]?.r ?? L.R) + 9;
        months.forEach((m, k) => { const th = -Math.PI / 2 + ((k + 0.5) / 12) * Math.PI * 2; labelData.push({ text: m, r: 0, sub: "", x: Math.cos(th) * rOut, z: Math.sin(th) * rOut }); });
      }
    } else if (l === "people") {
      const p = shape as L.Shape & { withFaces: number };
      labelData.push({ text: T("withFaces"), r: 0, sub: fmtCount(p.withFaces), x: -L.R * 0.62, z: L.R * 0.78, big: true });
      labelData.push({ text: T("scenery"), r: 0, sub: fmtCount(galaxy!.n - p.withFaces), x: L.R * 0.62, z: L.R * 0.78, big: true });
    }
    while (yearLabels.length < labelData.length) yearLabels.push(makeLabel());
    // drawn lazily (a few a frame) as they come on screen
    labelDrawn = labelData.map(() => false);
    yearLabels.forEach((p) => p.show(false, 10));
  }
  let labelDrawn: boolean[] = [];

  function fmtDuration(sec: number) { const m = Math.floor(sec / 60), s = Math.round(sec % 60); return `${m}:${String(s).padStart(2, "0")}`; }
  function measure(g: OffscreenCanvasRenderingContext2D, s: string) { g.font = font(600, 14); return g.measureText(s).width; }
  function wrap(g: OffscreenCanvasRenderingContext2D, text: string, cx: number, y: number, maxW: number, lh: number) {
    // explicit line breaks first, then by width
    const paras = text.split("\n");
    if (paras.length > 1) { for (const p of paras) y = wrap(g, p, cx, y, maxW, lh) + lh; return y - lh; }
    const words = zh ? Array.from(text) : text.split(" ");
    let line = "";
    for (const w of words) {
      const test = line ? (zh ? line + w : line + " " + w) : w;
      if (g.measureText(test).width > maxW && line) { g.fillText(line, cx, y); y += lh; line = w; } else line = test;
    }
    if (line) g.fillText(line, cx, y);
    return y;
  }

  let probeCtx: OffscreenCanvasRenderingContext2D | null = null;
  function drawLensBar() {
    const g = galaxy;
    const enabled: Record<string, boolean> = {
      places: !!g && g.counts.located > 0,
      colour: !!g && g.progress.coloured > 0 || !!g && g.saved.state.some((s) => s >= 1),
      people: !!g && g.progress.analysed > 0,
      favourites: !!g && g.counts.favourites > 0,
    };
    let w = 12;
    // measure: the drawing pads each label by 26 px
    const probe = (probeCtx ??= new OffscreenCanvas(4, 4).getContext("2d") as OffscreenCanvasRenderingContext2D);
    probe.font = font(600, 12.5);
    for (const l of LENSES) w += probe.measureText((l === "favourites" ? "★ " : "") + T(LENS_WORD[l])).width + 28;
    lensBar.draw(Math.ceil(w), 38, { active: lens, enabled });
  }

  function statusLines() {
    const g = galaxy;
    if (!g) return;
    const c = g.counts;
    const span = c.first === c.first ? `${new Date(c.first).getFullYear()} – ${new Date(c.last).getFullYear()}` : "";
    const lines = [`${fmtCount(c.photos)} ${T("photos")}${c.videos ? ` · ${fmtCount(c.videos)} ${T("videos")}` : ""}`, span + (DEMO ? ` · ${T("sample")}` : "")];
    let progress = -1, label = "";
    if (g.progress.running && g.progress.total) { progress = g.progress.analysed / g.progress.total; label = `${T("learning")} · ${Math.floor(progress * 100)}%`; }
    status.draw(260, progress >= 0 ? 70 : 40, { lines, progress, label });
    status.show(!viewer.isOpen && !!galaxy?.n && introDone && !ghost, viewer.isOpen ? 12 : 4);
  }

  // ---------------------------------------------------------------- the screens
  type ScreenKind = "splash" | "first" | "denied" | "empty" | "none";
  let screenKind: ScreenKind = "splash";
  let screenAt = now();
  let loadingNote = "";
  function showScreen(kind: ScreenKind) {
    screenKind = kind;
    screenAt = now();
    kick();
  }
  function drawScreen() {
    if (screenKind === "none") { screen.show(false, 5); return; }
    const grow = Math.min(1, (now() - screenAt) / 900);
    const e = 1 - Math.pow(1 - grow, 3);
    const st = {
      splash: { title: "", body: "", buttons: [] as [string, string][] },
      first: { title: T("firstTitle"), body: T("firstBody"), buttons: [["allow", T("allow")], ["demo", T("demo")]] as [string, string][] },
      denied: { title: T("deniedTitle"), body: T("deniedBody"), buttons: [["settings", T("openSettings")], ["demo", T("demo")]] as [string, string][] },
      empty: { title: T("emptyTitle"), body: T("emptyBody"), buttons: [["demo", T("demo")]] as [string, string][] },
    }[screenKind];
    // the mark is drawn once (its tiles cost ~40 ms in Canvas 2D); the splash grows it by scale
    screen.draw(520, 420, { kind: screenKind, grow: 1, buttons: st.buttons, title: st.title, body: st.body, sub: screenKind === "splash" ? loadingNote : "" });
    screen.zoom = screenKind === "splash" ? 0.8 + 0.2 * e : 1;
    screen.place(W / 2, H / 2 - 20);
    screen.show(true, 6);
  }

  // ---------------------------------------------------------------- the photo view
  function openPhoto(i: number, fromRect: { x: number; y: number; s: number } | null) {
    const g = galaxy!;
    if (!provider || !g.attached) return;
    const src = sourceFor(i);
    const aspect = g.saved.aspect[i] || 1;
    const token = fromRect ? viewer.show(i, fromRect, src, aspect) : viewer.swap(i, src, aspect);
    stars.uHidden.value = i;
    const asset = g.asset[i];
    const maxSize = Math.min(4096, Math.ceil(Math.max(W, H) * dpr * 1.05));
    const isVideo = (g.model.flags[i] & PhotoFlag.video) !== 0;
    // the best picture the Mac has locally right away (~20 ms: up to 1024 px; a photo kept only
    // in iCloud often has just a small one here, then it is used if it beats the star's own
    // thumbnail), then the original (from iCloud when that is where it lives) — never blocking a frame
    const have = streamer.slot(2, i) >= 0 ? 256 : streamer.slot(1, i) >= 0 ? 64 : 16;
    const prev = provider.image(asset, { maxSize: 1024, network: false }).then((img) => {
      mark("preview arrived");
      if (Math.max(img.width, img.height) <= have) { (img as any).close?.(); return; }
      viewer.picture(token, img as any, "preview");
      kick();
    }).catch(() => {});
    provider.image(asset, { maxSize, network: true, onProgress: (f) => { if (viewer.star === i) { viewer.progress = f; kick(); } } }).then(async (img) => {
      mark("original arrived");
      await prev;
      viewer.picture(token, img as any, "original");
      kick();
    }).catch(() => { viewer.failed(token); kick(); });
    if (g.model.flags[i] & PhotoFlag.live && !isVideo) {
      provider.live(asset, { maxSize: 1280, fps: 20, maxFrames: 60 }).then((f) => { if (f) { setTimeout(() => { viewer.playLive(token, f.frames as any, f.fps, f.still); kick(); }, 380); } }).catch(() => {});
    }
    if (isVideo) {
      provider.video(asset, { maxSize: 960, fps: 15, maxFrames: 90 }).then((f) => { if (f) { viewer.playLive(token, f.frames as any, f.fps, 0, true); kick(); } }).catch(() => {});
    }
    tip.show(false, 12);
    kick();
  }
  function sourceFor(i: number) {
    const s1 = streamer.slot(1, i), s2 = streamer.slot(2, i);
    if (s2 >= 0) { const c = pool2.cols; return { tex: pool2.texture, rect: [(s2 % c) / c, Math.floor(s2 / c) / c, (s2 % c + 1) / c, (Math.floor(s2 / c) + 1) / c] as [number, number, number, number] }; }
    if (s1 >= 0) { const c = pool1.cols; return { tex: pool1.texture, rect: [(s1 % c) / c, Math.floor(s1 / c) / c, (s1 % c + 1) / c, (Math.floor(s1 / c) + 1) / c] as [number, number, number, number] }; }
    const cell = galaxy!.saved.cell[i];
    return { tex: pool0.texture, rect: [(cell % 256) / 256, Math.floor(cell / 256) / 256, (cell % 256 + 1) / 256, (Math.floor(cell / 256) + 1) / 256] as [number, number, number, number] };
  }
  function starRect(i: number) {
    const p = [0, 0, 0, 0];
    stars.at(i, clock(), p);
    const v = new THREE.Vector3(p[0], p[1], p[2]);
    const d = v.clone().applyMatrix4(flyer.camera.matrixWorldInverse);
    if (-d.z < 0.05) return null;
    v.project(flyer.camera);
    if (Math.abs(v.x) > 1.2 || Math.abs(v.y) > 1.2) return null;
    const size = stars.meta[i * 4 + 2] * (p[3] * 0.6 + 0.4);
    return { x: (v.x * 0.5 + 0.5) * W, y: (0.5 - v.y * 0.5) * H, s: (size * flyer.projScale) / -d.z };
  }
  viewer.home = () => (viewer.star >= 0 ? starRect(viewer.star) : null);
  function closePhoto() {
    if (!viewer.isOpen) return;
    viewer.close();
    caption.show(false, 10);
    kick();
  }
  function stepPhoto(d: number) {
    const g = galaxy!;
    const i = viewer.star + d;
    if (i < 0 || i >= g.n) return;
    openPhoto(i, null);
  }
  function drawCaption() {
    if (!viewer.isOpen || !galaxy) { caption.show(false, 10); return; }
    const g = galaxy, i = viewer.star;
    const badges: string[] = [];
    if (g.model.flags[i] & PhotoFlag.live) badges.push(T("live"));
    if (g.model.flags[i] & PhotoFlag.video) badges.push(`▶ ${fmtDuration(g.lib?.duration[g.asset[i]] ?? 0)}`);
    if (g.model.flags[i] & PhotoFlag.favorite) badges.push("★");
    let note = "", spin = -1, prog = -1;
    const waiting = (now() - viewer.loadingSince) > 350;
    if ((viewer.loading === "original" || viewer.loading === "preview") && (viewer.progress >= 0 || (waiting && provider?.kind === "photos"))) {
      // iCloud: a ring that fills as the original downloads (spins until the first report)
      if (viewer.progress >= 0) { prog = Math.round(viewer.progress * 40) / 40; note = `${T("icloud")} · ${Math.round(viewer.progress * 100)}%`; }
      else { note = T("icloud"); spin = Math.round(((now() / 1000) * 5) % (Math.PI * 2) * 8) / 8; }
    } else if (viewer.loading === "failed") note = T("offline");
    caption.draw(Math.min(W - 40, 520), 46, { date: fmtDate(g.model.time[i], true), badges, note, spin, prog });
    const r = viewer.rect();
    caption.place(W / 2, Math.min(H - 30, r.y + r.h + 10), 0.5, 0);
    caption.show(viewer.open > 0.7, 8);
  }

  // ---------------------------------------------------------------- input
  let mouse = { x: W / 2, y: H / 2, in: false };
  let press: { x: number; y: number; t: number; moved: boolean; button: number } | null = null;
  let lastClick = { t: 0, x: 0, y: 0 };
  let hover = -1;
  let lastInput = now();
  let tourOn = TOUR;
  let tourT0 = now();
  let mods = 0;
  onInput((e: Input) => {
    lastInput = now();
    if (e.kind !== "focus" && e.kind !== "visibility" && e.kind !== "mods" && e.kind !== "move" && !TOUR) tourOn = false;
    switch (e.kind) {
      case "move": {
        mouse = { x: e.x, y: e.y, in: true };
        if (press) {
          if (Math.hypot(e.x - press.x, e.y - press.y) > 4) press.moved = true;
          if (!viewer.isOpen && press.moved) { flyer.move(e.x, e.y); desktop.setCursor("grabbing"); }
        } else updateHover();
        kick();
        break;
      }
      case "down":
        press = { x: e.x, y: e.y, t: now(), moved: false, button: e.button };
        clickAt = now();
        if (!viewer.isOpen && !hud.over(e.x, e.y) && screenKind === "none") flyer.down(e.x, e.y);
        kick();
        break;
      case "up": {
        const p = press;
        press = null;
        flyer.up();
        desktop.setCursor(hover >= 0 ? "pointer" : "default");
        if (p && !p.moved) click(e.x, e.y);
        kick();
        break;
      }
      case "wheel":
        if (viewer.isOpen || screenKind !== "none") break;
        flyer.wheel(e.dx, e.dy, e.lines, (mods & (Mod.cmd | Mod.alt)) !== 0, mouse.x, mouse.y);
        hover = -1; stars.uHover.value = -1; tip.show(false, 12);
        kick();
        break;
      case "pinch":
        if (viewer.isOpen) { if (e.delta < -0.04) closePhoto(); break; }
        if (screenKind !== "none") break;
        flyer.pinch(e.delta, mouse.x, mouse.y);
        kick();
        break;
      case "twist": if (!viewer.isOpen) { flyer.twist(e.delta); kick(); } break;
      case "smartzoom": if (!viewer.isOpen) { flyer.smartZoom(mouse.x, mouse.y); kick(); } break;
      case "mods": mods = e.mods; break;
      case "key": key(e.key, e.mods); break;
      case "leave": mouse.in = false; hover = -1; stars.uHover.value = -1; tip.show(false, 10); kick(); break;
      case "visibility": if (e.on) kick(); break;
    }
  });

  function key(k: string, m: number) {
    if (m & Mod.cmd) return;
    const lk = k.toLowerCase();
    if (viewer.isOpen) {
      if (k === "Escape" || k === " " || lk === "enter") { if (k === " " && viewer.hasLive) viewer.replay(); else closePhoto(); }
      else if (k === "ArrowRight") stepPhoto(1);
      else if (k === "ArrowLeft") stepPhoto(-1);
      kick();
      return;
    }
    if (screenKind !== "none") return;
    const n = Number(k);
    if (n >= 1 && n <= LENSES.length) { if (LENSES[n - 1] !== lens) reshape(LENSES[n - 1], true); return; }
    if (k === " ") { tourOn = !tourOn; tourT0 = now(); tourFrom = flyer.state(); kick(); return; }
    if (lk === "r" || k === "0" || k === "Home") { const f = framing(lens, shape!); flyer.flyTo(f.t, f.d, f.az, f.el, 1.4); kick(); return; }
    if (k === "ArrowLeft") flyer.key(-1, 0, 0);
    else if (k === "ArrowRight") flyer.key(1, 0, 0);
    else if (k === "ArrowUp") flyer.key(0, 1, 0);
    else if (k === "ArrowDown") flyer.key(0, -1, 0);
    else if (k === "=" || k === "+") flyer.key(0, 0, -1);
    else if (k === "-" || k === "_") flyer.key(0, 0, 1);
    else return;
    kick();
  }

  function click(x: number, y: number) {
    const chip = hud.hit(x, y);
    if (chip) { onChip(chip); return; }
    if (viewer.isOpen) { closePhoto(); return; }
    if (screenKind !== "none" || hud.over(x, y)) return;
    streamer.survey(flyer.camera, W, H, flyer.projScale, clock());
    const i = streamer.pick(x, y, 2);
    if (i >= 0) {
      const r = starRect(i);
      if (r && r.s >= 3) { openPhoto(i, r); return; }
    }
    // a double click on empty space dives toward it
    if (now() - lastClick.t < 320 && Math.hypot(x - lastClick.x, y - lastClick.y) < 8) flyer.smartZoom(x, y);
    lastClick = { t: now(), x, y };
  }

  function onChip(id: string) {
    if (id.startsWith("lens:")) { const l = id.slice(5) as Lens; if (l !== lens) reshape(l, true); return; }
    if (id === "allow") { void askAccess(); return; }
    if (id === "settings") { desktop.openURL(PHOTOS_SETTINGS_URL); return; }
    if (id === "demo") { void start(demoProvider()); return; }
    if (id === "replay") { viewer.replay(); kick(); }
    if (id.startsWith("year:")) {
      // fly to the year's ring, where its label is
      const d = labelData[Number(id.slice(5))];
      if (!d || !shape) return;
      const phi = Math.atan2(flyer.camera.position.x, flyer.camera.position.z) + 0.55;
      flyer.flyTo(new THREE.Vector3(Math.sin(phi) * d.r, 0, Math.cos(phi) * d.r), Math.max(28, Math.min(90, d.r * 0.7)), flyer.az, 0.62, 1.6);
      kick();
    }
  }

  function updateHover() {
    if (viewer.isOpen || screenKind !== "none" || hud.over(mouse.x, mouse.y) || flyer.isDragging) {
      setHover(-1);
      if (!flyer.isDragging) desktop.setCursor(hud.hit(mouse.x, mouse.y) ? "pointer" : "default");
      return;
    }
    const i = streamer.pick(mouse.x, mouse.y, 1);
    const ok = i >= 0 && streamer.seen.px[streamer.seen.idx.indexOf(i)] >= 7;
    setHover(ok ? i : -1);
  }
  function setHover(i: number) {
    if (i === hover) { if (i >= 0) tip.place(mouse.x + 14, mouse.y + 18, 0, 0); return; }
    hover = i;
    stars.uHover.value = i;
    desktop.setCursor(i >= 0 ? "pointer" : "default");
    if (i >= 0 && galaxy) {
      const f = galaxy.model.flags[i];
      tip.draw(fmtDate(galaxy.model.time[i]).length * 7.4 + (f & (PhotoFlag.live | PhotoFlag.favorite | PhotoFlag.video) ? 60 : 22), 26, { date: fmtDate(galaxy.model.time[i]), badge: f & PhotoFlag.favorite ? "★" : f & PhotoFlag.video ? "▶" : f & PhotoFlag.live ? T("live") : "" });
      tip.place(mouse.x + 14, mouse.y + 18, 0, 0);
      tip.show(true, 14);
    } else tip.show(false, 12);
  }

  // ---------------------------------------------------------------- the tour (Space, --scene tour)
  let tourFrom = flyer.state();
  const TOUR_KEYS = [
    { t: 0, az: 0.35, el: 0.95, d: 300, x: 0, z: 0 },
    { t: 2.2, az: 0.9, el: 0.78, d: 210, x: 10, z: 8 },
    { t: 4.4, az: 1.5, el: 0.55, d: 46, x: 52, z: 30 },
    { t: 6.4, az: 2.1, el: 0.42, d: 18, x: 70, z: 6 },
    { t: 8.2, az: 2.6, el: 0.6, d: 60, x: 30, z: -40 },
    { t: 10.2, az: 3.1, el: 0.9, d: 280, x: 0, z: 0 },
  ];
  function tourStep() {
    const t = ((now() - tourT0) / 1000) % (TOUR_KEYS[TOUR_KEYS.length - 1].t + (TOUR ? 100 : 0.0001));
    let k = 0;
    while (k < TOUR_KEYS.length - 2 && TOUR_KEYS[k + 1].t <= t) k++;
    const a = TOUR_KEYS[k], b = TOUR_KEYS[k + 1];
    const u = Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t)));
    const e = u * u * (3 - 2 * u);
    const lg = Math.exp(Math.log(a.d) + (Math.log(b.d) - Math.log(a.d)) * e);
    flyer.jump(new THREE.Vector3(a.x + (b.x - a.x) * e, 0, a.z + (b.z - a.z) * e), lg, a.az + (b.az - a.az) * e, a.el + (b.el - a.el) * e);
    if (TOUR && t > TOUR_KEYS[TOUR_KEYS.length - 1].t + 0.6) { log(`tour done: ${perfLine()}`); log(`slowest [js, survey, pump, l0, work, overlay, render, t]: ${JSON.stringify(slow)}`); log(`worst work steps: ${JSON.stringify(galaxy?.work.worst)}`);
      // long intervals (> 12 ms) per second of the run
      const per: number[] = [];
      for (let k = 1; k < frameTimes.length; k++) if (frameTimes[k] - frameTimes[k - 1] > 12) { const sec = Math.floor((frameTimes[k] - T0) / 1000); per[sec] = (per[sec] ?? 0) + 1; }
      log(`long intervals by second: ${JSON.stringify(Array.from(per, (v) => v ?? 0))}`); desktop.quit(); }
  }
  void tourFrom;

  // ---------------------------------------------------------------- scripted input (--scene demo-input)
  async function play() {
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const mark = (s: string) => log(`  ${((now() - T0) / 1000).toFixed(2)} s: ${s}`);
    const ev = (e: Input) => emit(e);
    const cx = W / 2, cy = H / 2;
    let shots = 0;
    const snap = async (name: string) => { if (!FLAGS.has("shots")) return; sys.shot(`/tmp/myriad-shots/input-${++shots}-${name}.png`); kick(); await wait(200); log(`  ${name}: ${JSON.stringify(flyer.state(), (k, v) => typeof v === "number" ? +v.toFixed(2) : v)}`); };
    log("input script: start");
    await snap("start");
    // a drag across, released moving (inertia)
    ev({ kind: "move", x: cx - 200, y: cy });
    ev({ kind: "down", x: cx - 200, y: cy, button: 0 });
    for (let k = 1; k <= 30; k++) { ev({ kind: "move", x: cx - 200 + k * 14, y: cy + Math.sin(k / 6) * 20 }); await wait(8); }
    ev({ kind: "up", x: cx + 220, y: cy, button: 0 });
    await wait(1500);
    await snap("after-drag");
    // trackpad: two fingers move the view, then macOS's momentum events
    ev({ kind: "wheel", dx: 0, dy: 0, lines: false, phase: "start" });
    for (let k = 0; k < 25; k++) { ev({ kind: "wheel", dx: -3, dy: 2, lines: false, phase: "move" }); await wait(8); }
    ev({ kind: "wheel", dx: 0, dy: 0, lines: false, phase: "end" });
    for (let k = 0; k < 40; k++) { ev({ kind: "wheel", dx: -3 * Math.exp(-k / 10), dy: 2 * Math.exp(-k / 10), lines: false, phase: "move" }); await wait(8); }
    await wait(600);
    await snap("after-pan");
    // pinch to dive toward a point on an arm, with a little inertia at the end
    const aim = new THREE.Vector3(55, 0, 25).project(flyer.camera);
    const ax = (aim.x * 0.5 + 0.5) * W, ay = (0.5 - aim.y * 0.5) * H;
    ev({ kind: "move", x: ax, y: ay });
    for (let k = 0; k < 45; k++) { ev({ kind: "pinch", delta: 0.035 }); await wait(8); }
    await wait(1600);
    await snap("after-pinch");
    // a mouse wheel, notch by notch, out a little
    for (let k = 0; k < 3; k++) { ev({ kind: "wheel", dx: 0, dy: -40, lines: true, phase: "" }); await wait(90); }
    await wait(1200);
    await snap("after-wheel");
    // open the biggest star under the view, look, step, close
    streamer.survey(flyer.camera, W, H, flyer.projScale, clock());
    let b = -1, bp = 0;
    const sn = streamer.seen;
    for (let j = 0; j < sn.n; j++) if (sn.px[j] > bp && sn.x[j] > 80 && sn.x[j] < W - 80 && sn.y[j] > 80 && sn.y[j] < H - 120) { bp = sn.px[j]; b = j; }
    if (b >= 0) {
      const x = sn.x[b], y = sn.y[b];
      ev({ kind: "move", x, y }); await wait(200);
      mark("click to open");
      ev({ kind: "down", x, y, button: 0 }); ev({ kind: "up", x, y, button: 0 });
      await wait(1600);
      await snap("opened");
      mark("next photo");
      ev({ kind: "key", key: "ArrowRight", text: "", mods: 0, repeat: false }); await wait(700);
      mark("escape");
      ev({ kind: "key", key: "Escape", text: "", mods: 0, repeat: false }); await wait(1000);
    }
    // lenses
    for (const k of ["2", "4", "1"]) { mark(`lens ${k}`); ev({ kind: "key", key: k, text: k, mods: 0, repeat: false }); await wait(2600); }
    log(`input script: done; ${perfLine()}`);
    const gaps: string[] = [];
    for (let k = 1; k < frameTimes.length; k++) { const d = frameTimes[k] - frameTimes[k - 1]; if (d > 40) gaps.push(`${d.toFixed(0)} ms at ${((frameTimes[k - 1] - T0) / 1000).toFixed(2)} s`); }
    log(`gaps between frames > 40 ms: ${gaps.join(", ")}`);
    log(`slowest [js, survey, pump, l0, work, overlay, render, t]: ${JSON.stringify(slow)}`);
    desktop.quit();
  }

  // ---------------------------------------------------------------- the frame
  function perfLine() {
    const f = Math.max(1, perf.frames);
    return `${perf.frames} frames, js ${(perf.js / f).toFixed(2)} ms/frame (survey ${(perf.survey / f).toFixed(2)}, render ${(perf.render / f).toFixed(2)}, work ${(perf.work / f).toFixed(2)}), max ${perf.max.toFixed(1)} ms; uploads ${streamer.stats.uploads}, l1 ${streamer.stats.l1}, l2 ${streamer.stats.l2}; survey loop max ${streamer.stats.loopMax} ms, want max ${streamer.stats.wantMax} ms`;
  }

  const frameTimes: number[] = [];
  let frameErrors = 0;
  let rafTs = 0;
  function frame(ts?: number) {
    rafTs = ts ?? 0;
    // a bug in one frame must not stop the next ones
    try { frameBody(); }
    catch (e) {
      if (frameErrors++ < 3) console.error(`[myriad] frame failed: ${(e as Error)?.stack ?? e}`);
      rafPending = false;
      kick();
    }
  }
  let lastWhy = "";
  function frameBody() {
    mark("frame");
    rafPending = false;
    const t = now();
    if ((TOUR || PLAY) && t - lastT > 150 && lastWhy) log(`gap ${(t - lastT).toFixed(0)} ms at ${((lastT - T0) / 1000).toFixed(2)} s after a frame that asked for another: ${lastWhy}`);
    if ((TOUR || PLAY) && frameTimes.length < 8000) frameTimes.push(t);
    const dt = Math.min(0.05, Math.max(0.001, (t - lastT) / 1000));
    lastT = t;
    const tc = clock();
    stars.uNow.value = tc;
    let busy = false;

    if (tourOn && introDone) { tourStep(); busy = true; }
    const camMoving = flyer.update(dt) || (tourOn && introDone);
    stars.uFocus.value = flyer.dist;
    busy ||= camMoving;
    const morphing = stars.morphing;
    busy ||= morphing;

    // pictures: measure the view every few frames while it moves, once more when it settles
    const ts = now();
    if (flyer.jumped) { flyer.jumped = false; settleSurvey = Math.max(settleSurvey, 1); }
    if (camMoving || morphing) { streamer.step(flyer.camera, W, H, flyer.projScale, tc); settleSurvey = 2; }
    else if (settleSurvey > 0 && --settleSurvey === 0) streamer.survey(flyer.camera, W, H, flyer.projScale, tc);
    perf.survey += now() - ts;
    const tsv = now() - ts;
    const tp = now();
    const uploading = streamer.pump(tc, camMoving ? 1.2 : 2.5);
    const tpump = now() - tp;
    const tl = now();
    const l0 = pumpL0(camMoving || morphing ? 1.2 : 2.5);
    const tl0 = now() - tl;
    if (uploading || l0) busy = true;
    if (streamer.busy) busy = true;

    const tw = now();
    if (galaxy?.work.pending) galaxy.work.run(galaxy.work.has("shape") ? 3 : camMoving || morphing ? 1 : 2.5);
    perf.work += now() - tw;
    const twork = now() - tw;
    const to = now();

    // overlay
    if (screenKind !== "none" && (now() - screenAt) < 1000) busy = true;
    drawScreen();
    if (updateShades(dt, screenKind === "none" && !viewer.isOpen && introDone)) busy = true;
    title.draw(110, 22, null);
    title.place(W / 2, 14, 0.5, 0.5);
    title.show(screenKind === "none" && !viewer.isOpen, viewer.isOpen ? 12 : 4);
    statusLines();
    status.place(18, H - 18, 0, 1);
    lensBar.place(W / 2, H - 18, 0.5, 1);
    lensBar.show(screenKind === "none" && !viewer.isOpen && !!galaxy?.n && introDone, 5);
    const quiet = (now() - lastInput) / 1000;
    hint.draw(560, 20, { text: viewer.isOpen ? T("hintPhoto") : T("hintFly") });
    hint.place(W - 18, H - 26, 1, 0.5);
    hint.show(screenKind === "none" && introDone && (viewer.isOpen ? viewer.open > 0.9 : quiet < 6 || frames < 400) && W > 900, 3);
    const ring = (t - clickAt) / 450;
    if (pointerOn && mouse.in) {
      pointer.draw(64, 64, { ring: ring >= 0 && ring < 1 ? Math.round(ring * 30) / 30 : -1 });
      pointer.place(mouse.x, mouse.y, 0.5, 0.5);
      pointer.show(true, 30);
    } else pointer.show(false, 8);
    if (pointerOn && ring >= 0 && ring < 1.05) busy = true;
    drawCaption();
    if (!primed && galaxy?.n && !ghost) { primed = true; for (const p of [title, status, lensBar, hint]) p.prime(renderer); }
    placeLabels();
    viewer.update(dt);
    if (viewer.moving) busy = true;
    streamer.hold = viewer.isOpen;
    if (!viewer.active && stars.uHidden.value >= 0) stars.uHidden.value = -1;
    const hudMoving = hud.update(dt);
    if (hudMoving) busy = true;
    rings.update(dt, flyer.dist);
    if (rings.fading) busy = true;

    const tov = now() - to;
    // frame rate: a Live Photo or a video alone needs 30 fps, everything else the display's
    setFps(viewer.playing && !camMoving && !morphing && !viewer.transitioning && !uploading && !l0 ? 30 : 120);
    // the first frame draws everything that can appear later, all but invisible, so no later frame
    // waits for a pipeline to compile or an overlay texture to upload
    const warm = frames === 0;
    if (warm) {
      for (const p of hud.panels) { p.sprite.visible = true; p.mat.opacity = 0.002; }
      for (const sh of shades) { sh.m.visible = true; sh.op.value = 0.002; }
      rings.lines.visible = true;
      viewer.scene.visible = true;
    }
    // draw
    const tr = now();
    renderer.autoClear = true;
    if (viewer.covering) renderer.clear();
    else renderer.render(world, flyer.camera);
    const tWorld = now() - tr;
    renderer.autoClear = false;
    if (viewer.scene.visible) renderer.render(viewer.scene, hud.camera);
    if (hud.visible) renderer.render(hud.scene, hud.camera);
    if (warm) { viewer.scene.visible = false; for (const sh of shades) sh.op.value = 0; }
    stopLoop(renderer);
    perf.render += now() - tr;
    const js = now() - t;
    perf.js += js; perf.frames++; perf.max = Math.max(perf.max, js);
    if (flog && flog.length < 20000) flog.push([t, js, tsv, tpump, tl0, twork, tov, now() - tr, streamer.stats.uploads, tWorld, hud.panels.filter((p) => p.sprite.visible).length, rafTs, now()]);
    if (js > 6) { slow.push([+js.toFixed(1), +tsv.toFixed(1), +tpump.toFixed(1), +tl0.toFixed(1), +twork.toFixed(1), +tov.toFixed(1), +(now() - tr).toFixed(1), +clock().toFixed(1)]); slow.sort((a, b) => b[0] - a[0]); if (slow.length > 12) slow.length = 12; }
    frames++;
    if (!firstFrameAt) { firstFrameAt = now(); log(`first frame ${(firstFrameAt - T0).toFixed(0)} ms after boot`); }
    if (wantFrames > 0) { wantFrames--; busy = true; }
    // (no pause after the first frame any more: the ~1 s wait for the second drawable came from a
    // locked screen; the host shows the window before its first present)
    if (busy) kick();
    else idle();
    if (TOUR || PLAY) lastWhy = busy ? Object.entries({ cam: camMoving, morph: morphing, up: uploading, l0, stream: streamer.busy, viewer: viewer.moving, hud: hudMoving, rings: rings.fading, want: wantFrames > 0, tour: tourOn }).filter(([, v]) => v).map(([k]) => k).join(",") : "";
    mark("frame done");
  }
  // the watchdog: in measurement scenes, report when the page's thread was blocked
  if (TOUR || PLAY) {
    let beat = now();
    setInterval(() => {
      const t = now(), late = t - beat - 20;
      if (late > 150) log(`blocked ~${late.toFixed(0)} ms at ${((beat - T0) / 1000).toFixed(2)} s; last: ${crumb.at} (${(t - crumb.t).toFixed(0)} ms before the beat)`);
      beat = t;
    }, 20);
  }

  const tmpV = new THREE.Vector3();
  function placeLabels() {
    if (!shape || screenKind !== "none" || viewer.isOpen || !introDone) { for (const p of yearLabels) p.show(false, 8); return; }
    const cam = flyer.camera.position;
    // years sit on a line from the centre toward the viewer's lower right
    const phi = Math.atan2(cam.x, cam.z) + 0.55;
    const shown: [number, number][] = [];
    const k0 = Math.min(1, Math.max(0, (flyer.dist - 30) / 30));
    // a label costs ~3 ms to draw (Canvas 2D text): one a frame
    let drawsLeft = 1;
    labelData.forEach((d, k) => {
      const p = yearLabels[k];
      if (!p) return;
      if (d.x !== undefined) tmpV.set(d.x, 0, d.z!);
      else tmpV.set(Math.sin(phi) * d.r, 0, Math.cos(phi) * d.r);
      const depth = -tmpV.clone().applyMatrix4(flyer.camera.matrixWorldInverse).z;
      tmpV.project(flyer.camera);
      const x = (tmpV.x * 0.5 + 0.5) * W, y = (0.5 - tmpV.y * 0.5) * H;
      const onScreen = depth > 0 && x > 30 && x < W - 30 && y > 40 && y < H - 84;
      const crowded = shown.some(([sx, sy]) => Math.abs(x - sx) < 58 && Math.abs(y - sy) < 30);
      p.place(x, y);
      let show = onScreen && !crowded && (d.big || k0 > 0);
      if (show && !labelDrawn[k]) {
        if (drawsLeft-- > 0) { p.draw(d.big ? 140 : 64, d.sub ? 30 : 18, { text: d.text, sub: d.sub, big: !!d.big, id: d.r > 0 ? `year:${k}` : "" }); labelDrawn[k] = true; }
        else { show = false; wantFrames = Math.max(wantFrames, 1); }
      }
      if (show) shown.push([x, y]);
      p.show(show, 8);
    });
  }

  // ---------------------------------------------------------------- resize
  addEventListener("resize", () => {
    W = innerWidth; H = innerHeight;
    dpr = Math.min(2, devicePixelRatio || 1);
    renderer.setPixelRatio(dpr);
    renderer.setSize(W, H, false);
    flyer.resize(W, H);
    hud.resize(W, H, dpr);
    viewer.resize(W, H);
    stars.uDpr.value = dpr;
    stars.uProjScale.value = flyer.projScale;
    drawLensBar();
    surveyIn = 0; settleSurvey = 1;
    kick();
  });
  stars.uDpr.value = dpr;
  stars.uProjScale.value = flyer.projScale;

  // ---------------------------------------------------------------- start: which library
  showScreen("splash");
  loadingNote = T("loading");
  kick();

  let realStarted = false;
  function startReal() {
    if (realStarted) return;
    realStarted = true;
    stopWatch?.();
    void start(photoProvider(photos));
  }
  async function askAccess() {
    const a = await photos.requestAccess();
    log(`access: ${a}`);
    if (a === "authorized" || a === "limited") startReal();
    else { showScreen("denied"); void showGhost(); }
  }
  // waiting (first run) or refused: when the permission changes (System Settings, the prompt
  // answered elsewhere), go straight to the library
  let stopWatch: (() => void) | null = null;
  function watch() {
    if (stopWatch || !photos?.available || DEMO || SCENE === "ask") return;
    stopWatch = photos.watchAccess((a) => {
      log(`access changed: ${a}`);
      if ((a === "authorized" || a === "limited") && (screenKind === "first" || screenKind === "denied" || ghost)) startReal();
      else if (a === "denied" || a === "restricted") { if (screenKind === "first") showScreen("denied"); }
    });
  }

  /** a faint sample galaxy (placeholders only) behind the first-run, denied and empty screens */
  let ghost = false;
  async function showGhost() {
    if (galaxy) return;
    ghost = true;
    const g = new Galaxy(demoProvider());
    galaxy = g;
    await g.attach();
    streamer.enabled = false;
    stars.uDim.value = 0.16;
    showStars(true);
    flyer.jump(new THREE.Vector3(0, 0, 0), 900, 0.1, 1.2);
    flyer.flyTo(new THREE.Vector3(0, 92, 0), 360, 0.5, 0.3, 3.2);
  }

  let started = false;
  async function start(p: Provider) {
    if (started && provider === p) return;
    started = true;
    galaxy?.stop();
    if (ghost) { ghost = false; galaxy = null; introDone = false; stars.uDim.value = 1; streamer.enabled = true; }
    provider = p;
    showScreen("splash");
    loadingNote = T("loading");
    const g = new Galaxy(p);
    galaxy = g;
    g.work.wake = idle;
    g.onCells = (img, cols, map) => queueCells(img, cols, map);
    g.paused = () => viewer.isOpen && viewer.loading !== "done" && viewer.loading !== "failed";
    g.readCells = async (cells) => {
      // wait until these cells are in the pool with their mips rebuilt
      let lo = Infinity, hi = -Infinity;
      for (const c of cells) { const r = Math.floor(c / 256); if (r < lo) lo = r; if (r > hi) hi = r; }
      // wait until these cells are copied and their mips rebuilt
      const ready = () => { for (const c of cells) if (!(cellAt[c] >= 0)) return false; return true; };
      while (!ready()) await new Promise((r) => setTimeout(r, 16));
      const y0 = lo * 4, h = (hi - lo + 1) * 4;
      const t = now();
      const r = await pool0.readMip(2, y0, h);
      log(`colours read back: ${cells.length} cells (${(r.data.length / 1048576).toFixed(1)} MiB) in ${(now() - t).toFixed(0)} ms`);
      return { rows: [y0, y0 + h] as [number, number], data: r.data, stride: r.stride };
    };
    const t0 = now();
    // 1. the cache: the whole galaxy before the library is read
    const saved = p.kind === "photos" ? cache.load() : null;
    let fromCache = false;
    if (saved && saved.n) {
      // the 16 px atlas: `atlasCols` parts of `atlasRows` rows of 256 cells each
      const parts: ArrayBuffer[] = [];
      for (let j = 0; j < saved.atlasCols && saved.atlasCols <= 16; j++) { const b = desktop.readCache(`atlas-${j}.jpg`); if (b) parts.push(b); else break; }
      if (parts.length === saved.atlasCols) {
        g.fromSaved(saved);
        fromCache = true;
        log(`cache: ${saved.n} stars (${(now() - t0).toFixed(0)} ms), atlas ${(parts.reduce((s, b) => s + b.byteLength, 0) / 1048576).toFixed(1)} MiB in ${parts.length} parts`);
        parts.forEach((bytes, j) => cache.decodeAtlas(bytes).then((img) => {
          const map: { k: number; cell: number }[] = [];
          const cell0 = j * saved.atlasRows * 256, cells = (img.width / 16) * (img.height / 16);
          for (let c = 0; c < cells; c++) map.push({ k: c, cell: cell0 + c });
          queueCells(img, img.width / 16, map, true);
          if (j === parts.length - 1) log(`cached atlas decoded ${(now() - t0).toFixed(0)} ms`);
        }, (e) => log(`cached atlas: ${e}`)));
        showStars();
      }
    }
    // 2. the library
    let changed = false;
    try { changed = await g.attach(); }
    catch (e) { log(`library failed: ${(e as Error).message}`); showScreen("denied"); galaxy = null; void showGhost(); return; }
    log(`library: ${g.lib!.count} assets → ${g.n} stars (${g.counts.photos} photos, ${g.counts.videos} videos) in ${(now() - t0).toFixed(0)} ms (native ${g.lib!.elapsed.toFixed(0)})`);
    if (!g.n) { showScreen("empty"); galaxy = null; void showGhost(); return; }
    streamer.reset(g.n, g.asset);
    if (NOSTREAM) streamer.enabled = false;
    if (!fromCache || changed) showStars();
    // 3. pictures and colours for stars the cache did not have
    let missing = g.missingCells();
    // many photos the cached atlas lacks: draw it all again (cells in order), else just the new ones
    if (missing.length > g.n * 0.1 && missing.length < g.n) { g.compactCells(); missing = g.missingCells(); showStars(); }
    if (missing.length) {
      loadingNote = T("colours");
      const all = missing.length === g.n;
      const t1 = now();
      // the whole library at 16 px first: sharper pictures wait until it is in
      if (all) streamer.enabled = false;
      const parts = await g.fetchCells(missing, all);
      if (!NOSTREAM) streamer.enabled = true;
      surveyIn = 0; settleSurvey = 1; kick();
      log(`16 px atlas: ${missing.length} cells in ${(now() - t1).toFixed(0)} ms`);
      if (all && parts) { pendingAtlas = parts; g.saved.atlasCols = parts.length; g.saved.atlasRows = parts.length > 1 ? (parts[1].cell0 - parts[0].cell0) / 256 : 256; }
      if (g.saved.armKind < 2) {
        g.armsFromColours(() => { if (lens === "galaxy" || lens === "favourites") reshape(lens, false, { dur: 2.4 }); kick(); });
      }
      saveSoon();
    }
    drawLensBar();
    // 4. Vision, in the background
    const before = g.progress.analysed;
    const newOnes: number[] = [];
    for (let k = 0; k < g.n; k++) if (g.saved.state[k] < 2) newOnes.push(k);
    let lastSave = now();
    // a first launch learns the arms twice: from a third of the feature prints (the rest follow
    // their neighbours in time), then from all of them
    let early = g.saved.armKind < 2 && newOnes.length > g.n * 0.5;
    await g.analyse((done) => {
      if (early && done >= 0.3) {
        early = false;
        g.armsFromFeatures(() => { if (lens === "galaxy" || lens === "favourites") reshape(lens, false, { dur: 2.6 }); kick(); }, true);
      }
      if (now() - lastSave > 20000) { lastSave = now(); saveSoon(); }
      // the people lens fills in as faces are found (not more than every few seconds)
      if (lens === "people" && now() - peopleAt > 4000 && !galaxy?.work.has("shape") && !stars.morphing) { peopleAt = now(); reshape("people", false, { dur: 1.2 }); }
      drawLensBar();
      if (!rafPending) kick();
    });
    if (newOnes.length) {
      log(`analysed ${g.progress.analysed - before} in ${((now() - t0) / 1000).toFixed(1)} s`);
      const relearn = g.saved.armKind < 2 || newOnes.length > g.n * 0.2;
      const after = () => { if (lens !== "places" && lens !== "colour") reshape(lens, false, { dur: 2.6 }); saveSoon(); kick(); };
      if (relearn) g.armsFromFeatures(after);
      else g.work.add("place new", g.placeNew(newOnes, after));
      kick();
    }
    // then aesthetics: better pictures grow a little (applied when it is done)
    const ta = now();
    const nAes = await g.aesthetics(() => { if (now() - lastSave > 30000) { lastSave = now(); saveSoon(); } });
    if (nAes) { log(`aesthetics for ${nAes} in ${((now() - ta) / 1000).toFixed(1)} s`); sizes(); stars.touch("M"); saveSoon(); kick(); }
    learned = true;
  }

  let learned = false;
  let pendingAtlas: { img: ImageBitmap; cell0: number }[] | null = null;
  let peopleAt = 0;
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  function saveSoon() {
    if (!galaxy || provider?.kind !== "photos") return;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(async function trySave() {
      mark("save");
      // only when nothing is drawing: the encode takes a moment
      if (rafPending || (now() - lastInput) < 1500 || galaxy!.work.names.includes("colours")) { saveTimer = setTimeout(trySave, 1500); return; }
      saveTimer = null;
      const t = now();
      // one atlas part per idle moment (each encode blocks for a moment), then the facts
      if (pendingAtlas?.length) {
        const j = galaxy!.saved.atlasCols - pendingAtlas.length;
        const part = pendingAtlas.shift()!;
        const bytes = await cache.encodeAtlas(part.img, 0.85);
        if (bytes) desktop.writeCache(`atlas-${j}.jpg`, bytes);
        part.img.close?.();
        log(`saved atlas part ${j} (${((bytes?.length ?? 0) / 1048576).toFixed(1)} MiB) in ${(now() - t).toFixed(0)} ms`);
        if (pendingAtlas.length) { saveTimer = setTimeout(trySave, 400); return; }
        pendingAtlas = null;
      }
      const ok = cache.save(galaxy!.saved);
      log(`saved the galaxy (${ok ? "ok" : "failed"}) in ${(now() - t).toFixed(0)} ms`);
    }, 2500);
  }
  onQuit(() => { if (galaxy?.dirty && provider?.kind === "photos" && !pendingAtlas) cache.save(galaxy.saved); });

  /** the stars appear: from a point at the core, unfolding outward */
  function showStars(quiet = false) {
    const g = galaxy!;
    stars.resize(g.n);
    stars.uN.value = Math.max(1, g.n);
    starOfCell = new Int32Array(MAX_STARS).fill(-1);
    for (let i = 0; i < g.n; i++) {
      starOfCell[g.saved.cell[i]] = i;
      stars.meta[i * 4] = g.saved.cell[i];
      stars.meta[i * 4 + 3] = cellAt[g.saved.cell[i]];
      stars.meta[i * 4 + 2] = L.sizeOf(g.model, i);
      stars.lod[i * 4] = -1; stars.lod[i * 4 + 1] = -1;
    }
    stars.touch("M"); stars.touch("L");
    const first = !introDone;
    if (first) { seedStars(); unfold(quiet); }
    else reshape(lens === "places" || lens === "colour" || lens === "people" ? lens : "galaxy", false, { dur: 1.6 });
    kick();
  }
  /** every star at a point in the core, seen from afar */
  function seedStars() {
    const n = galaxy!.n;
    const seed = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      const a = L.hash(i, 71) * Math.PI * 2, r = 2 + L.hash(i, 72) * 4;
      seed[i * 4] = Math.cos(a) * r; seed[i * 4 + 1] = (L.hash(i, 73) - 0.5) * 3; seed[i * 4 + 2] = Math.sin(a) * r; seed[i * 4 + 3] = 0;
    }
    stars.place(seed);
    flyer.jump(new THREE.Vector3(0, 0, 0), 620, 0.1, 1.25);
  }
  /** ...unfolding outward into the galaxy while the camera sweeps in */
  function unfold(quiet = false) {
    if (!tourOn && !quiet) flyer.flyTo(new THREE.Vector3(0, 0, -10), 335, 0.35, 0.95, 2.6);
    if (!quiet) {
      setTimeout(() => { introDone = true; tourT0 = now(); drawLensBar(); kick(); if (PLAY) setTimeout(() => void play(), 1200); }, TOUR ? 600 : 1800);
      showScreen("none");
    }
    shapeLens = "galaxy";
    reshape("galaxy", false, { intro: true });
  }

  // which library: the sample one, or yours
  if (DEMO) void start(demoProvider());
  else if (!photos?.available) void start(demoProvider());
  else {
    const a = photos.access();
    log(`photos access: ${a}`);
    if (a === "authorized" || a === "limited") startReal();
    else if (a === "notDetermined") { showScreen(SCENE === "denied" ? "denied" : "first"); void showGhost(); watch(); }
    else { showScreen("denied"); void showGhost(); watch(); }
  }
  if (SCENE === "first" || SCENE === "denied" || SCENE === "empty") { started = true; showScreen(SCENE); void showGhost(); }
  // --scene ask: the first-run screen and the system's question, once; logs the answer and quits
  if (SCENE === "ask") {
    showScreen("first");
    const a = await photos.requestAccess();
    log(`access answered: ${a}`);
    desktop.quit();
  }

  // ---------------------------------------------------------------- test hooks (tests/*.js)
  (globalThis as any).__myriad = {
    get frames() { return frames; },
    get galaxy() { return galaxy; },
    get lens() { return lens; },
    get ready() { return introDone && !!galaxy?.n && !stars.morphing; },
    get viewer() { return viewer; },
    get screen() { return screenKind; },
    stars, streamer, flyer, emit, perf, perfLine, kick, slow,
    reshape: (l: Lens) => reshape(l, true),
    open: (i: number) => { const r = starRect(i); openPhoto(i, r ?? { x: W / 2, y: H / 2, s: 40 }); },
    close: closePhoto,
    step: stepPhoto,
    tour: (on: boolean) => { tourOn = on; tourT0 = now(); kick(); },
    /** everything learned (feature prints, aesthetics) and nothing left to do */
    get settled() { return learned && !!galaxy && !galaxy.work.pending && !stars.morphing && !flyer.flying; },
    get size() { return { W, H }; },
    get dpr() { return dpr; },
    /** the renderer and scene (profiling tests) */
    get gl() { return { renderer, world, camera: flyer.camera, hud }; },
    /** start (true: a fresh log) or stop logging every frame's timings; returns the log */
    frameLog: (on: boolean) => { if (on) flog = []; const l = flog; if (!on) flog = null; return l; },
    /** star i on screen now (css px: centre and size), null when off screen */
    rect: (i: number) => starRect(i),
    /** the drawn pointer (recordings) */
    pointer: (on: boolean) => { pointerOn = on; kick(); },
    /** the launch again, with the galaxy as it is now (recordings): the splash with the stars in a
     *  point at the core (`unfold()` then lets them out) */
    relaunch: () => { introDone = false; tourOn = false; if (viewer.isOpen) closePhoto(); seedStars(); stars.group.visible = false; rings.hide(); loadingNote = ""; showScreen("splash"); kick(); },
    unfold: () => { stars.group.visible = true; unfold(); kick(); },
    biggest: () => { const s = streamer.seen; let b = -1, bp = 0; for (let j = 0; j < s.n; j++) if (s.px[j] > bp) { bp = s.px[j]; b = s.idx[j]; } return b; },
  };
}

/** faint year rings in the galaxy's plane */
class RingLines {
  readonly lines: THREE.LineSegments;
  private mat: THREE.LineBasicMaterial;
  private next: { rings: L.Ring[]; lens: string } | null = null;
  private opacity = 0;
  private goal = 0;
  private places = false;
  constructor() {
    this.mat = new THREE.LineBasicMaterial({ color: 0xffd9a0, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending });
    const empty = new THREE.BufferGeometry();
    empty.setAttribute("position", new THREE.Float32BufferAttribute([0, 0, 0, 0, 0, 0], 3));
    this.lines = new THREE.LineSegments(empty, this.mat);
    this.lines.frustumCulled = false;
  }
  set(rings: L.Ring[], lens: string) { this.next = { rings, lens }; this.goal = 0; }
  get fading() { return Math.abs(this.goal - this.opacity) > 0.002 || !!this.next; }
  /** gone at once (the next set() fades in from nothing) */
  hide() { this.opacity = this.goal = 0; this.next = null; this.mat.opacity = 0; this.lines.visible = false; }
  update(dt: number, dist: number) {
    if (this.next && this.opacity < 0.01) {
      const { rings, lens } = this.next;
      this.next = null;
      const pts: number[] = [];
      const show = lens === "galaxy" || lens === "seasons" || lens === "favourites" || lens === "places";
      if (lens === "places") {
        // a graticule every 15° (the map has no coastlines: your photos draw it)
        const K = 2;
        for (let lon = -180; lon <= 180; lon += 15) for (let lat = -75; lat < 75; lat += 5) pts.push(lon * K, -3, -lat * K, lon * K, -3, -(lat + 5) * K);
        for (let lat = -75; lat <= 75; lat += 15) for (let lon = -180; lon < 180; lon += 5) pts.push(lon * K, -3, -lat * K, (lon + 5) * K, -3, -lat * K);
      } else if (show) for (const r of rings.slice(0, -1)) {
        const N = 256;
        for (let k = 0; k < N; k++) {
          const a0 = (k / N) * Math.PI * 2, a1 = ((k + 1) / N) * Math.PI * 2;
          pts.push(Math.cos(a0) * r.r, 0, Math.sin(a0) * r.r, Math.cos(a1) * r.r, 0, Math.sin(a1) * r.r);
        }
      }
      this.lines.geometry.dispose();
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
      this.lines.geometry = geo;
      this.goal = show && pts.length ? 1 : 0;
      this.places = lens === "places";
    }
    this.opacity += (this.goal - this.opacity) * (1 - Math.exp(-dt * (this.goal ? 2 : 8)));
    if (Math.abs(this.goal - this.opacity) < 0.002) this.opacity = this.goal;
    // rings read from afar, fade as you dive in
    const far = this.places ? 1 : Math.min(1, Math.max(0, (dist - 30) / 120));
    this.mat.opacity = this.opacity * (this.places ? 0.05 : 0.075) * far;
    this.lines.visible = this.mat.opacity > 0.002;
  }
}

main().catch((e) => { console.error(e); if (desktop.info().test) sys.exit(1); });
void MAX_STARS;
