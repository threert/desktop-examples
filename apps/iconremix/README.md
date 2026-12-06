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
| **K**, or "Knock 'em down" | your Dock and running apps become a fairground can stack on a shelf. Click to throw chrome balls; a brick that leaves the shelf goes *poof* (the Dock's own sound) |
| **H**, any arrow key, or "Hop" | a platformer whose ground is your apps. You play the macOS pointer. The level runs from your Dock through each App Store category on the Mac, and its first stretch is your actual desktop: each open window's top edge is a ledge made of its own app's icon. Collect stars, bounce off Games, cross utilities that crumble, and finish by jumping into the Trash (Finder's "move to trash" sound) |
| **esc** | from a game, back to Drift; from Drift, leave |

After a minute without input it settles back into Drift. Running apps glow from within. The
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

Physics in Drift and Knock is Rapier (its WebAssembly build, run by the system JavaScriptCore).
Hop uses its own tile collision.

## Build and run

```sh
npm install                                         # at the repository root (three, esbuild, rapier)
node build.mjs iconremix --app --release            # → out/IconRemix.app (6.4 MiB: binary + JS)
open out/IconRemix.app                              # covers the main screen; esc leaves
out/IconRemix.app/Contents/MacOS/iconremix --window 1280x800      # in a window, for development
out/IconRemix.app/Contents/MacOS/iconremix --mode hop             # start in a game
out/IconRemix.app/Contents/MacOS/iconremix --idle 300             # wait hidden, start after 5 idle minutes
```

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
under physics, 30 fps at rest), Knock 1.0 ms, Hop 1.0 ms. The first frame shows 0.16 s after
launch, or 0.53 s when it first takes the screen still. The scene follows 1.2–1.6 s after launch.
The very first launch after login waits 4–7 s longer while macOS's icon cache fills; a loading line
is on screen meanwhile.

## Recordings

```sh
node tools/record.mjs iconremix                    # → out/recordings/iconremix/{drift,knock,hop,iconremix}.mp4
```

Each clip is a director script (`tests/rec/*.js`): scripted pointer moves and clicks, and for Hop
an autopilot that plans its jumps with the game's own physics. The host's `--record` mode renders
them offline on a virtual 60 fps clock and pipes every frame to ffmpeg, so the video is smooth
whatever a frame costs and nothing shows on the screen. Sounds are not played while rendering:
each one the game asks for is logged with its time, then mixed back in from the system's own
sound files. The user's screen stays out (`--no-capture`). The output is 1920×1200, 60 fps,
H.264 + AAC. All three clips render in about a minute on an M3 Max.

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
app/hop.ts      the platformer
app/hud.ts      Canvas 2D panels in an orthographic pass
```

Known limits: it covers the main screen only (other screens stay as they are). Without Screen
Recording permission the opening uses the desktop picture instead of the real screen. Window titles
are not used.
