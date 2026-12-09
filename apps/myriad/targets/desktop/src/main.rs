//! Myriad: Every photo you have taken, as one living galaxy you fly through.
//! A three.js (r187, WebGPURenderer) page on the ThreeRT desktop host, in an ordinary app window,
//! reading the photo library through `ThreeRT.os.photos`.
fn main() {
    threert_desktop::run_app(
        threert_desktop::Spec {
            name: "Myriad",
            id: "myriad",
            data_name: "Myriad",
            version: env!("CARGO_PKG_VERSION"),
            size: (1280.0, 800.0),
            fps: 120.0,
        },
        threert_desktop::AppWindow { min_size: (640.0, 420.0) },
    )
}
