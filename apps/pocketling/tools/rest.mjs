// Ported from Pocketling by Kevin Ngo (https://x.com/kevin_t_ngo), https://github.com/kevintngo/pocketling, MIT.
//
// What a resting Pocketling costs: a hatched pet, nobody touching it, headless (no window, no screen
// needed). The process's CPU time is read with ps at the start and the end of a window that begins
// after warm-up (the JIT, the first frames, and the pet's own settling into its doze), so the number
// is the steady state. --stats-json gives the host's frame times and the page's own counts.
//   node apps/pocketling/tools/rest.mjs [--light off] [--mood content|happy] [--warm 45] [--window 30] [--size 360x372@2] [--full-frames]
// (--warm 150: past the deep doze, which begins after 120 s alone)
// --windowed: a real pet window on the screen instead, its CPU read with `top -l` over the window. Only
// while the screen is unlocked and the Mac has been idle for a minute (nobody's work is in the way,
// and a locked screen gives no drawables), holding /tmp/threert-window.lock against other windowed runs.
// --full-frames is passed to the app: every frame a full render and no doze (the way before the resting work).
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..", "..", "..");
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const light = opt("--light", "on"), mood = opt("--mood", "content");
const warm = Number(opt("--warm", "45")), win = Number(opt("--window", "30")), size = opt("--size", "360x372@2");
const windowed = args.includes("--windowed");
// --resources: another build's page (e.g. main's out/pocketling, for a before/after on one host binary)
const resources = opt("--resources", join(root, "out", "pocketling"));
const bin = join(root, "target", "release", "pocketling");
if (!existsSync(bin)) { console.error("build first: node build.mjs pocketling --app --release"); process.exit(1); }

const dir = `/tmp/pocketling-rest-${process.pid}`;
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
const care = mood === "happy" ? { food: 0.8, joy: 0.85, energy: 0.8 } : { food: 0.7, joy: 0.55, energy: 0.8 };
writeFileSync(join(dir, "config.json"), JSON.stringify({ "pocketling.pet.v1": { ...care, lights: light !== "off", t: Date.now(), hatched: true } }));
writeFileSync(join(dir, "rest.js"), `(async () => { await globalThis.__pocketling_boot; await new Promise((r) => setTimeout(r, ${(warm + win + 5) * 1000})); __native.sys.exit(0); })();`);
const stats = join(dir, "stats.json");
const extra = args.includes("--full-frames") ? ["--full-frames"] : [];
const LOCK = "/tmp/threert-window.lock";
if (windowed) {
  const idle = Number(/HIDIdleTime" = (\d+)/.exec(execFileSync("ioreg", ["-c", "IOHIDSystem", "-d", "4"]).toString())?.[1] ?? 0) / 1e9;
  const session = execFileSync("/usr/bin/python3", ["-c", "import ctypes,ctypes.util as u\ncg=ctypes.CDLL(u.find_library('CoreGraphics'));cf=ctypes.CDLL(u.find_library('CoreFoundation'))\ncg.CGSessionCopyCurrentDictionary.restype=ctypes.c_void_p;cf.CFCopyDescription.restype=ctypes.c_void_p\nd=cg.CGSessionCopyCurrentDictionary();s=cf.CFCopyDescription(ctypes.c_void_p(d));b=ctypes.create_string_buffer(8192);cf.CFStringGetCString(ctypes.c_void_p(s),b,8192,0x08000100);print(b.value.decode())"]).toString();
  if (/ScreenIsLocked = 1/.test(session)) { console.error("the screen is locked: no windowed run"); process.exit(2); }
  if (idle < 60) { console.error(`the Mac was used ${idle.toFixed(0)} s ago: no windowed run`); process.exit(2); }
  try { mkdirSync(LOCK); } catch { console.error(`${LOCK} is held by another windowed run`); process.exit(2); }
}
const hostArgs = windowed ? [] : ["--headless", size];
const child = spawn(bin, [...extra, ...hostArgs, "--resources", resources, "--data-dir", dir, "--test", join(dir, "rest.js"), "--stats-json", stats, "--timeout", String(warm + win + 60)], { stdio: ["ignore", "ignore", "pipe"] });
let log = "";
child.stderr.on("data", (d) => { log += d; });
const cpu = () => {
  const t = execFileSync("ps", ["-o", "time=", "-p", String(child.pid)]).toString().trim(); // [[hh:]mm:]ss.cc
  return t.split(":").reduce((a, x) => a * 60 + Number(x), 0);
};
const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000));
await sleep(warm);
let topPct = null;
if (windowed) {
  // top's second sample: the process's CPU over the window
  const t = execFileSync("top", ["-l", "2", "-s", String(win), "-pid", String(child.pid), "-stats", "pid,cpu"]).toString().trim().split("\n");
  topPct = Number(t[t.length - 1].trim().split(/\s+/)[1]);
}
const c0 = cpu(), t0 = performance.now();
const pageStats = () => { try { return JSON.parse(readFileSync(stats, "utf8")).page ?? null; } catch { return null; } };
if (!windowed) await sleep(win);
const c1 = cpu(), t1 = performance.now();
await new Promise((r) => child.on("exit", r));
if (windowed) rmSync(LOCK, { recursive: true, force: true });
const s = existsSync(stats) ? JSON.parse(readFileSync(stats, "utf8")) : {};
const pct = windowed ? topPct : (100 * (c1 - c0)) / ((t1 - t0) / 1000);
console.log(JSON.stringify({ windowed, resources, light, mood, size: windowed ? 'window' : size, fullFrames: extra.length > 0, warm_s: warm, window_s: win, cpu_percent_of_a_core: +pct.toFixed(2), host: { frames: s.frame_ms?.n ?? null, frame_ms: s.frame_ms ?? null }, page: s.page ?? pageStats() }, null, 1));
if (/error|panic/i.test(log)) console.error(log.slice(-2000));
rmSync(dir, { recursive: true, force: true });
