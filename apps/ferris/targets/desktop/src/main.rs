//! ThreeRT Ferris: Ferris the crab (the Rust mascot, CC0) as a desk pet. The page plays a skinned
//! glTF's clips with three.js's AnimationMixer; the shared desktop host does the rest.
fn main() {
    threert_desktop::run(threert_desktop::Spec {
        name: "Ferris",
        id: "ferris",
        data_name: "ThreeRT Ferris",
        version: env!("CARGO_PKG_VERSION"),
        size: (460.0, 320.0),
        fps: 60.0,
        window: threert_desktop::WindowKind::Pet,
    })
}
