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
  writeFileSync(join(bundle, "Contents", "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>${esc(app.name)}</string>
  <key>CFBundleDisplayName</key><string>${esc(app.title)}</string>
  <key>CFBundleIdentifier</key><string>${esc(t.bundleId)}</string>
  <key>CFBundleExecutable</key><string>${id}</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>0.1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>LSUIElement</key><true/>
  <key>NSHighResolutionCapable</key><true/>
  <key>LSEnvironment</key><dict><key>MallocLargeCache</key><string>0</string></dict>${plist}
</dict></plist>
`);
  // ad-hoc signature: allow-jit (hosts/desktop/App.entitlements) is what lets JavaScriptCore JIT;
  // an app that needs more (Hotline: the microphone) names its own file in its desktop target
  const ent = t.entitlements ? join(tdir, t.entitlements) : join(root, "hosts", "desktop", "App.entitlements");
  const sign = (p) => execFileSync("codesign", ["--force", "--sign", "-", "--entitlements", ent, p], { stdio: "inherit" });
  for (const name of helperNames) if (existsSync(join(bundle, "Contents", "MacOS", name))) sign(join(bundle, "Contents", "MacOS", name));
  sign(bundle);
  sign(bin); // the bare binary too (headless tests run it directly)
  const du = execFileSync("du", ["-sk", bundle]).toString().split("\t")[0];
  console.log(`[${id}] ${bundle} (${(Number(du) / 1024).toFixed(2)} MiB on disk, ${profile})`);
}
console.log(`built ${ids.join(", ")} (${target}) in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
