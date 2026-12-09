// Pictures of the rig (headless): skin weights and the skeleton in a few poses,
// /tmp/threert-ferris/rig-<view>-<clip>.png
(async () => {
  await globalThis.__ferris_boot;
  const T = globalThis.__ferris_test;
  const out = "/tmp/threert-ferris/";
  await T.wait(400);
  const poses = [["rest", 0, 0], ["rest", 0, -0.8], ["wave", 0.8, 0], ["dance", 0.4, 0], ["walk", 0.15, 0], ["hop", 0.45, 0], ["dangle", 0.2, 0], ["sleep", 1, 0]];
  for (const view of ["skin", "bones"]) {
    T.view(view);
    for (const [clip, t, yaw] of poses) {
      await T.pose(clip, t, { yaw });
      await T.shot(`${out}rig-${view}-${clip}${yaw ? "-turned" : ""}.png`);
    }
  }
  T.view(null);
  T.exit(0);
})().catch((e) => { console.error("[test] failed:", e?.stack ?? e); __native.sys.exit(1); });
