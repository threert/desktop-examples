// Shared by the recording scripts (tools/record.mjs at the repository root prepends this to each). Runs in the page on the
// host's virtual clock (--record): setTimeout waits are page time, so the choreography is exact.
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const FRAME = 1000 / 60;
let recStart = null;

async function ready() {
  while (!(globalThis.__iconremix && __iconremix.frames > 1)) await wait(FRAME);
  return __iconremix;
}

/** Sounds are not played while rendering (the machine stays quiet): each is logged with its time
 *  into the video, and tools/record.mjs mixes the system's own sound files into the soundtrack. */
function hookSounds() {
  ThreeRT.os.playSound = (name, opts = {}) => {
    if (recStart != null) console.log(`[sfx] ${(performance.now() - recStart).toFixed(1)} ${(opts.volume ?? 1).toFixed(3)} ${name}`);
    return true;
  };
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

const easeInOut = (k) => (k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2);

/** Move the (drawn) pointer to (x, y) over `ms`, one move event per frame. `to` may be a function
 *  re-evaluated every frame (to follow something that moves). */
async function glide(R, to, ms = 500) {
  const p = R.stage.pointer;
  const first = typeof to === "function" ? to() : to;
  const x0 = p.in ? p.x : first.x, y0 = p.in ? p.y : first.y;
  const n = Math.max(1, Math.round(ms / FRAME));
  for (let i = 1; i <= n; i++) {
    const t = typeof to === "function" ? to() : to;
    const e = easeInOut(i / n);
    R.emit({ kind: "move", x: x0 + (t.x - x0) * e, y: y0 + (t.y - y0) * e });
    await wait(FRAME);
  }
}

async function click(R, x, y, holdMs = 80) {
  R.emit({ kind: "down", x, y, button: 0 });
  await wait(holdMs);
  R.emit({ kind: "up", x, y, button: 0 });
}

/** world position → pointer coordinates (css px) */
function screenOf(R, v) {
  const s = v.clone().project(R.stage.camera);
  return { x: (s.x * 0.5 + 0.5) * R.stage.W, y: (-s.y * 0.5 + 0.5) * R.stage.H };
}
