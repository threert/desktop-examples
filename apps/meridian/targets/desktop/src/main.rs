//! Meridian: Your photos on the globe where you took them; replay a trip.
//! A three.js (r187, WebGPURenderer) page on the ThreeRT desktop host, in an ordinary app window,
//! reading the photo library through `ThreeRT.os.photos`.
fn main() {
    threert_desktop::run_app(
        threert_desktop::Spec {
            name: "Meridian",
            id: "meridian",
            data_name: "Meridian",
            version: env!("CARGO_PKG_VERSION"),
            size: (1280.0, 800.0),
            fps: 120.0,
        },
        threert_desktop::AppWindow { min_size: (640.0, 420.0) },
    )
}
