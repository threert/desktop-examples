# ThreeRT Helmet (three.js) — dual-renderer reference

The DamagedHelmet pet of [../helmet](../helmet/README.md), written as a vanilla three.js r187 app
that builds for **both** ThreeRT renderers from the same source via `__THREERT_RENDERER__`:

* **`--renderer webgpu` (default):** drawn by three.js r187's `WebGPURenderer` (`MeshStandardMaterial`,
  `PMREMGenerator` + `RoomEnvironment`, ACES tone mapping, `Sprite` close button). The behaviour
  (`pet.ts`), scene constants and picking are shared with the lite version, so the two draw the same
  frames from the same input.
* **`--renderer path`:** standalone hardware path-traced macOS `.app` (`out/HelmetThree-Path.app`)
  using `@threert/three` (`ThreeRTRenderer` + `PMREMGenerator`), official `GLTFLoader`, `RoomEnvironment`,
  and `OrbitControls` inside `hosts/desktop-path` (`threert-desktop-path-three`), rendering the exact
  same `DamagedHelmet.glb`, stand, camera, and lighting with real-time global illumination, reflections,
  and soft shadows.

It has three jobs:

* **The pixel reference for lite.** `../helmet/tests/parity.js` shoots eight frozen poses in
  both; `../../tools/compare-shots.py` compares them (currently byte-identical).
* **"Your three.js app as it is"** in the benchmark: the same host, the same scene, three's
  renderer.
* **Dual-renderer vanilla Three.js showcase:** the same Three.js app source targeting lightweight
  WebGPU raster (`--renderer webgpu`) or native hardware path tracing (`--renderer path`).

```sh
# lightweight native WebGPU desk pet (default) -> out/HelmetThree.app
node build.mjs helmet-three --renderer webgpu --app --release

# standalone hardware path-traced studio app -> out/HelmetThree-Path.app
node build.mjs helmet-three --renderer path --app --release

# headless converged path-traced snapshot
out/HelmetThree-Path.app/Contents/MacOS/helmet-three --headless 960x720 --shot out/helmet-path.png --frames 32

# bake the environment lite uses (three's own PMREM, read back from the GPU)
target/release/helmet-three --headless 64x64@1 --resources out/helmet-three --test apps/helmet-three/tools/bake-env.js
```
