//! ThreeRT Ferris: Ferris the crab, the Rust mascot, as a desk pet on a gear stand. The model
//! is RayMarch's ferris3d (CC0 1.0) after Ferris the Rustacean by Karen Rustad Tölva (CC0 1.0); the
//! page plays its skinned glTF's clips with three.js's AnimationMixer, the shared desktop host does
//! the rest.
fn main() {
    threert_desktop::run(threert_desktop::Spec {
        name: "Ferris",
        id: "ferris",
        data_name: "ThreeRT Ferris",
        version: env!("CARGO_PKG_VERSION"),
        size: (380.0, 360.0),
        fps: 60.0,
        window: threert_desktop::WindowKind::Pet,
    })
}
