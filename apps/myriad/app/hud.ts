// The overlay: a pixel-space orthographic pass over the galaxy. Each panel is a Canvas 2D drawing
// (system type, the brand's colours) uploaded only when its content changes, shown as a sprite that
// fades in and out. Panels report clickable areas ("chips").
import * as THREE from "three/webgpu";
import { FONT, GLASS, GLASS_EDGE } from "./brand.ts";

export interface Chip { id: string; x: number; y: number; w: number; h: number }
type G = OffscreenCanvasRenderingContext2D;

export class Panel {
  readonly sprite: THREE.Sprite;
  readonly mat: THREE.SpriteMaterial;
  private canvas: OffscreenCanvas;
  private tex: THREE.CanvasTexture;
  w = 0; h = 0;
  x = 0; y = 0; ax = 0.5; ay = 0.5;
  opacity = 0; goal = 0; rate = 6;
  /** drawn at this scale about its anchor (a cheap way to animate a finished drawing) */
  zoom = 1;
  chips: Chip[] = [];
  /** shown only: never takes clicks (the recordings' drawn pointer) */
  passive = false;
  private key = "";
  constructor(private dpr: number, private drawFn: (g: G, p: Panel, state: any) => void) {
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
  setDpr(d: number) { if (d !== this.dpr) { this.dpr = d; this.key = ""; } }
  /** redraw at w×h css px with `state` (nothing happens when neither changed) */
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
    const g = this.canvas.getContext("2d") as G;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, pw, ph);
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.chips = [];
    this.drawFn(g, this, state);
    this.tex.needsUpdate = true;
  }
  /** upload the drawing now (before the panel first shows) */
  prime(r: THREE.WebGPURenderer) { r.initTexture(this.tex); }
  place(x: number, y: number, ax = 0.5, ay = 0.5) { this.x = x; this.y = y; this.ax = ax; this.ay = ay; }
  show(on: boolean, rate = 6) { this.goal = on ? 1 : 0; this.rate = rate; }
  hit(x: number, y: number): string | null {
    if (this.passive || this.opacity < 0.3 || this.goal === 0) return null;
    const lx = x - (this.x - this.ax * this.w), ly = y - (this.y - this.ay * this.h);
    for (const c of this.chips) if (lx >= c.x && lx <= c.x + c.w && ly >= c.y && ly <= c.y + c.h) return c.id;
    return null;
  }
  /** over the panel at all (blocks clicks to the galaxy) */
  over(x: number, y: number) {
    if (this.passive || this.opacity < 0.3 || this.goal === 0) return false;
    const lx = x - (this.x - this.ax * this.w), ly = y - (this.y - this.ay * this.h);
    return lx >= 0 && ly >= 0 && lx <= this.w && ly <= this.h;
  }
  update(dt: number): boolean {
    const was = this.opacity;
    this.opacity += (this.goal - this.opacity) * (1 - Math.exp(-this.rate * dt));
    if (Math.abs(this.goal - this.opacity) < 0.004) this.opacity = this.goal;
    this.mat.opacity = this.opacity;
    this.sprite.visible = this.opacity > 0.002;
    const z = this.zoom;
    this.sprite.scale.set(this.w * z, this.h * z, 1);
    this.sprite.position.set(Math.round(this.x - this.ax * this.w) + this.w / 2 + (0.5 - this.ax) * this.w * (z - 1), -(Math.round(this.y - this.ay * this.h) + this.h / 2 + (0.5 - this.ay) * this.h * (z - 1)), 0);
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
  add(draw: (g: G, p: Panel, state: any) => void, order = 0): Panel {
    const p = new Panel(this.dpr, draw);
    p.sprite.renderOrder = order;
    this.panels.push(p);
    this.scene.add(p.sprite);
    return p;
  }
  resize(W: number, H: number, dpr: number) {
    this.W = W; this.H = H; this.dpr = dpr;
    for (const p of this.panels) p.setDpr(dpr);
    this.camera.right = W; this.camera.bottom = -H; this.camera.updateProjectionMatrix();
  }
  update(dt: number): boolean {
    let moving = false;
    for (const p of this.panels) if (p.update(dt)) moving = true;
    return moving;
  }
  hit(x: number, y: number): string | null {
    for (let i = this.panels.length - 1; i >= 0; i--) { const h = this.panels[i].hit(x, y); if (h) return h; }
    return null;
  }
  over(x: number, y: number) { return this.panels.some((p) => p.over(x, y)); }
  get visible() { return this.panels.some((p) => p.sprite.visible); }
}

// ------------------------------------------------------------------------------------- drawing

export function font(weight: number, size: number) { return `${weight} ${size}px ${FONT}`; }

export function glass(g: G, x: number, y: number, w: number, h: number, r: number) {
  g.beginPath();
  g.roundRect(x + 0.5, y + 0.5, w - 1, h - 1, r);
  g.fillStyle = GLASS;
  g.fill();
  g.strokeStyle = GLASS_EDGE;
  g.lineWidth = 1;
  g.stroke();
}

export function pill(g: G, x: number, y: number, w: number, h: number, fill: string, stroke?: string) {
  g.beginPath();
  g.roundRect(x, y, w, h, h / 2);
  g.fillStyle = fill;
  g.fill();
  if (stroke) { g.strokeStyle = stroke; g.lineWidth = 1; g.stroke(); }
}
