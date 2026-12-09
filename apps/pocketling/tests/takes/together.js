// Ported from Pocketling by Kevin Ngo (https://x.com/kevin_t_ngo), https://github.com/kevintngo/pocketling, MIT.
//
// Take T8 (launch MV), Pocketling's part, ~16 s: on the left of the three pets (Helmet in the middle,
// Ferris on the right; tools/takes/run.mjs starts all three), it eats and then plays with its ball
// by itself (its A and S keys), no hand.
(async () => {
  const f0 = D.windowFrame() ?? [0, 0, innerWidth, innerHeight];
  const vis = screen().visible;
  placeWindow(vis[0] + vis[2] / 2 - 180 - 40 - f0[2], vis[1] + vis[3] * 0.5 + 200 - f0[3]);
  await globalThis.__pocketling_boot;
  const P = globalThis.__pocketling;
  P.device.sound.enabled = false;
  await ready(null, () => P.frames > 2);
  action();
  await wait(1800);
  mark("eats");
  key("a");
  await wait(6500);
  mark("ball");
  key("s");
  await wait(7500);
  await cut();
})().catch(fail);
