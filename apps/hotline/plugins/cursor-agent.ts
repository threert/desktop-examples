// Cursor Agent CLI (`cursor-agent`), experimental: its stream-json is shaped like Claude Code's
// (system/init → assistant → tool_call started/completed → result). Needs `cursor-agent login`.
import { type AgentPlugin, type MemoryItem, Runner, capture, clip, fileItem, join, parseJson } from "./sdk.ts";

const runner = new Runner();
let chatId: string | null = null;
let doneSent = false;

function toolName(tc: any): { name: string; title: string } {
  const key = tc && typeof tc === "object" ? Object.keys(tc)[0] ?? "tool" : "tool";
  const args = tc?.[key]?.args ?? {};
  const name = key.replace(/ToolCall$/, "");
  const v = args.command ?? args.path ?? args.pattern ?? args.query ?? "";
  return { name, title: v ? `${name} ${clip(String(v), 64)}` : name };
}

const cursor: AgentPlugin = {
  id: "cursor-agent",
  name: "Cursor Agent",
  description: "Cursor's agent CLI (experimental)",
  mark: "▲",
  color: "#7a7aff",
  detect() {
    const path = host.which("cursor-agent");
    return path ? { installed: true, path, hint: "needs `cursor-agent login`" } : { installed: false, hint: "curl https://cursor.com/install -fsS | bash" };
  },
  probe() {
    if (!host.which("cursor-agent")) return;
    capture("cursor-agent", ["--version"], (out) => { if (out) host.emit({ type: "version", version: out.split(/\s/)[0] }); });
  },
  sessions() { return []; },
  memory(cwd) {
    return [fileItem("AGENTS.md", join(cwd, "AGENTS.md"), "project"), fileItem(".cursor/rules", join(cwd, ".cursor/rules"), "project")].filter((x): x is MemoryItem => !!x);
  },
  send(o) {
    if (runner.busy) return false;
    chatId = o.sessionId ?? null;
    doneSent = false;
    const args = ["-p", "--output-format", "stream-json", "--stream-partial-output"];
    if (o.permission !== "read") args.push("--force");
    if (o.sessionId) args.push("--resume", o.sessionId);
    if (o.model) args.push("--model", o.model);
    args.push(o.prompt);
    host.emit({ type: "status", state: "starting" });
    return runner.start("cursor-agent", args, o.cwd);
  },
  cancel() { runner.cancel(); },
  onProc(pid, kind, data) { runner.handle(pid, kind, data); },
};

runner.onLine = (line) => {
  const o = parseJson(line);
  if (!o) return;
  if (o.type === "system" && o.session_id) { chatId = o.session_id; host.emit({ type: "session", sessionId: o.session_id }); host.emit({ type: "status", state: "thinking" }); }
  else if (o.type === "assistant") {
    const t = (o.message?.content ?? []).map((c: any) => c?.text ?? "").join("");
    if (t) { host.emit({ type: "status", state: "writing" }); host.emit({ type: "text", delta: t }); }
  } else if (o.type === "tool_call") {
    const { name, title } = toolName(o.tool_call);
    const id = o.call_id ?? title;
    if (o.subtype === "started") { host.emit({ type: "status", state: "working", detail: title }); host.emit({ type: "tool", id, name, title, status: "running" }); }
    else host.emit({ type: "tool", id, name, title, status: "done" });
  } else if (o.type === "result") {
    doneSent = true;
    host.emit({ type: "done", ok: !o.is_error, sessionId: o.session_id ?? chatId ?? undefined, result: o.result, durationMs: o.duration_ms });
  }
};
runner.onExit = (code) => {
  if (doneSent) return;
  if (!runner.cancelled && code !== 0) host.emit({ type: "error", message: runner.stderr.slice(-3).join("\n") || `cursor-agent exited with code ${code}` });
  host.emit({ type: "done", ok: false, sessionId: chatId ?? undefined });
};

globalThis.plugin = cursor;
