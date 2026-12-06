# Hotline design

## Shape of the system

```
┌───────────────── hotline (one process; host = ../../hosts/desktop, `agent` on) ┐
│ winit window: transparent · borderless · floating level · all Spaces           │
│   └ CAMetalLayer (wgpu surface, PostMultiplied alpha)                           │
│ frame governor: WaitUntil(next timer | next requested frame); no frame unless   │
│ the page asks; occluded → no frames                                             │
│                                                                                 │
│ page realm (JavaScriptCore)          plugin realms (JavaScriptCore, one each)   │
│  ThreeRT runtime.js (timers, DOM-ish)   claude-code.js  codex.js  demo.js …     │
│  navigator.gpu → threert-webgpu → wgpu    └ global `host` only: spawn/read/emit │
│  app.js: three.js scene + HUD + app           │ JSON in, events out             │
│      │  __native.desktop ────────────────────┘                                  │
│      └ voice ── hotline-voice (Swift helper, started on demand, quits idle)     │
└─────────────────────────────────────────────────────────────────────────────────┘
          │ child processes (own process groups)
          ▼
   claude -p --output-format stream-json …   codex exec --json …   cursor-agent -p …
```

The page is the same `app.js` a browser could run: the host gives it a canvas
(`__threertGpuCanvas`) and `navigator.gpu`, and a small bridge, `__native.desktop`, for what a
browser couldn't do (spawn agents, read their session stores, pick folders, flip click-through).
That is also why the Electron baseline (`targets/electron/`) can run the identical bundle. The host is the
repository's shared `threert-desktop` crate (`../../hosts/desktop`) built with its `agent` feature
(plugins, voice, workspace files); `targets/desktop/src/main.rs` only names the app.

## The payphone (`app/meshphone.ts`, `app/payphone.ts`, `app/shell.ts`)

The room and the robot have a space of their own ("room space"); the *shell* is the object they
live in. It supplies its outside, where the room sits inside it (position, scale, yaw), the room's
wall/floor extents, a home camera direction, its status light, its moving parts and what its
parts mean (`press(pick)` → dial a digit, hang up…). Everything else (agent, panels, onboarding,
turning, energy rules) does not know which shell it is in.

The shell is a whole phone generated with Meshy 7.5 (text to 3D, textured with the `meshy-7`
texture model, remeshed to 40k triangles; `tools/meshy.py`) and prepared with
`tools/mesh-prep.mjs --axes`, which writes `assets/meshes/phone-pink-payphone.hlm` (`HLM2`:
positions, normals, UVs, indices) and the base-colour image next to it (downscaled to 1024 px).

* **Parts.** At load the mesh is cut along the style's planes (triangles straddling a plane are
  split, so parts have clean edges) and sorted into body, receiver, cord and dial; cuts in the
  moving parts are capped (open edges on a plane chained into loops and filled).
* **The window is not geometry.** A rounded box in shell space wraps the front-left corner of the
  lower half (where the coin box door was); the body's surface inside it is discarded per pixel
  (alpha test + alpha-to-coverage), while a second draw of the same surface paints the glass
  (Fresnel) and the cream bezel just outside the box — clean outlines on any triangulation, round
  the corner where the box pokes out of two faces. Picking does the same test on the CPU
  (`userData.glassAt`), so clicks go through the glass to the room.
* **Moving parts.** The receiver hangs on its hook on the left and lifts off for a call; the coiled
  cord's vertices follow it by weight (CPU, only while it moves). The dial's finger wheel turns
  about its measured axis to the finger stop and back; the stop stays. The generated dial has nine
  holes printed 1 3 4 5 6 7 7 9 0: digits go by the print (the second 7 dials 8; there is no 2,
  speed dial 2 is on the wall keypad).
* **Runtime notes** (three r187 on this runtime): a `texture()` node or `materialColor` in a
  `colorNode`, a `mat4` uniform, or a `colorNode` on the transparent glass break the draw or the
  shader — the body's texture goes in through `map`, the glass and bezel share the material colour.

## The room and the robot (procedural, `app/room.ts`, `robot.ts`)

Built from code — no model files.

* **Room**: tiled floor, back wall (the arch inset; planks below a chair rail, yellow above) with
  our own HOTLINE sign and a house-rules poster, right wall, a filing cabinet with four sliding
  drawers and a CRT (its screen is a live canvas: the agent's latest tool calls), a console (sloped
  slider desk, upright panel, four status blocks driven by the agent), the desk with a keyboard and
  a small monitor, a wall keypad with a red wall handset, a shelf plant that grows a leaf per
  finished task, and steps by the door.
* **Robot**: one rounded block is head and body; a black visor frame holds its screen. The face
  (eyes, blink, look direction, thinking dots, ^ ^, ! !, x x, hearts, sleep dashes) is drawn on a
  256×128 canvas **only when the expression changes**. Arms are pivoted chains (shoulder → upper
  arm → elbow → forearm → stacked-slab hand) so typing, waving and the listening pose are joint
  rotations.

The room keeps the form language of a phone-booth diorama (box robot, tiny office) with its own
signage, script mark, poster and stickers.

## Interaction map

| Object | Meaning |
|---|---|
| Receiver | Voice call: lift → listen (on-device speech recognition where the locale has a model) → the transcript is the prompt → the reply is spoken → listen again; click again to hang up. |
| Dial | Speed dial: the digit turns to the stop and back, then its prompt is sent. |
| Robot, desk, keyboard, any key | Type to the agent (input bar; IME composition is shown underlined). |
| Filing cabinet drawers | 1 Workspace (entries, git branch/changes, Finder, switch) · 2 Memory (project / user / auto memory files; create one) · 3 Sessions (from the agent's own store; click to resume) · 4 Agents (plugins, switch, open the plugins folder). |
| CRT monitor | Call log (the live transcript). |
| Console | Settings. Its LEDs: one steady = idle, chasing = working, red = error. |
| Wall keypad | Speed dial (six editable prompts in config). |
| Side door | Move into another workspace. |
| Green LED | Do not disturb; also the status light (green idle, amber working, blue listening, red error, blinking = unread reply). |
| Plant | Finished-task counter. |
| Pink case | Drag to move. Right-click → menu. |
| Glass / room | Drag to turn the phone (see below). |

While a reply arrives and you are elsewhere (window unfocused or covered), the light blinks, the
robot waves and a notification is posted; looking at the pet clears it.

## Turning it: the 3D view

A bitmap pet can only be looked at from one side; this one is a scene, so it can be handled.
The phone stands on a turntable (`stage.pivot`): turning it rotates the object under fixed
lights (as if you turned it in your hands — the side facing the lamp brightens), while tilting
raises or lowers the camera and zooming moves in toward the room.

| Gesture | Effect |
|---|---|
| Drag on the glass, the room or the robot (left button) | turn (horizontal) and tilt (vertical); a flick keeps spinning and slows down |
| Right-drag, or Option-drag on the case | the same, from anywhere |
| Two-finger scroll on the trackpad | turn/tilt, following the fingers; macOS supplies the momentum |
| Mouse wheel | spin |
| Twist (two-finger rotate) | turn |
| Pinch | look closer — the camera moves in toward the room (0.72–1.65×) |
| Smart zoom (two-finger double tap) | peek in / back out |
| Double-click on the glass or empty room · menu "Reset the view" · Cmd-0 | back home along the shortest way round |
| ← → ↑ ↓ (when not typing) | turn 22.5° / tilt |
| Drag the case | move the window (unchanged) |

Rules that keep it cheap and usable: a press only becomes a turn after 4 px (so clicks on the
handset, drawers or robot still work); the fps cap rises to 60 only while the view moves and
drops back 0.7 s after; tilt is clamped (2°–72° above the horizon); the last view is saved and
restored at launch; popups (bubble, input bar, panels) are anchored to the *home* view's
screen geometry, so they stay put while the phone turns. Cursors tell the modes apart: hand over
things you can click, an open hand over the glass (turn), a move cursor over the case, an I-beam
over the input bar.

## Popups and the desktop

The pet floats above other windows (switchable: console → "Above other windows", or the
right-click menu), so everything it shows must get out of the way:

* **Click-through is per pixel**, and stays so: the host asks AppKit whether a mouse button is
  physically down (`NSEvent.pressedMouseButtons`) instead of counting press/release events —
  dragging the window runs AppKit's own loop, which swallows the mouse-up; a counter then stayed
  at 1 and the whole window rectangle swallowed clicks (fixed).
* **Popups sit against the phone**: the input bar hangs under the phone, centred on it; side
  panels dock to its left edge; the bubble sits beside the robot.
* **They leave when you leave**: clicking into another app closes the menu and side panels and an
  empty input bar (a half-typed message stays, unfocused).
* **The input bar shows focus**: accent ring, a caret blinking at 530 ms only while you can
  type (input open, window focused, visible), a placeholder that says what to do, an I-beam
  cursor over it.

## Onboarding

The first launch starts with the lights off and the receiver rattling every few seconds (a
"call"). Any click opens the switchboard wizard:

1. **Hello** — what the objects do.
2. **Agent** — every plugin's `detect()` (installed? path) plus an async `probe()` (`--version`);
   installed ones first, the offline Demo agent last.
3. **Workspace** — recent workspaces read from the agents' own session stores (Claude Code's
   `~/.claude/projects/*` (cwd recovered from the session files), Codex's
   `~/.codex/sessions/**/rollout-*.jsonl` `session_meta.cwd`), or a folder picker.
4. **Rules** — permission (look-don't-touch / may edit / full auto, mapped per agent: Claude
   Code `default`/`acceptEdits`/`bypassPermissions`, Codex `read-only`/`workspace-write`/
   `danger-full-access` with `approval_policy="never"`), voice on/off, language.
5. **Context** — the memory files the agent will bring (CLAUDE.md, AGENTS.md, auto memory…) and
   whether to continue the latest session or start fresh. **Connect!** → the lights come on, the
   robot waves and says hello (and speaks it if voice is on).

Everything can be changed later from the console or the cabinet; "Run setup again" replays it.

## Agent plugins

A plugin is TypeScript bundled to one ES2020 script. It runs in its own JavaScriptCore realm (a
separate global context, i.e. its own context group: it cannot reach the scene, the app,
`__native` or other plugins) whose only global is `host`:

```ts
host.spawn(cmd, args, { cwd, env, stdin }) → pid      // own process group; PATH = the login shell's
host.write(pid, text) · host.closeStdin(pid) · host.kill(pid, "SIGINT"|"SIGTERM"|"SIGKILL")
host.readText(path, maxBytes?, tail?) · host.listDir(path) · host.stat(path) · host.which(cmd)
host.emit(event) · host.after(ms, fn) · host.cancel(id) · host.now() · host.time() · host.log()
```

and it defines `globalThis.plugin: AgentPlugin` (`plugins/sdk.ts`): `detect`, `probe`,
`recentWorkspaces`, `sessions`, `memory`, `transcript`, `send`, `cancel`, `onProc`. The app
calls methods synchronously with JSON arguments; a turn reports through events (ACP-like):
`session`, `status`, `text` (deltas), `message`, `tool` (running/done/error), `done`, `error`.

Why this shape:

* **No bundled JS runtime.** The engine is the one macOS already has (JSC: zero bytes in the
  app). The ABI uses nothing JSC-specific, so on Windows/Linux the same files run on QuickJS
  behind the same `host` object (~1 MB) — never on Node or Bun.
* **Adapters, not SDKs.** Each plugin drives the agent's own CLI in its streaming mode (Claude
  Code `-p --output-format stream-json --include-partial-messages`, prompt on stdin, `--resume`;
  Codex `exec --json`, `exec resume <thread>`), so the user's login, config, MCP servers, hooks
  and memory all apply unchanged, and nothing runs between turns (zero idle cost).
* **Sessions and memory come from the agent's own files**, so the cabinet shows the same sessions
  the terminal would, and resuming one from the pet continues it in the CLI too.
* **Isolation is structural**: a plugin can't touch the UI or another plugin; what it can do
  is exactly the `host` surface. (It can spawn processes — that is the point of an agent
  adapter — so plugins are installed by the user, like editor extensions.)

Bundled: `claude-code`, `codex`, `cursor-agent` (experimental: built from its documented
stream-json, not run end-to-end here because the CLI wasn't logged in), `demo` (offline; looks
around the workspace with the same host API and narrates; used by tests and the benchmark).

## Energy

* **Demand-driven frames.** The page requests a frame only while something moves; the host
  loop sits in `ControlFlow::WaitUntil(next timer)` otherwise. Idle life is a sparse schedule of
  tiny gestures (a 0.16 s blink, a glance whose hold costs no frames), 2.6–7.8 s apart. In
  between nothing is scheduled: no frames, no timers (measured ~0.1 % CPU).
* **three.js's hidden loop is stopped.** r187's `WebGPURenderer.render()` (re)starts an internal
  `requestAnimationFrame` loop that never ends, so a "render on demand" page still wakes every
  frame. The app stops it after each render (`renderer._animation.stop()`); its bookkeeping
  already ran inside `render()`. The Electron baseline runs the same app.js, so it gets the fix
  too (its preload's fps cap keeps `cancelAnimationFrame` working, see `../../bench/README.md`).
* **Textures upload on change.** The robot's face, the CRT and HUD panels redraw their canvases
  (and re-upload) only when their content changes; the shadow map re-renders only while
  something moves (every third frame).
* **Occlusion stops everything.** Covered window → no frames, idle timers cancelled.
* **fps cap** (default 30; 20/12 from the console), **low-power adapter**, `MemoryUsage` hints.
* **No idle processes.** Agents run per turn; the voice helper starts when the handset lifts and
  quits after a minute of silence.
* **Click-through without polling.** While the cursor is over transparent pixels the window
  ignores the mouse and a global (other apps) + local (our app, when active) mouse monitor
  forwards moves inside the window's rectangle — event-driven, nothing fires while the mouse is
  still.

## Known limits

* macOS only (the host uses AppKit for click-through and Spaces; the runtime's Linux backend
  exists, a Wayland layer-shell pet would be the next host).
* The input bar has no clipboard paste or caret movement yet; IME commit/pre-edit work.
* Permission prompts are not relayed: the permission level is chosen up front (as with `-p`).
* Voice needs microphone and speech-recognition permission for Hotline.app (asked on first use).
