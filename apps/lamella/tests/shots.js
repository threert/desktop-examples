// Headless check: the film forms over the desktop, goes live, drains to black at the top, the
// pointer stirs it, a click bursts it and the saver quits (no --idle). Shots in /tmp/lamella-test/.
//   target/release/lamella --headless 1512x982@1 --test $PWD/apps/lamella/tests/shots.js
(async () => {
  await globalThis.__lamella_boot;
  const L = globalThis.__lamella;
  const out = "/tmp/lamella-test/";
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  let failed = false;
  const check = (what, ok) => { console.log(`[test] ${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failed = true; };
  const until = async (what, f, ms = 8000) => { const t = Date.now(); while (!f() && Date.now() - t < ms) await wait(20); check(what, !!f()); };
  const W = innerWidth, H = innerHeight;

  check("the film starts forming at once", L.phase === "forming");
  await until("it covers the screen in ~2 s and goes live", () => L.phase === "live", 4000);
  L.shot(out + "live.png");
  await until("the simulation keeps up (8 s of film)", () => L.simTime >= 8, 15000);
  L.shot(out + "drained.png");
  // one step per 1/120 s of film (the first frame, which compiles the shaders, may skip ahead)
  check(`the simulation steps at 120 Hz (${L.sim.steps} steps in ${L.simTime.toFixed(2)} s)`, L.sim.steps >= L.simTime * 120 - 90);

  // a stir: an S across the middle
  const t0 = performance.now();
  for (;;) {
    const k = (performance.now() - t0) / 1400;
    if (k > 1) break;
    L.emit({ kind: "move", x: (0.85 - 0.7 * k) * W, y: (0.55 + 0.18 * Math.sin(k * Math.PI * 2)) * H });
    await wait(8);
  }
  check("moving the pointer does not end it", L.phase === "live");
  await wait(600);
  L.shot(out + "stirred.png");

  // a click bursts it; without --idle the saver then quits
  L.emit({ kind: "down", x: 0.6 * W, y: 0.45 * H, button: 0 });
  check("a click bursts the film", L.phase === "bursting");
  await wait(250);
  L.shot(out + "burst.png");
  await wait(40);
  console.log(`[test] ${failed ? "FAILED" : "passed"}`);
  if (failed) __native.sys.exit(1);
  // the burst runs out and the app quits by itself (exit 0)
})();
