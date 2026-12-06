//! ThreeRT Hotline: a coding agent living in a pink payphone on your desktop. The app is
//! `app/main.ts` (bundled to app.js); the host is the shared `threert-desktop` crate with its
//! `agent` feature (plugins in JavaScriptCore realms, the voice helper, workspace files).
fn main() {
    threert_desktop::run(threert_desktop::Spec {
        name: "Hotline",
        id: "hotline",
        data_name: "ThreeRT Hotline",
        version: env!("CARGO_PKG_VERSION"),
        size: (700.0, 500.0),
        fps: 30.0,
    })
}
