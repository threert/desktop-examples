//! Lamella: a soap film stretched across the screen, as a screensaver. The page runs a small fluid
//! simulation and draws its thin-film interference colours with three.js's WebGPURenderer; the
//! shared desktop host gives it the saver window (the whole main screen at the screen-saver level,
//! shown after `--idle <s>` without input).
fn main() {
    threert_desktop::run(threert_desktop::Spec {
        name: "Lamella",
        id: "lamella",
        data_name: "Lamella",
        version: env!("CARGO_PKG_VERSION"),
        size: (1280.0, 800.0),
        fps: 120.0,
        window: threert_desktop::WindowKind::Saver,
    })
}
