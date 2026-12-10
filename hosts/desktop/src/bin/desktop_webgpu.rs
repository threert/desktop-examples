//! Generic standalone desktop WebGPU host binary (`threert-desktop-webgpu`).
//!
//! Reads optional `host.json` from `--resources <dir>` or `<exe>/../Resources/` so any app
//! (including dual-renderer `@threert/scene` apps targeting `--renderer webgpu`) can ship as a
//! standalone macOS `.app` without needing its own per-app Rust crate.

use std::path::PathBuf;
use threert_desktop::{Spec, WindowKind};

fn leak(s: String) -> &'static str {
    Box::leak(s.into_boxed_str())
}

fn resolve_resources() -> PathBuf {
    let args: Vec<String> = std::env::args().collect();
    if let Some(i) = args.iter().position(|a| a == "--resources") {
        if let Some(p) = args.get(i + 1) {
            return PathBuf::from(p);
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(bundled) = exe.parent().and_then(|p| p.parent()).map(|p| p.join("Resources")) {
            if bundled.join("host.json").exists() || bundled.join("app.js").exists() {
                return bundled;
            }
        }
    }
    PathBuf::from(".")
}

fn main() {
    let res = resolve_resources();
    let cfg: serde_json::Value = std::fs::read_to_string(res.join("host.json"))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_else(|| serde_json::json!({}));

    let id = cfg["id"].as_str().unwrap_or("app").to_string();
    let title = cfg["title"]
        .as_str()
        .or_else(|| cfg["name"].as_str())
        .unwrap_or(&id)
        .to_string();
    let data_name = cfg["dataName"]
        .as_str()
        .or_else(|| cfg["name"].as_str())
        .unwrap_or(&title)
        .to_string();
    let width = cfg["width"].as_f64().unwrap_or(1280.0);
    let height = cfg["height"].as_f64().unwrap_or(720.0);
    let fps = cfg["fps"].as_f64().unwrap_or(60.0);
    let window = match cfg["window"].as_str().unwrap_or("window") {
        "pet" => WindowKind::Pet,
        "saver" => WindowKind::Saver,
        "overlay" => WindowKind::Overlay,
        _ => WindowKind::Window,
    };

    threert_desktop::run(Spec {
        name: leak(title),
        id: leak(id),
        data_name: leak(data_name),
        version: env!("CARGO_PKG_VERSION"),
        size: (width, height),
        fps,
        window,
    });
}
