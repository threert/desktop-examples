# ThreeRT Helmet (three.js) — the reference

The DamagedHelmet pet of [../helmet](../helmet/README.md), drawn by three.js r187's
`WebGPURenderer` the way a three.js app would be written: `MeshStandardMaterial` from a glTF,
`PMREMGenerator` + `RoomEnvironment`, ACES tone mapping, a `Sprite` for the close button. The
behaviour (`pet.ts`), scene constants and picking are shared with the lite version, so the two
draw the same frames from the same input.

It has two jobs:

* **The pixel reference for lite.** `../helmet/tests/parity.js` shoots eight frozen poses in
  both; `../../tools/compare-shots.py` compares them (currently byte-identical).
* **"Your three.js app as it is"** in the benchmark: the same host, the same scene, three's
  renderer.

```sh
node build.mjs helmet-three --app --release      # → out/HelmetThree.app
# bake the environment lite uses (three's own PMREM, read back from the GPU)
target/release/helmet-three --headless 64x64@1 --resources out/helmet-three --test examples/helmet-three/tools/bake-env.js
```
