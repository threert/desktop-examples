// Electron baseline for the resource comparison: the same app.js (three.js WebGPURenderer, the
// same scene, UI and state machine) and the same plugin files, hosted the Electron way —
// a transparent frameless always-on-top BrowserWindow, a Node `vm` realm per plugin in the main
// process, sync IPC for the host bridge, setIgnoreMouseEvents({forward}) for click-through.
//   electron apps/hotline/targets/electron [--data-dir DIR] [--bench idle|work|naive] [--shot out.png]
const { app, BrowserWindow, ipcMain, screen, shell, Notification } = require("electron");
const { spawn, execFile } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");

const arg = (k) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : null; };
const root = path.join(__dirname, "..", "..", "..", "..");
const res = path.join(root, "out", "hotline");
const dataDir = arg("--data-dir") || path.join(app.getPath("appData"), "ThreeRT Hotline (Electron)");
fs.mkdirSync(path.join(dataDir, "plugins"), { recursive: true });
const W = 700, H = 500;
let win = null;

// ---- login-shell PATH, like the native host
let loginPath = process.env.PATH;
try {
  const out = require("node:child_process").execFileSync(process.env.SHELL || "/bin/zsh", ["-ilc", "printf '__P__%s__P__' \"$PATH\""], { encoding: "utf8", timeout: 6000 });
  loginPath = out.split("__P__")[1] || loginPath;
} catch {}
const extra = [".local/bin", ".bun/bin", ".cargo/bin"].map((d) => path.join(os.homedir(), d)).concat(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"]);
loginPath = [...new Set(loginPath.split(":").concat(extra))].join(":");
const expand = (p) => (p === "~" ? os.homedir() : p.startsWith("~/") ? path.join(os.homedir(), p.slice(2)) : p);
function which(cmd) {
  if (cmd.includes("/")) { const p = expand(cmd); try { fs.accessSync(p, fs.constants.X_OK); return p; } catch { return null; } }
  for (const d of loginPath.split(":")) { const p = path.join(d, cmd); try { if (fs.statSync(p).isFile()) { fs.accessSync(p, fs.constants.X_OK); return p; } } catch {} }
  return null;
}
function readText(p, max = 262144, tail = false) {
  try {
    const fd = fs.openSync(expand(p), "r"); const st = fs.fstatSync(fd);
    if (!st.isFile()) { fs.closeSync(fd); return null; }
    const n = Math.min(st.size, max); const buf = Buffer.alloc(n);
    fs.readSync(fd, buf, 0, n, tail && st.size > max ? st.size - max : 0); fs.closeSync(fd);
    return buf.toString("utf8");
  } catch { return null; }
}
function listDir(p, limit = 400) {
  try {
    const items = fs.readdirSync(expand(p), { withFileTypes: true }).slice(0, 5000).map((e) => {
      try { const st = fs.statSync(path.join(expand(p), e.name)); return { name: e.name, dir: st.isDirectory(), size: st.size, mtime: st.mtimeMs }; } catch { return null; }
    }).filter(Boolean);
    items.sort((a, b) => (a.name.startsWith(".") - b.name.startsWith(".")) || (b.dir - a.dir) || a.name.localeCompare(b.name));
    return items.slice(0, limit);
  } catch { return null; }
}
function stat(p) { try { const st = fs.statSync(expand(p)); return { dir: st.isDirectory(), size: st.size, mtime: st.mtimeMs }; } catch { return null; } }
const send = (ch, ...a) => win && !win.isDestroyed() && win.webContents.send(ch, ...a);

// ---- plugins: one vm realm each, the same `host` ABI
const plugins = new Map();
const procs = new Map();
let nextPid = 1, nextTimer = 1;
function makeHost(id) {
  const timers = new Map();
  return {
    pluginId: id, platform: process.platform, home: os.homedir(), locale: app.getLocale(),
    env: (k) => process.env[k] ?? null,
    which: (c) => which(c),
    now: () => performance.now(), time: () => Date.now(),
    spawn(cmd, args, opts = {}) {
      const exe = which(cmd); if (!exe) throw new Error(`${cmd}: not found on PATH`);
      const env = { ...process.env, PATH: loginPath };
      for (const [k, v] of Object.entries(opts.env || {})) { if (v === null) delete env[k]; else env[k] = v; }
      const child = spawn(exe, args, { cwd: opts.cwd ? expand(opts.cwd) : undefined, env, detached: true, stdio: [opts.stdin ? "pipe" : "ignore", "pipe", "pipe"] });
      const pid = nextPid++;
      procs.set(pid, { child, plugin: id });
      const lines = (stream, kind) => { let buf = ""; stream.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { const l = buf.slice(0, i).replace(/\r$/, ""); buf = buf.slice(i + 1); dispatch(id, "onProc", [pid, kind, l]); } }); return () => buf && dispatch(id, "onProc", [pid, kind, buf]); };
      const f1 = lines(child.stdout, "stdout"), f2 = lines(child.stderr, "stderr");
      child.on("close", (code, sig) => { f1(); f2(); procs.delete(pid); dispatch(id, "onProc", [pid, "exit", String(code ?? (sig ? 128 : -1))]); });
      child.on("error", () => {});
      return pid;
    },
    write: (pid, t) => { const p = procs.get(pid); if (!p?.child.stdin) return false; p.child.stdin.write(t); return true; },
    closeStdin: (pid) => procs.get(pid)?.child.stdin?.end(),
    kill: (pid, sig = "SIGTERM") => { const p = procs.get(pid); if (!p) return false; try { process.kill(-p.child.pid, sig); return true; } catch { return false; } },
    readText: (p, m, t) => readText(p, m, t),
    listDir: (p, l) => listDir(p, l),
    stat: (p) => stat(p),
    emit: (ev) => setImmediate(() => send("plugin", id, JSON.parse(JSON.stringify(ev)))),
    log: (...a) => console.error(`[plugin ${id}]`, ...a),
    after: (ms, fn) => { const t = nextTimer++; timers.set(t, setTimeout(() => { timers.delete(t); fn(); }, ms)); return t; },
    cancel: (t) => { clearTimeout(timers.get(t)); timers.delete(t); },
  };
}
function dispatch(id, method, args) {
  const ctx = plugins.get(id); if (!ctx) throw new Error(`no plugin ${id}`);
  const p = ctx.plugin; const f = p && p[method];
  if (typeof f !== "function") return null;
  const r = f.apply(p, JSON.parse(JSON.stringify(args)));
  return r === undefined ? null : JSON.parse(JSON.stringify(r));
}
function sources() {
  const out = [];
  for (const [origin, dir] of [["bundled", path.join(res, "plugins")], ["user", path.join(dataDir, "plugins")]]) {
    let files = []; try { files = fs.readdirSync(dir).filter((f) => f.endsWith(".js")).sort(); } catch {}
    for (const f of files) { const name = f.replace(/\.js$/, ""); const i = out.findIndex((x) => x.file === name); if (i >= 0) out.splice(i, 1); out.push({ file: name, origin, path: path.join(dir, f), source: fs.readFileSync(path.join(dir, f), "utf8") }); }
  }
  return out;
}

// ---- voice: the same helper process
let voice = null;
function voiceSend(cmd) {
  if (!voice || voice.exitCode !== null) {
    voice = spawn(path.join(res, "hotline-voice"), [], { stdio: ["pipe", "pipe", "inherit"] });
    let buf = "";
    voice.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (l.startsWith("{")) send("event", "voice", JSON.parse(l)); } });
  }
  voice.stdin.write(JSON.stringify(cmd) + "\n");
}

// ---- the bridge (sync IPC, like the native host's direct calls)
const api = {
  info: () => ({ app: "Hotline", agent: true, scene: arg("--scene"), home: os.homedir(), dataDir, resources: res, locale: app.getLocale(), version: "0.1.0-electron", headless: false, test: false, pid: process.pid, bench: arg("--bench") }),
  readConfig: () => readText(path.join(dataDir, "config.json")),
  writeConfig: (s) => { fs.writeFileSync(path.join(dataDir, "config.json"), s); return true; },
  readText: (p, m, t) => readText(p, m ?? 262144, t),
  readBinary: (rel) => { if (!rel || rel.includes("..") || path.isAbsolute(rel)) return null; try { return fs.readFileSync(path.join(res, rel)); } catch { return null; } },
  writeText: (p, s) => { try { fs.mkdirSync(path.dirname(expand(p)), { recursive: true }); fs.writeFileSync(expand(p), s); return true; } catch { return false; } },
  listDir: (p, l) => listDir(p, l ?? 400),
  stat: (p) => stat(p),
  open: (t, reveal) => { if (reveal) shell.showItemInFolder(expand(t)); else shell.openPath(expand(t)); return true; },
  pickFolder: (prompt) => { require("electron").dialog.showOpenDialog(win, { properties: ["openDirectory"], message: prompt }).then((r) => send("event", "folder", { path: r.canceled ? null : r.filePaths[0] })); },
  notify: (title, body) => new Notification({ title, body }).show(),
  run: (tag, cmd, args, cwd) => { execFile(cmd, args, { cwd: cwd ? expand(cwd) : undefined, env: { ...process.env, PATH: loginPath } }, (err, stdout, stderr) => send("event", "run", { tag, code: err ? (err.code ?? 1) : 0, stdout, stderr })); },
  clipboard: () => require("electron").clipboard.readText(),
  setOnTop: (on) => win.setAlwaysOnTop(!!on, "floating"),
  setCursor: () => {},
  setHitTest: (on) => win.setIgnoreMouseEvents(!on, { forward: true }),
  dragWindow: () => {},
  focus: () => win.focus(),
  setFps: () => {},
  setFrame: (x, y, w, h) => win.setBounds({ x: x ?? win.getBounds().x, y: y ?? win.getBounds().y, width: w, height: h }),
  quit: () => app.quit(),
  relaunch: () => { app.relaunch(); app.exit(0); },
  pluginSources: () => sources(),
  pluginLoad: (id, source) => {
    const host = makeHost(id);
    const ctx = vm.createContext({ host });
    vm.runInContext(source, ctx, { filename: `${id}.js` });
    plugins.set(id, ctx);
    const p = ctx.plugin;
    return { id: p.id, name: p.name, description: p.description || "", version: p.version || "", mark: p.mark || "", color: p.color || "" };
  },
  pluginUnload: (id) => plugins.delete(id),
  pluginCall: (id, method, argsJson) => dispatch(id, method, JSON.parse(argsJson)),
  which: (c) => which(c),
  voiceAvailable: () => fs.existsSync(path.join(res, "hotline-voice")),
  voiceListen: (locale) => voiceSend({ cmd: "listen", locale }),
  voiceStop: () => voiceSend({ cmd: "stop" }),
  voiceCancel: () => voiceSend({ cmd: "cancel" }),
  voiceSay: (text, locale) => voiceSend({ cmd: "say", text, locale }),
  voiceHush: () => voiceSend({ cmd: "hush" }),
  voiceTranscribe: (file, locale) => voiceSend({ cmd: "transcribe", file, locale }),
};
ipcMain.on("api", (e, name, args) => {
  try { e.returnValue = { ok: true, value: api[name](...args) ?? null }; }
  catch (err) { e.returnValue = { ok: false, error: String(err?.message ?? err) }; }
});
ipcMain.on("drag", (_e, dx, dy) => { const [x, y] = win.getPosition(); win.setPosition(x + dx, y + dy); });

app.whenReady().then(() => {
  if (process.platform === "darwin") app.dock.hide();
  const wa = screen.getPrimaryDisplay().workArea;
  win = new BrowserWindow({
    width: W, height: H, x: wa.x + wa.width - W - 24, y: wa.y + wa.height - H - 90,
    transparent: true, frame: false, hasShadow: false, resizable: false, alwaysOnTop: true, show: false,
    backgroundColor: "#00000000", skipTaskbar: true,
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: false, nodeIntegration: false, sandbox: false, backgroundThrottling: true },
  });
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.setIgnoreMouseEvents(true, { forward: true });
  win.webContents.on("console-message", (e) => { const m = e.message ?? arguments[2]; if (String(m).startsWith("[hotline]") || e.level === "error") console.log(String(m)); });
  win.loadFile(path.join(__dirname, "index.html"));
  win.once("ready-to-show", () => win.showInactive());
  // --shot: capture the page after the first frame (to compare with the native shots)
  const shot = arg("--shot");
  if (shot) win.webContents.on("console-message", (e) => { if (String(e.message).includes("first-frame-epoch")) setTimeout(() => win.webContents.capturePage().then((img) => { fs.writeFileSync(shot, img.toPNG()); console.log(`[hotline] wrote ${shot}`); }), 1500); });
});
app.on("window-all-closed", () => app.quit());
app.on("before-quit", () => { for (const p of procs.values()) { try { process.kill(-p.child.pid, "SIGTERM"); } catch {} } voice?.kill(); });
