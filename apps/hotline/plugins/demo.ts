// Demo agent: no CLI, no tokens. It looks around the workspace with the same host API a real
// plugin uses and narrates what it sees, so the pet can be tried (and measured) offline.
import { type AgentPlugin, type MemoryItem, type SessionInfo, clip, fileItem, join } from "./sdk.ts";

let timers: number[] = [];
let running = false;
let turn = 0;
const history: SessionInfo[] = [];

function later(ms: number, fn: () => void) { timers.push(host.after(ms, fn)); }

function reply(prompt: string, cwd: string): string {
  const zh = /[一-鿿]/.test(prompt);
  const entries = host.listDir(cwd, 200) ?? [];
  const dirs = entries.filter((e) => e.dir && !e.name.startsWith(".")).map((e) => e.name);
  const files = entries.filter((e) => !e.dir && !e.name.startsWith(".")).map((e) => e.name);
  const readme = files.find((f) => /^readme/i.test(f));
  const head = readme ? (host.readText(join(cwd, readme), 600) ?? "").split("\n").find((l) => l.trim() && !l.startsWith("#") && !l.startsWith("<") && !l.startsWith("[")) : "";
  if (zh) {
    return `我是演示助手，没有接真正的模型。你说的是「${clip(prompt, 40)}」。\n我看了一眼 ${cwd.split("/").pop()}：${dirs.length} 个目录、${files.length} 个文件${readme ? `，README 里写着：${clip(head ?? "", 60)}` : ""}。\n接上 Claude Code 或 Codex 之后，我就能真的动手了。`;
  }
  return `I'm the demo agent — no model behind me. You said: "${clip(prompt, 50)}".\nI peeked at ${cwd.split("/").pop()}: ${dirs.length} folders, ${files.length} files${readme ? `; the README says: ${clip(head ?? "", 70)}` : ""}.\nConnect Claude Code or Codex and I can do real work.`;
}

const demo: AgentPlugin = {
  id: "demo",
  name: "Demo agent",
  description: "Offline stand-in: no CLI, no tokens",
  mark: "D",
  color: "#e9b949",
  version: "1.0",
  detect() { return { installed: true, version: "1.0" }; },
  sessions() { return history.slice(0, 20); },
  memory(cwd) {
    return [fileItem("README.md", join(cwd, "README.md"), "project"), fileItem("AGENTS.md", join(cwd, "AGENTS.md"), "project"), fileItem("CLAUDE.md", join(cwd, "CLAUDE.md"), "project")].filter((x): x is MemoryItem => !!x);
  },
  send(o) {
    if (running) return false;
    running = true;
    turn++;
    const sid = o.sessionId ?? `demo-${host.time().toFixed(0)}`;
    if (!history.some((h) => h.id === sid)) history.unshift({ id: sid, title: clip(o.prompt, 80), updated: host.time(), cwd: o.cwd });
    host.emit({ type: "status", state: "starting" });
    later(250, () => { host.emit({ type: "session", sessionId: sid }); host.emit({ type: "status", state: "thinking" }); });
    const steps = [
      { id: `t${turn}a`, title: `ls ${o.cwd.split("/").pop()}` },
      { id: `t${turn}b`, title: "Read README.md" },
      { id: `t${turn}c`, title: "Grep TODO" },
    ];
    let t = 900;
    for (const s of steps) {
      later(t, () => { host.emit({ type: "status", state: "working", detail: s.title }); host.emit({ type: "tool", id: s.id, name: "demo", title: s.title, status: "running" }); });
      t += 1100;
      later(t, () => host.emit({ type: "tool", id: s.id, name: "demo", title: s.title, status: "done" }));
      t += 200;
    }
    const text = reply(o.prompt, o.cwd);
    later(t, () => host.emit({ type: "status", state: "writing" }));
    const chunks = text.match(/[\s\S]{1,6}/g) ?? [];
    for (const ch of chunks) { t += 45; later(t, () => host.emit({ type: "text", delta: ch })); }
    later(t + 120, () => { running = false; timers = []; host.emit({ type: "done", ok: true, sessionId: sid, result: text, durationMs: t, costUsd: 0 }); });
    return true;
  },
  cancel() {
    for (const id of timers) host.cancel(id);
    timers = [];
    if (running) { running = false; host.emit({ type: "done", ok: false, result: "(hung up)" }); }
  },
  onProc() {},
};

globalThis.plugin = demo;
