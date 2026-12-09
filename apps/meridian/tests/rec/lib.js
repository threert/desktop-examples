// Shared by Meridian's recording scripts (tools/record.mjs prepends this to each clip). Runs in the
// page on the host's virtual clock (--record): every wait is page time, so the choreography is
// exact whatever a frame costs. Only the synthetic library (`--scene demo`): nobody's photos.
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const FRAME = 1000 / 60;
let recStart = null;

/** the app, loaded (every texture and material warmed) */
async function ready() {
  while (!(globalThis.__meridian && __meridian.ready)) await wait(FRAME);
  return __meridian;
}

function startRecording() {
  __native.desktop.record(true);
  recStart = performance.now();
}

function finish() {
  __native.desktop.record(false);
  console.log(`[rec] done at ${((performance.now() - recStart) / 1000).toFixed(2)} s`);
  __native.sys.exit(0);
}

/** wait while drawing every frame: an app at rest draws nothing and the virtual clock would jump
 *  over the pause (a held moment would vanish from the video) */
async function hold(ms) {
  const n = Math.max(1, Math.round(ms / FRAME));
  for (let i = 0; i < n; i++) { __meridian.wake(); await wait(FRAME); }
}

/** seconds into the video, for the log */
const at = () => ((performance.now() - (recStart ?? performance.now())) / 1000).toFixed(2);

const easeInOut = (k) => (k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2);
const input = (kind, a, b, d, text) => globalThis.__desktop_input(kind, a, b, d, text);

/** the pointer (not drawn: the host has no cursor in a recording, but hover cards follow it) */
const pointer = { x: 0, y: 0, in: false };
async function glide(to, ms = 500) {
  const first = typeof to === "function" ? to() : to;
  const x0 = pointer.in ? pointer.x : first.x, y0 = pointer.in ? pointer.y : first.y;
  const n = Math.max(1, Math.round(ms / FRAME));
  for (let i = 1; i <= n; i++) {
    const t = typeof to === "function" ? to() : to;
    const e = easeInOut(i / n);
    pointer.x = x0 + (t.x - x0) * e; pointer.y = y0 + (t.y - y0) * e; pointer.in = true;
    input("move", pointer.x, pointer.y, 0);
    __meridian.wake();
    await wait(FRAME);
  }
}
async function click(x = pointer.x, y = pointer.y, holdMs = 90) {
  input("down", x, y, 0);
  await hold(holdMs);
  input("up", x, y, 0);
}
function key(k, text = k) { input("key", 0, 0, 0, `${k}\u0000${text}`); input("keyup", 0, 0, 0, k); }
/** a trackpad scroll gesture: `total` px of dy spread over `ms`, eased */
async function scroll(total, ms = 800) {
  const n = Math.max(2, Math.round(ms / FRAME));
  let prev = 0;
  for (let i = 1; i <= n; i++) {
    const v = total * easeInOut(i / n);
    input("wheel", 0, v - prev, 0, i === 1 ? "start" : i === n ? "end" : "changed");
    prev = v;
    __meridian.wake();
    await wait(FRAME);
  }
}

/** a point on the globe (unit vector) → pointer coordinates (CSS px) */
function screenOf(m, p) {
  const s = [0, 0, 0];
  m.cam.project(p, s);
  return { x: s[0], y: s[1] };
}
const toVec = (lat, lon) => {
  const la = lat * Math.PI / 180, lo = lon * Math.PI / 180;
  return [Math.cos(la) * Math.sin(lo), Math.sin(la), Math.cos(la) * Math.cos(lo)];
};
