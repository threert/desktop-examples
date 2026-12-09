# ThreeRT Ferris — the Rust crab as a desktop pet

Ferris, Rust's mascot, living on your desktop: a rigged and skinned 3D crab with eleven animation
clips, played by three.js's `AnimationMixer` and drawn by its `WebGPURenderer` on the ThreeRT
desktop host. He waves hello, follows your pointer with his eyes, snaps his claws, scuttles
sideways along his patch of desk, dances, and after a while with nothing going on he falls asleep.

![Ferris waving, dancing and asleep](../../docs/ferris.jpg)

| Do this | And this happens |
|---|---|
| Hover over him (or near him) | His eyes follow the pointer and he leans after them, perks up (the idle loop); a close button fades in |
| Click him | He waves, hops or snaps his claws, in turn |
| Click a **claw** | That's the one that snaps at you |
| Click him five times in two seconds | He jumps, startled |
| Double-click / Space / smart-zoom tap | Dance, on or off (a click stops it too) |
| Press and drag | Pick him up: legs paddle, claws wave; let go and he lands with a squash |
| Scroll / two-finger swipe | Turn him round; four seconds later he turns back to you |
| Leave him alone | Now and then he blinks, glances about, breathes, snaps, waves or scuttles a few steps; after three minutes he falls asleep (the pointer wakes him, a click startles him awake) |
| W / Z (when he has the keyboard) | Walk to the other side / sleep or wake |
| ⌘Q, ⌘W or the close button | Quit |

Transparent pixels click through to the desktop; only Ferris and the close button take the mouse.
Frames are drawn only while something moves: at rest he costs no frames at all (60 fps while he is
handled or performing, 30 while idling, 15 while he breathes asleep, for the first 75 s of it).

```sh
# from the repository root (submodule checked out, `npm install` done)
node build.mjs ferris --app --release   # → out/Ferris.app (6.4 MiB: the model is 1.7)
open out/Ferris.app
```

## The model and its rig

`assets/ferris.glb` is made by [`tools/make-ferris.py`](tools/make-ferris.py), a Blender script
that builds everything from numbers, so it can be rebuilt and changed without a `.blend` file
(`--blend PATH` saves one to open in Blender, `--preview DIR` renders Blender pictures of the
views and clips):

```sh
/Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup \
    -P apps/ferris/tools/make-ferris.py -- apps/ferris/assets/ferris.glb [--preview /tmp/ferris] [--blend /tmp/ferris.blend]
```

* **Shape.** The body is a domed ellipsoid, flatter underneath, with the crown of 17 spikes as a
  thin frill along its outline: from the front it is the drawing's spiky half-circle, from above a
  smooth shell. Orange on top, a lighter gradient toward the crown, rust-brown underneath (vertex
  colours). Two big black eyes with a white glint up and to the left on both, a small open smile
  laid on the curve of the face, two round "C" claws (palm and fixed jaw, plus a hinged moving
  jaw) on two-segment arms, three tapered two-segment legs a side.
* **Skeleton: 25 bones.** `root` › `body` › `eye.L/R`, `mouth`, and per side
  `arm_upper` › `arm_fore` › `claw` › `pincer` and `leg{0,1,2}_upper` › `leg{0,1,2}_lower`.
* **Skin.** Every vertex is weighted explicitly by the script: rigid parts (body, eyes, mouth,
  claw, jaw) to one bone, the limb tubes blended across their elbows and knees (smoothstep over
  ±5–7 cm), so a bending leg stays round instead of creasing. 20.5k vertices in four materials
  (shell, eyes, glints, mouth).
* **Clips (11, sampled at 30 fps):** loops `rest`, `idle` (breathing, claws swaying), `walk`
  (alternating tripods, sideways), `dance`, `sleep` (body down, legs splayed, claws tucked, eyes
  shut, slow breaths), `dangle` (picked up); one-shots `wave`, `snap`, `hop` (crouch, jump with
  squash and stretch, land), `surprise`, `land`. Each pose is written as rotations about world
  axes ("lift the left upper arm 34°") and converted to each bone's own frame, so a clip reads like
  a description of the motion. Every clip keys every bone. Animation data is 82 KiB of the 1.7 MiB.
* **Hit proxy.** A low-poly copy of the whole crab (`FerrisHit`, 2.2k vertices) with the same
  weights, hidden, for the click-through mask.

## How it works

* **`app/crab.ts`, the character.** The glTF loaded with three's `GLTFLoader`, its clips in an
  `AnimationMixer`: one loop underneath, at most one one-shot on top that crossfades in and back.
  Procedural layers go on after each `mixer.update()`: the gaze (both eyes turn toward a world
  point, up to ±26°, and the body leans a third of the way after them), the blink (the eyes
  squash shut over 0.22 s, on top of whatever the clip does to them), the turn (the whole crab
  about its vertical axis) and the scuttle (the walk clip steps in place; the crab slides along
  x). Gotcha: the mixer writes a bone only when its clip value changed since the last update, so a
  held pose is not rewritten each frame and a layer applied on top would accumulate; the layered
  bones are put back to the mixer's output before each update.
* **`app/main.ts`, the pet.** The scene (a room environment, a warm key and a cool rim light,
  neutral tone mapping so his orange stays orange, a soft shadow on the desk that fades as he
  hops), the behaviour (above), the frame governor and the test hooks.
* **Click-through.** The hit proxy is skinned on the CPU with the bones' current matrices (2.2k
  vertices) and rasterized into a 3-px grid by the helmet's [`HitMask`](../helmet/app/hitmask.ts),
  lazily, the first time the mouse asks after a frame. Clicks on a claw are told apart by distance
  to the claw's centre on screen.
* **Picking him up.** A press starts the host's window drag at once (AppKit wants the mouse-down
  for it). That drag swallows the button-up, so the page polls `__native.desktop.mouseButtons()`
  (added to the shared host for this): held past 0.16 s he is picked up, released earlier it was a
  click.
* **Host.** `targets/desktop/src/main.rs` names the app for the shared `threert-desktop` host
  (`../../hosts/desktop`) without its `agent` feature: a 460×320 transparent, always-on-top
  window (wide enough for him to roam ±0.7 m sideways), a 60 fps cap.

## Tests and the video

```sh
B=target/release/ferris
$B --headless 460x320@2 --resources out/ferris --data-dir /tmp/fe --test apps/ferris/tests/shots.js  # behaviour: 24 checks
$B --headless 460x320@2 --resources out/ferris --data-dir /tmp/fe --test apps/ferris/tests/look.js   # a picture of every clip
$B --headless 460x320@2 --resources out/ferris --data-dir /tmp/fe --test apps/ferris/tests/rig.js    # skin weights and skeleton in 8 poses
node apps/ferris/tools/record.mjs   # the tour (tests/rec/tour.js) → out/recordings/ferris/ferris.mp4 + .gif
```

`tests/shots.js` checks the hello wave and the settling, that picking follows the skinned pose
(his middle, each claw, between his legs, the corners), the close button, a click's one-shot,
the double-click dance and its stop, picking up and landing (the held button simulated), the
walk and that picking follows him there, sleeping and being startled awake, and that at rest no
frames are drawn. Pictures go to `/tmp/threert-ferris/`. The recorder draws every frame headless
on a virtual 30 fps clock (26 s of clips and crossfades), so the video is smooth whatever a frame
costs.

Measured headless on an M3 Max (release): the model loads in 16 ms; while he dances, a frame
costs about 1–2 ms of JavaScript and bridge (mixer, layers, three's render call), 60 frames a
second.

## Ferris

Ferris the Rustacean was created by Karen Rustad Tölva, who waived all copyright and related
rights to it ([CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/),
[rustacean.net](https://rustacean.net)). This model is a new 3D rendition of that design, built
by `tools/make-ferris.py`; it is released with the rest of this repository.
