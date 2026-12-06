// ThreeRT Helmet: the glTF DamagedHelmet as a desktop pet, floating over a small display stand.
// Full PBR (base colour, metal/roughness, normal, occlusion and emissive maps) under image-based
// light from a prefiltered studio environment.
//
//   drag the helmet: turn it (let go mid-swipe and it keeps turning)
//   drag the stand: move the pet          double-click / Space: showcase spin
//   click: the visor flashes              hover: it looks at the cursor; the close button shows
//
// Frames are drawn only while something moves: a resting helmet costs no frames at all. Every
// transparent pixel clicks through to the desktop (the host asks `__desktop_hit`).
import * as THREE from "three/webgpu";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { canvas, desktop, sys } from "./desktop.ts";
import { loadGlb } from "./glb.ts";
import { HitMask } from "./hitmask.ts";

const info = desktop.info();
/** measurement mode (bench/measure.mjs): "idle" rests, "spin" turns non-stop; input is ignored */
const bench = info.bench ?? null;
const now = () => performance.now();
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
const damp = (a: number, b: number, rate: number, dt: number) => b + (a - b) * Math.exp(-rate * dt);

/** three r187's WebGPURenderer.render() (re)starts an internal requestAnimationFrame loop that
 *  never ends: a resting pet would wake every vsync forever. Its per-frame bookkeeping already
 *  ran inside render(); stop it, so frames happen only when the app asks for them. */
function stopLoop(renderer: THREE.WebGPURenderer) {
  (renderer as unknown as { _animation?: { stop(): void } })._animation?.stop();
}

interface Saved { yaw: number; pitch: number }
const SPIN = 0.9; // showcase spin, rad/s
const REST: Saved = { yaw: -0.55, pitch: 0.06 };

function loadSaved(): Saved {
  try {
    const s = JSON.parse(desktop.readConfig() ?? "null");
    if (s && Number.isFinite(s.yaw) && Number.isFinite(s.pitch)) return { yaw: s.yaw, pitch: clamp(s.pitch, -0.5, 0.6) };
  } catch { /* fresh start */ }
  return { ...REST };
}

async function main() {
  const W = window.innerWidth, H = window.innerHeight;
  const renderer = new THREE.WebGPURenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(window.devicePixelRatio || 1);
  renderer.setSize(W, H, false);
  renderer.setClearColor(0x000000, 0);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  await renderer.init();

  // ---- light: a prefiltered studio for the reflections, plus a soft key for the dents
  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  pmrem.dispose();
  stopLoop(renderer);
  const key = new THREE.DirectionalLight(0xfff0dd, 1.1);
  key.position.set(-2.5, 3, 3);
  scene.add(key);

  // ---- the helmet, centred, its largest side 2 units
  const t0 = now();
  const buf = desktop.readBinary("DamagedHelmet.glb");
  if (!buf) throw new Error("DamagedHelmet.glb missing from the resources");
  const glb = await loadGlb(buf);
  const tLoad = now() - t0;
  const model = glb.scene;
  const box = new THREE.Box3().setFromObject(model);
  const size = box.getSize(new THREE.Vector3());
  const unit = 2 / Math.max(size.x, size.y, size.z);
  model.position.sub(box.getCenter(new THREE.Vector3())).multiplyScalar(unit);
  model.scale.multiplyScalar(unit);
  const visor = glb.materials[0];
  const turn = new THREE.Group(); // the user's orientation + the look at the cursor
  turn.add(model);
  const float = new THREE.Group(); // hovering above the stand
  float.add(turn);
  const FLOAT_Y = 0.28; // the helmet's centre, a hand's breadth above the stand
  float.position.y = FLOAT_Y;
  scene.add(float);

  // ---- the stand: a dark brushed puck with a glowing rim
  const stand = new THREE.Group();
  const puck = new THREE.Mesh(new THREE.CylinderGeometry(0.74, 0.82, 0.13, 64), new THREE.MeshStandardMaterial({ color: 0x24272d, metalness: 1, roughness: 0.32 }));
  const top = new THREE.Mesh(new THREE.CylinderGeometry(0.66, 0.66, 0.012, 64), new THREE.MeshStandardMaterial({ color: 0x0d0f12, metalness: 0.6, roughness: 0.18 }));
  top.position.y = 0.068;
  const rimMat = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: new THREE.Color(0x56c8ff), emissiveIntensity: 1.6 });
  const rim = new THREE.Mesh(new THREE.TorusGeometry(0.70, 0.012, 8, 96), rimMat);
  rim.rotation.x = Math.PI / 2;
  rim.position.y = 0.074;
  stand.add(puck, top, rim);
  stand.position.y = -0.92;
  scene.add(stand);

  // ---- camera: everything fits with a margin, seen slightly from above
  const camera = new THREE.PerspectiveCamera(26, W / H, 0.1, 50);
  const target = new THREE.Vector3(0, 0.12, 0);
  const span = 1.34; // half of (stand bottom .. helmet top), plus room to turn
  const dist = span / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  camera.position.copy(target).add(new THREE.Vector3(0, 0.24, 1).normalize().multiplyScalar(dist));
  camera.lookAt(target);

  // ---- the close button, in a pixel-space overlay pass
  const hud = new THREE.Scene();
  const hudCam = new THREE.OrthographicCamera(0, W, 0, -H, -1, 1); // y down: (x, -y)
  const closeTex = (() => {
    const c = new OffscreenCanvas(96, 96);
    const g = c.getContext("2d")!;
    g.fillStyle = "rgba(22,24,30,0.86)"; g.beginPath(); g.arc(48, 48, 44, 0, Math.PI * 2); g.fill();
    g.strokeStyle = "rgba(255,255,255,0.22)"; g.lineWidth = 3; g.stroke();
    g.strokeStyle = "#f2f4f8"; g.lineWidth = 8; g.lineCap = "round";
    g.beginPath(); g.moveTo(32, 32); g.lineTo(64, 64); g.moveTo(64, 32); g.lineTo(32, 64); g.stroke();
    const t = new THREE.CanvasTexture(c as unknown as HTMLCanvasElement);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  })();
  const closeMat = new THREE.SpriteMaterial({ map: closeTex, transparent: true, opacity: 0, depthTest: false });
  const close = new THREE.Sprite(closeMat);
  const CLOSE = { x: W - 26, y: 26, r: 13 };
  close.position.set(CLOSE.x, -CLOSE.y, 0);
  close.scale.set(CLOSE.r * 2, CLOSE.r * 2, 1);
  hud.add(close);

  // ---- state
  const saved = loadSaved();
  let yaw = saved.yaw, pitch = saved.pitch, vel = 0;
  let spin = bench === "spin";
  const look = { x: 0, y: 0 }, lookGoal = { x: 0, y: 0 };
  let glow = 0; // visor flash, decays
  let closeA = 0, closeGoal = 0;
  let awakeUntil = 0, bob = 0, bobPhase = 0;
  let drag: { x: number; y: number; yaw: number; pitch: number; t: number; lx: number; lt: number; moved: boolean } | null = null;
  let lastClick = 0;
  let hoverTimer = 0;
  let cursor = "";
  let frames = 0, firstFrame = true;

  // ---- frame governor: one frame per request, more only while something moves
  let rafPending = false;
  let lastT = now();
  function wake(ms = 0) {
    awakeUntil = Math.max(awakeUntil, now() + ms);
    if (!rafPending) { rafPending = true; requestAnimationFrame(frame); }
  }
  function step(dt: number): boolean {
    const t = now();
    if (drag) { /* yaw/pitch follow the pointer */ }
    else if (spin) yaw += SPIN * dt;
    else if (Math.abs(vel) > 0.02) { yaw += vel * dt; vel *= Math.exp(-2.4 * dt); }
    else vel = 0;
    look.x = damp(look.x, lookGoal.x, 7, dt);
    look.y = damp(look.y, lookGoal.y, 7, dt);
    glow = glow < 0.004 ? 0 : damp(glow, 0, 3.2, dt);
    closeA = Math.abs(closeA - closeGoal) < 0.01 ? closeGoal : damp(closeA, closeGoal, 12, dt);
    // a gentle hover while awake, settling to rest
    const awake = t < awakeUntil && !bench;
    bob = damp(bob, awake ? 1 : 0, 3, dt);
    if (bob < 0.01 && !awake) bob = 0; // a third of a pixel: settled
    bobPhase += dt * 1.7;
    float.position.y = FLOAT_Y + Math.sin(bobPhase) * 0.035 * bob;
    turn.rotation.set(pitch + look.y, yaw + look.x, Math.sin(bobPhase * 0.5) * 0.02 * bob, "YXZ");
    visor.emissiveIntensity = 1 + 2.2 * glow;
    rimMat.emissiveIntensity = 1.6 + 1.2 * glow;
    closeMat.opacity = closeA;
    const lookMoving = Math.abs(look.x - lookGoal.x) + Math.abs(look.y - lookGoal.y) > 0.0005;
    return !!drag || spin || vel !== 0 || lookMoving || glow > 0 || closeA !== closeGoal || bob > 0 || awake;
  }
  function frame() {
    rafPending = false;
    const t = now();
    const dt = Math.min(0.1, Math.max(0.001, (t - lastT) / 1000));
    lastT = t;
    const moving = step(dt);
    renderer.autoClear = true;
    renderer.render(scene, camera);
    if (closeA > 0.005) { renderer.autoClear = false; renderer.render(hud, hudCam); }
    stopLoop(renderer);
    frames++;
    mask.dirty = true;
    if (firstFrame) {
      firstFrame = false;
      console.log(`[helmet] first-frame-epoch ${Date.now()} load=${tLoad.toFixed(0)}ms`);
      // the textures are on the GPU now: drop the decoded copies
      setTimeout(() => { for (const b of glb.bitmaps) b.close(); }, 500);
    }
    if (moving) { rafPending = true; requestAnimationFrame(frame); }
  }

  // ---- picking: helmet pixels from a coverage mask, the stand by ray, the close button by circle
  const mask = new HitMask(model, camera, W, H, 3);
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  function pickAt(x: number, y: number): "close" | "helmet" | "stand" | null {
    if (closeA > 0.3 && Math.hypot(x - CLOSE.x, y - CLOSE.y) <= CLOSE.r + 2) return "close";
    if (mask.hit(x, y)) return "helmet";
    ndc.set((x / W) * 2 - 1, 1 - (y / H) * 2);
    ray.setFromCamera(ndc, camera);
    if (ray.intersectObject(puck, false).length) return "stand";
    return null;
  }
  function setCursor(name: string) {
    if (name !== cursor) { cursor = name; desktop.setCursor?.(name); }
  }
  function hover(x: number, y: number) {
    // look toward the cursor (a little), anywhere over the window
    lookGoal.x = clamp(((x - W / 2) / W) * 0.9, -0.45, 0.45);
    lookGoal.y = clamp(((y - H * 0.42) / H) * 0.6, -0.3, 0.3);
    closeGoal = 1;
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => { lookGoal.x = lookGoal.y = 0; closeGoal = 0; wake(); }, 1600) as unknown as number;
    wake(2500);
  }

  // in bench mode it never takes the mouse: a pet the user works around, not with
  (globalThis as any).__desktop_hit = (x: number, y: number) => !bench && pickAt(x, y) !== null;
  (globalThis as any).__desktop_input = (kind: string, a: number, b: number, c: number, text?: string) => {
    if (bench) return;
    switch (kind) {
      case "move": {
        if (drag) {
          const t = now();
          const dx = a - drag.x, dy = b - drag.y;
          if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
          const prev = yaw;
          yaw = drag.yaw + dx * 0.012;
          pitch = clamp(drag.pitch + dy * 0.008, -0.5, 0.6);
          const ddt = Math.max(1, t - drag.lt) / 1000;
          vel = damp(vel, (yaw - prev) / ddt, 18, ddt);
          drag.lx = a; drag.lt = t;
          wake();
          break;
        }
        const p = pickAt(a, b);
        setCursor(p === "stand" ? "grab" : p === "close" ? "pointer" : "default");
        hover(a, b);
        break;
      }
      case "near": hover(a, b); break; // over the window, but on a transparent pixel
      case "down": {
        if (c !== 0) break;
        const p = pickAt(a, b);
        if (p === "close") { quit(); break; }
        if (p === "stand") { setCursor("grabbing"); desktop.dragWindow(); break; }
        if (p === "helmet") {
          spin = false;
          drag = { x: a, y: b, yaw, pitch, t: now(), lx: a, lt: now(), moved: false };
          vel = 0;
          lookGoal.x = lookGoal.y = 0; // turning by hand: stop looking around
          wake();
        }
        break;
      }
      case "up": {
        if (!drag) { setCursor("default"); break; }
        const click = !drag.moved && now() - drag.t < 300;
        if (now() - drag.lt > 80) vel = 0; // held still before letting go
        vel = clamp(vel, -9, 9);
        drag = null;
        if (click) {
          if (now() - lastClick < 380) { spin = !spin; vel = 0; lastClick = 0; }
          else lastClick = now();
          glow = 1;
        }
        wake(3000);
        break;
      }
      case "leave": lookGoal.x = lookGoal.y = 0; closeGoal = 0; wake(); break;
      case "wheel": yaw += a * 0.006; pitch = clamp(pitch + b * 0.004, -0.5, 0.6); spin = false; vel = 0; wake(1500); break;
      case "smartzoom": spin = !spin; glow = 1; wake(2000); break;
      case "key": {
        const [name] = (text ?? "").split("\u0000");
        if (name === " ") { spin = !spin; glow = 1; wake(2000); }
        else if ((name === "q" || name === "w") && (a & 1)) quit();
        break;
      }
      case "visibility": if (a) wake(); break;
    }
  };
  function save() { desktop.writeConfig(JSON.stringify({ yaw: ((yaw % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2), pitch })); }
  function quit() { save(); desktop.quit(); }
  (globalThis as any).__desktop_quit = save;

  desktop.setFps(60);
  wake(bench ? 0 : 1200);

  // ---- test hooks (headless)
  (globalThis as any).__helmet_test = {
    get state() { return { yaw, pitch, spin, vel, frames, glow }; },
    pose: (y: number, p: number) => { yaw = y; pitch = p; vel = 0; spin = false; wake(); },
    spin: (on: boolean) => { spin = on; wake(); },
    input: (...a: unknown[]) => (globalThis as any).__desktop_input(...a),
    hit: (x: number, y: number) => pickAt(x, y),
    project: (v: { x: number; y: number; z: number }) => { const p = new THREE.Vector3(v.x, v.y, v.z).project(camera); return { x: (p.x + 1) / 2 * W, y: (1 - p.y) / 2 * H }; },
    wait,
    shot: async (path: string) => { await wait(60); sys.shot(path); wake(); await wait(150); },
    exit: (code = 0) => sys.exit(code),
  };
}

(globalThis as any).__helmet_boot = main().catch((e) => {
  console.error("helmet boot failed:", e?.stack ?? e);
  sys.exit(1);
});
