// Where Meridian's pictures come from (the user's library through ThreeRT.os.photos, or the
// synthetic demo library) and the model built from them: the photos in time order, each with a
// place on the globe (taken from its GPS, or estimated from the nearest located photo in time).
import { photos, PhotoFlag, type PhotoFrames } from "../../../packages/shell/index.ts";
import { toVec } from "./geo.ts";

export type Img = { width: number; height: number; close?(): void };

export interface Source {
  kind: "photos" | "demo";
  count: number;
  time: Float64Array;
  lat: Float32Array;
  lon: Float32Array;
  flags: Uint32Array;
  width: Uint32Array;
  height: Uint32Array;
  /** many thumbnails as one image of `cols` columns of `cell`-px cells, cropped square */
  atlas(indices: Uint32Array, cell: number, cols: number): Promise<{ image: Img; missing: ReadonlySet<number> }>;
  /** one picture, longest side <= maxSize (may download from iCloud: `onProgress(0..1)`) */
  image(index: number, maxSize: number, onProgress?: (f: number) => void): Promise<Img>;
  /** what is on this Mac now (the full picture, or Photos' local preview, ~768 px): fast */
  preview(index: number, maxSize: number): Promise<Img>;
  /** a Live Photo's frames */
  live(index: number, maxSize: number): Promise<PhotoFrames | null>;
}

export function photoSource(lib: Awaited<ReturnType<typeof photos.library>>): Source {
  return {
    kind: "photos",
    count: lib.count, time: lib.time, lat: lib.lat, lon: lib.lon, flags: lib.flags, width: lib.width, height: lib.height,
    async atlas(indices, cell, cols) {
      const a = await photos.atlas(indices, { cell, cols, crop: true });
      return { image: a.image as unknown as Img, missing: a.missing };
    },
    image: (i, maxSize, onProgress) => photos.image(i, { maxSize, network: true, onProgress }) as unknown as Promise<Img>,
    preview: (i, maxSize) => photos.image(i, { maxSize, network: false }) as unknown as Promise<Img>,
    live: (i, maxSize) => photos.live(i, { maxSize, fps: 15, maxFrames: 45 }),
  };
}

export interface Model {
  src: Source;
  /** library indices of the photos shown, oldest first */
  lib: Uint32Array;
  /** per item: time (ms), unit position xyz (NaN = no place), 1 when the place is estimated */
  time: Float64Array;
  pos: Float32Array;
  est: Uint8Array;
  /** items that have a place (located or estimated), in time order */
  placed: Uint32Array;
  located: number;
  estimated: number;
  first: number;
  last: number;
}

const HOUR = 3600e3;

/**
 * Photos without GPS (a camera without a phone link) take the place of the nearest located photo in
 * time: within 1 h of either neighbour, or up to 12 h when the located photos before and after are
 * within 50 km of each other (the same stay).
 */
export function buildModel(src: Source): Model {
  const skip = PhotoFlag.screenshot | PhotoFlag.video | PhotoFlag.hidden;
  const order: number[] = [];
  for (let i = 0; i < src.count; i++) if (!(src.flags[i] & skip) && src.time[i] === src.time[i]) order.push(i);
  order.sort((a, b) => src.time[a] - src.time[b]);
  const n = order.length;
  const lib = Uint32Array.from(order);
  const time = new Float64Array(n);
  const pos = new Float32Array(n * 3).fill(NaN);
  const est = new Uint8Array(n);
  const v: [number, number, number] = [0, 0, 0];
  let located = 0;
  for (let k = 0; k < n; k++) {
    const i = lib[k];
    time[k] = src.time[i];
    const la = src.lat[i], lo = src.lon[i];
    if (la === la && lo === lo && !(la === 0 && lo === 0)) {
      toVec(la, lo, v);
      pos[k * 3] = v[0]; pos[k * 3 + 1] = v[1]; pos[k * 3 + 2] = v[2];
      located++;
    }
  }
  // nearest located neighbours in time, both ways
  const prev = new Int32Array(n), next = new Int32Array(n);
  let last = -1;
  for (let k = 0; k < n; k++) { prev[k] = last; if (pos[k * 3] === pos[k * 3]) last = k; }
  last = -1;
  for (let k = n - 1; k >= 0; k--) { next[k] = last; if (pos[k * 3] === pos[k * 3]) last = k; }
  let estimated = 0;
  for (let k = 0; k < n; k++) {
    if (pos[k * 3] === pos[k * 3]) continue;
    const a = prev[k], b = next[k];
    const da = a >= 0 ? time[k] - time[a] : Infinity, db = b >= 0 ? time[b] - time[k] : Infinity;
    let from = -1;
    if (Math.min(da, db) <= HOUR) from = da <= db ? a : b;
    else if (a >= 0 && b >= 0 && da <= 12 * HOUR && db <= 12 * HOUR) {
      const d = pos[a * 3] * pos[b * 3] + pos[a * 3 + 1] * pos[b * 3 + 1] + pos[a * 3 + 2] * pos[b * 3 + 2];
      if (d > Math.cos(50 / 6371)) from = da <= db ? a : b;
    }
    if (from < 0) continue;
    pos[k * 3] = pos[from * 3]; pos[k * 3 + 1] = pos[from * 3 + 1]; pos[k * 3 + 2] = pos[from * 3 + 2];
    est[k] = 1;
    estimated++;
  }
  const placed: number[] = [];
  for (let k = 0; k < n; k++) if (pos[k * 3] === pos[k * 3]) placed.push(k);
  return {
    src, lib, time, pos, est, placed: Uint32Array.from(placed), located, estimated,
    // the timeline's span: past a stray scan dated 1970 or a camera clock set in the future
    first: n ? time[Math.min(n - 1, Math.floor(n * 0.001))] : Date.now(),
    last: n ? Math.min(time[n - 1], Date.now() + 86400e3) : Date.now(),
  };
}

export const isLive = (m: Model, k: number) => (m.src.flags[m.lib[k]] & PhotoFlag.live) !== 0;
export const isFavorite = (m: Model, k: number) => (m.src.flags[m.lib[k]] & PhotoFlag.favorite) !== 0;
export const aspectOf = (m: Model, k: number) => {
  const i = m.lib[k];
  const w = m.src.width[i], h = m.src.height[i];
  return w && h ? w / h : 4 / 3;
};
