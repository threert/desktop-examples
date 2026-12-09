// Take T6 (launch MV): Ferris on the desktop, ~26 s. He waves hello, his eyes follow the hand round,
// a click on a claw snaps it, a double-click starts a dance and a click stops it, he is picked up
// (legs paddling) and carried, set down, scuttles across and back, and falls asleep.
(async () => {
  const f0 = D.windowFrame() ?? [0, 0, innerWidth, innerHeight];
  const W = f0[2], H = f0[3], vis = screen().visible;
  placeWindow(vis[0] + (vis[2] - W) / 2 + 60, vis[1] + (vis[3] - H) * 0.5);
  await ready("__ferris_boot", () => (globalThis.__ferris_test?.state.frames ?? 0) > 2);
  const T = __ferris_test;
  /** the middle of the window pixels that are `part` (his body, a claw), window px */
  const find = (part) => {
    let sx = 0, sy = 0, n = 0;
    for (let y = 4; y < H; y += 6) for (let x = 4; x < W; x += 6) if (T.hit(x, y) === part) { sx += x; sy += y; n++; }
    return n ? { x: sx / n, y: sy / n } : { x: W / 2, y: H * 0.6 };
  };
  const part = (p, dx = 0, dy = 0) => () => { const c = find(p); return toScreen({ x: c.x + dx, y: c.y + dy }); };
  const at = (x, y) => () => toScreen({ x: W * x, y: H * y });

  action(); // his own hello wave starts half a second after launch
  await wait(2400);
  moveTo(at(1.1, 0.35)().x, at(1.1, 0.35)().y);
  await showHand(true, 0);
  mark("his eyes follow the hand");
  await glide(at(0.82, 0.3), 700);
  {
    // a loop in front of him
    const c = { x: W * 0.5, y: H * 0.34 };
    const s0 = hand.x, t0 = hand.y;
    await trace((t) => {
      const a = -0.25 + t * Math.PI * 2.1;
      const p = toScreen({ x: c.x + Math.cos(a) * W * 0.34, y: c.y + Math.sin(a) * H * 0.2 });
      const k = Math.min(1, t * 6);
      return { x: lerp(s0, p.x, k), y: lerp(t0, p.y, k) };
    }, 2600);
  }
  mark("snap");
  await glide(part("claw.R"), 600);
  await click(90);
  await wait(1300);
  mark("dance");
  await glide(part("ferris", 0, -6), 500);
  await doubleClick();
  await glide(at(0.86, 0.22), 500);
  await wait(2700);
  mark("stop");
  await glide(part("ferris", 0, -6), 450);
  await click(90);
  await wait(900);
  mark("picked up and carried");
  await glide(part("ferris", 0, -10), 400);
  press();
  await wait(420);
  {
    const x0 = hand.x, y0 = hand.y;
    await trace((t) => ({ x: x0 - 260 * easeInOut(t), y: y0 - 150 * Math.sin(t * Math.PI * 0.8) }), 1700);
    await wait(500);
  }
  release();
  await wait(900);
  mark("the hand leaves; he scuttles");
  await glide(at(1.12, 0.9), 800);
  await wait(300);
  T.walkTo(-0.42);
  await wait(1900);
  T.walkTo(0.3);
  await wait(2100);
  T.walkTo(0.05);
  await wait(900);
  mark("asleep");
  T.sleep();
  await wait(3500);
  await cut();
})().catch(fail);
