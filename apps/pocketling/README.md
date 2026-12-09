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
  something changed (the creature's 12-a-second picture, a key, a turn, the chain), and a pet nobody
  touches costs next to nothing (see [At rest](#at-rest)). It does not step its quality down by
  itself (a Mac has the headroom).
- **Sound.** The rubber keys tick as upstream's do: its Web Audio code (`app/device/sound.ts`) runs
  unchanged on the runtime's AudioContext, which the desktop host provides to every app. Headless runs
  (tests, recordings) are silent.
- Rendering is three's WebGPU physical model, which differs slightly from WebGL's (multi-scatter
  energy, clear coat layering); the materials' own code is the same.

## At rest

A desktop pet spends nearly all its life with nobody looking, so a resting Pocketling is built to
cost next to nothing while it keeps its look:

- **The toy is not re-rendered for the creature.** Once nothing moves (no key, no turn, the chain
  still, the sway faded out), the lit toy is rendered twice, with the screen dark and with it white,
  and every later picture of the creature is put on it in the final pass alone: the pixel is
  `dark + E·(white − dark)`, `E` the light the LCD gives there (its stripes, backlight and viewing
  angle: the same code as its material, `Lcd.emission`). The lens over the screen and the
  multisample resolve are linear in that light, so this is the frame a full render gives
  (`tests/rest.js` makes both: 0.03/255 apart on average, a dozen pixels of the chain's glints a few
  levels apart). Anything that moves returns to full renders; the next still frame bakes again.
- **The creature's picture is cheap to make.** Its two passes (the ray-march, the inking) and the
  picture's mip levels run as plain WebGPU on three's own device (`pet/raw.ts`: the same WGSL, one
  submit a picture, everything made once), only over the part of the picture where something moved
  (the creature's own bounds, its shadow, the berry, the ball, hearts, bubble; the rest of the
  picture stays), and the LCD's picture keeps the 4 mip levels it samples, not 9.
- **It dozes.** After 20 s without a touch the sway fades out and the screen is redrawn, and the
  host woken, only on the creature's frames that matter: every 6th while it only breathes, every 2nd
  while it moves or its eyes travel, a blink's three. After 2 minutes, deeper: every 36th, every 4th
  while it fidgets, a blink as its closed eye and the open one. Its brain still runs all its 12
  frames a second in real time (it walks, blinks and looks about as upstream decides, and its care
  goes on), and any touch (a click, a key, the pointer over it) brings back all 12 and the sway.
  `--doze-after <s>` (an app flag) rests sooner, for takes that show it left alone.
- **Asleep, it stops.** With the light off, once it has settled, it holds a picture between two
  sleep bubbles and draws nothing at all, the host not even woken, until the next touch; the time
  counts as time away does.

A hatched pet left alone, % of one core (headless, medians of 3 interleaved runs on one host binary,
main's page against this one; an Apple M3 Max shared with other work, so the absolute numbers move from
batch to batch while the ratios hold):

| | main (every frame a full render) | now |
|---|---|---|
| light on, 45–75 s alone (dozing) | 9.06 % | 2.37 % |
| light on, 150–180 s alone (deep doze) | 9.06 % | 1.43 % |
| light off, asleep | 9.26 % | 0.37 % |

0.37 % is the headless host's own loop (it polls every 20 ms; a window waits for events): the asleep
pet costs it nothing on top, no frame and no tick. Its JavaScript, per second of rest: 36–41 ms
before, 7.6 ms dozing, 2.9 ms in the deep doze. What a dozing picture still costs is mostly the
GPU driver's (the creature's passes are one submit). In a real window (`top`, before the creature's
passes went to plain WebGPU): 3.2–3.4 % before, 1.2 % dozing, 0.0 % asleep.

`node apps/pocketling/tools/rest.mjs [--light off] [--warm 150] [--resources <dir>] [--windowed]`
measures it: a hatched pet left alone, the process's CPU over 30 s after a warm-up (`--warm 150`:
in the deep doze), headless (ps), or in a real window with `top` (`--windowed`: only while the screen
is unlocked and the Mac idle, holding `/tmp/threert-window.lock`). `--resources` runs another
build's page on the same host (main's, for a before), `--full-frames` (also an app flag) turns the
resting work off.

## Build, run, test

```sh
node build.mjs pocketling --app --release          # → out/Pocketling.app
open out/Pocketling.app
target/release/pocketling --headless 360x372@2 --resources out/pocketling --data-dir /tmp/pk-data --test apps/pocketling/tests/shots.js
```

`tests/shots.js` hatches the egg, feeds, throws the ball, turns the light off and on, rubs the
screen, turns the toy round and checks the click-through map, with shots in `/tmp/pocketling-shots/`.
`tests/rest.js` checks the resting pet (needs a hatched pet in its data dir, see its header): the
doze, the one-pass frames against a full render, the freeze with the light off, the thaw.

### The video

`tests/rec/tour.js` is a ~37 s director script rendered offline on the host's virtual clock, on a
simulated desk (`--scene desk`: a stock macOS wallpaper converted by `tools/desk.sh`, a drawn
pointer, the pet's window composited where it is, a virtual camera for close-ups): no screen is
filmed.

```sh
apps/pocketling/tools/desk.sh /tmp/pocketling-desk Sonoma 3840x2400
node tools/record.mjs pocketling --scene desk --resources /tmp/pocketling-desk --size 1280x800@1.5
```
