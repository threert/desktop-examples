// Where the pictures come from: the user's library (ThreeRT.os.photos) or, for README renders,
// tests and a first look without access, a synthetic library of painted landscapes (`--scene demo`).
// Both look the same to the rest of the app.
import type { OSPhotos, PhotoLibrary, PhotoAnalysis, PhotoAlbum } from "../../../packages/shell/index.ts";
import { PhotoFlag } from "../../../packages/shell/index.ts";

/** anything three.js can upload: an ImageBitmap from the host or an OffscreenCanvas */
export type Picture = { width: number; height: number };

export interface Album { title: string; kind: string; members: Uint32Array; start: number | null; end: number | null }

export interface Source {
  kind: "photos" | "demo";
  count: number;
  ids: readonly string[];
  time: Float64Array;
  modified: Float64Array;
  width: Uint32Array;
  height: Uint32Array;
  flags: Uint32Array;
  lat: Float32Array;
  lon: Float32Array;
  /** fingerprint for caches: changes when the library does */
  stamp: string;
  /** photos worth hanging: no videos, screenshots or hidden ones */
  candidates(): Uint32Array;
  albums(): Promise<Album[]>;
  /** aspect-fit cells (transparent around), uv(k) = [u0, v0, u1, v1] from the top left */
  atlas(indices: ArrayLike<number>, cell: number, cols: number): Promise<{ image: Picture; uv(k: number): [number, number, number, number]; missing: ReadonlySet<number> }>;
  /** `onProgress(0..1)` follows an iCloud download (not called when the picture is on the Mac) */
  image(i: number, maxSize: number, network: boolean, onProgress?: (f: number) => void): Promise<Picture>;
  live(i: number, maxSize: number): Promise<{ frames: Picture[]; fps: number; still: number } | null>;
  analyze(indices: Uint32Array, onProgress: (done: number, total: number) => void): Promise<PhotoAnalysis>;
  /** main-thread work the source has queued (the demo's painting): do some, within `ms` */
  idle?(ms: number): void;
  /** true while such work is queued (frames keep coming until it is done) */
  pending?(): boolean;
  /** called when work is queued */
  onWork?: () => void;
}

export function photoSource(p: OSPhotos, lib: PhotoLibrary): Source {
  let maxMod = 0;
  for (let i = 0; i < lib.count; i++) if (lib.modified[i] > maxMod) maxMod = lib.modified[i];
  return {
    kind: "photos",
    count: lib.count, ids: lib.ids, time: lib.time, modified: lib.modified, width: lib.width, height: lib.height,
    flags: lib.flags, lat: lib.lat, lon: lib.lon,
    stamp: `${lib.count}-${Math.round(maxMod)}-${lib.ids[0] ?? ""}-${lib.ids[lib.count - 1] ?? ""}`,
    candidates: () => lib.select({ without: ["video", "screenshot", "hidden"] }),
    async albums() {
      const all: PhotoAlbum[] = await p.albums();
      return all.map((a) => ({ title: a.title, kind: a.kind, members: a.members, start: a.start, end: a.end }));
    },
    async atlas(indices, cell, cols) {
      const a = await p.atlas(indices, { cell, cols, crop: false });
      return { image: a.image, uv: (k) => a.uv(k), missing: a.missing };
    },
    image: (i, maxSize, network, onProgress) => p.image(i, { maxSize, network, onProgress }),
    async live(i, maxSize) {
      const f = await p.live(i, { maxSize, fps: 15, maxFrames: 48 });
      return f ? { frames: f.frames, fps: f.fps, still: f.still } : null;
    },
    analyze: (indices, onProgress) => p.analyze(indices, { features: ["aesthetics", "featurePrint", "faces"], size: 300, batch: 48, onProgress }),
  };
}

// ------------------------------------------------------------------------------ the demo library

function rng(seed: number) {
  let s = (seed * 2654435761) >>> 0 || 1;
  return () => {
    s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };
}

// public places for the demo's placards (no one's photos: painted landscapes)
const DEMO_PLACES: [number, number][] = [
  [35.01, 135.77], [38.72, -9.14], [64.15, -21.94], [46.2, 6.15], [-33.87, 151.21], [43.77, 11.25], [61.22, -149.9],
  [-41.29, 174.78], [37.98, 23.73], [41.39, 2.17], [59.33, 18.07], [21.31, -157.86], [30.27, 120.15], [1.29, 103.85],
];

/** sky/sea/land colours for a time of day */
const PALETTES = [
  { sky: ["#1d3b6e", "#6d8fc4", "#f3c79a"], sun: "#fff1c9", land: ["#2c3550", "#4b5672", "#7a7f96"], sea: "#34507a" },     // dusk blue
  { sky: ["#f06d4f", "#f7a65c", "#fde3a7"], sun: "#fffbe6", land: ["#5b2c3a", "#8a4a4f", "#b8775f"], sea: "#c0644f" },     // sunset
  { sky: ["#7fb3e0", "#b9d7ef", "#eef4f7"], sun: "#ffffff", land: ["#2f4a3a", "#4f6e55", "#8fa58b"], sea: "#3d7aa6" },     // noon
  { sky: ["#0b1026", "#22305a", "#4a4e7a"], sun: "#f5f0d8", land: ["#090b14", "#151a2c", "#262c45"], sea: "#141c38" },     // night
  { sky: ["#a7c4d9", "#d9e4ea", "#f4efe6"], sun: "#fffaf0", land: ["#6c7c8c", "#93a2ae", "#c3ccd2"], sea: "#8ea6b8" },     // snow haze
  { sky: ["#ffb88c", "#ffd9a8", "#fff3d6"], sun: "#ffffff", land: ["#7a5236", "#a9744b", "#d9a66b"], sea: "#d08c5c" },     // desert gold
  { sky: ["#3f5e4f", "#8fb08f", "#e3e9c9"], sun: "#fffbe0", land: ["#1f3326", "#33513a", "#5d7f58"], sea: "#4c7466" },     // forest mist
];

type G = OffscreenCanvasRenderingContext2D;

function ridge(g: G, w: number, h: number, base: number, amp: number, r: () => number, color: string) {
  const n = 64;
  const pts: number[] = [];
  const o1 = r() * 10, o2 = r() * 10, f1 = 1.5 + r() * 2.5, f2 = 5 + r() * 6;
  for (let k = 0; k <= n; k++) {
    const x = k / n;
    pts.push(base - amp * (0.55 * Math.sin(x * f1 * Math.PI + o1) + 0.3 * Math.sin(x * f2 * Math.PI + o2) + 0.15 * Math.sin(x * 23 + o1 * 3)));
  }
  g.beginPath();
  g.moveTo(0, h);
  pts.forEach((y, k) => g.lineTo((k / n) * w, y * h));
  g.lineTo(w, h);
  g.closePath();
  g.fillStyle = color;
  g.fill();
}

/** Paint demo picture `seed` into w×h at the context's current transform. */
/** `t` (0..1) is a moment of the demo's "Live Photo": the sun drifts, the water glitters */
export function paintDemo(g: G, seed: number, w: number, h: number, t = -1) {
  const r = rng(seed + 17);
  const pal = PALETTES[Math.floor(r() * PALETTES.length)];
  const kind = Math.floor(r() * 6);
  const sky = g.createLinearGradient(0, 0, 0, h);
  sky.addColorStop(0, pal.sky[0]); sky.addColorStop(0.55, pal.sky[1]); sky.addColorStop(1, pal.sky[2]);
  g.fillStyle = sky;
  g.fillRect(0, 0, w, h);
  const horizon = 0.45 + r() * 0.25;
  // sun or moon with a glow
  const live = t >= 0 ? t : 0;
  const sx = (0.15 + r() * 0.7 + live * 0.05) * w, sy = (horizon - 0.08 - r() * 0.3 + live * 0.06) * h, sr = Math.min(w, h) * (0.03 + r() * 0.04);
  const glow = g.createRadialGradient(sx, sy, 0, sx, sy, sr * 9);
  glow.addColorStop(0, pal.sun + "cc"); glow.addColorStop(0.15, pal.sun + "55"); glow.addColorStop(1, pal.sun + "00");
  g.fillStyle = glow;
  g.fillRect(0, 0, w, h);
  g.fillStyle = pal.sun;
  g.beginPath(); g.arc(sx, sy, sr, 0, Math.PI * 2); g.fill();
  if (kind === 0 || kind === 1 || kind === 5) {
    // ridges fading into the haze
    const layers = 3 + Math.floor(r() * 2);
    for (let l = 0; l < layers; l++) {
      const t = l / (layers - 1);
      ridge(g, w, h, horizon + t * 0.22, 0.12 - t * 0.05 + r() * 0.05, r, pal.land[Math.min(2, Math.floor((1 - t) * 2.99))]);
    }
  }
  if (kind === 1 || kind === 2) {
    // still water: the sky mirrored, a glitter path
    const wy = (horizon + 0.12) * h;
    const sea = g.createLinearGradient(0, wy, 0, h);
    sea.addColorStop(0, pal.sky[2]); sea.addColorStop(0.3, pal.sea); sea.addColorStop(1, pal.land[0]);
    g.fillStyle = sea;
    g.fillRect(0, wy, w, h - wy);
    g.fillStyle = pal.sun + "88";
    const gr = t >= 0 ? rng(seed * 7 + Math.floor(t * 24)) : r;
    for (let k = 0; k < 24; k++) {
      const y = wy + (k / 40) ** 1.6 * (h - wy);
      const ww = (0.02 + gr() * 0.05) * w * (1 + k / 20);
      g.fillRect(sx - ww / 2 + (gr() - 0.5) * ww, y, ww, Math.max(1, h * 0.004));
    }
  }
  if (kind === 3) {
    // a city at blue hour
    ridge(g, w, h, horizon + 0.2, 0.04, r, pal.land[1]);
    let x = 0;
    while (x < w) {
      const bw = (0.03 + r() * 0.07) * w, bh = (0.08 + r() * 0.3) * h;
      const top = (horizon + 0.18) * h - bh;
      g.fillStyle = pal.land[0];
      g.fillRect(x, top, bw, h - top);
      // lit windows: a few dozen per building
      g.fillStyle = "#ffd88a";
      for (let k = 0; k < 28; k++) g.fillRect(x + bw * (0.1 + 0.8 * r()), top + (h - top) * r() * 0.9 + bh * 0.05, w * 0.005, h * 0.008);
      x += bw + r() * w * 0.01;
    }
  }
  if (kind === 4) {
    // misty forest
    for (let l = 0; l < 4; l++) {
      const a = 0.35 + l * 0.2;
      g.fillStyle = pal.land[Math.min(2, 3 - l)] ;
      g.globalAlpha = a;
      for (let k = 0; k < 26; k++) {
        const tx = r() * w, tw = (0.006 + r() * 0.012) * w * (1 + l);
        g.fillRect(tx, h * (0.15 + r() * 0.2), tw, h);
        g.beginPath();
        g.moveTo(tx - tw * 6, h * (0.55 + r() * 0.2)); g.lineTo(tx + tw / 2, h * (0.1 + r() * 0.2)); g.lineTo(tx + tw * 7, h * (0.55 + r() * 0.2));
        g.fill();
      }
    }
    g.globalAlpha = 1;
    const fog = g.createLinearGradient(0, h * 0.5, 0, h);
    fog.addColorStop(0, pal.sky[2] + "00"); fog.addColorStop(1, pal.sky[2] + "aa");
    g.fillStyle = fog;
    g.fillRect(0, 0, w, h);
  }
  if (kind === 5) {
    // dunes catching the light
    for (let l = 0; l < 3; l++) {
      g.fillStyle = pal.land[2 - l];
      g.beginPath();
      const y0 = (horizon + 0.15 + l * 0.12) * h;
      g.moveTo(0, h);
      g.lineTo(0, y0);
      g.bezierCurveTo(w * 0.3, y0 - h * 0.12 * r(), w * 0.6, y0 + h * 0.1 * r(), w, y0 - h * 0.05);
      g.lineTo(w, h);
      g.fill();
    }
  }
  // the movie only: a few birds cross the sky (off the picture at its first and last frames,
  // so the still and the movie meet without a jump)
  if (t >= 0) {
    const br = rng(seed * 13 + 5);
    const n = 2 + Math.floor(br() * 3), dir = br() < 0.5 ? 1 : -1, y0 = (0.12 + br() * Math.max(0.05, horizon - 0.32)) * h;
    g.strokeStyle = pal === PALETTES[3] ? "rgba(225,228,240,0.7)" : "rgba(30,26,32,0.72)";
    g.lineCap = "round"; g.lineJoin = "round";
    for (let b = 0; b < n; b++) {
      const lag = b * 0.07 + br() * 0.03, span = w * (0.022 + br() * 0.008);
      const u = -0.08 - lag + t * (1.16 + 0.22);
      const x = (dir > 0 ? u : 1 - u) * w, y = y0 + (b % 2 ? 1 : -1) * b * h * 0.025 + Math.sin(t * 5 + b) * h * 0.01;
      const flap = Math.sin(t * 40 + b * 1.7) * 0.55;
      g.lineWidth = Math.max(1, w * 0.0035);
      g.beginPath();
      g.moveTo(x - span, y - span * flap);
      g.quadraticCurveTo(x - span * 0.45, y - span * (0.35 + flap * 0.4), x, y);
      g.quadraticCurveTo(x + span * 0.45, y - span * (0.35 + flap * 0.4), x + span, y - span * flap);
      g.stroke();
    }
  }
  // a soft vignette, like a lens
  const v = g.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.3, w / 2, h / 2, Math.max(w, h) * 0.75);
  v.addColorStop(0, "#00000000"); v.addColorStop(1, "#00000055");
  g.fillStyle = v;
  g.fillRect(0, 0, w, h);
}

export function demoSource(n = 1600): Source {
  const r = rng(7);
  const time = new Float64Array(n), modified = new Float64Array(n), lat = new Float32Array(n), lon = new Float32Array(n);
  const width = new Uint32Array(n), height = new Uint32Array(n), flags = new Uint32Array(n);
  const t0 = Date.UTC(2015, 2, 1), t1 = Date.UTC(2026, 10, 30);
  const ASPECTS: [number, number, number][] = [[4032, 3024, 0.5], [3024, 4032, 0.22], [6000, 4000, 0.12], [4032, 2268, 0.08], [3024, 3024, 0.05], [8000, 2600, 0.03]];
  for (let i = 0; i < n; i++) {
    // denser in later years, like a phone's library
    time[i] = t0 + (t1 - t0) * Math.pow(i / n, 0.8);
    modified[i] = time[i];
    let a = r(), k = 0;
    while (k < ASPECTS.length - 1 && a > ASPECTS[k][2]) { a -= ASPECTS[k][2]; k++; }
    width[i] = ASPECTS[k][0]; height[i] = ASPECTS[k][1];
    flags[i] = (r() < 0.06 ? PhotoFlag.favorite : 0) | (r() < 0.12 ? PhotoFlag.live : 0);
    const p = DEMO_PLACES[Math.floor(r() * DEMO_PLACES.length)];
    if (r() < 0.7) { lat[i] = p[0] + (r() - 0.5) * 0.2; lon[i] = p[1] + (r() - 0.5) * 0.2; } else { lat[i] = NaN; lon[i] = NaN; }
  }
  const queue: { px: number; run: () => void }[] = [];
  let msPerPx = 2e-5;
  const paint = (i: number, w: number, h: number) => {
    const c = new OffscreenCanvas(w, h);
    paintDemo(c.getContext("2d")! as G, i, w, h);
    return c as unknown as Picture;
  };
  const sizeOf = (i: number, max: number): [number, number] => {
    const s = Math.min(1, max / Math.max(width[i], height[i]));
    return [Math.max(1, Math.round(width[i] * s)), Math.max(1, Math.round(height[i] * s))];
  };
  const src: Source = {
    kind: "demo", count: n, ids: Array.from({ length: n }, (_, i) => `demo-${i}`), time, modified, width, height, flags, lat, lon,
    stamp: `demo-${n}-1`,
    candidates: () => Uint32Array.from({ length: n }, (_, i) => i),
    albums: async () => [],
    async atlas(indices, cell, cols) {
      const count = indices.length;
      const rows = Math.ceil(count / cols);
      const c = new OffscreenCanvas(cols * cell, rows * cell);
      const g = c.getContext("2d")! as G;
      for (let k = 0; k < count; k++) {
        const i = indices[k];
        const [w, h] = sizeOf(i, cell);
        g.save();
        g.translate((k % cols) * cell + (cell - w) / 2, Math.floor(k / cols) * cell + (cell - h) / 2);
        g.beginPath(); g.rect(0, 0, w, h); g.clip();
        paintDemo(g, i, w, h);
        g.restore();
      }
      return {
        image: c as unknown as Picture, missing: new Set(),
        uv: (k) => [(k % cols) / cols, Math.floor(k / cols) / rows, (k % cols + 1) / cols, (Math.floor(k / cols) + 1) / rows],
      };
    },
    image(i, maxSize) {
      // painted on the main thread: queued, and done a picture at a time in a frame's spare time
      const [w, h] = sizeOf(i, Math.min(maxSize, 1400));
      return new Promise<Picture>((resolve) => { queue.push({ px: w * h, run: () => resolve(paint(i, w, h)) }); src.onWork?.(); });
    },
    idle(ms) {
      // paint what fits: the cost per pixel is learnt as it goes
      const end = performance.now() + ms;
      queue.sort((a, b) => a.px - b.px);
      let ran = 0;
      while (queue.length) {
        const left = end - performance.now();
        if (left <= 0 || queue[0].px * msPerPx > left) {
          // nothing fits: standing still (a generous budget), trust the estimate a little less,
          // so the queue can't stall on it; while walking, wait
          if (!ran && ms >= 8) msPerPx *= 0.85;
          break;
        }
        ran++;
        const job = queue.shift()!;
        const t0 = performance.now();
        job.run();
        msPerPx = Math.max(msPerPx * 0.7, ((performance.now() - t0) / job.px) * 0.5 + msPerPx * 0.5);
      }
    },
    live(i, maxSize) {
      // a painted movie for the demo's Live Photos: 2 s at 15 fps, painted in spare frame time
      if (!(flags[i] & PhotoFlag.live)) return Promise.resolve(null);
      const [w, h] = sizeOf(i, Math.min(maxSize, 640));
      const n = 30;
      const frames: Picture[] = new Array(n);
      let done = 0;
      return new Promise((resolve) => {
        for (let k = 0; k < n; k++) queue.push({ px: w * h, run: () => {
          const c = new OffscreenCanvas(w, h);
          paintDemo(c.getContext("2d")! as G, i, w, h, k / (n - 1));
          frames[k] = c as unknown as Picture;
          if (++done === n) resolve({ frames, fps: 15, still: 0 });
        } });
        src.onWork?.();
      });
    },
    pending: () => queue.length > 0,
    async analyze(indices, onProgress) {
      const m = indices.length, dim = 8;
      const aesthetics = new Float32Array(m), utility = new Uint8Array(m), faces = new Uint16Array(m), faceArea = new Float32Array(m), ok = new Uint8Array(m).fill(1);
      const fp = new Float32Array(m * dim);
      for (let k = 0; k < m; k++) {
        const rr = rng(indices[k] * 31 + 5);
        aesthetics[k] = rr() * 1.4 - 0.5;
        for (let d = 0; d < dim; d++) fp[k * dim + d] = rr() - 0.5;
      }
      onProgress(m, m);
      return { count: m, ok, aesthetics, utility, faces, faceArea, featurePrint: { dim, data: fp } };
    },
  };
  return src;
}
