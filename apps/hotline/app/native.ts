// The host bridge (`__native.desktop`, see hosts/desktop/src/bridge.rs, plugins.rs and voice.rs).
// In a browser (the Electron baseline) `globalThis.__desktopShim` provides the same surface.
import type { DirEntry } from "../plugins/sdk.ts";

export interface Info { home: string; dataDir: string; resources: string; locale: string; version: string; headless: boolean; test: boolean; pid: number; bench?: string | null; scene?: string | null; handset?: string | null }

export interface NativeHotline {
  info(): Info;
  readConfig(): string | null;
  writeConfig(json: string): boolean;
  readText(path: string, maxBytes?: number, tail?: boolean): string | null;
  readBinary?(resource: string): ArrayBuffer | null;
  writeText(path: string, text: string): boolean;
  listDir(path: string, limit?: number): DirEntry[] | null;
  stat(path: string): { dir: boolean; size: number; mtime: number } | null;
  open(target: string, reveal?: boolean): boolean;
  pickFolder(prompt?: string): void;
  notify(title: string, body: string): void;
  run(tag: string, cmd: string, args: string[], cwd?: string | null): void;
  clipboard(): string | null;
  setHitTest(on: boolean): void;
  setOnTop?(on: boolean): void;
  setCursor?(name: string): void;
  relaunch?(): void;
  dragWindow(): void;
  /** take the keyboard: activates the app (a click on the pet alone does not) */
  focus(): void;
  setFps(fps: number): void;
  setFrame(x: number | null, y: number | null, w: number, h: number): void;
  quit(): void;
  pluginSources(): { file: string; origin: "bundled" | "user"; path: string; source: string }[];
  pluginLoad(id: string, source: string): { id: string; name: string; description: string; version: string; mark: string; color: string };
  pluginUnload(id: string): void;
  pluginCall(id: string, method: string, argsJson: string): unknown;
  which(cmd: string): string | null;
  voiceAvailable(): boolean;
  voiceListen(locale: string): void;
  voiceStop(): void;
  voiceCancel(): void;
  voiceSay(text: string, locale: string): void;
  voiceHush(): void;
  voiceTranscribe(file: string, locale: string): void;
}

const g = globalThis as any;
export const native: NativeHotline = g.__native?.desktop ?? g.__desktopShim;
export const sys: { now(): number; exit(code?: number): void; shot(path: string): void } = g.__native?.sys ?? { now: () => performance.now(), exit() {}, shot() {} };
