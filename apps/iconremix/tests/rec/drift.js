// Drift: the opening (the desktop picture dims, the apps rise in a grid), the release into zero
// gravity, then the pointer wading through them, grabbing and throwing one, and two ripples.
(async () => {
  hookSounds();
  const R = await ready();
  startRecording();
  R.demoCursor(true);
  await wait(5600);
  const W = R.stage.W, H = R.stage.H;
  R.emit({ kind: "move", x: W * 0.08, y: H * 0.78 });
  await glide(R, { x: W * 0.45, y: H * 0.5 }, 1100);
  await glide(R, { x: W * 0.85, y: H * 0.62 }, 1000);
  await glide(R, { x: W * 0.55, y: H * 0.32 }, 900);
  // grab the icon nearest the middle, carry it in a loop and fling it
  const d = R.modes.drift;
  const mid = { x: W * 0.5, y: H * 0.5 };
  const pick = () => {
    let best = null, bd = 1e9;
    for (const a of d.actors) {
      if (!a.body || a.mesh.position.z < -3) continue;
      const s = screenOf(R, a.mesh.position);
      const dd = Math.hypot(s.x - mid.x, s.y - mid.y);
      if (dd < bd) { bd = dd; best = a; }
    }
    return best;
  };
  const a = pick();
  if (a) {
    await glide(R, () => screenOf(R, a.mesh.position), 700);
    const at = screenOf(R, a.mesh.position);
    R.emit({ kind: "down", x: at.x, y: at.y, button: 0 });
    await wait(250);
    const n = 70;
    for (let i = 1; i <= n; i++) {
      const t = i / n;
      R.emit({ kind: "move", x: at.x + Math.sin(t * Math.PI * 1.5) * W * 0.18, y: at.y - Math.sin(t * Math.PI) * H * 0.16 });
      await wait(FRAME);
    }
    // the fling: fast to the right and up
    const p = R.stage.pointer;
    for (let i = 1; i <= 6; i++) { R.emit({ kind: "move", x: p.x + 26, y: p.y - 12 }); await wait(FRAME); }
    R.emit({ kind: "up", x: p.x, y: p.y, button: 0 });
  }
  await wait(1600);
  await glide(R, { x: W * 0.3, y: H * 0.62 }, 700);
  await click(R, W * 0.3, H * 0.62);
  await wait(1500);
  await glide(R, { x: W * 0.7, y: H * 0.35 }, 700);
  await click(R, W * 0.7, H * 0.35);
  await wait(2000);
  R.emit({ kind: "leave" });
  await wait(4200);
  finish();
})().catch((e) => { console.error(`[rec] ${e?.stack ?? e}`); __native.sys.exit(1); });
