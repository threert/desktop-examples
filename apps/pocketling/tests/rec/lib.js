// Ported from Pocketling by Kevin Ngo (https://x.com/kevin_t_ngo), https://github.com/kevintngo/pocketling, MIT.
//
// Shared by the recording scripts (tools/record.mjs prepends it). Runs in the page on the host's virtual clock
// (--record), on the simulated desk (--scene desk): setTimeout waits are page time, so the
// choreography is exact. Record with
//   apps/pocketling/tools/desk.sh /tmp/pocketling-desk Sonoma 3840x2400
//   node tools/record.mjs pocketling --scene desk --resources /tmp/pocketling-desk --size 1280x800@1.5
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const FRAME = 1000 / 60;
let recStart = null;
let P, D, desk;

async function ready() {
  await globalThis.__pocketling_boot;
  P = globalThis.__pocketling; D = P.device; desk = P.desk;
  while (P.frames < 2) await wait(FRAME);
  return P;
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

function mark(what) { console.log(`[rec] ${((performance.now() - (recStart ?? performance.now())) / 1000).toFixed(2)} s ${what}`); }

const easeInOut = (k) => (k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2);
const lerp = (a, b, t) => a + (b - a) * t;

/** a point of the toy (its cm) → desk points, where the toy is now */
function on(x, y, z) { const p = D.where(x, y, z); return { x: desk.win.x + p.x, y: desk.win.y + p.y }; }
const keyAt = (id) => { const b = D.dims.BTNS.find((k) => k.id === id); return on(b.x, b.y, b.zs + 0.15); };
const screenAt = (u = 0.5, v = 0.5) => on(D.dims.BX + (u - 0.5) * D.dims.LCD_ACTIVE, D.dims.BY + (v - 0.5) * D.dims.LCD_ACTIVE, D.dims.LCD_Z);
const bodyAt = () => on(-2.75, 0.4, 1.0);
const petCentre = () => on(0.3, 0.0, 0);

/** move the pointer to `to` ({x, y} or a function of time) over `ms`, one move per frame */
async function glide(to, ms = 500, ease = easeInOut) {
  const p = desk.ptr;
  const first = typeof to === "function" ? to() : to;
  const x0 = p.x < -50 ? first.x : p.x, y0 = p.y < -50 ? first.y : p.y;
  const n = Math.max(1, Math.round(ms / FRAME));
  for (let i = 1; i <= n; i++) {
    const t = typeof to === "function" ? to() : to;
    const e = ease(i / n);
    desk.pointer("move", lerp(x0, t.x, e), lerp(y0, t.y, e));
    await wait(FRAME);
  }
}

async function click(holdMs = 110) {
  desk.pointer("down", desk.ptr.x, desk.ptr.y, 0);
  await wait(holdMs);
  desk.pointer("up", desk.ptr.x, desk.ptr.y, 0);
}

/** ease the camera to the desk point (x, y) at `zoom` over `ms` (x, y may follow a function) */
async function camTo(to, zoom, ms = 900) {
  const v = desk.view;
  const x0 = v.x, y0 = v.y, z0 = v.z;
  const n = Math.max(1, Math.round(ms / FRAME));
  for (let i = 1; i <= n; i++) {
    const t = typeof to === "function" ? to() : to;
    const e = easeInOut(i / n);
    desk.setView(lerp(x0, t.x, e), lerp(y0, t.y, e), lerp(z0, zoom, e));
    await wait(FRAME);
  }
}

/** until the creature can take a key (upstream ignores keys during a non-interruptible act) */
async function free(maxMs = 6000) {
  const b = P.pet.debug.brain;
  for (let t = 0; t < maxMs && b.act && !b.act.soft; t += FRAME) await wait(FRAME);
}
