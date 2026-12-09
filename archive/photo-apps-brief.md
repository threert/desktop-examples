<!-- The brief the lead session gave the four app sessions (2026-12-08), kept for the record; library figures rounded. -->
# Photo apps: brief shared by the four app sessions

The user asked for four independent,
native macOS apps, each built on one shared "ThreeRT OS" photo-library capability, each with its own
brand name and logo, each polished until it is silky smooth (丝滑), each as small as possible (well under
10 MB), all using the full three.js r187 (not a lite renderer). The lead session built the shared
pieces; you own ONE app end to end.

## Where things are
- Your worktree: wt/examples-<id> (repo threert/examples, branch feat/<id>, based on
  feat/photos). Your app: apps/<id>/ (app.json, app/main.ts = the page, targets/desktop = the binary,
  tsconfig.json). Work and commit only there (small, clear commits; end messages with
  "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"). Do not push; the lead merges.
- Shared code you build on (owned by the lead; don't edit it in your branch unless a fix is tiny and
  isolated, and then say so in your report):
  - vendor/ThreeRT/runtime/js/photos.ts — the `ThreeRT.os.photos` API (read it fully: library columns,
    flags, select(), albums, image, thumbnail, atlas, depth + mattes, live / video frames, metadata,
    analyze with Vision features). Native side: vendor/ThreeRT/runtime/crates/os/src/photos.m.
  - packages/shell/index.ts — the app-window bridge: `desktop` (info, setFps, setCursor, setFullscreen,
    readCache/writeCache for binary caches in the app's data dir, config), `onInput` (move, down/up,
    wheel with trackpad phase, pinch, twist, smartzoom, key/keyup with mods, focus, visibility),
    `canvas`, `photos`, `standardKeys()`.
  - hosts/desktop — app windows (`run_app`): transparent title bar over the scene, resizable, full
    screen, Dock icon, menu; frames follow the display link (120 Hz on the built-in ProMotion screen)
    while the page has a requestAnimationFrame pending, and stop when it has none.
  - build.mjs: `node build.mjs <id> --app --release` → out/<Name>.app, printing MiB on disk and zipped.
    app.json "icon": a 1024 px PNG path → AppIcon.icns. Signing is automatic ("sign": "development").
  - tools/photos-api-check.js — exercises every photo call; measured on the user's library (M3 Max):
    a library of about 50,000 assets in 0.8–1.4 s (tens of thousands of photos, about half located,
    some 1.5k portrait and 4.5k Live; dozens of albums); atlas of 4,096 thumbnails at
    64 px 150 ms, every photo at 16 px in one 4096×2304 atlas 1.6 s; image 4032×3024 from iCloud
    0.9 s (most originals live only in iCloud, previews are local); depth 576×768 + mattes
    1512×2016 0.13 s (1 s when it downloads); Live Photo 33 frames 0.4 s; analyze ≈13 ms/photo with
    every feature, featurePrint (dim 768) ≈3.4 ms/photo, colour ≈0.75 ms/photo. No API call caches
    to disk: cache what you compute (desktop.writeCache) keyed by ids + modified time.
- Bundle ids are fixed (dev.threert.<id>): the user grants Photos access per bundle id + signing
  identity. Never change the bundle id or the signing.

## Running with photo access
- Launch through LaunchServices, or the app gets no photo access (the shell you run in has none):
  `open -W -n out/<Name>.app --stdout <log> --stderr <log> --args <flags>`.
- Headless (tests, screenshots): `--headless 1440x900@2 --test <ABSOLUTE path>.js --timeout 300`.
  In a test: `__native.sys.shot(path)` writes a PNG of the next frame, `__native.sys.exit(code)`.
  `--scene <name>` reaches the page as desktop.info().scene (use it for autoplay/demo modes).
- Windowed runs open a real window on the user's screen: keep them short and few. NEVER synthesize
  mouse/keyboard input (the user is working on this Mac); drive interaction from the page itself
  (autoplay scenes) instead.
- Pacing: run windowed with `--stats-json <path>` and an autoplay scene that moves the camera for
  ~10 s then calls desktop.quit(); the JSON has interval_ms p50/p95/p99/max, long_frames (> 1.5×
  the display period), frame_js_ms, ttff_ms.
- If `photos.access()` is still "notDetermined", the user has not answered the permission prompt
  yet: work on everything else and check again later. Do not trigger prompts in a loop.

## Privacy (strict)
- The library is the user's personal photos (family, children, chats, places). Screenshots and logs
  you make stay under out/ (gitignored) for your own review. Never commit photo pixels, asset ids,
  album titles, place names or coordinates from the library; never upload them (no Lody uploads,
  no web requests carrying them). Logs: counts and timings only.
- No network requests with the user's data at all (no online geocoding, no analytics). Assets the
  app ships must be original or clearly licensed (public domain / CC0 / CC BY with credit in the
  README); record their source.
- README images must not show the real library: give the app a synthetic library mode (e.g.
  `--scene demo`, generated images) for README renders, or ship no images.

## Quality bar
- Full three.js r187: `import * as THREE from "three/webgpu"` (+ "three/tsl", addons as needed).
- Silky: 120 Hz on the built-in display during motion (p95 interval ≤ ~1.1× period, long_frames ≈ 0),
  inertial trackpad/mouse control (scroll, pinch, drag), smooth transitions, no hitches while pictures
  stream in (budget uploads per frame, recycle textures, avoid big synchronous work and GC spikes),
  something beautiful on screen within ~300 ms of launch (placeholders from a tiny atlas, then refine),
  correct resize and full screen (F / ⌃⌘F), and no frames at rest (stop the rAF loop when nothing moves).
- Handles: access denied (a clear screen pointing to System Settings › Privacy & Security › Photos),
  an empty library, iCloud downloads (progress, never block the frame).
- Size: report out/<Name>.app on disk and zipped with a breakdown (binary, runtime.js, app.js, assets);
  the skeleton is 4.5 MiB on disk / 1.9 MiB zipped with all of three.js. Stay ≤ 10 MB; smaller is better.
- Brand: an original name (working name below; you may propose a clearly better original one: no "RT"
  in it, no clash with a well-known product; the bundle id stays) and an original logo: an SVG master
  plus a 1024 px app icon following macOS icon conventions (rounded square ≈824/1024 with margin and a
  soft shadow), wired through app.json "icon". Carry the identity into the app (palette, type, splash).
  UI text follows the system locale (desktop.info().locale): Chinese for zh, English otherwise.
- Other sessions build the other three apps on this Mac at the same time: GPU/CPU numbers fluctuate,
  compare A/B within your own runs. Your cargo target dir is your worktree's.

## Report (your final message)
What you built (the experience, controls), brand + logo (file paths), sizes, pacing numbers, test
commands, known gaps, and any request for the shared API/host (be specific). Paths to local screenshots
are fine; never paste photo content.
