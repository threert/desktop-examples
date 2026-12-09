# Arrive

ThreeRT arriving on your desktop, for the opening of the launch film (take A1). A ray of light
breaks in through the top edge of the screen and bounces three times. It bounces off the Dock,
then off the right edge beside the corner where a desk pet appears, then off the top edge where it
came in, which closes a triangle. That is ThreeRT's logo, "Three bounces"
([`site/brand/mark.svg`](https://github.com/meshy-dev/ThreeRT/blob/main/site/brand/mark.svg)):
inside the three.js triangle, the lit path is the shortest closed path a ray can take, three
bounces. The triangle the ray drew contracts and turns into the mark in the middle of the screen.
The mark's mesh grows out of the points where the light bounced: the path's corners are the mesh
edges' midpoints, so the mesh grows from its edges' middles towards its corners. After a beat the
mark burns away from the bottom up, in embers. Then the app quits.

It is one full-screen pass (a WGSL function through TSL on three.js r187's `WebGPURenderer`)
drawn in the desktop host's **overlay** window. That window covers the whole main screen above the
menu bar and the Dock, it is transparent and click-through, and it never takes the keyboard. The
desktop stays in use underneath, and the light is drawn over everything, the Dock included.

| s after the start | |
|---|---|
| 0.95 | light gathers behind the top edge |
| 1.41 | the ray breaks in (it keeps one speed, ~1930 pt/s: the three legs are the same length) |
| **1.905** | bounce 1, off the Dock's glass (bar 2, beat 1 at 126 BPM) |
| **2.381** | bounce 2, off the right edge level with the pet, which appears in the corner (beat 2) |
| **2.857** | bounce 3, off the top edge: the triangle is closed (beat 3) |
| **3.333** | the mark is whole (beat 4) |
| **3.810** | it burns away, embers rising (bar 3) |
| 5.26 | gone; the app quits |

**Colour.** The trail cools the way a filament does, from white through #FFEBC4 (filament), #FFB454
(tungsten) and #FF6A13 (ember) to deep red and dark: ThreeRT's own colours, in their physical order.
Each bounce flashes at the point, runs a little way along the edge it hit, spreads two rings over
the glass and throws sparks back into the screen. The settled mark is the logo itself: a bone mesh,
and the light path in its ember-to-filament gradient with its glow. A faint shade behind the mark
keeps it legible on a bright wallpaper. Faint light only adds to the desktop and bright light also
covers it, so a dim ember never darkens what is behind it.

## Run

```sh
node build.mjs arrive --app --release
out/Arrive.app/Contents/MacOS/arrive --scene launch   # waits 1 s, plays, quits
#   --wait <s>          the pause before the start (1.0 windowed; nothing is drawn in it)
#   --pet x,y,w,h       where the pet will appear (logical points); default: 220x228 in the
#                       bottom-right corner, just above the Dock
#   --pet-lead <s>      how long before bounce 2 to log the pet's cue (default 0.85)
```

It logs its plan and every moment, with the time it happened and the time it was due:

```
[arrive] plan: screen 1512x982@2, Dock top 899, pet 1264,667 220x228; bounces (605,899) (1512,758) (930,0) at 1.905 2.381 2.857 s, …
[arrive] start (epoch … ms)
[arrive] in at 1.409 s · cue pet 1264 667 220 228 at 1.531 s · bounce 1 at 1.905 s · bounce 2 … · mark … · burn … · end …
```

The take (`tools/takes/run.mjs`, take `a1-arrival`) launches Arrive, and on its `cue pet` line it
launches Pocketling with `--at x,y --size WxH` from that line. Pocketling takes about the cue's lead
(0.85 s) to show its first frame, so it appears on bounce 2. If a live take shows it early or late,
change `--pet-lead`.

```sh
node tools/takes/run.mjs a1-arrival --rehearse --desk <a still of the desktop>   # → out/takes/a1-arrival.mp4
node tools/takes/run.mjs a1-arrival --live --capture                             # the real thing
target/release/arrive --headless 1512x982@1 --scene launch --test $PWD/apps/arrive/tests/shots.js   # checks
```

The rehearsal renders the overlay headless over the picture, and composites a still of
Pocketling in at bounce 2 (`tools/preview.mjs`).
