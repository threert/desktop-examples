//! ThreeRT Helmet: the classic glTF DamagedHelmet as a desktop pet, rendered with full PBR
//! (base colour, metal/roughness, normal, occlusion and emissive maps under image-based light).
//! The app is `app/main.ts` (bundled to app.js); the host is the shared `threert-desktop` crate.
fn main() {
    threert_desktop::run(threert_desktop::Spec {
        name: "Helmet",
        id: "helmet",
        data_name: "ThreeRT Helmet",
        version: env!("CARGO_PKG_VERSION"),
        size: (360.0, 360.0),
        fps: 60.0,
        window: threert_desktop::WindowKind::Pet,
    })
}
