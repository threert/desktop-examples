> **Deprecated, not maintained (已废弃).** Kept as a record; see [archive/README.md](../../archive/README.md).

<img src="docs/icon-160.png" width="80" align="right" alt="Diorama icon: an arched window into a small stage at dusk">

# Diorama · 景深

**Step into your Portrait photos.** Every photo you took in Portrait mode carries a depth map, and
the newer ones carry mattes for the people in them and the sky. Diorama turns each one into a small
lit stage seen through a rounded window: the background is a relief built from the photo's depth,
the people stand in front of it, cut out by their own matte, and the sky (when the photo has one) hangs
far behind and breathes. Look around them, move a lamp through the scene, step closer, and travel
along the row of your portraits. A native macOS app: three.js r187 (`WebGPURenderer`, TSL) on the
ThreeRT runtime, reading the library through `ThreeRT.os.photos`.

![Four views of a demo stage: at rest, looking around it, lit by the lamp, stepped closer](docs/stages.jpg)

*The demo stages (`--scene demo`): made-up paper-cut scenes with a generated depth map and mattes.
No image in this README comes from a photo library.*

## Using it

| You do | It does |
|---|---|
| move the pointer | look around the person: the background slides behind the window, the person stays put |
| drag | move the lamp: the room dims, a warm key light falls off with distance, the relief catches it and the person gets a rim where their edge faces it. **L** turns it off and on |
| ← →, a two-finger swipe, a mouse wheel | the previous / next portrait: the camera travels along the row, pulling back a little on the way; nothing cuts |
| pinch, ↑ ↓, a two-finger scroll up/down | step closer (the background softens, the pointer pans across the picture) or back off to see the whole row with its years; click a stage there to go to it |
| return, or a click on a Live Photo | play its motion inside the diorama, then settle back on the still |
| space | a slow slideshow (camera moves on its own) |
| F, ⌃⌘F · esc | full screen · back to the stage, then leave full screen |

The newest portrait comes first; → goes back in time. Diorama remembers where you were. At rest it
draws nothing at all: after you arrive the camera eases in for a few seconds while the sky breathes,
then the frame stops until you move.

![The row of stages, stepped back, with the year of each group](docs/row.jpg)

## How a photo becomes a stage

All of this happens in the app, on this Mac (see [Privacy](#privacy)).

1. **Parts.** `photos.depth(i, { mattes: ["person", "hair", "sky"] })` gives the normalised disparity
   (576×768 on most iPhones) and the mattes (1512×2016); a 320 px copy of the picture comes from
   `photos.image`.
2. **Prep, on a 320 px grid** (`app/prep.ts`, ≈30 ms of JavaScript sliced into ≤1.6 ms pieces
   across frames): the mattes and disparity are resampled; the **background without the person** is a
   push-pull fill of the colours outside the person (what you see when you look past them; right at
   their edge the shader extends the real background inward instead);
   the **sky** is extended under the skyline the same way; the **background disparity** is filled
   behind the person (and kept behind them) and smoothed; the **person's disparity** comes from the
   matte's interior only, extended outward and smoothed, so the relief is gentle and edges never bend.
   Behind a head against the sky the hole is sky: the sky's coverage and colour are carried across
   it row by row (a sky changes with height), so the background layer opens onto the far sky there.
   Portraits without a person matte get a soft cut-out from their depth when the subject stands
   clearly apart; otherwise they stay one relief.
3. **Layers** (`app/card.ts`, three TSL materials per slot, built once): sky (a flat far plane),
   background (a 150×150 relief), person (a 120×120 relief from the matte's interior, kept shallow).
   How deep is decided per photo: up to 0.24 picture heights behind the subject, at most 0.04 in front
   of it (a door frame or a table edge that is not a person must not stand out of the window), and
   less when the background has steep depth jumps of its own, so the slide across them stays small.
   Every vertex lies on the ray from the eye the camera rests at, so from there the layers line up
   exactly; each layer's colour is **de-contaminated** against what lies behind it
   (F = (C − (1 − a)·B) / a), so **at rest the frame is the photo itself, pixel for pixel**, and when
   you look around, the person's edge shows the filled background instead of a halo of the old one.
4. **The window**: each fragment is clipped where its ray crosses the subject's plane, a rounded
   rectangle the size of the photo; the person stays put in it while the background slides behind the
   frame. A per-view budget caps how far anything may slide past anything else (4.5 % of the
   picture's height, less when stepped closer), so neighbours seen at an angle flatten instead of
   tearing. Each stage's light also spills softly onto the dark wall behind it.
5. **Light, depth of field, sky, Live**: normals from the disparity shade the relief under a point
   light, with a rim where the person's matte faces it; depth of field is a mip bias on the picture
   from each fragment's distance to the subject's plane (off at rest; the mattes are mipmapped and
   sampled with the same blur, so a blurred picture never smears a person's edge into the sky); the
   sky's texture is warped by slow waves with a band of light drifting through it; a Live Photo's
   frames stream through a ring of three textures and are blended at display rate.

**Loading never costs a frame.** The runtime copies picture pixels on the main thread (≈2 ns a
pixel), so pictures, the thumbnail atlas and Live frames go to the GPU a tile (≈0.5 MP, ≈1 ms) at a time
(`app/upload.ts`); the mip chain is built at the end. A pool of six slots keeps the stages around
where the camera is going loaded (the destination first); a stage appears flat as soon as its
picture is on the GPU and its depth grows in when the parts are prepared (on an iCloud library the
original, which holds the depth, can take a second to arrive); the sharper original replaces a local
preview when it arrives. Every pipeline (layers, shelf, mip blit) compiles behind the splash.

## Build and run

```sh
npm install                                   # at the repository root
node build.mjs diorama --app --release        # → out/Diorama.app
open out/Diorama.app                          # asks for Photos access once
```

Photo access goes with the bundle id (`dev.threert.diorama`) and the signing identity, so launch
the app through LaunchServices (`open`); a shell has no access of its own.

| Flag | |
|---|---|
| `--scene demo` | the demo stages instead of the library (no access needed) |
| `--scene pace` (`pace,demo`) | a slideshow that quits after ~12 s: run it windowed with `--stats-json <file>` |
| `--scene overview` | start stepped back |
| `--scene nolive,nohint` | no automatic Live playback, no hint bar (renders) |
| `--scene perf` | log frames over 6 ms, gaps between frames, slow work slices, a summary every 2 s |
| `--scene zh` / `en` | the other language |
| `--scene nomatte` | ignore the mattes (tests the cut-out derived from depth) |
| `--scene shots:<dir>` | where `tests/shots.js` writes its pictures |

### Tests

```sh
B=out/Diorama.app/Contents/MacOS/diorama
# a walk through the demo stages → /tmp/diorama-shots/*.png
$B --headless 1440x900@2 --scene demo,nolive --test $PWD/apps/diorama/tests/shots.js --timeout 300
# the same through the library, once Diorama has Photos access (screenshots stay local: out/)
open -W -n out/Diorama.app --stdout /tmp/d.log --stderr /tmp/d.log --args --headless 1440x900@2 --scene nolive,shots:$PWD/out/shots --test $PWD/apps/diorama/tests/shots.js --timeout 300
# what the library's Portrait photos carry (counts and timings only)
open -W -n out/Diorama.app --stdout /tmp/d.log --stderr /tmp/d.log --args --headless 640x400@1 --scene nolive --test $PWD/apps/diorama/tests/library.js --timeout 600
# pacing: windowed, autoplay, 120 Hz on the built-in display
open -W -n out/Diorama.app --args --scene pace --stats-json /tmp/diorama-pace.json
```

## Size and pacing

| | |
|---|---|
| `Diorama.app` | 5.2 MiB on disk, 2.4 MiB zipped |
| binary (ThreeRT runtime: JavaScriptCore bridge, wgpu/Metal, Canvas 2D, PhotoKit) | 3.6 MiB |
| `app.js` (three.js r187 WebGPU + TSL, the app) | 0.96 MiB |
| `runtime.js` (the web platform layer) | 0.13 MiB |
| `AppIcon.icns` | 0.5 MiB |

On an M3 Max at 120 Hz, the demo stages (`--scene pace,demo`: a 1280×800 window travelling to a new
stage every 2.6 s, measured while other apps were busy on the same Mac): frame interval median
8.32 ms, 95th percentile ≈ 9.8 ms, 99th ≈ 11.5 ms, under 1 % of beats missed (one or two as a travel
begins), also on a 60-stage row whose slots keep reloading (`--scene pace,demo,many`); the page's
JavaScript is ≈ 1 ms a frame (≈ 4 ms at most while loading). First frame (the splash) ≈ 170 ms after
launch. A stage appears flat as soon as its picture is on the GPU and steps into depth
when its parts are prepared; a picture still in iCloud shows a ring that fills as it downloads.
Nothing is drawn at rest (`tests/shots.js` checks it).

## Privacy

Everything stays on this Mac: the app makes no network requests (iCloud downloads of your own
originals go through Photos). It reads pictures, depth and mattes through PhotoKit, keeps its working
data in memory, and stores only the id of the last photo you looked at in its config. Logs carry
counts and timings, never photo content.

## Brand

- **Name**: Diorama · 景深 (*jǐngshēn*, depth of field): a small staged scene you look into.
- **Mark**: an arched window into a stage at dusk, layered hills under a low sun and a person in front
  with a warm rim: the app's three layers and its lamp. Master: [`brand/logo.svg`](brand/logo.svg)
  (original artwork); the icon [`brand/icon-1024.png`](brand/icon-1024.png) is rendered from it
  (824 px body, macOS margins and shadow); the splash and the first-run screen draw the same mark with
  Canvas 2D (`app/brand.ts`).
- **Palette**: night `#070a12`, ink `#0e1424`, dusk `#26304d`, mist `#9fb0d4`, paper `#f3ece0`,
  amber `#ffb35a` (the lamp, accents), coral `#ff7f5c`. Type: the system font (SF Pro / PingFang SC);
  text follows the system language (Chinese for zh, English otherwise).

## Known gaps

- Occluders in front of a person (a hand, a cup) belong to the background layer; their holes in the
  person's matte travel with the person when you look around. The parallax budget keeps it small.
- The hole behind a person is the real background just outside their edge, extended inward along
  the matte's normal, then a smooth interpolation (push-pull) deeper in: not a synthesised texture.
  Behind a person in front of a sharp, busy background a wide reveal looks soft or slightly streaked;
  portrait-mode backgrounds are usually out of focus already, where it blends in.
- Live Photo frames are 960 px: softer than the still while they play.
- Depth jumps inside the background are handled by keeping that background shallow, not by
  splitting it into more layers: a photo with a near wall beside the subject gets less depth.
- Without a person matte (older portraits, pets, objects) a photo is one relief layer: smoothed, and
  kept shallow by the same budget.
