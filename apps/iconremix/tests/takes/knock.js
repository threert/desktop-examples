// Take T3 (launch MV): Knock 'em down, ~18 s (--mode knock). The Dock and running apps fly onto the
// shelf as a can stack; the pointer throws chrome balls at the lowest standing brick until the shelf
// is clear; round 2 flies in and takes two throws.
(async () => {
  const R = await remix();
  action();
  R.demoCursor(true);
  const W = R.stage.W, H = R.stage.H;
  R.emit({ kind: "move", x: W * 0.62, y: H * 0.86 });
  await wait(2600);
  const k = R.modes.knock;
  const target = () => {
    const up = k.bricks.filter((b) => !b.down && b.body);
    if (!up.length) return null;
    up.sort((a, b) => (a.mesh.position.y - b.mesh.position.y) || (Math.abs(a.mesh.position.x - 0.4) - Math.abs(b.mesh.position.x - 0.4)));
    return up[0];
  };
  mark("throws");
  for (let i = 0; i < 12 && k.clearedAt < 0; i++) {
    const b = target();
    if (!b) break;
    const s = screenOf(R, b.mesh.position);
    await rGlide(R, s, 420);
    await rClick(R, s.x, s.y);
    await wait(1250);
  }
  mark("cleared");
  for (let i = 0; i < 300 && k.clearedAt < 0; i++) await wait(FRAME);
  await wait(4300);
  mark("round 2");
  for (let i = 0; i < 2; i++) {
    const b = target();
    if (!b) break;
    const s = screenOf(R, b.mesh.position);
    await rGlide(R, s, 450);
    await rClick(R, s.x, s.y);
    await wait(1300);
  }
  await wait(1200);
  await cut();
})().catch(fail);
