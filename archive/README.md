# DEPRECATED: the photo apps (Myriad, Diorama, Meridian, Atrium) and `ThreeRT.os.photos`

> **Deprecated, not to be merged (已废弃，不合并).** Kept as a record only. The four apps did not
> turn out well enough as demos and are not maintained. Nothing here ships.

Four native macOS apps that showed a person's own Photos library in three.js r187 (WebGPURenderer) on
ThreeRT, each built on one shared runtime capability:

| App | Bundle id | Idea |
|---|---|---|
| `apps/myriad` (Myriad 万象) | dev.threert.myriad | the whole library as one galaxy of thumbnails, with lenses (seasons, places, colour, people, favourites) |
| `apps/diorama` (Diorama 景深) | dev.threert.diorama | Portrait photos as layered paper-cut stages from their depth maps and mattes; Live Photos play inside |
| `apps/meridian` (Meridian 经纬) | dev.threert.meridian | photos on a globe: places, trips found from GPS and time, journey and trip replay |
| `apps/atrium` (Atrium 光庭) | dev.threert.atrium | a sunlit museum with a gallery per year, curated by Vision aesthetics |

Each has a synthetic library (`--scene demo`, pictures painted in code) for tests, README images and
recordings; nothing in this tree comes from anyone's real photos.

## What else is here

- `hosts/desktop`: app windows (`run_app`: transparent title bar, full screen, Dock icon), frames on
  the display link (CVDisplayLink), `--stats-json` pacing (display-link beats, missed vsyncs, frame JS
  time), `--record <out.mp4>` (offline, on a virtual 60 fps clock, frames piped to ffmpeg; pauses
  kept), caches in the app's data dir. `tools/record.mjs` (`--scene`, `--bundle` to record through the
  .app so its own permissions apply). `build.mjs`: app icons, development signing, zipped size.
- `packages/shell`: the app-window bridge (input incl. trackpad phases, pinch, keys; desktop calls).
- `tools/photos-api-check.js`, `tools/photos-access.js`: exercise every photo call.
- `archive/threert-os-photos.patch`: the ThreeRT runtime side, never merged into meshy-dev/ThreeRT:
  `runtime/crates/os` feature `photos` (`photos.m` over PhotoKit, AVFoundation, Core Image and Vision;
  `photos.rs`), `runtime/js/photos.ts` (`ThreeRT.os.photos`: library columns, albums, image with iCloud
  progress, thumbnail, atlas, depth + mattes, Live/video frames, metadata, analyze, watchAccess),
  `docs/OS-PHOTOS.md`, tests, and a fast path for 8-bit image uploads in `webgpu/src/image.rs`.
  It applies to meshy-dev/ThreeRT `eb75b5fd5988bd0b07b8308a211f38702ab44056`.
- `archive/photos-probe/main.swift`: the first PhotoKit probe (what a native app can read).
- `archive/photo-apps-brief.md`: the brief the four app sessions worked from.

## Building it again

`vendor/ThreeRT` here points at the same commit as `main` (d12248d), which has no photo support. To
build the apps: check out meshy-dev/ThreeRT `eb75b5f` in `vendor/ThreeRT`, `git apply
archive/threert-os-photos.patch` there, then `node build.mjs <id> --app --release`. The apps ask for
Photos access through their own bundle; launch them with `open`, not from a shell.

## Where it stood (2026-12-09)

- Sizes: 5–8 MiB on disk, 2.4–4.7 MiB zipped per app, all with full three.js r187.
- Verified on a real iCloud library of about 50,000 items (headless, through each app's own grant).
- Windowed pacing on a 120 Hz ProMotion display, real library: Meridian p99 11.4 ms / 0.4 % missed
  vsyncs; Diorama max 14.9 ms / 0.2 % after a per-frame GPU upload budget; Myriad 0.3–0.6 % missed after
  it stopped re-uploading static buffers; Atrium's 61 ms first-frame stall moved behind its title
  (windowed re-measure not done).
- Open issues when it stopped:
  - The host's interval p99 floor is about 10.7 ms on ProMotion even with nothing drawn: late presents
    stretch the interval instead of missing a vsync. Better pacing would need the host to time frames
    differently (e.g. CAMetalDisplayLink).
  - A crash at exit (`JSValueUnprotect` during thread-local teardown) when an `image(onProgress)`
    download is still pending: the progress callbacks' `Persistent`s outlive the JS context.
  - Times are shown in the Mac's time zone (PhotoKit gives no per-photo zone).
