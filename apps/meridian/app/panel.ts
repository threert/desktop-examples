// The Trips drawer: every trip found (newest first) with its places, dates, length and photos.
import * as THREE from "three/webgpu";
import { count, daysText, range, t as tr } from "./i18n.ts";
import { COLORS, Sprite2D, font, glass, rrect } from "./ui.ts";

export interface TripRow { title: string; start: number; end: number; days: number; photos: number; km: number; index: number }

const ROW = 62;
const HEAD = 52;

export class TripsPanel {
  group = new THREE.Group();
  s: Sprite2D;
  rows: TripRow[] = [];
  open = false;
  hover = -1;
  scroll = 0;
  W = 340;
  H = 400;
  x = 0;
  y = 0;

  constructor() {
    this.s = new Sprite2D(this.W, this.H, undefined, 150);
    this.s.opacity.value = 0; this.s.target = 0; this.s.visible = false;
    this.group.add(this.s.mesh);
  }

  setRows(rows: TripRow[]) { this.rows = rows; }

  layout(W: number, H: number) {
    const h = Math.min(H - 170, HEAD + Math.max(1, this.rows.length) * ROW + 12);
    this.H = Math.max(120, h);
    this.x = W - this.W - 22;
    this.y = H - 82 - this.H - 10;
    this.s.resize(this.W, this.H);
    this.s.at(this.x, this.y);
    this.draw();
  }

  private maxScroll() { return Math.max(0, HEAD + this.rows.length * ROW + 12 - this.H); }

  draw() {
    this.s.redraw((g, w, h) => {
      glass(g, 0.5, 0.5, w - 1, h - 1, 16, 0.78);
      g.font = font(15, 700);
      g.textBaseline = "middle";
      g.fillStyle = COLORS.ivory;
      g.fillText(tr("trips"), 20, 28);
      if (!this.rows.length) {
        g.font = font(13, 500);
        g.fillStyle = COLORS.dim;
        g.fillText(tr("noTrips"), 20, HEAD + 24);
        return;
      }
      g.save();
      g.beginPath();
      g.rect(0, HEAD - 6, w, h - HEAD);
      g.clip();
      this.rows.forEach((r, i) => {
        const y = HEAD + i * ROW - this.scroll;
        if (y + ROW < HEAD - 6 || y > h) return;
        if (i === this.hover) {
          rrect(g, 8, y, w - 16, ROW - 6, 10);
          g.fillStyle = "rgba(255,197,110,0.12)";
          g.fill();
        }
        // a little arc glyph
        g.strokeStyle = i === this.hover ? COLORS.gold : COLORS.goldDim;
        g.lineWidth = 1.5;
        g.beginPath(); g.moveTo(22, y + 36); g.quadraticCurveTo(30, y + 14, 38, y + 36); g.stroke();
        g.fillStyle = g.strokeStyle;
        g.beginPath(); g.arc(22, y + 36, 2.2, 0, 7); g.fill();
        g.beginPath(); g.arc(38, y + 36, 2.2, 0, 7); g.fill();
        g.font = font(14, 600);
        g.fillStyle = COLORS.ivory;
        g.fillText(ellipsis(g, r.title, w - 70), 52, y + 18);
        g.font = font(11.5, 500);
        g.fillStyle = COLORS.dim;
        g.fillText(ellipsis(g, `${range(r.start, r.end)}  ·  ${daysText(r.days)}  ·  ${count(r.photos)}`, w - 70), 52, y + 38);
      });
      g.restore();
    });
  }

  show(on: boolean) { this.open = on; this.s.target = on ? 1 : 0; if (on) this.draw(); }
  contains(x: number, y: number) { return this.open && x >= this.x && y >= this.y && x <= this.x + this.W && y <= this.y + this.H; }
  rowAt(x: number, y: number) {
    if (!this.contains(x, y)) return -1;
    const i = Math.floor((y - this.y - HEAD + this.scroll) / ROW);
    return y - this.y >= HEAD - 6 && i >= 0 && i < this.rows.length ? i : -1;
  }
  setHover(i: number) { if (i !== this.hover) { this.hover = i; this.draw(); return true; } return false; }
  wheel(dy: number) {
    const s = Math.max(0, Math.min(this.maxScroll(), this.scroll + dy));
    if (s !== this.scroll) { this.scroll = s; this.draw(); }
  }
  step(dt: number) { return this.s.step(dt, 0.12); }
}

function ellipsis(g: OffscreenCanvasRenderingContext2D, s: string, w: number) {
  if (g.measureText(s).width <= w) return s;
  while (s.length > 1 && g.measureText(s + "…").width > w) s = s.slice(0, -1);
  return s + "…";
}
