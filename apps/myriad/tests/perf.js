// Frame cost (JS + GPU: the headless host waits for the GPU after each frame) at a few views of the
// sample galaxy, with the frame cap lifted (--fps 1000). Prints ms per frame for each view.
//   target/release/myriad --resources out/myriad --headless 1440x900@2 --fps 1000 --scene demo --test $PWD/apps/myriad/tests/perf.js
(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (fn, ms = 60000) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) return false; await wait(50); } return true; };
  await until(() => globalThis.__myriad && __myriad.ready);
  const M = __myriad;
  await until(() => M.galaxy.saved.armKind >= 1 && !M.galaxy.work.pending && (M.galaxy.provider.kind === "demo" || M.settled), 600000);
  await wait(500);
  const V = (x, z, d, az, el) => ({ t: { x, y: 0, z, clone() { return { ...this, clone: this.clone, distanceTo: () => 0 }; } }, d, az, el });
  const views = [
    ["whole galaxy", 0, 0, 300, 0.35, 0.95],
    ["edge-on", 0, 0, 260, 0.35, 0.12],
    ["mid zoom", 40, 20, 90, 1.0, 0.7],
    ["dive", 55, 25, 26, 1.2, 0.5],
    ["close", 60, 28, 8, 1.2, 0.4],
  ];
  const T = globalThis.THREE_V3;
  for (const [name, x, z, d, az, el] of views) {
    M.flyer.jump(new M.flyer.target.constructor(x, 0, z), d, az, el);
    // let streaming settle, then measure with the view still
    const t0 = Date.now();
    while (Date.now() - t0 < 2500) { M.kick(); await wait(8); }
    await until(() => !M.streamer.busy, 8000);
    for (const mode of ["all", "no glow", "no core", "none"]) {
      M.stars.glow.visible = mode !== "no glow" && mode !== "none";
      M.stars.core.visible = mode !== "no core" && mode !== "none";
      const f0 = M.frames, s = performance.now();
      M.frameLog(true);
      while (performance.now() - s < 1200) { M.kick(); await wait(0); }
      const L = M.frameLog(false);
      const n = M.frames - f0, ms = (performance.now() - s) / n;
      // per frame: the page's work (js, of it the draw call's) and the rest of the interval (the GPU:
      // the headless host waits for it after each frame)
      const med = (v) => { const q = [...v].sort((a, b) => a - b); return q.length ? q[q.length >> 1] : 0; };
      const js = L.map((f) => f[1]), draw = L.map((f) => f[7]), gpu = L.slice(1).map((f, k) => f[0] - L[k][0] - L[k][1]);
      console.log(`[perf] ${name.padEnd(13)} ${mode.padEnd(8)} ${ms.toFixed(2)} ms/frame (${n} frames): js ${med(js).toFixed(2)} (draw ${med(draw).toFixed(2)}), gpu+host ${med(gpu).toFixed(2)}`);
    }
    M.stars.glow.visible = true; M.stars.core.visible = true;
  }
  void T;
  __native.sys.exit(0);
})();
