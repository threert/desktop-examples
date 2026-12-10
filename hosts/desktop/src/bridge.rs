//! `__native.desktop`: what the app page may ask of the host.
//!
//! Every app gets: `info`, its config and window position in its data directory
//! (`~/Library/Application Support/<Spec::data_name>`, or `--data-dir`), `readBinary` for files
//! shipped in its resources, and the window calls (hit test, drag + held buttons, fps, frame, on-top, cursor,
//! the screen, quit). A saver also has `show`, `setOpaque` and `setCursorVisible`.
use std::path::PathBuf;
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

fn arg_str(c: Ctx, a: &[Value], i: usize) -> String {
    a.get(i).map(|v| v.to_string(c)).unwrap_or_default()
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
        // where the page draws: "pet", "saver" (covering the main screen), "overlay" (the same,
        // click-through), "window" (a standard app window or a saver's --window) or "headless"
        "window": if o.headless.is_some() {
            "headless"
        } else if crate::spec().window == crate::WindowKind::Window || o.window.is_some() {
            "window"
        } else if crate::spec().window == crate::WindowKind::Pet {
            "pet"
        } else if crate::spec().window == crate::WindowKind::Overlay {
            "overlay"
        } else {
            "saver"
        },
        "idle": o.idle,
        // the whole command line after the binary: an app's own flags
        "args": std::env::args().skip(1).collect::<Vec<_>>(),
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

    // window
    def("setHitTest", c.function(|c, _, a| {
        request(HostRequest::HitTest(a.first().is_some_and(|v| v.to_bool(c))));
        Ok(c.undefined())
    }));
    def("dragWindow", c.function(|c, _, _| {
        request(HostRequest::Drag);
        Ok(c.undefined())
    }));
    def("windowFrame", c.function(|c, _, _| {
        // [x, y, w, h] on screen, logical points, top-left origin; null headless
        Ok(crate::window_frame().map(|f| c.json(&serde_json::json!(f).to_string())).unwrap_or(c.null()))
    }));
    def("cursor", c.function(|c, _, _| {
        // the pointer on screen, logical points, top-left origin: [x, y]
        Ok(crate::cursor_position().map(|(x, y)| c.json(&serde_json::json!([x, y]).to_string())).unwrap_or(c.null()))
    }));
    def("screen", c.function(|c, _, _| {
        // the main screen: { frame: [x, y, w, h], visible: [x, y, w, h], scale } in logical points,
        // top-left origin (visible = without the menu bar and the Dock); null headless
        Ok(crate::screen_info()
            .map(|(f, v, s)| c.json(&serde_json::json!({ "frame": f, "visible": v, "scale": s }).to_string()))
            .unwrap_or(c.null()))
    }));
    def("mouseButtons", c.function(|c, _, _| {
        // held buttons (bit 0 = left): after dragWindow() this is how the page sees the drop
        Ok(c.num(crate::mouse_buttons() as f64))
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
    def("setCursorVisible", c.function(|c, _, a| {
        request(HostRequest::CursorVisible(a.first().is_none_or(|v| v.to_bool(c))));
        Ok(c.undefined())
    }));
    // a saver: show the window and take the keyboard, or hide and hand it back (--idle)
    def("show", c.function(|c, _, a| {
        request(HostRequest::Show(a.first().is_none_or(|v| v.to_bool(c))));
        Ok(c.undefined())
    }));
    // a saver: every pixel is opaque from now on (true), or see-through again (false)
    def("setOpaque", c.function(|c, _, a| {
        request(HostRequest::Opaque(a.first().is_none_or(|v| v.to_bool(c))));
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

}
