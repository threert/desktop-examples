// HUD: 2D panels (speech bubble, side panels, input bar, menus) drawn with Canvas 2D and shown
// as textured quads over the 3D scene in a second pass. A panel's canvas is redrawn — and its
// texture re-uploaded — only when its content changes, so an idle HUD costs nothing.
import * as THREE from "three/webgpu";
import { FONT } from "./kit.ts";

export interface Hit { id: string; x: number; y: number; w: number; h: number; data?: unknown }

export class Panel {
  visible = false;
  dirty = true;
  x = 0; y = 0; w = 10; h = 10;
  opacity = 1;
  hits: Hit[] = [];
  scroll = 0;
  contentH = 0;
  hover: string | null = null;
  /** decoration only (tooltips): never takes the mouse */
  passive = false;
  canvas: OffscreenCanvas;
  g: CanvasRenderingContext2D;
  tex: THREE.CanvasTexture;
  mesh: THREE.Mesh;
  private cw = 0; private ch = 0;

  constructor(public id: string, public draw: (p: Panel, g: CanvasRenderingContext2D) => void, public dpr: number) {
    this.canvas = new OffscreenCanvas(16, 16);
    this.g = this.canvas.getContext("2d") as unknown as CanvasRenderingContext2D;
    this.tex = new THREE.CanvasTexture(this.canvas as unknown as HTMLCanvasElement);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.tex.generateMipmaps = false;
    this.tex.minFilter = THREE.LinearFilter;
    const mat = new THREE.MeshBasicMaterial({ map: this.tex, transparent: true, depthTest: false, depthWrite: false, toneMapped: false });
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
    this.mesh.visible = false;
  }

  place(x: number, y: number, w: number, h: number) {
    x = Math.round(x); y = Math.round(y); w = Math.round(w); h = Math.round(h);
    if (x !== this.x || y !== this.y || w !== this.w || h !== this.h) { this.x = x; this.y = y; this.w = w; this.h = h; this.dirty = true; }
  }

  show(on: boolean) { if (on !== this.visible) { this.visible = on; this.dirty = true; } }

  /** Redraw if needed; returns true if anything changed on screen. */
  update(): boolean {
    this.mesh.visible = this.visible && this.opacity > 0.01;
    (this.mesh.material as THREE.MeshBasicMaterial).opacity = this.opacity;
    this.mesh.position.set(this.x + this.w / 2, -(this.y + this.h / 2), 0);
    this.mesh.scale.set(this.w, this.h, 1);
    if (!this.visible || !this.dirty) return false;
    this.dirty = false;
    const pw = Math.max(1, Math.round(this.w * this.dpr)), ph = Math.max(1, Math.round(this.h * this.dpr));
    if (pw !== this.cw || ph !== this.ch) {
      // a new canvas size needs a new GPU texture
      this.canvas.width = pw; this.canvas.height = ph;
      this.cw = pw; this.ch = ph;
      this.tex.dispose();
      const t = new THREE.CanvasTexture(this.canvas as unknown as HTMLCanvasElement);
      t.colorSpace = THREE.SRGBColorSpace; t.generateMipmaps = false; t.minFilter = THREE.LinearFilter;
      this.tex = t;
      (this.mesh.material as THREE.MeshBasicMaterial).map = t;
      (this.mesh.material as THREE.MeshBasicMaterial).needsUpdate = true;
    }
    const g = this.g;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, pw, ph);
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.hits = [];
    this.draw(this, g);
    this.tex.needsUpdate = true;
    return true;
  }

  hitAt(x: number, y: number): Hit | null {
    const lx = x - this.x, ly = y - this.y;
    for (let i = this.hits.length - 1; i >= 0; i--) {
      const h = this.hits[i];
      if (lx >= h.x && lx < h.x + h.w && ly >= h.y && ly < h.y + h.h) return h;
    }
    return null;
  }

  contains(x: number, y: number) {
    return this.visible && x >= this.x && x < this.x + this.w && y >= this.y && y < this.y + this.h;
  }
}

export class Hud {
  scene = new THREE.Scene();
  camera = new THREE.OrthographicCamera(0, 1, 0, -1, -10, 10);
  panels: Panel[] = [];
  constructor(public dpr: number) {}

  add(id: string, draw: (p: Panel, g: CanvasRenderingContext2D) => void): Panel {
    const p = new Panel(id, draw, this.dpr);
    p.mesh.renderOrder = this.panels.length;
    this.panels.push(p);
    this.scene.add(p.mesh);
    return p;
  }

  resize(w: number, h: number) {
    this.camera.left = 0; this.camera.right = w; this.camera.top = 0; this.camera.bottom = -h;
    this.camera.updateProjectionMatrix();
    for (const p of this.panels) p.dirty = true;
  }

  /** Redraw dirty panels; true if the HUD changed. */
  update(): boolean {
    let changed = false;
    for (const p of this.panels) changed = p.update() || changed;
    return changed;
  }

  anyVisible() { return this.panels.some((p) => p.visible); }

  /** The topmost visible panel under (x, y). */
  at(x: number, y: number): Panel | null {
    for (let i = this.panels.length - 1; i >= 0; i--) if (!this.panels[i].passive && this.panels[i].contains(x, y)) return this.panels[i];
    return null;
  }
}

// ------------------------------------------------------------------------------ drawing kit

export const INK = "#2b2118";
export const PAPER = "#fff8e8";
export const PAPER2 = "#f6ead0";
export const ACCENT = "#d43a4b";
export const MUTED = "#8a7a66";
export const GOOD = "#2f9e5b";

export function font(px: number, weight = 500, family = FONT) { return `${weight} ${px}px ${family}`; }

/** A paper card with an ink border and a soft drop shadow. */
export function card(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r = 14, fill = PAPER) {
  g.save();
  g.shadowColor = "rgba(40,20,10,0.28)";
  g.shadowBlur = 10;
  g.shadowOffsetY = 3;
  g.fillStyle = fill;
  g.beginPath(); g.roundRect(x, y, w, h, r); g.fill();
  g.restore();
  g.lineWidth = 2;
  g.strokeStyle = INK;
  g.beginPath(); g.roundRect(x + 1, y + 1, w - 2, h - 2, r - 1); g.stroke();
}

/** Word-wrap (spaces for Latin, any character for CJK); returns lines. */
export function wrap(g: CanvasRenderingContext2D, text: string, maxW: number, maxLines = 1e9): string[] {
  const out: string[] = [];
  for (const para of text.replace(/\r/g, "").split("\n")) {
    if (out.length >= maxLines) break;
    if (!para) { out.push(""); continue; }
    const tokens = para.match(/[⺀-鿿가-힯　-〿＀-￯]|[^\s⺀-鿿가-힯　-〿＀-￯]+|\s+/g) ?? [];
    let line = "";
    for (const tok of tokens) {
      const next = line + tok;
      // CJK closing punctuation never starts a line: let it hang on the current one
      if (line && /^[。，、！？；：」』）》】…·,.!?;:)]$/.test(tok)) { line = next; continue; }
      if (g.measureText(next).width <= maxW || !line) {
        if (g.measureText(next).width > maxW && !line) {
          // a single over-long token: hard-break it
          let part = "";
          for (const ch of tok) {
            if (g.measureText(part + ch).width > maxW && part) { out.push(part); part = ""; }
            part += ch;
          }
          line = part;
        } else line = next;
      } else {
        out.push(line.trimEnd());
        line = tok.trimStart();
      }
    }
    out.push(line.trimEnd());
  }
  return out.slice(0, maxLines);
}

export function ellipsize(g: CanvasRenderingContext2D, s: string, maxW: number): string {
  if (g.measureText(s).width <= maxW) return s;
  let lo = 0, hi = s.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (g.measureText(s.slice(0, mid) + "…").width <= maxW) lo = mid; else hi = mid - 1;
  }
  return s.slice(0, lo) + "…";
}

export function button(p: Panel, g: CanvasRenderingContext2D, id: string, label: string, x: number, y: number, w: number, h: number, kind: "primary" | "ghost" | "danger" = "ghost", data?: unknown) {
  const hov = p.hover === id;
  g.save();
  g.fillStyle = kind === "primary" ? (hov ? "#c02f40" : ACCENT) : kind === "danger" ? (hov ? "#7a1c1c" : "#9b2a22") : hov ? "#efe0bf" : PAPER2;
  g.beginPath(); g.roundRect(x, y, w, h, h / 2); g.fill();
  g.lineWidth = 1.5; g.strokeStyle = INK;
  g.beginPath(); g.roundRect(x + 0.75, y + 0.75, w - 1.5, h - 1.5, h / 2); g.stroke();
  g.fillStyle = kind === "ghost" ? INK : "#fff8ec";
  g.font = font(13, 700);
  g.textAlign = "center"; g.textBaseline = "middle";
  g.fillText(ellipsize(g, label, w - 16), x + w / 2, y + h / 2 + 0.5);
  g.restore();
  p.hits.push({ id, x, y, w, h, data });
}

export function timeAgo(ms: number, zh: boolean): string {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return zh ? "刚刚" : "just now";
  const m = s / 60, h = m / 60, d = h / 24;
  if (m < 60) return zh ? `${Math.floor(m)} 分钟前` : `${Math.floor(m)}m ago`;
  if (h < 24) return zh ? `${Math.floor(h)} 小时前` : `${Math.floor(h)}h ago`;
  return zh ? `${Math.floor(d)} 天前` : `${Math.floor(d)}d ago`;
}
