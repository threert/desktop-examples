# ThreeRT desktop examples

Desktop pets for macOS on ThreeRT's native runtime: a three.js `WebGPURenderer` page written in
TypeScript, running on the system JavaScriptCore and wgpu/Metal in one small native process —
no Chromium, no Node. Each example also ships an Electron baseline that runs the identical
`app.js`, and [`bench/`](bench/README.md) measures the two side by side.

| [Hotline](examples/hotline/README.md) | [Helmet](examples/helmet/README.md) |
|---|---|
| ![Hotline: a pink payphone with a tiny office inside](docs/hotline.jpg) | ![Helmet: the DamagedHelmet over a display stand](docs/helmet.jpg) |
| A coding agent (Claude Code, Codex, Cursor Agent, or your own plugin) lives in a pink payphone: lift the receiver to talk, the dial is speed dial, the filing cabinet holds its workspace, memory and sessions. | The classic glTF DamagedHelmet as a PBR desk toy: base colour, metal/roughness, normal, occlusion and emissive maps under image-based light. Turn it, spin it, it watches your cursor. Drawn by [lite](packages/lite/README.md), a small renderer that matches three.js pixel for pixel ([helmet-three](examples/helmet-three/README.md) is the same pet on three.js, the reference); `--scene astc` trades that for ASTC textures: 75 MB at rest, first frame in 60 ms. |

## Native vs Electron

The same `app.js` on both hosts (Apple M3 Max; details, method and caveats in [bench/README.md](bench/README.md)):

| | Helmet native | Helmet in Electron | Hotline native | Hotline in Electron |
|---|---|---|---|---|
| on disk | **7.8 MiB** | 293 MiB | **6.0 MiB** | 291 MiB |
| processes | **1** | 4 | **1** | 4 |
| CPU while animating | **9.6 %** (spin, 60 fps) | 11.8 % | **9.4 %** (agent working) | 13.8 % |
| CPU at rest | 0.61 % | **0.14 %** | **1.08 %** | 1.44 % |
| memory while animating | **771 MB** | 821 MB | **829 MB** | 883 MB |
| memory at rest | 486 MB | **398 MB** | **438 MB** | 451 MB |
| first frame | 0.72 s | 0.83 s | 2.34 s | 3.19 s |

![Helmet: native vs Electron](docs/bench-helmet.png)

CPU is percent of one core over all of an app's processes; memory is their summed physical
footprint (mostly the GPU driver's on both hosts). The resting helmet's higher native CPU and
memory are explained, with what to fix next, in [bench/README.md](bench/README.md#results).


## Build and run

Needs macOS 13+ on Apple silicon, Rust 1.85+ (edition 2024), Node 20+, and the Xcode command-line
tools (`swiftc` builds Hotline's voice helper).

```sh
git clone --recursive <this repository>      # or, in a clone: git submodule update --init
cd threert-desktop-examples
npm install
node build.mjs --app --release               # → out/Hotline.app, out/Helmet.app, out/HelmetThree.app
open out/Helmet.app
```

`node build.mjs helmet --app --release` builds one example. The Electron baselines and the
benchmark need Electron: `cd electron && npm install`.

## How it is put together

| Path | What |
|---|---|
| `vendor/ThreeRT` | submodule: [meshy-dev/ThreeRT](https://github.com/meshy-dev/ThreeRT) pinned at `7b48d4c` — `threert-jsc` (the system JavaScriptCore), `threert-rt` (event loop, timers), `threert-canvas2d`, `threert-webgpu` (`navigator.gpu` over wgpu), and the web-platform runtime in JS |
| `host/` | crate `threert-desktop`: the pet host every example shares. A transparent, borderless, always-on-top window on every Space; per-pixel click-through (the page answers `__desktop_hit(x, y)`; transparent pixels pass clicks to the desktop); a demand-driven frame governor (no frame unless the page asks, none while occluded); input → page; a headless mode for tests and shots. Feature `agent`: coding-agent plugins in their own JavaScriptCore realms, the voice helper, workspace file access |
| `examples/<name>/` | `src/main.rs` (names the app: `threert_desktop::run(Spec { … })`), `app/` (the TypeScript page), `assets/`, `tests/`, `electron/` (the baseline). `helmet` and `helmet-three` are the same pet on lite and on three.js |
| `packages/lite/` | lite, a small WebGPU renderer for desktop pets: three's `MeshStandardMaterial` look, pixel for pixel, with render bundles and nothing per frame that did not change |
| `build.mjs` | bundles the runtime and each app with esbuild into `out/<id>/`, builds the binary, assembles and ad-hoc signs `out/<Name>.app` (with `allow-jit`, or JavaScriptCore runs interpreter-only) |
| `bench/` | the comparison harness and its results |
| `tools/compare-shots.py` | pixel comparison of two sets of shots (lite vs three.js) |
| `electron/` | Electron 44.10.2, only for the baselines |

### Writing a pet

The page is an ordinary three.js app with a small contract:

* render into `__threertGpuCanvas` with `WebGPURenderer` (alpha: the clear colour is transparent);
* request frames (`requestAnimationFrame`) only while something moves, and stop three's internal
  loop after each render (`renderer._animation.stop()`), so a resting pet costs nothing;
* define `__desktop_hit(x, y)` (does this window pixel belong to the pet?),
  `__desktop_input(kind, a, b, c, text)` (`move`, `near`, `down`, `up`, `wheel`, `key`, `leave`,
  `pinch`, `smartzoom`, `focus`, `visibility`, …) and optionally `__desktop_quit()`;
* use `__native.desktop` for the rest: `info`, `readConfig`/`writeConfig`, `readBinary` (files
  shipped in the app's resources), `setHitTest`, `dragWindow`, `setFps`, `setCursor`, `quit`.

[`examples/helmet-three/app/main.ts`](examples/helmet-three/app/main.ts) is a complete one on three.js,
[`examples/helmet/app/main.ts`](examples/helmet/app/main.ts) the same on lite.

## Licenses

Code: MIT ([LICENSE](LICENSE)). Assets keep their own terms: the DamagedHelmet model is CC BY 4.0
(ctxwing) based on a **CC BY-NC 4.0** original (theblueturtle_) — non-commercial; see
[its note](examples/helmet/assets/DamagedHelmet.LICENSE.md). The payphone mesh and texture were
generated with Meshy for this project (`examples/hotline/tools/`).
