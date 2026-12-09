// Shared by Diorama's recording scripts (tools/record.mjs prepends it). Runs in the page on the
// host's virtual clock (--record): waits are page time, so the choreography is exact; the app's
// time-sliced loading simply finishes within one (virtual) frame.
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const FRAME = 1000 / 60;
let recStart = null;

/** the app, once stage `k` is up with its depth */
async function ready(k = 0) {
  while (!(globalThis.__diorama && __diorama.source && __diorama.ready(k))) await wait(FRAME);
  const D = __diorama;
  while (!(D.slots.find((s) => s.k === k) || {}).deep) await wait(FRAME);
  return D;
}

/** a resting page draws nothing (and would skip time in the video): ask for a frame every beat */
let alive = false;
function keepDrawing() {
  if (alive) return;
  alive = true;
  const tick = () => { if (!alive) return; __diorama.wake(); requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
}

function startRecording() {
  keepDrawing();
  __native.desktop.record(true);
  recStart = performance.now();
}

function finish() {
  __native.desktop.record(false);
  alive = false;
  console.log(`[rec] done at ${((performance.now() - recStart) / 1000).toFixed(2)} s`);
  __native.sys.exit(0);
}

const easeInOut = (k) => (k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2);
const W = () => globalThis.innerWidth || 1280, H = () => globalThis.innerHeight || 800;

/** the pointer, gliding to (fx·width, fy·height) over `ms`: one move event per frame */
async function glide(D, fx, fy, ms = 1000) {
  const x0 = D.state.px, y0 = D.state.py;
  const x1 = fx * W(), y1 = fy * H();
  const n = Math.max(1, Math.round(ms / FRAME));
  for (let i = 1; i <= n; i++) {
    const e = easeInOut(i / n);
    D.emit({ kind: "move", x: x0 + (x1 - x0) * e, y: y0 + (y1 - y0) * e });
    await wait(FRAME);
  }
}

/** press, drag along the points ([fx, fy, ms] each), release */
async function drag(D, points) {
  D.emit({ kind: "down", x: D.state.px, y: D.state.py, button: 0 });
  await wait(FRAME);
  for (const [fx, fy, ms] of points) await glide(D, fx, fy, ms);
  D.emit({ kind: "up", x: D.state.px, y: D.state.py, button: 0 });
}

/** look around wider than the pointer's range (the reveal budget still holds): eases the camera's
 *  look target to (x, y) in pointer units (±1 = the pointer at the window's edge) over `ms` */
async function look(D, x, y, ms = 1500) {
  const x0 = D.state.parTarget.x, y0 = D.state.parTarget.y;
  const n = Math.max(1, Math.round(ms / FRAME));
  for (let i = 1; i <= n; i++) {
    const e = easeInOut(i / n);
    D.state.parTarget.set(x0 + (x - x0) * e, y0 + (y - y0) * e);
    await wait(FRAME);
  }
}

function key(D, k) { D.emit({ kind: "key", key: k, text: "", mods: 0, repeat: false }); }
