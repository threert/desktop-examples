// The hand for launch takes (tools/takes/run.mjs prepends this to a take's director, which the app
// runs as its --test script). A take is a live run of the real app in its real window on the real
// desktop, recorded by a screen capture, so it cannot use the mouse: nothing here synthesizes OS
// input. Instead the page is played the way the host plays it:
//   - the hand moves in screen points and is fed to the page's own __desktop_hit / __desktop_input
//     exactly as hosts/desktop does (move over a drawn pixel, near over a transparent one, a press
//     held by the page, leave), in window coordinates;
//   - the host calls the hand stands in for are replaced: cursor() is the hand, mouseButtons() its
//     button, dragWindow() moves the window with the hand like AppKit's drag (which swallows the
//     release), focus() does nothing (a take never activates the app);
//   - the real mouse is ignored while the take runs (the window clicks through);
//   - the hand is drawn over the app's frames by its own WebGPU pass (a macOS-style arrow, a ring
//     where it presses), fading at the window's edges; when the hand moves while the app rests, the
//     app's last frame is redrawn under it from a copy.
// Headless (--headless ... --record, a silent rehearsal) the window is virtual: setFrame moves a
// frame the hand believes in, and screen() is a 1512×982 desktop.
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const FRAME = 1000 / 60;
const D = __native.desktop, SYS = __native.sys;
const INFO = D.info();
const HEADLESS = !!INFO.headless;
const lerp = (a, b, t) => a + (b - a) * t;
const easeInOut = (k) => (k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2);
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const take = { t0: performance.now(), name: globalThis.__take_name ?? "take" };
const mark = (what) => console.log(`[take] ${((performance.now() - take.t0) / 1000).toFixed(2)} s ${what}`);

// ---- the window and the screen
let vframe = null;     // headless: the frame the window would have
let asked = null;      // the frame last asked for (setFrame), ahead of the host's answer
const hostSetFrame = D.setFrame ? D.setFrame.bind(D) : () => {};
D.setFrame = (x, y, w, h) => {
  asked = [x ?? frameOf()[0], y ?? frameOf()[1], w, h];
  if (HEADLESS) vframe = asked.slice();
  else hostSetFrame(x, y, w, h);
};
const hostFrame = D.windowFrame ? D.windowFrame.bind(D) : () => null;
D.windowFrame = () => (HEADLESS ? (vframe ??= [560, 300, innerWidth, innerHeight]).slice() : hostFrame());
/** the window's frame as it will be on screen: the last one asked for, else the host's */
function frameOf() {
  const f = D.windowFrame() ?? [0, 0, innerWidth, innerHeight];
  if (asked && Math.abs(asked[0] - f[0]) + Math.abs(asked[1] - f[1]) > 0.5) return asked;
  return f;
}
/** the main screen: frame and visible frame (no menu bar, no Dock), screen points */
function screen() {
  const s = D.screen?.();
  return s ?? { frame: [0, 0, 1512, 982], visible: [0, 33, 1512, 879], scale: 2 };
}
/** put the window at (x, y), keeping its size */
function placeWindow(x, y) {
  const f = D.windowFrame() ?? [0, 0, innerWidth, innerHeight];
  D.setFrame(Math.round(x), Math.round(y), f[2], f[3]);
}

// ---- the real mouse is ignored while the take runs (only the hand plays)
const POINTER = new Set(["move", "near", "down", "up", "leave", "wheel", "key", "keyup", "mods", "pinch", "twist", "smartzoom", "ime-commit", "ime-preedit"]);
let pageInput = null, pageHit = null;
const hostInput = (kind, a, b, c, text) => (POINTER.has(kind) ? undefined : pageInput?.(kind, a, b, c, text));
const hostHit = () => false;
for (const [name, set, host] of [["__desktop_input", (f) => (pageInput = f), hostInput], ["__desktop_hit", (f) => (pageHit = f), hostHit]]) {
  // the page may have installed its hook already (at module load), or do it later (after its boot)
  if (typeof globalThis[name] === "function") set(globalThis[name]);
  Object.defineProperty(globalThis, name, { configurable: true, get: () => host, set });
}
const input = (kind, a = 0, b = 0, c = 0, text) => pageInput?.(kind, a, b, c, text);

// ---- the hand
const hand = { x: -1e4, y: -1e4, down: false, held: false, inside: false, drag: null, pressAt: -1e9, shown: 0, want: 1 };
D.cursor = () => [hand.x, hand.y];
D.mouseButtons = () => (hand.down ? 1 : 0);
D.focus = () => {};
D.dragWindow = () => {
  if (!hand.down) return;
  const f = frameOf();
  hand.drag = { hx: hand.x, hy: hand.y, fx: f[0], fy: f[1] };
};
function local() {
  const f = frameOf();
  return { x: hand.x - f[0], y: hand.y - f[1], w: f[2], h: f[3] };
}
function moveTo(x, y) {
  hand.x = x; hand.y = y;
  if (hand.drag) {
    // AppKit's window drag: the window follows the hand, the page hears nothing
    const f = frameOf();
    D.setFrame(hand.drag.fx + x - hand.drag.hx, hand.drag.fy + y - hand.drag.hy, f[2], f[3]);
  } else {
    const l = local();
    const inside = l.x >= 0 && l.y >= 0 && l.x < l.w && l.y < l.h;
    if (hand.held) input("move", l.x, l.y);
    else if (inside) input(pageHit?.(l.x, l.y) ? "move" : "near", l.x, l.y);
    else if (hand.inside) input("leave");
    hand.inside = inside || hand.held;
  }
  overlay.dirty();
}
function press(button = 0) {
  hand.down = true;
  hand.pressAt = performance.now();
  const l = local();
  const inside = l.x >= 0 && l.y >= 0 && l.x < l.w && l.y < l.h;
  // a press on a transparent pixel would go through to the desktop: the page never hears it
  if (inside && pageHit?.(l.x, l.y)) { hand.held = true; input("down", l.x, l.y, button); }
  overlay.dirty();
}
function release(button = 0) {
  hand.down = false;
  if (hand.drag) {
    // the drag swallowed the release (the page polls mouseButtons())
    hand.drag = null;
    hand.held = false;
  } else if (hand.held) {
    hand.held = false;
    const l = local();
    input("up", l.x, l.y, button);
  }
  overlay.dirty();
}
/** move the hand to `to` ({x, y} in screen points, or a function of nothing) over `ms` */
async function glide(to, ms = 500, ease = easeInOut) {
  const first = typeof to === "function" ? to() : to;
  const x0 = hand.x < -1e3 ? first.x : hand.x, y0 = hand.y < -1e3 ? first.y : hand.y;
  const n = Math.max(1, Math.round(ms / FRAME));
  for (let i = 1; i <= n; i++) {
    const t = typeof to === "function" ? to() : to;
    const e = ease(i / n);
    moveTo(lerp(x0, t.x, e), lerp(y0, t.y, e));
    await wait(FRAME);
  }
}
async function click(holdMs = 90) {
  press();
  await wait(holdMs);
  release();
}
async function doubleClick() {
  await click(70);
  await wait(110);
  await click(70);
}
/** move the hand along path(t) for t in 0..1 over `ms` (a held drag, a circle...) */
async function trace(path, ms) {
  const n = Math.max(1, Math.round(ms / FRAME));
  for (let i = 1; i <= n; i++) {
    const p = path(i / n);
    moveTo(p.x, p.y);
    await wait(FRAME);
  }
}
/** a key on the page's keyboard path (the app need not be active: the director is the keyboard) */
function key(name, text = name.length === 1 ? name : "", mods = 0) {
  input("key", mods, 0, 0, `${name}\u0000${text}`);
}
/** window point (the page's coordinates) → screen point */
function toScreen(p) {
  const f = frameOf();
  return { x: f[0] + p.x, y: f[1] + p.y };
}
/** show (1) or hide (0) the drawn hand, fading over `ms` */
async function showHand(on, ms = 250) {
  hand.want = on ? 1 : 0;
  const from = hand.shown, n = Math.max(1, Math.round(ms / FRAME));
  for (let i = 1; i <= n; i++) { hand.shown = lerp(from, hand.want, i / n); overlay.dirty(); await wait(FRAME); }
}

// ---- the drawn hand: a WebGPU pass over the app's frame
const overlay = (() => {
  const WGSL = /* wgsl */ `
struct U { hand: vec4f, win: vec4f, look: vec4f };
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var saved: texture_2d<f32>;
struct V { @builtin(position) pos: vec4f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> V {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  var v: V; v.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0); return v;
}
// the app's last frame, as it was (premultiplied, unchanged)
@fragment fn fsCopy(v: V) -> @location(0) vec4f { return textureLoad(saved, vec2i(v.pos.xy), 0); }
// signed distance to a polygon (Inigo Quilez, "2D distance functions": sdPolygon)
fn arrow(p: vec2f) -> f32 {
  var a = array<vec2f, 7>(vec2f(0.0, 0.0), vec2f(0.0, 16.6), vec2f(4.0, 12.9), vec2f(6.7, 19.0), vec2f(9.4, 17.9), vec2f(6.8, 12.0), vec2f(12.0, 12.0));
  var d = dot(p - a[0], p - a[0]);
  var s = 1.0;
  var j = 6;
  for (var i = 0; i < 7; i++) {
    let e = a[j] - a[i];
    let w = p - a[i];
    let b = w - e * clamp(dot(w, e) / dot(e, e), 0.0, 1.0);
    d = min(d, dot(b, b));
    let c = vec3<bool>(p.y >= a[i].y, p.y < a[j].y, e.x * w.y > e.y * w.x);
    if (all(c) || all(!c)) { s = -s; }
    j = i;
  }
  return s * sqrt(d);
}
// over: premultiplied colour of the hand (the macOS arrow: black, a white rim, a soft shadow)
@fragment fn fsHand(v: V) -> @location(0) vec4f {
  let s = u.hand.z;                       // device px per point
  let q = (v.pos.xy - u.hand.xy) / s;     // points from the tip
  let d = arrow(q);
  let px = 1.0 / s;                      // one device pixel, in points
  let body = 1.0 - smoothstep(-px, px, d + 1.35);
  let rim = 1.0 - smoothstep(-px, px, d);
  let sh = (1.0 - smoothstep(-0.5, 3.2, arrow(q - vec2f(0.6, 1.6)))) * 0.32;
  var a = max(rim, sh);
  var c = vec3f(1.0) * rim * (1.0 - body) + vec3f(0.0) * body;   // premultiplied
  // the press ring: grows and fades from the tip
  let k = u.look.x;
  if (k >= 0.0 && k < 1.0) {
    let r = length(q);
    let ring = (1.0 - smoothstep(0.9, 2.2, abs(r - (5.0 + k * 20.0)))) * (1.0 - k) * 0.85;
    c = c + vec3f(1.0) * ring * (1.0 - a);
    a = a + ring * (1.0 - a);
  }
  let o = u.hand.w;                       // visibility × the fade at the window's edges
  return vec4f(c * o, a * o);
}`;
  let device = null, ctx = null, hostTex = null, pipeCopy = null, pipeHand = null, ubuf = null, saved = null, bind = null, layout = null;
  let appDrew = false, mine = false, want = false, ready = false;
  const U = new Float32Array(12);

  async function init() {
    const canvas = globalThis.__threertGpuCanvas;
    ctx = canvas?.getContext("webgpu");
    if (!ctx) { console.error("[take] no window canvas"); return; }
    device = await (await navigator.gpu.requestAdapter()).requestDevice();
    // which frames the app drew itself
    hostTex = ctx.getCurrentTexture.bind(ctx);
    ctx.getCurrentTexture = () => { if (!mine) appDrew = true; return hostTex(); };
    const mod = device.createShaderModule({ code: WGSL });
    layout = device.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: "uniform" } },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "unfilterable-float" } },
    ] });
    const pl = device.createPipelineLayout({ bindGroupLayouts: [layout] });
    const format = ctx.getConfiguration()?.format ?? "bgra8unorm";
    const over = { color: { srcFactor: "one", dstFactor: "one-minus-src-alpha" }, alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha" } };
    pipeCopy = device.createRenderPipeline({ layout: pl, vertex: { module: mod, entryPoint: "vs" }, fragment: { module: mod, entryPoint: "fsCopy", targets: [{ format }] }, primitive: { topology: "triangle-list" } });
    pipeHand = device.createRenderPipeline({ layout: pl, vertex: { module: mod, entryPoint: "vs" }, fragment: { module: mod, entryPoint: "fsHand", targets: [{ format, blend: over }] }, primitive: { topology: "triangle-list" } });
    ubuf = device.createBuffer({ size: U.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    // after every frame the host runs: save the app's picture, draw the hand over it
    const rtFrame = __rt.frame;
    __rt.frame = function (now) {
      appDrew = false;
      const r = rtFrame.call(this, now);
      try { after(); } catch (e) { console.error(`[take] overlay: ${e?.stack ?? e}`); }
      return r;
    };
    ready = true;
  }

  function uniforms(tex) {
    const f = frameOf();
    const sx = tex.width / Math.max(1, f[2]);
    const l = local();
    // fade at the window's edges (the arrow reaches ~12 × 19 pt from its tip)
    const m = Math.min(l.x + 4, l.y + 4, f[2] - (l.x + 13), f[3] - (l.y + 20));
    const edge = clamp(m / 22, 0, 1);
    const k = (performance.now() - hand.pressAt) / 420;
    U.set([l.x * sx, l.y * sx, sx * 1.05, hand.shown * edge, 0, 0, tex.width, tex.height, k >= 0 && k < 1 ? k : -1, 0, 0, 0]);
    device.queue.writeBuffer(ubuf, 0, U);
  }

  function after() {
    if (!ready) return;
    const visible = hand.shown > 0.001 && hand.x > -1e3;
    if (!appDrew && !want) return;
    want = false;
    let tex;
    if (appDrew) tex = hostTex();
    else {
      if (!saved) return;
      mine = true; tex = hostTex(); mine = false;
    }
    const enc = device.createCommandEncoder();
    if (appDrew) {
      if (!saved || saved.width !== tex.width || saved.height !== tex.height) {
        saved?.destroy();
        saved = device.createTexture({ size: [tex.width, tex.height], format: tex.format, usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING });
        bind = null;
      }
      enc.copyTextureToTexture({ texture: tex }, { texture: saved }, [tex.width, tex.height]);
    }
    bind ??= device.createBindGroup({ layout, entries: [{ binding: 0, resource: { buffer: ubuf } }, { binding: 1, resource: saved.createView() }] });
    uniforms(tex);
    const pass = enc.beginRenderPass({ colorAttachments: [{ view: tex.createView(), loadOp: appDrew ? "load" : "clear", clearValue: [0, 0, 0, 0], storeOp: "store" }] });
    pass.setBindGroup(0, bind);
    if (!appDrew) { pass.setPipeline(pipeCopy); pass.draw(3); }
    if (visible) { pass.setPipeline(pipeHand); pass.draw(3); }
    pass.end();
    device.queue.submit([enc.finish()]);
    // the press ring animates on its own
    if (visible && performance.now() - hand.pressAt < 450) dirty();
  }

  function dirty() {
    if (want) return;
    want = true;
    requestAnimationFrame(() => {});
  }
  return { init, dirty };
})();

/** wait for the app's own boot promise, then for its first frames; set the overlay up */
async function ready(bootGlobal, framesOk = () => true) {
  if (bootGlobal) await globalThis[bootGlobal];
  for (let i = 0; i < 600 && !framesOk(); i++) await wait(FRAME);
  await overlay.init();
  mark(`ready (${HEADLESS ? "headless" : "windowed"}, window ${frameOf().map((v) => Math.round(v)).join(",")})`);
}

/** headless rehearsal: write frames from now on; live: nothing to start */
function action() {
  take.t0 = performance.now();
  D.record?.(true);
  mark(`action @${Date.now()}`); // the wall clock: run.mjs puts the beats on the capture's own time
}
/** the end of the take: stop writing, quit (the app's own quit path, so it saves as it would) */
async function cut(holdMs = 0) {
  await wait(holdMs);
  mark("cut");
  D.record?.(false);
  if (HEADLESS) SYS.exit(0); else D.quit();
}
function fail(e) {
  console.error(`[take] failed: ${e?.stack ?? e}`);
  SYS.exit(1);
}

// ---- v2 takes (several apps in one take, on one clock)
/** the take's shared start (Date.now() ms) that tools/takes/run.mjs gives every app of a take, so
 *  their beats can take turns; null when the app runs alone */
const EPOCH = globalThis.__take_epoch ?? null;
/** start the action at the shared start (or now) */
async function actionAt() {
  if (EPOCH != null) while (Date.now() < EPOCH) await wait(5);
  action();
}
/** wait until `s` seconds after the action began */
async function beat(s, what) {
  while ((performance.now() - take.t0) / 1000 < s) await wait(5);
  if (what) mark(what);
}
/** bottom-right of the screen, above the Dock: the window's top-left so that its right edge is
 *  `right` points from the screen's right and its bottom `bottom` points above the Dock */
function cornerOf(right = 16, bottom = 0) {
  const f = D.windowFrame() ?? [0, 0, innerWidth, innerHeight];
  const v = screen().visible;
  return { x: v[0] + v[2] - right - f[2], y: v[1] + v[3] - bottom - f[3] };
}
/** a file the runner writes into the take's resources (a cue from another app): true once it exists */
const cue = (name) => !!D.readBinary?.(name);
