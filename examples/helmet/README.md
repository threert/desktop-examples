# ThreeRT Helmet — the DamagedHelmet as a desktop pet

The classic glTF sample model, floating over a small display stand on your desktop, rendered with
full PBR: base colour, metal/roughness, normal, ambient-occlusion and emissive maps (2048² each)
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
node build.mjs helmet --app --release   # → out/Helmet.app (≈ 8 MiB, of which 3.6 MiB is the model)
open out/Helmet.app
```

Measured against the same `app.js` in Electron: [../../bench/README.md](../../bench/README.md).

## How it works

* **Host.** `src/main.rs` names the app for the shared `threert-desktop` host (`../../host`)
  without its `agent` feature: a 360×360 transparent, always-on-top window, a 60 fps cap, the
  generic `__native.desktop` bridge (config, `readBinary`, hit test, drag, cursor, quit).
* **Loading** (`app/glb.ts`). A 140-line binary glTF reader: node hierarchy, triangle meshes,
  metal/roughness materials, embedded JPEG/PNG textures decoded with `createImageBitmap`. three's
  `GLTFLoader` turns embedded images into `blob:` URLs, which the ThreeRT runtime does not have
  (yet); this path runs unchanged in the runtime and in Chromium. The decoded bitmaps are closed
  once the textures are on the GPU.
* **Light.** `PMREMGenerator.fromScene(RoomEnvironment)` for reflections and diffuse light, plus
  one soft directional key so the dents and scratches read.
* **Picking** (`app/hitmask.ts`). Which window pixels the helmet covers: its 15k triangles
  rasterized into a 3-px grid, rebuilt lazily after the pose changes (about a millisecond), then
  each hit query is a lookup. A ray against the mesh would sweep every triangle per mouse move.
  The stand is a ray against its cylinder, the close button a circle.
* **Frames.** `requestAnimationFrame` only while something moves (a drag, inertia, the spin, the
  look easing, the visor flash, a short hover bob), and three r187's internal animation loop is
  stopped after each render (it would otherwise wake the page every vsync).
* **Bench mode.** `--bench idle` (rest) and `--bench spin` (non-stop showcase spin) ignore input,
  for `bench/measure.mjs`.

## Tests

```sh
B=target/release/helmet   # from the repository root, after build.mjs --app
$B --headless 360x360@2 --resources out/helmet --data-dir /tmp/hm --test examples/helmet/tests/shots.js
```

The test checks picking against the pixels, a swipe turning it, the close button, the visor flash,
double-click spin and that a resting helmet draws no frames; shots go to `/tmp/helmet-shots/`.

## Layout

| Path | What |
|---|---|
| `src/main.rs` | the binary: names the app for the shared host |
| `app/main.ts` | the pet: scene, stand, camera, input, frame governor, test hooks |
| `app/glb.ts` | the binary glTF reader |
| `app/hitmask.ts` | pixel coverage for click-through |
| `app/desktop.ts` | the host bridge's types (`__native.desktop`, or the Electron preload's shim) |
| `assets/` | `DamagedHelmet.glb` (unmodified) and its license note |
| `electron/` | the same app.js in Electron, for the comparison only |

## Model

`assets/DamagedHelmet.glb` is the Khronos glTF sample model, unmodified. It is not under this
repository's MIT license: © 2018 ctxwing, CC BY 4.0 (rebuild and glTF conversion), based on
© 2016 theblueturtle_, **CC BY-NC 4.0** (non-commercial). See
[assets/DamagedHelmet.LICENSE.md](assets/DamagedHelmet.LICENSE.md).
