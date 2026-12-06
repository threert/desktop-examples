// The app side of agent plugins: load them into their realms, detect what is installed, and run
// a conversation (one turn at a time) against the chosen one.
import type { AgentEvent, Line, MemoryItem, Permission, SessionInfo, Workspace } from "../plugins/sdk.ts";
import { native } from "./native.ts";

export type { Line, MemoryItem, Permission, SessionInfo, Workspace };

export interface PluginInfo {
  id: string;
  name: string;
  description: string;
  mark: string;
  color: string;
  origin: "bundled" | "user";
  installed: boolean;
  path?: string;
  version?: string;
  hint?: string;
  error?: string;
}

export class Agents {
  list: PluginInfo[] = [];
  onChange: () => void = () => {};
  private listeners = new Map<string, (e: AgentEvent) => void>();

  constructor() {
    (globalThis as any).__desktop_plugin = (id: string, e: AgentEvent) => {
      if (e?.type === "version") {
        const p = this.get(id);
        if (p) { p.version = e.version; this.onChange(); }
        return;
      }
      this.listeners.get(id)?.(e);
    };
  }

  load() {
    this.list = [];
    for (const src of native.pluginSources()) {
      const id = src.file;
      try {
        const meta = native.pluginLoad(id, src.source);
        const det = this.call<{ installed: boolean; path?: string; version?: string; hint?: string }>(id, "detect") ?? { installed: false };
        this.list.push({
          id, name: meta.name ?? id, description: meta.description ?? "", mark: meta.mark || (meta.name ?? id)[0], color: meta.color || "#999",
          origin: src.origin, installed: !!det.installed, path: det.path, version: det.version ?? meta.version, hint: det.hint,
        });
        if (det.installed) this.call(id, "probe");
      } catch (e) {
        this.list.push({ id, name: id, description: "", mark: "?", color: "#999", origin: src.origin, installed: false, error: String(e) });
      }
    }
    // installed first, the demo last
    this.list.sort((a, b) => Number(b.installed) - Number(a.installed) || Number(a.id === "demo") - Number(b.id === "demo"));
  }

  get(id: string | null | undefined) { return this.list.find((p) => p.id === id) ?? null; }

  call<T = unknown>(id: string, method: string, ...args: unknown[]): T | null {
    try { return native.pluginCall(id, method, JSON.stringify(args)) as T; } catch (e) { console.warn(String(e)); return null; }
  }

  listen(id: string, f: (e: AgentEvent) => void) { this.listeners.set(id, f); }
}

export type Status = "idle" | "starting" | "thinking" | "working" | "writing" | "error";

export interface Tool { id: string; title: string; status: "running" | "done" | "error" }

export interface TurnResult { ok: boolean; text: string; costUsd?: number; durationMs?: number; via: "text" | "voice" }

export class Conversation {
  status: Status = "idle";
  detail = "";
  lines: Line[] = [];
  streaming = "";
  tools: Tool[] = [];
  error = "";
  turnStarted = 0;
  costUsd = 0;
  via: "text" | "voice" = "text";
  onChange: () => void = () => {};
  onDone: (r: TurnResult) => void = () => {};
  onSession: (id: string) => void = () => {};

  constructor(private agents: Agents, public pluginId: string, public cwd: string, public sessionId: string | null, public permission: Permission, public model: string | null) {
    agents.listen(pluginId, (e) => this.event(e));
  }

  get busy() { return this.status !== "idle" && this.status !== "error"; }

  /** Load the tail of the resumed session so the room shows where we left off. */
  loadHistory() {
    if (!this.sessionId) return;
    const lines = this.agents.call<Line[]>(this.pluginId, "transcript", this.cwd, this.sessionId, 30);
    if (lines?.length) { this.lines = lines; this.onChange(); }
  }

  send(prompt: string, via: "text" | "voice" = "text"): boolean {
    if (this.busy || !prompt.trim()) return false;
    this.via = via;
    this.error = "";
    this.streaming = "";
    this.tools = [];
    this.lines.push({ role: "user", text: prompt.trim() });
    this.turnStarted = Date.now();
    const ok = this.agents.call<boolean>(this.pluginId, "send", { prompt: prompt.trim(), cwd: this.cwd, sessionId: this.sessionId, permission: this.permission, model: this.model });
    if (!ok) { this.status = "error"; this.error = "the agent is busy"; this.onChange(); return false; }
    this.status = "starting";
    this.onChange();
    return true;
  }

  cancel() { if (this.busy) this.agents.call(this.pluginId, "cancel"); }

  newSession() {
    this.cancel();
    this.sessionId = null;
    this.lines = [];
    this.streaming = "";
    this.tools = [];
    this.status = "idle";
    this.onChange();
  }

  private event(e: AgentEvent) {
    switch (e.type) {
      case "session":
        if (e.sessionId !== this.sessionId) { this.sessionId = e.sessionId; this.onSession(e.sessionId); }
        break;
      case "status":
        this.status = e.state === "starting" ? "starting" : e.state;
        if (e.detail) this.detail = e.detail;
        break;
      case "text":
        this.streaming += e.delta;
        this.status = "writing";
        break;
      case "message":
        // a complete assistant message: commit what streamed (or this text) as a line
        if (this.streaming.trim()) { this.lines.push({ role: "agent", text: this.streaming.trim() }); this.streaming = ""; }
        else if (e.text.trim()) this.lines.push({ role: "agent", text: e.text.trim() });
        break;
      case "tool": {
        const t = this.tools.find((x) => x.id === e.id);
        if (t) t.status = e.status;
        else { this.tools.push({ id: e.id, title: e.title, status: e.status }); this.lines.push({ role: "tool", text: e.title }); }
        if (e.status === "running") { this.status = "working"; this.detail = e.title; }
        break;
      }
      case "error":
        this.error = e.message;
        break;
      case "done": {
        if (this.streaming.trim()) { this.lines.push({ role: "agent", text: this.streaming.trim() }); this.streaming = ""; }
        if (e.sessionId && e.sessionId !== this.sessionId) { this.sessionId = e.sessionId; this.onSession(e.sessionId); }
        if (e.costUsd) this.costUsd += e.costUsd;
        this.status = e.ok ? "idle" : this.error ? "error" : "idle";
        const last = [...this.lines].reverse().find((l) => l.role === "agent");
        const text = e.result?.trim() || (last ? last.text : "") || this.error;
        if (e.ok && text && !this.lines.some((l) => l.role === "agent" && l.text === text.trim()) && this.lines[this.lines.length - 1]?.role !== "agent") this.lines.push({ role: "agent", text });
        this.detail = "";
        this.onChange();
        this.onDone({ ok: e.ok, text, costUsd: e.costUsd, durationMs: e.durationMs, via: this.via });
        return;
      }
    }
    if (this.lines.length > 200) this.lines.splice(0, this.lines.length - 200);
    this.onChange();
  }
}
