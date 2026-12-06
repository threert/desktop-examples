// Meshes prepared by tools/mesh-prep.mjs, shipped in resources/meshes/: "HLM1" (positions,
// normals, indices) or "HLM2" (+ UVs, with <name>.jpg|png as the base colour). x = length/width,
// y up, centred.
import * as THREE from "three/webgpu";
import { native } from "./native.ts";

export function loadMesh(name: string): THREE.BufferGeometry | null {
  const buf = native.readBinary?.(`meshes/${name}.hlm`);
  if (!buf || buf.byteLength < 12) return null;
  const dv = new DataView(buf);
  const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
  if (magic !== "HLM1" && magic !== "HLM2") return null;
  const n = dv.getUint32(4, true), m = dv.getUint32(8, true);
  let off = 12;
  const pos = new Float32Array(buf, off, n * 3); off += n * 12;
  const nrm = new Float32Array(buf, off, n * 3); off += n * 12;
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos.slice(), 3));
  g.setAttribute("normal", new THREE.BufferAttribute(nrm.slice(), 3));
  if (magic === "HLM2") { g.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(buf, off, n * 2).slice(), 2)); off += n * 8; }
  g.setIndex(new THREE.BufferAttribute(new Uint32Array(buf, off, m).slice(), 1));
  g.computeBoundingBox();
  return g;
}

/** The mesh's base colour texture, decoded by the runtime (resolves null if there is none). */
export async function loadMeshTexture(name: string): Promise<THREE.Texture | null> {
  for (const ext of ["jpg", "png"]) {
    const buf = native.readBinary?.(`meshes/${name}.${ext}`);
    if (!buf) continue;
    // a real Blob in a browser (the Electron baseline); the desktop host has no Blob, and its
    // createImageBitmap takes anything with arrayBuffer()
    const src = typeof Blob === "function" ? new Blob([buf], { type: `image/${ext === "jpg" ? "jpeg" : ext}` }) : ({ arrayBuffer: () => Promise.resolve(buf) } as unknown as Blob);
    const bmp = await createImageBitmap(src);
    const t = new THREE.Texture(bmp as unknown as HTMLImageElement);
    t.flipY = false; // glTF UVs
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
    t.needsUpdate = true;
    return t;
  }
  return null;
}
