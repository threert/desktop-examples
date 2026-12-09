// Atrium · 光庭: a sunlit museum of your years. A central atrium under a skylight and, around it, one
// gallery per year, hung with that year's best photos (chosen on this Mac: favourites, Vision's
// aesthetics, no screenshots or near-duplicates, people and places in balance). Walk with the keys
// or a trackpad, click a picture to step up to it (full resolution, from iCloud if need be), or let
// the tour lead you. Live Photos move when you look at them. Nothing leaves the Mac.
//
// Scenes (`--scene a,b`): demo (a painted library instead of yours), tour (start the tour),
// pace (walk the ring without stopping, for --stats-json), quit=<s>, lab:<case> (measurements).
import * as THREE from "three/webgpu";
import { pass } from "three/tsl";
import { bloom } from "three/examples/jsm/tsl/display/BloomNode.js";
import { canvas, desktop, photos, onInput, onQuit, standardKeys, sys, Mod, PHOTOS_SETTINGS_URL, type Input } from "../../../packages/shell/index.ts";
import { lab } from "./lab.ts";
import { buildPlan, roomAt, EYE, RING, S, type Plan } from "./plan.ts";
import { buildArchitecture, benchBoxes } from "./architecture.ts";
import { Pictures, type Hung } from "./pictures.ts";
import { Walker, visibleRooms, wrap } from "./walk.ts";
import { hangGallery, hangAtrium, type Placement } from "./hang.ts";
import { planExhibits, visionRank, pickHeroes, ScoreCache, type Exhibit } from "./curate.ts";
import { demoSource, photoSource, type Source } from "./source.ts";
import { Hud, SERIF, SANS, INK, PAPER, SUN, drawMark, roundRect } from "./hud.ts";
import { Labels } from "./labels.ts";
import { Live } from "./live.ts";
import { shaftVolume } from "./shafts.ts";
import { buildSculpture } from "./sculpture.ts";
import { t, zh, longDate } from "./i18n.ts";
import { placeName } from "./places.ts";

const info = desktop.info();
const scene0 = (info.scene ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const flag = (name: string) => scene0.find((s) => s === name || s.startsWith(name + "="));
const flagNum = (name: string, d: number) => { const f = flag(name); return f && f.includes("=") ? Number(f.split("=")[1]) : d; };
const now = () => performance.now();
const TRACE = !!flag("trace");
const STRESS = flagNum("stress", 0);
/** --record (headless, a virtual 60 fps clock): every frame is drawn, so holds stay in the video */
const RECORDING = !!(info as { recording?: boolean }).recording;
let stressFrom = 0;
let traceSummary: (() => void) | null = null;

standardKeys();

/** what tests can reach */
export interface AtriumTest {
  ready: Promise<void>;
  walker: Walker;
  pictures: Pictures;
  plan: Plan;
  /** render now (a test's next sys.shot sees it) */
  frame(): void;
  /** hide the overlay (README renders) */
  hideHud(): void;
  /** recordings: the title on warm dark (no hint), faded or at once; off fades into the museum */
  titleCard(on: boolean, instant?: boolean): void;
  /** hang another (demo) library in place of this one (tests the swap the access watcher does) */
  reopen(n: number): Promise<void>;
  /** the hang's invariants: every photo once, frames on solid wall, no overlaps, rooms filled (failures) */
  check(): string[];
  /** a room's photos as the curation ranks them, best first (library indices; the atrium: its four) */
  ranked(room: number): number[];
  /** open the photo library in place of what is up (what the access watcher does when access comes) */
  openLibrary(): Promise<void>;
  /** step up to a picture (walking at `speed` m/s) */
  focus(h: Hung, speed?: number): void;
  state(): Record<string, unknown>;
}

async function main() {
  const t0 = now();
  if (flag("quit")) setTimeout(() => { traceSummary?.(); desktop.quit(); }, flagNum("quit", 12) * 1000);
  if (flag("lab")) return lab(info.scene!.slice(4));
  let W = innerWidth, H = innerHeight;
  const dpr = devicePixelRatio || 1;
  const renderer = new THREE.WebGPURenderer({ canvas, antialias: false });
  renderer.setPixelRatio(dpr);
  renderer.setSize(W, H, false);
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 1.0;
  await renderer.init();
  if (flag("dumpwgsl")) {
    // tests: every shader module's WGSL into out/atrium-test/wgsl-<n>.wgsl
    const dev = (renderer as any).backend.device;
    const make = dev.createShaderModule.bind(dev);
    let n = 0;
    dev.createShaderModule = (d: any) => { (sys as any).writeFile?.(`out/atrium-test/wgsl-${n++}.wgsl`, new TextEncoder().encode(d.code)); return make(d); };
  }
  const stopLoop = () => (renderer as unknown as { _animation?: { stop(): void } })._animation?.stop();

  // ---------------------------------------------------------------- the overlay, first frame
  const hud = new Hud(W, H, dpr);
  // warm dark under the title: the museum fades in from it once it is hung (a small canvas, stretched)
  const veil = hud.add((g, p) => { g.fillStyle = "#1c1915"; g.fillRect(0, 0, p.w, p.h); });
  veil.draw(8, 8);
  veil.show(true, 100);
  const title = hud.add((g, p) => {
    drawMark(g, p.w / 2 - 50, 0, 100, PAPER, SUN);
    g.textAlign = "center"; g.textBaseline = "alphabetic";
    g.fillStyle = PAPER;
    g.font = `400 46px ${SERIF}`;
    g.fillText("Atrium", p.w / 2, 152);
    g.font = `300 19px ${SANS}`;
    g.globalAlpha = 0.8;
    g.fillText(zh ? "光庭 · 你的岁月美术馆" : "光庭 · a museum of your years", p.w / 2, 186);
  });
  title.draw(420, 204);
  veil.sprite.renderOrder = 1; title.sprite.renderOrder = 2;
  title.place(W / 2, H / 2 - 20);
  title.show(true, 6);
  // the focused picture: its date and place, under it
  const caption = hud.add((g, p, s: { date: string; place: string; extra: string; pos: string }) => {
    const line2 = [s.place, s.extra, s.pos].filter(Boolean).join("   ·   ");
    // on a soft dark ground, so it reads over a sunlit wall too
    g.font = `400 24px ${SERIF}`;
    const w1 = g.measureText(s.date).width;
    g.font = `500 13px ${SANS}`;
    const bw = Math.min(p.w - 2, Math.max(w1, g.measureText(line2).width) + 52);
    roundRect(g, (p.w - bw) / 2, 0.5, bw, p.h - 1, 18);
    g.fillStyle = "rgba(28,25,21,0.4)";
    g.fill();
    g.textAlign = "center";
    g.shadowColor = "rgba(0,0,0,0.35)"; g.shadowBlur = 6;
    g.fillStyle = "rgba(255,255,255,0.97)";
    g.font = `400 24px ${SERIF}`;
    g.fillText(s.date, p.w / 2, 32);
    g.font = `500 13px ${SANS}`;
    g.fillStyle = "rgba(255,255,255,0.88)";
    g.fillText(line2, p.w / 2, 56);
  });
  const status = hud.add((g, p, s: { text: string; frac: number; spin?: number }) => {
    g.font = `500 12.5px ${SANS}`;
    const tw = g.measureText(s.text).width;
    roundRect(g, 0.5, 0.5, tw + 34, 29, 14.5);
    g.fillStyle = "rgba(34,30,26,0.55)";
    g.fill();
    g.fillStyle = "rgba(255,255,255,0.92)";
    g.textBaseline = "middle";
    g.fillText(s.text, 24, 15.5);
    // a small progress ring
    g.strokeStyle = "rgba(255,255,255,0.28)"; g.lineWidth = 2;
    g.beginPath(); g.arc(13, 15, 5, 0, Math.PI * 2); g.stroke();
    g.strokeStyle = SUN;
    // a fraction done, or (spin) an arc going round while the length is unknown
    if (s.spin !== undefined) { g.beginPath(); g.arc(13, 15, 5, s.spin, s.spin + 1.9); g.stroke(); }
    else { g.beginPath(); g.arc(13, 15, 5, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.max(0.05, Math.min(1, s.frac))); g.stroke(); }
    p.chips = [];
  });
  // entering a room: its title, quietly, bottom left (the wall carries it big)
  const toast = hud.add((g, p, s: { title: string; sub: string }) => {
    g.fillStyle = "rgba(255,255,255,0.97)";
    g.shadowColor = "rgba(0,0,0,0.45)"; g.shadowBlur = 14;
    g.font = `400 34px ${SERIF}`;
    g.fillText(s.title, 2, 40);
    g.shadowBlur = 8;
    g.font = `500 13px ${SANS}`;
    g.fillStyle = "rgba(255,255,255,0.88)";
    g.fillText(s.sub, 3, 64);
  });
  const hint = hud.add((g, p, s: { text: string }) => {
    g.font = `500 13px ${SANS}`;
    const tw = g.measureText(s.text).width;
    roundRect(g, (p.w - tw) / 2 - 18, 0.5, tw + 36, 32, 16);
    g.fillStyle = "rgba(34,30,26,0.5)";
    g.fill();
    g.fillStyle = "rgba(255,255,255,0.92)";
    g.textAlign = "center"; g.textBaseline = "middle";
    g.fillText(s.text, p.w / 2, 17);
  });
  const card = hud.add((g, p, s: { kind: "welcome" | "denied" | "empty" }) => {
    roundRect(g, 0.5, 0.5, p.w - 1, p.h - 1, 22);
    g.fillStyle = "rgba(247,243,236,0.96)";
    g.fill();
    drawMark(g, 36, 28, 76, INK, SUN);
    g.fillStyle = INK;
    g.font = `400 34px ${SERIF}`;
    g.fillText(s.kind === "denied" ? t("deniedTitle") : s.kind === "empty" ? t("emptyTitle") : t("welcomeTitle"), 40, 146);
    g.font = `400 15px ${SANS}`;
    g.fillStyle = "rgba(43,38,33,0.82)";
    const body = s.kind === "denied" ? t("deniedBody") : s.kind === "empty" ? t("emptyBody") : t("welcomeBody");
    wrapText(g, body, 40, 180, p.w - 80, 23);
    const btn = (id: string, label: string, x: number, y: number, primary: boolean) => {
      g.font = `600 14px ${SANS}`;
      const w = g.measureText(label).width + 40;
      roundRect(g, x, y, w, 40, 20);
      g.fillStyle = primary ? INK : "rgba(43,38,33,0.08)";
      g.fill();
      g.fillStyle = primary ? PAPER : INK;
      g.textBaseline = "middle";
      g.fillText(label, x + 20, y + 21);
      g.textBaseline = "alphabetic";
      p.chips.push({ id, x, y, w, h: 40 });
      return w;
    };
    const y = p.h - 72;
    if (s.kind === "welcome") { const w = btn("allow", t("allow"), 40, y, true); btn("demo", t("demo"), 52 + w, y, false); }
    else if (s.kind === "denied") { const w = btn("settings", t("settings"), 40, y, true); btn("demo", t("demo"), 52 + w, y, false); }
    else btn("demo", t("demo"), 40, y, false);
  });

  // the overlay goes straight onto the canvas, over whatever the frame drew: with no tone mapping and
  // the working colour space as output, three skips its own output pass (which would cover the
  // post-processed frame); the panels' sRGB pixels are passed through as they are
  // the controls, on H or ?
  const help = hud.add((g, p) => {
    roundRect(g, 0.5, 0.5, p.w - 1, p.h - 1, 20);
    g.fillStyle = "rgba(28,25,21,0.86)";
    g.fill();
    g.fillStyle = PAPER;
    g.font = `400 26px ${SERIF}`;
    g.fillText(t("helpTitle"), 32, 52);
    const rows = t("help").split("\n");
    rows.forEach((row, k) => {
      const [key, what] = row.split("\t");
      const y = 92 + k * 27;
      g.font = `600 13px ${SANS}`;
      g.fillStyle = "rgba(244,239,230,0.95)";
      g.fillText(key, 32, y);
      g.font = `400 13px ${SANS}`;
      g.fillStyle = "rgba(244,239,230,0.75)";
      g.fillText(what, 250, y);
    });
  });
  card.sprite.renderOrder = help.sprite.renderOrder = 2;
  let helpOn = false;
  const toggleHelp = (on = !helpOn) => {
    helpOn = on;
    if (on) { help.draw(560, 92 + t("help").split("\n").length * 27 + 12); help.place(W / 2, H / 2); }
    help.show(on, 7);
  };
  const renderHud = () => {
    const tm = renderer.toneMapping, cs = renderer.outputColorSpace;
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    renderer.autoClear = false;
    renderer.render(hud.scene, hud.camera);
    renderer.autoClear = true;
    renderer.toneMapping = tm;
    renderer.outputColorSpace = cs;
    stopLoop();
  };
  // the very first frame: the title on warm dark, before anything heavy
  const DARK = new THREE.Color("#1c1915");
  renderer.setClearColor(DARK, 1);
  hud.update(1);
  renderer.clear();
  renderHud();
  for (const p of hud.panels) for (const m of [p.sprite.material as THREE.SpriteMaterial]) m.toneMapped = false;

  // ---------------------------------------------------------------- the building
  const plan = buildPlan();
  const arch = buildArchitecture(plan, !flag("norefl"));
  const scene = new THREE.Scene();
  scene.background = new THREE.Color("#cfd9e3");
  scene.add(arch.group);
  const camera = new THREE.PerspectiveCamera(52, W / H, 0.08, 120);
  camera.layers.enable(1);
  const walker = new Walker(plan, benchBoxes);
  // where you stood last time (unless a test or a demo says otherwise)
  const saved = (() => { try { return JSON.parse(desktop.readConfig() ?? "null"); } catch { return null; } })();
  if (saved?.pose && !info.test && !flag("demo") && !flag("pace")) Object.assign(walker, { x: saved.pose.x, z: saved.pose.z, yaw: saved.pose.yaw, pitch: saved.pose.pitch, bob: !!saved.bob });
  onQuit(() => { if (!info.test) desktop.writeConfig(JSON.stringify({ pose: { x: +walker.x.toFixed(2), z: +walker.z.toFixed(2), yaw: +walker.yaw.toFixed(3), pitch: +walker.pitch.toFixed(3) }, bob: walker.bob })); });
  walker.apply(camera);
  const pictures = new Pictures(demoSource(1), plan, arch.materials.metal);
  pictures.renderer = renderer;
  pictures.onChange = () => kick();
  scene.add(pictures.group);

  const post = new ((THREE as any).RenderPipeline ?? (THREE as any).PostProcessing)(renderer);
  const scenePass = pass(scene, camera, flag("nomsaa") ? {} : { samples: 4 });
  const color = scenePass.getTextureNode("output");
  // the frame-time governor: if frames start missing the display while you move (a busy GPU, a big
  // display), the 3D pass draws at a lower resolution (the overlay stays sharp); after a long quiet
  // stretch it steps back up. Measured on the CPU side: the time between our frames.
  const gov = { scale: flag("res") ? flagNum("res", 1) : 1, n: 0, miss: 0, upN: 0, upMiss: 0, changed: 0, last: 0 };
  scenePass.setResolutionScale(gov.scale);
  const governor = (realDt: number, moving: boolean, tn: number) => {
    // a recording's clock gives every frame its 1/60 s, whatever it took
    if (RECORDING) return;
    // only intervals between frames we asked for back to back, while moving
    if (!moving || gov.last === 0) { gov.last = moving ? tn : 0; return; }
    gov.last = tn;
    const period = 1000 / 120;
    gov.n++; gov.upN++;
    if (realDt * 1000 > period * 1.5) { gov.miss++; gov.upMiss++; }
    if (tn - gov.changed < 2000) { if (gov.n >= 90) gov.n = gov.miss = 0; return; }
    if (gov.n >= 90) {
      if (gov.miss >= 6 && gov.scale > 0.7) {
        gov.scale = Math.max(0.7, +(gov.scale * 0.87).toFixed(3));
        scenePass.setResolutionScale(gov.scale);
        gov.changed = tn; gov.upN = gov.upMiss = 0;
        console.log(`[atrium] frames missing (${gov.miss} in ${gov.n}): 3D at ${gov.scale} resolution`);
      }
      gov.n = gov.miss = 0;
    }
    // back up after 600 frames of motion with hardly a miss (up to 3)
    if (gov.upN >= 600) {
      if (gov.upMiss <= 3 && gov.scale < 1) {
        gov.scale = Math.min(1, +(gov.scale / 0.87).toFixed(3));
        scenePass.setResolutionScale(gov.scale);
        gov.changed = tn;
        console.log(`[atrium] smooth again: 3D at ${gov.scale} resolution`);
      }
      gov.upN = gov.upMiss = 0;
    }
  };
  post.outputNode = flag("nobloom") ? color : color.add(bloom(color, 0.16, 0.55, 0.92));
  // the sun's beams in the atrium's air (drawn with the atrium: off when it is out of sight)
  if (!flag("noshafts")) arch.rooms[0].group.add(shaftVolume());
  // the centrepiece (lit by a capture of the museum, taken once the building is drawn)
  const sculpture = buildSculpture();
  arch.rooms[0].group.add(sculpture.group);
  benchBoxes.push(sculpture.box);

  // ---------------------------------------------------------------- frames on demand
  let rafPending = false, lastT = now(), framesDrawn = 0;
  let needs = true;
  const kick = () => { needs = true; if (!rafPending) { rafPending = true; requestAnimationFrame(safeFrame); } };
  let frameErrors = 0;
  const safeFrame = () => {
    try { frame(); } catch (e: any) { rafPending = false; if (frameErrors++ < 3) console.error(`[atrium] frame: ${e?.stack ?? e}`); }
  };
  let labels: Labels | null = null;
  let live: Live | null = null;
  let src: Source | null = null;
  let roomTitles: string[] = [];
  /** Vision has ranked every room (scored), and the final selection hangs (curated) */
  let curated = false, scored = false;
  /** which library is up (a stale curation loop stops when it changes) */
  let gen = 0;
  let stopWatch: (() => void) | null = null;
  let openingLibrary = false;
  /** the atrium's pictures (kept out of their rooms) */
  let heroSet = new Set<number>();
  /** each room's candidates as ranked, best first (tests and recordings choose by it) */
  const rankedOf = new Map<number, number[]>();
  /** the four the atrium shows (until it is re-hung out of sight, they stay out of their rooms too) */
  let shownHeroes = new Set<number>();
  let currentRoom = -1;
  let lastVisible = new Set<number>();
  let focus: Hung | null = null;
  let tour: Tour | null = null;
  const camDir = new THREE.Vector3();

  function frame() {
    rafPending = false;
    const tn = now();
    const realDt = Math.min(0.25, (tn - lastT) / 1000);
    const dt = Math.min(0.05, realDt);
    lastT = tn;
    let again = false;
    // tests: --scene stress=<ms> burns that long every other frame for the first 5 s of the walk
    if (STRESS && stressFrom && tn - stressFrom < 5000 && framesDrawn % 2) { const end = now() + STRESS; while (now() < end) { /* busy */ } }
    governor(realDt, walker.moving, tn);
    again = walker.update(dt) || again;
    walker.apply(camera);
    camera.getWorldDirection(camDir);
    if (tour) again = tour.update(dt) || again;

    // what the camera can see: rooms on, rooms off
    const tr0 = now();
    const vis = flag("noportal") ? new Set(plan.rooms.map((r) => r.id)) : visibleRooms(plan, camera);
    arch.rooms.forEach((r, id) => { r.group.visible = vis.has(id); });
    for (const id of pictures.rooms()) pictures.setRoomVisible(id, vis.has(id));
    labels?.setVisible(vis);
    lastVisible = vis;

    // pictures: what each wants, fetch, put up within a budget (more when standing still)
    pictures.want(camera.position, camDir, vis, focus, tn);
    const tr1 = now();
    if (!flag("nostream")) pictures.pump(tn);
    const tr2 = now();
    again = pictures.apply(dt, walker.moving ? 1.5 : 6, !walker.moving) || again;
    const tr3 = now();
    if (live) again = live.update(dt, camera, camDir, walker.moving) || again;
    const painted = labels?.pump() ?? -1;
    const tr4 = now();

    // which room we're in: its title, once
    const room = roomAt(plan, camera.position.x, camera.position.z);
    if (room !== currentRoom) {
      currentRoom = room;
      if (room > 0 && roomTitles[room]) {
        toast.draw(420, 76, { title: roomTitles[room], sub: roomSubs[room] ?? "" });
        toast.place(28, H - 62, 0, 1);
        toast.show(true, 4);
        later("toast", 2600, () => toast.show(false, 2.5));
      }
    }

    // focus: the caption once there; "from iCloud" while the full picture takes its time
    const arrived = !!focus && !walker.glide;
    if (arrived && focus && captionFor !== focus) {
      captionFor = focus;
      const i = focus.p.index, s = src!;
      const list = pictures.roomPictures(focus.p.room);
      caption.draw(Math.min(W - 40, 720), 70, {
        date: longDate(s.time[i]),
        place: s.lat[i] === s.lat[i] ? placeName(s.lat[i], s.lon[i]) ?? "" : "",
        extra: [s.flags[i] & 2 ? t("live") : "", s.flags[i] & 64 ? "♥" : ""].filter(Boolean).join("  "),
        pos: focus.p.hero ? "" : `${focus.p.k + 1} / ${list.length}`,
      });
      caption.place(W / 2, H - 22, 0.5, 1);
      caption.show(true, 5);
    }
    if (!arrived && captionFor) { captionFor = null; caption.show(false, 6); }
    // the full picture coming from iCloud: its progress (the system reports it in steps; until
    // the first one, a turning arc)
    const fetching = !!focus && focus.loading === 3 && !walker.glide;
    if (fetching) {
      if (!fetchSince) fetchSince = tn;
      if (tn - fetchSince > 280 || focus!.progress >= 0) {
        const known = focus!.progress >= 0;
        status.draw(230, 30, known ? { text: t("fetching"), frac: focus!.progress } : { text: t("fetching"), frac: 0, spin: Math.round(((tn / 1000) * 5) % (Math.PI * 2) * 20) / 20 });
        status.place(18, H - 18, 0, 1);
        status.show(true, 6);
        if (!known) again = true;
      }
    } else if (fetchSince) { fetchSince = 0; status.show(false, 4); }
    again = hud.update(realDt) || again;

    if (!shown) { renderer.setClearColor(DARK, 1); renderer.clear(); }
    else if (flag("nopost")) renderer.render(scene, camera); else post.render();
    const tr5 = now();
    // the source's own main-thread work (the demo's painting) in what is left of the frame
    if (src?.idle) src.idle(Math.max(0.5, (walker.moving ? 4.5 : 12) - (now() - tn)));
    const tr6 = now();
    if (hud.visible) renderHud();
    const tr7 = now();
    if (TRACE && shown) frameMs.push(tr7 - tn);
    if (TRACE && tr7 - tn > 6) console.log(`[trace] frame ${framesDrawn}: ${(tr7 - tn).toFixed(1)} ms = walk ${(tr0 - tn).toFixed(1)} vis+want ${(tr1 - tr0).toFixed(1)} pump ${(tr2 - tr1).toFixed(1)} apply ${(tr3 - tr2).toFixed(1)} [${pictures.appliedLast}] labels ${(tr4 - tr3).toFixed(1)}${painted >= 0 ? ` [room ${painted}]` : ""} render ${(tr5 - tr4).toFixed(1)} idle ${(tr6 - tr5).toFixed(1)} hud ${(tr7 - tr6).toFixed(1)}`);
    stopLoop();
    framesDrawn++;
    needs = false;
    // nothing moving, fading or arriving: no more frames until something wakes us
    if (again || pictures.busy || src?.pending?.() || RECORDING) kick();
  }
  /** wake later (a fade to start), instead of drawing frames to watch the clock */
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const later = (key: string, ms: number, fn: () => void) => {
    const old = timers.get(key);
    if (old) clearTimeout(old);
    timers.set(key, setTimeout(() => { timers.delete(key); fn(); kick(); }, ms));
  };
  let captionFor: Hung | null = null;
  // --scene trace: the frames' own time (from the first one the visitor sees), summed up at quit
  const frameMs: number[] = [];
  if (TRACE) traceSummary = () => {
    const v = frameMs.slice().sort((a, b) => a - b), q = (f: number) => (v[Math.round((v.length - 1) * f)] ?? 0).toFixed(1);
    console.log(`[trace] ${v.length} frames: JS p50 ${q(0.5)} p95 ${q(0.95)} p99 ${q(0.99)} max ${q(1)} ms; over 8.3 ms: ${v.filter((x) => x > 8.33).length}`);
  };
  let fetchSince = 0;
  /** the museum is drawn once it is hung and its pipelines are ready (the title covers the wait) */
  let shown = false;
  const roomSubs: string[] = [];

  const resize = () => {
    W = innerWidth; H = innerHeight;
    renderer.setSize(W, H, false);
    camera.aspect = W / H;
    camera.updateProjectionMatrix();
    hud.resize(W, H);
    title.place(W / 2, H / 2 - 20);
    veil.place(W / 2, H / 2); veil.w = W; veil.h = H;
    card.place(W / 2, H / 2);
    help.place(W / 2, H / 2);
    hint.place(W / 2, H - 56, 0.5, 0);
    status.place(18, H - 18, 0, 1);
    toast.place(28, H - 62, 0, 1);
    pictures.screenPx = Math.max(W, H) * dpr;
    kick();
  };
  addEventListener("resize", resize);
  resize();

  // ---------------------------------------------------------------- the library
  let resolveReady!: () => void;
  const ready = new Promise<void>((r) => (resolveReady = r));
  const libScores = new ScoreCache(() => desktop.readCache("scores-v1.bin"), (b) => desktop.writeCache("scores-v1.bin", b));
  const demoScores = new ScoreCache(() => null, () => true);

  async function open(source: Source) {
    const myGen = ++gen;
    const ta = now();
    const albums = source.kind === "photos" ? await source.albums().catch(() => []) : [];
    const tp = now();
    const { exhibits, event } = planExhibits(source, albums);
    console.log(`[atrium] ${source.kind}: ${source.count} assets, ${albums.length} albums in ${(tp - ta).toFixed(0)} ms; ${exhibits.length} rooms planned in ${(now() - tp).toFixed(0)} ms`);
    if (myGen !== gen) return;
    // another library already up (the demo, and now access came): it stays until this one is planned
    if (src) {
      pictures.reset();
      labels?.dispose(); labels = null;
      live = null; focus = null; tour = null; heroSet = new Set(); shownHeroes = new Set(); rankedOf.clear();
      roomTitles = []; roomSubs.length = 0; curated = false; scored = false;
      status.show(false, 6);
    }
    src = source;
    pictures.src = source;
    source.onWork = () => kick();
    card.show(false, 6);
    if (!exhibits.length) { showCard("empty"); title.show(false); kick(); resolveReady(); return; }
    const aspect = (i: number) => source.width[i] / source.height[i];
    const time = (i: number) => source.time[i];
    const ids = source.ids;
    const scores = source.kind === "demo" ? demoScores : libScores;
    if (source.kind === "demo") {
      // the painted library "analyses" instantly: rank before hanging, so nothing is re-hung later
      for (const e of exhibits) scores.add(Array.from(e.pool, (i) => ids[i]), await source.analyze(e.pool, () => {}));
    }
    // rank with what Vision already told us (instant on later launches)
    const rankOf = (e: Exhibit) => {
      const known = Array.from(e.pool).filter((i) => scores.has(ids[i])).length;
      if (known >= e.pool.length * 0.9) { e.analysed = true; return visionRank(source, e.pool, event, (i) => scores.get(ids[i]), e.kind === "trip"); }
      return e.ranked;
    };
    const roomOfExhibit = (k: number) => plan.cellRoom[RING[k][1]][RING[k][0]];
    const hangRoom = (k: number) => {
      const e = exhibits[k];
      const room = plan.rooms[roomOfExhibit(k)];
      e.ranked = rankOf(e);
      const list = e.ranked.filter((i) => !heroSet.has(i) && !shownHeroes.has(i));
      rankedOf.set(room.id, list);
      return hangGallery(plan, room, list, aspect, time);
    };
    // the atrium's four first (the best of all rooms), then each room without them
    exhibits.forEach((e) => { e.ranked = rankOf(e); });
    heroSet = new Set(pickHeroes(source, exhibits, (i) => scores.get(ids[i])));
    shownHeroes = heroSet;
    rankedOf.set(0, [...heroSet]);
    pictures.hang(0, hangAtrium(plan, [...heroSet], aspect));
    exhibits.forEach((e, k) => {
      const room = roomOfExhibit(k);
      const placed = hangRoom(k);
      pictures.hang(room, placed);
      roomTitles[room] = exhibitTitle(e);
      roomSubs[room] = exhibitSub(e, placed.length);
    });
    pictures.src = source;
    labels = new Labels(plan, source, scene, roomTitles, exhibits.map((e, k) => ({ room: roomOfExhibit(k), e })));
    labels.renderer = renderer;
    labels.placards(pictures.hung);
    // every placard now, behind the title (else they would be painted as rooms come into view)
    if (!flag("nowarm")) labels.paintAll();
    live = new Live(source, pictures, kick);
    await pictures.loadAtlas();
    // every pipeline now, behind the title, rather than a hitch as each room first comes into view
    const tc = now();
    arch.rooms.forEach((r) => (r.group.visible = true));
    for (const id of pictures.rooms()) pictures.setRoomVisible(id, true);
    labels.setVisible(new Set(plan.rooms.map((r) => r.id)));
    await renderer.compileAsync(scene, camera);
    const tcap = now();
    sculpture.capture(renderer, scene);
    const tcap2 = now();
    await renderer.compileAsync(scene, camera);
    // and one whole frame (the passes, the bloom, their targets) into a target off screen, so the
    // first frame the visitor sees doesn't do it all
    const tw = now();
    if (!flag("nowarm")) {
    const warm = new THREE.RenderTarget(Math.round(W * dpr), Math.round(H * dpr));
    renderer.setRenderTarget(warm);
    if (flag("nopost")) renderer.render(scene, camera); else post.render();
    renderer.setRenderTarget(null);
    warm.dispose();
    // the last pass again for the window's own format
    const quad = (post as any)._quadMesh;
    if (quad && !flag("nopost")) {
      const tm = renderer.toneMapping, cs = renderer.outputColorSpace;
      renderer.toneMapping = THREE.NoToneMapping;
      renderer.outputColorSpace = THREE.ColorManagement.workingColorSpace;
      await renderer.compileAsync(quad, quad.camera);
      renderer.toneMapping = tm; renderer.outputColorSpace = cs;
    }
    }
    console.log(`[atrium] capture ${(tcap2 - tcap).toFixed(0)} ms, recompile ${(tw - tcap2).toFixed(0)} ms, warm-up frame ${(now() - tw).toFixed(0)} ms`);
    console.log(`[atrium] hung ${pictures.hung.length} pictures; atlas in ${(tc - ta).toFixed(0)} ms, pipelines in ${(now() - tc).toFixed(0)} ms (since start ${(now() - t0).toFixed(0)} ms)`);
    shown = true;
    title.show(false, 3.5);
    veil.show(false, 2.4);
    hint.draw(Math.min(W - 40, 760), 34, { text: t("hint") });
    hint.place(W / 2, H - 56, 0.5, 0);
    hint.show(true, 3);
    later("hint", 9000, () => hint.show(false, 2));
    kick();
    resolveReady();
    if (flag("tour")) startTour();
    if (flag("pace")) startPace();
    // then Vision, a room at a time, nearest first
    void analyse(source, scores, exhibits, event, roomOfExhibit, hangRoom, myGen);
  }

  async function analyse(source: Source, scores: ScoreCache, exhibits: Exhibit[], event: Int32Array, roomOfExhibit: (k: number) => number, hangRoom: (k: number) => Placement[], myGen: number) {
    const ids = source.ids;
    const order = exhibits.map((_, k) => k).filter((k) => !exhibits[k].analysed);
    if (!order.length) { scored = curated = true; return; }
    const total = order.reduce((s, k) => s + exhibits[k].pool.length, 0);
    let done = 0, fresh = 0;
    const ta = now();
    // a room ranked anew is re-hung once nobody is looking at it; the scoring goes on meanwhile
    // (standing in view of one room must not hold up the others)
    const pending = new Set<number>();
    let atriumNext: number[] | null = null;
    const flush = () => {
      if (myGen !== gen) return;
      let any = false;
      if (atriumNext && !lastVisible.has(0)) {
        const old = shownHeroes;
        pictures.hang(0, hangAtrium(plan, atriumNext, (i) => source.width[i] / source.height[i]));
        rankedOf.set(0, atriumNext);
        labels?.placards(pictures.hung, 0);
        shownHeroes = new Set(atriumNext);
        atriumNext = null;
        // the rooms the old four came from may hang them now
        exhibits.forEach((e, k) => { if (e.ranked.some((i) => old.has(i) && !heroSet.has(i))) pending.add(k); });
        any = true;
      }
      for (const k of [...pending]) {
        const room = roomOfExhibit(k);
        if (lastVisible.has(room)) continue;
        pending.delete(k);
        const placed = hangRoom(k);
        pictures.hang(room, placed);
        labels?.placards(pictures.hung, room);
        roomSubs[room] = exhibitSub(exhibits[k], placed.length);
        any = true;
      }
      if (any) { void pictures.loadAtlas(); kick(); }
    };
    const poll = setInterval(flush, 600);
    try {
      while (order.length) {
        if (myGen !== gen) return; // another library took over
        // the room nearest the visitor next
        order.sort((a, b) => dist(roomOfExhibit(a)) - dist(roomOfExhibit(b)));
        const k = order.shift()!;
        const e = exhibits[k];
        const need = Uint32Array.from(Array.from(e.pool).filter((i) => !scores.has(ids[i])));
        const tr = now();
        if (need.length) {
          const label = zh ? `正在策展 ${exhibitTitle(e)}` : `Curating ${exhibitTitle(e)}`;
          status.draw(260, 30, { text: label, frac: done / total });
          status.place(18, H - 18, 0, 1);
          status.show(true, 4);
          kick();
          const a = await source.analyze(need, (d) => { status.draw(260, 30, { text: label, frac: (done + d) / total }); kick(); });
          if (myGen !== gen) return;
          scores.add(Array.from(need, (i) => ids[i]), a);
          scores.save();
          fresh += need.length;
        }
        done += e.pool.length;
        e.analysed = true;
        // counts and timings only
        const st = { utility: 0, similar: 0, people: 0, kept: 0 };
        visionRank(source, e.pool, event, (i) => scores.get(ids[i]), e.kind === "trip", st);
        console.log(`[atrium] room ${exhibits.length - order.length}/${exhibits.length}: ${e.pool.length} candidates, ${need.length} scored in ${((now() - tr) / 1000).toFixed(1)} s; ${st.kept} chosen (${st.people} with people), ${st.utility} utility and ${st.similar} near-duplicates left out`);
        pending.add(k);
        flush();
      }
      // the atrium's four, now that every room is ranked
      const heroIdx = pickHeroes(source, exhibits, (i) => scores.get(ids[i]));
      if (heroIdx.length !== heroSet.size || heroIdx.some((i) => !heroSet.has(i))) {
        heroSet = new Set(heroIdx);
        atriumNext = heroIdx;
        // the rooms the new four come from hang without them
        exhibits.forEach((e, k) => { if (e.ranked.some((i) => heroSet.has(i))) pending.add(k); });
      }
      status.show(false, 3);
      scored = true;
      console.log(`[atrium] scored ${fresh} of ${total} candidates in ${((now() - ta) / 1000).toFixed(1)} s`);
      flush();
      while (pending.size || atriumNext) {
        await sleep(600);
        if (myGen !== gen) return;
      }
    } finally {
      clearInterval(poll);
    }
    await pictures.loadAtlas();
    console.log(`[atrium] curated: the final hang up ${((now() - ta) / 1000).toFixed(1)} s after scoring began`);
    curated = true;
    kick();
  }

  const dist = (room: number) => {
    const r = plan.rooms[room];
    return Math.hypot((r.x0 + r.x1) / 2 - walker.x, (r.z0 + r.z1) / 2 - walker.z);
  };

  /** the building alone, empty walls in the sun: behind the access cards */
  async function showBuilding() {
    if (shown) return;
    await renderer.compileAsync(scene, camera);
    sculpture.capture(renderer, scene);
    await renderer.compileAsync(scene, camera);
    shown = true;
    veil.show(false, 2.4);
    kick();
  }
  function showCard(kind: "welcome" | "denied" | "empty") {
    void showBuilding();
    // waiting on the permission (here, or in System Settings): open the museum the moment it comes,
    // even if the demo is up by then
    if ((kind === "welcome" || kind === "denied") && !stopWatch && photos?.available && !flag("card")) {
      stopWatch = photos.watchAccess((a) => { if (a === "authorized" || a === "limited") void openLibrary(); });
    }
    card.draw(500, kind === "welcome" ? 360 : 340, { kind });
    card.place(W / 2, H / 2);
    card.show(true, 5);
    title.show(false, 4);
    kick();
  }

  // ---------------------------------------------------------------- focus, tour
  function focusOn(h: Hung, byTour = false, speed = 1.4) {
    if (!byTour) tour = null;
    focus = h;
    // the caption takes the bottom of the window: the controls hint goes
    const th = timers.get("hint");
    if (th && !byTour) { clearTimeout(th); timers.delete("hint"); hint.show(false, 4); }
    const p = h.p;
    const ow = p.w + 2 * (p.mat + p.frame), oh = p.h + 2 * (p.mat + p.frame);
    const vfov = (camera.fov * Math.PI) / 180;
    const hfov = 2 * Math.atan(Math.tan(vfov / 2) * camera.aspect);
    // the frame fills about three quarters of the view, leaving room for the caption under it
    const d = Math.max(oh / 0.76 / (2 * Math.tan(vfov / 2)), ow / 0.8 / (2 * Math.tan(hfov / 2)), 0.9);
    const x = p.x + p.wall.nx * d, z = p.z + p.wall.nz * d;
    const yaw = Math.atan2(p.wall.nx, p.wall.nz);
    const pitch = Math.atan2(p.y - EYE, d);
    walker.glideTo({ x, z, yaw, pitch }, { speed, heading: Math.hypot(x - walker.x, z - walker.z) > 3.5 });
    kick();
  }
  function unfocus() {
    if (!focus) return;
    const p = focus.p;
    focus = null;
    const d = 2.6;
    walker.glideTo({ x: p.x + p.wall.nx * (d + 1.2), z: p.z + p.wall.nz * (d + 1.2), yaw: walker.yaw, pitch: 0.03 }, { minDur: 0.8 });
    kick();
  }
  function neighbour(step: number) {
    if (!focus) return;
    const list = orderedPictures();
    const k = list.indexOf(focus);
    const next = list[(k + step + list.length) % list.length];
    if (next) focusOn(next);
  }
  function orderedPictures(): Hung[] {
    // the atrium's first, then the rooms in ring order, each in hanging order
    const out: Hung[] = [];
    out.push(...pictures.roomPictures(0).slice().sort((a, b) => a.p.k - b.p.k));
    for (const [cx, cz] of RING) out.push(...pictures.roomPictures(plan.cellRoom[cz][cx]).slice().sort((a, b) => a.p.k - b.p.k));
    return out;
  }

  interface Tour { update(dt: number): boolean }
  function startTour() {
    // round the ring in time order, from the room you're in (from the atrium: the nearest room),
    // starting at the picture nearest you
    const rooms = RING.map(([cx, cz]) => plan.cellRoom[cz][cx]);
    const here = roomAt(plan, walker.x, walker.z);
    let first = rooms.indexOf(here);
    if (first < 0) { let best = 1e9; rooms.forEach((r, k) => { const d = dist(r); if (d < best) { best = d; first = k; } }); }
    const list: Hung[] = [];
    for (let k = 0; k < rooms.length; k++) list.push(...pictures.roomPictures(rooms[(first + k) % rooms.length]).slice().sort((a, b) => a.p.k - b.p.k));
    if (!list.length) return;
    let k = 0, best = 1e9;
    const firstRoom = rooms[first];
    list.forEach((h, i) => { if (h.p.room !== firstRoom) return; const d = Math.hypot(h.p.x - walker.x, h.p.z - walker.z); if (d < best) { best = d; k = i; } });
    let dwell = 0;
    const go = () => {
      const h = list[k % list.length];
      focusOn(h, true);
      dwell = 0;
    };
    const tr: Tour = {
      update(dt) {
        if (walker.glide) return true;
        dwell += dt;
        // look a while (longer at a Live Photo), then on to the next
        const stay = focus && src && src.flags[focus.p.index] & 2 ? 6 : 4.2;
        if (dwell >= stay) { k++; go(); }
        return true;
      },
    };
    go();
    tour = tr;
    hint.draw(Math.min(W - 40, 520), 34, { text: t("touring") });
    hint.show(true, 3);
    later("hint", 3500, () => hint.show(false, 2));
    kick();
  }
  /** for pacing: walk the ring without stopping (atrium → each room's middle → back), then quit */
  function startPace() {
    stressFrom = now();
    const pts: [number, number][] = [];
    // round the atrium first (the sun, the shafts, the bronze, the reflections), then the ring
    const c = 2 * S;
    for (const [dx, dz] of [[-7, 7], [7, 7], [7, -7], [-7, -7], [-7, 4]]) pts.push([c + dx, c + dz]);
    for (const [cx, cz] of RING) pts.push([(cx + 0.5) * S, (cz + 0.5) * S]);
    let k = 0;
    const next = () => {
      const [x, z] = pts[k++ % pts.length];
      const dx = x - walker.x, dz = z - walker.z;
      walker.glideTo({ x, z, yaw: Math.atan2(-dx, -dz), pitch: 0.02 }, { speed: 2.0, heading: true, done: next });
    };
    next();
    tour = { update: () => true };
  }

  // ---------------------------------------------------------------- input
  const ray = new THREE.Raycaster();
  let down: { x: number; y: number; t: number; lx: number; ly: number; lt: number; vx: number; vy: number } | null = null;
  let pinchAcc = 0;
  const pick = (x: number, y: number): THREE.Intersection | null => {
    ray.setFromCamera(new THREE.Vector2((x / W) * 2 - 1, -(y / H) * 2 + 1), camera);
    const targets: THREE.Object3D[] = [];
    for (const h of pictures.hung) if (h.mesh.visible) targets.push(h.mesh);
    arch.rooms.forEach((r) => { if (r.group.visible) targets.push(r.floor, r.walls); });
    const hits = ray.intersectObjects(targets, false);
    return hits[0] ?? null;
  };
  onInput((e: Input) => {
    if (e.kind === "key") {
      const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      if (e.mods & Mod.cmd) return;
      walker.run = !!(e.mods & Mod.shift);
      if (k === "Escape") { if (tour) tour = null; else if (focus) unfocus(); kick(); return; }
      if (k === " " || k === "t") { if (tour) { tour = null; walker.stop(); } else startTour(); kick(); return; }
      if (k === "b") { walker.bob = !walker.bob; return; }
      if (k === "h" || k === "?" || k === "/") { toggleHelp(); kick(); return; }
      if (helpOn) toggleHelp(false);
      if (focus && (k === "ArrowRight" || k === "ArrowLeft") && !e.repeat) { neighbour(k === "ArrowRight" ? 1 : -1); return; }
      if (["w", "a", "s", "d", "q", "e", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(k)) {
        if (tour) tour = null;
        if (focus && (k === "s" || k === "ArrowDown")) focus = null;
        else if (focus) focus = null;
        walker.glide = null;
        walker.keys.add(k);
        kick();
      }
      return;
    }
    if (e.kind === "keyup") {
      const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      walker.keys.delete(k);
      kick();
      return;
    }
    if (e.kind === "mods") { walker.run = !!(e.mods & Mod.shift); return; }
    if (e.kind === "focus" && !e.on) { walker.keys.clear(); return; }
    if (e.kind === "down") {
      const id = hud.hit(e.x, e.y);
      if (id) { onChip(id); return; }
      down = { x: e.x, y: e.y, t: now(), lx: e.x, ly: e.y, lt: now(), vx: 0, vy: 0 };
      walker.fling(0, 0);
      desktop.setCursor("grabbing");
      return;
    }
    if (e.kind === "move" && down) {
      const dx = e.x - down.lx, dy = e.y - down.ly;
      const tn = now(), dtm = Math.max(1, tn - down.lt);
      down.vx = down.vx * 0.6 + (dx / dtm) * 0.4;
      down.vy = down.vy * 0.6 + (dy / dtm) * 0.4;
      down.lx = e.x; down.ly = e.y; down.lt = tn;
      if (Math.hypot(e.x - down.x, e.y - down.y) > 3) {
        if (tour) tour = null;
        if (focus) focus = null;
        walker.look(dx * 0.0036, dy * 0.0032);
        kick();
      }
      return;
    }
    if (e.kind === "up" && down) {
      const moved = Math.hypot(e.x - down.x, e.y - down.y);
      desktop.setCursor("default");
      if (moved < 4 && now() - down.t < 500) click(e.x, e.y);
      else if (now() - down.lt < 60) walker.fling(down.vx * 1000 * 0.0036, down.vy * 1000 * 0.0032);
      down = null;
      kick();
      return;
    }
    if (e.kind === "wheel") {
      if (tour) tour = null;
      if (e.lines) {
        walker.scrollVel += -Math.sign(e.dy) * 0.9;
        walker.scrollVel = Math.max(-3, Math.min(3, walker.scrollVel));
      } else {
        const tn = now();
        if (e.phase === "start") { walker.scrolling = true; walker.glide = null; if (focus) focus = null; wheelT = tn; wheelVx = wheelVy = 0; }
        if (e.phase === "end" || e.phase === "cancel") walker.scrolling = false;
        // the fingers' speed (px/s, smoothed) sets the walking and turning speed; when they lift,
        // the walker coasts (ours: the system's momentum events are ignored)
        if (walker.scrolling) {
          const dtw = Math.max(1 / 240, Math.min(1 / 20, (tn - wheelT) / 1000));
          wheelT = tn;
          wheelVy += (-e.dy / dtw - wheelVy) * 0.35;
          wheelVx += (e.dx / dtw - wheelVx) * 0.35;
          // natural scrolling: fingers pushed up walk forward; fingers to the left turn right
          walker.scrollVel = Math.max(-RUN_SCROLL, Math.min(RUN_SCROLL, wheelVy * 0.0042));
          walker.yawVel = Math.max(-2.5, Math.min(2.5, wheelVx * 0.0024));
          walker.scrollAt = tn;
        }
      }
      kick();
      return;
    }
    if (e.kind === "pinch") {
      pinchAcc += e.delta;
      if (focus) {
        // closer to the picture, or back
        camera.fov = Math.max(14, Math.min(52, camera.fov * (1 - e.delta)));
        camera.updateProjectionMatrix();
      } else {
        walker.scrollVel = Math.max(-2.5, Math.min(2.5, walker.scrollVel + e.delta * 9));
      }
      kick();
      return;
    }
    if (e.kind === "smartzoom") { if (focus) unfocus(); kick(); return; }
  });
  const RUN_SCROLL = 3.0;
  let wheelT = 0, wheelVx = 0, wheelVy = 0;

  function click(x: number, y: number) {
    const hit = pick(x, y);
    if (!hit) return;
    const h = (hit.object.userData as { hung?: Hung }).hung;
    if (h) {
      if (focus === h) { camera.fov = 52; camera.updateProjectionMatrix(); unfocus(); }
      else focusOn(h);
      return;
    }
    // the floor: walk there
    if (hit.face && hit.face.normal.y > 0.5) {
      focus = null; tour = null;
      const p = hit.point;
      walker.glideTo({ x: p.x, z: p.z, yaw: walker.yaw, pitch: walker.pitch }, { speed: 1.5, heading: false });
      kick();
    }
  }
  /** the library, once (from the prompt's answer or the access watcher, whichever is first) */
  async function openLibrary() {
    if (src?.kind === "photos" || openingLibrary) return;
    openingLibrary = true;
    stopWatch?.(); stopWatch = null;
    try { await open(photoSource(photos, await photos.library())); } finally { openingLibrary = false; }
  }
  function onChip(id: string) {
    if (id === "allow") {
      photos.requestAccess().then((a) => {
        if (a === "authorized" || a === "limited") void openLibrary();
        else showCard("denied");
      });
    }
    if (id === "demo") void open(demoSource());
    // the Privacy › Photos pane; the user comes back and reopens Atrium
    if (id === "settings") desktop.openURL(PHOTOS_SETTINGS_URL);
  }

  // ---------------------------------------------------------------- go
  kick();
  const forced = flag("card");
  if (forced) showCard(forced.split("=")[1] as "welcome" | "denied" | "empty");
  else if (flag("demo") || !photos?.available) void open(demoSource(flagNum("demo", 1600)));
  else {
    const a = photos.access();
    console.log(`[atrium] photos: ${a}`);
    if (a === "authorized" || a === "limited") {
      const lib = await photos.library();
      void open(photoSource(photos, lib));
    } else if (a === "notDetermined") showCard("welcome");
    else showCard("denied");
  }

  (globalThis as any).atrium = {
    ready, walker, pictures, plan,
    frame: () => kick(),
    reopen: (n: number) => open(demoSource(n)),
    hideHud: () => { for (const t of timers.values()) clearTimeout(t); timers.clear(); for (const p of hud.panels) { p.show(false, 100); p.opacity = 0; } kick(); },
    focus: (h: Hung, speed?: number) => focusOn(h, false, speed),
    openLibrary: () => openLibrary(),
    ranked: (room: number) => rankedOf.get(room) ?? [],
    check: () => {
      const hung = pictures.hung, fail: string[] = [], seen = new Map<number, Hung>();
      for (const h of hung) {
        const o = seen.get(h.p.index);
        if (o) fail.push(`a photo hangs twice (rooms ${o.p.room}${o.p.hero ? " hero" : ""} and ${h.p.room}${h.p.hero ? " hero" : ""})`);
        seen.set(h.p.index, h);
      }
      const byWall = new Map<string, [number, number][]>();
      for (const h of hung) {
        const p = h.p, ow = p.w + 2 * (p.mat + p.frame), a = p.t - ow / 2, b = p.t + ow / 2;
        if (!p.wall.spans.some((sp) => a >= sp.t0 - 1e-6 && b <= sp.t1 + 1e-6)) fail.push(`room ${p.room}: a frame crosses a doorway or the wall's end`);
        if (p.y - (p.h / 2 + p.mat + p.frame) < 0.4) fail.push(`room ${p.room}: a frame hangs too low`);
        const key = `${p.room}:${p.wall.side}`;
        if (!byWall.has(key)) byWall.set(key, []);
        // the frame, then its placard to the right
        byWall.get(key)!.push([a, b + 0.12 + 0.21]);
      }
      for (const [key, list] of byWall) {
        list.sort((x, y) => x[0] - y[0]);
        for (let k = 1; k < list.length; k++) if (list[k][0] < list[k - 1][1] - 1e-6) fail.push(`wall ${key}: frames or placards overlap`);
      }
      const rooms = new Map<number, number>();
      for (const h of hung) rooms.set(h.p.room, (rooms.get(h.p.room) ?? 0) + 1);
      for (const r of plan.rooms) {
        const n = rooms.get(r.id) ?? 0;
        if (r.kind === "gallery" && n < 6) fail.push(`gallery ${r.id} has ${n} pictures`);
        if (r.kind === "atrium" && n !== 4) fail.push(`the atrium has ${n} pictures`);
      }
      return fail;
    },
    titleCard: (on: boolean, instant = false) => {
      const tm = timers.get("hint"); if (tm) clearTimeout(tm); timers.delete("hint");
      hint.show(false, 4);
      veil.show(on, 2.4); title.show(on, 3.5);
      if (instant) for (const p of [veil, title, hint]) p.opacity = p.goal;
      kick();
    },
    state: () => ({ resolution: gov.scale, title: +title.opacity.toFixed(3), titleGoal: title.goal, livePlays: live?.plays ?? 0, livePlaying: !!live?.active, scored, curated, caption: !!captionFor && caption.goal > 0, frames: framesDrawn, room: currentRoom, focus: focus?.p.index ?? null, hung: pictures.hung.length, tiers: pictures.hung.map((h) => h.tier), source: src?.kind ?? null, firstFrameMs: 0 }),
  } satisfies AtriumTest;
  void wrap;
}

function exhibitTitle(e: Exhibit): string {
  if (e.kind === "earlier") return t("earlier");
  if (e.kind === "half") {
    const h = new Date(e.start).getMonth() < 6 ? 0 : 1;
    return `${e.year} ${zh ? (h ? "下半年" : "上半年") : h ? "II" : "I"}`;
  }
  return e.title;
}
function exhibitSub(e: Exhibit, n: number): string {
  const fmt = (ms: number) => new Date(ms).toLocaleDateString(zh ? "zh-CN" : "en-GB", { month: "short", day: "numeric", ...(e.kind === "earlier" || e.kind === "trip" ? { year: "numeric" } : {}) });
  const span = `${fmt(e.start)} – ${fmt(e.end)}`;
  return zh ? `${n} 幅作品 · ${span}` : `${n} photographs · ${span}`;
}

function wrapText(g: OffscreenCanvasRenderingContext2D, text: string, x: number, y: number, w: number, lh: number) {
  // words (or characters for CJK) until the line is full
  const parts = /[　-鿿]/.test(text) ? Array.from(text) : text.split(/(\s+)/);
  let line = "";
  for (const p of parts) {
    if (p === "\n") { g.fillText(line, x, y); y += lh; line = ""; continue; }
    const test = line + p;
    if (g.measureText(test).width > w && line.trim()) { g.fillText(line.trim(), x, y); y += lh; line = p.trimStart(); }
    else line = test;
  }
  if (line.trim()) g.fillText(line.trim(), x, y);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

main().catch((e) => { console.error(e?.stack ?? e); if (desktop.info().test) sys.exit(1); });
