# ThreeRT desktop host vs Electron

Each example runs the identical `app.js` (three.js r187 `WebGPURenderer`, the same scene, the
same frame governor) on two hosts:

* **Native**: `out/<Name>.app`, one process. The system JavaScriptCore with its JIT (the app is
  signed with `com.apple.security.cs.allow-jit`), `threert-webgpu` (`navigator.gpu` over
  wgpu/Metal), the `threert-desktop` host (`../host`).
* **Electron 44.10.2** (Chromium WebGPU/Dawn): `apps/<id>/targets/electron/`, a transparent,
  frameless, always-on-top `BrowserWindow`, the same host bridge over sync IPC,
  `setIgnoreMouseEvents(true, { forward: true })` for click-through.

## Results

Apple M3 Max, macOS 26.6.2, 2026-12-06 23:06–23:39, every run valid (screen awake and unlocked,
no keyboard or mouse input while sampling). Helmets: 3 interleaved runs per scenario (the ASTC
variant 2); Hotline: 2. CPU is percent of one core summed over every process of the app
(median, range in brackets); memory is the summed physical footprint. Lower is better.

### Helmet, lite renderer (apps/helmet)

![Helmet, lite renderer (apps/helmet)](../docs/bench-helmet.png)

| | ThreeRT native | Electron 44 | native vs Electron |
|---|---|---|---|
| on disk | **16.8 MiB** | 302.3 MiB | -94 % |
| processes | **1** | 4 | |
| first frame (median of all launches) | 0.29 s | 0.37 s | -21 % |
| CPU, at rest | 0.00 % (0.00–0.02) | 0.10 % (0.10–0.12) | -97 % |
| CPU, spinning, 60 fps | 13.29 % (12.50–13.49) | 21.73 % (21.60–22.24) | -39 % |
| memory, at rest | 179 MB | 393 MB | -55 % |
| memory, spinning, 60 fps | 593 MB | 806 MB | -26 % |

Re-run on ThreeRT #331 (2026-12-07 00:40, 2 interleaved runs per scenario,
`results/helmet-2026-12-06-16-45-27.json`): at rest 0.00 % / 178 MB vs Electron 0.13 % / 392 MB;
spinning 9.49 % (9.49–9.63) vs 17.18 % (17.18–18.44), **-45 %**; 593 vs 808 MB. Absolute CPU moves
between sessions on this machine (both hosts were lower in this one), so compare within a run.

### Helmet, three.js renderer (apps/helmet-three)

![Helmet, three.js renderer (apps/helmet-three)](../docs/bench-helmet-three.png)

| | ThreeRT native | Electron 44 | native vs Electron |
|---|---|---|---|
| on disk | **7.8 MiB** | 293.3 MiB | -97 % |
| processes | **1** | 4 | |
| first frame (median of all launches) | 0.39 s | 0.41 s | -4 % |
| CPU, at rest | 0.00 % (0.00–0.00) | 0.13 % (0.10–0.19) | -100 % |
| CPU, spinning, 60 fps | 16.84 % (16.76–17.07) | 25.74 % (24.96–25.96) | -35 % |
| memory, at rest | 246 MB | 403 MB | -39 % |
| memory, spinning, 60 fps | 663 MB | 824 MB | -19 % |

### Helmet, lite with ASTC textures (`--scene astc`)

![Helmet, lite with ASTC textures (`--scene astc`)](../docs/bench-helmet-astc.png)

| | ThreeRT native | Electron 44 | native vs Electron |
|---|---|---|---|
| on disk | **16.8 MiB** | 302.3 MiB | -94 % |
| processes | **1** | 4 | |
| first frame (median of all launches) | 0.13 s | 0.33 s | -61 % |
| CPU, at rest | 0.00 % (0.00–0.00) | 0.06 % (0.06–0.08) | -100 % |
| CPU, spinning, 60 fps | 10.71 % (10.71–12.86) | 13.16 % (13.16–18.69) | -19 % |
| memory, at rest | 75 MB | 177 MB | -58 % |
| memory, spinning, 60 fps | 509 MB | 613 MB | -17 % |

### Hotline

![Hotline](../docs/bench-hotline.png)

| | ThreeRT native | Electron 44 | native vs Electron |
|---|---|---|---|
| on disk | **6.0 MiB** | 291.4 MiB | -98 % |
| processes | **1** | 4 | |
| first frame (median of all launches) | 0.71 s | 0.99 s | -29 % |
| CPU, at rest (idle gestures) | 0.81 % (0.81–1.06) | 1.32 % (1.32–1.51) | -39 % |
| CPU, agent working, 30 fps | 18.62 % (18.62–19.27) | 22.83 % (22.83–25.62) | -18 % |
| memory, at rest (idle gestures) | 399 MB | 474 MB | -16 % |
| memory, agent working, 30 fps | 793 MB | 891 MB | -11 % |

**Reading it.**

* **At rest a pet costs nothing natively**: 0.00–0.02 % CPU for both helmets (no frames, no
  timers; the host now skips wake-ups that would draw nothing), against 0.06–0.19 % for
  Electron's four processes. The resting footprint is **55 % smaller** with lite (179 MB vs
  393 MB), 39 % with three.js, 58 % with ASTC textures (75 MB vs 177 MB).
* **While it animates, the native host needs a third less CPU** for the same app.js: −39 % with
  lite (13.3 % vs 21.7 %), −35 % with three.js (16.8 % vs 25.7 %), −18 % for Hotline at work.
* **lite vs three.js, same host:** −21 % CPU spinning (13.3 % vs 16.8 %), −27 % memory at rest
  (179 MB vs 246 MB), a 132 KB app instead of 822 KB — and the same pixels.
* **ASTC** brings the first frame to 0.13 s (Electron 0.33 s) and the helmet to 75 MB at rest.
* **Size and processes:** 6–17 MiB and one process against ~300 MiB and four.
* While spinning, both hosts' footprints grow by ~400 MB (drawables, command-buffer and
  staging pools in the Metal driver) and fall back at rest; this is the driver's, on both.
* Absolute CPU varies between sessions (this run's spin numbers are higher on both hosts than
  the 19:34 run's); compare within a run, where targets alternate.

Earlier runs, before this round's fixes, are in `results/before-fixes/`.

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
   every app (and the bare binary) with `hosts/desktop/App.entitlements`, or the app's own (Hotline adds the microphone).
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
4. **A pet should hear the mouse only over itself.** Transparent pixels must pass clicks to the
   desktop, yet the pet must notice the cursor arriving over a drawn pixel. The host used to
   watch the cursor with an `NSEvent` global monitor while its window ignored the mouse, and a
   global monitor runs for every mouse move anywhere on screen. Now the window has a tracking
   area (mouse-moved, active always): the window server reports moves inside it even while the
   window ignores clicks, and none outside it. The second way to hear every move is to be the
   active app: macOS sends the active app all mouse moves, wherever the cursor is (a bare AppKit
   window: 69 wake-ups in 3 s of moving the mouse elsewhere, 0 when inactive). A click made the
   pet active, and so did launching it; now neither does (the window flag behind a
   non-activating `NSPanel`; the app takes the keyboard only when its page calls
   `desktop.focus()`, as Hotline does on a click). Measured on the helmet, 3 s of moving the mouse
   elsewhere on screen after you have hovered over it: 79 wake-ups and 43 ms of CPU before, 1
   and 0 ms now; after you have clicked or dragged it as well: still 1 and 0 ms. Electron's
   `forward` only sets `acceptsMouseMovedEvents`, which by itself brings a window that ignores the
   mouse no moves at all (checked with a bare AppKit window), and a click activates Electron like
   any app. Runs with user input are flagged in the data.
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
   second while the cursor moved over its window. The runtime now counts the page's pending
   animation-frame callbacks (`rt::frame_pending`, ThreeRT #331); with none, the host skips the
   frame (`DESKTOP_DEBUG=1` logs it).
8. **A destroyed GPU texture kept its memory.** Building a 2048² texture and keeping only its
   lower mips (then destroying it) left the footprint unchanged: Metal kept the released
   texture's pages in the process's pool. Fixed in the runtime (ThreeRT #331): once the GPU is
   done with a destroyed or dropped texture, its pages are marked purgeable — five 2048² textures,
   123 MB → 16 MB after `destroy()`. Decoding at the final size still saves the decode and the
   upload (`--scene tex1024`).
9. **The runtime has a per-frame floor.** A page doing nothing but one uniform write and one MSAA
   pass of five draws costs 5.7–7.0 % of a core at 60 fps in the headless host; the lite helmet
   costs 6.5–7.4 %, three.js 10.9–11.0 %. Below lite, the time is the runtime's (JS-side command
   encoding, the bridge, wgpu, the Metal driver). One gain there is in (ThreeRT #331):
   `writeBuffer` data went through `queue.write_buffer`, which created a Metal buffer for every
   frame's writes and added a command buffer to every submit; a reused staging belt took the
   spinning lite helmet (windowed) from 11.3 % to 10.1 % of a core (7 alternating runs, lower in
   each; main thread −21 % in `sample`). What remains is mostly Metal's own per-frame work:
   creating the render and blit encoders, `nextDrawable`, the kernel submit on Metal's queue
   thread.
10. **Compressed textures cut both memory and start-up.** The helmet's five 2048² maps with mips
    are 112 MB as RGBA8. ASTC 4×4 from the 1024² level down (the top level is almost never
    sampled in a 360-pt window) is 6.7 MB on the GPU and on disk, needs no JPEG decoding, and
    stays within 2 levels of the reference on 97–98 % of the pixels: 75 MB at rest instead of
    178 MB, the first frame after ~60 ms instead of ~225 ms (lite's `--scene astc`).
11. **A resting page never collects its garbage.** JavaScriptCore collects as the page
    allocates; a pet at rest allocates nothing, so its loading garbage (file buffers, decoded
    data) stays. The host now asks for a collection (`rt::collect_garbage`) 3 s after the first
    frame, and the app drops
    its references to file buffers once they are uploaded: −4 MB for the default helmet, the
    rest of the ASTC files for `--scene astc`.
