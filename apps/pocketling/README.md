# Pocketling

## Credits

**Pocketling is by Kevin Ngo** ([@kevin_t_ngo](https://x.com/kevin_t_ngo)):
[github.com/kevintngo/pocketling](https://github.com/kevintngo/pocketling), [play the original](https://kevintngo.github.io/pocketling/).
This app is a port of it (upstream commit `2aff56d`) to ThreeRT as a desktop pet: the toy, its
model, its materials and lighting, the creature, its behaviour and its care rules are his. MIT,
(c) 2026 Kevin Ngo: see [LICENSE](LICENSE). Every source file here carries the line
"Ported from Pocketling by Kevin Ngo (https://x.com/kevin_t_ngo), https://github.com/kevintngo/pocketling, MIT."

## What it is

A glossy teal keychain toy lives on your desktop, lit like a product photograph, with a little
colour LCD on which a Tumblenub lives: a round red monster with mustard horns, ray-marched in 3D and
cel shaded. It gets hungry, bored and tired in real time; you feed it, play with it and put it to
bed. The first time, the screen shows an egg: knock on it.

| | |
|---|---|
| Coral key (A, 1) | a berry: it eats it in three bites (or shakes its head when full) |
| Mustard key (S, 2) | a ball: it chases it and headbutts it |
| Grape key (D, 3) | the light: off, it settles and sleeps; on, it wakes with a stretch |
| Click / hold / rub the screen | it follows your finger, gets a boop, squishes and blushes when rubbed |
| Drag the body or the chain | carries the pet across the desktop; the chain swings |
| Option-drag, right-drag, or a two-finger swipe | turns the toy in your hand, round to the back; it eases back to face you |
| ⌘Q (once a click has given it the keyboard) | quit |

The keys answer from the keyboard once you have clicked the pet (a click gives it the keyboard; the
window never takes it by itself). Everywhere but the toy and its chain, clicks go through to the
desktop. Its care (food, joy, energy, the light, hatched) is saved in the app's data directory
(`~/Library/Application Support/Pocketling/config.json`) with the time, and time away counts as
upstream counts it (up to two days), so it is hungrier when you come back, and glad to see you.

## How it is ported

Upstream draws with WebGLRenderer and GLSL; ThreeRT runs three.js r187's WebGPURenderer (WGSL on
wgpu/Metal), so every shader was ported:

| Upstream (GLSL) | Here |
|---|---|
| `device/glsl.ts`: noise, fingerprints, smears, scratches, dust, key icons | `app/device/wgsl.ts`: the same functions in WGSL |
| `device/materials.ts`: `onBeforeCompile` patches on MeshPhysicalMaterial | `MeshPhysicalNodeMaterial` node slots (`colorNode`, `normalNode`, `clearcoatNormalNode`, `roughnessNode`, `sheenNode`, `aoNode`, `outputNode` for the lens) calling the WGSL through TSL `wgslFn` |
| `device/studio.ts`: room + soft boxes into PMREM | node materials, `PMREMGenerator.fromScene` |
| `device/lcd.ts`: the LCD's stripes, backlight, viewing angle | a NodeMaterial: derivatives and texture fetches in TSL, the rest in WGSL |
| `device/backdrop.ts`: PCSS shadow bake onto the paper sweep | `app/device/shadow.ts`: the same bake, onto an invisible wall that only darkens (see below) |
| `device/post.ts`: bloom, vignette, Neutral tone mapping, grain | QuadMesh passes with WGSL; alpha kept for the transparent window |
| `pet/shaders.ts`: the creature's ray-marcher (two outputs) and inking | WGSL through `wgslFn`, two outputs via `outputStruct`; `pet/view.ts` on QuadMesh |

The rest (the creature's brain, poses and care, the toy's rig and its ball chain) is upstream's
TypeScript with storage and input mapped to the desktop.

### What differs from the original, and why

- **No peach paper.** The toy sits on your desktop in a transparent window; its one soft shadow is
  kept, falling on the wallpaper the way a window's shadow does (the same PCSS bake, as a
  darkening only).
- **Input.** Upstream's "drag anywhere else to turn the toy" would leave no way to move a desktop
  pet: dragging the body moves it, Option-drag / right-drag / a two-finger swipe turn it. The host
  reports key presses but not releases, so a keyboard press springs back after a tap's length.
- **Frames.** Upstream redraws 60 times a second for its idle sway; here a frame is drawn only when
  something changed (the creature's 12-a-second picture, a key, a turn, the chain); the sway rides
  along with those frames. While the toy rests the last bloom is reused (only the creature's
  picture changed, and it never reaches the bloom threshold). It does not step its quality down by
  itself (a Mac has the headroom).
- **Sound.** The rubber keys tick as upstream's do: its Web Audio code (`app/device/sound.ts`) runs
  unchanged on the runtime's AudioContext, which the desktop host provides to every app. Headless runs
  (tests, recordings) are silent.
- Rendering is three's WebGPU physical model, which differs slightly from WebGL's (multi-scatter
  energy, clear coat layering); the materials' own code is the same.

## Build, run, test

```sh
node build.mjs pocketling --app --release          # → out/Pocketling.app
open out/Pocketling.app
target/release/pocketling --headless 360x372@2 --resources out/pocketling --data-dir /tmp/pk-data --test apps/pocketling/tests/shots.js
```

`tests/shots.js` hatches the egg, feeds, throws the ball, turns the light off and on, rubs the
screen, turns the toy round and checks the click-through map, with shots in `/tmp/pocketling-shots/`.

### The video

`tests/rec/tour.js` is a ~37 s director script rendered offline on the host's virtual clock, on a
simulated desk (`--scene desk`: a stock macOS wallpaper converted by `tools/desk.sh`, a drawn
pointer, the pet's window composited where it is, a virtual camera for close-ups): no screen is
filmed.

```sh
apps/pocketling/tools/desk.sh /tmp/pocketling-desk Sonoma 3840x2400
node tools/record.mjs pocketling --scene desk --resources /tmp/pocketling-desk --size 1280x800@1.5
```
