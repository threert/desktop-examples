// The Myriad mark: a two-armed spiral galaxy drawn with small rounded tiles (each tile a "photo"),
// warm at the core and cooling towards the rim. One deterministic list of tiles feeds the app's
// Canvas 2D drawings (splash, title) and tools/logo.ts (the SVG master and the app icon).

export interface Tile { x: number; y: number; s: number; rot: number; color: string; alpha: number }

/** The brand's ramp, core → rim */
export const RAMP = ["#fff1d6", "#ffc872", "#ff7a6b", "#e35cff", "#7c6bff", "#4fd8e8"];
export const INK = "#05060d";
export const STARLIGHT = "#f5eedf";

function hash(n: number): number {
  let x = (n * 0x9e3779b1) >>> 0;
  x ^= x >>> 16; x = Math.imul(x, 0x85ebca6b) >>> 0;
  x ^= x >>> 13; x = Math.imul(x, 0xc2b2ae35) >>> 0;
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}

function hex(c: string): [number, number, number] {
  const v = parseInt(c.slice(1), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

/** the ramp at t (0..1) as #rrggbb */
export function ramp(t: number): string {
  const x = Math.min(0.9999, Math.max(0, t)) * (RAMP.length - 1);
  const i = Math.floor(x), f = x - i;
  const a = hex(RAMP[i]), b = hex(RAMP[i + 1]);
  const m = (k: number) => Math.round(a[k] + (b[k] - a[k]) * f).toString(16).padStart(2, "0");
  return `#${m(0)}${m(1)}${m(2)}`;
}

/** Tiles in a unit disc (x, y in -1..1, y down), largest last so they paint on top. */
export function markTiles(): Tile[] {
  const tiles: Tile[] = [];
  const ARMS = 2, PER_ARM = 34;
  for (let a = 0; a < ARMS; a++) {
    for (let k = 0; k < PER_ARM; k++) {
      const t = (k + 0.5) / PER_ARM;
      const phi = a * Math.PI + 0.35 + t * 2.55 * Math.PI * 0.62;
      const r = 0.11 + 0.8 * Math.pow(t, 0.92);
      // the arm's width: a tile on the ridge, and a few beside it further out
      for (let j = 0; j < (t < 0.25 ? 1 : t < 0.6 ? 2 : 3); j++) {
        const h = hash(a * 1000 + k * 10 + j);
        const off = j === 0 ? (h - 0.5) * 0.03 : (j === 1 ? -1 : 1) * (0.05 + 0.05 * t) * (0.7 + 0.6 * h);
        const rr = r + off;
        const ph = phi + (hash(a * 7777 + k * 31 + j) - 0.5) * 0.08;
        const s = (0.026 + 0.085 * Math.pow(t, 1.15)) * (j === 0 ? 1 : 0.62 + 0.25 * h);
        tiles.push({
          x: Math.cos(ph) * rr,
          y: Math.sin(ph) * rr,
          s,
          rot: ph + Math.PI / 4 + (h - 0.5) * 0.5,
          color: ramp(0.08 + t * 0.92 + (h - 0.5) * 0.08),
          alpha: j === 0 ? 1 : 0.78,
        });
      }
    }
  }
  // dust between the arms
  for (let k = 0; k < 26; k++) {
    const h1 = hash(9000 + k), h2 = hash(9100 + k), h3 = hash(9200 + k);
    const r = 0.22 + 0.68 * Math.sqrt(h1);
    const ph = h2 * Math.PI * 2;
    tiles.push({ x: Math.cos(ph) * r, y: Math.sin(ph) * r, s: 0.016 + 0.02 * h3, rot: ph, color: ramp(0.3 + 0.7 * r), alpha: 0.45 });
  }
  // the core: a small bright cluster
  for (let k = 0; k < 7; k++) {
    const ph = k * 2.39996 + 0.4, r = 0.035 * Math.sqrt(k + 0.5);
    tiles.push({ x: Math.cos(ph) * r, y: Math.sin(ph) * r, s: 0.03, rot: ph, color: RAMP[0], alpha: 1 });
  }
  tiles.sort((p, q) => p.s - q.s);
  return tiles;
}

type G = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;

/** Draw the mark centred at (cx, cy) with radius R. `grow` (0..1) unfolds it from the core. */
export function drawMark(g: G, cx: number, cy: number, R: number, grow = 1, alpha = 1) {
  const glow = g.createRadialGradient(cx, cy, 0, cx, cy, R * 0.75);
  glow.addColorStop(0, `rgba(255,214,150,${0.55 * alpha})`);
  glow.addColorStop(0.25, `rgba(255,122,107,${0.16 * alpha})`);
  glow.addColorStop(0.6, `rgba(124,107,255,${0.07 * alpha})`);
  glow.addColorStop(1, "rgba(124,107,255,0)");
  g.fillStyle = glow;
  g.fillRect(cx - R, cy - R, 2 * R, 2 * R);
  for (const t of markTiles()) {
    const d = Math.hypot(t.x, t.y);
    const k = Math.min(1, Math.max(0, (grow * 1.25 - d) / 0.25));
    if (k <= 0) continue;
    const s = t.s * R * (0.4 + 0.6 * k);
    g.save();
    g.globalAlpha = t.alpha * alpha * k;
    g.translate(cx + t.x * R * (0.6 + 0.4 * k), cy + t.y * R * (0.6 + 0.4 * k));
    g.rotate(t.rot);
    g.beginPath();
    g.roundRect(-s / 2, -s / 2, s, s, s * 0.22);
    g.fillStyle = t.color;
    g.fill();
    g.restore();
  }
}
