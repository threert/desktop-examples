// Headless check: the helmet renders with its PBR maps, picking matches the pixels, the stand and
// the close button answer, a click flashes the visor, double-click spins. Shots in $OUT or
// /tmp/helmet-shots/.
(async () => {
  await globalThis.__helmet_boot;
  const T = globalThis.__helmet_test;
  const out = "/tmp/helmet-shots/";
  const W = innerWidth, H = innerHeight;
  const check = (what, ok) => { console.log(`[test] ${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) T.failed = true; };
  await T.wait(300);
  await T.shot(out + "rest.png");
  // picking: centre is helmet, corners are desktop, the stand's front is the stand
  check("centre picks the helmet", T.hit(W / 2, H * 0.42) === "helmet");
  check("top-left corner clicks through", T.hit(4, 4) === null);
  check("bottom-left corner clicks through", T.hit(6, H - 6) === null);
  const sf = T.project({ x: 0, y: -0.92, z: 0.76 });
  check("the stand's front edge is the stand", T.hit(sf.x, sf.y - 2) === "stand");
  // turn it by hand, like a user would
  T.input("move", W / 2, H * 0.42, 0);
  T.input("down", W / 2, H * 0.42, 0);
  for (let i = 1; i <= 8; i++) { T.input("move", W / 2 + i * 12, H * 0.42 + i * 2, 0); await T.wait(16); }
  T.input("up", W / 2 + 96, H * 0.42 + 16, 0);
  await T.wait(1200);
  check("a swipe turns it", Math.abs(T.state.yaw - -0.55) > 0.5);
  await T.shot(out + "turned.png");
  for (const [tag, yaw, pitch] of [["front", 0, 0.05], ["side", -1.57, 0.05], ["back", 3.14, 0.1], ["below", -0.4, -0.45]]) {
    T.pose(yaw, pitch); await T.wait(400); await T.shot(`${out}${tag}.png`);
  }
  // hover shows the close button; a click flashes the visor
  T.pose(-0.55, 0.06);
  T.input("move", W * 0.7, H * 0.3, 0);
  await T.wait(500);
  check("close button answers when shown", T.hit(W - 26, 26) === "close");
  await T.shot(out + "hover.png");
  T.input("down", W / 2, H * 0.42, 0); T.input("up", W / 2, H * 0.42, 0);
  await T.wait(30);
  check("a click flashes the visor", T.state.glow > 0.5);
  await T.shot(out + "flash.png");
  T.input("down", W / 2, H * 0.42, 0); T.input("up", W / 2, H * 0.42, 0);
  await T.wait(50);
  check("double-click spins", T.state.spin === true);
  const f0 = T.state.frames; await T.wait(1000);
  console.log(`[test] spinning: ${T.state.frames - f0} frames in 1 s`);
  T.spin(false);
  await T.wait(5000);
  const f1 = T.state.frames; await T.wait(1500);
  check("at rest it draws no frames", T.state.frames === f1);
  T.exit(T.failed ? 1 : 0);
})().catch((e) => { console.error("[test] failed:", e?.stack ?? e); __native.sys.exit(1); });
