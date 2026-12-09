//! Arrive: ThreeRT arriving on the desktop. A ray of light bounces off the screen's edges three
//! times, along the logo's light path, and settles into the mark. The shared desktop host's overlay
//! window: the whole main screen above the menu bar and the Dock, transparent and click-through.
fn main() {
    threert_desktop::run(threert_desktop::Spec {
        name: "Arrive",
        id: "arrive",
        data_name: "Arrive",
        version: env!("CARGO_PKG_VERSION"),
        size: (1280.0, 800.0),
        fps: 120.0,
        window: threert_desktop::WindowKind::Overlay,
    })
}
