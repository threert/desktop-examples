// The light of the building, solved analytically instead of baked into textures: every room is lit
// from above by a rectangle (a gallery's laylight, the atrium's skylight) whose irradiance at a point
// is exact for a diffuse surface (Lambert's polygon formula), galleries next to the atrium also get
// the bright doorway as a second, vertical rectangle, the sun falls through the skylight's mullions
// onto the atrium's floor and walls (with penumbras that widen with distance), and the corners of
// each room darken as they would. It costs a few dozen ALU operations a pixel, needs no lightmaps,
// and is the same for any arrangement of pictures. `irradianceCPU` is the twin used for objects.
import * as THREE from "three/webgpu";
import {
  Fn, vec2, vec3, float, floor, clamp, abs, max, min, dot, cross, normalize, acos, select, positionWorld, normalWorld,
  smoothstep, exp, fract, uniform, mix, sqrt, length,
} from "three/tsl";
import { S, T, H_GAL, H_ATR, SKY_HALF, LAY_HALF, SKY_DEPTH, DOOR_W, DOOR_H, ATRIUM_DOOR_H, SKY_BEAMS, BEAM_D, BEAM_W } from "./plan.ts";

type N = any; // TSL nodes

/** light colours (linear) and strengths; tuned by eye with NeutralToneMapping */
export const LIGHT = {
  sky: new THREE.Color(0.84, 0.92, 1.0).multiplyScalar(2.05),
  lay: new THREE.Color(1.0, 0.95, 0.87).multiplyScalar(2.0),
  door: new THREE.Color(1.0, 0.97, 0.92).multiplyScalar(0.9),
  sun: new THREE.Color(1.0, 0.84, 0.62).multiplyScalar(4.2),
  ambient: 0.2,
};

/** towards the sun: afternoon, from the south-west, high enough to land inside the atrium */
export const SUN_DIR = new THREE.Vector3(-0.36, 0.84, 0.4).normalize();

export const uSun = uniform(SUN_DIR.clone());
export const uSunOn = uniform(1);

/** Lambert polygon irradiance factor (0..1) of rectangle a-b-c-d seen from p with normal n. */
function rectFactor(p: N, n: N, a: N, b: N, c: N, d: N): N {
  const va = normalize(a.sub(p)), vb = normalize(b.sub(p)), vc = normalize(c.sub(p)), vd = normalize(d.sub(p));
  const edge = (u: N, v: N) => acos(clamp(dot(u, v), -0.9999, 0.9999)).mul(dot(normalize(cross(u, v)), n));
  const sum = edge(va, vb).add(edge(vb, vc)).add(edge(vc, vd)).add(edge(vd, va));
  return clamp(abs(sum).mul(1 / (2 * Math.PI)), 0, 1);
}

/** The cell a point is in, and the room box around it. */
function roomOf(p: N): { cell: N; atr: N; lo: N; hi: N; height: N } {
  const cell = clamp(floor(p.xz.div(S)), vec2(0), vec2(3));
  const atr = cell.x.greaterThanEqual(1).and(cell.x.lessThanEqual(2)).and(cell.y.greaterThanEqual(1)).and(cell.y.lessThanEqual(2));
  const lo = select(atr, vec2(S + T / 2), cell.mul(S).add(T / 2));
  const hi = select(atr, vec2(3 * S - T / 2), cell.add(1).mul(S).sub(T / 2));
  const height = select(atr, float(H_ATR), float(H_GAL));
  return { cell, atr, lo, hi, height };
}

/** Distance to a wall plane, or far where that wall has a doorway at this point. */
function wallDist(d: N, along: N, doorAt: N, hasDoor: N, doorH: N, y: N): N {
  const inDoor = hasDoor.and(abs(along.sub(doorAt)).lessThan(DOOR_W / 2)).and(y.lessThan(doorH));
  return select(inDoor, float(9), d);
}

/** Irradiance (linear RGB) at world point p with world normal n, and an ambient-occlusion term. */
export const irradiance = (p: N, n: N): N => {
  const { cell, atr, lo, hi, height } = roomOf(p);
  // 1. the ceiling light: skylight (atrium) or laylight (gallery)
  const c = select(atr, vec2(2 * S), cell.add(0.5).mul(S));
  const half = select(atr, float(SKY_HALF), float(LAY_HALF));
  const ly = select(atr, float(H_ATR + SKY_DEPTH * 0.5), float(H_GAL + 0.4));
  const ca = vec3(c.x.sub(half), ly, c.y.sub(half)), cb = vec3(c.x.add(half), ly, c.y.sub(half));
  const cc = vec3(c.x.add(half), ly, c.y.add(half)), cd = vec3(c.x.sub(half), ly, c.y.add(half));
  const top = rectFactor(p, n, ca, cb, cc, cd);
  const topColor = select(atr, vec3(LIGHT.sky.r, LIGHT.sky.g, LIGHT.sky.b), vec3(LIGHT.lay.r, LIGHT.lay.g, LIGHT.lay.b));
  let e: N = topColor.mul(top);

  // 2. a gallery beside the atrium: its doorway is a bright vertical rectangle
  const w = (cell.x.equal(0)).and(cell.y.greaterThanEqual(1)).and(cell.y.lessThanEqual(2));
  const east = (cell.x.equal(3)).and(cell.y.greaterThanEqual(1)).and(cell.y.lessThanEqual(2));
  const north = (cell.y.equal(0)).and(cell.x.greaterThanEqual(1)).and(cell.x.lessThanEqual(2));
  const south = (cell.y.equal(3)).and(cell.x.greaterThanEqual(1)).and(cell.x.lessThanEqual(2));
  const sideDoor = w.or(east);
  const anyDoor = sideDoor.or(north).or(south);
  // the door's line: x = S (west ring) / 3S (east ring) for side doors, z = S / 3S for north/south
  const lineX = select(w, float(S), float(3 * S));
  const lineZ = select(north, float(S), float(3 * S));
  const mid = cell.add(0.5).mul(S);
  const dh = float(ATRIUM_DOOR_H), hw = DOOR_W / 2;
  const da = select(sideDoor, vec3(lineX, 0, mid.y.sub(hw)), vec3(mid.x.sub(hw), 0, lineZ));
  const db = select(sideDoor, vec3(lineX, 0, mid.y.add(hw)), vec3(mid.x.add(hw), 0, lineZ));
  const dc = select(sideDoor, vec3(lineX, dh, mid.y.add(hw)), vec3(mid.x.add(hw), dh, lineZ));
  const dd = select(sideDoor, vec3(lineX, dh, mid.y.sub(hw)), vec3(mid.x.sub(hw), dh, lineZ));
  const doorF = select(anyDoor.and(atr.not()), rectFactor(p, n, da, db, dc, dd), float(0));
  e = e.add(vec3(LIGHT.door.r, LIGHT.door.g, LIGHT.door.b).mul(doorF));

  // 3. bounce: a share of the room's light from everywhere, a little more from below on ceilings
  const amb = topColor.mul(LIGHT.ambient).mul(select(n.y.lessThan(-0.5), float(1.35), float(1)));
  e = e.add(amb);

  // 4. the sun, through the skylight's opening and between its beams
  const L = uSun;
  const sunVis = sunVisibility(p).mul(max(dot(n, L), 0)).mul(select(atr, float(1), float(0))).mul(uSunOn);
  e = e.add(vec3(LIGHT.sun.r, LIGHT.sun.g, LIGHT.sun.b).mul(sunVis));

  // 5. corners: each perpendicular surface nearby takes a little light away
  const pc = p.xz.div(S).sub(cell).sub(0.5).mul(S); // offset from the cell centre (doors are there)
  const doorH = select(atr, float(ATRIUM_DOOR_H), float(DOOR_H));
  const inGrid = (v: N) => v.greaterThanEqual(0).and(v.lessThanEqual(3));
  const doorW = select(atr, cell.x.equal(1), inGrid(cell.x.sub(1)).and(atr.not()));
  const doorE = select(atr, cell.x.equal(2), inGrid(cell.x.add(1)).and(atr.not()));
  const doorN = select(atr, cell.y.equal(1), inGrid(cell.y.sub(1)).and(atr.not()));
  const doorS = select(atr, cell.y.equal(2), inGrid(cell.y.add(1)).and(atr.not()));
  const dW = wallDist(p.x.sub(lo.x), pc.y, float(0), doorW, doorH, p.y);
  const dE = wallDist(hi.x.sub(p.x), pc.y, float(0), doorE, doorH, p.y);
  const dN = wallDist(p.z.sub(lo.y), pc.x, float(0), doorN, doorH, p.y);
  const dS = wallDist(hi.y.sub(p.z), pc.x, float(0), doorS, doorH, p.y);
  const occ = (d: N, axisDot: N) => float(1).sub(float(0.42).mul(float(1).sub(abs(axisDot))).mul(exp(max(d, 0).mul(-2.2))));
  const ao = occ(dW, n.x).mul(occ(dE, n.x)).mul(occ(dN, n.z)).mul(occ(dS, n.z))
    .mul(occ(p.y, n.y)).mul(occ(height.sub(p.y), n.y));
  return { e, ao };
};

/**
 * Does the sun reach world point p through the skylight? (0..1, soft-edged; not the surface's own
 * facing.) Points outside the atrium are answered as if the skylight were above them: callers
 * restrict it to the atrium.
 */
export const sunVisibility = (p: N): N => {
  const L = uSun;
  const toGlass = float(H_ATR + SKY_DEPTH).sub(p.y).div(L.y);
  const toCeil = float(H_ATR).sub(p.y).div(L.y);
  const q = p.xz.add(L.xz.mul(toGlass));
  const q2 = p.xz.add(L.xz.mul(toCeil));
  const pen = toGlass.mul(0.011).add(0.012);
  const box = (v: N) => {
    const dd = vec2(SKY_HALF).sub(abs(v.sub(2 * S)));
    return smoothstep(pen.negate(), pen, min(dd.x, dd.y));
  };
  // the beams hang BEAM_D below the glass: a ray is blocked if its path through that layer comes
  // within half a beam of one, i.e. the layer's mid-crossing is within half a beam plus half the
  // path's sideways run
  const g = (2 * SKY_HALF) / SKY_BEAMS;
  const run: N = L.xz.div(L.y);
  const bMid: N = q.sub(run.mul(vec2(BEAM_D[0] / 2, BEAM_D[1] / 2)));
  const bHw: N = abs(run).mul(vec2(BEAM_D[0] / 2, BEAM_D[1] / 2)).add(BEAM_W / 2);
  const grid: N = abs(fract(bMid.sub(2 * S - SKY_HALF).div(g)).sub(0.5)).mul(g);
  const mull = smoothstep(bHw.x.sub(pen), bHw.x.add(pen), grid.x).mul(smoothstep(bHw.y.sub(pen), bHw.y.add(pen), grid.y));
  return box(q).mul(box(q2)).mul(mull);
};

/** a world-position based hash (0..1) */
export const hash2 = (v: N): N => fract(sqrt(abs(v.x.mul(12.9898).add(v.y.mul(78.233)).sin().mul(43758.5453))).mul(17.13));

// ---------------------------------------------------------------------------------- CPU twin

const _v = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
function rectFactorCPU(p: THREE.Vector3, n: THREE.Vector3, corners: number[][]): number {
  corners.forEach((c, k) => _v[k].set(c[0] - p.x, c[1] - p.y, c[2] - p.z).normalize());
  let sum = 0;
  const cr = new THREE.Vector3();
  for (let k = 0; k < 4; k++) {
    const u = _v[k], v = _v[(k + 1) % 4];
    const th = Math.acos(Math.max(-0.9999, Math.min(0.9999, u.dot(v))));
    cr.crossVectors(u, v).normalize();
    sum += th * cr.dot(n);
  }
  return Math.min(1, Math.abs(sum) / (2 * Math.PI));
}

/** Luminance-ish irradiance (top light + ambient, no sun) at a point: for exposing objects. */
export function irradianceCPU(p: THREE.Vector3, n: THREE.Vector3): number {
  const cx = Math.max(0, Math.min(3, Math.floor(p.x / S))), cz = Math.max(0, Math.min(3, Math.floor(p.z / S)));
  const atr = cx >= 1 && cx <= 2 && cz >= 1 && cz <= 2;
  const c = atr ? [2 * S, 2 * S] : [(cx + 0.5) * S, (cz + 0.5) * S];
  const half = atr ? SKY_HALF : LAY_HALF, ly = atr ? H_ATR + SKY_DEPTH * 0.5 : H_GAL + 0.4;
  const f = rectFactorCPU(p, n, [[c[0] - half, ly, c[1] - half], [c[0] + half, ly, c[1] - half], [c[0] + half, ly, c[1] + half], [c[0] - half, ly, c[1] + half]]);
  const col = atr ? LIGHT.sky : LIGHT.lay;
  const lum = (col.r + col.g + col.b) / 3;
  return lum * (f + LIGHT.ambient);
}

export { mix, length };
