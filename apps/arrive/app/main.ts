// Arrive: ThreeRT arriving on your desktop, for the launch film's opening (take A1).
//
// A ray of light breaks in through the top edge of the screen and bounces three times: off the
// Dock, off the right edge beside the corner where a desk pet is about to appear, and off the top
// edge where it came in, closing a triangle. That is ThreeRT's logo, "Three bounces": the light
// path inside the three.js triangle is the shortest closed path a ray can take in it, three
// bounces. The triangle the ray drew contracts into the mark at the middle of the screen, the
// mark's mesh grows out of the points where the light bounced, and after a beat the mark burns
// away upwards in embers. Then the app quits.
//
// The music's grid: 126 BPM. The ray comes in during bar 1, bounces on bar 2's beats 1, 2 and 3
// (1.905, 2.381, 2.857 s after the start), the mark is whole on beat 4 (3.333 s) and starts to
// burn on bar 3 (3.810 s).
//
//   arrive [--scene launch] [--wait 1.0] [--pet x,y,w,h] [--pet-lead 0.85]
//     --wait      seconds between launch and the start (the window is ready, nothing drawn)
//     --pet       where the pet will appear (logical points): bounce 2 hits the right edge level
//                 with it, and its twinkles land on it
//     --pet-lead  how long before bounce 2 to log "[arrive] cue pet", for a runner that launches
//                 the pet then (it takes about that long to show its first frame)
// The window is the desktop host's overlay: the whole main screen above the menu bar and the
// Dock, transparent and click-through. Headless, the page draws over a picture of the desktop
// (resources/desk-wallpaper.jpg, else a plain graphite gradient).
import * as THREE from "three/webgpu";
import { canvas, desktop, sys } from "./host.ts";
import { CENTROID, Light, MESH, PATH } from "./light.ts";

const info = desktop.info();
const args = info.args ?? [];
const opt = (k: string) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const nums = (s: string | undefined) => s?.split(",").map(Number).filter((n) => Number.isFinite(n));
const now = () => performance.now() / 1000;
const BEAT = 60 / 126;
/** the timeline, s after the start */
export const T = {
  pre: 0.95,           // light gathers behind the top edge
  b1: 4 * BEAT,        // bar 2 beat 1: the Dock
  b2: 5 * BEAT,        // beat 2: the right edge, by the pet
  b3: 6 * BEAT,        // beat 3: the top edge, the triangle closes
  mark: 7 * BEAT,      // beat 4: the mark is whole
  burn: 8 * BEAT,      // bar 3: it burns away
  end: 8 * BEAT + 1.45,
};

function stopLoop(renderer: THREE.WebGPURenderer) {
  (renderer as unknown as { _animation?: { stop(): void } })._animation?.stop();
}
const ease = (k: number) => (k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2);
const clamp01 = (k: number) => Math.min(1, Math.max(0, k));
const smooth = (a: number, b: number, x: number) => { const k = clamp01((x - a) / (b - a)); return k * k * (3 - 2 * k); };
type V2 = [number, number];
const lerp2 = (a: V2, b: V2, k: number): V2 => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
const dist = (a: V2, b: V2) => Math.hypot(a[0] - b[0], a[1] - b[1]);

async function desk(): Promise<THREE.Texture> {
  const bin = info.window === "headless" ? desktop.readBinary("desk-wallpaper.jpg") : null;
  if (bin) {
    const bytes = new Uint8Array(bin);
    const image = await createImageBitmap({ type: "image/jpeg", size: bytes.length, arrayBuffer: () => Promise.resolve(bytes.slice().buffer) } as unknown as Blob,
      { premultiplyAlpha: "none", colorSpaceConversion: "none" }).catch(() => null);
    if (image) {
      const t = new THREE.Texture(image as unknown as HTMLImageElement);
      t.colorSpace = THREE.SRGBColorSpace; t.flipY = false; t.needsUpdate = true;
      return t;
    }
  }
  const c = new OffscreenCanvas(512, 320);
  const g = c.getContext("2d")!;
  const gr = g.createLinearGradient(0, 0, 512, 320);
  gr.addColorStop(0, "#202226"); gr.addColorStop(0.6, "#3d3f44"); gr.addColorStop(1, "#6b665e");
  g.fillStyle = gr; g.fillRect(0, 0, 512, 320);
  const t = new THREE.CanvasTexture(c as unknown as HTMLCanvasElement);
  t.colorSpace = THREE.SRGBColorSpace; t.flipY = false;
  return t;
}

/** Where everything goes, in logical points. */
function plan(W: number, H: number) {
  // the Dock's top edge: the bottom of the screen's visible frame (menu bar and Dock excluded)
  const scr = desktop.screen?.() ?? null;
  const visBottom = scr ? scr.visible[1] + scr.visible[3] - scr.frame[1] : H - 82;
  const dockTop = visBottom < H - 8 ? visBottom : H;
  const pw = 220, ph = 228;
  const pn = nums(opt("--pet"));
  const pet = pn?.length === 4 ? { x: pn[0], y: pn[1], w: pn[2], h: pn[3] } : { x: W - pw - 28, y: dockTop - ph - 4, w: pw, h: ph };
  // the pet's toy sits up and to the left in its window (its shadow falls down and right)
  const pc: V2 = [pet.x + pet.w * 0.37, pet.y + pet.h * 0.4];
  const B1: V2 = [0.4 * W, dockTop];
  const B2: V2 = [W, pc[1]];
  // the top bounce: where the three legs come out most nearly equal (so the light keeps one speed)
  let B3: V2 = [0.6 * W, 0], spread = Infinity;
  for (let x = 0.45 * W; x <= 0.8 * W; x += 1) {
    const b: V2 = [x, 0];
    const l = [dist(b, B1), dist(B1, B2), dist(B2, b)];
    const s = Math.max(...l) - Math.min(...l);
    if (s < spread) { spread = s; B3 = b; }
  }
  // the mark: its mesh's centroid at the middle of the screen, 0.28 of the screen tall
  const s = (0.28 * H) / (59.5 - 4.5);
  const c: V2 = [W / 2, H * 0.47];
  const at = (q: [number, number]): V2 => [c[0] + (q[0] - CENTROID[0]) * s, c[1] + (q[1] - CENTROID[1]) * s];
  const v = PATH.map(at) as V2[];   // light path: left (bottom-left edge's midpoint), top, right
  const m = MESH.map(at) as V2[];   // mesh: bottom, top left, right
  const top = Math.min(...m.map((q) => q[1])), height = Math.max(...m.map((q) => q[1])) - top;
  return { W, H, dockTop, pet, pc, B1, B2, B3, s, c, v, m, top, height };
}

async function main() {
  const W = window.innerWidth, H = window.innerHeight;
  const dpr = window.devicePixelRatio || 1;
  const renderer = new THREE.WebGPURenderer({ canvas, antialias: false, alpha: true });
  renderer.setPixelRatio(dpr);
  renderer.setSize(W, H, false);
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.setClearColor(0x000000, 0);
  await renderer.init();
  const light = new Light(await desk());
  const P = plan(W, H);
  const headless = info.window === "headless";
  const wait = Number(opt("--wait") ?? (headless ? 0.3 : 1.0));
  const petLead = Number(opt("--pet-lead") ?? 0.85);
  const seed = 11;
  const speed = dist(P.B1, P.B2) / (T.b2 - T.b1);
  const tIn = T.b1 - dist(P.B3, P.B1) / speed;
  const legs: [V2, V2, number, number][] = [[P.B3, P.B1, tIn, T.b1], [P.B1, P.B2, T.b1, T.b2], [P.B2, P.B3, T.b2, T.b3]];
  const r = (n: number) => n.toFixed(3);
  console.log(`[arrive] plan: screen ${W}x${H}@${dpr}, Dock top ${P.dockTop.toFixed(0)}, pet ${P.pet.x.toFixed(0)},${P.pet.y.toFixed(0)} ${P.pet.w}x${P.pet.h}; ` +
    `bounces (${P.B1.map((x) => x.toFixed(0))}) (${P.B2.map((x) => x.toFixed(0))}) (${P.B3.map((x) => x.toFixed(0))}) at ${r(T.b1)} ${r(T.b2)} ${r(T.b3)} s, ` +
    `in at ${r(tIn)} s, ${speed.toFixed(0)} pt/s; mark ${r(T.mark)} s, burn ${r(T.burn)} s, end ${r(T.end)} s`);

  // the uniforms that never change
  light.set(1, P.B1[0], P.B1[1], P.B2[0], P.B2[1]);
  light.set(7, P.m[0][0], P.m[0][1], P.m[1][0], P.m[1][1]);
  light.set(9, P.top, P.height, 0, 1);

  let start = Infinity;
  const marks: [number, string][] = [
    [T.b2 - petLead, `cue pet ${P.pet.x.toFixed(0)} ${P.pet.y.toFixed(0)} ${P.pet.w} ${P.pet.h}`],
    [tIn, "in"], [T.b1, "bounce 1"], [T.b2, "bounce 2"], [T.b3, "bounce 3"], [T.mark, "mark"], [T.burn, "burn"],
  ];
  marks.sort((a, b) => a[0] - b[0]);
  let next = 0;
  let frames = 0;

  function frame() {
    const t = now() - start;
    if (!Number.isFinite(t) || t < 0) {
      // waiting: one transparent frame so the window is ready
      light.set(0, -1, dpr, headless ? 1 : 0, seed);
      light.set(4, 0, 0, 0, 1e9);
      light.set(9, P.top, P.height, 0, 0);
      light.render(renderer); stopLoop(renderer);
      return;
    }
    while (next < marks.length && t >= marks[next][0]) {
      console.log(`[arrive] ${marks[next][1]} at ${t.toFixed(3)} s (planned ${r(marks[next][0])})`);
      next++;
    }
    // the head along its legs
    let head: V2 = P.B3;
    for (const [a, b, t0, t1] of legs) if (t >= t0 && t < t1) head = lerp2(a, b, (t - t0) / (t1 - t0));
    const pre = t < tIn ? ease(clamp01((t - T.pre) / (tIn - T.pre))) : Math.exp(-(t - tIn) / 0.08);
    const trail = 1 - smooth(T.b3, T.b3 + 0.3, t);
    // the mark: the triangle contracts into the light path, the mesh grows, it settles, it burns
    const k = ease(clamp01((t - T.b3) / (T.mark - T.b3)));
    const lit = t >= T.b3 ? smooth(T.b3, T.b3 + 0.1, t) : 0;
    const settle = smooth(T.b3 + 0.25, T.mark + 0.1, t);
    const grow = clamp01((t - (T.b3 + 0.2)) / (T.mark - T.b3 - 0.1));
    const v1 = lerp2(P.B1, P.v[0], k), v2 = lerp2(P.B3, P.v[1], k), v3 = lerp2(P.B2, P.v[2], k);
    light.set(0, t, dpr, headless ? 1 : 0, seed);
    light.set(2, P.B3[0], P.B3[1], head[0], head[1]);
    light.set(3, tIn, T.b1, T.b2, T.b3);
    light.set(4, lit, settle, grow, T.burn);
    light.set(5, v1[0], v1[1], v2[0], v2[1]);
    light.set(6, v3[0], v3[1], P.pc[0], P.pc[1]);
    light.set(8, P.m[2][0], P.m[2][1], P.s, Math.max(P.pet.w, P.pet.h) * 0.4);
    light.set(9, P.top, P.height, pre, trail);
    light.render(renderer);
    stopLoop(renderer);
    frames++;
    if (t >= T.end) {
      console.log(`[arrive] end at ${t.toFixed(3)} s, ${frames} frames`);
      if (info.recording) desktop.record?.(false);
      desktop.quit();
      return;
    }
    requestAnimationFrame(frame);
  }

  desktop.setFps(120);
  frame(); // the ready frame
  setTimeout(() => {
    start = now();
    console.log(`[arrive] start (epoch ${Date.now()} ms)`);
    if (info.recording) desktop.record?.(true);
    requestAnimationFrame(frame);
  }, wait * 1000);

  (globalThis as any).__arrive = { plan: P, T, tIn, get frames() { return frames; }, shot: (p: string) => sys.shot(p) };
}

const boot = main().catch((e) => {
  console.error(`[arrive] ${e?.stack ?? e}`);
  sys.exit(1);
});
(globalThis as any).__arrive_boot = boot;
