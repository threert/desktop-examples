// Take T8 (launch MV), the Helmet's part, ~16 s: in the middle of the three pets, resting, given two
// spins by an unseen hand (a press and a flick on the helmet; no pointer drawn, so no hover either).
(async () => {
  const f0 = D.windowFrame() ?? [0, 0, innerWidth, innerHeight];
  const W = f0[2], H = f0[3], vis = screen().visible;
  placeWindow(vis[0] + vis[2] / 2 - W / 2, vis[1] + vis[3] * 0.5 + 200 - H);
  await ready("__helmet_boot", () => (globalThis.__helmet_test?.state.frames ?? 0) > 3);
  const T = __helmet_test;
  const flick = async (dx) => {
    const c = toScreen(T.project({ x: 0, y: 0.32, z: 0.3 }));
    hand.x = c.x; hand.y = c.y; // set, not moved: a move over the helmet would bring the close button
    press();
    await wait(120);
    await trace((t) => ({ x: c.x + dx * t * t, y: c.y + 4 * t }), 180);
    release();
    hand.x = hand.y = -1e4;
  };
  action();
  await wait(3200);
  mark("a spin");
  await flick(150);
  await wait(6500);
  mark("another, the other way");
  await flick(-110);
  await wait(5800);
  await cut();
})().catch(fail);
