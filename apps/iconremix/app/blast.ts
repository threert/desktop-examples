// Blast: every app on the Mac, poured into one heap, then blown up.
//
// The screen becomes a glass box: its bottom edge is the ground, its sides and top are the edges of
// the view (walls along the camera's frustum, so an icon that touches one touches the screen's
// edge). The apps rise out of the desktop in a Launchpad grid, then hop out of it one after another,
// outer columns first, and land in a heap in the middle; Rapier stacks them. A beat of stillness,
// a glow from inside the heap, a shiver, and the heap's core goes off: flash, shock rings, sparks, a
// kick of the camera, a moment of slow motion, and every icon flies — off the walls, the ceiling,
// each other — and rains down across the floor. After a rest they are gathered into the heap again,
// and it goes off again.
//
// Click (or space) sets it off at the pointer, any time; moving the pointer through the heap pokes
// it. Everything is stepped at a fixed 1/120 s and drawn interpolated, all randomness comes from
// the seed (`--seed`), so a run replays exactly. The icons are one instanced mesh (one draw), the
// sparks another.
import * as THREE from "three/webgpu";
import {
  exp, float, instancedBufferAttribute, instancedDynamicBufferAttribute, mix, select, texture, uniform, uv, vec2, vec3,
} from "three/tsl";
import type RAPIER from "@dimforge/rapier3d-compat";
import type { OSApp } from "../../../vendor/ThreeRT/runtime/js/os.ts";
import { cellOf, sfx } from "./assets.ts";
import type { Input } from "./host.ts";
import { ICON_INNER, makeShape, type TileShape } from "./tiles.ts";
import { ease, rng, type Mode, type Pose, type Stage } from "./stage.ts";

const STEP = 1 / 120;
const FOV = 30, CAM_Z = 34;
/** the box's depth: the back wall and the front glass */
const Z0 = -3.2, Z1 = 2.0;
const ZMID = (Z0 + Z1) / 2;
const GRAVITY = 24;
/** linear damping in flight after a blast (the rain's "air"), and otherwise */
const AIR = 0.75, STILL_AIR = 0.04;
/** an icon's depth (of its size): thick enough to heap, not to tumble like dice */
const DEPTH = 0.34;
/** sim seconds the tosses of a pour are spread over */
const POUR = 2.9;
/** seconds of stillness before the heap goes off by itself (longer while the pointer is about) */
const STILL = 1.0, STILL_POINTER = 8;
/** seconds the scattered icons rest before they are gathered into a heap again */
const REST = 4.5;
/** the warm palette of the blast (ThreeRT's tungsten and ember) */
const CREAM = new THREE.Color("#ffebc4"), GOLD = new THREE.Color("#ffb454"), EMBER = new THREE.Color("#ff6a13");

type Phase = "rise" | "pour" | "settle" | "still" | "fly" | "rest" | "gather";

interface Tile {
  app: OSApp;
  body: RAPIER.RigidBody | null;
  /** pose after the last physics step, and before it (drawn interpolated between the two) */
  p: THREE.Vector3; q: THREE.Quaternion;
  pp: THREE.Vector3; pq: THREE.Quaternion;
  /** drawn size (the grid grows in), 1 = full */
  scale: number;
  /** the physics step at which it is tossed into the heap (-1: not scheduled) */
  tossAt: number;
  /** where a flight from the previous mode started (null: none) */
  from: Pose | null;
  /** how hot it glows (the heap's core, the blast); cools down */
  heat: number;
  /** consecutive checks it was found (nearly) still */
  slow: number;
}

/** TSL nodes, loosely typed (three's node typings do not follow swizzles and uniform math well) */
type N = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const U = (v: number): N => uniform(v);

/** Seeded normal-ish numbers (the sum of three uniforms). */
const gauss = (r: () => number) => (r() + r() + r() - 1.5) * 1.15;

export class Blast implements Mode {
  readonly name = "blast" as const;
  private group = new THREE.Group();
  private tiles: Tile[] = [];
  private world: RAPIER.World | null = null;
  private walls: RAPIER.Collider[] = [];
  private shape: TileShape;
  private size = 1;
  private mesh: THREE.InstancedMesh | null = null;
  private heatAttr: THREE.InstancedBufferAttribute | null = null;
  private fx: Fx;
  /** the run's seed; every cycle (pour or gather → blast) draws from seed + cycle */
  seed = 1;
  private cycle = 0;
  private rand = rng(1);
  phase: Phase = "rise";
  /** physics steps taken, sim seconds simulated (slow motion makes these differ) */
  steps = 0;
  private acc = 0;
  private alpha = 1;
  private time = 0;
  private phaseStep = 0;
  private lastTossStep = 0;
  private calm = 0;
  /** the step of the last blast, where it was, how hard; and when (performance.now()) */
  private blastStep = -1e9;
  blasts = 0;
  blastAt = -1;
  private core = new THREE.Vector3();
  /** a blast the pointer asked for: applied at the next physics step */
  private queued: { at: THREE.Vector3; power: number } | null = null;
  /** the box, from the camera */
  private floorY = -8;
  private tanV = 0; private tanH = 0;
  private heapH = 4;
  private camPush = 0;
  private cursor = new THREE.Vector3(1e9, 0, 0);
  private cursorVel = new THREE.Vector3();
  private tmpM = new THREE.Matrix4();
  private tmpV = new THREE.Vector3();
  private tmpQ = new THREE.Quaternion();
  private tmpS = new THREE.Vector3();
  /** set off by itself after the beat of stillness (a screensaver); tests may turn it off */
  auto = true;
  /** physics cost: steps taken and ms spent in them (Rapier's step and reading the poses back) */
  readonly prof = { steps: 0, ms: 0 };
  /** tests: this many icons (the apps repeated) instead of one per app (0 = one per app) */
  count = 0;

  constructor(private s: Stage) {
    this.fx = new Fx(s);
    this.shape = makeShape(1, DEPTH);
  }

  // ------------------------------------------------------------------------------ set up

  enter(from: Map<string, Pose>) {
    const s = this.s, R = s.R;
    s.scene.add(this.group);
    this.group.add(this.fx.group);
    this.time = 0;
    this.steps = 0;
    this.acc = 0;
    this.cycle = 0;
    this.rand = rng(this.seed * 7919 + 1);
    this.blastStep = -1e9;
    this.blasts = 0;
    this.queued = null;
    this.fx.reset();
    const all = s.assets.apps;
    const apps = this.count > 0 && all.length ? Array.from({ length: this.count }, (_, i) => all[i % all.length]) : all;
    const n = apps.length;
    // bigger icons when there are few, smaller when there are many: the heap stays about this big
    this.size = THREE.MathUtils.clamp(1.5 * Math.sqrt(126 / Math.max(1, n)), 0.8, 1.7);
    this.shape = makeShape(this.size, this.size * DEPTH);
    this.heapH = Math.sqrt(n) * 0.42 * this.size;
    this.layoutCamera(0, 0);

    // ---- the icons: one instanced mesh, each instance's atlas cell in an attribute
    const atlas = s.assets.atlas;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", this.shape.position);
    geo.setAttribute("normal", this.shape.normal);
    const st = new Float32Array(this.shape.st.length);
    for (let i = 0; i < st.length; i++) st[i] = this.shape.st[i] - 0.5;
    geo.setAttribute("uv", new THREE.BufferAttribute(st, 2));
    if (this.shape.index) geo.setIndex(this.shape.index);
    const cells = new Float32Array(n * 3);
    let su = 1, sv = 1;
    apps.forEach((app, i) => {
      if (!atlas) return;
      const [u0, v0, u1, v1] = atlas.uv(cellOf(app));
      cells[i * 3] = (u0 + u1) / 2;
      cells[i * 3 + 1] = 1 - (v0 + v1) / 2; // the atlas uploads with flipY
      cells[i * 3 + 2] = s.assets.running.has(app.id) ? 1 : 0;
      su = (u1 - u0) * ICON_INNER; sv = (v1 - v0) * ICON_INNER;
    });
    const cell: N = instancedBufferAttribute(new THREE.InstancedBufferAttribute(cells, 3));
    this.heatAttr = new THREE.InstancedBufferAttribute(new Float32Array(n), 1);
    this.heatAttr.setUsage(THREE.DynamicDrawUsage);
    const heat: N = instancedDynamicBufferAttribute(this.heatAttr);
    const mat = new THREE.MeshPhysicalNodeMaterial({ roughness: 0.42, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.08 });
    if (atlas && s.assets.tex) {
      const auv = cell.xy.add(uv().mul(vec2(su, sv)));
      const icon = texture(s.assets.tex, auv);
      mat.colorNode = icon;
      // running apps glow from within (as in Drift); hot icons glow ember, white at the hottest
      const h = heat.mul(heat);
      const hot = mix(vec3(EMBER.r, EMBER.g, EMBER.b), vec3(GOLD.r, GOLD.g, GOLD.b), h).mul(h.mul(2.2));
      mat.emissiveNode = icon.rgb.mul(cell.z.mul(0.32)).add(hot);
    } else {
      mat.color = new THREE.Color(0xdddddd);
    }
    this.mesh = new THREE.InstancedMesh(geo, mat, n);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.group.add(this.mesh);

    // ---- where each one starts: the Launchpad grid (fresh), or where the last mode left it
    const grid = this.grid(n);
    this.tiles = apps.map((app, i) => {
      const prev = i < all.length ? from.get(app.id) ?? null : null;
      const slot = grid[i];
      const t: Tile = {
        app, body: null, p: slot.clone(), q: new THREE.Quaternion(), pp: slot.clone(), pq: new THREE.Quaternion(),
        scale: from.size ? 1 : 0.001, tossAt: -1, from: prev, heat: 0, slow: 0,
      };
      if (prev) { t.p.copy(prev.pos); t.q.copy(prev.quat); t.pp.copy(prev.pos); t.pq.copy(prev.quat); }
      return t;
    });
    this.slots = grid;
    this.intro = from.size ? -1 : 0;
    this.flightT = from.size ? 0 : -1;

    // ---- the world: gravity, the glass box
    this.world = new R.World({ x: 0, y: -GRAVITY, z: 0 });
    this.g = GRAVITY;
    this.world.timestep = STEP;
    this.buildWalls();
    this.setPhase("rise");
    this.writeInstances();
  }

  /** Launchpad grid slots, at the back of the box, filling the view */
  private slots: THREE.Vector3[] = [];
  /** the opening (fresh start): seconds since it began, -1 when done */
  private intro = -1;
  /** coming from another mode: seconds of the flight into the grid, -1 when none */
  private flightT = -1;

  private grid(n: number): THREE.Vector3[] {
    const z = Z0 + 0.45;
    const halfH = (CAM_Z - z) * this.tanV, halfW = (CAM_Z - z) * this.tanH;
    const aspect = halfW / halfH;
    const cols = Math.max(1, Math.ceil(Math.sqrt(n * aspect)));
    const rows = Math.ceil(n / cols);
    const gap = Math.min((halfW * 2 - 1.5) / cols, (halfH * 2 - 2.4) / rows);
    const out: THREE.Vector3[] = [];
    for (let i = 0; i < n; i++) {
      const c = i % cols, r = Math.floor(i / cols);
      // the last row centred
      const inRow = r === rows - 1 ? n - r * cols : cols;
      out.push(new THREE.Vector3((c - (inRow - 1) / 2) * gap, ((rows - 1) / 2 - r) * gap + 0.3, z));
    }
    return out;
  }

  /** The box: a floor at the screen's bottom edge (where the front glass meets it), walls and a
   *  ceiling along the view's frustum, the back wall and the front glass. */
  private buildWalls() {
    const R = this.s.R, world = this.world!;
    for (const w of this.walls) world.removeCollider(w, false);
    this.walls = [];
    const T = 2; // half thickness
    const big = 60;
    const add = (n: THREE.Vector3, pointOnPlane: THREE.Vector3, rest: number, fric: number) => {
      n.normalize();
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(1, 0, 0), n);
      const c = pointOnPlane.clone().addScaledVector(n, T);
      this.walls.push(world.createCollider(
        R.ColliderDesc.cuboid(T, big, big).setTranslation(c.x, c.y, c.z).setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }).setRestitution(rest).setFriction(fric),
      ));
    };
    const tv = this.tanV, th = this.tanH;
    // outward normals; each plane passes through the frustum edge at z = 0
    add(new THREE.Vector3(1, 0, th), new THREE.Vector3(CAM_Z * th, 0, 0), 0.62, 0.25);
    add(new THREE.Vector3(-1, 0, th), new THREE.Vector3(-CAM_Z * th, 0, 0), 0.62, 0.25);
    add(new THREE.Vector3(0, 1, tv), new THREE.Vector3(0, CAM_Z * tv, 0), 0.5, 0.25);
    add(new THREE.Vector3(0, -1, 0), new THREE.Vector3(0, this.floorY, 0), 0.1, 1.1);
    add(new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, 0, Z0), 0.4, 0.3);
    add(new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0, Z1), 0.4, 0.3);
  }

  private layoutCamera(shake: number, t: number) {
    const s = this.s, cam = s.camera;
    cam.fov = FOV;
    cam.aspect = s.W / s.H;
    this.tanV = Math.tan(THREE.MathUtils.degToRad(FOV / 2));
    this.tanH = this.tanV * cam.aspect;
    this.floorY = -(CAM_Z - Z1) * this.tanV;
    // a slow push towards the heap while it waits; the blast kicks it back
    const push = this.camPush;
    const hy = this.floorY + this.heapH * 0.45;
    cam.position.set(0, hy * 0.09 * push, CAM_Z - 3.2 * push);
    cam.lookAt(0, hy * 0.14 * push, 0);
    if (shake > 0) {
      const f = t * 60;
      cam.position.x += shake * (Math.sin(f * 1.3) * 0.6 + Math.sin(f * 2.9 + 1.7) * 0.4);
      cam.position.y += shake * (Math.sin(f * 1.7 + 0.4) * 0.6 + Math.sin(f * 3.3 + 0.2) * 0.4);
      cam.rotateZ(shake * 0.012 * Math.sin(f * 2.1));
    }
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
    // the desktop dims as the apps rise out of it (the opening), as in Drift
    const k = this.intro < 0 ? 1 : THREE.MathUtils.clamp((this.intro - 0.3) / 1.2, 0, 1);
    s.fitBackdrop(70, (1 - 0.62 * k) + this.fx.backdropFlash);
    s.showScreen(this.intro < 0 ? 0 : 1 - THREE.MathUtils.clamp((this.intro - 0.2) / 1.1, 0, 1));
  }

  exit(): Map<string, Pose> {
    const out = new Map<string, Pose>();
    for (const t of this.tiles) if (!out.has(t.app.id)) out.set(t.app.id, { pos: t.p.clone(), quat: t.q.clone() });
    this.s.scene.remove(this.group);
    this.group.clear();
    this.mesh?.geometry.dispose();
    (this.mesh?.material as THREE.Material | undefined)?.dispose();
    this.mesh?.dispose();
    this.mesh = null;
    this.world?.free();
    this.world = null;
    this.walls = [];
    this.tiles = [];
    this.s.renderer.toneMappingExposure = 1;
    return out;
  }

  status() { return ""; }

  /** frames: smooth while anything moves, slow when all of it rests */
  get fps() {
    if (this.phase === "rest" && this.calm > 0.5 && !this.fx.busy) return 30;
    return 120;
  }

  private setPhase(p: Phase) {
    if (p !== this.phase) console.log(`[iconremix] blast phase ${p} at step ${this.steps}`);
    this.phase = p;
    this.phaseStep = this.steps;
    this.calm = 0;
    // the heap has settled: let it sleep (it is still until something wakes it: the shiver, the
    // pointer, the blast); stragglers still sliding stay awake
    if (p === "still") { for (const t of this.tiles) t.slow = 1; this.sleepSlow(0.9); }
    // the air settles after a blast
    if (p === "rest" || p === "gather" || p === "pour") for (const t of this.tiles) { t.body?.setLinearDamping(STILL_AIR); t.body?.setAngularDamping(0.5); }
  }

  /** Put every body that was slower than `v` at this check and the last one to sleep (a settled
   *  pile would otherwise creep awake for seconds, and cost a full step each frame; two checks,
   *  so nothing is caught at the top of a bounce). */
  private sleepSlow(v: number) {
    for (const t of this.tiles) {
      const b = t.body;
      if (!b || b.isSleeping()) { t.slow = 0; continue; }
      const l = b.linvel(), w = b.angvel();
      t.slow = Math.hypot(l.x, l.y, l.z) < v && Math.hypot(w.x, w.y, w.z) < v * 2 ? t.slow + 1 : 0;
      if (t.slow >= 2) { b.sleep(); t.slow = 0; }
    }
  }

  // ------------------------------------------------------------------------------ the cycle

  /** Toss every icon into the heap over the next POUR seconds: from the grid (outer columns first)
   *  or from where they lie (gather). */
  private schedulePour(gather: boolean) {
    this.cycle++;
    this.rand = rng(this.seed * 7919 + this.cycle * 104729);
    const r = this.rand;
    const n = this.tiles.length;
    const xs = this.tiles.map((t) => t.p.x);
    const span = Math.max(1, ...xs.map(Math.abs));
    const ys = this.tiles.map((t) => t.p.y);
    const y0 = Math.min(...ys), y1 = Math.max(...ys);
    const keys = this.tiles.map((t, i) => {
      const outer = 1 - Math.abs(t.p.x) / span;
      const row = gather ? 0 : (y1 - t.p.y) / Math.max(1e-3, y1 - y0);
      return { i, k: outer * 0.8 + row * 0.16 + r() * 0.06 };
    });
    keys.sort((a, b) => a.k - b.k);
    const dur = gather ? POUR * 0.85 : POUR;
    keys.forEach(({ i }, rank) => {
      // a pour that starts with a trickle and swells: rank → time along an ease-in curve
      const u = rank / Math.max(1, n - 1);
      this.tiles[i].tossAt = this.steps + 1 + Math.round(((u * 0.55 + u * u * 0.45) * dur) / STEP);
    });
    this.tossed = 0;
    this.setPhase(gather ? "gather" : "pour");
    this.lastTossStep = Math.max(...this.tiles.map((t) => t.tossAt));
  }
  private tossed = 0;

  /** Send tile `t` on an arc that lands on top of the heap as it is so far. */
  private toss(t: Tile) {
    const R = this.s.R, world = this.world!, r = this.rand;
    const n = this.tiles.length;
    const frac = Math.sqrt((this.tossed + 1) / n);
    this.tossed++;
    const target = new THREE.Vector3(
      gauss(r) * (0.35 + 0.9 * frac) * this.size,
      this.floorY + this.size * 0.5 + this.heapH * frac * 0.95,
      ZMID + gauss(r) * 0.55,
    );
    target.z = THREE.MathUtils.clamp(target.z, Z0 + 0.6, Z1 - 0.6);
    const d = target.clone().sub(t.p);
    const T = 0.62 + 0.022 * Math.hypot(d.x, d.y) + r() * 0.12;
    const v = new THREE.Vector3(d.x / T, (d.y + 0.5 * GRAVITY * T * T) / T, d.z / T);
    const w = { x: gauss(r) * 5, y: gauss(r) * 5, z: gauss(r) * 3 };
    if (!t.body) {
      const p = t.p, q = t.q;
      const desc = R.RigidBodyDesc.dynamic()
        .setTranslation(p.x, p.y, p.z)
        .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
        .setLinvel(v.x, v.y, v.z)
        .setAngvel(w)
        .setLinearDamping(STILL_AIR)
        .setAngularDamping(0.5)
        .setCcdEnabled(true)
        .setCanSleep(true);
      t.body = world.createRigidBody(desc);
      // a plain box: Rapier's box-box contacts are steady enough for a heap to fall asleep (rounded
      // boxes kept whole heaps creeping awake); the squircle's corners are nearly square anyway
      const hs = this.size / 2 * 0.97, hd = this.size * DEPTH / 2;
      world.createCollider(R.ColliderDesc.cuboid(hs, hs, hd).setDensity(1).setFriction(1.0).setRestitution(0.12), t.body);
    } else {
      t.body.setLinvel(v, true);
      t.body.setAngvel(w, true);
    }
    t.scale = 1;
    t.tossAt = -1;
  }

  /** The heap's core: the middle of the icons, a third of the way up. */
  private heapCore(): THREE.Vector3 {
    const c = new THREE.Vector3();
    let top = this.floorY, k = 0;
    for (const t of this.tiles) {
      if (!t.body || Math.abs(t.p.x) > this.heapH * 2.5) continue;
      c.add(t.p); k++;
      top = Math.max(top, t.p.y);
    }
    if (!k) return new THREE.Vector3(0, this.floorY + 1, ZMID);
    c.divideScalar(k);
    c.y = this.floorY + (top - this.floorY) * 0.32;
    return c;
  }

  /** Set off a blast at `at` (world), `power` 1 = the full one. Applied in the next physics step. */
  blastNow(at?: THREE.Vector3, power = 1) {
    this.queued = { at: (at ?? this.heapCore()).clone(), power };
  }

  private applyBlast(at: THREE.Vector3, power: number) {
    const r = this.rand;
    const R0 = 2.8 * this.size;
    for (const t of this.tiles) {
      const b = t.body;
      if (!b) continue;
      const d = t.p.clone().sub(at);
      const dist = d.length();
      const f = power / Math.sqrt(1 + (dist / R0) ** 2);
      if (f < 0.04) continue;
      // outwards, lifted (the floor is under the heap), a little scatter
      const dir = new THREE.Vector3(d.x * 0.6, Math.abs(d.y) * 0.5 + dist * 0.9 + 1.4 * this.size, d.z * 0.5);
      dir.normalize();
      dir.x += gauss(r) * 0.3; dir.y += gauss(r) * 0.18; dir.z += gauss(r) * 0.2;
      dir.normalize();
      // most get a strong push, a few a huge one, some only a nudge
      const kick = r();
      const speed = 44 * f * (kick < 0.12 ? 1.45 + r() * 0.35 : kick < 0.3 ? 0.35 + r() * 0.3 : 0.7 + r() * 0.5);
      const v = b.linvel();
      b.setLinvel({ x: v.x + dir.x * speed, y: v.y + dir.y * speed, z: v.z + dir.z * speed }, true);
      const spin = 4 + 22 * f;
      b.setAngvel({ x: gauss(r) * spin, y: gauss(r) * spin, z: gauss(r) * spin * 0.7 }, true);
      // air: the burst fades fast, then they flutter down like confetti (see gravity())
      b.setLinearDamping(AIR);
      b.setAngularDamping(0.25);
      t.heat = Math.max(t.heat, THREE.MathUtils.clamp(1.6 * f * (0.6 + 0.6 * r()) - 0.75, 0, 1));
    }
    this.core.copy(at);
    this.blastStep = this.steps;
    this.blasts++;
    this.blastAt = performance.now();
    this.fx.blast(at, power, this.floorY, r);
    this.camPushKick = this.camPush;
    sfx("Basso", 0.9 * power, 40);
    sfx("Blow", 0.7 * power, 40);
    console.log(`[iconremix] blast ${this.blasts} at step ${this.steps} (${at.x.toFixed(2)}, ${at.y.toFixed(2)}, ${at.z.toFixed(2)}) power ${power.toFixed(2)}`);
    if (this.phase !== "pour" && this.phase !== "gather") this.setPhase("fly");
  }
  private camPushKick = 0;

  /** Slow motion after a blast (sim seconds per real second), by steps since it. */
  private timeScale(): number {
    const t = (this.steps - this.blastStep) * STEP;
    // the burst at full speed, then a held breath, then back up to speed
    if (t < 0 || t > 1.05) return 1;
    if (t < 0.1) return 1;
    if (t < 0.4) return 0.3;
    return 0.3 + 0.7 * ease.inOutCubic((t - 0.4) / 0.65);
  }

  /** Gravity: lighter for a while after a blast, so the icons hang in the air, then rain down. */
  private gravity(): number {
    const t = (this.steps - this.blastStep) * STEP;
    if (t < 0 || t > 5.5) return GRAVITY;
    if (t < 1.4) return GRAVITY * 0.42;
    return GRAVITY * (0.42 + 0.58 * ease.inOutCubic((t - 1.4) / 4.1));
  }
  private g = GRAVITY;

  // ------------------------------------------------------------------------------ stepping

  private frameDt = 0;

  step(dt: number) {
    this.time += dt;
    this.frameDt = dt;
    // the opening: the desktop dims, the grid grows in, rows from the top
    if (this.intro >= 0) {
      this.intro += dt;
      const n = this.tiles.length;
      this.tiles.forEach((t, i) => {
        if (t.body) return;
        const delay = 0.15 + (i / Math.max(1, n)) * 0.6;
        const k = THREE.MathUtils.clamp((this.intro - delay) / 0.5, 0, 1);
        const e = 1 + 2.2 * (k - 1) ** 3 + 1.2 * (k - 1) ** 2;
        t.scale = Math.max(0.001, e);
        t.p.z = this.slots[i].z + Math.sin(this.time * 2 + t.p.x * 0.4) * 0.05;
      });
      if (this.intro >= 1.3) {
        this.intro = -1;
        for (const t of this.tiles) t.scale = 1;
        this.schedulePour(false);
      }
    } else if (this.flightT >= 0) {
      // from another mode: fly into the grid first
      this.flightT += dt;
      const k = ease.inOutCubic(THREE.MathUtils.clamp(this.flightT / 1.0, 0, 1));
      this.tiles.forEach((t, i) => {
        if (!t.from) { t.scale = k; t.p.copy(this.slots[i]); return; }
        t.p.lerpVectors(t.from.pos, this.slots[i], k);
        t.q.slerpQuaternions(t.from.quat, new THREE.Quaternion(), k);
        t.pp.copy(t.p); t.pq.copy(t.q);
      });
      if (this.flightT >= 1.0) { this.flightT = -1; this.schedulePour(false); }
    }

    if (this.phase !== "rise") {
      this.acc = Math.min(this.acc + dt, STEP * 8);
      while (this.acc >= STEP - 1e-9) {
        this.acc -= STEP;
        this.physStep();
      }
      this.alpha = THREE.MathUtils.clamp(this.acc / STEP, 0, 1);
    } else this.alpha = 1;

    this.cursorVel.multiplyScalar(Math.exp(-dt * 8));
    // the camera pushes in on the waiting heap, the blast throws it back
    const since = (this.steps - this.blastStep) * STEP;
    const waiting = this.phase === "still" || this.phase === "settle";
    const goal = waiting ? 1 : 0;
    if (since < 0.6) this.camPush = this.camPushKick * (1 - ease.outCubic(Math.min(1, since / 0.35)));
    else this.camPush += (goal - this.camPush) * (1 - Math.exp(-dt * (waiting ? 0.9 : 2.5)));
    const shake = since >= 0 && since < 1.2 ? 0.55 * Math.exp(-since / 0.22) : 0;
    this.layoutCamera(shake, this.time);

    // the heap's inner glow before it goes off
    const charge = this.phase === "still" ? Math.min(1, ((this.steps - this.phaseStep) * STEP) / STILL) : this.phase === "settle" ? 0.12 : 0;
    this.fx.charge += (charge - this.fx.charge) * (1 - Math.exp(-dt * 4));
    if (this.fx.charge > 0.01 && this.phase !== "fly") this.fx.core.copy(this.heapCore());
    this.fx.update(dt, this.timeScale(), this.s.camera, this.size);
    this.s.renderer.toneMappingExposure = 1 + this.fx.exposure;
    this.writeInstances();
  }

  private physStep() {
    const world = this.world!;
    const k = this.steps;
    const scale = this.timeScale();
    world.timestep = STEP * scale;
    const g = this.gravity();
    if (g !== this.g) { this.g = g; world.gravity = { x: 0, y: -g, z: 0 }; }
    // tosses due
    if (this.phase === "pour" || this.phase === "gather") {
      for (const t of this.tiles) if (t.tossAt >= 0 && t.tossAt <= k) this.toss(t);
      if (k > this.lastTossStep + Math.round(0.9 / STEP)) this.setPhase("settle");
    }
    if (this.queued) {
      this.applyBlast(this.queued.at, this.queued.power);
      this.queued = null;
    }
    // the heap shivers just before it goes off
    if (this.phase === "still" && this.auto) {
      const left = this.stillFor() - (k - this.phaseStep) * STEP;
      if (left < 0.35 && k % 3 === 0) {
        const r = this.rand;
        for (const t of this.tiles) {
          if (!t.body || t.p.distanceTo(this.fx.core) > this.heapH * 1.1) continue;
          if (r() < 0.25) t.body.applyImpulse({ x: gauss(r) * 0.05, y: 0.06 + r() * 0.05, z: gauss(r) * 0.05 }, true);
        }
      }
      if (left <= 0) this.applyBlast(this.heapCore(), 1);
    }
    if (this.phase === "still" && k % 60 === 0) this.sleepSlow(0.6);
    this.poke();
    const t0 = performance.now();
    world.step();
    this.steps++;
    // read the poses back
    let moving = 0;
    const checkCalm = this.phase === "settle" || this.phase === "fly";
    const box = this.tanH * (CAM_Z - Z1) + 3;
    for (const t of this.tiles) {
      const b = t.body;
      if (!b) { t.pp.copy(t.p); t.pq.copy(t.q); continue; }
      t.pp.copy(t.p); t.pq.copy(t.q);
      const p = b.translation(), q = b.rotation();
      t.p.set(p.x, p.y, p.z); t.q.set(q.x, q.y, q.z, q.w);
      if (checkCalm && k % 4 === 0 && !b.isSleeping()) {
        const v = b.linvel();
        if (Math.hypot(v.x, v.y, v.z) > (this.phase === "settle" ? 0.8 : 0.45)) moving++;
      }
      // one that slipped out of the box (it should not) comes back in at the top
      if (Math.abs(p.x) > box || p.y < this.floorY - 3 || p.z < Z0 - 3 || p.z > Z1 + 3) {
        b.setTranslation({ x: 0, y: 0, z: ZMID }, true);
        b.setLinvel({ x: 0, y: 0, z: 0 }, true);
      }
    }
    // calm: (almost) nothing moves any more; a straggler sliding off the edge does not count
    this.prof.steps++;
    this.prof.ms += performance.now() - t0;
    if (checkCalm && k % 4 === 0) this.calm = moving <= Math.max(2, this.tiles.length * 0.025) ? this.calm + 4 * STEP : 0;
    const inPhase = (k - this.phaseStep) * STEP;
    if (this.phase === "settle" && (this.calm > 0.2 || inPhase > 1.5)) this.setPhase("still");
    else if (this.phase === "fly" && (this.calm > 0.8 || inPhase > 9)) this.setPhase("rest");
    else if (this.phase === "rest") {
      // all asleep or nearly: count calm without asking every body; once it has lain still a
      // moment, send what has stopped to sleep
      this.calm += STEP;
      if (k % 60 === 0) this.sleepSlow(0.35);
      if (this.auto && inPhase > REST) this.schedulePour(true);
    }
  }

  /** How long the heap waits before going off: a beat, or longer while the pointer is about (it
   *  waits for your click). */
  private stillFor() {
    const p = this.s.pointer;
    return p.in && performance.now() - p.movedAt < 2500 ? STILL_POINTER : STILL;
  }

  /** The pointer pokes: icons near its ray are pushed along with it. */
  private poke() {
    const p = this.s.pointer;
    if (!p.in || performance.now() - p.movedAt > 250) return;
    const speed = this.cursorVel.length();
    if (speed < 0.8) return;
    const ray = this.s.raycaster;
    ray.setFromCamera(this.s.ndc(p.x, p.y), this.s.camera);
    const o = ray.ray.origin, d = ray.ray.direction;
    const Rr = this.size * 1.25;
    const v = this.cursorVel;
    const push = Math.min(speed, 24);
    for (const t of this.tiles) {
      const b = t.body;
      if (!b) continue;
      const w = this.tmpV.copy(t.p).sub(o);
      const along = w.dot(d);
      const off = w.addScaledVector(d, -along);
      const dist = off.length();
      if (dist > Rr) continue;
      const f = (1 - dist / Rr) * b.mass() * STEP;
      const nx = dist > 1e-3 ? off.x / dist : 0, ny = dist > 1e-3 ? off.y / dist : 0;
      b.applyImpulse({ x: (v.x * 0.9 + nx * push * 0.5) * f, y: (Math.max(0, v.y) * 0.9 + ny * push * 0.5 + push * 0.25) * f, z: v.z * 0.4 * f }, true);
    }
  }

  private writeInstances() {
    const mesh = this.mesh;
    if (!mesh) return;
    const a = this.alpha;
    const heat = this.heatAttr!.array as Float32Array;
    const cool = Math.exp(-this.frameDt / 0.5);
    // heat: the core's glow while it charges, then what the blast left, cooling
    const ch = this.fx.charge, core = this.fx.core;
    for (let i = 0; i < this.tiles.length; i++) {
      const t = this.tiles[i];
      this.tmpV.lerpVectors(t.pp, t.p, a);
      this.tmpQ.slerpQuaternions(t.pq, t.q, a);
      this.tmpS.setScalar(t.scale);
      this.tmpM.compose(this.tmpV, this.tmpQ, this.tmpS);
      mesh.setMatrixAt(i, this.tmpM);
      t.heat *= cool;
      let h = t.heat;
      if (ch > 0.01 && t.body) {
        const d = t.p.distanceTo(core) / (this.heapH * 1.1);
        h = Math.max(h, ch * (0.55 + 0.3 * ch) * Math.max(0, 1 - d) ** 1.3 * this.fx.pulse);
      }
      heat[i] = h;
    }
    mesh.instanceMatrix.needsUpdate = true;
    this.heatAttr!.needsUpdate = true;
  }

  // ------------------------------------------------------------------------------ input

  input(e: Input) {
    const s = this.s;
    if (e.kind === "move") {
      const p = s.planePoint(e.x, e.y, ZMID);
      if (this.cursor.x < 1e8) this.cursorVel.lerp(p.clone().sub(this.cursor).multiplyScalar(60), 0.5);
      this.cursor.copy(p);
    } else if (e.kind === "leave") {
      this.cursor.set(1e9, 0, 0);
    } else if (e.kind === "down" && e.button === 0) {
      this.trigger(e.x, e.y);
    } else if (e.kind === "key" && e.key === " " && !e.repeat) {
      const p = s.pointer;
      if (p.in && performance.now() - p.movedAt < 4000) this.trigger(p.x, p.y);
      else this.trigger(null, null);
    }
  }

  /** A click or space: during the opening, skip it; else set it off at the pointer (or the core). */
  private trigger(x: number | null, y: number | null) {
    if (this.phase === "rise") {
      if (this.intro >= 0) this.intro = 1.3;
      if (this.flightT >= 0) this.flightT = 1.0;
      return;
    }
    if ((this.steps - this.blastStep) * STEP < 0.3) return;
    let at: THREE.Vector3 | undefined;
    if (x != null && y != null && this.world) {
      const s = this.s, R = s.R;
      s.raycaster.setFromCamera(s.ndc(x, y), s.camera);
      const r = s.raycaster.ray;
      const hit = this.world.castRay(new R.Ray(r.origin, r.direction), 200, true, undefined, undefined, undefined, undefined, (c) => !this.walls.includes(c));
      at = hit ? r.origin.clone().addScaledVector(r.direction, hit.toi + 0.5 * this.size) : s.planePoint(x, y, ZMID);
    }
    this.blastNow(at, 1);
  }
}

// ------------------------------------------------------------------------------ the blast's light

/** The flash, the fireball, two shock rings, sparks; the light the heap glows with before. */
class Fx {
  readonly group = new THREE.Group();
  readonly core = new THREE.Vector3();
  /** 0..1: the glow inside the heap before it goes off */
  charge = 0;
  exposure = 0;
  backdropFlash = 0;
  private light = new THREE.PointLight(GOLD, 0, 0, 2);
  private glow: THREE.Mesh;
  private glowU = { i: U(0), k: U(6) };
  private fire: THREE.Mesh;
  private fireU = { i: U(0), k: U(6) };
  private ring: THREE.Mesh;
  private ringU = { r: U(0), w: U(0.05), i: U(0) };
  private floorRing: THREE.Mesh;
  private floorU = { r: U(0), w: U(0.05), i: U(0) };
  private sparks: Sparks;
  /** seconds since the blast (scaled by the slow motion), and its power; -1 before one */
  private t = -1;
  private st = 0;
  private clock = 0;
  private phaseAcc = 0;
  /** the charge's heartbeat (0.78..1), shared with the icons' glow */
  pulse = 1;
  private power = 1;
  private floorY = 0;

  constructor(private s: Stage) {
    this.light.position.set(0, -6, 0);
    this.group.add(this.light);
    const plane = new THREE.PlaneGeometry(2, 2);
    // the glow in the heap (behind the icons in front of it) and the fireball (over everything: it
    // is the flash): a soft radial falloff, cream at the centre, ember at the rim
    const glow = (u: { i: N; k: N }, depthTest: boolean) => {
      const r = uv().sub(0.5).length().mul(2);
      const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, depthTest, blending: THREE.AdditiveBlending, fog: false });
      const fall = exp(r.mul(r).mul(u.k).negate()).sub(exp(u.k.negate()));
      const col = mix(vec3(CREAM.r, CREAM.g, CREAM.b), mix(vec3(GOLD.r, GOLD.g, GOLD.b), vec3(EMBER.r, EMBER.g, EMBER.b), r), r.mul(2.2).clamp(0, 1));
      m.colorNode = col.mul(fall.max(0).mul(u.i));
      const mesh = new THREE.Mesh(plane, m);
      mesh.renderOrder = 5;
      mesh.frustumCulled = false;
      this.group.add(mesh);
      return mesh;
    };
    this.glow = glow(this.glowU, true);
    this.fire = glow(this.fireU, false);
    const ringMat = (u: { r: N; w: N; i: N }, depthTest: boolean) => {
      const r = uv().sub(0.5).length().mul(2);
      const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, depthTest, blending: THREE.AdditiveBlending, fog: false, side: THREE.DoubleSide });
      // a sharp front and a soft wake behind it
      const x = r.sub(u.r);
      const front = exp(x.div(u.w).pow(2).negate());
      const wake = exp(x.div(u.w.mul(6)).pow(2).negate()).mul(0.14);
      const prof = select(x.greaterThan(0), front, front.max(wake));
      const col = mix(vec3(EMBER.r, EMBER.g, EMBER.b), vec3(CREAM.r, CREAM.g, CREAM.b), front.mul(front));
      m.colorNode = col.mul(prof.mul(u.i)).mul(float(1).sub(r.smoothstep(0.92, 1)));
      return m;
    };
    this.ring = new THREE.Mesh(plane, ringMat(this.ringU, true));
    this.ring.renderOrder = 6;
    this.ring.frustumCulled = false;
    this.floorRing = new THREE.Mesh(plane, ringMat(this.floorU, true));
    this.floorRing.rotation.x = -Math.PI / 2;
    this.floorRing.renderOrder = 6;
    this.floorRing.frustumCulled = false;
    this.group.add(this.ring, this.floorRing);
    this.sparks = new Sparks(900);
    this.group.add(this.sparks.mesh);
    this.reset();
  }

  get busy() { return this.t >= 0; }

  reset() {
    this.t = -1;
    this.charge = 0;
    this.exposure = 0;
    this.backdropFlash = 0;
    this.sparks.clear();
    this.glow.visible = this.fire.visible = this.ring.visible = this.floorRing.visible = false;
    this.light.intensity = 0;
  }

  blast(at: THREE.Vector3, power: number, floorY: number, r: () => number) {
    this.t = 0;
    this.st = 0;
    this.power = power;
    this.core.copy(at);
    this.floorY = floorY;
    this.charge = 0;
    this.glow.visible = false;
    // sparks: fast streaks out of the core (lifted, like the icons), and slow glints that drift
    for (let i = 0; i < 520 * power; i++) {
      const th = r() * Math.PI * 2, u = r() * 2 - 1;
      const sq = Math.sqrt(1 - u * u);
      const dir = new THREE.Vector3(Math.cos(th) * sq, Math.abs(u) * 0.9 + 0.25, Math.sin(th) * sq * 0.6).normalize();
      const sp = 12 + r() ** 0.6 * 46;
      const hot = r();
      const col = hot > 0.55 ? CREAM : hot > 0.2 ? GOLD : EMBER;
      this.sparks.emit(at, dir.multiplyScalar(sp * power), 0.45 + r() * 1.0, 0.05 + r() * 0.07, col, 2.6 + hot * 2.4, 0.016, 2.2);
    }
    for (let i = 0; i < 160 * power; i++) {
      const dir = new THREE.Vector3(gauss(r), Math.abs(gauss(r)) + 0.6, gauss(r) * 0.6).normalize();
      this.sparks.emit(at, dir.multiplyScalar((4 + r() * 16) * power), 1.6 + r() * 2.2, 0.07 + r() * 0.06, r() > 0.5 ? CREAM : GOLD, 3.2, 0.002, 0.7, true);
    }
  }

  update(dt: number, timeScale: number, cam: THREE.Camera, size: number) {
    // the glow in the heap before the blast: light leaks between the icons
    const c = this.charge;
    if (this.t < 0 || this.t > 0.6) {
      if (this.t >= 0) this.fire.visible = false;
      this.clock += dt;
      // a heartbeat that quickens as it charges
      this.phaseAcc += dt * (2.2 + 7 * c * c);
      const pulse = this.pulse = 0.78 + 0.22 * Math.max(0, Math.sin(this.phaseAcc)) ** 3;
      this.light.position.copy(this.core);
      this.light.intensity = c * 160 * pulse * size * size;
      this.glow.visible = c > 0.02;
      if (this.glow.visible) {
        this.glow.position.copy(this.core);
        this.glow.quaternion.copy(cam.quaternion);
        this.glow.scale.setScalar((2.4 + c * 2.4) * size);
        this.glowU.i.value = c * 0.5 * pulse;
        this.glowU.k.value = 5;
      }
    }
    if (this.t >= 0) {
      // light (the flash, the fireball, the rings) runs on real time: it is quick, it is the eye;
      // the sparks fly with the icons, in the slow motion
      this.t += dt;
      this.st += dt * timeScale;
      const t = this.t, P = this.power;
      this.exposure = 0.6 * P * Math.exp(-t / 0.05) + 0.12 * P * Math.exp(-t / 0.35);
      this.backdropFlash = 0.32 * P * Math.exp(-t / 0.07) + 0.05 * P * Math.exp(-t / 0.45);
      this.light.position.copy(this.core);
      this.light.intensity = (1100 * Math.exp(-t / 0.08) + 140 * Math.exp(-t / 0.45)) * P * size * size;
      // the fireball: a hot white-gold bloom that swells and goes out in a few frames
      if (t > 0.6) this.glow.visible = false;
      this.fire.visible = t < 0.6;
      this.fire.position.copy(this.core);
      this.fire.quaternion.copy(cam.quaternion);
      this.fire.scale.setScalar((1.8 + 3.2 * ease.outCubic(Math.min(1, t / 0.22))) * size * P);
      this.fireU.i.value = 2.4 * P * Math.exp(-t / 0.085);
      this.fireU.k.value = 4 + 5 * Math.min(1, t / 0.3);
      // the shock ring (facing the camera) and its trace along the floor
      const R = 15 * P;
      this.ring.visible = t < 0.8;
      this.ring.position.copy(this.core);
      this.ring.quaternion.copy(cam.quaternion);
      this.ring.scale.setScalar(R);
      const rk = ease.outCubic(Math.min(1, t / 0.55));
      this.ringU.r.value = 0.04 + rk * 0.9;
      this.ringU.w.value = 0.01 + 0.018 * rk;
      this.ringU.i.value = 1.5 * Math.exp(-t / 0.18);
      this.floorRing.visible = t < 1.1;
      this.floorRing.position.set(this.core.x, this.floorY + 0.03, this.core.z);
      this.floorRing.scale.setScalar(R * 1.1);
      const fk = ease.outCubic(Math.min(1, t / 0.8));
      this.floorU.r.value = 0.04 + fk * 0.9;
      this.floorU.w.value = 0.008 + 0.016 * fk;
      this.floorU.i.value = 1.3 * Math.exp(-t / 0.3);
      this.sparks.update(dt * timeScale, this.floorY, cam);
      if (this.st > 4.5) { this.t = -1; this.exposure = 0; this.backdropFlash = 0; this.sparks.clear(); this.ring.visible = this.floorRing.visible = false; }
    }
  }
}

/** Camera-facing streaks, stretched along their motion, in one instanced mesh. */
class Sparks {
  readonly mesh: THREE.InstancedMesh;
  private n = 0;
  private pos: Float32Array; private vel: Float32Array;
  private age: Float32Array; private life: Float32Array; private size: Float32Array;
  private drag: Float32Array; private grav: Float32Array; private glint: Uint8Array;
  private col: THREE.InstancedBufferAttribute;
  private base: Float32Array;
  private m = new THREE.Matrix4();
  private fwd = new THREE.Vector3(); private right = new THREE.Vector3(); private up = new THREE.Vector3();
  private x = new THREE.Vector3(); private y = new THREE.Vector3();

  constructor(private max: number) {
    this.pos = new Float32Array(max * 3); this.vel = new Float32Array(max * 3);
    this.age = new Float32Array(max); this.life = new Float32Array(max); this.size = new Float32Array(max);
    this.drag = new Float32Array(max); this.grav = new Float32Array(max); this.glint = new Uint8Array(max);
    this.base = new Float32Array(max * 3);
    this.col = new THREE.InstancedBufferAttribute(new Float32Array(max * 3), 3);
    this.col.setUsage(THREE.DynamicDrawUsage);
    const c: N = instancedDynamicBufferAttribute(this.col);
    const r = uv().sub(0.5).mul(2).length();
    const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, side: THREE.DoubleSide });
    const a = float(1).sub(r).clamp(0, 1);
    m.colorNode = c.mul(a.mul(a));
    this.mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), m, max);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 7;
    this.mesh.count = 0;
  }

  clear() { this.n = 0; this.mesh.count = 0; }

  emit(p: THREE.Vector3, v: THREE.Vector3, life: number, size: number, col: THREE.Color, k: number, drag: number, grav: number, glint = false) {
    if (this.n >= this.max) return;
    const i = this.n++;
    this.pos.set([p.x, p.y, p.z], i * 3);
    this.vel.set([v.x, v.y, v.z], i * 3);
    this.age[i] = 0; this.life[i] = life; this.size[i] = size;
    this.drag[i] = drag; this.grav[i] = grav; this.glint[i] = glint ? 1 : 0;
    this.base.set([col.r * k, col.g * k, col.b * k], i * 3);
  }

  update(dt: number, floorY: number, cam: THREE.Camera) {
    if (!this.n) return;
    cam.getWorldDirection(this.fwd);
    this.right.setFromMatrixColumn(cam.matrixWorld, 0);
    this.up.setFromMatrixColumn(cam.matrixWorld, 1);
    const col = this.col.array as Float32Array;
    let live = 0;
    for (let i = 0; i < this.n; i++) {
      const life = this.life[i];
      this.age[i] += dt;
      const t = this.age[i] / life;
      const o = i * 3;
      if (t >= 1) { this.m.makeScale(0, 0, 0); this.mesh.setMatrixAt(i, this.m); col[o] = col[o + 1] = col[o + 2] = 0; continue; }
      live++;
      const dk = Math.exp(-this.drag[i] * 60 * dt);
      this.vel[o] *= dk; this.vel[o + 2] *= dk;
      this.vel[o + 1] = this.vel[o + 1] * dk - 9.8 * this.grav[i] * dt;
      this.pos[o] += this.vel[o] * dt; this.pos[o + 1] += this.vel[o + 1] * dt; this.pos[o + 2] += this.vel[o + 2] * dt;
      if (this.pos[o + 1] < floorY + 0.05) { this.pos[o + 1] = floorY + 0.05; this.vel[o + 1] *= -0.35; this.vel[o] *= 0.6; this.vel[o + 2] *= 0.6; }
      // a streak along the motion as the camera sees it
      const vx = this.vel[o], vy = this.vel[o + 1], vz = this.vel[o + 2];
      const sx = vx * this.right.x + vy * this.right.y + vz * this.right.z;
      const sy = vx * this.up.x + vy * this.up.y + vz * this.up.z;
      const sp = Math.hypot(sx, sy);
      const w = this.size[i] * (this.glint[i] ? 1 : 1 - t * 0.5);
      const len = this.glint[i] ? w : w + sp * 0.022;
      if (sp > 1e-4) {
        this.x.copy(this.right).multiplyScalar(sx / sp).addScaledVector(this.up, sy / sp);
      } else this.x.copy(this.right);
      this.y.crossVectors(this.fwd, this.x).normalize();
      this.x.multiplyScalar(len); this.y.multiplyScalar(w);
      const e = this.m.elements;
      e[0] = this.x.x; e[1] = this.x.y; e[2] = this.x.z; e[3] = 0;
      e[4] = this.y.x; e[5] = this.y.y; e[6] = this.y.z; e[7] = 0;
      e[8] = this.fwd.x; e[9] = this.fwd.y; e[10] = this.fwd.z; e[11] = 0;
      e[12] = this.pos[o]; e[13] = this.pos[o + 1]; e[14] = this.pos[o + 2]; e[15] = 1;
      this.mesh.setMatrixAt(i, this.m);
      // hot to ember, then out; glints twinkle
      let k = (1 - t) ** 1.6;
      if (this.glint[i]) k *= 0.45 + 0.55 * Math.max(0, Math.sin(this.age[i] * 23 + i * 1.7)) ** 3;
      const cool = 1 - t * 0.55;
      col[o] = this.base[o] * k;
      col[o + 1] = this.base[o + 1] * k * cool;
      col[o + 2] = this.base[o + 2] * k * cool * cool;
    }
    this.mesh.count = this.n;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.col.needsUpdate = true;
    if (!live) this.clear();
  }
}
