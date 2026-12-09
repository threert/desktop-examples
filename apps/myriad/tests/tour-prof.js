// Profile the scripted tour (--scene tour's camera path) headless: per frame the page's work and, as
// the headless host waits for the GPU after each frame, the GPU's. Counts and timings only.
//   open -W -n out/Myriad.app --stderr /tmp/myriad-prof.log --args --headless 1440x900@2 --fps 1000 --test $PWD/apps/myriad/tests/tour-prof.js
// (or the bare binary with --scene demo for the sample library)
(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (fn, ms = 600000) => { const s = Date.now(); while (!fn()) { if (Date.now() - s > ms) return false; await wait(50); } return true; };
  if (!(await until(() => globalThis.__myriad && __myriad.galaxy && __myriad.settled))) { console.log("[prof] never settled"); __native.sys.exit(1); }
  const M = __myriad;
  await wait(1000);
  const pct = (v, q) => { const s = [...v].sort((a, b) => a - b); return s.length ? s[Math.round((s.length - 1) * q)] : 0; };
  const f1 = (x) => x.toFixed(1);
  for (const run of [1]) {
    M.frameLog(true);
    M.tour(true);
    const t0 = Date.now();
    while (Date.now() - t0 < 10500) await wait(20);
    M.tour(false);
    const L = M.frameLog(false);
    const iv = [], js = [], gpu = [];
    for (let k = 1; k < L.length; k++) { const d = L[k][0] - L[k - 1][0]; iv.push(d); js.push(L[k - 1][1]); gpu.push(Math.max(0, d - L[k - 1][1])); }
    const over = (v, x) => v.filter((d) => d > x).length;
    console.log(`[prof] run ${run}: ${L.length} frames; frame (js+gpu) p50 ${f1(pct(iv, 0.5))} p95 ${f1(pct(iv, 0.95))} p99 ${f1(pct(iv, 0.99))} max ${f1(Math.max(...iv))} ms, over 8.3 ms: ${over(iv, 8.3)}`);
    console.log(`[prof]   js p50 ${f1(pct(js, 0.5))} p95 ${f1(pct(js, 0.95))} p99 ${f1(pct(js, 0.99))} max ${f1(Math.max(...js))}; gpu+host p50 ${f1(pct(gpu, 0.5))} p95 ${f1(pct(gpu, 0.95))} p99 ${f1(pct(gpu, 0.99))} max ${f1(Math.max(...gpu))}`);
    // the frames over budget: what they spent, by tour time (s)
    const worst = [];
    for (let k = 1; k < L.length; k++) { const d = L[k][0] - L[k - 1][0]; if (d > 8.3) worst.push([f1(d), ...L[k - 1].slice(1, 8).map(f1), L[k - 1][8] - (L[k - 2]?.[8] ?? L[k - 1][8]), f1((L[k - 1][0] - L[0][0]) / 1000)]); }
    worst.sort((a, b) => b[0] - a[0]);
    console.log(`[prof]   slowest [frame, js, survey, pump, l0, work, overlay, render, uploads, at s]: ${JSON.stringify(worst.slice(0, 12))}`);
    // per second of the tour: frames over budget and gpu median
    const per = [];
    for (let k = 1; k < L.length; k++) { const sec = Math.floor((L[k - 1][0] - L[0][0]) / 1000); per[sec] ??= { n: 0, over: 0, g: [] }; const d = L[k][0] - L[k - 1][0]; per[sec].n++; if (d > 8.3) per[sec].over++; per[sec].g.push(d - L[k - 1][1]); }
    console.log(`[prof]   per second [frames, over, gpu p50]: ${JSON.stringify(per.map((p) => [p.n, p.over, +f1(pct(p.g, 0.5))]))}`);
    console.log(`[prof]   uploads ${L[L.length - 1][8] - L[0][8]}`);
    // the draw's CPU time: the galaxy pass vs the overlay, by how many overlay panels show
    const byPanels = {};
    for (const f of L) { const k = f[10]; byPanels[k] ??= { n: 0, world: [], rest: [] }; byPanels[k].n++; byPanels[k].world.push(f[9]); byPanels[k].rest.push(f[7] - f[9]); }
    console.log(`[prof]   render by visible panels {panels: [frames, galaxy pass p50, overlay p50]}: ${JSON.stringify(Object.fromEntries(Object.entries(byPanels).map(([k, v]) => [k, [v.n, +f1(pct(v.world, 0.5)), +f1(pct(v.rest, 0.5))]])))}`);
    await wait(1500);
  }
  __native.sys.exit(0);
})().catch((e) => { console.log("[prof] crashed " + e); __native.sys.exit(1); });
