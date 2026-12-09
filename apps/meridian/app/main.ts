// Meridian · 经纬: your photos on the globe where you took them, the journey between them, and
// your trips replayed as flights.
import * as THREE from "three/webgpu";
import { canvas, desktop, Mod, onInput, photos, PHOTOS_SETTINGS_URL, standardKeys, sys, type Input } from "../../../packages/shell/index.ts";
import { Arcs, Comet, journeyAt, arcPoint } from "./arcs.ts";
import { drawMark } from "./brand.ts";
import { GlobeCamera } from "./camera.ts";
import { Cards } from "./cards.ts";
import { build, itemsOf, toDay, type Hierarchy } from "./cluster.ts";
import { buildModel, isFavorite, photoSource, type Model, type Source } from "./data.ts";
import { demoSource } from "./demo.ts";
import { Earth } from "./earth.ts";
import { Fan } from "./fan.ts";
import { Gazetteer } from "./gazetteer.ts";
import { angle, clamp, subsolar, toVec, type V3 } from "./geo.ts";
import { count, dateTime, t as tr, zh } from "./i18n.ts";
import { buildJourney, type Journey } from "./journey.ts";
import { Labels } from "./labels.ts";
import { TripsPanel } from "./panel.ts";
import { Places } from "./places.ts";
import { Thumbs } from "./thumbs.ts";
import { TimeMap, Timeline } from "./timeline.ts";
import { Replay, tripTitle, stopsOf } from "./trip.ts";
import { COLORS, Sprite2D, dprU, font, glass, rrect, scrim, textWidth, viewportU, warmFonts } from "./ui.ts";
import { Viewer } from "./viewer.ts";

const info = desktop.info();
const scene0 = info.scene ?? "";
const now = () => performance.now();
const T0 = now();
const log = (s: string) => console.log(`[meridian] ${s}`);
standardKeys();

type Screen = "boot" | "welcome" | "denied" | "unavailable" | "empty" | "loading" | "globe";
type Mode = "explore" | "place" | "trip";

async function main() {
  const renderer = new THREE.WebGPURenderer({ canvas, antialias: true });
  // straight into the window (materials encode sRGB themselves): no HDR target, no output pass
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;
  await renderer.init();
  if (scene0.includes("autoplay")) {
    // which GPU textures get made, and when (frame profiler)
    const be = (renderer as any).backend;
    const orig = be.createTexture.bind(be);
    be.createTexture = (t: any, o: any) => { (globalThis as any).__mark?.(`tex(${t?.image?.width ?? "?"}x${t?.image?.height ?? "?"}${t?.isRenderTargetTexture ? ",rt" : ""}${t?.isCanvasTexture ? ",canvas" : ""})`); return orig(t, o); };
  }
  renderer.setPixelRatio(devicePixelRatio);
  renderer.setSize(innerWidth, innerHeight, false);
  renderer.setClearColor(new THREE.Color().setRGB(5 / 255, 7 / 255, 13 / 255, THREE.LinearSRGBColorSpace), 1);
  renderer.autoClear = true;

  const scene = new THREE.Scene();
  // the HUD draws in the same pass (its quads place themselves in screen space, after the world)
  const hud = scene;
  const cam = new GlobeCamera();
  cam.center = toVec(22, 100);
  cam.dist = 3.6;
  cam.resize(innerWidth, innerHeight);

  const earth = new Earth();
  scene.add(earth.group);
  const gaz = Gazetteer.fromResources();
  const comet = new Comet();
  comet.set(null);
  scene.add(comet.mesh);

  // ---- HUD pieces that exist from the start
  const bottomScrim = scrim(80);
  bottomScrim.top.value = 0.78;
  hud.add(bottomScrim);
  const brand = new Sprite2D(360, 46, undefined, 110);
  hud.add(brand.mesh);
  const title = new Sprite2D(720, 64, undefined, 110);
  title.opacity.value = 0; title.target = 0; title.visible = false;
  hud.add(title.mesh);
  const hint = new Sprite2D(640, 26, undefined, 110);
  hint.opacity.value = 0; hint.target = 0; hint.visible = false;
  hud.add(hint.mesh);
  const card = new Sprite2D(540, 300, undefined, 120);
  card.opacity.value = 0; card.target = 0; card.visible = false;
  hud.add(card.mesh);
  const tip = new Sprite2D(300, 54, undefined, 70);
  tip.world.value = 1;
  tip.opacity.value = 0; tip.target = 0; tip.visible = false;
  scene.add(tip.mesh);
  let tipKey = "";
  const focusCap = new Sprite2D(520, 30, undefined, 110);
  focusCap.opacity.value = 0; focusCap.target = 0; focusCap.visible = false;
  hud.add(focusCap.mesh);
  let lastFocus = -1;
  const status = new Sprite2D(420, 28, undefined, 110);
  status.opacity.value = 0; status.target = 0; status.visible = false;
  hud.add(status.mesh);

  let screen: Screen = "boot";
  let mode: Mode = "explore";
  let W = innerWidth, H = innerHeight;

  // the library and everything built from it
  let model: Model | null = null;
  let hier: Hierarchy | null = null;
  let journey: Journey | null = null;
  let places: Places | null = null;
  let labels: Labels | null = null;
  let arcs: Arcs | null = null;
  let timeline: Timeline | null = null;
  let thumbs: Thumbs | null = null;
  let cards: Cards | null = null;
  let fan: Fan | null = null;
  let viewer: Viewer | null = null;
  let replay: Replay | null = null;
  const panel = new TripsPanel();
  hud.add(panel.group);

  // the journey: the time shown, playback, the arcs' progress
  let scrubT = Infinity;
  let jcur = 1e9;
  let playing = false;
  let playX = 0;
  let sunMix = 0;
  /** the sun of the moment shown: where it eases to, the time it was computed for, and how long
   *  that time has held still (a scrub that moves hours a frame keeps the light where it is) */
  const sunDir = new THREE.Vector3(0, 0, 1), sunGoal = new THREE.Vector3(0, 0, 1);
  const sunQ = new THREE.Quaternion(), sunStep = new THREE.Quaternion();
  let sunT = NaN, sunSeen = NaN, sunStill = 0;
  let placeName = "";
  let homeView: ReturnType<GlobeCamera["view"]> | null = null;
  let hintUntil = 0;
  let placesFade = 0;

  // ---------------------------------------------------------------------------- frame loop
  let raf = false, lastTs = 0, rested = true;
  // after the first frame, give the window a moment before drawing again: drawing straight on
  // can run the new window out of drawables, and a frame then waits a second for one
  let notBefore = 0;
  const wake = () => {
    if (raf) return;
    raf = true;
    const wait = notBefore - now();
    if (wait > 0) setTimeout(() => requestAnimationFrame(frame), wait);
    else requestAnimationFrame(frame);
  };
  let frames = 0;
  const v3 = new THREE.Vector3(), up3 = new THREE.Vector3(), left3 = new THREE.Vector3();

  // a small frame profiler for the autoplay scene: what happened in the slow frames
  const prof: { ts: number; js: number; tag: string }[] = [];
  let tag = "";
  const mark = (t: string) => { tag += (tag ? "," : "") + t; };
  let sec = 0;
  let lastSig = "";
  const lap = (name: string) => { const t = now(); if (t - sec > 0.8) mark(`${name}:${(t - sec).toFixed(1)}`); sec = t; };
  (globalThis as any).__mark = mark;
  if (scene0.includes("heartbeat")) {
    // heartbeat: is the main thread blocked, or are frames just not coming? (it disturbs pacing)
    let hb = now();
    setInterval(() => { const t = now(); if (t - hb > 120) log(`main thread blocked ${(t - hb).toFixed(0)} ms at ${(t - T0).toFixed(0)} ms`); hb = t; }, 5);
  }

  // work that must run inside a frame (extra renders), then the promise resolves
  let warming = false;
  /** autoplay: wind an open place by a step each frame (a trackpad would) */
  let autoScroll: { left: number; done: () => void } | null = null;
  let warmJobs: (() => void)[] = [];
  let warmDone: (() => void)[] = [];
  const warmFrame = (job: () => void) => new Promise<void>((res) => { warmJobs.push(job); warmDone.push(res); wake(); });

  function frame(ts: number) {
    raf = false;
    const js0 = now();
    let warmed: (() => void) | undefined;
    sec = js0;
    const dt = rested ? 1 / 120 : Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000));
    lastTs = ts; rested = false;
    frames++;
    let busy = false;

    // --- the modes
    if (mode === "trip" && replay) {
      replay.camHeading = cam.heading;
      busy = replay.step(dt, cam) || busy;
      if (!replay.active) endTrip();
    }
    if (playing) busy = stepPlayback(dt) || busy;
    lap("replay+play");
    busy = cam.step(dt) || busy;
    lap("cam");
    if (autoScroll && fan) { fan.scroll(-0.35); if (--autoScroll.left <= 0) { const d = autoScroll.done; autoScroll = null; d(); } busy = true; }
    if (fan) busy = fan.step(dt, cam) || busy;
    lap("fan");
    if (viewer) busy = viewer.step(dt) || busy;
    lap("modes");

    // --- the world
    earth.update(cam.camera, cam.dist);
    busy = earth.step(dt) || busy;
    const tripSun = mode === "trip" && replay?.active;
    // the journey playing runs about two months a second: the sun of the moment would flash
    // between day and night, so playback keeps the key light
    const journeySun = !playing && scrubT < (model?.last ?? 0);
    const wantSun = tripSun || journeySun ? 1 : 0;
    if (Math.abs(sunMix - wantSun) > 1e-3) { sunMix += (wantSun - sunMix) * (1 - Math.exp(-dt / 0.6)); busy = true; } else sunMix = wantSun;
    // a key light over the viewer's left shoulder, or the real sun of the moment shown
    v3.copy(cam.camera.position).normalize();
    up3.copy(cam.camera.up);
    left3.crossVectors(up3, v3).normalize();
    const key = v3.clone().multiplyScalar(0.5).addScaledVector(left3, 0.78).addScaledVector(up3, 0.38).normalize();
    if (sunMix > 0 || wantSun) {
      const t = tripSun && replay ? replay.stops[replay.i]?.start ?? Date.now() : clamp(scrubT, model?.first ?? 0, model?.last ?? Date.now());
      sunStill = Math.abs(t - sunSeen) < 3 * 3600e3 ? sunStill + dt : 0;
      sunSeen = t;
      if (t !== sunT && (sunT !== sunT || tripSun || sunStill > 0.12 || sunMix < 0.02)) {
        sunT = t;
        const [la, lo] = subsolar(t);
        const s = toVec(la, lo);
        sunGoal.set(s[0], s[1], s[2]);
      }
      // a new stop or a settled scrub: the light turns there (along the great circle)
      if (sunMix < 0.02) sunDir.copy(sunGoal);
      else if (sunDir.dot(sunGoal) < 0.99999) {
        sunQ.setFromUnitVectors(sunDir, sunGoal);
        sunStep.identity().slerp(sunQ, 1 - Math.exp(-dt / 0.45));
        sunDir.applyQuaternion(sunStep).normalize();
        busy = true;
      } else sunDir.copy(sunGoal);
      key.lerp(sunDir, sunMix).normalize();
    }
    earth.sun.value.copy(key);

    lap("world");
    if (places && hier) {
      places.viewport.value.set(W, H);
      if (!warming) places.setZoom(Places.levelFor(cam));
      places.pillars.value = 0.15 + 0.85 * clamp(cam.tilt / 0.6, 0, 1);
      const nowDay = scrubT === Infinity ? 1e9 : toDay(scrubT);
      places.now.value = nowDay;
      const wantFade = warming ? 0 : mode === "explore" ? 1 : mode === "trip" ? 0.5 : 0.25;
      if (Math.abs(placesFade - wantFade) > 1e-3) { placesFade += (wantFade - placesFade) * (1 - Math.exp(-dt / 0.35)); busy = true; } else placesFade = wantFade;
      places.fade.value = placesFade;
      places.dim.value = playing ? 0.6 : 0;
      if (labels) {
        const L = places.blend > 0.5 ? places.coarse + 1 : places.coarse;
        // the layout every third frame while moving (labels ease anyway), at once when resting
        // names rest during fly-to animations (they return as the flight settles), and are laid out
        // every third frame while you move the globe yourself
        if (mode === "explore" && !playing && !cam.flying) { if (frames % 3 === 0 || !busy) labels.update(cam, L, nowDay, scrubT !== Infinity); }
        else labels.fadeAll();
        busy = labels.step(dt) || busy;
      }
    }
    lap("places+labels");
    if (arcs) {
      const want = mode === "trip" && replay ? replay.cur : jcur;
      arcs.setCur(want);
      const af = mode === "place" ? 0.15 : 1;
      if (Math.abs(arcs.fade.value - af) > 1e-3) { arcs.fade.value += (af - arcs.fade.value) * (1 - Math.exp(-dt / 0.3)); busy = true; } else arcs.fade.value = af;
      if (mode === "trip" && replay?.trip) arcs.setFocus(journey!.visitOf[replay.trip.from] - 1, journey!.visitOf[replay.trip.to - 1] + 1);
      else arcs.setFocus(-1, -1);
    }
    if (mode === "trip" && replay) comet.set(replay.comet);
    else if (playing && journey) { const p: V3 = [0, 0, 0]; journeyAt(journey, scrubT, p); comet.set(jcur % 1 > 0.001 && jcur % 1 < 0.999 ? arcPoint(journey.visits[Math.floor(jcur)].pos, journey.visits[Math.floor(jcur) + 1].pos, jcur % 1) : p); }
    else comet.set(null);

    // cards: the open place or the trip
    if (cards && thumbs) {
      if (mode === "trip" && replay) {
        const lf = replay.liveFrame();
        cards.setLive(lf?.item ?? -1, lf?.frame ?? null);
        cards.set(replay.list, cam.camera);
      } else {
        cards.setLive(-1, null);
        cards.set(fan?.visible ? fan.list : [], cam.camera);
      }
      thumbs.pump();
      if (thumbs.pending) busy = true;
    }

    lap("cards");
    // --- HUD
    viewportU.value.set(W, H);
    dprU.value = devicePixelRatio || 1;
    if (timeline) {
      timeline.setTime(scrubT === Infinity ? model!.last : scrubT, scrubT === Infinity, playing);
      timeline.opacity = mode === "explore" ? 1 : 0;
      busy = timeline.step(dt) || busy;
    }
    hint.target = now() < hintUntil ? 1 : 0;
    if (mode === "place" && fan && model) {
      const fi = Math.round(fan.f);
      // (not in the frame the place opens: the caption fades in as the cards rise)
      if (fi !== lastFocus && fan.items.length && fan.k > 0.05) {
        lastFocus = fi;
        const k = fan.items[Math.max(0, Math.min(fan.items.length - 1, fi))];
        const est = model.est[k] === 1;
        focusCap.redraw((g, w, h) => {
          const text = `${dateTime(model!.time[k])}   ${fi + 1} / ${fan!.items.length.toLocaleString("en-US")}`;
          g.font = font(12.5, 600);
          const tw = g.measureText(text).width + (est ? textWidth(tr("estimatedShort"), font(11, 600)) + 26 : 0);
          glass(g, (w - tw) / 2 - 14, 1, tw + 28, h - 2, (h - 2) / 2, 0.55);
          g.textBaseline = "middle";
          g.fillStyle = COLORS.ivory;
          g.fillText(text, (w - tw) / 2, h / 2 + 0.5);
          if (est) { g.font = font(11, 600); g.fillStyle = COLORS.gold; g.fillText(tr("estimatedShort"), (w + tw) / 2 - textWidth(tr("estimatedShort"), font(11, 600)), h / 2 + 0.5); }
        });
      }
      focusCap.target = viewer?.open ? 0 : 1;
    } else { focusCap.target = 0; lastFocus = -1; }
    if (mode !== "explore" || press) { if (tip.target) { tip.target = 0; tipKey = ""; labels?.hide(null); } }
    for (const s of [brand, title, hint, card, status, focusCap, tip]) busy = s.step(dt, 0.18) || busy;
    busy = panel.step(dt) || busy;

    lap("hud");
    // loading: one hidden thing drawn per frame, after the frame's own logic
    if (warmJobs.length) { warmJobs.shift()!(); warmed = warmDone.shift(); }
    renderer.render(scene, cam.camera);
    (renderer as any)._animation?.stop();
    lap("render");
    if (titleNext) { const [a, b] = titleNext; titleNext = null; setTimeout(() => { if (mode !== "explore") drawTitle(a, b); }, 0); }
    if (scene0.includes("autoplay")) {
      const mi = (renderer as any).info.memory;
      const pr = (renderer as any).info.render;
      const sig = `${mi.geometries}/${mi.textures}`;
      if (sig !== lastSig) { mark(`res:${sig}`.replace(":", "=")); lastSig = sig; }
      void pr;
    }
    if (frames === 1) { log(`first frame ${(now() - T0).toFixed(0)} ms`); if (!info.headless && !scene0.includes("nowait")) notBefore = now() + 280; }
    if (scene0.includes("autoplay")) { prof.push({ ts, js: now() - js0, tag }); }
    if (warmed) { setTimeout(warmed, 0); busy = true; }
    tag = "";
    if (busy) wake();
    else {
      rested = true;
      if (scene0.includes("autoplay")) log(`rest at ${(now() - T0).toFixed(0)} ms (screen ${screen}, flying ${cam.flying})`);
      // collect while nothing moves, so collections land in idle time rather than mid-motion
      const f = frames;
      setTimeout(() => { if (rested && frames === f) (sys as { gc?(): void }).gc?.(); }, 400);
    }
  }

  // ---------------------------------------------------------------------------- layout
  function layout() {
    W = innerWidth; H = innerHeight;
    renderer.setSize(W, H, false);
    cam.resize(W, H);
    brand.at(18, 36);
    title.at((W - 720) / 2, 30);
    hint.at((W - 640) / 2, H - 112);
    card.at((W - 540) / 2, (H - 300) / 2 - 20);
    status.at((W - 420) / 2, H - 46);
    focusCap.at((W - 520) / 2, H - 64);
    if (timeline) timeline.layout(W, H);
    panel.layout(W, H);
    viewer?.layout();
    wake();
  }
  addEventListener("resize", layout);

  function drawBrand() {
    brand.redraw((g) => {
      drawMark(g, 17, 22, 13);
      g.font = font(15, 700);
      g.textBaseline = "middle";
      g.fillStyle = COLORS.ivory;
      g.fillText("Meridian", 38, 15);
      const w = g.measureText("Meridian").width;
      g.font = font(14, 500);
      g.fillStyle = COLORS.gold;
      g.fillText("经纬", 38 + w + 6, 15);
      if (model) {
        g.font = font(11.5, 500);
        g.fillStyle = COLORS.dim;
        const parts = [count(model.placed.length)];
        if (model.estimated) parts.push(`${model.estimated.toLocaleString("en-US")} ${tr("estimatedShort")}`);
        if (journey?.trips.length) parts.push(`${journey.trips.length} ${zh ? "次旅程" : journey.trips.length === 1 ? "trip" : "trips"}`);
        if (model.src.kind === "demo") parts.push(tr("demo"));
        g.fillText(parts.join("  ·  "), 38, 33);
      }
    });
  }

  /** The title (a place opened, a trip's stop) is drawn just after the next frame: its blurred
   *  shadow costs a few ms of Canvas 2D, which would land on the same vsync as the click and the
   *  first frame of the helix. */
  let titleNext: [string, string] | null = null;
  function showTitle(main: string, sub: string) { titleNext = [main, sub]; wake(); }
  function drawTitle(main: string, sub: string) {
    title.redraw((g, w) => {
      g.textBaseline = "middle";
      g.font = font(20, 700);
      g.shadowColor = "rgba(0,0,0,0.7)"; g.shadowBlur = 8;
      const tw = g.measureText(main).width;
      g.fillStyle = COLORS.ivory;
      g.fillText(main, (w - tw) / 2, 20);
      g.shadowBlur = 4;
      g.font = font(12.5, 500);
      g.fillStyle = COLORS.dim;
      const sw = g.measureText(sub).width;
      g.fillText(sub, (w - sw) / 2, 46);
    });
    title.target = 1;
    wake();
  }

  function showHint(text: string, ms = 4500) {
    hint.redraw((g, w, h) => {
      g.font = font(12, 500);
      const tw = g.measureText(text).width;
      glass(g, (w - tw) / 2 - 14, 1, tw + 28, h - 2, (h - 2) / 2, 0.5);
      g.fillStyle = COLORS.dim;
      g.textBaseline = "middle";
      g.fillText(text, (w - tw) / 2, h / 2 + 0.5);
    });
    hintUntil = now() + ms;
    // no frames while it just sits there: one wake-up to fade it out
    setTimeout(wake, ms + 20);
    wake();
  }

  /** the hovered place: its name, how many photos, which years */
  function showTip(hit: { level: number; index: number } | null) {
    if (!hit || !hier || !labels || !model) { if (tip.target) { tip.target = 0; tipKey = ""; labels?.hide(null); wake(); } return; }
    const key = `${hit.level}:${hit.index}`;
    const lv = hier.levels[hit.level], i = hit.index;
    tip.anchor.value.set(lv.pos[i * 3], lv.pos[i * 3 + 1], lv.pos[i * 3 + 2]);
    const r = Math.min(7 + Math.log2(lv.weight[i] + 1) * 4.2, 52) * 0.5;
    tip.pos.value.set(-150, -r - 62);
    tip.target = 1;
    if (key === tipKey) return;
    tipKey = key;
    const name = labels.nameOf(hit.level, i) ?? "";
    labels.hide(name);
    const y0 = new Date(lv.first[i] * 86400e3 + Date.UTC(2000, 0, 1)).getFullYear(), y1 = new Date(lv.last[i] * 86400e3 + Date.UTC(2000, 0, 1)).getFullYear();
    const est = lv.est[i] / lv.weight[i];
    const sub = `${count(lv.weight[i])}  ·  ${y0 === y1 ? y0 : `${y0}–${y1}`}${est > 0.5 ? `  ·  ${tr("estimatedShort")}` : ""}`;
    tip.redraw((g, w) => {
      g.font = font(14, 700);
      const nw = g.measureText(name).width;
      g.font = font(11.5, 500);
      const sw = g.measureText(sub).width;
      const bw = Math.min(w - 2, Math.max(nw, sw) + 26);
      glass(g, (w - bw) / 2, 1, bw, 50, 12, 0.72);
      g.textBaseline = "middle";
      g.font = font(14, 700);
      g.fillStyle = COLORS.ivory;
      g.fillText(name, (w - nw) / 2, 18);
      g.font = font(11.5, 500);
      g.fillStyle = COLORS.gold;
      g.fillText(sub, (w - sw) / 2, 36);
    });
  }

  function showStatus(text: string) {
    if (!text) { status.target = 0; return; }
    status.redraw((g, w, h) => {
      g.font = font(12.5, 500);
      const tw = g.measureText(text).width;
      g.fillStyle = COLORS.dim;
      g.textBaseline = "middle";
      g.fillText(text, (w - tw) / 2, h / 2);
    });
    status.target = 1;
    wake();
  }

  /** the centred card: welcome, denied, empty */
  let cardButton: [number, number, number, number] | null = null;
  function showCard(kind: "welcome" | "denied" | "unavailable" | "empty") {
    const head = kind === "welcome" ? "Meridian  经纬" : kind === "denied" ? tr("deniedTitle") : kind === "unavailable" ? tr("unavailableTitle") : tr("emptyTitle");
    const body = kind === "welcome" ? tr("welcomeBody") : kind === "denied" ? tr("deniedBody") : kind === "unavailable" ? tr("unavailableBody") : tr("emptyBody");
    cardButton = null;
    card.redraw((g, w, h) => {
      glass(g, 0.5, 0.5, w - 1, h - 1, 22, 0.72);
      drawMark(g, w / 2, 58, 30);
      g.textBaseline = "middle";
      g.font = font(kind === "welcome" ? 22 : 18, 700);
      g.fillStyle = COLORS.ivory;
      const tw = g.measureText(head).width;
      g.fillText(head, (w - tw) / 2, 116);
      if (kind === "welcome") {
        g.font = font(13, 500);
        g.fillStyle = COLORS.gold;
        const tl = tr("tagline");
        g.fillText(tl, (w - g.measureText(tl).width) / 2, 142);
      }
      g.font = font(13, 500);
      g.fillStyle = COLORS.dim;
      body.split("\n").forEach((line, i) => g.fillText(line, (w - g.measureText(line).width) / 2, (kind === "welcome" ? 176 : 156) + i * 21));
      if (kind === "welcome" || (kind === "denied" && photos?.available)) {
        g.font = font(14, 600);
        const label = kind === "welcome" ? tr("allow") : tr("openSettings");
        const bw = g.measureText(label).width + 44;
        const bx = (w - bw) / 2, by = h - 64;
        rrect(g, bx, by, bw, 38, 19);
        const grad = g.createLinearGradient(bx, by, bx, by + 38);
        grad.addColorStop(0, "#ffd08a"); grad.addColorStop(1, "#f2ad57");
        g.fillStyle = grad; g.fill();
        g.fillStyle = "#1a1308";
        g.fillText(label, bx + 22, by + 19.5);
        cardButton = [bx, by, bw, 38];
      }
    });
    card.target = 1;
    wake();
  }
  function hideCard() { card.target = 0; cardButton = null; wake(); }

  // ---------------------------------------------------------------------------- the library
  async function open(src: Source) {
    const t = now();
    model = buildModel(src);
    const t1 = now();
    hier = build(model, (k) => isFavorite(model!, k));
    const t2 = now();
    journey = buildJourney(model);
    const t3 = now();
    log(`${src.kind}: ${model.lib.length} photos, ${model.located} located + ${model.estimated} estimated; model ${(t1 - t).toFixed(0)} ms, clusters ${(t2 - t1).toFixed(0)} ms, journey ${(t3 - t2).toFixed(0)} ms: ${journey.visits.length} stays, ${journey.trips.length} trips, ${journey.homes.length} homes`);
    showStatus("");
    if (!model.placed.length) { screen = "empty"; showCard("empty"); drawBrand(); return; }
    screen = "globe";
    places = new Places(hier);
    scene.add(places.group);
    labels = new Labels(hier, gaz);
    scene.add(labels.group);
    arcs = new Arcs(journey);
    scene.add(arcs.group);
    const placedTimes = Float64Array.from(model.placed, (k) => model!.time[k]);
    timeline = new Timeline(new TimeMap(model.first, model.last, placedTimes), placedTimes);
    timeline.tripCount = journey.trips.length;
    hud.add(timeline.group);
    thumbs = new Thumbs(renderer, model);
    thumbs.onLoad = wake;
    cards = new Cards(thumbs);
    scene.add(cards.group);
    fan = new Fan(model);
    viewer = new Viewer(model, thumbs, () => W, () => H);
    viewer.wake = wake;
    hud.add(viewer.group);
    replay = new Replay(model, journey, gaz);
    replay.onStop = (s, i) => {
      const day = Math.floor((s.start - replay!.trip!.start) / 86400e3) + 1;
      showTitle(replay!.title, `${zh ? `第 ${day} 天` : `Day ${day}`}${s.name ? "  ·  " + s.name : ""}  ·  ${dateTime(s.start)}  ·  ${i + 1}/${replay!.stops.length}`);
    };
    panel.setRows(journey.trips.map((tp, index) => ({ title: tripTitle(model!, journey!, tp, gaz), start: tp.start, end: tp.end, days: tp.days, photos: tp.count, km: tp.km, index })).reverse());
    drawBrand();
    layout();
    // the full Earth first; then compile every material and upload every level inside one frame
    // (a render outside a frame would take a drawable the window never gets back)
    await earthReady;
    const t4 = now();
    warming = true;
    await warmFrame(() => {
      cards!.warm(true);
      comet.mesh.visible = true; comet.alpha.value = 0;
      viewer!.group.visible = true;
      panel.s.visible = true;
    });
    await warmFrame(() => {
      viewer!.group.visible = false;
      earth.warmCoast(true);
      // the HUD textures that first appear later
      for (const sp of [title, focusCap, tip, hint]) renderer.initTexture(sp.tex);
      // the label textures, uploaded now rather than one by one while zooming
      for (const t of labels!.textures) renderer.initTexture(t);
    });
    await warmFrame(() => earth.warmCoast(false));
    for (let L = 0; L < hier.levels.length - 1; L++) await warmFrame(() => places!.warmLevel(L));
    warming = false;
    log(`warm-up ${(now() - t4).toFixed(0)} ms`);
    // arrive over home
    const home = journey.homes[0] ?? journey.visits[journey.visits.length - 1]?.pos;
    if (home) cam.flyTo({ center: [...home] as V3, dist: 2.6, heading: 0 }, undefined, 1, 2.2);
    showHint(tr("hintGlobe"), 5000);
    wake();
  }

  async function start() {
    if (scene0.startsWith("demo")) { await open(demoSource(scene0.includes("big") ? 4 : 1)); return; }
    if (scene0 === "denied") { screen = "denied"; showCard("denied"); return; }
    if (scene0 === "welcome") { screen = "welcome"; showCard("welcome"); return; }
    if (scene0 === "empty") { await open(emptySource()); return; }
    const access = photos?.available ? photos.access() : "unavailable";
    log(`photos access: ${access}`);
    if (access === "authorized" || access === "limited") await loadLibrary();
    else if (access === "notDetermined") { screen = "welcome"; showCard("welcome"); watchAccess(); }
    else if (access === "unavailable") { screen = "unavailable"; showCard("unavailable"); }
    else { screen = "denied"; showCard("denied"); watchAccess(); }
  }

  /** waiting or denied: pick the permission up when it changes (System Settings, the prompt) */
  let unwatch: (() => void) | null = null;
  function watchAccess() {
    if (unwatch || !photos?.available || !photos.watchAccess) return;
    unwatch = photos.watchAccess((a) => {
      log(`photos access: ${a}`);
      if ((a === "authorized" || a === "limited") && (screen === "welcome" || screen === "denied")) { unwatch?.(); unwatch = null; loadLibrary(); }
      else if ((a === "denied" || a === "restricted") && screen === "welcome") { screen = "denied"; showCard("denied"); }
    });
  }

  async function loadLibrary() {
    unwatch?.(); unwatch = null;
    screen = "loading";
    hideCard();
    showStatus(tr("loading"));
    const lib = await photos.library();
    log(`library: ${lib.count} assets, native ${lib.elapsed.toFixed(0)} ms`);
    await open(photoSource(lib));
  }

  async function ask() {
    hideCard();
    const a = await photos.requestAccess();
    log(`photos access: ${a}`);
    if (a === "authorized" || a === "limited") await loadLibrary();
    else { screen = "denied"; showCard("denied"); watchAccess(); }
  }

  // ---------------------------------------------------------------------------- journey playback
  function setScrub(t: number) {
    if (!model || !journey) return;
    if (t >= model.last - 1) { scrubT = Infinity; jcur = 1e9; return; }
    scrubT = Math.max(model.first, t);
    jcur = journeyAt(journey, scrubT).cur;
  }

  function play(on: boolean) {
    if (!model || !journey || !timeline) return;
    if (on === playing) return;
    playing = on;
    timeline.setPlaying(on);
    if (on) {
      if (scrubT === Infinity) { scrubT = model.first; jcur = 0; }
      playX = timeline.map.x(scrubT);
      panel.show(false);
    } else cam.unfollow();
    wake();
  }

  /** scrubbing: the globe turns to the place of the moment (keeping the zoom) */
  function followScrub() {
    if (!journey || scrubT === Infinity) { cam.unfollow(); return; }
    const p: V3 = [0, 0, 0];
    journeyAt(journey, scrubT, p);
    cam.followTo(p, Math.max(cam.dist, 0.3), 0.3);
  }

  function flightSeconds(km: number) { return clamp(0.5 + Math.log2(1 + km / 150) * 0.45, 0.6, 3.0); }

  function stepPlayback(dt: number) {
    if (!model || !journey || !timeline) return false;
    const target = journeyAt(journey, scrubT).cur;
    // catch the arcs up with the time, one flight at a time (the time waits): a move of a few
    // hundred km or more is flown, a hop nearby is taken at once
    if (jcur < Math.floor(target)) {
      const k = Math.floor(jcur);
      const mv = journey.moves[k];
      const rate = mv && mv.km > 300 ? 1 / flightSeconds(mv.km) : 40;
      jcur = Math.min(Math.floor(target), jcur + rate * dt);
    } else {
      // advance the time: the whole timeline in about 70 s, flights aside (a stay reached is
      // flown to from the next frame on)
      playX += dt / 70;
      if (playX >= 1) { play(false); setScrub(Infinity); return true; }
      scrubT = timeline.map.t(playX);
    }
    // the camera follows the head
    const k = Math.floor(jcur), f = jcur - k;
    const vs = journey.visits;
    const a = vs[Math.min(k, vs.length - 1)], b = vs[Math.min(k + 1, vs.length - 1)];
    const p: V3 = [0, 0, 0];
    if (f > 0 && b !== a) arcPoint(a.pos, b.pos, f, p); else p.splice(0, 3, ...a.pos);
    const ground: V3 = [p[0], p[1], p[2]];
    const l = Math.hypot(...ground); ground[0] /= l; ground[1] /= l; ground[2] /= l;
    const hop = f > 0 && b !== a ? angle(a.pos, b.pos) : 0;
    cam.followTo(ground, clamp(0.35 + hop * 1.3, 0.35, 3.2), 0.45);
    return true;
  }

  // ---------------------------------------------------------------------------- places, viewer, trips
  function openPlace(level: number, index: number) {
    if (!model || !hier || !fan || !labels) return;
    const items = itemsOf(hier, model, level, index);
    if (!items.length) return;
    const lv = hier.levels[level];
    const pos: V3 = [lv.pos[index * 3], lv.pos[index * 3 + 1], lv.pos[index * 3 + 2]];
    placeName = labels.nameOf(level, index) ?? "";
    homeView = cam.view();
    play(false);
    panel.show(false);
    mode = "place";
    fan.show(items, pos, cam);
    cam.flyTo(fan.view(cam), undefined, 1, 1.4);
    const y0 = new Date(model.time[items[0]]).getFullYear(), y1 = new Date(model.time[items[items.length - 1]]).getFullYear();
    showTitle(placeName || "—", `${count(items.length)}  ·  ${y0 === y1 ? y0 : `${y0}–${y1}`}`);
    // spread the HUD's drawing over a few frames
    setTimeout(() => { if (mode === "place") showHint(tr("hintPlace")); }, 150);
    wake();
  }
  function closePlace() {
    if (!fan) return;
    fan.close();
    mode = "explore";
    title.target = 0;
    if (homeView) cam.flyTo({ ...homeView, center: homeView.center }, undefined, 1, 1.1);
    wake();
  }
  function openViewer(pos: number, rect: [number, number, number, number] | null) {
    if (!viewer || !fan) return;
    viewer.show(fan.items, pos, rect, placeName);
    wake();
  }
  function startTrip(i: number) {
    if (!journey || !replay || !model) return;
    const t = journey.trips[i];
    if (!t) return;
    play(false);
    panel.show(false);
    if (fan?.open) fan.close();
    homeView = cam.view();
    mode = "trip";
    replay.start(t, cam);
    setScrub(Infinity);
    setTimeout(() => { if (mode === "trip") showHint(tr("hintTrip")); }, 150);
    wake();
  }
  function endTrip() {
    if (!replay) return;
    replay.stop();
    mode = "explore";
    title.target = 0;
    comet.set(null);
    if (homeView) cam.flyTo({ ...homeView, tiltBias: 0, lift: 0 }, undefined, 1, 1.6);
    wake();
  }

  // ---------------------------------------------------------------------------- input
  let mx = 0, my = 0, mods = 0;
  let press: { x: number; y: number; t: number; kind: "globe" | "scrub" | "fan" | "ui" } | null = null;
  let lx = 0, ly = 0, moved = 0;

  function back() {
    if (viewer?.open) { viewer.close(); wake(); return; }
    if (panel.open) { panel.show(false); wake(); return; }
    if (mode === "trip") { endTrip(); return; }
    if (mode === "place") { closePlace(); return; }
    if (playing) { play(false); return; }
    if (scrubT !== Infinity) { setScrub(Infinity); wake(); }
  }

  function click(x: number, y: number) {
    if (screen === "welcome" || screen === "denied") {
      if (cardButton && x >= card.pos.value.x + cardButton[0] && x <= card.pos.value.x + cardButton[0] + cardButton[2] && y >= card.pos.value.y + cardButton[1] && y <= card.pos.value.y + cardButton[1] + cardButton[3]) {
        if (screen === "welcome") ask(); else desktop.openURL(PHOTOS_SETTINGS_URL);
      }
      return;
    }
    if (screen !== "globe") return;
    if (viewer?.open) { if (!viewer.contains(x, y)) viewer.close(); wake(); return; }
    if (panel.open) {
      const r = panel.rowAt(x, y);
      if (r >= 0) { startTrip(panel.rows[r].index); return; }
      if (!panel.contains(x, y) && !timeline?.overTrips(x, y)) { panel.show(false); wake(); return; }
    }
    if (mode === "explore" && timeline) {
      if (timeline.overPlay(x, y)) { play(!playing); return; }
      if (timeline.overTrips(x, y)) { panel.layout(W, H); panel.show(!panel.open); wake(); return; }
    }
    if (mode === "place" && fan) {
      const hit = fan.pick(cam, x, y);
      if (hit) openViewer(hit.index, hit.rect);
      else closePlace();
      return;
    }
    if (mode === "trip") { if (replay) replay.paused = !replay.paused; wake(); return; }
    if (mode === "explore" && places) {
      const hit = places.pick(cam, x, y, scrubT === Infinity ? 1e9 : toDay(scrubT));
      if (hit) openPlace(hit.level, hit.index);
    }
  }

  function onKey(e: Extract<Input, { kind: "key" }>) {
    const k = e.key;
    if (k === "Escape") { back(); return; }
    if (screen !== "globe") return;
    if (viewer?.open) {
      if (k === "ArrowRight") viewer.next(1);
      else if (k === "ArrowLeft") viewer.next(-1);
      else if (k === " ") viewer.close();
      wake();
      return;
    }
    if (mode === "trip" && replay) {
      if (k === " ") replay.paused = !replay.paused;
      else if (k === "ArrowRight") replay.skip(1, cam);
      else if (k === "ArrowLeft") replay.skip(-1, cam);
      wake();
      return;
    }
    if (mode === "place" && fan) {
      if (k === "ArrowRight" || k === "ArrowUp") fan.scroll(1);
      else if (k === "ArrowLeft" || k === "ArrowDown") fan.scroll(-1);
      else if (k === "Enter" || k === " ") openViewer(Math.round(fan.f), null);
      wake();
      return;
    }
    if (k === " ") play(!playing);
    else if (k.toLowerCase() === "t" && !e.mods) { panel.layout(W, H); panel.show(!panel.open); wake(); }
    else if (k === "=" || k === "+") { cam.zoomImpulse(-5, W / 2, H / 2); wake(); }
    else if (k === "-") { cam.zoomImpulse(5, W / 2, H / 2); wake(); }
    else if (k === "ArrowLeft") { cam.pan(80, 0); wake(); }
    else if (k === "ArrowRight") { cam.pan(-80, 0); wake(); }
    else if (k === "ArrowUp") { cam.pan(0, 80); wake(); }
    else if (k === "ArrowDown") { cam.pan(0, -80); wake(); }
    else if (k.toLowerCase() === "h" && journey?.homes[0]) { cam.flyTo({ center: [...journey.homes[0]] as V3, dist: 0.6 }); wake(); }
  }

  onInput((e) => {
    if (scene0.includes("autoplay") && (e.kind === "visibility" || e.kind === "focus")) log(`${e.kind} ${e.on} at ${(now() - T0).toFixed(0)} ms`);
    switch (e.kind) {
      case "move": {
        mx = e.x; my = e.y;
        if (press) {
          const dx = e.x - lx, dy = e.y - ly;
          moved += Math.abs(dx) + Math.abs(dy);
          if (press.kind === "globe" && moved > 3) { cam.drag(e.x, e.y, dx, dy, now()); wake(); }
          else if (press.kind === "scrub" && timeline) { setScrub(timeline.timeAt(e.x)); if (playing) play(false); followScrub(); wake(); }
          else if (press.kind === "fan" && moved > 3) { cam.rotateHeading(-dx * 0.006); wake(); }
          lx = e.x; ly = e.y;
          break;
        }
        // hover
        let cursor: "default" | "pointer" = "default";
        if ((screen === "welcome" || screen === "denied") && cardButton) {
          const p = card.pos.value;
          if (e.x >= p.x + cardButton[0] && e.x <= p.x + cardButton[0] + cardButton[2] && e.y >= p.y + cardButton[1] && e.y <= p.y + cardButton[1] + cardButton[3]) cursor = "pointer";
        }
        if (screen === "globe" && !viewer?.open) {
          if (timeline && mode === "explore" && timeline.hover(e.x, e.y)) wake();
          if (timeline && mode === "explore" && (timeline.overPlay(e.x, e.y) || timeline.overTrips(e.x, e.y) || timeline.overBar(e.x, e.y))) cursor = "pointer";
          if (panel.open) { if (panel.setHover(panel.rowAt(e.x, e.y))) wake(); if (panel.rowAt(e.x, e.y) >= 0) cursor = "pointer"; }
          if (mode === "explore" && places && cursor === "default" && !panel.contains(e.x, e.y)) {
            const hit = places.pick(cam, e.x, e.y, scrubT === Infinity ? 1e9 : toDay(scrubT));
            const lv = hit ? hier!.levels[hit.level] : null;
            places.setHover(hit && lv ? lv.pos.subarray(hit.index * 3, hit.index * 3 + 3) : null);
            if (hit) cursor = "pointer";
            showTip(hit);
            wake();
          }
          if (mode === "place" && fan) {
            const hit = fan.pick(cam, e.x, e.y);
            const h = hit ? hit.index : -1;
            if (h !== fan.hover) { fan.hover = h; wake(); }
            if (hit) cursor = "pointer";
          }
        }
        desktop.setCursor(cursor);
        break;
      }
      case "down": {
        if (e.button !== 0) break;
        lx = e.x; ly = e.y; moved = 0;
        let kind: "globe" | "scrub" | "fan" | "ui" = "ui";
        if (screen === "globe" && !viewer?.open && !panel.contains(e.x, e.y)) {
          if (mode === "explore" && timeline && timeline.overBar(e.x, e.y) && !timeline.overPlay(e.x, e.y) && !timeline.overTrips(e.x, e.y)) {
            kind = "scrub";
            setScrub(timeline.timeAt(e.x));
            play(false);
            followScrub();
          } else if (mode === "explore") { kind = "globe"; cam.beginDrag(e.x, e.y); }
          else if (mode === "place") kind = "fan";
        }
        press = { x: e.x, y: e.y, t: now(), kind };
        if (kind === "globe") desktop.setCursor("grabbing");
        wake();
        break;
      }
      case "up": {
        if (!press || e.button !== 0) break;
        const p = press;
        press = null;
        if (p.kind === "globe") cam.endDrag(now());
        if (moved < 5 && now() - p.t < 600 && p.kind !== "scrub") click(e.x, e.y);
        desktop.setCursor("default");
        wake();
        break;
      }
      case "wheel": {
        if (screen !== "globe") break;
        if (viewer?.open) {
          if (!e.lines && Math.abs(e.dx) > Math.abs(e.dy) * 1.5 && Math.abs(e.dx) > 12 && e.phase === "start") viewer.next(e.dx < 0 ? 1 : -1);
          break;
        }
        if (panel.contains(mx, my)) { panel.wheel(-e.dy); wake(); break; }
        if (mode === "place" && fan) {
          const d = e.lines ? -e.dy / 40 : -(e.dy + e.dx) * 0.035;
          fan.scroll(d * (1 + Math.min(4, Math.abs(d) * 0.4)));
          if (e.phase === "end") fan.snap();
          wake();
          break;
        }
        if (mode === "trip") break;
        if (timeline && mode === "explore" && timeline.overBar(mx, my)) {
          const d = e.lines ? e.dy : (Math.abs(e.dx) > Math.abs(e.dy) ? -e.dx : e.dy);
          const x = (scrubT === Infinity ? 1 : timeline.map.x(scrubT)) + d / (timeline.x1 - timeline.x0);
          setScrub(timeline.map.t(Math.min(1, x)));
          if (x >= 1) setScrub(Infinity);
          play(false);
          followScrub();
          wake();
          break;
        }
        if (playing) play(false);
        if (e.lines || mods & (Mod.cmd | Mod.ctrl)) cam.zoomImpulse(e.dy * (e.lines ? 0.07 : 0.014), mx, my);
        else cam.pan(e.dx, e.dy);
        wake();
        break;
      }
      case "pinch":
        if (screen !== "globe" || viewer?.open || mode === "trip") break;
        if (playing) play(false);
        if (mode === "place" && fan) { fan.scroll(e.delta * 20); wake(); break; }
        cam.zoom(Math.exp(-e.delta * 1.6), mx, my);
        wake();
        break;
      case "twist":
        if (screen === "globe" && mode !== "trip") { cam.rotateHeading((-e.delta * Math.PI) / 180); wake(); }
        break;
      case "smartzoom":
        if (screen === "globe" && mode === "explore") { const p = cam.pick(mx, my); if (p) cam.flyTo({ center: p, dist: cam.dist * 0.35 }); wake(); }
        break;
      case "key": onKey(e); break;
      case "mods": mods = e.mods; break;
      case "focus":
        // came back from System Settings: look again
        if (e.on && screen === "denied" && photos?.available) {
          const a = photos.access();
          if (a === "authorized" || a === "limited") loadLibrary();
        }
        break;
    }
  });

  // ---------------------------------------------------------------------------- go
  warmFonts();
  drawBrand();
  layout();
  const earthReady = earth.load(wake).then(() => log(`earth ${(now() - T0).toFixed(0)} ms`));
  wake();

  const g = globalThis as any;
  g.__meridian = {
    cam, wake, earth, gaz, toDay,
    get model() { return model; }, get hier() { return hier; }, get journey() { return journey; }, get places() { return places; },
    get mode() { return mode; }, get frames() { return frames; }, get fan() { return fan; }, get viewer() { return viewer; }, get replay() { return replay; }, get thumbs() { return thumbs; },
    get timeline() { return timeline; },
    /** for scripts: a place's photos (model indices, time order), a trip's stops */
    itemsOf: (L: number, c: number) => itemsOf(hier!, model!, L, c),
    stopsOf: (i: number) => stopsOf(model!, journey!, journey!.trips[i], gaz),
    openPlace, closePlace, openViewer, startTrip, endTrip, setScrub, play, back, panel, showCard,
    /** open the biggest place near a lat/lon at the current zoom */
    openNear(lat: number, lon: number) {
      if (!places || !hier) return;
      const p = toVec(lat, lon);
      const L = places.blend > 0.5 ? places.coarse + 1 : places.coarse;
      const lv = hier.levels[L];
      let best = -1, bd = Infinity;
      for (let i = 0; i < lv.n; i++) { const d = angle(p, lv.pos.subarray(i * 3, i * 3 + 3)); if (d < bd) { bd = d; best = i; } }
      if (best >= 0) openPlace(L, best);
    },
    ready: false,
  };
  await start();
  g.__meridian.ready = true;
  if (scene0.includes("autoplay")) autoplay();

  // ---------------------------------------------------------------------------- autoplay (pacing)
  function dumpProf() {
    const iv: { d: number; js: number; tag: string; at: number }[] = [];
    for (let i = 1; i < prof.length; i++) iv.push({ d: prof[i].ts - prof[i - 1].ts, js: prof[i].js, tag: prof[i].tag || prof[i - 1].tag, at: prof[i].ts - prof[0].ts });
    const slow = iv.filter((x) => x.d > 10.4).sort((a, b) => b.d - a.d);
    const js = iv.map((x) => x.js).sort((a, b) => a - b);
    for (let i = 1; i < prof.length; i++) if (prof[i].ts - prof[i - 1].ts > 200) log(`  gap at ${(prof[i - 1].ts - T0).toFixed(0)}..${(prof[i].ts - T0).toFixed(0)} ms since launch, ${(prof[i].ts - prof[i - 1].ts).toFixed(0)} ms after frame ${i - 1} (${(prof[i - 1].ts - prof[0].ts).toFixed(0)} ms): before [${prof.slice(Math.max(0, i - 3), i).map((p) => p.tag + "/" + p.js.toFixed(1)).join(" | ")}] after [${prof[i].tag}]`);
    const ds = iv.map((x) => x.d).sort((a, b) => a - b);
    log(`prof: ${iv.length} intervals (p50 ${ds[ds.length >> 1]?.toFixed(2)} p95 ${ds[Math.floor(ds.length * 0.95)]?.toFixed(2)} p99 ${ds[Math.floor(ds.length * 0.99)]?.toFixed(2)}), ${slow.length} > 10.4 ms; js p50 ${js[js.length >> 1]?.toFixed(2)} p95 ${js[Math.floor(js.length * 0.95)]?.toFixed(2)}`);
    for (const x of slow.slice(0, 12)) log(`  slow ${x.d.toFixed(1)} ms at ${(x.at / 1000).toFixed(2)} s, js ${x.js.toFixed(1)} ms ${x.tag}`);
    const top = prof.map((p, i) => ({ ...p, i })).sort((a, b) => b.js - a.js).slice(0, 18);
    for (const x of top) log(`  heavy js ${x.js.toFixed(1)} ms at ${((x.ts - prof[0].ts) / 1000).toFixed(2)} s: ${x.tag}`);
    // what the heavy frames spend their JS on
    const heavy = prof.filter((p) => p.js > 3);
    const agg = new Map<string, { n: number; ms: number }>();
    for (const p of heavy) for (const t of p.tag.split(",")) { const [k, v] = t.split(":"); if (!v) continue; const a = agg.get(k) ?? { n: 0, ms: 0 }; a.n++; a.ms += +v; agg.set(k, a); }
    log(`  ${heavy.length} frames with js > 3 ms: ${[...agg].sort((a, b) => b[1].ms - a[1].ms).map(([k, a]) => `${k} x${a.n} avg ${(a.ms / a.n).toFixed(1)}`).join(", ")}`);
    const all = new Map<string, { n: number; ms: number }>();
    for (const p of prof) for (const t of p.tag.split(",")) { const [k, v] = t.split(":"); if (!v) continue; const a = all.get(k) ?? { n: 0, ms: 0 }; a.n++; a.ms += +v; all.set(k, a); }
    log(`  sections > 0.8 ms over all frames: ${[...all].sort((a, b) => b[1].ms - a[1].ms).map(([k, a]) => `${k} x${a.n} avg ${(a.ms / a.n).toFixed(1)}`).join(", ")}`);
  }
  function autoplay() {
    (globalThis as any).__autoplayStarted = true;
    if (scene0.includes("nolive")) (globalThis as any).__noLive = true;
    if (scene0.includes("trip")) {
      // a trip replay, start to end (the comet, rising cards, Live Photos)
      startTrip(0);
      const done = () => (mode === "trip" ? setTimeout(done, 50) : (dumpProf(), desktop.quit()));
      setTimeout(done, 1000);
      return;
    }
    if (scene0.includes("baseline")) {
      // the floor: only the globe turning, nothing else changing
      for (const o of [places?.group, labels?.group, arcs?.group, timeline?.group]) if (o) o.visible = false;
      let t = 0;
      const spin = () => { t++; cam.rotateHeading(0.004); cam.pan(-1.5, 0); wake(); if (t < 1200) setTimeout(spin, 4); else { dumpProf(); desktop.quit(); } };
      spin();
      return;
    }
    // one continuous camera path (no pauses: an idle gap would read as a long frame)
    const h = journey?.homes[0] ?? cam.center;
    const ll = (p: ArrayLike<number>) => [Math.asin(p[1]) * 180 / Math.PI, Math.atan2(p[0], p[2]) * 180 / Math.PI] as [number, number];
    const seq: (() => void)[] = [
      () => cam.flyTo({ center: [...h] as V3, dist: 0.22 }, next, 1, 1.8),
      () => cam.flyTo({ center: toVec(32, 10), dist: 2.6 }, next, 1, 2.2),
      () => { setScrub(model!.first + (model!.last - model!.first) * 0.45); play(true); setTimeout(() => { play(false); setScrub(Infinity); next(); }, 2600); },
      () => cam.flyTo({ center: [...h] as V3, dist: 0.07 }, next, 1, 1.5),
      () => { g.__meridian.openNear(...ll(h)); setTimeout(next, 1500); },
      () => { autoScroll = { left: 150, done: next }; wake(); },
      () => { closePlace(); setTimeout(next, 1100); },
      () => { mark("quit"); dumpProf(); desktop.quit(); if (info.test) sys.exit(0); },
    ];
    let i = 0;
    function next() { const f = seq[i++]; if (f) { mark(`step${i}`); f(); wake(); } }
    // start as the intro flight ends
    const wait = () => (cam.flying ? setTimeout(wait, 16) : next());
    wait();
  }
}

/** a library with no photos (`--scene empty`) */
function emptySource(): Source {
  const z = new Float64Array(0);
  const none = async () => { throw new Error("empty"); };
  return { kind: "demo", count: 0, time: z, lat: new Float32Array(0), lon: new Float32Array(0), flags: new Uint32Array(0), width: new Uint32Array(0), height: new Uint32Array(0), atlas: none, image: none, preview: none, live: async () => null };
}

main().catch((e) => { console.error(e?.stack ?? String(e)); if (desktop.info().test) sys.exit(1); });
