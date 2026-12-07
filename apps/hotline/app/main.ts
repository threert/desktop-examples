// ThreeRT Hotline — the app: a phone booth on your desktop with a coding agent inside.
//
// Energy rule: nothing requests a frame unless something on screen changes. The robot's idle
// life is a sparse schedule of short gestures (a blink, a glance) on timers; between them the
// page asks for no frames and the host sleeps. Long states (typing, talking, listening) animate
// at the host's fps cap; hidden windows schedule nothing at all.
import * as THREE from "three/webgpu";
import { Agents, Conversation } from "./agent.ts";
import { Hud, type Panel } from "./hud.ts";
import { damp, smooth } from "./kit.ts";
import { native, sys } from "./native.ts";
import { placeSlider } from "./room.ts";
import type { Mood } from "./robot.ts";
import { buildStage, HOME_VIEW, VIEW_LIMITS, type View } from "./stage.ts";
import type { App, Config, Lang, Mode } from "./types.ts";
import { buildUi } from "./ui.ts";

const info = native.info();
(globalThis as any).__hotlineHome = info.home;
const isZh = (l: string) => l.toLowerCase().startsWith("zh");
const now = () => performance.now();

function defaults(): Config {
  const zh = isZh(info.locale);
  return {
    v: 1, onboarded: false, agent: null, cwd: null, permission: "edit", voice: true,
    voiceLocale: zh ? "zh-CN" : "en-US", lang: zh ? "zh" : "en", sessionId: null, model: null, leaves: 0, fps: 30, antialias: true, onTop: true, view: null,
    dial: zh
      ? ["这个仓库现在什么状态？", "跑一下测试，告诉我哪里挂了", "总结一下今天改了什么", "帮我 review 还没提交的改动", "讲讲这个项目的结构", "写个好的 commit message 并提交"]
      : ["What's the state of this repo?", "Run the tests and tell me what fails", "Summarize what changed today", "Review my uncommitted changes", "Explain how this project is laid out", "Commit with a good message"],
  };
}

function loadConfig(): Config {
  const d = defaults();
  try {
    const s = native.readConfig();
    if (s) return { ...d, ...JSON.parse(s) };
  } catch { /* fresh start */ }
  return d;
}

async function main() {
  const cfg = loadConfig();
  const stage = await buildStage(cfg.lang, { antialias: cfg.antialias });
  const hud = new Hud(window.devicePixelRatio || 1);
  hud.resize(stage.layout.w, stage.layout.h);
  const agents = new Agents();
  agents.load();

  const app: App = {
    cfg, stage, agents, convo: null, mode: null, tab: 0, step: 0,
    draft: { agent: null, cwd: null, permission: "edit", voice: true, lang: cfg.lang, resume: true },
    workspaces: [],
    cab: { for: "", entries: [], git: "", memory: [], sessions: [] },
    input: { open: false, text: "", preedit: "", focused: false, caret: true },
    bubble: { title: "", text: "", until: 0, sticky: false },
    call: { active: false, listening: false, partial: "", speaking: false, level: 0, thinking: false },
    dnd: false,
    hoverPick: null,
    tr: (zh, en) => (app.cfg.lang === "zh" ? zh : en),
    setMode, saveConfig, send, ui: onUi, dirty: () => wake(),
  };
  const ui = buildUi(app, hud);
  const { shell, room, robot } = stage;

  // ------------------------------------------------------------------ frame governor
  let rafPending = false;
  let animUntil = 0;
  let lastT = now() / 1000;
  let visible = true;
  let focused = true;
  let lift = 0, liftTarget = 0;
  let night = cfg.onboarded ? 0 : 1, nightTarget = night;
  let ringT = -1;
  let attention = false;
  let shadowTick = 0;
  let firstShadow = true;
  let firstFrame = true;
  let holdTimer = 0;
  let stepViewRef: (dt: number) => boolean = () => false;
  let lastPointer = { x: 0, y: 0 };
  let caretOn = true;
  let caretTimer = 0;
  const prof = { frames: 0, total: 0, robot: 0, hud: 0, render: 0, crt: 0, since: now() };
  const drawerTarget = [0, 0, 0, 0];
  const drawerCur = [0, 0, 0, 0];
  let happyUntil = 0, errorUntil = 0;
  let sliderT = -1;

  function wake(ms = 0) {
    animUntil = Math.max(animUntil, now() + ms);
    if (!rafPending && visible) { rafPending = true; requestAnimationFrame(frame); }
  }

  function frame() {
    rafPending = false;
    const t = now() / 1000;
    const dt = Math.min(0.1, Math.max(0.001, t - lastT));
    lastT = t;
    let moving = false;

    const p0 = now();
    if (stepViewRef(dt)) moving = true;
    robot.setMood(currentMood());
    moving = robot.update(t, dt) || moving;
    prof.robot += now() - p0;
    if (!moving && robot.nextAt > t) { clearTimeout(holdTimer); holdTimer = setTimeout(() => wake(), (robot.nextAt - t) * 1000 + 5) as unknown as number; }

    // handset lift / ring
    lift = damp(lift, liftTarget, 7, dt);
    if (Math.abs(lift - liftTarget) > 0.002) moving = true;
    if (ringT >= 0) {
      ringT += dt / 0.7;
      shell.ring(Math.min(1, ringT));
      if (ringT >= 1) ringT = -1; else moving = true;
    } else shell.poseHandset(lift, lift > 0.01 ? t : 0);
    if (shell.update(t, dt)) moving = true;
    if (lift > 0.01) moving = true;

    // lights
    night = damp(night, nightTarget, 3, dt);
    if (Math.abs(night - nightTarget) > 0.003) moving = true;
    stage.setNight(night);

    // drawers
    room.drawers.forEach((d, i) => {
      drawerCur[i] = damp(drawerCur[i], drawerTarget[i], 10, dt);
      d.position.z = d.userData.closedZ + drawerCur[i] * 2.8;
      if (Math.abs(drawerCur[i] - drawerTarget[i]) > 0.002) moving = true;
    });

    // console sliders twitch while the agent works
    if (sliderT >= 0 || app.convo?.busy) {
      sliderT = sliderT < 0 ? 0 : sliderT + dt;
      room.sliders.forEach((s, i) => {
        const u = 0.5 + 0.4 * Math.sin(t * (0.7 + i * 0.31) + i * 1.7);
        s.userData.u = damp(s.userData.u, u, 2, dt);
        placeSlider(s, i, s.userData.u);
      });
      if (sliderT > 1.0 && !app.convo?.busy) sliderT = -1; else moving = true;
    }

    moving = updateLights(t) || moving;

    // speech bubble expiry
    if (app.bubble.until && now() > app.bubble.until && !app.bubble.sticky) { app.bubble.until = 0; app.bubble.text = ""; }
    app.input.caret = caretOn;
    ui.bubble.show(!!app.bubble.text && (app.mode === null || app.mode === "menu"));
    const p1 = now();
    ui.layout();
    hud.update();
    prof.hud += now() - p1;
    const p2 = now();

    // shadows: the static room doesn't need a new shadow map every frame
    stage.key.shadow.autoUpdate = false;
    if (firstShadow || (moving && ++shadowTick % 3 === 0) || (!moving && animUntil <= now())) { stage.key.shadow.needsUpdate = true; firstShadow = false; }

    stage.renderer.autoClear = true;
    stage.renderer.render(stage.scene, stage.camera);
    if (hud.anyVisible()) {
      stage.renderer.autoClear = false;
      stage.renderer.render(hud.scene, hud.camera);
    }
    // three.js r187's WebGPURenderer.render() (re)starts an internal requestAnimationFrame loop
    // that never ends — an idle page would wake every vsync forever. Its per-frame bookkeeping
    // already ran inside render(); stop the loop so frames happen only when we ask for them.
    (stage.renderer as any)._animation?.stop();
    prof.render += now() - p2;
    prof.frames++;
    prof.total += now() - p0;
    if (info.bench && now() - prof.since > 5000) {
      const f = Math.max(1, prof.frames);
      console.log(`[hotline] prof ${prof.frames} frames/5s · ms/frame: total ${(prof.total / f).toFixed(2)} robot ${(prof.robot / f).toFixed(2)} hud ${(prof.hud / f).toFixed(2)} render ${(prof.render / f).toFixed(2)} · crt ${prof.crt.toFixed(1)}ms`);
      Object.assign(prof, { frames: 0, total: 0, robot: 0, hud: 0, render: 0, crt: 0, since: now() });
    }

    // measurement only: "naive" renders every frame like a game loop (what most widgets do)
    if (info.bench === "naive") moving = true;
    if (firstFrame) { firstFrame = false; console.log(`[hotline] first-frame-epoch ${Date.now()} backend=${(stage.renderer as any).backend?.isWebGPUBackend ? "webgpu" : "webgl2"}`); }
    if (moving || now() < animUntil) { rafPending = true; requestAnimationFrame(frame); }
  }

  function updateLights(t: number): boolean {
    const c = app.convo;
    let anim = false;
    // the side status light
    const m = shell.ledMat;
    let col = 0x26d468, k = 1.1;
    if (app.dnd) { col = 0x223322; k = 0.0; }
    else if (!app.cfg.onboarded) { col = 0x26d468; k = 0.4 + 0.9 * (Math.sin(t * 6) > 0 ? 1 : 0); anim = true; }
    else if (app.call.listening) { col = 0x3fa0ff; k = 1.3; }
    else if (c?.status === "error" || now() < errorUntil) { col = 0xff4a3a; k = 1.2; }
    else if (c?.busy) { col = 0xffb020; k = 0.7 + 0.6 * (0.5 + 0.5 * Math.sin(t * 5)); anim = true; }
    else if (attention) { col = 0x26d468; k = Math.sin(t * 4) > 0 ? 1.6 : 0.2; anim = true; }
    if (m) { m.color.setHex(col); m.emissive.setHex(col); m.emissiveIntensity = k; }
    // console status blocks
    room.leds.forEach((l, i) => {
      let on = 0;
      if (app.dnd || night > 0.5) on = 0;
      else if (c?.busy) on = Math.floor(t * 8) % 4 === i ? 2.2 : 0.35;
      else if (c?.status === "error") { on = i === 3 ? (Math.sin(t * 8) > 0 ? 2 : 0) : 0.2; l.emissive.setHex(i === 3 ? 0xff3b30 : 0x41e07e); }
      else on = i === 0 ? 1.8 : 0.35;
      l.emissiveIntensity = on;
    });
    return anim;
  }

  function currentMood(): Mood {
    if (app.dnd) return "dnd";
    if (!app.cfg.onboarded) return app.mode === "onboard" ? (app.step === 0 ? "hello" : "idle") : "sleep";
    if (app.call.listening) return "listen";
    if (app.call.speaking) return "talk";
    const c = app.convo;
    if (c) {
      if (c.status === "starting" || c.status === "thinking") return "think";
      if (c.status === "working") return "work";
      if (c.status === "writing") return "write";
      if (c.status === "error" || now() < errorUntil) return "error";
    }
    if (attention) return "alert";
    if (now() < happyUntil) return "happy";
    return "idle";
  }

  // idle life: a sparse schedule of tiny gestures (seeded when measuring, so runs compare)
  let idleTimer = 0;
  let seed = 12345;
  const rand = info.bench ? () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; } : Math.random;
  function scheduleIdle() {
    clearTimeout(idleTimer);
    if (!visible) return;
    idleTimer = setTimeout(() => {
      const mood = currentMood();
      if (mood === "idle") {
        const r = rand();
        if (r < 0.7) { robot.blink(); wake(200); }
        else if (r < 0.95) { robot.glance(rand() < 0.5 ? -1 : 1); wake(); }
        else { sliderT = 0; wake(1200); }
      } else if (!app.cfg.onboarded && app.mode !== "onboard") {
        if (shell.hasHandset) { ringT = 0; wake(800); } else wake(800);
      }
      scheduleIdle();
    }, (!app.cfg.onboarded ? 3800 : 2600 + rand() * 5200)) as unknown as number;
  }

  // ------------------------------------------------------------------ config & conversation
  function saveConfig() { native.writeConfig(JSON.stringify(app.cfg, null, 2)); }

  function connect() {
    const c = app.cfg;
    if (!c.agent || !c.cwd) { app.convo = null; return; }
    const convo = new Conversation(agents, c.agent, c.cwd, c.sessionId, c.permission, c.model);
    convo.onChange = () => { refreshCrt(); updateBubbleFromConvo(); ui.side.dirty = app.mode === "transcript" || ui.side.dirty; wake(200); };
    convo.onSession = (id) => { app.cfg.sessionId = id; saveConfig(); };
    convo.onDone = (r) => {
      if (r.ok) { app.cfg.leaves += 1; room.setPlant(app.cfg.leaves); saveConfig(); happyUntil = now() + 2600; }
      else if (convo.error) errorUntil = now() + 5000;
      const text = r.text || (r.ok ? app.tr("搞定了。", "Done.") : app.tr("没成功。", "That didn't work."));
      say(text, app.tr(r.ok ? "回复" : "出了点问题", r.ok ? "Reply" : "Something went wrong"), 14000);
      if (!focused || !visible) {
        attention = true;
        native.notify(agents.get(app.cfg.agent)?.name ?? "Hotline", text.split("\n")[0].slice(0, 180));
      }
      if (r.via === "voice" && app.call.active && app.cfg.voice) speak(text);
      if (app.mode === "cabinet") loadCabinet(true);
      wake(2800);
    };
    app.convo = convo;
    convo.loadHistory();
    refreshCrt();
  }

  function send(text: string, via: "text" | "voice" = "text") {
    if (!app.convo) { setMode("onboard"); return; }
    attention = false;
    if (!app.convo.send(text, via)) { say(app.tr("它还在忙上一件事——点底座上的按钮可以挂断。", "Still busy with the last one — the button on the base hangs up."), "", 5000); return; }
    say(text, app.tr("你说", "You said"), 2500);
    wake(400);
  }

  function say(text: string, title = "", ms = 9000, sticky = false) {
    app.bubble.text = text.length > 600 ? text.slice(0, 600) + "…" : text;
    app.bubble.title = title;
    app.bubble.until = ms ? now() + ms : 0;
    app.bubble.sticky = sticky;
    ui.bubble.dirty = true;
    wake(ms ? Math.min(ms, 600) : 400);
    if (ms) setTimeout(() => wake(50), ms + 50);
  }

  const STATUS = (s: string) => ({
    starting: app.tr("接通中…", "Dialing…"), thinking: app.tr("在想…", "Thinking…"), working: app.tr("在干活…", "Working…"),
    writing: app.tr("在回话…", "Answering…"), error: app.tr("出错了", "Error"), idle: "",
  } as Record<string, string>)[s] ?? s;

  let bubbleTimer = 0;
  function updateBubbleFromConvo() {
    const c = app.convo;
    if (!c || !c.busy) return;
    clearTimeout(bubbleTimer);
    bubbleTimer = setTimeout(() => {
      if (!c.busy || app.call.listening) return;
      const tail = c.streaming ? c.streaming.slice(-260) : c.detail || "…";
      say(tail, STATUS(c.status), 0, true);
    }, 120) as unknown as number;
  }

  let crtTimer = 0;
  function refreshCrt() {
    clearTimeout(crtTimer);
    crtTimer = setTimeout(() => {
      const c = app.convo;
      const a = agents.get(app.cfg.agent);
      const lines: string[] = [];
      for (const l of (c?.lines ?? []).slice(-12)) {
        if (l.role === "tool") lines.push("› " + l.text);
        else if (l.role === "user") lines.push("> " + l.text.replace(/\s+/g, " "));
        else lines.push(l.text.replace(/\s+/g, " "));
      }
      if (c?.busy) lines.push(`… ${STATUS(c.status)} ${c.detail ?? ""}`);
      const title = `${(a?.name ?? "HOTLINE").toUpperCase()} · ${(app.cfg.cwd ?? "").split("/").pop() ?? ""}`;
      const pc = now();
      room.crt.draw(lines.length ? lines : [app.tr("线路空闲。", "Line is idle.")], title, app.cfg.onboarded && !app.dnd);
      prof.crt += now() - pc;
      wake(60);
    }, 150) as unknown as number;
  }

  // ------------------------------------------------------------------ the cabinet's contents
  function loadCabinet(force = false) {
    const key = `${app.cfg.agent}|${app.cfg.cwd}`;
    if (!force && app.cab.for === key) return;
    app.cab.for = key;
    const cwd = app.cfg.cwd, id = app.cfg.agent;
    if (!cwd || !id) return;
    app.cab.entries = (native.listDir(cwd, 300) ?? []).filter((e) => e.name !== ".git" && e.name !== ".DS_Store");
    app.cab.memory = agents.call(id, "memory", cwd) ?? [];
    app.cab.sessions = agents.call(id, "sessions", cwd, 40) ?? [];
    app.cab.git = "";
    native.run("git", "git", ["-C", cwd, "status", "--porcelain=v1", "-b"], cwd);
    ui.side.dirty = true;
  }

  function loadDraftContext() {
    const d = app.draft;
    if (!d.agent || !d.cwd) return;
    app.cab.memory = agents.call(d.agent, "memory", d.cwd) ?? [];
    app.cab.sessions = agents.call(d.agent, "sessions", d.cwd, 10) ?? [];
    app.cab.for = "";
    d.resume = app.cab.sessions.length > 0;
  }

  function workspacesFor(agentId: string | null) {
    const seen = new Set<string>();
    const out: { path: string; updated: number }[] = [];
    const ids = [agentId, ...agents.list.filter((a) => a.installed).map((a) => a.id)].filter(Boolean) as string[];
    for (const id of ids) {
      for (const w of agents.call<{ path: string; updated: number }[]>(id, "recentWorkspaces", 8) ?? []) {
        if (!seen.has(w.path)) { seen.add(w.path); out.push(w); }
      }
      if (out.length >= 8) break;
    }
    return out.sort((a, b) => b.updated - a.updated).slice(0, 10);
  }

  // ------------------------------------------------------------------ modes
  function setMode(m: Mode, tab?: number) {
    if (m === "onboard" && app.mode !== "onboard") {
      const first = agents.list.find((a) => a.installed && a.id !== "demo") ?? agents.get("demo");
      app.step = 0;
      app.draft = {
        agent: app.cfg.agent ?? first?.id ?? null, cwd: app.cfg.cwd, permission: app.cfg.permission,
        voice: app.cfg.voice && native.voiceAvailable(), lang: app.cfg.lang, resume: true,
      };
      app.workspaces = workspacesFor(app.draft.agent);
      if (!app.draft.cwd) app.draft.cwd = app.workspaces[0]?.path ?? null;
      nightTarget = 0;
      app.bubble.text = "";
    }
    app.mode = m;
    if (tab !== undefined) app.tab = tab;
    ui.side.scroll = 0;
    (ui.side as any)._stick = true;
    ui.side.show(m !== null && m !== "menu");
    ui.menu.show(m === "menu");
    if (m === "cabinet") loadCabinet();
    for (let i = 0; i < 4; i++) drawerTarget[i] = m === "cabinet" && app.tab === i ? 1 : 0;
    ui.side.dirty = true;
    wake(500);
  }

  function finishOnboarding() {
    const d = app.draft;
    const resume = d.resume && app.cab.sessions[0] ? app.cab.sessions[0].id : null;
    const changed = d.agent !== app.cfg.agent || d.cwd !== app.cfg.cwd;
    Object.assign(app.cfg, { agent: d.agent, cwd: d.cwd, permission: d.permission, voice: d.voice, lang: d.lang, onboarded: true });
    app.cfg.voiceLocale = d.lang === "zh" ? "zh-CN" : "en-US";
    app.cfg.sessionId = resume ?? (changed ? null : app.cfg.sessionId);
    if (!d.resume) app.cfg.sessionId = null;
    saveConfig();
    connect();
    setMode(null);
    happyUntil = now() + 3000;
    robot.bounce();
    const a = agents.get(app.cfg.agent);
    const hello = app.tr(
      shell.hasHandset
        ? `接通啦！我是住在这里的 ${a?.name ?? "助手"}，在 ${(app.cfg.cwd ?? "").split("/").pop()} 干活。拿起听筒说话，或者点我打字。`
        : `编辑部开工！我是 ${a?.name ?? "助手"}，负责 ${(app.cfg.cwd ?? "").split("/").pop()}。敲键盘写稿，拉回车杆发给我。`,
      shell.hasHandset
        ? `Connected! I'm ${a?.name ?? "your agent"}, working in ${(app.cfg.cwd ?? "").split("/").pop()}. Pick up the handset to talk, or click me to type.`
        : `Newsroom's open! I'm ${a?.name ?? "your agent"} on the ${(app.cfg.cwd ?? "").split("/").pop()} desk. Type on the keys, pull the lever to send.`,
    );
    say(hello, "Hotline", 12000);
    if (app.cfg.voice && !info.headless) speak(hello.split(/[。.!！]/)[0]);
    refreshCrt();
  }

  // ------------------------------------------------------------------ voice: the handset
  let silenceTimer = 0;
  let emptyFinals = 0;
  function startCall() {
    if (!app.cfg.onboarded) { setMode("onboard"); return; }
    if (!app.cfg.voice || !native.voiceAvailable()) { openInput(); say(app.tr("听筒语音没开，先打字吧（控制台里可以打开）。", "Voice is off — type instead (turn it on at the console)."), "", 6000); return; }
    app.call.active = true;
    app.call.partial = "";
    emptyFinals = 0;
    liftTarget = 1;
    attention = false;
    native.voiceHush();
    listen();
    wake(800);
  }
  function listen() {
    app.call.listening = true;
    app.call.partial = "";
    native.voiceListen(app.cfg.voiceLocale);
    say(app.tr("在听，你说…", "I'm listening…"), app.tr("通话中", "On the line"), 0, true);
    ui.input.dirty = true;
  }
  function endCall() {
    app.call.active = false;
    app.call.listening = false;
    app.call.speaking = false;
    clearTimeout(silenceTimer);
    native.voiceCancel();
    native.voiceHush();
    liftTarget = 0;
    if (app.bubble.sticky && !app.convo?.busy) { app.bubble.sticky = false; app.bubble.until = now() + 1500; }
    ui.input.dirty = true;
    wake(1200);
  }
  function speak(text: string) {
    const clean = text.replace(/```[\s\S]*?```/g, app.tr("（代码略）", "(code)")).replace(/[`*_#>|]/g, "").replace(/\[(.*?)\]\(.*?\)/g, "$1").replace(/\s+/g, " ").trim();
    const parts = clean.match(/[^。！？.!?]+[。！？.!?]?/g) ?? [clean];
    let out = "";
    for (const p of parts) { if ((out + p).length > 260) break; out += p; }
    native.voiceSay(out || clean.slice(0, 260), app.cfg.voiceLocale);
  }
  (globalThis as any).__desktop_event = (kind: string, ev: any) => {
    if (kind === "voice") onVoice(ev);
    else if (kind === "folder") onFolder(ev?.path ?? null);
    else if (kind === "run" && ev?.tag === "git") {
      const lines = String(ev.stdout ?? "").split("\n").filter(Boolean);
      if (ev.code === 0 && lines.length) {
        const branch = lines[0].replace(/^## /, "").split("...")[0];
        const n = lines.length - 1;
        app.cab.git = `⎇ ${branch} · ${n ? app.tr(`${n} 处改动`, `${n} changed`) : app.tr("干净", "clean")}`;
      } else app.cab.git = "";
      ui.side.dirty = true;
      wake(50);
    }
  };
  function onVoice(ev: any) {
    switch (ev?.ev) {
      case "listening": app.call.listening = true; break;
      case "level":
        app.call.level = ev.rms ?? 0;
        if (app.call.listening) { ui.input.dirty = true; wake(80); }
        return;
      case "partial":
        app.call.partial = ev.text ?? "";
        say(app.call.partial || "…", app.tr("在听", "Listening"), 0, true);
        clearTimeout(silenceTimer);
        silenceTimer = setTimeout(() => native.voiceStop(), 1500) as unknown as number;
        ui.input.dirty = true;
        break;
      case "final": {
        clearTimeout(silenceTimer);
        app.call.listening = false;
        const text = String(ev.text ?? "").trim();
        if (!app.call.active) break;
        if (text) { emptyFinals = 0; send(text, "voice"); }
        else if (++emptyFinals >= 2) { say(app.tr("没听清，先挂了。", "Didn't catch that — hanging up."), "", 4000); endCall(); }
        else setTimeout(() => app.call.active && listen(), 300);
        ui.input.dirty = true;
        break;
      }
      case "say-start": app.call.speaking = true; robot.talkLevel = 1; break;
      case "say-word": robot.talkLevel = 1; break;
      case "say-end":
        app.call.speaking = false;
        robot.talkLevel = 0;
        if (app.call.active && !app.convo?.busy) setTimeout(() => app.call.active && !app.call.listening && listen(), 400);
        break;
      case "error":
        say(String(ev.message ?? "voice error"), app.tr("听筒", "Handset"), 9000);
        if (app.call.active) endCall();
        break;
      case "exit":
        app.call.listening = false; app.call.speaking = false;
        break;
    }
    wake(300);
  }

  function onFolder(path: string | null) {
    if (!path) return;
    if (app.mode === "onboard") {
      app.draft.cwd = path;
      if (!app.workspaces.some((w) => w.path === path)) app.workspaces.unshift({ path, updated: Date.now() });
    } else {
      app.cfg.cwd = path;
      app.cfg.sessionId = null;
      saveConfig();
      connect();
      loadCabinet(true);
      say(app.tr(`搬到 ${path.split("/").pop()} 了。`, `Moved into ${path.split("/").pop()}.`), "", 5000);
    }
    ui.side.dirty = true;
    wake(200);
  }

  // ------------------------------------------------------------------ text input
  function openInput(seed = "") {
    if (!app.cfg.onboarded) { setMode("onboard"); return; }
    app.input.open = true;
    app.input.text += seed;
    ui.input.show(true);
    ui.input.dirty = true;
    native.focus();
    focused = true;
    caretOn = true;
    updateCaretTimer();
    wake(300);
  }
  function closeInput() {
    app.input.open = false;
    app.input.preedit = "";
    ui.input.show(app.call.listening);
    updateCaretTimer();
    wake(200);
  }
  /** the caret blinks only while you can type (input open, window focused, on screen) */
  function updateCaretTimer() {
    const want = app.input.open && focused && visible;
    app.input.focused = want;
    if (want && !caretTimer) {
      caretTimer = setInterval(() => { caretOn = !caretOn; ui.input.dirty = true; wake(); }, 530) as unknown as number;
    } else if (!want && caretTimer) { clearInterval(caretTimer); caretTimer = 0; caretOn = true; }
    ui.input.dirty = true;
  }

  // ------------------------------------------------------------------ clicks on things
  const HINTS: Record<string, [string, string]> = {
    handset: ["听筒 · 拿起来说话", "Handset · pick up to talk"],
    hangup: ["挂断 · 停下当前任务", "Hang up · stop the current task"],
    cabinet: ["文件柜 · 工作区 / 记忆 / 会话", "Cabinet · workspace / memory / sessions"],
    "drawer:0": ["抽屉 1 · 工作区", "Drawer 1 · workspace"],
    "drawer:1": ["抽屉 2 · 记忆", "Drawer 2 · memory"],
    "drawer:2": ["抽屉 3 · 会话", "Drawer 3 · sessions"],
    "drawer:3": ["抽屉 4 · 助手插件", "Drawer 4 · agent plugins"],
    crt: ["显示器 · 通话记录", "Monitor · call log"],
    console: ["控制台 · 设置", "Console · settings"],
    keypad: ["快捷拨号", "Speed dial"],
    plant: ["小盆栽 · 每完成一件事长一片叶子", "Plant · grows a leaf per finished task"],
    led: ["状态灯 · 点一下勿扰", "Status light · click for do-not-disturb"],
    door: ["侧门 · 换个工作区", "Side door · switch workspace"],
    robot: ["小机器人 · 点我打字", "The agent · click to type"],
    keyboard: ["键盘 · 打字给它", "Keyboard · type to it"],
    desk: ["书桌 · 打字给它", "Desk · type to it"],
    poster: ["守则 · 记忆文件", "House rules · memory files"],
  };

  Object.assign(HINTS, shell.hints);
  if (!shell.hasHandset) delete HINTS.handset;

  function onPick(kind: string) {
    if (!app.cfg.onboarded && kind !== "body") { setMode("onboard"); return; }
    if (app.dnd && kind !== "led") { app.dnd = false; refreshCrt(); }
    attention = false;
    if (kind.startsWith("drawer:")) { const i = Number(kind.split(":")[1]); app.tab = i; setMode("cabinet", i); return; }
    const act = shell.press(kind);
    if (act) {
      switch (act.kind) {
        case "dial": {
          // a digit on the dial is a speed-dial prompt: it lands in the input bar (Enter sends)
          const prompt = act.digit > 0 ? app.cfg.dial[act.digit - 1] : undefined;
          if (prompt) { setTimeout(() => { openInput(); app.input.text = prompt; ui.input.dirty = true; say(app.tr(`拨了 ${act.digit}：回车就发出去`, `Dialed ${act.digit} — press Enter to send`), "", 3500); }, 900); }
          else setTimeout(() => setMode("dial"), 900);
          wake(1100);
          return;
        }
        case "send": if (app.input.open && app.input.text.trim()) submitInput(); else openInput(); return;
        case "type": openInput(); return;
        case "hangup": kind = "hangup"; break;
        case "transcript": setMode("transcript"); return;
        case "memory": setMode("cabinet", 1); return;
        case "dnd": kind = "led"; break;
      }
    }
    switch (kind) {
      case "handset": app.call.active ? endCall() : startCall(); break;
      case "hangup":
        if (app.convo?.busy) { app.convo.cancel(); say(app.tr("挂断了。", "Hung up."), "", 3000); }
        if (app.call.active) endCall();
        robot.bounce();
        break;
      case "cabinet": setMode(app.mode === "cabinet" ? null : "cabinet", app.tab); break;
      case "crt": setMode(app.mode === "transcript" ? null : "transcript"); break;
      case "console": setMode(app.mode === "settings" ? null : "settings"); break;
      case "keypad": setMode(app.mode === "dial" ? null : "dial"); break;
      case "plant": say(app.tr(`已经完成 ${app.cfg.leaves} 件事了 🌱`, `${app.cfg.leaves} tasks done so far 🌱`), "", 4000); break;
      case "led":
        app.dnd = !app.dnd;
        if (app.dnd) { endCall(); setMode(null); }
        say(app.dnd ? app.tr("勿扰中。点绿灯叫醒我。", "Do not disturb. Click the light to wake me.") : app.tr("我醒啦。", "I'm awake."), "", 3500);
        refreshCrt();
        break;
      case "door": native.pickFolder(app.tr("让助手搬去哪个工作区？", "Which workspace should the agent move into?")); break;
      case "poster": setMode("cabinet", 1); break;
      case "robot": robot.bounce(); openInput(); break;
      case "keyboard": case "desk": openInput(); break;
    }
    wake(600);
  }

  function onUi(id: string, data?: unknown) {
    const d = app.draft;
    if (id === "close") { setMode(null); return; }
    if (id === "bubble") { app.bubble.text = ""; app.bubble.sticky = false; setMode("transcript"); return; }
    if (id.startsWith("tab:")) { setMode("cabinet", data as number); return; }
    // onboarding
    if (id === "ob:next") {
      if (app.step === 1) app.workspaces = workspacesFor(d.agent);
      if (app.step === 3) loadDraftContext();
      if (app.step === 4) { finishOnboarding(); return; }
      app.step++;
    } else if (id === "ob:back") app.step = Math.max(0, app.step - 1);
    else if (id.startsWith("ob:agent:")) { const a = data as { id: string; installed: boolean }; if (a.installed) d.agent = a.id; }
    else if (id.startsWith("ob:cwd:")) d.cwd = (data as { path: string }).path;
    else if (id === "ob:pick") native.pickFolder(app.tr("选一个工作区", "Choose a workspace"));
    else if (id.startsWith("ob:perm:")) d.permission = data as Config["permission"];
    else if (id === "ob:voice") d.voice = !d.voice;
    else if (id === "ob:lang") { d.lang = d.lang === "zh" ? "en" : "zh"; app.cfg.lang = d.lang as Lang; }
    else if (id.startsWith("ob:resume:")) d.resume = data === "resume";
    // cabinet
    else if (id.startsWith("cab:entry:")) { const e = data as { name: string }; native.open(`${app.cfg.cwd}/${e.name}`, true); }
    else if (id === "cab:finder") native.open(app.cfg.cwd ?? "~");
    else if (id === "cab:pick") native.pickFolder(app.tr("让助手搬去哪个工作区？", "Which workspace should the agent move into?"));
    else if (id.startsWith("cab:mem:")) native.open((data as { path: string }).path);
    else if (id === "cab:mem-new") {
      const name = app.cfg.agent === "codex" ? "AGENTS.md" : "CLAUDE.md";
      const path = `${app.cfg.cwd}/${name}`;
      if (!native.stat(path)) native.writeText(path, `# ${(app.cfg.cwd ?? "").split("/").pop()}\n\n${app.tr("写给助手的长期记忆：项目约定、常用命令、注意事项。", "Long-term notes for the agent: conventions, common commands, gotchas.")}\n`);
      native.open(path);
      loadCabinet(true);
    } else if (id.startsWith("cab:sess:")) {
      const s = data as { id: string; title: string };
      app.cfg.sessionId = s.id; saveConfig(); connect();
      say(app.tr(`接上了：${s.title}`, `Resumed: ${s.title}`), "", 5000);
      setMode("transcript");
      return;
    } else if (id === "cab:new" || id === "tr:new") {
      app.convo?.newSession(); app.cfg.sessionId = null; saveConfig(); refreshCrt();
      say(app.tr("新会话，白纸一张。", "New session, clean slate."), "", 3000);
    } else if (id.startsWith("cab:agent:")) {
      const a = data as { id: string; installed: boolean; name: string };
      if (!a.installed) say(app.tr(`${a.name} 还没装。`, `${a.name} isn't installed.`), "", 4000);
      else if (a.id !== app.cfg.agent) {
        app.convo?.cancel();
        app.cfg.agent = a.id; app.cfg.sessionId = null; saveConfig(); connect(); loadCabinet(true);
        say(app.tr(`换成 ${a.name} 接线了。`, `${a.name} is on the line now.`), "", 4000);
      }
    } else if (id === "cab:plugins") native.open(`${info.dataDir}/plugins`);
    // transcript
    else if (id === "tr:type") openInput();
    else if (id === "tr:cancel") app.convo?.cancel();
    // settings
    else if (id === "set:agent") setMode("cabinet", 3);
    else if (id === "set:cwd") native.pickFolder(app.tr("让助手搬去哪个工作区？", "Which workspace should the agent move into?"));
    else if (id === "set:perm") {
      const order = ["read", "edit", "full"] as const;
      app.cfg.permission = order[(order.indexOf(app.cfg.permission) + 1) % 3];
      if (app.convo) app.convo.permission = app.cfg.permission;
      saveConfig();
    } else if (id === "set:voice") { app.cfg.voice = !app.cfg.voice; if (!app.cfg.voice) endCall(); saveConfig(); }
    else if (id === "set:lang") { app.cfg.lang = app.cfg.lang === "zh" ? "en" : "zh"; app.cfg.voiceLocale = app.cfg.lang === "zh" ? "zh-CN" : "en-US"; saveConfig(); refreshCrt(); }
    else if (id === "set:fps") { app.cfg.fps = app.cfg.fps >= 30 ? 20 : app.cfg.fps >= 20 ? 12 : 30; native.setFps(app.cfg.fps); saveConfig(); }
    else if (id === "set:dnd") onPick("led");
    else if (id === "set:ontop") { app.cfg.onTop = !app.cfg.onTop; native.setOnTop?.(app.cfg.onTop); saveConfig(); }
    else if (id === "set:onboard") { app.mode = null; setMode("onboard"); }
    else if (id === "set:quit") native.quit();
    // speed dial
    else if (id.startsWith("dial:")) { setMode(null); send(String(data)); }
    // input bar
    else if (id === "in:send") submitInput();
    else if (id === "in:field") native.focus();
    // context menu
    else if (id.startsWith("m:")) {
      setMode(null);
      if (id === "m:talk") app.call.active ? endCall() : startCall();
      else if (id === "m:type") openInput();
      else if (id === "m:log") setMode("transcript");
      else if (id === "m:cabinet") setMode("cabinet", app.tab);
      else if (id === "m:settings") setMode("settings");
      else if (id === "m:dnd") onPick("led");
      else if (id === "m:home") homeView();
      else if (id === "m:ontop") { app.cfg.onTop = !app.cfg.onTop; native.setOnTop?.(app.cfg.onTop); saveConfig(); }
      else if (id === "m:quit") native.quit();
    }
    ui.side.dirty = true;
    wake(300);
  }

  function submitInput() {
    const text = (app.input.text + app.input.preedit).trim();
    app.input.text = "";
    app.input.preedit = "";
    ui.input.dirty = true;
    if (text) send(text, "text");
    closeInput();
  }

  // ------------------------------------------------------------------ pointer & keyboard
  const raycaster = new THREE.Raycaster();
  const pickTargets = [shell.group, stage.interior];
  function raycast(x: number, y: number) {
    raycaster.setFromCamera(stage.ndc(x, y), stage.camera);
    return raycaster.intersectObjects(pickTargets, true);
  }
  function pickAt(x: number, y: number): string | null {
    for (const h of raycast(x, y)) {
      if (h.object.userData.glass) continue;
      // a body with a window cut per pixel: a hit inside it looks through
      if (h.object.userData.glassAt?.(h.object.worldToLocal(h.point.clone()))) continue;
      // a body that is part glass: a hit on its glass faces looks through to the room
      if (h.object.userData.glassMaterial !== undefined && h.face?.materialIndex === h.object.userData.glassMaterial) continue;
      let o: THREE.Object3D | null = h.object;
      while (o && !o.userData.pick) o = o.parent;
      if (o) return o.userData.pick as string;
      if ((h.object as THREE.Mesh).isMesh && (h.object as any).material?.visible !== false) return null;
    }
    return null;
  }
  (globalThis as any).__desktop_hit = (x: number, y: number) => {
    if (info.bench) return false; // measuring: never take the mouse (the user works around it)
    if (hud.at(x, y)) return true;
    return raycast(x, y).length > 0; // (the window counts: the room behind it is the phone too)
  };

  // ------------------------------------------------------------------ the view: turning the phone
  // Grab the case → move the window. Drag anywhere else on the phone (the glass, the room,
  // the robot), right-drag, or two-finger scroll → turn it; pinch → look closer; twist → turn;
  // double-click (or the menu) → home. Momentum after a flick; 60 fps only while it moves.
  const view: View = { ...HOME_VIEW, ...(app.cfg.view ?? {}) };
  const viewGoal: View = { ...view };
  const spin = { yaw: 0, pitch: 0 }; // momentum (rad/s)
  let manipulating = false;
  let fpsTimer = 0, viewSaveTimer = 0;
  stage.setView(view);
  const clampView = (v: View) => {
    v.pitch = Math.max(VIEW_LIMITS.pitchMin, Math.min(VIEW_LIMITS.pitchMax, v.pitch));
    v.zoom = Math.max(VIEW_LIMITS.zoomMin, Math.min(VIEW_LIMITS.zoomMax, v.zoom));
  };
  function touchView() {
    // smooth while the hands are on it, then back to the energy-saving cap
    if (!manipulating) { manipulating = true; native.setFps(60); }
    clearTimeout(fpsTimer);
    fpsTimer = setTimeout(() => { manipulating = false; native.setFps(app.cfg.fps); }, 700) as unknown as number;
    clearTimeout(viewSaveTimer);
    viewSaveTimer = setTimeout(() => { app.cfg.view = { ...viewGoal }; saveConfig(); }, 1200) as unknown as number;
    wake();
  }
  function turn(dyaw: number, dpitch: number, zoomBy = 1) {
    viewGoal.yaw += dyaw;
    viewGoal.pitch += dpitch;
    viewGoal.zoom *= zoomBy;
    clampView(viewGoal);
    touchView();
  }
  function homeView() {
    spin.yaw = spin.pitch = 0;
    // the shortest way back around
    viewGoal.yaw = view.yaw - (((view.yaw % (2 * Math.PI)) + 3 * Math.PI) % (2 * Math.PI) - Math.PI);
    viewGoal.pitch = 0; viewGoal.zoom = 1;
    touchView();
  }
  /** advance the view; true while it still moves */
  function stepView(dt: number): boolean {
    if (Math.abs(spin.yaw) + Math.abs(spin.pitch) > 0.01) {
      viewGoal.yaw += spin.yaw * dt;
      viewGoal.pitch += spin.pitch * dt;
      clampView(viewGoal);
      const k = Math.exp(-3.2 * dt);
      spin.yaw *= k; spin.pitch *= k;
    } else spin.yaw = spin.pitch = 0;
    view.yaw = damp(view.yaw, viewGoal.yaw, 16, dt);
    view.pitch = damp(view.pitch, viewGoal.pitch, 16, dt);
    view.zoom = damp(view.zoom, viewGoal.zoom, 12, dt);
    const moving = Math.abs(view.yaw - viewGoal.yaw) + Math.abs(view.pitch - viewGoal.pitch) + Math.abs(view.zoom - viewGoal.zoom) > 1e-4 || spin.yaw !== 0;
    if (!moving) { view.yaw = viewGoal.yaw; view.pitch = viewGoal.pitch; view.zoom = viewGoal.zoom; }
    stage.setView(view);
    return moving;
  }
  stepViewRef = stepView;

  // ------------------------------------------------------------------ pointer & keyboard
  type Press = { panel: Panel | null; hit: string | null; pick: string | null; x: number; y: number; button: number; orbit: boolean; lx: number; ly: number; lt: number; vx: number; vy: number };
  let pressed: Press | null = null;
  let hoverPanel: Panel | null = null;
  let mods = 0;
  let cursor = "default";
  let lastClick = { t: 0, x: 0, y: 0 };
  const setCursor = (c: string) => { if (c !== cursor) { cursor = c; native.setCursor?.(c); } };

  function setHover(p: Panel | null, id: string | null) {
    if (hoverPanel && (hoverPanel !== p || hoverPanel.hover !== id)) { hoverPanel.hover = null; hoverPanel.dirty = true; }
    if (p && p.hover !== id) { p.hover = id; p.dirty = true; }
    hoverPanel = p;
  }

  (globalThis as any).__desktop_input = (kind: string, a: number, b: number, c: number, text?: string) => {
    switch (kind) {
      case "move": {
        if (pressed && !pressed.panel) {
          // dragging on the phone: past a few pixels it is a turn, not a click
          const dx = a - pressed.lx, dy = b - pressed.ly;
          if (!pressed.orbit && Math.hypot(a - pressed.x, b - pressed.y) > 4) { pressed.orbit = true; ui.hint.show(false); setCursor("grabbing"); }
          if (pressed.orbit) {
            const t = now(), dts = Math.max(1, t - pressed.lt) / 1000;
            const ky = 0.011, kp = 0.006;
            turn(dx * ky, dy * kp);
            pressed.vx = 0.6 * pressed.vx + 0.4 * (dx * ky / dts);
            pressed.vy = 0.6 * pressed.vy + 0.4 * (dy * kp / dts);
            pressed.lt = t;
          }
          pressed.lx = a; pressed.ly = b;
          break;
        }
        const p = hud.at(a, b);
        if (p) {
          const h = p.hitAt(a, b);
          setHover(p, h?.id ?? null);
          setCursor(h?.id === "in:field" ? "text" : h && h.id !== "scroll-area" && h.id !== "bubble" ? "pointer" : h?.id === "bubble" ? "pointer" : "default");
          if (app.hoverPick) { app.hoverPick = null; ui.hint.show(false); }
        } else {
          setHover(null, null);
          const pk = pickAt(a, b);
          const interesting = pk && pk !== "body" ? pk : null;
          setCursor(interesting ? "pointer" : pk === "body" ? "move" : "grab");
          if (interesting !== app.hoverPick) {
            app.hoverPick = interesting;
            const h = interesting ? HINTS[interesting] : null;
            ui.hintText = h ? app.tr(h[0], h[1]) : "";
            ui.hint.show(!!h && app.cfg.onboarded);
            ui.hint.dirty = true;
          }
          if (interesting) { ui.hintAt = { x: a, y: b }; ui.hint.dirty = true; }
        }
        ui.hintAt = ui.hintAt ?? { x: a, y: b };
        lastPointer = { x: a, y: b };
        if (hud.update()) wake();
        else if (ui.hint.visible) wake();
        break;
      }
      case "leave":
        setHover(null, null);
        app.hoverPick = null; ui.hint.show(false);
        setCursor("default");
        wake();
        break;
      case "mods":
        mods = a;
        break;
      case "down": {
        // a click on the phone takes the keyboard (type to talk, Enter, Esc, ⌘V): the host's
        // window no longer activates the app by itself
        native.focus();
        if (app.mode === "menu" && !ui.menu.contains(a, b)) setMode(null);
        const p = hud.at(a, b);
        if (p) { pressed = { panel: p, hit: p.hitAt(a, b)?.id ?? null, pick: null, x: a, y: b, button: c, orbit: false, lx: a, ly: b, lt: now(), vx: 0, vy: 0 }; break; }
        const pk = pickAt(a, b);
        spin.yaw = spin.pitch = 0; // a touch stops the turntable
        // the case moves the window (Option-drag turns it instead)
        if (c === 0 && pk === "body" && !(mods & 4)) { native.dragWindow(); pressed = null; break; }
        pressed = { panel: null, hit: null, pick: pk, x: a, y: b, button: c, orbit: false, lx: a, ly: b, lt: now(), vx: 0, vy: 0 };
        break;
      }
      case "up": {
        if (!pressed) break;
        const pr = pressed;
        pressed = null;
        if (pr.panel) {
          const h = pr.panel.hitAt(a, b);
          if (h && h.id === pr.hit && h.id !== "scroll-area") onUi(h.id, h.data);
          break;
        }
        if (pr.orbit) {
          // let go with momentum (only if the hand was still moving)
          if (now() - pr.lt < 80) { spin.yaw = pr.vx; spin.pitch = pr.vy * 0.5; }
          setCursor("grab");
          touchView();
          break;
        }
        if (pr.button === 2) { ui.menuAt = { x: a, y: b }; setMode("menu"); break; }
        const pk = pickAt(a, b);
        const dbl = now() - lastClick.t < 380 && Math.hypot(a - lastClick.x, b - lastClick.y) < 8;
        lastClick = { t: now(), x: a, y: b };
        if (pk && pk === pr.pick && pk !== "body") onPick(pk);
        else if (!pk && dbl) homeView();
        break;
      }
      case "wheel": {
        const p = hud.at(lastPointer.x, lastPointer.y);
        if (p) {
          if (p === ui.side) { p.scroll = Math.max(0, p.scroll - b); (p as any)._stick = b < 0 ? (p as any)._stick : false; if (b < 0 && p.scroll >= p.contentH - (p.h - 110)) (p as any)._stick = true; p.dirty = true; wake(); }
          break;
        }
        // over the phone: two fingers turn it (natural direction); a mouse wheel spins it
        if (c === 1) turn(-b * 0.004, 0);
        else turn(a * 0.006, b * 0.004);
        break;
      }
      case "pinch":
        turn(0, 0, 1 + a);
        break;
      case "twist":
        turn((a * Math.PI) / 180, 0);
        break;
      case "smartzoom":
        viewGoal.zoom = viewGoal.zoom > 1.15 ? 1 : 1.45;
        touchView();
        break;
      case "key": {
        const [name, typed] = (text ?? "").split("\u0000");
        const cmd = (a & 1) !== 0;
        if (cmd && name === "q") { native.quit(); break; }
        if (cmd && name === ",") { setMode("settings"); break; }
        if (cmd && name === "v") {
          const clip = (native.clipboard?.() ?? "").replace(/\r/g, "");
          if (clip) { if (!app.input.open) openInput(); app.input.text += clip; caretOn = true; ui.input.dirty = true; wake(); }
          break;
        }
        if (name === "Escape") { if (app.input.open) closeInput(); else if (app.call.active) endCall(); else setMode(null); break; }
        if (!app.input.open) {
          if (name === "Enter" && app.cfg.onboarded) openInput();
          else if (name === " " && app.cfg.onboarded && !app.mode) { app.call.active ? endCall() : startCall(); }
          else if (name === "ArrowLeft" || name === "ArrowRight") turn((name === "ArrowLeft" ? -1 : 1) * Math.PI / 8, 0);
          else if (name === "ArrowUp" || name === "ArrowDown") turn(0, name === "ArrowUp" ? 0.12 : -0.12);
          else if (name === "0" && cmd) homeView();
          else if (typed && typed >= " " && !cmd && app.cfg.onboarded) openInput(typed);
          break;
        }
        if (name === "Enter") submitInput();
        else if (name === "Backspace") app.input.text = [...app.input.text].slice(0, -1).join("");
        else if (typed && typed >= " " && !cmd) app.input.text += typed;
        caretOn = true;
        ui.input.dirty = true;
        wake();
        break;
      }
      case "ime-commit":
        if (!app.input.open) openInput();
        app.input.text += text ?? "";
        app.input.preedit = "";
        caretOn = true;
        ui.input.dirty = true; wake();
        break;
      case "ime-preedit":
        if (!app.input.open && text) openInput();
        app.input.preedit = text ?? "";
        caretOn = true;
        ui.input.dirty = true; wake();
        break;
      case "focus":
        focused = a === 1;
        if (focused && attention) { attention = false; wake(300); }
        if (!focused) {
          // you went back to your work: popups get out of the way
          if (app.mode === "menu" || (app.mode && app.mode !== "onboard")) setMode(null);
          if (app.input.open && !app.input.text && !app.input.preedit) closeInput();
        }
        ui.input.dirty = true;
        updateCaretTimer();
        wake(100);
        break;
      case "visibility":
        visible = a === 1;
        if (visible) { scheduleIdle(); wake(100); } else clearTimeout(idleTimer);
        updateCaretTimer();
        break;
    }
  };

  window.addEventListener("resize", () => {
    stage.resize(window.innerWidth, window.innerHeight);
    hud.resize(window.innerWidth, window.innerHeight);
    wake();
  });
  (globalThis as any).__desktop_quit = () => { app.convo?.cancel(); saveConfig(); };

  // ------------------------------------------------------------------ boot
  native.setFps(app.cfg.fps);
  native.setOnTop?.(app.cfg.onTop);
  room.setPlant(app.cfg.leaves);
  if (app.cfg.onboarded) {
    connect();
    say(app.tr("线路已接通。拿起听筒，或者点我打字。", "Line's open. Pick up the handset, or click me to type."), "Hotline", 6000);
  } else {
    say(app.tr("叮铃铃——新来的电话小屋！点一下，帮我接上线。", "Ring ring! A new phone booth — click to wire me up."), "Hotline", 0, true);
  }
  refreshCrt();
  scheduleIdle();
  wake(600);

  // measurement mode: keep the (demo) agent busy, back to back — the "working" scenario
  if (info.bench === "work" && app.convo) {
    const loop = () => { if (!app.convo!.busy) send(app.tr("看看这个项目", "Look around this project")); };
    const prevDone = app.convo.onDone;
    app.convo.onDone = (r) => { prevDone(r); setTimeout(loop, 400); };
    setTimeout(loop, 1500);
  }

  // ------------------------------------------------------------------ test hooks (headless)
  const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
  (globalThis as any).__hotline_test = {
    app, ui, stage,
    click: (x: number, y: number, button = 0) => { const f = (globalThis as any).__desktop_input; f("move", x, y, 0); f("down", x, y, button); f("up", x, y, button); },
    move: (x: number, y: number) => (globalThis as any).__desktop_input("move", x, y, 0),
    key: (name: string, typed = "", mods = 0) => (globalThis as any).__desktop_input("key", mods, 0, 0, `${name}\u0000${typed}`),
    type: (s: string) => { for (const ch of s) (globalThis as any).__desktop_input("key", 0, 0, 0, `${ch}\u0000${ch}`); },
    pick: (kind: string) => onPick(kind),
    tap: (id: string, data?: unknown) => onUi(id, data),
    view: (yaw: number, pitch: number, zoom: number) => { Object.assign(viewGoal, { yaw, pitch, zoom }); touchView(); },
    /** where an object is on screen (to click it like a user would) */
    where: (kind: string) => {
      const objs: THREE.Object3D[] = [];
      for (const g of pickTargets) g.traverse((o) => { if (o.userData.pick === kind && (o as THREE.Mesh).isMesh) objs.push(o); });
      for (const o of objs) {
        const p = stage.project(new THREE.Box3().setFromObject(o).getCenter(new THREE.Vector3()));
        if (pickAt(p.x, p.y) === kind) return p;
      }
      return null;
    },
    wait,
    shot: async (path: string) => { await wait(60); sys.shot(path); wake(50); await wait(150); },
    exit: (code = 0) => sys.exit(code),
  };
  (globalThis as any).__hotline_ready?.();
}

(globalThis as any).__hotline_boot = main().catch((e) => {
  console.error("hotline boot failed:", e?.stack ?? e);
  sys.exit(1);
});
