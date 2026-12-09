// Meridian in ~30 s, on the synthetic library: arriving over home, a place's photos rising into a
// helix and one photo opened, the playhead dragged back and the journey played (a flight over
// Greenland), then a trip from the Trips list flown stop to stop with its photos rising at each.
(async () => {
  const m = await ready();
  const W = innerWidth, H = innerHeight;
  const home = m.journey.homes[0];
  const log = (s) => console.log(`[rec] ${at()} s ${s}`);
  /** the place shown nearest a point, at the zoom level in view: its screen position */
  const placeNear = (p) => {
    const L = m.places.blend > 0.5 ? m.places.coarse + 1 : m.places.coarse;
    const lv = m.hier.levels[L];
    let best = -1, bd = -2;
    for (let i = 0; i < lv.n; i++) {
      const d = lv.pos[i * 3] * p[0] + lv.pos[i * 3 + 1] * p[1] + lv.pos[i * 3 + 2] * p[2];
      if (d > bd) { bd = d; best = i; }
    }
    return screenOf(m, lv.pos.subarray(best * 3, best * 3 + 3));
  };

  // 1. the intro flight to home has just begun: record it
  startRecording();
  log("arrive");
  await hold(2400);

  // 2. hover home: its card (photos, years)
  pointer.x = W * 0.74; pointer.y = H * 0.64; pointer.in = true;
  await glide(() => placeNear(home), 800);
  await hold(800);

  // 3. down to the region: the place splits into the city and the weekends around it
  log("zoom in");
  m.cam.flyTo({ center: [...home], dist: 0.16 }, undefined, 1, 1.8);
  await glide({ x: W * 0.5, y: H * 0.56 }, 600);
  await hold(1000);

  // 4. open the biggest place: its photos rise into a helix; wind it, open a photo
  log("open place");
  await glide(() => placeNear(home), 400);
  await click();
  await hold(2000);
  log(`place: ${m.mode}, ${m.fan.items.length} photos`);
  await scroll(-240, 900);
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

  // 5. the journey: take the playhead to an afternoon the summer before the Norway trip (a short
  // drag back from a few days later), then play: the flight over Greenland, the hops on the coast
  log("journey");
  const tl = m.timeline;
  const xOf = (t) => tl.x0 + tl.map.x(t) * (tl.x1 - tl.x0);
  const by = tl.y + 14;
  await glide({ x: xOf(Date.UTC(2025, 7, 27, 20)), y: by }, 600);
  input("down", pointer.x, by, 0);
  await hold(80);
  await glide({ x: xOf(Date.UTC(2025, 7, 22, 20)), y: by }, 350);
  input("up", pointer.x, by, 0);
  await hold(200);
  await glide({ x: W * 0.5, y: H * 0.3 }, 300);
  key(" ", " ");
  await hold(4800);
  key(" ", " ");
  key("Escape");
  await hold(300);

  // 6. the Trips list, then one trip replayed
  log("trips");
  key("t");
  await hold(400);
  const p = m.panel;
  const row = p.rows.findIndex((r) => new Date(r.start).getUTCFullYear() === 2018 && new Date(r.start).getUTCMonth() === 3);
  const rowY = () => p.y + 52 + row * 62 + 28 - p.scroll;
  await glide(() => ({ x: p.x + p.W * 0.45, y: rowY() }), 500);
  await click();
  log(`trip: ${m.mode}, ${m.replay.stops.length} stops`);
  await glide({ x: W * 0.92, y: H * 0.22 }, 500);
  // the flight there, the stop's photos rising (a Live Photo plays), then on to the next stop
  while (m.replay.phase === "intro") await hold(FRAME);
  await hold(3200);
  m.replay.t = 1e3;
  log("next stop");
  while (m.replay.phase !== "fly") await hold(FRAME);
  while (m.replay.phase === "fly") await hold(FRAME);
  await hold(1500);
  log(`stop ${m.replay.i + 1}`);
  finish();
})().catch((e) => { console.error(`[rec] ${e?.stack ?? e}`); __native.sys.exit(1); });
