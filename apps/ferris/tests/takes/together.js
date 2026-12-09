// Take T8 (launch MV), Ferris's part, ~16 s: on the right of the three pets (Pocketling on the
// left, Helmet in the middle; tools/takes/run.mjs starts all three), he waves hello by himself,
// snaps his claws, looks around, scuttles a little and hops for joy, no hand.
(async () => {
  // his gear's underside on the line the three pets stand on, 40 pt right of the helmet's window
  const L = globalThis.__ferris_layout;
  const vis = screen().visible;
  placeWindow(vis[0] + vis[2] / 2 + 180 + 40 - L.stand.left, vis[1] + vis[3] * 0.5 + 200 - L.stand.bottom);
  await ready("__ferris_boot", () => (globalThis.__ferris_test?.state.frames ?? 0) > 2);
  const T = __ferris_test, W = L.width, H = L.height;
  T.wake(30000);
  action();
  await wait(700);
  mark("hello");
  T.play("Wave");
  await wait(2700);
  mark("snap");
  T.play("Snap");
  await wait(1900);
  mark("looks around");
  T.lookAt(-W * 0.9, H * 0.1); // at the helmet
  await wait(1400);
  T.lookAt(W * 1.6, -H * 0.2);
  await wait(1300);
  T.lookAt(null);
  await wait(300);
  mark("scuttles");
  T.lively(true);
  await wait(3200);
  T.lively(false);
  await wait(400);
  mark("hops");
  T.play("Happy");
  await wait(2600);
  await cut();
})().catch(fail);
