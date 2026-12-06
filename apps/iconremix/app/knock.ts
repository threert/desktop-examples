// Knock 'em down: the fairground can stack, made of your apps (the Dock's first, in Dock order, then
// the rest, a fresh set every round) as deep glossy bricks on a shelf. Click to throw a chrome ball
// at the point under the cursor. A brick that leaves the shelf goes "poof" (the Dock's own sound);
// clear the shelf in as few throws as you can.
import * as THREE from "three/webgpu";
import type RAPIER from "@dimforge/rapier3d-compat";
import type { OSApp } from "../../../vendor/ThreeRT/runtime/js/os.ts";
import { desktop } from "./host.ts";
import { sfx } from "./assets.ts";
import type { Input } from "./host.ts";
import { Flight, rng, type Mode, type Pose, type Stage } from "./stage.ts";

const STEP = 1 / 60;
const TOP = -1.6;        // the shelf's top surface
const SHELF_W = 7.6, SHELF_D = 2.4;
const B = 0.92;          // brick size (Stage.brick)
const GAP = 0.03;

/** `down`: knocked out of the stack (counts); `fell`: off the shelf (goes "poof") */
interface Brick { app: OSApp; mesh: THREE.Mesh; body: RAPIER.RigidBody | null; home: THREE.Vector3; down: boolean; fell: boolean }
interface Ball { mesh: THREE.Mesh; body: RAPIER.RigidBody; born: number }

type Layout = { name: string; cells: [number, number][] };

/** stack layouts as (column, row) cells, centred on column 0 */
function layouts(): Layout[] {
  const pyramid = (n: number) => {
    const c: [number, number][] = [];
    for (let r = 0; r < n; r++) for (let i = 0; i < n - r; i++) c.push([i - (n - r - 1) / 2, r]);
    return c;
  };
  const wall = (w: number, h: number) => {
    const c: [number, number][] = [];
    for (let r = 0; r < h; r++) for (let i = 0; i < w; i++) c.push([i - (w - 1) / 2, r]);
    return c;
  };
  const towers = () => {
    const c: [number, number][] = [];
    for (const x of [-2.5, 2.5]) for (let r = 0; r < 6; r++) c.push([x, r]);
    for (let r = 0; r < 3; r++) for (let i = -1; i <= 1; i++) if (r < 3 - Math.abs(i)) c.push([i, r]);
    return c;
  };
  return [
    { name: "pyramid", cells: pyramid(5) },
    { name: "big pyramid", cells: pyramid(6) },
    { name: "wall", cells: wall(6, 4) },
    { name: "towers", cells: towers() },
  ];
}

export class Knock implements Mode {
  readonly name = "knock" as const;
  readonly fps = 60;
  private group = new THREE.Group();
  private world: RAPIER.World | null = null;
  private bricks: Brick[] = [];
  private balls: Ball[] = [];
  private flights: Flight[] = [];
  private shelf: THREE.Mesh;
  private ballGeo = new THREE.SphereGeometry(0.36, 40, 24);
  private ballMat: THREE.MeshPhysicalMaterial;
  private events: RAPIER.EventQueue | null = null;
  private kinds = new Map<number, "ball" | "brick">();
  private acc = 0;
  private round = 0;
  private throws = 0;
  private clearedAt = -1;
  private time = 0;
  private nextApp = 0;
  private ready = false;
  private best: Record<string, number> = {};
  private toast: { text: string; until: number } | null = null;
  readonly hit: THREE.Object3D[] = [];

  constructor(private s: Stage) {
    const a = s.assets.accent;
    this.ballMat = new THREE.MeshPhysicalMaterial({ color: new THREE.Color(0xe8ecf2).lerp(a, 0.18), metalness: 1, roughness: 0.06, clearcoat: 1, clearcoatRoughness: 0.03 });
    const shelfMat = new THREE.MeshPhysicalMaterial({ color: s.assets.appearance.dark ? 0x22252c : 0xe9edf3, roughness: 0.32, metalness: 0.1, clearcoat: 1, clearcoatRoughness: 0.15 });
    this.shelf = new THREE.Mesh(new THREE.BoxGeometry(SHELF_W, 0.5, SHELF_D), shelfMat);
    this.shelf.position.set(0, TOP - 0.25, 0);
    const lip = new THREE.Mesh(new THREE.BoxGeometry(SHELF_W, 0.06, 0.06), new THREE.MeshStandardMaterial({ color: 0x000000, emissive: a, emissiveIntensity: 2.2 }));
    lip.position.set(0, 0.26, SHELF_D / 2);
    this.shelf.add(lip);
    try { this.best = JSON.parse(desktop.readConfig() ?? "{}").knockBest ?? {}; } catch { /* */ }
  }

  enter(from: Map<string, Pose>) {
    const s = this.s, R = s.R;
    s.scene.add(this.group);
    this.group.add(this.shelf);
    this.time = 0;
    this.round = 0;
    this.nextApp = 0;
    this.camera(0);
    this.world = new R.World({ x: 0, y: -15, z: 0 });
    this.world.timestep = STEP;
    this.events = new R.EventQueue(true);
    this.world.createCollider(R.ColliderDesc.cuboid(SHELF_W / 2, 0.25, SHELF_D / 2).setTranslation(0, TOP - 0.25, 0).setFriction(0.9));
    // a floor far below catches what falls (and keeps the count honest)
    this.world.createCollider(R.ColliderDesc.cuboid(60, 0.5, 60).setTranslation(0, TOP - 9, 0));
    this.newRound(from);
  }

  private camera(t: number) {
    const cam = this.s.camera;
    cam.fov = 34;
    const px = this.s.pointer.in ? (this.s.pointer.x / this.s.W - 0.5) : 0;
    const py = this.s.pointer.in ? (this.s.pointer.y / this.s.H - 0.5) : 0;
    cam.position.set(Math.sin(t * 0.2) * 0.3 + px * 1.2, 1.4 - py * 0.6, 15.5);
    cam.lookAt(0, 0.6, 0);
    cam.updateProjectionMatrix();
    this.s.fitBackdrop(55, 0.3);
  }

  private pickApps(n: number): OSApp[] {
    const apps = this.s.assets.apps;
    const out: OSApp[] = [];
    for (let i = 0; i < n && apps.length; i++) out.push(apps[(this.nextApp + i) % apps.length]);
    this.nextApp = (this.nextApp + n) % Math.max(1, apps.length);
    return out;
  }

  private newRound(from: Map<string, Pose>) {
    const s = this.s, world = this.world!;
    // sweep the old bricks away
    for (const b of this.bricks) {
      if (b.body) world.removeRigidBody(b.body);
      this.group.remove(b.mesh);
    }
    this.bricks = [];
    this.hit.length = 0;
    this.kinds.clear();
    for (const b of this.balls) { world.removeRigidBody(b.body); this.group.remove(b.mesh); }
    this.balls = [];
    const all = layouts();
    const layout = all[this.round % all.length];
    this.round++;
    this.throws = 0;
    this.clearedAt = -1;
    this.ready = false;
    const apps = this.pickApps(layout.cells.length);
    const rand = rng(this.round * 31 + 5);
    layout.cells.forEach(([c, r], i) => {
      const app = apps[i];
      const mesh = new THREE.Mesh(s.geo(s.brick, app), s.materialFor(app));
      const home = new THREE.Vector3(c * (B + GAP), TOP + B / 2 + r * (B + 0.001), 0);
      const prev = from.get(app.id);
      const start: Pose = prev ?? { pos: new THREE.Vector3((rand() - 0.5) * 20, TOP - 8 - rand() * 4, (rand() - 0.5) * 6), quat: new THREE.Quaternion().setFromEuler(new THREE.Euler(rand() * 3, rand() * 3, rand() * 3)) };
      this.flights.push(new Flight(mesh, start, { pos: home, quat: new THREE.Quaternion() }, 0.9, 0.15 + r * 0.12 + rand() * 0.15, 1.2));
      mesh.userData.brick = i;
      this.group.add(mesh);
      this.hit.push(mesh);
      this.bricks.push({ app, mesh, body: null, home, down: false, fell: false });
    });
    this.say(`${s.t("Round")} ${this.round}${s.zh ? s.t("round") : ""}`, 1.6);
  }

  /** the flights have landed: make the stack physical */
  private settle() {
    const R = this.s.R, world = this.world!;
    for (const b of this.bricks) {
      const p = b.home;
      b.body = world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(p.x, p.y, p.z).setLinearDamping(0.05).setAngularDamping(0.2).setCanSleep(true));
      const col = world.createCollider(
        R.ColliderDesc.roundCuboid(B / 2 - 0.05, B / 2 - 0.05, B / 2 - 0.05, 0.05).setDensity(0.55).setFriction(0.85).setRestitution(0.05)
          .setActiveEvents(R.ActiveEvents.CONTACT_FORCE_EVENTS).setContactForceEventThreshold(60),
        b.body,
      );
      this.kinds.set(col.handle, "brick");
      b.body.sleep();
    }
    this.ready = true;
  }

  exit(): Map<string, Pose> {
    const out = new Map<string, Pose>();
    for (const b of this.bricks) out.set(b.app.id, { pos: b.mesh.position.clone(), quat: b.mesh.quaternion.clone() });
    this.s.scene.remove(this.group);
    this.group.clear();
    this.world?.free();
    this.events?.free();
    this.world = null; this.events = null;
    this.bricks = []; this.balls = []; this.flights = []; this.hit.length = 0;
    return out;
  }

  private say(text: string, secs: number) { this.toast = { text, until: this.time + secs }; }
  get banner(): string | null { return this.toast && this.toast.until > this.time ? this.toast.text : null; }

  status() {
    const s = this.s;
    const down = this.bricks.filter((b) => b.down).length;
    const best = this.best[String((this.round - 1) % layouts().length)];
    return `${s.t("Round")} ${this.round}${s.zh ? s.t("round") : ""}  ·  ${s.t("Throws")} ${this.throws}  ·  ${s.t("Down")} ${down}/${this.bricks.length}${best ? `  ·  ${s.t("Best")} ${best}` : ""}`;
  }

  step(dt: number) {
    this.time += dt;
    this.camera(this.time);
    if (this.flights.length) {
      this.flights = this.flights.filter((f) => !f.step(dt));
      if (!this.flights.length && !this.ready) this.settle();
      if (!this.ready) return;
    }
    const world = this.world!;
    this.acc = Math.min(this.acc + dt, STEP * 4);
    while (this.acc >= STEP) {
      this.acc -= STEP;
      world.step(this.events!);
      this.events!.drainContactForceEvents((e) => {
        const k1 = this.kinds.get(e.collider1()), k2 = this.kinds.get(e.collider2());
        const f = e.totalForceMagnitude();
        if (k1 === "ball" || k2 === "ball") sfx(f > 900 ? "Pop" : "Tink", Math.min(0.7, 0.2 + f / 3000), 50);
        else if (k1 === "brick" && k2 === "brick" && f > 260) sfx("Tink", Math.min(0.35, f / 2400), 90);
      });
    }
    for (const b of this.bricks) {
      if (!b.body) continue;
      const p = b.body.translation(), q = b.body.rotation();
      b.mesh.position.set(p.x, p.y, p.z);
      b.mesh.quaternion.set(q.x, q.y, q.z, q.w);
      if (!b.fell && (p.y < TOP - 0.3 || Math.abs(p.x) > SHELF_W / 2 + 0.2 || Math.abs(p.z) > SHELF_D / 2 + 0.2)) {
        b.fell = b.down = true;
        sfx("dock/poof item off dock", 0.55, 120);
      }
      // knocked well away from its place counts too (a brick that just settles a row lower when
      // the one under it goes does not)
      if (!b.down && Math.hypot(p.x - b.home.x, p.z - b.home.z) > 1.6) b.down = true;
    }
    const now = this.time;
    this.balls = this.balls.filter((b) => {
      const p = b.body.translation(), q = b.body.rotation();
      b.mesh.position.set(p.x, p.y, p.z);
      b.mesh.quaternion.set(q.x, q.y, q.z, q.w);
      if (now - b.born > 7 || p.y < TOP - 8) {
        world.removeRigidBody(b.body);
        this.group.remove(b.mesh);
        return false;
      }
      return true;
    });
    if (this.ready && this.clearedAt < 0 && this.bricks.length && this.bricks.every((b) => b.down)) {
      this.clearedAt = now;
      const key = String((this.round - 1) % layouts().length);
      const prev = this.best[key];
      if (!prev || this.throws < prev) {
        this.best[key] = this.throws;
        try {
          const cfg = JSON.parse(desktop.readConfig() ?? "{}");
          cfg.knockBest = this.best;
          desktop.writeConfig(JSON.stringify(cfg));
        } catch { /* */ }
      }
      sfx("Hero", 0.5);
      this.say(`${this.s.t("Cleared in")} ${this.throws} ${this.s.t("throws")}`, 2.4);
    }
    if (this.clearedAt >= 0 && now - this.clearedAt > 2.6) this.newRound(new Map());
  }

  /** Throw a ball from below the camera at what is under (x, y). */
  throwAt(x: number, y: number) {
    if (!this.ready || this.clearedAt >= 0) return;
    const s = this.s, R = s.R, world = this.world!;
    const h = s.pick(x, y, this.hit);
    const target = h ? h.point.clone() : s.planePoint(x, y, 0);
    const origin = s.camera.position.clone().add(new THREE.Vector3(0, -2.2, -2.5));
    const d = target.clone().sub(origin);
    const speed = 30, t = d.length() / speed, g = -15;
    const v = d.divideScalar(t);
    v.y -= 0.5 * g * t;
    const body = world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(origin.x, origin.y, origin.z).setLinvel(v.x, v.y, v.z).setCcdEnabled(true).setAngularDamping(0.4));
    const col = world.createCollider(R.ColliderDesc.ball(0.36).setDensity(5).setRestitution(0.35).setFriction(0.4).setActiveEvents(R.ActiveEvents.CONTACT_FORCE_EVENTS).setContactForceEventThreshold(40), body);
    this.kinds.set(col.handle, "ball");
    const mesh = new THREE.Mesh(this.ballGeo, this.ballMat);
    mesh.position.copy(origin);
    this.group.add(mesh);
    this.balls.push({ mesh, body, born: this.time });
    if (this.balls.length > 8) {
      const old = this.balls.shift()!;
      world.removeRigidBody(old.body);
      this.group.remove(old.mesh);
    }
    this.throws++;
    sfx("Blow", 0.3, 30);
  }

  input(e: Input) {
    if (e.kind === "down" && e.button === 0) this.throwAt(e.x, e.y);
  }
}
