// Ported from Pocketling by Kevin Ngo (https://x.com/kevin_t_ngo), https://github.com/kevintngo/pocketling, MIT.
//! Pocketling on the desktop: Kevin Ngo's keychain virtual pet, ported to ThreeRT.
//! The page (apps/pocketling/app) draws the toy with three.js's WebGPURenderer; this is the window.
fn main() {
    threert_desktop::run(threert_desktop::Spec {
        name: "Pocketling",
        id: "pocketling",
        data_name: "Pocketling",
        version: env!("CARGO_PKG_VERSION"),
        size: (360.0, 372.0),
        fps: 60.0,
        window: threert_desktop::WindowKind::Pet,
    })
}
