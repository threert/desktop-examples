> **Deprecated, not maintained (已废弃).** Kept as a record; see [archive/README.md](../../archive/README.md).

# Atrium · 光庭

**A sunlit museum of your years.** A central atrium under a skylight and, around it, one gallery
per year of your photo library, hung with that year's best photos, chosen on your Mac. Walk
through it, step up to a picture to see it whole, or let the tour lead you. Live Photos move when
you look at them. Nothing leaves the Mac.

![The atrium](docs/atrium.jpg)

| | |
|---|---|
| ![Sun through the skylight](docs/sun.jpg) | ![A gallery](docs/gallery.jpg) |
| ![Through the doorways](docs/enfilade.jpg) | <img src="brand/icon.svg" width="180" alt="Atrium icon"> |

*Renders of the demo museum (`--scene demo`, a library of painted landscapes): no real photos.*

## The building

- **The atrium** (24 × 24 m, 11.5 m high) is dressed stone under a 14 m skylight with deep steel
  beams. The sun falls through them onto the travertine floor and walls as a grid of light, and
  you can see its beams in the air. The four best photos of all hang here, large.
- **The galleries** are twelve rooms (12 × 12 m) in a ring around it, one per year in time order,
  clockwise from the north-west corner. Sparse early years share an *Earlier* room. When the ring
  has room to spare, your trip albums become rooms of their own, and the fullest years are split
  in halves. Each room has its own wall colour and its year painted high on its outer wall and
  over its doorway from the atrium. The doorways line up, so you see room through room.
- **The pictures** hang in one line at eye level, in time order around each room, framed with a
  white mat and sized by their aspect ratio. Each room's best picture hangs larger, in oak. A
  placard beside each gives its date, roughly where it was taken, and whether it is a Live Photo.

## Controls

| | |
|---|---|
| Drag | look around (it keeps turning a little when you let go) |
| Two-finger scroll · W A S D · ↑ ↓ | walk (scrolling coasts after your fingers lift); ← → or Q E turn; Shift runs |
| Pinch | walk; when looking at a picture, zoom into it |
| Click a picture | step up to it (its full resolution loads, from iCloud if need be); click again to step back |
| Click the floor | walk there |
| ← → while at a picture | the previous / next picture |
| T or Space | the tour: from picture to picture through every room; any key stops it |
| Esc | step back / stop the tour |
| B | gentle head bob (off by default) |
| F, ⌃⌘F | full screen |

Motion eases in and out, the eye stays at 1.62 m, and nothing rolls or zooms on its own.

## How it chooses

1. **Rooms.** Photos only (no videos, screenshots or hidden photos), grouped by year. Years with
   fewer than 40 go into *Earlier*. Trips are albums of 24 or more photos spanning one to fifty days.
2. **Candidates.** For each room, about 150: the favourites first, then the best of each event
   (a run of photos less than three hours apart), round-robin over the year. A first hang is
   ranked from the library alone (favourites, edits, Portrait and Live, panoramas, located
   photos; bursts and small pictures count against), so the museum opens at once.
3. **Vision.** Then, a room at a time (the nearest first), on-device Vision scores the
   candidates: aesthetics, feature prints and faces. Utility pictures (receipts, documents) are
   dropped, and near-duplicates (feature prints with cosine above 0.9) keep only the better one.
   Overlapping trip albums claim their photos in turn: a photo hangs once.
   No more than three photos come from one event (six in a trip room), and people and places
   are kept in balance (faces in between about a third and two thirds of a room). Rooms out of
   sight are re-hung as their scores arrive; a room you are in (or looking into) waits until
   you look away, while the scoring goes on.
4. **The atrium** takes the best landscape-shaped photo of four different rooms.

Vision's scores are cached per photo (`~/Library/Application Support/Atrium/cache/scores-v1.bin`),
so later launches hang the final selection at once and only new photos are scored.

## Privacy

Atrium reads your library through the system's Photos permission and keeps everything on this
Mac: it makes no network requests of its own (iCloud downloads are the system's, for pictures you
step up to). Places on the placards come from a gazetteer shipped in the app (`assets/places.json`,
Natural Earth, public domain), looked up offline. Logs hold counts and timings only. The only
thing written to disk is the score cache above.

## How it is drawn

three.js r187 (`WebGPURenderer`, TSL node materials, `RenderPipeline`) on the ThreeRT runtime.

- **Light, solved rather than baked.** Every surface computes its light in the shader:
  - the exact irradiance from its room's laylight or skylight (Lambert's polygon formula for a
    rectangle light);
  - for the galleries beside the atrium, the bright doorway as a second, vertical light;
  - the sun through the skylight's beams. Its shadows are depth-correct (a beam of depth d
    shadows wider at a slant), with penumbras that widen with distance;
  - room-corner occlusion that knows where the doorways are.

  So there are no lightmaps to ship, and any arrangement of pictures is lit the same way
  (`light.ts`).
- **Light shafts.** The atrium's air is a volume drawn from inside. Each pixel marches its view
  ray through the same sun test, with forward (Henyey-Greenstein) scattering (`shafts.ts`).
- **Reflections.** One planar reflection serves every floor, since they share y = 0. Polished
  stone reads it sharp; waxed oak reads a blurred mip. Each picture's glass shows the room's
  light rectangle, mirrored exactly, with Fresnel.
- **Post.** Bloom on what is bright (the sun patch, the sky), NeutralToneMapping (it keeps
  photos' colours), 4× MSAA.
- **Pictures.** One shared material draws every picture, with its texture, UV rectangle and
  crossfade per object, so one shader serves them all. They stream in tiers by proximity:
  - every hung photo at once from one 128 px atlas;
  - 640 px for what is near or in view;
  - up to 1600 px for what you stand in front of, from what the Mac keeps (the original, or its ~768 px preview when the original lives in iCloud);
  - the full picture for the one you step up to.

  Uploads happen in the frame's spare time (`renderer.initTexture`) within a time budget, the
  full tier only when you stand still. Textures far away are released.
- **Resolution governor.** If frames start missing the display while you move (a busy GPU, a big
  display), the 3D pass draws at a lower resolution, down to 0.7; the overlay stays sharp. After
  600 frames of motion with hardly a miss it steps back up.
- **Rendering.** Whole rooms drop out when no doorway shows them (portal visibility). Frames are
  drawn only while something moves or changes. Behind the title card every pipeline compiles,
  every placard is painted and uploaded, and one whole frame is drawn off screen, so the first
  frame you see costs no more than the rest (on a real library it had cost 60 ms). Placards of a
  room re-hung later are painted a few at a time within a frame's budget.

## Build, run, test

```sh
node build.mjs atrium --app --release          # → out/Atrium.app (signed for the Photos permission)
open out/Atrium.app                            # your library (asks once)
out/Atrium.app/Contents/MacOS/atrium --scene demo                 # the demo museum, no permission needed
```

Scenes (`--scene a,b`): `demo` (the painted library), `tour` (start the tour), `pace` (walk the
ring without stopping), `quit=<s>`, `card=welcome|denied|empty` (the access screens), `trace`
(slow frames in the log, and the frames' JS time summed up at `quit`), `nowarm` (the old start,
for comparison: placards painted and the first frame's work done as rooms come into view).

Headless tests on the demo library, run from the repository root (exit code 0 = pass):

```sh
A=out/Atrium.app/Contents/MacOS/atrium
$A --headless 640x400@1  --scene demo      --test $PWD/apps/atrium/tests/check.js            # every photo once, frames on solid wall, no overlaps
$A --headless 1280x800@2 --scene demo      --test $PWD/apps/atrium/tests/rest.js             # no frames at rest
$A --headless 1280x800@2 --scene demo      --test $PWD/apps/atrium/tests/input.js            # scroll / keys / drag walk and look, and stop
$A --headless 1280x800@2 --scene demo,tour --test $PWD/apps/atrium/tests/tour.js --timeout 120  # the tour, a Live Photo plays
$A --headless 640x400@1  --scene demo      --test $PWD/apps/atrium/tests/swap.js             # one library taken down, another hung (access arriving)
$A --headless 1440x900@2 --scene demo      --test $PWD/apps/atrium/tests/shots.js --timeout 160 # PNGs in out/atrium-shots/
$A --scene demo,pace,stress=14 --test $PWD/apps/atrium/tests/governor.js --timeout 60      # in a window: resolution drops under load, comes back
```

On your own library (it needs the Photos permission, so through LaunchServices). The logs hold
counts and timings only (per room: candidates, how many Vision scored and how long it took, how
many were chosen, with people, and left out as utility pictures or near-duplicates). Screenshots
go to `/tmp/atrium-library/`: they show your photos, so delete them after looking.

```sh
# the first hang, curation, the hang's invariants, the atrium's picture, an iCloud-only original, a Live Photo
open -W -n out/Atrium.app --stdout /tmp/atrium-lib.out --stderr /tmp/atrium-lib.err \
  --args --headless 1440x900@2 --test $PWD/apps/atrium/tests/library.js --timeout 1500
# the demo is up, then access comes: the library replaces it
open -W -n out/Atrium.app --stdout /tmp/atrium-swap.out --stderr /tmp/atrium-swap.err \
  --args --headless 1280x800@2 --scene demo --test $PWD/apps/atrium/tests/library-swap.js --timeout 300
```

On a library of about 50,000 photos (with three other apps scoring at the same time): the museum is hung
3.5–6 s after launch (reading the albums takes 2–3.6 s of that), Vision scores about 1,700
candidates in 29 s on the first launch, and the final hang is up 33 s after the scoring begins.
Later launches hang the final selection at once from the cache.

Frame pacing, in a window (about 14 s; the JSON has `interval_ms` percentiles and `missed_vsyncs`):

```sh
$A --scene demo,pace,quit=14 --stats-json $PWD/out/atrium-pace.json
open -W -n out/Atrium.app --args --scene pace,quit=14 --stats-json $PWD/out/atrium-pace-library.json
```

A video (offline, on the host's virtual 60 fps clock; nothing shows on the screen):
`tests/rec/museum.js` walks across the atrium to its best picture, through a doorway to the
best-ranked Live Photo of a gallery nearby, and back to the title. The pictures are the
curation's choice, so the same script records your own library, privately, through the bundle.

```sh
node tools/record.mjs atrium --scene demo   # the demo → out/recordings/atrium/museum.mp4 (1920×1200, ~28 s)
node tools/record.mjs atrium --bundle --out out/recordings-private/atrium   # your library: keep it to yourself
```

`pace` walks once round the atrium (sun, shafts, bronze, reflections) and on round the ring
without stopping. On an M3 Max at 120 Hz, a 1280×800 window and the demo library: p50 8.3 ms,
p95 9.3–9.5 ms, p99 9.6–9.8 ms, 3–8 missed vsyncs in ~1,520 frames. The same at 1512×945
(the size of full screen on a 14" display). Headless, uncapped: 5–6 ms per frame (CPU and GPU).

## Files

| | |
|---|---|
| `app/main.ts` | boot, frames on demand, input, focus and tour |
| `app/plan.ts` | the building as numbers: cells, rooms, walls, doorways |
| `app/light.ts` | the analytic light (TSL) and its CPU twin |
| `app/architecture.ts` | geometry and surfaces, floor reflection |
| `app/shafts.ts` | light shafts |
| `app/curate.ts` | rooms, candidates, Vision ranking, score cache |
| `app/hang.ts` | which pictures fit and where they hang |
| `app/pictures.ts` | frames, the picture material, tiered streaming |
| `app/walk.ts` | walking, glides along doorway paths, portal visibility |
| `app/labels.ts`, `app/places.ts` | placards and room titles, offline places |
| `app/live.ts` | Live Photos |
| `app/hud.ts`, `app/i18n.ts` | overlay, the mark, English and Chinese |
| `app/source.ts` | the library or the demo library |
| `brand/icon.svg` | the icon master (`icon-1024.png` is its render) |
| `tools/places.py` | builds `assets/places.json` from Natural Earth |

## Credits

- Place names: [Natural Earth](https://www.naturalearthdata.com) 1:10m populated places and
  1:110m countries, public domain.
- The icon, the mark, the building and the demo pictures are original to this app.
