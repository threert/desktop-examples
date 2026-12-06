# lite — a small WebGPU renderer for desktop pets

A renderer for small, mostly still scenes: a few glTF models in a little transparent window that
sits on the desktop all day, drawing a frame only when something moves. It draws like three.js
r187's `WebGPURenderer` does for `MeshStandardMaterial`, **pixel for pixel**, at a fraction of
the per-frame work and memory. No node materials, no TSL.

```ts
import { Renderer, parseGlb, decodeImage } from "../../packages/lite/src/index.ts";

const r = await Renderer.create({ canvas, width, height, msaa: 4, toneMapping: "aces", exposure: 1 });
r.loadEnvironment(pmremBytes);                        // a prefiltered cube (see "Environment")
r.lights = [{ color: [1, 0.94, 0.87], intensity: 1.1, position: [-2.5, 3, 3], target: [0, 0, 0] }];
const albedo = r.texture(await decodeImage(bytes, "image/jpeg"), { srgb: true, anisotropy: 8 });
const mesh = r.add(r.geometry({ positions, normals, uvs, indices }), r.material({ metalness: 1, roughness: 1, baseMap: albedo }));
r.setCamera(projection, view, cameraWorld);           // column-major 4×4s
mesh.setMatrix(worldMatrix);                          // per frame, only what moved
r.render();
```

`examples/helmet/app/main.ts` is a complete app (the DamagedHelmet pet);
`examples/helmet-three` is the same app on three.js, the reference it is checked against.

## What it supports

| | |
|---|---|
| geometry | indexed or not; positions, normals, one UV set (`parseGlb` reads binary glTF) |
| material | metal/roughness PBR: base colour, metal-roughness, normal, occlusion and emissive maps (any subset), factors, opaque / mask / blend, double-sided |
| light | image-based (a PMREM cube) + up to four directional lights |
| output | 4× MSAA into RGBA16F, then an output pass: ACES (three's fit) or none, sRGB, premultiplied alpha for a transparent canvas |
| UI | sprites: textured quads in window pixels (a close button, text drawn on a canvas) |
| not (yet) | shadows, skinning and morph targets, point/spot lights, transmission/clearcoat, post-processing, node materials |

## Why it is fast

* **A frame does only what changed.** The draw list is recorded once into a render bundle and
  replayed (re-recorded only when meshes, materials or the draw order change). Per frame: the
  moved meshes' uniforms are written (240 bytes each), the bundle replays, the output pass runs.
  There is no scene traversal, no per-object node update, no binding diffing.
* **No allocation per frame**, no matrices recomputed in JS beyond what the app sets.
* **Nothing at rest.** It draws only when called; there is no internal animation loop to stop.
* **A small bundle**: the helmet app is 132 KB of JS (three.js version: 822 KB) — less to parse,
  less heap.

Measured on the helmet (Apple M3 Max, 720×720 px, 60 fps spin; see `../../bench/README.md` for the
windowed numbers against Electron):

| | three.js r187 | lite |
|---|---|---|
| JS + bridge time of a frame (median) | 1.0–1.3 ms | 0.36–0.53 ms |
| CPU, headless host, spinning | 10.9–11.0 % | 6.5–7.4 % |
| app.js | 822 KB | 132 KB |

lite's frame is now at this runtime's floor: a page that does nothing but one uniform write and
one MSAA pass of five draws per frame costs 5.7–7.0 % in the same host. What remains is the
runtime's per-frame path (JS-side command encoding, the Rust bridge, wgpu, the Metal driver).

## How it stays pixel-identical to three.js

The reference is what three r187 actually sends to the GPU, captured by wrapping the WebGPU API
in the three.js helmet (shader modules, pipelines, textures, samplers, uniform values, one frame's
commands). lite reproduces it:

* **Shaders.** `shaders.ts` mirrors the WGSL three's node system generates for
  `MeshStandardMaterial` expression for expression — the same operations in the same order (GGX,
  Smith-correlated visibility, the DFG table, multi-scattering compensation, specular occlusion,
  screen-space-derivative normal mapping, geometry roughness), and its output pass (unpremultiply,
  ACES fit, sRGB, premultiply).
* **Targets and state.** 4× MSAA RGBA16F + depth24plus, resolved, then a full-screen output
  pass; `less-equal` depth, back-face culling, the same samplers (8× anisotropy for maps).
* **Data.** The DFG table is three's (`dfg.ts`); mip chains are built with three's mipmap shader
  the way three builds them; the environment is three's own PMREM, read back from the GPU
  (`examples/helmet-three/tools/bake-env.js`); the normal matrix follows three's
  `Matrix3.getNormalMatrix`; the app computes transforms with three's math classes.
* **Order.** Opaque meshes front to back by projected z, then by creation order (three's painter
  sort).

`examples/helmet/tests/parity.js` draws eight frozen poses (front, side, back, below, high, the
visor flash, the close button shown …) in both apps; `tools/compare-shots.py` compares them:
**all eight byte-identical** (0 differing pixels).

## Environment

`loadEnvironment(bytes)` takes a prefiltered cube: `"LPM1"`, size, mip levels, then RGB16F faces
per level. `bake-env.js` writes one from three's `PMREMGenerator.fromScene(RoomEnvironment)`;
any cube with GGX-prefiltered mips (roughness r at mip `maxMip · r · (2 − r)`) works.

## Memory

At rest the helmet app holds 182 MB (three.js version: 246 MB): 146 MB is GPU memory — five
2048² textures with mips (112 MB), the MSAA/HDR targets (~29 MB), the environment (4 MB). With
`--scene tex1024` the app decodes the textures at 1024² instead: 102 MB, at a small cost in
fidelity (77–82 % of pixels identical to the reference, mean difference 0.13–0.26 levels).
A compressed path (ASTC, which Apple GPUs and Chromium support) would cut texture memory by
another 4–8× at the same resolution; it needs an encoder at build time (not set up yet).

## Notes

* A destroyed GPU texture keeps its memory in this runtime (wgpu/Metal): build at the final size.
* lite stays a library over plain WebGPU: the same app runs in the ThreeRT desktop host and in
  Chromium (the helmet's Electron baseline).
