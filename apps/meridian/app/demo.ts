// The synthetic library (`--scene demo`): a made-up person's eleven years of photos (a home city,
// weekends nearby, nine trips) with pictures painted procedurally, so the app can be shown,
// tested and photographed without anyone's real photos or places.
import { PhotoFlag, type PhotoFrames } from "../../../packages/shell/index.ts";
import type { Img, Source } from "./data.ts";

type Theme = "city" | "ice" | "coast" | "desert" | "green" | "andes" | "cape" | "colour" | "fjord" | "tropic";
interface Stop { lat: number; lon: number; spread: number; days: number; theme: Theme; perDay: number }
interface Trip { start: string; stops: Stop[] }

const S = (lat: number, lon: number, days: number, theme: Theme, perDay = 28, spread = 0.08): Stop => ({ lat, lon, days, theme, perDay, spread });
const HOME = { lat: 49.2727, lon: -123.12, spread: 0.07 };
const WEEKENDS: Stop[] = [S(47.6062, -122.3321, 2, "city", 18), S(50.1163, -122.9574, 2, "green", 20), S(48.4284, -123.3656, 2, "coast", 16)];
const TRIPS: Trip[] = [
  { start: "2016-07-08", stops: [S(64.1466, -21.9426, 2, "ice"), S(63.4194, -19.006, 1, "ice"), S(64.0484, -16.1797, 1, "ice", 40), S(65.6835, -18.0878, 2, "ice")] },
  { start: "2017-10-02", stops: [S(38.7223, -9.1393, 3, "coast"), S(38.8029, -9.3817, 1, "green"), S(41.1579, -8.6291, 3, "coast")] },
  { start: "2018-04-11", stops: [S(31.6295, -7.9811, 3, "desert"), S(31.0802, -4.0134, 2, "desert", 40), S(34.0181, -5.0078, 2, "colour"), S(35.1688, -5.2636, 1, "colour")] },
  { start: "2019-02-14", stops: [S(-36.8485, 174.7633, 2, "city"), S(-38.1368, 176.2497, 2, "green"), S(-45.0312, 168.6626, 3, "fjord", 34), S(-44.6414, 167.8974, 1, "fjord", 40)] },
  { start: "2021-08-20", stops: [S(-12.0464, -77.0428, 2, "city"), S(-13.5319, -71.9675, 3, "andes"), S(-13.1631, -72.545, 1, "andes", 50)] },
  { start: "2022-05-03", stops: [S(21.3069, -157.8583, 3, "tropic"), S(20.7984, -156.3319, 4, "tropic")] },
  { start: "2023-06-09", stops: [S(-33.9249, 18.4241, 4, "cape"), S(-33.9321, 18.8602, 1, "green"), S(-34.4187, 19.2345, 2, "cape")] },
  { start: "2024-12-18", stops: [S(19.4326, -99.1332, 4, "colour"), S(17.0732, -96.7266, 3, "colour")] },
  { start: "2025-09-05", stops: [S(59.9139, 10.7522, 2, "city"), S(60.3913, 5.3221, 3, "fjord"), S(69.6492, 18.9553, 2, "fjord", 36)] },
];

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DAY = 86400e3;
const idle = () => new Promise<void>((r) => setTimeout(r, 4));

/** `scale` > 1: a library the size of a real one (more photos a day, dozens of extra trips) */
export function demoSource(scale = 1): Source {
  const r = rng(20261208);
  const trips: Trip[] = [...TRIPS];
  if (scale > 1) {
    const CITIES: [number, number, Theme][] = [
      [-22.9, -43.2, "tropic"], [-34.6, -58.4, "city"], [40.4, -3.7, "city"], [41.9, 12.5, "colour"], [37.98, 23.73, "coast"], [30.04, 31.24, "desert"],
      [-1.29, 36.82, "green"], [25.2, 55.27, "desert"], [28.61, 77.21, "colour"], [13.75, 100.5, "tropic"], [-6.2, 106.8, "tropic"], [-33.87, 151.2, "coast"],
      [64.84, -147.7, "ice"], [61.22, -149.9, "fjord"], [45.5, -73.57, "city"], [40.71, -74.0, "city"], [25.76, -80.19, "tropic"], [9.93, -84.08, "green"],
      [4.71, -74.07, "andes"], [-0.18, -78.47, "andes"], [55.75, 37.62, "city"], [59.33, 18.07, "city"], [52.37, 4.9, "city"], [47.37, 8.54, "fjord"],
      [46.2, 6.14, "fjord"], [43.7, 7.27, "coast"], [36.72, -4.42, "coast"], [33.59, -7.62, "desert"], [14.69, -17.45, "coast"], [-4.04, 39.67, "tropic"],
    ];
    for (let k = 0; k < 36; k++) {
      const year = 2015 + Math.floor(r() * 11), month = 1 + Math.floor(r() * 12), day = 1 + Math.floor(r() * 27);
      const n = 1 + Math.floor(r() * 4);
      const stops: Stop[] = [];
      let c = Math.floor(r() * CITIES.length);
      for (let i = 0; i < n; i++) {
        const [la, lo, th] = CITIES[c];
        stops.push(S(la + (r() - 0.5) * 2, lo + (r() - 0.5) * 2, 1 + Math.floor(r() * 3), th));
        c = (c + 1 + Math.floor(r() * 3)) % CITIES.length;
      }
      trips.push({ start: `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`, stops });
    }
  }
  const rows: { time: number; lat: number; lon: number; flags: number; theme: Theme; w: number; h: number }[] = [];
  const shoot = (stop: { lat: number; lon: number; spread: number }, dayStart: number, n: number, theme: Theme, located = 1) => {
    // a day's photos: bursts around a few moments, spread over a small area
    const spots = 1 + Math.floor(r() * 4);
    for (let s = 0; s < spots; s++) {
      const hour = 8 + r() * 13;
      const la = stop.lat + (r() - 0.5) * stop.spread, lo = stop.lon + (r() - 0.5) * stop.spread / Math.cos((stop.lat * Math.PI) / 180);
      const k = Math.max(1, Math.round((n / spots) * (0.5 + r())));
      for (let j = 0; j < k; j++) {
        const t = dayStart + hour * 3600e3 + j * (20e3 + r() * 300e3);
        const portrait = r() < 0.3;
        let flags = 0;
        if (r() < 0.16) flags |= PhotoFlag.live;
        if (r() < 0.03) flags |= PhotoFlag.favorite;
        const gps = r() < located;
        rows.push({ time: t, lat: gps ? la + (r() - 0.5) * 0.004 : NaN, lon: gps ? lo + (r() - 0.5) * 0.004 : NaN, flags, theme, w: portrait ? 3024 : 4032, h: portrait ? 4032 : 3024 });
      }
    }
  };
  const t0 = Date.parse("2015-03-01T00:00:00Z"), t1 = Date.parse("2026-11-28T00:00:00Z");
  const tripDays = new Set<number>();
  for (const trip of trips) {
    let d = Date.parse(trip.start + "T00:00:00Z");
    for (const st of trip.stops) {
      for (let k = 0; k < st.days; k++, d += DAY) {
        tripDays.add(Math.floor(d / DAY));
        // a travel camera without GPS on half of the trips: those photos get estimated places
        shoot(st, d, st.perDay * (0.6 + r() * 0.8) * Math.sqrt(scale), st.theme, trip.start < "2020" ? 0.55 : 0.95);
      }
    }
  }
  for (let d = t0; d < t1; d += DAY) {
    const day = Math.floor(d / DAY);
    if (tripDays.has(day)) continue;
    const yearK = (d - t0) / (t1 - t0);
    const weekend = new Date(d).getUTCDay() % 6 === 0;
    if (weekend && r() < 0.035) {
      const w = WEEKENDS[Math.floor(r() * WEEKENDS.length)];
      shoot(w, d, w.perDay * (0.5 + r()), w.theme);
      continue;
    }
    if (r() < (weekend ? 0.55 : 0.28) * (0.4 + yearK)) shoot(HOME, d, (1 + r() * (weekend ? 12 : 5)) * scale, r() < 0.6 ? "city" : "coast");
  }
  // two GPS glitches: a single fix far out at sea in the middle of an ordinary day at home
  for (const day of ["2019-06-12", "2023-03-03"]) {
    const t = Date.parse(day + "T00:00:00Z");
    shoot(HOME, t, 4, "city");
    rows.push({ time: t + 15.5 * 3600e3, lat: 12.5, lon: -140.2, flags: 0, theme: "coast", w: 4032, h: 3024 });
    shoot(HOME, t + 16 * 3600e3, 4, "city");
  }
  rows.sort((a, b) => a.time - b.time);
  const n = rows.length;
  const time = new Float64Array(n), lat = new Float32Array(n), lon = new Float32Array(n), flags = new Uint32Array(n);
  const width = new Uint32Array(n), height = new Uint32Array(n);
  const themes: Theme[] = [];
  rows.forEach((p, i) => { time[i] = p.time; lat[i] = p.lat; lon[i] = p.lon; flags[i] = p.flags; width[i] = p.w; height[i] = p.h; themes.push(p.theme); });

  const paint = (g: OffscreenCanvasRenderingContext2D, i: number, x: number, y: number, w: number, h: number, phase = 0) =>
    paintPhoto(g, themes[i], i, new Date(time[i]).getUTCHours(), x, y, w, h, phase);

  return {
    kind: "demo", count: n, time, lat, lon, flags, width, height,
    async atlas(indices, cell, cols) {
      const rowsN = Math.ceil(indices.length / cols);
      const c = new OffscreenCanvas(cols * cell, rowsN * cell);
      const g = c.getContext("2d") as OffscreenCanvasRenderingContext2D;
      // a few pictures per slice, so frames keep coming (the real atlas is drawn off the main thread)
      for (let k = 0; k < indices.length; k++) {
        if (k % 4 === 3) await idle();
        paint(g, indices[k], (k % cols) * cell, Math.floor(k / cols) * cell, cell, cell);
      }
      return { image: c.transferToImageBitmap() as unknown as Img, missing: new Set<number>() };
    },
    async preview(i, maxSize) {
      // like Photos' local preview of an iCloud original: small, at once
      const ms = Math.min(maxSize, 512);
      const a = width[i] / height[i];
      const w = Math.round(a >= 1 ? ms : ms * a), h = Math.round(a >= 1 ? ms / a : ms);
      const c = new OffscreenCanvas(w, h);
      paint(c.getContext("2d") as OffscreenCanvasRenderingContext2D, i, 0, 0, w, h);
      return c.transferToImageBitmap() as unknown as Img;
    },
    async image(i, maxSize, onProgress) {
      // a little wait, like a download from iCloud, in a few coarse steps like Photos reports
      for (const f of [0.15, 0.45, 0.8, 1]) { await new Promise((res) => setTimeout(res, 150)); onProgress?.(f); }
      const a = width[i] / height[i];
      const w = Math.round(a >= 1 ? maxSize : maxSize * a), h = Math.round(a >= 1 ? maxSize / a : maxSize);
      const c = new OffscreenCanvas(w, h);
      paint(c.getContext("2d") as OffscreenCanvasRenderingContext2D, i, 0, 0, w, h);
      await idle();
      return c.transferToImageBitmap() as unknown as Img;
    },
    async live(i, maxSize): Promise<PhotoFrames | null> {
      if (!(flags[i] & PhotoFlag.live)) return null;
      // a short, small movie (the painting runs on the main thread; real ones decode natively)
      const frames = [];
      const a = width[i] / height[i];
      const ms = Math.min(maxSize, 288);
      const w = Math.round(a >= 1 ? ms : ms * a), h = Math.round(a >= 1 ? ms / a : ms);
      for (let f = 0; f < 16; f++) {
        await idle();
        const c = new OffscreenCanvas(w, h);
        paint(c.getContext("2d") as OffscreenCanvasRenderingContext2D, i, 0, 0, w, h, f / 16);
        frames.push(c.transferToImageBitmap());
      }
      return { frames: frames as any, fps: 8, duration: 2, still: 8 };
    },
  };
}

// ---------------------------------------------------------------------------------- the paintings

const SKY: Record<Theme, [string, string]> = {
  city: ["#5f8fc4", "#f1c9a0"], ice: ["#8fb7d6", "#e8f1f4"], coast: ["#3f88c5", "#bfe3ef"], desert: ["#4f8fd0", "#f3d7a8"],
  green: ["#6aa5d8", "#dcefe6"], andes: ["#2f6db3", "#d3e4f0"], cape: ["#3b7fc2", "#cfe8f2"], colour: ["#4b90d6", "#f6d7b6"],
  fjord: ["#5c87b3", "#dfe9ef"], tropic: ["#2e9ad6", "#bdf0ef"],
};
const LAND: Record<Theme, string[]> = {
  city: ["#5a6474", "#3c4452", "#262c36"], ice: ["#c9d8e2", "#8aa3b4", "#3e4f5c"], coast: ["#6b8a6a", "#3f5f4c", "#263a30"],
  desert: ["#e0a868", "#c47a45", "#8a4b2c"], green: ["#7fae6a", "#4f8550", "#2d5537"], andes: ["#8d9a7e", "#5d6e57", "#34412f"],
  cape: ["#7a8c72", "#566a55", "#323f33"], colour: ["#d9704f", "#3f8f8a", "#e2b04a"], fjord: ["#6f8794", "#45606e", "#26353e"],
  tropic: ["#4fae7a", "#2f8558", "#1f5a3c"],
};
const WATER: Partial<Record<Theme, string>> = { coast: "#2f7fae", ice: "#7fb3c9", cape: "#2b77a8", fjord: "#355f7a", tropic: "#22a7b8", city: "#3f6f95" };

function paintPhoto(g: OffscreenCanvasRenderingContext2D, theme: Theme, seed: number, hour: number, x: number, y: number, w: number, h: number, phase: number) {
  const r = rng(seed * 7919 + 13);
  g.save();
  g.beginPath();
  g.rect(x, y, w, h);
  g.clip();
  const dusk = hour >= 18 || hour < 7;
  const [top, bottom] = SKY[theme];
  const sky = g.createLinearGradient(x, y, x, y + h);
  sky.addColorStop(0, dusk ? "#2b2f5c" : top);
  sky.addColorStop(0.75, dusk ? "#f08a5d" : bottom);
  sky.addColorStop(1, dusk ? "#f7c37a" : bottom);
  g.fillStyle = sky;
  g.fillRect(x, y, w, h);
  // sun
  const sx = x + w * (0.2 + r() * 0.6) + phase * w * 0.03, sy = y + h * (dusk ? 0.55 : 0.18 + r() * 0.2);
  const sun = g.createRadialGradient(sx, sy, 0, sx, sy, w * 0.22);
  sun.addColorStop(0, dusk ? "rgba(255,214,150,0.95)" : "rgba(255,252,235,0.95)");
  sun.addColorStop(0.18, dusk ? "rgba(255,170,110,0.55)" : "rgba(255,248,220,0.35)");
  sun.addColorStop(1, "rgba(255,240,220,0)");
  g.fillStyle = sun;
  g.fillRect(x, y, w, h);
  // ridges
  const land = LAND[theme];
  const horizon = y + h * (0.48 + r() * 0.16);
  for (let L = 0; L < 3; L++) {
    const base = horizon + L * h * 0.12;
    const amp = h * (theme === "andes" || theme === "fjord" || theme === "ice" ? 0.26 : theme === "city" ? 0 : 0.12) / (L + 1);
    g.beginPath();
    g.moveTo(x, y + h);
    const steps = 18;
    let v = r();
    for (let s = 0; s <= steps; s++) {
      v = v * 0.6 + r() * 0.4;
      const px = x + (s / steps) * w;
      let py = base - amp * v;
      if (theme === "city" && L === 1) py = base - h * (0.05 + Math.floor(r() * 4) * 0.06);
      g.lineTo(px, py);
      if (theme === "city" && L === 1) g.lineTo(px + w / steps, py);
    }
    g.lineTo(x + w, y + h);
    g.closePath();
    g.fillStyle = dusk ? shade(land[L], 0.45) : land[L];
    g.fill();
    if (L === 0 && WATER[theme] && r() < 0.75) {
      const wy = base + h * 0.06;
      const water = g.createLinearGradient(x, wy, x, y + h);
      water.addColorStop(0, dusk ? "#c9876a" : WATER[theme]!);
      water.addColorStop(1, dusk ? "#2b2c48" : shade(WATER[theme]!, 0.6));
      g.fillStyle = water;
      g.fillRect(x, wy, w, y + h - wy);
      g.fillStyle = "rgba(255,255,255,0.35)";
      for (let k = 0; k < 6; k++) g.fillRect(x + r() * w + Math.sin(phase * 6.28 + k) * w * 0.02, wy + r() * (y + h - wy), w * (0.05 + r() * 0.1), Math.max(1, h * 0.006));
    }
  }
  if (theme === "city" && dusk) {
    g.fillStyle = "rgba(255,210,140,0.85)";
    for (let k = 0; k < 30; k++) g.fillRect(x + r() * w, horizon + r() * h * 0.25, Math.max(1, w * 0.008), Math.max(1, w * 0.008));
  }
  g.restore();
}

function shade(hex: string, k: number) {
  const v = parseInt(hex.slice(1), 16);
  const f = (s: number) => Math.round(((v >> s) & 255) * k).toString(16).padStart(2, "0");
  return `#${f(16)}${f(8)}${f(0)}`;
}
