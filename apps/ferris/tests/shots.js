// Headless check: Ferris renders and animates, picking follows the skinned pose (body, claws,
// transparent pixels), the close button answers, clicks play one-shots, a double-click dances,
// a drag picks him up and he lands, he walks, sleeps and wakes, and at rest he draws no frames.
// Shots in /tmp/threert-ferris/.
(async () => {
  await globalThis.__ferris_boot;
  const T = globalThis.__ferris_test;
  const out = "/tmp/threert-ferris/";
  const W = innerWidth, H = innerHeight;
  const check = (what, ok) => { console.log(`[test] ${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) T.failed = true; };
  const until = async (what, f, ms = 4000) => { const t = Date.now(); while (!f() && Date.now() - t < ms) await T.wait(30); check(what, !!f()); };
  await until("the hello wave plays", () => T.state.shot === "wave", 2000);
  await until("then he settles to rest", () => T.state.loop === "rest" && T.state.shot === null, 8000);
  await T.shot(out + "live-rest.png");

  // picking follows the pose
  const body = T.where("body");
  check("his middle picks Ferris", T.hit(body.x, body.y) === "ferris");
  check("top-left corner clicks through", T.hit(4, 4) === null);
  check("bottom-right corner clicks through", T.hit(W - 6, H - 6) === null);
  const between = T.project({ x: 0, y: 0.08, z: 0 });
  check("between his legs, at the desk, clicks through", T.hit(between.x, between.y + 6) === null);
  for (const c of ["claw.L", "claw.R"]) {
    const a = T.crab.where(c), b = T.crab.where(c.replace("claw", "pincer"));
    const p = T.project({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 });
    check(`${c} picks the claw`, T.hit(p.x, p.y) === c);
  }

  // hover: gaze + close button
  T.input("move", W * 0.85, H * 0.2, 0);
  await T.wait(500);
  check("hover shows the close button", T.state.close > 0.9 && T.hit(W - 26, 26) === "close");
  check("hover wakes him (idle loop)", T.state.loop === "idle");
  await T.shot(out + "live-hover.png");

  // clicks
  T.input("down", body.x, body.y, 0); T.input("up", body.x, body.y, 0);
  await T.wait(60);
  check("a click plays a one-shot", T.state.shot !== null);
  await T.wait(500);
  T.input("down", body.x, body.y, 0); T.input("up", body.x, body.y, 0);
  await T.wait(40);
  T.input("down", body.x, body.y, 0); T.input("up", body.x, body.y, 0);
  await T.wait(60);
  check("double-click dances", T.state.dancing === true);
  await until("the dance loop plays", () => T.state.loop === "dance", 1500);
  const f0 = T.state.frames; await T.wait(1000);
  console.log(`[test] dancing: ${T.state.frames - f0} frames in 1 s, render ${JSON.stringify(T.renderStats(50))}`);
  await T.shot(out + "live-dance.png");
  T.input("down", body.x, body.y, 0); T.input("up", body.x, body.y, 0);
  await T.wait(60);
  check("a click stops the dance", T.state.dancing === false);

  // drag: the button held (the host's drag loop would move the window), then let go
  await T.wait(800);
  const b2 = T.where("body");
  T.hold(true);
  T.input("down", b2.x, b2.y, 0);
  await until("held, he is picked up", () => T.state.carried === true && T.state.loop === "dangle", 1000);
  await T.wait(300);
  await T.shot(out + "live-dangle.png");
  T.hold(false);
  await until("let go, he lands", () => T.state.carried === false && T.state.shot === "land", 1000);
  T.hold(null);

  // walk
  await T.wait(800);
  T.walkTo(0.6);
  await until("he scuttles sideways", () => T.state.loop === "walk", 1000);
  await T.wait(250);
  await T.shot(out + "live-walk.png");
  await until("and gets there", () => Math.abs(T.state.x - 0.6) < 1e-6, 3000);
  const moved = T.where("body");
  check("picking follows him", T.hit(moved.x, moved.y) === "ferris");

  // sleep, and the pointer wakes him
  T.input("leave", 0, 0, 0);
  T.sleep();
  await until("he falls asleep", () => T.state.loop === "sleep", 1500);
  await T.wait(800);
  await T.shot(out + "live-sleep.png");
  const s = T.where("body");
  T.input("down", s.x, s.y, 0); T.input("up", s.x, s.y, 0);
  await T.wait(60);
  check("a click wakes him, startled", !T.state.asleep && T.state.shot === "surprise");

  // rest: nothing moves, no frames
  T.input("leave", 0, 0, 0);
  await until("back at rest", () => T.state.loop === "rest" && T.state.shot === null, 9000);
  await T.wait(1200);
  const f1 = T.state.frames; await T.wait(1500);
  check("at rest he draws no frames", T.state.frames === f1);
  T.exit(T.failed ? 1 : 0);
})().catch((e) => { console.error("[test] failed:", e?.stack ?? e); __native.sys.exit(1); });
