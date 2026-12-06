// Drift, the resting screensaver: every app on the Mac as a glossy tile, first in a Launchpad grid,
// then let go into zero gravity — slow, endless drifting. The cursor wades through them (moving the
// mouse parts the icons, nothing quits), a drag grabs one and throws it, a click sends a ripple.
// Running apps glow from within. Frames: 30 fps at rest, 60 while you play with it.
import * as THREE from "three/webgpu";
import type RAPIER from "@dimforge/rapier3d-compat";
import type { OSApp } from "../../../vendor/ThreeRT/runtime/js/os.ts";
import { sfx } from "./assets.ts";
import type { Input } from "./host.ts";
import { Flight, rng, type Mode, type Pose, type Stage } from "./stage.ts";

interface Actor {
  app: OSApp;
  mesh: THREE.Mesh;
  body: RAPIER.RigidBody | null;
  /** the orientation it settles back to (faces you, with a small personal tilt) */
  rest: THREE.Quaternion;
}

const STEP = 1 / 60;
const CAM_Z = 26;

export class Drift implements Mode {
  readonly name = "drift" as const;
  fps = 30;
  private group = new THREE.Group();
  private actors: Actor[] = [];
  private world: RAPIER.World | null = null;
  private flights: Flight[] = [];
  private acc = 0;
  private hx = 10; private hy = 6; private z0 = -8; private z1 = 3;
  private grab: { a: Actor; z: number; off: THREE.Vector3 } | null = null;
  private press: { x: number; y: number; t: number; moved: boolean } | null = null;
  private last = new THREE.Vector3();
  private cursor = new THREE.Vector3(1e9, 0, 0);
  private cursorVel = new THREE.Vector3();
  private time = 0;
  private released = false;
  /** seconds until the grid lets go (the intro) */
  private hold = 0;
  readonly hit: THREE.Object3D[] = [];

  constructor(private s: Stage) {}

  enter(from: Map<string, Pose>) {
    const s = this.s, R = s.R;
    s.scene.add(this.group);
    this.time = 0;
    this.layoutCamera(0);
    const apps = s.assets.apps;
    const rand = rng(7);
    // the intro grid: as Launchpad shows them, a page at a time, centred
    const n = apps.length;
    const cols = Math.max(1, Math.min(Math.ceil(Math.sqrt(n * (this.hx / this.hy))), Math.floor((this.hx * 2) / 1.25)));
    const rows = Math.ceil(n / cols);
    const gap = Math.min(1.45, (this.hx * 2 - 0.5) / cols, (this.hy * 2 - 2.6) / rows);
    const first = from.size === 0;
    this.hold = first ? 3.4 : 0;
    this.intro = first ? 0 : -1;
    this.released = !first;
    for (let i = 0; i < n; i++) {
      const app = apps[i];
      const mesh = new THREE.Mesh(s.geo(s.tile, app), s.materialFor(app));
      const scale = first ? Math.min(1, gap / 1.18) : 1;
      mesh.scale.setScalar(first ? 0.001 : scale);
      mesh.userData.full = scale;
      const tilt = new THREE.Euler((rand() - 0.5) * 0.5, (rand() - 0.5) * 0.7, (rand() - 0.5) * 0.4);
      const rest = new THREE.Quaternion().setFromEuler(tilt);
      let pose: Pose;
      if (first) {
        const c = i % cols, r = Math.floor(i / cols);
        pose = { pos: new THREE.Vector3((c - (cols - 1) / 2) * gap, ((rows - 1) / 2 - r) * gap - 1.0, 0), quat: new THREE.Quaternion() };
      } else {
        pose = { pos: new THREE.Vector3((rand() * 2 - 1) * this.hx, (rand() * 2 - 1) * this.hy, this.z0 + rand() * (this.z1 - this.z0)), quat: rest.clone() };
      }
      const prev = from.get(app.id);
      if (prev) {
        // came back from a game: fly home from where it was
        this.flights.push(new Flight(mesh, prev, pose, 1.1, rand() * 0.25, 0.6));
      } else {
        mesh.position.copy(pose.pos);
        mesh.quaternion.copy(pose.quat);
      }
      mesh.userData.actor = i;
      this.group.add(mesh);
      this.hit.push(mesh);
      this.actors.push({ app, mesh, body: null, rest });
    }
    // the world: zero gravity inside a glass box the size of the view
    this.world = new R.World({ x: 0, y: 0, z: 0 });
    this.world.timestep = STEP;
    const wall = (x: number, y: number, z: number, hx: number, hy: number, hz: number) =>
      this.world!.createCollider(R.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y, z).setRestitution(0.8).setFriction(0));
    const { hx, hy, z0, z1 } = this;
    const zc = (z0 + z1) / 2, hz = (z1 - z0) / 2;
    wall(-hx - 1, 0, zc, 1, hy + 2, hz + 2); wall(hx + 1, 0, zc, 1, hy + 2, hz + 2);
    wall(0, -hy - 1, zc, hx + 2, 1, hz + 2); wall(0, hy + 1, zc, hx + 2, 1, hz + 2);
    wall(0, 0, z0 - 1, hx + 2, hy + 2, 1); wall(0, 0, z1 + 1, hx + 2, hy + 2, 1);
    if (!first) this.release();
  }

  /** the opening: the desktop as it was (or its picture at full brightness) dims away and the
   *  apps rise out of it, small to full size */
  private intro = -1;

  private layoutCamera(t: number) {
    const s = this.s, cam = s.camera;
    cam.fov = 35;
    cam.position.set(Math.sin(t * 0.045) * 1.6, Math.cos(t * 0.037) * 0.8, CAM_Z);
    cam.lookAt(0, 0, -2);
    cam.updateProjectionMatrix();
    const halfH = (CAM_Z - 1) * Math.tan(THREE.MathUtils.degToRad(cam.fov / 2));
    this.hy = halfH - 0.9;
    this.hx = halfH * cam.aspect - 0.9;
    const k = this.intro < 0 ? 1 : Math.min(1, Math.max(0, (this.intro - 0.5) / 1.6));
    s.fitBackdrop(60, 1 - 0.58 * k);
    s.showScreen(this.intro < 0 ? 0 : 1 - Math.min(1, Math.max(0, (this.intro - 0.35) / 1.3)));
  }

  /** Let the tiles go: bodies with a slow drift and a little spin. */
  private release() {
    const R = this.s.R, world = this.world!;
    const rand = rng(11);
    for (const a of this.actors) {
      if (a.body) continue;
      const p = a.mesh.position, q = a.mesh.quaternion;
      const dir = new THREE.Vector3(rand() - 0.5, rand() - 0.5, (rand() - 0.5) * 0.6).normalize().multiplyScalar(0.25 + rand() * 0.45);
      const desc = R.RigidBodyDesc.dynamic()
        .setTranslation(p.x, p.y, p.z)
        .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
        .setLinvel(dir.x, dir.y, dir.z)
        .setAngvel({ x: (rand() - 0.5) * 0.6, y: (rand() - 0.5) * 0.6, z: (rand() - 0.5) * 0.4 })
        .setLinearDamping(0.02)
        .setAngularDamping(0.25)
        .setCanSleep(false);
      a.body = world.createRigidBody(desc);
      // full size: the tiles grow back to it after the intro grid
      world.createCollider(R.ColliderDesc.roundCuboid(0.42, 0.42, 0.03, 0.06).setRestitution(0.65).setFriction(0.15).setDensity(1), a.body);
    }
    this.released = true;
  }

  exit(): Map<string, Pose> {
    const out = new Map<string, Pose>();
    for (const a of this.actors) out.set(a.app.id, { pos: a.mesh.position.clone(), quat: a.mesh.quaternion.clone() });
    this.s.scene.remove(this.group);
    this.world?.free();
    this.world = null;
    this.actors = [];
    this.hit.length = 0;
    this.group.clear();
    this.flights = [];
    this.grab = null;
    return out;
  }

  status() { return ""; }

  step(dt: number) {
    this.time += dt;
    if (this.intro >= 0) {
      this.intro += dt;
      // the grid rises: each tile grows in, rows from the top
      for (const a of this.actors) {
        const delay = 0.25 + (a.mesh.userData.actor as number) / Math.max(1, this.actors.length) * 0.9;
        const k = Math.min(1, Math.max(0, (this.intro - delay) / 0.55));
        const e = 1 + 2.2 * (k - 1) ** 3 + 1.2 * (k - 1) ** 2; // overshoot
        a.mesh.scale.setScalar(Math.max(0.001, a.mesh.userData.full * e));
      }
      if (this.intro >= 2.4) {
        for (const a of this.actors) a.mesh.scale.setScalar(a.mesh.userData.full);
        this.intro = -1;
      }
    }
    this.layoutCamera(this.time);
    if (this.flights.length) this.flights = this.flights.filter((f) => !f.step(dt));
    if (!this.released) {
      this.hold -= dt;
      // the grid breathes while it waits
      for (const a of this.actors) a.mesh.position.z = Math.sin(this.time * 2 + a.mesh.position.x * 0.4) * 0.05;
      if (this.hold <= 0) {
        this.release();
        sfx("Purr", 0.25);
      }
      return;
    }
    if (this.flights.length) return; // flying home first
    // a slow scale-up of shrunk intro tiles to full size
    for (const a of this.actors) if (a.mesh.scale.x < 1) a.mesh.scale.setScalar(Math.min(1, a.mesh.scale.x + dt * 0.25));

    this.acc = Math.min(this.acc + dt, STEP * 4);
    while (this.acc >= STEP) {
      this.acc -= STEP;
      this.forces();
      this.world!.step();
    }
    for (const a of this.actors) {
      if (!a.body) continue;
      const p = a.body.translation(), q = a.body.rotation();
      a.mesh.position.set(p.x, p.y, p.z);
      a.mesh.quaternion.set(q.x, q.y, q.z, q.w);
    }
    this.cursorVel.multiplyScalar(Math.exp(-dt * 6));
  }

  /** Per physics step: keep everyone drifting, facing you, and part them round the cursor. */
  private forces() {
    const q = new THREE.Quaternion(), err = new THREE.Quaternion(), axis = new THREE.Vector3();
    const cursorLive = performance.now() - this.s.pointer.movedAt < 400;
    const cspeed = Math.min(this.cursorVel.length(), 30);
    for (const a of this.actors) {
      const b = a.body;
      if (!b) continue;
      const v = b.linvel(), w = b.angvel(), r = b.rotation(), p = b.translation();
      const m = b.mass();
      if (this.grab?.a === a) {
        const target = this.s.planePoint(this.s.pointer.x, this.s.pointer.y, this.grab.z).add(this.grab.off);
        const k = 14;
        b.setLinvel({ x: (target.x - p.x) * k, y: (target.y - p.y) * k, z: (target.z - p.z) * k }, true);
        continue;
      }
      // facing: a soft spring back to the rest orientation
      q.set(r.x, r.y, r.z, r.w);
      err.copy(a.rest).multiply(q.invert());
      if (err.w < 0) { err.x = -err.x; err.y = -err.y; err.z = -err.z; err.w = -err.w; }
      const angle = 2 * Math.acos(Math.min(1, err.w));
      const sn = Math.sqrt(1 - err.w * err.w);
      if (sn > 1e-4) axis.set(err.x / sn, err.y / sn, err.z / sn); else axis.set(0, 0, 0);
      const I = m * 0.09, kp = 0.9, kd = 0.9;
      b.applyTorqueImpulse({
        x: (axis.x * angle * kp - w.x * kd) * I * STEP,
        y: (axis.y * angle * kp - w.y * kd) * I * STEP,
        z: (axis.z * angle * kp - w.z * kd) * I * STEP,
      }, true);
      // speed: never stop, never race
      const sp = Math.hypot(v.x, v.y, v.z);
      if (sp < 0.18) {
        const k = sp > 1e-3 ? 0.22 / sp : 0;
        if (k) b.setLinvel({ x: v.x * k, y: v.y * k, z: v.z * k }, true);
        else b.setLinvel({ x: 0.2, y: 0.05, z: 0 }, true);
      } else if (sp > 1.6) {
        const k = 1 - 0.9 * STEP;
        b.setLinvel({ x: v.x * k, y: v.y * k, z: v.z * k }, true);
      }
      // the cursor wades through: push away from it, harder the faster it moves
      if (cursorLive) {
        const dx = p.x - this.cursor.x, dy = p.y - this.cursor.y, dz = (p.z - this.cursor.z) * 0.5;
        const d = Math.hypot(dx, dy, dz), R0 = 2.6;
        if (d < R0 && d > 1e-3) {
          const f = (1 - d / R0) ** 2 * (0.6 + cspeed * 0.12) * m * 4 * STEP;
          b.applyImpulse({ x: (dx / d) * f + this.cursorVel.x * 0.02 * m * STEP * 60 * (1 - d / R0), y: (dy / d) * f + this.cursorVel.y * 0.02 * m * STEP * 60 * (1 - d / R0), z: (dz / d) * f * 0.5 }, true);
        }
      }
    }
  }

  private ripple(at: THREE.Vector3) {
    for (const a of this.actors) {
      const b = a.body;
      if (!b) continue;
      const p = b.translation();
      const dx = p.x - at.x, dy = p.y - at.y, dz = p.z - at.z;
      const d = Math.hypot(dx, dy, dz), R0 = 6;
      if (d < R0 && d > 1e-3) {
        const f = (1 - d / R0) * 3.2 * b.mass();
        b.applyImpulse({ x: (dx / d) * f, y: (dy / d) * f, z: (dz / d) * f * 0.6 }, true);
        b.applyTorqueImpulse({ x: (Math.random() - 0.5) * 0.02, y: (Math.random() - 0.5) * 0.02, z: (Math.random() - 0.5) * 0.02 }, true);
      }
    }
    sfx("Pop", 0.35);
  }

  input(e: Input) {
    const s = this.s;
    if (e.kind === "move") {
      const p = s.planePoint(e.x, e.y, -2);
      if (this.cursor.x < 1e8) this.cursorVel.copy(p).sub(this.cursor).multiplyScalar(60);
      this.cursor.copy(p);
      if (this.press && Math.hypot(e.x - this.press.x, e.y - this.press.y) > 4) this.press.moved = true;
      if (!this.grab) {
        const h = this.released ? s.pick(e.x, e.y, this.hit) : null;
        this.hoverCursor(h ? "grab" : "default");
      }
    } else if (e.kind === "down" && e.button === 0) {
      this.press = { x: e.x, y: e.y, t: performance.now(), moved: false };
      if (!this.released) {
        // a click during the opening skips it
        this.hold = 0;
        if (this.intro >= 0) { this.intro = 2.4; }
        return;
      }
      const h = s.pick(e.x, e.y, this.hit);
      if (h) {
        const a = this.actors[h.object.userData.actor as number];
        if (a?.body) {
          const p = a.body.translation();
          this.grab = { a, z: p.z, off: new THREE.Vector3(p.x, p.y, p.z).sub(h.point) };
          this.grab.off.z = 0;
          sfx("system/Grab", 0.4);
          this.hoverCursor("grabbing");
        }
      }
    } else if (e.kind === "up" && e.button === 0) {
      if (this.grab) {
        const b = this.grab.a.body!;
        const v = b.linvel();
        const sp = Math.hypot(v.x, v.y, v.z), max = 14;
        if (sp > max) b.setLinvel({ x: (v.x * max) / sp, y: (v.y * max) / sp, z: (v.z * max) / sp }, true);
        this.grab = null;
        this.hoverCursor("grab");
      } else if (this.press && !this.press.moved && this.released) {
        this.ripple(s.planePoint(e.x, e.y, -2));
      }
      this.press = null;
    }
  }

  private cursorName = "";
  private hoverCursor(name: string) {
    if (name === this.cursorName) return;
    this.cursorName = name;
    (globalThis as any).__iconremixSetCursor?.(name);
  }
}
