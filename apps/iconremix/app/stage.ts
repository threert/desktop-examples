// The shared stage: renderer, camera, light, the desktop picture as backdrop and as the light the
// icons reflect, the icon materials and a geometry cache, the pointer, and the strings.
import * as THREE from "three/webgpu";
import RAPIER from "@dimforge/rapier3d-compat";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import type { Assets } from "./assets.ts";
import { cellOf } from "./assets.ts";
import type { Hud } from "./hud.ts";
import { iconGeometry, iconMaterial, makeShape, type TileShape } from "./tiles.ts";
import type { OSApp } from "../../../vendor/ThreeRT/runtime/js/os.ts";
import type { Input } from "./host.ts";

export type ModeName = "drift" | "knock" | "hop" | "blast";

export interface Pose { pos: THREE.Vector3; quat: THREE.Quaternion }

export interface Mode {
  readonly name: ModeName;
  /** frame cap while resting / while being played with */
  readonly fps: number;
  /** set up; `from` holds where each app's icon was in the previous mode (by app id) */
  enter(from: Map<string, Pose>): void;
  /** tear down; return where each app's icon is now */
  exit(): Map<string, Pose>;
  step(dt: number, t: number): void;
  input(e: Input): void;
  /** one-line status for the overlay ("" for none) */
  status(): string;
}

const ZH: Record<string, string> = {
  "Drift": "漂浮", "Knock 'em down": "砸罐子", "Hop": "跳一跳", "Leave": "退出",
  "drag icons · click to ripple": "拖动图标 · 点一下泛起涟漪",
  "click to throw": "点击投球", "arrows / space": "方向键 / 空格", "back to drift": "回到漂浮",
  "Round": "第", "round": "轮", "Throws": "投掷", "Down": "倒下", "Cleared in": "清台用了", "throws": "球",
  "Best": "最佳", "Get ready": "准备", "Stars": "星星", "Time": "用时",
  "You emptied the Trash!": "倒进废纸篓啦！", "Next level": "下一关", "apps": "个应用",
  "Your Mac, remixed": "你的 Mac，重新混音", "Press any arrow key to hop": "按方向键开始跳跃",
  "Blast": "引爆", "click or space to blast · poke the heap": "点击或空格引爆 · 戳一戳这堆图标",
};

export class Stage {
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly tile: TileShape;
  readonly brick: TileShape;
  readonly mat: THREE.MeshPhysicalMaterial | THREE.MeshStandardMaterial;
  /** running apps: the same icon, lit from within */
  readonly glowMat: THREE.MeshPhysicalMaterial | THREE.MeshStandardMaterial;
  readonly propMat: THREE.MeshBasicMaterial;
  readonly backdrop: THREE.Mesh;
  readonly backdropMat: THREE.MeshBasicMaterial;
  /** the screen as it was (assets.desktop), filling the view exactly, for the opening dissolve */
  readonly screenPlane: THREE.Mesh;
  readonly screenMat: THREE.MeshBasicMaterial;
  readonly key: THREE.DirectionalLight;
  readonly rim: THREE.DirectionalLight;
  readonly raycaster = new THREE.Raycaster();
  readonly pointer = { x: -1, y: -1, in: false, down: false, movedAt: -1e9, vx: 0, vy: 0 };
  readonly zh: boolean;
  private geos = new Map<string, THREE.BufferGeometry>();
  private propGeos = new Map<number, THREE.BufferGeometry>();

  constructor(
    readonly renderer: THREE.WebGPURenderer,
    readonly assets: Assets,
    readonly hud: Hud,
    readonly R: typeof RAPIER,
    public W: number,
    public H: number,
    locale: string,
  ) {
    this.zh = locale.toLowerCase().startsWith("zh");
    this.camera = new THREE.PerspectiveCamera(35, W / H, 0.1, 400);
    this.tile = makeShape(1, 0.16);
    this.brick = makeShape(0.92, 0.92);
    const map = assets.tex ?? new THREE.Texture();
    this.mat = iconMaterial(map);
    this.glowMat = iconMaterial(map);
    this.glowMat.emissive = new THREE.Color(0xffffff);
    this.glowMat.emissiveMap = map;
    this.glowMat.emissiveIntensity = 0.32;
    this.propMat = new THREE.MeshBasicMaterial({ map: assets.propsTex ?? null, transparent: true, alphaTest: 0.08, side: THREE.DoubleSide, depthWrite: true });

    // light: the desktop picture all round (reflections), a soft key, a rim in the accent colour
    this.scene.environment = this.environment(renderer);
    this.key = new THREE.DirectionalLight(0xfff4e8, 1.4);
    this.key.position.set(-6, 9, 12);
    this.rim = new THREE.DirectionalLight(assets.accent, 1.6);
    this.rim.position.set(8, -4, -10);
    this.scene.add(this.key, this.rim, new THREE.HemisphereLight(0xffffff, 0x404858, 0.35));

    // the backdrop: the desktop picture, far behind, covering the view (fill colour without one)
    this.backdropMat = new THREE.MeshBasicMaterial({ map: assets.wallpaper, color: 0xffffff, depthWrite: false, fog: false });
    if (!assets.wallpaper) this.backdropMat.color.copy(assets.fill);
    this.backdrop = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.backdropMat);
    this.backdrop.renderOrder = -10;
    this.backdrop.frustumCulled = false;
    this.scene.add(this.backdrop);
    // untouched by tone mapping, so its first frame looks exactly like the screen it covers
    this.screenMat = new THREE.MeshBasicMaterial({ map: assets.desktop, transparent: true, opacity: 0, depthWrite: false, depthTest: false, toneMapped: false, fog: false });
    this.screenPlane = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.screenMat);
    this.screenPlane.renderOrder = -9;
    this.screenPlane.frustumCulled = false;
    this.screenPlane.visible = false;
    this.scene.add(this.screenPlane);
  }

  t(s: string): string { return this.zh ? (ZH[s] ?? s) : s; }

  /** A prefiltered environment from the desktop picture on a sphere plus two soft boxes. */
  private environment(renderer: THREE.WebGPURenderer): THREE.Texture {
    const pmrem = new THREE.PMREMGenerator(renderer);
    let tex: THREE.Texture;
    if (this.assets.wallpaper) {
      const env = new THREE.Scene();
      const sphere = new THREE.Mesh(new THREE.SphereGeometry(20, 48, 24), new THREE.MeshBasicMaterial({ map: this.assets.wallpaper, side: THREE.BackSide }));
      env.add(sphere);
      const box = (w: number, h: number, c: THREE.ColorRepresentation, k: number, p: [number, number, number]) => {
        const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(c).multiplyScalar(k), side: THREE.DoubleSide }));
        m.position.set(...p);
        m.lookAt(0, 0, 0);
        env.add(m);
      };
      box(14, 6, 0xffffff, 3.2, [0, 16, 6]);      // overhead soft box: the clear-coat highlight
      box(6, 10, 0xffffff, 1.6, [-15, 4, 8]);     // key side
      box(6, 10, this.assets.accent, 2.2, [15, 0, -6]);
      tex = pmrem.fromScene(env as unknown as THREE.Scene, 0.035).texture;
    } else {
      tex = pmrem.fromScene(new RoomEnvironment() as unknown as THREE.Scene, 0.04).texture;
    }
    pmrem.dispose();
    return tex;
  }

  /** Size the backdrop to cover the view at distance `dist` behind the camera's target. */
  fitBackdrop(dist: number, dim: number, parallax = 0) {
    const cam = this.camera;
    const dir = new THREE.Vector3();
    cam.getWorldDirection(dir);
    const h = 2 * dist * Math.tan(THREE.MathUtils.degToRad(cam.fov / 2)) * 1.08;
    const w = h * cam.aspect;
    const a = this.assets.wallAspect;
    const [bw, bh] = w / h > a ? [w, w / a] : [h * a, h];
    this.backdrop.scale.set(bw * (1 + parallax), bh * (1 + parallax), 1);
    this.backdrop.position.copy(cam.position).addScaledVector(dir, dist);
    this.backdrop.quaternion.copy(cam.quaternion);
    this.backdropMat.color.setScalar(dim);
    if (!this.assets.wallpaper) this.backdropMat.color.copy(this.assets.fill).multiplyScalar(dim);
  }

  /** Show the screen still at `opacity` (0 hides it), filling the view exactly. */
  showScreen(opacity: number) {
    const on = !!this.assets.desktop && opacity > 0.003;
    this.screenPlane.visible = on;
    if (!on) return;
    const cam = this.camera, dist = 40;
    const dir = new THREE.Vector3();
    cam.getWorldDirection(dir);
    const h = 2 * dist * Math.tan(THREE.MathUtils.degToRad(cam.fov / 2));
    this.screenPlane.scale.set(h * cam.aspect, h, 1);
    this.screenPlane.position.copy(cam.position).addScaledVector(dir, dist);
    this.screenPlane.quaternion.copy(cam.quaternion);
    this.screenMat.opacity = opacity;
  }

  resize(W: number, H: number) {
    this.W = W; this.H = H;
    this.camera.aspect = W / H;
    this.camera.updateProjectionMatrix();
  }

  /** The icon geometry of `app` in `shape` (cached). */
  geo(shape: TileShape, app: OSApp): THREE.BufferGeometry {
    const cell = cellOf(app);
    const key = `${shape.size}:${shape.depth}:${cell}`;
    let g = this.geos.get(key);
    if (!g) {
      g = this.assets.atlas ? iconGeometry(shape, this.assets.atlas, cell) : new THREE.BoxGeometry(shape.size, shape.size, shape.depth);
      this.geos.set(key, g);
    }
    return g;
  }

  materialFor(app: OSApp) {
    return this.assets.running.has(app.id) ? this.glowMat : this.mat;
  }

  /** A flat card showing prop `i` of the props atlas (double-sided, alpha-tested). */
  propGeo(i: number): THREE.BufferGeometry {
    let g = this.propGeos.get(i);
    if (!g) {
      g = new THREE.PlaneGeometry(1, 1);
      const p = this.assets.props;
      if (p) {
        const [u0, v0, u1, v1] = p.uv(i);
        const uv = g.getAttribute("uv") as THREE.BufferAttribute;
        for (let k = 0; k < uv.count; k++) {
          uv.setXY(k, u0 + uv.getX(k) * (u1 - u0), 1 - v1 + uv.getY(k) * (v1 - v0));
        }
      }
      this.propGeos.set(i, g);
    }
    return g;
  }

  /** Pointer (css px) → normalised device coordinates. */
  ndc(x: number, y: number): THREE.Vector2 {
    return new THREE.Vector2((x / this.W) * 2 - 1, -(y / this.H) * 2 + 1);
  }

  /** Where the pointer's ray crosses the plane z = `z`. */
  planePoint(x: number, y: number, z = 0): THREE.Vector3 {
    this.raycaster.setFromCamera(this.ndc(x, y), this.camera);
    const r = this.raycaster.ray;
    const t = (z - r.origin.z) / (r.direction.z || 1e-6);
    return r.origin.clone().addScaledVector(r.direction, t);
  }

  pick(x: number, y: number, objects: THREE.Object3D[]): THREE.Intersection | null {
    this.raycaster.setFromCamera(this.ndc(x, y), this.camera);
    return this.raycaster.intersectObjects(objects, false)[0] ?? null;
  }
}

/** Seeded random numbers (mulberry32). */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const ease = {
  outCubic: (t: number) => 1 - (1 - t) ** 3,
  inOutCubic: (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2),
  outBack: (t: number) => { const c = 1.6; return 1 + (c + 1) * (t - 1) ** 3 + c * (t - 1) ** 2; },
};

/** Fly a mesh from a pose to another over `dur` seconds after `delay`. */
export class Flight {
  t = 0;
  constructor(
    readonly mesh: THREE.Object3D,
    readonly from: Pose,
    readonly to: Pose,
    readonly dur: number,
    readonly delay = 0,
    readonly arc = 0,
  ) {
    mesh.position.copy(from.pos);
    mesh.quaternion.copy(from.quat);
  }
  /** returns true when done */
  step(dt: number): boolean {
    this.t += dt;
    const k = Math.min(1, Math.max(0, (this.t - this.delay) / this.dur));
    const e = ease.inOutCubic(k);
    this.mesh.position.lerpVectors(this.from.pos, this.to.pos, e);
    this.mesh.position.y += Math.sin(Math.PI * k) * this.arc;
    this.mesh.quaternion.slerpQuaternions(this.from.quat, this.to.quat, e);
    return k >= 1;
  }
}
