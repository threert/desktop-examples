// The tour on the user's own library (a private take: record through the bundle, which holds the
// Photos permission, and keep the video out of the repository):
//   node tools/record.mjs meridian library --bundle --out out/recordings-private/meridian
// Everything is chosen by the app's own data (the first home region, the place there, the latest
// trip with a long flight for the journey, the biggest trip for the replay). Logs counts only.
(async () => {
  const m = await ready();
  if (m.model.src.kind !== "photos") { console.error("[rec] not the photo library"); __native.sys.exit(1); return; }
  const W = innerWidth, H = innerHeight;
  const j = m.journey, md = m.model;
  const home = j.homes[0];
  const log = (s) => console.log(`[rec] ${at()} s ${s}`);
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  /** the place shown nearest a point, at the zoom level in view */
  const placeAt = (p) => {
    const L = m.places.blend > 0.5 ? m.places.coarse + 1 : m.places.coarse;
    const lv = m.hier.levels[L];
    let best = 0, bd = -2;
    for (let i = 0; i < lv.n; i++) { const d = dot(lv.pos.subarray(i * 3, i * 3 + 3), p); if (d > bd) { bd = d; best = i; } }
    return { L, i: best, pos: lv.pos.subarray(best * 3, best * 3 + 3) };
  };
  const placeNear = (p) => screenOf(m, placeAt(p).pos);

  // the trips: the latest one with a long flight out (for the journey), the biggest (replayed)
  const trips = j.trips.map((t, i) => ({ t, i }));
  const far = trips.filter(({ t }) => t.reach > 1500 && t.start < md.last - 30 * 86400e3);
  const flight = (far.length ? far : trips).reduce((a, b) => (b.t.start > a.t.start ? b : a));
  const others = trips.filter((x) => x.i !== flight.i);
  const big = (others.length ? others : trips).reduce((a, b) => (b.t.count > a.t.count ? b : a));
  log(`${md.placed.length} placed photos, ${j.trips.length} trips; the replayed one has ${big.t.count} photos`);

  // thumbnails the takes show, asked for now (they arrive in real time while the clock is virtual)
  for (const s of m.stopsOf(big.i).slice(0, 2)) for (const k of s.shown) m.thumbs.uv(k, 2);

  // 1. the intro flight to home
  startRecording();
  log("arrive");
  await hold(2200);

  // 2. hover home: its card
  pointer.x = W * 0.74; pointer.y = H * 0.64; pointer.in = true;
  await glide(() => placeNear(home), 800);
  await hold(800);

  // 3. down to the region
  log("zoom in");
  m.cam.flyTo({ center: [...home], dist: 0.16 }, undefined, 1, 1.8);
  await glide({ x: W * 0.5, y: H * 0.56 }, 600);
  {
    // the place's newest photos, asked for while the camera comes down
    const p = placeAt(home);
    const items = m.itemsOf(p.L, p.i);
    for (let k = Math.max(0, items.length - 40); k < items.length; k++) m.thumbs.uv(items[k], 1);
  }
  await hold(800);

  // 4. open the place at home: the helix; wind it, open a photo
  log("open place");
  await glide(() => placeNear(home), 400);
  await click();
  await hold(1800);
  log(`place: ${m.mode}, ${m.fan.items.length} photos`);
  await scroll(-240, 800);
  await hold(300);
  const focus = () => {
    const k = m.fan.items[Math.round(m.fan.f)];
    const c = m.fan.list.find((x) => x.item === k);
    return c ? screenOf(m, c.c) : { x: W / 2, y: H / 2 };
  };
  await glide(focus, 400);
  await click();
  log("photo");
  await hold(1500);
  key("Escape");
  await hold(350);
  key("Escape");
  await glide({ x: W * 0.5, y: H * 0.4 }, 400);
  await hold(400);

  // 5. the journey: the playhead to an afternoon at home a few days before the trip, then play
  log("journey");
  const tl = m.timeline;
  const xOf = (t) => tl.x0 + tl.map.x(t) * (tl.x1 - tl.x0);
  const lonH = Math.atan2(home[0], home[2]) * 180 / Math.PI;
  const day = Math.floor(flight.t.start / 86400e3) - 3;
  const at14 = (d) => d * 86400e3 + ((((14 - lonH / 15) % 24) + 24) % 24) * 3600e3;
  const by = tl.y + 14;
  await glide({ x: xOf(at14(day + 5)), y: by }, 600);
  input("down", pointer.x, by, 0);
  await hold(80);
  await glide({ x: xOf(at14(day)), y: by }, 350);
  input("up", pointer.x, by, 0);
  await hold(200);
  await glide({ x: W * 0.5, y: H * 0.3 }, 300);
  key(" ", " ");
  await hold(4400);
  key(" ", " ");
  key("Escape");
  await hold(300);

  // 6. the Trips list (scrolled to the trip if it is further down), then the trip replayed
  log("trips");
  key("t");
  await hold(400);
  const p = m.panel;
  const row = p.rows.findIndex((r) => r.index === big.i);
  const rowY = () => p.y + 52 + row * 62 + 28 - p.scroll;
  await glide({ x: p.x + p.W * 0.45, y: p.y + p.H * 0.5 }, 400);
  const want = Math.max(0, 52 + row * 62 + 28 - p.H * 0.5);
  if (want > 0) await scroll(-want, 500);
  await glide(() => ({ x: p.x + p.W * 0.45, y: rowY() }), 300);
  await click();
  log(`trip: ${m.mode}, ${m.replay.stops.length} stops`);
  await glide({ x: W * 0.92, y: H * 0.22 }, 500);
  while (m.replay.phase === "intro") await hold(FRAME);
  await hold(2600);
  m.replay.t = 1e3;
  log("next stop");
  while (m.replay.phase !== "fly" && m.replay.phase !== "end") await hold(FRAME);
  while (m.replay.phase === "fly") await hold(FRAME);
  await hold(1300);
  log(`stop ${m.replay.i + 1}`);
  finish();
})().catch((e) => { console.error(`[rec] ${e?.stack ?? e}`); __native.sys.exit(1); });
