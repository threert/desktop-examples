// The building: a 4×4 grid of 10 m cells. The middle 2×2 is the atrium under the skylight; the twelve
// cells around it are the galleries, a ring you walk in time order (clockwise from the north-west
// corner). Every pair of ring neighbours shares a doorway; the eight ring rooms that touch the atrium
// open onto it. Walls stand on the grid lines (centred, T thick), so a room's interior is its cells
// shrunk by T/2. Everything here is plain numbers: geometry, lighting and walking all read it.

export const S = 12;            // cell, m
export const N = 4;             // cells each way
export const T = 0.36;          // wall thickness
export const H_GAL = 5.6;       // gallery ceiling
export const H_ATR = 11.5;      // atrium ceiling (the skylight's opening)
export const SKY_DEPTH = 1.6;   // the skylight's glass sits this far above the ceiling
export const SKY_HALF = 7.2;    // half the skylight opening
export const SKY_BEAMS = 9;     // its steel: beams each way (spacing 2·SKY_HALF / SKY_BEAMS)
export const BEAM_D = [0.6, 0.42]; // depth of the main (along z) and cross (along x) beams
export const BEAM_W = 0.12;
export const LAY_HALF = 3.8;    // half a gallery laylight
export const DOOR_W = 2.6;
export const DOOR_H = 3.6;
export const ATRIUM_DOOR_H = 4.2;
export const EYE = 1.62;

export type Side = "n" | "e" | "s" | "w";
export const SIDES: Side[] = ["n", "e", "s", "w"];
/** inward normal of a room's wall on each side */
export const INWARD: Record<Side, [number, number]> = { n: [0, 1], e: [-1, 0], s: [0, -1], w: [1, 0] };

export interface Door {
  id: number;
  /** the two rooms it joins */
  a: number; b: number;
  /** centre on the wall line */
  x: number; z: number;
  /** "x": the wall runs along x (a north/south wall), "z": along z */
  along: "x" | "z";
  w: number; h: number;
}

export interface WallSpan {
  /** the solid stretch of a wall face, as distances along the face from its left end (looking at it) */
  t0: number; t1: number;
}

export interface Wall {
  room: number;
  side: Side;
  /** the face's left end (seen from inside the room, facing the wall) and its direction to the right */
  x0: number; z0: number; dx: number; dz: number;
  len: number;
  /** inward normal */
  nx: number; nz: number;
  height: number;
  doors: { t: number; w: number; h: number; door: number }[];
  spans: WallSpan[];
}

export interface Room {
  id: number;
  kind: "atrium" | "gallery";
  /** position in the ring (galleries), -1 for the atrium */
  ring: number;
  cx: number; cz: number;
  /** interior bounds */
  x0: number; z0: number; x1: number; z1: number;
  height: number;
  walls: Wall[];
  doors: number[];
  neighbours: number[];
}

/** the ring, clockwise from the north-west corner */
export const RING: [number, number][] = [
  [0, 0], [1, 0], [2, 0], [3, 0], [3, 1], [3, 2], [3, 3], [2, 3], [1, 3], [0, 3], [0, 2], [0, 1],
];

export const isAtriumCell = (cx: number, cz: number) => cx >= 1 && cx <= 2 && cz >= 1 && cz <= 2;

export interface Plan {
  rooms: Room[];
  doors: Door[];
  atrium: Room;
  /** room id of each cell, [cz][cx] */
  cellRoom: number[][];
  /** collision segments (wall faces minus doorways), each [x0, z0, x1, z1] */
  segments: number[][];
}

export function buildPlan(): Plan {
  const rooms: Room[] = [];
  const cellRoom: number[][] = Array.from({ length: N }, () => new Array(N).fill(-1));
  const h = T / 2;
  const atrium: Room = { id: 0, kind: "atrium", ring: -1, cx: 1, cz: 1, x0: S + h, z0: S + h, x1: 3 * S - h, z1: 3 * S - h, height: H_ATR, walls: [], doors: [], neighbours: [] };
  rooms.push(atrium);
  for (let cz = 1; cz <= 2; cz++) for (let cx = 1; cx <= 2; cx++) cellRoom[cz][cx] = 0;
  RING.forEach(([cx, cz], k) => {
    const r: Room = { id: rooms.length, kind: "gallery", ring: k, cx, cz, x0: cx * S + h, z0: cz * S + h, x1: (cx + 1) * S - h, z1: (cz + 1) * S - h, height: H_GAL, walls: [], doors: [], neighbours: [] };
    cellRoom[cz][cx] = r.id;
    rooms.push(r);
  });

  // doorways: ring neighbours, and ring rooms that touch the atrium
  const doors: Door[] = [];
  const addDoor = (a: number, b: number, x: number, z: number, along: "x" | "z", height: number) => {
    const d: Door = { id: doors.length, a, b, x, z, along, w: DOOR_W, h: height };
    doors.push(d);
    rooms[a].doors.push(d.id); rooms[b].doors.push(d.id);
    rooms[a].neighbours.push(b); rooms[b].neighbours.push(a);
  };
  for (let k = 0; k < RING.length; k++) {
    const [ax, az] = RING[k], [bx, bz] = RING[(k + 1) % RING.length];
    const a = cellRoom[az][ax], b = cellRoom[bz][bx];
    if (ax !== bx) addDoor(a, b, Math.max(ax, bx) * S, (az + 0.5) * S, "z", DOOR_H);
    else addDoor(a, b, (ax + 0.5) * S, Math.max(az, bz) * S, "x", DOOR_H);
  }
  for (const [cx, cz] of RING) {
    const r = cellRoom[cz][cx];
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = cx + dx, nz = cz + dz;
      if (nx < 0 || nz < 0 || nx >= N || nz >= N || !isAtriumCell(nx, nz)) continue;
      if (dx !== 0) addDoor(0, r, Math.max(cx, nx) * S, (cz + 0.5) * S, "z", ATRIUM_DOOR_H);
      else addDoor(0, r, (cx + 0.5) * S, Math.max(cz, nz) * S, "x", ATRIUM_DOOR_H);
    }
  }

  // wall faces, each with its doorways and the solid spans between them
  for (const r of rooms) {
    for (const side of SIDES) {
      const [nx, nz] = INWARD[side];
      // left end seen from inside, facing the wall
      let x0 = 0, z0 = 0, dx = 0, dz = 0, len = 0;
      // (facing -z your right is +x; facing +x it is +z)
      if (side === "n") { x0 = r.x0; z0 = r.z0; dx = 1; dz = 0; len = r.x1 - r.x0; }
      if (side === "s") { x0 = r.x1; z0 = r.z1; dx = -1; dz = 0; len = r.x1 - r.x0; }
      if (side === "e") { x0 = r.x1; z0 = r.z0; dx = 0; dz = 1; len = r.z1 - r.z0; }
      if (side === "w") { x0 = r.x0; z0 = r.z1; dx = 0; dz = -1; len = r.z1 - r.z0; }
      const w: Wall = { room: r.id, side, x0, z0, dx, dz, len, nx, nz, height: r.height, doors: [], spans: [] };
      for (const id of r.doors) {
        const d = doors[id];
        // a door on this face: on the face's line, within its length
        const onLine = side === "n" ? Math.abs(d.z - (r.z0 - h)) < 0.01 && d.along === "x"
          : side === "s" ? Math.abs(d.z - (r.z1 + h)) < 0.01 && d.along === "x"
          : side === "e" ? Math.abs(d.x - (r.x1 + h)) < 0.01 && d.along === "z"
          : Math.abs(d.x - (r.x0 - h)) < 0.01 && d.along === "z";
        if (!onLine) continue;
        const t = (d.x - x0) * dx + (d.z - z0) * dz;
        if (t > 0 && t < len) w.doors.push({ t, w: d.w, h: d.h, door: id });
      }
      w.doors.sort((a, b) => a.t - b.t);
      let t = 0;
      for (const d of w.doors) {
        if (d.t - d.w / 2 > t + 0.01) w.spans.push({ t0: t, t1: d.t - d.w / 2 });
        t = d.t + d.w / 2;
      }
      if (len > t + 0.01) w.spans.push({ t0: t, t1: len });
      r.walls.push(w);
    }
  }

  const segments: number[][] = [];
  for (const r of rooms) for (const w of r.walls) for (const s of w.spans) {
    segments.push([w.x0 + w.dx * s.t0, w.z0 + w.dz * s.t0, w.x0 + w.dx * s.t1, w.z0 + w.dz * s.t1]);
  }
  // the doorways' jambs (the wall's thickness), so corners can't be cut through
  for (const d of doors) {
    const hw = d.w / 2;
    if (d.along === "z") for (const s of [-1, 1]) segments.push([d.x - h, d.z + s * hw, d.x + h, d.z + s * hw]);
    else for (const s of [-1, 1]) segments.push([d.x + s * hw, d.z - h, d.x + s * hw, d.z + h]);
  }
  return { rooms, doors, atrium, cellRoom, segments };
}

/** the room a point stands in (by cell; -1 outside) */
export function roomAt(plan: Plan, x: number, z: number): number {
  const cx = Math.floor(x / S), cz = Math.floor(z / S);
  if (cx < 0 || cz < 0 || cx >= N || cz >= N) return -1;
  return plan.cellRoom[cz][cx];
}

/** a point on a wall face: t along it, y up, d out from it into the room */
export function wallPoint(w: Wall, t: number, d = 0): [number, number] {
  return [w.x0 + w.dx * t + w.nx * d, w.z0 + w.dz * t + w.nz * d];
}

/** yaw (radians; 0 looks towards -z, the camera looks along (-sin, -cos)) of someone facing the wall */
export function wallFacingYaw(w: Wall): number {
  return Math.atan2(w.nx, w.nz);
}
