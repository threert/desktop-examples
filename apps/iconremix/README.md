# ThreeRT Icon Remix

An interactive screensaver made of the apps on your Mac, running on the ThreeRT native runtime
(three.js `WebGPURenderer` on `threert-jsc` + `threert-webgpu`, in one 3.4 MiB native process). It
is also the first app built on [`ThreeRT.os`](https://github.com/meshy-dev/ThreeRT/blob/main/docs/OS-ASSETS.md), the runtime's API for the
host OS's own assets.

It starts the way a screensaver does. Your screen goes dim, your apps rise out of it in a
Launchpad grid, and then they drift apart in zero gravity, slowly, at 30 fps. Unlike a screensaver,
touching it does not end it:

| You do | It does |
|---|---|
| move the mouse | the icons part around the cursor; a small bar appears |
| drag an icon | you hold it; let go mid-swipe to throw it |
| click empty space | a ripple pushes the icons away |
| **B**, or "Blast" | every app pours into one heap at the bottom of the screen; it settles, glows from inside, and goes off: a flash, shock rings, sparks, a moment of slow motion, and every icon flies, bounces off the screen's edges and rains back down. Click (or space) to set off a blast at the pointer, any time; move the pointer through the heap to shove it. Left alone, it gathers the icons into a heap again and blows it up again |
| **K**, or "Knock 'em down" | your Dock and running apps become a fairground can stack on a shelf. Click to throw chrome balls; a brick that leaves the shelf goes *poof* (the Dock's own sound) |
| **H**, any arrow key, or "Hop" | a platformer whose ground is your apps. You play the macOS pointer. The level runs from your Dock through each App Store category on the Mac, and its first stretch is your actual desktop: each open window's top edge is a ledge made of its own app's icon. Collect stars, bounce off Games, cross utilities that crumble, and finish by jumping into the Trash (Finder's "move to trash" sound) |
| **esc** | from a game, back to Drift; from Drift, leave |

After a minute without input a game settles back into Drift (Blast, a show of its own, keeps
going). Running apps glow from within. The
backdrop and every reflection come from your desktop picture, and the trim takes your accent
colour.

## What it takes from the OS

All of it comes through `ThreeRT.os`, and the app never checks which platform it runs on:

| Asset | Used for |
|---|---|
| `apps()` + `iconAtlas()` | every tile and brick (one 2304×2112 atlas for 126 apps, one material) |
| `dock()`, `running()` | the order of the bricks, Hop's first stretch, the glow |
| App Store categories (`apps()[].category`) | Hop's stretches ("Developer Tools", "Productivity"...) |
| `windows()` + `screens()` | Hop's "Your desktop" stretch |
| `wallpaper()` | the backdrop and a prefiltered environment, so the clear-coat reflects your desktop |
| `capture()` (only if Screen Recording is already allowed; it never asks) | the opening: your screen as it was, taken before the saver draws anything, dissolving; Hop's window ledges hang a still of their window |
| `appearance()` | the accent rim light, the shelf's lip, the bar; dark or light shelf |
| `system:trash`, `system:trash-full`, `symbol:star.fill`, `symbol:bolt.fill` | Hop's goal, stars and springs |
| `sounds()` / `playSound()` | Pop, Tink, Bottle, Funk, Basso, Hero, Purr, `system/Grab`, `dock/poof item off dock`, `finder/move to trash` |
| `idleSeconds()` | `--idle`: start as a real screensaver |

Physics in Drift, Knock and Blast is Rapier (its WebAssembly build, run by the system
JavaScriptCore). Hop uses its own tile collision.

## Blast

The screen becomes a glass box. Its bottom edge is the ground; its sides and top are walls laid
along the camera's frustum, so an icon that touches one touches the edge of the screen. The apps
rise out of the desktop in a Launchpad grid and hop out of it one after another, outer columns
first, each on a ballistic arc aimed at the top of the heap as it is so far. Rapier stacks them
(box colliders: their contacts are steady enough for a heap to fall asleep; the squircle's corners
are nearly square anyway). When almost nothing moves, the heap is put to sleep and waits a beat
while its core heats up, the icons near it glowing ember; it shivers, and the core goes off. Every
icon gets an outward, upward kick that falls off with distance and varies a lot (a few fly much
harder, some barely move), and a spin. The first tenth of a second runs at full speed, then the
world slows to 0.3× for a breath and speeds back up. Gravity is lighter and the air thicker for a
few seconds, so they hang, bounce off the walls and the ceiling, and flutter down. The flash, the
fireball and the two shock rings (one facing you, one along the floor) run on real time; the
sparks fly with the icons. When they have come to rest they are put to sleep (the step then costs
0.1 ms), and after a few seconds they are gathered into a heap again.

Everything steps at a fixed 1/120 s and is drawn interpolated between the last two steps, and every
random choice comes from the seed, so `--seed <n>` replays a run exactly (the pour, the heap, the
blast); without it each launch draws its own. The icons are one `InstancedMesh` (one draw call; the
atlas cell and the glow are per-instance attributes read by a node material), and so are the 680
sparks. It asks for 120 frames per second while anything moves and drops to 30 at rest.

## Build and run

```sh
npm install                                         # at the repository root (three, esbuild, rapier)
node build.mjs iconremix --app --release            # → out/IconRemix.app (6.4 MiB: binary + JS)
open out/IconRemix.app                              # covers the main screen; esc leaves
out/IconRemix.app/Contents/MacOS/iconremix --window 1280x800      # in a window, for development
out/IconRemix.app/Contents/MacOS/iconremix --mode hop             # start in a game
out/IconRemix.app/Contents/MacOS/iconremix --mode blast --seed 7  # the heap and the blast, the same run every time
out/IconRemix.app/Contents/MacOS/iconremix --idle 300             # wait hidden, start after 5 idle minutes
```

For recordings, a `desktop-still.png` next to the app's resources (`--resources <dir>`) is the
opening's "screen as it was" instead of a capture, and `--no-capture` keeps the app from looking
at the screen at all (no screen or window stills).

`--idle` makes it a real screensaver you can play with instead of dismiss. It waits without a
window and polls the idle time every 2 s. After the given number of seconds without input it covers
the screen; **esc** hides it again until the next idle stretch. The window sits at the
screen-saver level, so it covers the menu bar, the Dock and full-screen apps.

The app is ad-hoc signed with `com.apple.security.cs.allow-jit` (`hosts/desktop/App.entitlements`).
Without it, JavaScriptCore runs three.js, and Rapier's WebAssembly, in its interpreter.

## Tests

```sh
node build.mjs iconremix --app --release
B=target/release/iconremix
$B --headless 1440x900@2 --resources out/iconremix --test apps/iconremix/tests/shots.js   # every mode → /tmp/iconremix-shots/*.png
$B --headless 1512x982@2 --resources out/iconremix --test apps/iconremix/tests/perf.js    # JS ms per frame in each mode
```

Measured on an M3 Max at 1512×982 @2x, release build, JS time per frame: Drift 2.4 ms (126 tiles
under physics, 30 fps at rest), Knock 1.0 ms, Hop 1.0 ms.

Blast, same setup (headless, full resolution 3024×1964, the page asking for 120 fps; Rapier's step
includes reading the poses back):

| Icons | Pour | Heap (waiting) | Flight | At rest |
|---|---|---|---|---|
| 126 (this Mac's apps) | 120 fps, frame 1.1 ms, step 0.7 ms | 120 fps, 1.1 ms, step 0.8 ms | 120 fps, 1.0 ms, step 0.6 ms | 30 fps, step 0.1 ms once asleep |
| 320 | 120 fps, 1.9 ms, step 2.0 ms | 120 fps, 2.2 ms, step 2.5 ms | 120 fps, 1.6 ms, step 1.5 ms | 30 fps, step 0.2 ms |
| 500 | 120 fps, 2.6 ms, step 3.2 ms | 120 fps, 2.9 ms, step 4.0 ms | 119 fps, 2.3 ms, step 2.6 ms | 30 fps, step 0.2 ms |

("frame" is the page's JS per frame, "step" Rapier's per 1/120 s step; the many-icon rows repeat the
apps, `__iconremix.modes.blast.count = 320` before switching to it.) The first frame shows 0.16 s after
launch, or 0.53 s when it first takes the screen still. The scene follows 1.2–1.6 s after launch.
The very first launch after login waits 4–7 s longer while macOS's icon cache fills; a loading line
is on screen meanwhile.

## Recordings

```sh
node tools/record.mjs iconremix                    # → out/recordings/iconremix/{drift,knock,hop,blast,iconremix}.mp4
```

Each clip is a director script (`tests/rec/*.js`): scripted pointer moves and clicks, and for Hop
an autopilot that plans its jumps with the game's own physics. The host's `--record` mode renders
them offline on a virtual 60 fps clock and pipes every frame to ffmpeg, so the video is smooth
whatever a frame costs and nothing shows on the screen. Sounds are not played while rendering:
each one the game asks for is logged with its time, then mixed back in from the system's own
sound files. The user's screen stays out (`--no-capture`). The output is 1920×1200, 60 fps,
H.264 + AAC. All four clips render in about a minute and a half on an M3 Max.

The launch takes (`tests/takes/*.js`, run by `tools/takes/run.mjs`) are the same kind of director
for live screen recordings. `i2-blast` is Blast's: seeded (`--seed 7`), no pointer, ~15.7 s: the
desktop dims and the apps rise (0–1.3 s), the pour (to 5.1 s), the heap settles and waits, and it
goes off by itself at a time the director logs (`[take] 7.167 s BLAST (step 709, seed 7)` in the
rehearsal); then the flight and the rain, and 8.5 s after the blast the take cuts.

```sh
node tools/takes/run.mjs i2-blast --rehearse       # headless, silent → out/takes/i2-blast.mp4
node tools/takes/run.mjs i2-blast --live --capture # live, while you are away
```

## Layout

```
app.json        the manifest: a desktop screensaver on the webgpu renderer
targets/desktop/src/main.rs
                the host, for now (it becomes the saver window kind of hosts/desktop): a borderless
                window over the main screen at the screen-saver level (or a normal window),
                demand-driven frames, key down/up, headless test mode, --record; mounts __native.os
                (ThreeRT's runtime/crates/os) and __native.desktop
targets/desktop/src/mac.rs
                window level, Spaces, activation
app/main.ts     modes, the bar and banners, input, the frame governor, --idle
app/assets.ts   everything taken from ThreeRT.os
app/tiles.ts    the squircle tile/brick geometry: one shared material, per-icon UVs into the atlas
app/stage.ts    renderer, light from the wallpaper, backdrop, the opening still, geometry cache
app/drift.ts    the resting screensaver (Rapier, zero gravity)
app/knock.ts    the can stack (Rapier)
app/blast.ts    the heap and the blast (Rapier; instanced icons, the flash, rings and sparks)
app/hop.ts      the platformer
app/hud.ts      Canvas 2D panels in an orthographic pass
```

Known limits: it covers the main screen only (other screens stay as they are). Without Screen
Recording permission the opening uses the desktop picture instead of the real screen. Window titles
are not used.
