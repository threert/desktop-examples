// Launch takes: the apps' choreographies for the launch MV, run live on this Mac's desktop (and
// recorded by a screen capture), or rehearsed headless into a silent preview video.
//   node tools/takes/run.mjs <take ...|all> --rehearse        headless, out/takes/<take>.mp4
//   node tools/takes/run.mjs <take ...> --live [--capture [--capture-app <ThreeRT Capture.app>] [--takes <dir>]] [--wait <hours>]
//                                              [--saver-app <Lamella.app>]   (T1 from another build)
// A take's director is apps/<app>/tests/takes/<name>.js with tools/takes/hand.js in front of it;
// the app runs it as its --test script. A run can also wait for a line in another run's log and
// start then (`after`): A1 launches the pet on the overlay's cue. Nothing synthesizes OS input: the director plays the page
// through its own input hooks (see hand.js). Live runs only while the screen is unlocked and the
// user away (HIDIdleTime ≥ 60 s), one take at a time (mkdir /tmp/threert-window.lock), and stop
// the moment the user comes back (HIDIdleTime < 5 s). Needs `node build.mjs --app --release`.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..", "..");
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const names = args.filter((a, i) => !a.startsWith("--") && !args[i - 1]?.match(/^--(capture-app|saver-app|takes|out|wait|desk)$/));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const MANIFEST = (id) => JSON.parse(readFileSync(join(root, "apps", id, "app.json"), "utf8"));
const app = (id) => (id === "lamella" && opt("--saver-app")) || join(root, "out", `${MANIFEST(id).name}.app`);
const bin = (id) => join(app(id), "Contents", "MacOS", id);

/** Pocketling, already hatched and a little hungry (so feeding reads), lights on */
const hatched = () => ({ "pocketling.pet.v1": { food: 0.45, joy: 0.62, energy: 0.9, lights: true, t: Date.now(), hatched: true } });

// Each take: the apps it runs (one director each), and about how long it runs (s; the directed
// ones end themselves, this bounds the capture). `rehearse` is the headless
// size for the preview; pets render their own window, Icon Remix the whole screen.
const TAKES = {
  // Lamella's own 35 s take (its --scene launch plays and quits by itself); --saver-app <Lamella.app>
  // records another build of it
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
  // the launch film's opening: Arrive's light (its own --scene launch, ~6.3 s with its 1 s wait) and,
  // on its cue (logged 0.85 s before bounce 2, about the time the pet takes to show its first
  // frame), Pocketling, small, where the overlay says (the corner its bounce 2 lights up). The pet
  // stays on the desktop until the take ends.
  "a1-arrival": {
    seconds: 10, plain: true, preview: "apps/arrive/tools/preview.mjs",
    runs: [
      { app: "arrive", scene: true, args: ["--scene", "launch"] },
      { app: "pocketling", config: hatched, after: { run: 0, log: /\[arrive\] cue pet (\d+) (\d+) (\d+) (\d+)/ }, args: (m) => ["--at", `${m[1]},${m[2]}`, "--size", `${m[3]}x${m[4]}`] },
    ],
  },
  // the heap and the blast (MV v2 bars 11–14), seeded: the rehearsal and the live take are the same
  // run; the director logs the blast's time ("[take] <s> s BLAST")
  "i2-blast": { seconds: 20, runs: [{ app: "iconremix", director: "blast", args: ["--mode", "blast", "--seed", "7", "--idle", "1", "--no-capture"], rehearse: "1512x982@1" }] },
  // the same three.js app.js, natively and in Electron, side by side, spinning (bench mode: no input)
  "t9-electron": { seconds: 10, extra: "com.github.Electron*", plain: true, runs: [{ app: "helmet-three", native: true }, { app: "helmet-three", electron: true }] },
};

function director(run, take) {
  const src = join(root, "apps", run.app, "tests", "takes", `${run.director}.js`);
  const file = join("/tmp", "threert-takes", `${take}-${run.app}-${run.director}.js`);
  mkdirSync(join("/tmp", "threert-takes"), { recursive: true });
  // the hand, the app's own take helpers (if it has them), the director
  const lib = join(root, "apps", run.app, "tests", "takes", "lib.js");
  const parts = [join(root, "tools", "takes", "hand.js"), ...(existsSync(lib) ? [lib] : []), src].map((f) => readFileSync(f, "utf8"));
  writeFileSync(file, `globalThis.__take_name = ${JSON.stringify(take)};\n${parts.join("\n")}`);
  return file;
}

function dataDir(run, take) {
  const d = join("/tmp", "threert-takes", "data", `${take}-${run.app}${run.electron ? "-electron" : ""}`);
  rmSync(d, { recursive: true, force: true });
  mkdirSync(d, { recursive: true });
  if (run.config) writeFileSync(join(d, "config.json"), JSON.stringify(run.config()));
  return d;
}

// ------------------------------------------------------------------------------------------ rehearse

async function rehearse(take) {
  const t = TAKES[take];
  const outDir = join(root, "out", "takes");
  mkdirSync(outDir, { recursive: true });
  const made = [];
  // a take without directors makes its preview its own way (A1: the overlay over a picture of the
  // desktop, the pet composited in on its cue)
  if (t.preview) {
    const out = join(outDir, `${take}.mp4`);
    const r = spawnSync("node", [join(root, t.preview), "--out", out, ...(opt("--desk") ? ["--desk", opt("--desk")] : [])], { stdio: "inherit" });
    if (r.status !== 0) throw new Error(`${take}: preview failed`);
    return [out];
  }
  for (const run of t.runs) {
    if (!run.director) continue;
    const out = join(outDir, t.runs.length > 1 ? `${take}-${run.app}.mp4` : `${take}.mp4`);
    const t0 = performance.now();
    const r = spawnSync(join(root, "target", "release", run.app), [
      "--headless", run.rehearse, "--record", out, "--test", director(run, take), "--data-dir", dataDir(run, take),
      "--resources", join(root, "out", run.app), "--timeout", "900", ...(run.args ?? []).filter((a, i, all) => a !== "--idle" && all[i - 1] !== "--idle"), 
    ], { encoding: "utf8", maxBuffer: 64 << 20 });
    const log = `${r.stdout}${r.stderr}`;
    for (const l of log.split("\n")) if (/\[take\]|recorded|error|failed|panic/i.test(l)) console.log(`  ${take}/${run.app}: ${l.trim()}`);
    if (r.status !== 0) { console.error(log.slice(-4000)); throw new Error(`${take}/${run.app}: exit ${r.status}`); }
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

/** where T9's two windows go: side by side in the middle of the screen */
const T9 = { size: 520, gap: 120, y: 200 };

function launch(run, take, logDir, extra = []) {
  const data = dataDir(run, take);
  const out = join(logDir, `${take}-${run.app}${run.electron ? "-electron" : ""}.log`);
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
  const a = run.native
    ? ["--bench", "spin", "--size", `${T9.size}x${T9.size}`, "--at", `${Math.round(1512 / 2 - T9.gap / 2 - T9.size)},${T9.y}`]
    : run.scene ? [...run.args] : run.director ? ["--test", director(run, take), ...extra] : extra;
  // through LaunchServices, so the app is the app (its bundle id: what the capture keeps)
  // (two files: one file opened twice would have the streams overwrite each other)
  const child = spawn("open", ["-n", "-W", app(run.app), "--stdout", outStd, "--stderr", out, "--args", "--data-dir", data, ...a], { stdio: "ignore" });
  return { child, log: out };
}

async function live(take) {
  const t = TAKES[take];
  const capApp = opt("--capture-app", "/Users/evan/code/3rt/launch-mv/tools/capture/ThreeRT Capture.app");
  const takesDir = opt("--takes", "/Users/evan/code/3rt/launch-mv/takes");
  const capture = args.includes("--capture") || args.includes("--record");
  const logDir = join("/tmp", "threert-takes", "logs");
  mkdirSync(logDir, { recursive: true });
  if (!screenOk()) return { take, ok: false, why: "screen locked or asleep" };
  const idle0 = hidIdle();
  if (idle0 < 60 && !args.includes("--force-idle")) return { take, ok: false, why: `user active (idle ${idle0.toFixed(0)} s)` };
  if (!lock()) return { take, ok: false, why: `${LOCK} is held` };
  const procs = [];
  let why = null;
  const base = join(takesDir, take);
  try {
    if (capture) {
      for (const ext of [".ready", ".json", ".stop"]) rmSync(base + ext, { force: true });
      spawnSync("open", ["-n", capApp, "--args", "--take", take, "--takes", takesDir, "--seconds", String(t.seconds + 20), ...(t.extra ? ["--extra", t.extra] : [])]);
      for (let i = 0; i < 100 && !existsSync(base + ".ready"); i++) await sleep(100);
      if (!existsSync(base + ".ready")) throw new Error("the capture did not start (Screen Recording granted?)");
      await sleep(1500); // a moment of the bare desktop
    }
    const t0 = Date.now();
    const waiting = [];
    t.runs.forEach((run, i) => {
      if (run.after) waiting.push({ run, i });
      else procs[i] = { run, ...launch(run, take, logDir, Array.isArray(run.args) ? run.args : []) };
    });
    // plain runs (no director) end by the clock; directed ones quit by themselves
    const limit = (t.seconds + (t.plain ? 3 : 25)) * 1000;
    const running = () => procs.filter(Boolean).some((p) => p.child.exitCode === null) || waiting.length;
    while (running() && Date.now() - t0 < limit) {
      await sleep(waiting.length ? 20 : 250);
      // a run that waits for a line in another run's log starts the moment it appears
      for (const w of [...waiting]) {
        const src = procs[w.run.after.run];
        const text = src && existsSync(src.log) ? readFileSync(src.log, "utf8") : "";
        const m = w.run.after.log.exec(text);
        if (!m) continue;
        const extra = typeof w.run.args === "function" ? w.run.args(m) : w.run.args ?? [];
        procs[w.i] = { run: w.run, ...launch(w.run, take, logDir, extra) };
        console.log(`  ${take}: ${w.run.app} launched ${((Date.now() - t0) / 1000).toFixed(3)} s after the take's first app (${extra.join(" ")})`);
        waiting.splice(waiting.indexOf(w), 1);
      }
      if (waiting.length) continue;
      const idle = hidIdle();
      if (idle < 5) { why = `the user came back (idle ${idle.toFixed(1)} s)`; break; }
      if (!screenOk()) { why = "the screen locked"; break; }
    }
    if (!why && waiting.length) why = `${waiting.map((w) => w.run.app).join(", ")} never got its cue`;
    if (!why && procs.some((p) => p && p.child.exitCode === null) && !t.plain) why = "a director did not finish in time";
  } catch (e) {
    why = String(e?.message ?? e);
  } finally {
    for (const p of procs) {
      if (!p || p.child.exitCode !== null) continue;
      if (p.run.electron) p.child.kill("SIGTERM");
      else spawnSync("pkill", ["-TERM", "-f", p.run.director ? `/tmp/threert-takes/${take}-${p.run.app}-` : `${p.run.app} --data-dir /tmp/threert-takes/data/${take}-`]);
    }
    for (let i = 0; i < 40 && procs.some((p) => p && p.child.exitCode === null); i++) await sleep(100);
    if (capture) {
      await sleep(800); // the desktop again, for the cut
      writeFileSync(base + ".stop", "");
      for (let i = 0; i < 100 && !existsSync(base + ".json"); i++) await sleep(100);
    }
    unlock();
  }
  const report = capture && existsSync(base + ".json") ? JSON.parse(readFileSync(base + ".json", "utf8")) : null;
  const logs = procs.filter(Boolean).map((p) => (existsSync(p.log) ? readFileSync(p.log, "utf8") : "")).join("\n");
  const failed = /\[take\] failed|panic/.test(logs);
  if (why || failed) {
    if (capture) for (const ext of [".mov", ".json", ".log"]) if (existsSync(base + ext)) rmSync(base + ext.replace(/^\./, ".interrupted."), { force: true }), execFileSync("mv", [base + ext, `${base}.interrupted${ext}`]);
    return { take, ok: false, why: why ?? "the director failed", logs: logs.slice(-2000) };
  }
  return { take, ok: true, report, marks: [...logs.matchAll(/\[(take|arrive)\] .*/g)].map((m) => m[0]) };
}

// ------------------------------------------------------------------------------------------ main

const picked = names.includes("all") ? Object.keys(TAKES) : names;
for (const n of picked) if (!TAKES[n]) { console.error(`unknown take ${n} (have ${Object.keys(TAKES).join(", ")})`); process.exit(1); }
if (!picked.length) { console.error(`usage: node tools/takes/run.mjs <take ...|all> --rehearse | --live [--capture]\ntakes: ${Object.keys(TAKES).join(", ")}`); process.exit(1); }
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
for (const take of picked) {
  if (args.includes("--rehearse")) { await rehearse(take); continue; }
  if (!args.includes("--live")) continue;
  for (let attempt = 1; attempt <= (waitHours ? 6 : 1); attempt++) {
    if (waitHours && !(await away(waitHours))) { console.log(JSON.stringify({ take, ok: false, why: "the user was never away long enough" })); break; }
    const r = await live(take);
    console.log(`${new Date().toISOString()} attempt ${attempt}: ${JSON.stringify(r, null, 1)}`);
    if (r.ok || !waitHours) break;
    await sleep(20000);
  }
}
