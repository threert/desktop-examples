// Ported from Pocketling by Kevin Ngo (https://x.com/kevin_t_ngo), https://github.com/kevintngo/pocketling, MIT.
//
// Pocketling on the desktop, ~37 s: the pet on a stock wallpaper; close-ups as the egg hatches, the
// creature eats a berry, chases the ball, sleeps with the light off and wakes, gets its screen rubbed;
// the toy turned in the hand; then carried across the desktop, its chain swinging.
(async () => {
  await ready();
  // the opening picture: the whole desk, the pet on it, the pointer coming in
  desk.setView(640, 400, 1);
  desk.pointer("move", 420, 620);
  await wait(400);
  startRecording();
  mark("wide");
  await wait(700);
  const close = () => { const c = petCentre(); return { x: c.x + 12, y: c.y - 8 }; };
  await Promise.all([camTo(close, 2.15, 1400), glide(() => screenAt(0.5, 0.42), 1500)]);
  mark("egg: knock, knock, knock");
  for (let i = 0; i < 3; i++) { await click(120); await wait(i < 2 ? 600 : 300); }
  await wait(2500);
  mark("hatched; feed");
  await glide(() => keyAt("a"), 600);
  await free();
  await click(140);
  await glide(() => { const k = keyAt("a"); return { x: k.x - 34, y: k.y + 30 }; }, 600);
  await wait(2600);
  await free();
  mark("ball");
  await glide(() => keyAt("b"), 550);
  await click(140);
  await glide(() => { const k = keyAt("b"); return { x: k.x + 10, y: k.y + 36 }; }, 500);
  await wait(3900);
  mark("light off");
  await glide(() => keyAt("c"), 550);
  await click(140);
  await wait(2600);
  mark("light on");
  await click(140);
  await wait(2300);
  mark("rub");
  await glide(() => screenAt(0.47, 0.5), 550);
  desk.pointer("down", desk.ptr.x, desk.ptr.y, 0);
  const c0 = screenAt(0.47, 0.5);
  for (let i = 0; i < 105; i++) {
    const a = i * 0.32;
    desk.pointer("move", c0.x + 13 * Math.sin(a), c0.y + 3 * Math.cos(a * 1.3));
    await wait(FRAME);
  }
  desk.pointer("up", desk.ptr.x, desk.ptr.y, 0);
  await wait(900);
  mark("turn it in the hand (Option-drag)");
  await Promise.all([camTo(close, 1.75, 650), glide(bodyAt, 650)]);
  D.input("mods", 4, 0, 0);
  desk.pointer("down", desk.ptr.x, desk.ptr.y, 0);
  {
    // round to the back, a look, and back to the front by hand; let go once still (no fling)
    const x0 = desk.ptr.x, y0 = desk.ptr.y;
    for (let i = 1; i <= 54; i++) { desk.pointer("move", x0 + 250 * easeInOut(i / 54), y0 + 12 * Math.sin(i / 54 * Math.PI)); await wait(FRAME); }
    await wait(700);
    for (let i = 1; i <= 50; i++) { desk.pointer("move", x0 + 250 - 250 * easeInOut(i / 50), y0 - 8 * Math.sin(i / 50 * Math.PI)); await wait(FRAME); }
    await wait(160);
    desk.pointer("up", desk.ptr.x, desk.ptr.y, 0);
  }
  D.input("mods", 0, 0, 0);
  await wait(900);
  mark("carry it across the desktop");
  await Promise.all([camTo(() => { const c = petCentre(); return { x: lerp(c.x, 640, 0.6), y: lerp(c.y, 400, 0.6) }; }, 1.3, 1100), glide(bodyAt, 900)]);
  if (D.pick(desk.ptr.x - desk.win.x, desk.ptr.y - desk.win.y) !== "body") console.error("[rec] the carry does not start on the body");
  desk.pointer("down", desk.ptr.x, desk.ptr.y, 0);
  {
    const x0 = desk.ptr.x, y0 = desk.ptr.y;
    // the camera follows the pet loosely
    const follow = () => { const c = petCentre(), v = desk.view; desk.setView(lerp(v.x, c.x, 0.05), lerp(v.y, c.y, 0.05), v.z); };
    // a sweep to the left and down, a quick shake, a stop: the chain swings and settles
    const path = (t) => ({ x: x0 - 480 * easeInOut(t) + 40 * Math.sin(t * Math.PI * 2), y: y0 + 140 * Math.sin(t * Math.PI) + 60 * t });
    for (let i = 1; i <= 110; i++) { const p = path(i / 110); desk.pointer("move", p.x, p.y); follow(); await wait(FRAME); }
    const xs = desk.ptr.x, ys = desk.ptr.y;
    for (let i = 1; i <= 36; i++) { desk.pointer("move", xs + 55 * Math.sin(i / 36 * Math.PI * 3), ys - 8 * Math.sin(i / 36 * Math.PI * 6)); follow(); await wait(FRAME); }
    desk.pointer("up", desk.ptr.x, desk.ptr.y, 0);
    for (let i = 0; i < 40; i++) { follow(); await wait(FRAME); }
  }
  await glide({ x: desk.ptr.x - 150, y: desk.ptr.y + 110 }, 600);
  await wait(1200);
  mark("end");
  finish();
})().catch((e) => { console.error("[rec] failed:", e?.stack ?? e); __native.sys.exit(1); });
