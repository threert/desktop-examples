> **Deprecated, not maintained (已废弃).** Kept as a record; see [archive/README.md](../../archive/README.md).

# Meridian · 经纬

<img src="docs/icon-256.png" width="128" align="right" alt="Meridian icon">

Your photos on the globe, where you took them. A native macOS app on the ThreeRT runtime (full
three.js r187 `WebGPURenderer` on `threert-jsc` + `threert-webgpu`), reading the Photos library
through `ThreeRT.os.photos`. Everything stays on the Mac: there are no network requests at all, and
place names come from a gazetteer shipped inside the app.

![The globe with every journey](docs/hero.jpg)

*All images here are of the built-in demo library (`--scene demo`): made-up places and painted
pictures, no real photos.*

## What it does

- **Places.** Every photo with a location becomes light on the globe: a pool of warm light with a
  pillar standing on it, both growing with the number of photos. Places merge and split
  continuously as you zoom (a cluster hierarchy blended between two levels), from continents down
  to a street corner. The biggest places in view carry their name and count; hovering one shows its
  years.
- **The journey.** The scrubber along the bottom runs from your first photo to today (busy years get
  more room). Move back in time and the places you hadn't been to yet go dark, the great-circle arcs
  between your stays draw themselves up to that day, the globe turns to where you were, and the sun
  lights the Earth as it was at that moment (night photos show the city lights). **Play** replays
  the whole journey: the time runs, and every flight of a few hundred km or more is flown, the globe
  following it out and back (in a steady light: the sun of the moment would flash between day and
  night).
- **A place.** Click one and its photos rise from the ground into a slowly turning helix of cards,
  oldest at the bottom, the newest facing you. Scroll to wind it through time.
- **A photo.** Click a card and the photo grows out of it: the thumbnail at once, Photos' local
  preview a moment later, and the full picture when iCloud has delivered it (a ring fills with the
  download's progress and the caption shows "iCloud n%"), with the date, the place, and Live
  Photos playing once.
- **Trips.** Meridian finds your trips (runs of days photographed away from your home regions) and
  lists them with their places, dates and photo count. **Replay** flies the route: the camera
  settles over each stop, a fan of its photos rises from the ground (Live Photos play on their
  cards), then a comet carries you along the arc to the next stop.
- **Estimated places.** Photos without GPS (a camera without a phone link) take the place of the
  nearest located photo within an hour, or within twelve hours when the photos before and after were
  taken at the same place. They are marked as estimated everywhere: a ring instead of a pool of
  light, a dashed edge on their cards, "estimated location" under the photo.

| | |
|---|---|
| ![A place](docs/place.jpg) | ![A photo](docs/photo.jpg) |
| ![A trip replay](docs/trip.jpg) | ![The journey in 2019](docs/journey.jpg) |

## Controls

| Input | Globe | Open place | Photo | Trip replay |
|---|---|---|---|---|
| drag | turn the globe (with inertia) | turn around the place | | |
| two-finger scroll | pan | wind through time | swipe: next / previous | |
| pinch, ⌘/⌃ + scroll, mouse wheel | zoom about the cursor | wind through time | | |
| rotate (two fingers) | turn the heading | | | |
| scroll over the scrubber | move through time | | | |
| click | open a place | open a photo; empty space goes back | outside it: close | pause |
| space | play / pause the journey | open the photo in focus | close | pause |
| ← → | pan | previous / next | previous / next | previous / next stop |
| T | the Trips list | | | |
| H | fly home | | | |
| esc | back to now | back to the globe | close | stop |
| F, ⌃⌘F | full screen | | | |

The interface follows the system language: Chinese for zh, English otherwise.

## Build and run

```sh
npm install                                   # at the repository root
node build.mjs meridian --app --release       # → out/Meridian.app
open out/Meridian.app                         # asks for Photos access the first time
```

Photo access needs the app launched through LaunchServices (`open`), and the same signature each
build (`"sign": "development"` in `app.json`). Without access Meridian shows a first-run card (a
button asks for access) or, when access was denied, a button that opens System Settings › Privacy &
Security › Photos; it checks again when you come back to the window.

Scenes (`--args --scene <name>`):

| Scene | |
|---|---|
| `demo` | the synthetic library (9.5k photos, ten trips, painted pictures) |
| `demo-big` | a synthetic library the size of a real one (40k photos, 41 trips) |
| `demo-zh`, `demo-en` | the demo in a forced language |
| `welcome`, `denied`, `empty` | the first-run card, the denied card, a library without places |
| `*-autoplay` (`demo-autoplay`, `autoplay`) | a 13 s camera path through every mode, then quit; logs a frame profile |

## Tests

```sh
open -W -n out/Meridian.app --args --headless 1440x900@2 --scene demo \
  --test $PWD/apps/meridian/tests/shots.js --timeout 300      # checks + shots in out/meridian-shots/
open -W -n out/Meridian.app --args --headless 1440x900@2 --scene demo \
  --test $PWD/apps/meridian/tests/readme.js --timeout 120     # the images in docs/
open -W -n out/Meridian.app --args --scene demo-big-autoplay --stats-json $PWD/out/pace.json   # pacing, in a window
```

The video (`tests/rec/tour.js`, ~30 s of the demo library, rendered offline at 60 fps):

```sh
node build.mjs meridian --app --release && node tools/record.mjs meridian --scene demo   # → out/recordings/meridian/tour.mp4
```

`shots.js` checks that the library loads, trips are found, nothing draws at rest, zooming reaches
finer levels, a drag turns the globe, a place opens and its thumbnails load, the way back works and
a trip replays.

## How it works

| File | |
|---|---|
| `app/main.ts` | the modes, input, the frame loop (draws only while something moves) |
| `app/data.ts` | the photo source (`ThreeRT.os.photos` or the demo) and the model: photos in time order, places from GPS or estimated |
| `app/cluster.ts` | the place hierarchy: greedy merging on the sphere in a 3D hash grid, the radius doubling per level |
| `app/journey.ts` | stays (photos within 30 km), moves, home regions (most distinct days), trips |
| `app/earth.ts` | the globe: graded Blue Marble, city lights, an atmosphere computed per view ray (from space or near the ground), graticule, coastlines, stars |
| `app/places.ts` | the places as instanced light pools and pillars, two levels blended in the vertex shader |
| `app/arcs.ts` | the journey as screen-space ribbons on great circles; scrubbing changes one uniform |
| `app/fan.ts`, `app/cards.ts`, `app/thumbs.ts` | an open place's helix, instanced cards, a 4000 px thumbnail cache filled from `photos.atlas` |
| `app/trip.ts`, `app/panel.ts` | trip replay and the Trips list |
| `app/viewer.ts` | the photo |
| `app/timeline.ts`, `app/labels.ts`, `app/ui.ts` | the scrubber, place names, crisp Canvas 2D text on quads |
| `app/demo.ts` | the synthetic library |
| `tools/` | `fetch-sources.sh` + `prepare-assets.py` rebuild `assets/` from the public-domain sources |

Meridian renders straight into the window's sRGB surface in one pass (materials encode sRGB
themselves; no HDR target or output pass). While loading it compiles every material, uploads every
zoom level, the coastlines and a pool of label textures, and warms every font. Canvas text reaches
the GPU through `getImageData` into data textures (drawn upside down, read straight into the
texture's buffer), place names rest during fly-to animations, hover picking looks only at nearby
cells of a per-level grid, and a garbage-collection hint runs once the app is at rest. The page's
per-frame JavaScript stays around 1.1–1.5 ms.

## Size

`out/Meridian.app`: **7.6 MiB on disk, 4.6 MiB zipped**.

| | |
|---|---|
| binary (host, JavaScriptCore bindings, WebGPU) | 3.6 MiB |
| `app.js` (three.js r187 + Meridian) / `runtime.js` | 900 KiB / 129 KiB |
| Earth colour, lights + land mask (AVIF, 4096×2048) | 704 + 322 KiB |
| coastlines and borders (`lines.bin`) | 761 KiB |
| gazetteer (`places.json`, 7,342 places, English and Chinese names) | 309 KiB |
| icon (`AppIcon.icns`) | 930 KiB |

## Pacing

Measured with `--stats-json` in a 1280×800 window on the 120 Hz built-in display (M3 Max, other
apps running). "Present" is the host's interval between `present()` calls, which moves with each
frame's JavaScript time even when the frame still makes its vsync; "vsync" is the interval between
the display-link times the page's frames were for.

| Scene | present p50 / p95 / p99 ms | > 12.5 ms | vsync p95 / p99 ms | frame JS p50 / p95 ms |
|---|---|---|---|---|
| `demo-baseline-autoplay` (the globe turning, nothing else) | 8.23 / 9.94 / 10.8 | 1 of 613 | 9.24 / 10.1 | 1.6 / 2.4 |
| `demo-trip-autoplay` (a 38 s trip replay, Live Photos) | 8.30 / 10.0 / 12.5 | 45 of 4393 | 9.76 / 10.2 | 0.97 / 2.0 |
| `demo-big-autoplay` (every mode in 13 s, 40k photos) | 8.31 / 11.8 / 14.3 | ~60 of 1638 | 9.5 / 10.0 | 1.4 / 5.3 |

At rest it draws nothing. The first frame comes ~250–330 ms after launch.

## Sources and credits

All shipped data is public domain:

- Earth colour: NASA Visible Earth, Blue Marble "land and oceans" (NASA Goddard Space Flight
  Center), via Wikimedia Commons.
- City lights: NASA Earth Observatory, "Earth at Night" 2012 (Suomi NPP VIIRS), via Wikimedia
  Commons.
- Land, lakes, coastlines, country borders, populated places: [Natural Earth](https://www.naturalearthdata.com/)
  1:10m and 1:50m.

The name, the mark (`brand/mark.svg`) and the icon (`brand/icon.svg`, rendered to `brand/icon.png`)
are original: a globe's outline, one golden meridian, and a journey arc lifting off between two lit
places.
