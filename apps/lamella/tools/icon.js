// The app icon's picture: the film after a stir, square. Run by tools/make-icon.sh.
(async () => {
  await globalThis.__lamella_boot;
  const L = globalThis.__lamella;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const W = innerWidth, H = innerHeight;
  L.state.keyI = 0.62;
  while (L.simTime < 12) await wait(10);
  // a slow loop: one big eddy in the middle
  const t0 = performance.now();
  for (;;) {
    const k = (performance.now() - t0) / 1800;
    if (k > 1) break;
    const a = -Math.PI / 2 + k * Math.PI * 2.2;
    L.emit({ kind: "move", x: W * (0.5 + 0.2 * Math.cos(a)), y: H * (0.58 + 0.2 * Math.sin(a)) });
    await wait(8);
  }
  await wait(1400);
  L.shot(globalThis.__iconOut ?? "/tmp/lamella-icon/film.png");
  await wait(100);
  __native.sys.exit(0);
})();
