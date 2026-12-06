# ThreeRT Helmet — the DamagedHelmet as a desktop pet

The classic glTF sample model, floating over a small display stand on your desktop, drawn by
[lite](../../packages/lite/README.md) with full PBR: base colour, metal/roughness, normal, ambient-occlusion and emissive maps (2048² each)
under image-based light from a prefiltered studio environment, ACES tone mapping, 4× MSAA.

| Do this | And this happens |
|---|---|
| Hover anywhere over it | It turns a little to look at the cursor; a close button fades in |
| Drag the **helmet** | Turn it; let go mid-swipe and it keeps turning, then slows down |
| Click the helmet | The visor and the stand's ring flash |
| Double-click / Space / smart-zoom tap | Showcase spin, on or off |
| Scroll / two-finger swipe | Turn and tilt |
| Drag the **stand** | Move the pet |
| ⌘Q, ⌘W or the close button | Quit (the pose is kept for next time) |

Transparent pixels click through to the desktop; only the helmet, the stand and the close button
take the mouse. Frames are drawn only while something moves: at rest it costs no frames at all.

```sh
# from the repository root (submodule checked out, `npm install` done)
node build.mjs helmet --app --release   # → out/Helmet.app (≈ 17 MiB: model 3.6, environment 3.0, ASTC textures 6.7)
open out/Helmet.app
```

Measured against the same `app.js` in Electron: [../../bench/README.md](../../bench/README.md).

## How it works

* **Renderer: [lite](../../packages/lite/README.md)**, a small WebGPU renderer that draws like
  three.js's `WebGPURenderer` does for `MeshStandardMaterial`, pixel for pixel (checked against
  [../helmet-three](../helmet-three/README.md), the same pet on three.js), at a fraction of the
  per-frame work: the draw list replays from a render bundle, only the helmet's 240-byte uniform
  block is written per frame, and the app is 132 KB of JS instead of 822 KB.
* **Behaviour** (`app/pet.ts`, shared with the three.js version): input, the look at the cursor,
  inertia, the spin, the frame governor (frames only while something moves) and the test hooks.
  `app/scene.ts` holds the scene's constants, `app/hitmask.ts` the pixel coverage for
  click-through (the helmet's 15k triangles rasterized into a 3-px grid after the pose changes).
* **Host.** `targets/desktop/src/main.rs` names the app for the shared `threert-desktop` host (`../../hosts/desktop`)
  without its `agent` feature: a 360×360 transparent, always-on-top window, a 60 fps cap.
* **Light.** The environment is three's own PMREM of `RoomEnvironment`, baked to
  `assets/studio.pmrem` by `../helmet-three/tools/bake-env.js`, plus one soft key light.
* **Textures.** As shipped: the glTF's 2048² JPEGs with three's mip chain — pixel-identical to
  the reference, 178 MB at rest. `--scene astc`: the same mip chain from 1024² down, ASTC 4×4
  compressed (`assets/astc-4x4-1024`): 75 MB at rest, the first frame in ~60 ms instead of ~225,
  97–98 % of the pixels within 2 levels of the reference. `--scene tex1024`: decoded at 1024²
  (99 MB). Details: [lite's README](../../packages/lite/README.md#textures-and-memory).
* **Bench mode.** `--bench idle` (rest) and `--bench spin` (non-stop showcase spin) ignore input
  and never take the mouse, for `bench/measure.mjs`.

## Tests

```sh
B=target/release/helmet   # from the repository root, after build.mjs --app
$B --headless 360x360@2 --resources out/helmet --data-dir /tmp/hm --test apps/helmet/tests/shots.js
# pixel parity with the three.js version
target/release/helmet-three --headless 360x360@2 --resources out/helmet-three --data-dir /tmp/h3 --test apps/helmet/tests/parity.js
$B --headless 360x360@2 --resources out/helmet --data-dir /tmp/hm --test apps/helmet/tests/parity.js
python3 tools/compare-shots.py /tmp/helmet-parity/helmet-three-js /tmp/helmet-parity/helmet
```

To remake the ASTC textures (Arm's astcenc, built from https://github.com/ARM-software/astc-encoder):

```sh
target/release/helmet --headless 64x64@1 --resources out/helmet --test apps/helmet/tools/export-mips.js
python3 tools/astc-pack.py apps/helmet/assets/DamagedHelmet.glb /tmp/helmet-mips apps/helmet/assets/astc-4x4-1024 4x4 --drop 1 --astcenc <path to astcenc-neon>
```

`shots.js` checks picking against the pixels, a swipe turning it, the close button, the visor
flash, double-click spin and that a resting helmet draws no frames (shots in `/tmp/helmet-shots/`).

## Layout

| Path | What |
|---|---|
| `targets/desktop/src/main.rs` | the binary: names the app for the shared host |
| `app/main.ts` | the view: lite renderer, scene, camera, picking |
| `app/pet.ts` | behaviour, shared with `../helmet-three` |
| `app/scene.ts`, `app/hitmask.ts`, `app/desktop.ts` | scene constants, pixel coverage, the host bridge's types |
| `assets/` | `DamagedHelmet.glb` (unmodified) and its license note, `studio.pmrem` (the baked environment), `astc-4x4-1024/` (the compressed textures) |
| `tools/export-mips.js` | dumps the GPU-built mip chains for `tools/astc-pack.py` |
| `tests/` | `shots.js` (behaviour), `parity.js` (shots for the pixel comparison) |
| `targets/electron/` | the same app.js in Electron, for the comparison only |

## Model

`assets/DamagedHelmet.glb` is the Khronos glTF sample model, unmodified. It is not under this
repository's MIT license: © 2018 ctxwing, CC BY 4.0 (rebuild and glTF conversion), based on
© 2016 theblueturtle_, **CC BY-NC 4.0** (non-commercial). See
[assets/DamagedHelmet.LICENSE.md](assets/DamagedHelmet.LICENSE.md).
