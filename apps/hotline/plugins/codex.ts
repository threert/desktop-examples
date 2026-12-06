// OpenAI Codex CLI (`codex`): `codex exec --json` per turn, `codex exec resume <thread> --json`
// to continue. Sessions come from ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl.
import { type AgentPlugin, type Line, type MemoryItem, type SessionInfo, type Workspace, Runner, capture, clip, fileItem, join, parseJson } from "./sdk.ts";

const runner = new Runner();
let threadId: string | null = null;
let doneSent = false;
let lastMessage = "";

const sessionsRoot = () => join(host.home, ".codex/sessions");

/** Newest rollout files first, walking YYYY/MM/DD directories (at most `max`). */
function rollouts(max: number): { path: string; mtime: number }[] {
  const out: { path: string; mtime: number }[] = [];
  const desc = (p: string) => (host.listDir(p, 400) ?? []).filter((d) => d.dir).map((d) => d.name).sort().reverse();
  for (const y of desc(sessionsRoot())) {
    for (const m of desc(join(sessionsRoot(), y))) {
      for (const d of desc(join(sessionsRoot(), y, m))) {
        const dir = join(sessionsRoot(), y, m, d);
        const files = (host.listDir(dir, 2000) ?? []).filter((f) => f.name.endsWith(".jsonl")).sort((a, b) => b.mtime - a.mtime);
        for (const f of files) {
          out.push({ path: join(dir, f.name), mtime: f.mtime });
          if (out.length >= max) return out;
        }
      }
    }
  }
  return out;
}

function meta(path: string): { id: string; cwd: string; title: string } | null {
  const text = host.readText(path, 262144) ?? "";
  let id = "", cwd = "", title = "";
  for (const line of text.split("\n")) {
    const o = parseJson(line);
    if (!o) continue;
    if (o.type === "session_meta") { id = o.payload?.id ?? o.payload?.session_id ?? ""; cwd = o.payload?.cwd ?? ""; }
    if (o.type === "response_item" && o.payload?.type === "message" && o.payload.role === "user") {
      const t = (o.payload.content ?? []).map((c: any) => c?.text ?? "").join(" ");
      if (t.trim() && !t.trimStart().startsWith("<")) { title = clip(t, 90); break; }
    }
  }
  return id ? { id, cwd, title } : null;
}

const codex: AgentPlugin = {
  id: "codex",
  name: "Codex",
  description: "OpenAI's coding agent CLI",
  mark: "X",
  color: "#10a37f",

  detect() {
    const path = host.which("codex");
    return path ? { installed: true, path } : { installed: false, hint: "npm i -g @openai/codex" };
  },

  probe() {
    if (!host.which("codex")) return;
    capture("codex", ["--version"], (out) => {
      const v = out.replace(/^codex-cli\s*/, "").split(/\s/)[0];
      if (v) host.emit({ type: "version", version: v });
    });
  },

  recentWorkspaces(limit) {
    const out: Workspace[] = [];
    for (const r of rollouts(60)) {
      if (out.length >= limit) break;
      const m = meta(r.path);
      if (m?.cwd && !m.cwd.startsWith("/private/tmp") && host.stat(m.cwd)?.dir && !out.some((w) => w.path === m.cwd)) out.push({ path: m.cwd, updated: r.mtime });
    }
    return out;
  },

  sessions(cwd, limit) {
    const out: SessionInfo[] = [];
    for (const r of rollouts(120)) {
      if (out.length >= limit) break;
      const m = meta(r.path);
      if (m && m.cwd === cwd && m.title) out.push({ id: m.id, title: m.title, updated: r.mtime, cwd });
    }
    return out;
  },

  memory(cwd) {
    return [
      fileItem("AGENTS.md", join(cwd, "AGENTS.md"), "project"),
      fileItem("AGENTS.override.md", join(cwd, "AGENTS.override.md"), "project"),
      fileItem("~/.codex/AGENTS.md", join(host.home, ".codex/AGENTS.md"), "user"),
      fileItem("~/.codex/config.toml", join(host.home, ".codex/config.toml"), "user"),
    ].filter((x): x is MemoryItem => !!x);
  },

  transcript(cwd, id, limit) {
    const r = rollouts(200).find((x) => x.path.includes(id));
    if (!r) return [];
    const text = host.readText(r.path, 400000, true) ?? "";
    const lines: Line[] = [];
    for (const line of text.split("\n")) {
      const o = parseJson(line);
      if (o?.type !== "response_item") continue;
      const p = o.payload;
      if (p?.type === "message") {
        const t = (p.content ?? []).map((c: any) => c?.text ?? "").join(" ");
        if (!t.trim() || t.trimStart().startsWith("<")) continue;
        if (p.role === "user") lines.push({ role: "user", text: t });
        else if (p.role === "assistant") lines.push({ role: "agent", text: t });
      } else if (p?.type === "function_call" || p?.type === "custom_tool_call" || p?.type === "local_shell_call") {
        lines.push({ role: "tool", text: clip(p.name ?? "tool", 60) });
      }
    }
    void cwd;
    return lines.slice(-limit);
  },

  send(o) {
    if (runner.busy) return false;
    threadId = o.sessionId ?? null;
    doneSent = false;
    lastMessage = "";
    const sandbox = o.permission === "full" ? "danger-full-access" : o.permission === "edit" ? "workspace-write" : "read-only";
    const args = ["exec"];
    if (o.sessionId) args.push("resume", o.sessionId);
    args.push("--json", "--skip-git-repo-check", "-c", `sandbox_mode="${sandbox}"`, "-c", `approval_policy="never"`);
    if (o.model) args.push("-m", o.model);
    args.push("-"); // the prompt comes on stdin
    host.emit({ type: "status", state: "starting" });
    return runner.start("codex", args, o.cwd, o.prompt);
  },

  cancel() { runner.cancel(); },
  onProc(pid, kind, data) { runner.handle(pid, kind, data); },
};

function finish(ok: boolean, extra: { result?: string } = {}) {
  if (doneSent) return;
  doneSent = true;
  host.emit({ type: "done", ok, sessionId: threadId ?? undefined, result: extra.result ?? lastMessage, durationMs: host.now() - runner.started });
}

runner.onLine = (line) => {
  const o = parseJson(line);
  if (!o) return;
  const item = o.item;
  switch (o.type) {
    case "thread.started":
      threadId = o.thread_id;
      host.emit({ type: "session", sessionId: o.thread_id });
      break;
    case "turn.started":
      host.emit({ type: "status", state: "thinking" });
      break;
    case "item.started":
    case "item.updated":
    case "item.completed": {
      if (!item) break;
      const done = o.type === "item.completed";
      if (item.type === "agent_message" && done) {
        lastMessage = item.text ?? "";
        host.emit({ type: "status", state: "writing" });
        host.emit({ type: "message", text: lastMessage });
      } else if (item.type === "reasoning") {
        host.emit({ type: "status", state: "thinking" });
      } else if (item.type === "command_execution") {
        const title = `$ ${clip(String(item.command ?? "").replace(/^\/bin\/(z|ba)?sh -lc /, "").replace(/^'(.*)'$/, "$1"), 70)}`;
        host.emit({ type: "status", state: "working", detail: title });
        host.emit({ type: "tool", id: item.id, name: "shell", title, status: done ? (item.exit_code === 0 ? "done" : "error") : "running", output: done ? clip(item.aggregated_output ?? "", 400) : undefined });
      } else if (item.type === "file_change") {
        const files = (item.changes ?? []).map((c: any) => c.path?.split("/").pop()).filter(Boolean).join(", ");
        host.emit({ type: "tool", id: item.id, name: "edit", title: `edit ${clip(files, 60)}`, status: done ? "done" : "running" });
      } else if (item.type === "mcp_tool_call" || item.type === "web_search") {
        host.emit({ type: "tool", id: item.id, name: item.type, title: clip(item.tool ?? item.query ?? item.type, 70), status: done ? "done" : "running" });
      } else if (item.type === "error") {
        host.emit({ type: "error", message: item.message ?? "error" });
      }
      break;
    }
    case "turn.completed":
      finish(true);
      break;
    case "turn.failed":
      host.emit({ type: "error", message: o.error?.message ?? "turn failed" });
      finish(false);
      break;
    case "error":
      host.emit({ type: "error", message: o.message ?? "error" });
      break;
  }
};

runner.onExit = (code) => {
  if (doneSent) return;
  if (!runner.cancelled && code !== 0) host.emit({ type: "error", message: runner.stderr.slice(-3).join("\n") || `codex exited with code ${code}` });
  finish(code === 0 && !runner.cancelled, runner.cancelled ? { result: "(hung up)" } : {});
};

globalThis.plugin = codex;
