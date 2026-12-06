// Hop: a side-scrolling platformer whose ground is your apps. You are the pointer (the system's
// own arrow, given a body); the level runs from your Dock through each App Store category on the
// Mac, and its first stretch is your actual desktop — every open window's top edge is a ledge of
// its own app's icon. Stars to collect, Games to bounce on, utilities that crumble, and at the end
// the Trash, which you jump into.
//   ←/→ or A/D run · Space/↑/W jump (hold for higher) · R restart
import * as THREE from "three/webgpu";
import type { OSApp } from "../../../vendor/ThreeRT/runtime/js/os.ts";
import { sfx } from "./assets.ts";
import type { Input } from "./host.ts";
import { Flight, rng, type Mode, type Pose, type Stage } from "./stage.ts";

type Kind = "solid" | "bounce" | "crumble";
interface Block {
  c: number; r: number; app: OSApp; kind: Kind; mesh: THREE.Mesh;
  bump: number; bumpV: number;
  crumbleAt: number; fallen: boolean; fallY: number; fallV: number; backAt: number;
}
interface Mover { blocks: THREE.Mesh[]; apps: OSApp[]; x0: number; x1: number; y: number; w: number; x: number; dx: number; phase: number; speed: number }
interface Coin { mesh: THREE.Mesh; x: number; y: number; taken: boolean; spin: number }
interface Label { text: string; x: number; y: number; until: number }

const G = 42, MAX_FALL = 22, RUN = 7.4, ACC = 60, AIR = 34, FRICTION = 50;
const JUMP = 15.4, BOUNCE = 23.5, COYOTE = 0.1, BUFFER = 0.13;
const HW = 0.3, HH = 0.42;

const CATEGORY_ZH: Record<string, string> = {
  "developer-tools": "开发工具", productivity: "效率", utilities: "工具", "graphics-design": "图形与设计", games: "游戏",
  music: "音乐", video: "视频", photography: "摄影", entertainment: "娱乐", education: "教育", finance: "财务",
  business: "商务", "social-networking": "社交", lifestyle: "生活", news: "新闻", reference: "参考", weather: "天气",
  travel: "旅行", sports: "体育", medical: "医疗", "healthcare-fitness": "健康健美", books: "图书", navigation: "导航",
};

function categoryName(cat: string | null, zh: boolean): string {
  const key = (cat ?? "").replace(/^public\.app-category\./, "");
  if (!key) return zh ? "其他" : "Everything else";
  if (zh && CATEGORY_ZH[key]) return CATEGORY_ZH[key];
  return key.split("-").map((w) => w[0]?.toUpperCase() + w.slice(1)).join(" ");
}

/** The macOS arrow pointer as a glossy toy: white body, dark outline, tip up and to the left. */
function heroMesh(): THREE.Group {
  const pts: [number, number][] = [[0, 0], [0, 15.6], [3.9, 12], [6.7, 18.3], [9.3, 17.1], [6.6, 11.2], [11.6, 11.2]];
  const k = 0.056;
  // tip at the top-left; the body centred on the player's box
  const shape = new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2((x - 5.8) * k, (9.15 - y) * k)));
  const white = new THREE.ExtrudeGeometry(shape, { depth: 0.16, bevelEnabled: true, bevelThickness: 0.03, bevelSize: 0.012, bevelSegments: 2 });
  white.translate(0, 0, -0.02);
  const black = new THREE.ExtrudeGeometry(shape, { depth: 0.12, bevelEnabled: true, bevelThickness: 0.02, bevelSize: 0.06, bevelSegments: 2 });
  black.translate(0, 0, -0.06);
  const g = new THREE.Group();
  // lit from within a little: it must read as white against any desktop picture
  g.add(new THREE.Mesh(white, new THREE.MeshPhysicalMaterial({ color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 0.45, roughness: 0.25, clearcoat: 1, clearcoatRoughness: 0.05 })));
  g.add(new THREE.Mesh(black, new THREE.MeshPhysicalMaterial({ color: 0x0c0d10, roughness: 0.3, clearcoat: 1 })));
  return g;
}

export class Hop implements Mode {
  readonly name = "hop" as const;
  readonly fps = 60;
  private group = new THREE.Group();
  private blocks = new Map<string, Block>();
  private blockList: Block[] = [];
  private movers: Mover[] = [];
  private coins: Coin[] = [];
  private flights: Flight[] = [];
  private checkpoints: { x: number; y: number; name: string }[] = [];
  private goal = { x: 0, y: 0, mesh: null as THREE.Mesh | null };
  private panes: THREE.Mesh[] = [];
  private hero = heroMesh();
  private p = { x: 0, y: 2, vx: 0, vy: 0, ground: false, coyote: 0, buffer: 0, facing: 1, squash: 0, standing: null as Mover | null, ownJump: false };
  private keys = new Set<string>();
  private jumpHeld = false;
  private time = 0;
  private level = 0;
  private stars = 0;
  private won = -1;
  private dead = -1;
  private started = -1;
  private seg = -1;
  private ready = false;
  private toast: { text: string; until: number } | null = null;
  private labels: Label[] = [];
  private cam = new THREE.Vector3(0, 2, 0);

  constructor(private s: Stage) {}

  // ---------------------------------------------------------------------------- level

  private key(c: number, r: number) { return `${c},${r}`; }

  private put(c: number, r: number, app: OSApp, kind: Kind = "solid") {
    if (this.blocks.has(this.key(c, r))) return;
    const s = this.s;
    const mesh = new THREE.Mesh(s.geo(s.brick, app), s.materialFor(app));
    mesh.position.set(c, r, 0);
    if (kind === "crumble") mesh.scale.set(0.94, 0.86, 0.94);
    const b: Block = { c, r, app, kind, mesh, bump: 0, bumpV: 0, crumbleAt: -1, fallen: false, fallY: 0, fallV: 0, backAt: -1 };
    this.blocks.set(this.key(c, r), b);
    this.blockList.push(b);
    this.group.add(mesh);
    if (kind === "bounce") {
      const bolt = new THREE.Mesh(s.propGeo(s.assets.prop("bolt")), s.propMat);
      bolt.scale.setScalar(0.55);
      bolt.position.set(0, 0.85, 0.2);
      mesh.add(bolt);
    }
  }

  private coin(x: number, y: number) {
    const s = this.s;
    const mesh = new THREE.Mesh(s.propGeo(s.assets.prop("star")), s.propMat);
    mesh.scale.setScalar(0.62);
    mesh.position.set(x, y, 0);
    this.group.add(mesh);
    this.coins.push({ mesh, x, y, taken: false, spin: Math.random() * 6 });
  }

  private build(from: Map<string, Pose>) {
    const s = this.s;
    const rand = rng(1000 + this.level * 97);
    const apps = s.assets.apps;
    // buckets: your Dock, then each category (largest first), then the rest
    const buckets: { name: string; apps: OSApp[] }[] = [];
    const mine = apps.filter((a) => s.assets.dock.has(a.id) || s.assets.running.has(a.id));
    if (mine.length >= 3) buckets.push({ name: s.zh ? "程序坞与正在运行" : "Dock & running", apps: mine });
    const byCat = new Map<string, OSApp[]>();
    for (const a of apps) {
      const k = a.category ?? "";
      if (!byCat.has(k)) byCat.set(k, []);
      byCat.get(k)!.push(a);
    }
    // categories with a handful of apps get a stretch of their own; the rest share one
    const cats = [...byCat.entries()].filter(([k, v]) => k && v.length >= 4).sort((a, b) => b[1].length - a[1].length);
    for (const [k, v] of cats) buckets.push({ name: categoryName(k, s.zh), apps: v });
    const rest = [...byCat.entries()].filter(([k, v]) => !k || v.length < 4).flatMap(([, v]) => v);
    if (rest.length) buckets.push({ name: categoryName(null, s.zh), apps: rest });
    if (!buckets.length) buckets.push({ name: "Apps", apps: apps.length ? apps : [] });
    // rotate the buckets per level so every level looks different
    for (let i = 0; i < this.level % Math.max(1, buckets.length); i++) buckets.push(buckets.shift()!);
    let bi = 0, ai = 0;
    let bucket = buckets[0];
    const next = (): OSApp => bucket.apps[ai++ % bucket.apps.length];
    // a stretch's checkpoint is the last block of ground before it: stretches may open with a pit,
    // and respawning above one would drop you straight back in
    const nextBucket = (x: number, y: number) => {
      bucket = buckets[bi++ % buckets.length];
      ai = Math.floor(rand() * bucket.apps.length);
      this.checkpoints.push({ x: Math.max(1, x - 1), y, name: bucket.name });
    };

    let c = 0, h = 0;
    const ground = (n: number, y = h) => { for (let i = 0; i < n; i++) { this.put(c, y, next()); this.put(c, y - 1, next()); c++; } };
    const ledge = (n: number, y: number, kind: Kind = "solid") => { for (let i = 0; i < n; i++) this.put(c + i, y, next(), kind); };

    // start
    nextBucket(1, h + 1);
    ground(7);

    // your desktop: every open window's top edge, as a ledge made of its own app's icon, laid
    // out like the screen (left to right, higher on screen = higher up); stars on the ledges
    const scr = s.assets.screens[0];
    const wins = scr ? s.assets.windows.filter((w) => w.layer === 0 && w.width > 160 && w.height > 100 && w.x > -w.width && w.x < scr.width).slice(0, 12) : [];
    if (wins.length && scr) {
      this.checkpoints.push({ x: Math.max(1, c - 1), y: h + 1, name: s.zh ? "你的桌面" : "Your desktop" });
      const span = 34, sx = span / scr.width;
      const byApp = new Map(apps.map((a) => [a.bundleId ?? a.id, a]));
      const x0 = c;
      ground(span);
      // a jump reaches two rows up: each ledge is at most two above the highest one before it
      let reach = h + 2;
      for (const w of [...wins].sort((a, b) => a.x - b.x)) {
        const app = (w.bundleId && byApp.get(w.bundleId)) || apps.find((a) => a.name === w.app) || next();
        const cl = x0 + Math.max(0, Math.round(w.x * sx)), cr = Math.min(x0 + span - 1, x0 + Math.round((w.x + w.width) * sx) - 1);
        const want = h + 2 + Math.round((1 - w.y / scr.height) * 4);
        const r = Math.min(want, reach);
        let placed = 0;
        for (let k = cl; k <= Math.min(cr, cl + 6); k++) if (!this.blocks.has(this.key(k, r)) && !this.blocks.has(this.key(k, r - 1))) { this.put(k, r, app); placed++; }
        if (placed) {
          this.coin(cl + placed / 2 - 0.5, r + 1.4);
          reach = Math.max(reach, r + 2);
          // the window itself hangs under its ledge, when the saver may see it
          const shot = s.assets.windowShots.get(w.id);
          if (shot) {
            const width = placed, height = Math.min(width / shot.aspect, r - h + 0.4);
            const pane = new THREE.Mesh(new THREE.PlaneGeometry(width, height), new THREE.MeshBasicMaterial({ map: shot.tex, toneMapped: false, transparent: true, opacity: 0.92 }));
            pane.position.set(cl + width / 2 - 0.5, r - 0.5 - height / 2, -0.7);
            this.group.add(pane);
            this.panes.push(pane);
          }
        }
      }
    }

    const segments = ["run", "gap", "stairs", "float", "bounce", "mover", "crumble", "arc", "stairs", "float", "gap"];
    for (let i = 0; i < segments.length; i++) {
      const kind = segments[(i + this.level * 3) % segments.length];
      nextBucket(c, h + 1);
      switch (kind) {
        case "run": {
          const n = 5 + Math.floor(rand() * 4);
          ground(n);
          for (let k = 0; k < 3; k++) this.coin(c - n + 1 + k * 1.5, h + 2.2);
          break;
        }
        case "gap": {
          const gap = 2 + Math.floor(rand() * 2);
          for (let k = 0; k < gap; k++) this.coin(c + k + 0.5, h + 2.6 + Math.sin((k / Math.max(1, gap - 1)) * Math.PI) * 0.8);
          c += gap;
          h = Math.max(0, Math.min(4, h + (rand() < 0.5 ? 1 : -1)));
          ground(4);
          break;
        }
        case "stairs": {
          for (let k = 0; k < 4; k++) { ledge(1, h + k); for (let d = h + k - 1; d >= h - 1; d--) this.put(c, d, next()); c++; }
          h += 3;
          ground(3);
          this.coin(c - 1, h + 2);
          h = Math.max(0, h);
          break;
        }
        case "float": {
          const base = h;
          for (let k = 0; k < 3; k++) {
            c += 2;
            const y = base + 1 + (k % 2) * 2;
            ledge(2, y);
            this.coin(c + 0.5, y + 1.6);
            c += 2;
          }
          c += 1;
          h = base;
          ground(4);
          break;
        }
        case "bounce": {
          const games = apps.filter((a) => (a.category ?? "").includes("games"));
          const springApp = games.length ? games[Math.floor(rand() * games.length)] : next();
          ground(2);
          this.put(c, h, springApp, "bounce"); this.put(c, h - 1, next()); c++;
          ground(1);
          // a wall only a bounce clears
          for (let y = h + 1; y <= h + 5; y++) this.put(c, y, next());
          ground(2);
          for (let k = 0; k < 3; k++) this.coin(c - 2.5, h + 4 + k);
          ground(3);
          break;
        }
        case "mover": {
          const w = 3, span = 7;
          const mApps = [next(), next(), next()];
          const blocks = mApps.map((a) => {
            const m = new THREE.Mesh(s.geo(s.brick, a), s.materialFor(a));
            this.group.add(m);
            return m;
          });
          this.movers.push({ blocks, apps: mApps, x0: c + w / 2 - 0.5, x1: c + span - w / 2 + 0.5, y: h, w, x: c + 1, dx: 0, phase: rand() * 6, speed: 0.55 });
          for (let k = 0; k < 3; k++) this.coin(c + 2 + k * 1.5, h + 2.4);
          c += span + 1;
          ground(4);
          break;
        }
        case "crumble": {
          c += 1;
          ledge(6, h, "crumble");
          for (let k = 0; k < 6; k += 2) this.coin(c + k + 0.5, h + 1.8);
          c += 7;
          ground(4);
          break;
        }
        case "arc": {
          ground(3);
          const gap = 3;
          for (let k = 0; k <= 4; k++) this.coin(c - 0.5 + (k / 4) * (gap + 1), h + 1.6 + Math.sin((k / 4) * Math.PI) * 1.6);
          c += gap;
          ground(5);
          break;
        }
      }
    }
    // the goal: the Trash
    nextBucket(c, h + 1);
    ground(8);
    const trash = new THREE.Mesh(s.propGeo(s.assets.prop("trash")), s.propMat);
    trash.scale.setScalar(2.6);
    this.goal = { x: c - 3, y: h + 1.85, mesh: trash };
    trash.position.set(this.goal.x, this.goal.y, 0);
    this.group.add(trash);

    // fly the blocks in from where the drifting icons were
    const r2 = rng(5);
    const seen = new Set<string>();
    for (const b of this.blockList) {
      const prev = !seen.has(b.app.id) ? from.get(b.app.id) : undefined;
      seen.add(b.app.id);
      const to: Pose = { pos: b.mesh.position.clone(), quat: new THREE.Quaternion() };
      if (prev) this.flights.push(new Flight(b.mesh, prev, to, 0.75, r2() * 0.15, 1.2));
      else if (b.c < 30) this.flights.push(new Flight(b.mesh, { pos: to.pos.clone().add(new THREE.Vector3(0, -9 - r2() * 4, -2)), quat: new THREE.Quaternion().setFromEuler(new THREE.Euler(r2() * 3, r2() * 3, 0)) }, to, 0.6, 0.05 + b.c * 0.012, 0));
    }
  }

  // ---------------------------------------------------------------------------- mode

  enter(from: Map<string, Pose>) {
    this.s.scene.add(this.group);
    this.group.add(this.hero);
    this.reset(from);
  }

  private reset(from: Map<string, Pose>) {
    for (const b of this.blockList) this.group.remove(b.mesh);
    for (const m of this.movers) for (const b of m.blocks) this.group.remove(b);
    for (const c of this.coins) this.group.remove(c.mesh);
    if (this.goal.mesh) this.group.remove(this.goal.mesh);
    for (const p of this.panes) { this.group.remove(p); p.geometry.dispose(); (p.material as THREE.Material).dispose(); }
    this.panes = [];
    this.blocks.clear(); this.blockList = []; this.movers = []; this.coins = []; this.flights = []; this.checkpoints = []; this.labels = [];
    this.build(from);
    this.time = 0; this.stars = 0; this.won = -1; this.dead = -1; this.started = -1; this.seg = -1;
    this.ready = false;
    this.respawn(0);
    this.p.y += 4;
    this.cam.set(this.p.x + 3, 2, 0);
    this.hero.visible = true;
    this.hero.scale.setScalar(1);
  }

  exit(): Map<string, Pose> {
    const out = new Map<string, Pose>();
    for (const b of this.blockList) if (!out.has(b.app.id)) out.set(b.app.id, { pos: b.mesh.position.clone(), quat: b.mesh.quaternion.clone() });
    this.s.scene.remove(this.group);
    this.group.clear();
    this.blocks.clear(); this.blockList = []; this.movers = []; this.coins = []; this.flights = [];
    this.keys.clear();
    return out;
  }

  private respawn(i: number) {
    const cp = this.checkpoints[Math.max(0, Math.min(i, this.checkpoints.length - 1))] ?? { x: 1, y: 1 };
    Object.assign(this.p, { x: cp.x, y: cp.y + 0.5, vx: 0, vy: 0, ground: false, coyote: 0, buffer: 0, standing: null });
  }

  private say(text: string, secs: number) { this.toast = { text, until: this.time + secs }; }
  get banner(): string | null { return this.toast && this.toast.until > this.time ? this.toast.text : null; }
  /** floating app names over headbutted blocks (screen projection is the overlay's job) */
  get floating(): Label[] { return this.labels.filter((l) => l.until > this.time); }

  status() {
    const s = this.s;
    const t = this.started < 0 ? 0 : (this.won >= 0 ? this.won : this.time) - this.started;
    const mm = Math.floor(t / 60), ss = Math.floor(t % 60).toString().padStart(2, "0");
    return `${s.t("Stars")} ${this.stars}/${this.coins.length}  ·  ${s.t("Time")} ${mm}:${ss}`;
  }

  private solid(c: number, r: number): Block | null {
    const b = this.blocks.get(this.key(c, r));
    return b && !b.fallen ? b : null;
  }

  // ---------------------------------------------------------------------------- simulation

  step(dt: number) {
    this.time += dt;
    if (this.flights.length) {
      this.flights = this.flights.filter((f) => !f.step(dt));
      if (!this.flights.length) this.ready = true;
    } else this.ready = true;
    const n = Math.max(1, Math.ceil(dt / (1 / 120)));
    for (let i = 0; i < n; i++) this.sim(dt / n);
    this.animate(dt);
    this.camera(dt);
  }

  private sim(dt: number) {
    const p = this.p;
    // movers first (they carry whoever stands on them)
    for (const m of this.movers) {
      m.phase += dt * m.speed;
      const x = m.x0 + (m.x1 - m.x0) * (0.5 - 0.5 * Math.cos(m.phase));
      m.dx = x - m.x;
      m.x = x;
    }
    if (!this.ready || this.won >= 0) return;
    if (this.dead >= 0) {
      if (this.time - this.dead > 0.8) {
        this.dead = -1;
        let i = 0;
        for (let k = 0; k < this.checkpoints.length; k++) if (this.checkpoints[k].x <= p.x + 0.5) i = k;
        this.respawn(i);
      }
      return;
    }
    const left = this.keys.has("ArrowLeft") || this.keys.has("a") || this.keys.has("A");
    const right = this.keys.has("ArrowRight") || this.keys.has("d") || this.keys.has("D");
    const dir = (right ? 1 : 0) - (left ? 1 : 0);
    if (dir && this.started < 0) this.started = this.time;
    if (dir) p.facing = dir;
    const acc = p.ground ? ACC : AIR;
    if (dir) p.vx += dir * acc * dt;
    else if (p.ground) p.vx -= Math.sign(p.vx) * Math.min(Math.abs(p.vx), FRICTION * dt);
    p.vx = Math.max(-RUN, Math.min(RUN, p.vx));
    p.coyote = p.ground ? COYOTE : Math.max(0, p.coyote - dt);
    p.buffer = Math.max(0, p.buffer - dt);
    if (p.buffer > 0 && p.coyote > 0) {
      p.vy = JUMP; p.buffer = 0; p.coyote = 0; p.ground = false; p.standing = null; p.ownJump = true;
      p.squash = -0.25;
      sfx("Pop", 0.18, 40);
    }
    // a short hop when the jump key is let go early (your own jumps only, not a bounce's launch)
    if (p.ownJump && !this.jumpHeld && p.vy > 4) p.vy *= Math.pow(0.0008, dt);
    p.vy = Math.max(-MAX_FALL, p.vy - G * dt);
    if (p.standing) p.x += p.standing.dx;

    // x
    p.x += p.vx * dt;
    for (const b of this.overlapping()) {
      if (p.vx > 0) p.x = b.c - 0.5 - HW - 1e-4; else if (p.vx < 0) p.x = b.c + 0.5 + HW + 1e-4;
      p.vx = 0;
    }
    // y
    const prevBottom = p.y - HH;
    p.y += p.vy * dt;
    const wasGround = p.ground;
    p.ground = false;
    p.standing = null;
    const landed: Block[] = [];
    for (const b of this.overlapping()) {
      if (p.vy <= 0) {
        p.y = b.r + 0.5 + HH + 1e-4;
        landed.push(b);
      } else {
        p.y = b.r - 0.5 - HH - 1e-4;
        p.vy = 0;
        this.headbutt(b);
      }
    }
    // standing across two blocks: a bounce block under either foot wins (checked last, so the
    // other block's landing cannot cancel it)
    if (landed.length) {
      const fall = p.vy;
      for (const b of landed) if (b.kind !== "bounce") { p.vy = fall; this.land(b, wasGround); }
      const spring = landed.find((b) => b.kind === "bounce");
      if (spring) this.land(spring, wasGround);
    }
    for (const m of this.movers) {
      const top = m.y + 0.5;
      if (p.vy <= 0 && prevBottom >= top - 0.06 && p.y - HH < top && Math.abs(p.x - m.x) < m.w / 2 + HW - 0.05) {
        p.y = top + HH;
        if (p.vy < -6) p.squash = 0.2;
        p.vy = 0; p.ground = true; p.standing = m;
      }
    }
    // stars, the goal, falling out
    for (const c of this.coins) {
      if (!c.taken && Math.abs(c.x - p.x) < 0.55 && Math.abs(c.y - p.y) < 0.65) {
        c.taken = true;
        this.stars++;
        sfx("Tink", 0.45, 30);
      }
    }
    if (Math.abs(p.x - this.goal.x) < 1.0 && Math.abs(p.y - this.goal.y) < 1.4) this.win();
    if (p.y < -9) {
      this.dead = this.time;
      sfx("Basso", 0.3);
    }
    // segment names
    let seg = 0;
    for (let k = 0; k < this.checkpoints.length; k++) if (this.checkpoints[k].x <= p.x) seg = k;
    if (seg !== this.seg) {
      this.seg = seg;
      if (seg > 0 || this.started < 0) this.say(this.checkpoints[seg].name, 1.8);
    }
  }

  private *overlapping(): Generator<Block> {
    const p = this.p;
    const c0 = Math.floor(p.x - HW + 0.5), c1 = Math.floor(p.x + HW + 0.5 - 1e-6);
    const r0 = Math.floor(p.y - HH + 0.5), r1 = Math.floor(p.y + HH + 0.5 - 1e-6);
    for (let c = c0; c <= c1; c++) for (let r = r0; r <= r1; r++) {
      const b = this.solid(c, r);
      if (b) yield b;
    }
  }

  private land(b: Block, wasGround: boolean) {
    const p = this.p;
    if (b.kind === "bounce") {
      p.vy = BOUNCE;
      p.ownJump = false;
      p.squash = -0.35;
      b.bumpV = -5;
      sfx("Bottle", 0.45, 80);
      return;
    }
    if (!wasGround && p.vy < -8) { p.squash = 0.22; b.bumpV = -2.4; }
    p.vy = 0;
    p.ground = true;
    if (b.kind === "crumble" && b.crumbleAt < 0) b.crumbleAt = this.time + 0.38;
  }

  private headbutt(b: Block) {
    b.bumpV = 6;
    sfx("Funk", 0.25, 120);
    this.labels.push({ text: b.app.name, x: b.c, y: b.r + 1.1, until: this.time + 1.4 });
  }

  private win() {
    this.won = this.time;
    sfx("finder/move to trash", 0.8);
    this.say(this.s.t("You emptied the Trash!"), 3);
    if (this.goal.mesh && this.s.assets.hasProp("trashFull")) this.goal.mesh.geometry = this.s.propGeo(this.s.assets.prop("trashFull"));
  }

  private animate(dt: number) {
    const p = this.p, t = this.time;
    for (const b of this.blockList) {
      if (b.crumbleAt >= 0 && !b.fallen) {
        if (t >= b.crumbleAt) { b.fallen = true; b.fallV = 0; b.fallY = 0; b.backAt = t + 4.5; sfx("dock/poof item off dock", 0.35, 90); }
        else b.mesh.position.x = b.c + Math.sin(t * 70) * 0.04;
      }
      if (b.fallen) {
        b.fallV -= 30 * dt;
        b.fallY += b.fallV * dt;
        b.mesh.position.set(b.c, b.r + b.fallY, 0);
        b.mesh.rotation.z += dt * 2;
        b.mesh.visible = b.fallY > -14;
        if (t > b.backAt && Math.abs(p.x - b.c) > 1.5) {
          b.fallen = false; b.crumbleAt = -1; b.mesh.visible = true; b.mesh.rotation.set(0, 0, 0);
        }
        continue;
      }
      if (b.bump !== 0 || b.bumpV !== 0) {
        // a damped spring back to rest
        b.bumpV += (-b.bump * 220 - b.bumpV * 14) * dt;
        b.bump += b.bumpV * dt;
        if (Math.abs(b.bump) < 1e-3 && Math.abs(b.bumpV) < 1e-2) { b.bump = 0; b.bumpV = 0; }
      }
      if (!this.flights.length) b.mesh.position.set(b.crumbleAt >= 0 ? b.mesh.position.x : b.c, b.r + b.bump * 0.06, 0);
    }
    for (const m of this.movers) m.blocks.forEach((mesh, i) => mesh.position.set(m.x + (i - (m.w - 1) / 2), m.y, 0));
    for (const c of this.coins) {
      c.spin += dt * 3;
      c.mesh.rotation.y = c.spin;
      c.mesh.position.y = c.y + Math.sin(c.spin * 0.7) * 0.08;
      if (c.taken) {
        c.mesh.scale.multiplyScalar(Math.exp(-dt * 10));
        c.mesh.position.y += dt * 3;
        c.mesh.visible = c.mesh.scale.x > 0.02;
      }
    }
    if (this.goal.mesh) this.goal.mesh.position.y = this.goal.y + Math.sin(t * 1.6) * 0.06;
    // the hero: squash and stretch, lean into the run, face where it goes
    p.squash += (0 - p.squash) * (1 - Math.exp(-dt * 10));
    const stretch = p.ground ? p.squash : Math.max(-0.2, Math.min(0.2, -p.vy * 0.012)) + p.squash;
    const h = this.hero;
    if (this.won >= 0) {
      const k = Math.min(1, (t - this.won) / 0.7);
      h.position.lerp(new THREE.Vector3(this.goal.x, this.goal.y + 0.2, 0.3), 1 - Math.exp(-dt * 8));
      h.scale.setScalar(Math.max(0.01, 1 - k));
      h.rotation.z += dt * 10;
      if (t - this.won > 3.2) { this.level++; this.reset(new Map()); }
      return;
    }
    h.visible = this.dead < 0 || Math.floor((t - this.dead) * 12) % 2 === 0;
    h.position.set(p.x, p.y + 0.05, 0.1);
    h.scale.set(p.facing * (1 + stretch * 0.5) * 1.2, (1 - stretch) * 1.2, 1.2);
    h.rotation.set(0, 0, -p.vx * 0.022 * (p.ground ? 1 : 0.5));
  }

  private camera(dt: number) {
    const s = this.s, cam = s.camera, p = this.p;
    const goal = new THREE.Vector3(p.x + p.facing * 2.2, Math.max(1.6, p.y + 1.2), 0);
    this.cam.lerp(goal, 1 - Math.exp(-dt * 3.2));
    cam.fov = 38;
    cam.position.set(this.cam.x, this.cam.y + 1.0, 17);
    cam.lookAt(this.cam.x, this.cam.y - 0.3, 0);
    cam.updateProjectionMatrix();
    s.fitBackdrop(70, 0.5, 0.15);
    // parallax: the desktop picture slides a little as you go
    s.backdrop.position.x -= this.cam.x * 0.04;
  }

  // ---------------------------------------------------------------------------- input

  input(e: Input) {
    if (e.kind === "key") {
      if (e.key === " " || e.key === "ArrowUp" || e.key === "w" || e.key === "W") {
        if (!e.repeat) { this.p.buffer = BUFFER; this.jumpHeld = true; if (this.started < 0) this.started = this.time; }
      } else if (e.key === "r" || e.key === "R") {
        if (!e.repeat) this.reset(new Map());
      } else this.keys.add(e.key);
    } else if (e.kind === "keyup") {
      if (e.key === " " || e.key === "ArrowUp" || e.key === "w" || e.key === "W") this.jumpHeld = false;
      this.keys.delete(e.key);
    } else if (e.kind === "focus" && !e.on) {
      this.keys.clear(); this.jumpHeld = false;
    }
  }

  /** test hook: press keys for a while */
  hold(keys: string[], on: boolean) {
    for (const k of keys) {
      if (k === " ") { if (on) { this.p.buffer = BUFFER; this.jumpHeld = true; } else this.jumpHeld = false; }
      else if (on) this.keys.add(k); else this.keys.delete(k);
    }
  }
  get player() { return { ...this.p }; }
}
