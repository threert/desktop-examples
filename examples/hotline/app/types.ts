import type { DirEntry } from "../plugins/sdk.ts";
import type { Agents, Conversation, MemoryItem, Permission, SessionInfo, Workspace } from "./agent.ts";
import type { Stage } from "./stage.ts";

export type Lang = "zh" | "en";
export type Mode = null | "onboard" | "cabinet" | "transcript" | "settings" | "dial" | "menu";

export interface Config {
  v: 1;
  onboarded: boolean;
  agent: string | null;
  cwd: string | null;
  permission: Permission;
  voice: boolean;
  voiceLocale: string;
  lang: Lang;
  sessionId: string | null;
  model: string | null;
  leaves: number;
  fps: number;
  /** MSAA on the 3D pass (off saves GPU memory and fill) */
  antialias: boolean;
  /** float above other windows */
  onTop: boolean;
  /** the last view (turned / tilted / zoomed), restored at launch */
  view: { yaw: number; pitch: number; zoom: number } | null;
  dial: string[];
}

export interface Draft {
  agent: string | null;
  cwd: string | null;
  permission: Permission;
  voice: boolean;
  lang: Lang;
  resume: boolean;
}

export interface App {
  cfg: Config;
  stage: Stage;
  agents: Agents;
  convo: Conversation | null;
  mode: Mode;
  tab: number;
  step: number;
  draft: Draft;
  workspaces: Workspace[];
  cab: { for: string; entries: DirEntry[]; git: string; memory: MemoryItem[]; sessions: SessionInfo[] };
  input: { open: boolean; text: string; preedit: string; focused: boolean; caret: boolean };
  bubble: { title: string; text: string; until: number; sticky: boolean };
  call: { active: boolean; listening: boolean; partial: string; speaking: boolean; level: number; thinking: boolean };
  dnd: boolean;
  hoverPick: string | null;
  tr(zh: string, en: string): string;
  // actions
  setMode(m: Mode, tab?: number): void;
  saveConfig(): void;
  send(text: string, via?: "text" | "voice"): void;
  ui(id: string, data?: unknown): void;
  dirty(): void;
}
