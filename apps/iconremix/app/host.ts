// The host bridge (`__native.desktop`, apps/iconremix/targets/desktop/src/main.rs) and the input the host
// forwards through `__desktop_input(kind, a, b, d, text?)`, turned into small typed events.

export interface Info {
  app: string; version: string; home: string; dataDir: string; resources: string; locale: string;
  headless: boolean; test: boolean; pid: number;
  /** "saver" covers the main screen; "window" is the development window */
  window: "saver" | "window" | "headless";
  mode: string | null;
  /** start hidden and show after this many idle seconds (a real screensaver) */
  idle: number | null;
  /** --seed: Blast's random choices replay exactly (null: a new seed every launch) */
  seed?: number | null;
  /** keep the user's screen out of the app: no screen or window stills (recordings) */
  noCapture?: boolean;
  /** rendering offline into a video (--record) */
  recording?: boolean;
}

export interface Desktop {
  info(): Info;
  readConfig(): string | null;
  writeConfig(json: string): boolean;
  readBinary(resource: string): ArrayBuffer | null;
  setFps(fps: number): void;
  setCursor(name: string): void;
  setCursorVisible(on: boolean): void;
  show(on: boolean): void;
  focus(): void;
  quit(): void;
  /** --record: write frames from now on (true) or pause (false) */
  record?(on: boolean): void;
}

const g = globalThis as any;
const noop = () => {};
export const desktop: Desktop = g.__native?.desktop ?? {
  info: () => ({ app: "Icon Remix", version: "0", home: "", dataDir: "", resources: "", locale: "en-US", headless: false, test: false, pid: 0, window: "window", mode: null, idle: null }),
  readConfig: () => null, writeConfig: () => false, readBinary: () => null,
  setFps: noop, setCursor: noop, setCursorVisible: noop, show: noop, focus: noop, quit: noop,
};
export const sys: { now(): number; exit(code?: number): void; shot(path: string): void } =
  g.__native?.sys ?? { now: () => performance.now(), exit: noop, shot: noop };
export const canvas: HTMLCanvasElement = g.__threertGpuCanvas;

export type Input =
  | { kind: "move"; x: number; y: number }
  | { kind: "down" | "up"; x: number; y: number; button: number }
  | { kind: "wheel"; dx: number; dy: number }
  | { kind: "key"; key: string; text: string; mods: number; repeat: boolean }
  | { kind: "keyup"; key: string; mods: number }
  | { kind: "focus" | "visibility"; on: boolean }
  | { kind: "leave" }
  | { kind: "pinch"; delta: number };

const listeners: ((e: Input) => void)[] = [];
export function onInput(fn: (e: Input) => void) { listeners.push(fn); }

/** Feed an event as if the host sent it (tests). */
export function emit(e: Input) { for (const l of listeners) l(e); }

g.__desktop_input = (kind: string, a: number, b: number, d: number, text?: string) => {
  switch (kind) {
    case "move": emit({ kind, x: a, y: b }); break;
    case "down": case "up": emit({ kind, x: a, y: b, button: d }); break;
    case "wheel": emit({ kind, dx: a, dy: b }); break;
    case "key": {
      const [key, t] = (text ?? "").split("\u0000");
      emit({ kind, key: key ?? "", text: t ?? "", mods: a, repeat: b > 0 });
      break;
    }
    case "keyup": emit({ kind, key: text ?? "", mods: a }); break;
    case "focus": case "visibility": emit({ kind, on: a > 0 }); break;
    case "leave": emit({ kind }); break;
    case "pinch": emit({ kind, delta: a }); break;
  }
};

const quitters: (() => void)[] = [];
export function onQuit(fn: () => void) { quitters.push(fn); }
g.__desktop_quit = () => { for (const q of quitters) { try { q(); } catch { /* */ } } };
