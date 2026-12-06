# ThreeRT desktop host vs Electron

Each example runs the identical `app.js` (three.js r187 `WebGPURenderer`, the same scene, the
same frame governor) on two hosts:

* **Native**: `out/<Name>.app`, one process. The system JavaScriptCore with its JIT (the app is
  signed with `com.apple.security.cs.allow-jit`), `threert-webgpu` (`navigator.gpu` over
  wgpu/Metal), the `threert-desktop` host (`../host`).
* **Electron 44.10.2** (Chromium WebGPU/Dawn): `examples/<id>/electron/`, a transparent,
  frameless, always-on-top `BrowserWindow`, the same host bridge over sync IPC,
  `setIgnoreMouseEvents(true, { forward: true })` for click-through.

## Results

Apple M3 Max, macOS 26.6.2, 2026-12-06. Helmet: 3 interleaved runs per scenario; Hotline: 2.
CPU is percent of one core summed over every process of the app (median, range in brackets);
memory is the summed physical footprint. Lower is better everywhere.

### Helmet

![Helmet results](../docs/bench-helmet.png)

| | ThreeRT native | Electron 44 | native vs Electron |
|---|---|---|---|
| on disk | **7.8 MiB** | 293.3 MiB | -97 % |
| processes | **1** | 4 | |
| first frame (median of all launches) | 0.72 s (0.65–1.28) | 0.83 s (0.71–2.09) | -13 % |
| CPU, at rest | 0.61 % (0.36–1.17) | 0.14 % (0.09–0.20) | +319 % |
| CPU, spinning, 60 fps | 9.58 % (7.51–11.44) | 11.82 % (8.74–18.63) | -19 % |
| memory, at rest | 486 MB | 398 MB | +22 % |
| memory, spinning, 60 fps | 771 MB | 821 MB | -6 % |

### Hotline

![Hotline results](../docs/bench-hotline.png)

| | ThreeRT native | Electron 44 | native vs Electron |
|---|---|---|---|
| on disk | **6.0 MiB** | 291.4 MiB | -98 % |
| processes | **1** | 4 | |
| first frame (median of all launches) | 2.34 s (2.20–4.29) | 3.19 s (1.85–5.52) | -26 % |
| CPU, at rest (idle gestures) | 1.08 % (1.08–1.32) | 1.44 % (1.44–1.93) | -25 % |
| CPU, agent working, 30 fps | 9.41 % (9.41–9.93) | 13.84 % (13.84–15.13) | -32 % |
| memory, at rest (idle gestures) | 438 MB | 451 MB | -3 % |
| memory, agent working, 30 fps | 829 MB | 883 MB | -6 % |

**Reading it.**

* **Size and processes** are the runtime's clearest win: ~8 MiB and one process against ~290 MiB
  and four.
* **While the pet animates** the native host uses less CPU: −19 % spinning the helmet at 60 fps,
  −32 % with Hotline's agent at work (ranges overlap for the helmet: Electron's spread is wide).
* **First frame** is about the same; both include decoding the helmet's five 2048² JPEGs or
  Hotline's agent probing, and vary by a second between launches.
* **Memory** is a draw while animating; at rest the native helmet holds ~90 MB more. Its GPU
  resources are the same as Electron's GPU process holds (156 MB "graphics" footprint; 75 MB with
  the textures decoded at 1024² instead of 2048²). The extra is ~215 MB of large CPU-heap blocks
  (`MALLOC_LARGE`) that do not depend on the textures: the same with the decoded bitmaps kept or
  closed and at 1024². Where they come from is not traced yet (allocation tracing is next).
* **At rest the helmet's native CPU is higher** (0.61 % vs 0.14 %) — not from drawing: a resting
  helmet requests no frames. In one profile taken while the cursor moved over the pet's window,
  the host acquired Metal drawables for empty frames (about 33 a second) on the click-through
  path (finding 4 below). The host should acquire a drawable only when the page draws, and watch
  the cursor without a global monitor; both are open host work. Hotline at rest, which does draw
  its idle gestures, is lower natively (1.08 % vs 1.44 %).


## How it is measured

`node bench/measure.mjs --app helmet|hotline [--reps 3] [--settle 10] [--duration 30]`

* **Same conditions.** Same window size at the display's 2× scale, same fps cap (the native host's
  frame governor; in Electron a frame-level `requestAnimationFrame` gate in the preload), MSAA on,
  a fresh data directory per run. Targets alternate order every repetition.
* **Scenarios.** Helmet: `idle` (loaded and resting: no frames after the first) and `spin` (the
  showcase spin, a new frame at every one of the 60 fps cap's ticks). Hotline: `idle`
  (connected, nothing to do: the robot's sparse idle gestures are the only frames) and `work` (the
  offline demo agent runs turns back to back: typing robot, streaming text, 30 fps). In bench
  mode the apps ignore input and never take the mouse, so the user can keep working.
* **Metrics.** `top -l N -s 1` over each app's whole process tree (Electron: main, GPU, renderer
  and network/utility helpers): CPU (percent of one core), MEM (physical footprint). 10–12 s
  settle, then 30 one-second samples (the first, delta-less sample dropped). Medians over the
  repetitions, ranges in brackets. First frame = launch → the page's first rendered frame (its
  `console.log` stamp). Disk = `du` of what ships (Electron: `Electron.app` + the same resources +
  the baseline's files).
* **Validity.** macOS occludes windows while the screen sleeps or is locked, and both hosts stop
  drawing; such runs are marked invalid and left out. Each run also records whether there was
  keyboard or mouse input while it was sampled (`userInput`), see the click-through note below.
* **Not measured.** GPU time and package power need `powermetrics` (root). Both hosts draw the
  same frames with the same shaders; Chromium adds a compositor pass for the transparent window.

Raw data: `results/*.json`.

## Findings along the way

1. **JavaScriptCore JITs only with `allow-jit`.** Ad-hoc signed without it, JSC stays in its
   interpreter: three.js's per-frame submit took 2.75 ms instead of 0.62 ms. `build.mjs` signs
   every app (and the bare binary) with its `<Name>.entitlements`.
2. **three.js r187's `WebGPURenderer.render()` starts a `requestAnimationFrame` loop that never
   stops.** A page that renders on demand still wakes every vsync. Both apps stop it after each
   render (`renderer._animation.stop()`); its bookkeeping already ran inside `render()`.
3. **An fps cap must keep `cancelAnimationFrame` working.** The first Electron baseline capped
   rAF by wrapping each callback in its own re-requesting `tick`: the id three got back went stale
   as soon as a frame was deferred, so three could not stop its loop, and the loop, always first in
   the frame's callback list, claimed every frame the cap allowed. The app's own frames never ran
   (the helmet never drew in Electron) or ran late. The preload now gates whole frames: callbacks
   queue, a due frame runs all of them, ids stay valid. (Hotline's 2026-12-05 Electron numbers
   were taken with the old cap.)
4. **Click-through costs a little while the mouse moves.** Transparent pixels must pass clicks to
   the desktop, yet the pet must notice the cursor arriving over a drawn pixel. The native host
   ignores mouse events on its window and, only while it does, watches the cursor with an
   `NSEvent` global monitor (no polling; nothing fires while the mouse is still). A global monitor
   is called for every mouse move anywhere on screen, so the native host wakes while you move the
   mouse elsewhere. Electron's `forward` sets only
   `acceptsMouseMovedEvents` on the window (no global monitor), so mouse moves elsewhere do not
   wake it. Runs with user input are flagged in the data.
5. **Memory is mostly the GPU driver's** — once the malloc cache below is out of the way.
   The lite helmet's 182 MB at rest is 146 MB of Metal allocations: five 2048² textures with mips
   (112 MB), the MSAA/HDR targets (~29 MB), the environment (4 MB). Both hosts hold the same GPU
   resources for the same app; Electron adds its renderer, main and helper processes on top.
6. **macOS malloc keeps freed large blocks.** Loading a 2048² texture passes through 16 MB
   buffers (the decoded image, its upload copy); freed, they stayed in malloc's large cache,
   dirty: ~210 MB of the helmet's resting footprint held nothing (`vmmap` shows the regions
   "empty"). `malloc_zone_pressure_relief` does not release them; `MallocLargeCache=0` does, and
   it only works from process start. The host now restarts itself once with it (the app bundles
   also set it in `LSEnvironment`): the lite helmet at rest went from 400 MB to 182 MB, the
   three.js helmet from 488 MB to 246 MB.
7. **Wake-ups that draw nothing should not cost a drawable.** The host used to acquire a
   `CAMetalLayer` drawable whenever anything asked for a frame — a redraw request, an occlusion
   change, a frame the page then cancelled — and a resting pet was seen doing that ~33 times a
   second while the cursor moved over its window. A prelude now counts the page's pending
   animation-frame callbacks; with none, the host skips the frame (`DESKTOP_DEBUG=1` logs it).
8. **A destroyed GPU texture keeps its memory in this runtime.** Building a 2048² texture and
   keeping only its lower mips (then destroying it) left the footprint unchanged; decoding at the
   final size is the way (`--scene tex1024`). To fix in the runtime (wgpu/Metal), not the app.
9. **The runtime has a per-frame floor.** A page doing nothing but one uniform write and one MSAA
   pass of five draws costs 5.7–7.0 % of a core at 60 fps in the headless host; the lite helmet
   costs 6.5–7.4 %, three.js 10.9–11.0 %. Below lite, the time is the runtime's (JS-side command
   encoding, the bridge, wgpu, the Metal driver): that is where the next gains are.
10. **Compressed textures cut both memory and start-up.** The helmet's five 2048² maps with mips
    are 112 MB as RGBA8. ASTC 4×4 from the 1024² level down (the top level is almost never
    sampled in a 360-pt window) is 6.7 MB on the GPU and on disk, needs no JPEG decoding, and
    stays within 2 levels of the reference on 97–98 % of the pixels: 75 MB at rest instead of
    178 MB, the first frame after ~60 ms instead of ~225 ms (lite's `--scene astc`).
11. **A resting page never collects its garbage.** JavaScriptCore collects as the page
    allocates; a pet at rest allocates nothing, so its loading garbage (file buffers, decoded
    data) stays. The host now asks for a collection 3 s after the first frame, and the app drops
    its references to file buffers once they are uploaded: −4 MB for the default helmet, the
    rest of the ASTC files for `--scene astc`.
