// ThreeRT Ferris: Ferris the crab, the Rust mascot, as a desk pet on a gear stand.
//
// The model is RayMarch's ferris3d (https://github.com/RayMarch/ferris3d, CC0 1.0), a 3D
// interpretation of Ferris the Rustacean by Karen Rustad Tölva (https://rustacean.net, CC0 1.0).
// tools/export_ferris3d.py turns its Blender file into assets/ferris.glb: one skinned mesh on 19
// deform bones and 6 clips (Idle, Wave, Scuttle, Snap, Happy, Sleep) baked from its own IK rig.
// three.js's AnimationMixer plays them on WebGPURenderer, on the ThreeRT desktop host.
//
//   hover                 he turns to follow the pointer; the close button shows
//   click him             he waves, snaps his claws, hops for joy (in turn)
//   double-click / Space  he scuttles about (again: he stops)
//   drag him              spin him round on his stand (flick him: he keeps turning)
//   drag the stand        move him across the desktop       click the stand: the next clip
//   scroll                turn him
//   left alone            he breathes, glances about, now and then snaps or waves, and after a
//                         few minutes dozes off (the pointer wakes him)
//   1..6 a clip           ⌘Q ⌘W quit (when he has the keyboard)
//
// Frames are drawn only while something moves: at rest he costs no frames. Every transparent
// pixel clicks through: his skinned mesh is posed on the CPU and rasterized into a hit mask
// whenever the mouse asks after a frame.
import * as THREE from "three/webgpu";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { canvas, desktop, sys } from "../../helmet/app/desktop.ts";
import { buildGearStand, STAND } from "./gear-stand.ts";
import { loadSkinnedGlb } from "./glb-skinned.ts";
import { SkinnedHitMask } from "./hitmask-skinned.ts";

const CLIP_ORDER = ["Idle", "Wave", "Scuttle", "Snap", "Happy", "Sleep"] as const;
type ClipName = (typeof CLIP_ORDER)[number];
const ONE_SHOT = new Set<ClipName>(["Wave", "Snap", "Happy"]);
const REACTIONS: ClipName[] = ["Wave", "Snap", "Happy"];

const CLOSE = { x: (W: number) => W - 22, y: 22, r: 11 };

/** the turntable: Ferris and his stand, where they stand in the window's scene */
export const SCENE = {
  // the whole gear in the window with a margin, and room above him for Happy's jump
  camera: { fov: 28, position: [0, 1.508, 6.105] as const, target: [0, 0.1, 0] as const },
  turnY: -0.44,
  ferrisScale: 1.62,
};

/** timings (s); tests switch the idle life off */
const TIME = { fidget: [6, 14] as [number, number], sleepAfter: 180, sleepBreaths: 60 };

function drawCloseButton(): OffscreenCanvas {
  const c = new OffscreenCanvas(96, 96);
  const g = c.getContext("2d")!;
  g.fillStyle = "rgba(22,24,30,0.86)";
  g.beginPath();
  g.arc(48, 48, 44, 0, Math.PI * 2);
  g.fill();
  g.strokeStyle = "rgba(255,255,255,0.22)";
  g.lineWidth = 3;
  g.stroke();
  g.strokeStyle = "#f2f4f8";
  g.lineWidth = 8;
  g.lineCap = "round";
  g.beginPath();
  g.moveTo(32, 32);
  g.lineTo(64, 64);
  g.moveTo(64, 32);
  g.lineTo(32, 64);
  g.stroke();
  return c;
}

/** three r187's WebGPURenderer.render() (re)starts an internal requestAnimationFrame loop that
 *  never ends; stop it, so frames happen only when the pet asks for them (see apps/helmet-three) */
function stopLoop(renderer: THREE.WebGPURenderer) {
  (renderer as unknown as { _animation?: { stop(): void } })._animation?.stop();
}

const now = () => performance.now();
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
const damp = (a: number, b: number, rate: number, dt: number) => b + (a - b) * Math.exp(-rate * dt);

/** xorshift: tests get the same sequence every run */
function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
}

interface Saved { yaw: number; pitch: number }
const REST: Saved = { yaw: -0.28, pitch: 0.08 };

function loadSaved(): Saved {
  try {
    const s = JSON.parse(desktop.readConfig() ?? "null");
    if (s && Number.isFinite(s.yaw) && Number.isFinite(s.pitch)) return { yaw: s.yaw, pitch: clamp(s.pitch, -0.45, 0.55) };
  } catch {
    /* a fresh start */
  }
  return { ...REST };
}

function makeCamera(W: number, H: number) {
  const S = SCENE.camera;
  const camera = new THREE.PerspectiveCamera(S.fov, W / H, 0.1, 40);
  camera.position.set(...S.position);
  camera.lookAt(new THREE.Vector3(...S.target));
  camera.updateMatrixWorld(true);
  return camera;
}

/** where the stand's underside meets the desk, in window px: its lowest point and its left and
 *  right ends (for putting the window just above the Dock, or anything else below it) */
function standFootprint(camera: THREE.Camera, W: number, H: number, yaw: number, pitch: number) {
  const m = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(pitch, yaw, 0, "YXZ")).setPosition(0, SCENE.turnY, 0);
  const p = new THREE.Vector3();
  let bottom = 0, left = W, right = 0;
  for (let i = 0; i < 96; i++) {
    const a = (i / 96) * Math.PI * 2;
    p.set(Math.cos(a) * STAND.outer, STAND.bottom, Math.sin(a) * STAND.outer).applyMatrix4(m).project(camera);
    const x = ((p.x + 1) / 2) * W, y = ((1 - p.y) / 2) * H;
    bottom = Math.max(bottom, y); left = Math.min(left, x); right = Math.max(right, x);
  }
  return { bottom, left, right };
}

async function main() {
  const W = window.innerWidth;
  const H = window.innerHeight;
  const info = desktop.info();
  const bench = info.bench ?? null; // "idle": rest; anything else: scuttle (bench/measure.mjs)
  const test = !!info.test;
  const rand = test ? rng(7) : Math.random;
  if (test) Object.assign(TIME, { fidget: [1e6, 1e6], sleepAfter: 1e6 });
  const saved = loadSaved();

  // ---- camera and layout first (synchronously, before any await): a take's director places the
  // window before it shows, from where the stand will be
  const camera = makeCamera(W, H);
  (globalThis as any).__ferris_layout = { width: W, height: H, stand: standFootprint(camera, W, H, saved.yaw, saved.pitch) };

  const renderer = new THREE.WebGPURenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(window.devicePixelRatio || 1);
  renderer.setSize(W, H, false);
  renderer.setClearColor(0x000000, 0);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.94;
  await renderer.init();

  // ---- studio light for glossy orange vinyl and black glass eyes
  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.56;
  pmrem.dispose();
  stopLoop(renderer);
  for (const [color, intensity, pos] of [
    [0xfff4e6, 1.28, [-2.4, 3.6, 3.4]], // key
    [0xdceaff, 0.52, [2.8, 1.8, 2.2]], // fill
    [0xffb88c, 0.88, [0.4, 2.8, -3.2]], // rim
  ] as const) {
    const d = new THREE.DirectionalLight(color, intensity);
    d.position.set(pos[0], pos[1], pos[2]);
    scene.add(d);
  }

  // ---- Ferris: the skinned glTF (19 deform bones, 6 clips)
  const t0 = now();
  const buf = desktop.readBinary("ferris.glb");
  if (!buf) throw new Error("ferris.glb missing from the resources");
  const glb = await loadSkinnedGlb(buf);
  const loadMs = now() - t0;
  if (glb.skinnedMeshes.length === 0 || glb.skeletons.length === 0) throw new Error("ferris.glb did not bind a SkinnedMesh / Skeleton");

  const ferris = glb.scene;
  // ferris3d is 1.8 wide and 0.8 tall: scaled to stand in the middle of the gear
  ferris.scale.setScalar(SCENE.ferrisScale);
  ferris.position.set(0, 0.006, -0.09);
  // the turntable: Ferris and his gear stand turn together (drag, flick, scroll)
  const turn = new THREE.Group();
  turn.position.y = SCENE.turnY;
  turn.add(ferris);
  const stand = buildGearStand();
  turn.add(stand.group);
  scene.add(turn);

  // ---- clips
  const mixer = new THREE.AnimationMixer(ferris);
  const actions = new Map<ClipName, THREE.AnimationAction>();
  for (const clip of glb.animations) {
    const name = clip.name as ClipName;
    const a = mixer.clipAction(clip);
    if (ONE_SHOT.has(name)) a.setLoop(THREE.LoopOnce, 1);
    else a.setLoop(THREE.LoopRepeat, Infinity);
    actions.set(name, a);
  }
  for (const c of CLIP_ORDER) if (!actions.has(c)) throw new Error(`ferris.glb has no ${c} clip`);
  let clip: ClipName = "Idle";
  let current = actions.get("Idle")!;
  current.play();

  // the gaze is layered on the Head bone (the root of his skeleton: the whole crab turns). The
  // mixer writes a bone only when its clip value changes, so the bone goes back to the mixer's
  // pose before every update, or the offset would pile up on a held pose
  const head = glb.bones.get("Head")!;
  const headBase = head.quaternion.clone();
  const qLook = new THREE.Quaternion();
  const eLook = new THREE.Euler(0, 0, 0, "YXZ");

  // ---- the close button, in a pixel-space overlay pass
  const hud = new THREE.Scene();
  const hudCam = new THREE.OrthographicCamera(0, W, 0, -H, -1, 1);
  const closeTex = new THREE.CanvasTexture(drawCloseButton() as unknown as HTMLCanvasElement);
  closeTex.colorSpace = THREE.SRGBColorSpace;
  const closeMat = new THREE.SpriteMaterial({ map: closeTex, transparent: true, opacity: 0, depthTest: false });
  const closeSprite = new THREE.Sprite(closeMat);
  closeSprite.position.set(CLOSE.x(W), -CLOSE.y, 0);
  closeSprite.scale.set(CLOSE.r * 2, CLOSE.r * 2, 1);
  hud.add(closeSprite);

  // ---- picking: per-pixel masks of the posed crab and of the stand
  const cell = W < 300 ? 3 : 4;
  const ferrisMask = new SkinnedHitMask(() => glb.skinnedMeshes, camera, W, H, cell);
  const standMask = new SkinnedHitMask(() => [stand.hitTarget], camera, W, H, cell);
  type Part = "close" | "ferris" | "stand";
  function pickAt(x: number, y: number): Part | null {
    if (closeA > 0.3 && Math.hypot(x - CLOSE.x(W), y - CLOSE.y) <= CLOSE.r + 2) return "close";
    if (ferrisMask.hit(x, y)) return "ferris";
    if (standMask.hit(x, y)) return "stand";
    return null;
  }
  const project = (v: THREE.Vector3) => { const p = v.clone().project(camera); return { x: ((p.x + 1) / 2) * W, y: ((1 - p.y) / 2) * H }; };

  /** window px → where he should look: a point on a plane a little in front of him */
  const gazePlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), -1.6);
  const ray = new THREE.Raycaster();
  const vTmp = new THREE.Vector3();
  function gazeAt(x: number, y: number) {
    ray.setFromCamera(new THREE.Vector2((x / W) * 2 - 1, 1 - (y / H) * 2), camera);
    const p = ray.ray.intersectPlane(gazePlane, vTmp);
    if (!p || !head.parent) return;
    head.parent.worldToLocal(p); // the skeleton's frame: +z is his front, whichever way he is turned
    const d = p.sub(head.position);
    const yaw = Math.atan2(d.x, d.z);
    if (Math.abs(yaw) > 1.9) { lookGoal.x = lookGoal.y = 0; return; } // turned away: he doesn't look back over his shoulder
    lookGoal.x = clamp(yaw, -0.62, 0.62);
    lookGoal.y = clamp(-Math.atan2(d.y, Math.hypot(d.x, d.z)), -0.38, 0.22);
  }

  // ---- state
  let yaw = saved.yaw;
  let pitch = saved.pitch;
  let vel = 0;
  let lively = false; // scuttling about (double-click, Space)
  let reactionIdx = 0;
  let reactionEndsAt = 0;
  let glow = 0;
  let closeA = 0, closeGoal = 0;
  let awakeUntil = 0;
  let asleep = false, sleepSince = 0;
  let lastInput = now();
  let hovering = false;
  let watching = false; // following the pointer outside his window
  let homeAt = 0, homing = false, turnedAt = 0; // spun round to face away: he turns back by himself
  const look = { x: 0, y: 0 };
  const lookGoal = { x: 0, y: 0 };
  let drag: { x: number; y: number; yaw: number; pitch: number; t: number; lt: number; moved: boolean } | null = null;
  let standPress: { t: number; frame: number[] | null } | null = null;
  let lastClick = 0;
  let hoverTimer = 0;
  let cursor = "";
  let fps = 0;
  let frames = 0;
  let firstFrame = true;
  let frozen = false; // tests: a fixed pose, the clock stopped
  let rafPending = false;
  let lastT = now();
  /** held mouse buttons: after dragWindow() the host's drag swallows the button-up, so the page
   *  asks the host instead; tests override it (headless has no mouse) */
  const host = desktop as typeof desktop & { mouseButtons?(): number; windowFrame?(): number[] | null; cursor?(): number[] | null };
  let heldOverride: boolean | null = null;
  const held = () => heldOverride ?? ((host.mouseButtons?.() ?? 0) & 1) === 1;

  function setFps(n: number) { if (n !== fps) { fps = n; desktop.setFps(n); } }
  function setCursor(name: string) { if (name !== cursor) { cursor = name; desktop.setCursor?.(name); } }

  function wake(ms = 0) {
    awakeUntil = Math.max(awakeUntil, now() + ms);
    if (!rafPending) {
      rafPending = true;
      lastT = now();
      requestAnimationFrame(frame);
    }
  }
  /** the user did something: he is awake and stays so a while */
  function interacted(ms = 3000) {
    lastInput = now();
    if (asleep) wakeUp();
    wake(ms);
  }

  function switchClip(name: ClipName, fadeSec = 0.22, loop = false) {
    const next = actions.get(name)!;
    if (ONE_SHOT.has(name)) {
      next.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, loop ? Infinity : 1);
      reactionEndsAt = loop ? 0 : now() + next.getClip().duration * 1000;
    } else {
      next.setLoop(THREE.LoopRepeat, Infinity);
      reactionEndsAt = 0;
    }
    if (next === current) next.reset().play();
    else {
      next.reset().setEffectiveTimeScale(1).setEffectiveWeight(1).play();
      current.crossFadeTo(next, fadeSec, false);
      current = next;
    }
    clip = name;
    wake(ONE_SHOT.has(name) && !loop ? next.getClip().duration * 1000 + 600 : 2600);
  }

  /** advance the clips by dt (s) and put the gaze on top */
  function pose(dt: number) {
    head.quaternion.copy(headBase);
    if (!frozen) mixer.update(dt);
    headBase.copy(head.quaternion);
    if (!asleep && Math.abs(look.x) + Math.abs(look.y) > 0.0005) {
      // turn toward the target, leaning into it a little
      qLook.setFromEuler(eLook.set(look.y, look.x, -look.x * 0.16, "YXZ"));
      head.quaternion.premultiply(qLook);
    }
  }

  function draw() {
    turn.rotation.set(pitch, yaw, 0, "YXZ");
    stand.rimMat.emissiveIntensity = stand.baseRimEmissive + 2.1 * glow;
    closeMat.opacity = closeA;
    scene.updateMatrixWorld(true);
    renderer.autoClear = true;
    renderer.render(scene, camera);
    if (closeA > 0.005) {
      renderer.autoClear = false;
      renderer.render(hud, hudCam);
    }
    stopLoop(renderer);
    ferrisMask.dirty = true;
    standMask.dirty = true;
  }

  /** the turn nearest to his front (the rest pose's), and whether he is facing away from it */
  const homeYaw = () => REST.yaw + Math.round((yaw - REST.yaw) / (Math.PI * 2)) * Math.PI * 2;
  const facingAway = () => Math.abs(yaw - homeYaw()) > 1.2;

  /** while he is awake, the pointer near his window (but outside it: inside, the host says where
   *  it is) is something to look at too */
  function watch() {
    if (hovering || drag || standPress || asleep) return;
    const c = host.cursor?.(), f = host.windowFrame?.();
    if (!c || !f) return;
    const x = c[0] - f[0], y = c[1] - f[1];
    const near = x > -W * 0.9 && x < W * 1.9 && y > -H * 0.9 && y < H * 1.9;
    if (near) { gazeAt(x, y); watching = true; }
    else if (watching) { watching = false; lookGoal.x = lookGoal.y = 0; }
  }

  /** one step of everything but the clips; true while something still moves */
  function step(dt: number): boolean {
    const t = now();
    watch();
    // a one-shot is over: back to idling (or to scuttling)
    if (reactionEndsAt > 0 && t >= reactionEndsAt) {
      reactionEndsAt = 0;
      switchClip(lively ? "Scuttle" : asleep ? "Sleep" : "Idle", 0.32);
    }
    if (!drag) {
      if (Math.abs(vel) > 0.02) { yaw += vel * dt; vel *= Math.exp(-2.6 * dt); }
      else vel = 0;
    }
    if (homing) {
      // scuttle round to face front
      const goal = homeYaw(), d = goal - yaw;
      yaw += Math.sign(d) * Math.min(Math.abs(d), 2.2 * dt);
      if (Math.abs(goal - yaw) < 1e-3) { yaw = goal; homing = false; if (!lively) switchClip(asleep ? "Sleep" : "Idle", 0.3); }
    } else if (!drag && Math.abs(vel) < 0.6 && t - turnedAt > 700 && !asleep && !standPress && facingAway()) {
      // the spin nearly over (or the scrolling stopped): a moment, then round he goes
      if (!homeAt) homeAt = t + 500;
      else if (t >= homeAt) { homeAt = 0; homing = true; vel = 0; if (!lively) switchClip("Scuttle", 0.25, true); }
    } else homeAt = 0;
    look.x = damp(look.x, lookGoal.x, 7.5, dt);
    look.y = damp(look.y, lookGoal.y, 7.5, dt);
    glow = glow < 0.004 ? 0 : damp(glow, 0, 3.0, dt);
    closeA = Math.abs(closeA - closeGoal) < 0.01 ? closeGoal : damp(closeA, closeGoal, 12, dt);
    const lookMoving = Math.abs(look.x - lookGoal.x) + Math.abs(look.y - lookGoal.y) > 0.0005;
    const breathing = asleep && t - sleepSince < TIME.sleepBreaths * 1000;
    const busy = !!drag || vel !== 0 || lively || homing || homeAt > 0 || reactionEndsAt > 0 || standPress !== null;
    setFps(asleep && !busy ? 20 : busy || lookMoving ? 60 : 30);
    return busy || lookMoving || breathing || glow > 0 || closeA !== closeGoal || t < awakeUntil;
  }

  function frame() {
    rafPending = false;
    const t = now();
    const dt = Math.min(0.08, Math.max(0.001, (t - lastT) / 1000));
    lastT = t;
    const moving = frozen ? false : step(dt);
    pose(dt);
    draw();
    frames++;
    if (firstFrame) {
      firstFrame = false;
      console.log(`[ferris] first-frame-epoch ${Date.now()} load=${loadMs.toFixed(0)}ms bones=${glb.skeletons[0].bones.length} clips=${glb.animations.map((a) => a.name).join(",")}`);
      // the textures are on the GPU: the decoded pictures can go
      setTimeout(() => { for (const b of glb.bitmaps) b.close(); }, 500);
    }
    if (moving) { rafPending = true; requestAnimationFrame(frame); }
  }

  // ---- behaviour
  function react() {
    glow = 1;
    lively = false;
    switchClip(REACTIONS[reactionIdx++ % REACTIONS.length], 0.18);
  }
  function setLively(on: boolean) {
    lively = on;
    glow = 1;
    switchClip(on ? "Scuttle" : "Idle", 0.22);
  }
  function sleep() {
    if (asleep) return;
    asleep = true; lively = false; sleepSince = now();
    lookGoal.x = lookGoal.y = 0;
    switchClip("Sleep", 0.8);
  }
  function wakeUp(startled = false) {
    if (!asleep) return;
    asleep = false;
    if (startled) { glow = 1; switchClip("Happy", 0.2); } else switchClip("Idle", 0.5);
  }
  /** left alone: a breath, a glance, a snap or a wave now and then; asleep after a while */
  function fidget() {
    setTimeout(fidget, (TIME.fidget[0] + rand() * (TIME.fidget[1] - TIME.fidget[0])) * 1000);
    if (bench || frozen || drag || standPress || hovering || lively || asleep || reactionEndsAt > 0) return;
    const t = now();
    if (t - lastInput > TIME.sleepAfter * 1000) { sleep(); return; }
    const r = rand();
    if (r < 0.4) wake(4000); // breathe (the idle loop)
    else if (r < 0.7) {
      lookGoal.x = (rand() < 0.5 ? -1 : 1) * (0.3 + rand() * 0.3);
      lookGoal.y = -0.15 + rand() * 0.2;
      wake(1800);
      setTimeout(() => { if (!hovering) { lookGoal.x = lookGoal.y = 0; wake(900); } }, 1500);
    } else if (r < 0.88) switchClip("Snap", 0.2);
    else switchClip("Wave", 0.2);
  }

  /** the stand: AppKit drags the window from the mouse-down on; the page polls the button for
   *  the drop. A short press that hardly moved the window is a click */
  function standDown() {
    standPress = { t: now(), frame: host.windowFrame?.() ?? null };
    setCursor("grabbing");
    interacted();
    if (host.mouseButtons || heldOverride !== null) {
      desktop.dragWindow();
      setTimeout(standPoll, 30);
    }
  }
  function standPoll() {
    if (!standPress) return;
    if (held()) { setTimeout(standPoll, 30); return; }
    standUp();
  }
  function standUp() {
    const p = standPress;
    standPress = null;
    if (!p) return;
    setCursor("default");
    const f = host.windowFrame?.() ?? null;
    const moved = p.frame && f ? Math.hypot(f[0] - p.frame[0], f[1] - p.frame[1]) : 0;
    if (moved < 4 && now() - p.t < 350) {
      // a click on the stand: the next clip
      const next = CLIP_ORDER[(CLIP_ORDER.indexOf(clip) + 1) % CLIP_ORDER.length];
      lively = next === "Scuttle";
      asleep = next === "Sleep";
      if (asleep) sleepSince = now();
      glow = 0.85;
      switchClip(next, 0.24, next === "Scuttle");
    }
    interacted();
  }

  function hover(x: number, y: number) {
    if (asleep) wakeUp();
    hovering = true;
    lastInput = now();
    gazeAt(x, y);
    closeGoal = 1;
    clearTimeout(hoverTimer);
    // a fallback for a leave that never comes: the host says "leave" when the pointer goes
    hoverTimer = setTimeout(() => { hovering = false; lookGoal.x = lookGoal.y = 0; closeGoal = 0; wake(900); }, 4000) as unknown as number;
    wake(1500);
  }

  // ---- input from the host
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
          pitch = clamp(drag.pitch + dy * 0.008, -0.45, 0.55);
          const ddt = Math.max(1, t - drag.lt) / 1000;
          vel = damp(vel, (yaw - prev) / ddt, 18, ddt);
          drag.lt = t;
          wake(1500);
          break;
        }
        if (standPress) break;
        const p = pickAt(a, b);
        setCursor(p === "stand" ? "grab" : p === "close" ? "pointer" : "default");
        hover(a, b);
        break;
      }
      case "near":
        if (!drag && !standPress) hover(a, b);
        break;
      case "down": {
        if (c !== 0) break;
        const p = pickAt(a, b);
        if (p === "close") { quit(); break; }
        if (p === "stand") { standDown(); break; }
        if (p === "ferris") {
          drag = { x: a, y: b, yaw, pitch, t: now(), lt: now(), moved: false };
          vel = 0;
          if (homing) { homing = false; if (!lively) switchClip("Idle", 0.2); }
          homeAt = 0;
          lookGoal.x = lookGoal.y = 0;
          lastInput = now(); // asleep, he stays so until the up: a click startles him awake
          wake(2000);
        }
        break;
      }
      case "up": {
        if (standPress) { if (!held()) standUp(); break; }
        if (!drag) { setCursor("default"); break; }
        const click = !drag.moved && now() - drag.t < 300;
        if (now() - drag.lt > 80) vel = 0;
        vel = clamp(vel, -9, 9);
        drag = null;
        if (click) {
          if (asleep) { wakeUp(true); lastClick = 0; }
          else if (now() - lastClick < 380) { lastClick = 0; setLively(!lively); } // double-click
          else { lastClick = now(); react(); }
        }
        interacted();
        break;
      }
      case "leave":
        hovering = false;
        lookGoal.x = lookGoal.y = 0;
        closeGoal = 0;
        clearTimeout(hoverTimer);
        wake(900);
        break;
      case "wheel":
        if (homing) { homing = false; if (!lively) switchClip("Idle", 0.2); }
        turnedAt = now();
        yaw += a * 0.006;
        pitch = clamp(pitch + b * 0.004, -0.45, 0.55);
        vel = 0;
        interacted(1500);
        break;
      case "smartzoom":
        setLively(!lively);
        interacted();
        break;
      case "key": {
        const [name] = (text ?? "").split("\u0000");
        if ((name === "q" || name === "w") && a & 1) { quit(); break; }
        if (name === " ") setLively(!lively);
        else if (name >= "1" && name <= "6") {
          const next = CLIP_ORDER[Number(name) - 1];
          lively = next === "Scuttle";
          asleep = next === "Sleep";
          if (asleep) sleepSince = now();
          glow = 0.8;
          switchClip(next, 0.2, next === "Scuttle");
        }
        interacted();
        break;
      }
      case "visibility":
        if (a) wake(1200);
        break;
    }
  };

  function save() {
    desktop.writeConfig(JSON.stringify({ yaw: ((yaw % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2), pitch }));
  }
  function quit() {
    save();
    desktop.quit();
  }
  (globalThis as any).__desktop_quit = save;

  setFps(30);
  if (bench && bench !== "idle") { lively = true; awakeUntil = Infinity; switchClip("Scuttle", 0, true); }
  else if (bench || test) wake(bench ? 0 : 1200);
  else switchClip("Wave", 0.15); // hello
  setTimeout(fidget, (TIME.fidget[0] + rand() * 4) * 1000);

  // ---- test hooks (headless tests, shots, take directors)
  (globalThis as any).__ferris_test = {
    get state() {
      return { yaw, pitch, lively, asleep, vel, frames, glow, clip, fps, hovering, homing, close: closeA, look: { ...look }, standHeld: standPress !== null };
    },
    get skeletonInfo() {
      const sk = glb.skeletons[0];
      return {
        skinnedMeshCount: glb.skinnedMeshes.length,
        boneCount: sk.bones.length,
        boneNames: sk.bones.map((b) => b.name),
        clips: glb.animations.map((a) => ({ name: a.name, duration: Number(a.duration.toFixed(2)), tracks: a.tracks.length })),
      };
    },
    boneWorldPos: (name: string) => {
      const b = glb.bones.get(name);
      if (!b) return null;
      const v = b.getWorldPosition(new THREE.Vector3());
      return { x: Number(v.x.toFixed(4)), y: Number(v.y.toFixed(4)), z: Number(v.z.toFixed(4)) };
    },
    /** a bone's place in the window (px) */
    where: (name: string) => { const b = glb.bones.get(name); return b ? project(b.getWorldPosition(new THREE.Vector3())) : null; },
    /** turn the turntable */
    pose: (y: number, p: number) => { yaw = y; pitch = p; vel = 0; wake(200); },
    /** draw clip `name` at time t (s), the clock stopped (tests, shots) */
    setClipTime: (name: ClipName, timeSec: number) => {
      const a = actions.get(name);
      if (!a) throw new Error(`unknown clip ${name}`);
      frozen = true;
      lively = false;
      reactionEndsAt = 0;
      head.quaternion.copy(headBase);
      mixer.stopAllAction();
      a.reset().setEffectiveWeight(1).setEffectiveTimeScale(1).play();
      current = a;
      clip = name;
      mixer.setTime(timeSec);
      headBase.copy(head.quaternion);
      pose(0);
      draw();
    },
    unfreeze: () => { frozen = false; wake(400); },
    /** live behaviour, as a click or a key would start it */
    play: (name: ClipName) => { if (name === "Scuttle") setLively(true); else if (name === "Sleep") sleep(); else { glow = 1; switchClip(name, 0.18); } },
    lively: setLively,
    /** stay awake (breathing, watching the pointer) for ms */
    wake: (ms: number) => wake(ms),
    sleep,
    wakeUp,
    /** look at window point (x, y) (null: ahead) */
    lookAt: (x: number | null, y = 0) => { if (x === null) lookGoal.x = lookGoal.y = 0; else gazeAt(x, y); wake(1500); },
    /** pretend the left button is held (true), released (false), or ask the host (null) */
    hold: (on: boolean | null) => { heldOverride = on; },
    layout: () => ({ width: W, height: H, stand: standFootprint(camera, W, H, yaw, pitch) }),
    input: (...a: unknown[]) => (globalThis as any).__desktop_input(...a),
    hit: (x: number, y: number) => pickAt(x, y),
    project: (v: { x: number; y: number; z: number }) => project(new THREE.Vector3(v.x, v.y, v.z)),
    wait,
    shot: async (path: string) => {
      await wait(60);
      sys.shot(path);
      if (frozen) { pose(0); draw(); } else wake(80);
      await wait(160);
    },
    exit: (code = 0) => sys.exit(code),
  };
}

(globalThis as any).__ferris_boot = main().catch((e) => {
  console.error("ferris boot failed:", e?.stack ?? e);
  sys.exit(1);
});
