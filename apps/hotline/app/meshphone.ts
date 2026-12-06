// Phones from generated meshes (Meshy 7.5, textured; prepared by tools/mesh-prep.mjs). The mesh
// is one piece; at load it is cut along a few planes into parts with clean edges: the body
// (painted), its window (clear: the room lives behind it) and the receiver (lifts off). Each
// style says where those cuts go, where the room sits and where its dial or keys are.
import * as THREE from "three/webgpu";
import { abs, dot, float, length, max, min, mix, normalView, positionGeometry, positionViewDirection, pow, smoothstep, vec3, vec4 } from "three/tsl";
import { loadMesh, loadMeshTexture } from "./mesh.ts";
import type { RoomOptions } from "./room.ts";
import { type Shell, type ShellAction, pickAll } from "./shell.ts";

export type Part = "body" | "handset" | "cord" | "dial";

/**
 * The window the room is seen through: the part of the body's surface inside a rounded box,
 * cut per pixel (so its edge is clean whatever the triangles). A box that pokes out of the front
 * opens the front; one round a corner opens two faces (the original toy's clear corner).
 */
export interface WindowSpec {
  min: [number, number, number];
  max: [number, number, number];
  radius: number;
  /** a band of `rimColor` round the opening */
  rim: number;
  rimColor: number;
  tint: number;
}

export interface PhoneStyle {
  name: string;
  /** shell units per mesh unit (the prepared mesh is 30 long) */
  scale: number;
  /** planes [nx, ny, nz, d] (n·p = d, shell space) the mesh is cut along before sorting */
  cuts: [number, number, number, number][];
  /** which part a triangle belongs to (centroid and face normal, shell space) */
  part(c: THREE.Vector3, n: THREE.Vector3): Part;
  /** how much a cord vertex follows the receiver when it lifts (0 at the body, 1 at the receiver) */
  follow?(p: THREE.Vector3): number;
  window: WindowSpec;
  /** room space → shell space */
  interior: { position: THREE.Vector3; scale: number; yaw?: number };
  room: RoomOptions;
  viewDir: THREE.Vector3;
  /** the receiver's pose when lifted, relative to rest: offset and rotation; null: it can't
   *  come off cleanly (fused to the cradle) — picking it up starts the call, it stays put */
  lift: { offset: THREE.Vector3; rot: THREE.Euler } | null;
  /** paint finish */
  roughness: number;
  clearcoat: number;
  /** the dial (part of the mesh): its face centre, axis, the finger holes (radius, hole size,
   *  angles counter-clockwise from 3 o'clock for 1…9, 0; NaN = no such hole), the finger stop's
   *  angle and the finger wheel's radius — triangles within it turn when a digit is dialled,
   *  except the stop's (beyond `stopFrom` from the centre, ±`stopHalf`°) */
  dial?: { center: THREE.Vector3; normal: THREE.Vector3; up: THREE.Vector3; radius: number; holeR: number; holes: number[]; stop: number; plate: number; stopFrom: number; stopHalf: number };
  status?: { position: THREE.Vector3; normal: THREE.Vector3 };
}

// --------------------------------------------------------------------------- cutting

/** A triangle soup with per-vertex position, normal, uv (flat arrays, 3 vertices per triangle). */
interface Soup { p: number[]; n: number[]; uv: number[] }

function soupOf(g: THREE.BufferGeometry, s: number): Soup {
  const pos = g.getAttribute("position"), nrm = g.getAttribute("normal"), uv = g.getAttribute("uv");
  const idx = g.getIndex()!;
  const out: Soup = { p: [], n: [], uv: [] };
  for (let i = 0; i < idx.count; i++) {
    const k = idx.getX(i);
    out.p.push(pos.getX(k) * s, pos.getY(k) * s, pos.getZ(k) * s);
    out.n.push(nrm.getX(k), nrm.getY(k), nrm.getZ(k));
    out.uv.push(uv ? uv.getX(k) : 0, uv ? uv.getY(k) : 0);
  }
  return out;
}

/** Cut every triangle that straddles the plane into pieces that lie on one side each. */
function cutSoup(src: Soup, [nx, ny, nz, d]: [number, number, number, number]): Soup {
  const out: Soup = { p: [], n: [], uv: [] };
  const vert = (i: number) => ({ p: src.p.slice(i * 3, i * 3 + 3), n: src.n.slice(i * 3, i * 3 + 3), uv: src.uv.slice(i * 2, i * 2 + 2) });
  type V = ReturnType<typeof vert>;
  const lerp = (a: V, b: V, t: number): V => ({
    p: a.p.map((x, k) => x + (b.p[k] - x) * t),
    n: a.n.map((x, k) => x + (b.n[k] - x) * t),
    uv: a.uv.map((x, k) => x + (b.uv[k] - x) * t),
  });
  const emit = (...vs: V[]) => { for (const v of vs) { out.p.push(...v.p); out.n.push(...v.n); out.uv.push(...v.uv); } };
  const tris = src.p.length / 9;
  for (let t = 0; t < tris; t++) {
    const v = [vert(t * 3), vert(t * 3 + 1), vert(t * 3 + 2)];
    const s = v.map((x) => x.p[0] * nx + x.p[1] * ny + x.p[2] * nz - d);
    const pos = s.filter((x) => x > 1e-6).length, neg = s.filter((x) => x < -1e-6).length;
    if (pos === 0 || neg === 0) { emit(...v); continue; }
    // rotate so vertex 0 is alone on its side
    let r = 0;
    for (let k = 0; k < 3; k++) {
      const a = Math.sign(s[k]), b = Math.sign(s[(k + 1) % 3]), c = Math.sign(s[(k + 2) % 3]);
      if (a !== 0 && b !== a && c !== a) { r = k; break; }
    }
    const [a, b, c] = [v[r], v[(r + 1) % 3], v[(r + 2) % 3]];
    const [sa, sb, sc] = [s[r], s[(r + 1) % 3], s[(r + 2) % 3]];
    const ab = lerp(a, b, sa / (sa - sb)), ac = lerp(a, c, sa / (sa - sc));
    emit(a, ab, ac);
    emit(ab, b, c);
    emit(ab, c, ac);
  }
  return out;
}

/** Sort the soup's triangles into parts. */
function sortSoup(src: Soup, part: PhoneStyle["part"]): Record<Part, Soup> {
  const acc: Record<Part, Soup> = { body: { p: [], n: [], uv: [] }, handset: { p: [], n: [], uv: [] }, cord: { p: [], n: [], uv: [] }, dial: { p: [], n: [], uv: [] } };
  const c = new THREE.Vector3(), n = new THREE.Vector3(), e1 = new THREE.Vector3(), e2 = new THREE.Vector3();
  const tris = src.p.length / 9;
  for (let t = 0; t < tris; t++) {
    const P = src.p;
    const o = t * 9;
    c.set((P[o] + P[o + 3] + P[o + 6]) / 3, (P[o + 1] + P[o + 4] + P[o + 7]) / 3, (P[o + 2] + P[o + 5] + P[o + 8]) / 3);
    e1.set(P[o + 3] - P[o], P[o + 4] - P[o + 1], P[o + 5] - P[o + 2]);
    e2.set(P[o + 6] - P[o], P[o + 7] - P[o + 1], P[o + 8] - P[o + 2]);
    n.crossVectors(e1, e2).normalize();
    const dst = acc[part(c, n)];
    for (let k = 0; k < 9; k++) dst.p.push(P[o + k]);
    for (let k = 0; k < 9; k++) dst.n.push(src.n[o + k]);
    for (let k = 0; k < 6; k++) dst.uv.push(src.uv[t * 6 + k]);
  }
  return acc;
}

/**
 * Close a part where it was cut away from another: its open edges that lie on a cut plane are
 * chained into loops and each loop is filled flat (one colour: the texture at the loop's first
 * point), so a lifted receiver or the cradle under it shows no holes.
 */
function capSoup(s: Soup, planes: [number, number, number, number][]) {
  const EPS = 1e-3;
  const key = (i: number) => `${Math.round(s.p[i * 3] * 1e3)},${Math.round(s.p[i * 3 + 1] * 1e3)},${Math.round(s.p[i * 3 + 2] * 1e3)}`;
  const ids = new Map<string, number>();
  const vid: number[] = [];
  const first: number[] = []; // a soup vertex for each welded id
  for (let i = 0; i < s.p.length / 3; i++) {
    const k = key(i);
    let id = ids.get(k);
    if (id === undefined) { id = ids.size; ids.set(k, id); first.push(i); }
    vid.push(id);
  }
  // directed edges; an edge whose reverse is missing is open
  const edges = new Map<string, [number, number, number]>(); // "a,b" → [a, b, third vertex]
  const tris = vid.length / 3;
  for (let t = 0; t < tris; t++) for (let k = 0; k < 3; k++) {
    const a = vid[t * 3 + k], b = vid[t * 3 + (k + 1) % 3];
    if (a !== b) edges.set(`${a},${b}`, [a, b, t * 3 + (k + 2) % 3]);
  }
  const dist = (i: number, [nx, ny, nz, d]: [number, number, number, number]) => s.p[i * 3] * nx + s.p[i * 3 + 1] * ny + s.p[i * 3 + 2] * nz - d;
  for (const pl of planes) {
    const next = new Map<number, number>();
    let side = 0;
    for (const [k, [a, b, third]] of edges) {
      if (edges.has(`${b},${a}`)) continue;
      if (Math.abs(dist(first[a], pl)) > EPS || Math.abs(dist(first[b], pl)) > EPS) continue;
      void k;
      next.set(b, a); // walk the loop backwards: the cap's winding faces out of the part
      side += Math.sign(dist(third, pl));
    }
    if (!next.size) continue;
    const out = side > 0 ? -1 : 1; // the cap faces away from the part
    const n = new THREE.Vector3(pl[0], pl[1], pl[2]).multiplyScalar(out);
    const u = new THREE.Vector3(), v = new THREE.Vector3();
    u.set(Math.abs(n.x) < 0.9 ? 1 : 0, Math.abs(n.x) < 0.9 ? 0 : 1, 0).cross(n).normalize();
    v.crossVectors(n, u);
    const seen = new Set<number>();
    for (const start of next.keys()) {
      if (seen.has(start)) continue;
      const loop: number[] = [];
      let cur: number | undefined = start;
      while (cur !== undefined && !seen.has(cur)) { seen.add(cur); loop.push(cur); cur = next.get(cur); }
      if (loop.length < 3 || cur !== start) continue;
      const pts = loop.map((id) => { const i = first[id]; const p = new THREE.Vector3(s.p[i * 3], s.p[i * 3 + 1], s.p[i * 3 + 2]); return new THREE.Vector2(p.dot(u), p.dot(v)); });
      let faces: number[][];
      try { faces = THREE.ShapeUtils.triangulateShape(pts, []); } catch { continue; }
      const i0 = first[loop[0]];
      const cu = s.uv[i0 * 2], cv = s.uv[i0 * 2 + 1];
      const ccw = !THREE.ShapeUtils.isClockWise(pts);
      for (const f of faces) {
        const order = ccw ? [f[0], f[1], f[2]] : [f[0], f[2], f[1]];
        for (const j of order) {
          const i = first[loop[j]];
          s.p.push(s.p[i * 3], s.p[i * 3 + 1], s.p[i * 3 + 2]);
          s.n.push(n.x, n.y, n.z);
          s.uv.push(cu, cv);
        }
      }
    }
  }
}

function soupGeometry(s: Soup): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(s.p), 3));
  g.setAttribute("normal", new THREE.BufferAttribute(new Float32Array(s.n), 3));
  g.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(s.uv), 2));
  g.computeBoundingBox();
  return g;
}

/** The window's signed distance and masks as nodes (shell space = the body's own space). */
function windowNodes(w: WindowSpec) {
  const c = new THREE.Vector3().fromArray(w.min).add(new THREE.Vector3().fromArray(w.max)).multiplyScalar(0.5);
  const h = new THREE.Vector3().fromArray(w.max).sub(new THREE.Vector3().fromArray(w.min)).multiplyScalar(0.5).subScalar(w.radius);
  const q = abs(positionGeometry.sub(vec3(c.x, c.y, c.z))).sub(vec3(h.x, h.y, h.z));
  const sdf = length(max(q, 0)).add(min(max(q.x, max(q.y, q.z)), 0)).sub(w.radius);
  const aa = 0.05;
  const open = float(1).sub(smoothstep(-aa, aa, sdf));
  const rim = smoothstep(-aa, aa, sdf).mul(float(1).sub(smoothstep(w.rim - aa, w.rim + aa, sdf)));
  return { open, rim };
}

/** The same test on the CPU (picking looks through the window). */
function inWindow(w: WindowSpec, p: THREE.Vector3): boolean {
  let out = 0, inner = -Infinity;
  for (let k = 0; k < 3; k++) {
    const c = (w.min[k] + w.max[k]) / 2, h = (w.max[k] - w.min[k]) / 2 - w.radius;
    const q = Math.abs(p.getComponent(k) - c) - h;
    out += Math.max(q, 0) ** 2;
    inner = Math.max(inner, q);
  }
  return Math.sqrt(out) + Math.min(inner, 0) - w.radius < 0;
}

// --------------------------------------------------------------------------- the shell

export async function buildMeshPhone(style: PhoneStyle): Promise<Shell> {
  const group = new THREE.Group();
  const raw = loadMesh(`phone-${style.name}`);
  if (!raw) throw new Error(`phone mesh ${style.name} missing`);
  raw.computeBoundingBox();
  const lift0 = -raw.boundingBox!.min.y * style.scale; // the feet on y = 0
  raw.translate(0, -raw.boundingBox!.min.y, 0);
  let soup = soupOf(raw, style.scale);
  for (const plane of style.cuts) soup = cutSoup(soup, plane);
  const dialSpec = style.dial;
  const rel = new THREE.Vector3();
  const dialRight = dialSpec ? new THREE.Vector3().crossVectors(dialSpec.up, dialSpec.normal).normalize() : null;
  const soups = sortSoup(soup, (c, n) => {
    if (dialSpec && dialRight) {
      rel.copy(c).sub(dialSpec.center);
      const h = rel.dot(dialSpec.normal);
      rel.addScaledVector(dialSpec.normal, -h);
      const r = rel.length();
      const ang = ((Math.atan2(rel.dot(dialSpec.up), rel.dot(dialRight)) * 180) / Math.PI + 360) % 360;
      const onStop = r > dialSpec.stopFrom && Math.abs(((ang - dialSpec.stop + 540) % 360) - 180) < dialSpec.stopHalf;
      if (r < dialSpec.plate && h > -2.5 && h < 2 && !onStop) return "dial";
    }
    return style.part(c, n);
  });
  // close the cuts (not the body's: its cuts are hidden under the receiver and the dial)
  for (const k of ["handset", "cord", "dial"] as const) capSoup(soups[k], style.cuts);
  capSoup(soups.body, style.cuts.filter((pl) => pl[1] !== 0)); // the cradle's top under the receiver
  const parts = { body: soupGeometry(soups.body), handset: soupGeometry(soups.handset), cord: soupGeometry(soups.cord), dial: soupGeometry(soups.dial) };
  void lift0;

  const tex = await loadMeshTexture(`phone-${style.name}`);
  const win = windowNodes(style.window);
  const paint = new THREE.MeshPhysicalNodeMaterial({ roughness: style.roughness, metalness: 0, clearcoat: style.clearcoat, clearcoatRoughness: 0.08, side: THREE.DoubleSide });
  // (the texture goes in through `map` and the paint has no colorNode: a texture() or
  // materialColor node in colorNode breaks the draw on this runtime with three r187 — the rim is
  // drawn by the glass layer instead)
  paint.map = tex;
  paint.opacityNode = float(1).sub(win.open);
  paint.alphaTest = 0.5;
  paint.alphaToCoverage = true;
  const body = new THREE.Mesh(parts.body, paint);
  body.receiveShadow = true; // (no castShadow: the room inside would sit in the body's shadow)
  body.userData.pick = "body";
  body.userData.glassAt = (p: THREE.Vector3) => inWindow(style.window, p);
  group.add(body);
  // the glass: the same surface, only inside the window — thin acrylic, bright at grazing angles
  const glassMat = new THREE.MeshPhysicalNodeMaterial({ color: style.window.rimColor, roughness: 0.05, metalness: 0, transparent: true, depthWrite: false, clearcoat: 1, clearcoatRoughness: 0.05 });
  const facingView = abs(dot(normalView, positionViewDirection));
  // (one colour for glass and bezel: a colorNode on this material renders black on this runtime)
  glassMat.opacityNode = max(win.rim, win.open.mul(mix(float(0.05), float(0.42), pow(float(1).sub(facingView), float(3)))));
  glassMat.alphaTest = 0.004;
  const glass = new THREE.Mesh(parts.body, glassMat);
  glass.userData.pick = "body";
  glass.userData.glass = true;
  glass.renderOrder = 10;
  group.add(glass);

  // the receiver turns about its own centre
  const hb = parts.handset.boundingBox!;
  const hc = hb.isEmpty() ? new THREE.Vector3() : hb.getCenter(new THREE.Vector3());
  parts.handset.translate(-hc.x, -hc.y, -hc.z);
  const handsetMat = new THREE.MeshPhysicalNodeMaterial({ roughness: style.roughness, metalness: 0, clearcoat: style.clearcoat, clearcoatRoughness: 0.08, side: THREE.DoubleSide });
  if (tex) handsetMat.map = tex;
  const handset = new THREE.Mesh(parts.handset, handsetMat);
  handset.castShadow = true;
  handset.position.copy(hc);
  pickAll(handset, "handset", true);
  if (!hb.isEmpty()) group.add(handset);
  const rest = hc.clone();

  // the cord: its vertices follow the receiver by their weight (on the CPU, only while it moves)
  const cordMat = handsetMat;
  const cord = new THREE.Mesh(parts.cord, cordMat);
  cord.castShadow = true;
  pickAll(cord, "handset", true);
  if (parts.cord.getAttribute("position").count) group.add(cord);
  const cordPos = parts.cord.getAttribute("position") as THREE.BufferAttribute;
  const cordRest = Float32Array.from(cordPos.array as Float32Array);
  const cordW = new Float32Array(cordPos.count);
  { const v = new THREE.Vector3(); for (let i = 0; i < cordPos.count; i++) cordW[i] = style.follow?.(v.fromArray(cordRest, i * 3)) ?? 0; }
  const q = new THREE.Quaternion(), v = new THREE.Vector3();
  let cordMoved = false;
  const moved = () => {
    const still = handset.position.distanceToSquared(rest) < 1e-8 && handset.rotation.x === 0 && handset.rotation.y === 0 && handset.rotation.z === 0;
    if (still && !cordMoved) return;
    q.setFromEuler(handset.rotation);
    const a = cordPos.array as Float32Array;
    for (let i = 0; i < cordPos.count; i++) {
      const w = cordW[i];
      if (w === 0) continue;
      v.fromArray(cordRest, i * 3).sub(rest).applyQuaternion(q).add(handset.position);
      a[i * 3] = cordRest[i * 3] + (v.x - cordRest[i * 3]) * w;
      a[i * 3 + 1] = cordRest[i * 3 + 1] + (v.y - cordRest[i * 3 + 1]) * w;
      a[i * 3 + 2] = cordRest[i * 3 + 2] + (v.z - cordRest[i * 3 + 2]) * w;
    }
    cordPos.needsUpdate = true;
    cordMoved = !still;
  };

  // status light
  const ledMat = new THREE.MeshStandardMaterial({ color: 0x2fd36b, emissive: 0x1fc85a, emissiveIntensity: 1.2, roughness: 0.15 });
  if (style.status) {
    const led = new THREE.Mesh(new THREE.SphereGeometry(0.5, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2), ledMat);
    led.position.copy(style.status.position);
    led.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), style.status.normal);
    led.userData.pick = "led";
    group.add(led);
  }

  // the dial: its plate turns about its axis (the pivot sits on the axis)
  const wheel = new THREE.Group();
  if (dialSpec) {
    const d = dialSpec;
    wheel.position.copy(d.center);
    wheel.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), d.normal);
    // the geometry into the wheel's frame
    const inv = new THREE.Matrix4().compose(d.center, wheel.quaternion, new THREE.Vector3(1, 1, 1)).invert();
    parts.dial.applyMatrix4(inv);
    const plate = new THREE.Mesh(parts.dial, handsetMat);
    plate.receiveShadow = true;
    pickAll(plate, "dial");
    wheel.add(plate);
    group.add(wheel);
    const right = new THREE.Vector3().crossVectors(d.up, d.normal).normalize();
    d.holes.forEach((deg, i) => {
      if (Number.isNaN(deg)) return;
      const a = (deg * Math.PI) / 180;
      const hit = new THREE.Mesh(new THREE.CircleGeometry(d.holeR, 12), new THREE.MeshBasicMaterial({ visible: false }));
      hit.position.copy(d.center).addScaledVector(right, Math.cos(a) * d.radius).addScaledVector(d.up, Math.sin(a) * d.radius).addScaledVector(d.normal, 0.9);
      hit.quaternion.copy(wheel.quaternion);
      hit.userData.pick = `dial:${i === 9 ? 0 : i + 1}`;
      group.add(hit);
    });
  }
  // the dial's motion: out to the stop, then back with the governor's faint ticks
  let dialT = -1, dialTo = 0;

  return {
    group,
    interior: { position: style.interior.position.clone(), scale: style.interior.scale, yaw: style.interior.yaw ?? 0 },
    room: style.room,
    viewDir: style.viewDir.clone().normalize(),
    ledMat: style.status ? ledMat : null,
    dynamic: [handset, wheel],
    hasHandset: !hb.isEmpty(),
    hints: {
      dial: ["拨号盘 · 拨一个数字：快捷指令", "Dial · each digit is a speed-dial prompt"],
    },
    poseHandset(lift, t) {
      if (!style.lift) return;
      const o = style.lift.offset, r = style.lift.rot;
      handset.position.set(rest.x + o.x * lift, rest.y + o.y * lift + Math.sin(t * 2.1) * 0.25 * lift, rest.z + o.z * lift);
      handset.rotation.set(r.x * lift, r.y * lift, r.z * lift + Math.sin(t * 1.7) * 0.03 * lift);
      moved();
    },
    ring(k) {
      if (!style.lift) return;
      const s = Math.sin(k * Math.PI * 18) * (1 - k) * 0.6;
      handset.position.set(rest.x, rest.y + Math.abs(s) * 0.9, rest.z);
      handset.rotation.set(0, 0, s * 0.06);
      moved();
    },
    update(_t, dt) {
      if (dialT < 0) return false;
      dialT += dt;
      const out = 0.32 + Math.abs(dialTo) * 0.12, hold = 0.08, back = 0.5 + Math.abs(dialTo) * 0.2;
      let a: number;
      if (dialT < out) a = dialTo * Math.sin((dialT / out) * Math.PI / 2);
      else if (dialT < out + hold) a = dialTo;
      else if (dialT < out + hold + back) {
        const k = (dialT - out - hold) / back;
        a = dialTo * (1 - k) + Math.sin(k * Math.PI * 9) * 0.012 * (1 - k);
      } else { a = 0; dialT = -1; }
      wheel.rotation.z = 0; wheel.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dialSpec!.normal);
      wheel.rotateZ(a);
      return true;
    },
    press(pick): ShellAction | null {
      if (pick.startsWith("dial:") && dialSpec) {
        const d = Number(pick.slice(5));
        const deg = dialSpec.holes[d === 0 ? 9 : d - 1];
        dialTo = -(((deg - dialSpec.stop) % 360 + 360) % 360) * Math.PI / 180; // clockwise to the stop
        dialT = 0;
        return { kind: "dial", digit: d };
      }
      return null;
    },
  };
}
