//! Standalone native desktop host for ThreeRT hardware ray-traced (`--renderer path`) apps.
//!
//! Reads its bundled app from `<exe>/../Resources/` (standard macOS `.app` bundle layout) or
//! `--resources <dir>`:
//!   - `game.js`    bundled `@threert/scene` + `@threert/gameplay` + node host
//!   - `assets/`    app assets root (referenced as `assets/...` from scene code)
//!   - `presets/`   renderer presets (`cinematic.json`, `preview.json`)
//!   - `host.json`  optional host configuration (`name`, `title`, `width`, `height`, `fps`, `bounces`, `scale`)
//!
//! Modes:
//!   Interactive window:  `threert-desktop-path [--resources <dir>] [--width W] [--height H] [--fps N] [--retina]`
//!   Headless snapshot:   `threert-desktop-path --headless 1280x720 --shot out.png [--frames 32] [--spp 1]`

use anyhow::{anyhow, Context, Result};
use serde::Deserialize;
use std::path::{Path, PathBuf};
use std::time::Instant;
use threert_render::host::{launch_message_with_caps, HostServices};
use threert_render::live::{parse_scale, save_bgra, RenderingRequest};
use threert_render::script::GameSession;
use threert_render::view::{self, ViewArgs};
use threert_render::{default_presets_dir, files, gpu, script, userfiles};

#[derive(Debug, Default, Deserialize)]
struct HostConfig {
    name: Option<String>,
    #[allow(dead_code)]
    title: Option<String>,
    width: Option<u32>,
    height: Option<u32>,
    fps: Option<u32>,
    bounces: Option<u32>,
    scale: Option<f32>,
}

fn resolve_resources(flag_res: Option<String>) -> PathBuf {
    if let Some(r) = flag_res {
        return PathBuf::from(r);
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(bundled) = exe.parent().and_then(|p| p.parent()).map(|p| p.join("Resources")) {
            if bundled.join("game.js").exists() {
                return bundled;
            }
        }
    }
    PathBuf::from(".")
}

fn default_store_dir(name: &str) -> PathBuf {
    if let Some(home) = std::env::var_os("HOME") {
        PathBuf::from(home)
            .join("Library/Application Support")
            .join(name)
            .join("store")
    } else {
        PathBuf::from(".threert/store")
    }
}

fn parse_headless_size(s: &str) -> Result<(u32, u32)> {
    let (wh, dpr) = s.split_once('@').unwrap_or((s, "1"));
    let (w, h) = wh
        .split_once('x')
        .ok_or_else(|| anyhow!("--headless expects WxH or WxH@dpr, got {s}"))?;
    let w: u32 = w.parse().with_context(|| format!("invalid width in {s}"))?;
    let h: u32 = h.parse().with_context(|| format!("invalid height in {s}"))?;
    let dpr: f64 = dpr.parse().unwrap_or(1.0);
    Ok((
        ((w as f64) * dpr).round().max(1.0) as u32,
        ((h as f64) * dpr).round().max(1.0) as u32,
    ))
}

fn run_headless(
    bundle: &Path,
    assets: &Path,
    presets: &Path,
    store: &Path,
    room: &str,
    w: u32,
    h: u32,
    fps: u32,
    bounces: u32,
    scale: Option<f32>,
    frames: u32,
    spp: u32,
    rendering: RenderingRequest,
    shot: Option<&Path>,
) -> Result<()> {
    let t0 = Instant::now();
    script::set_asset_root(assets);
    files::set_user_root(Some(store));

    let g = gpu::Gpu::new()?;
    let (mut game, mut core) = GameSession::start(bundle, room, assets, g, presets, w, h)?;
    let _ = game.host_messages(&mut core, &[launch_message_with_caps(None, &[])]);

    core.bounces = bounces;
    // In headless shot mode default to native 1.0 render scale unless explicitly overridden.
    core.set_scale(scale.unwrap_or(1.0));
    core.set_rendering(rendering);
    core.set_display_scale(1.0);

    let staging = core.g.device.create_buffer(&wgpu::BufferDescriptor {
        label: Some("desktop-path-shot"),
        size: core.targets.out.size(),
        usage: wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST,
        mapped_at_creation: false,
    });

    let total_frames = frames.max(1);
    let dt = 1.0 / (fps.max(1) as f32);
    for i in 0..total_frames {
        core.advance_time(dt);
        if let Err(e) = game.frame(&mut core, dt) {
            eprintln!("[desktop-path] frame script: {e:#}");
        }
        let is_last = i + 1 == total_frames;
        core.render(spp.max(1), |enc, out| {
            if is_last && shot.is_some() {
                enc.copy_buffer_to_buffer(out, 0, &staging, 0, staging.size());
            }
        });
    }

    if let Some(out_path) = shot {
        staging.slice(..).map_async(wgpu::MapMode::Read, |_| {});
        core.g.device.poll(wgpu::PollType::wait_indefinitely())?;
        let px = staging.slice(..).get_mapped_range()?.to_vec();
        staging.unmap();
        if let Some(parent) = out_path.parent() {
            if !parent.as_os_str().is_empty() {
                let _ = std::fs::create_dir_all(parent);
            }
        }
        save_bgra(out_path, &px, core.w, core.h);
        eprintln!(
            "[desktop-path] wrote {} ({}x{}, {} frames, {} spp, history={}, scale={:.2}, {:.2}s)",
            out_path.display(),
            core.w,
            core.h,
            total_frames,
            spp.max(1),
            core.history_len,
            core.render_scale,
            t0.elapsed().as_secs_f64()
        );
    }

    Ok(())
}

fn main() -> Result<()> {
    let args: Vec<String> = std::env::args().collect();
    let flag = |name: &str| args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).cloned();
    let has = |name: &str| args.iter().any(|a| a == name);
    let num = |name: &str, d: u32| flag(name).and_then(|v| v.parse().ok()).unwrap_or(d);

    let resources = resolve_resources(flag("--resources"));
    let cfg: HostConfig = std::fs::read_to_string(resources.join("host.json"))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();

    let bundle = flag("--bundle")
        .map(PathBuf::from)
        .unwrap_or_else(|| resources.join("game.js"));
    if !bundle.exists() {
        return Err(anyhow!(
            "game bundle not found at {} (pass --resources <dir> or --bundle <path>)",
            bundle.display()
        ));
    }

    let assets = flag("--assets")
        .map(PathBuf::from)
        .unwrap_or_else(|| resources.clone());
    let presets = flag("--presets")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            let local = resources.join("presets");
            if local.join("cinematic.json").exists() {
                local
            } else {
                default_presets_dir()
            }
        });

    let app_name = cfg.name.as_deref().unwrap_or("ThreeRTApp");
    let store = flag("--store")
        .map(PathBuf::from)
        .unwrap_or_else(|| default_store_dir(app_name));
    let _ = std::fs::create_dir_all(&store);

    let room = flag("--room").unwrap_or_else(|| "local".into());
    let width = num("--width", cfg.width.unwrap_or(1280));
    let height = num("--height", cfg.height.unwrap_or(720));
    let fps = num("--fps", cfg.fps.unwrap_or(60));
    let bounces = num("--bounces", cfg.bounces.unwrap_or(4));
    let scale = parse_scale(flag("--scale").as_deref(), cfg.scale)?;
    let rendering = RenderingRequest::from_flags(&flag)?;

    if let Some(headless_spec) = flag("--headless") {
        let (hw, hh) = parse_headless_size(&headless_spec)?;
        let shot = flag("--shot").map(PathBuf::from);
        let frames = num("--frames", 32);
        let spp = num("--spp", 1);
        return run_headless(
            &bundle,
            &assets,
            &presets,
            &store,
            &room,
            hw,
            hh,
            fps,
            bounces,
            scale,
            frames,
            spp,
            rendering,
            shot.as_deref(),
        );
    }

    script::set_asset_root(&assets);
    files::set_user_root(Some(&store));

    let pick: Vec<PathBuf> = flag("--pick")
        .map(|p| p.split(',').filter(|s| !s.is_empty()).map(PathBuf::from).collect())
        .unwrap_or_default();
    let user_files = userfiles::UserFiles::new(Some(store.clone()), Some(userfiles::queued_picks(pick.clone())));
    let mut services: Vec<Box<dyn HostServices>> = vec![Box::new(user_files)];
    services.push(Box::new(
        threert_render::assets::AssetFetcher::new(assets.clone())
            .with_policy(threert_render::assets::http_or_https()),
    ));

    let view_args = ViewArgs {
        rendering,
        bundle,
        assets,
        room,
        presets,
        width,
        height,
        fps,
        bounces,
        scale,
        launch: threert_render::live::parse_launch(flag("--launch").as_deref())?,
        hud_log: has("--hud-log"),
        sensitivity: flag("--sensitivity")
            .and_then(|v| v.parse::<f32>().ok())
            .filter(|v| v.is_finite())
            .unwrap_or(1.0),
        store,
        pick,
        retina: has("--retina") || std::env::var("THREERT_RETINA").is_ok_and(|v| v == "1"),
    };

    view::run(view_args, Box::new(services))
}
