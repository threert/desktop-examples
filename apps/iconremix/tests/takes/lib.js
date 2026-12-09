// Icon Remix's take helpers (tools/takes/run.mjs puts them after tools/takes/hand.js). Icon Remix
// covers the screen and draws its own pointer (demoCursor), so its directors play the page through
// its own event path (R.emit) instead of the hand. For a take:
//   - its sounds are logged with their time in the take ([sfx] t volume name), not played: the Mac
//     stays quiet and the edit can lay them in;
//   - nothing of the screen goes in but what the take's own capture sees: the app never captures
//     (run.mjs passes --no-capture), and the opening's "screen as it was" is the still run.mjs took
//     through the capture's filter (desktop-still.png in the take's resources: wallpaper, menu bar,
//     Dock); without one, no still at all. No window layout either (Hop's "Your desktop" stretch):
//     no other app's windows, not even as ledges.
const OS = globalThis.ThreeRT.os;
OS.playSound = (name, opts = {}) => {
  console.log(`[sfx] ${((performance.now() - take.t0) / 1000).toFixed(3)} ${(opts.volume ?? 1).toFixed(3)} ${name}`);
  return true;
};
OS.windows = () => [];
OS.captureAccess = () => false;
OS.capture = async () => null;

async function remix() {
  while (!(globalThis.__iconremix && __iconremix.frames > 1)) await wait(FRAME);
  mark(`ready (${HEADLESS ? "headless" : "live"}, mode ${__iconremix.mode})`);
  return __iconremix;
}
/** move Icon Remix's drawn pointer to `to` (css px, or a function) over `ms` */
async function rGlide(R, to, ms = 500) {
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
async function rClick(R, x, y, holdMs = 80) {
  R.emit({ kind: "down", x, y, button: 0 });
  await wait(holdMs);
  R.emit({ kind: "up", x, y, button: 0 });
}
/** world position → pointer coordinates (css px) */
function screenOf(R, v) {
  const s = v.clone().project(R.stage.camera);
  return { x: (s.x * 0.5 + 0.5) * R.stage.W, y: (-s.y * 0.5 + 0.5) * R.stage.H };
}
