// Icon tiles: a squircle prism (the macOS icon outline, a superellipse) with the icon on its front
// and back faces and the icon's own edge colours wrapped round its sides. One geometry per shape
// (thin "tile" for drifting, deep "brick" for stacking and platforms); each icon shares its
// positions and normals and only gets its own UVs into the atlas, so every icon is one draw with
// one shared material — no per-instance shader nodes needed.
import * as THREE from "three/webgpu";
import type { IconAtlas } from "../../../vendor/ThreeRT/runtime/js/os.ts";

/** The squircle's share of an icon image's side (macOS: 824 of 1024 px). */
export const ICON_INNER = 824 / 1024;

/** superellipse |x|^n + |y|^n = r^n, the icon outline (n = 5 is close to Apple's) */
function squircle(half: number, n = 5, segments = 96): THREE.Vector2[] {
  const pts: THREE.Vector2[] = [];
  for (let i = 0; i < segments; i++) {
    const t = (i / segments) * Math.PI * 2;
    const c = Math.cos(t), s = Math.sin(t);
    pts.push(new THREE.Vector2(Math.sign(c) * Math.abs(c) ** (2 / n) * half, Math.sign(s) * Math.abs(s) ** (2 / n) * half));
  }
  return pts;
}

export interface TileShape {
  /** outer size (x, y) and depth (z), world units */
  size: number;
  depth: number;
  /** positions + normals shared by every icon of this shape */
  position: THREE.BufferAttribute;
  normal: THREE.BufferAttribute;
  index: THREE.BufferAttribute | null;
  /** per vertex: where it samples inside an icon cell (0..1, origin bottom-left) */
  st: Float32Array;
}

/** A squircle prism `size` wide/tall and `depth` deep, centred on the origin, faces along ±z. */
export function makeShape(size: number, depth: number): TileShape {
  const bevel = Math.min(depth * 0.3, size * 0.06);
  const half = size / 2 - bevel;
  const geo = new THREE.ExtrudeGeometry(new THREE.Shape(squircle(half)), {
    depth: Math.max(0.001, depth - bevel * 2),
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelOffset: 0,
    bevelSegments: 3,
    curveSegments: 1,
  });
  geo.translate(0, 0, -(depth - bevel * 2) / 2);
  geo.computeVertexNormals();
  const pos = geo.getAttribute("position") as THREE.BufferAttribute;
  const nrm = geo.getAttribute("normal") as THREE.BufferAttribute;
  const st = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), nz = Math.abs(nrm.getZ(i));
    // faces sample where they are; sides sample just inside the edge, so they continue its colour
    const k = nz > 0.55 ? 1 : 0.86;
    st[i * 2] = 0.5 + (x / size) * k;
    st[i * 2 + 1] = 0.5 + (y / size) * k;
  }
  return { size, depth, position: pos, normal: nrm, index: geo.getIndex(), st };
}

/** A geometry of `shape` whose faces show icon `i` of `atlas` (the texture uploads with flipY). */
export function iconGeometry(shape: TileShape, atlas: IconAtlas, i: number): THREE.BufferGeometry {
  const [u0, v0, u1, v1] = atlas.uv(i);
  // the squircle fills ICON_INNER of the cell; flipY: v runs bottom-up
  const cu = (u0 + u1) / 2, cv = 1 - (v0 + v1) / 2;
  const su = (u1 - u0) * ICON_INNER, sv = (v1 - v0) * ICON_INNER;
  const n = shape.position.count;
  const uv = new Float32Array(n * 2);
  for (let k = 0; k < n; k++) {
    uv[k * 2] = cu + (shape.st[k * 2] - 0.5) * su;
    uv[k * 2 + 1] = cv + (shape.st[k * 2 + 1] - 0.5) * sv;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", shape.position);
  g.setAttribute("normal", shape.normal);
  g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  if (shape.index) g.setIndex(shape.index);
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), Math.hypot(shape.size, shape.size, shape.depth) / 2);
  return g;
}

export function atlasTexture(atlas: IconAtlas, anisotropy = 8): THREE.Texture {
  const t = new THREE.Texture(atlas.image as unknown as HTMLImageElement);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = anisotropy;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}

/** Glossy, glass-coated icon material (one for every tile: the atlas is its map). */
export function iconMaterial(map: THREE.Texture): THREE.MeshPhysicalMaterial {
  return new THREE.MeshPhysicalMaterial({
    map,
    roughness: 0.42,
    metalness: 0.0,
    clearcoat: 1.0,
    clearcoatRoughness: 0.08,
    envMapIntensity: 1.0,
  });
}
