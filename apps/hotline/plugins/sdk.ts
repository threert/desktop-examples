// The Hotline agent-plugin ABI.
//
// A plugin is one TypeScript file compiled to a plain ES2020 script. It runs in a realm of its
// own (on macOS a separate JavaScriptCore global context; elsewhere QuickJS) whose only global
// is `host`, and it defines `globalThis.plugin`. The app calls plugin methods synchronously with
// JSON-serialisable arguments; anything long-running (a turn) reports through `host.emit`.
//
// Drop a compiled plugin into ~/Library/Application Support/ThreeRT Hotline/plugins/<name>.js to
// add an agent (a file with a bundled plugin's name replaces it).

export interface DirEntry { name: string; dir: boolean; size: number; mtime: number }

export interface Host {
  readonly pluginId: string;
  readonly platform: string;
  readonly home: string;
  readonly locale: string;
  env(name: string): string | null;
  /** an executable on the user's login-shell PATH (or an absolute/~ path), or null */
  which(cmd: string): string | null;
  /** monotonic ms */
  now(): number;
  /** wall-clock ms since the epoch */
  time(): number;
  /** start a process (in its own process group); output arrives at plugin.onProc */
  spawn(cmd: string, args: string[], opts?: { cwd?: string; env?: Record<string, string | null>; stdin?: boolean }): number;
  write(pid: number, text: string): boolean;
  closeStdin(pid: number): void;
  /** signal the process group */
  kill(pid: number, signal?: "SIGTERM" | "SIGINT" | "SIGKILL"): boolean;
  /** first (or, with tail, last) maxBytes of a file as text */
  readText(path: string, maxBytes?: number, tail?: boolean): string | null;
  listDir(path: string, limit?: number): DirEntry[] | null;
  stat(path: string): { dir: boolean; size: number; mtime: number } | null;
  /** send an event to the app */
  emit(event: AgentEvent): void;
  log(...args: unknown[]): void;
  after(ms: number, fn: () => void): number;
  cancel(timer: number): void;
}

/** What a turn reports, in the order it happens. */
export type AgentEvent =
  | { type: "version"; version: string }
  | { type: "session"; sessionId: string }
  | { type: "status"; state: "starting" | "thinking" | "working" | "writing"; detail?: string }
  | { type: "text"; delta: string }
  | { type: "message"; text: string }
  | { type: "tool"; id: string; name: string; title: string; status: "running" | "done" | "error"; output?: string }
  | { type: "done"; ok: boolean; sessionId?: string; result?: string; costUsd?: number; durationMs?: number }
  | { type: "error"; message: string };

export interface Detected { installed: boolean; path?: string; version?: string; hint?: string }
export interface SessionInfo { id: string; title: string; updated: number; cwd?: string }
export interface MemoryItem { label: string; path: string; scope: "project" | "user" | "auto"; size: number }
export interface Workspace { path: string; updated: number }
export interface Line { role: "user" | "agent" | "tool"; text: string }

/** read: look but don't touch · edit: may change files in the workspace · full: anything, no questions */
export type Permission = "read" | "edit" | "full";

export interface TurnOptions {
  prompt: string;
  cwd: string;
  sessionId?: string | null;
  permission: Permission;
  model?: string | null;
}

export interface AgentPlugin {
  id: string;
  name: string;
  description?: string;
  version?: string;
  /** a short mark for the UI (1–2 characters) and its colour */
  mark?: string;
  color?: string;
  detect(): Detected;
  /** start async probes (e.g. `--version`); results come back as events */
  probe?(): void;
  recentWorkspaces?(limit: number): Workspace[];
  sessions(cwd: string, limit: number): SessionInfo[];
  memory(cwd: string): MemoryItem[];
  transcript?(cwd: string, sessionId: string, limit: number): Line[];
  /** start a turn; false if one is already running */
  send(opts: TurnOptions): boolean;
  cancel(): void;
  onProc(pid: number, kind: "stdout" | "stderr" | "exit", data: string): void;
}

declare global {
  // eslint-disable-next-line no-var
  var host: Host;
  // eslint-disable-next-line no-var
  var plugin: AgentPlugin;
}

// ------------------------------------------------------------------- helpers shared by plugins

export function join(...parts: string[]): string {
  return parts.filter(Boolean).join("/").replace(/\/+/g, "/");
}

export function expandHome(p: string): string {
  return p === "~" ? host.home : p.startsWith("~/") ? host.home + p.slice(1) : p;
}

export function parseJson(line: string): any {
  if (!line || line.charCodeAt(0) !== 123 /* { */) return null;
  try { return JSON.parse(line); } catch { return null; }
}

export function clip(s: string, n: number): string {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > n ? one.slice(0, n - 1) + "…" : one;
}

export function fileItem(label: string, path: string, scope: MemoryItem["scope"]): MemoryItem | null {
  const st = host.stat(path);
  return st && !st.dir ? { label, path, scope, size: st.size } : null;
}

/** A one-turn-at-a-time process runner with line parsing and a graceful cancel. */
export class Runner {
  pid = 0;
  started = 0;
  cancelled = false;
  stderr: string[] = [];
  onLine: (line: string) => void = () => {};
  onExit: (code: number) => void = () => {};

  get busy() { return this.pid !== 0; }

  start(cmd: string, args: string[], cwd: string, stdinText?: string, env?: Record<string, string | null>): boolean {
    if (this.pid) return false;
    this.cancelled = false;
    this.stderr = [];
    this.started = host.now();
    try {
      this.pid = host.spawn(cmd, args, { cwd, stdin: stdinText !== undefined, env });
    } catch (e) {
      host.emit({ type: "error", message: String((e as Error)?.message ?? e) });
      host.emit({ type: "done", ok: false });
      return false;
    }
    if (stdinText !== undefined) {
      host.write(this.pid, stdinText);
      host.closeStdin(this.pid);
    }
    return true;
  }

  cancel() {
    if (!this.pid) return;
    this.cancelled = true;
    const pid = this.pid;
    host.kill(pid, "SIGINT");
    host.after(1500, () => { if (this.pid === pid) host.kill(pid, "SIGTERM"); });
    host.after(4000, () => { if (this.pid === pid) host.kill(pid, "SIGKILL"); });
  }

  handle(pid: number, kind: string, data: string) {
    if (pid !== this.pid) return;
    if (kind === "stdout") this.onLine(data);
    else if (kind === "stderr") { if (data.trim()) { this.stderr.push(data); if (this.stderr.length > 40) this.stderr.shift(); } }
    else if (kind === "exit") { this.pid = 0; this.onExit(Number(data)); }
  }
}

/** Run a command once and hand back its stdout (for --version probes). */
export function capture(cmd: string, args: string[], done: (out: string, code: number) => void): void {
  let out = "";
  let pid = 0;
  try { pid = host.spawn(cmd, args, {}); } catch { done("", -1); return; }
  const prev = plugin.onProc;
  plugin.onProc = function (p, kind, data) {
    if (p !== pid) return prev.call(plugin, p, kind, data);
    if (kind === "stdout") out += data + "\n";
    else if (kind === "exit") { plugin.onProc = prev; done(out.trim(), Number(data)); }
  };
}

export function toolTitle(name: string, input: any): string {
  if (!input || typeof input !== "object") return name;
  const v = input.command ?? input.cmd ?? input.file_path ?? input.path ?? input.pattern ?? input.url ?? input.query ?? input.description ?? input.prompt;
  if (typeof v === "string" && v) {
    const short = v.startsWith(host.home) ? "~" + v.slice(host.home.length) : v;
    return `${name} ${clip(short, 70)}`;
  }
  return name;
}
