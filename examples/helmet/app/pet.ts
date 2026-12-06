// The helmet pet's behaviour, shared by both renderers (examples/helmet with lite,
// examples/helmet-three with three.js): state, input, the frame governor and the test hooks. A
// view only turns a Pose into a picture, so the same input gives both the same frames.
//
//   drag the helmet: turn it (let go mid-swipe and it keeps turning)
//   drag the stand: move the pet          double-click / Space: showcase spin
//   click: the visor flashes              hover: it looks at the cursor; the close button shows
//
// Frames are drawn only while something moves: a resting helmet costs no frames at all. Every
// transparent pixel clicks through to the desktop (the host asks `__desktop_hit`).
import { desktop, sys } from "./desktop.ts";
import { CLOSE, SCENE } from "./scene.ts";

/** Everything a view needs to draw a frame. */
export interface Pose {
  /** the helmet's orientation (YXZ Euler, radians) and its hover height */
  pitch: number;
  yaw: number;
  roll: number;
  floatY: number;
  /** emissive intensities: the visor and the stand's rim */
  visorEmissive: number;
  rimEmissive: number;
  /** the close button's opacity */
  closeOpacity: number;
}

export interface View {
  readonly W: number;
  readonly H: number;
  /** draw one frame */
  render(p: Pose): void;
  /** which part covers window pixel (x, y), for the current pose */
  pick(x: number, y: number): "helmet" | "stand" | null;
  /** world point → window px (tests) */
  project(x: number, y: number, z: number): { x: number; y: number };
  /** once the first frame is on screen (drop CPU copies of textures …) */
  afterFirstFrame?(): void;
  /** view-specific test hooks */
  hooks?: Record<string, unknown>;
}

const now = () => performance.now();
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
const damp = (a: number, b: number, rate: number, dt: number) => b + (a - b) * Math.exp(-rate * dt);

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

export function runPet(view: View, o: { tag: string; loadMs: number }) {
  const { W, H } = view;
  const bench = desktop.info().bench ?? null; // "idle" | "spin" (bench/measure.mjs): input ignored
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
  /** the last 600 view.render() times (ms): JS + bridge, not GPU */
  const renderMs = new Float64Array(600);
  /** tests: a fixed pose (no bob, given glow and close button) */
  let frozen: Partial<Pose> | null = null;
  const pose: Pose = { pitch: 0, yaw: 0, roll: 0, floatY: SCENE.floatY, visorEmissive: 1, rimEmissive: SCENE.rim.emissiveIntensity, closeOpacity: 0 };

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
    pose.floatY = SCENE.floatY + Math.sin(bobPhase) * 0.035 * bob;
    pose.pitch = pitch + look.y;
    pose.yaw = yaw + look.x;
    pose.roll = Math.sin(bobPhase * 0.5) * 0.02 * bob;
    pose.visorEmissive = 1 + 2.2 * glow;
    pose.rimEmissive = SCENE.rim.emissiveIntensity + 1.2 * glow;
    pose.closeOpacity = closeA;
    if (frozen) Object.assign(pose, frozen);
    const lookMoving = Math.abs(look.x - lookGoal.x) + Math.abs(look.y - lookGoal.y) > 0.0005;
    return !frozen && (!!drag || spin || vel !== 0 || lookMoving || glow > 0 || closeA !== closeGoal || bob > 0 || awake);
  }
  function frame() {
    rafPending = false;
    const t = now();
    const dt = Math.min(0.1, Math.max(0.001, (t - lastT) / 1000));
    lastT = t;
    const moving = step(dt);
    const r0 = now();
    view.render(pose);
    renderMs[frames % renderMs.length] = now() - r0;
    frames++;
    if (firstFrame) {
      firstFrame = false;
      console.log(`[${o.tag}] first-frame-epoch ${Date.now()} load=${o.loadMs.toFixed(0)}ms`);
      setTimeout(() => view.afterFirstFrame?.(), 500);
    }
    if (moving) { rafPending = true; requestAnimationFrame(frame); }
  }

  function pickAt(x: number, y: number): "close" | "helmet" | "stand" | null {
    if (pose.closeOpacity > 0.3 && Math.hypot(x - CLOSE.x(W), y - CLOSE.y) <= CLOSE.r + 2) return "close";
    return view.pick(x, y);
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
    /** draw an exact pose (parity tests): no bob, no easing */
    freeze: (p: Partial<Pose> | null) => { frozen = p ? { pitch: REST.pitch, yaw: REST.yaw, roll: 0, floatY: SCENE.floatY, visorEmissive: 1, rimEmissive: SCENE.rim.emissiveIntensity, closeOpacity: 0, ...p } : null; wake(); },
    spin: (on: boolean) => { spin = on; wake(); },
    /** median / p90 of view.render() over the last n frames (ms) */
    renderStats: (n = 300) => {
      const k = Math.min(n, frames, renderMs.length);
      const v = Array.from({ length: k }, (_, i) => renderMs[(frames - 1 - i + renderMs.length) % renderMs.length]).sort((a, b) => a - b);
      return { n: k, median: v[k >> 1], p90: v[Math.floor(k * 0.9)] };
    },
    input: (...a: unknown[]) => (globalThis as any).__desktop_input(...a),
    hit: (x: number, y: number) => pickAt(x, y),
    project: (v: { x: number; y: number; z: number }) => view.project(v.x, v.y, v.z),
    wait,
    shot: async (path: string) => { await wait(60); sys.shot(path); wake(); await wait(150); },
    exit: (code = 0) => sys.exit(code),
    ...view.hooks,
  };
}
