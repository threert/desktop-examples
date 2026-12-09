//! ThreeRT desktop host: a desktop pet for macOS in one native process.
//!
//! A transparent, borderless, always-on-top window whose pixels are a three.js `WebGPURenderer`
//! scene running on the ThreeRT native runtime (`threert-jsc` = the system JavaScriptCore,
//! `threert-webgpu` = `navigator.gpu` over wgpu/Metal). Only the pixels the scene covers are drawn
//! and only they take the mouse: every transparent pixel clicks through to the desktop below (see
//! [`mac`]). The app is one script (`app.js`, plus the runtime's `runtime.js`) in the resources
//! directory; it talks to the host through `__native.desktop` (see [`bridge`]).
//!
//! The frame governor is demand-driven: the page asks for frames (`requestAnimationFrame`) only
//! while something moves, and the loop sleeps in `WaitUntil` otherwise — an idle pet costs no
//! frames and no wakeups. Occlusion stops rendering entirely.
//!
//! With the `agent` feature, coding agents are TypeScript plugins, each in its own JavaScriptCore
//! realm (no Node, no Bun): see `plugins`. Voice runs in a small Swift helper started on demand:
//! see `voice`. Workspace file access for the app's panels comes with it.
//!
//! Usage (every example binary takes the same flags):
//!   <app> [--resources <dir>] [--fps 30] [--size 700x500] [--dock] [--reset] [--data-dir <dir>]
//!   <app> --headless 560x520@2 --shot out.png [--test test.js] [--frames 8] [--timeout 120]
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
#[cfg(feature = "agent")]
mod plugins;
#[cfg(feature = "agent")]
mod voice;

/// What an example binary tells the host about itself.
#[derive(Debug, Clone)]
pub struct Spec {
    /// window title and log tag ("Hotline")
    pub name: &'static str,
    /// short id: `out/<id>` is the fallback resources directory, `http://<id>.local/` the page URL
    pub id: &'static str,
    /// the data directory's name under ~/Library/Application Support
    pub data_name: &'static str,
    pub version: &'static str,
    /// default window size (logical px) and frame cap
    pub size: (f64, f64),
    pub fps: f64,
}

static SPEC: std::sync::OnceLock<Spec> = std::sync::OnceLock::new();

/// An ordinary app window instead of a pet: a title bar over the content (the scene fills the
/// window), resizable, full screen, a Dock icon and the app menu. Frames follow the display
/// (a display link, up to 120 Hz on ProMotion) while the page asks for them.
#[derive(Debug, Clone)]
pub struct AppWindow {
    /// smallest content size, logical px
    pub min_size: (f64, f64),
}

static APP_WINDOW: std::sync::OnceLock<AppWindow> = std::sync::OnceLock::new();

/// The app window's settings when the binary runs one (`run_app`), else `None` (a pet).
pub fn app_window() -> Option<&'static AppWindow> {
    APP_WINDOW.get()
}

/// Run an app in an ordinary window (see [`AppWindow`]); everything else is as [`run`].
pub fn run_app(spec: Spec, window: AppWindow) -> ! {
    let _ = APP_WINDOW.set(window);
    run(spec)
}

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
    /** --record: the page's clock (ms), advanced by the host instead of by the wall clock */
    static VCLOCK: Cell<Option<f64>> = const { Cell::new(None) };
    static RECORDING: Cell<bool> = const { Cell::new(false) };
}

/// Page time: the virtual clock while recording (--record), else the real one.
pub fn clock() -> f64 {
    VCLOCK.with(|v| v.get()).unwrap_or_else(rt::page_now)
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
    /// enter (true) or leave (false) full screen, or toggle (None)
    Fullscreen(Option<bool>),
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
    /// the display link fired: the frame being prepared reaches the screen at this page time (ms)
    Vsync(u64),
}

pub struct Opts {
    pub resources: PathBuf,
    pub fps: f64,
    pub size: (f64, f64),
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
}

fn parse_opts(spec: &Spec) -> Opts {
    let args: Vec<String> = std::env::args().collect();
    let get = |k: &str| args.iter().position(|x| x == k).and_then(|i| args.get(i + 1)).cloned();
    let has = |k: &str| args.iter().any(|x| x == k);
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
        dock: has("--dock") || APP_WINDOW.get().is_some(),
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
        unsafe { objc2_app_kit::NSEvent::pressedMouseButtons() != 0 }
    }
    #[cfg(not(target_os = "macos"))]
    {
        counted > 0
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
        webgpu::install(c, native);
        bridge::install(c, native, o);
        #[cfg(feature = "os")]
        os::install(c, native);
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
    #[cfg(feature = "agent")]
    {
        plugins::tick();
        voice::pump();
    }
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
    #[cfg(feature = "agent")]
    {
        wake = wake.min(plugins::next_timer());
    }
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
    let frame_ms = 1000.0 / o.fps.max(1.0);
    let mut next_frame = 0.0;
    let mut last_opaque = true;
    let mut encoder: Option<Encoder> = None;
    let step = 1000.0 / o.record_fps.max(1.0);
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
            if let HostRequest::Quit = r {
                EXIT.with(|e| e.set(Some(0)));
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
            next_frame = (next_frame + frame_ms).max(now);
            webgpu::set_window_target(off.texture(), w as f64, h as f64);
            call_rt(c, "frame", now);
            let fr = webgpu::end_window_frame();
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
    #[cfg(feature = "agent")]
    {
        plugins::shutdown();
        voice::shutdown();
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

// ------------------------------------------------------------------------------- windowed

struct Win {
    window: Arc<Window>,
    surface: wgpu::Surface<'static>,
    config: wgpu::SurfaceConfiguration,
    scale: f64,
    occluded: bool,
    passthrough: bool,
    cursor: (f64, f64),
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
    /// app windows: frames follow the display
    proxy: Option<winit::event_loop::EventLoopProxy<UserEvent>>,
    #[cfg(target_os = "macos")]
    vsync: Option<mac::DisplayLink>,
    /// the display link has had nothing to draw since (stops after a moment)
    idle_since: Option<Instant>,
    /// each drawn frame: the time it was made for (page ms; the display link's target for app
    /// windows), its JavaScript time, and whether the page asked for the next frame in it (an
    /// interval after a frame that did not is idle time, not a stall); for --stats-json
    presents: Vec<(f64, bool)>,
    /// JavaScript time of each frame (ms)
    frame_js: Vec<f64>,
    /// app windows: intervals between display-link beats while the page kept asking for frames
    /// (a beat the main loop could not take shows up as a longer interval)
    beats: Vec<f64>,
    beat_prev: Option<f64>,
    beat_wanted: bool,
}

impl App {
    fn logical(&self) -> (f64, f64) {
        let w = self.win.as_ref().unwrap();
        (w.config.width as f64 / w.scale, w.config.height as f64 / w.scale)
    }

    fn create(&mut self, el: &ActiveEventLoop) -> Result<(), String> {
        if app_window().is_some() {
            return self.create_app(el);
        }
        let saved = bridge::load_window_pos();
        let mut attrs = WindowAttributes::default()
            .with_title(spec().name)
            .with_inner_size(LogicalSize::new(self.o.size.0, self.o.size.1))
            .with_transparent(true)
            .with_decorations(false)
            .with_resizable(false)
            .with_window_level(WindowLevel::AlwaysOnTop)
            .with_visible(false);
        #[cfg(target_os = "macos")]
        {
            use winit::platform::macos::WindowAttributesExtMacOS;
            attrs = attrs.with_has_shadow(false).with_accepts_first_mouse(true);
        }
        if let Some((x, y)) = saved {
            attrs = attrs.with_position(LogicalPosition::new(x, y));
        }
        let window = Arc::new(el.create_window(attrs).map_err(|e| format!("window: {e}"))?);
        if saved.is_none() {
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
        let alpha_mode = [wgpu::CompositeAlphaMode::PreMultiplied, wgpu::CompositeAlphaMode::PostMultiplied, wgpu::CompositeAlphaMode::Inherit]
            .into_iter()
            .find(|m| caps.alpha_modes.contains(m))
            .ok_or_else(|| format!("no transparent alpha mode in {:?}", caps.alpha_modes))?;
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
        {
            mac::configure_window(&window);
            mac::track_mouse(&window);
            if !self.o.dock {
                mac::stay_in_background(&window);
            }
        }
        self.win = Some(Win {
            window,
            surface,
            config,
            scale,
            occluded: false,
            passthrough: false,
            cursor: (-1.0, -1.0),
        });
        let (lw, lh) = self.logical();
        let page = Page::boot(&self.o, lw, lh, scale, None)?;
        self.page = Some(page);
        WANT_FRAME.with(|w| w.set(true));
        Ok(())
    }

    /// An ordinary window: the scene fills it under a transparent title bar.
    fn create_app(&mut self, el: &ActiveEventLoop) -> Result<(), String> {
        let aw = app_window().expect("app window");
        let saved = bridge::load_window_frame();
        let (w0, h0) = saved.map(|f| (f.2.max(aw.min_size.0), f.3.max(aw.min_size.1))).unwrap_or(self.o.size);
        let mut attrs = WindowAttributes::default()
            .with_title(spec().name)
            .with_inner_size(LogicalSize::new(w0, h0))
            .with_min_inner_size(LogicalSize::new(aw.min_size.0, aw.min_size.1))
            .with_resizable(true)
            .with_visible(false);
        #[cfg(target_os = "macos")]
        {
            use winit::platform::macos::WindowAttributesExtMacOS;
            attrs = attrs.with_titlebar_transparent(true).with_fullsize_content_view(true).with_title_hidden(true);
        }
        if let Some((x, y, _, _)) = saved {
            attrs = attrs.with_position(LogicalPosition::new(x, y));
        }
        let window = Arc::new(el.create_window(attrs).map_err(|e| format!("window: {e}"))?);
        if saved.is_none() {
            if let Some(m) = window.current_monitor().or_else(|| el.primary_monitor()) {
                let s = m.scale_factor();
                let size = m.size().to_logical::<f64>(s);
                let pos = m.position().to_logical::<f64>(s);
                window.set_outer_position(LogicalPosition::new(pos.x + (size.width - w0) / 2.0, pos.y + (size.height - h0) / 2.0 - 20.0));
            }
        }
        let scale = window.scale_factor();
        let size = window.inner_size();
        let surface = webgpu::instance().create_surface(window.clone()).map_err(|e| format!("surface: {e}"))?;
        let caps = surface.get_capabilities(webgpu::adapter());
        let alpha_mode = if caps.alpha_modes.contains(&wgpu::CompositeAlphaMode::Opaque) { wgpu::CompositeAlphaMode::Opaque } else { caps.alpha_modes[0] };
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
        {
            mac::configure_app_window(&window);
            if let Some(p) = self.proxy.clone() {
                self.vsync = mac::DisplayLink::new(p);
                if let (Some(v), Some(d)) = (&self.vsync, mac::window_display(&window)) {
                    v.set_display(d);
                }
            }
        }
        // shown at once (the window is black until the first frame): a layer that is not on screen
        // gets no new drawables, so the frame after the first present would wait ~1 s for one
        window.set_visible(true);
        self.win = Some(Win { window, surface, config, scale, occluded: false, passthrough: false, cursor: (-1.0, -1.0) });
        let (lw, lh) = self.logical();
        let page = Page::boot(&self.o, lw, lh, scale, None)?;
        self.page = Some(page);
        WANT_FRAME.with(|w| w.set(true));
        Ok(())
    }

    /// App windows: draw on the display's beat. `at` = page time (ms) the frame reaches the screen.
    fn vsync(&mut self, el: &ActiveEventLoop, at: f64) {
        #[cfg(target_os = "macos")]
        if let Some(v) = &self.vsync {
            v.consumed();
        }
        let Some(page) = &self.page else { return };
        let c = page.ctx();
        let now = pump(c);
        self.apply_requests();
        let occluded = self.win.as_ref().is_some_and(|w| w.occluded);
        if self.o.stats.is_some() && self.beats.len() < 200_000 {
            if let Some(prev) = self.beat_prev.filter(|_| self.beat_wanted && !occluded) {
                self.beats.push(at - prev);
            }
        }
        self.beat_prev = Some(at);
        let at = at.max(now);
        if WANT_FRAME.with(|f| f.get()) && !occluded && at + 2.0 >= self.next_frame {
            WANT_FRAME.with(|f| f.set(false));
            self.next_frame = (self.next_frame + 1000.0 / self.fps).max(at - 2.0);
            self.render(at);
            self.apply_requests();
        }
        self.beat_wanted = WANT_FRAME.with(|f| f.get()) || self.page.as_ref().is_some_and(|p| rt::frame_pending(p.ctx()));
        self.step(el);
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
                HostRequest::Fps(f) => self.fps = f.clamp(1.0, 120.0),
                HostRequest::Fullscreen(on) => {
                    if let Some(w) = &self.win {
                        let now = w.window.fullscreen().is_some();
                        let want = on.unwrap_or(!now);
                        if want != now {
                            w.window.set_fullscreen(want.then_some(winit::window::Fullscreen::Borderless(None)));
                        }
                    }
                }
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
        let (lw, lh) = (w.config.width as f64 / w.scale, w.config.height as f64 / w.scale);
        webgpu::set_window_target(&frame.texture, lw, lh);
        let js0 = Instant::now();
        call_rt(c, "frame", now);
        let fr = webgpu::end_window_frame();
        let js_ms = js0.elapsed().as_secs_f64() * 1000.0;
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
            if self.o.stats.is_some() && self.presents.len() < 200_000 {
                let continued = WANT_FRAME.with(|f| f.get()) || rt::frame_pending(c);
                self.presents.push((now, continued));
                self.frame_js.push(js_ms);
            }
            if self.ttff.is_none() {
                let t = self.started.elapsed().as_secs_f64() * 1000.0;
                self.ttff = Some(t);
                w.window.set_visible(true);
                say!("first frame after {t:.0} ms");
                self.gc_at = Some(Instant::now() + Duration::from_secs(3));
            }
        }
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
        let occluded = self.win.as_ref().is_some_and(|w| w.occluded);
        #[cfg(target_os = "macos")]
        let vsynced = self.vsync.is_some();
        #[cfg(not(target_os = "macos"))]
        let vsynced = false;
        if vsynced {
            #[cfg(target_os = "macos")]
            if let Some(v) = &self.vsync {
                if WANT_FRAME.with(|f| f.get()) && !occluded {
                    self.idle_since = None;
                    v.start();
                } else if v.running() {
                    let since = *self.idle_since.get_or_insert_with(Instant::now);
                    if since.elapsed() > Duration::from_millis(500) {
                        v.stop();
                        self.idle_since = None;
                    }
                }
            }
        } else if WANT_FRAME.with(|f| f.get()) && !occluded && now >= self.next_frame {
            WANT_FRAME.with(|f| f.set(false));
            self.next_frame = (self.next_frame + 1000.0 / self.fps).max(now);
            self.render(now);
            self.apply_requests();
        }
        webgpu::poll();
        // a full collection blocks the page for as long as its heap is big (0.6 s for 40k photos'
        // worth of data): only at rest, never in the middle of an animation
        if self.gc_at.is_some_and(|t| Instant::now() >= t) && WANT_FRAME.with(|f| f.get()) {
            self.gc_at = Some(Instant::now() + Duration::from_secs(1));
        }
        if self.gc_at.is_some_and(|t| Instant::now() >= t) {
            self.gc_at = None;
            rt::collect_garbage(c);
            if debug() {
                say!("collected the page's loading garbage");
            }
        }
        let wake = next_wake(if vsynced { f64::INFINITY } else { self.next_frame }, occluded);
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
                if app_window().is_some() {
                    if w.window.fullscreen().is_none() {
                        let s = w.window.inner_size().to_logical::<f64>(w.scale);
                        bridge::save_window_frame(l.x, l.y, s.width, s.height);
                    }
                } else {
                    bridge::save_window_pos(l.x, l.y);
                }
            }
        }
        if let Some(page) = &self.page {
            call_page(page.ctx(), "__desktop_quit", &[]);
        }
        #[cfg(feature = "agent")]
        {
            plugins::shutdown();
            voice::shutdown();
        }
        if let Some(path) = &self.o.stats {
            // pacing: intervals between presents (the first second, loading, left out)
            let first = self.presents.first().map(|p| p.0).unwrap_or(0.0);
            let start = self.presents.iter().position(|p| p.0 > first + 1000.0).unwrap_or(0);
            // app windows: display-link beats while the page wanted frames (the first second left
            // out); pets: intervals between frames that asked for another
            let skip = self.beats.iter().scan(0.0, |t, d| { *t += d; Some(*t) }).position(|t| t > 1000.0).unwrap_or(0);
            let mut iv: Vec<f64> = if self.beats.is_empty() {
                self.presents[start..].windows(2).filter(|p| p[0].1).map(|p| p[1].0 - p[0].0).collect()
            } else {
                self.beats[skip..].to_vec()
            };
            let mut js: Vec<f64> = self.frame_js[start..].to_vec();
            #[cfg(target_os = "macos")]
            let period = self.vsync.as_ref().map(|v| v.period() * 1000.0).filter(|p| *p > 0.0).unwrap_or(1000.0 / self.fps);
            #[cfg(not(target_os = "macos"))]
            let period = 1000.0 / self.fps;
            let long = iv.iter().filter(|&&d| d > period * 1.5).count();
            let missed: f64 = iv.iter().map(|&d| ((d / period).round() - 1.0).max(0.0)).sum();
            let pct = |v: &mut Vec<f64>, q: f64| {
                if v.is_empty() {
                    return 0.0;
                }
                v.sort_by(|a, b| a.partial_cmp(b).unwrap());
                v[((v.len() - 1) as f64 * q).round() as usize]
            };
            let s = serde_json::json!({
                "frames": self.frames, "ttff_ms": self.ttff, "uptime_s": self.started.elapsed().as_secs_f64(),
                "period_ms": period,
                "interval_ms": { "p50": pct(&mut iv, 0.5), "p95": pct(&mut iv, 0.95), "p99": pct(&mut iv, 0.99), "max": iv.iter().cloned().fold(0.0, f64::max), "n": iv.len() },
                "long_frames": long,
                "missed_vsyncs": missed,
                "idle_gaps": self.presents[start..].windows(2).filter(|p| !p[0].1).count(),
                "frame_js_ms": { "p50": pct(&mut js, 0.5), "p95": pct(&mut js, 0.95), "p99": pct(&mut js, 0.99), "max": js.iter().cloned().fold(0.0, f64::max) },
            });
            let _ = std::fs::write(path, s.to_string());
        }
        #[cfg(target_os = "macos")]
        {
            self.vsync = None;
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
        match ev {
            UserEvent::Wake => self.step(el),
            UserEvent::Vsync(host) => {
                #[cfg(target_os = "macos")]
                let at = rt::page_now() + mac::host_time_from_now_ms(host);
                #[cfg(not(target_os = "macos"))]
                let at = {
                    let _ = host;
                    rt::page_now()
                };
                self.vsync(el, at);
            }
        }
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
            #[cfg(target_os = "macos")]
            WindowEvent::Moved(_) => {
                if let (Some(v), Some(d)) = (&self.vsync, mac::window_display(&w.window)) {
                    v.set_display(d);
                }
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
            WindowEvent::CursorMoved { position, .. } => {
                let (x, y) = (position.x / w.scale, position.y / w.scale);
                w.cursor = (x, y);
                if app_window().is_some() {
                    input(c, "move", x, y, 0.0, None);
                    self.step(el);
                    return;
                }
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
            WindowEvent::MouseWheel { delta, phase, .. } => {
                let (dx, dy, lines) = match delta {
                    MouseScrollDelta::LineDelta(x, y) => (x as f64 * 40.0, y as f64 * 40.0, 1.0),
                    MouseScrollDelta::PixelDelta(p) => (p.x / w.scale, p.y / w.scale, 0.0),
                };
                let phase = match phase {
                    winit::event::TouchPhase::Started => "start",
                    winit::event::TouchPhase::Moved => "move",
                    winit::event::TouchPhase::Ended => "end",
                    winit::event::TouchPhase::Cancelled => "cancel",
                };
                input(c, "wheel", dx, dy, lines, Some(phase));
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
                if event.state == ElementState::Released {
                    let mods = (self.modifiers.super_key() as u32) | ((self.modifiers.control_key() as u32) << 1) | ((self.modifiers.alt_key() as u32) << 2) | ((self.modifiers.shift_key() as u32) << 3);
                    let name = match &event.logical_key {
                        Key::Named(n) => format!("{n:?}"),
                        Key::Character(s) => s.to_string(),
                        _ => String::new(),
                    };
                    let name = if name == "Space" { " ".to_string() } else { name };
                    input(c, "keyup", mods as f64, 0.0, 0.0, Some(&name));
                }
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
                    input(c, "key", mods as f64, if event.repeat { 1.0 } else { 0.0 }, 0.0, Some(&format!("{name}\u{0}{text}")));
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
    #[cfg(feature = "agent")]
    plugins::init();

    let gpu = webgpu::init(&webgpu::GpuOptions {
        power_preference: wgpu::PowerPreference::LowPower,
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
        builder.with_activation_policy(if o.dock { ActivationPolicy::Regular } else { ActivationPolicy::Accessory });
        // a pet starts in the background: launching it (at login, say) leaves your app active
        builder.with_activate_ignoring_other_apps(o.dock);
        builder.with_default_menu(app_window().is_some());
    }
    let el = builder.build().expect("event loop");
    let waker = Mutex::new(el.create_proxy());
    rt::set_waker(move || {
        let _ = waker.lock().unwrap().send_event(UserEvent::Wake);
    });
    let fps = o.fps;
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
        proxy: Some(el.create_proxy()),
        #[cfg(target_os = "macos")]
        vsync: None,
        idle_since: None,
        presents: Vec::new(),
        frame_js: Vec::new(),
        beats: Vec::new(),
        beat_prev: None,
        beat_wanted: false,
    };
    if let Err(e) = el.run_app(&mut app) {
        say!("event loop: {e}");
    }
    std::process::exit(app.exit.unwrap_or(0));
}
