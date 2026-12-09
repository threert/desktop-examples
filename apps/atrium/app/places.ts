// Offline places: the nearest populated place to a photo's coordinates, from a gazetteer shipped
// with the app (assets/places.json, compiled from Natural Earth, public domain, by
// tools/places.py). Nothing is looked up online and nothing is logged.
import { desktop } from "../../../packages/shell/index.ts";
import { zh } from "./i18n.ts";

interface Gazetteer { c: [string, string, string][]; p: (number | string)[] }
let data: Gazetteer | null = null;
let grid: Map<number, number[]> | null = null;
const CELL = 2; // degrees

function load() {
  if (grid) return;
  grid = new Map();
  try {
    const buf = desktop.readBinary("places.json");
    if (!buf) return;
    data = JSON.parse(new TextDecoder().decode(new Uint8Array(buf))) as Gazetteer;
    for (let k = 0; k < data.p.length; k += 6) {
      const key = cellKey((data.p[k] as number) / 100, (data.p[k + 1] as number) / 100);
      if (!grid.has(key)) grid.set(key, []);
      grid.get(key)!.push(k);
    }
  } catch { data = null; }
}

const cellKey = (lat: number, lon: number) => Math.floor((lat + 90) / CELL) * 1000 + Math.floor((((lon + 180) % 360) + 360) % 360 / CELL);

/** km between two points (equirectangular: fine at these distances) */
function km(lat1: number, lon1: number, lat2: number, lon2: number) {
  const x = ((lon2 - lon1 + 540) % 360 - 180) * Math.cos(((lat1 + lat2) / 2) * Math.PI / 180);
  const y = lat2 - lat1;
  return Math.sqrt(x * x + y * y) * 111.2;
}

const cache = new Map<string, string | null>();

/** "Kyoto, Japan", "near Kyoto, Japan", "Japan" — or "京都，日本"; null when nothing is near */
export function placeName(lat: number, lon: number): string | null {
  if (!(lat === lat) || !(lon === lon)) return null;
  const memo = `${lat.toFixed(2)},${lon.toFixed(2)}`;
  if (cache.has(memo)) return cache.get(memo)!;
  load();
  let best = -1, bestD = Infinity;
  if (data && grid) {
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const list = grid.get(cellKey(lat + dy * CELL, lon + dx * CELL));
      if (!list) continue;
      for (const k of list) {
        const d = km(lat, lon, (data.p[k] as number) / 100, (data.p[k + 1] as number) / 100);
        if (d < bestD) { bestD = d; best = k; }
      }
    }
  }
  let out: string | null = null;
  if (data && best >= 0 && bestD < 260) {
    const [a3, cEn, cZh] = data.c[data.p[best + 4] as number];
    const city = (zh ? data.p[best + 3] : data.p[best + 2]) as string;
    const country = zh ? cZh : cEn;
    // at home the country goes without saying, and some places are their own
    const bare = zh ? ["CHN", "HKG", "MAC", "TWN"].includes(a3) : ["HKG", "MAC", "SGP"].includes(a3);
    const near = bestD > 18;
    if (bestD < 85) {
      if (zh) out = `${city}${near ? "附近" : ""}${bare || !country ? "" : `，${country}`}`;
      else out = `${near ? "near " : ""}${city}${bare || !country || country === city ? "" : `, ${country}`}`;
    } else {
      out = country || null;
    }
  }
  cache.set(memo, out);
  return out;
}
