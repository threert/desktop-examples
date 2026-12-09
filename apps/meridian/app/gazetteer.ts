// Offline place names: Natural Earth's populated places (public domain), shipped in places.json and
// looked up locally. Coordinates never leave the app.
import { desktop } from "../../../packages/shell/index.ts";
import { zh } from "./i18n.ts";
import { DEG, toLatLon } from "./geo.ts";

export interface Place { name: string; rank: number; km: number }

export class Gazetteer {
  lat = new Float32Array(0);
  lon = new Float32Array(0);
  rank = new Uint8Array(0);
  names: string[] = [];
  private grid = new Map<number, number[]>();

  load(json: string) {
    const d = JSON.parse(json) as { places: [number, number, string, string, number][] };
    const n = d.places.length;
    this.lat = new Float32Array(n); this.lon = new Float32Array(n); this.rank = new Uint8Array(n);
    this.names = new Array(n);
    d.places.forEach((p, i) => {
      this.lat[i] = p[0]; this.lon[i] = p[1]; this.rank[i] = p[4];
      this.names[i] = zh && p[3] ? p[3] : p[2];
      const k = this.cell(p[0], p[1]);
      const b = this.grid.get(k);
      if (b) b.push(i); else this.grid.set(k, [i]);
    });
    return this;
  }

  static fromResources(): Gazetteer {
    const g = new Gazetteer();
    const buf = desktop.readBinary("places.json");
    if (buf) g.load(new TextDecoder().decode(buf));
    return g;
  }

  private cell(lat: number, lon: number) { return Math.floor(lat + 90) * 400 + Math.floor(((lon + 540) % 360)); }

  /**
   * A name for a spot: the most prominent place within `reach` km (rank weighs against distance),
   * else the nearest within `far` km.
   */
  nameAt(x: number, y: number, z: number, reach = 40, far = 160): Place | null {
    const [la, lo] = toLatLon(x, y, z);
    const dLat = far / 111 + 1;
    const dLon = Math.min(180, far / (111 * Math.max(0.05, Math.cos(la * DEG))) + 1);
    let best = -1, bestScore = Infinity, near = -1, nearKm = Infinity;
    const c0 = Math.cos(la * DEG);
    for (let a = Math.floor(la - dLat); a <= Math.floor(la + dLat); a++) {
      if (a < -90 || a > 89) continue;
      for (let b = Math.floor(lo - dLon); b <= Math.floor(lo + dLon); b++) {
        const list = this.grid.get((a + 90) * 400 + ((b + 540) % 360));
        if (!list) continue;
        for (const i of list) {
          const dy = (this.lat[i] - la) * 111.2;
          let dl = this.lon[i] - lo;
          if (dl > 180) dl -= 360; else if (dl < -180) dl += 360;
          const dx = dl * 111.2 * c0;
          const km = Math.hypot(dx, dy);
          if (km < nearKm) { nearKm = km; near = i; }
          if (km <= reach) {
            const score = this.rank[i] * 6 + km / reach * 10;
            if (score < bestScore) { bestScore = score; best = i; }
          }
        }
      }
    }
    const i = best >= 0 ? best : nearKm <= far ? near : -1;
    if (i < 0) return null;
    return { name: this.names[i], rank: this.rank[i], km: best >= 0 ? 0 : nearKm };
  }
}
