// ThreeRT Icon Remix: an interactive screensaver made of the apps on this Mac.
//
// It rests as "Drift" — every app icon as a glossy tile, in zero gravity, slowly — and never quits on
// a stray mouse move: moving the mouse wades through the icons and brings up a small bar; you can
// then play with what is on screen or pick a game:
//   Drift            drag an icon to throw it, click empty space for a ripple          (D)
//   Knock 'em down   your Dock as a fairground can stack: click to throw              (K)
//   Hop              a platformer whose ground is your apps, you are the pointer      (H, or any arrow key)
//   Blast            every icon poured into one heap, then blown up: click or space    (B)
//   esc              back to Drift; from Drift, leave the screensaver
// A minute without input and a game settles back into Drift (Blast, a show of its own, keeps going).
//
// Everything it shows comes from the OS through ThreeRT.os: the app list and icons, the Dock
// order, which apps run, the desktop picture (backdrop and reflections), the accent colour, the
// window layout (Hop's first stretch), shell icons and SF Symbols, the cursor and system sounds.
import * as THREE from "three/webgpu";
import RAPIER from "@dimforge/rapier3d-compat";
import { canvas, desktop, onInput, onQuit, emit, sys, type Input } from "./host.ts";
import { loadAssets, os, sfx } from "./assets.ts";
import { FONT, Hud, css, keycap, pill, rrect, type Panel } from "./hud.ts";
import { Stage, type Mode, type ModeName, type Pose } from "./stage.ts";
import { Drift } from "./drift.ts";
import { Knock } from "./knock.ts";
import { Hop } from "./hop.ts";
import { Blast } from "./blast.ts";

const info = desktop.info();
const now = () => performance.now();
const IDLE_BACK_TO_DRIFT = 60; // s without input in a game → back to Drift
const CURSOR_HIDE = 2.5;       // s without mouse movement → hide the pointer (screensaver only)
const BAR_HIDE = 3.5;          // s after it was last wanted → the bar fades

/** bytes of a PNG as something createImageBitmap takes (the native runtime has no Blob) */
function pngBlob(buf: ArrayBuffer): Blob {
  const bytes = new Uint8Array(buf);
  return (typeof Blob === "function" ? new Blob([bytes], { type: "image/png" }) : { type: "image/png", size: bytes.length, arrayBuffer: () => Promise.resolve(bytes.slice().buffer) }) as Blob;
}

function stopLoop(renderer: THREE.WebGPURenderer) {
  // three r187's render() (re)starts its own rAF loop: stop it, frames are ours to ask for
  (renderer as unknown as { _animation?: { stop(): void } })._animation?.stop();
}

async function main() {
  const t0 = now();
  let W = window.innerWidth, H = window.innerHeight;
  const dpr = window.devicePixelRatio || 1;
  const renderer = new THREE.WebGPURenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(dpr, 2));
  renderer.setSize(W, H, false);
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 1.0;
  await renderer.init();

  // the screen as it is, before this app draws anything over it (only if Screen Recording is
  // already allowed; never asks): the opening dissolves out of it. A recording can bring that
  // picture along instead (desktop-still.png in the resources: the desktop as its own screen
  // capture saw it), with --no-capture keeping the app from looking at the screen at all.
  const given = desktop.readBinary("desktop-still.png");
  const screenStill = given
    ? await createImageBitmap(pngBlob(given)).catch(() => null)
    : !info.noCapture && os.captureAccess({ prompt: false }) ? await os.capture(0, { maxSize: 3840 }).catch(() => null) : null;
  // then a first frame right away: the icon services can take seconds on a cold first launch
  const zh = info.locale.toLowerCase().startsWith("zh");
  const hud = new Hud(W, H, dpr);
  const loading = hud.add((g, p, st: { dots: number }) => {
    g.textAlign = "center"; g.textBaseline = "middle";
    g.font = `600 22px ${FONT}`;
    g.fillStyle = "rgba(255,255,255,0.86)";
    g.fillText((zh ? "正在收集你的应用" : "Gathering your apps") + ".".repeat(st.dots) + "\u2007".repeat(3 - st.dots), p.w / 2, p.h / 2);
  });
  loading.place(W / 2, H / 2);
  loading.show(true, 3);
  let loaded = false, loadT = now();
  const loadingFrame = () => {
    if (loaded) return;
    const t = now();
    loading.draw(520, 60, { dots: Math.floor(t / 400) % 4 });
    hud.update((t - loadT) / 1000);
    loadT = t;
    renderer.setClearColor(0x000000, 1);
    renderer.autoClear = true;
    renderer.render(hud.scene, hud.camera);
    stopLoop(renderer);
    requestAnimationFrame(loadingFrame);
  };
  requestAnimationFrame(loadingFrame);

  await RAPIER.init();
  const tPhysics = now() - t0;
  const assets = await loadAssets(screenStill, !info.noCapture);
  loaded = true;
  hud.scene.remove(loading.sprite);
  hud.panels.splice(hud.panels.indexOf(loading), 1);
  const stage = new Stage(renderer, assets, hud, RAPIER, W, H, info.locale);
  const T = (s: string) => stage.t(s);
  console.log(`[iconremix] ${assets.apps.length} apps, atlas ${assets.atlas ? `${assets.atlas.image.width}x${assets.atlas.image.height}` : "none"}, ` +
    `providers [${[...os.providers].join(" ")}], timings ${JSON.stringify(Object.fromEntries(Object.entries(assets.timings).map(([k, v]) => [k, Math.round(v)])))} physics ${tPhysics.toFixed(0)}ms`);

  const blast = new Blast(stage);
  // --seed: the same run every time (recordings, takes); else a new one per launch
  blast.seed = info.seed ?? ((Date.now() % 100000) + 1);
  const modes: Record<ModeName, Mode> = { drift: new Drift(stage), knock: new Knock(stage), hop: new Hop(stage), blast };
  let mode: Mode = modes.drift;

  // ---- the overlay
  const accent = assets.accent;
  const bar = hud.add((g, p, st: { mode: ModeName }) => {
    const chips: [string, string, string][] = [["drift", T("Drift"), "D"], ["blast", T("Blast"), "B"], ["knock", T("Knock 'em down"), "K"], ["hop", T("Hop"), "H"], ["leave", T("Leave"), "esc"]];
    rrect(g, 0.5, 0.5, p.w - 1, p.h - 1, 22, "rgba(16,18,24,0.72)", "rgba(255,255,255,0.12)");
    let x = 12;
    for (const [id, label, key] of chips) {
      g.font = `600 14px ${FONT}`;
      const lw = g.measureText(label).width;
      g.font = `600 11px ${FONT}`;
      const kw = Math.max(11 * 1.7, g.measureText(key).width + 11 * 0.9);
      const w = lw + kw + 30;
      const on = id === st.mode;
      pill(g, x, 9, w, 30, on ? css(accent, 0.95) : "rgba(255,255,255,0.07)");
      g.font = `600 14px ${FONT}`;
      g.fillStyle = "#fff"; g.textAlign = "left"; g.textBaseline = "middle";
      g.fillText(label, x + 13, 24.5);
      keycap(g, x + 13 + lw + 7, 24, key, 11);
      p.chips.push({ id, x, y: 9, w, h: 30 });
      x += w + 8;
    }
    const hint = st.mode === "drift" ? T("drag icons · click to ripple") : st.mode === "knock" ? T("click to throw")
      : st.mode === "blast" ? T("click or space to blast · poke the heap") : T("arrows / space");
    g.font = `500 12px ${FONT}`;
    g.fillStyle = "rgba(255,255,255,0.6)"; g.textAlign = "center";
    g.fillText(hint, p.w / 2, 50);
  });
  const status = hud.add((g, p, st: { text: string }) => {
    g.font = `600 15px ${FONT}`;
    const w = g.measureText(st.text).width + 36;
    rrect(g, (p.w - w) / 2, 2, w, p.h - 4, (p.h - 4) / 2, "rgba(16,18,24,0.62)");
    g.fillStyle = "#fff"; g.textAlign = "center"; g.textBaseline = "middle";
    g.fillText(st.text, p.w / 2, p.h / 2 + 0.5);
  });
  const banner = hud.add((g, p, st: { text: string; sub?: string }) => {
    g.textAlign = "center"; g.textBaseline = "middle";
    g.shadowColor = "rgba(0,0,0,0.45)"; g.shadowBlur = 18;
    g.font = `800 46px ${FONT}`;
    g.fillStyle = "#fff";
    g.fillText(st.text, p.w / 2, st.sub ? 40 : p.h / 2);
    if (st.sub) {
      g.font = `600 18px ${FONT}`;
      g.fillStyle = "rgba(255,255,255,0.82)";
      g.fillText(st.sub, p.w / 2, 86);
    }
  });
  const labels: Panel[] = [0, 1, 2, 3].map(() => hud.add((g, p, st: { text: string }) => {
    g.font = `600 13px ${FONT}`;
    const w = g.measureText(st.text).width + 20;
    rrect(g, (p.w - w) / 2, 1, w, p.h - 2, (p.h - 2) / 2, "rgba(16,18,24,0.78)");
    g.fillStyle = "#fff"; g.textAlign = "center"; g.textBaseline = "middle";
    g.fillText(st.text, p.w / 2, p.h / 2 + 0.5);
  }));
  // a drawn pointer for recordings (a headless render has no system cursor): the macOS arrow, and
  // a ring where it clicks
  let demoCursor = false, clickAt = -1e9;
  const cursorPanel = hud.add((g, p, st: { ring: number }) => {
    const cx = p.w / 2, cy = p.h / 2;
    if (st.ring >= 0) {
      g.beginPath();
      g.arc(cx, cy, 6 + st.ring * 26, 0, Math.PI * 2);
      g.strokeStyle = `rgba(255,255,255,${(0.85 * (1 - st.ring)).toFixed(3)})`;
      g.lineWidth = 3;
      g.stroke();
    }
    const pts: [number, number][] = [[0, 0], [0, 15.6], [3.9, 12], [6.7, 18.3], [9.3, 17.1], [6.6, 11.2], [11.6, 11.2]];
    const k = 1.35;
    g.beginPath();
    pts.forEach(([x, y], i) => (i ? g.lineTo(cx + x * k, cy + y * k) : g.moveTo(cx + x * k, cy + y * k)));
    g.closePath();
    g.shadowColor = "rgba(0,0,0,0.35)"; g.shadowBlur = 4; g.shadowOffsetY = 1.5;
    g.fillStyle = "#fff";
    g.fill();
    g.shadowColor = "transparent";
    g.lineJoin = "round"; g.lineWidth = 1.6; g.strokeStyle = "#000";
    g.stroke();
  });
  function layoutHud() {
    bar.draw(590, 62, { mode: mode.name });
    bar.place(W / 2, H - 34, 0.5, 1);
    status.place(W / 2, 22, 0.5, 0);
    banner.place(W / 2, Math.max(90, H * 0.11), 0.5, 0.5);
  }
  layoutHud();

  // ---- modes
  let lastInput = now(), lastMouse = -1e9, cursorShown = true, barAt = now();
  function wantBar() { barAt = now(); bar.show(true); }
  function setCursor(on: boolean) {
    if (info.window !== "saver") on = true;
    if (on !== cursorShown) { cursorShown = on; desktop.setCursorVisible(on); }
  }
  (globalThis as any).__iconremixSetCursor = (name: string) => desktop.setCursor(name);

  function switchTo(name: ModeName) {
    if (name === mode.name) return;
    const from: Map<string, Pose> = mode.exit();
    mode = modes[name];
    mode.enter(from);
    layoutHud();
    wantBar();
    lastInput = now();
    desktop.setCursor(name === "knock" ? "crosshair" : "default");
    sfx(name === "drift" ? "Submarine" : "Glass", 0.3);
  }

  // ---- input
  function leave() {
    if (info.idle != null) {
      // a real screensaver: go back to waiting, quietly
      desktop.show(false);
      hidden = true;
      if (mode.name !== "drift") switchTo("drift");
      scheduleIdleCheck();
    } else desktop.quit();
  }
  onInput((e: Input) => {
    lastInput = now();
    if (e.kind === "move") {
      stage.pointer.x = e.x; stage.pointer.y = e.y; stage.pointer.in = true; stage.pointer.movedAt = now();
      lastMouse = now();
      setCursor(true);
      // Drift: any move brings the bar; in a game only the pointer at the bottom does (like an
      // auto-hiding Dock), so aiming never covers the play; Blast's heap sits at the bottom, so
      // only the very edge does there
      if (mode.name === "drift" || e.y > H - (mode.name === "blast" ? 24 : 130)) wantBar();
    } else if (e.kind === "leave") stage.pointer.in = false;
    if (e.kind === "down" && e.button === 0) {
      clickAt = now();
      const chip = hud.hit(e.x, e.y);
      if (chip) {
        if (chip === "leave") leave(); else switchTo(chip as ModeName);
        return;
      }
    }
    if (e.kind === "key" && !e.repeat) {
      const k = e.key.toLowerCase();
      if (e.key === "Escape") { if (mode.name === "drift") leave(); else switchTo("drift"); return; }
      if ((e.mods & 1) && k === "q") { desktop.quit(); return; }
      if (mode.name !== "hop") {
        if (k === "d") { switchTo("drift"); return; }
        if (k === "k") { switchTo("knock"); return; }
        if (k === "b") { switchTo("blast"); return; }
        if (k === "h" || e.key.startsWith("Arrow") || (e.key === " " && mode.name === "drift")) {
          switchTo("hop");
          if (e.key.startsWith("Arrow") || e.key === " ") mode.input(e);
          return;
        }
      } else if (k === "k" || k === "b") { switchTo(k === "k" ? "knock" : "blast"); return; }
      // an unbound key shows what the keys do; keys while playing Hop (or Blast's space) do not
      // cover the game
      if (mode.name !== "hop" && !(mode.name === "blast" && e.key === " ")) wantBar();
    }
    mode.input(e);
  });

  // ---- the real-screensaver mode (--idle <s>): wait hidden, show after that long without input
  let hidden = info.idle != null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  function scheduleIdleCheck() {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (!hidden) return;
      if (os.idleSeconds() >= (info.idle ?? 300)) wake();
      else scheduleIdleCheck();
    }, 2000);
  }
  /** --idle: the screen has been left alone long enough. Retake the still (the screen has changed
   *  since launch), replay the opening, show. */
  async function wake() {
    const still = !info.noCapture && os.captureAccess({ prompt: false }) ? await os.capture(0, { maxSize: 3840 }).catch(() => null) : null;
    if (still && assets.desktop) {
      (assets.desktop.image as ImageBitmap | undefined)?.close?.();
      assets.desktop.image = still;
      assets.desktop.needsUpdate = true;
    }
    // the shows (Drift, Blast) start over with their opening; a game goes back to Drift
    if (mode.name === "drift" || mode.name === "blast") { mode.exit(); mode.enter(new Map()); } else switchTo("drift");
    hidden = false;
    desktop.show(true);
    lastInput = now();
    kick();
  }
  if (hidden) scheduleIdleCheck();

  // ---- frames
  let fps = 0;
  function setFps(f: number) { if (f !== fps) { fps = f; desktop.setFps(f); } }
  let rafPending = false, lastT = now(), frames = 0, firstFrame = true;
  // JS time per frame (ms, summed): the simulation, the three.js render call, the whole frame
  const perf = { frames: 0, step: 0, render: 0, total: 0 };
  const startT = now();
  function kick() { if (!rafPending) { rafPending = true; lastT = now(); requestAnimationFrame(frame); } }
  const tmp = new THREE.Vector3();

  function frame() {
    rafPending = false;
    const t = now();
    const dt = Math.min(0.05, Math.max(0.001, (t - lastT) / 1000));
    lastT = t;
    const idle = (t - lastInput) / 1000;
    if (mode.name !== "drift" && mode.name !== "blast" && idle > IDLE_BACK_TO_DRIFT) switchTo("drift");
    if ((t - barAt) / 1000 > BAR_HIDE) bar.show(false, 2);
    if ((t - lastMouse) / 1000 > CURSOR_HIDE && !stage.pointer.down) setCursor(false);
    // fps: the resting screensaver runs slow; play runs smooth; Blast asks for the display's rate
    // while anything moves and drops to 30 when it all rests
    const playing = mode.name !== "drift" || (t - lastInput) / 1000 < 3;
    if (mode.name === "blast") setFps(Math.max(mode.fps, (t - lastInput) / 1000 < 3 ? 60 : 0));
    else setFps(playing ? 60 : mode.fps);

    const tStep = now();
    mode.step(dt, (t - startT) / 1000);
    perf.step += now() - tStep;

    // overlay content
    const st = mode.status();
    if (st) { status.draw(Math.max(360, st.length * 9 + 60), 36, { text: st }); status.show(true); } else status.show(false);
    const bn = (mode as Knock | Hop).banner ?? null;
    const since = (t - startT) / 1000;
    const intro = mode.name === "drift" && since > 0.9 && since < 5.4; // once the dissolve is under way
    if (bn) { banner.draw(900, 120, { text: bn }); banner.show(true, 8); }
    else if (intro) { banner.draw(900, 120, { text: T("Your Mac, remixed"), sub: `${assets.apps.length} ${T("apps")}` }); banner.show(true, 3); }
    else banner.show(false, 4);
    const floating = mode.name === "hop" ? (mode as Hop).floating : [];
    labels.forEach((p, i) => {
      const l = floating[i];
      if (!l) { p.show(false, 8); return; }
      tmp.set(l.x, l.y, 0).project(stage.camera);
      p.draw(Math.max(80, l.text.length * 8 + 30), 26, { text: l.text });
      p.place((tmp.x * 0.5 + 0.5) * W, (-tmp.y * 0.5 + 0.5) * H, 0.5, 1);
      p.show(true, 10);
    });
    if (demoCursor && mode.name !== "hop" && stage.pointer.in) {
      const ring = (t - clickAt) / 1000 / 0.45;
      cursorPanel.draw(96, 96, { ring: ring >= 0 && ring < 1 ? Math.round(ring * 40) / 40 : -1 });
      cursorPanel.place(stage.pointer.x, stage.pointer.y, 0.5, 0.5);
      cursorPanel.show(true, 30);
    } else cursorPanel.show(false, 12);
    hud.update(dt);

    const tRender = now();
    renderer.autoClear = true;
    renderer.render(stage.scene, stage.camera);
    if (hud.visible) { renderer.autoClear = false; renderer.render(hud.scene, hud.camera); }
    stopLoop(renderer);
    perf.render += now() - tRender;
    perf.total += now() - t;
    perf.frames++;
    frames++;
    if (firstFrame) {
      firstFrame = false;
      console.log(`[iconremix] first frame ${(now() - t0).toFixed(0)} ms after boot`);
    }
    if (!hidden) kick();
  }

  window.addEventListener("resize", () => {
    W = window.innerWidth; H = window.innerHeight;
    renderer.setSize(W, H, false);
    stage.resize(W, H);
    hud.resize(W, H);
    layoutHud();
  });
  onQuit(() => { /* nothing to save: scores are written as they happen */ });

  // ---- start
  const start = (info.mode as ModeName | null) ?? "drift";
  mode = modes[start in modes ? start : "drift"];
  mode.enter(new Map());
  layoutHud();
  desktop.setCursor(mode.name === "knock" ? "crosshair" : "default");
  setFps(mode.fps);
  kick();

  // test hooks (apps/iconremix/tests/*.js)
  (globalThis as any).__iconremix = {
    get mode() { return mode.name; }, switchTo, emit, stage, assets, modes, os,
    get frames() { return frames; },
    /** show a drawn pointer that follows the (scripted) mouse — for recordings */
    demoCursor(on: boolean) { demoCursor = on; },
    /** per-frame JS cost since the last call (ms) */
    perf() {
      const n = Math.max(1, perf.frames);
      const r = { frames: perf.frames, step: perf.step / n, render: perf.render / n, total: perf.total / n, mode: mode.name, objects: stage.scene.children.length };
      perf.frames = 0; perf.step = 0; perf.render = 0; perf.total = 0;
      return r;
    },
    shot: (path: string) => sys.shot(path),
  };
}

main().catch((e) => {
  console.error(`[iconremix] ${e?.stack ?? e}`);
  sys.exit(1);
});
