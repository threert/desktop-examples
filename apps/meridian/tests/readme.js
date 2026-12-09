// README renders from the synthetic library (no real photos or places):
//   open -W -n out/Meridian.app --args --headless 1440x900@2 --scene demo --test $PWD/apps/meridian/tests/readme.js --timeout 120
// PNGs go to out/meridian-readme/; tools/readme-images.sh turns them into apps/meridian/docs/*.jpg.
(async () => {
  const M = () => globalThis.__meridian;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const res = __native.desktop.info().resources;
  const out = res.replace(/\/[^/]+\.app\/Contents\/Resources\/?$/, "") + "/meridian-readme/";
  const shot = async (name, ms = 500) => { await wait(ms); __native.sys.shot(out + name + ".png"); M().wake(); await wait(300); };
  while (!M() || !M().ready) await wait(50);
  const m = M(), cam = m.cam;
  const home = m.journey.homes[0];
  const fly = async (to, ms) => { cam.flyTo(to, undefined, 1, ms / 1000); m.wake(); await wait(ms + 250); };
  await wait(2800);
  // 1. the globe with every journey
  await fly({ center: [...home], dist: 2.75, heading: 0.12 }, 600);
  await shot("hero", 5600);
  // 2. the journey in 2019, under the real sun of that day
  m.setScrub(Date.UTC(2019, 1, 17, 22));
  await fly({ center: [0.15, -0.35, -0.92].map((v) => v / Math.hypot(0.15, 0.35, 0.92)), dist: 2.2, heading: 0 }, 700);
  await shot("journey");
  m.setScrub(Infinity);
  // 3. an open place: the helix of photos standing on it
  await fly({ center: [...home], dist: 0.25 }, 600);
  m.openNear(49.27, -123.12);
  await wait(1600);
  m.fan.scroll(-30);
  await wait(1200);
  await shot("place", 1200);
  // 4. a photo
  m.openViewer(Math.round(m.fan.f), null);
  await shot("photo", 2200);
  m.back();
  await wait(500);
  m.back();
  await wait(1400);
  // 5. a trip replay (the Lofoten-like fjords of the demo's Norway trip: the last trip)
  m.startTrip(m.journey.trips.length - 1);
  await wait(6000);
  await shot("trip", 0);
  m.endTrip();
  await wait(1600);
  // 6. the trips drawer
  m.panel.layout(innerWidth, innerHeight);
  m.panel.show(true);
  await shot("trips", 700);
  __native.sys.exit(0);
})();
