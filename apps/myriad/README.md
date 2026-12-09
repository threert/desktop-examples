> **Deprecated, not maintained (已废弃).** Kept as a record; see [archive/README.md](../../archive/README.md).

# Myriad · 万象

Every photo you have taken, as one galaxy you fly through. A native macOS app on the ThreeRT
runtime: three.js r187 (`WebGPURenderer`, the full library) on the system JavaScriptCore and
wgpu/Metal in one process, reading the photo library through
[`ThreeRT.os.photos`](../../vendor/ThreeRT/runtime/js/photos.ts). Nothing leaves the Mac: no
account, no network, no analytics.

![Myriad: a sample library of 36,440 synthetic photos as a spiral galaxy; diving into an arm; a photo opened](../../docs/myriad.jpg)

*All images here are the app's sample library (`--scene demo`): pictures it generates itself,
never anyone's photos.*

## The galaxy

Each photo (and each video, as fainter dust) is one star, and every star is the photo's own
thumbnail. The layout means something:

- **Time winds outward.** The oldest photo sits at the core and today's at the rim; each year is a
  ring with a dark lane before the next, labelled with its year and how many photos it holds.
  Years with more photos get more room.
- **Similar pictures make arms.** Vision feature prints (on this Mac, in the background) are
  projected to 64 dimensions and clustered; the clusters are ordered around the galaxy so that
  neighbouring clusters look alike, split into a few major arms where they differ most, and
  twisted into spirals. Sunsets run along one arm from 2017 to today, plates of food along
  another, documents along a third. Before Vision has seen anything (the first launch), the same
  is done with each thumbnail's 4×4 colour layout, so colour arms appear within seconds; when the
  feature prints are in, the stars glide to their places.
- **Better pictures shine a little brighter.** Vision's aesthetics score sizes each star.

Far away a star is a point of its photo's average colour; as you approach it resolves into its
16 px, then 64 px, then 256 px thumbnail, streamed by size on screen. Click it and it unfolds to
fill the window at full resolution (downloaded from iCloud when that is where the original
lives); Live Photos play once, videos loop. Escape or a click folds it back into its star, and you
are exactly where you were.

## Lenses

![Seasons, Colour, Places and People](../../docs/myriad-lenses.jpg)

| Lens | Key | The stars rearrange into |
|---|---|---|
| Galaxy | 1 | time outward, similarity around (above) |
| Seasons | 2 | one turn of a spiral per year, January at the top: summers line up, trips stand out |
| Places | 3 | your own map: every place you photographed is a ball of its photos at its longitude and latitude, over a faint graticule (no basemap: your photos draw the coastlines); photos without a place make a faint halo |
| Colour | 4 | a colour solid: hue around, saturation outward, lightness up |
| People | 5 | two galaxies: photos with people (Vision faces) and scenery; it fills in as faces are found |
| ★ Favourites | 6 | the galaxy with only your favourites lit |

Every change of lens is a glide: the layout is computed over a few frames, then each star sweeps
around the axis to its new place, inner stars first.

## Flying

| Input | Does |
|---|---|
| drag | turn the galaxy (keeps turning when you let go) |
| two fingers (trackpad) | move across it; macOS's own momentum carries on |
| pinch, mouse wheel, ⌘/⌥ + scroll | dive toward the point under the pointer (with inertia) |
| rotate (trackpad) | twist |
| double click / two-finger double tap | dive toward that point |
| click a star | open the photo; **←** **→** the next photo in time, **space** replays a Live Photo, **esc** or a click returns |
| **1**–**6** | lenses |
| **R** | back to the whole view |
| **space** | a slow tour (any input ends it) |
| arrows, **+** **−** | turn and dive from the keyboard |
| **F**, ⌃⌘F | full screen |

Frames are drawn only while something moves (up to 120 Hz on a ProMotion display); at rest the
app draws nothing. While a video plays alone the frame rate drops to 30.

## Your library, and privacy

The first launch shows what Myriad is and asks for access with the system's dialog; if access is
denied it says where to allow it and opens that pane (System Settings › Privacy & Security ›
Photos). An empty
library gets its own screen. Behind all three lies a faint sample galaxy.

What Myriad learns stays in its own cache on this Mac
(`~/Library/Application Support/Myriad/cache`): `galaxy.bin` (each star's id, time, place,
colours, similarity vector, faces and aesthetics scores; about 200 bytes a photo) and `atlas-<n>.jpg`
(the 16 px atlas in strips). With them the next launch draws the whole galaxy before the library
has been read; photos added since are fetched, analysed and glide in. Logs print counts and times
only.

## How it is built

| File | What it does |
|---|---|
| [`app/stars.ts`](app/stars.ts) | one instanced quad per photo, drawn twice: an opaque thumbnail with rounded corners (alpha-to-coverage under 4× MSAA) and an additive glow, which is all you see of a far star. Each instance holds where it was, where it goes and a delay; the vertex shader eases between them around the galaxy's axis, so changing lenses costs no CPU per frame |
| [`app/pools.ts`](app/pools.ts) | three texture pools: every photo at 16 px in one 4096² atlas (its mip 4 is each photo's mean colour), 4,096 slots of 64 px and 256 of 256 px. Pictures arrive as atlases from `photos.atlas()` and are copied cell by cell with `copyExternalImageToTexture` within a time budget per frame; slots are recycled least-recently-wanted first; a survey every few frames measures each star's size on screen and asks for the biggest missing ones |
| [`app/galaxy.ts`](app/galaxy.ts) | the data: the cache, the library snapshot, new and changed photos, the 16 px atlas, colours (read back from the GPU's own mip 2: 4×4 texels per photo), Vision in a spread-out order |
| [`app/embed.ts`](app/embed.ts) | similarity: a fixed random projection (768 → 64), k-means, the ring order (nearest neighbour + 2-opt), arcs and arms |
| [`app/layout.ts`](app/layout.ts) | the six lenses |
| [`app/coop.ts`](app/coop.ts) | everything long (k-means, layouts, storing analyses) is a generator that yields after ~0.7 ms; frames run it within a budget |
| [`app/camera.ts`](app/camera.ts), [`app/viewer.ts`](app/viewer.ts), [`app/hud.ts`](app/hud.ts) | flying, the photo view, the overlay (Canvas 2D text in the system font) |
| [`app/source.ts`](app/source.ts) | the library behind one interface: the user's (`ThreeRT.os.photos`) or the sample one |
| [`app/mark.ts`](app/mark.ts), [`app/brand.ts`](app/brand.ts) | the mark, palette and words (Chinese when the system language is) |

## How fast

On a real library of about 40,000 photos and videos (M3 Max, headless, three other apps running
Vision at the same time, so the learning times are pessimistic):

| | |
|---|---|
| first launch | the library read in 1.2 s, every 16 px picture in 1.1 s, colour arms on screen after ~7 s |
| first-run learning | feature prints and faces ~3 min, aesthetics ~4 min more, all in the background |
| later launches | the cached galaxy in 0.06 s, its colours 0.2 s after launch |
| opening a photo | the best local picture in ~50 ms, the original from iCloud in 0.5–2.5 s with a ring; Live Photos play after ~1.5–3 s |
| pacing, `--scene tour` in a window (12 s at 120 Hz, ProMotion, alone) | missed vsyncs 0.3–0.6 %, interval p50 8.3–8.4 ms, p99 11.1–11.9 ms (the same tour with no stars drawn: p99 10.7 ms); frame JS p50 ~1.8 ms, p95 ~4.5 ms |

The rest was measured on the sample library (`--scene demo`, 36,440 generated photos and videos),
other GPU work running alongside.

| | |
|---|---|
| first frame | ~0.25 s (it draws every overlay and compiles every pipeline once, so no later frame has to) |
| first colours | ~0.5 s: the 16 px pictures arrive in slices of 2,560, oldest first, four at a time, so colour sweeps outward from the core |
| colours read back from the GPU | ~10 ms per slice (mip 2 of the 16 px pool: 4×4 texels a photo) |
| later launches | the cached galaxy (16 px JPEG strips + its facts) on screen at once |
| opening a photo | its preview from a one-cell atlas, then the original with a progress ring |
| pacing, `--scene demo-tour` (12 s at 120 Hz) | interval p50 8.3 ms, p95 9.5–9.6 ms, p99 10.2–10.7 ms; 2–4 long frames, worst 17 ms |
| frame JS | p50 ~3 ms, p95 ~6 ms (the sample library paints its own pictures on the page's thread); at rest no frames at all |

## Build, run, test

```sh
node build.mjs myriad --app --release        # → out/Myriad.app
open out/Myriad.app                          # your library (asks once)
open -n out/Myriad.app --args --scene demo   # the sample library
```

Photo access needs the app to be launched by LaunchServices (`open`); headless runs see the sample
library:

```sh
B=target/release/myriad; R="--resources out/myriad --headless 1440x900@2 --scene demo"
$B $R --test $PWD/apps/myriad/tests/shots.js --timeout 300      # walk-through: PNGs in /tmp/myriad-shots
$B $R --fps 1000 --test $PWD/apps/myriad/tests/perf.js          # frame cost per view
$B --resources out/myriad --headless 1600x1000@2 --scene demo --test $PWD/apps/myriad/tests/readme.js --timeout 300
python3 apps/myriad/tools/readme-images.py /tmp/myriad-readme docs      # the README images
```

Pacing (a real window): `--scene tour` (your library) or `--scene demo-tour` flies a scripted
12 s tour and quits; with `--stats-json <file>` the host writes the frame intervals.

```sh
open -W -n out/Myriad.app --args --scene demo-tour --stats-json /tmp/myriad-stats.json
```

A video (offline, on the host's virtual clock: smooth whatever a frame costs; the sample library
only): [`tests/rec/galaxy.js`](tests/rec/galaxy.js) replays the launch, turns the galaxy, pinches into
an arm, opens a Live Photo and glides through the Colour lens, with a drawn pointer.

```sh
node tools/record.mjs myriad --scene demo    # → out/recordings/myriad/galaxy.mp4 (~30 s, 1280×800 @1.5)
```

Scenes: `demo`, `tour`, `demo-tour`, `input`/`demo-input` (a script of synthetic drags, trackpad
scrolls with momentum, pinches, wheel notches, a click on a photo, ← and esc, lens keys, sent through
the app's own input handlers), `first`, `denied`, `empty` (the screens), and flags after a comma:
`zh` / `en` (the language), `shots` (the input script's screenshots), `noglow`, `nomsaa`,
`nostream` (measurements). In `tour` and `input` a watchdog logs any block of the page's thread
and the slowest frames with what they spent.

Your own library in a headless test, once Myriad has been allowed to see it (logs counts and times
only; its screenshots go to `out/real-shots`, which is ignored and stays on the Mac):

```sh
open -W -n out/Myriad.app --stdout /tmp/myriad.log --args --headless 1440x900@2 --test $PWD/apps/myriad/tests/real.js --timeout 600
```

## Brand

**Myriad · 万象** — "the ten thousand things": everything there is, and here, everything you
have seen. The mark is a two-armed spiral galaxy made of small rounded tiles, warm at the core and
cooling toward the rim (`#fff1d6 → #ffc872 → #ff7a6b → #e35cff → #7c6bff → #4fd8e8`) on deep ink
(`#05060d`). It is original, generated from the same tiles the app draws
([`app/mark.ts`](app/mark.ts) → [`tools/logo.ts`](tools/logo.ts) → [`brand/mark.svg`](brand/mark.svg),
[`brand/icon.svg`](brand/icon.svg); [`tools/icon.py`](tools/icon.py) renders the 1024 px
[`brand/icon-1024.png`](brand/icon-1024.png) through WebKit). The app carries it in its splash,
its title, the stars' colours before their pictures arrive and the progress bar. Type is the
system's (SF Pro, PingFang SC).

No third-party assets: the mark, the icon and the sample library's pictures are all generated.

## Size

`out/Myriad.app`: 5.7 MiB on disk, 3.0 MiB zipped — the binary 3.6 MiB, `app.js` 0.9 MiB (all of
three.js and the app), `runtime.js` 0.1 MiB, the icon 1.1 MiB (all ten sizes; `tools/icon.py` smooths
WebKit's gradient dither out of the flat regions, which takes the PNGs down by ~40 %).
