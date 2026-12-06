# Hosts

A host is the native shell that runs an app's page on a family of platforms: it creates the window
or surface, boots ThreeRT's runtime (JavaScriptCore, WebGPU or a console renderer, `ThreeRT.os`),
forwards input, paces frames and offers a headless mode for tests. Apps never contain one; an app's
`targets/<family>/` folder only names the app for its host and adds what the host cannot know (a
signing entitlement, a native helper).

| Family | Status | Platforms | Window kinds |
|---|---|---|---|
| [`desktop/`](desktop/) | macOS | macOS; Windows, Linux and SteamOS next | `pet` (transparent, click-through, always on top); `saver` lives in `apps/iconremix` for now |
| `ios/` | planned | iPhone, iPad | full screen |
| `android/` | planned | phones, tablets, Android handhelds | full screen |
| `console/` | planned | PS3, PS Vita, 3DS (ThreeRT's `rsx`, `gxm`, `pica` renderers) | full screen |

See ["How the repository is laid out"](../README.md#how-the-repository-is-laid-out) for how apps,
hosts and renderers fit together.
