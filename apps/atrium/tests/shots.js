// --test script: wait for the museum, stand at a few poses, write a PNG of each.
//   atrium --headless 1440x900@2 --scene demo --test $PWD/apps/atrium/tests/shots.js
// Run from the repository root; PNGs go to out/atrium-shots/ (the demo library: painted landscapes).
(async () => {
  const OUT = globalThis.__atriumOut || "out/atrium-shots"; // relative to the working directory: run from the repo root
  const a = globalThis.atrium;
  const t0 = performance.now();
  while (!globalThis.atrium) await new Promise((r) => setTimeout(r, 50));
  await globalThis.atrium.ready;
  console.log(`[shots] ready after ${(performance.now() - t0).toFixed(0)} ms: ${JSON.stringify(globalThis.atrium.state()).slice(0, 120)}`);
  const at = globalThis.atrium;
  const w = at.walker;
  const settle = async (ms) => { const end = performance.now() + ms; while (performance.now() < end) { at.frame(); await new Promise((r) => setTimeout(r, 50)); } };
  const shot = async (name, x, z, yaw, pitch, ms = 1500) => {
    w.stop(); w.x = x; w.z = z; w.yaw = yaw; w.pitch = pitch;
    await settle(ms);
    __native.sys.shot(`${OUT}/${name}.png`);
    await settle(200);
  };
  const deg = Math.PI / 180;
  // the building is a 4×4 grid of 12 m cells; the atrium is the middle 2×2
  await shot("01-atrium", 24, 33.5, 0, 0.05);
  await shot("02-skylight", 27, 30, 30 * deg, 55 * deg);
  await shot("03-sunpatch", 19, 28, -40 * deg, -0.25);
  await shot("04-gallery", 18, 9.5, 0, 0.02);
  await shot("05-enfilade", 6, 43, 0, 0.02);
  await shot("06-corner", 3.5, 3.5, -135 * deg, 0.02);
  const hero = at.pictures.hung.find((h) => h.p.hero);
  const glided = async () => { while (w.glide) await settle(100); await settle(1500); };
  if (hero) { at.focus(hero); await glided(); __native.sys.shot(`${OUT}/07-focus-hero.png`); await settle(200); }
  const g = at.pictures.hung.find((h) => !h.p.hero && h.p.room === 2);
  if (g) { at.focus(g); await glided(); __native.sys.shot(`${OUT}/08-focus.png`); await settle(200); }
  // a placard, read up close
  const pl = at.pictures.hung.find((h) => !h.p.hero && h.p.room === 3);
  if (pl) {
    const p = pl.p, W = p.wall, ow = p.w + 2 * (p.mat + p.frame), t = p.t + ow / 2 + 0.12 + 0.105;
    const x = W.x0 + W.dx * t + W.nx * 0.75, z = W.z0 + W.dz * t + W.nz * 0.75;
    await shot("09-placard", x, z, Math.atan2(W.nx, W.nz), Math.atan2(1.3 - 1.62, 0.75), 2500);
  }
  console.log(`[shots] done: ${JSON.stringify(at.state()).slice(0, 200)}`);
  __native.sys.exit(0);
})();
