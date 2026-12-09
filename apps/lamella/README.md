# Lamella

A soap film stretched across your screen, as a screensaver. A lamella is the film of a soap
bubble: water a few hundred nanometres thick between two layers of soap. Light reflected by its
front and by its back interferes, so the film's colour is its thickness: black where it is
thinnest, then silver, cream, gold, amber, ember, plum, deep blue, teal… Here the film is alive. It
drains under gravity, thin film keeps being pulled out of the bottom edge and rises through the
colours in plumes, your pointer stirs it, and a click bursts it.

It is a three.js r187 `WebGPURenderer` page (TSL, with a few WGSL functions) on the ThreeRT
native runtime, in the shared desktop host's **saver** window: the whole main screen, above the
menu bar and the Dock, at the display's 120 Hz.

![Lamella: the film forming over the desktop; gold and teal plumes on black film; the pointer stirring it; the film bursting](../../docs/lamella.jpg)

| You do | It does |
|---|---|
| leave the Mac alone (`--idle <s>`) | a bubble of film grows out of the middle of your desktop. The desktop shows through it while the lights go down |
| watch | black film at the top, gold and cream below it, ember, plum and teal where it is thicker. Thin film rises from the bottom edge in mushroom plumes; the colour bands come up and drain away again over minutes |
| move the mouse | you stir it. The film follows your pointer and sheds eddies; moving fast, you blow it thin (a trail of black film that rises) |
| click | it bursts from where you clicked: a hole races out from that point, its rim gathering the film into tighter colour bands and flinging droplets, and your desktop is back |
| press a key | it bursts from wherever the pointer is |

## How it works

**The colour** ([`app/spectrum.ts`](app/spectrum.ts)). For a film of thickness *d* the two
reflections differ by the optical path 2·n·d·cos θt, and a film in air reflects, per wavelength,
R(λ) = 2r²(1 − cos δ) / (1 − 2r² cos δ + r⁴) (Airy's formula; n = 1.33, r = (n − 1)/(n + 1),
δ = 2π · path / λ). At startup the page integrates R over the visible spectrum against the CIE 1931
colour-matching functions (Wyman, Sloan and Shirley's analytic fit) under two lights: a warm key
(a 3400 K black body, a halogen lamp) and a neutral fill (6500 K). That gives a 4096-entry table
from optical path to linear sRGB, and the shader does one lookup per light. Under the warm key the
first-order colours come out as ThreeRT's own: cream (#FFEBC4), tungsten amber (#FFB454) and ember
(#FF6A13). Nothing in the picture is a gradient picked by hand; every colour on screen is a
thickness under one of the two lights.

**The motion** ([`app/sim.ts`](app/sim.ts)). Two grids of `rgba16float` storage textures, run by
TSL compute kernels each 1/120 s step:

- velocity, 256 × 168: stable fluids (Stam 1999). Semi-Lagrangian advection, forces, 19 Jacobi
  iterations of the pressure solve (Harris, GPU Gems ch. 38), projection, vorticity confinement
  (Fedkiw, Stam and Jensen 2001);
- thickness, 1024 × 664: MacCormack advection with clamping (Selle et al. 2008), so filaments
  stay sharp, and a touch of diffusion.

What drives the flow is gravity. The film relaxes towards a drained profile: black film at the top,
about 0.45 µm at the bottom, draining fastest at the top. Film thinner than that profile is
lighter and rises; thicker film sinks (a buoyancy force on the velocity). Along the bottom edge
thin film keeps being pulled out of the frame in patches that come and go (marginal regeneration),
and these rise as plumes. A slow curl-noise swirl stands in for the air around a real film. The
pointer drags the fluid along its path, and when it moves fast it thins the film (breath). One
step is 26 dispatches in one compute pass.

**The picture** ([`app/view.ts`](app/view.ts)), one full-screen pass at the display's resolution:

1. the thickness, filtered as a cubic B-spline from four bilinear taps (Sigg and Hadwiger, GPU Gems 2
   ch. 20), and its slope;
2. the surface: a slow breathing bulge and the film's own ridges tilt the normal. From the eye's
   ray and Snell's law comes the optical path, hence the colour, and the direction of the
   reflected ray;
3. the light: a broad warm key, brighter towards the top left, and as fill your **desktop picture**,
   blurred and seen in reflection. The film is lit by this Mac's own wallpaper;
4. behind the film, your desktop with the lights down. Then the forming film's rim (tinted with the
   system **accent colour**), or the bursting film's ragged rim and droplets;
5. exposure, Khronos PBR Neutral tone mapping, sRGB and dither, premultiplied for the window
   compositor. Where nothing is behind the window (headless, `--window`), the page composes the
   result over the desktop picture itself.

A fresh film is thick, and while it drains it runs through every interference order at once: a
rainbow. Lamella does not show that phase. Each film runs its first 10 s out of sight (1200 steps,
120 per `compute()` call, in about 60 ms of JavaScript), so what grows over your desktop has
already drained and come alive.

**What it takes from the OS** (`ThreeRT.os`, the host's "os" feature): `wallpaper()` for the fill
light and the backdrop, `appearance().accent` for the rim, `screens()[0].maxFps` for the frame rate,
`idleSeconds()` to know when the Mac has been left alone. A headless render never reads your
wallpaper: it uses a stock macOS picture (`tools/desk.sh`) or a plain gradient.

## The saver window

Lamella is the first app on the **saver** window kind of [`hosts/desktop`](../../hosts/desktop)
(`Spec { window: WindowKind::Saver, .. }`):

- one borderless window over the whole main screen at the screen-saver level (above the menu bar,
  the Dock and full-screen apps), on every Space, with no Dock icon;
- **transparent** until the page calls `desktop.setOpaque(true)`, so a saver can grow out of the
  desktop and fade back into it. While it is opaque the window server need not blend the desktop
  below it;
- `--idle <s>`: it starts hidden and draws nothing. The page checks `ThreeRT.os.idleSeconds()`
  only once the rest of the wait has passed (one timer, no frames), then calls `desktop.show(true)`
  (which activates the app, so the keyboard comes to it). `show(false)` hides the app again, and
  macOS hands the keyboard back to the app you were using;
- every mouse move comes to the page (no click-through), and `setCursorVisible` hides the pointer;
- covered or hidden, it draws nothing; while it shows, frames are paced at the display's rate;
- `--window [WxH]` runs it in an ordinary window, for development.

Icon Remix still has its own host and can move onto this one.

## Performance

Apple M3 Max, the built-in display (3024 × 1964 at 120 Hz):

| | |
|---|---|
| one frame at full resolution, CPU + GPU until done (headless, `--stats-json`) | p50 **3.2 ms**, p99 **4.9 ms** (the budget at 120 Hz is 8.3 ms) |
| the page's JavaScript per frame (one simulation step + the render call) | p50 **0.16 ms** |
| waiting (`--idle`) | no frames, one timer |
| app on disk / zipped | **5.8 MiB** / **3.0 MiB** |

If frames ever come late, the page lowers its render scale (down to 0.55 of the display's
resolution; the runtime scales the canvas into the window) and raises it again once frames are on
time. On this Mac that never happens.

## Build and run

```sh
npm install                                        # at the repository root
node build.mjs lamella --app --release             # → out/Lamella.app
open out/Lamella.app                               # the film forms at once; a click or a key ends it
B=out/Lamella.app/Contents/MacOS/lamella
$B --idle 300                                      # a real screensaver: waits, forms after 5 idle minutes, again and again
$B --window 1280x800                               # in a window
$B --scene launch                                  # the launch film's 35 s take (below); Escape cuts it short
$B --stats-json /tmp/lamella.json                  # frame timings on quit (host + page)
```

Headless checks and pictures:

```sh
apps/lamella/tools/desk.sh                         # a stock desktop picture beside the resources (/tmp/lamella-desk)
B=target/release/lamella
$B --headless 1512x982@1 --resources /tmp/lamella-desk --test $PWD/apps/lamella/tests/shots.js            # forms, goes live, stirs, bursts, quits
$B --headless 1512x982@1 --idle 3600 --test $PWD/apps/lamella/tests/idle.js                               # waiting draws nothing
apps/lamella/tools/make-icon.sh                    # the icon: the film in a bubble-wand ring
```

## The launch take

`--scene launch` plays a fixed 35 s choreography with a fixed seed. The simulation runs on its own
fixed clock and the pointer is a function of time, so every run is the same:

| s | |
|---|---|
| 0 – 1.5 | the desktop |
| 1.5 – 3.7 | the film forms: a bubble grows from the middle, the desktop shows through it, the lights go down |
| 3.7 – 9.5 | gold and black film; plumes rise from the bottom |
| 9.5 – 13 | a drawn pointer drags an S through it |
| 13 – 18.5 | the colour bands come back up; eddies settle |
| 18.5 – 22 | the pointer stirs a loop: a vortex |
| 22 – 28.5 | the film thins to gold and black, the light warms |
| 28.5 – 29.2 | the pointer comes to rest and clicks: the film bursts from there |
| 29.2 – 35 | the desktop; the app quits |

Windowed, it plays over your real desktop (the window is transparent before and after the film).
Headless, it records itself:

```sh
apps/lamella/tools/desk.sh /tmp/lamella-desk Sonoma 2400x1559
node tools/record.mjs lamella --scene launch --resources /tmp/lamella-desk --size 1536x998@1.25   # → out/recordings/lamella/launch.mp4
```

## References

M. Born, E. Wolf, *Principles of Optics*, §7.6 (thin films) · C. Wyman, P.-P. Sloan, P. Shirley,
"Simple Analytic Approximations to the CIE XYZ Color Matching Functions", JCGT 2(2), 2013 ·
J. Stam, "Stable Fluids", SIGGRAPH 1999 · M. Harris, "Fast Fluid Dynamics Simulation on the GPU",
GPU Gems ch. 38 · R. Fedkiw, J. Stam, H. W. Jensen, "Visual Simulation of Smoke", SIGGRAPH 2001 ·
A. Selle et al., "An Unconditionally Stable MacCormack Method", J. Sci. Comput. 2008 · C. Sigg,
M. Hadwiger, "Fast Third-Order Texture Filtering", GPU Gems 2 ch. 20 · M. Jarzynski, M. Olano,
"Hash Functions for GPU Rendering", JCGT 9(3), 2020 · Khronos PBR Neutral tone mapper (2024) · the
soap-film literature on marginal regeneration (Mysels, Shinoda and Frankel, *Soap Films*, 1959).
All code here is written for this app; no shader was taken from elsewhere.
