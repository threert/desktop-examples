# Hosts

A host is the native shell that runs an app on a family of platforms: it creates the window or
surface, boots ThreeRT's runtime (`threert-jsc` + `threert-webgpu` for `--renderer webgpu`,
`threert-render` `LiveCore` + `GameSession` for `engine: "threert"` `--renderer path`, or
`threert-jsc` + `threert-path` `LiveCore` for vanilla `engine: "three"` `--renderer path`), forwards
input, paces frames, and provides a headless snapshot mode (`--headless WxH --shot out.png`) for
automated verification.

| Host | Renderer | Isolation | Platforms | Window kinds |
|---|---|---|---|---|
| [`desktop/`](desktop/) | `webgpu` | `examples/Cargo.toml` (`wgpu 25`, zero path-tracer crates) | macOS (Metal); Windows, Linux and SteamOS next | `pet` (transparent click-through always-on-top), `saver` (screen-saver level), `overlay` (click-through over desktop), and `window` (standard opaque titled resizable foreground app via `threert-desktop-webgpu`) |
| [`desktop-path/`](desktop-path/) | `path` | Standalone Cargo workspace (`wgpu 30` + `threert-render` + `threert-path`, excluded from `examples/Cargo.toml`) | macOS (Metal HW RT) | `window` (standard hardware ray-traced viewport + `--headless` shot mode): `threert-desktop-path` for `engine: "threert"` (`@threert/scene` + QuickJS) and `threert-desktop-path-three` for `engine: "three"` (`@threert/three` + JSC, signed with `allow-jit`) |
| `ios/` | `path`, `webgpu` | planned | iPhone, iPad | full screen |
| `android/` | `webgpu`, `path` | planned | phones, tablets, handhelds | full screen |
| `console/` | `rsx`, `gxm`, `pica` | planned | PS3, PS Vita, 3DS | full screen |

Keeping `desktop/` and `desktop-path/` in separate Cargo workspaces enforces strict one-way
dependency isolation: `--renderer webgpu` builds never pull in `threert-render`, `threert-path`,
`rquickjs`, `physics-core`, `voxel-core`, or `wgpu 30`.

See ["How the repository is laid out"](../README.md#how-the-repository-is-laid-out) for how apps,
hosts, and renderers fit together.
