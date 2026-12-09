// Headless check: the plan (three legs of one length, the light path's corners on the mesh edges'
// midpoints, the bounces on the beat), then pictures at bounce 2 and of the whole mark. The scene
// quits by itself at its end (exit 0). Shots in /tmp/arrive-test/.
//   target/release/arrive --headless 1512x982@1 --scene launch --test $PWD/apps/arrive/tests/shots.js
(async () => {
  await globalThis.__arrive_boot;
  const A = globalThis.__arrive, P = A.plan, T = A.T;
  let failed = false;
  const check = (what, ok) => { console.log(`[test] ${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failed = true; };
  const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const legs = [d(P.B3, P.B1), d(P.B1, P.B2), d(P.B2, P.B3)];
  check(`the three legs are within 8 % of each other (${legs.map((l) => l.toFixed(0)).join(", ")})`, Math.max(...legs) / Math.min(...legs) < 1.08);
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const [m1, m2, m3] = P.m, [v1, v2, v3] = P.v;
  check("the light path's corners are the mesh edges' midpoints", d(v1, mid(m1, m2)) < 0.5 && d(v2, mid(m2, m3)) < 0.5 && d(v3, mid(m3, m1)) < 0.5);
  const beat = 60 / 126;
  check("the bounces fall on bar 2's beats 1–3, the mark on beat 4, the burn on bar 3", [T.b1, T.b2, T.b3, T.mark, T.burn].every((t, i) => Math.abs(t - (4 + i) * beat) < 1e-9));
  check("bounce 1 is on the Dock's top edge, bounce 2 on the right edge, bounce 3 on the top edge", P.B1[1] === P.dockTop && P.B2[0] === P.W && P.B3[1] === 0);
  console.log(`[test] ${failed ? "FAILED" : "passed"}`);
  if (failed) { __native.sys.exit(1); return; }
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const t0 = performance.now() / 1000;
  const at = async (t) => { while (performance.now() / 1000 - t0 < t + 0.3) await wait(5); };
  await at(T.b2 + 0.03); A.shot("/tmp/arrive-test/bounce2.png");
  await at(T.mark + 0.25); A.shot("/tmp/arrive-test/mark.png");
})();
