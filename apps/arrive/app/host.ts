// The host bridge (`__native.desktop`, hosts/desktop/src/bridge.rs, the overlay window kind).

export interface Info {
  app: string; version: string; headless: boolean; test: boolean; recording?: boolean; scene?: string | null;
  /** "overlay" covers the main screen; "headless" draws offscreen */
  window: string;
  /** the command line after the binary */
  args?: string[];
}

export interface Desktop {
  info(): Info;
  readBinary(resource: string): ArrayBuffer | null;
  setFps(fps: number): void;
  /** the main screen: frame and visible frame (no menu bar, no Dock), logical points, top-left origin */
  screen?(): { frame: [number, number, number, number]; visible: [number, number, number, number]; scale: number } | null;
  quit(): void;
  /** --record: write frames from now on (true) or pause (false) */
  record?(on: boolean): void;
}

const g = globalThis as any;
const noop = () => {};
export const desktop: Desktop = g.__native?.desktop ?? {
  info: () => ({ app: "Arrive", version: "0", headless: false, test: false, window: "window", args: [] }),
  readBinary: () => null, setFps: noop, quit: noop,
};
export const sys: { now(): number; exit(code?: number): void; shot(path: string): void } =
  g.__native?.sys ?? { now: () => performance.now(), exit: noop, shot: noop };
export const canvas: HTMLCanvasElement = g.__threertGpuCanvas;
