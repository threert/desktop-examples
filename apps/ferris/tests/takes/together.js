// Take T8 (launch MV), Ferris's part, ~16 s: on the right of the three pets, he waves hello (by
// himself), snaps a claw, looks around, dances a little and wanders, no hand.
(async () => {
  const f0 = D.windowFrame() ?? [0, 0, innerWidth, innerHeight];
  const vis = screen().visible;
  placeWindow(vis[0] + vis[2] / 2 + 180 + 40, vis[1] + vis[3] * 0.5 + 200 - f0[3]);
  await ready("__ferris_boot", () => (globalThis.__ferris_test?.state.frames ?? 0) > 2);
  const T = __ferris_test, C = T.crab, V = C.root.position.constructor;
  action();
  await wait(3600);
  mark("snap");
  T.play("snap");
  await wait(1600);
  mark("looks around");
  C.lookAt(new V(-3, 1.2, 2)); T.loop("idle");
  await wait(1300);
  C.lookAt(new V(2.5, 0.6, 2)); T.loop("idle");
  await wait(1200);
  C.lookAt(null);
  mark("dance");
  T.dance(true);
  await wait(3400);
  T.dance(false);
  mark("wanders");
  T.walkTo(-0.35);
  await wait(2400);
  T.walkTo(0.1);
  await wait(2000);
  await cut();
})().catch(fail);
