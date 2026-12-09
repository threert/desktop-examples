// Build the apps: the ThreeRT runtime (web platform + WebGPU, from the vendor/ThreeRT submodule),
// each app's page bundle and resources into out/<id>/, then (with --app) its binary for the target
// and the packaged app (out/<Name>.app for the desktop target on macOS).
//   node build.mjs [<id> ...] [--target desktop] [--app] [--release] [--debug]
// With no app named, builds every app that has the target. Apps describe themselves in
// apps/<id>/app.json (see README.md, "Adding an app"); each platform target lives in
// apps/<id>/targets/<target>/ and runs on the host family hosts/<target>/.
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = import.meta.dirname;
const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--")));
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const target = opt("--target", "desktop");
const vendor = join(root, "vendor", "ThreeRT");
if (!existsSync(join(vendor, "webgpu", "js", "index.ts"))) {
  console.error("vendor/ThreeRT is missing: git submodule update --init");
  process.exit(1);
}
if (target !== "desktop") {
  console.error(`--target ${target}: this build knows the desktop target (hosts/desktop) so far`);
  process.exit(1);
}

/** every app's manifest, by id */
const APPS = Object.fromEntries(
  readdirSync(join(root, "apps"))
    .filter((id) => existsSync(join(root, "apps", id, "app.json")))
    .map((id) => [id, JSON.parse(readFileSync(join(root, "apps", id, "app.json"), "utf8"))]),
);
const picked = args.filter((a, i) => !a.startsWith("--") && args[i - 1] !== "--target");
for (const p of picked) {
  if (!APPS[p]) { console.error(`unknown app ${p} (have: ${Object.keys(APPS).join(", ")})`); process.exit(1); }
  if (!APPS[p].targets?.[target]) { console.error(`${p} has no ${target} target`); process.exit(1); }
}
const ids = picked.length ? picked : Object.keys(APPS).filter((id) => APPS[id].targets?.[target]);

// the real path: esbuild resolves three.webgpu.js's own "./three.tsl.js" through symlinks (a worktree's
// node_modules may be one), and two copies of the node system break shaders (ids collide)
const threeBuild = realpathSync(join(root, "node_modules", "three", "build"));
const threePlugin = {
  name: "three-webgpu",
  setup(b) {
    // one copy of three: apps that import "three" get the WebGPU build
    b.onResolve({ filter: /^three$/ }, () => ({ path: join(threeBuild, "three.webgpu.js") }));
    b.onResolve({ filter: /^three\/webgpu$/ }, () => ({ path: join(threeBuild, "three.webgpu.js") }));
    b.onResolve({ filter: /^three\/tsl$/ }, () => ({ path: join(threeBuild, "three.tsl.js") }));
  },
};
const kib = (p) => (statSync(p).size / 1024).toFixed(1) + " KiB";

/** codesign identity for a target's "sign" setting ("-" = ad hoc) */
function signingIdentity(mode) {
  if (process.env.THREERT_SIGN_IDENTITY) return process.env.THREERT_SIGN_IDENTITY;
  if (mode !== "development") return "-";
  try {
    const out = execFileSync("security", ["find-identity", "-v", "-p", "codesigning"]).toString();
    const m = out.match(/\b([0-9A-F]{40}) "Apple Development:[^"]*"/);
    if (m) return m[1];
  } catch { /* no keychain */ }
  console.warn("no Apple Development identity: signing ad hoc (macOS will ask for permissions again after each build)");
  return "-";
}
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const t0 = performance.now();

// 1. the runtime: the same entry ThreeRT's WebGPU sample uses
const runtime = join(root, "out", "runtime.js");
await build({
  entryPoints: [join(vendor, "webgpu", "js", "index.ts")],
  bundle: true, format: "iife", platform: "neutral", target: "es2022", minify: true, legalComments: "none",
  outfile: runtime, logLevel: "warning",
});

for (const id of ids) {
  const app = APPS[id];
  const t = app.targets[target];
  const here = join(root, "apps", id);
  const tdir = join(here, "targets", target);
  const out = join(root, "out", id);
  mkdirSync(out, { recursive: true });
  copyFileSync(runtime, join(out, "runtime.js"));

  // 2. the page: the same app.js for every target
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
  const assets = join(here, app.assets ?? "assets");
  const skip = app.skipAssets ?? [];
  if (existsSync(assets)) cpSync(assets, out, { recursive: true, filter: (src) => !skip.some((n) => src.endsWith("/" + n)) });
  for (const n of skip) rmSync(join(out, n), { force: true, recursive: true });
  const extra = existsSync(join(out, "plugins")) ? `, plugins: ${readdirSync(join(out, "plugins")).join(", ")}` : "";
  console.log(`[${id}] js: runtime.js ${kib(join(out, "runtime.js"))}, app.js ${kib(join(out, "app.js"))}${extra}`);

  // 4. native helpers next to the binary (Hotline's voice helper), rebuilt when their source changes
  const helpers = Object.entries(t.helpers ?? {});
  for (const [name, src] of helpers) {
    const from = join(tdir, src), to = join(out, name);
    if (!existsSync(to) || statSync(to).mtimeMs < statSync(from).mtimeMs) {
      execFileSync("swiftc", ["-O", "-o", to, from], { stdio: "inherit" });
      console.log(`[${id}] ${name} ${kib(to)}`);
    }
  }

  // 5. the app bundle
  if (!flags.has("--app")) continue;
  const profile = flags.has("--release") ? "release" : "debug";
  execFileSync("cargo", ["build", "-p", id, ...(profile === "release" ? ["--release"] : [])], { cwd: root, stdio: "inherit" });
  const bin = join(root, "target", profile, id);
  const bundle = join(root, "out", `${app.name}.app`);
  rmSync(bundle, { recursive: true, force: true });
  const res = join(bundle, "Contents", "Resources");
  mkdirSync(join(bundle, "Contents", "MacOS"), { recursive: true });
  mkdirSync(res, { recursive: true });
  copyFileSync(bin, join(bundle, "Contents", "MacOS", id));
  const helperNames = new Set(helpers.map(([n]) => n));
  for (const f of readdirSync(out)) {
    if (helperNames.has(f)) copyFileSync(join(out, f), join(bundle, "Contents", "MacOS", f));
    else cpSync(join(out, f), join(res, f), { recursive: true });
  }
  const plist = Object.entries(t.plist ?? {}).map(([k, v]) => `\n  <key>${esc(k)}</key><string>${esc(v)}</string>`).join("");
  // an app window (`"window": "app"`) has a Dock icon and a menu; a pet or a saver has neither
  const agent = t.window !== "app";
  // the icon: a 1024 px PNG named by app.json "icon" → AppIcon.icns
  let iconKey = "";
  if (app.icon) {
    const src = join(here, app.icon);
    const set = join(root, "out", `${id}.iconset`);
    rmSync(set, { recursive: true, force: true });
    mkdirSync(set, { recursive: true });
    for (const [px, name] of [[16, "16x16"], [32, "16x16@2x"], [32, "32x32"], [64, "32x32@2x"], [128, "128x128"], [256, "128x128@2x"], [256, "256x256"], [512, "256x256@2x"], [512, "512x512"], [1024, "512x512@2x"]]) {
      execFileSync("sips", ["-z", String(px), String(px), src, "--out", join(set, `icon_${name}.png`)], { stdio: "ignore" });
    }
    execFileSync("iconutil", ["-c", "icns", set, "-o", join(res, "AppIcon.icns")]);
    rmSync(set, { recursive: true, force: true });
    iconKey = `\n  <key>CFBundleIconFile</key><string>AppIcon</string>`;
  }
  writeFileSync(join(bundle, "Contents", "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>${esc(app.name)}</string>
  <key>CFBundleDisplayName</key><string>${esc(app.title)}</string>
  <key>CFBundleIdentifier</key><string>${esc(t.bundleId)}</string>
  <key>CFBundleExecutable</key><string>${id}</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${esc(app.version ?? "0.1.0")}</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>LSUIElement</key>${agent ? "<true/>" : "<false/>"}${iconKey}
  <key>NSHighResolutionCapable</key><true/>
  <key>LSEnvironment</key><dict><key>MallocLargeCache</key><string>0</string></dict>${plist}
</dict></plist>
`);
  // the signature: allow-jit (hosts/desktop/App.entitlements) is what lets JavaScriptCore JIT; an
  // app that needs more (Hotline: the microphone) names its own file in its desktop target.
  // Ad hoc by default. Apps that ask for a privacy permission (the photo library) want a stable
  // identity, or macOS forgets the user's answer at every build: `"sign": "development"` signs
  // with THREERT_SIGN_IDENTITY or the keychain's first Apple Development certificate.
  const ent = t.entitlements ? join(tdir, t.entitlements) : join(root, "hosts", "desktop", "App.entitlements");
  const identity = signingIdentity(t.sign);
  const sign = (p) => execFileSync("codesign", ["--force", "--sign", identity, "--entitlements", ent, p], { stdio: "inherit" });
  for (const name of helperNames) if (existsSync(join(bundle, "Contents", "MacOS", name))) sign(join(bundle, "Contents", "MacOS", name));
  sign(bundle);
  sign(bin); // the bare binary too (headless tests run it directly)
  const du = execFileSync("du", ["-sk", bundle]).toString().split("\t")[0];
  // what a download weighs: the bundle zipped the way Finder / GitHub releases do
  const zip = join(root, "out", `${app.name}.zip`);
  rmSync(zip, { force: true });
  execFileSync("ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", bundle, zip]);
  const dl = statSync(zip).size / 1048576;
  console.log(`[${id}] ${bundle} (${(Number(du) / 1024).toFixed(2)} MiB on disk, ${dl.toFixed(2)} MiB zipped, ${profile}${identity === "-" ? ", ad hoc" : ""})`);
}
console.log(`built ${ids.join(", ")} (${target}) in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
