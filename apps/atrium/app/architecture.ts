// The building's geometry and surfaces: per room a few merged meshes (walls with their reveals and
// skirting, floor, ceiling with its laylight recess, the glowing glass, the skylight's steel), so
// whole rooms drop out of the frustum. Surfaces are shaded by light.ts (no lightmaps); the floors
// add a planar reflection of the building (one reflector for every floor: they share y = 0).
import * as THREE from "three/webgpu";
import {
  vec2, vec3, vec4, float, floor, fract, abs, max, min, mix, smoothstep, positionWorld, normalWorld, attribute, select,
  pow, dot, cameraPosition, normalize, reflector, uniform, clamp, sin, exp, step,
} from "three/tsl";
import { S, T, H_GAL, H_ATR, SKY_HALF, LAY_HALF, SKY_DEPTH, SKY_BEAMS, BEAM_D, BEAM_W, type Plan, type Room, type Wall, type Door } from "./plan.ts";
import { irradiance, hash2, LIGHT, uSun } from "./light.ts";

type N = any;

/** each gallery's wall colour (the year rooms, in ring order), and the atrium's */
export const ROOM_COLORS = [
  "#b49a82", "#93a597", "#97a5b8", "#c19f7f", "#a8919f", "#8fa8a4",
  "#bf9d88", "#9c9cb4", "#aaa785", "#b8918f", "#8ea195", "#bba98f",
];
export const ATRIUM_COLOR = "#e9e3d8";
const STONE = "#d8d0c2";
const CEILING = "#f1eee8";

class Builder {
  pos: number[] = []; nor: number[] = []; col: number[] = [];
  /** quad a b c d (in order round its edge), facing along normal n, linear colour */
  quad(a: number[], b: number[], c: number[], d: number[], n: number[], color: THREE.Color) {
    // wind it so its front faces n, whichever way round the corners were given
    const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const cx = e1[1] * e2[2] - e1[2] * e2[1], cy = e1[2] * e2[0] - e1[0] * e2[2], cz = e1[0] * e2[1] - e1[1] * e2[0];
    const order = cx * n[0] + cy * n[1] + cz * n[2] < 0 ? [a, c, b, a, d, c] : [a, b, c, a, c, d];
    for (const v of order) {
      this.pos.push(v[0], v[1], v[2]);
      this.nor.push(n[0], n[1], n[2]);
      this.col.push(color.r, color.g, color.b);
    }
  }
  /** axis-aligned box, all six faces outward (skip faces with `skip`) */
  box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, color: THREE.Color, skip = "") {
    if (!skip.includes("+y")) this.quad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], [0, 1, 0], color);
    if (!skip.includes("-y")) this.quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0], color);
    if (!skip.includes("+x")) this.quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [1, 0, 0], color);
    if (!skip.includes("-x")) this.quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [-1, 0, 0], color);
    if (!skip.includes("+z")) this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1], color);
    if (!skip.includes("-z")) this.quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [0, 0, -1], color);
  }
  /** a vertical rectangle on a wall face: t0..t1 along it, y0..y1, pushed `d` out of the wall */
  wallRect(w: Wall, t0: number, t1: number, y0: number, y1: number, color: THREE.Color, d = 0) {
    const ax = w.x0 + w.dx * t0 + w.nx * d, az = w.z0 + w.dz * t0 + w.nz * d;
    const bx = w.x0 + w.dx * t1 + w.nx * d, bz = w.z0 + w.dz * t1 + w.nz * d;
    // seen from the room (looking along -n), left to right is t0 → t1
    this.quad([ax, y0, az], [bx, y0, bz], [bx, y1, bz], [ax, y1, az], [w.nx, 0, w.nz], color);
  }
  get empty() { return this.pos.length === 0; }
  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(this.col, 3));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }
}

export interface RoomMeshes {
  group: THREE.Group;
  /** for picking (click to walk) */
  floor: THREE.Mesh;
  walls: THREE.Mesh;
}

export interface Architecture {
  group: THREE.Group;
  rooms: RoomMeshes[];
  floorReflector: N;
  materials: Record<string, THREE.Material>;
  /** the colour each room's walls are painted (linear) */
  wallColor: THREE.Color[];
}

/** Shading shared by every lit surface: albedo × (light × AO). */
function litColor(albedo: N): N {
  const { e, ao } = irradiance(positionWorld, normalWorld);
  return albedo.mul(e).mul(ao);
}

function wallMaterial(): THREE.Material {
  const m = new THREE.MeshBasicNodeMaterial();
  const albedo = attribute("color", "vec3");
  // plaster: a faint large-scale mottle so walls don't read as CG flats
  const p = positionWorld;
  const mottle = float(1).add(sin(p.x.mul(1.7).add(p.y.mul(2.3)).add(p.z.mul(1.3))).mul(sin(p.y.mul(0.9).sub(p.x.mul(0.6)).add(p.z.mul(2.1)))).mul(0.018));
  // the atrium is dressed stone: 0.62 m courses, blocks 1.24 m long, staggered; hairline joints
  const cell = floor(p.xz.div(S));
  const atr = cell.x.greaterThanEqual(1).and(cell.x.lessThanEqual(2)).and(cell.y.greaterThanEqual(1)).and(cell.y.lessThanEqual(2));
  const along = p.x.add(p.z);
  const course = floor(p.y.div(0.9));
  const blockX = along.div(1.8).add(course.mul(0.5));
  const jy = abs(fract(p.y.div(0.9)).sub(0.5)).mul(0.9);
  const jx = abs(fract(blockX).sub(0.5)).mul(1.8);
  const joint = float(1).sub(smoothstep(0.444, 0.4485, jy).max(smoothstep(0.894, 0.8985, jx)).mul(0.09));
  const tone = float(0.975).add(hash2(vec2(floor(blockX), course)).mul(0.045));
  const stone = select(atr.and(p.y.greaterThan(0.1)), joint.mul(tone), float(1));
  m.colorNode = litColor(albedo.mul(mottle).mul(stone));
  return m;
}

function ceilingMaterial(): THREE.Material {
  const m = new THREE.MeshBasicNodeMaterial();
  m.colorNode = litColor(attribute("color", "vec3"));
  return m;
}

/** The laylights (frosted glass in a grid of thin bars) and the skylight's glass (the sky itself). */
function glowMaterial(): THREE.Material {
  const m = new THREE.MeshBasicNodeMaterial();
  const p = positionWorld;
  const atr = p.y.greaterThan(H_ATR);
  // laylight: frosted panes 0.775 m apart, brightest in the middle
  const cellC = floor(p.xz.div(S)).add(0.5).mul(S);
  const lp = p.xz.sub(cellC);
  const g = abs(fract(lp.div(0.775).add(0.5)).sub(0.5)).mul(0.775);
  const bars = smoothstep(0.012, 0.022, min(g.x, g.y));
  const r = max(abs(lp.x), abs(lp.y)).div(LAY_HALF);
  const lay = vec3(LIGHT.lay.r, LIGHT.lay.g, LIGHT.lay.b).mul(float(1.18).sub(r.mul(r).mul(0.3))).mul(mix(float(0.55), float(1), bars));
  // skylight: a summer sky seen through the glass, soft clouds, and the sun when you look at it
  const v = normalize(p.sub(cameraPosition));
  const up = max(v.y, 0.05);
  const sp = v.xz.div(up).mul(9);
  const n1 = sin(sp.x.mul(0.21).add(sin(sp.y.mul(0.13)).mul(2))).mul(sin(sp.y.mul(0.17).add(sin(sp.x.mul(0.11)).mul(2.3))));
  const n2 = sin(sp.x.mul(0.47).add(sp.y.mul(0.31)).add(n1.mul(2))).mul(0.5);
  const cloud = smoothstep(0.25, 0.95, n1.add(n2.mul(0.6)));
  const blue = mix(vec3(0.32, 0.52, 0.85), vec3(0.62, 0.76, 0.94), pow(float(1).sub(up), 2)).mul(1.15);
  const sunDot = max(dot(v, uSun), 0);
  const sunGlow = vec3(1.0, 0.9, 0.72).mul(pow(sunDot, 900).mul(60).add(pow(sunDot, 24).mul(0.9)));
  const sky = mix(blue, vec3(1.15, 1.13, 1.1), cloud.mul(0.85)).add(sunGlow);
  m.colorNode = select(atr, sky, lay);
  return m;
}

/** Floors: travertine tiles in the atrium, oak planks in the galleries, both polished. */
function floorMaterial(refl: N | null): THREE.Material {
  const m = new THREE.MeshBasicNodeMaterial();
  const p = positionWorld;
  const cell = floor(p.xz.div(S));
  const atr = cell.x.greaterThanEqual(1).and(cell.x.lessThanEqual(2)).and(cell.y.greaterThanEqual(1)).and(cell.y.lessThanEqual(2));
  // stone: 1.25 m tiles with hairline joints and a quiet tone variation per tile
  const tile = floor(p.xz.div(1.25));
  const tf = abs(fract(p.xz.div(1.25)).sub(0.5));
  const joint = smoothstep(0.497, 0.4995, max(tf.x, tf.y));
  const th = hash2(tile);
  const veins = sin(p.x.mul(3.1).add(sin(p.z.mul(1.7).add(th.mul(6))).mul(1.8)).add(th.mul(10))).mul(0.5).add(0.5);
  const stone = vec3(0.56, 0.5, 0.42).mul(float(0.9).add(th.mul(0.14))).mul(float(0.96).add(veins.mul(0.06))).mul(float(1).sub(joint.mul(0.35)));
  // oak: 0.18 m planks, 1.8 m long, staggered, each its own tone; grain along the plank
  const rowF = p.x.div(0.18);
  const row = floor(rowF);
  const along = p.z.add(hash2(vec2(row, 3.1)).mul(1.8));
  const plank = floor(along.div(1.8));
  const ph = hash2(vec2(row, plank));
  const grain = sin(along.mul(22).add(sin(along.mul(1.3).add(ph.mul(30))).mul(4)).add(rowF.mul(9))).mul(0.5).add(0.5);
  const seam = max(smoothstep(0.47, 0.5, abs(fract(rowF).sub(0.5))), smoothstep(0.497, 0.5, abs(fract(along.div(1.8)).sub(0.5))));
  const oak = vec3(0.36, 0.22, 0.12).mul(float(0.82).add(ph.mul(0.3))).mul(float(0.9).add(grain.mul(0.14))).mul(float(1).sub(seam.mul(0.45)));
  const albedo = select(atr, stone, oak);
  const base = litColor(albedo);
  // the reflection: Schlick fresnel, polished stone sharper than waxed oak; joints don't reflect
  const v = normalize(cameraPosition.sub(p));
  const cosT = max(v.y, 0);
  const f0 = select(atr, float(0.05), float(0.035));
  const fres = f0.add(float(1).sub(f0).mul(pow(float(1).sub(cosT), 5)));
  const gloss = select(atr, float(0.85), float(0.42)).mul(float(1).sub(joint).mul(float(1).sub(seam.mul(0.8))));
  // polished stone mirrors crisply, waxed oak softly (a blurrier mip of the reflection)
  const r = refl ? refl.level(select(atr, float(0.6), float(2.6))) : vec3(0.42, 0.44, 0.47);
  m.colorNode = base.mul(float(1).sub(fres.mul(gloss))).add(r.rgb.mul(fres).mul(gloss));
  return m;
}

function metalMaterial(): THREE.Material {
  const m = new THREE.MeshBasicNodeMaterial();
  m.colorNode = litColor(attribute("color", "vec3"));
  return m;
}

const lin = (hex: string) => new THREE.Color(hex);

export function buildArchitecture(plan: Plan, reflections = true): Architecture {
  const refl: N = reflections ? reflector({ resolutionScale: 0.5, bounces: false, generateMipmaps: true }) : null;
  refl?.target.rotateX(-Math.PI / 2);
  const materials = {
    wall: wallMaterial(), ceiling: ceilingMaterial(), glow: glowMaterial(), floor: floorMaterial(refl), metal: metalMaterial(),
  };
  const group = new THREE.Group();
  if (refl) group.add(refl.target);
  const wallColor: THREE.Color[] = [];
  const rooms: RoomMeshes[] = [];
  const stone = lin(STONE), ceiling = lin(CEILING);
  const doorDone = new Set<number>();

  for (const room of plan.rooms) {
    const color = room.kind === "atrium" ? lin(ATRIUM_COLOR) : lin(ROOM_COLORS[room.ring % ROOM_COLORS.length]);
    wallColor.push(color);
    const skirt = color.clone().multiplyScalar(0.55);
    const walls = new Builder(), floorB = new Builder(), ceil = new Builder(), glow = new Builder(), metal = new Builder();
    const { x0, z0, x1, z1, height } = room;

    // walls: solid spans full height, above each doorway a lintel
    for (const w of room.walls) {
      for (const s of w.spans) {
        walls.wallRect(w, s.t0, s.t1, 0, height, color);
        // skirting: a 9 cm board standing 1.5 cm proud
        walls.wallRect(w, s.t0, s.t1, 0, 0.09, skirt, 0.015);
        const a0 = [w.x0 + w.dx * s.t0 + w.nx * 0.015, 0.09, w.z0 + w.dz * s.t0 + w.nz * 0.015];
        const a1 = [w.x0 + w.dx * s.t1 + w.nx * 0.015, 0.09, w.z0 + w.dz * s.t1 + w.nz * 0.015];
        const b0 = [w.x0 + w.dx * s.t0, 0.09, w.z0 + w.dz * s.t0];
        const b1 = [w.x0 + w.dx * s.t1, 0.09, w.z0 + w.dz * s.t1];
        walls.quad(a0, b0, b1, a1, [0, 1, 0], skirt);
        // its ends, where a doorway cuts it
        for (const [t, sgn] of [[s.t0, -1], [s.t1, 1]] as const) {
          const px = w.x0 + w.dx * t, pz = w.z0 + w.dz * t;
          const ox = w.nx * 0.015, oz = w.nz * 0.015;
          const n = [w.dx * sgn, 0, w.dz * sgn];
          if (sgn > 0) walls.quad([px, 0, pz], [px + ox, 0, pz + oz], [px + ox, 0.09, pz + oz], [px, 0.09, pz], n, skirt);
          else walls.quad([px + ox, 0, pz + oz], [px, 0, pz], [px, 0.09, pz], [px + ox, 0.09, pz + oz], n, skirt);
        }
      }
      for (const d of w.doors) walls.wallRect(w, d.t - d.w / 2, d.t + d.w / 2, d.h, height, color);
    }
    // doorways: stone reveals (the wall's thickness) and threshold, once per door
    for (const id of room.doors) {
      if (doorDone.has(id)) continue;
      doorDone.add(id);
      addDoorReveal(walls, floorB, plan.doors[id], stone);
    }
    // floor
    floorB.quad([x0, 0, z1], [x1, 0, z1], [x1, 0, z0], [x0, 0, z0], [0, 1, 0], stone);
    // ceiling with the light's opening, its recess, and the glowing glass
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    const half = room.kind === "atrium" ? SKY_HALF : LAY_HALF;
    const depth = room.kind === "atrium" ? SKY_DEPTH : 0.4;
    const hx0 = cx - half, hx1 = cx + half, hz0 = cz - half, hz1 = cz + half;
    const down = [0, -1, 0];
    ceil.quad([x0, height, z0], [x1, height, z0], [x1, height, hz0], [x0, height, hz0], down, ceiling);
    ceil.quad([x0, height, hz1], [x1, height, hz1], [x1, height, z1], [x0, height, z1], down, ceiling);
    ceil.quad([x0, height, hz0], [hx0, height, hz0], [hx0, height, hz1], [x0, height, hz1], down, ceiling);
    ceil.quad([hx1, height, hz0], [x1, height, hz0], [x1, height, hz1], [hx1, height, hz1], down, ceiling);
    const top = height + depth;
    // recess sides, facing into the opening
    ceil.quad([hx0, height, hz0], [hx1, height, hz0], [hx1, top, hz0], [hx0, top, hz0], [0, 0, 1], ceiling);
    ceil.quad([hx1, height, hz1], [hx0, height, hz1], [hx0, top, hz1], [hx1, top, hz1], [0, 0, -1], ceiling);
    ceil.quad([hx0, height, hz1], [hx0, height, hz0], [hx0, top, hz0], [hx0, top, hz1], [1, 0, 0], ceiling);
    ceil.quad([hx1, height, hz0], [hx1, height, hz1], [hx1, top, hz1], [hx1, top, hz0], [-1, 0, 0], ceiling);
    glow.quad([hx0, top, hz0], [hx1, top, hz0], [hx1, top, hz1], [hx0, top, hz1], down, ceiling);
    if (room.kind === "atrium") {
      // the skylight's steel: deep, slender beams under the glass, both ways
      const steel = lin("#4a4843");
      const n = SKY_BEAMS, g = (2 * SKY_HALF) / n, bw = BEAM_W / 2;
      for (let k = 1; k < n; k++) {
        const x = hx0 + k * g, z = hz0 + k * g;
        metal.box(x - bw, top - BEAM_D[0], hz0, x + bw, top - 0.01, hz1, steel, "+y");
        metal.box(hx0, top - BEAM_D[1], z - bw, hx1, top - 0.01, z + bw, steel, "+y");
      }
    }
    // benches: the galleries' stands off the walking lines, facing the outer wall; the atrium's around the middle
    if (room.kind === "gallery") addGalleryBench(walls, room, plan);
    else addAtriumBenches(walls, room);

    const g = new THREE.Group();
    g.name = `room-${room.id}`;
    const mk = (b: Builder, mat: THREE.Material, name: string) => {
      if (b.empty) return null;
      const mesh = new THREE.Mesh(b.build(), mat);
      mesh.name = name;
      mesh.matrixAutoUpdate = false;
      g.add(mesh);
      return mesh;
    };
    const wallsMesh = mk(walls, materials.wall, "walls")!;
    const floorMesh = mk(floorB, materials.floor, "floor")!;
    mk(ceil, materials.ceiling, "ceiling");
    mk(glow, materials.glow, "glow");
    mk(metal, materials.metal, "steel");
    group.add(g);
    rooms.push({ group: g, floor: floorMesh, walls: wallsMesh });
  }
  return { group, rooms, floorReflector: refl, materials, wallColor };
}

function addDoorReveal(walls: Builder, floorB: Builder, d: Door, stone: THREE.Color) {
  const h = T / 2, hw = d.w / 2;
  if (d.along === "z") {
    // a wall along z (at x = d.x): the opening spans z ± hw, x ± h
    const xa = d.x - h, xb = d.x + h, za = d.z - hw, zb = d.z + hw;
    walls.quad([xb, 0, za], [xa, 0, za], [xa, d.h, za], [xb, d.h, za], [0, 0, 1], stone);
    walls.quad([xa, 0, zb], [xb, 0, zb], [xb, d.h, zb], [xa, d.h, zb], [0, 0, -1], stone);
    walls.quad([xa, d.h, za], [xa, d.h, zb], [xb, d.h, zb], [xb, d.h, za], [0, -1, 0], stone);
    floorB.quad([xa, 0, zb], [xb, 0, zb], [xb, 0, za], [xa, 0, za], [0, 1, 0], stone);
  } else {
    const za = d.z - h, zb = d.z + h, xa = d.x - hw, xb = d.x + hw;
    walls.quad([xa, 0, za], [xa, 0, zb], [xa, d.h, zb], [xa, d.h, za], [1, 0, 0], stone);
    walls.quad([xb, 0, zb], [xb, 0, za], [xb, d.h, za], [xb, d.h, zb], [-1, 0, 0], stone);
    walls.quad([xa, d.h, za], [xb, d.h, za], [xb, d.h, zb], [xa, d.h, zb], [0, -1, 0], stone);
    floorB.quad([xa, 0, zb], [xb, 0, zb], [xb, 0, za], [xa, 0, za], [0, 1, 0], stone);
  }
}

const OAK = new THREE.Color("#71492c");
const LEG = new THREE.Color("#24211e");

/** a bench: an oak slab on two dark legs, long side along x (rot = 0) or z */
function bench(b: Builder, cx: number, cz: number, len: number, alongX: boolean) {
  const hl = len / 2, hd = 0.24;
  const [lx, lz] = alongX ? [hl, hd] : [hd, hl];
  b.box(cx - lx, 0.4, cz - lz, cx + lx, 0.46, cz + lz, OAK, "-y");
  for (const s of [-1, 1]) {
    const px = alongX ? cx + s * (hl - 0.22) : cx, pz = alongX ? cz : cz + s * (hl - 0.22);
    const [qx, qz] = alongX ? [0.03, hd - 0.03] : [hd - 0.03, 0.03];
    b.box(px - qx, 0, pz - qz, px + qx, 0.4, pz + qz, LEG, "-y");
  }
}

/** benches as obstacles for walking: [x0, z0, x1, z1] */
export const benchBoxes: number[][] = [];

function addGalleryBench(b: Builder, room: Room, plan: Plan) {
  // facing the outer wall, between it and the room's middle: off the door-to-door lines
  const solids = room.walls.filter((w) => w.doors.length === 0);
  const solid = solids[0] ?? room.walls[0];
  const cx = (room.x0 + room.x1) / 2, cz = (room.z0 + room.z1) / 2;
  let x = cx - solid.nx * 1.75, z = cz - solid.nz * 1.75;
  // corner rooms have two: sit in the quadrant between them
  if (solids.length === 2) { x = cx - (solids[0].nx + solids[1].nx) * 1.9; z = cz - (solids[0].nz + solids[1].nz) * 1.9; }
  const alongX = Math.abs(solid.nz) > 0.5;
  bench(b, x, z, 2.0, alongX);
  benchBoxes.push(alongX ? [x - 1.05, z - 0.3, x + 1.05, z + 0.3] : [x - 0.3, z - 1.05, x + 0.3, z + 1.05]);
  void plan;
}

function addAtriumBenches(b: Builder, room: Room) {
  const c = (room.x0 + room.x1) / 2, r = 4.6;
  for (const [dx, dz] of [[0, -1], [1, 0], [0, 1], [-1, 0]]) {
    const x = c + dx * r, z = c + dz * r;
    const alongX = dz !== 0;
    bench(b, x, z, 3.0, alongX);
    benchBoxes.push(alongX ? [x - 1.55, z - 0.3, x + 1.55, z + 0.3] : [x - 0.3, z - 1.55, x + 0.3, z + 1.55]);
  }
}

export { vec4, clamp, exp, step, uniform, dot, min };
