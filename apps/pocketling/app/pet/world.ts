// Ported from Pocketling by Kevin Ngo (https://x.com/kevin_t_ngo), https://github.com/kevintngo/pocketling, MIT.
import { Vector3 } from 'three/webgpu';

export const CELLS = 240;
export const RES = CELLS * 2;

export const CAM = (() => {
  const target = new Vector3(0, 0.28, 0);
  const elev = 0.4;
  const dist = 6.8;
  const tanHalf = 0.128;
  const pos = new Vector3(0, Math.sin(elev) * dist, Math.cos(elev) * dist).add(target);
  const fwd = target.clone().sub(pos).normalize();
  const right = new Vector3().crossVectors(fwd, new Vector3(0, 1, 0)).normalize();
  const up = new Vector3().crossVectors(right, fwd).normalize();
  return { target, pos, fwd, right, up, tanHalf, pix: (2 * tanHalf) / RES };
})();

export const MOUND_C = new Vector3(0, -0.18, 0);
export const MOUND_R = new Vector3(0.92, 0.32, 0.78);

export function groundY(x: number, z: number): number {
  const k = 1 - (x / MOUND_R.x) ** 2 - (z / MOUND_R.z) ** 2;
  return Math.max(0, MOUND_C.y + MOUND_R.y * Math.sqrt(Math.max(0, k)));
}

const WALK = { rx: 0.36, rz: 0.2 };

export function clampWalk(x: number, z: number): [number, number] {
  const k = Math.hypot(x / WALK.rx, z / WALK.rz);
  return k > 1 ? [x / k, z / k] : [x, z];
}

export const PEBBLE = { x: -0.55, z: 0.34, r: new Vector3(0.07, 0.045, 0.058) };
export const PEBBLE_C = new Vector3(PEBBLE.x, groundY(PEBBLE.x, PEBBLE.z) + 0.022, PEBBLE.z);

export const TUFTS: [number, number, number][] = [
  [0.5, 0.36, 1.0],
  [-0.62, 0.02, 0.85],
  [0.46, -0.4, 0.8],
  [-0.3, -0.48, 0.9],
];

export const LIGHT = new Vector3(-0.52, 0.78, 0.5).normalize();

const _v = new Vector3();
export function project(p: Vector3, out = { x: 0, y: 0, depth: 0 }) {
  _v.copy(p).sub(CAM.pos);
  const z = _v.dot(CAM.fwd);
  const nx = _v.dot(CAM.right) / (z * CAM.tanHalf);
  const ny = _v.dot(CAM.up) / (z * CAM.tanHalf);
  out.x = (nx * 0.5 + 0.5) * RES;
  out.y = (ny * 0.5 + 0.5) * RES;
  out.depth = _v.length();
  return out;
}

export function rayAt(u: number, v: number, dir = new Vector3()) {
  const nx = u * 2 - 1, ny = v * 2 - 1;
  dir.copy(CAM.fwd)
    .addScaledVector(CAM.right, nx * CAM.tanHalf)
    .addScaledVector(CAM.up, ny * CAM.tanHalf)
    .normalize();
  return dir;
}

type RGB = [number, number, number];
const SKY: RGB = [30, 38, 104];
const MOUND_D: RGB = [56, 66, 142], MOUND_L: RGB = [76, 88, 170];
const CRE_D: RGB = [108, 118, 202], CRE_L: RGB = [148, 158, 230];
const LIGHTEST: RGB = [196, 202, 246];
const NI: RGB = [18, 20, 58];

export const PALETTE: Record<string, [RGB, RGB, RGB, RGB]> = {
  paper: [[247, 238, 216], [247, 238, 216], SKY, SKY],
  mound: [[150, 178, 120], [104, 142, 116], MOUND_L, MOUND_D],
  tuft: [[96, 140, 84], [96, 140, 84], NI, NI],
  pebble: [[178, 170, 160], [128, 120, 134], [108, 118, 196], [74, 84, 160]],
  berry: [[110, 96, 214], [70, 56, 160], [112, 120, 204], [80, 88, 172]],
  leaf: [[124, 172, 92], [80, 130, 86], [96, 108, 190], [72, 82, 160]],
  ballCream: [[250, 242, 220], [216, 196, 178], CRE_L, CRE_D],
  ballTeal: [[60, 160, 160], [36, 114, 128], [88, 100, 184], [66, 76, 152]],
  body: [[224, 92, 70], [178, 58, 76], CRE_L, CRE_D],
  belly: [[248, 232, 190], [234, 188, 158], [162, 170, 236], [118, 128, 208]],
  feet: [[226, 188, 130], [192, 138, 106], [124, 134, 214], [92, 102, 184]],
  horn: [[226, 176, 52], [198, 124, 46], LIGHTEST, [156, 164, 232]],
  cheek: [[247, 148, 146], [218, 104, 116], [156, 142, 224], [124, 114, 200]],
  ink: [[36, 35, 46], [36, 35, 46], NI, NI],
  glint: [[255, 253, 244], [255, 253, 244], LIGHTEST, LIGHTEST],
  tongue: [[240, 118, 128], [240, 118, 128], [170, 142, 214], [170, 142, 214]],
  heart: [[236, 98, 112], [236, 98, 112], [184, 160, 232], [184, 160, 232]],
  bubble: [[236, 244, 240], [236, 244, 240], [170, 178, 236], LIGHTEST],
  egg: [[252, 236, 204], [232, 194, 164], CRE_L, CRE_D],
};

export const INK_DAY: RGB = [36, 35, 46];
export const INK_NIGHT: RGB = NI;

export function srgbToLinear(c: number): number {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}
