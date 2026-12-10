# ThreeRT examples

Apps built on [ThreeRT](https://github.com/meshy-dev/ThreeRT). Each one is a page written in TypeScript (three.js, or ThreeRT's
own renderers) that runs in a small native host per platform: on the system JavaScriptCore and
wgpu/Metal in one process, with no Chromium and no Node. Today the apps are macOS desktop apps,
the everyday things of a desktop made in 3D: pets that live on it, and screensavers, one made of the
apps on your Mac and one of a soap film. The repository is laid out for every platform ThreeRT runs on, desktops, phones,
consoles and handhelds, and for both of its kinds of rendering: raster on WebGPU, and path tracing.

| App | Kind | Renderer | Targets | |
|---|---|---|---|---|
| [Helmet](apps/helmet/README.md) | desk pet | webgpu · lite | desktop (macOS) · Electron baseline | the DamagedHelmet as a PBR desk toy |
| [Helmet (three.js)](apps/helmet-three/README.md) | desk pet / studio | webgpu, path · three.js | desktop (macOS) · Electron baseline | the same pet on three.js (`--renderer webgpu` pixel reference and `--renderer path` hardware path-traced studio app via `@threert/three`) |
| [Smart Room RT](apps/smart-room/README.md) | app | path, webgpu · threert | desktop (macOS) | interactive 3D smart living room built with `@threert/scene` + `@threert/gameplay` on both `path` and `webgpu` |
| [Ferris](apps/ferris/README.md) | desk pet | webgpu · three.js | desktop (macOS) | the Rust crab on a gear stand, skinned and animated (RayMarch's [ferris3d](https://github.com/RayMarch/ferris3d), CC0) |
| [Icon Remix](apps/iconremix/README.md) | screensaver | webgpu · three.js | desktop (macOS) | an interactive screensaver made of the apps on your Mac |
| [Pocketling](apps/pocketling/README.md) | desk pet | webgpu · three.js | desktop (macOS) | Kevin Ngo's keychain toy with a little monster on its screen ([upstream](https://github.com/kevintngo/pocketling), MIT) |
| [Lamella](apps/lamella/README.md) | screensaver | webgpu · three.js | desktop (macOS) | a soap film across your screen: thin-film interference on a live fluid, 120 Hz |
| [Arrive](apps/arrive/README.md) | overlay | webgpu · three.js | desktop (macOS) | ThreeRT arriving: a ray bounces off the screen's edges three times, the logo's light path, and becomes the mark (the launch film's opening) |

### Desk pets

| [Helmet](apps/helmet/README.md) | [Pocketling](apps/pocketling/README.md) | [Ferris](apps/ferris/README.md) |
|---|---|---|
| ![Helmet: the DamagedHelmet over a display stand](docs/helmet.jpg) | ![Pocketling: a teal keychain toy, its little red monster blushing on the screen](docs/pocketling.jpg) | ![Ferris: the orange crab waving a claw, on a dark gear stand](docs/ferris.jpg) |
| The classic glTF DamagedHelmet as a PBR desk toy: base colour, metal/roughness, normal, occlusion and emissive maps under image-based light. Turn it, spin it, it watches your cursor. Drawn by [lite](packages/lite/README.md), a small renderer that matches three.js pixel for pixel ([helmet-three](apps/helmet-three/README.md) is the same pet on three.js, the reference); `--scene astc` trades that for ASTC textures: 75 MB at rest, first frame in 60 ms. | Kevin Ngo's [Pocketling](https://github.com/kevintngo/pocketling), ported: a glossy keychain toy with a cel-shaded little monster on its LCD. Feed it, throw it a ball, put it to bed, rub the screen; it gets hungry and tired in real time and remembers. Drag it around the desktop and its ball chain swings. | Rust's mascot as a skinned 3D crab on a gear stand: RayMarch's CC0 [ferris3d](https://github.com/RayMarch/ferris3d), with six clips baked from its own IK rig onto 19 bones by a Blender script and played by three.js's `AnimationMixer`, a gaze layered on top. He turns to follow your pointer, waves, snaps his claws and hops for joy when you click him, scuttles on a double-click, spins when you flick him (and scuttles back round to face you), and dozes off when left alone. Drag his stand to move him. |

### Screensavers

[**Lamella**](apps/lamella/README.md): a soap film stretched across your screen. Its colours are
its thickness (thin-film interference, worked out per wavelength under a warm halogen key, so the
first colours are cream, amber and ember on black film), and it is a live fluid. It drains under
gravity, thin film rises from the bottom edge in plumes, your pointer stirs it, and a click bursts
it back to your desktop. One full-screen shader and a GPU fluid simulation in three.js TSL, lit by
your own desktop picture: a frame at the full resolution of a MacBook Pro's 120 Hz display costs
3.2 ms. It is the
first app on the desktop host's saver window: the whole screen at the screen-saver level, shown
after the Mac has been idle (`--idle <s>`), transparent so it can grow out of the desktop.

![Lamella: the film forming over the desktop; gold and teal plumes on black film; the pointer stirring it; the film bursting](docs/lamella.jpg)

[**Icon Remix**](apps/iconremix/README.md): an interactive screensaver made of the apps on
your Mac. Every app's icon rises out of your desktop and drifts in zero gravity. Moving the mouse
parts the icons instead of ending it. **B** pours every icon into one heap at the bottom of the
screen and blows it up: they fly, bounce off the screen's edges and rain down, all under Rapier
physics at 120 Hz; click anywhere to set off another blast there. **K** stacks your Dock as a
fairground can stack to knock down with chrome balls. **H** starts a platformer whose ground is your apps, a stretch per App
Store category, where you play the macOS pointer and finish by jumping into the Trash. It is built
on [`ThreeRT.os`](https://github.com/meshy-dev/ThreeRT/blob/main/docs/OS-ASSETS.md), the runtime's
API for the host OS's own assets: the app list and icons, the Dock, the desktop picture, the
accent colour, the window layout and the system sounds.

![Icon Remix: the apps rise in a grid; the Dock as a can stack; the pointer jumping into the Trash](docs/iconremix.jpg)

## Native vs Electron

The same `app.js` on both hosts (Apple M3 Max, medians of interleaved runs; method, every number
and the caveats in [bench/README.md](bench/README.md)):

| | Helmet (lite) native | in Electron | Helmet (three.js) native | in Electron |
|---|---|---|---|---|
| on disk | **16.8 MiB** | 302 MiB | **7.8 MiB** | 293 MiB |
| processes | **1** | 4 | **1** | 4 |
| CPU at rest | **0.00 %** | 0.10 % | **0.00 %** | 0.13 % |
| CPU while animating | **13.3 %** | 21.7 % | **16.8 %** | 25.7 % |
| memory at rest | **179 MB** | 393 MB | **246 MB** | 403 MB |
| memory while animating | **593 MB** | 806 MB | **663 MB** | 824 MB |
| first frame | **0.29 s** | 0.37 s | **0.39 s** | 0.41 s |

Animating = the helmet spinning at 60 fps. With ASTC textures
(`--scene astc`) the lite helmet rests at **75 MB** (Electron 177 MB) and shows its first frame
after **0.13 s** (Electron 0.33 s). The lite helmet draws the same pixels as the three.js one.

![Helmet (lite): native vs Electron](docs/bench-helmet.png)

## How the repository is laid out

It grows along three independent axes: **apps**, the **platforms** they run on (each served by a
host), and the **renderer** they draw with. An app is written once; a platform is added once, as a
host; an app opts into a platform with a small target folder.

```
apps/<id>/                 one app, every platform it runs on
  app.json                 its manifest: kind, renderer, targets (below)
  app/                     the page: TypeScript, the same for every target
  assets/ tests/ tools/    what it ships, its headless tests (and tests/rec/ demo-video scripts), its tools
  targets/<target>/        only what one platform needs beyond its host:
    desktop/               the desktop binary (Cargo.toml, src/main.rs: usually one call into
                           hosts/desktop), entitlements and native helpers when the app needs them
    electron/              a baseline: the same app.js in Electron, for measurements
hosts/<family>/            the native shells that run any app's page on a platform family
  desktop/                 crate threert-desktop (wgpu 25 + threert-jsc + threert-webgpu): macOS `pet`, `saver`, `overlay`, and `window` modes, plus generic `threert-desktop-webgpu` binary
  desktop-path/            isolated Cargo workspace (wgpu 30 + threert-render + threert-path): standalone `--renderer path` desktop hosts (`threert-desktop-path` for `@threert/scene`, `threert-desktop-path-three` for vanilla `three.js` + `@threert/three`)
packages/                  shared JavaScript: `lite` (small WebGPU renderer) and `threert-webgpu-adapter` (`@threert/scene` + `@threert/gameplay` on three.js `WebGPURenderer`)
baselines/electron/        the Electron runtime, only for the baselines
bench/  tools/  docs/      measurements, build and recording tools, images
vendor/ThreeRT/            the engine and runtime (submodule)
build.mjs                  unified dual-renderer builder (`--renderer path|webgpu`) from app manifests
```

### Platforms

A target is a host family. The desktop one exists; the others are where their hosts and app targets
will go, with the renderers ThreeRT has for them:

| Target | Host | Platforms | Renderers | Form factors |
|---|---|---|---|---|
| `desktop` | `hosts/desktop` (`webgpu`), `hosts/desktop-path` (`path`) | macOS now; Windows, Linux, SteamOS | `webgpu`, `path` | desktop; handheld (Steam Deck) |
| `ios` | `hosts/ios` | iPhone, iPad | `path` (hardware ray tracing), `webgpu` | phone, tablet |
| `android` | `hosts/android` | phones, tablets, Android handhelds | `webgpu`, `path` where the GPU traces rays | phone, tablet, handheld |
| `console` | `hosts/console` | PS3, PS Vita, 3DS | `rsx`, `gxm`, `pica` | tv, handheld |

A handheld is a form factor, not a target: the Steam Deck runs the desktop host on SteamOS, an
Android handheld runs the Android host, the Vita and the 3DS run the console host. An app says which
form factors it suits; a host adapts input (gamepad, touch) and screen to them.

### The manifest

```json
{
  "id": "iconremix",
  "name": "IconRemix",
  "title": "ThreeRT Icon Remix",
  "kind": "screensaver",
  "renderer": "webgpu",
  "engine": "three",
  "targets": { "desktop": { "platforms": ["macos"], "window": "saver", "bundleId": "dev.threert.iconremix" } },
  "formFactors": ["desktop"]
}
```

| Field | |
|---|---|
| `kind` | `pet`, `screensaver`, `overlay`, `app` (an offline path-traced renderer, say), `game`, `tool` |
| `renderer`, `renderers` | default ThreeRT renderer (`webgpu` or `path`) and optional list of supported renderers for `--renderer` selection |
| `engine` | what the page draws with: `three`, `lite`, or `threert` (`@threert/scene` + `@threert/gameplay`, runnable on both `path` and `webgpu`) |
| `targets.<target>` | per platform: `platforms`, the host's window kind (`pet`, `saver`, `overlay`, `window`, `fullscreen`), `bundleId`, and when needed `entitlements`, `plist` keys, native `helpers` (paths inside `targets/<target>/`) |
| `formFactors` | `desktop`, `phone`, `tablet`, `handheld`, `tv` |
| `assets`, `skipAssets` | another folder's assets, and what to leave out of them (helmet-three uses the helmet's) |

### Adding an app

1. `apps/<id>/app.json` and `apps/<id>/app/main.ts` (the page).
2. For the desktop: `apps/<id>/targets/desktop/` with a `Cargo.toml` (package `<id>`) and a
   `src/main.rs` that calls `threert_desktop::run(Spec { … })`; the workspace picks it up.
3. `node build.mjs <id> --app --release`; headless tests in `apps/<id>/tests/`.

Adding a platform is the other direction: its host in `hosts/<family>/`, its step in `build.mjs`
(`--target <family>`), and a `targets/<family>/` folder in each app that runs there.

## Build and run

Needs macOS 13+ on Apple silicon, Rust 1.85+ (edition 2024), Node 20+, and the Xcode command-line
tools.

```sh
git clone --recursive https://github.com/threert/examples   # or, in a clone: git submodule update --init
cd examples
npm install
node build.mjs --app --release                                 # builds each app with its default renderer
node build.mjs helmet-three --renderer path --app --release    # vanilla Three.js hardware path-traced macOS .app (out/HelmetThree-Path.app)
node build.mjs helmet-three --renderer webgpu --app --release  # lightweight native Three.js WebGPU macOS .app (out/HelmetThree.app)
node build.mjs <id> --renderer path --app --release            # standalone hardware ray-traced macOS .app (hosts/desktop-path)
node build.mjs <id> --renderer webgpu --app --release          # standalone three.js WebGPU macOS .app (hosts/desktop)
open out/Helmet.app
```

`node build.mjs helmet --app --release` builds one app. The Electron baselines and the
benchmark need Electron: `cd baselines/electron && npm install`. `node tools/record.mjs iconremix` renders
Icon Remix's demo videos offline (needs ffmpeg).

## The pieces

| Path | What |
|---|---|
| `vendor/ThreeRT` | submodule: [meshy-dev/ThreeRT](https://github.com/meshy-dev/ThreeRT) pinned at `36f7ea3` — `threert-jsc` (the system JavaScriptCore), `threert-rt` (event loop, timers), `threert-canvas2d`, `threert-webgpu` (`navigator.gpu` over wgpu), `threert-path` + `@threert/three` (native hardware path-tracing renderer for vanilla Three.js), `threert-os` (`ThreeRT.os`: the OS's own assets), and the web-platform runtime in JS |
| `hosts/desktop/` | crate `threert-desktop` (`wgpu 25`, zero path-tracer crates): the desktop WebGPU host supporting `pet` (transparent, click-through, always on top), `saver`, `overlay`, and standard `window` (`ActivationPolicy::Regular`, opaque titled resizable) modes, plus the generic `threert-desktop-webgpu` binary that reads `host.json` so apps need no per-app Rust crate. `App.entitlements`: `allow-jit`, without which JavaScriptCore runs interpreter-only |
| `hosts/desktop-path/` | isolated Cargo workspace (`wgpu 30` + `threert-render` + `threert-path`, excluded from root `Cargo.toml`): standalone native desktop hosts for `--renderer path` hardware ray-traced apps (`threert-desktop-path` for `engine: "threert"` and `threert-desktop-path-three` for vanilla `engine: "three"` via `@threert/three` + JSC), with `--headless WxH --shot out.png` support |
| `packages/lite/` | lite, a small WebGPU renderer for desktop pets: three's `MeshStandardMaterial` look, pixel for pixel, with render bundles and nothing per frame that did not change |
| `packages/threert-webgpu-adapter/` | runs `@threert/scene` + `@threert/gameplay` apps directly on three.js `WebGPURenderer` inside `hosts/desktop` (GLB loading, PBR textures, RectAreaLight LTC, HDR equirectangular sky, orbit/click/key input) |
| `build.mjs` | unified dual-renderer builder (`--renderer path|webgpu`): bundles runtime/app with esbuild, builds the matching native host (`hosts/desktop` or `hosts/desktop-path`), and assembles and ad-hoc signs `out/<Name>.app` |
| `bench/` | the native-vs-Electron harness and its results |
| `tools/compare-shots.py` | pixel comparison of two sets of shots (lite vs three.js) |
| `tools/record.mjs` | demo videos from an app's director scripts (`apps/<id>/tests/rec/`), rendered offline with the system's sounds mixed back in |
| `tools/takes/` | live takes: an app's choreography (`apps/<id>/tests/takes/`) run in its real window on the real desktop for a screen recording, with no synthetic OS input: `hand.js` plays the page through its own input hooks and draws the pointer over its frames; `run.mjs <take> --rehearse` renders a silent headless preview, `--live` runs it (only while you are away) |
| `baselines/electron/` | Electron 44.10.2, only for the baselines |

### Writing a desktop pet

The page is an ordinary three.js app with a small contract:

* render into `__threertGpuCanvas` with `WebGPURenderer` (alpha: the clear colour is transparent);
* request frames (`requestAnimationFrame`) only while something moves, and stop three's internal
  loop after each render (`renderer._animation.stop()`), so a resting pet costs nothing;
* define `__desktop_hit(x, y)` (does this window pixel belong to the pet?),
  `__desktop_input(kind, a, b, c, text)` (`move`, `near`, `down`, `up`, `wheel`, `key`, `leave`,
  `pinch`, `smartzoom`, `focus`, `visibility`, …) and optionally `__desktop_quit()`;
* use `__native.desktop` for the rest: `info`, `readConfig`/`writeConfig`, `readBinary` (files
  shipped in the app's resources), `setHitTest`, `dragWindow` (and `mouseButtons`, to see the
  drop: the drag swallows the button-up), `windowFrame`, `setFrame`, `cursor`, `screen` (the main
  screen and the part windows may use), `setFps`, `setCursor`, `quit`.

[`apps/helmet-three/app/main.ts`](apps/helmet-three/app/main.ts) is a complete one on three.js,
[`apps/helmet/app/main.ts`](apps/helmet/app/main.ts) the same on lite.

## Licenses

Code: MIT ([LICENSE](LICENSE)). Assets keep their own terms: the DamagedHelmet model is CC BY 4.0
(ctxwing) based on a **CC BY-NC 4.0** original (theblueturtle_) — non-commercial; see
[its note](apps/helmet/assets/DamagedHelmet.LICENSE.md). Icon Remix bundles
[Rapier](https://rapier.rs) (Apache-2.0) for its physics; it ships no icons or sounds of its own:
it reads them from the Mac it runs on, and the app icons in its screenshots belong to their owners.
Pocketling is a port of [Pocketling](https://github.com/kevintngo/pocketling) by Kevin Ngo
([@kevin_t_ngo](https://x.com/kevin_t_ngo)), MIT ([its licence](apps/pocketling/LICENSE)), model included.
Ferris the Rustacean is by Karen Rustad Tölva, who waived all rights to it
([CC0 1.0](https://rustacean.net)); his 3D model is [ferris3d](https://github.com/RayMarch/ferris3d)
by RayMarch, also CC0 1.0 ([its licence](apps/ferris/assets/ferris3d.LICENSE)), animated for the app
by `apps/ferris/tools/export_ferris3d.py`.
