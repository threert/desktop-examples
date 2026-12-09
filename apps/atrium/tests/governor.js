// --test: the frame-time governor lowers the 3D resolution when frames miss, and restores it.
// In a window (~22 s on screen): headless frames wait for the GPU each time and miss too often to
// show the recovery.
//   atrium --scene demo,pace,stress=14 --test $PWD/apps/atrium/tests/governor.js --timeout 60
(async () => {
  while (!globalThis.atrium) await new Promise((r) => setTimeout(r, 50));
  const at = globalThis.atrium;
  await at.ready;
  let lowest = 1;
  const end = performance.now() + 22000;
  while (performance.now() < end) {
    lowest = Math.min(lowest, at.state().resolution);
    await new Promise((r) => setTimeout(r, 100));
  }
  const now = at.state().resolution;
  const ok = lowest < 1 && now > lowest;
  console.log(`[governor] lowest ${lowest}, after the load ${now}: ${ok ? "ok" : "FAIL"}`);
  __native.sys.exit(ok ? 0 : 1);
})();
