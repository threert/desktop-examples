// --test: the tour leads from picture to picture; a Live Photo plays when you stand at it.
//   atrium --headless 1280x800@2 --scene demo,tour --test $PWD/apps/atrium/tests/tour.js --timeout 120
(async () => {
  while (!globalThis.atrium) await new Promise((r) => setTimeout(r, 50));
  const at = globalThis.atrium;
  await at.ready;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // 1. the tour
  const seen = new Set();
  const end = performance.now() + 40000;
  while (performance.now() < end && seen.size < 4) {
    const s = at.state();
    if (s.focus !== null) seen.add(s.focus);
    await sleep(250);
  }
  // 2. a Live Photo, stepped up to (stops the tour)
  const live = at.pictures.hung.find((h) => !h.p.hero && at.pictures.src.flags[h.p.index] & 2);
  let plays = 0;
  if (live) {
    at.focus(live);
    const until = performance.now() + 25000;
    while (performance.now() < until && !(plays = at.state().livePlays)) { at.frame(); await sleep(200); }
  }
  const ok = seen.size >= 4 && plays > 0;
  console.log(`[tour] the tour visited ${seen.size} pictures; a Live Photo ${plays ? "played" : "did not play"}: ${ok ? "ok" : "FAIL"}`);
  __native.sys.exit(ok ? 0 : 1);
})();
