// Modeling kit: shapes, extrusions, rounded boxes, canvas textures and the palette.
// Units are centimetres of the real toy (the phone is ~30 cm wide).
import * as THREE from "three/webgpu";

export const C = {
  red: 0xd43a4b,
  redDeep: 0xb52a3b,
  cord: 0xf2806f,
  yellow: 0xf0c74e,
  yellowWarm: 0xf3b23c,
  black: 0x1b1b1f,
  charcoal: 0x2a2a2f,
  steel: 0x7795ad,
  steelDark: 0x55718a,
  cabinet: 0xbfc2c6,
  desk: 0xdcdcd6,
  cream: 0xf4ecd8,
  plank: 0x7d2620,
  plankDark: 0x5c1a16,
  wallYellow: 0xf4cf66,
  green: 0x41e07e,
  chrome: 0xd8dde2,
};

/** A rounded rectangle centred on the origin. */
export function roundedRect(w: number, h: number, r: number): THREE.Shape {
  const s = new THREE.Shape();
  const x = -w / 2, y = -h / 2;
  r = Math.min(r, w / 2, h / 2);
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y);
  s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r);
  s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h);
  s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r);
  s.quadraticCurveTo(x, y, x + r, y);
  return s;
}

/** The phone's silhouette: straight sides from y0 up to the shoulders, round shoulders of radius r, flat top at y1. */
export function archShape(halfW: number, y0: number, y1: number, r: number, segs = 24): THREE.Shape {
  const s = new THREE.Shape();
  s.moveTo(-halfW, y0);
  s.lineTo(halfW, y0);
  s.lineTo(halfW, y1 - r);
  for (let i = 1; i <= segs; i++) {
    const a = (i / segs) * (Math.PI / 2);
    s.lineTo(halfW - r + Math.cos(a) * r, y1 - r + Math.sin(a) * r);
  }
  s.lineTo(-halfW + r, y1);
  for (let i = 1; i <= segs; i++) {
    const a = Math.PI / 2 + (i / segs) * (Math.PI / 2);
    s.lineTo(-halfW + r + Math.cos(a) * r, y1 - r + Math.sin(a) * r);
  }
  s.lineTo(-halfW, y0);
  return s;
}

/** Extrude a shape along +z, centred in z, with an optional rounded bevel. */
export function extrude(shape: THREE.Shape, depth: number, bevel = 0, curveSegments = 12, bevelSegments = 4): THREE.BufferGeometry {
  const g = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: bevel > 0,
    bevelSize: bevel,
    bevelThickness: bevel,
    bevelSegments,
    curveSegments,
  });
  g.translate(0, 0, -depth / 2);
  g.computeVertexNormals();
  return g;
}

/** A box of outer size w×h×d with every edge rounded by r. */
export function roundedBoxGeometry(w: number, h: number, d: number, r: number, segs = 3): THREE.BufferGeometry {
  r = Math.min(r, w / 2 - 0.001, h / 2 - 0.001, d / 2 - 0.001);
  const shape = roundedRect(w - 2 * r, h - 2 * r, 0.0001);
  return extrude(shape, Math.max(d - 2 * r, 0.001), r, 4, segs);
}

export function rbox(w: number, h: number, d: number, r: number, mat: THREE.Material, segs = 3): THREE.Mesh {
  const m = new THREE.Mesh(roundedBoxGeometry(w, h, d, r, segs), mat);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

export function box(w: number, h: number, d: number, mat: THREE.Material): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

export function cyl(rt: number, rb: number, h: number, mat: THREE.Material, seg = 24): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, seg), mat);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

/** UVs from the xy bounding box (front faces of shapes/extrusions read a texture upright). */
export function planarUV(g: THREE.BufferGeometry): THREE.BufferGeometry {
  g.computeBoundingBox();
  const b = g.boundingBox!;
  const pos = g.getAttribute("position");
  const uv = new Float32Array(pos.count * 2);
  const w = b.max.x - b.min.x || 1, h = b.max.y - b.min.y || 1;
  for (let i = 0; i < pos.count; i++) {
    uv[i * 2] = (pos.getX(i) - b.min.x) / w;
    uv[i * 2 + 1] = (pos.getY(i) - b.min.y) / h;
  }
  g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  return g;
}

export type Ctx2D = CanvasRenderingContext2D;

/** A canvas texture drawn once (or again later via `redraw`). */
export function canvasTexture(w: number, h: number, draw: (g: Ctx2D, w: number, h: number) => void, srgb = true): THREE.CanvasTexture & { redraw: (d?: (g: Ctx2D, w: number, h: number) => void) => void } {
  const canvas = new OffscreenCanvas(w, h);
  const g = canvas.getContext("2d") as unknown as Ctx2D;
  draw(g, w, h);
  const t = new THREE.CanvasTexture(canvas as unknown as HTMLCanvasElement) as THREE.CanvasTexture & { redraw: (d?: (g: Ctx2D, w: number, h: number) => void) => void };
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  t.redraw = (d = draw) => { g.clearRect(0, 0, w, h); d(g, w, h); t.needsUpdate = true; };
  return t;
}

export function std(color: number, roughness = 0.6, metalness = 0, extra: Partial<THREE.MeshStandardMaterialParameters> = {}): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness, ...extra });
}

/** Deterministic pseudo-random numbers (the scene looks the same every launch). */
export function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };
}

export const FONT = '"SF Pro Rounded", "PingFang SC", "Helvetica Neue", sans-serif';
export const FONT_MONO = '"SF Mono", Menlo, "PingFang SC", monospace';
export const FONT_DISPLAY = '"Arial Rounded MT Bold", "SF Pro Rounded", "PingFang SC", sans-serif';

/** Mark a mesh (or a group's meshes) as clickable under `name`. */
export function pickable<T extends THREE.Object3D>(o: T, name: string): T {
  o.userData.pick = name;
  return o;
}

export function lerp(a: number, b: number, t: number) { return a + (b - a) * t; }
export function clamp01(t: number) { return Math.max(0, Math.min(1, t)); }
export function smooth(t: number) { t = clamp01(t); return t * t * (3 - 2 * t); }
export function damp(cur: number, target: number, rate: number, dt: number) { return target + (cur - target) * Math.exp(-rate * dt); }
