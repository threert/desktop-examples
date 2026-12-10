# Smart Room RT

An interactive architectural living room written once in [`app/main.ts`](app/main.ts) using `@threert/scene` and `@threert/gameplay`, shipping as an independent macOS `.app` on either renderer:

- **`--renderer path`** (`out/SmartRoom.app`): hardware ray-traced path tracing via `hosts/desktop-path` (`threert-render` `LiveCore` + `GameSession` + `winit`).
- **`--renderer webgpu`** (`out/SmartRoom-WebGPU.app`): native three.js `WebGPURenderer` via `hosts/desktop` (`threert-jsc` + `threert-webgpu`) and `packages/threert-webgpu-adapter`, with zero path-tracer dependencies.

## Build

```bash
node build.mjs smart-room --renderer path --app --release
node build.mjs smart-room --renderer webgpu --app --release
```

## Controls

- `1`–`4`: Switch lighting mood (Daylight, Reading, Evening, Movie)
- `V`: Cycle camera viewpoints (Cutaway, Living Room, Reading Nook, Low Wide)
- Click any device in 3D: Floor Lamp, Pendant, Cove, TV, AC, Speaker, Robot Vacuum, Curtain
- Drag: Orbit camera · Scroll: Zoom · `R`: Reset camera · `Esc`: Quit
