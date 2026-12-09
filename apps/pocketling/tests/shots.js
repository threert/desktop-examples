// Ported from Pocketling by Kevin Ngo (https://x.com/kevin_t_ngo), https://github.com/kevintngo/pocketling, MIT.
//
// Headless check. Hatches the egg by knocking on the screen, feeds, throws the ball, turns the light off and on,
// rubs the screen, turns the toy round, and checks the click-through map. Shots in $OUT or
// /tmp/pocketling-shots/.
//   target/release/pocketling --headless 360x372@2 --resources out/pocketling --data-dir /tmp/pk-data --test apps/pocketling/tests/shots.js
(async () => {
  await globalThis.__pocketling_boot;
  const P = globalThis.__pocketling, D = P.device, pet = P.pet;
  const out = "/tmp/pocketling-shots/";
  const wait = P.wait;
  let failed = false;
  const check = (what, ok) => { console.log(`[test] ${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failed = true; };
  const shot = async (name) => { await wait(60); __native.sys.shot(out + name + ".png"); D.invalidate(); await wait(120); };
  const at = (x, y, z) => D.where(x, y, z);
  const dims = D.dims;
  const key = (id) => { const b = dims.BTNS.find((k) => k.id === id); return at(b.x, b.y, b.zs + 0.15); };
  const screen = (u = 0.5, v = 0.5) => at(dims.BX + (u - 0.5) * dims.LCD_ACTIVE, dims.BY + (v - 0.5) * dims.LCD_ACTIVE, dims.LCD_Z);
  const input = (...a) => D.input(...a);
  const click = async (p, hold = 90) => { input("move", p.x, p.y, 0); input("down", p.x, p.y, 0); await wait(hold); input("up", p.x, p.y, 0); };

  await wait(400);
  check("starts as an egg", !!pet.debug.brain.egg);
  await shot("01-egg");
  // picking: keys, screen, body, chain; corners click through
  check("key A picks", D.pick(key("a").x, key("a").y) === "key:a");
  check("key B picks", D.pick(key("b").x, key("b").y) === "key:b");
  const sc = screen();
  check("screen picks", D.pick(sc.x, sc.y) === "screen");
  const body = at(-2.6, 0.5, 1.0);
  check("shell picks the body", D.pick(body.x, body.y) === "body");
  check("top-left corner clicks through", D.pick(4, 4) === null);
  check("bottom-right corner (the shadow) clicks through", D.pick(D.W - 6, D.H - 6) === null);

  // knock three times: it hatches
  for (let i = 0; i < 3; i++) { await click(screen(0.5, 0.45)); await wait(700); }
  await wait(1500);
  await shot("02-hatching");
  await wait(2500);
  check("hatched", !pet.debug.brain.egg && pet.debug.care.hatched);
  await shot("03-hatched");

  // feed (once it is free: upstream's creature ignores keys during a non-interruptible act, like hatching)
  const free = async (ms = 6000) => { const b = pet.debug.brain; for (let t = 0; t < ms && b.act && !b.act.soft; t += 50) await wait(50); };
  await free();
  const food0 = pet.debug.care.food;
  await click(key("a"));
  await wait(900);
  await shot("04-berry");
  await wait(3500);
  await shot("05-fed");
  check("feeding adds food", pet.debug.care.food > food0 + 0.1);

  // the ball
  await free();
  await click(key("b"));
  await wait(1200);
  await shot("06-ball");
  await wait(3000);

  // light off, sleep; on again
  await click(key("c"));
  await wait(2500);
  check("light off", !pet.debug.care.lights);
  await shot("07-night");
  await click(key("c"));
  await wait(1800);
  check("light on", pet.debug.care.lights);
  await shot("08-wake");

  // rub the screen
  const r0 = screen(0.45, 0.5);
  input("move", r0.x, r0.y, 0); input("down", r0.x, r0.y, 0);
  for (let i = 0; i < 50; i++) { const p = screen(0.45 + 0.1 * Math.sin(i * 0.5), 0.5 + 0.03 * Math.cos(i)); input("move", p.x, p.y, 0); await wait(30); }
  await shot("09-rub");
  input("up", r0.x, r0.y, 0);
  await wait(1200);

  // turn the toy: Option-drag on the body
  input("mods", 4, 0, 0);
  input("move", body.x, body.y, 0); input("down", body.x, body.y, 0);
  for (let i = 1; i <= 20; i++) { input("move", body.x + i * 9, body.y + i * 1.5, 0); await wait(16); }
  await wait(200);
  await shot("10-turned");
  for (let i = 21; i <= 44; i++) { input("move", body.x + i * 9, body.y + i * 1.5, 0); await wait(16); }
  await wait(250);
  await shot("11-back");
  input("up", body.x + 400, body.y, 0);
  input("mods", 0, 0, 0);
  await wait(3500);
  await shot("12-home");

  // keyboard: S throws the ball
  input("key", 0, 0, 0, "s\u0000s");
  await wait(1200);
  check("S key throws the ball", pet.debug.brain.props.ball.on);
  const ms = D.renderMs.slice(-60).sort((a, b) => a - b);
  console.log(`[test] frames ${P.frames}, render median ${ms[ms.length >> 1]?.toFixed(1)} ms`);
  console.log(`[test] ${failed ? "FAILED" : "all ok"}`);
  P.sys.exit(failed ? 1 : 0);
})().catch((e) => { console.error("[test] crashed:", e?.stack ?? e); __native.sys.exit(1); });
