// Unified dual-renderer builder for ThreeRT standalone apps.
//   node build.mjs [<id> ...] [--target desktop] [--renderer path|webgpu] [--app] [--release] [--debug]
//
// Supports both renderers from a single app manifest (apps/<id>/app.json):
//   --renderer webgpu  Lightweight native three.js WebGPU app (hosts/desktop: threert-jsc + threert-webgpu, wgpu 25,
//                      zero path-tracer code). Runs `engine: "three"`, `"lite"`, and dual-renderer `engine: "threert"`
//                      apps via packages/threert-webgpu-adapter.
//   --renderer path    Standalone hardware ray-traced native app (hosts/desktop-path: isolated Cargo workspace on
//                      wgpu 30 — `threert-desktop-path` for `engine: "threert"` and `threert-desktop-path-three`
//                      with `threert-path` + `@threert/three` + JSC for `engine: "three"`).
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

const root = import.meta.dirname;
const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--")));
const opt = (k, d) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : d;
};
const target = opt("--target", "desktop");
const rendererFlag = opt("--renderer", null);
const vendor = join(root, "vendor", "ThreeRT");

if (!existsSync(join(vendor, "webgpu", "js", "index.ts"))) {
  console.error("vendor/ThreeRT is missing: git submodule update --init");
  process.exit(1);
}
if (target !== "desktop") {
  console.error(`--target ${target}: this build knows the desktop target (hosts/desktop, hosts/desktop-path) so far`);
  process.exit(1);
}
if (rendererFlag && rendererFlag !== "path" && rendererFlag !== "webgpu") {
  console.error(`--renderer ${rendererFlag}: expected "path" or "webgpu"`);
  process.exit(1);
}

/** every app's manifest, by id */
const APPS = Object.fromEntries(
  readdirSync(join(root, "apps"))
    .filter((id) => existsSync(join(root, "apps", id, "app.json")))
    .map((id) => [id, JSON.parse(readFileSync(join(root, "apps", id, "app.json"), "utf8"))])
);

const picked = args.filter(
  (a, i) => !a.startsWith("--") && args[i - 1] !== "--target" && args[i - 1] !== "--renderer"
);
for (const p of picked) {
  if (!APPS[p]) {
    console.error(`unknown app ${p} (have: ${Object.keys(APPS).join(", ")})`);
    process.exit(1);
  }
  if (!APPS[p].targets?.[target]) {
    console.error(`${p} has no ${target} target`);
    process.exit(1);
  }
  const supported = APPS[p].renderers ?? [APPS[p].renderer ?? "webgpu"];
  if (rendererFlag && !supported.includes(rendererFlag)) {
    console.error(`${p} does not support --renderer ${rendererFlag} (supported: ${supported.join(", ")})`);
    process.exit(1);
  }
}

const ids = (picked.length ? picked : Object.keys(APPS).filter((id) => APPS[id].targets?.[target])).filter((id) => {
  if (!rendererFlag) return true;
  const supported = APPS[id].renderers ?? [APPS[id].renderer ?? "webgpu"];
  return supported.includes(rendererFlag);
});

if (!ids.length) {
  console.error(`no apps match --target ${target}${rendererFlag ? ` --renderer ${rendererFlag}` : ""}`);
  process.exit(1);
}

// the real path: esbuild resolves three.webgpu.js's own "./three.tsl.js" through symlinks (a worktree's
// node_modules may be one), and two copies of the node system break shaders (ids collide)
const threeBuild = realpathSync(join(root, "node_modules", "three", "build"));
const threeJsm = realpathSync(join(root, "node_modules", "three", "examples", "jsm"));
const threePlugin = {
  name: "three-webgpu",
  setup(b) {
    // one copy of three: apps that import "three" get the WebGPU build
    b.onResolve({ filter: /^three$/ }, () => ({ path: join(threeBuild, "three.webgpu.js") }));
    b.onResolve({ filter: /^three\/webgpu$/ }, () => ({ path: join(threeBuild, "three.webgpu.js") }));
    b.onResolve({ filter: /^three\/tsl$/ }, () => ({ path: join(threeBuild, "three.tsl.js") }));
    b.onResolve({ filter: /^three\/addons\/.+$/ }, (a) => ({
      path: join(threeJsm, a.path.slice("three/addons/".length)),
    }));
  },
};

const threePathPlugin = {
  name: "three-path",
  setup(b) {
    // standard three.module.js for @threert/three path-traced apps (never pulls in three.webgpu.js)
    b.onResolve({ filter: /^three$/ }, () => ({ path: join(threeBuild, "three.module.js") }));
    b.onResolve({ filter: /^three\/webgpu$/ }, () => ({ path: "three-webgpu-shim", namespace: "three-path" }));
    b.onLoad({ filter: /^three-webgpu-shim$/, namespace: "three-path" }, () => ({
      contents: `export * from "three"; export const WebGPURenderer = undefined;`,
      resolveDir: root,
    }));
    b.onResolve({ filter: /^three\/addons\/.+$/ }, (a) => ({
      path: join(threeJsm, a.path.slice("three/addons/".length)),
    }));
    b.onResolve({ filter: /^three\/examples\/jsm\/.+$/ }, (a) => ({
      path: join(threeJsm, a.path.slice("three/examples/jsm/".length)),
    }));
  },
};

const threertPackagesPlugin = {
  name: "threert-packages",
  setup(b) {
    b.onResolve({ filter: /^@threert\/scene$/ }, () => ({
      path: join(vendor, "packages", "scene", "src", "index.ts"),
    }));
    b.onResolve({ filter: /^@threert\/gameplay$/ }, () => ({
      path: join(vendor, "packages", "gameplay", "src", "index.ts"),
    }));
    b.onResolve({ filter: /^@threert\/voxel$/ }, () => ({
      path: join(vendor, "packages", "voxel", "src", "index.ts"),
    }));
    b.onResolve({ filter: /^@threert\/three$/ }, () => ({
      path: join(vendor, "packages", "three", "src", "index.ts"),
    }));
  },
};

const kib = (p) => (statSync(p).size / 1024).toFixed(1) + " KiB";
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const t0 = performance.now();

let runtimeBuilt = false;
const runtime = join(root, "out", "runtime.js");
async function ensureWebGpuRuntime() {
  if (runtimeBuilt) return;
  mkdirSync(join(root, "out"), { recursive: true });
  await build({
    entryPoints: [join(vendor, "webgpu", "js", "index.ts")],
    bundle: true,
    format: "iife",
    platform: "neutral",
    target: "es2022",
    minify: true,
    legalComments: "none",
    outfile: runtime,
    logLevel: "warning",
  });
  runtimeBuilt = true;
}

let pathRuntimeBuilt = false;
const pathRuntime = join(root, "out", "runtime-path.js");
async function ensurePathRuntime() {
  if (pathRuntimeBuilt) return;
  mkdirSync(join(root, "out"), { recursive: true });
  await build({
    entryPoints: [join(vendor, "path", "js", "index.ts")],
    bundle: true,
    format: "iife",
    platform: "neutral",
    target: "es2022",
    minify: true,
    legalComments: "none",
    outfile: pathRuntime,
    logLevel: "warning",
  });
  pathRuntimeBuilt = true;
}

function writeInfoPlist(bundle, { name, title, bundleId, executable, isBackgroundUi, iconFile, extraPlist, disableLargeCache }) {
  const icon = iconFile ? `\n  <key>CFBundleIconFile</key><string>${esc(iconFile)}</string>` : "";
  const extra = Object.entries(extraPlist ?? {})
    .map(([k, v]) => `\n  <key>${esc(k)}</key><string>${esc(v)}</string>`)
    .join("");
  const envBlock = disableLargeCache
    ? `\n  <key>LSEnvironment</key><dict><key>MallocLargeCache</key><string>0</string></dict>`
    : "";
  writeFileSync(
    join(bundle, "Contents", "Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>${esc(name)}</string>
  <key>CFBundleDisplayName</key><string>${esc(title)}</string>
  <key>CFBundleIdentifier</key><string>${esc(bundleId)}</string>
  <key>CFBundleExecutable</key><string>${esc(executable)}</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>0.1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>LSUIElement</key><${isBackgroundUi ? "true" : "false"}/>
  <key>NSHighResolutionCapable</key><true/>${envBlock}${icon}${extra}
</dict></plist>
`
  );
}

const builtSummary = [];

for (const id of ids) {
  const app = APPS[id];
  const t = app.targets[target];
  const defaultRenderer = app.renderer ?? "webgpu";
  const renderer = rendererFlag ?? defaultRenderer;
  const isOverride = renderer !== defaultRenderer;
  const bundleName = isOverride ? `${app.name}-${renderer === "webgpu" ? "WebGPU" : "Path"}` : app.name;
  const here = join(root, "apps", id);
  const tdir = join(here, "targets", target);
  const winKind = t.window ?? app.window ?? "pet";
  // pets, savers, and overlays are agent/background UI (LSUIElement=true); standard app windows appear in the Dock
  const isBackgroundUi = winKind !== "window";
  const profile = flags.has("--release") ? "release" : "debug";

  const rendererDefine = { __THREERT_RENDERER__: JSON.stringify(renderer) };

  if (renderer === "path") {
    // ---------------- PATH TRACER BUILD (hosts/desktop-path) ----------------
    const isThree = app.engine === "three";
    const isThreeRT = app.engine === "threert";
    if (!isThree && !isThreeRT) {
      console.error(`${id} (engine: ${app.engine}) cannot be built with --renderer path`);
      process.exit(1);
    }

    const out = join(root, "out", `${id}-path`);
    rmSync(out, { recursive: true, force: true });
    mkdirSync(out, { recursive: true });
    const entry = join(here, "app", "main.ts");

    if (isThree) {
      await ensurePathRuntime();
      copyFileSync(pathRuntime, join(out, "runtime.js"));
      await build({
        entryPoints: [entry],
        bundle: true,
        format: "iife",
        platform: "browser",
        target: "es2022",
        mainFields: ["module", "main"],
        define: rendererDefine,
        minify: !flags.has("--debug"),
        legalComments: "none",
        plugins: [threePathPlugin, threertPackagesPlugin],
        outfile: join(out, "app.js"),
        logLevel: "warning",
      });
    } else {
      await build({
        stdin: {
          contents: [
            `import mod from ${JSON.stringify(entry)};`,
            `import { defineGame, installNodeHost } from "@threert/gameplay";`,
            `installNodeHost(typeof mod === "function" ? defineGame({ state: {}, setup: () => mod(), handlers: {} }) : mod);`,
          ].join("\n"),
          resolveDir: root,
          sourcefile: "threert-path-entry.ts",
        },
        bundle: true,
        format: "iife",
        platform: "neutral",
        target: "es2022",
        define: rendererDefine,
        minifySyntax: !flags.has("--debug"),
        legalComments: "none",
        plugins: [threertPackagesPlugin],
        outfile: join(out, "game.js"),
        logLevel: "warning",
      });
    }

    const assets = join(here, app.assets ?? "assets");
    const skip = app.skipAssets ?? [];
    const assetsDest = join(out, "assets");
    if (existsSync(assets)) {
      cpSync(assets, assetsDest, {
        recursive: true,
        filter: (src) => !skip.some((n) => src.endsWith("/" + n)),
      });
    }
    for (const n of skip) rmSync(join(assetsDest, n), { force: true, recursive: true });
    const presetsDir = join(vendor, "presets");
    if (existsSync(presetsDir)) {
      cpSync(presetsDir, join(out, "presets"), { recursive: true });
    }
    writeFileSync(
      join(out, "host.json"),
      JSON.stringify(
        {
          id,
          name: bundleName,
          title: app.title ?? app.name,
          width: t.pathWidth ?? t.width ?? 1280,
          height: t.pathHeight ?? t.height ?? 720,
          fps: t.fps ?? 60,
          bounces: t.bounces ?? 4,
          scale: t.scale ?? null,
          assets: "assets",
        },
        null,
        2
      ) + "\n"
    );
    if (isThree) {
      console.log(`[${id}:path] js: runtime.js ${kib(join(out, "runtime.js"))}, app.js ${kib(join(out, "app.js"))}`);
    } else {
      console.log(`[${id}:path] js: game.js ${kib(join(out, "game.js"))}`);
    }

    if (!flags.has("--app")) {
      builtSummary.push(`${id}:path`);
      continue;
    }

    const hostDir = join(root, "hosts", "desktop-path");
    const binName = isThree ? "threert-desktop-path-three" : "threert-desktop-path";
    execFileSync("cargo", ["build", "--bin", binName, ...(profile === "release" ? ["--release"] : [])], {
      cwd: hostDir,
      stdio: "inherit",
    });
    const bin = join(hostDir, "target", profile, binName);
    const bundle = join(root, "out", `${bundleName}.app`);
    rmSync(bundle, { recursive: true, force: true });
    const res = join(bundle, "Contents", "Resources");
    mkdirSync(join(bundle, "Contents", "MacOS"), { recursive: true });
    mkdirSync(res, { recursive: true });
    copyFileSync(bin, join(bundle, "Contents", "MacOS", id));
    for (const f of readdirSync(out)) cpSync(join(out, f), join(res, f), { recursive: true });
    if (t.icon) copyFileSync(join(tdir, t.icon), join(res, t.icon));
    writeInfoPlist(bundle, {
      name: bundleName,
      title: app.title ?? app.name,
      bundleId: isOverride ? `${t.bundleId}.path` : t.bundleId,
      executable: id,
      // path-traced desktop apps open a standard interactive window in the Dock
      isBackgroundUi: isThree ? false : isBackgroundUi,
      iconFile: t.icon,
      extraPlist: t.plist,
      disableLargeCache: false,
    });
    if (isThree) {
      // threert-jsc needs allow-jit for JavaScriptCore JIT tiers
      const ent = t.entitlements ? join(tdir, t.entitlements) : join(root, "hosts", "desktop", "App.entitlements");
      const sign = (p) => execFileSync("codesign", ["--force", "--sign", "-", "--entitlements", ent, p], { stdio: "inherit" });
      sign(bundle);
      sign(bin);
    } else {
      execFileSync("codesign", ["--force", "--sign", "-", bundle], { stdio: "inherit" });
    }
    const du = execFileSync("du", ["-sk", bundle]).toString().split("\t")[0];
    console.log(`[${id}:path] ${bundle} (${(Number(du) / 1024).toFixed(2)} MiB on disk, ${profile})`);
    builtSummary.push(`${id}:path`);
    continue;
  }

  // ---------------- WEBGPU BUILD (hosts/desktop) ----------------
  await ensureWebGpuRuntime();
  const out = join(root, "out", isOverride ? `${id}-webgpu` : id);
  mkdirSync(out, { recursive: true });
  copyFileSync(runtime, join(out, "runtime.js"));

  const isThreeRT = app.engine === "threert";
  if (isThreeRT) {
    const entry = join(here, "app", "main.ts");
    const adapter = join(root, "packages", "threert-webgpu-adapter", "index.ts");
    await build({
      stdin: {
        contents: [
          `import mod from ${JSON.stringify(entry)};`,
          `import { runThreeRTApp } from ${JSON.stringify(adapter)};`,
          `globalThis.__threert_boot = runThreeRTApp(mod).catch((e) => {`,
          `  console.error("app boot failed:", e?.stack ?? e);`,
          `  globalThis.__native?.sys?.exit?.(1);`,
          `});`,
        ].join("\n"),
        resolveDir: root,
        sourcefile: "threert-webgpu-entry.ts",
      },
      bundle: true,
      format: "iife",
      platform: "browser",
      target: "es2022",
      mainFields: ["module", "main"],
      define: rendererDefine,
      minify: !flags.has("--debug"),
      legalComments: "none",
      plugins: [threePlugin, threertPackagesPlugin],
      outfile: join(out, "app.js"),
      logLevel: "warning",
    });
  } else {
    await build({
      entryPoints: [join(here, "app", "main.ts")],
      bundle: true,
      format: "iife",
      platform: "browser",
      target: "es2022",
      mainFields: ["module", "main"],
      define: rendererDefine,
      minify: !flags.has("--debug"),
      legalComments: "none",
      plugins: [threePlugin, threertPackagesPlugin],
      outfile: join(out, "app.js"),
      logLevel: "warning",
    });
  }

  // shipped assets go into resources (under assets/ for @threert/scene apps, directly for three/lite apps)
  const assets = join(here, app.assets ?? "assets");
  const skip = app.skipAssets ?? [];
  const assetsDest = isThreeRT ? join(out, "assets") : out;
  if (existsSync(assets)) {
    cpSync(assets, assetsDest, {
      recursive: true,
      filter: (src) => !skip.some((n) => src.endsWith("/" + n)),
    });
  }
  for (const n of skip) rmSync(join(assetsDest, n), { force: true, recursive: true });

  const hasPerAppCrate = existsSync(join(tdir, "Cargo.toml"));
  if (!hasPerAppCrate || isThreeRT) {
    writeFileSync(
      join(out, "host.json"),
      JSON.stringify(
        {
          id,
          name: bundleName,
          title: app.title ?? app.name,
          dataName: app.title ?? app.name,
          width: t.width ?? 1280,
          height: t.height ?? 720,
          fps: t.fps ?? 60,
          window: winKind,
        },
        null,
        2
      ) + "\n"
    );
  }

  console.log(`[${id}:webgpu] js: runtime.js ${kib(join(out, "runtime.js"))}, app.js ${kib(join(out, "app.js"))}`);

  if (!flags.has("--app")) {
    builtSummary.push(`${id}:webgpu`);
    continue;
  }

  let bin;
  if (hasPerAppCrate) {
    execFileSync("cargo", ["build", "-p", id, ...(profile === "release" ? ["--release"] : [])], {
      cwd: root,
      stdio: "inherit",
    });
    bin = join(root, "target", profile, id);
  } else {
    execFileSync(
      "cargo",
      ["build", "-p", "threert-desktop", "--bin", "threert-desktop-webgpu", ...(profile === "release" ? ["--release"] : [])],
      { cwd: root, stdio: "inherit" }
    );
    bin = join(root, "target", profile, "threert-desktop-webgpu");
  }

  const bundle = join(root, "out", `${bundleName}.app`);
  rmSync(bundle, { recursive: true, force: true });
  const res = join(bundle, "Contents", "Resources");
  mkdirSync(join(bundle, "Contents", "MacOS"), { recursive: true });
  mkdirSync(res, { recursive: true });
  copyFileSync(bin, join(bundle, "Contents", "MacOS", id));
  for (const f of readdirSync(out)) cpSync(join(out, f), join(res, f), { recursive: true });
  if (t.icon) copyFileSync(join(tdir, t.icon), join(res, t.icon));
  writeInfoPlist(bundle, {
    name: bundleName,
    title: app.title ?? app.name,
    bundleId: isOverride ? `${t.bundleId}.webgpu` : t.bundleId,
    executable: id,
    isBackgroundUi,
    iconFile: t.icon,
    extraPlist: t.plist,
    disableLargeCache: true,
  });

  // ad-hoc signature: allow-jit (hosts/desktop/App.entitlements) is what lets JavaScriptCore JIT;
  // an app that needs more (e.g. the microphone) names its own file in its desktop target
  const ent = t.entitlements ? join(tdir, t.entitlements) : join(root, "hosts", "desktop", "App.entitlements");
  const sign = (p) => execFileSync("codesign", ["--force", "--sign", "-", "--entitlements", ent, p], { stdio: "inherit" });
  sign(bundle);
  sign(bin); // the bare binary too (headless tests run it directly)
  const du = execFileSync("du", ["-sk", bundle]).toString().split("\t")[0];
  console.log(`[${id}:webgpu] ${bundle} (${(Number(du) / 1024).toFixed(2)} MiB on disk, ${profile})`);
  builtSummary.push(`${id}:webgpu`);
}

console.log(`built ${builtSummary.join(", ")} (${target}) in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
