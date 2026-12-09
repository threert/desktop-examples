// The host bridge (`__native.desktop`, hosts/desktop/src/bridge.rs, the saver window kind) and the
// input it forwards through `__desktop_input(kind, a, b, d, text?)`.

export interface Info {
  app: string; version: string; home: string; dataDir: string; resources: string; locale: string;
  headless: boolean; test: boolean; pid: number; scene?: string | null; recording?: boolean;
  /** "saver" covers the main screen; "window" is the development window */
  window: "saver" | "window" | "headless" | "pet";
  /** start hidden and show after this many idle seconds (a real screensaver) */
  idle: number | null;
}

export interface Desktop {
  info(): Info;
  readBinary(resource: string): ArrayBuffer | null;
  setFps(fps: number): void;
  setCursorVisible(on: boolean): void;
  /** show the window and take the keyboard (true), or hide it and hand the keyboard back */
  show(on: boolean): void;
  /** every pixel is opaque from now on (the window server can skip the desktop below) */
  setOpaque(on: boolean): void;
  /** the pointer on screen, logical points, top-left origin */
  cursor(): [number, number] | null;
  quit(): void;
  /** --record: write frames from now on (true) or pause (false) */
  record?(on: boolean): void;
}

const g = globalThis as any;
const noop = () => {};
export const desktop: Desktop = g.__native?.desktop ?? {
  info: () => ({ app: "Lamella", version: "0", home: "", dataDir: "", resources: "", locale: "en-US", headless: false, test: false, pid: 0, window: "window", idle: null }),
  readBinary: () => null, setFps: noop, setCursorVisible: noop, show: noop, setOpaque: noop, cursor: () => null, quit: noop,
};
export const sys: { now(): number; exit(code?: number): void; shot(path: string): void } =
  g.__native?.sys ?? { now: () => performance.now(), exit: noop, shot: noop };
export const canvas: HTMLCanvasElement = g.__threertGpuCanvas;

export type Input =
  | { kind: "move"; x: number; y: number }
  | { kind: "down" | "up"; x: number; y: number; button: number }
  | { kind: "wheel"; dx: number; dy: number }
  | { kind: "key"; key: string; text: string; mods: number }
  | { kind: "focus" | "visibility"; on: boolean }
  | { kind: "leave" };

const listeners: ((e: Input) => void)[] = [];
export function onInput(fn: (e: Input) => void) { listeners.push(fn); }

/** Feed an event as if the host sent it (tests, the launch take's drawn pointer). */
export function emit(e: Input) { for (const l of listeners) l(e); }

g.__desktop_input = (kind: string, a: number, b: number, d: number, text?: string) => {
  switch (kind) {
    case "move": emit({ kind, x: a, y: b }); break;
    case "down": case "up": emit({ kind, x: a, y: b, button: d }); break;
    case "wheel": emit({ kind, dx: a, dy: b }); break;
    case "key": {
      const [key, t] = (text ?? "").split("\u0000");
      emit({ kind, key: key ?? "", text: t ?? "", mods: a });
      break;
    }
    case "focus": case "visibility": emit({ kind, on: a > 0 }); break;
    case "leave": emit({ kind }); break;
  }
};
