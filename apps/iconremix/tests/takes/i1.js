// Take I1 (launch MV v2): Drift out of the real desktop, ~11 s. Icon Remix runs as a real screensaver
// (--idle 1): it appears over the desktop as the capture saw it a moment before (the still in the
// take's resources), dims it, the apps rise in a grid and drift apart; the pointer wades through
// them and sends out a ripple.
(async () => {
  const R = await remix();
  action();
  R.demoCursor(true);
  await wait(5400);
  const W = R.stage.W, H = R.stage.H;
  mark("the pointer wades in");
  R.emit({ kind: "move", x: W * 0.12, y: H * 0.7 });
  await rGlide(R, { x: W * 0.5, y: H * 0.48 }, 1300);
  await rGlide(R, { x: W * 0.72, y: H * 0.4 }, 900);
  mark("a ripple");
  await rClick(R, W * 0.72, H * 0.4);
  await wait(1600);
  R.emit({ kind: "leave" });
  await wait(1200);
  await cut();
})().catch(fail);
