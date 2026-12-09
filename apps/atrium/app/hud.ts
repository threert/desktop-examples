// The overlay: panels drawn with Canvas 2D (CoreGraphics in this runtime) and shown as sprites in a
// pixel-space pass over the museum: the title card, room titles as you walk in, hints, a status
// line (curating, fetching from iCloud), and the access cards. A panel is redrawn and re-uploaded
// only when its content changes.
import * as THREE from "three/webgpu";

export const SERIF = `"Iowan Old Style", "Baskerville", "Songti SC", "STSong", Georgia, serif`;
export const SANS = `system-ui, "PingFang SC", "Helvetica Neue", sans-serif`;
/** the brand's colours (sRGB) */
export const INK = "#2b2621";
export const PAPER = "#f4efe6";
export const SUN = "#e9a948";

export interface Chip { id: string; x: number; y: number; w: number; h: number }

export class Panel {
  readonly sprite: THREE.Sprite;
  private mat: THREE.SpriteMaterial;
  private canvas: OffscreenCanvas;
  private tex: THREE.CanvasTexture;
  w = 0; h = 0;
  x = 0; y = 0; ax = 0.5; ay = 0.5;
  opacity = 0; goal = 0; rate = 5;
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
    // drawn onto the canvas without conversion (see main.ts renderHud): keep the sRGB bytes as they are
    t.colorSpace = THREE.NoColorSpace;
    t.generateMipmaps = false;
    t.minFilter = THREE.LinearFilter;
    return t;
  }
  draw(w: number, h: number, state: any = null) {
    const key = JSON.stringify([w, h, state, this.dpr]);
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
    const g = this.canvas.getContext("2d")! as OffscreenCanvasRenderingContext2D;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, pw, ph);
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.chips = [];
    this.drawFn(g, this, state);
    this.tex.needsUpdate = true;
  }
  place(x: number, y: number, ax = 0.5, ay = 0.5) { this.x = x; this.y = y; this.ax = ax; this.ay = ay; }
  show(on: boolean, rate = 5) { this.goal = on ? 1 : 0; this.rate = rate; }
  hit(x: number, y: number): string | null {
    if (this.opacity < 0.5) return null;
    const lx = x - (this.x - this.ax * this.w), ly = y - (this.y - this.ay * this.h);
    for (const c of this.chips) if (lx >= c.x && lx <= c.x + c.w && ly >= c.y && ly <= c.y + c.h) return c.id;
    return null;
  }
  /** fade; true while changing */
  update(dt: number): boolean {
    const was = this.opacity;
    this.opacity += (this.goal - this.opacity) * (1 - Math.exp(-this.rate * dt));
    if (Math.abs(this.goal - this.opacity) < 0.004) this.opacity = this.goal;
    this.mat.opacity = this.opacity;
    this.sprite.visible = this.opacity > 0.002;
    this.sprite.scale.set(this.w, this.h, 1);
    this.sprite.position.set(this.x + (0.5 - this.ax) * this.w, -(this.y + (0.5 - this.ay) * this.h), 0);
    return was !== this.opacity;
  }
}

export class Hud {
  readonly scene = new THREE.Scene();
  readonly camera: THREE.OrthographicCamera;
  panels: Panel[] = [];
  constructor(public w: number, public h: number, public dpr: number) {
    this.camera = new THREE.OrthographicCamera(0, w, 0, -h, -10, 10);
  }
  add(draw: (g: OffscreenCanvasRenderingContext2D, p: Panel, state: any) => void): Panel {
    const p = new Panel(this.dpr, draw);
    this.panels.push(p);
    this.scene.add(p.sprite);
    return p;
  }
  resize(w: number, h: number) {
    this.w = w; this.h = h;
    this.camera.right = w; this.camera.bottom = -h;
    this.camera.updateProjectionMatrix();
  }
  update(dt: number): boolean {
    let changing = false;
    for (const p of this.panels) changing = p.update(dt) || changing;
    return changing;
  }
  get visible() { return this.panels.some((p) => p.sprite.visible); }
  hit(x: number, y: number): string | null {
    for (let k = this.panels.length - 1; k >= 0; k--) { const id = this.panels[k].hit(x, y); if (id) return id; }
    return null;
  }
}

export function roundRect(g: OffscreenCanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

/**
 * The mark (brand/icon.svg without its tile): a skylight, its beam crossing a room past a framed
 * photograph, and the patch of sun it lays on the floor. Drawn into a box of side `s` at (x, y);
 * `ink` is the line colour (dark on light, light on dark).
 */
export function drawMark(g: OffscreenCanvasRenderingContext2D, x: number, y: number, s: number, ink = INK, sun = SUN) {
  const poly = (pts: number[], fill: string | CanvasGradient) => {
    g.beginPath();
    g.moveTo(pts[0], pts[1]);
    for (let k = 2; k < pts.length; k += 2) g.lineTo(pts[k], pts[k + 1]);
    g.closePath();
    g.fillStyle = fill;
    g.fill();
  };
  g.save();
  g.translate(x, y);
  g.scale(s / 100, s / 100);
  // the beam
  const beam = g.createLinearGradient(40, 23, 70, 68);
  beam.addColorStop(0, "rgba(255,246,226,0.55)"); beam.addColorStop(1, "rgba(255,214,140,0.12)");
  poly([27.4, 22.8, 63.6, 22.8, 90.5, 68.4, 49.3, 68.4], beam);
  // the skylight: frame, sky, bars
  poly([24.3, 6.1, 66.7, 6.1, 63.6, 22.8, 27.4, 22.8], ink);
  const sky = g.createLinearGradient(30, 8, 40, 21);
  sky.addColorStop(0, "#3b6fc0"); sky.addColorStop(1, "#97c0ee");
  poly([26.7, 8.0, 64.3, 8.0, 61.7, 20.9, 29.4, 20.9], sky);
  g.fillStyle = ink;
  g.fillRect(44.5, 8, 2, 13);
  poly([27.9, 13.6, 63.1, 13.6, 62.9, 15.3, 28.2, 15.3], ink);
  // the photograph on the wall
  g.fillStyle = ink; g.fillRect(9.2, 35.4, 26, 20.2);
  g.fillStyle = "#fbf8f1"; g.fillRect(10.9, 37.1, 22.6, 16.9);
  const ps = g.createLinearGradient(0, 39.8, 0, 51.2);
  ps.addColorStop(0, "#f6b06a"); ps.addColorStop(1, "#fbe3b9");
  g.fillStyle = ps; g.fillRect(13.8, 39.8, 16.8, 11.4);
  poly([13.8, 51.2, 13.8, 47.6, 18, 45.6, 21.6, 46.8, 25.4, 44.8, 30.6, 46.6, 30.6, 51.2], "#6b4436");
  // the sun on the floor, crossed by the bars' shadows
  const pg = g.createLinearGradient(50, 68, 95, 85);
  pg.addColorStop(0, "#ffd682"); pg.addColorStop(1, sun);
  poly([49.3, 68.4, 90.5, 68.4, 96.1, 85.0, 52.4, 85.0], pg);
  poly([70.4, 68.4, 72.6, 68.4, 76.0, 85.0, 73.8, 85.0], "rgba(190,120,40,0.7)");
  poly([50.5, 76.0, 93.1, 76.0, 93.8, 78.2, 51.0, 78.2], "rgba(190,120,40,0.7)");
  g.restore();
}
