// Ported from Pocketling by Kevin Ngo (https://x.com/kevin_t_ngo), https://github.com/kevintngo/pocketling, MIT.
//
// Take P1 (launch MV v2), Pocketling's part: small in the bottom-right corner, left of Ferris (whose
// part takes turns with this one on the take's shared clock), ~25 s: feed, ball, rub (a heart).
(async () => {
  const p = cornerOf(globalThis.__take_right ?? 205, globalThis.__take_bottom ?? -6);
  placeWindow(p.x, p.y);
  await globalThis.__pocketling_boot;
  const P = globalThis.__pocketling, Dev = P.device;
  Dev.sound.enabled = false;
  await ready(null, () => P.frames > 2);
  const on = (x, y, z) => toScreen(Dev.where(x, y, z));
  const keyAt = (id) => { const b = Dev.dims.BTNS.find((k) => k.id === id); return on(b.x, b.y, b.zs + 0.15); };
  const screenAt = (u = 0.5, v = 0.5) => on(Dev.dims.BX + (u - 0.5) * Dev.dims.LCD_ACTIVE, Dev.dims.BY + (v - 0.5) * Dev.dims.LCD_ACTIVE, Dev.dims.LCD_Z);
  const free = async (maxMs = 4000) => { const b = P.pet.debug.brain; for (let t = 0; t < maxMs && b.act && !b.act.soft; t += FRAME) await wait(FRAME); };
  const tap = async () => { press(); await wait(140); release(); };
  const away = async () => { const f = frameOf(); await glide({ x: f[0] - 30, y: f[1] + f[3] * 0.92 }, 600); };
  await actionAt();
  const f = frameOf();
  moveTo(f[0] - 30, f[1] + f[3] * 0.9);
  await showHand(true, 0);
  await beat(0.4);
  await glide(() => keyAt("a"), 700);
  await free();
  await beat(1.2, "pocketling: feed");
  await tap();
  await away();
  await beat(8.4);
  await free();
  await glide(() => keyAt("b"), 600);
  await beat(9.2, "pocketling: ball");
  await tap();
  await away();
  await beat(16.0);
  await free();
  await glide(() => screenAt(0.47, 0.5), 600);
  await beat(16.8, "pocketling: rub (heart)");
  press();
  {
    const c = screenAt(0.47, 0.5);
    await trace((t) => { const a = t * 100 * 0.32; return { x: c.x + 13 * Math.sin(a), y: c.y + 3 * Math.cos(a * 1.3) }; }, 1700);
  }
  release();
  await away();
  await beat(25, "pocketling: end");
  await cut();
})().catch(fail);
