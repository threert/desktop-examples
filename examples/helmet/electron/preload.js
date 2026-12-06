// Same-world preload (contextIsolation off): installs the host bridge the app expects
// (`__desktopShim`, the same surface as the native `__native.desktop`) and maps DOM input to the
// app's input entry point, with the native host's semantics: "move" while the cursor is over a
// drawn pixel, "near" while it is over a transparent one.
const { ipcRenderer } = require("electron");
const call = (name) => (...args) => { const r = ipcRenderer.sendSync("api", name, args); if (!r.ok) throw new Error(r.error); return r.value; };
const shim = {};
for (const n of ["info", "readConfig", "writeConfig", "setHitTest", "focus", "quit"]) shim[n] = call(n);
// a Buffer crosses sync IPC as a Uint8Array: hand the page an ArrayBuffer like the native host
shim.readBinary = (rel) => { const u8 = call("readBinary")(rel); return u8 ? u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) : null; };
let fps = 60;
let dragging = null;
let lastScreen = { x: 0, y: 0 };
shim.setFps = (n) => { fps = n; };
shim.setCursor = (c) => { if (document.body) document.body.style.cursor = c; };
shim.dragWindow = () => { dragging = { x: lastScreen.x, y: lastScreen.y }; };
window.__desktopShim = shim;

// The same fps cap the native host applies, at frame granularity: callbacks queue up, and a
// frame that is due runs all of them (like the host's frame governor). Ids stay valid while a
// frame is deferred, so cancelAnimationFrame works (three's renderer cancels its own loop).
const nativeRaf = window.requestAnimationFrame.bind(window);
const nativeCancel = window.cancelAnimationFrame.bind(window);
let queue = new Map(), nextId = 1, pumpId = 0, last = -Infinity;
function pump(t) {
  pumpId = 0;
  if (t - last < 1000 / fps - 2) { pumpId = nativeRaf(pump); return; }
  last = t;
  const run = queue;
  queue = new Map();
  for (const cb of run.values()) { try { cb(t); } catch (e) { console.error(e); } }
}
window.requestAnimationFrame = (cb) => { const id = nextId++; queue.set(id, cb); if (!pumpId) pumpId = nativeRaf(pump); return id; };
window.cancelAnimationFrame = (id) => { queue.delete(id); if (!queue.size && pumpId) { nativeCancel(pumpId); pumpId = 0; } };

let hitOn = false;
const input = (...a) => window.__desktop_input?.(...a);
window.addEventListener("DOMContentLoaded", () => {
  addEventListener("mousemove", (e) => {
    lastScreen = { x: e.screenX, y: e.screenY };
    if (dragging) { ipcRenderer.send("drag", e.screenX - dragging.x, e.screenY - dragging.y); dragging = { x: e.screenX, y: e.screenY }; return; }
    const hit = !!window.__desktop_hit?.(e.clientX, e.clientY);
    if (hit !== hitOn) { hitOn = hit; shim.setHitTest(hit); }
    input(hit ? "move" : "near", e.clientX, e.clientY, 0);
  });
  addEventListener("mousedown", (e) => { lastScreen = { x: e.screenX, y: e.screenY }; input("down", e.clientX, e.clientY, e.button); });
  addEventListener("mouseup", (e) => { dragging = null; input("up", e.clientX, e.clientY, e.button); });
  addEventListener("contextmenu", (e) => e.preventDefault());
  addEventListener("wheel", (e) => input("wheel", -e.deltaX, -e.deltaY, 0));
  addEventListener("mouseleave", () => input("leave", 0, 0, 0));
  addEventListener("keydown", (e) => {
    const mods = (e.metaKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.altKey ? 4 : 0) | (e.shiftKey ? 8 : 0);
    input("key", mods, 0, 0, `${e.key}\u0000${e.key.length === 1 ? e.key : ""}`);
  });
  addEventListener("beforeunload", () => window.__desktop_quit?.());
  document.addEventListener("visibilitychange", () => input("visibility", document.hidden ? 0 : 1, 0, 0));
});
