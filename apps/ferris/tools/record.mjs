// Record the tour (tests/rec/tour.js) as a video and a GIF: the release binary draws every frame
// headless on a virtual 30 fps clock, ffmpeg puts them on a desk-grey background.
//   node apps/ferris/tools/record.mjs [--out out/recordings/ferris] [--size 460x320@2]
// Needs `node build.mjs ferris --app --release` first, and ffmpeg.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..", "..", "..");
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const out = join(root, opt("--out", join("out", "recordings", "ferris")));
const size = opt("--size", "460x320@2");
const bin = join(root, "target", "release", "ferris");
if (!existsSync(bin)) { console.error("build it first: node build.mjs ferris --app --release"); process.exit(1); }
const frames = "/tmp/threert-ferris/rec/";
rmSync(frames, { recursive: true, force: true });
mkdirSync(frames, { recursive: true });
mkdirSync(out, { recursive: true });
execFileSync(bin, ["--headless", size, "--resources", join(root, "out", "ferris"), "--data-dir", "/tmp/threert-ferris-rec",
  "--timeout", "900", "--test", join(root, "apps", "ferris", "tests", "rec", "tour.js")], { stdio: "inherit" });
const bg = "color=c=0x9aa3ad:s=920x640:r=30";
execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", bg, "-framerate", "30", "-i", join(frames, "%04d.png"),
  "-filter_complex", "[0][1]overlay=shortest=1,format=yuv420p", "-c:v", "libx264", "-crf", "18", "-movflags", "+faststart", join(out, "ferris.mp4")], { stdio: "inherit" });
execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", bg, "-framerate", "30", "-i", join(frames, "%04d.png"),
  "-filter_complex", "[0][1]overlay=shortest=1,fps=20,scale=460:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96[p];[b][p]paletteuse=dither=sierra2_4a",
  join(out, "ferris.gif")], { stdio: "inherit" });
console.log(`[ferris] ${join(out, "ferris.mp4")}, ${join(out, "ferris.gif")}`);
