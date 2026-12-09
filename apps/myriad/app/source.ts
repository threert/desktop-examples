// Where the pictures come from: the photo library (`ThreeRT.os.photos`), or a synthetic library
// (`--scene demo`): ~38k generated "photos" drawn with Canvas 2D (skies, seas, mountains, city
// nights, plates of food, flowers, abstract figures), with times, places, favourites, faces and
// feature prints, behind the same calls. The synthetic library is what README images, the pacing
// scene and the tests use: it never touches the user's photos.
import { PhotoFlag, type OSPhotos, type PhotoAnalysis, type PhotoAtlas, type PhotoFeature, type PhotoFrames, type PhotoLibrary } from "../../../packages/shell/index.ts";

type Img = ImageBitmap;

export interface Provider {
  readonly kind: "photos" | "demo";
  library(): Promise<PhotoLibrary>;
  atlas(indices: ArrayLike<number>, options: { cell: number; cols?: number; network?: boolean; crop?: boolean }): Promise<PhotoAtlas>;
  /** `onProgress(0..1)`: the iCloud download (not called when the picture is local) */
  image(index: number, options: { maxSize: number; network?: boolean; onProgress?: (f: number) => void }): Promise<Img>;
  live(index: number, options: { maxSize: number; fps: number; maxFrames?: number }): Promise<PhotoFrames | null>;
  video(index: number, options: { maxSize: number; fps: number; maxFrames?: number }): Promise<PhotoFrames | null>;
  analyze(indices: ArrayLike<number>, options: { features: PhotoFeature[]; batch?: number; onProgress?: (d: number, t: number) => void }): Promise<PhotoAnalysis>;
}

export function photoProvider(p: OSPhotos): Provider {
  return {
    kind: "photos",
    library: () => p.library(),
    atlas: (ix, o) => p.atlas(ix, o),
    image: (i, o) => p.image(i, o) as Promise<Img>,
    live: (i, o) => p.live(i, o) as Promise<PhotoFrames | null>,
    video: (i, o) => p.video(i, o) as Promise<PhotoFrames | null>,
    analyze: (ix, o) => p.analyze(ix, o),
  };
}

// ------------------------------------------------------------------------------------- synthetic

function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const enum G { Sunset, Beach, Mountain, CityNight, Food, Forest, Snow, People, Flowers, Street, Desert, Document }
const GENRES = 12;

/** Places for the sample library: well-known cities and landscapes (public facts). */
const PLACES: { lat: number; lon: number; mix: G[] }[] = [
  { lat: 38.72, lon: -9.14, mix: [G.Food, G.People, G.Street, G.Sunset, G.Flowers, G.CityNight, G.Document] }, // home: Lisbon
  { lat: 64.15, lon: -21.94, mix: [G.Mountain, G.Snow, G.Beach, G.Sunset] }, // Iceland
  { lat: 35.01, lon: 135.77, mix: [G.Street, G.Food, G.Forest, G.Flowers, G.CityNight] }, // Kyoto
  { lat: 40.71, lon: -74.0, mix: [G.CityNight, G.Street, G.Food, G.People] }, // New York
  { lat: -33.92, lon: 18.42, mix: [G.Beach, G.Mountain, G.Sunset] }, // Cape Town
  { lat: -49.33, lon: -72.89, mix: [G.Mountain, G.Snow, G.Forest] }, // Patagonia
  { lat: -8.41, lon: 115.19, mix: [G.Beach, G.Forest, G.Sunset, G.Food] }, // Bali
  { lat: 48.86, lon: 2.35, mix: [G.Street, G.Food, G.CityNight, G.Flowers] }, // Paris
  { lat: 43.06, lon: 141.35, mix: [G.Snow, G.Food, G.CityNight] }, // Sapporo
  { lat: 46.56, lon: 7.98, mix: [G.Mountain, G.Snow, G.Forest] }, // the Alps
  { lat: 31.1, lon: -4.0, mix: [G.Desert, G.Sunset] }, // Sahara
  { lat: 37.77, lon: -122.42, mix: [G.Street, G.Beach, G.Sunset, G.Food] }, // San Francisco
  { lat: 1.29, lon: 103.85, mix: [G.CityNight, G.Food, G.Flowers] }, // Singapore
];

interface Fake {
  lib: PhotoLibrary;
  genre: Uint8Array;
  seed: Uint32Array;
  hue: Float32Array;
}

function fakeLibrary(): Fake {
  const rnd = mulberry(20261208);
  const times: number[] = [], places: number[] = [], kinds: number[] = [], favs: number[] = [], videos: number[] = [];
  const year = (y: number) => Date.UTC(y, 0, 1);
  const DAY = 86400000;
  for (let y = 2009; y <= 2026; y++) {
    const daily = y < 2013 ? 60 + (y - 2009) * 60 : y < 2017 ? 500 + (y - 2013) * 300 : 1500 + (y - 2017) * 120;
    const end = y === 2026 ? Date.UTC(2026, 11, 6) : year(y + 1);
    for (let k = 0; k < daily; k++) {
      const t = year(y) + rnd() * (end - year(y));
      times.push(t); places.push(rnd() < 0.62 ? 0 : -1);
      kinds.push(PLACES[0].mix[Math.floor(rnd() * PLACES[0].mix.length)]);
    }
    // trips: a few bursts a year
    const trips = y < 2013 ? 1 : y < 2017 ? 2 : 3;
    for (let k = 0; k < trips; k++) {
      const p = 1 + Math.floor(rnd() * (PLACES.length - 1));
      const start = year(y) + rnd() * (end - year(y) - 20 * DAY);
      const len = (5 + rnd() * 14) * DAY;
      const n = Math.round((y < 2013 ? 40 : y < 2017 ? 160 : 320) * (0.6 + rnd() * 0.8));
      for (let j = 0; j < n; j++) {
        times.push(start + rnd() * len);
        places.push(p);
        const mix = PLACES[p].mix;
        kinds.push(rnd() < 0.18 ? G.People : mix[Math.floor(rnd() * mix.length)]);
      }
    }
  }
  const order = times.map((_, i) => i).sort((a, b) => times[a] - times[b]);
  const n = order.length;
  const lib = {
    count: n, ids: [] as string[], time: new Float64Array(n), modified: new Float64Array(n),
    lat: new Float32Array(n), lon: new Float32Array(n), altitude: new Float32Array(n).fill(NaN),
    width: new Uint32Array(n), height: new Uint32Array(n), duration: new Float32Array(n), flags: new Uint32Array(n), elapsed: 0,
  } as unknown as PhotoLibrary & { ids: string[] };
  const genre = new Uint8Array(n), seed = new Uint32Array(n), hue = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    const i = order[k];
    (lib.ids as string[]).push(`demo-${k}`);
    (lib.time as Float64Array)[k] = times[i];
    (lib.modified as Float64Array)[k] = times[i];
    const p = places[i];
    if (p >= 0) {
      const P = PLACES[p];
      (lib.lat as Float32Array)[k] = P.lat + (rnd() - 0.5) * (p === 0 ? 0.25 : 1.2);
      (lib.lon as Float32Array)[k] = P.lon + (rnd() - 0.5) * (p === 0 ? 0.3 : 1.6);
    } else { (lib.lat as Float32Array)[k] = NaN; (lib.lon as Float32Array)[k] = NaN; }
    const portrait = rnd() < 0.3;
    (lib.width as Uint32Array)[k] = portrait ? 3024 : 4032;
    (lib.height as Uint32Array)[k] = portrait ? 4032 : 3024;
    let f = 0;
    if (rnd() < 0.08) { f |= PhotoFlag.video; (lib.duration as Float32Array)[k] = 3 + rnd() * 40; }
    else if (rnd() < 0.12) f |= PhotoFlag.live;
    if (rnd() < 0.025) f |= PhotoFlag.favorite;
    (lib.flags as Uint32Array)[k] = f;
    genre[k] = kinds[i];
    seed[k] = (rnd() * 4294967296) >>> 0;
    hue[k] = rnd();
  }
  void favs; void videos;
  const L = lib as any;
  L.is = (i: number, flag: keyof typeof PhotoFlag) => (L.flags[i] & PhotoFlag[flag]) !== 0;
  L.hasLocation = (i: number) => L.lat[i] === L.lat[i];
  L.indexOf = (id: string) => (id.startsWith("demo-") ? Number(id.slice(5)) : -1);
  L.select = (filter: { with?: string[]; without?: string[] } = {}) => {
    let all = 0, none = 0;
    for (const f of filter.with ?? []) all |= (PhotoFlag as any)[f];
    for (const f of filter.without ?? []) none |= (PhotoFlag as any)[f];
    const out: number[] = [];
    for (let i = 0; i < n; i++) if ((L.flags[i] & all) === all && (L.flags[i] & none) === 0) out.push(i);
    return Uint32Array.from(out);
  };
  return { lib, genre, seed, hue };
}

// ----------------------------------------------------------------------------- picture drawing

type C2D = OffscreenCanvasRenderingContext2D;
const hsl = (h: number, s: number, l: number, a = 1) => `hsla(${((h % 1) + 1) % 1 * 360},${s * 100}%,${l * 100}%,${a})`;

/** Draw synthetic photo `i` into (x, y, w, h). `detail`: the drawing's size in px (less work when tiny). */
function drawFake(g: C2D, F: Fake, i: number, x: number, y: number, w: number, h: number, phase = 0) {
  const r = mulberry(F.seed[i]);
  const hue = F.hue[i];
  const small = Math.max(w, h) < 40;
  const lin = (y0: number, y1: number, stops: [number, string][]) => {
    const gr = g.createLinearGradient(0, y + y0 * h, 0, y + y1 * h);
    for (const [o, c] of stops) gr.addColorStop(o, c);
    return gr;
  };
  const band = (y0: number, y1: number, fill: string | CanvasGradient) => { g.fillStyle = fill; g.fillRect(x, y + y0 * h, w, (y1 - y0) * h + 0.5); };
  const ridge = (base: number, amp: number, fill: string, seed: number) => {
    const rr = mulberry(seed);
    g.beginPath();
    g.moveTo(x, y + h);
    const steps = small ? 4 : 9;
    for (let k = 0; k <= steps; k++) g.lineTo(x + (k / steps) * w, y + (base - amp * rr()) * h);
    g.lineTo(x + w, y + h);
    g.closePath();
    g.fillStyle = fill;
    g.fill();
  };
  const disc = (cx: number, cy: number, rad: number, fill: string) => { g.beginPath(); g.arc(x + cx * w, y + cy * h, rad * Math.min(w, h), 0, Math.PI * 2); g.fillStyle = fill; g.fill(); };
  g.save();
  g.beginPath(); g.rect(x, y, w, h); g.clip();
  switch (F.genre[i] as G) {
    case G.Sunset: {
      const hz = 0.62 + r() * 0.1;
      band(0, hz, lin(0, hz, [[0, hsl(0.7 + hue * 0.08, 0.45, 0.22)], [0.55, hsl(0.95 + hue * 0.05, 0.6, 0.55)], [1, hsl(0.08 + hue * 0.03, 0.95, 0.62)]]));
      disc(0.3 + r() * 0.4, hz - 0.05 - phase * 0.02, 0.07 + r() * 0.05, hsl(0.12, 1, 0.85));
      band(hz, 1, hsl(0.7, 0.3, 0.08 + r() * 0.06));
      if (!small) ridge(hz + 0.04, 0.12, hsl(0.72, 0.35, 0.06), F.seed[i] + 1);
      break;
    }
    case G.Beach: {
      band(0, 0.5, lin(0, 0.5, [[0, hsl(0.58, 0.7, 0.55 + r() * 0.1)], [1, hsl(0.55, 0.6, 0.82)]]));
      band(0.5, 0.72, lin(0.5, 0.72, [[0, hsl(0.52 + hue * 0.03, 0.75, 0.42)], [1, hsl(0.48, 0.7, 0.55)]]));
      band(0.72, 1, hsl(0.11, 0.45, 0.78));
      if (!small) { g.fillStyle = "rgba(255,255,255,0.75)"; g.beginPath(); g.ellipse(x + (0.2 + r() * 0.6) * w, y + 0.18 * h, 0.16 * w, 0.05 * h, 0, 0, Math.PI * 2); g.fill(); }
      break;
    }
    case G.Mountain: {
      band(0, 1, lin(0, 0.7, [[0, hsl(0.6, 0.55, 0.48 + r() * 0.15)], [1, hsl(0.58, 0.35, 0.86)]]));
      ridge(0.55, 0.35, hsl(0.62, 0.25, 0.55), F.seed[i] + 2);
      ridge(0.72, 0.3, hsl(0.32 + hue * 0.1, 0.35, 0.3), F.seed[i] + 3);
      ridge(0.9, 0.15, hsl(0.3 + hue * 0.1, 0.4, 0.18), F.seed[i] + 4);
      break;
    }
    case G.CityNight: {
      band(0, 1, lin(0, 1, [[0, hsl(0.65, 0.6, 0.08)], [1, hsl(0.75 + hue * 0.1, 0.5, 0.2)]]));
      const n = small ? 3 : 7;
      for (let k = 0; k < n; k++) {
        const bx = r() * w, bw = (0.1 + r() * 0.2) * w, bh = (0.3 + r() * 0.55) * h;
        g.fillStyle = hsl(0.65, 0.3, 0.05 + r() * 0.05); g.fillRect(x + bx, y + h - bh, bw, bh);
        const lights = small ? 2 : 10;
        for (let j = 0; j < lights; j++) { g.fillStyle = hsl(0.1 + r() * 0.08, 0.9, 0.6 + r() * 0.2); g.fillRect(x + bx + r() * bw, y + h - r() * bh, Math.max(0.6, w * 0.012), Math.max(0.6, h * 0.016)); }
      }
      break;
    }
    case G.Food: {
      band(0, 1, hue < 0.5 ? hsl(0.07, 0.4, 0.3 + r() * 0.15) : hsl(0.1, 0.08, 0.82));
      disc(0.5, 0.52, 0.42, hsl(0.1, 0.1, 0.95));
      const n = small ? 2 : 5;
      for (let k = 0; k < n; k++) disc(0.4 + r() * 0.2, 0.42 + r() * 0.2, 0.08 + r() * 0.12, hsl([0.0, 0.08, 0.13, 0.3][Math.floor(r() * 4)], 0.75, 0.45 + r() * 0.15));
      break;
    }
    case G.Forest: {
      band(0, 1, lin(0, 1, [[0, hsl(0.25 + hue * 0.08, 0.45, 0.55)], [1, hsl(0.3, 0.5, 0.18)]]));
      const n = small ? 3 : 9;
      for (let k = 0; k < n; k++) {
        const tx = r(), tw = 0.08 + r() * 0.12, ty = 0.25 + r() * 0.4;
        g.beginPath(); g.moveTo(x + tx * w, y + ty * h); g.lineTo(x + (tx - tw) * w, y + h); g.lineTo(x + (tx + tw) * w, y + h); g.closePath();
        g.fillStyle = hsl(0.33, 0.45, 0.12 + r() * 0.12); g.fill();
      }
      break;
    }
    case G.Snow: {
      band(0, 1, lin(0, 1, [[0, hsl(0.58, 0.4, 0.75)], [1, hsl(0.6, 0.15, 0.96)]]));
      ridge(0.6, 0.3, hsl(0.6, 0.15, 0.88), F.seed[i] + 5);
      ridge(0.85, 0.15, hsl(0.6, 0.1, 0.97), F.seed[i] + 6);
      break;
    }
    case G.People: {
      band(0, 1, lin(0, 1, [[0, hsl(0.08 + hue * 0.5, 0.25, 0.55 + r() * 0.2)], [1, hsl(0.06 + hue * 0.5, 0.2, 0.3)]]));
      const cx = 0.35 + r() * 0.3;
      g.fillStyle = hsl(hue, 0.45, 0.35 + r() * 0.2);
      g.beginPath(); g.ellipse(x + cx * w, y + 1.02 * h, 0.32 * w, 0.36 * h, 0, 0, Math.PI * 2); g.fill();
      disc(cx, 0.45, 0.16, hsl(0.07, 0.3, 0.55 + r() * 0.2));
      break;
    }
    case G.Flowers: {
      band(0, 1, lin(0, 1, [[0, hsl(0.28, 0.4, 0.35)], [1, hsl(0.3, 0.5, 0.16)]]));
      const n = small ? 1 : 3;
      for (let k = 0; k < n; k++) {
        const cx = 0.2 + r() * 0.6, cy = 0.25 + r() * 0.5, s = 0.1 + r() * 0.1, c = hsl([0.95, 0.85, 0.12, 0.0, 0.78][Math.floor(r() * 5)], 0.75, 0.62);
        for (let p = 0; p < 5; p++) { const a = (p / 5) * Math.PI * 2; disc(cx + Math.cos(a) * s * 0.9, cy + Math.sin(a) * s * 0.9, s * 0.75, c); }
        disc(cx, cy, s * 0.45, hsl(0.13, 0.9, 0.55));
      }
      break;
    }
    case G.Street: {
      band(0, 0.4, lin(0, 0.4, [[0, hsl(0.58, 0.55, 0.62)], [1, hsl(0.57, 0.3, 0.85)]]));
      const n = small ? 3 : 7;
      for (let k = 0; k < n; k++) { g.fillStyle = hsl(0.07 + r() * 0.06, 0.2 + r() * 0.3, 0.45 + r() * 0.35); const bx = (k / n) * w; g.fillRect(x + bx, y + (0.15 + r() * 0.25) * h, w / n + 1, h); }
      band(0.82, 1, hsl(0.6, 0.05, 0.3));
      break;
    }
    case G.Desert: {
      band(0, 0.5, lin(0, 0.5, [[0, hsl(0.58, 0.6, 0.6)], [1, hsl(0.1, 0.5, 0.85)]]));
      ridge(0.62, 0.15, hsl(0.08, 0.6, 0.6), F.seed[i] + 7);
      ridge(0.85, 0.2, hsl(0.07, 0.65, 0.48), F.seed[i] + 8);
      break;
    }
    case G.Document: {
      band(0, 1, hsl(0.1, 0.05, 0.9));
      if (!small) for (let k = 0; k < 9; k++) { g.fillStyle = "rgba(40,40,50,0.55)"; g.fillRect(x + 0.12 * w, y + (0.12 + k * 0.085) * h, (0.5 + r() * 0.26) * w, 0.03 * h); }
      else { g.fillStyle = "rgba(40,40,50,0.3)"; g.fillRect(x + 0.15 * w, y + 0.2 * h, 0.7 * w, 0.6 * h); }
      break;
    }
  }
  g.restore();
}

export interface DemoProvider extends Provider { readonly fake: Fake }

export function demoProvider(options: { latency?: number } = {}): DemoProvider {
  let F: Fake | null = null;
  const lat = options.latency ?? 1;
  const tick = () => new Promise<void>((r) => setTimeout(r, 0));
  const get = () => (F ??= fakeLibrary());
  return {
    kind: "demo",
    get fake() { return get(); },
    async library() {
      const f = get();
      return f.lib;
    },
    async atlas(indices, o) {
      const f = get();
      const count = indices.length, cell = o.cell;
      const cols = Math.min(o.cols ?? Math.ceil(Math.sqrt(count)), count), rows = Math.ceil(count / cols);
      const cv = new OffscreenCanvas(cols * cell, rows * cell);
      const g = cv.getContext("2d") as C2D;
      await tick(); // never draw inside the caller's frame
      let t1 = performance.now();
      for (let k = 0; k < count; k++) {
        const i = indices[k], x = (k % cols) * cell, y = Math.floor(k / cols) * cell;
        if (o.crop === false) {
          // aspect fit, letterboxed (as PhotoKit does)
          const a = f.lib.width[i] / f.lib.height[i], w = a >= 1 ? cell : cell * a, h = a >= 1 ? cell / a : cell;
          drawFake(g, f, i, x + (cell - w) / 2, y + (cell - h) / 2, w, h);
        } else drawFake(g, f, i, x, y, cell, cell);
        if (performance.now() - t1 > 2) { await tick(); t1 = performance.now(); }
      }
      const image = cv.transferToImageBitmap();
      const W = cols * cell, H = rows * cell;
      return { image, cell, cols, rows, count, missing: new Set<number>(), uv: (k: number) => [((k % cols) * cell) / W, (Math.floor(k / cols) * cell) / H, ((k % cols + 1) * cell) / W, ((Math.floor(k / cols) + 1) * cell) / H] as [number, number, number, number] } as unknown as PhotoAtlas;
    },
    async image(i, o) {
      const f = get();
      // the sample library pretends its originals come from iCloud, briefly (its local previews
      // are there at once)
      if (o.network === false) { await tick(); o = { ...o, maxSize: Math.min(o.maxSize ?? 1024, 1024) }; }
      else for (const p of [0.25, 0.6, 1]) { await new Promise((r) => setTimeout(r, 25 * lat)); o.onProgress?.(p); }
      const w0 = f.lib.width[i], h0 = f.lib.height[i];
      const s = Math.min(1, o.maxSize / Math.max(w0, h0));
      const w = Math.round(w0 * s), h = Math.round(h0 * s);
      const cv = new OffscreenCanvas(w, h);
      drawFake(cv.getContext("2d") as C2D, f, i, 0, 0, w, h);
      return cv.transferToImageBitmap();
    },
    async video(i, o) {
      const f = get();
      if (!(f.lib.flags[i] & PhotoFlag.video)) return null;
      return this.live(i, { ...o, force: true } as any);
    },
    async live(i, o) {
      const f = get();
      if (!(f.lib.flags[i] & PhotoFlag.live) && !(o as any).force) return null;
      const w0 = f.lib.width[i], h0 = f.lib.height[i];
      const s = Math.min(1, o.maxSize / Math.max(w0, h0));
      const w = Math.round(w0 * s), h = Math.round(h0 * s);
      const frames: ImageBitmap[] = [];
      const n = Math.min(o.maxFrames ?? 30, 30);
      for (let k = 0; k < n; k++) {
        const cv = new OffscreenCanvas(w, h);
        const g = cv.getContext("2d") as C2D;
        const z = 1 + 0.04 * Math.sin((k / n) * Math.PI);
        g.translate(w / 2, h / 2); g.scale(z, z); g.translate(-w / 2, -h / 2);
        drawFake(g, f, i, 0, 0, w, h, k / n);
        frames.push(cv.transferToImageBitmap());
        if (k % 4 === 3) await tick();
      }
      return { frames, fps: o.fps, duration: n / o.fps, still: Math.floor(n / 2) };
    },
    async analyze(indices, o) {
      const f = get();
      const n = indices.length, dim = 32;
      const want = new Set(o.features);
      const batch = o.batch ?? 64;
      const fp = new Float32Array(n * dim), faces = new Uint16Array(n), faceArea = new Float32Array(n), aes = new Float32Array(n), util = new Uint8Array(n), ok = new Uint8Array(n).fill(1);
      for (let s = 0; s < n; s += batch) {
        await new Promise((r) => setTimeout(r, Math.min(n - s, batch) * 0.6 * lat));
        for (let k = s; k < Math.min(n, s + batch); k++) {
          const i = indices[k], r = mulberry(f.seed[i] ^ 0x5bd1e995);
          const gnr = f.genre[i];
          for (let d = 0; d < GENRES; d++) fp[k * dim + d] = d === gnr ? 1 : 0;
          fp[k * dim + GENRES] = Math.cos(f.hue[i] * Math.PI * 2) * 0.45;
          fp[k * dim + GENRES + 1] = Math.sin(f.hue[i] * Math.PI * 2) * 0.45;
          for (let d = GENRES + 2; d < dim; d++) fp[k * dim + d] = (r() - 0.5) * 0.3;
          faces[k] = gnr === G.People ? 1 + Math.floor(r() * 3) : r() < 0.06 ? 1 : 0;
          faceArea[k] = gnr === G.People ? 0.08 + r() * 0.2 : faces[k] ? 0.01 : 0;
          aes[k] = (r() - 0.5) * 1.2 + (gnr === G.Sunset || gnr === G.Mountain ? 0.3 : gnr === G.Document ? -0.6 : 0);
          util[k] = gnr === G.Document ? 1 : 0;
        }
        o.onProgress?.(Math.min(n, s + batch), n);
      }
      const out: PhotoAnalysis = { count: n, ok };
      if (want.has("featurePrint")) out.featurePrint = { dim, data: fp };
      if (want.has("faces")) { out.faces = faces; out.faceArea = faceArea; }
      if (want.has("aesthetics")) { out.aesthetics = aes; out.utility = util; }
      return out;
    },
  };
}
