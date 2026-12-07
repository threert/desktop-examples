// Pictures of every clip at a few moments (headless): /tmp/threert-ferris/<clip>-<t>.png
(async () => {
  await globalThis.__ferris_boot;
  const T = globalThis.__ferris_test;
  const out = "/tmp/threert-ferris/";
  await T.wait(400);
  const at = { rest: [0], idle: [0.75], walk: [0.15], wave: [0.8], snap: [0.45], dance: [0.4], hop: [0.45], sleep: [1], surprise: [0.3], dangle: [0.2], land: [0.15] };
  for (const [clip, ts] of Object.entries(at)) for (const t of ts) { await T.pose(clip, t); await T.shot(`${out}${clip}.png`); }
  await T.pose("rest", 0, { yaw: -0.7 }); await T.shot(out + "turned.png");
  await T.pose("rest", 0, { gaze: [0.4, 0.25] }); await T.shot(out + "gaze.png");
  T.exit(0);
})().catch((e) => { console.error("[test] failed:", e?.stack ?? e); __native.sys.exit(1); });
