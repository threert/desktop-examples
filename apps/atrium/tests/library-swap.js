// --test against YOUR library: the demo is up (chosen on the waiting screen), then access comes and
// the museum is taken down and hung again from the library (what photos.watchAccess triggers).
//   open -W -n out/Atrium.app --stdout /tmp/atrium-swap.out --stderr /tmp/atrium-swap.err \
//     --args --headless 1280x800@2 --scene demo --test $PWD/apps/atrium/tests/library-swap.js --timeout 300
// Counts and timings only.
(async () => {
  const say = (s) => console.log("[swap] " + s);
  const p = ThreeRT.os.photos;
  if (p.access() !== "authorized" && p.access() !== "limited") { say(`access ${p.access()}: nothing to test`); __native.sys.exit(2); return; }
  while (!globalThis.atrium) await new Promise((r) => setTimeout(r, 50));
  const at = globalThis.atrium;
  await at.ready;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const settle = async (ms) => { const end = Date.now() + ms; while (Date.now() < end) { at.frame(); await sleep(40); } };
  await settle(1500);
  const demo = at.pictures.hung.length;
  const t0 = performance.now();
  const opening = at.openLibrary();
  while (at.state().source !== "photos" && performance.now() - t0 < 60000) await settle(50);
  await opening;
  const ms = performance.now() - t0;
  await settle(1500);
  const s = at.state(), fail = at.check();
  const ok = s.source === "photos" && s.hung > 0 && !fail.length;
  say(`demo ${demo} pictures → library ${s.hung} pictures hung ${ms.toFixed(0)} ms after access; hang ${fail.length ? "FAIL " + fail.slice(0, 4).join("; ") : "ok"}: ${ok ? "ok" : "FAIL"}`);
  __native.sys.exit(ok ? 0 : 1);
})();
