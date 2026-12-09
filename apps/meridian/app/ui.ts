// Screen-space pieces drawn with Canvas 2D (CoreText text, crisp at the display's scale) on
// textured quads: anchored to the screen (the HUD) or to a point on the globe (place labels).
import * as THREE from "three/webgpu";
import { Fn, cameraProjectionMatrix, cameraViewMatrix, floor, mix, positionGeometry, sRGBTransferOETF, texture, uniform, uv, vec2, vec4, float } from "three/tsl";
import { FONT } from "./i18n.ts";

export type Ctx = OffscreenCanvasRenderingContext2D;

/** Meridian draws straight into the window's sRGB surface (no HDR target, no output pass): every
 *  material encodes its linear colour once, here. Blending then happens in sRGB, like 2D UI. */
export const enc = Fn(([c]: [any]) => vec4((sRGBTransferOETF as any)(c.rgb), c.a)) as unknown as (c: any) => any;
export const dpr = () => Math.max(1, Math.min(3, devicePixelRatio || 1));

const quadGeo = (() => {
  const g = new THREE.BufferGeometry();
  // corners 0..1, y down (CSS order)
  g.setAttribute("position", new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute([0, 1, 1, 1, 1, 0, 0, 0], 2));
  g.setIndex([0, 2, 1, 0, 3, 2]);
  return g;
})();

export const viewportU = uniform(new THREE.Vector2(1, 1));
export const dprU = uniform(2);

/** A textured quad of `w` x `h` CSS px whose canvas is drawn at the display scale. */
/** a data texture the size of a canvas: canvases reach the GPU through getImageData (the
 *  runtime's canvas-to-texture copy is several times slower) */
function canvasData(c: OffscreenCanvas): THREE.DataTexture {
  const t = new THREE.DataTexture(new Uint8Array(c.width * c.height * 4), c.width, c.height);
  t.colorSpace = THREE.SRGBColorSpace;
  t.generateMipmaps = false;
  t.minFilter = THREE.LinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}
/** Start drawing a canvas that feeds a data texture: cleared, scaled to the display, and
 *  upside down (texture rows go bottom-up for the quads' uv), so its pixels need no flipping. */
export function begin(c: OffscreenCanvas, g: Ctx) {
  const s = dpr();
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, c.width, c.height);
  g.setTransform(s, 0, 0, -s, 0, c.height);
}
/** copy a canvas (drawn after `begin`) into its data texture: straight into the texture's own
 *  buffer, no garbage (a fresh ImageData per redraw would wake the garbage collector) */
export function upload(c: OffscreenCanvas, g: Ctx, t: THREE.DataTexture) {
  const n = (globalThis as any).__native?.c2d;
  const id = (g as any)._id;
  const data = t.image.data as Uint8Array;
  if (n?.getImageData && id) n.getImageData(id, 0, 0, c.width, c.height, data);
  else data.set(g.getImageData(0, 0, c.width, c.height).data);
  t.needsUpdate = true;
}

export class Sprite2D {
  canvas: OffscreenCanvas;
  ctx: Ctx;
  tex: THREE.DataTexture;
  mesh: THREE.Mesh;
  /** top-left in CSS px (screen) or offset from the projected anchor (world) */
  pos = uniform(new THREE.Vector2(0, 0));
  size = uniform(new THREE.Vector2(1, 1));
  opacity = uniform(1);
  anchor = uniform(new THREE.Vector3());
  /** 1: follow `anchor` on the globe */
  world = uniform(0);
  w = 1;
  h = 1;
  /** current opacity target (animated by `step`) */
  target = 1;
  constructor(w: number, h: number, public draw?: (g: Ctx, w: number, h: number) => void, order = 100) {
    const s = dpr();
    this.canvas = new OffscreenCanvas(Math.max(1, Math.ceil(w * s)), Math.max(1, Math.ceil(h * s)));
    this.ctx = this.canvas.getContext("2d") as Ctx;
    this.tex = canvasData(this.canvas);
    this.w = w; this.h = h;
    this.size.value.set(w, h);
    const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthTest: false, depthWrite: false });
    const pos = this.pos, size = this.size, anchor = this.anchor, world = this.world;
    m.vertexNode = Fn(() => {
      const clip = cameraProjectionMatrix.mul(cameraViewMatrix).mul(vec4(anchor, 1));
      const a = clip.xy.div(clip.w).mul(vec2(0.5, -0.5)).add(0.5).mul(viewportU);
      const origin = mix(vec2(0, 0), a, world);
      const px = origin.add(pos).add(positionGeometry.xy.mul(size));
      // snap to device pixels so text stays sharp
      const snapped = floor(px.mul(dprU).add(0.5)).div(dprU);
      const ndc = snapped.div(viewportU).mul(vec2(2, -2)).add(vec2(-1, 1));
      return vec4(ndc, 0, 1);
    })();
    const tn = texture(this.tex, uv());
    this.texNode = tn;
    m.colorNode = enc(vec4(tn.rgb, tn.a.mul(this.opacity)));
    this.mesh = new THREE.Mesh(quadGeo, m);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = order;
    if (draw) this.redraw();
  }
  private texNode: ReturnType<typeof texture>;
  /** show another texture of the same size (a cached label) */
  show(tex: THREE.Texture) { this.texNode.value = tex; }
  /** resize the canvas (CSS px) */
  resize(w: number, h: number) {
    const s = dpr();
    const cw = Math.max(1, Math.ceil(w * s)), ch = Math.max(1, Math.ceil(h * s));
    this.w = w; this.h = h;
    this.size.value.set(w, h);
    if (cw !== this.canvas.width || ch !== this.canvas.height) {
      this.canvas.width = cw; this.canvas.height = ch;
      // a new size needs a new GPU texture (same filters: the sampler stays)
      const old = this.tex;
      this.tex = canvasData(this.canvas);
      this.texNode.value = this.tex;
      old.dispose();
    }
  }
  redraw(draw = this.draw) {
    (globalThis as any).__mark?.(`redraw${this.w | 0}`);
    const g = this.ctx;
    begin(this.canvas, g);
    draw?.(g, this.w, this.h);
    upload(this.canvas, g, this.tex);
  }
  at(x: number, y: number) { this.pos.value.set(x, y); return this; }
  contains(x: number, y: number) {
    if (this.world.value) return false;
    const p = this.pos.value;
    return x >= p.x && y >= p.y && x <= p.x + this.w && y <= p.y + this.h && this.opacity.value > 0.05;
  }
  set visible(v: boolean) { this.mesh.visible = v; }
  get visible() { return this.mesh.visible; }
  /** ease opacity toward target; true while changing */
  step(dt: number, tau = 0.12) {
    const o = this.opacity.value;
    const n = o + (this.target - o) * (1 - Math.exp(-dt / tau));
    this.opacity.value = Math.abs(n - this.target) < 0.004 ? this.target : n;
    this.mesh.visible = this.opacity.value > 0.003;
    return this.opacity.value !== this.target;
  }
}

export function font(px: number, weight = 500) { return `${weight} ${px}px ${FONT}`; }

/** rounded rectangle path */
export function rrect(g: Ctx, x: number, y: number, w: number, h: number, r: number) {
  r = Math.min(r, w / 2, h / 2);
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

/** Draw once with every font the app uses, Latin and Chinese, at the display scale, so CoreText
 *  resolves the faces and the fallback cascade while loading rather than in the first frame that
 *  shows a new label. */
export function warmFonts() {
  const c = new OffscreenCanvas(256, 64);
  const g = c.getContext("2d") as Ctx;
  g.scale(dpr(), dpr());
  const sizes: [number, number][] = [[10.5, 500], [11, 500], [11, 600], [11.5, 500], [12, 500], [12, 600], [12.5, 500], [12.5, 600], [13, 500], [13, 600], [14, 500], [14, 600], [14, 700], [15, 700], [18, 700], [20, 700], [22, 700]];
  for (const [px, w] of sizes) {
    g.font = font(px, w);
    g.fillText("Aa 1,234 · 2016–2026 经纬照片旅程 Reykjavík", 0, 20);
    g.measureText("Aa 经纬");
  }
}

/** measure text in CSS px with a throwaway context */
const measurer = new OffscreenCanvas(4, 4).getContext("2d") as Ctx;
const widths = new Map<string, number>();
export function textWidth(s: string, f: string) {
  const k = f + "\u0000" + s;
  let w = widths.get(k);
  if (w === undefined) {
    measurer.font = f;
    w = measurer.measureText(s).width;
    if (widths.size > 4000) widths.clear();
    widths.set(k, w);
  }
  return w;
}

/** a dark glass panel behind HUD text */
export function glass(g: Ctx, x: number, y: number, w: number, h: number, r: number, a = 0.55) {
  rrect(g, x, y, w, h, r);
  g.fillStyle = `rgba(10,14,24,${a})`;
  g.fill();
  rrect(g, x + 0.5, y + 0.5, w - 1, h - 1, r);
  g.strokeStyle = "rgba(255,240,220,0.10)";
  g.lineWidth = 1;
  g.stroke();
}

export const COLORS = {
  ivory: "#f4efe6",
  dim: "rgba(244,239,230,0.62)",
  faint: "rgba(244,239,230,0.38)",
  gold: "#ffc56e",
  goldDim: "rgba(255,197,110,0.55)",
  teal: "#8fd8e8",
};

/** a full-screen vertical gradient (the scrim under the timeline) */
export function scrim(order = 90): THREE.Mesh & { top: ReturnType<typeof uniform>; height: ReturnType<typeof uniform>; strength: ReturnType<typeof uniform> } {
  const top = uniform(0.7), height = uniform(1), strength = uniform(0.75);
  const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthTest: false, depthWrite: false });
  m.vertexNode = vec4(positionGeometry.xy.mul(vec2(2, -2)).add(vec2(-1, 1)), 0, 1);
  const y = uv().y.oneMinus();
  const k = y.sub(top).div(float(1).sub(top)).clamp(0, 1);
  m.colorNode = enc(vec4(0.012, 0.016, 0.03, k.mul(k).mul(strength)));
  const mesh = new THREE.Mesh(quadGeo, m) as any;
  mesh.frustumCulled = false;
  mesh.renderOrder = order;
  mesh.top = top; mesh.height = height; mesh.strength = strength;
  return mesh;
}
