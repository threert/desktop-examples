// Everything the screensaver takes from the OS, through `ThreeRT.os`: the apps (Dock first, then
// the running ones, then the rest) as one icon atlas, a second small atlas of shell icons and
// symbols (stars, the Trash, the cursor, the user's picture...), the desktop picture, the accent
// colour, the window layout and the system sounds.
import * as THREE from "three/webgpu";
import type { IconAtlas, OSApp, OSAppearance, OSAssets, OSScreen, OSWindow } from "../../../vendor/ThreeRT/runtime/js/os.ts";
import { atlasTexture } from "./tiles.ts";

export const os: OSAssets = (globalThis as any).ThreeRT.os;

/** The small props atlas: name → source. */
export const PROPS = {
  star: "symbol:star.fill?color=ffd23f&weight=bold",
  trash: "system:trash",
  trashFull: "system:trash-full",
  cursor: "cursor:arrow",
  hand: "cursor:open-hand",
  user: "user:",
  folder: "system:folder",
  pdf: "type:pdf",
  heart: "symbol:heart.fill?color=ff4d6d&weight=bold",
  bolt: "symbol:bolt.fill?color=ffd23f&weight=bold",
  flag: "symbol:flag.checkered?color=ffffff&weight=bold",
  sparkle: "symbol:sparkles?color=ffffff",
  alert: "system:alert",
  home: "system:home",
} as const;
export type Prop = keyof typeof PROPS;

export interface Assets {
  apps: OSApp[];
  atlas: IconAtlas | null;
  tex: THREE.Texture | null;
  props: IconAtlas | null;
  propsTex: THREE.Texture | null;
  prop(name: Prop): number;
  hasProp(name: Prop): boolean;
  dock: Set<string>;
  running: Set<string>;
  wallpaper: THREE.Texture | null;
  wallAspect: number;
  /** a still of the screen as it was when the saver started (only if Screen Recording is already
   *  allowed: the saver never asks) */
  desktop: THREE.Texture | null;
  /** stills of the open windows by window id (same condition as `desktop`) */
  windowShots: Map<number, { tex: THREE.Texture; aspect: number }>;
  fill: THREE.Color;
  appearance: OSAppearance;
  accent: THREE.Color;
  screens: OSScreen[];
  windows: OSWindow[];
  sounds: Set<string>;
  user: { name: string; fullName: string };
  timings: Record<string, number>;
}

const MAX_APPS = 320;

/** `screenStill`: the screen captured before the app drew anything (null without permission);
 *  `captureWindows`: stills of the open windows for Hop's ledges may be taken (not with --no-capture) */
export async function loadAssets(screenStill: ImageBitmap | null, captureWindows = true): Promise<Assets> {
  const timings: Record<string, number> = {};
  const t = () => performance.now();
  // the desktop picture and the screen still load while the apps are scanned and drawn
  const timed = <T>(name: string, p: Promise<T>) => { const s = t(); return p.then((v) => { timings[name] = t() - s; return v; }); };
  const wallpaperP = timed("wallpaper", os.wallpaper({ maxSize: 2560 }).catch(() => null));
  let t0 = t();
  const all = await os.apps();
  timings.apps = t() - t0;

  const dockList = os.dock();
  const runningList = os.running();
  const dock = new Set(dockList.map((a) => a.id));
  const running = new Set(runningList.map((a) => a.id));
  // order: the Dock (as you keep it), then what is running, then everything else; skip helpers
  const seen = new Set<string>();
  const apps: OSApp[] = [];
  const add = (a: OSApp) => { if (!seen.has(a.id)) { seen.add(a.id); apps.push(a); } };
  const byId = new Map(all.map((a) => [a.id, a]));
  for (const a of dockList) add(byId.get(a.id) ?? a);
  for (const a of runningList) add(byId.get(a.id) ?? a);
  for (const a of all) add(a);
  apps.splice(MAX_APPS);

  t0 = t();
  let atlas: IconAtlas | null = null;
  if (os.has("icons") && apps.length) {
    const cell = apps.length > 200 ? 160 : 192;
    atlas = await os.iconAtlas(apps, { size: cell }).catch((e) => { console.warn(`icon atlas: ${e}`); return null; });
  }
  timings.atlas = t() - t0;
  // drop apps whose icon could not be drawn (keep their atlas cells: indices stay valid)
  const usable = atlas ? apps.filter((_, i) => !atlas!.missing.has(i)) : apps;
  const atlasIndex = new Map(apps.map((a, i) => [a.id, i]));

  t0 = t();
  const propNames = Object.keys(PROPS) as Prop[];
  const props = os.has("icons")
    ? await os.iconAtlas(propNames.map((p) => PROPS[p]), { size: 256, cols: 8 }).catch(() => null)
    : null;
  timings.props = t() - t0;

  const wp = await wallpaperP;
  let wallpaper: THREE.Texture | null = null;
  let wallAspect = 16 / 10;
  if (wp?.image) {
    wallpaper = new THREE.Texture(wp.image as unknown as HTMLImageElement);
    wallpaper.colorSpace = THREE.SRGBColorSpace;
    wallpaper.generateMipmaps = true;
    wallpaper.minFilter = THREE.LinearMipmapLinearFilter;
    wallpaper.needsUpdate = true;
    wallAspect = wp.image.width / Math.max(1, wp.image.height);
  }
  let desktop: THREE.Texture | null = null;
  {
    const shot = screenStill;
    if (shot) {
      desktop = new THREE.Texture(shot as unknown as HTMLImageElement);
      desktop.colorSpace = THREE.SRGBColorSpace;
      desktop.generateMipmaps = false;
      desktop.minFilter = THREE.LinearFilter;
      desktop.needsUpdate = true;
    }
  }
  const windows = os.windows();
  const windowShots = new Map<number, { tex: THREE.Texture; aspect: number }>();
  if (desktop && captureWindows) {
    // only Hop needs these, later: they arrive in the background instead of holding up the start
    for (const w of windows.filter((w) => w.layer === 0 && w.width > 160 && w.height > 100).slice(0, 12)) {
      os.capture(w, { maxSize: 900 }).then((img) => {
        if (!img) return;
        const tex = new THREE.Texture(img as unknown as HTMLImageElement);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.needsUpdate = true;
        windowShots.set(w.id, { tex, aspect: img.width / Math.max(1, img.height) });
      }, () => {});
    }
  }
  const appearance = os.appearance();
  const accent = new THREE.Color().setRGB(...appearance.accent, THREE.SRGBColorSpace);
  const fill = wp?.fill ? new THREE.Color().setRGB(...wp.fill, THREE.SRGBColorSpace) : new THREE.Color(appearance.dark ? 0x101218 : 0xdfe4ec);

  const result: Assets = {
    apps: usable.map((a) => ({ ...a, atlasIndex: atlasIndex.get(a.id)! }) as OSApp & { atlasIndex: number }),
    atlas, tex: atlas ? atlasTexture(atlas) : null,
    props, propsTex: props ? atlasTexture(props) : null,
    prop: (name) => propNames.indexOf(name),
    hasProp: (name) => !!props && !props.missing.has(propNames.indexOf(name)),
    dock, running,
    wallpaper, wallAspect, fill, desktop,
    appearance, accent,
    screens: os.screens(),
    windows, windowShots,
    sounds: new Set(os.sounds()),
    user: os.user(),
    timings,
  };
  return result;
}

/** The atlas cell of an app (apps keep their index into the atlas). */
export function cellOf(app: OSApp): number {
  return (app as OSApp & { atlasIndex: number }).atlasIndex;
}

// ------------------------------------------------------------------------------- sounds

const lastPlayed = new Map<string, number>();
let budget = 0, budgetAt = 0;

/** Play a system sound, gently rate-limited (per name and overall). */
export function sfx(name: string, volume = 0.5, minGapMs = 60): void {
  if (!os.has("playSound")) return;
  const now = performance.now();
  if (now - (lastPlayed.get(name) ?? -1e9) < minGapMs) return;
  if (now - budgetAt > 1000) { budget = 0; budgetAt = now; }
  if (budget >= 14) return;
  budget++;
  lastPlayed.set(name, now);
  os.playSound(name, { volume });
}
