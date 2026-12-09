// Record an app's director scripts as videos, offline. Each clip is apps/<id>/tests/rec/<clip>.js
// (with tests/rec/lib.js prepended), run by the host's --record mode: a virtual 60 fps clock, every
// frame piped to ffmpeg, so a clip is smooth whatever a frame costs and nothing shows on the screen.
// The sounds the page asks for are logged with their times instead of played, then mixed back in
// from the system's own sound files. --no-capture keeps the user's screen out of the video.
//   node tools/record.mjs <app> [clip ...] [--size 1280x800@1.5] [--scene demo] [--resources dir] [--out out/recordings/<example>]
// Needs `node build.mjs <example> --app --release` first, and ffmpeg. Hosts with --record: iconremix and
// every app on hosts/desktop (`run_app` / `run`). `--scene` is passed to the app (the photo apps' `demo`
// is their synthetic library: nobody's photos in a video). `--bundle` runs out/<Name>.app through
// `open` instead of the bare binary, so the app's own macOS permissions apply (the photo apps' library
// access is granted to the bundle, not to the shell): use it only for private takes of a real library.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = join(import.meta.dirname, "..");
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const plain = args.filter((a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--"));
const [id, ...clips] = plain;
if (!id) { console.error("usage: node tools/record.mjs <app> [clip ...]"); process.exit(1); }
const here = join(root, "apps", id);
const rec = join(here, "tests", "rec");
if (!existsSync(join(rec, "lib.js"))) { console.error(`${id} has no recordings (apps/${id}/tests/rec/)`); process.exit(1); }
const picked = clips.length ? clips : JSON.parse(readFileSync(join(rec, "clips.json"), "utf8"));
const size = opt("--size", "1280x800@1.5");
const scene = opt("--scene");
const viaBundle = args.includes("--bundle");
// --resources: the app's resources plus what only a recording needs (Pocketling's desk wallpaper)
const resources = resolve(root, opt("--resources", join("out", id)));
const manifest = JSON.parse(readFileSync(join(here, "app.json"), "utf8"));
const out = resolve(root, opt("--out", join("out", "recordings", id)));
const bin = join(root, "target", "release", id);
if (!existsSync(bin)) { console.error(`build it first: node build.mjs ${id} --app --release`); process.exit(1); }
mkdirSync(out, { recursive: true });

const SYS = "/System/Library/Sounds";
const UI = "/System/Library/Components/CoreAudio.component/Contents/SharedSupport/SystemSounds";
function soundFile(name) {
  const base = name.startsWith("/") ? name : name.includes("/") ? join(UI, name) : join(SYS, name);
  if (name.startsWith("/") && existsSync(name)) return name;
  for (const ext of [".aiff", ".aif", ".caf", ".wav"]) if (existsSync(base + ext)) return base + ext;
  return null;
}

/** mix the logged sounds under the silent video */
function mux(silent, events, dest) {
  const usable = events.filter((e) => soundFile(e.name));
  // no sounds: a silent track all the same, so clips always concatenate
  if (!usable.length) { execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", silent, "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-c:a", "aac", "-b:a", "64k", "-shortest", "-movflags", "+faststart", dest]); return; }
  const files = [...new Set(usable.map((e) => soundFile(e.name)))];
  const inputs = ["-i", silent];
  for (const f of files) inputs.push("-i", f);
  const parts = [], labels = [];
  files.forEach((f, fi) => {
    const mine = usable.filter((e) => soundFile(e.name) === f);
    parts.push(`[${fi + 1}:a]aresample=48000,aformat=channel_layouts=stereo,asplit=${mine.length}${mine.map((_, j) => `[s${fi}_${j}]`).join("")}`);
    mine.forEach((e, j) => {
      const ms = Math.max(0, Math.round(e.t));
      parts.push(`[s${fi}_${j}]volume=${(e.vol * 0.9).toFixed(3)},adelay=${ms}|${ms}[e${labels.length}]`);
      labels.push(`[e${labels.length}]`);
    });
  });
  parts.push(`${labels.join("")}amix=inputs=${labels.length}:normalize=0:dropout_transition=0,alimiter=limit=0.9,apad[a]`);
  const r = spawnSync("ffmpeg", ["-y", "-loglevel", "error", ...inputs, "-filter_complex", parts.join(";"), "-map", "0:v", "-map", "[a]", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-shortest", "-movflags", "+faststart", dest], { stdio: "inherit" });
  if (r.status !== 0) throw new Error(`ffmpeg mix failed for ${dest}`);
}

const lib = readFileSync(join(rec, "lib.js"), "utf8");
const made = [];
for (const clip of picked) {
  const t0 = performance.now();
  const script = join("/tmp", `${id}-rec-${clip}.js`);
  writeFileSync(script, `${lib}\n${readFileSync(join(rec, `${clip}.js`), "utf8")}`);
  const data = join("/tmp", `${id}-rec-data-${clip}`);
  rmSync(data, { recursive: true, force: true });
  const silent = join(out, `${clip}.silent.mp4`);
  const hostArgs = ["--headless", size, "--record", silent, "--no-capture", "--test", script, "--timeout", "1800", ...(scene ? ["--scene", scene] : [])];
  let r, log;
  if (viaBundle) {
    // the bundle keeps its own data dir (and caches): it is the app the user runs
    const app = join(root, "out", `${manifest.name}.app`);
    // (two files: one opened twice would have the streams overwrite each other)
    const outLog = join("/tmp", `${id}-rec-${clip}.out.log`), errLog = join("/tmp", `${id}-rec-${clip}.err.log`);
    for (const f of [outLog, errLog]) rmSync(f, { force: true });
    r = spawnSync("open", ["-W", "-n", app, "--stdout", outLog, "--stderr", errLog, "--args", ...hostArgs], { encoding: "utf8" });
    log = [outLog, errLog].map((f) => (existsSync(f) ? readFileSync(f, "utf8") : "")).join("");
    // open -W does not pass the app's exit code on: judge by the recorder's own report
    if (r.status === 0 && !/recorded \d+ frames .*\(ok\)/.test(log)) r = { status: 1 };
  } else {
    r = spawnSync(bin, [...hostArgs, "--resources", resources, "--data-dir", data], { encoding: "utf8", maxBuffer: 64 << 20 });
    log = `${r.stdout}${r.stderr}`;
  }
  for (const l of log.split("\n")) if (/\[rec\]|recorded|error|FAIL/i.test(l) && !/\[sfx\]/.test(l)) console.log(`  ${clip}: ${l.trim()}`);
  if (r.status !== 0) { console.error(log.slice(-3000)); throw new Error(`${clip}: exit ${r.status}`); }
  const events = [...log.matchAll(/\[sfx\] ([\d.]+) ([\d.]+) (.+)/g)].map((m) => ({ t: Number(m[1]), vol: Number(m[2]), name: m[3].trim() }));
  const dest = join(out, `${clip}.mp4`);
  mux(silent, events, dest);
  rmSync(silent, { force: true });
  made.push(dest);
  console.log(`${clip}: ${dest} (${events.length} sounds) in ${((performance.now() - t0) / 1000).toFixed(0)} s`);
}

// all clips back to back
if (made.length > 1) {
  const dest = join(out, `${id}.mp4`);
  const chain = made.map((_, i) => `[${i}:v][${i}:a]`).join("");
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", ...made.flatMap((m) => ["-i", m]), "-filter_complex", `${chain}concat=n=${made.length}:v=1:a=1[v][a]`, "-map", "[v]", "-map", "[a]", "-c:v", "libx264", "-preset", "slow", "-crf", "19", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", dest]);
  console.log(`all: ${dest}`);
}
