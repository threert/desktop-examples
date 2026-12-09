// Take A1's preview, offline: Arrive's --scene launch rendered headless over a picture of the
// desktop, and Pocketling (hatched, at the size and place the overlay names in its cue) composited
// in at bounce 2, where the live take launches it. Run by `node tools/takes/run.mjs a1-arrival
// --rehearse [--desk <picture>]`, or directly:
//   node apps/arrive/tools/preview.mjs [--out out/takes/a1-arrival.mp4] [--desk <picture or video of the desktop>]
// --desk: a still of the real desktop, 3024x1964 (a frame of a capture works: the first frame of a
// video is taken); without it the overlay draws over a plain graphite gradient. Needs
// `node build.mjs arrive pocketling --app --release` and ffmpeg.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..", "..", "..");
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const out = resolve(opt("--out", join(root, "out", "takes", "a1-arrival.mp4")));
const desk = opt("--desk");
const SCALE = 1.25; // 1512x982 points → 1890x1228 px
const work = "/tmp/threert-takes/a1-preview";
rmSync(work, { recursive: true, force: true });
mkdirSync(join(work, "res"), { recursive: true });
mkdirSync(join(work, "pet"), { recursive: true });
mkdirSync(resolve(out, ".."), { recursive: true });

// the overlay's resources, plus the desktop picture
for (const f of readdirSync(join(root, "out", "arrive"))) symlinkSync(join(root, "out", "arrive", f), join(work, "res", f));
if (desk) execFileSync("ffmpeg", ["-y", "-loglevel", "error", ...(/\.(mov|mp4|m4v)$/i.test(desk) ? ["-ss", "0.3"] : []), "-i", desk, "-frames:v", "1", "-q:v", "2", join(work, "res", "desk-wallpaper.jpg")]);

// 1. the light, recorded from its start (the video's 0 s is the take's 0 s)
const silent = join(work, "light.mp4");
const noop = join(work, "noop.js");
writeFileSync(noop, "// the scene plays and quits by itself\n");
let r = spawnSync(join(root, "target", "release", "arrive"), ["--headless", `1512x982@${SCALE}`, "--record", silent, "--scene", "launch", "--resources", join(work, "res"), "--test", noop, "--timeout", "120"], { encoding: "utf8" });
const log = `${r.stdout}${r.stderr}`;
if (r.status !== 0) { console.error(log.slice(-3000)); process.exit(1); }
for (const l of log.split("\n")) if (/\[arrive\]/.test(l)) console.log(`  ${l.replace(/^\[log\] /, "").trim()}`);
const cue = /\[arrive\] cue pet (\d+) (\d+) (\d+) (\d+)/.exec(log);
const b2 = /\[arrive\] bounce 2 at ([\d.]+) s/.exec(log);
if (!cue || !b2) { console.error("no cue / bounce 2 in the overlay's log"); process.exit(1); }
const [x, y, w, h] = cue.slice(1).map(Number);

// 2. the pet, hatched, at its size
writeFileSync(join(work, "pet", "config.json"), JSON.stringify({ "pocketling.pet.v1": { food: 0.45, joy: 0.62, energy: 0.9, lights: true, t: Date.now(), hatched: true } }));
const pet = join(work, "pet.png");
r = spawnSync(join(root, "target", "release", "pocketling"), ["--headless", `${w}x${h}@${SCALE}`, "--resources", join(root, "out", "pocketling"), "--data-dir", join(work, "pet"), "--shot", pet, "--frames", "30"], { encoding: "utf8" });
if (r.status !== 0 || !existsSync(pet)) { console.error(`${r.stdout}${r.stderr}`.slice(-2000)); process.exit(1); }

// 3. the pet appears at bounce 2 (a live take launches it on the cue, about as long before)
const at = Number(b2[1]);
execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", silent, "-loop", "1", "-i", pet,
  "-filter_complex", `[1:v]format=rgba,fade=in:st=${at.toFixed(3)}:d=0.1:alpha=1[p];[0:v][p]overlay=${Math.round(x * SCALE)}:${Math.round(y * SCALE)}:shortest=1`,
  "-c:v", "libx264", "-preset", "slow", "-crf", "18", "-pix_fmt", "yuv420p", "-movflags", "+faststart", out]);
const dur = execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", out]).toString().trim();
console.log(`a1-arrival: ${out} (${Number(dur).toFixed(2)} s; the pet at ${x},${y} ${w}x${h}, from ${at.toFixed(3)} s)`);
