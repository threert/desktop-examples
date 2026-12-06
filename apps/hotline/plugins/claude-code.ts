// Claude Code (`claude`): one `claude -p --output-format stream-json` process per turn, resumed
// by session id. Sessions, titles and auto memory come straight from ~/.claude/projects.
import { type AgentPlugin, type Line, type MemoryItem, type SessionInfo, type Workspace, Runner, capture, clip, fileItem, join, parseJson, toolTitle } from "./sdk.ts";

const runner = new Runner();
const tools = new Map<string, string>(); // tool_use id → title
let sessionId: string | null = null;
let textSoFar = "";

const projectsDir = () => join(host.home, ".claude/projects");
/** Claude Code names a project's directory after its cwd with every non-alphanumeric → "-". */
const encode = (cwd: string) => cwd.replace(/[^a-zA-Z0-9]/g, "-");

/** The first real user prompt in a session file (skips command wrappers and tool results). */
function firstPrompt(text: string): { title: string; cwd?: string } {
  let cwd: string | undefined;
  for (const line of text.split("\n")) {
    const o = parseJson(line);
    if (!o) continue;
    if (!cwd && typeof o.cwd === "string") cwd = o.cwd;
    if (o.type !== "user" || o.isMeta || o.isSidechain) continue;
    const c = o.message?.content;
    const t = typeof c === "string" ? c : Array.isArray(c) ? c.find((x: any) => x?.type === "text")?.text : null;
    if (typeof t === "string" && t.trim() && !t.trimStart().startsWith("<") && !t.startsWith("Caveat:")) return { title: clip(t, 90), cwd };
  }
  return { title: "", cwd };
}

function summary(text: string): string | null {
  for (const line of text.split("\n")) {
    const o = parseJson(line);
    if (o?.type === "summary" && typeof o.summary === "string") return o.summary;
  }
  return null;
}

const claude: AgentPlugin = {
  id: "claude-code",
  name: "Claude Code",
  description: "Anthropic's coding agent in your terminal",
  mark: "C",
  color: "#d97757",

  detect() {
    const path = host.which("claude");
    return path ? { installed: true, path } : { installed: false, hint: "curl -fsSL https://claude.ai/install.sh | bash" };
  },

  probe() {
    if (!host.which("claude")) return;
    capture("claude", ["--version"], (out) => {
      const v = out.split(/\s/)[0];
      if (v) host.emit({ type: "version", version: v });
    });
  },

  recentWorkspaces(limit) {
    const dirs = (host.listDir(projectsDir(), 2000) ?? []).filter((d) => d.dir).sort((a, b) => b.mtime - a.mtime);
    const out: Workspace[] = [];
    for (const d of dirs) {
      if (out.length >= limit) break;
      if (d.name.includes("-lody-chats-") || d.name.includes("-private-tmp") || d.name.includes("-T-")) continue;
      const files = (host.listDir(join(projectsDir(), d.name), 400) ?? []).filter((f) => f.name.endsWith(".jsonl")).sort((a, b) => b.mtime - a.mtime);
      for (const f of files.slice(0, 2)) {
        const cwd = firstPrompt(host.readText(join(projectsDir(), d.name, f.name), 32768) ?? "").cwd;
        if (cwd && host.stat(cwd)?.dir && !out.some((w) => w.path === cwd)) { out.push({ path: cwd, updated: f.mtime }); break; }
      }
    }
    return out;
  },

  sessions(cwd, limit) {
    const dir = join(projectsDir(), encode(cwd));
    const files = (host.listDir(dir, 5000) ?? []).filter((f) => !f.dir && f.name.endsWith(".jsonl")).sort((a, b) => b.mtime - a.mtime);
    const out: SessionInfo[] = [];
    for (const f of files) {
      if (out.length >= limit) break;
      const path = join(dir, f.name);
      const head = host.readText(path, 65536) ?? "";
      const p = firstPrompt(head);
      const title = summary(head) ?? p.title;
      if (!title) continue;
      out.push({ id: f.name.replace(/\.jsonl$/, ""), title, updated: f.mtime, cwd });
    }
    return out;
  },

  memory(cwd) {
    const items: (MemoryItem | null)[] = [
      fileItem("CLAUDE.md", join(cwd, "CLAUDE.md"), "project"),
      fileItem(".claude/CLAUDE.md", join(cwd, ".claude/CLAUDE.md"), "project"),
      fileItem("CLAUDE.local.md", join(cwd, "CLAUDE.local.md"), "project"),
      fileItem("~/.claude/CLAUDE.md", join(host.home, ".claude/CLAUDE.md"), "user"),
    ];
    const memDir = join(projectsDir(), encode(cwd), "memory");
    for (const f of (host.listDir(memDir, 200) ?? []).filter((f) => f.name.endsWith(".md"))) {
      items.push({ label: f.name === "MEMORY.md" ? "MEMORY.md (index)" : f.name.replace(/\.md$/, ""), path: join(memDir, f.name), scope: "auto", size: f.size });
    }
    return items.filter((x): x is MemoryItem => !!x);
  },

  transcript(cwd, id, limit) {
    const text = host.readText(join(projectsDir(), encode(cwd), id + ".jsonl"), 400000, true) ?? "";
    const lines: Line[] = [];
    for (const line of text.split("\n")) {
      const o = parseJson(line);
      if (!o || o.isSidechain || o.isMeta) continue;
      const c = o.message?.content;
      if (o.type === "user") {
        const t = typeof c === "string" ? c : Array.isArray(c) ? c.find((x: any) => x?.type === "text")?.text : null;
        if (typeof t === "string" && t.trim() && !t.trimStart().startsWith("<")) lines.push({ role: "user", text: t });
      } else if (o.type === "assistant" && Array.isArray(c)) {
        for (const b of c) {
          if (b?.type === "text" && b.text?.trim()) lines.push({ role: "agent", text: b.text });
          else if (b?.type === "tool_use") lines.push({ role: "tool", text: toolTitle(b.name, b.input) });
        }
      }
    }
    return lines.slice(-limit);
  },

  send(o) {
    if (runner.busy) return false;
    sessionId = o.sessionId ?? null;
    textSoFar = "";
    tools.clear();
    const mode = o.permission === "full" ? "bypassPermissions" : o.permission === "edit" ? "acceptEdits" : "default";
    const args = ["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--permission-mode", mode];
    if (o.sessionId) args.push("--resume", o.sessionId);
    if (o.model) args.push("--model", o.model);
    host.emit({ type: "status", state: "starting" });
    // the prompt goes in on stdin: no argv quoting, no leading-dash surprises
    return runner.start("claude", args, o.cwd, o.prompt);
  },

  cancel() { runner.cancel(); },

  onProc(pid, kind, data) { runner.handle(pid, kind, data); },
};

runner.onLine = (line) => {
  const o = parseJson(line);
  if (!o) return;
  switch (o.type) {
    case "system":
      if (o.subtype === "init" && o.session_id) { sessionId = o.session_id; host.emit({ type: "session", sessionId: o.session_id }); host.emit({ type: "status", state: "thinking" }); }
      break;
    case "stream_event": {
      const e = o.event;
      if (o.parent_tool_use_id) break; // a subagent's stream
      if (e?.type === "content_block_start" && e.content_block?.type === "thinking") host.emit({ type: "status", state: "thinking" });
      if (e?.type === "content_block_start" && e.content_block?.type === "text") host.emit({ type: "status", state: "writing" });
      if (e?.type === "content_block_delta" && e.delta?.type === "text_delta" && e.delta.text) {
        textSoFar += e.delta.text;
        host.emit({ type: "text", delta: e.delta.text });
      }
      break;
    }
    case "assistant": {
      if (o.parent_tool_use_id) break;
      for (const b of o.message?.content ?? []) {
        if (b?.type === "tool_use" && !tools.has(b.id)) {
          const title = toolTitle(b.name, b.input);
          tools.set(b.id, title);
          host.emit({ type: "status", state: "working", detail: title });
          host.emit({ type: "tool", id: b.id, name: b.name, title, status: "running" });
        } else if (b?.type === "text" && b.text) {
          host.emit({ type: "message", text: b.text });
        }
      }
      break;
    }
    case "user": {
      for (const b of o.message?.content ?? []) {
        if (b?.type === "tool_result" && tools.has(b.tool_use_id)) {
          const out = typeof b.content === "string" ? b.content : Array.isArray(b.content) ? b.content.map((x: any) => x?.text ?? "").join("\n") : "";
          host.emit({ type: "tool", id: b.tool_use_id, name: "", title: tools.get(b.tool_use_id)!, status: b.is_error ? "error" : "done", output: clip(out, 400) });
          host.emit({ type: "status", state: "thinking" });
        }
      }
      break;
    }
    case "result":
      host.emit({ type: "done", ok: !o.is_error && o.subtype === "success", sessionId: o.session_id ?? sessionId ?? undefined, result: o.result, costUsd: o.total_cost_usd, durationMs: o.duration_ms });
      break;
    default:
      if (o.type === undefined && "result" in o && "session_id" in o) {
        host.emit({ type: "done", ok: !o.is_error, sessionId: o.session_id, result: o.result, costUsd: o.total_cost_usd, durationMs: o.duration_ms });
      }
  }
};

let doneSeen = false;
const origEmit = host.emit;
host.emit = (e) => { if (e.type === "done") doneSeen = true; if (e.type === "status" && e.state === "starting") doneSeen = false; origEmit.call(host, e); };

runner.onExit = (code) => {
  if (doneSeen) return;
  if (runner.cancelled) host.emit({ type: "done", ok: false, sessionId: sessionId ?? undefined, result: "(hung up)" });
  else {
    const err = runner.stderr.filter((l) => !/hook/i.test(l)).slice(-3).join("\n");
    host.emit({ type: "error", message: err || `claude exited with code ${code}` });
    host.emit({ type: "done", ok: false, sessionId: sessionId ?? undefined });
  }
};

globalThis.plugin = claude;
