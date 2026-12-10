//! Standalone native desktop host for vanilla Three.js hardware ray-traced (`--renderer path`) apps.
//!
//! Boots JavaScriptCore (`threert-jsc`), the shared web-platform runtime (`threert-rt`, `threert-canvas2d`,
//! `threert-net`), and the `threert-path` native bridge (`LiveCore`) so unmodified Three.js apps using
//! `@threert/three` (`ThreeRTRenderer`) run as standalone hardware path-traced macOS `.app` bundles.
//!
//! Reads its bundled app from `<exe>/../Resources/` (standard macOS `.app` bundle layout) or
//! `--resources <dir>`:
//!   - `runtime.js`  bundled `vendor/ThreeRT/path/js/index.ts`
//!   - `app.js`      bundled vanilla Three.js application (`@threert/three`)
//!   - `assets/`     app assets root (configurable via `host.json` `"assets"` or `--assets`)
//!   - `presets/`    renderer presets (`cinematic.json`, `preview.json`)
//!   - `host.json`   optional host configuration (`name`, `title`, `width`, `height`, `fps`, `bounces`, `scale`, `assets`)
//!
//! Modes:
//!   Interactive window:  `threert-desktop-path-three [--resources <dir>] [--width W] [--height H] [--fps N] [--bounces N] [--scale S]`
//!   Headless snapshot:   `threert-desktop-path-three --headless 960x720 --shot out.png [--frames 32] [--spp 1]`

use anyhow::{anyhow, Context, Result};
use jsc::{Ctx, Value};
use serde::Deserialize;
use serde_json::json;
use std::cell::{Cell, RefCell};
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};
use threert_path::{self as path_host, PathConfig};
use threert_render::default_presets_dir;
use winit::application::ApplicationHandler;
use winit::dpi::LogicalSize;
use winit::event::{ElementState, MouseButton, MouseScrollDelta, WindowEvent};
use winit::event_loop::{ActiveEventLoop, ControlFlow, EventLoop};
use winit::keyboard::{Key, ModifiersState, NamedKey, PhysicalKey};
use winit::window::{Window, WindowId};

thread_local! {
    static WAKE_AT: Cell<f64> = const { Cell::new(f64::INFINITY) };
    static WANT_FRAME: Cell<bool> = const { Cell::new(false) };
    static EXIT: Cell<Option<i32>> = const { Cell::new(None) };
    static SHOT: RefCell<Option<String>> = const { RefCell::new(None) };
    static RNG: Cell<u64> = const { Cell::new(0x9e37_79b9_7f4a_7c15) };
    static PATHS: RefCell<ResourcePaths> = RefCell::new(ResourcePaths::default());
}

#[derive(Clone, Default)]
struct ResourcePaths {
    app_name: String,
    resources_dir: PathBuf,
    assets_dir: PathBuf,
    data_dir: PathBuf,
    headless: bool,
}

#[derive(Debug, Default, Deserialize)]
struct HostConfig {
    name: Option<String>,
    title: Option<String>,
    width: Option<u32>,
    height: Option<u32>,
    fps: Option<u32>,
    bounces: Option<u32>,
    scale: Option<f32>,
    assets: Option<String>,
}

#[derive(Clone)]
struct Opts {
    name: String,
    title: String,
    resources: PathBuf,
    runtime: PathBuf,
    script: PathBuf,
    assets: PathBuf,
    presets: PathBuf,
    data_dir: PathBuf,
    width: u32,
    height: u32,
    dpr: f64,
    explicit_dpr: bool,
    spp: u32,
    bounces: u32,
    scale: Option<f32>,
    timeout: f64,
    fps: f64,
    max_frames: Option<u32>,
    shot: Option<PathBuf>,
    headless: bool,
}

fn resolve_resources(flag_res: Option<String>) -> PathBuf {
    if let Some(r) = flag_res {
        return PathBuf::from(r);
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(bundled) = exe.parent().and_then(|p| p.parent()).map(|p| p.join("Resources")) {
            if bundled.join("app.js").exists() || bundled.join("runtime.js").exists() {
                return bundled;
            }
        }
    }
    PathBuf::from(".")
}

fn default_data_dir(name: &str) -> PathBuf {
    if let Some(home) = std::env::var_os("HOME") {
        PathBuf::from(home).join("Library/Application Support").join(name)
    } else {
        PathBuf::from(".threert").join(name)
    }
}

fn parse_size_spec(s: &str) -> Result<(u32, u32, Option<f64>)> {
    let (wh, dpr) = match s.split_once('@') {
        Some((wh, d)) => (
            wh,
            Some(d.parse::<f64>().with_context(|| format!("invalid dpr in {s}"))?),
        ),
        None => (s, None),
    };
    let (w, h) = wh
        .split_once('x')
        .ok_or_else(|| anyhow!("expected WxH or WxH@dpr, got {s}"))?;
    let w: u32 = w.parse().with_context(|| format!("invalid width in {s}"))?;
    let h: u32 = h.parse().with_context(|| format!("invalid height in {s}"))?;
    Ok((w.max(1), h.max(1), dpr))
}

fn parse_opts() -> Result<Opts> {
    let args: Vec<String> = std::env::args().collect();
    let flag = |name: &str| args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).cloned();
    let num = |name: &str, d: u32| flag(name).and_then(|v| v.parse().ok()).unwrap_or(d);

    let resources = resolve_resources(flag("--resources"));
    let cfg: HostConfig = std::fs::read_to_string(resources.join("host.json"))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();

    let name = cfg.name.clone().unwrap_or_else(|| "ThreeRTApp".into());
    let title = cfg.title.clone().unwrap_or_else(|| name.clone());

    let runtime = flag("--runtime")
        .map(PathBuf::from)
        .unwrap_or_else(|| resources.join("runtime.js"));
    let script = flag("--script")
        .map(PathBuf::from)
        .unwrap_or_else(|| resources.join("app.js"));

    if !runtime.exists() {
        return Err(anyhow!(
            "runtime bundle not found at {} (pass --resources <dir> or --runtime <path>)",
            runtime.display()
        ));
    }
    if !script.exists() {
        return Err(anyhow!(
            "app bundle not found at {} (pass --resources <dir> or --script <path>)",
            script.display()
        ));
    }

    let assets = if let Some(a) = flag("--assets") {
        PathBuf::from(a)
    } else if let Some(rel) = cfg.assets.as_deref().filter(|s| !s.is_empty()) {
        resources.join(rel)
    } else if resources.join("assets").is_dir() {
        resources.join("assets")
    } else {
        resources.clone()
    };

    let presets = flag("--presets").map(PathBuf::from).unwrap_or_else(|| {
        let local = resources.join("presets");
        if local.join("cinematic.json").exists() {
            local
        } else {
            default_presets_dir()
        }
    });

    let data_dir = default_data_dir(&name);
    let _ = std::fs::create_dir_all(&data_dir);

    let shot = flag("--shot").map(PathBuf::from);
    let headless_idx = args.iter().position(|a| a == "--headless");
    let headless = headless_idx.is_some();

    let mut width = num("--width", cfg.width.unwrap_or(1280));
    let mut height = num("--height", cfg.height.unwrap_or(720));
    let mut dpr = 1.0_f64;
    let mut explicit_dpr = false;

    if let Some(size_spec) = flag("--size") {
        let (w, h, d) = parse_size_spec(&size_spec)?;
        width = w;
        height = h;
        if let Some(d) = d {
            dpr = d;
            explicit_dpr = true;
        }
    }
    if let Some(idx) = headless_idx {
        if let Some(next) = args.get(idx + 1) {
            if !next.starts_with("--") && next.contains('x') {
                let (w, h, d) = parse_size_spec(next)?;
                width = w;
                height = h;
                if let Some(d) = d {
                    dpr = d;
                    explicit_dpr = true;
                } else {
                    dpr = 1.0;
                    explicit_dpr = true;
                }
            }
        }
    }

    let scale = match flag("--scale").as_deref() {
        Some("auto") | Some("0") => None,
        Some(v) => Some(v.parse::<f32>().with_context(|| format!("invalid --scale {v}"))?.clamp(0.125, 1.0)),
        None => {
            if headless {
                Some(1.0)
            } else {
                cfg.scale.map(|s| s.clamp(0.125, 1.0)).or(Some(1.0))
            }
        }
    };

    let max_frames = flag("--frames")
        .and_then(|v| v.parse::<u32>().ok())
        .or(if headless { Some(32) } else { None });

    Ok(Opts {
        name,
        title,
        resources,
        runtime,
        script,
        assets,
        presets,
        data_dir,
        width,
        height,
        dpr,
        explicit_dpr,
        spp: num("--spp", 1),
        bounces: num("--bounces", cfg.bounces.unwrap_or(4)),
        scale,
        timeout: flag("--timeout").and_then(|v| v.parse().ok()).unwrap_or(120.0),
        fps: flag("--fps")
            .and_then(|v| v.parse().ok())
            .unwrap_or_else(|| cfg.fps.unwrap_or(60) as f64),
        max_frames,
        shot,
        headless,
    })
}

fn read_relative_file(rel: &str) -> Option<Vec<u8>> {
    let clean = rel.trim_start_matches("./").trim_start_matches('/');
    let p = Path::new(clean);
    if clean.is_empty()
        || p.is_absolute()
        || p.components().any(|comp| matches!(comp, Component::ParentDir))
    {
        return None;
    }
    PATHS.with(|cell| {
        let paths = cell.borrow();
        let candidates = [
            paths.assets_dir.join(p),
            paths.resources_dir.join(p),
        ];
        for cand in &candidates {
            if let Ok(bytes) = std::fs::read(cand) {
                return Some(bytes);
            }
        }
        if let Some(stripped) = clean.strip_prefix("assets/") {
            if let Ok(bytes) = std::fs::read(paths.assets_dir.join(stripped)) {
                return Some(bytes);
            }
        }
        None
    })
}

fn install_sys(c: Ctx, sys: Value) {
    let def = |name: &str, f: Value| sys.set(c, name, f);
    def("now", c.function(|c, _, _| Ok(c.num(rt::page_now()))));
    def(
        "wakeAt",
        c.function(|c, _, a| {
            let t = a.first().map(|v| v.to_num(c)).unwrap_or(f64::INFINITY);
            WAKE_AT.with(|w| w.set(if t.is_nan() { f64::INFINITY } else { t }));
            Ok(c.undefined())
        }),
    );
    def(
        "requestFrame",
        c.function(|c, _, _| {
            WANT_FRAME.with(|w| w.set(true));
            Ok(c.undefined())
        }),
    );
    def(
        "log",
        c.function(|c, _, a| {
            let level = a.first().map(|v| v.to_string(c)).unwrap_or_default();
            let msg = a.get(1).map(|v| v.to_string(c)).unwrap_or_default();
            eprintln!("[{level}] {msg}");
            Ok(c.undefined())
        }),
    );
    def(
        "exit",
        c.function(|c, _, a| {
            EXIT.with(|e| e.set(Some(a.first().map(|v| v.to_i32(c)).unwrap_or(0))));
            Ok(c.undefined())
        }),
    );
    def(
        "shot",
        c.function(|c, _, a| {
            let path = a
                .first()
                .map(|v| v.to_string(c))
                .unwrap_or_else(|| "shot.png".into());
            SHOT.with(|s| *s.borrow_mut() = Some(path));
            Ok(c.undefined())
        }),
    );
    def(
        "randomBytes",
        c.function(|c, _, a| {
            let v = a.first().copied().unwrap_or(c.undefined());
            if let Some(b) = v.bytes(c) {
                RNG.with(|r| {
                    let mut x = r.get();
                    for byte in b.iter_mut() {
                        x ^= x << 13;
                        x ^= x >> 7;
                        x ^= x << 17;
                        *byte = x as u8;
                    }
                    r.set(x);
                });
            }
            Ok(v)
        }),
    );
    def("locale", c.function(|c, _, _| Ok(c.str("en-US"))));
    def("storageGet", c.function(|c, _, _| Ok(c.null())));
    def("storageSet", c.function(|c, _, _| Ok(c.undefined())));
    def(
        "resource",
        c.function(|c, _, a| {
            let rel = a.first().map(|v| v.to_string(c)).unwrap_or_default();
            match read_relative_file(&rel) {
                Some(bytes) => Ok(c.array_buffer(bytes)),
                None => Ok(c.null()),
            }
        }),
    );
    for name in ["navigate", "shell"] {
        def(name, c.function(|c, _, _| Ok(c.undefined())));
    }
    def(
        "closeWindow",
        c.function(|c, _, _| {
            EXIT.with(|e| e.set(Some(0)));
            Ok(c.undefined())
        }),
    );
}

fn install_desktop(c: Ctx, native: Value) {
    let d = c.object();
    native.set(c, "desktop", d);
    let def = |name: &str, f: Value| d.set(c, name, f);

    def(
        "info",
        c.function(|c, _, _| {
            let j = PATHS.with(|cell| {
                let p = cell.borrow();
                let home = std::env::var("HOME").unwrap_or_default();
                json!({
                    "app": p.app_name,
                    "version": "0.1.0",
                    "home": home,
                    "dataDir": p.data_dir.to_string_lossy(),
                    "resources": p.resources_dir.to_string_lossy(),
                    "locale": "en-US",
                    "headless": p.headless,
                    "test": false,
                    "pid": std::process::id(),
                })
            });
            Ok(c.json(&j.to_string()))
        }),
    );
    def(
        "readBinary",
        c.function(|c, _, a| {
            let rel = a.first().map(|v| v.to_string(c)).unwrap_or_default();
            match read_relative_file(&rel) {
                Some(bytes) => Ok(c.array_buffer(bytes)),
                None => Ok(c.null()),
            }
        }),
    );
    def(
        "readConfig",
        c.function(|c, _, _| {
            let content = PATHS.with(|cell| {
                let p = cell.borrow().data_dir.join("config.json");
                std::fs::read_to_string(p).ok()
            });
            Ok(match content {
                Some(s) => c.str(&s),
                None => c.null(),
            })
        }),
    );
    def(
        "writeConfig",
        c.function(|c, _, a| {
            let s = a.first().map(|v| v.to_string(c)).unwrap_or_default();
            let ok = PATHS.with(|cell| {
                let dir = &cell.borrow().data_dir;
                let _ = std::fs::create_dir_all(dir);
                std::fs::write(dir.join("config.json"), s).is_ok()
            });
            Ok(c.bool(ok))
        }),
    );
    for name in ["setHitTest", "dragWindow", "setFps", "setCursor", "focus"] {
        def(name, c.function(|c, _, _| Ok(c.undefined())));
    }
    def(
        "quit",
        c.function(|c, _, _| {
            EXIT.with(|e| e.set(Some(0)));
            Ok(c.undefined())
        }),
    );
}

fn call_rt(c: Ctx, name: &str, now: f64) {
    let rtv = c.global().get(c, "__rt");
    if !rtv.is_object(c) {
        return;
    }
    let f = rtv.get(c, name);
    if f.is_function(c) {
        if let Err(e) = c.call(f, Some(rtv), &[c.num(now)]) {
            eprintln!("[js] __rt.{name}: {e}");
        }
    }
}

fn dispatch_input(c: Ctx, kind: &str, payload: &serde_json::Value) {
    let f = c.global().get(c, "__pathInput");
    if f.is_function(c) {
        let p = c.json(&payload.to_string());
        if let Err(e) = c.call(f, None, &[c.str(kind), p]) {
            eprintln!("[js] __pathInput({kind}): {e}");
        }
    }
}

fn write_shot(path: &Path) -> bool {
    match path_host::read_rgba() {
        Ok((w, h, rgba)) => {
            let png = canvas2d::encode_png(w, h, &rgba);
            if let Some(dir) = path.parent() {
                if !dir.as_os_str().is_empty() {
                    let _ = std::fs::create_dir_all(dir);
                }
            }
            match std::fs::write(path, png) {
                Ok(()) => {
                    eprintln!(
                        "[desktop-path-three] wrote {} ({w}x{h}, frames={})",
                        path.display(),
                        path_host::frames_rendered()
                    );
                    true
                }
                Err(e) => {
                    eprintln!("[desktop-path-three] write {}: {e}", path.display());
                    false
                }
            }
        }
        Err(e) => {
            eprintln!("[desktop-path-three] readback failed: {e}");
            false
        }
    }
}

fn setup_realm(o: &Opts) -> Result<jsc::Context, i32> {
    let runtime_src = match std::fs::read_to_string(&o.runtime) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("[desktop-path-three] read {}: {e}", o.runtime.display());
            return Err(1);
        }
    };
    let script_src = match std::fs::read_to_string(&o.script) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("[desktop-path-three] read {}: {e}", o.script.display());
            return Err(1);
        }
    };

    PATHS.with(|cell| {
        *cell.borrow_mut() = ResourcePaths {
            app_name: o.name.clone(),
            resources_dir: o.resources.clone(),
            assets_dir: o.assets.clone(),
            data_dir: o.data_dir.clone(),
            headless: o.headless,
        };
    });

    let cx = jsc::Context::new(&o.name);
    let c = cx.ctx();
    rt::begin_page(c);
    let native = c.object();
    c.global().set(c, "__native", native);
    let sys = c.object();
    native.set(c, "sys", sys);
    install_sys(c, sys);
    install_desktop(c, native);
    canvas2d::install(c, native);
    net::install(c, native);
    path_host::install(c, native);
    let boot = json!({
        "url": "http://localhost/",
        "width": o.width,
        "height": o.height,
        "dpr": o.dpr,
        "lang": "en-US",
        "title": o.title,
    });
    c.global().set(c, "__boot", c.json(&boot.to_string()));

    let runtime_label = o.runtime.to_string_lossy();
    if let Err(e) = c.eval(&runtime_src, &runtime_label) {
        eprintln!("[js] runtime: {e}");
        return Err(1);
    }
    let script_label = o.script.to_string_lossy();
    if let Err(e) = c.eval(&script_src, &script_label) {
        eprintln!("[js] script: {e}");
        return Err(1);
    }
    Ok(cx)
}

fn run_headless(o: Opts) -> i32 {
    let cfg = PathConfig {
        assets_dir: o.assets.clone(),
        presets_dir: o.presets.clone(),
        spp: o.spp.max(1),
        bounces: o.bounces,
        scale: o.scale,
        display_scale: o.dpr as f32,
    };
    if let Err(e) = path_host::init(cfg) {
        eprintln!("[desktop-path-three] GPU unavailable: {e}");
        return 2;
    }

    let cx = match setup_realm(&o) {
        Ok(cx) => cx,
        Err(code) => {
            path_host::reset();
            rt::reset_page();
            return code;
        }
    };
    let c = cx.ctx();

    let start = Instant::now();
    let mut shot_written = false;

    let code = loop {
        if let Some(path) = SHOT.with(|s| s.borrow_mut().take()) {
            shot_written = write_shot(Path::new(&path));
        }
        if let Some(max_f) = o.max_frames {
            if path_host::frames_rendered() >= max_f {
                break 0;
            }
        }
        if let Some(code) = EXIT.with(|e| e.get()) {
            break code;
        }
        if start.elapsed().as_secs_f64() > o.timeout {
            eprintln!("[desktop-path-three] timeout after {}s", o.timeout);
            break 3;
        }
        rt::drain();
        let now = rt::page_now();
        if WAKE_AT.with(|w| w.get()) <= now + 0.5 {
            WAKE_AT.with(|w| w.set(f64::INFINITY));
            call_rt(c, "timers", now);
        }
        if WANT_FRAME.with(|w| w.get()) {
            WANT_FRAME.with(|w| w.set(false));
            call_rt(c, "frame", now);
            continue;
        }
        let wake = WAKE_AT.with(|w| w.get());
        let sleep = (wake - rt::page_now()).clamp(0.0, 2.0);
        if sleep > 0.05 {
            std::thread::sleep(Duration::from_secs_f64(sleep / 1000.0));
        }
    };

    if let Some(out) = &o.shot {
        if !shot_written {
            if path_host::frames_rendered() == 0 {
                eprintln!("[desktop-path-three] no frames were rendered before exit");
                path_host::reset();
                rt::reset_page();
                drop(cx);
                return 1;
            }
            if !write_shot(out) {
                path_host::reset();
                rt::reset_page();
                drop(cx);
                return 1;
            }
        }
    }

    eprintln!(
        "[desktop-path-three] adapter=\"{}\" frames={} elapsed={:.2}s",
        path_host::adapter_summary(),
        path_host::frames_rendered(),
        start.elapsed().as_secs_f64()
    );
    path_host::reset();
    rt::reset_page();
    drop(cx);
    code
}

struct WindowApp {
    opts: Opts,
    window: Option<Arc<Window>>,
    cx: Option<jsc::Context>,
    cursor: (f64, f64),
    buttons: u32,
    mods: ModifiersState,
    next_frame: f64,
    exit_code: i32,
}

impl ApplicationHandler for WindowApp {
    fn resumed(&mut self, el: &ActiveEventLoop) {
        if self.window.is_some() {
            return;
        }
        let attrs = Window::default_attributes()
            .with_title(self.opts.title.clone())
            .with_inner_size(LogicalSize::new(self.opts.width, self.opts.height));
        let win = match el.create_window(attrs) {
            Ok(w) => Arc::new(w),
            Err(e) => {
                eprintln!("[desktop-path-three] create_window: {e}");
                self.exit_code = 1;
                el.exit();
                return;
            }
        };
        let win_dpr = win.scale_factor();
        if !self.opts.explicit_dpr {
            self.opts.dpr = win_dpr;
        }
        let cfg = PathConfig {
            assets_dir: self.opts.assets.clone(),
            presets_dir: self.opts.presets.clone(),
            spp: self.opts.spp.max(1),
            bounces: self.opts.bounces,
            scale: self.opts.scale,
            display_scale: self.opts.dpr as f32,
        };
        if let Err(e) = path_host::init_with_window(cfg, win.clone()) {
            eprintln!("[desktop-path-three] GPU unavailable: {e}");
            self.exit_code = 2;
            el.exit();
            return;
        }
        match setup_realm(&self.opts) {
            Ok(cx) => {
                self.cx = Some(cx);
                self.window = Some(win.clone());
                self.next_frame = rt::page_now();
                win.request_redraw();
            }
            Err(code) => {
                self.exit_code = code;
                el.exit();
            }
        }
    }

    fn window_event(&mut self, el: &ActiveEventLoop, _id: WindowId, event: WindowEvent) {
        let (Some(win), Some(cx)) = (&self.window, &self.cx) else { return };
        let c = cx.ctx();
        let dpr = win.scale_factor();

        match event {
            WindowEvent::CloseRequested => {
                el.exit();
            }
            WindowEvent::Resized(phys) => {
                path_host::resize_surface(phys.width, phys.height);
                let lw = (phys.width as f64 / dpr).round().max(1.0);
                let lh = (phys.height as f64 / dpr).round().max(1.0);
                dispatch_input(c, "resize", &json!({ "width": lw, "height": lh, "dpr": self.opts.dpr }));
                win.request_redraw();
            }
            WindowEvent::ModifiersChanged(m) => {
                self.mods = m.state();
            }
            WindowEvent::CursorMoved { position, .. } => {
                let lx = position.x / dpr;
                let ly = position.y / dpr;
                let dx = lx - self.cursor.0;
                let dy = ly - self.cursor.1;
                self.cursor = (lx, ly);
                dispatch_input(
                    c,
                    "pointermove",
                    &json!({
                        "x": lx, "y": ly, "dx": dx, "dy": dy,
                        "button": 0, "buttons": self.buttons,
                        "ctrlKey": self.mods.control_key(),
                        "shiftKey": self.mods.shift_key(),
                        "altKey": self.mods.alt_key(),
                        "metaKey": self.mods.super_key(),
                    }),
                );
            }
            WindowEvent::MouseInput { state, button, .. } => {
                let (btn_num, mask) = match button {
                    MouseButton::Left => (0, 1u32),
                    MouseButton::Middle => (1, 4u32),
                    MouseButton::Right => (2, 2u32),
                    _ => (0, 1u32),
                };
                if state == ElementState::Pressed {
                    self.buttons |= mask;
                } else {
                    self.buttons &= !mask;
                }
                let kind = if state == ElementState::Pressed { "pointerdown" } else { "pointerup" };
                dispatch_input(
                    c,
                    kind,
                    &json!({
                        "x": self.cursor.0, "y": self.cursor.1, "dx": 0, "dy": 0,
                        "button": btn_num, "buttons": self.buttons,
                        "ctrlKey": self.mods.control_key(),
                        "shiftKey": self.mods.shift_key(),
                        "altKey": self.mods.alt_key(),
                        "metaKey": self.mods.super_key(),
                    }),
                );
            }
            WindowEvent::MouseWheel { delta, .. } => {
                let (dx, dy, mode) = match delta {
                    MouseScrollDelta::LineDelta(x, y) => (-x as f64 * 40.0, -y as f64 * 40.0, 0),
                    MouseScrollDelta::PixelDelta(p) => (-p.x / dpr, -p.y / dpr, 0),
                };
                dispatch_input(
                    c,
                    "wheel",
                    &json!({ "x": self.cursor.0, "y": self.cursor.1, "dx": dx, "dy": dy, "mode": mode }),
                );
            }
            WindowEvent::KeyboardInput { event, .. } => {
                if event.state == ElementState::Pressed && self.mods.super_key() {
                    if let Key::Character(ref ch) = event.logical_key {
                        if ch.eq_ignore_ascii_case("q") || ch.eq_ignore_ascii_case("w") {
                            el.exit();
                            return;
                        }
                    }
                }
                if event.state == ElementState::Pressed && matches!(event.logical_key, Key::Named(NamedKey::Escape)) {
                    el.exit();
                    return;
                }
                let kind = if event.state == ElementState::Pressed { "keydown" } else { "keyup" };
                let key_str = match &event.logical_key {
                    Key::Character(s) => s.to_string(),
                    Key::Named(n) => format!("{n:?}"),
                    _ => String::new(),
                };
                let code_str = match event.physical_key {
                    PhysicalKey::Code(kc) => format!("{kc:?}"),
                    _ => String::new(),
                };
                dispatch_input(
                    c,
                    kind,
                    &json!({
                        "key": key_str,
                        "code": code_str,
                        "ctrlKey": self.mods.control_key(),
                        "shiftKey": self.mods.shift_key(),
                        "altKey": self.mods.alt_key(),
                        "metaKey": self.mods.super_key(),
                    }),
                );
            }
            WindowEvent::RedrawRequested => {
                rt::drain();
                let now = rt::page_now();
                if WAKE_AT.with(|w| w.get()) <= now + 0.5 {
                    WAKE_AT.with(|w| w.set(f64::INFINITY));
                    call_rt(c, "timers", now);
                }
                if WANT_FRAME.with(|w| w.get()) {
                    WANT_FRAME.with(|w| w.set(false));
                    let frame_ms = 1000.0 / self.opts.fps.max(1.0);
                    self.next_frame = (self.next_frame + frame_ms).max(now);
                    call_rt(c, "frame", now);
                }
                if let Some(path) = SHOT.with(|s| s.borrow_mut().take()) {
                    write_shot(Path::new(&path));
                }
                if self.opts.max_frames.is_some_and(|max_f| path_host::frames_rendered() >= max_f) {
                    if let Some(out) = &self.opts.shot {
                        write_shot(out);
                    }
                    el.exit();
                    return;
                }
                if let Some(code) = EXIT.with(|e| e.get()) {
                    self.exit_code = code;
                    el.exit();
                    return;
                }
                if WANT_FRAME.with(|w| w.get()) {
                    win.request_redraw();
                }
            }
            _ => {}
        }
    }

    fn about_to_wait(&mut self, el: &ActiveEventLoop) {
        let (Some(win), Some(cx)) = (&self.window, &self.cx) else { return };
        rt::drain();
        let c = cx.ctx();
        let now = rt::page_now();
        if WAKE_AT.with(|w| w.get()) <= now + 0.5 {
            WAKE_AT.with(|w| w.set(f64::INFINITY));
            call_rt(c, "timers", now);
        }
        if WANT_FRAME.with(|w| w.get()) {
            win.request_redraw();
            el.set_control_flow(ControlFlow::Poll);
        } else {
            let wake = WAKE_AT.with(|w| w.get());
            if wake.is_finite() {
                let ms = (wake - now).max(1.0);
                el.set_control_flow(ControlFlow::WaitUntil(
                    Instant::now() + Duration::from_secs_f64(ms / 1000.0),
                ));
            } else {
                el.set_control_flow(ControlFlow::Wait);
            }
        }
    }

    fn exiting(&mut self, _el: &ActiveEventLoop) {
        path_host::reset();
        rt::reset_page();
        drop(self.cx.take());
        drop(self.window.take());
    }
}

fn main() -> Result<()> {
    let o = parse_opts()?;
    if o.headless {
        std::process::exit(run_headless(o));
    }
    let el = EventLoop::new().context("winit EventLoop")?;
    let mut app = WindowApp {
        opts: o,
        window: None,
        cx: None,
        cursor: (0.0, 0.0),
        buttons: 0,
        mods: ModifiersState::empty(),
        next_frame: 0.0,
        exit_code: 0,
    };
    let _ = el.run_app(&mut app);
    std::process::exit(app.exit_code);
}
