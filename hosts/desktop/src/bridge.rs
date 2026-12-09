//! `__native.desktop`: what the app page may ask of the host.
//!
//! Every app gets: `info`, its config and window position in its data directory
//! (`~/Library/Application Support/<Spec::data_name>`, or `--data-dir`), `readBinary` for files
//! shipped in its resources, and the window calls (hit test, drag, fps, frame, on-top, cursor,
//! quit). With the `agent` feature it also gets file access for its own panels (workspace
//! listing, memory files, session stores; plugins get their own, narrower host object, see
//! `plugins.rs`), plus the plugin and voice calls. Slow things (folder picker, git,
//! notifications) run on worker threads and answer through `__desktop_event(kind, json)`.
#![cfg_attr(not(feature = "agent"), allow(dead_code))]
use std::path::{Path, PathBuf};
#[cfg(feature = "agent")]
use std::process::Command;
use std::sync::OnceLock;

use jsc::{Ctx, Value};

use crate::{HostRequest, Opts, request};

static DATA: OnceLock<PathBuf> = OnceLock::new();
static RES: OnceLock<PathBuf> = OnceLock::new();

pub fn home() -> PathBuf {
    std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("/"))
}

fn default_data_dir() -> PathBuf {
    home().join("Library/Application Support").join(crate::spec().data_name)
}

pub fn init_paths(o: &Opts) {
    let d = o.data_dir.clone().unwrap_or_else(default_data_dir);
    let _ = std::fs::create_dir_all(&d);
    #[cfg(feature = "agent")]
    let _ = std::fs::create_dir_all(d.join("plugins"));
    let _ = DATA.set(d);
    let _ = RES.set(o.resources.clone());
}

pub fn data_dir() -> PathBuf {
    DATA.get().cloned().unwrap_or_else(default_data_dir)
}
pub fn resources() -> PathBuf {
    RES.get().cloned().unwrap_or_default()
}

pub fn reset_data(o: &Opts) {
    let d = o.data_dir.clone().unwrap_or_else(default_data_dir);
    let _ = std::fs::remove_file(d.join("config.json"));
    let _ = std::fs::remove_file(d.join("window.json"));
    crate::say!("reset: removed config in {}", d.display());
}

pub fn load_window_pos() -> Option<(f64, f64)> {
    let s = std::fs::read_to_string(data_dir().join("window.json")).ok()?;
    let v: serde_json::Value = serde_json::from_str(&s).ok()?;
    Some((v["x"].as_f64()?, v["y"].as_f64()?))
}
/// An app window's last frame (logical px): x, y, width, height.
pub fn load_window_frame() -> Option<(f64, f64, f64, f64)> {
    let s = std::fs::read_to_string(data_dir().join("window.json")).ok()?;
    let v: serde_json::Value = serde_json::from_str(&s).ok()?;
    Some((v["x"].as_f64()?, v["y"].as_f64()?, v["w"].as_f64()?, v["h"].as_f64()?))
}
pub fn save_window_frame(x: f64, y: f64, w: f64, h: f64) {
    let _ = std::fs::write(data_dir().join("window.json"), serde_json::json!({ "x": x, "y": y, "w": w, "h": h }).to_string());
}
pub fn save_window_pos(x: f64, y: f64) {
    let _ = std::fs::write(data_dir().join("window.json"), serde_json::json!({ "x": x, "y": y }).to_string());
}

pub fn locale() -> String {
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

/// `~` and `~/…` expansion.
pub fn expand(p: &str) -> PathBuf {
    if p == "~" {
        home()
    } else if let Some(rest) = p.strip_prefix("~/") {
        home().join(rest)
    } else {
        PathBuf::from(p)
    }
}

// ------------------------------------------------------------------------- shared file helpers

/// The first `max` bytes of a file as UTF-8 (lossy, cut at a char boundary), or the last `max`
/// bytes when `tail`.
pub fn read_text(path: &Path, max: usize, tail: bool) -> Option<String> {
    use std::io::{Read, Seek, SeekFrom};
    let mut f = std::fs::File::open(path).ok()?;
    let len = f.metadata().ok()?.len() as usize;
    if !f.metadata().ok()?.is_file() {
        return None;
    }
    let n = len.min(max);
    if tail && len > max {
        f.seek(SeekFrom::Start((len - max) as u64)).ok()?;
    }
    let mut buf = vec![0u8; n];
    f.read_exact(&mut buf).ok()?;
    Some(String::from_utf8_lossy(&buf).into_owned())
}

fn mtime_ms(m: &std::fs::Metadata) -> f64 {
    m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_secs_f64() * 1000.0).unwrap_or(0.0)
}

/// Directory entries as JSON: `[{name, dir, size, mtime}]`, hidden files last, at most `limit`.
pub fn list_dir_json(path: &Path, limit: usize) -> Option<String> {
    let rd = std::fs::read_dir(path).ok()?;
    let mut items: Vec<serde_json::Value> = Vec::new();
    for e in rd.flatten().take(5000) {
        let name = e.file_name().to_string_lossy().into_owned();
        let Ok(m) = e.metadata() else { continue };
        items.push(serde_json::json!({ "name": name, "dir": m.is_dir(), "size": m.len(), "mtime": mtime_ms(&m) }));
    }
    items.sort_by(|a, b| {
        let ha = a["name"].as_str().unwrap_or("").starts_with('.');
        let hb = b["name"].as_str().unwrap_or("").starts_with('.');
        ha.cmp(&hb).then(b["dir"].as_bool().cmp(&a["dir"].as_bool())).then(a["name"].as_str().cmp(&b["name"].as_str()))
    });
    items.truncate(limit);
    Some(serde_json::Value::Array(items).to_string())
}

pub fn stat_json(path: &Path) -> Option<String> {
    let m = std::fs::metadata(path).ok()?;
    Some(serde_json::json!({ "dir": m.is_dir(), "size": m.len(), "mtime": mtime_ms(&m) }).to_string())
}

// ------------------------------------------------------------------------- events back to the page

/// Deliver `(kind, json)` to the page's `__desktop_event` on the main thread.
pub fn post_event(kind: &'static str, json: String) {
    rt::post(move || {
        if let Some(c) = crate::page() {
            let data = c.json(&json);
            crate::call_page(c, "__desktop_event", &[c.str(kind), data]);
        }
    });
}

/// `<data dir>/cache/<name>` for a plain file name (letters, digits, "-", "_", ".", no "..")
fn cache_path(name: &str) -> Option<PathBuf> {
    let ok = !name.is_empty() && name.len() <= 128 && !name.starts_with('.') && name.chars().all(|ch| ch.is_ascii_alphanumeric() || "-_.".contains(ch));
    ok.then(|| data_dir().join("cache").join(name))
}

/// The bytes of an ArrayBuffer or an ArrayBuffer view (copied).
fn view_bytes(c: Ctx, v: Value) -> Option<Vec<u8>> {
    if !v.is_object(c) {
        return None;
    }
    unsafe {
        let o = v.0 as jsc::JSObjectRef;
        let p = jsc::JSObjectGetTypedArrayBytesPtr(c.0, o, std::ptr::null_mut()) as *const u8;
        if !p.is_null() {
            let len = jsc::JSObjectGetTypedArrayByteLength(c.0, o, std::ptr::null_mut());
            let off = jsc::JSObjectGetTypedArrayByteOffset(c.0, o, std::ptr::null_mut());
            return Some(std::slice::from_raw_parts(p.add(off), len).to_vec());
        }
        let p = jsc::JSObjectGetArrayBufferBytesPtr(c.0, o, std::ptr::null_mut()) as *const u8;
        if !p.is_null() {
            let len = jsc::JSObjectGetArrayBufferByteLength(c.0, o, std::ptr::null_mut());
            return Some(std::slice::from_raw_parts(p, len).to_vec());
        }
        None
    }
}

fn arg_str(c: Ctx, a: &[Value], i: usize) -> String {
    a.get(i).map(|v| v.to_string(c)).unwrap_or_default()
}

#[cfg(feature = "agent")]
fn run_capture(cmd: &str, args: &[String], cwd: Option<&str>) -> serde_json::Value {
    let mut command = Command::new(cmd);
    command.args(args);
    if let Some(d) = cwd {
        command.current_dir(expand(d));
    }
    command.env("PATH", crate::plugins::login_path());
    match command.output() {
        Ok(out) => serde_json::json!({
            "code": out.status.code().unwrap_or(-1),
            "stdout": String::from_utf8_lossy(&out.stdout),
            "stderr": String::from_utf8_lossy(&out.stderr),
        }),
        Err(e) => serde_json::json!({ "code": -1, "stdout": "", "stderr": e.to_string() }),
    }
}

pub fn install(c: Ctx, native: Value, o: &Opts) {
    let h = c.object();
    native.set(c, "desktop", h);
    let def = |name: &str, f: Value| h.set(c, name, f);
    let info = serde_json::json!({
        "home": home(),
        "dataDir": data_dir(),
        "resources": resources(),
        "locale": locale(),
        "app": crate::spec().name,
        "version": crate::spec().version,
        "headless": o.headless.is_some(),
        "test": o.test.is_some(),
        "pid": std::process::id(),
        "bench": o.bench,
        "scene": o.scene,
        "recording": o.record.is_some(),
        "agent": cfg!(feature = "agent"),
        "window": if o.headless.is_some() { "headless" } else if crate::app_window().is_some() { "app" } else { "pet" },
    });
    let info = info.to_string();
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
    // the app's own cache (computed data worth keeping between launches): <data dir>/cache/<name>
    def("readCache", c.function(|c, _, a| {
        let Some(p) = cache_path(&arg_str(c, a, 0)) else { return Ok(c.null()) };
        Ok(std::fs::read(p).map(|b| c.array_buffer(b)).unwrap_or(c.null()))
    }));
    def("writeCache", c.function(|c, _, a| {
        let Some(p) = cache_path(&arg_str(c, a, 0)) else { return Ok(c.bool(false)) };
        let Some(bytes) = a.get(1).and_then(|v| view_bytes(c, *v)) else { return Ok(c.bool(false)) };
        let _ = std::fs::create_dir_all(data_dir().join("cache"));
        // write then rename: a crash never leaves half a file
        let tmp = p.with_extension("tmp");
        let ok = std::fs::write(&tmp, &bytes).and_then(|_| std::fs::rename(&tmp, &p)).is_ok();
        Ok(c.bool(ok))
    }));
    def("removeCache", c.function(|c, _, a| {
        let Some(p) = cache_path(&arg_str(c, a, 0)) else { return Ok(c.bool(false)) };
        Ok(c.bool(std::fs::remove_file(p).is_ok()))
    }));
    #[cfg(feature = "agent")]
    {
        def("readText", c.function(|c, _, a| {
            let p = expand(&arg_str(c, a, 0));
            let max = a.get(1).map(|v| v.to_num(c)).filter(|n| n.is_finite() && *n > 0.0).unwrap_or(262144.0) as usize;
            let tail = a.get(2).is_some_and(|v| v.to_bool(c));
            Ok(read_text(&p, max, tail).map(|s| c.str(&s)).unwrap_or(c.null()))
        }));
        def("writeText", c.function(|c, _, a| {
            let p = expand(&arg_str(c, a, 0));
            let s = arg_str(c, a, 1);
            if let Some(d) = p.parent() {
                let _ = std::fs::create_dir_all(d);
            }
            Ok(c.bool(std::fs::write(&p, s).is_ok()))
        }));
        def("listDir", c.function(|c, _, a| {
            let p = expand(&arg_str(c, a, 0));
            let limit = a.get(1).map(|v| v.to_num(c)).filter(|n| n.is_finite() && *n > 0.0).unwrap_or(400.0) as usize;
            Ok(list_dir_json(&p, limit).map(|s| c.json(&s)).unwrap_or(c.null()))
        }));
        def("stat", c.function(|c, _, a| {
            let p = expand(&arg_str(c, a, 0));
            Ok(stat_json(&p).map(|s| c.json(&s)).unwrap_or(c.null()))
        }));
        def("open", c.function(|c, _, a| {
            // open a file/folder/URL with its default app; `reveal` selects it in Finder
            let target = arg_str(c, a, 0);
            let reveal = a.get(1).is_some_and(|v| v.to_bool(c));
            let path = if target.contains("://") { target } else { expand(&target).to_string_lossy().into_owned() };
            let mut cmd = Command::new("/usr/bin/open");
            if reveal {
                cmd.arg("-R");
            }
            let ok = cmd.arg(path).spawn().is_ok();
            Ok(c.bool(ok))
        }));
        def("pickFolder", c.function(|c, _, a| {
            let prompt = arg_str(c, a, 0);
            std::thread::spawn(move || {
                let script = format!(
                    "POSIX path of (choose folder with prompt {})",
                    serde_json::to_string(&if prompt.is_empty() { "Choose a workspace".to_string() } else { prompt }).unwrap()
                );
                let out = Command::new("/usr/bin/osascript").args(["-e", &script]).output();
                let path = out.ok().filter(|o| o.status.success()).map(|o| String::from_utf8_lossy(&o.stdout).trim().trim_end_matches('/').to_string());
                post_event("folder", serde_json::json!({ "path": path }).to_string());
            });
            Ok(c.undefined())
        }));
        def("notify", c.function(|c, _, a| {
            let title = arg_str(c, a, 0);
            let body = arg_str(c, a, 1);
            std::thread::spawn(move || {
                let script = format!(
                    "display notification {} with title {}",
                    serde_json::to_string(&body).unwrap(),
                    serde_json::to_string(&title).unwrap()
                );
                let _ = Command::new("/usr/bin/osascript").args(["-e", &script]).output();
            });
            Ok(c.undefined())
        }));
        def("run", c.function(|c, _, a| {
            // run a short command (git info and the like) and answer with event "run" {tag, code, stdout, stderr}
            let tag = arg_str(c, a, 0);
            let cmd = arg_str(c, a, 1);
            let args: Vec<String> = a.get(2).and_then(|v| v.to_json(c)).and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
            let cwd = a.get(3).filter(|v| !v.is_nullish(c)).map(|v| v.to_string(c));
            std::thread::spawn(move || {
                let mut r = run_capture(&cmd, &args, cwd.as_deref());
                r["tag"] = serde_json::Value::String(tag);
                post_event("run", r.to_string());
            });
            Ok(c.undefined())
        }));

        def("clipboard", c.function(|c, _, _| {
            let out = Command::new("/usr/bin/pbpaste").output().ok().filter(|o| o.status.success());
            Ok(out.map(|o| c.str(&String::from_utf8_lossy(&o.stdout))).unwrap_or(c.null()))
        }));
    }

    // window
    def("setHitTest", c.function(|c, _, a| {
        request(HostRequest::HitTest(a.first().is_some_and(|v| v.to_bool(c))));
        Ok(c.undefined())
    }));
    def("dragWindow", c.function(|c, _, _| {
        request(HostRequest::Drag);
        Ok(c.undefined())
    }));
    def("focus", c.function(|c, _, _| {
        request(HostRequest::Focus);
        Ok(c.undefined())
    }));
    def("setFps", c.function(|c, _, a| {
        request(HostRequest::Fps(a.first().map(|v| v.to_num(c)).unwrap_or(30.0)));
        Ok(c.undefined())
    }));
    def("setFrame", c.function(|c, _, a| {
        let n = |i: usize| a.get(i).map(|v| v.to_num(c)).filter(|x| x.is_finite());
        request(HostRequest::SetFrame { x: n(0), y: n(1), w: n(2).unwrap_or(560.0), h: n(3).unwrap_or(540.0) });
        Ok(c.undefined())
    }));
    def("setOnTop", c.function(|c, _, a| {
        request(HostRequest::OnTop(a.first().is_some_and(|v| v.to_bool(c))));
        Ok(c.undefined())
    }));
    def("setCursor", c.function(|c, _, a| {
        request(HostRequest::Cursor(arg_str(c, a, 0)));
        Ok(c.undefined())
    }));
    // open a web page, a mail link or a System Settings pane (x-apple.systempreferences:...)
    def("openURL", c.function(|c, _, a| {
        let url = arg_str(c, a, 0);
        let ok = ["https://", "http://", "mailto:", "x-apple.systempreferences:"].iter().any(|p| url.starts_with(p))
            && std::process::Command::new("/usr/bin/open").arg(&url).spawn().is_ok();
        Ok(c.bool(ok))
    }));
    // app windows: full screen on (true), off (false) or toggled (no argument)
    def("setFullscreen", c.function(|c, _, a| {
        let v = a.first().copied();
        request(HostRequest::Fullscreen(v.filter(|v| !v.is_undefined(c)).map(|v| v.to_bool(c))));
        Ok(c.undefined())
    }));
    def("relaunch", c.function(|c, _, _| {
        request(HostRequest::Relaunch);
        Ok(c.undefined())
    }));
    def("quit", c.function(|c, _, _| {
        request(HostRequest::Quit);
        Ok(c.undefined())
    }));
    // --record (headless): write the frames from now on (true) or stop writing (false)
    def("record", c.function(|c, _, a| {
        crate::set_recording(a.first().is_none_or(|v| v.to_bool(c)));
        Ok(c.undefined())
    }));

    #[cfg(feature = "agent")]
    {
        crate::plugins::install_app_api(c, h);
        crate::voice::install(c, h);
    }
}
