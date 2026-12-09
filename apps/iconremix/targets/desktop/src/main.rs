//! ThreeRT Icon Remix: an interactive screensaver made of the apps installed on this Mac.
//!
//! One native process: a borderless window over the whole main screen (at the screen-saver window
//! level, above the menu bar and the Dock) whose pixels are a three.js `WebGPURenderer` scene on
//! the ThreeRT native runtime (`threert-jsc` = the system JavaScriptCore, `threert-webgpu` =
//! `navigator.gpu` over wgpu/Metal). The scene gets the OS's own assets — app icons, the desktop
//! picture, the accent colour, system sounds, the window layout — through `ThreeRT.os`
//! (`runtime/crates/os`, `runtime/js/os.ts`), and the window calls through `__native.desktop`.
//!
//! Frames are demand-driven: the page asks for them (`requestAnimationFrame`) and sets the cap
//! (`setFps`): the resting screensaver runs slow, a game runs at the display's rate.
//!
//! Usage:
//!   iconremix [--resources <dir>] [--window [1280x800]] [--mode drift|knock|hop|blast] [--idle <s>]
//!             [--fps 60] [--seed <n>] [--data-dir <dir>] [--reset]
//!   iconremix --headless 1280x800@2 [--shot out.png | --test test.js] [--frames 8] [--timeout 120]
//!   iconremix --headless 1280x800@1.5 --test director.js --record out.mp4 [--record-fps 60] [--no-capture]
//!
//! `--record` renders offline on a virtual clock: page time advances exactly one frame per frame
//! drawn, so the video is smooth however long a frame takes, and every frame the page asks for
//! while `__native.desktop.record(true)` is on is piped to ffmpeg (H.264). `--no-capture` keeps the
//! user's screen out of the app (no screen or window stills).
//!
//! `--window` runs in an ordinary window (development); the default covers the main screen.
//! `--idle <s>` starts hidden and lets the page show itself after <s> seconds without input —
//! a real screensaver that you can play with instead of dismiss.
use std::cell::{Cell, RefCell};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use jsc::{Ctx, Value};
use threert_webgpu as webgpu;
use winit::application::ApplicationHandler;
use winit::dpi::{LogicalPosition, LogicalSize};
use winit::event::{ElementState, MouseButton, MouseScrollDelta, WindowEvent};
use winit::event_loop::{ActiveEventLoop, ControlFlow, EventLoop};
use winit::keyboard::{Key, NamedKey};
use winit::window::{Window, WindowAttributes, WindowId};

#[cfg(target_os = "macos")]
mod mac;

const NAME: &str = "Icon Remix";
const ID: &str = "iconremix";
const DATA_NAME: &str = "ThreeRT Icon Remix";

macro_rules! say {
    ($($t:tt)*) => { eprintln!("[{ID}] {}", format!($($t)*)) };
}

thread_local! {
    static WAKE_AT: Cell<f64> = const { Cell::new(f64::INFINITY) };
    static WANT_FRAME: Cell<bool> = const { Cell::new(false) };
    static EXIT: Cell<Option<i32>> = const { Cell::new(None) };
    static SHOT: RefCell<Option<String>> = const { RefCell::new(None) };
    static RNG: Cell<u64> = const { Cell::new(0x9e37_79b9_7f4a_7c15) };
    static REQUESTS: RefCell<Vec<HostRequest>> = const { RefCell::new(Vec::new()) };
    /** --record: the page's clock (ms), advanced by the host instead of by the wall clock */
    static VCLOCK: Cell<Option<f64>> = const { Cell::new(None) };
    static RECORDING: Cell<bool> = const { Cell::new(false) };
}

/// Page time: the virtual clock while recording, else the real one.
fn clock() -> f64 {
    VCLOCK.with(|v| v.get()).unwrap_or_else(rt::page_now)
}

/// Things the page asks of the window, applied after the current JS call returns.
#[derive(Debug, Clone)]
enum HostRequest {
    Quit,
    Fps(f64),
    Focus,
    Cursor(String),
    CursorVisible(bool),
    Show(bool),
}

fn request(r: HostRequest) {
    REQUESTS.with(|q| q.borrow_mut().push(r));
}

#[derive(Clone)]
struct Opts {
    resources: PathBuf,
    fps: f64,
    window: Option<(f64, f64)>,
    mode: Option<String>,
    idle: Option<f64>,
    /// --seed: the page's random choices replay exactly (Blast)
    seed: Option<u32>,
    reset: bool,
    headless: Option<(u32, u32, f64)>,
    shot: Option<String>,
    frames: u32,
    test: Option<String>,
    stats: Option<String>,
    timeout: f64,
    data_dir: Option<PathBuf>,
    record: Option<String>,
    record_fps: f64,
    no_capture: bool,
}

fn parse_opts() -> Opts {
    let args: Vec<String> = std::env::args().collect();
    let get = |k: &str| args.iter().position(|x| x == k).and_then(|i| args.get(i + 1)).filter(|v| !v.starts_with("--")).cloned();
    let has = |k: &str| args.iter().any(|x| x == k);
    let wh = |s: &str| -> Option<(f64, f64)> {
        let (w, h) = s.split_once('x')?;
        Some((w.parse().ok()?, h.parse().ok()?))
    };
    let headless = get("--headless").map(|s| {
        let (size, dpr) = s.split_once('@').unwrap_or((&s, "1"));
        let (w, h) = wh(size).unwrap_or((1280.0, 800.0));
        (w as u32, h as u32, dpr.parse().unwrap_or(1.0))
    });
    let window = has("--window").then(|| get("--window").and_then(|s| wh(&s)).unwrap_or((1280.0, 800.0)));
    // resources: --resources, else <exe>/../Resources (app bundle), else out/iconremix
    let resources = get("--resources").map(PathBuf::from).unwrap_or_else(|| {
        let exe = std::env::current_exe().unwrap_or_default();
        let bundled = exe.parent().and_then(|p| p.parent()).map(|p| p.join("Resources")).unwrap_or_default();
        if bundled.join("app.js").exists() { bundled } else { PathBuf::from("out").join(ID) }
    });
    Opts {
        resources,
        fps: get("--fps").and_then(|s| s.parse().ok()).unwrap_or(60.0),
        window,
        mode: get("--mode"),
        idle: get("--idle").and_then(|s| s.parse().ok()),
        seed: get("--seed").and_then(|s| s.parse().ok()),
        reset: has("--reset"),
        headless,
        shot: get("--shot"),
        frames: get("--frames").and_then(|s| s.parse().ok()).unwrap_or(8),
        test: get("--test"),
        stats: get("--stats-json"),
        timeout: get("--timeout").and_then(|s| s.parse().ok()).unwrap_or(120.0),
        data_dir: get("--data-dir").map(PathBuf::from),
        record: get("--record"),
        record_fps: get("--record-fps").and_then(|s| s.parse().ok()).unwrap_or(60.0),
        no_capture: has("--no-capture"),
    }
}

// ------------------------------------------------------------------------------- paths

static DATA: OnceLock<PathBuf> = OnceLock::new();
static RES: OnceLock<PathBuf> = OnceLock::new();

fn home() -> PathBuf {
    std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("/"))
}
fn data_dir() -> PathBuf {
    DATA.get().cloned().unwrap_or_else(|| home().join("Library/Application Support").join(DATA_NAME))
}
fn resources() -> PathBuf {
    RES.get().cloned().unwrap_or_default()
}

fn locale() -> String {
    static L: OnceLock<String> = OnceLock::new();
    L.get_or_init(|| {
        #[cfg(target_os = "macos")]
        {
            use objc2_foundation::NSLocale;
            let langs = unsafe { NSLocale::preferredLanguages() };
            if let Some(first) = unsafe { langs.firstObject() } {
                return first.to_string();
            }
        }
        std::env::var("LANG").ok().map(|l| l.split('.').next().unwrap_or("en-US").replace('_', "-")).unwrap_or_else(|| "en-US".into())
    })
    .clone()
}

// ------------------------------------------------------------------------------- the page's host objects

fn install_sys(c: Ctx, sys: Value) {
    let def = |name: &str, f: Value| sys.set(c, name, f);
    def("now", c.function(|c, _, _| Ok(c.num(clock()))));
    def("wakeAt", c.function(|c, _, a| {
        let t = a.first().map(|v| v.to_num(c)).unwrap_or(f64::INFINITY);
        WAKE_AT.with(|w| w.set(if t.is_nan() { f64::INFINITY } else { t }));
        Ok(c.undefined())
    }));
    def("requestFrame", c.function(|c, _, _| {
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
    def("locale", c.function(|c, _, _| Ok(c.str(&locale()))));
    def("storageGet", c.function(|c, _, _| Ok(c.null())));
    def("storageSet", c.function(|c, _, _| Ok(c.undefined())));
    def("resource", c.function(|c, _, _| Ok(c.null())));
    for name in ["navigate", "shell"] {
        def(name, c.function(|c, _, _| Ok(c.undefined())));
    }
    def("closeWindow", c.function(|c, _, _| {
        request(HostRequest::Quit);
        Ok(c.undefined())
    }));
}

fn arg_str(c: Ctx, a: &[Value], i: usize) -> String {
    a.get(i).map(|v| v.to_string(c)).unwrap_or_default()
}

/// `__native.desktop`: the window calls (same names as the threert-desktop-examples host, so the
/// app moves between hosts unchanged) plus `show` and `setCursorVisible` for the screensaver.
fn install_desktop(c: Ctx, native: Value, o: &Opts) {
    let h = c.object();
    native.set(c, "desktop", h);
    let def = |name: &str, f: Value| h.set(c, name, f);
    let info = serde_json::json!({
        "app": NAME,
        "version": env!("CARGO_PKG_VERSION"),
        "home": home(),
        "dataDir": data_dir(),
        "resources": resources(),
        "locale": locale(),
        "headless": o.headless.is_some(),
        "test": o.test.is_some(),
        "pid": std::process::id(),
        "window": if o.headless.is_some() { "headless" } else if o.window.is_some() { "window" } else { "saver" },
        "mode": o.mode,
        "idle": o.idle,
        "seed": o.seed,
        "noCapture": o.no_capture,
        "recording": o.record.is_some(),
    })
    .to_string();
    def("info", c.function(move |c, _, _| Ok(c.json(&info))));
    def("readConfig", c.function(|c, _, _| {
        Ok(match std::fs::read_to_string(data_dir().join("config.json")) {
            Ok(s) => c.str(&s),
            Err(_) => c.null(),
        })
    }));
    def("writeConfig", c.function(|c, _, a| {
        let s = arg_str(c, a, 0);
        let p = data_dir().join("config.json");
        let tmp = p.with_extension("json.tmp");
        let ok = std::fs::write(&tmp, s).and_then(|_| std::fs::rename(&tmp, &p)).is_ok();
        Ok(c.bool(ok))
    }));
    def("readBinary", c.function(|c, _, a| {
        // a file shipped with the app (resources-relative, no "..")
        let rel = arg_str(c, a, 0);
        if rel.is_empty() || rel.contains("..") || rel.starts_with('/') {
            return Ok(c.null());
        }
        Ok(std::fs::read(resources().join(rel)).map(|b| c.array_buffer(b)).unwrap_or(c.null()))
    }));
    def("setFps", c.function(|c, _, a| {
        request(HostRequest::Fps(a.first().map(|v| v.to_num(c)).unwrap_or(60.0)));
        Ok(c.undefined())
    }));
    def("setCursor", c.function(|c, _, a| {
        request(HostRequest::Cursor(arg_str(c, a, 0)));
        Ok(c.undefined())
    }));
    def("setCursorVisible", c.function(|c, _, a| {
        request(HostRequest::CursorVisible(a.first().is_none_or(|v| v.to_bool(c))));
        Ok(c.undefined())
    }));
    def("show", c.function(|c, _, a| {
        request(HostRequest::Show(a.first().is_none_or(|v| v.to_bool(c))));
        Ok(c.undefined())
    }));
    def("focus", c.function(|c, _, _| {
        request(HostRequest::Focus);
        Ok(c.undefined())
    }));
    def("quit", c.function(|c, _, _| {
        request(HostRequest::Quit);
        Ok(c.undefined())
    }));
    // --record: write the frames from now on (true) or stop writing (false)
    def("record", c.function(|c, _, a| {
        RECORDING.with(|r| r.set(a.first().is_none_or(|v| v.to_bool(c))));
        Ok(c.undefined())
    }));
    // ignored here (the desktop-pet host's calls), so shared app code can call them anywhere
    for name in ["setHitTest", "dragWindow", "setOnTop"] {
        def(name, c.function(|c, _, _| Ok(c.undefined())));
    }
}

fn call_rt(c: Ctx, name: &str, now: f64) {
    let rtv = c.global().get(c, "__rt");
    if !rtv.is_object(c) {
        return;
    }
    let f = rtv.get(c, name);
    if f.is_function(c)
        && let Err(e) = c.call(f, Some(rtv), &[c.num(now)])
    {
        eprintln!("[js] __rt.{name}: {e}");
    }
}

fn call_page(c: Ctx, name: &str, args: &[Value]) -> Option<Value> {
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

/// The page: one JavaScriptCore realm with the ThreeRT runtime, WebGPU, ThreeRT.os and the host bridge.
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
        let cx = jsc::Context::new("threert-iconremix");
        let c = cx.ctx();
        rt::begin_page(c);
        let native = c.object();
        c.global().set(c, "__native", native);
        let sys = c.object();
        native.set(c, "sys", sys);
        install_sys(c, sys);
        canvas2d::install(c, native);
        webgpu::install(c, native);
        os::install(c, native);
        install_desktop(c, native, o);
        c.global().set(
            c,
            "__boot",
            c.json(&format!(
                r#"{{"url":"http://{ID}.local/","width":{w},"height":{h},"dpr":{dpr},"lang":{},"title":{}}}"#,
                serde_json::to_string(&locale()).unwrap(),
                serde_json::to_string(NAME).unwrap()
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

/// One pass of the host loop: posted tasks and due timers. Returns the page time.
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

fn next_wake(next_frame: f64, drawing: bool) -> f64 {
    let mut wake = WAKE_AT.with(|w| w.get());
    if WANT_FRAME.with(|w| w.get()) && drawing {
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
    let mut fps = o.fps;
    let mut next_frame = 0.0;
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
            match r {
                HostRequest::Quit => EXIT.with(|e| e.set(Some(0))),
                HostRequest::Fps(f) => fps = f.clamp(1.0, 240.0),
                _ => {}
            }
        }
        if let Some(path) = &o.record {
            // offline: one frame per step of the virtual clock, as fast as the GPU and encoder go
            if WANT_FRAME.with(|f| f.get()) {
                WANT_FRAME.with(|f| f.set(false));
                webgpu::set_window_target(off.texture(), w as f64, h as f64);
                call_rt(c, "frame", now);
                let fr = webgpu::end_window_frame();
                webgpu::wait_idle();
                if fr.drew {
                    frames += 1;
                    if RECORDING.with(|r| r.get()) {
                        let enc = encoder.get_or_insert_with(|| Encoder::start(path, pw, ph, o.record_fps));
                        enc.frame(off.texture());
                    }
                    if let Some(p) = SHOT.with(|s| s.borrow_mut().take()) {
                        write_shot(off.texture(), &p, fr.opaque);
                    }
                }
                VCLOCK.with(|v| v.set(Some(now + step)));
                continue;
            }
            // nothing to draw: jump to the next timer, or wait (really) for native work to answer
            let wake = WAKE_AT.with(|w| w.get());
            if wake.is_finite() {
                VCLOCK.with(|v| v.set(Some(wake.max(now))));
            } else {
                std::thread::sleep(Duration::from_millis(1));
            }
            webgpu::poll();
            continue;
        }
        if WANT_FRAME.with(|f| f.get()) && now >= next_frame {
            WANT_FRAME.with(|f| f.set(false));
            next_frame = (next_frame + 1000.0 / fps).max(now);
            webgpu::set_window_target(off.texture(), w as f64, h as f64);
            call_rt(c, "frame", now);
            let fr = webgpu::end_window_frame();
            if fr.drew {
                frames += 1;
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
        webgpu::poll();
        let wake = next_wake(next_frame, true);
        let ms = (wake - rt::page_now()).clamp(0.0, 20.0);
        if ms > 0.25 {
            std::thread::sleep(Duration::from_secs_f64(ms / 1000.0));
        }
    };
    if let Some(enc) = encoder {
        enc.finish(frames);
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
    shown: bool,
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
    /// hidden until the page shows itself (--idle) or the first frame is drawn
    want_shown: bool,
}

fn mods_bits(s: winit::keyboard::ModifiersState) -> f64 {
    ((s.super_key() as u32) | ((s.control_key() as u32) << 1) | ((s.alt_key() as u32) << 2) | ((s.shift_key() as u32) << 3)) as f64
}

fn key_name(k: &Key) -> String {
    match k {
        Key::Named(NamedKey::Enter) => "Enter".into(),
        Key::Named(NamedKey::Backspace) => "Backspace".into(),
        Key::Named(NamedKey::Delete) => "Delete".into(),
        Key::Named(NamedKey::Escape) => "Escape".into(),
        Key::Named(NamedKey::Tab) => "Tab".into(),
        Key::Named(NamedKey::ArrowLeft) => "ArrowLeft".into(),
        Key::Named(NamedKey::ArrowRight) => "ArrowRight".into(),
        Key::Named(NamedKey::ArrowUp) => "ArrowUp".into(),
        Key::Named(NamedKey::ArrowDown) => "ArrowDown".into(),
        Key::Named(NamedKey::Space) => " ".into(),
        Key::Named(NamedKey::Shift) => "Shift".into(),
        Key::Named(NamedKey::Control) => "Control".into(),
        Key::Named(NamedKey::Alt) => "Alt".into(),
        Key::Named(NamedKey::Super) => "Meta".into(),
        Key::Character(s) => s.to_string(),
        _ => String::new(),
    }
}

impl App {
    fn create(&mut self, el: &ActiveEventLoop) -> Result<(), String> {
        let saver = self.o.window.is_none();
        let monitor = el.primary_monitor().or_else(|| el.available_monitors().next());
        let (pos, size) = match (&monitor, saver) {
            (Some(m), true) => {
                let s = m.scale_factor();
                (Some(m.position().to_logical::<f64>(s)), m.size().to_logical::<f64>(s))
            }
            _ => {
                let (w, h) = self.o.window.unwrap_or((1280.0, 800.0));
                (None, LogicalSize::new(w, h))
            }
        };
        let mut attrs = WindowAttributes::default()
            .with_title(format!("ThreeRT {NAME}"))
            .with_inner_size(size)
            .with_decorations(!saver)
            .with_resizable(!saver)
            .with_visible(false);
        if let Some(p) = pos {
            attrs = attrs.with_position(LogicalPosition::new(p.x, p.y));
        }
        let window = Arc::new(el.create_window(attrs).map_err(|e| format!("window: {e}"))?);
        #[cfg(target_os = "macos")]
        if saver {
            mac::cover_screen(&window);
        }
        let scale = window.scale_factor();
        let size = window.inner_size();
        let surface = webgpu::instance().create_surface(window.clone()).map_err(|e| format!("surface: {e}"))?;
        let caps = surface.get_capabilities(webgpu::adapter());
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
            alpha_mode: caps.alpha_modes[0],
            view_formats: vec![],
        };
        surface.configure(webgpu::device(), &config);
        self.win = Some(Win { window, surface, config, scale, occluded: false, shown: false, cursor: (-1.0, -1.0) });
        let w = self.win.as_ref().unwrap();
        let (lw, lh) = (w.config.width as f64 / scale, w.config.height as f64 / scale);
        let page = Page::boot(&self.o, lw, lh, scale, None)?;
        self.page = Some(page);
        WANT_FRAME.with(|w| w.set(true));
        Ok(())
    }

    fn set_shown(&mut self, on: bool) {
        self.want_shown = on;
        let saver = self.o.window.is_none();
        let Some(w) = self.win.as_mut() else { return };
        if w.shown == on {
            return;
        }
        // the first show waits for a drawn frame (render() calls back here)
        if on && self.ttff.is_none() {
            return;
        }
        w.shown = on;
        w.window.set_visible(on);
        if on {
            #[cfg(target_os = "macos")]
            if saver {
                mac::cover_screen(&w.window);
            }
            #[cfg(target_os = "macos")]
            mac::activate();
            w.window.focus_window();
            WANT_FRAME.with(|f| f.set(true));
        } else {
            w.window.set_cursor_visible(true);
        }
        let _ = saver;
        if let Some(p) = &self.page {
            let c = p.ctx();
            input(c, "visibility", if on { 1.0 } else { 0.0 }, 0.0, 0.0, None);
        }
    }

    fn apply_requests(&mut self) {
        for r in REQUESTS.with(|q| std::mem::take(&mut *q.borrow_mut())) {
            match r {
                HostRequest::Quit => self.exit = Some(0),
                HostRequest::Fps(f) => self.fps = f.clamp(1.0, 240.0),
                HostRequest::Focus => {
                    if let Some(w) = &self.win {
                        w.window.focus_window();
                    }
                }
                HostRequest::Cursor(name) => {
                    if let Some(w) = &self.win {
                        use winit::window::CursorIcon as I;
                        w.window.set_cursor(match name.as_str() {
                            "pointer" => I::Pointer,
                            "grab" => I::Grab,
                            "grabbing" => I::Grabbing,
                            "crosshair" => I::Crosshair,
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
                HostRequest::Show(on) => self.set_shown(on),
            }
        }
    }

    fn render(&mut self, now: f64) {
        let Some(page) = &self.page else { return };
        let c = page.ctx();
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
        call_rt(c, "frame", now);
        let fr = webgpu::end_window_frame();
        if fr.drew {
            if let Some(path) = SHOT.with(|s| s.borrow_mut().take()) {
                write_shot(&frame.texture, &path, fr.opaque);
            }
            w.window.pre_present_notify();
            frame.present();
            self.frames += 1;
            if self.ttff.is_none() {
                let t = self.started.elapsed().as_secs_f64() * 1000.0;
                self.ttff = Some(t);
                say!("first frame after {t:.0} ms");
                if self.want_shown {
                    self.set_shown(true);
                }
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
        // hidden (waiting for idle) or covered: no frames at all; the first frame is always drawn
        let drawing = self.win.as_ref().is_some_and(|w| !w.occluded && (w.shown || self.ttff.is_none()));
        if WANT_FRAME.with(|f| f.get()) && drawing && now >= self.next_frame {
            WANT_FRAME.with(|f| f.set(false));
            self.next_frame = (self.next_frame + 1000.0 / self.fps).max(now);
            self.render(now);
            self.apply_requests();
        }
        webgpu::poll();
        let wake = next_wake(self.next_frame, drawing);
        if wake.is_finite() {
            let ms = (wake - rt::page_now()).max(0.0);
            el.set_control_flow(ControlFlow::WaitUntil(Instant::now() + Duration::from_secs_f64(ms / 1000.0)));
        } else {
            el.set_control_flow(ControlFlow::Wait);
        }
    }

    fn shutdown(&mut self, code: i32) {
        if let Some(page) = &self.page {
            call_page(page.ctx(), "__desktop_quit", &[]);
        }
        if let Some(path) = &self.o.stats {
            let s = serde_json::json!({ "frames": self.frames, "ttff_ms": self.ttff, "uptime_s": self.started.elapsed().as_secs_f64() });
            let _ = std::fs::write(path, s.to_string());
        }
        say!("exit {code}: {} frames in {:.1}s", self.frames, self.started.elapsed().as_secs_f64());
        rt::reset_page();
        self.page = None;
    }
}

impl ApplicationHandler<()> for App {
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

    fn user_event(&mut self, el: &ActiveEventLoop, _ev: ()) {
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
                w.occluded = occ;
                if !occ {
                    WANT_FRAME.with(|f| f.set(true));
                }
            }
            WindowEvent::Focused(f) => input(c, "focus", if f { 1.0 } else { 0.0 }, 0.0, 0.0, None),
            WindowEvent::CursorMoved { position, .. } => {
                let (x, y) = (position.x / w.scale, position.y / w.scale);
                w.cursor = (x, y);
                input(c, "move", x, y, 0.0, None);
            }
            WindowEvent::CursorLeft { .. } => input(c, "leave", 0.0, 0.0, 0.0, None),
            WindowEvent::MouseInput { state, button, .. } => {
                let b = match button {
                    MouseButton::Left => 0.0,
                    MouseButton::Middle => 1.0,
                    MouseButton::Right => 2.0,
                    _ => 3.0,
                };
                let (x, y) = w.cursor;
                input(c, if state == ElementState::Pressed { "down" } else { "up" }, x, y, b, None);
            }
            WindowEvent::MouseWheel { delta, .. } => {
                let (dx, dy, lines) = match delta {
                    MouseScrollDelta::LineDelta(x, y) => (x as f64 * 40.0, y as f64 * 40.0, 1.0),
                    MouseScrollDelta::PixelDelta(p) => (p.x / w.scale, p.y / w.scale, 0.0),
                };
                input(c, "wheel", dx, dy, lines, None);
            }
            WindowEvent::PinchGesture { delta, .. } => input(c, "pinch", delta, 0.0, 0.0, None),
            WindowEvent::ModifiersChanged(m) => {
                self.modifiers = m.state();
                input(c, "mods", mods_bits(self.modifiers), 0.0, 0.0, None);
            }
            WindowEvent::KeyboardInput { event, is_synthetic: false, .. } => {
                let name = key_name(&event.logical_key);
                let mods = mods_bits(self.modifiers);
                if event.state == ElementState::Pressed {
                    let text = event.text.as_ref().map(|t| t.to_string()).unwrap_or_default();
                    input(c, "key", mods, if event.repeat { 1.0 } else { 0.0 }, 0.0, Some(&format!("{name}\u{0}{text}")));
                } else {
                    input(c, "keyup", mods, 0.0, 0.0, Some(&name));
                }
            }
            WindowEvent::RedrawRequested => WANT_FRAME.with(|f| f.set(true)),
            _ => {}
        }
        self.step(el);
    }

    fn about_to_wait(&mut self, el: &ActiveEventLoop) {
        self.step(el);
    }
}

fn main() {
    let o = parse_opts();
    let d = o.data_dir.clone().unwrap_or_else(|| home().join("Library/Application Support").join(DATA_NAME));
    if o.reset {
        let _ = std::fs::remove_file(d.join("config.json"));
    }
    let _ = std::fs::create_dir_all(&d);
    let _ = DATA.set(d);
    let _ = RES.set(o.resources.clone());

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

    let mut builder = EventLoop::<()>::with_user_event();
    #[cfg(target_os = "macos")]
    {
        use winit::platform::macos::{ActivationPolicy, EventLoopBuilderExtMacOS};
        // a screensaver has no Dock icon; the development window behaves like any app
        builder.with_activation_policy(if o.window.is_some() { ActivationPolicy::Regular } else { ActivationPolicy::Accessory });
        builder.with_default_menu(o.window.is_some());
    }
    let el = builder.build().expect("event loop");
    let proxy = Mutex::new(el.create_proxy());
    rt::set_waker(move || {
        let _ = proxy.lock().unwrap().send_event(());
    });
    let fps = o.fps;
    let want_shown = o.idle.is_none();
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
        want_shown,
    };
    if let Err(e) = el.run_app(&mut app) {
        say!("event loop: {e}");
    }
    std::process::exit(app.exit.unwrap_or(0));
}
