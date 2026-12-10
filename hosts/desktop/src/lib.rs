//! ThreeRT desktop host: a desktop app for macOS in one native process.
//!
//! A window whose pixels are a three.js `WebGPURenderer` scene running on the ThreeRT native
//! runtime (`threert-jsc` = the system JavaScriptCore, `threert-webgpu` = `navigator.gpu` over
//! wgpu/Metal). The app is one script (`app.js`, plus the runtime's `runtime.js`) in the resources
//! directory; it talks to the host through `__native.desktop` (see [`bridge`]). Two kinds of window
//! ([`WindowKind`]):
//!
//! - a **pet**: transparent, borderless, always on top. Only the pixels the scene covers are drawn
//!   and only they take the mouse: every transparent pixel clicks through to the desktop below
//!   (see [`mac`]).
//! - a **saver**: one borderless window over the whole main screen at the screen-saver level
//!   (above the menu bar, the Dock and full-screen apps). It is transparent until the page says
//!   otherwise (`desktop.setOpaque`), so a saver can grow out of the desktop and fade back into it.
//!   With `--idle <s>` it starts hidden and the page shows itself (`desktop.show`) once the Mac has
//!   been left alone that long; it takes the mouse and the keyboard while it shows. `--window`
//!   runs it in an ordinary window instead (development).
//! - an **overlay**: the saver's window, but it never takes the mouse or the keyboard and never
//!   activates the app: light drawn over a desktop that stays in use underneath.
//! - a **window**: a standard titled, resizable, opaque foreground macOS application window.
//!
//! The frame governor is demand-driven: the page asks for frames (`requestAnimationFrame`) only
//! while something moves, and the loop sleeps in `WaitUntil` otherwise — an idle pet costs no
//! frames and no wakeups. Occlusion (and a hidden saver) stops rendering entirely.
//!
//! Usage (every example binary takes the same flags):
//!   <app> [--resources <dir>] [--fps 30] [--size 700x500] [--at x,y] [--dock] [--reset] [--data-dir <dir>]
//!         [--scene <name>] [--stats-json <file>]
//!   <app> --headless 560x520@2 --shot out.png [--test test.js] [--frames 8] [--timeout 120]
//!   <app> --headless 1280x800@1.5 --test director.js --record out.mp4 [--record-fps 60]
//!   saver: <app> [--idle <s>] [--window [1280x800]]
use std::cell::{Cell, RefCell};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use jsc::{Ctx, Value};
use threert_webgpu as webgpu;
use winit::application::ApplicationHandler;
use winit::dpi::{LogicalPosition, LogicalSize};
use winit::event::{ElementState, Ime, MouseButton, MouseScrollDelta, WindowEvent};
use winit::event_loop::{ActiveEventLoop, ControlFlow, EventLoop};
use winit::keyboard::{Key, NamedKey};
use winit::window::{Window, WindowAttributes, WindowId, WindowLevel};

pub mod bridge;
#[cfg(target_os = "macos")]
mod mac;

/// The kind of window an app lives in.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowKind {
    /// a desk pet: a transparent window the size of the pet, clicking through where nothing is drawn
    Pet,
    /// a screensaver: the whole main screen, at the screen-saver level, shown and hidden by the page
    Saver,
    /// an overlay: the saver's window (the whole main screen, above the menu bar and the Dock,
    /// transparent) that never takes the mouse or the keyboard: light over a desktop that stays
    /// in use underneath
    Overlay,
    /// a standard application window: titled, resizable, opaque, foreground (`ActivationPolicy::Regular`)
    Window,
}

/// What an example binary tells the host about itself.
#[derive(Debug, Clone)]
pub struct Spec {
    /// window title and log tag ("Ferris")
    pub name: &'static str,
    /// short id: `out/<id>` is the fallback resources directory, `http://<id>.local/` the page URL
    pub id: &'static str,
    /// the data directory's name under ~/Library/Application Support
    pub data_name: &'static str,
    pub version: &'static str,
    /// default window size (logical px; a saver's `--window`) and frame cap
    pub size: (f64, f64),
    pub fps: f64,
    pub window: WindowKind,
}

/** a saver or an overlay: both cover the main screen */
fn saver() -> bool {
    matches!(spec().window, WindowKind::Saver | WindowKind::Overlay)
}

fn overlay() -> bool {
    spec().window == WindowKind::Overlay
}

fn standard_window() -> bool {
    spec().window == WindowKind::Window
}

static SPEC: std::sync::OnceLock<Spec> = std::sync::OnceLock::new();

pub fn spec() -> &'static Spec {
    SPEC.get().expect("threert_desktop::run sets the spec")
}

/// log line tagged with the app's id
macro_rules! say {
    ($($t:tt)*) => { eprintln!("[{}] {}", $crate::spec().id, format!($($t)*)) };
}
pub(crate) use say;

thread_local! {
    static WAKE_AT: Cell<f64> = const { Cell::new(f64::INFINITY) };
    static WANT_FRAME: Cell<bool> = const { Cell::new(false) };
    static EXIT: Cell<Option<i32>> = const { Cell::new(None) };
    static SHOT: RefCell<Option<String>> = const { RefCell::new(None) };
    static RNG: Cell<u64> = const { Cell::new(0x9e37_79b9_7f4a_7c15) };
    /// the page's context (set once the page exists)
    static PAGE: Cell<Option<Ctx>> = const { Cell::new(None) };
    /** the window's frame on screen (logical points, top-left origin), for `desktop.windowFrame()` */
    static WIN_FRAME: Cell<Option<[f64; 4]>> = const { Cell::new(None) };
    /** --record: the page's clock (ms), advanced by the host instead of by the wall clock */
    static VCLOCK: Cell<Option<f64>> = const { Cell::new(None) };
    static RECORDING: Cell<bool> = const { Cell::new(false) };
}

/// Page time: the virtual clock while recording (--record), else the real one.
pub fn clock() -> f64 {
    VCLOCK.with(|v| v.get()).unwrap_or_else(rt::page_now)
}

/// The window's frame on screen: x, y, width, height in logical points (None headless).
pub fn window_frame() -> Option<[f64; 4]> {
    WIN_FRAME.with(|f| f.get())
}

/// The main screen: its frame and the part windows may use (no menu bar, no Dock), logical points,
/// top-left origin, and its scale (None where the platform can't say).
pub fn screen_info() -> Option<([f64; 4], [f64; 4], f64)> {
    #[cfg(target_os = "macos")]
    {
        mac::screen_info()
    }
    #[cfg(not(target_os = "macos"))]
    {
        None
    }
}

/// The pointer on screen, logical points, top-left origin (None where the platform can't say).
pub fn cursor_position() -> Option<(f64, f64)> {
    #[cfg(target_os = "macos")]
    {
        mac::cursor_position()
    }
    #[cfg(not(target_os = "macos"))]
    {
        None
    }
}

fn note_frame(window: &Window) {
    let s = window.scale_factor();
    let p = window.outer_position().map(|p| p.to_logical::<f64>(s)).ok();
    let z = window.inner_size().to_logical::<f64>(s);
    WIN_FRAME.with(|f| f.set(p.map(|p| [p.x, p.y, z.width, z.height])));
}

/// --record: write the frames the page draws from now on (true), or stop writing (false).
pub fn set_recording(on: bool) {
    RECORDING.with(|r| r.set(on));
}

pub fn page() -> Option<Ctx> {
    PAGE.with(|p| p.get())
}

/// Things the page asks of the window, applied after the current JS call returns.
#[derive(Debug, Clone)]
pub enum HostRequest {
    HitTest(bool),
    Drag,
    Quit,
    Fps(f64),
    Focus,
    SetFrame { x: Option<f64>, y: Option<f64>, w: f64, h: f64 },
    /// float above other windows (true) or sit at the normal window level
    OnTop(bool),
    Cursor(String),
    /// show or hide the system pointer while it is over the window
    CursorVisible(bool),
    /// a saver: show the window and take the keyboard (true), or hide it and give the keyboard back
    Show(bool),
    /// a saver: every pixel is opaque from now on (true), so the window server need not blend the
    /// desktop below; false: transparent again (fading back to the desktop)
    Opaque(bool),
    /** start a fresh copy of the app and quit (the page asked to move house) */
    Relaunch,
}

fn debug() -> bool {
    static D: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *D.get_or_init(|| std::env::var_os("DESKTOP_DEBUG").is_some())
}

thread_local! {
    static REQUESTS: RefCell<Vec<HostRequest>> = const { RefCell::new(Vec::new()) };
}
pub fn request(r: HostRequest) {
    REQUESTS.with(|q| q.borrow_mut().push(r));
}

#[derive(Debug, Clone)]
pub enum UserEvent {
    Wake,
}

pub struct Opts {
    pub resources: PathBuf,
    pub fps: f64,
    pub size: (f64, f64),
    /** --at x,y: where the window goes (logical points, top-left origin), over the saved place */
    pub at: Option<(f64, f64)>,
    pub dock: bool,
    pub reset: bool,
    pub headless: Option<(u32, u32, f64)>,
    pub shot: Option<String>,
    pub frames: u32,
    pub test: Option<String>,
    pub stats: Option<String>,
    pub timeout: f64,
    pub data_dir: Option<PathBuf>,
    pub bench: Option<String>,
    pub scene: Option<String>,
    /** --record <out.mp4>: render offline on a virtual clock and pipe frames to ffmpeg (headless) */
    pub record: Option<String>,
    pub record_fps: f64,
    /** a saver: --window [WxH] runs it in an ordinary window (development) */
    pub window: Option<(f64, f64)>,
    /** a saver: --idle <s> starts hidden; the page shows itself after <s> seconds without input */
    pub idle: Option<f64>,
}

fn parse_opts(spec: &Spec) -> Opts {
    let args: Vec<String> = std::env::args().collect();
    let get = |k: &str| args.iter().position(|x| x == k).and_then(|i| args.get(i + 1)).cloned();
    let has = |k: &str| args.iter().any(|x| x == k);
    let wh = |s: &str| -> Option<(f64, f64)> {
        let (w, h) = s.split_once('x')?;
        Some((w.parse().ok()?, h.parse().ok()?))
    };
    let headless = get("--headless").map(|s| {
        let (wh, dpr) = s.split_once('@').unwrap_or((&s, "1"));
        let (w, h) = wh.split_once('x').unwrap_or(("560", "520"));
        (w.parse().unwrap_or(560), h.parse().unwrap_or(520), dpr.parse().unwrap_or(1.0))
    });
    let size = get("--size")
        .and_then(|s| {
            let (w, h) = s.split_once('x')?;
            Some((w.parse().ok()?, h.parse().ok()?))
        })
        .unwrap_or(spec.size);
    // resources: --resources, else <exe>/../Resources (app bundle), else out/<id>
    let resources = get("--resources").map(PathBuf::from).unwrap_or_else(|| {
        let exe = std::env::current_exe().unwrap_or_default();
        let bundled = exe.parent().and_then(|p| p.parent()).map(|p| p.join("Resources")).unwrap_or_default();
        if bundled.join("app.js").exists() { bundled } else { PathBuf::from("out").join(spec.id) }
    });
    Opts {
        resources,
        fps: get("--fps").and_then(|s| s.parse().ok()).unwrap_or(spec.fps),
        size,
        at: get("--at").and_then(|s| {
            let (x, y) = s.split_once(',')?;
            Some((x.parse().ok()?, y.parse().ok()?))
        }),
        dock: has("--dock"),
        reset: has("--reset"),
        headless,
        shot: get("--shot"),
        frames: get("--frames").and_then(|s| s.parse().ok()).unwrap_or(6),
        test: get("--test"),
        stats: get("--stats-json"),
        timeout: get("--timeout").and_then(|s| s.parse().ok()).unwrap_or(120.0),
        data_dir: get("--data-dir").map(PathBuf::from),
        bench: get("--bench"),
        scene: get("--scene"),
        record: get("--record"),
        record_fps: get("--record-fps").and_then(|s| s.parse().ok()).unwrap_or(60.0),
        window: has("--window").then(|| get("--window").and_then(|s| wh(&s)).unwrap_or(spec.size)),
        idle: get("--idle").and_then(|s| s.parse().ok()),
    }
}

static TOOLS: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn install_sys(c: Ctx, sys: Value) {
    let def = |name: &str, f: Value| sys.set(c, name, f);
    def("now", c.function(|c, _, _| Ok(c.num(clock()))));
    def("wakeAt", c.function(|c, _, a| {
        let t = a.first().map(|v| v.to_num(c)).unwrap_or(f64::INFINITY);
        WAKE_AT.with(|w| w.set(if t.is_nan() { f64::INFINITY } else { t }));
        Ok(c.undefined())
    }));
    def("requestFrame", c.function(|c, _, _| {
        if debug() {
            say!("page requested a frame");
        }
        WANT_FRAME.with(|w| w.set(true));
        Ok(c.undefined())
    }));
    def("log", c.function(|c, _, a| {
        let level = a.first().map(|v| v.to_string(c)).unwrap_or_default();
        let msg = a.get(1).map(|v| v.to_string(c)).unwrap_or_default();
        eprintln!("[{level}] {msg}");
        Ok(c.undefined())
    }));
    def("exit", c.function(|c, _, a| {
        EXIT.with(|e| e.set(Some(a.first().map(|v| v.to_i32(c)).unwrap_or(0))));
        Ok(c.undefined())
    }));
    def("shot", c.function(|c, _, a| {
        let path = a.first().map(|v| v.to_string(c)).unwrap_or_else(|| "shot.png".into());
        SHOT.with(|s| *s.borrow_mut() = Some(path));
        WANT_FRAME.with(|w| w.set(true));
        Ok(c.undefined())
    }));
    def("gc", c.function(|c, _, _| {
        c.gc();
        Ok(c.undefined())
    }));
    def("randomBytes", c.function(|c, _, a| {
        let v = a.first().copied().unwrap_or(c.undefined());
        if let Some(b) = v.bytes(c) {
            RNG.with(|r| {
                let mut x = r.get() ^ (rt::now_ms().to_bits());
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
    }));
    def("locale", c.function(|c, _, _| Ok(c.str(&bridge::locale()))));
    def("storageGet", c.function(|c, _, _| Ok(c.null())));
    def("storageSet", c.function(|c, _, _| Ok(c.undefined())));
    def("resource", c.function(|c, _, _| Ok(c.null())));
    // tools and tests (--test only): write bytes to a file, e.g. a baked asset or a capture
    def("writeFile", c.function(|c, _, a| {
        if !TOOLS.load(std::sync::atomic::Ordering::Relaxed) {
            return Err("writeFile is only available to --test scripts".into());
        }
        let path = a.first().map(|v| v.to_string(c)).unwrap_or_default();
        let Some(bytes) = a.get(1).and_then(|v| v.bytes(c)).map(|b| b.to_vec()) else { return Ok(c.bool(false)) };
        if let Some(dir) = std::path::Path::new(&path).parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        Ok(c.bool(std::fs::write(&path, bytes).is_ok()))
    }));
    for name in ["navigate", "shell"] {
        def(name, c.function(|c, _, _| Ok(c.undefined())));
    }
    def("closeWindow", c.function(|c, _, _| {
        request(HostRequest::Quit);
        Ok(c.undefined())
    }));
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

/// Call a global function of the page with numbers/strings; returns its result.
pub fn call_page(c: Ctx, name: &str, args: &[Value]) -> Option<Value> {
    let f = c.global().get(c, name);
    if !f.is_function(c) {
        return None;
    }
    match c.call(f, None, args) {
        Ok(v) => Some(v),
        Err(e) => {
            eprintln!("[js] {name}: {e}");
            None
        }
    }
}

fn input(c: Ctx, kind: &str, a: f64, b: f64, d: f64, text: Option<&str>) {
    let mut args = vec![c.str(kind), c.num(a), c.num(b), c.num(d)];
    if let Some(t) = text {
        args.push(c.str(t));
    }
    call_page(c, "__desktop_input", &args);
}

/// Is any mouse button physically down right now? Counting press/release events is not enough:
/// `drag_window()` runs AppKit's own drag loop, which swallows the mouse-up — a counter would
/// stay at 1 and the window would never return to click-through.
fn buttons_held(counted: u32) -> bool {
    #[cfg(target_os = "macos")]
    {
        let _ = counted;
        mouse_buttons() != 0
    }
    #[cfg(not(target_os = "macos"))]
    {
        counted > 0
    }
}

/// The mouse buttons physically down now (bit 0 = left; 0 where the platform can't say). A page
/// that started `dragWindow()` polls it to see the drop, since the drag swallows the mouse-up.
pub fn mouse_buttons() -> u32 {
    #[cfg(target_os = "macos")]
    {
        unsafe { objc2_app_kit::NSEvent::pressedMouseButtons() as u32 }
    }
    #[cfg(not(target_os = "macos"))]
    {
        0
    }
}

fn hit(c: Ctx, x: f64, y: f64) -> bool {
    call_page(c, "__desktop_hit", &[c.num(x), c.num(y)]).map(|v| v.to_bool(c)).unwrap_or(true)
}

fn write_shot(tex: &wgpu::Texture, path: &str, opaque: bool) {
    match webgpu::image::read_rgba(webgpu::device(), webgpu::queue(), tex, opaque, !opaque) {
        Ok((w, h, px)) => {
            let png = canvas2d::encode_png(w, h, &px);
            if let Some(dir) = std::path::Path::new(path).parent() {
                let _ = std::fs::create_dir_all(dir);
            }
            match std::fs::write(path, png) {
                Ok(()) => say!("wrote {path} ({w}x{h})"),
                Err(e) => say!("write {path}: {e}"),
            }
        }
        Err(e) => say!("readback failed: {e}"),
    }
}

/// The page: one JavaScriptCore realm with the ThreeRT runtime, WebGPU and the host bridge.
struct Page {
    cx: jsc::Context,
}

impl Page {
    fn boot(o: &Opts, w: f64, h: f64, dpr: f64, target: Option<&wgpu::Texture>) -> Result<Page, String> {
        let read = |name: &str| {
            let p = o.resources.join(name);
            std::fs::read_to_string(&p).map_err(|e| format!("read {}: {e}", p.display()))
        };
        let runtime = read("runtime.js")?;
        let app = read("app.js")?;
        let cx = jsc::Context::new("threert-desktop");
        let c = cx.ctx();
        rt::begin_page(c);
        PAGE.with(|p| p.set(Some(c)));
        let native = c.object();
        c.global().set(c, "__native", native);
        let sys = c.object();
        native.set(c, "sys", sys);
        install_sys(c, sys);
        canvas2d::install(c, native);
        // AudioContext (Web Audio), fetch, WebSocket and the clipboard, as in a browser
        net::install(c, native);
        webgpu::install(c, native);
        // ThreeRT.os: the OS's own assets (an app opts in with the "os" feature)
        #[cfg(feature = "os")]
        os::install(c, native);
        bridge::install(c, native, o);
        c.global().set(
            c,
            "__boot",
            c.json(&format!(
                r#"{{"url":"http://{}.local/","width":{w},"height":{h},"dpr":{dpr},"lang":{},"title":{}}}"#,
                spec().id,
                serde_json::to_string(&bridge::locale()).unwrap(),
                serde_json::to_string(spec().name).unwrap()
            )),
        );
        if let Some(t) = target {
            webgpu::set_window_target(t, w, h);
        }
        c.eval(&runtime, "runtime.js").map_err(|e| format!("runtime.js: {e}"))?;
        c.eval(&app, "app.js").map_err(|e| format!("app.js: {e}"))?;
        let _ = webgpu::end_window_frame();
        if let Some(t) = &o.test {
            let src = std::fs::read_to_string(t).map_err(|e| format!("read {t}: {e}"))?;
            c.eval(&src, t).map_err(|e| format!("{t}: {e}"))?;
        }
        Ok(Page { cx })
    }
    fn ctx(&self) -> Ctx {
        self.cx.ctx()
    }
}

/// One pass of the host loop: posted tasks, timers, plugin timers. Returns the page time.
fn pump(c: Ctx) -> f64 {
    rt::drain();
    for r in rt::take_requests() {
        if let rt::AppRequest::CloseWindow = r {
            request(HostRequest::Quit);
        }
    }
    let now = clock();
    if WAKE_AT.with(|w| w.get()) <= now + 0.5 {
        WAKE_AT.with(|w| w.set(f64::INFINITY));
        call_rt(c, "timers", now);
    }
    now
}

fn next_wake(next_frame: f64, occluded: bool) -> f64 {
    let mut wake = WAKE_AT.with(|w| w.get());
    if WANT_FRAME.with(|w| w.get()) && !occluded {
        wake = wake.min(next_frame);
    }
    wake
}

// ------------------------------------------------------------------------------- headless

fn run_headless(o: Opts, (w, h, dpr): (u32, u32, f64)) -> i32 {
    let (pw, ph) = ((w as f64 * dpr).round() as u32, (h as f64 * dpr).round() as u32);
    let off = webgpu::Offscreen::new(pw, ph, wgpu::TextureFormat::Bgra8Unorm);
    if o.record.is_some() {
        VCLOCK.with(|v| v.set(Some(0.0)));
    }
    let page = match Page::boot(&o, w as f64, h as f64, dpr, Some(off.texture())) {
        Ok(p) => p,
        Err(e) => {
            say!("{e}");
            return 1;
        }
    };
    let c = page.ctx();
    let start = Instant::now();
    let mut frames = 0u32;
    let mut next_frame = 0.0;
    let mut last_opaque = true;
    let mut encoder: Option<Encoder> = None;
    let step = 1000.0 / o.record_fps.max(1.0);
    let mut fps = o.fps;
    let mut stats = FrameStats::default();
    let code = loop {
        if let Some(code) = EXIT.with(|e| e.get()) {
            break code;
        }
        if start.elapsed().as_secs_f64() > o.timeout {
            say!("headless timeout");
            break 3;
        }
        let now = pump(c);
        for r in REQUESTS.with(|q| std::mem::take(&mut *q.borrow_mut())) {
            match r {
                HostRequest::Quit => EXIT.with(|e| e.set(Some(0))),
                HostRequest::Fps(f) => fps = f.clamp(1.0, 240.0),
                _ => {}
            }
        }

        if let Some(path) = &o.record {
            // offline: one frame per step of the virtual clock, as fast as the GPU and the encoder go
            if WANT_FRAME.with(|f| f.get()) {
                WANT_FRAME.with(|f| f.set(false));
                webgpu::set_window_target(off.texture(), w as f64, h as f64);
                call_rt(c, "frame", now);
                let fr = webgpu::end_window_frame();
                webgpu::wait_idle();
                if fr.drew {
                    frames += 1;
                    last_opaque = fr.opaque;
                    if RECORDING.with(|r| r.get()) {
                        encoder.get_or_insert_with(|| Encoder::start(path, pw, ph, o.record_fps)).frame(off.texture());
                    }
                    if let Some(p) = SHOT.with(|s| s.borrow_mut().take()) {
                        write_shot(off.texture(), &p, fr.opaque);
                    }
                } else if let Some(enc) = encoder.as_mut().filter(|_| RECORDING.with(|r| r.get()) && frames > 0) {
                    // a frame callback that drew nothing: the picture stays, and so does its time
                    enc.frame(off.texture());
                }
                VCLOCK.with(|v| v.set(Some(now + step)));
                continue;
            }
            // nothing to draw
            let wake = WAKE_AT.with(|w| w.get());
            if let Some(enc) = encoder.as_mut().filter(|_| RECORDING.with(|r| r.get()) && frames > 0) {
                // while recording, a pause is part of the video: the picture stays on screen for as
                // long as page time passes (in real time when only native work can end it)
                if !wake.is_finite() {
                    std::thread::sleep(Duration::from_secs_f64(step / 1000.0));
                }
                enc.frame(off.texture());
                VCLOCK.with(|v| v.set(Some(now + step)));
            } else if wake.is_finite() {
                // not recording yet: jump to the next timer
                VCLOCK.with(|v| v.set(Some(wake.max(now))));
            } else {
                // wait (really) for native work to answer
                std::thread::sleep(Duration::from_millis(1));
            }
            webgpu::poll();
            continue;
        }
        if WANT_FRAME.with(|f| f.get()) && now >= next_frame {
            WANT_FRAME.with(|f| f.set(false));
            next_frame = (next_frame + 1000.0 / fps.max(1.0)).max(now);
            let t0 = Instant::now();
            webgpu::set_window_target(off.texture(), w as f64, h as f64);
            call_rt(c, "frame", now);
            let fr = webgpu::end_window_frame();
            if fr.drew && o.stats.is_some() {
                // the frame's full cost: until the GPU is done with it
                webgpu::wait_idle();
                stats.frame.push(t0.elapsed().as_secs_f32() * 1000.0);
            }
            if fr.drew {
                frames += 1;
                last_opaque = fr.opaque;
                if let Some(path) = SHOT.with(|s| s.borrow_mut().take()) {
                    write_shot(off.texture(), &path, fr.opaque);
                } else if o.test.is_none() && frames >= o.frames {
                    if let Some(path) = &o.shot {
                        write_shot(off.texture(), path, fr.opaque);
                    }
                    break 0;
                }
            }
            webgpu::wait_idle();
            continue;
        }
        // a shot asked for while the page is at rest: the picture on screen is the last frame
        if frames > 0 && !WANT_FRAME.with(|f| f.get()) && !rt::frame_pending(c) {
            if let Some(path) = SHOT.with(|s| s.borrow_mut().take()) {
                webgpu::wait_idle();
                write_shot(off.texture(), &path, last_opaque);
            }
        }
        webgpu::poll();
        let wake = next_wake(next_frame, false);
        let ms = (wake - rt::page_now()).clamp(0.0, 20.0);
        if ms > 0.25 {
            std::thread::sleep(Duration::from_secs_f64(ms / 1000.0));
        }
    };
    if let Some(enc) = encoder {
        enc.finish(frames);
    }
    if let Some(path) = &o.stats {
        let mut s = stats.json(fps);
        s["frames"] = frames.into();
        s["headless"] = serde_json::json!({ "width": pw, "height": ph });
        write_stats(path, Some(c), s);
    }
    rt::reset_page();
    drop(page);
    code
}

/// `--record`: raw RGBA frames into ffmpeg's stdin, H.264 out.
struct Encoder {
    child: std::process::Child,
    path: String,
    written: u32,
}

impl Encoder {
    fn start(path: &str, w: u32, h: u32, fps: f64) -> Encoder {
        use std::process::{Command, Stdio};
        if let Some(dir) = std::path::Path::new(path).parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let child = Command::new("ffmpeg")
            .args(["-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", &format!("{w}x{h}"), "-r", &format!("{fps}"), "-i", "-"])
            .args(["-c:v", "libx264", "-preset", "slow", "-crf", "17", "-pix_fmt", "yuv420p", "-movflags", "+faststart", path])
            .stdin(Stdio::piped())
            .spawn()
            .expect("ffmpeg (brew install ffmpeg)");
        say!("recording {w}x{h} @{fps} → {path}");
        Encoder { child, path: path.to_string(), written: 0 }
    }
    fn frame(&mut self, tex: &wgpu::Texture) {
        use std::io::Write;
        match webgpu::image::read_rgba(webgpu::device(), webgpu::queue(), tex, true, false) {
            Ok((_, _, px)) => {
                if let Some(stdin) = self.child.stdin.as_mut()
                    && stdin.write_all(&px).is_ok()
                {
                    self.written += 1;
                }
            }
            Err(e) => say!("readback failed: {e}"),
        }
    }
    fn finish(mut self, drawn: u32) {
        drop(self.child.stdin.take());
        let ok = self.child.wait().map(|s| s.success()).unwrap_or(false);
        say!("recorded {} frames ({} drawn) → {} ({})", self.written, drawn, self.path, if ok { "ok" } else { "ffmpeg failed" });
    }
}

/// `--stats-json`: how the frames went. Windowed, `intervals_ms` are the gaps between the presents
/// of frames the page asked for back to back (an animation: rests don't count), `frame_ms` the
/// host's time for one frame (the page's frame callbacks, encoding and submitting, waiting for a
/// drawable, presenting) and `acquire_ms` the drawable wait inside it (the display's
/// back-pressure). Headless, `frame_ms` runs until the GPU has finished the frame: its full cost.
#[derive(Default)]
struct FrameStats {
    intervals: Vec<f32>,
    frame: Vec<f32>,
    acquire: Vec<f32>,
    last_present: Option<Instant>,
    /// the last frame asked for the next one
    continuous: bool,
}

impl FrameStats {
    fn summary(v: &[f32]) -> serde_json::Value {
        if v.is_empty() {
            return serde_json::Value::Null;
        }
        let mut s = v.to_vec();
        s.sort_by(|a, b| a.total_cmp(b));
        let r = |x: f64| (x * 1000.0).round() / 1000.0;
        let q = |p: f64| r(s[((s.len() - 1) as f64 * p).round() as usize] as f64);
        let mean = s.iter().map(|&x| x as f64).sum::<f64>() / s.len() as f64;
        serde_json::json!({ "n": s.len(), "mean": r(mean), "p50": q(0.5), "p90": q(0.9), "p99": q(0.99), "max": q(1.0) })
    }

    fn json(&self, fps: f64) -> serde_json::Value {
        let budget = 1000.0 / fps.max(1.0);
        serde_json::json!({
            "fps_cap": fps,
            "intervals_ms": Self::summary(&self.intervals),
            // presents later than one and a half frame budgets: a frame the display showed twice
            "missed": self.intervals.iter().filter(|&&i| i as f64 > budget * 1.5).count(),
            "frame_ms": Self::summary(&self.frame),
            "acquire_ms": Self::summary(&self.acquire),
        })
    }
}

/// The stats file: the host's numbers, plus whatever the page reports from `__desktop_stats()`
/// (a JSON string) under "page".
fn write_stats(path: &str, c: Option<Ctx>, mut s: serde_json::Value) {
    if let Some(c) = c {
        if let Some(v) = call_page(c, "__desktop_stats", &[]) {
            if let Ok(p) = serde_json::from_str::<serde_json::Value>(&v.to_string(c)) {
                s["page"] = p;
            }
        }
    }
    let _ = std::fs::write(path, serde_json::to_string_pretty(&s).unwrap_or_default());
}

// ------------------------------------------------------------------------------- windowed

struct Win {
    window: Arc<Window>,
    surface: wgpu::Surface<'static>,
    config: wgpu::SurfaceConfiguration,
    scale: f64,
    occluded: bool,
    passthrough: bool,
    cursor: (f64, f64),
    /// on screen: a pet from its first frame on, a saver while the page shows it
    shown: bool,
    /// a saver covering the screen (not its `--window`)
    cover: bool,
}

struct App {
    o: Opts,
    win: Option<Win>,
    page: Option<Page>,
    next_frame: f64,
    fps: f64,
    frames: u64,
    started: Instant,
    ttff: Option<f64>,
    exit: Option<i32>,
    modifiers: winit::keyboard::ModifiersState,
    buttons_down: u32,
    /// wake-ups that would have drawn nothing (no drawable acquired)
    skipped: u64,
    /// when to collect the page's loading garbage (file buffers, decoded data): JavaScriptCore
    /// collects as it allocates, and a resting page allocates nothing, so it would keep it all
    gc_at: Option<Instant>,
    /// a saver waits hidden until the page shows it (`--idle`); everything else shows at once
    want_shown: bool,
    stats: FrameStats,
}

impl App {
    fn logical(&self) -> (f64, f64) {
        let w = self.win.as_ref().unwrap();
        (w.config.width as f64 / w.scale, w.config.height as f64 / w.scale)
    }

    fn create(&mut self, el: &ActiveEventLoop) -> Result<(), String> {
        if saver() {
            return self.create_saver(el);
        }
        let is_window = standard_window();
        let saved = if is_window { self.o.at } else { self.o.at.or_else(bridge::load_window_pos) };
        let mut attrs = if is_window {
            WindowAttributes::default()
                .with_title(spec().name)
                .with_inner_size(LogicalSize::new(self.o.size.0, self.o.size.1))
                .with_transparent(false)
                .with_decorations(true)
                .with_resizable(true)
                .with_visible(false)
        } else {
            WindowAttributes::default()
                .with_title(spec().name)
                .with_inner_size(LogicalSize::new(self.o.size.0, self.o.size.1))
                .with_transparent(true)
                .with_decorations(false)
                .with_resizable(false)
                .with_window_level(WindowLevel::AlwaysOnTop)
                .with_visible(false)
        };
        #[cfg(target_os = "macos")]
        if !is_window {
            use winit::platform::macos::WindowAttributesExtMacOS;
            attrs = attrs.with_has_shadow(false).with_accepts_first_mouse(true);
        }
        if let Some((x, y)) = saved {
            attrs = attrs.with_position(LogicalPosition::new(x, y));
        }
        let window = Arc::new(el.create_window(attrs).map_err(|e| format!("window: {e}"))?);
        if !is_window && saved.is_none() {
            // first run: bottom-right of the main screen, above the Dock
            if let Some(m) = window.current_monitor().or_else(|| el.primary_monitor()) {
                let s = m.scale_factor();
                let size = m.size().to_logical::<f64>(s);
                let pos = m.position().to_logical::<f64>(s);
                window.set_outer_position(LogicalPosition::new(
                    pos.x + size.width - self.o.size.0 - 24.0,
                    pos.y + size.height - self.o.size.1 - 90.0,
                ));
            }
        }
        let scale = window.scale_factor();
        let size = window.inner_size();
        let surface = webgpu::instance().create_surface(window.clone()).map_err(|e| format!("surface: {e}"))?;
        let caps = surface.get_capabilities(webgpu::adapter());
        let alpha_mode = if is_window {
            [wgpu::CompositeAlphaMode::Opaque, wgpu::CompositeAlphaMode::Auto]
                .into_iter()
                .find(|m| caps.alpha_modes.contains(m))
                .unwrap_or(caps.alpha_modes[0])
        } else {
            [wgpu::CompositeAlphaMode::PreMultiplied, wgpu::CompositeAlphaMode::PostMultiplied, wgpu::CompositeAlphaMode::Inherit]
                .into_iter()
                .find(|m| caps.alpha_modes.contains(m))
                .ok_or_else(|| format!("no transparent alpha mode in {:?}", caps.alpha_modes))?
        };
        let format = if caps.formats.contains(&wgpu::TextureFormat::Bgra8Unorm) { wgpu::TextureFormat::Bgra8Unorm } else { caps.formats[0] };
        let mut usage = wgpu::TextureUsages::RENDER_ATTACHMENT;
        if caps.usages.contains(wgpu::TextureUsages::COPY_SRC) {
            usage |= wgpu::TextureUsages::COPY_SRC;
        }
        let config = wgpu::SurfaceConfiguration {
            usage,
            format,
            width: size.width.max(1),
            height: size.height.max(1),
            present_mode: wgpu::PresentMode::Fifo,
            desired_maximum_frame_latency: 2,
            alpha_mode,
            view_formats: vec![],
        };
        surface.configure(webgpu::device(), &config);
        window.set_ime_allowed(true);
        #[cfg(target_os = "macos")]
        if !is_window {
            mac::configure_window(&window);
            mac::track_mouse(&window);
            if !self.o.dock {
                mac::stay_in_background(&window);
            }
        }
        note_frame(&window);
        self.win = Some(Win {
            window,
            surface,
            config,
            scale,
            occluded: false,
            passthrough: false,
            cursor: (-1.0, -1.0),
            shown: false,
            cover: false,
        });
        self.boot_page(scale)
    }

    fn boot_page(&mut self, scale: f64) -> Result<(), String> {
        let (lw, lh) = self.logical();
        let page = Page::boot(&self.o, lw, lh, scale, None)?;
        self.page = Some(page);
        WANT_FRAME.with(|w| w.set(true));
        Ok(())
    }

    /// A saver: one borderless, transparent window over the main screen at the screen-saver level
    /// (or, with `--window`, an ordinary window). It stays hidden until its first frame is drawn
    /// and the page wants it shown.
    fn create_saver(&mut self, el: &ActiveEventLoop) -> Result<(), String> {
        let cover = self.o.window.is_none();
        let monitor = el.primary_monitor().or_else(|| el.available_monitors().next());
        let (pos, size) = match (&monitor, cover) {
            (Some(m), true) => {
                let s = m.scale_factor();
                (Some(m.position().to_logical::<f64>(s)), m.size().to_logical::<f64>(s))
            }
            _ => {
                let (w, h) = self.o.window.unwrap_or(spec().size);
                (None, LogicalSize::new(w, h))
            }
        };
        let mut attrs = WindowAttributes::default()
            .with_title(spec().name)
            .with_inner_size(size)
            .with_decorations(!cover)
            .with_resizable(!cover)
            .with_transparent(cover)
            .with_visible(false);
        if let Some(p) = pos {
            attrs = attrs.with_position(LogicalPosition::new(p.x, p.y));
        }
        #[cfg(target_os = "macos")]
        {
            use winit::platform::macos::WindowAttributesExtMacOS;
            attrs = attrs.with_has_shadow(!cover);
        }
        let window = Arc::new(el.create_window(attrs).map_err(|e| format!("window: {e}"))?);
        #[cfg(target_os = "macos")]
        if cover {
            mac::cover_screen(&window);
        }
        if overlay() {
            // every click goes to whatever is below; and the window never activates the app
            let _ = window.set_cursor_hittest(false);
            #[cfg(target_os = "macos")]
            mac::stay_in_background(&window);
        }
        let scale = window.scale_factor();
        let size = window.inner_size();
        let surface = webgpu::instance().create_surface(window.clone()).map_err(|e| format!("surface: {e}"))?;
        let caps = surface.get_capabilities(webgpu::adapter());
        // covering the screen: transparent until the page says it is opaque; a --window is opaque
        let alpha_mode = if cover {
            [wgpu::CompositeAlphaMode::PreMultiplied, wgpu::CompositeAlphaMode::PostMultiplied, wgpu::CompositeAlphaMode::Inherit]
                .into_iter()
                .find(|m| caps.alpha_modes.contains(m))
                .unwrap_or(caps.alpha_modes[0])
        } else {
            wgpu::CompositeAlphaMode::Opaque
        };
        let format = if caps.formats.contains(&wgpu::TextureFormat::Bgra8Unorm) { wgpu::TextureFormat::Bgra8Unorm } else { caps.formats[0] };
        let mut usage = wgpu::TextureUsages::RENDER_ATTACHMENT;
        if caps.usages.contains(wgpu::TextureUsages::COPY_SRC) {
            usage |= wgpu::TextureUsages::COPY_SRC;
        }
        let config = wgpu::SurfaceConfiguration {
            usage,
            format,
            width: size.width.max(1),
            height: size.height.max(1),
            present_mode: wgpu::PresentMode::Fifo,
            desired_maximum_frame_latency: 2,
            alpha_mode,
            view_formats: vec![],
        };
        surface.configure(webgpu::device(), &config);
        note_frame(&window);
        self.win = Some(Win { window, surface, config, scale, occluded: false, passthrough: false, cursor: (-1.0, -1.0), shown: false, cover });
        self.boot_page(scale)
    }

    /// A saver: show it (activating the app, so the keyboard comes here) or hide it (and hand the
    /// keyboard back to the app that had it). The first show waits for a drawn frame.
    fn set_shown(&mut self, on: bool) {
        self.want_shown = on;
        let Some(w) = self.win.as_mut() else { return };
        if w.shown == on || (on && self.ttff.is_none()) {
            return;
        }
        w.shown = on;
        if on {
            #[cfg(target_os = "macos")]
            if w.cover {
                mac::unhide_app();
            }
            w.window.set_visible(true);
            #[cfg(target_os = "macos")]
            if w.cover {
                mac::cover_screen(&w.window);
            }
            // a saver takes the keyboard; an overlay leaves it where it is
            if !overlay() {
                #[cfg(target_os = "macos")]
                if w.cover {
                    mac::activate();
                }
                w.window.focus_window();
            }
            WANT_FRAME.with(|f| f.set(true));
        } else {
            w.window.set_cursor_visible(true);
            w.window.set_visible(false);
            // hiding the app hands the keyboard back to the app that was active before
            #[cfg(target_os = "macos")]
            if w.cover && !overlay() {
                mac::hide_app();
            }
        }
        if debug() {
            say!("shown={on}");
        }
        if let Some(p) = &self.page {
            let c = p.ctx();
            input(c, "visibility", if on { 1.0 } else { 0.0 }, 0.0, 0.0, None);
        }
    }

    /// A saver: opaque (the window server can skip what is below) or see-through again.
    fn set_opaque(&mut self, on: bool) {
        let Some(w) = self.win.as_mut() else { return };
        if !w.cover {
            return;
        }
        let caps = w.surface.get_capabilities(webgpu::adapter());
        let mode = if on {
            wgpu::CompositeAlphaMode::Opaque
        } else {
            [wgpu::CompositeAlphaMode::PreMultiplied, wgpu::CompositeAlphaMode::PostMultiplied]
                .into_iter()
                .find(|m| caps.alpha_modes.contains(m))
                .unwrap_or(caps.alpha_modes[0])
        };
        if w.config.alpha_mode != mode {
            w.config.alpha_mode = mode;
            w.surface.configure(webgpu::device(), &w.config);
            #[cfg(target_os = "macos")]
            mac::set_window_opaque(&w.window, on);
            if debug() {
                say!("opaque={on}");
            }
        }
    }

    fn set_passthrough(&mut self, on: bool) {
        let Some(w) = self.win.as_mut() else { return };
        if w.passthrough != on {
            if debug() {
                say!("passthrough={on}");
            }
            w.passthrough = on;
            let _ = w.window.set_cursor_hittest(!on);
        }
    }

    fn apply_requests(&mut self) {
        for r in REQUESTS.with(|q| std::mem::take(&mut *q.borrow_mut())) {
            match r {
                HostRequest::Quit => self.exit = Some(0),
                HostRequest::HitTest(on) => self.set_passthrough(!on),
                HostRequest::Drag => {
                    if let Some(w) = &self.win {
                        let _ = w.window.drag_window();
                    }
                    // the drag loop consumed the mouse-up
                    self.buttons_down = 0;
                }
                HostRequest::Relaunch => {
                    if let Some(w) = &self.win {
                        if let Ok(p) = w.window.outer_position() {
                            let l = p.to_logical::<f64>(w.scale);
                            bridge::save_window_pos(l.x, l.y);
                        }
                    }
                    // the same binary and arguments, minus a one-off --scene (config decides now)
                    let mut args: Vec<String> = std::env::args().skip(1).collect();
                    if let Some(i) = args.iter().position(|a| a == "--scene") {
                        args.drain(i..(i + 2).min(args.len()));
                    }
                    if let Ok(exe) = std::env::current_exe() {
                        let _ = std::process::Command::new(exe).args(args).spawn();
                    }
                    self.exit = Some(0);
                }
                HostRequest::OnTop(on) => {
                    if let Some(w) = &self.win {
                        w.window.set_window_level(if on { WindowLevel::AlwaysOnTop } else { WindowLevel::Normal });
                    }
                }
                HostRequest::Cursor(name) => {
                    if let Some(w) = &self.win {
                        use winit::window::CursorIcon as I;
                        w.window.set_cursor(match name.as_str() {
                            "pointer" => I::Pointer,
                            "text" => I::Text,
                            "grab" => I::Grab,
                            "grabbing" => I::Grabbing,
                            "move" => I::Move,
                            _ => I::Default,
                        });
                    }
                }
                HostRequest::CursorVisible(on) => {
                    if let Some(w) = &self.win {
                        w.window.set_cursor_visible(on);
                    }
                }
                HostRequest::Show(on) => {
                    if saver() {
                        self.set_shown(on);
                    }
                }
                HostRequest::Opaque(on) => self.set_opaque(on),
                HostRequest::Fps(f) => self.fps = f.clamp(1.0, 240.0),
                HostRequest::Focus => {
                    if let Some(w) = &self.win {
                        w.window.focus_window();
                    }
                }
                HostRequest::SetFrame { x, y, w: ww, h: hh } => {
                    if let Some(w) = &self.win {
                        if let (Some(x), Some(y)) = (x, y) {
                            w.window.set_outer_position(LogicalPosition::new(x, y));
                        }
                        let _ = w.window.request_inner_size(LogicalSize::new(ww, hh));
                        note_frame(&w.window);
                    }
                }
            }
        }
    }

    fn render(&mut self, now: f64) {
        let Some(page) = &self.page else { return };
        let c = page.ctx();
        // nothing will draw (no frame callbacks pending: a redraw request, an occlusion change, a
        // frame the page asked for and cancelled): don't acquire a drawable for it
        if !rt::frame_pending(c) && SHOT.with(|s| s.borrow().is_none()) {
            self.skipped += 1;
            if debug() {
                say!("frame skipped: nothing to draw ({} so far)", self.skipped);
            }
            return;
        }
        let Some(w) = self.win.as_mut() else { return };
        let t0 = Instant::now();
        let frame = match w.surface.get_current_texture() {
            Ok(f) => f,
            Err(wgpu::SurfaceError::Lost | wgpu::SurfaceError::Outdated) => {
                w.surface.configure(webgpu::device(), &w.config);
                WANT_FRAME.with(|f| f.set(true));
                return;
            }
            Err(e) => {
                say!("surface: {e:?}");
                WANT_FRAME.with(|f| f.set(true));
                return;
            }
        };
        let acquired = t0.elapsed();
        let (lw, lh) = (w.config.width as f64 / w.scale, w.config.height as f64 / w.scale);
        webgpu::set_window_target(&frame.texture, lw, lh);
        call_rt(c, "frame", now);
        let fr = webgpu::end_window_frame();
        if debug() {
            say!("frame {} drew={} blitted={} opaque={} size={}x{} fmt={:?} alpha={:?}", self.frames, fr.drew, fr.blitted, fr.opaque, w.config.width, w.config.height, w.config.format, w.config.alpha_mode);
        }
        if fr.drew {
            if let Some(path) = SHOT.with(|s| s.borrow_mut().take()) {
                write_shot(&frame.texture, &path, fr.opaque);
            }
            w.window.pre_present_notify();
            frame.present();
            self.frames += 1;
            let done = Instant::now();
            if self.o.stats.is_some() {
                let st = &mut self.stats;
                if let (true, Some(last)) = (st.continuous, st.last_present) {
                    st.intervals.push((done - last).as_secs_f32() * 1000.0);
                }
                st.last_present = Some(done);
                st.frame.push((done - t0).as_secs_f32() * 1000.0);
                st.acquire.push(acquired.as_secs_f32() * 1000.0);
            }
            if self.ttff.is_none() {
                let t = self.started.elapsed().as_secs_f64() * 1000.0;
                self.ttff = Some(t);
                say!("first frame after {t:.0} ms");
                self.gc_at = Some(Instant::now() + Duration::from_secs(3));
                if saver() {
                    // drawn hidden; shown now unless the page waits (--idle)
                    if self.want_shown {
                        self.set_shown(true);
                    }
                } else {
                    w.window.set_visible(true);
                    w.shown = true;
                }
            }
        }
        // did the page ask for the next frame while drawing this one (an animation)?
        self.stats.continuous = WANT_FRAME.with(|f| f.get());
    }

    fn step(&mut self, el: &ActiveEventLoop) {
        let Some(page) = &self.page else { return };
        let c = page.ctx();
        let now = pump(c);
        self.apply_requests();
        if let Some(code) = EXIT.with(|e| e.get()) {
            self.exit = Some(code);
        }
        if let Some(code) = self.exit {
            self.shutdown(code);
            el.exit();
            return;
        }
        // covered, or a saver hidden (waiting for idle): no frames at all; the first frame is
        // always drawn (hidden), so the window shows with a picture in it
        let occluded = self.win.as_ref().is_none_or(|w| w.occluded || (saver() && !w.shown && self.ttff.is_some()));
        if !occluded {
            self.stats.continuous &= WANT_FRAME.with(|f| f.get());
        }
        if WANT_FRAME.with(|f| f.get()) && !occluded && now >= self.next_frame {
            WANT_FRAME.with(|f| f.set(false));
            self.next_frame = (self.next_frame + 1000.0 / self.fps).max(now);
            self.render(now);
            self.apply_requests();
        }
        webgpu::poll();
        if self.gc_at.is_some_and(|t| Instant::now() >= t) {
            self.gc_at = None;
            rt::collect_garbage(c);
            if debug() {
                say!("collected the page's loading garbage");
            }
        }
        let wake = next_wake(self.next_frame, occluded);
        let mut until = wake.is_finite().then(|| Instant::now() + Duration::from_secs_f64((wake - rt::page_now()).max(0.0) / 1000.0));
        if let Some(t) = self.gc_at {
            until = Some(until.map_or(t, |u| u.min(t)));
        }
        el.set_control_flow(until.map_or(ControlFlow::Wait, ControlFlow::WaitUntil));
    }

    fn shutdown(&mut self, code: i32) {
        if let Some(w) = &self.win {
            if let Ok(p) = w.window.outer_position() {
                let l = p.to_logical::<f64>(w.scale);
                bridge::save_window_pos(l.x, l.y);
            }
        }
        if let Some(page) = &self.page {
            call_page(page.ctx(), "__desktop_quit", &[]);
        }
        if let Some(path) = &self.o.stats {
            let mut s = self.stats.json(self.fps);
            s["frames"] = self.frames.into();
            s["ttff_ms"] = self.ttff.into();
            s["uptime_s"] = self.started.elapsed().as_secs_f64().into();
            s["skipped"] = self.skipped.into();
            if let Some(w) = &self.win {
                s["window"] = serde_json::json!({ "width": w.config.width, "height": w.config.height, "scale": w.scale });
            }
            write_stats(path, self.page.as_ref().map(|p| p.ctx()), s);
        }
        say!("exit {code}: {} frames in {:.1}s", self.frames, self.started.elapsed().as_secs_f64());
        rt::reset_page();
        self.page = None;
    }
}

impl ApplicationHandler<UserEvent> for App {
    fn resumed(&mut self, el: &ActiveEventLoop) {
        if self.win.is_some() {
            return;
        }
        if let Err(e) = self.create(el) {
            say!("{e}");
            self.exit = Some(1);
            el.exit();
        }
    }

    fn user_event(&mut self, el: &ActiveEventLoop, ev: UserEvent) {
        let UserEvent::Wake = ev;
        self.step(el);
    }

    fn window_event(&mut self, el: &ActiveEventLoop, _id: WindowId, ev: WindowEvent) {
        let Some(page) = &self.page else { return };
        let c = page.ctx();
        let Some(w) = self.win.as_mut() else { return };
        match ev {
            WindowEvent::CloseRequested => self.exit = Some(0),
            WindowEvent::Resized(size) => {
                w.config.width = size.width.max(1);
                w.config.height = size.height.max(1);
                w.surface.configure(webgpu::device(), &w.config);
                let (lw, lh) = (w.config.width as f64 / w.scale, w.config.height as f64 / w.scale);
                let rtv = c.global().get(c, "__rt");
                let f = rtv.get(c, "windowEvent");
                if f.is_function(c) {
                    let _ = c.call(f, Some(rtv), &[c.str("resize"), c.num(lw), c.num(lh), c.num(w.scale)]);
                }
                WANT_FRAME.with(|f| f.set(true));
            }
            WindowEvent::ScaleFactorChanged { scale_factor, .. } => {
                w.scale = scale_factor;
                WANT_FRAME.with(|f| f.set(true));
            }
            WindowEvent::Occluded(occ) => {
                if debug() {
                    say!("occluded={occ}");
                }
                w.occluded = occ;
                input(c, "visibility", if occ { 0.0 } else { 1.0 }, 0.0, 0.0, None);
                if !occ {
                    WANT_FRAME.with(|f| f.set(true));
                }
            }
            WindowEvent::Focused(f) => input(c, "focus", if f { 1.0 } else { 0.0 }, 0.0, 0.0, None),
            WindowEvent::Moved(_) => {
                // where the window is now (logical points): the page may be moving it, or the system
                note_frame(&w.window);
                if let Some([x, y, _, _]) = window_frame() {
                    input(c, "moved", x, y, 0.0, None);
                }
            }
            WindowEvent::CursorMoved { position, .. } if saver() || standard_window() => {
                let (x, y) = (position.x / w.scale, position.y / w.scale);
                w.cursor = (x, y);
                input(c, "move", x, y, 0.0, None);
            }
            WindowEvent::CursorMoved { position, .. } => {
                let (x, y) = (position.x / w.scale, position.y / w.scale);
                w.cursor = (x, y);
                // the tracking area (mac::track_mouse) reports moves over the window whether it
                // takes the mouse or not, so the window flips here, on the move that needs it
                if buttons_held(self.buttons_down) {
                    // a press or a drag that began on the pet: it keeps the mouse until the release
                    input(c, "move", x, y, 0.0, None);
                } else if hit(c, x, y) {
                    self.set_passthrough(false);
                    input(c, "move", x, y, 0.0, None);
                } else if w.passthrough {
                    // over the window, on a transparent pixel: the page may still care
                    if debug() {
                        say!("near ({x:.0},{y:.0})");
                    }
                    input(c, "near", x, y, 0.0, None);
                } else {
                    input(c, "move", x, y, 0.0, None);
                    self.set_passthrough(true);
                }
            }
            WindowEvent::CursorLeft { .. } => {
                if !buttons_held(self.buttons_down) {
                    self.buttons_down = 0;
                    input(c, "leave", 0.0, 0.0, 0.0, None);
                }
            }
            WindowEvent::MouseInput { state, button, .. } => {
                let b = match button {
                    MouseButton::Left => 0.0,
                    MouseButton::Middle => 1.0,
                    MouseButton::Right => 2.0,
                    _ => 3.0,
                };
                let (x, y) = w.cursor;
                match state {
                    ElementState::Pressed => {
                        self.buttons_down += 1;
                        input(c, "down", x, y, b, None);
                    }
                    ElementState::Released => {
                        self.buttons_down = self.buttons_down.saturating_sub(1);
                        input(c, "up", x, y, b, None);
                    }
                }
            }
            WindowEvent::MouseWheel { delta, .. } => {
                let (dx, dy, lines) = match delta {
                    MouseScrollDelta::LineDelta(x, y) => (x as f64 * 40.0, y as f64 * 40.0, 1.0),
                    MouseScrollDelta::PixelDelta(p) => (p.x / w.scale, p.y / w.scale, 0.0),
                };
                input(c, "wheel", dx, dy, lines, None);
            }
            WindowEvent::PinchGesture { delta, .. } => input(c, "pinch", delta, 0.0, 0.0, None),
            WindowEvent::RotationGesture { delta, .. } => input(c, "twist", delta as f64, 0.0, 0.0, None),
            WindowEvent::DoubleTapGesture { .. } => input(c, "smartzoom", 0.0, 0.0, 0.0, None),
            WindowEvent::ModifiersChanged(m) => {
                self.modifiers = m.state();
                let s = self.modifiers;
                let mods = (s.super_key() as u32) | ((s.control_key() as u32) << 1) | ((s.alt_key() as u32) << 2) | ((s.shift_key() as u32) << 3);
                input(c, "mods", mods as f64, 0.0, 0.0, None);
            }
            WindowEvent::KeyboardInput { event, is_synthetic: false, .. } => {
                if event.state == ElementState::Pressed {
                    let mods = (self.modifiers.super_key() as u32) | ((self.modifiers.control_key() as u32) << 1) | ((self.modifiers.alt_key() as u32) << 2) | ((self.modifiers.shift_key() as u32) << 3);
                    let name = match &event.logical_key {
                        Key::Named(NamedKey::Enter) => "Enter".to_string(),
                        Key::Named(NamedKey::Backspace) => "Backspace".into(),
                        Key::Named(NamedKey::Delete) => "Delete".into(),
                        Key::Named(NamedKey::Escape) => "Escape".into(),
                        Key::Named(NamedKey::Tab) => "Tab".into(),
                        Key::Named(NamedKey::ArrowLeft) => "ArrowLeft".into(),
                        Key::Named(NamedKey::ArrowRight) => "ArrowRight".into(),
                        Key::Named(NamedKey::ArrowUp) => "ArrowUp".into(),
                        Key::Named(NamedKey::ArrowDown) => "ArrowDown".into(),
                        Key::Named(NamedKey::Space) => " ".into(),
                        Key::Character(s) => s.to_string(),
                        _ => String::new(),
                    };
                    let text = event.text.as_ref().map(|t| t.to_string()).unwrap_or_default();
                    input(c, "key", mods as f64, 0.0, 0.0, Some(&format!("{name}\u{0}{text}")));
                }
            }
            WindowEvent::Ime(ime) => match ime {
                Ime::Commit(s) => input(c, "ime-commit", 0.0, 0.0, 0.0, Some(&s)),
                Ime::Preedit(s, cur) => input(c, "ime-preedit", cur.map(|c| c.0 as f64).unwrap_or(-1.0), 0.0, 0.0, Some(&s)),
                _ => {}
            },
            WindowEvent::RedrawRequested => {
                if debug() {
                    say!("redraw requested");
                }
                WANT_FRAME.with(|f| f.set(true));
            }
            _ => {}
        }
        self.step(el);
    }

    fn about_to_wait(&mut self, el: &ActiveEventLoop) {
        self.step(el);
    }
}

/// Run the pet: parse the command line, open the window (or render headless) and never return.
pub fn run(spec: Spec) -> ! {
    // freed large blocks (decoded 2048² images, their upload copies) would stay in malloc's cache,
    // dirty: ~200 MB of footprint holding nothing (the app bundle's Info.plist sets it too, so a
    // Finder launch needs no restart)
    rt::without_malloc_large_cache();
    let o = parse_opts(&spec);
    let _ = SPEC.set(spec);
    TOOLS.store(o.test.is_some(), std::sync::atomic::Ordering::Relaxed);
    if o.reset {
        bridge::reset_data(&o);
    }
    bridge::init_paths(&o);

    let gpu = webgpu::init(&webgpu::GpuOptions {
        power_preference: if standard_window() {
            wgpu::PowerPreference::HighPerformance
        } else {
            wgpu::PowerPreference::LowPower
        },
        memory_hints: wgpu::MemoryHints::MemoryUsage,
        ..Default::default()
    });
    if let Err(e) = gpu {
        say!("GPU unavailable: {e}");
        std::process::exit(2);
    }

    if let Some(h) = o.headless {
        let code = run_headless(o, h);
        std::process::exit(code);
    }

    let mut builder = EventLoop::<UserEvent>::with_user_event();
    #[cfg(target_os = "macos")]
    {
        use winit::platform::macos::{ActivationPolicy, EventLoopBuilderExtMacOS};
        // a standard window or saver --window behaves like any app; pets and screen-covering savers have no Dock icon
        let regular = o.dock || standard_window() || (saver() && o.window.is_some());
        builder.with_activation_policy(if regular { ActivationPolicy::Regular } else { ActivationPolicy::Accessory });
        // a pet starts in the background: launching it (at login, say) leaves your app active; a
        // saver activates itself when it shows; a standard window activates immediately
        builder.with_activate_ignoring_other_apps(regular);
        builder.with_default_menu(standard_window());
    }
    let el = builder.build().expect("event loop");
    let waker = Mutex::new(el.create_proxy());
    rt::set_waker(move || {
        let _ = waker.lock().unwrap().send_event(UserEvent::Wake);
    });
    let fps = o.fps;
    let want_shown = !saver() || o.idle.is_none();
    let mut app = App {
        o,
        win: None,
        page: None,
        next_frame: 0.0,
        fps,
        frames: 0,
        started: Instant::now(),
        ttff: None,
        exit: None,
        modifiers: Default::default(),
        buttons_down: 0,
        skipped: 0,
        gc_at: None,
        want_shown,
        stats: FrameStats::default(),
    };
    if let Err(e) = el.run_app(&mut app) {
        say!("event loop: {e}");
    }
    std::process::exit(app.exit.unwrap_or(0));
}
