// JS cost per frame in each mode (the host's frame cap is lifted to measure the work, not the cap).
// Blast: per phase, with the frames drawn per second (the page asks for 120) and Rapier's share.
(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  while (!(globalThis.__iconremix && __iconremix.frames > 2)) await wait(50);
  const R = __iconremix;
  const f = (x) => x.toFixed(2);
  const measure = async (label, ms) => {
    R.perf(); const f0 = R.frames, t0 = performance.now();
    const b = R.modes.blast, s0 = b.prof.steps, m0 = b.prof.ms;
    await wait(ms); const p = R.perf();
    const fps = ((R.frames - f0) * 1000) / (performance.now() - t0);
    const phys = b.prof.steps > s0 ? `  physics ${f((b.prof.ms - m0) / (b.prof.steps - s0))} ms/step` : "";
    console.log(`[perf] ${label.padEnd(14)} ${p.frames} frames (${fps.toFixed(0)}/s)  step ${f(p.step)} ms  render ${f(p.render)} ms  frame ${f(p.total)} ms${phys}`);
  };
  const until = async (fn, ms = 20000) => { const t = performance.now(); while (!fn() && performance.now() - t < ms) await wait(16); };
  await wait(3500);
  await measure("drift rest", 3000);
  for (let i = 0; i < 60; i++) { R.emit({ kind: "move", x: 200 + i * 15, y: 400 }); await wait(16); }
  R.switchTo("knock"); await wait(2500);
  R.emit({ kind: "down", x: 720, y: 500, button: 0 }); R.emit({ kind: "up", x: 720, y: 500, button: 0 });
  await measure("knock", 3000);
  R.switchTo("hop"); await wait(1500);
  R.modes.hop.hold(["ArrowRight"], true);
  await measure("hop", 3000);
  R.modes.hop.hold(["ArrowRight"], false);
  R.emit({ kind: "leave" });
  R.switchTo("blast");
  const b = R.modes.blast;
  console.log(`[perf] blast: ${R.assets.apps.length} icons`);
  await until(() => b.phase === "pour");
  await wait(1200);
  await measure("blast pour", 2400);
  await until(() => b.phase === "still");
  await measure("blast still", 700);
  await until(() => b.blasts > 0);
  await measure("blast fly", 2500);
  await until(() => b.phase === "rest");
  await wait(500);
  await measure("blast rest", 2000);
  __native.sys.exit(0);
})();
