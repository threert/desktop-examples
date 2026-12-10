// Ported from Pocketling by Kevin Ngo (https://x.com/kevin_t_ngo), https://github.com/kevintngo/pocketling, MIT.
//
// The toy: renderer, frame loop, input and framing. Upstream fills a browser page (a phone first)
// with the toy in front of peach paper; here the toy is a desktop pet in a transparent window just
// big enough for it, its chain and its shadow, on three's WebGPURenderer.
//
// What the desktop changes:
//  - frames: drawn only when something changed (a key, a turn, the chain, the creature's 12 fps
//    picture); upstream's idle sway rides along with those frames instead of asking for 60 a second;
//  - input (the host's __desktop_input): click the keys, hold / rub the screen; drag the body to move
//    the pet around the desktop (the window follows the pointer and the chain swings with it);
//    Option-drag, right-drag or a two-finger swipe turns the toy in the hand; A/S/D and 1/2/3 press the
//    keys once a click has given the pet the keyboard;
//  - the window clicks through everywhere but on the toy and its chain (__desktop_hit).
import {
  Euler, Group, LinearSRGBColorSpace, Matrix4, Mesh, NoToneMapping, PerspectiveCamera, Scene, Vector2, Vector3, WebGPURenderer,
  type Material, type RenderTarget,
} from 'three/webgpu';
import type { ButtonId, TouchPhase } from '../contract';
import { Sound } from './sound';
import type { DesktopPetScreen } from '../pet/index';
import { loadModel } from './assets';
import { makeProxy, type Dims, type ButtonDims } from './shape';
import { buildStudio } from './studio';
import { Shadow } from './shadow';
import { Lcd } from './lcd';
import { Post } from './post';
import { makeMaterials, shared } from './materials';
import { Chain } from './chain';
import { Rig } from './rig';

const DIST = 70;
/** the part of the toy's plane the window shows (cm): the toy, the chain swinging out to the right,
 *  and the shadow falling down and to the right */
export const REGION = { x0: -4.4, x1: 7.8, y0: -6.6, y1: 6.0 };

/** Where the window is on screen and how to move it (the host's window, or the recording's desk). */
export interface Port {
  frame(): number[] | null;
  cursor(): number[] | null;
  move(x: number, y: number): void;
  focus(): void;
  setCursor(name: string): void;
}

interface Key {
  id: ButtonId;
  dims: ButtonDims;
  mesh: Mesh;
  depth: number;
  vel: number;
  down: boolean;
  holders: Set<string>;
}

type Mode = 'key' | 'screen' | 'turn' | 'window' | 'none';
interface PointerState {
  mode: Mode;
  key?: ButtonId;
  x: number; y: number; t: number;
  vx: number; vy: number;
  /** window drags: the cursor and the window where it began (screen points) */
  c0?: number[]; f0?: number[];
}

export type Part = `key:${ButtonId}` | 'screen' | 'body' | 'chain';

const now = () => performance.now();

export class Device {
  readonly renderer: WebGPURenderer;
  readonly scene = new Scene();
  readonly camera = new PerspectiveCamera(10, 1, 30, 220);
  readonly pivot = new Group();
  post!: Post;
  private shadow!: Shadow;
  private lcd!: Lcd;
  chain!: Chain;
  dims!: Dims;
  readonly rig = new Rig();
  keys: Key[] = [];
  pet: DesktopPetScreen | null = null;
  private proxy!: (x: number, y: number, z: number) => number;
  private pointer: PointerState | null = null;
  private mods = 0;

  readonly W: number;
  readonly H: number;
  private cmPerPx = 1;
  private center = new Vector2();
  private dirty = true;
  private shadowDirty = true;
  private last = 0;
  drawn = 0;
  private rafPending = false;
  private idleTimer = 0;
  /** the window's position as the chain knows it (cm, y up) */
  private readonly win = new Vector3();
  private winKnown = false;
  private readonly devMat = new Matrix4();
  private readonly tmpMat = new Matrix4();
  /** wheel turning: the time of the last wheel event, and the velocity it gave */
  private wheel = { t: 0, vx: 0, vy: 0, on: false };
  /** frames drawn into a target (the recording's desk) instead of the window */
  output: RenderTarget | null = null;
  /** after each drawn frame (the recording's desk composites here) */
  afterRender: (() => void) | null = null;
  /** the desk around the window changed (its pointer): composite again even if the toy did not */
  deskDirty = false;
  /** render timing, for tests */
  readonly renderMs: number[] = [];
  /** what the frames cost (__desktop_stats): full renders, the two-render bakes of a resting toy,
   *  and the one-pass frames that only redraw the creature's picture on it */
  readonly counts = { full: 0, bake: 0, screen: 0, ticks: 0 };
  /** --full-frames: upstream's way (every frame a full render, no doze): for measuring */
  fullFrames = false;
  /** the pose the resting frame was baked in: anything that moves makes it stale */
  private readonly sig = new Float64Array(16 + 3 + 3);
  private readonly sigNow = new Float64Array(16 + 3 + 3);
  private readonly toToy = new Matrix4();

  /** the keys' tick (Web Audio); main.ts turns it off headless */
  readonly sound = new Sound();
  constructor(canvas: HTMLCanvasElement, readonly port: Port, W: number, H: number, dpr: number) {
    this.W = W; this.H = H;
    this.renderer = new WebGPURenderer({ canvas, antialias: false, alpha: true });
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(W, H, false);
    // the final pass tone maps and encodes itself (post.ts): nothing more on the way out
    this.renderer.outputColorSpace = LinearSRGBColorSpace;
    this.renderer.toneMapping = NoToneMapping;
    this.renderer.setClearColor(0x000000, 0);
    this.rig.sway = true;
    this.scene.add(this.pivot);
  }

  async load(buf: ArrayBuffer) {
    await this.renderer.init();
    const model = await loadModel(buf);
    const dims = (this.dims = model.dims);
    this.frameCamera();
    const env = buildStudio(this.renderer, 512);
    this.scene.environment = env;
    const mats = makeMaterials(dims.BTNS, env);
    {
      const L = shared.uLensRect.value, B = shared.uLensBox.value;
      L.set(dims.BX, dims.BY, dims.WW / 2 - 0.006, dims.WR - 0.006);
      const P = new Vector3(dims.BX, dims.BY, dims.LENS_T), cam = this.camera.position.clone();
      const R = P.clone().sub(cam).normalize().reflect(new Vector3(0, 0, 1));
      const planeZ = DIST + 12;
      const H = P.clone().addScaledVector(R, (planeZ - P.z) / R.z);
      B.set(H.x, H.y, planeZ, B.w);
    }
    this.proxy = makeProxy(dims);
    this.post = new Post(this.renderer, 4);
    this.post.setSize(Math.round(this.W * this.renderer.getPixelRatio()), Math.round(this.H * this.renderer.getPixelRatio()));
    return { model, mats };
  }

  /** the pet's screen first (its picture is the LCD's texture), then the toy around it */
  build(model: Awaited<ReturnType<typeof loadModel>>, mats: ReturnType<typeof makeMaterials>, pet: DesktopPetScreen) {
    const dims = this.dims;
    this.pet = pet;
    this.lcd = new Lcd(dims, pet.texture, pet.cells);
    this.post.attachScreen(this.lcd, dims.LCD_Z);
    const matFor: Record<string, Material> = {
      shell_front: mats.shellFront, shell_back: mats.shellBack, battery_door: mats.shellBack, bezel: mats.bezel,
      mask: mats.mask, lcd: this.lcd.material, lens: mats.lens, btn_a: mats.btnA, btn_b: mats.btnB, btn_c: mats.btnC,
    };
    for (const [name, geo] of model.parts) {
      const mesh = new Mesh(geo, matFor[name] ?? mats.zinc);
      mesh.name = name;
      if (name === 'lens') mesh.renderOrder = 10;
      this.pivot.add(mesh);
      const b = dims.BTNS.find((k) => 'btn_' + k.id === name);
      if (b) this.keys.push({ id: b.id, dims: b, mesh, depth: 0, vel: 0, down: false, holders: new Set() });
    }
    this.keys.sort((a, b) => a.id.localeCompare(b.id));
    this.shadow = new Shadow();
    this.scene.add(this.shadow.mesh);
    this.chain = new Chain(mats.chain, dims.HOLE, makeProxy(dims), 26);
    this.scene.add(this.chain.group);
    this.applyPose();
    this.readWindow();
    this.chain.reset(this.deviceMatrix(), 3);
    this.syncChain();
    this.dirty = true;
  }

  // ---------------------------------------------------------------- framing

  private frameCamera() {
    const r = REGION;
    this.cmPerPx = Math.max((r.x1 - r.x0) / this.W, (r.y1 - r.y0) / this.H);
    this.center.set((r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2);
    const cam = this.camera;
    cam.aspect = this.W / this.H;
    cam.fov = (2 * Math.atan((this.H * this.cmPerPx) / 2 / DIST) * 180) / Math.PI;
    cam.position.set(this.center.x, this.center.y, DIST);
    cam.lookAt(this.center.x, this.center.y, 0);
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
  }

  /** the window on screen, in the toy's cm (y up): what the chain swings against */
  private readWindow() {
    const f = this.port.frame();
    if (!f) return;
    const x = f[0] * this.cmPerPx, y = -f[1] * this.cmPerPx;
    if (this.winKnown && this.chain) {
      const dx = x - this.win.x, dy = y - this.win.y;
      // a jump no hand makes (another display, the window put back): carry the chain along
      if (Math.hypot(dx, dy) > 40) this.chain.shift(dx, dy);
    }
    this.win.set(x, y, 0);
    this.winKnown = true;
  }

  private deviceMatrix() {
    return this.devMat.makeTranslation(this.win.x, this.win.y, 0).multiply(this.pivot.matrixWorld);
  }

  // ---------------------------------------------------------------- frames

  start() {
    this.last = now();
    this.wake();
  }

  /** a frame soon (now, while something moves; the next pet frame otherwise) */
  wake() {
    clearTimeout(this.idleTimer);
    this.idleTimer = 0;
    if (!this.rafPending) {
      this.rafPending = true;
      requestAnimationFrame(() => this.tick());
    }
  }

  /** frames while the pet's picture is all that changes: its own 12 a second, no faster */
  private idle(ms: number) {
    if (this.rafPending || this.idleTimer) return;
    this.idleTimer = setTimeout(() => { this.idleTimer = 0; this.wake(); }, ms) as unknown as number;
  }

  private tick() {
    this.rafPending = false;
    const t = now();
    const gap = t - this.last;
    // a long gap (the Mac slept, the clock jumped): time away, as upstream counts it on return
    // (a frozen pet counts its own frozen time when it thaws)
    if (gap > 5000 && this.pet && !this.pet.frozen) this.pet.away(gap);
    const dt = Math.min(0.1, Math.max(0, gap / 1000));
    this.last = t;

    this.counts.ticks++;
    const pet0 = this.pet;
    this.rig.swayTarget = pet0 && pet0.dozing ? 0 : 1;
    let moving = this.rig.update(dt);
    if (this.wheel.on && t - this.wheel.t > 120) {
      this.wheel.on = false;
      this.rig.release(this.wheel.vx, this.wheel.vy);
      moving = true;
    }
    this.applyPose();
    const pet = this.pet;
    if (pet) {
      pet.motion(this.rig.out.roll, this.rig.out.pitch, this.rig.spin);
      // the creature's own clock is real time (a dozing pet ticks a few times a second; the toy's
      // springs above take at most 0.1 s a step, the creature and its care the whole gap)
      if (pet.update(Math.min(3.5, Math.max(0, gap / 1000)))) this.dirty = true;
      this.lcd.setBacklight(pet.backlight);
    }
    if (this.stepKeys(dt)) moving = true;
    this.readWindow();
    this.chain.step(this.deviceMatrix(), dt);
    const chainMoving = !this.chain.asleep || this.chain.motion > 0.0005;
    if (chainMoving || moving) this.syncChain();
    if (moving || chainMoving) { this.dirty = true; this.shadowDirty = true; }
    const dragging = this.pointer?.mode === 'window' || this.pointer?.mode === 'turn' || this.wheel.on;

    if (this.dirty) {
      this.dirty = false;
      const r0 = now();
      const moved = this.shadowDirty;
      if (this.shadowDirty) {
        this.shadow.update(this.renderer, this.scene);
        this.shadowDirty = false;
      }
      // a still toy (nothing moving, the sway faded out): its lit frame is baked once, then only the
      // creature's picture is redrawn on it, in the final pass (Post.finalScreen)
      const still = !this.fullFrames && !moving && !chainMoving && !dragging && this.rig.swayAmp === 0;
      const same = still && this.sameView();
      if (still && same && this.post.baked) {
        this.post.finalScreen(this.drawn, this.output);
        this.counts.screen++;
      } else if (still && this.post.bloomReady) {
        this.sig.set(this.sigNow);
        this.toToy.copy(this.pivot.matrixWorld).invert().multiply(this.camera.matrixWorld).multiply(this.camera.projectionMatrixInverse);
        this.post.bake(this.scene, this.camera, this.toToy);
        this.post.finalScreen(this.drawn, this.output);
        this.counts.bake++;
      } else {
        this.post.render(this.scene, this.camera, this.drawn, this.output, moved);
        this.counts.full++;
      }
      this.afterRender?.();
      // three's render() restarts its own rAF loop: a resting pet must not wake every vsync
      (this.renderer as unknown as { _animation?: { stop(): void } })._animation?.stop();
      this.renderMs.push(now() - r0);
      if (this.renderMs.length > 600) this.renderMs.shift();
      this.drawn++;
      this.deskDirty = false;
    } else if (this.deskDirty) {
      this.deskDirty = false;
      this.afterRender?.();
    }
    if (moving || chainMoving || dragging || this.dirty) this.wake();
    else {
      // the creature's next frame that matters (Infinity: asleep and still, nothing until a touch)
      const ms = this.pet ? this.pet.nextFrameMs() : 1000 / 12;
      if (Number.isFinite(ms)) this.idle(ms);
    }
  }

  /** the pose, the chain's place and the keys as they are now, against the baked ones */
  private sameView() {
    const v = this.sigNow;
    v.set(this.pivot.matrixWorld.elements, 0);
    const g = this.chain.group.position;
    v[16] = g.x; v[17] = g.y; v[18] = g.z;
    for (let i = 0; i < 3; i++) v[19 + i] = this.keys[i]?.mesh.position.z ?? 0;
    for (let i = 0; i < v.length; i++) if (Math.abs(v[i] - this.sig[i]) > 1e-7) return false;
    return true;
  }

  /** someone is here (a click, a key, the pointer over the pet): full frame rate, the sway back */
  attention() {
    if (!this.pet) return;
    if (this.pet.frozen) this.last = now(); // the frozen time is the pet's to count, not a long frame
    this.pet.attention();
  }

  private syncChain() {
    this.chain.sync();
    // the chain is simulated where the window is on screen; drawn relative to the toy
    this.chain.group.position.set(-this.win.x, -this.win.y, 0);
  }

  private applyPose() {
    const o = this.rig.out;
    this.pivot.rotation.copy(new Euler(o.pitch, o.yaw, o.roll, 'XYZ'));
    this.pivot.updateMatrixWorld(true);
  }

  private stepKeys(dt: number) {
    let moving = false;
    const travel = this.dims.TRAVEL;
    const steps = Math.max(1, Math.ceil(dt / (1 / 480)));
    const h = dt / steps;
    for (const k of this.keys) {
      const target = k.down ? travel : 0;
      const w = k.down ? 70 : 55, z = k.down ? 1.0 : 0.42;
      for (let i = 0; i < steps; i++) {
        k.vel += (w * w * (target - k.depth) - 2 * z * w * k.vel) * h;
        k.depth += k.vel * h;
      }
      k.mesh.position.z = -k.depth;
      const sink = (k.mesh.material as Material).userData.sink;
      if (sink) sink.value.set(k.depth, k.dims.zs);
      if (Math.abs(k.vel) > 1e-4 || Math.abs(target - k.depth) > 1e-5) moving = true;
    }
    return moving;
  }

  /** draw on the next frame */
  invalidate() { this.dirty = true; this.shadowDirty = true; this.post.baked = false; this.wake(); }

  // ---------------------------------------------------------------- input

  setKey(id: ButtonId, holder: string, down: boolean) {
    const k = this.keys.find((x) => x.id === id);
    if (!k) return;
    if (down) { k.holders.add(holder); this.attention(); } else k.holders.delete(holder);
    const isDown = k.holders.size > 0;
    if (isDown === k.down) return;
    k.down = isDown;
    // upstream starts its audio on the first touch (a browser's autoplay rule); a desktop app may
    // start it at once, so the first key press makes the context and ticks
    this.sound.start();
    this.sound.tick(isDown, id === 'b' ? 0.92 : id === 'a' ? 1.04 : 1.1);
    this.pet?.button(id, isDown);
    if (isDown) this.rig.kick(k.dims.x * 0.012, -0.02);
    this.dirty = true;
    this.wake();
  }

  private releaseAll() {
    for (const k of this.keys) { k.holders.clear(); if (k.down) this.setKey(k.id, '', false); }
    if (this.pointer?.mode === 'turn') this.rig.release(0, 0);
    if (this.pointer?.mode === 'screen') this.pet?.touch('cancel', 0.5, 0.5);
    this.pointer = null;
  }

  private setCursorFor(p: Part | null) {
    this.port.setCursor(p?.startsWith('key:') ? 'pointer' : p === 'body' || p === 'chain' ? 'grab' : 'default');
  }

  private lean(x: number, y: number) {
    this.rig.leanX = Math.max(-1, Math.min(1, (x / this.W - 0.5) * 2));
    this.rig.leanY = Math.max(-1, Math.min(1, (y / this.H - 0.5) * 2));
    this.wake();
  }

  input(kind: string, a: number, b: number, c: number, text?: string) {
    if (kind === 'down' || kind === 'up' || kind === 'move' || kind === 'near' || kind === 'wheel' || kind === 'key') this.attention();
    switch (kind) {
      case 'mods': this.mods = a; break;
      case 'move': this.onMove(a, b); break;
      case 'near': if (!this.pointer) { this.lean(a, b); this.port.setCursor('default'); } break;
      case 'leave': if (!this.pointer) { this.rig.leanX = 0; this.rig.leanY = 0; this.wake(); } break;
      case 'down': this.onDown(a, b, c); break;
      case 'up': this.onUp(a, b, 'up'); break;
      case 'wheel': this.onWheel(a, b, c); break;
      case 'key': this.onKey(a, text ?? ''); break;
      case 'focus': if (!a) this.releaseAll(); break;
      case 'visibility': this.pet?.visibility(!!a); if (a) { this.sound.resume(); this.invalidate(); } else this.sound.suspend(); break;
      case 'moved': if (this.pointer?.mode !== 'window') this.wake(); break;
    }
  }

  private onDown(x: number, y: number, button: number) {
    const part = this.pick(x, y);
    if (!part) return;
    // a click on the pet takes the keyboard (A/S/D, 1/2/3): the host's window does not by itself
    this.port.focus();
    const st: PointerState = { mode: 'none', x, y, t: now(), vx: 0, vy: 0 };
    const turn = button === 2 || (this.mods & 4) !== 0 || (this.mods & 2) !== 0;
    if (button === 0 && part.startsWith('key:')) {
      st.mode = 'key'; st.key = part.slice(4) as ButtonId;
      this.setKey(st.key, 'mouse', true);
    } else if (button === 0 && part === 'screen' && !turn) {
      st.mode = 'screen';
      const uv = this.hitScreen(x, y, true);
      this.pet?.touch('down', uv!.x, uv!.y);
      this.rig.idle = 0;
      this.wake();
    } else if (turn) {
      st.mode = 'turn';
      this.rig.grab();
      this.port.setCursor('grabbing');
    } else {
      // the body or the chain: carry the pet across the desktop
      const c0 = this.port.cursor(), f0 = this.port.frame();
      if (c0 && f0) { st.mode = 'window'; st.c0 = c0; st.f0 = f0; this.port.setCursor('grabbing'); }
    }
    this.pointer = st;
  }

  private onMove(x: number, y: number) {
    const st = this.pointer;
    if (!st) {
      this.lean(x, y);
      this.setCursorFor(this.pick(x, y));
      return;
    }
    const t = now();
    const dx = x - st.x, dy = y - st.y;
    const dtm = Math.max(1, t - st.t) / 1000;
    st.x = x; st.y = y; st.t = t;
    if (st.mode === 'turn') {
      const k = 2.7 / 320;
      this.rig.drag(dx * k, dy * k);
      const a = Math.min(1, dtm / 0.05);
      st.vx += ((dx * k) / dtm - st.vx) * a;
      st.vy += ((dy * k) / dtm - st.vy) * a;
      this.wake();
    } else if (st.mode === 'screen') {
      const uv = this.hitScreen(x, y, true);
      if (uv) this.pet?.touch('move', uv.x, uv.y);
      this.wake();
    } else if (st.mode === 'key' && st.key) {
      if (this.hitKey(x, y, 1.9) !== st.key) {
        this.setKey(st.key, 'mouse', false);
        st.mode = 'none';
      }
    } else if (st.mode === 'window') {
      const c = this.port.cursor();
      if (c && st.c0 && st.f0) this.port.move(Math.round(st.f0[0] + c[0] - st.c0[0]), Math.round(st.f0[1] + c[1] - st.c0[1]));
      this.wake();
    }
  }

  private onUp(x: number, y: number, phase: TouchPhase) {
    const st = this.pointer;
    if (!st) return;
    this.pointer = null;
    if (st.mode === 'key' && st.key) this.setKey(st.key, 'mouse', false);
    else if (st.mode === 'screen') {
      const uv = this.hitScreen(x, y, true);
      this.pet?.touch(phase, uv?.x ?? 0.5, uv?.y ?? 0.5);
    } else if (st.mode === 'turn') {
      const fresh = now() - st.t < 90;
      this.rig.release(fresh ? st.vx : 0, fresh ? st.vy : 0);
    }
    this.setCursorFor(this.pick(x, y));
    this.wake();
  }

  /** a two-finger swipe (or the wheel) turns the toy, and lets go with its speed */
  private onWheel(dx: number, dy: number, lines: number) {
    const k = (lines ? 0.5 : 1) * (2.7 / 320);
    const t = now();
    if (!this.wheel.on) { this.rig.grab(); this.wheel.on = true; this.wheel.vx = this.wheel.vy = 0; }
    const dtm = Math.max(1, t - this.wheel.t) / 1000;
    this.wheel.t = t;
    this.rig.drag(dx * k, dy * k);
    const a = Math.min(1, dtm / 0.05);
    this.wheel.vx += ((dx * k) / dtm - this.wheel.vx) * a;
    this.wheel.vy += ((dy * k) / dtm - this.wheel.vy) * a;
    this.wake();
  }

  private onKey(mods: number, text: string) {
    const [name] = text.split('\u0000');
    const key = (name ?? '').toLowerCase();
    if ((key === 'q' || key === 'w') && mods & 1) { this.pet?.save(); (globalThis as any).__native?.desktop?.quit?.(); return; }
    if (mods & 7) return;
    const map: Record<string, ButtonId> = { a: 'a', s: 'b', d: 'c', '1': 'a', '2': 'b', '3': 'c' };
    const id = map[key];
    if (!id) return;
    // the host reports key presses only: the key springs back after a finger's tap
    this.setKey(id, 'kbd', true);
    setTimeout(() => this.setKey(id, 'kbd', false), 110);
  }

  // ---------------------------------------------------------------- picking

  private project(local: Vector3) {
    const p = this.pivot.localToWorld(local.clone()).project(this.camera);
    return new Vector2((p.x * 0.5 + 0.5) * this.W, (0.5 - p.y * 0.5) * this.H);
  }

  /** a point of the toy (its cm) → window px (tests, recordings) */
  where(x: number, y: number, z: number) { return this.project(new Vector3(x, y, z)); }

  private facing() {
    const n = new Vector3(0, 0, 1).applyQuaternion(this.pivot.quaternion);
    return n.z;
  }

  hitKey(x: number, y: number, slack = 1): ButtonId | null {
    if (this.facing() < 0.3) return null;
    let best: ButtonId | null = null, bestD = Infinity;
    for (const k of this.keys) {
      const b = k.dims;
      const c = this.project(new Vector3(b.x, b.y, b.zs + 0.15));
      const edge = this.project(new Vector3(b.x + b.r, b.y, b.zs + 0.15));
      const r = Math.max(c.distanceTo(edge) * 1.15, 8) * slack;
      const d = Math.hypot(x - c.x, y - c.y) / r;
      if (d < 1 && d < bestD) { best = k.id; bestD = d; }
    }
    return best;
  }

  private ray(x: number, y: number) {
    const ndc = new Vector2((x / this.W) * 2 - 1, -((y / this.H) * 2 - 1));
    const inv = this.tmpMat.copy(this.pivot.matrixWorld).invert();
    const o = this.camera.position.clone().applyMatrix4(inv);
    const p = new Vector3(ndc.x, ndc.y, 0.5).unproject(this.camera).applyMatrix4(inv);
    return { o, d: p.sub(o).normalize() };
  }

  hitScreen(x: number, y: number, clampAlways: boolean): Vector2 | null {
    if (this.facing() < 0.2) return clampAlways ? new Vector2(0.5, 0.5) : null;
    const { o, d } = this.ray(x, y);
    if (d.z >= -1e-4) return clampAlways ? new Vector2(0.5, 0.5) : null;
    const t = (this.dims.LCD_Z - o.z) / d.z;
    const hx = o.x + d.x * t, hy = o.y + d.y * t;
    const half = this.dims.LCD_ACTIVE / 2;
    const u = (hx - (this.dims.BX - half)) / this.dims.LCD_ACTIVE;
    const v = (hy - (this.dims.BY - half)) / this.dims.LCD_ACTIVE;
    const m = 0.03;
    if (!clampAlways && (u < -m || u > 1 + m || v < -m || v > 1 + m)) return null;
    return new Vector2(Math.max(0, Math.min(1, u)), Math.max(0, Math.min(1, v)));
  }

  /** the toy's own shape (upstream's collision proxy for the chain), sphere-traced */
  hitBody(x: number, y: number): boolean {
    const { o, d } = this.ray(x, y);
    // enter the sphere that holds the toy
    const b = o.dot(d), c = o.lengthSq() - 7 * 7, h = b * b - c;
    if (h < 0) return false;
    let t = Math.max(0, -b - Math.sqrt(h));
    const tEnd = -b + Math.sqrt(h);
    for (let i = 0; i < 80 && t < tEnd; i++) {
      const s = this.proxy(o.x + d.x * t, o.y + d.y * t, o.z + d.z * t);
      if (s < 0.02) return true;
      t += Math.max(s, 0.01);
    }
    return false;
  }

  hitChain(x: number, y: number): boolean {
    const p = this.chain.o;
    const v = new Vector3();
    const rpx = (0.12 / this.cmPerPx) * 1.6 + 2;
    for (let i = 0; i < p.length; i += 3) {
      v.set(p[i] - this.win.x, p[i + 1] - this.win.y, p[i + 2]).project(this.camera);
      const sx = (v.x * 0.5 + 0.5) * this.W, sy = (0.5 - v.y * 0.5) * this.H;
      if (Math.hypot(sx - x, sy - y) < rpx) return true;
    }
    return false;
  }

  pick(x: number, y: number): Part | null {
    if (!this.chain) return null;
    const key = this.hitKey(x, y);
    if (key) return `key:${key}`;
    if (this.hitScreen(x, y, false)) return 'screen';
    if (this.hitBody(x, y)) return 'body';
    if (this.hitChain(x, y)) return 'chain';
    return null;
  }
}

export { loadModel };
