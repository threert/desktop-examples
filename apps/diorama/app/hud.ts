// The overlay: Canvas 2D panels drawn only when their content changes, shown as sprites in a
// pixel-space orthographic pass over the scene, fading in and out.
import * as THREE from "three/webgpu";

export interface Chip { id: string; x: number; y: number; w: number; h: number }

export class Panel {
  readonly sprite: THREE.Sprite;
  readonly mat: THREE.SpriteMaterial;
  private canvas: OffscreenCanvas;
  private tex: THREE.CanvasTexture;
  w = 0; h = 0;
  x = 0; y = 0; ax = 0.5; ay = 0.5;
  opacity = 0; goal = 0; rate = 6;
  chips: Chip[] = [];
  private key = "";

  constructor(private dpr: number, private drawFn: (g: OffscreenCanvasRenderingContext2D, p: Panel, state: any) => void) {
    this.canvas = new OffscreenCanvas(4, 4);
    this.tex = this.makeTex();
    this.mat = new THREE.SpriteMaterial({ map: this.tex, transparent: true, opacity: 0, depthTest: false, depthWrite: false });
    this.sprite = new THREE.Sprite(this.mat);
    this.sprite.visible = false;
  }
  private makeTex() {
    const t = new THREE.CanvasTexture(this.canvas as unknown as HTMLCanvasElement);
    t.colorSpace = THREE.SRGBColorSpace;
    t.generateMipmaps = false;
    t.minFilter = THREE.LinearFilter;
    return t;
  }
  draw(w: number, h: number, state: any = null) {
    const key = JSON.stringify([w, h, state]);
    if (key === this.key) return;
    this.key = key;
    this.w = w; this.h = h;
    const pw = Math.max(1, Math.ceil(w * this.dpr)), ph = Math.max(1, Math.ceil(h * this.dpr));
    if (this.canvas.width !== pw || this.canvas.height !== ph) {
      this.canvas = new OffscreenCanvas(pw, ph);
      this.tex.dispose();
      this.tex = this.makeTex();
      this.mat.map = this.tex;
      this.mat.needsUpdate = true;
    }
    const g = this.canvas.getContext("2d")!;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, pw, ph);
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.chips = [];
    this.drawFn(g, this, state);
    this.tex.needsUpdate = true;
  }
  place(x: number, y: number, ax = 0.5, ay = 0.5) { this.x = x; this.y = y; this.ax = ax; this.ay = ay; }
  show(on: boolean, rate = 6) { this.goal = on ? 1 : 0; this.rate = rate; }
  hit(x: number, y: number): string | null {
    if (this.opacity < 0.3) return null;
    const lx = x - (this.x - this.ax * this.w), ly = y - (this.y - this.ay * this.h);
    for (const c of this.chips) if (lx >= c.x && lx <= c.x + c.w && ly >= c.y && ly <= c.y + c.h) return c.id;
    return null;
  }
  /** true while fading */
  update(dt: number): boolean {
    const was = this.opacity;
    this.opacity += (this.goal - this.opacity) * (1 - Math.exp(-this.rate * dt));
    if (Math.abs(this.goal - this.opacity) < 0.004) this.opacity = this.goal;
    this.mat.opacity = this.opacity;
    this.sprite.visible = this.opacity > 0.002;
    this.sprite.scale.set(this.w, this.h, 1);
    this.sprite.position.set(Math.round(this.x + (0.5 - this.ax) * this.w), -Math.round(this.y + (0.5 - this.ay) * this.h), 0);
    return was !== this.opacity;
  }
}

export class Hud {
  readonly scene = new THREE.Scene();
  readonly camera: THREE.OrthographicCamera;
  readonly panels: Panel[] = [];
  constructor(public W: number, public H: number, public dpr: number) {
    this.camera = new THREE.OrthographicCamera(0, W, 0, -H, -10, 10);
  }
  add(draw: (g: OffscreenCanvasRenderingContext2D, p: Panel, state: any) => void): Panel {
    const p = new Panel(this.dpr, draw);
    this.panels.push(p);
    this.scene.add(p.sprite);
    return p;
  }
  resize(W: number, H: number) {
    this.W = W; this.H = H;
    this.camera.right = W; this.camera.bottom = -H; this.camera.updateProjectionMatrix();
  }
  update(dt: number): boolean {
    let moving = false;
    for (const p of this.panels) if (p.update(dt)) moving = true;
    return moving;
  }
  hit(x: number, y: number): string | null {
    for (let i = this.panels.length - 1; i >= 0; i--) {
      const h = this.panels[i].hit(x, y);
      if (h) return h;
    }
    return null;
  }
  get visible() { return this.panels.some((p) => p.sprite.visible); }
}

export function rrect(g: OffscreenCanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number, fill: string, stroke?: string) {
  g.beginPath();
  g.roundRect(x, y, w, h, r);
  g.fillStyle = fill;
  g.fill();
  if (stroke) { g.strokeStyle = stroke; g.lineWidth = 1; g.stroke(); }
}

/** Wrap text to `width`, CJK by character, other scripts by word. */
export function wrap(g: OffscreenCanvasRenderingContext2D, text: string, width: number): string[] {
  const lines: string[] = [];
  const cjk = /[　-鿿＀-￯]/.test(text);
  const units = cjk ? Array.from(text) : text.split(/(\s+)/);
  let line = "";
  for (const u of units) {
    const next = line + u;
    if (g.measureText(next).width > width && line.trim()) { lines.push(line.trim()); line = u.trimStart(); }
    else line = next;
  }
  if (line.trim()) lines.push(line.trim());
  return lines;
}

/** A keycap with a label; returns its width. */
export function keycap(g: OffscreenCanvasRenderingContext2D, x: number, y: number, label: string, font: string, size = 11): number {
  g.font = `600 ${size}px ${font}`;
  const w = Math.max(size * 1.8, g.measureText(label).width + size * 0.9), h = size * 1.65;
  rrect(g, x, y - h / 2, w, h, 5, "rgba(255,255,255,0.10)", "rgba(255,255,255,0.22)");
  g.fillStyle = "rgba(255,255,255,0.85)";
  g.textAlign = "center"; g.textBaseline = "middle";
  g.fillText(label, x + w / 2, y + 0.5);
  return w;
}
