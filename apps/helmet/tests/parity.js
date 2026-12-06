// Pixel parity: the same frozen poses, shot by whichever helmet runs this (lite or three.js).
// Shots go to /tmp/helmet-parity/<app>/; tools/compare-shots.py compares the two sets.
(async () => {
  await globalThis.__helmet_boot;
  const T = globalThis.__helmet_test;
  const app = __native.desktop.info().app.replace(/[^A-Za-z]+/g, "-").replace(/-$/, "").toLowerCase();
  const dir = `/tmp/helmet-parity/${app}/`;
  const poses = {
    rest: {}, front: { yaw: 0, pitch: 0.05 }, side: { yaw: -1.57, pitch: 0.05 }, back: { yaw: 3.14, pitch: 0.1 },
    below: { yaw: -0.4, pitch: -0.45 }, high: { yaw: 0.9, pitch: 0.6, floatY: 0.31 }, glow: { visorEmissive: 3.2, rimEmissive: 2.8 },
    hover: { yaw: -0.35, pitch: 0.12, closeOpacity: 1 },
  };
  for (const [name, p] of Object.entries(poses)) {
    T.freeze(p);
    await T.wait(250);
    await T.shot(`${dir}${name}.png`);
  }
  console.log(`[parity] ${app}: ${Object.keys(poses).length} shots in ${dir}`);
  T.exit(0);
})().catch((e) => { console.error("[parity] failed:", e?.stack ?? e); __native.sys.exit(1); });
