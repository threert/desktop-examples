// ThreeRT Ferris: Ferris the crab, the Rust mascot, as a desk pet. A skinned glTF (25 bones,
// 11 clips; assets/ferris.glb, made by tools/make-ferris.py) drawn by three.js's WebGPURenderer
// on the ThreeRT desktop host.
//
//   hover            his eyes follow the pointer, he perks up; the close button shows
//   click            he waves, hops or snaps his claws; click a claw and it snaps at you
//   click a lot      he gets startled                  double-click / Space: dance (again: stop)
//   drag             pick him up: legs paddle; let go and he lands
//   scroll           turn him round (he turns back after a while)
//   left alone       he blinks, glances about, breathes, snaps, scuttles sideways along his
//                    patch of desk, and after a few minutes falls asleep (the pointer wakes him)
//   W walk  Z sleep  ⌘Q ⌘W quit (when he has the keyboard)
//
// Frames are drawn only while something moves: at rest he costs no frames. Every transparent
// pixel clicks through: a low-poly skinned copy of him is posed on the CPU and rasterized into a
// hit mask (helmet's HitMask) whenever the mouse asks after a frame.
import * as THREE from "three/webgpu";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { canvas, desktop, sys } from "../../helmet/app/desktop.ts";
import { HitMask } from "../../helmet/app/hitmask.ts";
import { CLOSE, drawCloseButton } from "../../helmet/app/scene.ts";
import { Crab, LOOPS, SHOTS, type Clip, type Loop, type Shot } from "./crab.ts";

const now = () => performance.now() / 1000;
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
const damp = (a: number, b: number, rate: number, dt: number) => b + (a - b) * Math.exp(-rate * dt);

/** xorshift: tests get the same sequence every run */
function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
}

export const SCENE = {
  exposure: 1.0,
  env: 0.7,
  camera: { fov: 24, target: [0, 0.92, 0] as const, direction: [0, 0.3, 1] as const, dist: 6.7 },
  key: { color: 0xfff1e0, intensity: 2.0, position: [-2.6, 4.2, 3.6] as const },
  rim: { color: 0xcfe4ff, intensity: 1.4, position: [3.0, 2.0, -3.0] as const },
  /** how far he scuttles either side of the window's middle (world units) */
  roam: 0.7,
};

/** timings (s); tests shorten them */
const TIME = { settle: 6, fidget: [5, 13] as [number, number], sleepAfter: 180, sleepBreaths: 75 };

function shadowTexture(): THREE.CanvasTexture {
  const c = new OffscreenCanvas(256, 128);
  const g = c.getContext("2d")!;
  // a circle squashed into the canvas's 2:1 (the whole of it: no straight edge)
  const r = g.createRadialGradient(128, 128, 0, 128, 128, 128);
  r.addColorStop(0, "rgba(40,14,0,0.55)");
  r.addColorStop(0.45, "rgba(40,14,0,0.30)");
  r.addColorStop(1, "rgba(40,14,0,0)");
  g.setTransform(1, 0, 0, 0.5, 0, 0);
  g.fillStyle = r;
  g.fillRect(0, 0, 256, 256);
  const t = new THREE.CanvasTexture(c as unknown as HTMLCanvasElement);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** three r187's WebGPURenderer.render() (re)starts an internal requestAnimationFrame loop that
 *  never ends; stop it, so frames happen only when the pet asks for them (see apps/helmet-three) */
function stopLoop(renderer: THREE.WebGPURenderer) {
  (renderer as unknown as { _animation?: { stop(): void } })._animation?.stop();
}

async function main() {
  const W = window.innerWidth, H = window.innerHeight;
  const info = desktop.info();
  const bench = info.bench ?? null; // "idle": rest; anything else: dance (bench/measure.mjs)
  const test = !!info.test;
  const rand = test ? rng(7) : Math.random;
  if (test) Object.assign(TIME, { settle: 2, fidget: [1e6, 1e6], sleepAfter: 1e6 });

  const renderer = new THREE.WebGPURenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(window.devicePixelRatio || 1);
  renderer.setSize(W, H, false);
  renderer.setClearColor(0x000000, 0);
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = SCENE.exposure;
  await renderer.init();

  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = SCENE.env;
  pmrem.dispose();
  stopLoop(renderer);
  for (const l of [SCENE.key, SCENE.rim]) {
    const d = new THREE.DirectionalLight(l.color, l.intensity);
    d.position.fromArray([...l.position]);
    scene.add(d);
  }

  // ---- Ferris
  const t0 = performance.now();
  const buf = desktop.readBinary("ferris.glb");
  if (!buf) throw new Error("ferris.glb missing from the resources");
  const gltf = await new Promise<{ scene: THREE.Group; animations: THREE.AnimationClip[] }>((res, rej) => new GLTFLoader().parse(buf, "", res as never, rej));
  const loadMs = performance.now() - t0;
  const crab = new Crab(gltf);
  const mats: Record<string, THREE.Material> = {
    FerrisShell: new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: 0.42, clearcoat: 0.3, clearcoatRoughness: 0.35 }),
    // satin, so the room's lights don't add glints of their own next to the drawn one
    FerrisEye: new THREE.MeshStandardMaterial({ color: 0x050505, roughness: 0.34 }),
    FerrisGlint: new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }),
    FerrisMouth: new THREE.MeshStandardMaterial({ color: 0x2a0904, roughness: 0.75 }),
  };
  for (const m of crab.meshes) {
    const old = m.material as THREE.Material;
    const mat = mats[old.name];
    if (mat) { m.material = mat; old.dispose(); }
  }
  scene.add(crab.root);

  // ---- a soft shadow on the desk, fainter and wider as he leaves it
  const shadowMat = new THREE.MeshBasicMaterial({ map: shadowTexture(), transparent: true, depthWrite: false, opacity: 1 });
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(3.0, 1.5), shadowMat);
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = 0.002;
  scene.add(shadow);

  // ---- camera: the whole crab with room to hop, seen a little from above
  const S = SCENE.camera;
  const camera = new THREE.PerspectiveCamera(S.fov, W / H, 0.1, 50);
  const target = new THREE.Vector3(...S.target);
  camera.position.copy(target).add(new THREE.Vector3(...S.direction).normalize().multiplyScalar(S.dist));
  camera.lookAt(target);
  camera.updateMatrixWorld();

  // ---- the close button, in a pixel-space overlay pass
  const hud = new THREE.Scene();
  const hudCam = new THREE.OrthographicCamera(0, W, 0, -H, -1, 1);
  const closeTex = new THREE.CanvasTexture(drawCloseButton() as unknown as HTMLCanvasElement);
  closeTex.colorSpace = THREE.SRGBColorSpace;
  const closeMat = new THREE.SpriteMaterial({ map: closeTex, transparent: true, opacity: 0, depthTest: false });
  const close = new THREE.Sprite(closeMat);
  close.position.set(CLOSE.x(W), -CLOSE.y, 0);
  close.scale.set(CLOSE.r * 2, CLOSE.r * 2, 1);
  hud.add(close);

  // ---- picking
  const identity = new THREE.Matrix4().elements;
  const hitIndex = crab.hit.geometry.getIndex()?.array ?? null;
  const viewProj = () => new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).elements;
  const mask = new HitMask(() => [{ positions: crab.hitPositions(), indices: hitIndex, matrix: identity }], viewProj, W, H, 3);
  const project = (p: THREE.Vector3) => { const v = p.clone().project(camera); return { x: (v.x + 1) / 2 * W, y: (1 - v.y) / 2 * H }; };
  /** window px → the point on a plane just in front of him, for his gaze */
  const gazePlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), -1.4);
  const ray = new THREE.Raycaster();
  function worldAt(x: number, y: number): THREE.Vector3 | null {
    ray.setFromCamera(new THREE.Vector2((x / W) * 2 - 1, 1 - (y / H) * 2), camera);
    return ray.ray.intersectPlane(gazePlane, new THREE.Vector3());
  }
  type Part = "close" | "claw.L" | "claw.R" | "ferris";
  function pickAt(x: number, y: number): Part | null {
    if (closeA > 0.3 && Math.hypot(x - CLOSE.x(W), y - CLOSE.y) <= CLOSE.r + 2) return "close";
    if (!mask.hit(x, y)) return null;
    for (const c of ["claw.L", "claw.R"] as const) {
      const a = crab.where(c), b = crab.where(c.replace("claw", "pincer"));
      const p = project(a.add(b).multiplyScalar(0.5));
      const r = Math.abs(project(crab.where(c).add(new THREE.Vector3(0.26, 0, 0))).x - project(crab.where(c)).x);
      if (Math.hypot(x - p.x, y - p.y) <= r) return c;
    }
    return "ferris";
  }

  // ---- state
  let closeA = 0, closeGoal = 0;
  let rafPending = false, lastT = now(), frames = 0, firstFrame = true;
  let lastInput = now(), awakeUntil = now() + 3;
  let asleep = false, sleepSince = 0;
  let dancing = false;
  let carried = false;
  let press: { x: number; y: number; t: number; part: Part } | null = null;
  let clicks: number[] = [];
  let lastClick = 0;
  let turnBackAt = 0;
  let fps = 0;
  let cursor = "";
  let hovering = false;
  let frozen = false; // tests: a fixed pose, the clock stopped
  const renderMs = new Float64Array(600);
  const reactions: Shot[] = ["wave", "hop", "snap"];
  let nextReaction = 0;
  /** held mouse buttons: after dragWindow() the host's drag swallows the button-up, so the page
   *  asks the host instead; tests override it (headless has no mouse) */
  const host = desktop as typeof desktop & { mouseButtons?(): number };
  let heldOverride: boolean | null = null;
  const held = () => heldOverride ?? ((host.mouseButtons?.() ?? 0) & 1) === 1;

  function setFps(n: number) { if (n !== fps) { fps = n; desktop.setFps(n); } }
  function setCursor(name: string) { if (name !== cursor) { cursor = name; desktop.setCursor?.(name); } }
  function wake(forS = 0) {
    awakeUntil = Math.max(awakeUntil, now() + forS);
    if (!rafPending) { rafPending = true; requestAnimationFrame(frame); }
  }
  function interacted(forS = TIME.settle) {
    lastInput = now();
    if (asleep) wakeUp(false);
    wake(forS);
  }

  /** the loop he should be in when nothing special is going on */
  function baseLoop(): Loop {
    if (carried) return "dangle";
    if (asleep) return "sleep";
    if (dancing) return "dance";
    if (crab.loop === "walk" && crab.x !== crab.xGoal) return "walk";
    return now() < awakeUntil || hovering ? "idle" : "rest";
  }

  function frame() {
    rafPending = false;
    const t = now();
    const dt = Math.min(0.1, Math.max(0.001, t - lastT));
    lastT = t;
    if (press && !frozen) pressPoll(t);
    if (!frozen) {
      const want = baseLoop();
      if (crab.loop !== want) crab.setLoop(want, want === "rest" ? 0.6 : 0.3);
    }
    if (turnBackAt && t > turnBackAt) { crab.yawGoal = 0; turnBackAt = 0; }
    const moving = frozen ? false : crab.update(dt);
    closeA = Math.abs(closeA - closeGoal) < 0.01 ? closeGoal : damp(closeA, closeGoal, 12, dt);
    // the shadow stays on the desk under him
    const lift = Math.max(0, crab.where("root").y);
    shadow.position.x = crab.x;
    shadow.scale.setScalar(1 + lift * 0.5);
    shadowMat.opacity = clamp(1 - lift * 1.4, 0.25, 1);
    closeMat.opacity = closeA;

    const r0 = performance.now();
    renderer.autoClear = true;
    renderer.render(scene, camera);
    if (closeA > 0.005) { renderer.autoClear = false; renderer.render(hud, hudCam); }
    stopLoop(renderer);
    renderMs[frames % renderMs.length] = performance.now() - r0;
    mask.dirty = true;
    frames++;
    if (firstFrame) {
      firstFrame = false;
      console.log(`[ferris] first-frame-epoch ${Date.now()} load=${loadMs.toFixed(0)}ms`);
    }
    // frame rate: smooth while handled or performing, calmer while idling, slow breaths asleep
    const busy = carried || dancing || crab.shot !== null || crab.loop === "walk" || press !== null || crab.yaw !== crab.yawGoal;
    setFps(asleep ? 15 : busy ? 60 : 30);
    const breathing = asleep && t - sleepSince < TIME.sleepBreaths;
    const settling = closeA !== closeGoal;
    if (!frozen && (moving || settling || breathing || press || t < awakeUntil)) { rafPending = true; requestAnimationFrame(frame); }
  }

  // ---- behaviour
  function react(part: Part) {
    if (part === "claw.L" || part === "claw.R") { crab.play("snap"); return; }
    crab.play(reactions[nextReaction++ % reactions.length]);
  }
  function startDance(on: boolean) {
    dancing = on;
    if (on) crab.xGoal = crab.x; // stop walking
    wake(TIME.settle);
  }
  function walkTo(x: number) {
    crab.xGoal = clamp(x, -SCENE.roam, SCENE.roam);
    if (Math.abs(crab.xGoal - crab.x) < 0.05) return;
    crab.setLoop("walk", 0.2);
    wake(Math.abs(crab.xGoal - crab.x) / crab.speed + 1);
  }
  function sleep() {
    if (asleep) return;
    asleep = true; dancing = false; sleepSince = now();
    crab.lookAt(null);
    crab.xGoal = crab.x;
    wake(2);
  }
  function wakeUp(startled: boolean) {
    if (!asleep) return;
    asleep = false;
    crab.setLoop("idle", 0.4);
    if (startled) crab.play("surprise"); else crab.blink();
    wake(TIME.settle);
  }
  /** A press on him starts the window drag at once (AppKit wants the mouse-down for it). Held
   *  past 0.16 s he is picked up (legs paddling) and lands on the drop; a shorter press is a click. */
  function pressStart(x: number, y: number, part: Part) {
    press = { x, y, t: now(), part };
    if (asleep) wake(); else interacted(); // asleep: the click startles him instead
    if (host.mouseButtons || heldOverride !== null) desktop.dragWindow(); // only if the drop can be seen
  }
  function pressPoll(t: number) {
    if (held()) {
      if (!carried && t - press!.t > 0.16) pickUp();
      return;
    }
    release();
  }
  function release() {
    const p = press;
    press = null;
    if (!p) return;
    if (carried) putDown(); else click(p);
  }
  function pickUp() {
    carried = true; dancing = false;
    crab.lookAt(null);
    crab.xGoal = crab.x;
    crab.setLoop("dangle", 0.15);
    setCursor("grabbing");
    wake(1);
  }
  function putDown() {
    carried = false;
    crab.setLoop("idle", 0.1);
    crab.play("land", 0.08);
    setCursor("default");
    interacted();
  }
  function click(p: { t: number; part: Part }) {
    const t = now();
    clicks = clicks.filter((x) => t - x < 2).concat(t);
    if (asleep) { wakeUp(true); return; }
    if (t - lastClick < 0.38) { startDance(!dancing); lastClick = 0; return; } // double-click
    lastClick = t;
    if (dancing) { startDance(false); return; }
    if (clicks.length >= 5) { clicks = []; crab.play("surprise"); } // clicked a lot: startled
    else react(p.part);
    interacted();
  }

  // left alone: little things now and then, sleep after a while
  function fidget() {
    setTimeout(fidget, (TIME.fidget[0] + rand() * (TIME.fidget[1] - TIME.fidget[0])) * 1000);
    if (bench || frozen || carried || dancing || hovering || press) return;
    const t = now();
    if (!asleep && t - lastInput > TIME.sleepAfter) { sleep(); return; }
    if (asleep) return;
    const r = rand();
    if (r < 0.34) { crab.blink(); if (rand() < 0.3) setTimeout(() => { crab.blink(); wake(); }, 300); wake(); }
    else if (r < 0.54) {
      crab.lookAt(new THREE.Vector3((rand() < 0.5 ? -1 : 1) * (2 + rand() * 2), 0.4 + rand() * 1.4, 2));
      wake(1.6);
      setTimeout(() => { if (!hovering) { crab.lookAt(null); wake(0.6); } }, 1300);
    }
    else if (r < 0.7) wake(3 + rand() * 2); // breathe a little (the idle loop)
    else if (r < 0.86) walkTo((rand() * 2 - 1) * SCENE.roam);
    else if (r < 0.94) { crab.play("snap"); wake(2); }
    else { crab.play("wave"); wake(2.5); }
  }

  function quit() { desktop.quit(); }

  // ---- input from the host
  (globalThis as any).__desktop_hit = (x: number, y: number) => !bench && pickAt(x, y) !== null;
  (globalThis as any).__desktop_input = (kind: string, a: number, b: number, c: number, text?: string) => {
    if (bench) return;
    switch (kind) {
      case "move": {
        if (press) break;
        const p = pickAt(a, b);
        setCursor(p === "close" ? "pointer" : p ? "grab" : "default");
        hover(a, b);
        break;
      }
      case "near": hover(a, b); break;
      case "down": {
        if (c !== 0) break;
        const p = pickAt(a, b);
        if (p === "close") { quit(); break; }
        if (p) pressStart(a, b, p);
        break;
      }
      case "up": // when it arrives at all (no drag started): the poll sees it too
        if (press && !held()) release(); else if (!press) setCursor("default");
        break;
      case "leave":
        hovering = false; closeGoal = 0;
        crab.lookAt(null);
        wake(0.5);
        break;
      case "wheel":
        crab.yawGoal = crab.yawGoal + a * 0.012;
        turnBackAt = now() + 4;
        interacted();
        break;
      case "smartzoom": startDance(!dancing); interacted(); break;
      case "key": {
        const [name] = (text ?? "").split("\u0000");
        if (name === " ") startDance(!dancing);
        else if (name === "w") walkTo(crab.x > 0 ? -SCENE.roam : SCENE.roam);
        else if (name === "z") { if (asleep) wakeUp(false); else sleep(); }
        else if ((name === "q" || name === "w") && (a & 1)) quit();
        interacted();
        break;
      }
      case "visibility": if (a) wake(); break;
    }
  };
  function hover(x: number, y: number) {
    if (asleep) { wakeUp(false); }
    hovering = true;
    crab.lookAt(worldAt(x, y));
    closeGoal = 1;
    lastInput = now();
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => { hovering = false; closeGoal = 0; crab.lookAt(null); wake(0.5); }, 2200) as unknown as number;
    wake(TIME.settle);
  }
  let hoverTimer = 0;

  if (bench && bench !== "idle") { dancing = true; awakeUntil = Infinity; }
  setFps(30);
  wake(bench ? 0 : 2.5);
  if (!bench) setTimeout(() => { crab.play("wave"); wake(2.5); }, 500); // hello
  setTimeout(fidget, (TIME.fidget[0] + rand() * 4) * 1000);

  // ---- rig views, for pictures of the binding: "skin" colours every vertex by its bones'
  // weights (one hue per bone, blended where a limb bends), "bones" ghosts the body and draws the
  // skeleton over it; null is his normal look
  const looks = new Map(crab.meshes.map((m) => [m, { material: m.material, color: m.geometry.getAttribute("color") }]));
  const rigView: THREE.Object3D[] = [];
  function setView(mode: "skin" | "bones" | null) {
    for (const o of rigView.splice(0)) o.removeFromParent();
    for (const [m, l] of looks) {
      m.material = l.material;
      if (l.color) m.geometry.setAttribute("color", l.color); else m.geometry.deleteAttribute("color");
    }
    if (mode === "skin") {
      const hue = (i: number) => new THREE.Color().setHSL((i * 0.618034) % 1, 0.78, 0.55);
      const skinMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6 });
      for (const m of crab.meshes) {
        const g = m.geometry, si = g.getAttribute("skinIndex"), sw = g.getAttribute("skinWeight");
        const col = new Float32Array(si.count * 3), c = new THREE.Color();
        for (let i = 0; i < si.count; i++) {
          for (let k = 0; k < 4; k++) {
            const w = sw.getComponent(i, k);
            if (!w) continue;
            c.copy(hue(si.getComponent(i, k)));
            col[i * 3] += c.r * w; col[i * 3 + 1] += c.g * w; col[i * 3 + 2] += c.b * w;
          }
        }
        g.setAttribute("color", new THREE.BufferAttribute(col, 3));
        m.material = skinMat;
      }
    } else if (mode === "bones") {
      const ghost = new THREE.MeshBasicMaterial({ color: 0xf74c00, transparent: true, opacity: 0.28, depthWrite: false });
      for (const m of crab.meshes) m.material = ghost;
      const lines = new THREE.SkeletonHelper(crab.model);
      lines.setColors(new THREE.Color(0xffffff), new THREE.Color(0xffd23a));
      const lm = lines.material as THREE.LineBasicMaterial;
      lm.depthTest = false; lm.transparent = true;
      lines.renderOrder = 10;
      scene.add(lines);
      rigView.push(lines);
      const dot = new THREE.SphereGeometry(0.028, 12, 8);
      const dotMat = new THREE.MeshBasicMaterial({ color: 0x1b2a4a, depthTest: false, transparent: true });
      for (const b of crab.bones.values()) {
        const d = new THREE.Mesh(dot, dotMat);
        d.renderOrder = 11;
        b.add(d);
        rigView.push(d);
      }
    }
  }

  // ---- test hooks (headless)
  (globalThis as any).__ferris_test = {
    crab,
    get state() {
      return { loop: crab.loop, shot: crab.shot, asleep, dancing, carried, frames, x: crab.x, yaw: crab.yaw, fps, hovering, close: closeA };
    },
    /** draw clip `name` at time t, nothing else moving (gaze, blink, turn at rest) */
    pose: async (name: Clip, t: number, opts: { yaw?: number; gaze?: [number, number] } = {}) => {
      frozen = true;
      crab.mixer.stopAllAction();
      const a = crab.action(name);
      a.reset().setEffectiveWeight(1).play();
      a.time = t;
      crab.loop = (LOOPS as string[]).includes(name) ? name as Loop : "rest";
      crab.shot = null;
      crab.yaw = crab.yawGoal = opts.yaw ?? 0;
      crab.snapGaze(...(opts.gaze ?? [0, 0]));
      crab.update(0);
      rafPending = true; requestAnimationFrame(() => { rafPending = false; frame(); });
      await wait(80);
    },
    /** recordings: the clock stopped, advance him by dt seconds and draw that frame */
    advance: async (dt: number) => {
      frozen = true;
      crab.update(dt);
      rafPending = true; requestAnimationFrame(() => { rafPending = false; frame(); });
      await wait(30);
    },
    view: setView,
    /** back to live behaviour */
    live: () => { frozen = false; crab.mixer.stopAllAction(); crab.action("rest").reset().play(); crab.loop = "rest"; crab.shot = null; wake(1); },
    play: (name: Shot) => { crab.play(name); wake(2); },
    loop: (name: Loop) => { crab.setLoop(name); wake(2); },
    /** pretend the left button is held (true), released (false), or ask the host (null) */
    hold: (on: boolean | null) => { heldOverride = on; wake(); },
    sleep, wakeUp, walkTo, dance: startDance,
    renderStats: (n = 300) => {
      const k = Math.min(n, frames, renderMs.length);
      const v = Array.from({ length: k }, (_, i) => renderMs[(frames - 1 - i + renderMs.length) % renderMs.length]).sort((a, b) => a - b);
      return { n: k, median: v[k >> 1], p90: v[Math.floor(k * 0.9)] };
    },
    input: (...a: unknown[]) => (globalThis as any).__desktop_input(...a),
    hit: (x: number, y: number) => pickAt(x, y),
    project: (v: { x: number; y: number; z: number }) => project(new THREE.Vector3(v.x, v.y, v.z)),
    where: (bone: string) => { const p = project(crab.where(bone)); return p; },
    clips: [...LOOPS, ...SHOTS],
    wait,
    shot: async (path: string) => { await wait(60); sys.shot(path); wake(); await wait(150); },
    exit: (code = 0) => sys.exit(code),
  };
}

(globalThis as any).__ferris_boot = main().catch((e) => {
  console.error("ferris boot failed:", e?.stack ?? e);
  sys.exit(1);
});
