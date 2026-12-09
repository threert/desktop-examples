// Electron baseline for the resource comparison: the same app.js as the native Helmet (three.js) (the same
// three.js WebGPURenderer scene, the same glTF, the same frame governor), hosted the Electron
// way — a transparent frameless always-on-top BrowserWindow, sync IPC for the host bridge,
// setIgnoreMouseEvents({forward}) for click-through.
//   electron apps/helmet-three/targets/electron [--data-dir DIR] [--bench idle|spin] [--shot out.png]
//                                               [--size WxH] [--at x,y]   (the window, as the native host takes them)
const { app, BrowserWindow, ipcMain, screen } = require("electron");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const arg = (k) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : null; };
const root = path.join(__dirname, "..", "..", "..", "..");
const res = path.join(root, "out", "helmet-three");
const dataDir = arg("--data-dir") || path.join(app.getPath("appData"), "ThreeRT Helmet three.js (Electron)");
fs.mkdirSync(dataDir, { recursive: true });
const [W, H] = (arg("--size") ?? "360x360").split("x").map(Number);
const at = arg("--at")?.split(",").map(Number) ?? null;
let win = null;

// the bridge (sync IPC, like the native host's direct calls)
const api = {
  info: () => ({ app: "Helmet (three.js)", version: "0.1.0-electron", home: os.homedir(), dataDir, resources: res, locale: app.getLocale(), headless: false, test: false, pid: process.pid, bench: arg("--bench"), scene: arg("--scene") }),
  readConfig: () => { try { return fs.readFileSync(path.join(dataDir, "config.json"), "utf8"); } catch { return null; } },
  writeConfig: (s) => { fs.writeFileSync(path.join(dataDir, "config.json"), s); return true; },
  readBinary: (rel) => { if (!rel || rel.includes("..") || path.isAbsolute(rel)) return null; try { return fs.readFileSync(path.join(res, rel)); } catch { return null; } },
  setHitTest: (on) => win.setIgnoreMouseEvents(!on, { forward: true }),
  focus: () => win.focus(),
  quit: () => app.quit(),
};
ipcMain.on("api", (e, name, args) => {
  try { e.returnValue = { ok: true, value: api[name](...args) ?? null }; }
  catch (err) { e.returnValue = { ok: false, error: String(err?.message ?? err) }; }
});
ipcMain.on("drag", (_e, dx, dy) => { const [x, y] = win.getPosition(); win.setPosition(x + dx, y + dy); });

app.whenReady().then(() => {
  if (process.platform === "darwin") app.dock.hide();
  const wa = screen.getPrimaryDisplay().workArea;
  // --offscreen: render without a window (a check of the page when no display is awake; not
  // the measured configuration), --shot then saves the first painted frame after the app's first
  const offscreen = process.argv.includes("--offscreen");
  win = new BrowserWindow({
    width: W, height: H, x: at ? at[0] : wa.x + wa.width - W - 24, y: at ? at[1] : wa.y + wa.height - H - 90,
    transparent: true, frame: false, hasShadow: false, resizable: false, alwaysOnTop: true, show: false,
    backgroundColor: "#00000000", skipTaskbar: true,
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: false, nodeIntegration: false, sandbox: false, backgroundThrottling: true, offscreen },
  });
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.setIgnoreMouseEvents(true, { forward: true });
  const shot = arg("--shot");
  const verbose = process.argv.includes("--verbose");
  win.webContents.on("console-message", (e) => {
    const m = String(e.message);
    if (m.startsWith("[helmet]") || e.level === "error" || verbose) console.log(m);
    // --shot: capture the page once it has drawn (to compare with the native shots)
    if (shot && !offscreen && m.includes("first-frame-epoch")) setTimeout(() => win.webContents.capturePage().then((img) => { fs.writeFileSync(shot, img.toPNG()); console.log(`[helmet] wrote ${shot}`); }), 1500);
    if (shot && offscreen && m.includes("first-frame-epoch")) setTimeout(() => { wantPaint = true; win.webContents.invalidate(); }, 1500);
  });
  let wantPaint = false;
  if (offscreen) {
    win.webContents.setFrameRate(60);
    win.webContents.on("paint", (_e, _dirty, img) => { if (wantPaint && shot) { wantPaint = false; fs.writeFileSync(shot, img.toPNG()); console.log(`[helmet] wrote ${shot}`); } });
  }
  win.loadFile(path.join(__dirname, "index.html"));
  win.once("ready-to-show", () => win.showInactive());
});
app.on("window-all-closed", () => app.quit());
