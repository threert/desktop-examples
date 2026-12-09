// Ported from Pocketling by Kevin Ngo (https://x.com/kevin_t_ngo), https://github.com/kevintngo/pocketling, MIT.
//
// Take T5 (launch MV): Pocketling on the desktop, ~26 s, already hatched (tools/takes/run.mjs gives
// it a hatched pet): the hand feeds it, throws the ball, rubs its screen (a heart), turns the light
// off and on, then carries it across the desktop by the body, the chain swinging, and leaves.
(async () => {
  const f0 = D.windowFrame() ?? [0, 0, innerWidth, innerHeight];
  const W = f0[2], H = f0[3], vis = screen().visible;
  // a little right of the middle: the carry goes left
  placeWindow(vis[0] + vis[2] * 0.56 - W / 2, vis[1] + (vis[3] - H) * 0.42);
  await globalThis.__pocketling_boot;
  const P = globalThis.__pocketling, Dev = P.device;
  Dev.sound.enabled = false; // the Mac stays quiet (the capture takes no sound)
  await ready(null, () => P.frames > 2);
  const on = (x, y, z) => toScreen(Dev.where(x, y, z));
  const keyAt = (id) => { const b = Dev.dims.BTNS.find((k) => k.id === id); return on(b.x, b.y, b.zs + 0.15); };
  const screenAt = (u = 0.5, v = 0.5) => on(Dev.dims.BX + (u - 0.5) * Dev.dims.LCD_ACTIVE, Dev.dims.BY + (v - 0.5) * Dev.dims.LCD_ACTIVE, Dev.dims.LCD_Z);
  const bodyAt = () => on(-2.75, 0.4, 1.0);
  /** until the creature can take a key (it ignores keys during a non-interruptible act) */
  const free = async (maxMs = 5000) => { const b = P.pet.debug.brain; for (let t = 0; t < maxMs && b.act && !b.act.soft; t += FRAME) await wait(FRAME); };
  const press1 = async (ms = 140) => { press(); await wait(ms); release(); };

  action();
  await wait(1000);
  const start = toScreen({ x: W + 40, y: H * 0.86 });
  moveTo(start.x, start.y);
  await showHand(true, 0);
  mark("feed");
  await glide(() => keyAt("a"), 900);
  await free();
  await press1();
  await glide(() => { const k = keyAt("a"); return { x: k.x - 30, y: k.y + 34 }; }, 600);
  await wait(2300);
  await free();
  mark("ball");
  await glide(() => keyAt("b"), 550);
  await press1();
  await glide(() => { const k = keyAt("b"); return { x: k.x + 12, y: k.y + 38 }; }, 500);
  await wait(3500);
  await free();
  mark("rub");
  await glide(() => screenAt(0.47, 0.5), 600);
  press();
  {
    const c = screenAt(0.47, 0.5);
    await trace((t) => { const a = t * 100 * 0.32; return { x: c.x + 13 * Math.sin(a), y: c.y + 3 * Math.cos(a * 1.3) }; }, 1700);
  }
  release();
  await wait(1000);
  await free();
  mark("light off");
  await glide(() => keyAt("c"), 600);
  await press1();
  await wait(2100);
  mark("light on");
  await press1();
  await wait(1900);
  mark("carry it across the desktop");
  await glide(bodyAt, 800);
  press();
  {
    const x0 = hand.x, y0 = hand.y;
    // a sweep to the left and down, a shake, a stop: the chain swings and settles
    await trace((t) => ({ x: x0 - 430 * easeInOut(t) + 36 * Math.sin(t * Math.PI * 2), y: y0 + 110 * Math.sin(t * Math.PI) + 50 * t }), 1900);
    const xs = hand.x, ys = hand.y;
    await trace((t) => ({ x: xs + 50 * Math.sin(t * Math.PI * 3), y: ys - 8 * Math.sin(t * Math.PI * 6) }), 600);
  }
  release();
  await wait(700);
  mark("the hand leaves");
  { const f = frameOf(); await glide({ x: f[0] - 40, y: f[1] + f[3] + 30 }, 900); }
  await wait(2600);
  await cut();
})().catch(fail);
