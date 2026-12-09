// What an app in an ordinary window (`threert_desktop::run_app`, `"window": "app"`) gets from
// hosts/desktop: the bridge (`__native.desktop`), the input the host forwards through
// `__desktop_input(kind, a, b, d, text?)` as small typed events, the screen canvas, and
// `ThreeRT.os` (with `photos` when the target enables the host's `photos` feature).
import type { OSAssets, OSPhotos } from "../../vendor/ThreeRT/runtime/js/os.ts";

export type { OSAssets, OSPhotos };
export * from "../../vendor/ThreeRT/runtime/js/photos.ts";

export interface HostInfo {
  app: string; version: string; home: string; dataDir: string; resources: string; locale: string;
  headless: boolean; test: boolean; pid: number;
  /** "app" (an ordinary window), "pet", or "headless" (tests, shots) */
  window: "app" | "pet" | "headless";
  scene: string | null;
}

export interface Desktop {
  info(): HostInfo;
  readConfig(): string | null;
  writeConfig(json: string): boolean;
  /** a file shipped in the app's resources */
  readBinary(resource: string): ArrayBuffer | null;
  /** the app's cache (<data dir>/cache/<name>; name: letters, digits, "-", "_", ".") */
  readCache(name: string): ArrayBuffer | null;
  writeCache(name: string, data: ArrayBuffer | ArrayBufferView): boolean;
  removeCache(name: string): boolean;
  /** frame cap (the display's rate at most) */
  setFps(fps: number): void;
  setCursor(name: "default" | "pointer" | "grab" | "grabbing" | "move" | "text"): void;
  /** full screen on, off, or toggled (no argument) */
  setFullscreen(on?: boolean): void;
  /** open an http(s) / mailto URL or a System Settings pane, e.g. PHOTOS_SETTINGS_URL */
  openURL(url: string): boolean;
  focus(): void;
  quit(): void;
}

const g = globalThis as any;
const noop = () => {};
export const desktop: Desktop = g.__native?.desktop ?? {
  info: () => ({ app: "", version: "0", home: "", dataDir: "", resources: "", locale: "en-US", headless: false, test: false, pid: 0, window: "app", scene: null }),
  readConfig: () => null, writeConfig: () => false, readBinary: () => null, readCache: () => null, writeCache: () => false, removeCache: () => false,
  setFps: noop, setCursor: noop, setFullscreen: noop, openURL: () => false, focus: noop, quit: noop,
};

/** System Settings › Privacy & Security › Photos (for a denied-access screen) */
export const PHOTOS_SETTINGS_URL = "x-apple.systempreferences:com.apple.preference.security?Privacy_Photos";
export const sys: { now(): number; exit(code?: number): void; shot(path: string): void; log?(s: string): void } =
  g.__native?.sys ?? { now: () => performance.now(), exit: noop, shot: noop };
/** the window's canvas (three.js: `new WebGPURenderer({ canvas })`) */
export const canvas: HTMLCanvasElement = g.__threertGpuCanvas;
export const os: OSAssets = g.ThreeRT?.os;
export const photos: OSPhotos = g.ThreeRT?.os?.photos;

/** Modifier bits of `mods` */
export const Mod = { cmd: 1, ctrl: 2, alt: 4, shift: 8 } as const;

export type Input =
  | { kind: "move"; x: number; y: number }
  | { kind: "down" | "up"; x: number; y: number; button: number }
  /** px (trackpads: precise; wheels: 40 px a notch, `lines`); phase "start" | "move" | "end" | "cancel" | "" */
  | { kind: "wheel"; dx: number; dy: number; lines: boolean; phase: string }
  /** trackpad pinch: + to zoom in (fraction of the current scale) */
  | { kind: "pinch"; delta: number }
  /** trackpad rotation, degrees */
  | { kind: "twist"; delta: number }
  /** trackpad two-finger double tap */
  | { kind: "smartzoom" }
  | { kind: "key"; key: string; text: string; mods: number; repeat: boolean }
  | { kind: "keyup"; key: string; mods: number }
  | { kind: "mods"; mods: number }
  | { kind: "focus" | "visibility"; on: boolean }
  | { kind: "leave" };

const listeners: ((e: Input) => void)[] = [];
export function onInput(fn: (e: Input) => void): () => void {
  listeners.push(fn);
  return () => { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); };
}
/** Feed an event as if the host sent it (tests). */
export function emit(e: Input) { for (const l of listeners.slice()) l(e); }

g.__desktop_input = (kind: string, a: number, b: number, d: number, text?: string) => {
  switch (kind) {
    case "move": emit({ kind, x: a, y: b }); break;
    case "down": case "up": emit({ kind, x: a, y: b, button: d }); break;
    case "wheel": emit({ kind, dx: a, dy: b, lines: d > 0, phase: text ?? "" }); break;
    case "pinch": emit({ kind, delta: a }); break;
    case "twist": emit({ kind, delta: a }); break;
    case "smartzoom": emit({ kind }); break;
    case "key": {
      const [key, t] = (text ?? "").split("\u0000");
      emit({ kind, key: key ?? "", text: t ?? "", mods: a, repeat: b > 0 });
      break;
    }
    case "keyup": emit({ kind, key: text ?? "", mods: a }); break;
    case "mods": emit({ kind, mods: a }); break;
    case "focus": case "visibility": emit({ kind, on: a > 0 }); break;
    case "leave": emit({ kind }); break;
  }
};

const quitters: (() => void)[] = [];
export function onQuit(fn: () => void) { quitters.push(fn); }
g.__desktop_quit = () => { for (const q of quitters) { try { q(); } catch { /* */ } } };

/** ⌘Q quits, ⌃⌘F / F toggles full screen, Escape leaves it: the keys every app window answers. */
export function standardKeys(options: { fullscreenKey?: string | null } = {}) {
  const fk = options.fullscreenKey === undefined ? "f" : options.fullscreenKey;
  return onInput((e) => {
    if (e.kind !== "key") return;
    if (e.mods & Mod.cmd && e.key.toLowerCase() === "q") desktop.quit();
    else if ((e.mods & Mod.cmd && e.mods & Mod.ctrl && e.key.toLowerCase() === "f") || (fk && !e.mods && e.key.toLowerCase() === fk)) desktop.setFullscreen();
  });
}
