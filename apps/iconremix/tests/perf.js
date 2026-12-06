// JS cost per frame in each mode (the host's frame cap is lifted to measure the work, not the cap).
(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  while (!(globalThis.__iconremix && __iconremix.frames > 2)) await wait(50);
  const R = __iconremix;
  const f = (x) => x.toFixed(2);
  const measure = async (label, ms) => {
    R.perf(); await wait(ms); const p = R.perf();
    console.log(`[perf] ${label.padEnd(14)} ${p.frames} frames  step ${f(p.step)} ms  render ${f(p.render)} ms  frame ${f(p.total)} ms`);
  };
  await wait(3500);
  await measure("drift rest", 3000);
  for (let i = 0; i < 60; i++) { R.emit({ kind: "move", x: 200 + i * 15, y: 400 }); await wait(16); }
  R.switchTo("knock"); await wait(2500);
  R.emit({ kind: "down", x: 720, y: 500, button: 0 }); R.emit({ kind: "up", x: 720, y: 500, button: 0 });
  await measure("knock", 3000);
  R.switchTo("hop"); await wait(1500);
  R.modes.hop.hold(["ArrowRight"], true);
  await measure("hop", 3000);
  __native.sys.exit(0);
})();
