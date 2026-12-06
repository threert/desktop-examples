// The panels: speech bubble, side panel (onboarding / file cabinet / transcript / settings /
// speed dial), input bar, context menu and hover hint. Every click inside a panel becomes
// app.ui(id, data).
import * as THREE from "three/webgpu";
import { ACCENT, GOOD, INK, MUTED, PAPER, PAPER2, type Panel, button, card, ellipsize, font, timeAgo, wrap } from "./hud.ts";
import type { Hud } from "./hud.ts";
import { FONT_MONO } from "./kit.ts";
import type { App } from "./types.ts";

export interface Ui {
  bubble: Panel;
  side: Panel;
  input: Panel;
  menu: Panel;
  hint: Panel;
  layout(): void;
  hintText: string;
  hintAt: { x: number; y: number };
  menuAt: { x: number; y: number };
}

const SIDE_PAD = 16;

function header(p: Panel, g: CanvasRenderingContext2D, title: string, sub?: string) {
  g.fillStyle = INK;
  g.font = font(17, 800);
  g.textAlign = "left";
  g.textBaseline = "alphabetic";
  g.fillText(ellipsize(g, title, p.w - 64), SIDE_PAD, 30);
  if (sub) {
    g.fillStyle = MUTED;
    g.font = font(11.5, 600);
    g.fillText(ellipsize(g, sub, p.w - SIDE_PAD * 2 - 10), SIDE_PAD, 48);
  }
  // close
  const hov = p.hover === "close";
  g.fillStyle = hov ? "#efe0bf" : "transparent";
  g.beginPath(); g.arc(p.w - 26, 24, 12, 0, Math.PI * 2); g.fill();
  g.strokeStyle = INK; g.lineWidth = 2; g.lineCap = "round";
  g.beginPath(); g.moveTo(p.w - 31, 19); g.lineTo(p.w - 21, 29); g.moveTo(p.w - 21, 19); g.lineTo(p.w - 31, 29); g.stroke();
  p.hits.push({ id: "close", x: p.w - 40, y: 10, w: 30, h: 30 });
}

function tabs(p: Panel, g: CanvasRenderingContext2D, labels: string[], active: number, y: number) {
  const w = (p.w - SIDE_PAD * 2) / labels.length;
  labels.forEach((l, i) => {
    const x = SIDE_PAD + i * w;
    const on = i === active, hov = p.hover === `tab:${i}`;
    g.fillStyle = on ? INK : hov ? "#efe0bf" : PAPER2;
    g.beginPath(); g.roundRect(x + 2, y, w - 4, 26, 13); g.fill();
    g.fillStyle = on ? PAPER : INK;
    g.font = font(12.5, 700);
    g.textAlign = "center"; g.textBaseline = "middle";
    g.fillText(ellipsize(g, l, w - 10), x + w / 2, y + 13.5);
    p.hits.push({ id: `tab:${i}`, x: x + 2, y, w: w - 4, h: 26, data: i });
  });
}

/** A scrollable list area; rows are drawn by `row` and become hits `id` with data. */
function list<T>(p: Panel, g: CanvasRenderingContext2D, top: number, bottom: number, items: T[], rowH: number, id: string, row: (item: T, x: number, y: number, w: number, hov: boolean, i: number) => void, empty?: string) {
  const h = bottom - top;
  p.contentH = items.length * rowH;
  p.scroll = Math.max(0, Math.min(p.scroll, Math.max(0, p.contentH - h)));
  g.save();
  g.beginPath(); g.rect(0, top, p.w, h); g.clip();
  if (!items.length && empty) {
    g.fillStyle = MUTED; g.font = font(12.5, 500); g.textAlign = "left"; g.textBaseline = "top";
    wrap(g, empty, p.w - SIDE_PAD * 2).forEach((l, i) => g.fillText(l, SIDE_PAD, top + 8 + i * 18));
  }
  items.forEach((it, i) => {
    const y = top + i * rowH - p.scroll;
    if (y + rowH < top || y > bottom) return;
    const hov = p.hover === `${id}:${i}`;
    if (hov) { g.fillStyle = "rgba(212,58,75,0.08)"; g.beginPath(); g.roundRect(SIDE_PAD - 6, y + 1, p.w - SIDE_PAD * 2 + 12, rowH - 2, 9); g.fill(); }
    row(it, SIDE_PAD, y, p.w - SIDE_PAD * 2, hov, i);
    const vy = Math.max(top, y), vh = Math.min(bottom, y + rowH) - vy;
    if (vh > 0) p.hits.push({ id: `${id}:${i}`, x: 0, y: vy, w: p.w, h: vh, data: it });
  });
  g.restore();
  // scrollbar
  if (p.contentH > h) {
    const bh = Math.max(24, (h * h) / p.contentH), by = top + (p.scroll / (p.contentH - h)) * (h - bh);
    g.fillStyle = "rgba(43,33,24,0.25)";
    g.beginPath(); g.roundRect(p.w - 7, by, 4, bh, 2); g.fill();
  }
  p.hits.push({ id: "scroll-area", x: 0, y: top, w: 0, h: 0 });
}

function badge(g: CanvasRenderingContext2D, x: number, y: number, mark: string, color: string, size = 26) {
  g.fillStyle = color;
  g.beginPath(); g.roundRect(x, y, size, size, 7); g.fill();
  g.fillStyle = "#fff";
  g.font = font(size * 0.55, 800);
  g.textAlign = "center"; g.textBaseline = "middle";
  g.fillText(mark, x + size / 2, y + size / 2 + 1);
}

function radio(g: CanvasRenderingContext2D, x: number, y: number, on: boolean) {
  g.strokeStyle = INK; g.lineWidth = 2;
  g.beginPath(); g.arc(x, y, 7, 0, Math.PI * 2); g.stroke();
  if (on) { g.fillStyle = ACCENT; g.beginPath(); g.arc(x, y, 4, 0, Math.PI * 2); g.fill(); }
}

function shortVersion(v: string) { return v.split(/[-+\s]/)[0].slice(0, 12); }

/** A bold prompt line that wraps (returns the y below it). */
function prompt(p: Panel, g: CanvasRenderingContext2D, text: string, y: number): number {
  g.fillStyle = INK; g.font = font(13.5, 700); g.textAlign = "left"; g.textBaseline = "alphabetic";
  const lines = wrap(g, text, p.w - SIDE_PAD * 2, 2);
  lines.forEach((l, i) => g.fillText(l, SIDE_PAD, y + i * 18));
  return y + lines.length * 18;
}

function shortPath(app: App, p: string | null) {
  if (!p) return "—";
  const home = (globalThis as any).__hotlineHome as string;
  return home && p.startsWith(home) ? "~" + p.slice(home.length) : p;
}

function permLabel(app: App, p: string) {
  return p === "read" ? app.tr("只看不动", "Look, don't touch") : p === "edit" ? app.tr("可以改文件", "May edit files") : app.tr("全自动", "Full auto");
}
function permDesc(app: App, p: string) {
  return p === "read"
    ? app.tr("读代码、回答问题，不改文件、不跑会改东西的命令", "Reads and answers; no edits, no risky commands")
    : p === "edit"
      ? app.tr("可以在工作区里改文件；危险操作会被拒绝", "Edits files in the workspace; risky actions are refused")
      : app.tr("不再询问，什么都能做（只在你信任的仓库里用）", "No questions asked (only in repos you trust)");
}

// ------------------------------------------------------------------------------- side panel

function drawOnboard(app: App, p: Panel, g: CanvasRenderingContext2D) {
  const d = app.draft;
  const steps = [app.tr("欢迎", "Hello"), app.tr("助手", "Agent"), app.tr("工作区", "Workspace"), app.tr("规矩", "Rules"), app.tr("接通", "Connect")];
  header(p, g, app.tr("接线员向导", "Switchboard setup"), `${app.step + 1} / ${steps.length} · ${steps[app.step]}`);
  // progress dots
  steps.forEach((_, i) => { g.fillStyle = i <= app.step ? ACCENT : "rgba(43,33,24,0.18)"; g.beginPath(); g.roundRect(SIDE_PAD + i * 22, 58, 16, 5, 2.5); g.fill(); });
  const bottom = p.h - 58;
  const next = (label: string, enabled = true) => {
    if (app.step > 0) button(p, g, "ob:back", app.tr("上一步", "Back"), SIDE_PAD, p.h - 46, 84, 32);
    if (enabled) button(p, g, "ob:next", label, p.w - SIDE_PAD - 128, p.h - 46, 128, 32, "primary");
  };
  g.textAlign = "left"; g.textBaseline = "top";
  if (app.step === 0) {
    g.fillStyle = INK; g.font = font(15, 700);
    wrap(g, app.tr("嗨！这间电话小屋里住着你的编码助手。", "Hi! A coding agent lives in this little phone booth."), p.w - SIDE_PAD * 2).forEach((l, i) => g.fillText(l, SIDE_PAD, 80 + i * 22));
    g.font = font(13, 500); g.fillStyle = "#4a3c2e";
    const tips = [
      app.tr("☎  拿起听筒说话；转拨号盘：快捷指令", "☎  Pick up the handset to talk; the dial is speed dial"),
      app.tr("🗄  拉开文件柜：工作区、记忆、会话", "🗄  Open the cabinet: workspace, memory, sessions"),
      app.tr("🤖  点小机器人：打字给它", "🤖  Click the robot: type to it"),
      app.tr("🎛  控制台：设置；墙上键盘：快捷拨号", "🎛  Console: settings · wall keypad: speed dial"),
      app.tr("🚪  侧门：换个工作区；绿灯：勿扰", "🚪  Side door: another workspace · green light: do not disturb"),
      app.tr("🔄  在玻璃罩上拖动或两指滑动：转动；捏合：凑近看；双击：复位；拖外壳：移动", "🔄  Drag the glass or swipe with two fingers: turn it · pinch: look closer · double-click: reset · drag the case: move"),
    ];
    tips.forEach((t, i) => wrap(g, t, p.w - SIDE_PAD * 2).forEach((l, j) => g.fillText(l, SIDE_PAD, 132 + i * 38 + j * 17)));
    next(app.tr("开始接线", "Let's wire it up"));
    return;
  }
  if (app.step === 1) {
    const ly = prompt(p, g, app.tr("谁住进来？（本机检测到的编码 Agent）", "Who moves in? Coding agents found on this Mac:"), 80);
    list(p, g, ly + 2, bottom, app.agents.list, 58, "ob:agent", (a, x, y, w) => {
      const on = d.agent === a.id;
      radio(g, x + 7, y + 20, on);
      badge(g, x + 20, y + 7, a.mark, a.installed ? a.color : "#bdb2a2");
      g.textAlign = "left"; g.textBaseline = "alphabetic";
      g.font = font(11.5, 600);
      const st = a.installed ? (a.version ? `v${shortVersion(a.version)}` : app.tr("已安装", "installed")) : app.tr("未安装", "not installed");
      const sw = g.measureText(st).width;
      g.fillStyle = a.installed ? INK : MUTED; g.font = font(14, 800);
      g.fillText(ellipsize(g, a.name, w - 62 - sw), x + 54, y + 22);
      g.font = font(11.5, 600); g.fillStyle = a.installed ? GOOD : MUTED;
      g.textAlign = "right"; g.fillText(st, x + w, y + 22);
      g.textAlign = "left"; g.fillStyle = MUTED; g.font = font(11.5, 500);
      g.fillText(ellipsize(g, a.installed ? (a.description || a.path || "") : (a.hint ?? ""), w - 54), x + 54, y + 40);
    });
    next(app.tr("下一步", "Next"), !!d.agent && !!app.agents.get(d.agent)?.installed);
    return;
  }
  if (app.step === 2) {
    prompt(p, g, app.tr("它在哪儿干活？", "Where does it work?"), 80);
    const ws = app.workspaces.slice();
    if (d.cwd && !ws.some((w) => w.path === d.cwd)) ws.unshift({ path: d.cwd, updated: Date.now() });
    list(p, g, 100, bottom - 40, ws, 44, "ob:cwd", (w, x, y, ww) => {
      radio(g, x + 7, y + 20, d.cwd === w.path);
      g.textAlign = "left"; g.textBaseline = "alphabetic";
      g.fillStyle = INK; g.font = font(13.5, 800);
      g.fillText(ellipsize(g, w.path.split("/").pop() || w.path, ww - 30), x + 24, y + 19);
      g.fillStyle = MUTED; g.font = font(11, 500);
      g.fillText(ellipsize(g, `${shortPath(app, w.path)} · ${timeAgo(w.updated, app.cfg.lang === "zh")}`, ww - 30), x + 24, y + 35);
    }, app.tr("没找到最近的项目——用下面的按钮选一个文件夹。", "No recent projects found — choose a folder below."));
    button(p, g, "ob:pick", app.tr("选择文件夹…", "Choose folder…"), SIDE_PAD, bottom - 34, 140, 30);
    next(app.tr("下一步", "Next"), !!d.cwd);
    return;
  }
  if (app.step === 3) {
    prompt(p, g, app.tr("它能自己做多少？", "How much may it do on its own?"), 80);
    (["read", "edit", "full"] as const).forEach((perm, i) => {
      const y = 98 + i * 54;
      const hov = p.hover === `ob:perm:${i}`;
      if (hov) { g.fillStyle = "rgba(212,58,75,0.08)"; g.beginPath(); g.roundRect(SIDE_PAD - 6, y, p.w - SIDE_PAD * 2 + 12, 50, 9); g.fill(); }
      radio(g, SIDE_PAD + 7, y + 17, d.permission === perm);
      g.textAlign = "left"; g.textBaseline = "alphabetic";
      g.fillStyle = perm === "full" ? "#9b2a22" : INK; g.font = font(13.5, 800);
      g.fillText(permLabel(app, perm), SIDE_PAD + 24, y + 21);
      g.fillStyle = MUTED; g.font = font(11, 500);
      wrap(g, permDesc(app, perm), p.w - SIDE_PAD * 2 - 24, 2).forEach((l, j) => g.fillText(l, SIDE_PAD + 24, y + 37 + j * 13));
      p.hits.push({ id: `ob:perm:${i}`, x: 0, y, w: p.w, h: 50, data: perm });
    });
    const y2 = 98 + 3 * 54 + 8;
    g.fillStyle = INK; g.font = font(13.5, 700);
    g.fillText(app.tr("听筒语音", "Handset voice"), SIDE_PAD, y2 + 16);
    button(p, g, "ob:voice", d.voice ? app.tr("开", "On") : app.tr("关", "Off"), p.w - SIDE_PAD - 70, y2, 70, 26, d.voice ? "primary" : "ghost");
    g.fillText(app.tr("语言", "Language"), SIDE_PAD, y2 + 50);
    button(p, g, "ob:lang", d.lang === "zh" ? "中文" : "English", p.w - SIDE_PAD - 90, y2 + 34, 90, 26);
    next(app.tr("下一步", "Next"));
    return;
  }
  // step 4: context summary
  const a = app.agents.get(d.agent);
  let y = prompt(p, g, app.tr("接通之前，看一眼它会带上的上下文：", "Before we connect, the context it brings:"), 80) + 6;
  const kv = (k: string, v: string) => {
    g.fillStyle = MUTED; g.font = font(11.5, 700); g.fillText(k, SIDE_PAD, y);
    g.fillStyle = INK; g.font = font(12.5, 600); g.fillText(ellipsize(g, v, p.w - SIDE_PAD * 2 - 70), SIDE_PAD + 70, y);
    y += 20;
  };
  g.textBaseline = "top";
  kv(app.tr("助手", "Agent"), `${a?.name ?? "—"}${a?.version ? " v" + a.version : ""}`);
  kv(app.tr("工作区", "Workspace"), shortPath(app, d.cwd));
  kv(app.tr("权限", "Rules"), permLabel(app, d.permission));
  y += 6;
  g.fillStyle = MUTED; g.font = font(11.5, 700); g.fillText(app.tr("记忆文件", "Memory files"), SIDE_PAD, y); y += 18;
  const mem = app.cab.memory;
  g.font = font(12, 500); g.fillStyle = INK;
  if (!mem.length) { g.fillStyle = MUTED; g.fillText(app.tr("（没有，它会从零读起）", "(none — it starts from the code)"), SIDE_PAD, y); y += 18; }
  mem.slice(0, 5).forEach((m) => { g.fillText(ellipsize(g, `• ${m.label}`, p.w - SIDE_PAD * 2), SIDE_PAD, y); y += 17; });
  if (mem.length > 5) { g.fillStyle = MUTED; g.fillText(app.tr(`…还有 ${mem.length - 5} 个`, `…and ${mem.length - 5} more`), SIDE_PAD, y); y += 17; }
  y += 8;
  const last = app.cab.sessions[0];
  (["resume", "fresh"] as const).forEach((k) => {
    if (k === "resume" && !last) return;
    const on = (k === "resume") === d.resume;
    const hov = p.hover === `ob:resume:${k}`;
    if (hov) { g.fillStyle = "rgba(212,58,75,0.08)"; g.beginPath(); g.roundRect(SIDE_PAD - 6, y - 4, p.w - SIDE_PAD * 2 + 12, 40, 9); g.fill(); }
    radio(g, SIDE_PAD + 7, y + 8, on);
    g.textBaseline = "top"; g.fillStyle = INK; g.font = font(13, 800);
    g.fillText(k === "resume" ? app.tr("接着上次聊", "Continue the last session") : app.tr("开一个新会话", "Start a fresh session"), SIDE_PAD + 24, y);
    if (k === "resume" && last) { g.fillStyle = MUTED; g.font = font(11, 500); g.fillText(ellipsize(g, `${last.title} · ${timeAgo(last.updated, app.cfg.lang === "zh")}`, p.w - SIDE_PAD * 2 - 24), SIDE_PAD + 24, y + 17); }
    p.hits.push({ id: `ob:resume:${k}`, x: 0, y: y - 4, w: p.w, h: 40, data: k });
    y += 42;
  });
  next(app.tr("接通！", "Connect!"));
}

function drawCabinet(app: App, p: Panel, g: CanvasRenderingContext2D) {
  const a = app.agents.get(app.cfg.agent);
  header(p, g, app.tr("文件柜", "Filing cabinet"), `${a?.name ?? ""} · ${shortPath(app, app.cfg.cwd)}`);
  tabs(p, g, [app.tr("工作区", "Workspace"), app.tr("记忆", "Memory"), app.tr("会话", "Sessions"), app.tr("助手", "Agents")], app.tab, 60);
  const top = 96, bottom = p.h - 52;
  g.textAlign = "left";
  if (app.tab === 0) {
    g.textBaseline = "top"; g.fillStyle = MUTED; g.font = font(11.5, 700);
    g.fillText(ellipsize(g, app.cab.git || app.tr("（不是 git 仓库）", "(not a git repository)"), p.w - SIDE_PAD * 2), SIDE_PAD, top - 2);
    list(p, g, top + 18, bottom, app.cab.entries, 26, "cab:entry", (e, x, y, w) => {
      g.textBaseline = "middle"; g.fillStyle = e.dir ? INK : "#4a3c2e"; g.font = font(12.5, e.dir ? 700 : 500);
      g.fillText(ellipsize(g, `${e.dir ? "▸ " : "   "}${e.name}${e.dir ? "/" : ""}`, w - 70), x, y + 13);
      if (!e.dir) { g.fillStyle = MUTED; g.font = font(10.5, 500); g.textAlign = "right"; g.fillText(e.size > 1048576 ? `${(e.size / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(e.size / 1024))} KB`, x + w, y + 13); g.textAlign = "left"; }
    });
    button(p, g, "cab:finder", app.tr("在访达打开", "Show in Finder"), SIDE_PAD, p.h - 42, 120, 30);
    button(p, g, "cab:pick", app.tr("换工作区…", "Switch…"), p.w - SIDE_PAD - 110, p.h - 42, 110, 30);
  } else if (app.tab === 1) {
    list(p, g, top, bottom, app.cab.memory, 40, "cab:mem", (m, x, y, w) => {
      const scope = m.scope === "project" ? app.tr("项目", "project") : m.scope === "user" ? app.tr("用户", "user") : app.tr("自动记忆", "auto");
      g.textBaseline = "alphabetic"; g.fillStyle = INK; g.font = font(13, 700);
      g.fillText(ellipsize(g, m.label, w - 70), x, y + 18);
      g.fillStyle = MUTED; g.font = font(10.5, 500);
      g.fillText(ellipsize(g, shortPath(app, m.path), w - 10), x, y + 33);
      g.textAlign = "right"; g.fillStyle = m.scope === "auto" ? GOOD : ACCENT; g.font = font(10.5, 800);
      g.fillText(scope, x + w, y + 18); g.textAlign = "left";
    }, app.tr("这里还没有记忆文件。CLAUDE.md、AGENTS.md 和 Agent 的自动记忆会放在这一格。", "No memory files yet. CLAUDE.md, AGENTS.md and the agent's auto memory live in this drawer."));
    button(p, g, "cab:mem-new", app.tr("新建记忆文件", "New memory file"), SIDE_PAD, p.h - 42, 140, 30);
  } else if (app.tab === 2) {
    const cur = app.convo?.sessionId;
    list(p, g, top, bottom, app.cab.sessions, 42, "cab:sess", (s, x, y, w) => {
      const on = s.id === cur;
      g.textBaseline = "alphabetic"; g.fillStyle = on ? ACCENT : INK; g.font = font(12.5, on ? 800 : 650);
      g.fillText(ellipsize(g, (on ? "● " : "") + s.title, w), x, y + 18);
      g.fillStyle = MUTED; g.font = font(10.5, 500);
      g.fillText(`${timeAgo(s.updated, app.cfg.lang === "zh")} · ${s.id.slice(0, 8)}`, x, y + 33);
    }, app.tr("这个工作区还没有会话。拿起听筒或点小机器人开始第一个。", "No sessions in this workspace yet. Pick up the handset or click the robot to start one."));
    button(p, g, "cab:new", app.tr("+ 新会话", "+ New session"), SIDE_PAD, p.h - 42, 120, 30, "primary");
  } else {
    list(p, g, top, bottom, app.agents.list, 50, "cab:agent", (a2, x, y, w) => {
      const on = a2.id === app.cfg.agent;
      badge(g, x, y + 8, a2.mark, a2.installed ? a2.color : "#bdb2a2", 24);
      g.textBaseline = "alphabetic"; g.fillStyle = a2.installed ? INK : MUTED; g.font = font(13, on ? 800 : 700);
      g.fillText(ellipsize(g, a2.name + (on ? app.tr("（当前）", " (current)") : ""), w - 110), x + 32, y + 20);
      g.fillStyle = MUTED; g.font = font(10.5, 500);
      g.fillText(ellipsize(g, `${a2.origin === "user" ? app.tr("用户插件", "user plugin") : app.tr("内置插件", "bundled")} · ${a2.installed ? (a2.version ? "v" + shortVersion(a2.version) : app.tr("已安装", "installed")) : app.tr("未安装", "not installed")}`, w - 40), x + 32, y + 36);
    });
    button(p, g, "cab:plugins", app.tr("打开插件文件夹", "Open plugins folder"), SIDE_PAD, p.h - 42, 150, 30);
  }
}

function drawTranscript(app: App, p: Panel, g: CanvasRenderingContext2D) {
  const c = app.convo;
  const a = app.agents.get(app.cfg.agent);
  header(p, g, app.tr("通话记录", "Call log"), `${a?.name ?? ""}${c?.sessionId ? " · " + c.sessionId.slice(0, 8) : ""}${c?.costUsd ? ` · $${c.costUsd.toFixed(3)}` : ""}`);
  const top = 60, bottom = p.h - 50;
  const w = p.w - SIDE_PAD * 2;
  // measure all lines
  const rows: { role: string; lines: string[] }[] = [];
  g.font = font(12.5, 500);
  const src = [...(c?.lines ?? [])];
  if (c?.streaming) src.push({ role: "agent", text: c.streaming + " ▍" });
  for (const l of src.slice(-60)) {
    if (l.role === "tool") { g.font = font(11, 500, FONT_MONO); rows.push({ role: "tool", lines: [ellipsize(g, "› " + l.text, w - 8)] }); g.font = font(12.5, 500); }
    else rows.push({ role: l.role, lines: wrap(g, l.text, w - 16, 40) });
  }
  let total = 0;
  for (const r of rows) total += r.role === "tool" ? 18 : r.lines.length * 17 + 14;
  const h = bottom - top;
  // stick to the bottom
  const maxScroll = Math.max(0, total - h);
  if ((p as any)._stick !== false) p.scroll = maxScroll;
  p.contentH = total;
  p.scroll = Math.min(p.scroll, maxScroll);
  g.save(); g.beginPath(); g.rect(0, top, p.w, h); g.clip();
  let y = top - p.scroll;
  g.textAlign = "left"; g.textBaseline = "top";
  for (const r of rows) {
    if (r.role === "tool") {
      g.fillStyle = "#7d6b55"; g.font = font(11, 500, FONT_MONO);
      g.fillText(r.lines[0], SIDE_PAD + 4, y + 2);
      y += 18;
      continue;
    }
    const bh = r.lines.length * 17 + 8;
    g.fillStyle = r.role === "user" ? "#f3dcb8" : "#ffffff";
    g.beginPath(); g.roundRect(SIDE_PAD, y, w, bh, 9); g.fill();
    g.fillStyle = INK; g.font = font(12.5, r.role === "user" ? 650 : 500);
    r.lines.forEach((l, i) => g.fillText(l, SIDE_PAD + 8, y + 4 + i * 17));
    y += bh + 6;
  }
  if (!rows.length) {
    g.fillStyle = MUTED; g.font = font(12.5, 500);
    wrap(g, app.tr("还没有通话。拿起听筒说话，或者直接打字。", "Nothing yet. Pick up the handset and talk, or just type."), w).forEach((l, i) => g.fillText(l, SIDE_PAD, top + 8 + i * 18));
  }
  g.restore();
  p.hits.push({ id: "scroll-area", x: 0, y: top, w: 0, h: 0 });
  button(p, g, "tr:type", app.tr("打字…", "Type…"), SIDE_PAD, p.h - 42, 90, 30, "primary");
  if (c?.busy) button(p, g, "tr:cancel", app.tr("挂断", "Hang up"), p.w - SIDE_PAD - 90, p.h - 42, 90, 30, "danger");
  else button(p, g, "tr:new", app.tr("新会话", "New session"), p.w - SIDE_PAD - 100, p.h - 42, 100, 30);
}

function drawSettings(app: App, p: Panel, g: CanvasRenderingContext2D) {
  header(p, g, app.tr("控制台", "Console"), app.tr("改了立刻生效", "Changes apply right away"));
  let y = 62;
  const bw = 118;
  const row = (label: string, value: string, id: string, kind: "primary" | "ghost" | "danger" = "ghost") => {
    g.textAlign = "left"; g.textBaseline = "middle"; g.fillStyle = INK; g.font = font(12.5, 700);
    g.fillText(ellipsize(g, label, p.w - SIDE_PAD * 2 - bw - 8), SIDE_PAD, y + 13);
    button(p, g, id, value, p.w - SIDE_PAD - bw, y, bw, 26, kind);
    y += 33;
  };
  const a = app.agents.get(app.cfg.agent);
  row(app.tr("助手", "Agent"), a?.name ?? "—", "set:agent");
  row(app.tr("工作区", "Workspace"), (app.cfg.cwd ?? "—").split("/").pop() || "/", "set:cwd");
  row(app.tr("权限", "Rules"), permLabel(app, app.cfg.permission), "set:perm", app.cfg.permission === "full" ? "danger" : "ghost");
  row(app.tr("听筒语音", "Handset voice"), app.cfg.voice ? app.tr("开", "On") : app.tr("关", "Off"), "set:voice", app.cfg.voice ? "primary" : "ghost");
  row(app.tr("语言", "Language"), app.cfg.lang === "zh" ? "中文" : "English", "set:lang");
  row(app.tr("动画帧率", "Animation fps"), `${app.cfg.fps} fps`, "set:fps");
  row(app.tr("勿扰", "Do not disturb"), app.dnd ? app.tr("开", "On") : app.tr("关", "Off"), "set:dnd", app.dnd ? "primary" : "ghost");
  row(app.tr("浮在窗口上方", "Above other windows"), app.cfg.onTop ? app.tr("开", "On") : app.tr("关", "Off"), "set:ontop", app.cfg.onTop ? "primary" : "ghost");
  y += 6;
  const half = (p.w - SIDE_PAD * 2 - 8) / 2;
  button(p, g, "set:onboard", app.tr("重新走向导", "Run setup again"), SIDE_PAD, y, half, 28);
  button(p, g, "set:quit", app.tr("退出 Hotline", "Quit Hotline"), SIDE_PAD + half + 8, y, half, 28, "danger");
}

function drawDial(app: App, p: Panel, g: CanvasRenderingContext2D) {
  header(p, g, app.tr("快捷拨号", "Speed dial"), app.tr("按一个键，直接把这句话拨给助手", "One key sends that prompt to your agent"));
  list(p, g, 64, p.h - 16, app.cfg.dial, 48, "dial", (s, x, y, w, _h, i) => {
    g.fillStyle = "#2b2b31";
    g.beginPath(); g.roundRect(x, y + 8, 32, 32, 7); g.fill();
    g.fillStyle = "#f2e6c9"; g.font = font(15, 800); g.textAlign = "center"; g.textBaseline = "middle";
    g.fillText(String(i + 1), x + 16, y + 25);
    g.textAlign = "left"; g.fillStyle = INK; g.font = font(12.5, 600);
    wrap(g, s, w - 44, 2).forEach((l, j) => g.fillText(l, x + 42, y + 17 + j * 16));
  });
}

// ------------------------------------------------------------------------------- the UI

export function buildUi(app: App, hud: Hud): Ui {
  const ui = {} as Ui;
  ui.hintText = "";
  ui.hintAt = { x: 0, y: 0 };
  ui.menuAt = { x: 0, y: 0 };

  ui.bubble = hud.add("bubble", (p, g) => {
    const b = app.bubble;
    const pad = 12;
    g.font = font(13, 600);
    const lines = wrap(g, b.text, p.w - pad * 2 - 2, 7);
    const titleH = b.title ? 18 : 0;
    const h = Math.min(p.h - 12, pad * 2 + titleH + lines.length * 18);
    const y0 = p.h - 12 - h;
    card(g, 1, y0, p.w - 2, h, 14);
    // tail toward the robot (bottom right)
    g.fillStyle = PAPER; g.strokeStyle = INK; g.lineWidth = 2;
    g.beginPath(); g.moveTo(p.w - 46, p.h - 13); g.lineTo(p.w - 24, p.h - 1); g.lineTo(p.w - 30, p.h - 13); g.fill();
    g.beginPath(); g.moveTo(p.w - 46, p.h - 12.5); g.lineTo(p.w - 24, p.h - 1); g.lineTo(p.w - 30, p.h - 12.5); g.stroke();
    g.textAlign = "left"; g.textBaseline = "top";
    if (b.title) { g.fillStyle = ACCENT; g.font = font(11, 800); g.fillText(ellipsize(g, b.title, p.w - pad * 2), pad, y0 + pad - 1); }
    g.fillStyle = INK; g.font = font(13, 600);
    lines.forEach((l, i) => g.fillText(l, pad, y0 + pad + titleH + i * 18));
    p.hits.push({ id: "bubble", x: 0, y: y0, w: p.w, h });
  });

  ui.side = hud.add("side", (p, g) => {
    card(g, 1, 1, p.w - 2, p.h - 2, 16);
    if (app.mode === "onboard") drawOnboard(app, p, g);
    else if (app.mode === "cabinet") drawCabinet(app, p, g);
    else if (app.mode === "transcript") drawTranscript(app, p, g);
    else if (app.mode === "settings") drawSettings(app, p, g);
    else if (app.mode === "dial") drawDial(app, p, g);
  });

  ui.input = hud.add("input", (p, g) => {
    const listening = app.call.listening;
    const focus = app.input.focused || listening;
    // focus ring: a soft accent halo + accent border while you can type; ink border otherwise
    if (focus) {
      g.save();
      g.fillStyle = "rgba(212,58,75,0.18)";
      g.beginPath(); g.roundRect(0, 0, p.w, p.h, 24); g.fill();
      g.restore();
    }
    g.save();
    g.shadowColor = "rgba(40,20,10,0.25)"; g.shadowBlur = 8; g.shadowOffsetY = 2;
    g.fillStyle = "#ffffff";
    g.beginPath(); g.roundRect(4, 4, p.w - 8, p.h - 8, 19); g.fill();
    g.restore();
    g.lineWidth = focus ? 2.5 : 1.5;
    g.strokeStyle = focus ? ACCENT : "rgba(43,33,24,0.45)";
    g.beginPath(); g.roundRect(4.5, 4.5, p.w - 9, p.h - 9, 18.5); g.stroke();

    const text = listening ? app.call.partial : app.input.text;
    const pre = app.input.preedit;
    const x0 = 20, cy = p.h / 2;
    g.textAlign = "left"; g.textBaseline = "middle";
    g.font = font(13.5, 600);
    const room = p.w - 100;
    let caretX = x0;
    if (!text && !pre) {
      g.fillStyle = MUTED;
      const ph = listening ? app.tr("在听…（说完停顿一下就会发出去）", "Listening… (pause when you're done)")
        : focus ? app.tr("对助手说点什么…", "Tell your agent…") : app.tr("点这里继续输入", "Click here to type");
      g.fillText(ellipsize(g, ph, room), x0 + 4, cy);
    } else {
      // the tail of what's typed; IME pre-edit underlined
      let shown = text + pre;
      while (shown.length > 1 && g.measureText(shown).width > room) shown = shown.slice(1);
      const committed = shown.slice(0, Math.max(0, shown.length - pre.length));
      g.fillStyle = INK;
      g.fillText(committed, x0, cy);
      const cw = g.measureText(committed).width;
      if (pre) {
        g.fillStyle = "#6b5b45"; g.fillText(pre, x0 + cw, cy);
        g.fillRect(x0 + cw, cy + 10, g.measureText(pre).width, 1.5);
      }
      caretX = x0 + g.measureText(shown).width + 1;
    }
    // the caret blinks while the field has focus
    if (focus && !listening && app.input.caret) { g.fillStyle = ACCENT; g.fillRect(caretX, cy - 10, 2, 20); }
    if (listening) {
      const lv = Math.min(1, app.call.level * 12);
      for (let i = 0; i < 5; i++) { g.fillStyle = i / 5 < lv ? ACCENT : "rgba(43,33,24,0.15)"; g.beginPath(); g.roundRect(p.w - 72 + i * 8, cy - 3 - i * 2, 5, 6 + i * 4, 2); g.fill(); }
    } else {
      g.fillStyle = MUTED; g.font = font(10.5, 700); g.textAlign = "right";
      g.fillText(focus ? app.tr("回车发送", "Enter") : "", p.w - 58, cy + 1);
      button(p, g, "in:send", "↵", p.w - 50, 9, 38, p.h - 18, "primary");
    }
    p.hits.push({ id: "in:field", x: 0, y: 0, w: p.w - 56, h: p.h });
  });

  ui.menu = hud.add("menu", (p, g) => {
    const items = [
      ["m:talk", app.call.active ? app.tr("挂断电话", "Hang up") : app.tr("拿起听筒说话", "Pick up and talk")],
      ["m:type", app.tr("打字给助手", "Type to the agent")],
      ["m:log", app.tr("通话记录", "Call log")],
      ["m:cabinet", app.tr("文件柜", "Filing cabinet")],
      ["m:settings", app.tr("控制台（设置）", "Console (settings)")],
      ["m:dnd", app.dnd ? app.tr("结束勿扰", "End do-not-disturb") : app.tr("勿扰模式", "Do not disturb")],
      ["m:home", app.tr("视角复位", "Reset the view")],
      ["m:ontop", app.cfg.onTop ? app.tr("✓ 浮在其他窗口上方", "✓ Keep above other windows") : app.tr("浮在其他窗口上方", "Keep above other windows")],
      ["m:quit", app.tr("退出 Hotline", "Quit Hotline")],
    ];
    card(g, 1, 1, p.w - 2, p.h - 2, 12);
    items.forEach(([id, label], i) => {
      const y = 8 + i * 30;
      if (p.hover === id) { g.fillStyle = "rgba(212,58,75,0.12)"; g.beginPath(); g.roundRect(6, y, p.w - 12, 28, 8); g.fill(); }
      g.fillStyle = id === "m:quit" ? "#9b2a22" : INK; g.font = font(13, 650); g.textAlign = "left"; g.textBaseline = "middle";
      g.fillText(label, 16, y + 14.5);
      p.hits.push({ id, x: 0, y, w: p.w, h: 28 });
    });
  });

  ui.hint = hud.add("hint", (p, g) => {
    g.font = font(12, 700);
    const w = Math.min(p.w, g.measureText(ui.hintText).width + 20);
    g.fillStyle = "rgba(43,33,24,0.88)";
    g.beginPath(); g.roundRect(0, 0, w, p.h, p.h / 2); g.fill();
    g.fillStyle = "#fff8e8"; g.textAlign = "left"; g.textBaseline = "middle";
    g.fillText(ui.hintText, 10, p.h / 2 + 0.5);
  });
  ui.hint.passive = true;

  ui.layout = () => {
    const { w, h } = app.stage.layout;
    const r = app.stage.phoneRect;
    const inputOpen = app.input.open || app.call.listening;
    // the input bar hangs right under the phone, centred on it — never off in a corner
    const iw = Math.min(360, Math.max(260, r.x1 - r.x0 - 10));
    const icx = (r.x0 + r.x1) / 2;
    const iy = Math.min(h - 50, r.y1 + 2);
    ui.input.place(Math.max(6, Math.min(w - iw - 6, icx - iw / 2)), iy, iw, 48);
    // side panels dock against the phone's left edge
    const sideW = 290;
    const sx = Math.max(6, Math.min(r.x0 - sideW + 18, w - sideW - 6));
    const top = Math.max(8, r.y0 - 4);
    ui.side.place(sx, top, sideW, Math.min(h - top - 8, (inputOpen ? iy - 6 : h - 8) - top));
    // the bubble: left of the robot's head, anchored to the home view (it doesn't swim when
    // the phone turns) and to the robot's rest pose (a nodding head would re-rasterize it)
    const rb = app.stage.robot.group;
    const head = app.stage.homeProject(app.stage.roomToShell(rb.position.clone().add(new THREE.Vector3(0, (5.2 + 5.1) * rb.scale.y + 3.2, 0))));
    const bw = 250;
    ui.bubble.place(Math.max(6, Math.min(r.x0 + 40 - bw, w - bw - 6)), Math.max(6, head.y - 150), bw, 190);
    ui.menu.place(Math.min(ui.menuAt.x, w - 200), Math.min(ui.menuAt.y, h - 286), 190, 282);
    ui.hint.place(Math.min(ui.hintAt.x + 14, w - 220), Math.max(4, ui.hintAt.y - 34), 220, 24);
  };

  return ui;
}

export { SIDE_PAD };
