// The host bridge: `__native.desktop` on the ThreeRT desktop host (hosts/desktop/src/bridge.rs), or
// `__desktopShim` from the Electron baseline's preload (targets/electron/preload.js). Only the calls
// every example has; Hotline's agent calls are not used here.

export interface Info {
  app: string; version: string; home: string; dataDir: string; resources: string; locale: string;
  headless: boolean; test: boolean; pid: number; bench?: string | null; scene?: string | null;
}

export interface Desktop {
  info(): Info;
  readConfig(): string | null;
  writeConfig(json: string): boolean;
  /** a file shipped in the app's resources (relative path) */
  readBinary(resource: string): ArrayBuffer | null;
  /** take the mouse (true) or let it click through to the desktop (false) */
  setHitTest(on: boolean): void;
  /** move the window with the mouse until the button goes up */
  dragWindow(): void;
  setFps(fps: number): void;
  setCursor?(name: string): void;
  /** take the keyboard: activates the app (a click on the pet alone does not) */
  focus(): void;
  quit(): void;
}

const g = globalThis as any;
export const desktop: Desktop = g.__native?.desktop ?? g.__desktopShim;
export const sys: { now(): number; exit(code?: number): void; shot(path: string): void } =
  g.__native?.sys ?? { now: () => performance.now(), exit() {}, shot() {} };
/** the ThreeRT runtime's WebGPU canvas (the Electron page sets the same global) */
export const canvas: HTMLCanvasElement = g.__threertGpuCanvas;
