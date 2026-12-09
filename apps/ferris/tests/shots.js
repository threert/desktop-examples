// Headless check of ThreeRT Ferris (RayMarch's ferris3d, CC0), with shots in /tmp/threert-ferris/:
//   1. the skinned mesh is bound to the 19-bone skeleton and has its 6 clips
//   2. the clips really move the bones (Wave raises the right claw, Happy jumps, Sleep crouches…)
//   3. picking follows the pixels: Ferris, his stand, the close button; transparent corners click through
//   4. he turns to follow the pointer, and the gaze does not pile up on a held pose
//   5. clicks: Wave, Snap, Happy in turn; a double-click scuttles, Space stops; a drag spins him,
//      and spun round to face away he turns back by himself
//   6. the stand: a press drags the window (the drop is polled); a short one is a click: the next clip
//   7. asleep, a click startles him awake; at rest he draws no frames
//   ./target/release/ferris --headless 380x360@2 --resources out/ferris --test apps/ferris/tests/shots.js
(async () => {
  await globalThis.__ferris_boot;
  const T = globalThis.__ferris_test;
  const out = "/tmp/threert-ferris/";
  const W = innerWidth, H = innerHeight;
  const check = (what, ok) => { console.log(`[test] ${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) T.failed = true; };
  const until = async (what, f, ms = 4000) => { const t = Date.now(); while (!f() && Date.now() - t < ms) await T.wait(30); check(what, !!f()); };
  const click = async (x, y) => { T.input("down", x, y, 0); await T.wait(30); T.input("up", x, y, 0); };

  await T.wait(250);
  const sk = T.skeletonInfo;
  console.log(`[test] skeleton: ${sk.boneCount} bones, clips ${sk.clips.map((c) => `${c.name} ${c.duration}s`).join(", ")}`);
  check("one skinned mesh bound", sk.skinnedMeshCount === 1);
  check("the 19-bone ferris3d skeleton", sk.boneCount === 19);
  check("6 clips: Idle Wave Scuttle Snap Happy Sleep", sk.clips.map((c) => c.name).join() === "Idle,Wave,Scuttle,Snap,Happy,Sleep");
  const L = globalThis.__ferris_layout;
  check("the layout is there before the first frame (take directors place the window by it)", L && L.width === W && L.stand.bottom > H * 0.6 && L.stand.bottom <= H);

  // ---- poses: shots from a few sides, and the clips move the bones
  for (const [tag, yaw, pitch] of [["rest", -0.28, 0.08], ["front", 0, 0.06], ["side", -1.45, 0.06], ["back", 3.14, 0.14], ["top", -0.35, 0.42]]) {
    T.pose(yaw, pitch);
    T.setClipTime("Idle", 0);
    await T.shot(`${out}${tag}.png`);
  }
  T.pose(-0.22, 0.06);
  T.setClipTime("Idle", 0);
  const idleFinger = T.boneWorldPos("Finger_R"), idleHead = T.boneWorldPos("Head");
  T.setClipTime("Wave", 0.85);
  await T.shot(out + "wave.png");
  check("Wave raises the right claw", T.boneWorldPos("Finger_R").y - idleFinger.y > 0.14);
  T.setClipTime("Snap", 0.45);
  await T.shot(out + "snap.png");
  T.setClipTime("Scuttle", 0.4);
  await T.shot(out + "scuttle.png");
  check("Scuttle shifts him sideways", Math.abs(T.boneWorldPos("Head").x - idleHead.x) > 0.08);
  T.setClipTime("Happy", 0.94);
  await T.shot(out + "happy.png");
  check("Happy jumps", T.boneWorldPos("Head").y - idleHead.y > 0.22);
  T.setClipTime("Sleep", 1.0);
  await T.shot(out + "sleep.png");
  check("Sleep crouches", idleHead.y - T.boneWorldPos("Head").y > 0.08);

  // ---- picking
  T.pose(-0.28, 0.08);
  T.setClipTime("Idle", 0);
  const body = T.where("Head");
  check("his middle picks Ferris", T.hit(body.x, body.y + 10) === "ferris");
  check("top-left corner clicks through", T.hit(4, 4) === null);
  check("bottom-left corner clicks through", T.hit(6, H - 6) === null);
  const front = T.project({ x: 0, y: -0.47, z: 1.4 });
  check("the gear's front edge picks the stand", T.hit(front.x, front.y) === "stand");

  // ---- the gaze, and no drift on a held pose
  T.lookAt(W * 0.95, H * 0.3);
  for (let i = 0; i < 6; i++) { T.setClipTime("Idle", 0); await T.wait(20); }
  const a = T.boneWorldPos("Finger_L");
  for (let i = 0; i < 6; i++) { T.setClipTime("Idle", 0); await T.wait(20); }
  const b = T.boneWorldPos("Finger_L");
  check("the gaze does not pile up on a held pose", Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) < 1e-4);
  T.lookAt(null);
  T.unfreeze();

  T.pose(0, 0.06);
  T.input("move", W * 0.92, H * 0.3, 0);
  await T.wait(700);
  check("hover shows the close button", T.state.close > 0.9 && T.hit(W - 22, 22) === "close");
  check("he turns to the pointer on the right", T.state.look.x > 0.2);
  await T.shot(out + "look-right.png");
  T.input("near", W * 0.04, H * 0.2, 0);
  await T.wait(700);
  check("…and to the left, looking up", T.state.look.x < -0.2 && T.state.look.y < 0);
  await T.shot(out + "look-left.png");
  T.input("leave", 0, 0, 0);
  await T.wait(800);
  check("the pointer gone, he looks ahead", Math.abs(T.state.look.x) < 0.05 && T.state.close < 0.1);

  // ---- clicks: the reactions in turn
  T.pose(-0.28, 0.08);
  await T.wait(200);
  const at = T.where("Head"), cx = at.x, cy = at.y + 10;
  for (const want of ["Wave", "Snap", "Happy"]) {
    await click(cx, cy);
    await T.wait(60);
    check(`a click: ${want}`, T.state.clip === want && T.state.glow > 0.3);
    await until(`…then Idle again`, () => T.state.clip === "Idle", 3500);
    await T.wait(420);
  }
  await click(cx, cy);
  await T.wait(40);
  await click(cx, cy);
  await T.wait(60);
  check("a double-click: he scuttles", T.state.lively && T.state.clip === "Scuttle");
  await T.wait(500);
  await T.shot(out + "scuttling.png");
  T.input("key", 0, 0, 0, " \u0000 ");
  await T.wait(60);
  check("Space: he stops", !T.state.lively && T.state.clip === "Idle");

  // ---- a drag on him spins the turntable
  await T.wait(500);
  const yaw0 = T.state.yaw;
  T.input("down", cx, cy, 0);
  for (let i = 1; i <= 8; i++) { T.input("move", cx + i * 12, cy + i * 2, 0); await T.wait(16); }
  T.input("up", cx + 96, cy + 16, 0);
  await T.wait(400);
  check("a drag turns him", Math.abs(T.state.yaw - yaw0) > 0.4);
  check("…and a drag is not a click", T.state.clip === "Idle");
  // spun round to face away, he scuttles back round to face front by himself
  T.pose(-0.28 + Math.PI * 2 + 2.6, 0.08);
  await until("facing away, he turns back (scuttling)", () => T.state.homing && T.state.clip === "Scuttle", 2500);
  await until("…to face front", () => !T.state.homing && T.state.clip === "Idle" && Math.abs(T.state.yaw - (-0.28 + Math.PI * 2)) < 1e-3, 3000);

  // ---- the stand: press (the window drag starts), let go quickly: a click, the next clip
  T.pose(-0.28, 0.08);
  await T.wait(300);
  const s = T.project({ x: 0, y: -0.47, z: 1.4 });
  T.hold(true);
  T.input("down", s.x, s.y, 0);
  await T.wait(80);
  check("a press on the stand holds it (the host drags the window)", T.state.standHeld);
  T.hold(false); // the host's drag swallows the button-up: the page sees the drop by polling
  await until("let go, the drop is seen", () => !T.state.standHeld, 500);
  check("a short press on the stand: the next clip (Wave)", T.state.clip === "Wave");
  T.hold(null);
  await until("…and back to Idle", () => T.state.clip === "Idle", 3500);

  // ---- asleep, a click startles him awake
  T.sleep();
  await until("asleep", () => T.state.asleep && T.state.clip === "Sleep", 1000);
  await T.wait(1200);
  await T.shot(out + "asleep.png");
  const z = T.where("Head");
  await click(z.x, z.y + 10);
  await T.wait(60);
  check("a click wakes him with a hop", !T.state.asleep && T.state.clip === "Happy");

  // ---- rest: nothing moves, no frames
  T.input("leave", 0, 0, 0);
  await until("back at rest", () => T.state.clip === "Idle", 4000);
  await T.wait(3600);
  const f1 = T.state.frames;
  await T.wait(1500);
  check("at rest he draws no frames", T.state.frames === f1);
  T.exit(T.failed ? 1 : 0);
})().catch((e) => { console.error("[test] failed:", e?.stack ?? e); __native.sys.exit(1); });
