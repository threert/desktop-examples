// Launch takes: the apps' choreographies for the launch MV, run live on this Mac's desktop (and
// recorded by a screen capture), or rehearsed headless into a silent preview video.
//   node tools/takes/run.mjs <take ...|all|v2> --rehearse        headless, out/takes/<take>.mp4
//   node tools/takes/run.mjs <take ...> --live [--capture] [--wait <hours>] [--takes <dir>]
//        [--capture-app <ThreeRT Capture.app>] [--from <app>=<checkout>]
// A take's director is apps/<app>/tests/takes/<name>.js with tools/takes/hand.js (and the app's own
// tests/takes/lib.js) in front of it; the app runs it as its --test script. Nothing synthesizes OS
// input: the director plays the page through its own input hooks (see hand.js). Live runs only
// while the screen is unlocked and the user away (HIDIdleTime ≥ 60 s), one take at a time (mkdir
// /tmp/threert-window.lock), and stop the moment the user comes back (HIDIdleTime < 5 s); the
// display is kept awake while it waits. With --capture, Finder is brought to the front first (the
// menu bar reads "Finder File Edit View Go Window Help") and the app that was in front gets it
// back afterwards. --from takes an app (its build and its take directors) from another checkout,
// e.g. a branch not merged yet. Needs `node build.mjs --app --release`.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, rmdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..", "..");
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const VALUED = /^--(capture-app|takes|out|wait|from|saver-app|desk)$/;
const names = args.filter((a, i) => !a.startsWith("--") && !args[i - 1]?.match(VALUED));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** --from <app>=<checkout> (repeatable): that app's build and directors come from another checkout */
const FROM = Object.fromEntries(args.flatMap((a, i) => (a === "--from" ? [args[i + 1].split("=")] : [])));
if (opt("--saver-app")) FROM.lamella = resolve(opt("--saver-app"), "..", "..");
const rootOf = (id) => FROM[id] ?? root;

const MANIFEST = (id) => JSON.parse(readFileSync(join(rootOf(id), "apps", id, "app.json"), "utf8"));
const app = (id) => join(rootOf(id), "out", `${MANIFEST(id).name}.app`);

/** Pocketling, already hatched and a little hungry (so feeding reads), lights on */
const hatched = () => ({ "pocketling.pet.v1": { food: 0.45, joy: 0.62, energy: 0.9, lights: true, t: Date.now(), hatched: true } });

// Each take: the apps it runs (one director each), and about how long it runs (s; the directed
// ones end themselves, this bounds the capture). A run may wait for a line in an earlier run's
// log before it starts (`after`), and a line in its own log may become a cue file in another run's
// resources (`cueTo`); `epoch` starts every run's action on one clock, that many seconds after the
// launch; `still` puts a picture of the screen through the capture's filter into the run's
// resources first (desktop-still.png: Icon Remix opens on it).
const TAKES = {
  // ---- v2 (STORYBOARD-v2.md): the real desktop, menu bar and Dock; pets small in the corner
  "a1-arrive": {
    seconds: 16, preview: "apps/arrive/tools/preview.mjs",
    runs: [
      { app: "pocketling", director: "a1", config: hatched, res: true, rehearse: "360x372@2" },
      // the light ray (apps/arrive, its own --scene launch): starts once the pet waits out of sight,
      // told where it is (bounce 2 hits the edge beside it); "cue pet" (just ahead of bounce 2, the
      // time a log line and a window move take) cues the pet in
      {
        app: "arrive", scene: true, args: ["--scene", "launch", "--wait", "1.0", "--pet-lead", "0.07"],
        after: { run: 0, log: /waiting for the cue at ([\d.,-]+)/, args: (m) => ["--pet", m[1]] },
        cueTo: { run: 0, file: "take-cue-arrive", log: /\[arrive\] cue pet/ },
      },
    ],
  },
  "p1-pets": {
    seconds: 34, epoch: 9,
    runs: [
      { app: "pocketling", director: "p1", config: hatched, rehearse: "360x372@2" },
      { app: "ferris", director: "p1", args: ["--size", "240x228"], rehearse: "240x228@2" },
    ],
  },
  "p2-rest": {
    seconds: 20, epoch: 8,
    runs: [
      { app: "pocketling", director: "p2", config: hatched, rehearse: "360x372@2" },
      { app: "ferris", director: "p2", args: ["--size", "240x228"], rehearse: "240x228@2" },
    ],
  },
  "i1-drift": { seconds: 18, runs: [{ app: "iconremix", director: "i1", args: ["--idle", "1", "--no-capture"], still: true, rehearse: "1512x982@1" }] },
  // the heap and the blast (bars 11–14), seeded: the rehearsal and the live take are the same run;
  // the director logs the blast's time ("[take] <s> s BLAST")
  "i2-blast": { seconds: 24, runs: [{ app: "iconremix", director: "blast", args: ["--mode", "blast", "--seed", "7", "--idle", "1", "--no-capture"], still: true, rehearse: "1512x982@1" }] },
  "s1-saver": { seconds: 40, runs: [{ app: "lamella", scene: true, args: ["--scene", "launch"] }] },

  // ---- v1 (STORYBOARD.md)
  "t1-saver": { seconds: 38, runs: [{ app: "lamella", scene: true, args: ["--scene", "launch"] }] },
  "t2-drift": { seconds: 24, runs: [{ app: "iconremix", director: "drift", args: ["--idle", "1", "--no-capture"], rehearse: "1512x982@1" }] },
  "t3-knock": { seconds: 36, runs: [{ app: "iconremix", director: "knock", args: ["--mode", "knock", "--no-capture"], rehearse: "1512x982@1" }] },
  "t5-pocketling": { seconds: 34, runs: [{ app: "pocketling", director: "pocketling", config: hatched, rehearse: "360x372@2" }] },
  // Ferris small, in the bottom-right corner just above the Dock
  "t6-ferris": { seconds: 27, runs: [{ app: "ferris", director: "ferris", args: ["--size", "240x228"], rehearse: "240x228@2" }] },
  "t7-helmet": { seconds: 14, runs: [{ app: "helmet-three", director: "helmet", args: ["--size", "480x480"], rehearse: "480x480@2" }] },
  "t8-together": {
    seconds: 17,
    runs: [
      { app: "pocketling", director: "together", config: hatched, rehearse: "360x372@2" },
      { app: "helmet-three", director: "together", rehearse: "360x360@2" },
      { app: "ferris", director: "together", rehearse: "380x360@2" },
    ],
  },
  // the same three.js app.js, natively and in Electron, side by side, spinning (bench mode: no input)
  "t9-electron": { seconds: 10, extra: "com.github.Electron*", plain: true, runs: [{ app: "helmet-three", native: true }, { app: "helmet-three", electron: true }] },
};
const V2 = ["a1-arrive", "p1-pets", "p2-rest", "i1-drift", "i2-blast", "s1-saver"];

const runKey = (run) => `${run.app}${run.electron ? "-electron" : ""}`;
/** the app's checkout's own director first (an app taken --from another branch may bring its own),
 *  else this checkout's */
const directorSrc = (run) => [rootOf(run.app), root].map((r) => join(r, "apps", run.app, "tests", "takes", `${run.director}.js`)).find(existsSync) ?? join(root, "apps", run.app, "tests", "takes", `${run.director}.js`);

function director(run, take, extra = {}) {
  const file = join("/tmp", "threert-takes", `${take}-${run.app}-${run.director}.js`);
  mkdirSync(join("/tmp", "threert-takes"), { recursive: true });
  // the hand, the app's own take helpers (if it has them), the director
  const lib = join(directorSrc(run), "..", "lib.js");
  const parts = [join(root, "tools", "takes", "hand.js"), ...(existsSync(lib) ? [lib] : []), directorSrc(run)].map((f) => readFileSync(f, "utf8"));
  const pre = Object.entries({ __take_name: take, ...extra }).map(([k, v]) => `globalThis.${k} = ${JSON.stringify(v)};`).join("\n");
  writeFileSync(file, `${pre}\n${parts.join("\n")}`);
  return file;
}

function dataDir(run, take) {
  const d = join("/tmp", "threert-takes", "data", `${take}-${runKey(run)}`);
  rmSync(d, { recursive: true, force: true });
  mkdirSync(d, { recursive: true });
  if (run.config) writeFileSync(join(d, "config.json"), JSON.stringify(run.config()));
  return d;
}

/** the run's own resources: the app's, linked, plus what the take adds (a still, a cue file) */
function resDir(run, take) {
  const src = join(rootOf(run.app), "out", run.app);
  if (!run.res && !run.still) return src;
  const d = join("/tmp", "threert-takes", "res", `${take}-${runKey(run)}`);
  rmSync(d, { recursive: true, force: true });
  mkdirSync(d, { recursive: true });
  for (const f of readdirSync(src)) symlinkSync(join(src, f), join(d, f));
  return d;
}

// ------------------------------------------------------------------------------------------ rehearse

async function rehearse(take) {
  const t = TAKES[take];
  const outDir = join(root, "out", "takes");
  mkdirSync(outDir, { recursive: true });
  const made = [];
  // a take whose apps cue each other makes its preview its own way (A1: the overlay over a picture
  // of the desktop, the pet composited in on its cue)
  if (t.preview) {
    const out = join(outDir, `${take}.mp4`);
    const r = spawnSync("node", [join(root, t.preview), "--out", out, ...(opt("--desk") ? ["--desk", opt("--desk")] : [])], { stdio: "inherit" });
    if (r.status !== 0) throw new Error(`${take}: preview failed`);
    return [out];
  }
  for (const [i, run] of t.runs.entries()) {
    if (!run.director) continue;
    if (!existsSync(directorSrc(run))) { console.log(`${take}/${run.app}: no ${run.director}.js director yet`); continue; }
    const out = join(outDir, t.runs.length > 1 ? `${take}-${run.app}.mp4` : `${take}.mp4`);
    const t0 = performance.now();
    const res = resDir(run, take);
    const extra = t.epoch ? { __take_epoch: Date.now() + t.epoch * 1000 } : {};
    const child = spawn(join(rootOf(run.app), "target", "release", run.app), [
      "--headless", run.rehearse, "--record", out, "--test", director(run, take, extra), "--data-dir", dataDir(run, take),
      "--resources", res, "--timeout", "900", ...(run.args ?? []).filter((a, j, all) => a !== "--idle" && all[j - 1] !== "--idle"),
    ], { stdio: ["ignore", "pipe", "pipe"] });
    let log = "";
    child.stdout.on("data", (d) => (log += d));
    child.stderr.on("data", (d) => (log += d));
    // headless no other app gives this run its cue: it comes 2.5 s in
    const cue = t.runs.find((r) => r.cueTo?.run === i)?.cueTo;
    const timer = cue && setTimeout(() => writeFileSync(join(res, cue.file), "1"), 2500);
    const status = await new Promise((r) => child.on("exit", r));
    clearTimeout(timer);
    for (const l of log.split("\n")) if (/\[take\]|recorded|error|failed|panic/i.test(l)) console.log(`  ${take}/${run.app}: ${l.trim()}`);
    if (status !== 0) { console.error(log.slice(-4000)); throw new Error(`${take}/${run.app}: exit ${status}`); }
    const dur = execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", out]).toString().trim();
    console.log(`${take}/${run.app}: ${out} (${Number(dur).toFixed(2)} s) in ${((performance.now() - t0) / 1000).toFixed(0)} s`);
    made.push(out);
  }
  return made;
}

// ------------------------------------------------------------------------------------------ live

/** seconds since the last keyboard/mouse input */
function hidIdle() {
  const m = /"HIDIdleTime" = (\d+)/.exec(execFileSync("ioreg", ["-c", "IOHIDSystem", "-d", "4"]).toString());
  return m ? Number(m[1]) / 1e9 : 0;
}
/** the screen is awake and unlocked */
function screenOk() {
  try {
    const out = execFileSync("python3", ["-I", "-c", `
import ctypes, ctypes.util
cg = ctypes.cdll.LoadLibrary(ctypes.util.find_library("CoreGraphics"))
cf = ctypes.cdll.LoadLibrary(ctypes.util.find_library("CoreFoundation"))
cg.CGDisplayIsAsleep.restype = ctypes.c_bool; cg.CGMainDisplayID.restype = ctypes.c_uint32
cg.CGSessionCopyCurrentDictionary.restype = ctypes.c_void_p
cf.CFCopyDescription.restype = ctypes.c_void_p; cf.CFCopyDescription.argtypes = [ctypes.c_void_p]
cf.CFStringGetCString.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_long, ctypes.c_uint32]
buf = ctypes.create_string_buffer(16384)
cf.CFStringGetCString(cf.CFCopyDescription(cg.CGSessionCopyCurrentDictionary()), buf, 16384, 0x08000100)
locked = "CGSSessionScreenIsLocked = 1" in buf.value.decode()
print("ok" if not locked and not cg.CGDisplayIsAsleep(cg.CGMainDisplayID()) else "no")
`]).toString().trim();
    return out === "ok";
  } catch { return false; }
}

const LOCK = "/tmp/threert-window.lock";
function lock() { try { mkdirSync(LOCK); return true; } catch { return false; } }
function unlock() { try { rmdirSync(LOCK); } catch { /* */ } }

const capApp = opt("--capture-app", "/Users/evan/code/3rt/launch-mv/tools/capture/ThreeRT Capture.app");
/** the capture app once, for a side job (--front, --still); its log next to `out` */
function capOnce(out, ...a) {
  const log = out.replace(/\.[a-z]+$/, "") + ".log";
  rmSync(log, { force: true });
  spawnSync("open", a.includes("--front") ? ["-W", "-n", capApp, "--args", "--out", out, ...a] : ["-g", "-W", "-n", capApp, "--args", "--out", out, ...a]);
  return existsSync(log) ? readFileSync(log, "utf8") : "";
}
/** bring an app to the front; returns the one that was in front */
function front(bundleId) {
  const f = "/tmp/threert-takes/front.front";
  rmSync(f, { force: true });
  const log = capOnce("/tmp/threert-takes/front.mov", "--front", bundleId);
  console.log(`  ${(log.match(/front: .*/) ?? ["front: ?"])[0]}`);
  return existsSync(f) ? readFileSync(f, "utf8").trim() : "";
}

/** where T9's two windows go: side by side in the middle of the screen */
const T9 = { size: 520, gap: 120, y: 200 };

function launch(run, take, logDir, extra) {
  const data = dataDir(run, take);
  const out = join(logDir, `${take}-${runKey(run)}.log`);
  const outStd = out.replace(/\.log$/, ".out.log");
  rmSync(out, { force: true });
  rmSync(outStd, { force: true });
  if (run.electron) {
    const x = Math.round(1512 / 2 + T9.gap / 2);
    const child = spawn(join(root, "baselines", "electron", "node_modules", "electron", "dist", "Electron.app", "Contents", "MacOS", "Electron"),
      [join(root, "apps", run.app, "targets", "electron"), "--data-dir", data, "--bench", "spin", "--size", `${T9.size}x${T9.size}`, "--at", `${x},${T9.y}`],
      { stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", (d) => writeFileSync(out, d, { flag: "a" }));
    child.stderr.on("data", (d) => writeFileSync(out, d, { flag: "a" }));
    return { child, log: out };
  }
  const res = run.resources ?? resDir(run, take);
  const a = run.native
    ? ["--bench", "spin", "--size", `${T9.size}x${T9.size}`, "--at", `${Math.round(1512 / 2 - T9.gap / 2 - T9.size)},${T9.y}`]
    : run.scene ? [...run.args] : ["--test", director(run, take, extra), ...(run.args ?? [])];
  if (res !== join(rootOf(run.app), "out", run.app)) a.push("--resources", res);
  // through LaunchServices, so the app is the app (its bundle id: what the capture keeps)
  // (two files: one file opened twice would have the streams overwrite each other)
  // -g: Finder keeps the front (and the menu bar its menus); a saver takes it itself when it covers the screen
  const child = spawn("open", ["-g", "-n", "-W", app(run.app), "--stdout", outStd, "--stderr", out, "--args", "--data-dir", data, ...a], { stdio: "ignore" });
  return { child, log: out, res };
}
const readLog = (p) => (p && existsSync(p) ? readFileSync(p, "utf8") : "");

async function live(take) {
  const t = TAKES[take];
  const takesDir = opt("--takes", V2.includes(take) ? "/Users/evan/code/3rt/launch-mv/takes/v2" : "/Users/evan/code/3rt/launch-mv/takes");
  const capture = args.includes("--capture");
  const logDir = join("/tmp", "threert-takes", "logs");
  mkdirSync(logDir, { recursive: true });
  mkdirSync(takesDir, { recursive: true });
  for (const run of t.runs) if (run.director && !existsSync(directorSrc(run))) return { take, ok: false, why: `${run.app} has no ${run.director}.js take director yet` };
  if (!screenOk()) return { take, ok: false, why: "screen locked or asleep" };
  const idle0 = hidIdle();
  if (idle0 < 60) return { take, ok: false, why: `user active (idle ${idle0.toFixed(0)} s)` };
  if (!lock()) return { take, ok: false, why: `${LOCK} is held` };
  // Mission Control open (the Dock's full-screen window at level 18): not the desktop; leave it be
  if (capture && /layer +18 +\S+ +com\.apple\.dock .* on /.test(capOnce("/tmp/threert-takes/mc.mov", "--list"))) { unlock(); return { take, ok: false, why: "Mission Control is open" }; }
  const procs = [];
  let why = null, before = "", readyAt = 0, epoch = null;
  const base = join(takesDir, take);
  try {
    if (capture) {
      before = front("com.apple.finder");
      await sleep(400);
      // the still the take's apps open on: the screen as the capture sees it, just now
      for (const run of t.runs) if (run.still) {
        run.resources = resDir(run, take);
        console.log(`  ${capOnce(join("/tmp/threert-takes", "still.mov"), "--still", join(run.resources, "desktop-still.png")).match(/still .*/)?.[0] ?? "no still"}`);
      }
      for (const ext of [".ready", ".json", ".stop"]) rmSync(base + ext, { force: true });
      // -g: launched without taking the front (the menu bar shows the front app's menus)
      spawnSync("open", ["-g", "-n", capApp, "--args", "--take", take, "--takes", takesDir, "--seconds", String(t.seconds + 20), ...(t.extra ? ["--extra", t.extra] : [])]);
      for (let i = 0; i < 100 && !existsSync(base + ".ready"); i++) await sleep(100);
      if (!existsSync(base + ".ready")) throw new Error("the capture did not start (Screen Recording granted?)");
      await sleep(50);
      readyAt = Number(readFileSync(base + ".ready", "utf8")) || Date.now();
      await sleep(1500); // a moment of the bare desktop
    }
    const t0 = Date.now();
    if (t.epoch) epoch = t0 + t.epoch * 1000;
    const extra = epoch ? { __take_epoch: epoch } : {};
    const pending = t.runs.map((run, i) => ({ run, i }));
    const started = [];
    const limit = (t.seconds + (t.plain ? 3 : 25)) * 1000;
    while (Date.now() - t0 < limit) {
      // start the runs whose turn it is
      for (const p of pending.splice(0)) {
        const dep = p.run.after;
        if (dep && !(started[dep.run] && dep.log.test(readLog(started[dep.run].log)))) { pending.push(p); continue; }
        if (dep?.args) p.run = { ...p.run, args: [...(p.run.args ?? []), ...dep.args(dep.log.exec(readLog(started[dep.run].log)))] };
        started[p.i] = { run: p.run, ...launch(p.run, take, logDir, extra) };
        procs.push(started[p.i]);
      }
      // cues: a line in one run's log becomes a file in another's resources
      for (const p of procs) {
        const c = p.run.cueTo;
        if (c && !p.cued && started[c.run] && c.log.test(readLog(p.log))) {
          writeFileSync(join(started[c.run].res, c.file), String(Date.now()));
          p.cued = true;
          console.log(`  cue ${c.file} at ${((Date.now() - t0) / 1000).toFixed(2)} s`);
        }
      }
      if (!pending.length && procs.every((p) => p.child.exitCode !== null)) break;
      await sleep(30);
      const idle = hidIdle();
      if (idle < 5) { why = `the user came back (idle ${idle.toFixed(1)} s)`; break; }
      if (!screenOk()) { why = "the screen locked"; break; }
    }
    if (!why && (pending.length || procs.some((p) => p.child.exitCode === null)) && !t.plain) why = "a director did not finish in time";
  } catch (e) {
    why = String(e?.message ?? e);
  } finally {
    for (const p of procs) {
      if (p.child.exitCode !== null) continue;
      if (p.run.electron) p.child.kill("SIGTERM");
      else spawnSync("pkill", ["-TERM", "-f", p.run.native || p.run.scene ? `${p.run.app} --data-dir /tmp/threert-takes/data/${take}-` : `/tmp/threert-takes/${take}-${p.run.app}-`]);
    }
    for (let i = 0; i < 40 && procs.some((p) => p.child.exitCode === null); i++) await sleep(100);
    if (capture) {
      await sleep(800); // the desktop again, for the cut
      writeFileSync(base + ".stop", "");
      for (let i = 0; i < 100 && !existsSync(base + ".json"); i++) await sleep(100);
      if (before && before !== "com.apple.finder") front(before);
    }
    unlock();
  }
  const report = capture && existsSync(base + ".json") ? JSON.parse(readFileSync(base + ".json", "utf8")) : null;
  const logs = procs.map((p) => readLog(p.log)).join("\n");
  const failed = /\[take\] failed|panic/.test(logs);
  if (why || failed) {
    if (capture) for (const ext of [".mov", ".json", ".log"]) if (existsSync(base + ext)) execFileSync("mv", [base + ext, `${base}.interrupted${ext}`]);
    return { take, ok: false, why: why ?? "the director failed", logs: logs.slice(-2000) };
  }
  // beats on the file's own clock: each app logs its marks from its action, and when that was
  const beats = [];
  for (const p of procs) {
    const l = readLog(p.log);
    const act = Number(/\[take\] 0\.00 s action @(\d+)/.exec(l)?.[1] ?? 0);
    for (const m of l.matchAll(/\[take\] ([\d.]+) s (.+)/g)) {
      if (/^action|^ready/.test(m[2])) continue;
      const at = act && readyAt ? (act - readyAt) / 1000 + Number(m[1]) : null;
      beats.push({ app: p.run.app, t: at != null ? +at.toFixed(2) : null, since: +m[1], what: m[2] });
    }
    // Arrive logs its own timeline ("[arrive] bounce 2 at 3.381 s (planned …)") from its start,
    // and when that was ("[arrive] start (epoch <ms> ms)")
    const start = Number(/\[arrive\] start \(epoch (\d+) ms\)/.exec(l)?.[1] ?? 0);
    for (const m of l.matchAll(/\[arrive\] (?!plan)(.+?) at ([\d.]+) s/g)) {
      const at = start && readyAt ? (start - readyAt) / 1000 + Number(m[2]) : null;
      beats.push({ app: p.run.app, t: at != null ? +at.toFixed(2) : null, since: +m[2], what: m[1] });
    }
  }
  beats.sort((a, b) => (a.t ?? a.since) - (b.t ?? b.since));
  if (capture) writeFileSync(base + ".beats.json", JSON.stringify({ take, readyAt, epoch, beats }, null, 1));
  return { take, ok: true, report, beats };
}

// ------------------------------------------------------------------------------------------ main

const picked = names.includes("all") ? Object.keys(TAKES) : names.includes("v2") ? V2 : names;
for (const n of picked) if (!TAKES[n]) { console.error(`unknown take ${n} (have ${Object.keys(TAKES).join(", ")})`); process.exit(1); }
if (!picked.length) { console.error(`usage: node tools/takes/run.mjs <take ...|all|v2> --rehearse | --live [--capture]\ntakes: ${Object.keys(TAKES).join(", ")}`); process.exit(1); }

/** --wait: until the screen is unlocked, the user away (≥ 60 s) and no other take runs (hours) */
async function away(hours) {
  const until = Date.now() + hours * 3600e3;
  while (Date.now() < until) {
    if (screenOk() && hidIdle() >= 62 && !existsSync(LOCK)) return true;
    await sleep(10000);
  }
  return false;
}

const waitHours = args.includes("--wait") ? Number(opt("--wait", "6")) || 6 : 0;
// the display stays awake while this waits (it would sleep into the lock screen)
if (args.includes("--live")) spawn("caffeinate", ["-d", "-i", "-w", String(process.pid)], { stdio: "ignore", detached: true }).unref();
for (const take of picked) {
  if (args.includes("--rehearse")) { await rehearse(take); continue; }
  if (!args.includes("--live")) continue;
  for (let attempt = 1; attempt <= (waitHours ? 6 : 1); attempt++) {
    if (waitHours && !(await away(waitHours))) { console.log(JSON.stringify({ take, ok: false, why: "the user was never away long enough" })); break; }
    const r = await live(take);
    console.log(`${new Date().toISOString()} attempt ${attempt}: ${JSON.stringify(r, null, 1)}`);
    if (r.ok || !waitHours || /take director yet/.test(r.why ?? "")) break;
    await sleep(20000);
  }
}
