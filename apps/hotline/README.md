# ThreeRT Hotline — a coding agent in a pink payphone

A pink tabletop payphone sits on your desktop. Behind a glass window in its lower half is a tiny
office, and in it a yellow box robot works at its desk: that robot is your coding agent (Claude
Code, Codex, Cursor Agent, or any agent you add as a plugin). Lift the receiver off its hook to
talk to it; the dial is speed dial; open the filing cabinet for its workspace, memory and
sessions; the console is the settings.

It is one native process on the ThreeRT desktop host (`../../hosts/desktop`, with its `agent` feature):
the system JavaScriptCore plus `threert-webgpu` (`navigator.gpu` over wgpu/Metal) running a
three.js `WebGPURenderer` scene in a transparent, borderless, always-on-top window. Only the
phone's pixels are drawn and only they take the mouse; every transparent pixel clicks through to
the desktop below. Measurements against the same app in Electron: [../../bench/README.md](../../bench/README.md).

## Try it

```sh
# from the repository root (submodule checked out, `npm install` done)
node build.mjs hotline --app --release   # → out/Hotline.app (and out/hotline/*)
open out/Hotline.app                     # or: out/Hotline.app/Contents/MacOS/hotline
```

The phone is a whole payphone generated with Meshy 7.5 (`tools/meshy.py`, prepared by
`tools/mesh-prep.mjs`); the room shows through a corner window cut per pixel, the receiver lifts
off its hook with its coiled cord following, and the dial turns (1–6 → that prompt; there is no 2
on its generated dial — speed dial 2 is on the wall keypad). See [DESIGN.md](DESIGN.md).

First launch: the room is dark and the receiver rattles. Click it (or the robot) and the
switchboard wizard walks you through **agent → workspace → rules → context**. After that:

| Do this | And this happens |
|---|---|
| Click the **receiver** | It lifts off the hook toward you and the robot listens (speech → prompt). It answers in voice; the line stays open until you click the receiver again. |
| Click a digit on the **dial** | The wheel turns to the finger stop and back, and that speed-dial prompt is sent. |
| Click the **robot**, the desk or just start typing | An input bar opens (IME works: Chinese, Japanese…). Enter sends. |
| Click a **cabinet drawer** | The drawer slides out: 1 workspace (files, git), 2 memory (CLAUDE.md, AGENTS.md, auto memory), 3 sessions (resume any), 4 agents (switch, open the plugins folder). |
| Click the **CRT** on the cabinet | Call log (transcript of this session, live). It also shows the latest tool calls on its screen. |
| Click the **console** | Settings: agent, workspace, permission, voice, language, animation fps, do-not-disturb, run setup again, quit. Its four LEDs show what the agent is doing. |
| Click the **wall keypad** | Speed dial: one key sends a canned prompt. |
| Click the **side door** (ENTRY) | Move the agent into another workspace (folder picker). |
| Click the **green light** | Do not disturb (robot sleeps, nothing animates). It also shows status: amber working, blue listening, red error, blinking = a reply is waiting. |
| Drag the **pink case** | Move the pet. Right-click anywhere on it: menu. Space: pick up / hang up. Esc: close. |
| Drag the **glass** (or two-finger scroll, twist) | Turn the phone around; pinch to look closer; double-click to go back home. |
| The **plant** | Grows a leaf for every finished task. |

Settings live in `~/Library/Application Support/ThreeRT Hotline/config.json`; `--reset` forgets
them, `--data-dir <dir>` uses another directory.

## Layout

| Path | What |
|---|---|
| `targets/desktop/src/main.rs` | the binary: names the app for the shared host (`threert_desktop::run`) |
| `../../hosts/desktop/` | the host: window, click-through, frame governor, headless mode; with `agent`: `bridge.rs` (files, folder picker, notifications, short commands), `plugins.rs` (one JavaScriptCore realm per plugin, the `host` ABI, process groups, login-shell `PATH`), `voice.rs` |
| `targets/desktop/voice/main.swift` | the receiver's voice: an on-demand ~115 KB Swift helper (SFSpeechRecognizer + AVSpeechSynthesizer) |
| `app/` | the page (TypeScript → `out/hotline/app.js`): the payphone (`meshphone.ts`, `payphone.ts`), room (`room.ts`), robot (`robot.ts`), stage, HUD panels (`hud.ts`, `ui.ts`), agents/conversation (`agent.ts`), the app (`main.ts`) |
| `assets/meshes/` | the prepared payphone mesh (`HLM2`) and its base-colour texture |
| `plugins/` | `sdk.ts` (the plugin ABI) and the bundled plugins: `claude-code`, `codex`, `cursor-agent` (experimental), `demo` |
| `tools/` | `meshy.py` (Meshy 7.5 jobs; `MESHY_API_KEY` from the environment or `./.env`), `mesh-prep.mjs` (GLB → `HLM1`/`HLM2`) |
| `tests/` | headless walkthroughs: `onboard.js` (first run → wizard → a turn → every panel), `payphone.js` and `dial.js` (receiver, dial), `views.js` (turning), `agent.js` (a real agent turn), `voice.js` |
| `targets/electron/` | the same app.js + plugins in Electron, for the comparison only |

## Tests

```sh
B=target/release/hotline   # from the repository root, after build.mjs --app
$B --headless 700x500@2 --resources out/hotline --data-dir /tmp/h --test apps/hotline/tests/onboard.js
$B --headless 700x500@2 --resources out/hotline --data-dir /tmp/h --test apps/hotline/tests/payphone.js
# real agent turn (pre-write config.json with onboarded:true, agent, cwd, permission "read"):
$B --headless 700x500@2 --resources out/hotline --data-dir /tmp/h-claude --test apps/hotline/tests/agent.js
DESKTOP_DEBUG=1 out/Hotline.app/Contents/MacOS/hotline   # logs every frame, occlusion and click-through flip
```

Shots go to `/tmp/hotline-shots/`.

## Writing an agent plugin

See [DESIGN.md](DESIGN.md#agent-plugins). In short: implement `AgentPlugin` from
`plugins/sdk.ts`, bundle to one script (`esbuild --bundle --format=iife --target=es2020`), drop
it in `~/Library/Application Support/ThreeRT Hotline/plugins/`. No Node or Bun ships with the
app: plugins run on the system JavaScriptCore, each in its own realm.
