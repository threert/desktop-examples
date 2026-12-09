// Headless check of the real-screensaver mode: with --idle the saver waits hidden and draws nothing
// (one frame to warm up, then none) until the Mac has been left alone that long.
//   target/release/lamella --headless 1512x982@1 --idle 3600 --test $PWD/apps/lamella/tests/idle.js
(async () => {
  await globalThis.__lamella_boot;
  const L = globalThis.__lamella;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  let failed = false;
  const check = (what, ok) => { console.log(`[test] ${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failed = true; };
  await wait(300);
  const f0 = L.frames;
  check("waiting: hidden", L.phase === "waiting");
  await wait(2500);
  check(`no frames while it waits (${L.frames - f0} drawn)`, L.frames === f0);
  // the Mac goes idle: the saver shows and forms
  L.form(new (L.state.bloom.o.constructor)(0.5, 0.5));
  await wait(400);
  check("then it forms and draws", L.phase === "forming" && L.frames > f0 + 10);
  console.log(`[test] ${failed ? "FAILED" : "passed"}`);
  __native.sys.exit(failed ? 1 : 0);
})();
