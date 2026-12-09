# Ferris

Ferris the crab, the Rust mascot, as a desk pet: a skinned, animated 3D crab on a gear stand,
drawn by three.js's `WebGPURenderer` on the ThreeRT desktop host.

![Ferris waving on his gear stand](../../docs/ferris.jpg)

## Credits

- **Ferris the Rustacean** is by **Karen Rustad Tölva**, who dedicated him to the public domain
  ([rustacean.net](https://rustacean.net), CC0 1.0).
- **The 3D model** is **[ferris3d](https://github.com/RayMarch/ferris3d) by RayMarch**, CC0 1.0
  ([its licence](assets/ferris3d.LICENSE)), from its `blend/ferris3d_v1.0.blend` (upstream commit
  `2a8ed2b`). The shape, the textures and the rig are RayMarch's; the six clips were made for this
  app on that rig.

## What he does

| | |
|---|---|
| hover | he turns to follow the pointer (while he is awake, also just outside his window); the close button shows |
| click him | he waves, snaps his claws, hops for joy (in turn) |
| double-click him, Space | he scuttles about (again: he stops) |
| drag him | spins him round on his stand; flick him and he keeps turning. Left facing away, he scuttles back round to face you |
| drag the stand | moves him across the desktop |
| click the stand | the next clip |
| scroll | turns him |
| left alone | he breathes, glances about, now and then snaps or waves, and after three minutes dozes off; the pointer wakes him, a click startles him awake |
| 1–6, ⌘Q ⌘W | a clip (Idle, Wave, Scuttle, Snap, Happy, Sleep); quit. When he has the keyboard: the window never takes it by itself |

Everywhere but Ferris and his stand, clicks go through to the desktop. Which way he faces is saved
in the app's data directory (`~/Library/Application Support/ThreeRT Ferris/config.json`).

## How he is made

- **The model.** [`tools/export_ferris3d.py`](tools/export_ferris3d.py) (Blender 5.1) opens RayMarch's
  file, applies its subdivision, joins its twelve meshes into one, turns its material into plain glTF
  PBR with its baked albedo and roughness maps, then animates its IK rig: Idle (4 s, breathing, feet planted),
  Wave (2 s), Scuttle (1.6 s, a tripod gait), Snap (1.6 s, both claws), Happy (2 s, crouch, jump,
  land) and Sleep (4 s, tucked in). Each clip is sampled frame by frame onto the 19 deform bones
  (Head, both arms with thumb and finger, six two-bone legs), the IK helpers are dropped, and the
  result is `assets/ferris.glb` (1.2 MB): one skinned mesh, 9.0k vertices, six clips, two 1024²
  JPEG maps. Blender's glTF exporter writes the maps at their packed 4096², so
  [`tools/glb_textures.py`](tools/glb_textures.py) shrinks them afterwards: the same picture in the
  pet's window, half the memory at rest (330 → 167 MB, headless).
  ```sh
  git clone https://github.com/RayMarch/ferris3d /tmp/ferris3d
  /Applications/Blender.app/Contents/MacOS/Blender -b /tmp/ferris3d/blend/ferris3d_v1.0.blend \
    --python apps/ferris/tools/export_ferris3d.py      # → apps/ferris/assets/ferris.glb, previews in /tmp/ferris3d-previews
  python3 -I apps/ferris/tools/glb_textures.py apps/ferris/assets/ferris.glb apps/ferris/assets/ferris.glb 1024
  ```
- **Loading.** [`app/glb-skinned.ts`](app/glb-skinned.ts) reads the GLB itself: nodes, bones, the
  skin, materials, clips, and the JPEG textures through `createImageBitmap` (the desktop host has no
  `blob:` URLs for three's loader to use).
- **Playing.** three.js's `AnimationMixer` crossfades the clips. His gaze is layered on the Head
  bone, the root of the skeleton (the whole crab turns, leaning into it a little). The mixer writes a
  bone only when its clip value changes, so the bone is put back to the mixer's pose before every
  update, or the gaze would pile up on a held pose.
- **The stand** ([`app/gear-stand.ts`](app/gear-stand.ts)): an 18-tooth anodized gear with an
  orange rim that glows when he reacts, and a contact shadow. It is the handle that moves the window:
  AppKit drags the window from the mouse-down on and swallows the button-up, so the page polls
  `desktop.mouseButtons()` for the drop; a short press that did not move the window is a click.
- **Picking** ([`app/hitmask-skinned.ts`](app/hitmask-skinned.ts)): the skinned mesh is posed on the
  CPU (linear blend skinning from the skeleton's bone matrices) and rasterized into a hit mask, at
  most once per drawn frame and only when the mouse asks.
- **Frames** are drawn only while something moves (60 fps handled, 30 idling, 20 asleep); at rest he
  draws none.

## Build, run, test

```sh
node build.mjs ferris --app --release            # out/Ferris.app (5.8 MiB)
open out/Ferris.app                              # or: out/Ferris.app/Contents/MacOS/ferris --size 240x228 --at 1200,700
# headless checks (37), shots in /tmp/threert-ferris/
mkdir -p /tmp/threert-ferris
./target/release/ferris --headless 380x360@2 --resources out/ferris --test apps/ferris/tests/shots.js
# the launch takes: T6 (him alone, small, in the bottom-right corner above the Dock) and T8 (with the others)
node tools/takes/run.mjs t6-ferris --rehearse    # out/takes/t6-ferris.mp4
```

`tests/takes/ferris.js` is the T6 director (~25 s): the hand comes in and he turns to follow it
round; three clicks: he waves, snaps, hops; a flick spins him and he scuttles back round to face
front; the hand leaves and he watches it go. The page publishes where the stand will be before its
first frame (`__ferris_layout`), so a director can put the window right before it shows.
