// Ported from Pocketling by Kevin Ngo (https://x.com/kevin_t_ngo), https://github.com/kevintngo/pocketling, MIT.
//
// The desktop host's bridge (`__native.desktop`, hosts/desktop/src/bridge.rs) and the app's config file.

export interface Info {
  app: string; version: string; home: string; dataDir: string; resources: string; locale: string;
  headless: boolean; test: boolean; pid: number; bench?: string | null; scene?: string | null; recording?: boolean; args?: string[];
}

export interface Desktop {
  info(): Info;
  readConfig(): string | null;
  writeConfig(json: string): boolean;
  readBinary(resource: string): ArrayBuffer | null;
  setHitTest(on: boolean): void;
  dragWindow(): void;
  setFps(fps: number): void;
  setFrame(x: number | null, y: number | null, w: number, h: number): void;
  setCursor?(name: string): void;
  focus(): void;
  quit(): void;
  /** the window's frame on screen, logical points, top-left origin: [x, y, w, h] (null headless) */
  windowFrame?(): number[] | null;
  /** the pointer on screen, logical points, top-left origin: [x, y] */
  cursor?(): number[] | null;
  /** --record: write frames from now on (true) or stop (false) */
  record?(on: boolean): void;
}

const g = globalThis as any;
export const desktop: Desktop = g.__native.desktop;
export const sys: { now(): number; exit(code?: number): void; shot(path: string): void } = g.__native.sys;
export const canvas: HTMLCanvasElement = g.__threertGpuCanvas;

/** The app's config file (the host's data dir): one JSON object, a key per concern. */
let cache: Record<string, unknown> | null = null;
export function readStore<T>(key: string): T | null {
  if (!cache) {
    try { cache = JSON.parse(desktop.readConfig() ?? '{}') ?? {}; } catch { cache = {}; }
  }
  return (cache![key] as T) ?? null;
}
export function writeStore(key: string, value: unknown) {
  readStore(key);
  cache![key] = value;
  desktop.writeConfig(JSON.stringify(cache));
}
