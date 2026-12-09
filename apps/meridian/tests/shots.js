// Headless walkthrough on the synthetic library: the globe, places splitting with zoom, the
// journey scrubbed back in time, an open place, a photo, the trips drawer, a trip replay, and the
// first-run / denied screens. Shots go to out/meridian-shots/ next to the app.
//   open -W -n out/Meridian.app --args --headless 1440x900@2 --scene demo --test $PWD/apps/meridian/tests/shots.js --timeout 300
(async () => {
  const M = () => globalThis.__meridian;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const res = __native.desktop.info().resources;
  const out = res.replace(/\/[^/]+\.app\/Contents\/Resources\/?$/, "") + "/meridian-shots/";
  const shot = async (name, ms = 450) => { await wait(ms); __native.sys.shot(out + name + ".png"); M().wake(); await wait(250); };
  const input = (kind, a, b, d, text) => globalThis.__desktop_input(kind, a, b, d, text);
  let failed = false;
  const check = (what, ok) => { console.log(`[test] ${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failed = true; };
  while (!M() || !M().ready) await wait(50);
  const W = innerWidth, H = innerHeight;
  const m = M();
  check("demo library loaded", !!m.model && m.model.placed.length > 1000);
  check("trips found", m.journey.trips.length >= 6);
  {
    // the demo's two GPS glitches (one fix at 12.5 N 140.2 W on a day at home) make no stay
    const g = [Math.cos(12.5 * Math.PI / 180) * Math.sin(-140.2 * Math.PI / 180), Math.sin(12.5 * Math.PI / 180), Math.cos(12.5 * Math.PI / 180) * Math.cos(-140.2 * Math.PI / 180)];
    check("GPS glitches make no stay", !m.journey.visits.some((v) => v.pos[0] * g[0] + v.pos[1] * g[1] + v.pos[2] * g[2] > 0.999));
  }
  await wait(2600);
  await shot("01-globe");
  // at rest nothing draws
  await wait(5200);
  const f0 = m.frames;
  await wait(1200);
  check("no frames at rest", m.frames === f0);
  // hovering a place shows its card
  {
    const h = m.journey.homes[0];
    const v = new (m.cam.camera.position.constructor)(h[0], h[1], h[2]).project(m.cam.camera);
    input("move", (v.x + 1) / 2 * W, (1 - v.y) / 2 * H, 0);
    await shot("01b-hover", 500);
    input("move", 10, H / 2, 0);
  }
  // zoom toward home: the home cluster splits
  const cam = m.cam;
  const before = m.places.coarse;
  cam.flyTo({ center: [...m.journey.homes[0]], dist: 0.05 }, undefined, 1, 0.8); m.wake();
  await wait(1300);
  check("zooming in reaches finer levels", m.places.coarse > before + 3);
  {
    // hovering costs little even at a fine level
    const t = performance.now();
    for (let i = 0; i < 100; i++) m.places.pick(cam, W / 2 + (i % 10) * 7, H / 2 + Math.floor(i / 10) * 7);
    const ms = (performance.now() - t) / 100;
    console.log(`[test] pick ${ms.toFixed(3)} ms at level ${m.places.coarse}`);
    check("a hover pick takes under 0.5 ms", ms < 0.5);
  }
  await shot("02-home-close");
  cam.flyTo({ center: [...m.journey.homes[0]], dist: 0.6 }, undefined, 1, 0.6); m.wake();
  await wait(900);
  await shot("03-region");
  // scrub the journey back to the middle
  m.setScrub(m.model.first + (m.model.last - m.model.first) * 0.55);
  cam.flyTo({ center: [...m.journey.homes[0]], dist: 3.2 }, undefined, 1, 0.6); m.wake();
  await wait(900);
  await shot("04-journey-mid");
  m.setScrub(Infinity);
  // drag the globe with the mouse
  const c0 = [...cam.center];
  input("down", W / 2, H / 2, 0);
  for (let i = 1; i <= 10; i++) { input("move", W / 2 - i * 20, H / 2, 0); await wait(16); }
  input("up", W / 2 - 200, H / 2, 0);
  await wait(800);
  check("a drag turns the globe", Math.hypot(cam.center[0] - c0[0], cam.center[1] - c0[1], cam.center[2] - c0[2]) > 0.05);
  // open a place (Lisbon, from the demo's trips)
  cam.flyTo({ center: [...m.journey.homes[0]], dist: 0.4 }, undefined, 1, 0.3); m.wake();
  await wait(500);
  m.openNear(49.27, -123.12);
  await wait(2600);
  check("a place opens", m.mode === "place" && m.fan.items.length > 10);
  check("thumbnails load", m.thumbs.loaded > 5);
  await shot("05-place");
  m.fan.scroll(-20);
  await wait(900);
  await shot("06-place-scrolled");
  m.openViewer(Math.round(m.fan.f), null);
  await wait(300);
  await shot("07-viewer-loading", 0);
  await wait(1200);
  await shot("08-viewer");
  m.back();
  await wait(600);
  m.back();
  await wait(1500);
  check("back to the globe", m.mode === "explore");
  // the trips drawer
  m.panel.layout(W, H);
  m.panel.show(true);
  await shot("09-trips", 600);
  m.panel.show(false);
  // replay the Iceland trip (the first one)
  m.startTrip(0);
  await wait(4600);
  check("trip replay runs", m.mode === "trip" && m.replay.active);
  await shot("10-trip-stop", 0);
  m.replay.skip(1, cam);
  await wait(300);
  // fly to the next stop
  await wait(4200);
  await shot("11-trip-next", 0);
  m.endTrip();
  await wait(1500);
  m.showCard("welcome");
  await shot("12-welcome", 600);
  m.showCard("denied");
  await shot("13-denied", 600);
  console.log(`[test] ${failed ? "FAILED" : "passed"}`);
  __native.sys.exit(failed ? 1 : 0);
})();
