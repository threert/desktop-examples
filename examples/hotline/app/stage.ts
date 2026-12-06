// The stage: renderer, camera framing, lights and environment for the room in its shell.
import * as THREE from "three/webgpu";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { buildMeshPhone } from "./meshphone.ts";
import { payphone } from "./payphone.ts";
import { buildRoom, type Room } from "./room.ts";
import type { Shell } from "./shell.ts";
import { buildRobot, type Robot } from "./robot.ts";

declare const __threertGpuCanvas: HTMLCanvasElement;

/** Window layout (logical px): the phone lives in the right part, panels in the left. */
export interface Layout { w: number; h: number; phoneW: number; panelW: number }

export function layoutFor(w: number, h: number): Layout {
  const phoneW = Math.min(w, Math.max(360, Math.round(h * 0.86)));
  return { w, h, phoneW, panelW: Math.max(0, w - phoneW) };
}

export interface Stage {
  renderer: THREE.WebGPURenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  shell: Shell;
  /** the room + robot, placed inside the shell */
  interior: THREE.Group;
  room: Room;
  robot: Robot;
  key: THREE.DirectionalLight;
  hemi: THREE.HemisphereLight;
  layout: Layout;
  resize(w: number, h: number): void;
  /** window px → NDC of the full canvas */
  ndc(x: number, y: number): THREE.Vector2;
  /** world → window px */
  project(v: THREE.Vector3): { x: number; y: number };
  setNight(k: number): void;
  /** the turntable everything stands on (yaw turns it) */
  pivot: THREE.Group;
  /** apply a view: yaw (rad, the phone turns), pitch (rad above/below the home elevation), zoom (1 = home) */
  setView(v: View): void;
  /** where a point of the phone (its own coordinates) is on screen in the home view — panels
   *  anchor to this so they don't swim while the phone turns */
  homeProject(v: THREE.Vector3): { x: number; y: number };
  /** room space → shell space (what homeProject takes) */
  roomToShell(v: THREE.Vector3): THREE.Vector3;
  /** the phone's screen rectangle in the home view */
  phoneRect: { x0: number; y0: number; x1: number; y1: number };
}

const Y_AXIS = new THREE.Vector3(0, 1, 0);

export interface View { yaw: number; pitch: number; zoom: number }
export const HOME_VIEW: View = { yaw: 0, pitch: 0, zoom: 1 };
export const VIEW_LIMITS = { pitchMin: -0.34, pitchMax: 0.85, zoomMin: 0.72, zoomMax: 1.65 };

export async function buildStage(lang: "zh" | "en", opts: { antialias?: boolean } = {}): Promise<Stage> {
  const canvas = __threertGpuCanvas;
  const renderer = new THREE.WebGPURenderer({ canvas, antialias: opts.antialias ?? true, alpha: true });
  renderer.setPixelRatio(window.devicePixelRatio || 1);
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.setClearColor(0x000000, 0);
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  await renderer.init();

  const scene = new THREE.Scene();
  scene.background = null;
  const pmrem = new THREE.PMREMGenerator(renderer);
  const env = pmrem.fromScene(new RoomEnvironment(), 0.03);
  scene.environment = env.texture;
  scene.environmentIntensity = 0.42;

  const hemi = new THREE.HemisphereLight(0xfff4e2, 0x6b4a3a, 0.8);
  scene.add(hemi);
  const key = new THREE.DirectionalLight(0xfff0dc, 3.3);
  key.position.set(-26, 52, 38);
  key.target.position.set(0, 8, 0);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.camera.left = -24; key.shadow.camera.right = 24;
  key.shadow.camera.top = 26; key.shadow.camera.bottom = -18;
  key.shadow.camera.near = 20; key.shadow.camera.far = 120;
  key.shadow.bias = -0.0006;
  key.shadow.normalBias = 0.03;
  key.shadow.radius = 3;
  scene.add(key, key.target);
  const fill = new THREE.DirectionalLight(0xffe0cc, 0.55);
  fill.position.set(30, 18, 20);
  scene.add(fill);

  const shell = await buildMeshPhone(payphone());
  const room = buildRoom(lang, shell.room);
  const robot = buildRobot();
  const interior = new THREE.Group();
  interior.add(room.group, robot.group);
  interior.position.copy(shell.interior.position);
  interior.scale.setScalar(shell.interior.scale);
  interior.rotation.y = shell.interior.yaw ?? 0;
  const pivot = new THREE.Group();
  pivot.matrixAutoUpdate = false; // composed only when the view turns (setView)
  pivot.add(shell.group, interior);
  scene.add(pivot);
  // static geometry: compose matrices once, never per frame (only these move)
  const dynamic = new Set<THREE.Object3D>([...shell.dynamic, ...room.drawers, ...room.sliders]);
  for (const root of [shell.group, room.group]) {
    root.traverse((o) => { o.updateMatrix(); o.matrixAutoUpdate = dynamic.has(o); });
  }
  interior.updateMatrix(); interior.matrixAutoUpdate = false; // the robot inside still animates
  scene.updateMatrixWorld(true);
  // framing: the shell's bounds (handset and cord included)
  const bounds = new THREE.Box3().setFromObject(pivot);
  const center = bounds.getCenter(new THREE.Vector3());
  const radius = bounds.getSize(new THREE.Vector3()).length() / 2;

  const camera = new THREE.PerspectiveCamera(26, 1, 10, 400);
  // home: front-left, ~23° above, like the photo; orbiting turns the phone (yaw) and raises or
  // lowers the camera (pitch); zooming moves in toward the room
  const HOME_TARGET = center.clone().add(new THREE.Vector3(-0.6, -0.4, 0));
  const ROOM_TARGET = shell.interior.position.clone().add(new THREE.Vector3(0, 8, 3).applyAxisAngle(Y_AXIS, shell.interior.yaw ?? 0).multiplyScalar(shell.interior.scale));
  const dir = shell.viewDir.clone().normalize();
  const AZ = Math.atan2(dir.x, dir.z), EL = Math.asin(dir.y), DIST = radius * 3.95;
  const target = new THREE.Vector3();
  const placeCamera = (cam: THREE.PerspectiveCamera, v: View) => {
    const el = EL + Math.max(VIEW_LIMITS.pitchMin, Math.min(VIEW_LIMITS.pitchMax, v.pitch));
    const z = Math.max(VIEW_LIMITS.zoomMin, Math.min(VIEW_LIMITS.zoomMax, v.zoom));
    target.lerpVectors(HOME_TARGET, ROOM_TARGET, Math.max(0, Math.min(1, (z - 1) / 0.65)));
    cam.position.set(Math.cos(el) * Math.sin(AZ), Math.sin(el), Math.cos(el) * Math.cos(AZ)).multiplyScalar(DIST / z).add(target);
    cam.lookAt(target);
    cam.updateMatrixWorld();
  };
  placeCamera(camera, HOME_VIEW);
  const homeCam = camera.clone();

  let view: View = { ...HOME_VIEW };
  const stage: Stage = {
    renderer, scene, camera, shell, interior, room, robot, key, hemi, pivot,
    phoneRect: { x0: 0, y0: 0, x1: 0, y1: 0 },
    layout: layoutFor(window.innerWidth, window.innerHeight),
    resize(w, h) {
      stage.layout = layoutFor(w, h);
      renderer.setSize(w, h, false);
      // the phone is centred in the right `phoneW` columns: a view offset into a wider image
      const { phoneW } = stage.layout;
      const fullW = 2 * (w - phoneW / 2);
      camera.aspect = fullW / h;
      camera.setViewOffset(fullW, h, 0, 0, w, h);
      camera.updateProjectionMatrix();
      homeCam.copy(camera);
      placeCamera(homeCam, HOME_VIEW);
      homeCam.updateProjectionMatrix();
      // the phone's home-view screen rectangle (its bounding box, unrotated)
      const box = new THREE.Box3();
      for (const o of [shell.group, interior]) box.union(new THREE.Box3().setFromObject(o));
      const r = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
      for (let i = 0; i < 8; i++) {
        const p = stage.homeProject(new THREE.Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z));
        r.x0 = Math.min(r.x0, p.x); r.y0 = Math.min(r.y0, p.y); r.x1 = Math.max(r.x1, p.x); r.y1 = Math.max(r.y1, p.y);
      }
      // the box's corners overshoot the rounded silhouette a little
      const sx = (r.x1 - r.x0) * 0.04, sy = (r.y1 - r.y0) * 0.04;
      stage.phoneRect = { x0: r.x0 + sx, y0: r.y0 + sy, x1: r.x1 - sx, y1: r.y1 - sy };
      stage.setView(view);
    },
    setView(v) {
      view = v;
      if (pivot.rotation.y !== v.yaw) { pivot.rotation.y = v.yaw; pivot.updateMatrix(); }
      placeCamera(camera, v);
    },
    roomToShell(v) {
      return v.clone().applyAxisAngle(Y_AXIS, shell.interior.yaw ?? 0).multiplyScalar(shell.interior.scale).add(shell.interior.position);
    },
    homeProject(v) {
      const p = v.clone().project(homeCam);
      return { x: (p.x + 1) / 2 * stage.layout.w, y: (1 - p.y) / 2 * stage.layout.h };
    },
    ndc(x, y) {
      return new THREE.Vector2((x / stage.layout.w) * 2 - 1, -(y / stage.layout.h) * 2 + 1);
    },
    project(v) {
      const p = v.clone().project(camera);
      return { x: (p.x + 1) / 2 * stage.layout.w, y: (1 - p.y) / 2 * stage.layout.h };
    },
    setNight(k) {
      // 0 = lights on, 1 = the room asleep
      hemi.intensity = 0.8 - 0.5 * k;
      key.intensity = 3.3 - 2.3 * k;
      room.lights.interior.intensity = 45 * (1 - k);
      room.sign.emissiveIntensity = 0.35 * (1 - k);
      scene.environmentIntensity = 0.42 - 0.24 * k;
    },
  };
  stage.resize(window.innerWidth, window.innerHeight);
  (renderer as any)._animation?.stop(); // see main.ts: no perpetual internal rAF loop
  return stage;
}
