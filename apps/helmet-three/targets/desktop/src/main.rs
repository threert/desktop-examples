//! ThreeRT Helmet (three.js): the same pet as apps/helmet, rendered by three.js's
//! WebGPURenderer. It is the pixel reference for the lite renderer and the "your three.js app as
//! it is" data point in the benchmark.
fn main() {
    threert_desktop::run(threert_desktop::Spec {
        name: "Helmet (three.js)",
        id: "helmet-three",
        data_name: "ThreeRT Helmet (three.js)",
        version: env!("CARGO_PKG_VERSION"),
        size: (360.0, 360.0),
        fps: 60.0,
        window: threert_desktop::WindowKind::Pet,
    })
}
