// Take I2 (launch MV v2, bars 11–14): Blast, ~15 s (--mode blast --seed 7). Live, Icon Remix runs as
// a real screensaver (--idle 1: it loads hidden and appears once the Mac is idle, which it is during
// a take), so the take opens on the desktop: it dims and every app rises out of it in a Launchpad
// grid, then pours into one heap at the bottom of the screen (≈5 s); the heap settles and glows
// from inside (≈1.8 s) and goes off by itself: flash, shock rings, sparks, a kick of the camera, a
// moment of slow motion; ≈6 s of icons flying, bouncing off the screen's edges and raining down;
// they settle, the take cuts. No pointer: nothing but the physics.
//
// The blast is logged with its exact time in the take: "[take] <s> s BLAST (step <n>, ...)" — the
// frame that shows the flash. The run is seeded, so the rehearsal and the live take play the same
// heap and the same blast (the live take's clock maps onto the steps a little differently: it
// draws at the display's rate).
(async () => {
  const R = await remix();
  action();
  const b = R.modes.blast;
  if (R.mode !== "blast") throw new Error(`started in ${R.mode}, not blast (--mode blast)`);
  let phase = "";
  const watch = () => { if (b.phase !== phase) { phase = b.phase; mark(`phase ${phase}`); } };
  // wait for the blast (it goes off by itself after the beat of stillness)
  for (let i = 0; i < 60 * 20 && !b.blasts; i++) { watch(); await wait(FRAME / 2); }
  if (!b.blasts) throw new Error("no blast in 20 s");
  const at = (b.blastAt - take.t0) / 1000;
  console.log(`[take] ${at.toFixed(3)} s BLAST (step ${b.blastStep}, seed ${b.seed})`);
  // the flight and the rain, then a moment of them lying still
  const end = b.blastAt + 8500;
  while (performance.now() < end) { watch(); await wait(FRAME); }
  mark(`end (phase ${b.phase})`);
  await cut();
})().catch(fail);
