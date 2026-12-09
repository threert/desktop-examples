// Shared by Myriad's recording scripts (tools/record.mjs at the repository root prepends this to
// each clip and runs it with --scene demo: the sample library, nobody's photos). The page runs on
// the host's virtual clock (--record): waits are page time, one frame is exactly 1/60 s, so the
// choreography is exact however long a frame takes to render. Input goes through the app's own
// handlers (__myriad.emit); the pointer is drawn by the app (__myriad.pointer).
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const FRAME = 1000 / 60;
let recStart = null;
const ptr = { x: 0, y: 0 };

/** the galaxy fully learned (feature-print arms, aesthetics) and at rest; waits in real time (on
 *  the virtual clock page waits jump) */
async function ready() {
  const t0 = Date.now();
  while (!(globalThis.__myriad && __myriad.frames > 1 && __myriad.galaxy?.n && __myriad.settled)) {
    // a real library's first launch learns for many minutes (the sample one: seconds)
    if (Date.now() - t0 > 45 * 60000) throw new Error("the galaxy never settled");
    await wait(100);
  }
  return __myriad;
}

function startRecording() {
  __native.desktop.record(true);
  recStart = performance.now();
  console.log("[rec] recording");
  // a frame every 1/60 s, also while the app rests (it draws only while something moves, and
  // only drawn frames go into the video: without this every pause would be cut out)
  const beat = () => { if (recStart == null) return; __myriad.kick(); setTimeout(beat, FRAME); };
  beat();
}

function finish() {
  __native.desktop.record(false);
  console.log(`[rec] done at ${((performance.now() - recStart) / 1000).toFixed(2)} s`);
  __native.sys.exit(0);
}

/** seconds into the clip (for the log) */
const at = (what) => console.log(`[rec] ${((performance.now() - (recStart ?? performance.now())) / 1000).toFixed(2)} s: ${what}`);

const easeInOut = (k) => (k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2);
const emit = (e) => __myriad.emit(e);

/** the pointer appears at (x, y) */
function enter(x, y) { ptr.x = x; ptr.y = y; emit({ kind: "move", x, y }); }

/** move the pointer to (x, y) over `ms`, one move event per frame */
async function glide(x, y, ms = 600) {
  const x0 = ptr.x, y0 = ptr.y, n = Math.max(1, Math.round(ms / FRAME));
  for (let i = 1; i <= n; i++) {
    const e = easeInOut(i / n);
    ptr.x = x0 + (x - x0) * e; ptr.y = y0 + (y - y0) * e;
    emit({ kind: "move", x: ptr.x, y: ptr.y });
    await wait(FRAME);
  }
}

/** press, move along `path(k)` (k 0..1, eased) over `ms`, release while still moving (a flick) */
async function drag(dx, dy, ms = 1200) {
  const x0 = ptr.x, y0 = ptr.y, n = Math.max(2, Math.round(ms / FRAME));
  emit({ kind: "down", x: x0, y: y0, button: 0 });
  await wait(FRAME);
  // ease in, then keep the speed to the end so the release carries on turning
  for (let i = 1; i <= n; i++) {
    const k = i / n, e = k < 0.4 ? (k * k) / 0.8 : 0.2 + (k - 0.4);
    const f = e / 0.8;
    ptr.x = x0 + dx * f; ptr.y = y0 + dy * f;
    emit({ kind: "move", x: ptr.x, y: ptr.y });
    await wait(FRAME);
  }
  emit({ kind: "up", x: ptr.x, y: ptr.y, button: 0 });
}

async function click(holdMs = 90) {
  emit({ kind: "down", x: ptr.x, y: ptr.y, button: 0 });
  await wait(holdMs);
  emit({ kind: "up", x: ptr.x, y: ptr.y, button: 0 });
}

/** a trackpad pinch at the pointer: zoom by `factor` in all (< 1 dives in), over `ms`, with a
 *  bell-shaped speed (fingers start and end slowly) */
async function pinch(factor, ms = 1800) {
  const total = -Math.log(factor) / 1.6, n = Math.max(2, Math.round(ms / FRAME));
  let norm = 0;
  for (let i = 0; i < n; i++) norm += Math.sin((Math.PI * (i + 0.5)) / n) ** 2;
  for (let i = 0; i < n; i++) {
    emit({ kind: "pinch", delta: (total * Math.sin((Math.PI * (i + 0.5)) / n) ** 2) / norm });
    await wait(FRAME);
  }
}

/** two fingers across the trackpad by (dx, dy) px over `ms`, then macOS's momentum events */
async function pan(dx, dy, ms = 1000) {
  const n = Math.max(2, Math.round(ms / FRAME));
  emit({ kind: "wheel", dx: 0, dy: 0, lines: false, phase: "start" });
  let norm = 0;
  for (let i = 0; i < n; i++) norm += Math.sin((Math.PI * (i + 0.5)) / n);
  let vx = 0, vy = 0;
  for (let i = 0; i < n; i++) {
    const w = Math.sin((Math.PI * (i + 0.5)) / n) / norm;
    // the fingers lift while still moving a little: the momentum carries that speed on
    const k = i / n < 0.5 ? w : Math.max(w, 0.5 / n);
    vx = dx * k; vy = dy * k;
    emit({ kind: "wheel", dx: vx, dy: vy, lines: false, phase: "move" });
    await wait(FRAME);
  }
  emit({ kind: "wheel", dx: 0, dy: 0, lines: false, phase: "end" });
  for (let i = 0; i < 40; i++) {
    const d = Math.exp(-i / 9);
    emit({ kind: "wheel", dx: vx * d, dy: vy * d, lines: false, phase: "move" });
    await wait(FRAME);
  }
}

function key(k) { emit({ kind: "key", key: k, text: k.length === 1 ? k : "", mods: 0, repeat: false }); }
