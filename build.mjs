// Build the examples: the ThreeRT runtime (web platform + WebGPU, from the vendor/ThreeRT
// submodule), each example's app bundle and resources into out/<id>/, then (with --app) the native
// binary and out/<Name>.app.
//   node build.mjs [hotline|helmet|helmet-three ...] [--app] [--release] [--debug]
// With no example named, builds all of them.
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = import.meta.dirname;
const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--")));
const vendor = join(root, "vendor", "ThreeRT");
if (!existsSync(join(vendor, "webgpu", "js", "index.ts"))) {
  console.error("vendor/ThreeRT is missing: git submodule update --init");
  process.exit(1);
}

const EXAMPLES = {
  hotline: {
    name: "Hotline", display: "ThreeRT Hotline", bundleId: "dev.threert.hotline",
    plist: `
  <key>NSMicrophoneUsageDescription</key><string>Hotline listens while the handset is off the hook, so you can talk to your coding agent.</string>
  <key>NSSpeechRecognitionUsageDescription</key><string>Hotline turns what you say into a prompt for your coding agent (on-device where available).</string>`,
  },
  helmet: { name: "Helmet", display: "ThreeRT Helmet", bundleId: "dev.threert.helmet", plist: "" },
  // the same pet drawn by three.js: the pixel reference for lite, and a benchmark data point
  // an interactive screensaver made of the apps on the Mac (ThreeRT.os); its own host for now
  iconremix: { name: "IconRemix", display: "ThreeRT Icon Remix", bundleId: "dev.threert.iconremix", plist: "" },
  "helmet-three": { name: "HelmetThree", display: "ThreeRT Helmet (three.js)", bundleId: "dev.threert.helmet-three", plist: "", assets: "examples/helmet/assets", skip: ["studio.pmrem", "astc-4x4-1024"], entitlements: "examples/helmet/Helmet.entitlements" },
};
const picked = args.filter((a) => !a.startsWith("--"));
for (const p of picked) if (!EXAMPLES[p]) { console.error(`unknown example ${p} (have: ${Object.keys(EXAMPLES).join(", ")})`); process.exit(1); }
const ids = picked.length ? picked : Object.keys(EXAMPLES);

const threeBuild = join(root, "node_modules", "three", "build");
const threePlugin = {
  name: "three-webgpu",
  setup(b) {
    // one copy of three: examples that import "three" get the WebGPU build
    b.onResolve({ filter: /^three$/ }, () => ({ path: join(threeBuild, "three.webgpu.js") }));
    b.onResolve({ filter: /^three\/webgpu$/ }, () => ({ path: join(threeBuild, "three.webgpu.js") }));
    b.onResolve({ filter: /^three\/tsl$/ }, () => ({ path: join(threeBuild, "three.tsl.js") }));
  },
};
const kib = (p) => (statSync(p).size / 1024).toFixed(1) + " KiB";
const t0 = performance.now();

// 1. the runtime: the same entry ThreeRT's WebGPU sample uses
const runtime = join(root, "out", "runtime.js");
await build({
  entryPoints: [join(vendor, "webgpu", "js", "index.ts")],
  bundle: true, format: "iife", platform: "neutral", target: "es2022", minify: true, legalComments: "none",
  outfile: runtime, logLevel: "warning",
});

for (const id of ids) {
  const ex = EXAMPLES[id];
  const here = join(root, "examples", id);
  const out = join(root, "out", id);
  mkdirSync(out, { recursive: true });
  copyFileSync(runtime, join(out, "runtime.js"));

  // 2. the app
  await build({
    entryPoints: [join(here, "app", "main.ts")],
    bundle: true, format: "iife", platform: "browser", target: "es2022", mainFields: ["module", "main"],
    minify: !flags.has("--debug"), legalComments: "none", plugins: [threePlugin],
    outfile: join(out, "app.js"), logLevel: "warning",
  });

  // 3. agent plugins: each a self-contained ES2020 script (engine-neutral: JSC here, QuickJS elsewhere)
  if (existsSync(join(here, "plugins"))) {
    mkdirSync(join(out, "plugins"), { recursive: true });
    for (const f of readdirSync(join(here, "plugins"))) {
      if (!f.endsWith(".ts") || f === "sdk.ts") continue;
      await build({
        entryPoints: [join(here, "plugins", f)],
        bundle: true, format: "iife", platform: "neutral", target: "es2020", minify: false, legalComments: "none",
        outfile: join(out, "plugins", f.replace(/\.ts$/, ".js")), logLevel: "warning",
      });
    }
  }
  // shipped assets (prepared meshes, the helmet's glTF) go into the resources as they are
  const assets = ex.assets ? join(root, ex.assets) : join(here, "assets");
  if (existsSync(assets)) cpSync(assets, out, { recursive: true, filter: (src) => !(ex.skip ?? []).some((n) => src.endsWith("/" + n)) });
  for (const n of ex.skip ?? []) rmSync(join(out, n), { force: true, recursive: true });
  const extra = existsSync(join(out, "plugins")) ? `, plugins: ${readdirSync(join(out, "plugins")).join(", ")}` : "";
  console.log(`[${id}] js: runtime.js ${kib(join(out, "runtime.js"))}, app.js ${kib(join(out, "app.js"))}${extra}`);

  // 4. the voice helper (Hotline)
  const voiceSrc = join(here, "voice", "main.swift");
  const voiceBin = join(out, "hotline-voice");
  if (existsSync(voiceSrc) && (!existsSync(voiceBin) || statSync(voiceBin).mtimeMs < statSync(voiceSrc).mtimeMs)) {
    execFileSync("swiftc", ["-O", "-o", voiceBin, voiceSrc], { stdio: "inherit" });
    console.log(`[${id}] hotline-voice ${kib(voiceBin)}`);
  }

  // 5. the app bundle
  if (!flags.has("--app")) continue;
  const profile = flags.has("--release") ? "release" : "debug";
  execFileSync("cargo", ["build", "-p", id, ...(profile === "release" ? ["--release"] : [])], { cwd: root, stdio: "inherit" });
  const bin = join(root, "target", profile, id);
  const app = join(root, "out", `${ex.name}.app`);
  rmSync(app, { recursive: true, force: true });
  const res = join(app, "Contents", "Resources");
  mkdirSync(join(app, "Contents", "MacOS"), { recursive: true });
  mkdirSync(res, { recursive: true });
  copyFileSync(bin, join(app, "Contents", "MacOS", id));
  for (const f of readdirSync(out)) {
    if (f === "hotline-voice") copyFileSync(join(out, f), join(app, "Contents", "MacOS", f));
    else cpSync(join(out, f), join(res, f), { recursive: true });
  }
  writeFileSync(join(app, "Contents", "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>${ex.name}</string>
  <key>CFBundleDisplayName</key><string>${ex.display}</string>
  <key>CFBundleIdentifier</key><string>${ex.bundleId}</string>
  <key>CFBundleExecutable</key><string>${id}</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>0.1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>LSUIElement</key><true/>
  <key>NSHighResolutionCapable</key><true/>
  <key>LSEnvironment</key><dict><key>MallocLargeCache</key><string>0</string></dict>${ex.plist}
</dict></plist>
`);
  // ad-hoc signature with the example's entitlements: allow-jit is what lets JavaScriptCore JIT
  const ent = ex.entitlements ? join(root, ex.entitlements) : join(here, `${ex.name}.entitlements`);
  const sign = (p) => execFileSync("codesign", ["--force", "--sign", "-", "--entitlements", ent, p], { stdio: "inherit" });
  if (existsSync(join(app, "Contents", "MacOS", "hotline-voice"))) sign(join(app, "Contents", "MacOS", "hotline-voice"));
  sign(app);
  sign(bin); // the bare binary too (headless tests run it directly)
  const du = execFileSync("du", ["-sk", app]).toString().split("\t")[0];
  console.log(`[${id}] ${app} (${(Number(du) / 1024).toFixed(2)} MiB on disk, ${profile})`);
}
console.log(`built ${ids.join(", ")} in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
