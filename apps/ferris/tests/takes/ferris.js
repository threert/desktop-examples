// Take T6 (launch MV): Ferris, small, in the bottom-right corner of the screen just above the Dock,
// ~25 s. The hand comes in from the left and he turns to follow it round over his head; it clicks
// him: he waves; again: he snaps his claws; again: he hops for joy. It spins him round on his
// stand with a flick, and he scuttles back round to face front by himself; the hand leaves, he
// watches it go and settles. Run with --size 240x228 (tools/takes/run.mjs does).
(async () => {
  // where his stand will be (the page knows before its first frame): the gear sits on the Dock,
  // its right end a little in from the screen's edge
  const L = globalThis.__ferris_layout;
  const W = L.width, H = L.height, vis = screen().visible;
  placeWindow(vis[0] + vis[2] - 30 - L.stand.right, vis[1] + vis[3] - 2 - L.stand.bottom);
  await ready("__ferris_boot", () => (globalThis.__ferris_test?.state.frames ?? 0) > 2);
  const T = __ferris_test;
  /** the middle of the window pixels that are `part` ("ferris", "stand"), window px */
  const find = (part) => {
    let sx = 0, sy = 0, n = 0;
    for (let y = 3; y < H; y += 5) for (let x = 3; x < W; x += 5) if (T.hit(x, y) === part) { sx += x; sy += y; n++; }
    return n ? { x: sx / n, y: sy / n } : { x: W / 2, y: H * 0.45 };
  };
  const on = (part, dx = 0, dy = 0) => () => { const c = find(part); return toScreen({ x: c.x + dx, y: c.y + dy }); };
  const at = (x, y) => () => toScreen({ x: W * x, y: H * y });
  /** click him on the upper right of his shell (the hand off his face), wherever he is now */
  const shell = on("ferris", W * 0.13, -H * 0.1);
  async function clickHim() {
    const l = () => ({ x: hand.x - frameOf()[0], y: hand.y - frameOf()[1] });
    if (T.hit(l().x, l().y) !== "ferris") await glide(on("ferris"), 160);
    await click(90);
  }

  T.wake(60000); // awake the whole take: breathing, watching the hand
  action();
  await wait(1600);
  { const p = at(-1.3, -0.45)(); moveTo(p.x, p.y); }
  await showHand(true, 0);
  mark("the hand comes in; he turns to follow it");
  await glide(at(-0.3, 0.12), 1400);
  await wait(250);
  {
    // round over his head and down his right side
    const c = { x: W * 0.5, y: H * 0.3 }, rx = W * 0.62, ry = H * 0.38;
    const x0 = hand.x, y0 = hand.y;
    await trace((t) => {
      const a = Math.PI * (1 + 1.22 * easeInOut(t));
      const p = toScreen({ x: c.x + Math.cos(a) * rx, y: c.y + Math.sin(a) * ry });
      const k = Math.min(1, t * 5);
      return { x: lerp(x0, p.x, k), y: lerp(y0, p.y, k) };
    }, 3000);
  }
  await wait(300);
  mark("click: he waves");
  await glide(shell, 650);
  await clickHim();
  await wait(500);
  await glide(on("ferris", W * 0.1, -H * 0.13), 900);
  await wait(800);
  mark("click: he snaps his claws");
  await clickHim();
  await wait(1900);
  mark("click: he hops for joy");
  await glide(shell, 300);
  await clickHim();
  await wait(2300);
  mark("a flick spins him round");
  await glide(on("ferris", -W * 0.16, 0), 500);
  press();
  await wait(110);
  {
    const x0 = hand.x, y0 = hand.y;
    await trace((t) => ({ x: x0 + W * 0.62 * t * t, y: y0 + 4 * t }), 360);
  }
  release();
  await glide(at(1.12, -0.25), 700);
  mark("…and he scuttles back round to face front");
  await wait(4200);
  mark("the hand leaves; he watches it go");
  await glide(at(-1.5, -0.85), 1600);
  await showHand(false, 300);
  await wait(2600);
  await cut();
})().catch(fail);
