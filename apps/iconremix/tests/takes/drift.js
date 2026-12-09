// Take T2 (launch MV): Drift, ~21 s. Live, Icon Remix runs as a real screensaver (--idle 1: it loads
// hidden and appears once the Mac is idle, which it is during a take); the opening plays (the
// desktop dims, the apps rise in a grid), then they drift apart, and the pointer wades through
// them, grabs one and throws it, and sends out two ripples.
(async () => {
  const R = await remix();
  action();
  R.demoCursor(true);
  await wait(5600);
  const W = R.stage.W, H = R.stage.H;
  mark("the pointer wades in");
  R.emit({ kind: "move", x: W * 0.08, y: H * 0.78 });
  await rGlide(R, { x: W * 0.45, y: H * 0.5 }, 1100);
  await rGlide(R, { x: W * 0.85, y: H * 0.62 }, 1000);
  await rGlide(R, { x: W * 0.55, y: H * 0.32 }, 900);
  mark("grab and throw");
  const d = R.modes.drift;
  const mid = { x: W * 0.5, y: H * 0.5 };
  let a = null, bd = 1e9;
  for (const x of d.actors) {
    if (!x.body || x.mesh.position.z < -3) continue;
    const s = screenOf(R, x.mesh.position);
    const dd = Math.hypot(s.x - mid.x, s.y - mid.y);
    if (dd < bd) { bd = dd; a = x; }
  }
  if (a) {
    await rGlide(R, () => screenOf(R, a.mesh.position), 700);
    const at = screenOf(R, a.mesh.position);
    R.emit({ kind: "down", x: at.x, y: at.y, button: 0 });
    await wait(250);
    for (let i = 1; i <= 70; i++) {
      const t = i / 70;
      R.emit({ kind: "move", x: at.x + Math.sin(t * Math.PI * 1.5) * W * 0.18, y: at.y - Math.sin(t * Math.PI) * H * 0.16 });
      await wait(FRAME);
    }
    const p = R.stage.pointer;
    for (let i = 1; i <= 6; i++) { R.emit({ kind: "move", x: p.x + 26, y: p.y - 12 }); await wait(FRAME); }
    R.emit({ kind: "up", x: p.x, y: p.y, button: 0 });
  }
  await wait(1600);
  mark("ripples");
  await rGlide(R, { x: W * 0.3, y: H * 0.62 }, 700);
  await rClick(R, W * 0.3, H * 0.62);
  await wait(1500);
  await rGlide(R, { x: W * 0.7, y: H * 0.35 }, 700);
  await rClick(R, W * 0.7, H * 0.35);
  await wait(2000);
  R.emit({ kind: "leave" });
  await wait(3000);
  await cut();
})().catch(fail);
