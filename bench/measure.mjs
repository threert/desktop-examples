// Resource comparison: an example on the ThreeRT desktop host vs the same app.js in Electron.
//   node bench/measure.mjs --app helmet [--targets native,electron] [--scenarios idle,spin]
//                          [--settle 10] [--duration 30] [--reps 3]
// Same app.js, same window size at the display's scale, same fps cap, fresh data dir per run;
// targets alternate order every rep. The app's `--bench <scenario>` mode ignores input, so a
// cursor passing by does not disturb a run.
//   helmet:  idle = loaded and resting (no frames), spin = turning non-stop at the 60 fps cap
//   hotline: idle = connected, nothing to do, work = the demo agent busy back to back
// Metrics come from `top` over each app's whole process tree (Electron: main + GPU + renderer +
// network/utility helpers): CPU % (one core = 100 %), MEM (physical footprint), POWER (energy
// impact), IDLEW (idle wakeups/s); first frame = launch → the page's first rendered frame.
// The screen must be awake and unlocked: macOS occludes windows otherwise and both hosts stop
// drawing. Runs taken while it was not are marked invalid.
import { execFileSync, spawn } from "node:child_process";
// keep the display awake while measuring (released when this process exits)
spawn("caffeinate", ["-d", "-i", "-w", String(process.pid)], { stdio: "ignore", detached: true }).unref();
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const APPS = {
  helmet: { name: "Helmet", scenarios: "idle,spin", config: null },
  "helmet-three": { name: "HelmetThree", scenarios: "idle,spin", config: null },
  hotline: {
    name: "Hotline", scenarios: "idle,work",
    // onboarded, the offline demo agent, voice off: nothing waits on a network or a microphone
    config: () => ({ v: 1, onboarded: true, agent: "demo", cwd: workspace(), permission: "read", voice: false, lang: "en", voiceLocale: "en-US", sessionId: null, fps: 30, leaves: 3 }),
  },
};
const id = opt("--app", "helmet");
/** extra app arguments for a variant, e.g. --variant tex1024 → --scene tex1024 */
const variant = opt("--variant", null);
const spec = APPS[id];
if (!spec) { console.error(`--app ${id}: have ${Object.keys(APPS).join(", ")}`); process.exit(1); }
const targets = opt("--targets", "native,electron").split(",");
const scenarios = opt("--scenarios", spec.scenarios).split(",");
const settle = Number(opt("--settle", "10"));
const duration = Number(opt("--duration", "30"));
const reps = Number(opt("--reps", "3"));
const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000));

function workspace() {
  const ws = "/tmp/threert-bench-ws";
  mkdirSync(ws, { recursive: true });
  writeFileSync(join(ws, "README.md"), "# Bench workspace\n\nA small folder the demo agent looks around.\n");
  return ws;
}

/** Is the screen awake and unlocked? (else windows are occluded and nothing draws) */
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

/** seconds since the last keyboard/mouse input (to tell whether the user was moving the mouse) */
function hidIdle() {
  const m = /"HIDIdleTime" = (\d+)/.exec(execFileSync("ioreg", ["-c", "IOHIDSystem", "-d", "4"]).toString());
  return m ? Number(m[1]) / 1e9 : null;
}

function launch(target, scenario, dataDir) {
  rmSync(dataDir, { recursive: true, force: true });
  mkdirSync(dataDir, { recursive: true });
  if (spec.config) writeFileSync(join(dataDir, "config.json"), JSON.stringify(spec.config()));
  const common = ["--data-dir", dataDir, "--bench", scenario, ...(variant ? ["--scene", variant] : [])];
  const t0 = Date.now();
  const child = target === "native"
    ? spawn(join(root, `out/${spec.name}.app/Contents/MacOS/${id}`), common, { stdio: ["ignore", "pipe", "pipe"] })
    : spawn(join(root, "baselines/electron/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"), [join(root, "apps", id, "targets", "electron"), ...common], { stdio: ["ignore", "pipe", "pipe"] });
  let firstFrame = null;
  const onLine = (d) => {
    const m = /first-frame-epoch (\d+)/.exec(String(d));
    if (m && !firstFrame) firstFrame = Number(m[1]) - t0;
  };
  child.stdout.on("data", onLine);
  child.stderr.on("data", onLine);
  return { child, ttff: () => firstFrame };
}

function tree(pid) {
  const out = [pid];
  const ps = execFileSync("ps", ["-A", "-o", "pid=,ppid="]).toString().trim().split("\n").map((l) => l.trim().split(/\s+/).map(Number));
  for (let i = 0; i < out.length; i++) for (const [p, pp] of ps) if (pp === out[i] && !out.includes(p)) out.push(p);
  return out;
}

function parseMem(s) {
  const m = /^([\d.]+)([BKMG])?/.exec(s);
  if (!m) return 0;
  return Number(m[1]) * ({ B: 1 / 1048576, K: 1 / 1024, M: 1, G: 1024 }[m[2] ?? "B"] ?? 1);
}

function sample(pids, seconds) {
  // `top -l N` prints N samples; the first has no CPU delta, so take N+1 and drop it
  const out = execFileSync("top", ["-l", String(seconds + 1), "-s", "1", "-stats", "pid,cpu,mem,power,idlew,command", ...pids.flatMap((p) => ["-pid", String(p)])], { maxBuffer: 64 << 20 }).toString();
  const series = out.split(/\nProcesses:/).slice(2).map((b) => {
    let cpu = 0, mem = 0, power = 0, idlew = 0;
    for (const line of b.split("\n")) {
      const f = line.trim().split(/\s+/);
      if (f.length < 6 || !pids.includes(Number(f[0]))) continue;
      cpu += Number(f[1]) || 0; mem += parseMem(f[2]); power += Number(f[3]) || 0; idlew += Number(f[4]) || 0;
    }
    return { cpu, mem, power, idlew };
  });
  const avg = (k) => series.reduce((s, x) => s + x[k], 0) / Math.max(1, series.length);
  const max = (k) => Math.max(...series.map((x) => x[k]));
  return { n: series.length, cpu: avg("cpu"), cpuMax: max("cpu"), mem: avg("mem"), memMax: max("mem"), power: avg("power"), idlew: avg("idlew") };
}

const results = [];
for (const scenario of scenarios) {
  for (let rep = 0; rep < reps; rep++) for (const target of rep % 2 ? [...targets].reverse() : targets) {
    const before = screenOk();
    const dataDir = `/tmp/threert-bench-${id}-${target}-${scenario}`;
    const run = launch(target, scenario, dataDir);
    await sleep(settle);
    const pids = tree(run.child.pid);
    const names = execFileSync("ps", ["-o", "pid=,comm=", "-p", pids.join(",")]).toString().trim().split("\n").map((l) => l.trim().replace(/^\d+\s+/, "").split("/").pop());
    const s = sample(pids, duration);
    const idleAfter = hidIdle();
    // input during the sample: the user moved the mouse or typed while we measured
    const userInput = idleAfter !== null && idleAfter < duration;
    const valid = before && screenOk() && run.ttff() !== null;
    run.child.kill("SIGTERM");
    await sleep(2);
    for (const p of tree(run.child.pid)) { try { process.kill(p, "SIGKILL"); } catch {} }
    try { process.kill(run.child.pid, "SIGKILL"); } catch {}
    const r = { target, scenario, rep, valid, userInput, processes: pids.length, names, ttffMs: run.ttff(), ...s };
    results.push(r);
    console.log(`${scenario.padEnd(5)} ${target.padEnd(8)} ${valid ? "" : "INVALID (screen asleep/locked or no frame) "}${userInput ? "[user input] " : ""}procs=${r.processes} cpu=${r.cpu.toFixed(2)}% (max ${r.cpuMax.toFixed(1)}) mem=${r.mem.toFixed(0)}MB power=${r.power.toFixed(2)} idlew=${r.idlew.toFixed(1)}/s ttff=${r.ttffMs}ms`);
    await sleep(3);
  }
}

// median and range per (scenario, target), valid runs only
const summary = [];
for (const scenario of scenarios) for (const target of targets) {
  const rs = results.filter((r) => r.scenario === scenario && r.target === target && r.valid);
  if (!rs.length) { console.log(`median ${scenario} ${target}: no valid runs`); continue; }
  const med = (k) => { const v = rs.map((r) => r[k]).filter((x) => x != null).sort((a, b) => a - b); return v.length ? v[Math.floor((v.length - 1) / 2)] : null; };
  const rng = (k) => [Math.min(...rs.map((r) => r[k])), Math.max(...rs.map((r) => r[k]))];
  const row = { scenario, target, n: rs.length, cpu: med("cpu"), cpuRange: rng("cpu"), mem: med("mem"), memRange: rng("mem"), power: med("power"), idlew: med("idlew"), ttffMs: med("ttffMs"), processes: rs[0].processes };
  summary.push(row);
  console.log(`median ${scenario.padEnd(5)} ${target.padEnd(8)} cpu=${row.cpu.toFixed(2)}% [${row.cpuRange.map((x) => x.toFixed(2)).join("–")}] mem=${row.mem.toFixed(0)}MB power=${row.power.toFixed(2)} idlew=${row.idlew.toFixed(1)} ttff=${row.ttffMs}ms procs=${row.processes}`);
}

const du = (p) => Number(execFileSync("du", ["-sk", p]).toString().split("\t")[0]) / 1024;
const sizes = {
  native: du(join(root, `out/${spec.name}.app`)),
  electron: du(join(root, "baselines/electron/node_modules/electron/dist/Electron.app")) + du(join(root, "out", id)) + du(join(root, "apps", id, "targets", "electron")),
};
const report = {
  app: id, variant, date: new Date().toISOString(), reps, settle, duration, summary, sizes,
  machine: execFileSync("sysctl", ["-n", "machdep.cpu.brand_string"]).toString().trim(),
  os: execFileSync("sw_vers", ["-productVersion"]).toString().trim(),
  electron: "44.10.2", results,
};
mkdirSync(join(root, "bench", "results"), { recursive: true });
const file = join(root, "bench", "results", `${id}${variant ? "-" + variant : ""}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.json`);
writeFileSync(file, JSON.stringify(report, null, 2));
console.log(`sizes: native ${sizes.native.toFixed(1)} MiB, electron ${sizes.electron.toFixed(1)} MiB`);
console.log(`wrote ${file}`);
