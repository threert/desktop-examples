// A tour of Ferris's clips for the README video, on a virtual 30 fps clock: every frame is drawn
// and saved, so it is smooth whatever a frame costs. Run by apps/ferris/tools/record.mjs.
(async () => {
  await globalThis.__ferris_boot;
  const T = globalThis.__ferris_test;
  const C = T.crab;
  const dir = globalThis.__rec_dir || "/tmp/threert-ferris/rec/";
  let n = 0;
  const step = async (s, each) => {
    for (let i = 0, k = Math.round(s * 30); i < k; i++) {
      each?.(i / 30);
      await T.advance(1 / 30);
      __native.sys.shot(`${dir}${String(n++).padStart(4, "0")}.png`);
      await T.wait(20);
    }
  };
  const Vec3 = C.root.position.constructor; // three's Vector3 (the page bundles three, the test doesn't)
  await T.pose("rest", 0);
  await step(0.6);
  C.play("wave"); await step(2.0);
  C.setLoop("idle"); await step(0.6);
  // he follows a pointer going round
  await step(2.2, (t) => C.lookAt(new Vec3(Math.cos(t * 3) * 2.5, 1 + Math.sin(t * 3) * 1.2, 2)));
  C.lookAt(null); C.blink(); await step(0.6);
  C.play("snap"); await step(1.3);
  C.xGoal = 0.6; C.setLoop("walk", 0.2); await step(0.9);
  C.xGoal = -0.5; await step(1.4);
  C.xGoal = 0; await step(0.7);
  C.setLoop("idle"); await step(0.3);
  C.play("hop"); await step(1.1);
  C.setLoop("dance"); await step(3.2);
  C.setLoop("idle"); C.play("surprise"); await step(1.0);
  C.setLoop("dangle", 0.15); await step(1.6);
  C.setLoop("idle", 0.1); C.play("land", 0.08); await step(0.9);
  C.yawGoal = -0.9; await step(1.4);
  C.yawGoal = 0; await step(1.2);
  C.setLoop("sleep", 0.6); await step(3.2);
  C.setLoop("idle", 0.4); C.play("surprise"); await step(1.0);
  C.setLoop("rest", 0.6); await step(0.8);
  console.log(`[rec] ${n} frames`);
  T.exit(0);
})().catch((e) => { console.error("[rec] failed:", e?.stack ?? e); __native.sys.exit(1); });
