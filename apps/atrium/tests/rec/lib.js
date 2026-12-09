// Shared by the recording scripts (tools/record.mjs at the repository root prepends this to each).
// Runs in the page on the host's virtual clock (--record): every drawn frame is 1/60 s and
// setTimeout waits are page time, so the choreography is exact whatever a frame costs. Atrium
// draws every frame while recording (no gaps at rest) and turns its resolution governor off.
//   node build.mjs atrium --app --release && node tools/record.mjs atrium --scene demo
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const FRAME = 1000 / 60;
let recStart = null;

// Page waits (setTimeout) are virtual: they jump ahead when nothing draws. What the Mac does
// meanwhile (reading photos, Vision) takes real time, so waits for readiness poll the app's state
// with a real-time limit (Date.now).
async function ready() {
  while (!globalThis.atrium) await wait(50);
  await globalThis.atrium.ready;
  return globalThis.atrium;
}

/** until the pictures in sight are up at the size they want */
async function settled(at, maxMs = 30000) {
  const end = Date.now() + maxMs;
  const up = () => at.pictures.hung.every((h) => !h.visible || (h.tier >= Math.min(h.want, 2) && !h.loading));
  while (Date.now() < end && !(up() && !at.pictures.busy)) await wait(FRAME);
}

/** Before recording: Vision's choice made and hung (a real library; the demo is ranked at once).
 *  A room is re-hung only out of sight, so look into far corners until it is all up. */
async function curated(at, maxMs = 300000) {
  const end = Date.now() + maxMs;
  while (!at.state().scored && Date.now() < end) await wait(100);
  const w = at.walker, pose = { x: w.x, z: w.z, yaw: w.yaw, pitch: w.pitch };
  for (let k = 0; !at.state().curated && Date.now() < end; k++) {
    w.stop(); w.x = k % 2 ? 42 : 6; w.z = 6; w.yaw = k % 2 ? -Math.PI / 4 : Math.PI / 4; w.pitch = 0;
    const until = Date.now() + 1500;
    while (!at.state().curated && Date.now() < until) await wait(FRAME);
  }
  Object.assign(w, pose);
  // (a room title shown on the way round fades before the take)
  await wait(4500);
  console.log(`[rec] curated: ${at.state().curated}`);
}

/** the hung picture of library index i */
const hungOf = (at, i) => at.pictures.hung.find((h) => h.p.index === i) ?? null;

function startRecording() {
  __native.desktop.record(true);
  recStart = performance.now();
}

function finish() {
  __native.desktop.record(false);
  console.log(`[rec] done at ${((performance.now() - recStart) / 1000).toFixed(2)} s`);
  __native.sys.exit(0);
}

/** where stepping up to a picture ends (as main.ts focusOn: the frame fills ~3/4 of the view) */
function focusPose(h) {
  const p = h.p, aspect = innerWidth / innerHeight;
  const ow = p.w + 2 * (p.mat + p.frame), oh = p.h + 2 * (p.mat + p.frame);
  const vfov = (52 * Math.PI) / 180, hfov = 2 * Math.atan(Math.tan(vfov / 2) * aspect);
  const d = Math.max(oh / 0.76 / (2 * Math.tan(vfov / 2)), ow / 0.8 / (2 * Math.tan(hfov / 2)), 0.9);
  return [p.x + p.wall.nx * d, p.z + p.wall.nz * d, Math.atan2(p.wall.nx, p.wall.nz), Math.atan2(p.y - 1.62, d)];
}

/** distance along [0, 1] for a speed that eases up over the first `a` of the time, holds, and eases down */
function cruise(u, a = 0.28) {
  const S = (y) => y * y * y - (y * y * y * y) / 2;
  const total = 1 - a;
  if (u < a) return (a * S(u / a)) / total;
  if (u > 1 - a) return (total - a * S((1 - u) / a)) / total;
  return (a / 2 + (u - a)) / total;
}

/** A camera move through poses [x, z, yaw, pitch] (Catmull-Rom, at an even pace along the path) over `ms`. */
async function fly(at, keys, ms) {
  const w = at.walker;
  w.stop();
  const cr = (a, b, c, d, t) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (-a + 3 * b - 3 * c + d) * t * t * t);
  const at_ = (s) => {
    const n = keys.length - 1, f = Math.min(n - 1e-9, s * n), k = Math.floor(f), t = f - k;
    const P = (i) => keys[Math.max(0, Math.min(n, i))];
    return [0, 1, 2, 3].map((j) => cr(P(k - 1)[j], P(k)[j], P(k + 1)[j], P(k + 2)[j], t));
  };
  // arc length along the curve, so the pace is even whatever the spacing of the keys
  const N = 600, lens = [0];
  let prev = at_(0);
  for (let i = 1; i <= N; i++) { const q = at_(i / N); lens.push(lens[i - 1] + Math.hypot(q[0] - prev[0], q[1] - prev[1])); prev = q; }
  const total = lens[N];
  const byLength = (d) => {
    let i = 1;
    while (i < N && lens[i] < d) i++;
    const f = lens[i] > lens[i - 1] ? (d - lens[i - 1]) / (lens[i] - lens[i - 1]) : 0;
    return at_((i - 1 + f) / N);
  };
  const t0 = performance.now();
  for (;;) {
    const u = Math.min(1, (performance.now() - t0) / ms);
    const p = byLength(cruise(u) * total);
    w.x = p[0]; w.z = p[1]; w.yaw = p[2]; w.pitch = p[3];
    if (u >= 1) break;
    await wait(FRAME);
  }
}
