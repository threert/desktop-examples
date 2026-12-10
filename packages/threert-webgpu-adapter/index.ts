// Standalone runner for `@threert/scene` + `@threert/gameplay` apps on three.js `WebGPURenderer`
// inside ThreeRT's native `hosts/desktop` (`threert-jsc` + `threert-webgpu`).
import * as THREE from "three/webgpu";
import { RectAreaLightTexturesLib } from "three/examples/jsm/lights/RectAreaLightTexturesLib.js";
import { defineGame, installNodeHost, type GameDefinition } from "@threert/gameplay";
import { WebGpuThreeEngine } from "./engine.ts";

export { WebGpuThreeEngine } from "./engine.ts";
export { loadGlb } from "./glb.ts";

type SceneModule = (() => unknown) | GameDefinition<any>;

function stopLoop(renderer: THREE.WebGPURenderer) {
  (renderer as unknown as { _animation?: { stop(): void } })._animation?.stop();
}

interface OrbitState {
  target: THREE.Vector3;
  yaw: number;
  pitch: number;
  dist: number;
  userMoved: boolean;
}

function orbitFromCamera(cam: THREE.PerspectiveCamera): OrbitState {
  cam.updateWorldMatrix(true, false);
  const pos = new THREE.Vector3().setFromMatrixPosition(cam.matrixWorld);
  const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(
    new THREE.Quaternion().setFromRotationMatrix(cam.matrixWorld)
  );
  const dist = Math.max(1.5, Math.min(20, pos.length()));
  const target = pos.clone().addScaledVector(fwd, dist);
  const off = pos.clone().sub(target);
  return {
    target,
    yaw: Math.atan2(off.x, off.z),
    pitch: Math.asin(Math.max(-0.98, Math.min(0.98, off.y / dist))),
    dist,
    userMoved: false,
  };
}

function applyOrbit(cam: THREE.PerspectiveCamera, o: OrbitState): void {
  const cp = Math.cos(o.pitch);
  cam.position.set(
    o.target.x + Math.sin(o.yaw) * cp * o.dist,
    o.target.y + Math.sin(o.pitch) * o.dist,
    o.target.z + Math.cos(o.yaw) * cp * o.dist
  );
  cam.lookAt(o.target);
}

export async function runThreeRTApp(mod: SceneModule): Promise<void> {
  const g = globalThis as any;
  const canvas: HTMLCanvasElement = g.__threertGpuCanvas;
  const desktop = g.__native?.desktop;
  const sys = g.__native?.sys;

  // Register LTC tables so RectAreaLight shades natively in WebGPURenderer
  THREE.RectAreaLightNode.setLTC(RectAreaLightTexturesLib.init());

  let W = window.innerWidth;
  let H = window.innerHeight;
  const renderer = new THREE.WebGPURenderer({ canvas, antialias: true, alpha: false });
  renderer.setPixelRatio(window.devicePixelRatio || 1);
  renderer.setSize(W, H, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  await renderer.init();

  const engine = new WebGpuThreeEngine(renderer);
  const game = (
    typeof mod === "function" ? defineGame({ state: {}, setup: () => mod() as never, handlers: {} }) : mod
  ) as GameDefinition<unknown>;

  // Capture host messages (e.g. HUD updates) silently so hud.set() never throws
  g.__host_post = () => {};

  const node = installNodeHost(game, engine);
  const about = JSON.parse(node.describe()) as {
    handlers: string[];
    frame: boolean;
    keys: Record<string, string>;
  };

  node.setup("local");
  await engine.ready();

  // Warm one frame so frame() sets initial mood/camera/lights before first render
  node.frame(0, Date.now());
  await engine.ready();

  // Soft warm ambient bounce fill to approximate diffuse GI that path tracing computes naturally
  const hemi = new THREE.HemisphereLight(0xd8e0ee, 0x3a2d22, 22);
  engine.scene.add(hemi);

  const viewCam = new THREE.PerspectiveCamera(45, W / H, 0.05, 200);
  const syncFromSceneCam = () => {
    const sc = engine.activeCamera;
    sc.updateWorldMatrix(true, false);
    viewCam.fov = sc.fov;
    viewCam.near = sc.near;
    viewCam.far = sc.far;
    viewCam.aspect = W / H;
    viewCam.position.setFromMatrixPosition(sc.matrixWorld);
    viewCam.quaternion.setFromRotationMatrix(sc.matrixWorld);
    viewCam.updateProjectionMatrix();
  };
  syncFromSceneCam();
  let homeOrbit = orbitFromCamera(engine.activeCamera);
  let orbit: OrbitState = { ...homeOrbit, target: homeOrbit.target.clone() };
  let lastSceneCamPos = viewCam.position.clone();
  let lastSceneCamQuat = viewCam.quaternion.clone();

  const updateExposure = () => {
    const exp = engine.cameraDesc?.exposure;
    const ev100 = exp?.mode === "manual" ? exp.ev100 : 8.0;
    // Match ThreeRT physical EV100 exposure (toneMappingExposure = 2^-EV100, with subtle indoor lift for rasterization without bounce GI)
    renderer.toneMappingExposure = Math.pow(2, -ev100) * 1.45;
  };
  updateExposure();

  // Resize listener
  window.addEventListener("resize", () => {
    W = window.innerWidth;
    H = window.innerHeight;
    renderer.setSize(W, H, false);
    viewCam.aspect = W / H;
    viewCam.updateProjectionMatrix();
  });

  // Pointer orbit & click raycasting + keyboard bindings
  const raycaster = new THREE.Raycaster();
  let dragging = false;
  let downPos = { x: 0, y: 0 };
  let lastPos = { x: 0, y: 0 };
  let moved = 0;

  const keyMap = new Map<string, string>();
  for (const [k, handler] of Object.entries(about.keys ?? {})) {
    keyMap.set(k.toLowerCase(), handler);
  }

  g.__desktop_hit = () => true;
  g.__desktop_input = (kind: string, a: number, b: number, d: number, text?: string) => {
    if (kind === "key" && text) {
      const key = text.split("\0")[0];
      if (key === "Escape") {
        desktop?.quit?.();
        return;
      }
      if (key.toLowerCase() === "r") {
        orbit = { ...homeOrbit, target: homeOrbit.target.clone(), userMoved: false };
        syncFromSceneCam();
        return;
      }
      const handler = keyMap.get(key.toLowerCase());
      if (handler) {
        node.event(handler, "{}", Date.now());
      }
    } else if (kind === "down" && d === 0) {
      dragging = true;
      downPos = { x: a, y: b };
      lastPos = { x: a, y: b };
      moved = 0;
    } else if (kind === "move" && dragging) {
      const dx = a - lastPos.x;
      const dy = b - lastPos.y;
      lastPos = { x: a, y: b };
      moved += Math.hypot(dx, dy);
      if (moved > 3) {
        orbit.userMoved = true;
        orbit.yaw -= dx * 0.006;
        orbit.pitch = Math.max(-1.45, Math.min(1.45, orbit.pitch + dy * 0.006));
        applyOrbit(viewCam, orbit);
      }
    } else if (kind === "up" && d === 0) {
      const wasClick = dragging && moved <= 4;
      dragging = false;
      if (wasClick) {
        const ndc = new THREE.Vector2((downPos.x / W) * 2 - 1, -(downPos.y / H) * 2 + 1);
        raycaster.setFromCamera(ndc, viewCam);
        const hits = raycaster.intersectObjects(engine.scene.children, true);
        for (const h of hits) {
          let cur: THREE.Object3D | null = h.object;
          let targetName: string | null = null;
          while (cur) {
            if (cur.userData?.threertName) {
              targetName = cur.userData.threertName;
              break;
            }
            cur = cur.parent;
          }
          if (targetName) {
            node.event("click", JSON.stringify({ target: targetName }), Date.now());
            break;
          }
        }
      }
    } else if (kind === "wheel") {
      orbit.userMoved = true;
      orbit.dist = Math.max(1.2, Math.min(30, orbit.dist * Math.exp(-b * 0.002)));
      applyOrbit(viewCam, orbit);
    }
  };

  let lastT = performance.now();
  let frameCount = 0;

  const tick = (now: number) => {
    const dt = Math.min(0.1, Math.max(0, (now - lastT) / 1000));
    lastT = now;

    node.frame(dt, Date.now());
    updateExposure();

    // If the game switched cameras (e.g. pressing V), follow the new camera automatically
    const sc = engine.activeCamera;
    sc.updateWorldMatrix(true, false);
    const curPos = new THREE.Vector3().setFromMatrixPosition(sc.matrixWorld);
    const curQuat = new THREE.Quaternion().setFromRotationMatrix(sc.matrixWorld);
    if (curPos.distanceToSquared(lastSceneCamPos) > 1e-6 || curQuat.angleTo(lastSceneCamQuat) > 1e-4) {
      lastSceneCamPos.copy(curPos);
      lastSceneCamQuat.copy(curQuat);
      homeOrbit = orbitFromCamera(sc);
      orbit = { ...homeOrbit, target: homeOrbit.target.clone(), userMoved: false };
      syncFromSceneCam();
    } else if (!orbit.userMoved) {
      syncFromSceneCam();
    }

    renderer.render(engine.scene, viewCam);
    stopLoop(renderer);
    frameCount++;
    if (frameCount === 2) {
      engine.disposeBitmaps();
    }
    requestAnimationFrame(tick);
  };

  requestAnimationFrame(tick);

  // Suppress unused variable warning for sys
  void sys;
}
