// Take T7 (launch MV): the three.js Helmet turning and watching the pointer, 12 s.
// The helmet rests in the middle of the screen; the hand comes in from the lower right, it follows
// the hand across and up, then the hand grabs it and flings it round, and leaves.
(async () => {
  // the middle of the screen, before the window shows (it appears with its first frame)
  const f0 = D.windowFrame() ?? [0, 0, innerWidth, innerHeight];
  const W = f0[2], H = f0[3], vis = screen().visible;
  placeWindow(vis[0] + (vis[2] - W) / 2, vis[1] + (vis[3] - H) / 2);
  await ready("__helmet_boot", () => (globalThis.__helmet_test?.state.frames ?? 0) > 3);
  const T = __helmet_test;
  const at = (x, y) => () => toScreen({ x: W * x, y: H * y });
  action();
  await wait(900);
  moveTo(at(1.12, 0.78)().x, at(1.12, 0.78)().y);
  await showHand(true, 0);
  mark("the hand comes in");
  await glide(at(0.8, 0.66), 900);
  await wait(250);
  mark("it follows the hand across");
  await glide(at(0.18, 0.56), 1700);
  await wait(200);
  await glide(at(0.42, 0.14), 1000);
  await wait(300);
  mark("grab and fling");
  const c = T.project({ x: 0, y: 0.32, z: 0.3 });
  await glide(() => toScreen(c), 650);
  press();
  await wait(140);
  const x0 = hand.x, y0 = hand.y;
  await trace((t) => ({ x: x0 + 40 * easeInOut(t), y: y0 + 2 * t }), 220);
  await trace((t) => ({ x: x0 + 40 + 150 * t * t, y: y0 + 2 + 6 * t }), 140);
  release();
  mark("it turns");
  await glide(at(0.9, 0.95), 700);
  await glide(at(1.15, 1.1), 500);
  await wait(4600);
  await cut();
})().catch(fail);
