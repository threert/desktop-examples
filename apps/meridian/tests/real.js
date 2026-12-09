// Checks on the user's own library (needs the app's Photos access; run the bundle headless):
//   open -W -n out/Meridian.app --stdout /tmp/m.out --stderr /tmp/m.err --args --headless 1440x900@2 \
//     --test $PWD/apps/meridian/tests/real.js --timeout 600
// Logs counts and timings only: never a place, a name, a date, a coordinate or an id.
(async () => {
  const M = () => globalThis.__meridian;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const log = (s) => console.log(`[real] ${s}`);
  const T0 = Date.now();
  while (!M() || !M().ready) await wait(50);
  const m = M();
  const md = m.model, j = m.journey, h = m.hier, src = md.src;
  log(`ready ${Date.now() - T0} ms after the test started (source ${src.kind})`);
  if (src.kind !== "photos") { log("not the photo library: stop"); __native.sys.exit(1); return; }

  // --- the model
  const n = md.lib.length;
  let noGps = 0;
  for (let k = 0; k < n; k++) { const i = md.lib[k]; if (!(src.lat[i] === src.lat[i])) noGps++; }
  log(`assets ${src.count}, shown ${n}, located ${md.located}, without GPS ${noGps}: estimated ${md.estimated}, unplaced ${n - md.placed.length}`);
  {
    // how far in time each photo without GPS is from the nearest located one
    const located = [];
    for (let k = 0; k < n; k++) { const i = md.lib[k]; if (src.lat[i] === src.lat[i] && !(src.lat[i] === 0 && src.lon[i] === 0)) located.push(md.time[k]); }
    const bins = [10 * 60e3, 3600e3, 12 * 3600e3, 7 * 86400e3, Infinity], names = ["<10 min", "<1 h", "<12 h", "<7 d", ">=7 d"], cnt = [0, 0, 0, 0, 0];
    let p = 0;
    for (let k = 0; k < n; k++) {
      const i = md.lib[k];
      if (src.lat[i] === src.lat[i]) continue;
      const t = md.time[k];
      while (p + 1 < located.length && located[p + 1] <= t) p++;
      const d = Math.min(Math.abs(t - (located[p] ?? Infinity)), Math.abs((located[p + 1] ?? Infinity) - t));
      cnt[bins.findIndex((b) => d < b)]++;
    }
    log(`photos without GPS by time to the nearest located one: ${names.map((x, i) => `${x} ${cnt[i]}`).join(", ")}`);
  }
  log(`levels: ${h.levels.map((l) => l.n).join(" ")}`);
  const top = Math.max(...h.levels[0].weight);
  log(`level 0: biggest place ${top} photos`);
  log(`journey: ${j.visits.length} stays, ${j.moves.length} moves (${j.moves.filter((x) => x.km > 300).length} over 300 km), ${j.homes.length} home regions, ${j.trips.length} trips`);
  if (j.trips.length) {
    const days = j.trips.map((t) => t.days).sort((a, b) => a - b), photos = j.trips.map((t) => t.count).sort((a, b) => a - b), stops = j.trips.map((t) => t.visits.length).sort((a, b) => a - b);
    const q = (a) => `${a[0]} / ${a[a.length >> 1]} / ${a[a.length - 1]}`;
    log(`trips (min / median / max): days ${q(days)}, photos ${q(photos)}, stays ${q(stops)}`);
    const inTrips = j.trips.reduce((s, t) => s + t.count, 0);
    log(`photos in trips ${inTrips} of ${md.placed.length} placed`);
  }

  // --- hover picking at every level
  const W = innerWidth, H = innerHeight;
  const home = j.homes[0];
  const fly = async (dist, ms = 900) => { m.cam.flyTo({ center: [...home], dist }, undefined, 1, ms / 1000); m.wake(); await wait(ms + 300); };
  for (const dist of [2.6, 0.3, 0.05, 0.01]) {
    await fly(dist, 600);
    const t = performance.now();
    for (let i = 0; i < 200; i++) m.places.pick(m.cam, W / 2 + (i % 20) * 9 - 90, H / 2 + Math.floor(i / 20) * 9 - 45);
    log(`at zoom ${dist}: level ${m.places.coarse}, pick ${((performance.now() - t) / 200).toFixed(3)} ms`);
  }

  // --- frames: rAF intervals while something moves
  const frames = async (what, ms, step) => {
    const ts = [];
    let on = true;
    const f = (t) => { ts.push(t); if (on) requestAnimationFrame(f); };
    requestAnimationFrame(f);
    const t0 = performance.now();
    while (performance.now() - t0 < ms) { step?.(); m.wake(); await wait(16); }
    on = false;
    const d = []; for (let i = 1; i < ts.length; i++) d.push(ts[i] - ts[i - 1]);
    d.sort((a, b) => a - b);
    log(`${what}: ${d.length} frames, interval p50 ${d[d.length >> 1]?.toFixed(1)} p95 ${d[Math.floor(d.length * 0.95)]?.toFixed(1)} max ${d[d.length - 1]?.toFixed(1)} ms`);
  };
  await fly(2.6, 800);
  await frames("globe turning", 2500, () => m.cam.rotateHeading(0.004));

  // --- the biggest place near home, opened
  await fly(0.3, 900);
  const L = m.places.blend > 0.5 ? m.places.coarse + 1 : m.places.coarse;
  const lv = h.levels[L];
  let best = -1;
  for (let i = 0; i < lv.n; i++) {
    const d = lv.pos[i * 3] * home[0] + lv.pos[i * 3 + 1] * home[1] + lv.pos[i * 3 + 2] * home[2];
    if (d > 0.9995 && (best < 0 || lv.weight[i] > lv.weight[best])) best = i;
  }
  if (best < 0) { log("FAIL no place at home"); __native.sys.exit(1); return; }
  const l0 = m.thumbs.loaded;
  let t = performance.now();
  m.openPlace(L, best);
  log(`open a place of ${lv.weight[best]} photos: ${(performance.now() - t).toFixed(1)} ms in the call`);
  const tOpen = performance.now();
  await wait(50);
  while (m.thumbs.pending && performance.now() - tOpen < 15000) await wait(10);
  log(`its first ${m.thumbs.loaded - l0} thumbnails in ${(performance.now() - tOpen).toFixed(0)} ms`);
  await wait(1500);
  await frames("helix winding", 2000, () => m.fan.scroll(-0.3));
  const l1 = m.thumbs.loaded;
  await wait(1500);
  log(`thumbnails while winding: ${m.thumbs.loaded - l0} loaded (${m.thumbs.loaded - l1} after it stopped)`);

  // --- photos: the local preview, then the original (from iCloud when it is not on the Mac)
  {
    const items = m.fan.items;
    const picks = [items.length - 1, Math.floor(items.length * 0.5), 0, Math.floor(items.length * 0.1), Math.floor(items.length * 0.3)];
    for (const pi of picks) {
      const k = items[pi], i = md.lib[k];
      let t1 = performance.now();
      try {
        const pv = await src.preview(i, 1600);
        const tp = performance.now() - t1;
        pv.close?.();
        let prog = 0, last = 0;
        t1 = performance.now();
        const full = await Promise.race([src.image(i, 2400, (f) => { prog++; last = f; }), wait(60000).then(() => null)]);
        const tf = performance.now() - t1;
        log(`photo: preview ${tp.toFixed(0)} ms, original ${full ? tf.toFixed(0) + " ms" : "timed out (60 s)"}${prog ? `, iCloud download (${prog} progress calls, last ${(last * 100).toFixed(0)} %)` : ", on this Mac"}`);
        full?.close?.();
      } catch (e) { log(`photo: failed (${String(e).slice(0, 60)})`); }
    }
  }
  // the viewer itself on the photo in focus
  t = performance.now();
  m.openViewer(Math.round(m.fan.f), null);
  log(`viewer open: ${(performance.now() - t).toFixed(1)} ms in the call`);
  await wait(2500);
  m.back(); await wait(500); m.back(); await wait(1500);
  log(`back to the globe: ${m.mode === "explore" ? "ok" : "FAIL " + m.mode}`);

  // --- the journey played
  await fly(2.6, 800);
  m.setScrub(md.first + (md.last - md.first) * 0.5);
  m.play(true);
  await frames("journey playing", 6000);
  m.play(false); m.setScrub(Infinity);

  // --- the biggest trip replayed
  if (j.trips.length) {
    let bi = 0; j.trips.forEach((tp, i) => { if (tp.count > j.trips[bi].count) bi = i; });
    t = performance.now();
    const stops = m.stopsOf(bi);
    log(`biggest trip: ${j.trips[bi].count} photos, ${stops.length} stops (stops in ${(performance.now() - t).toFixed(1)} ms)`);
    m.startTrip(bi);
    await frames("trip replay", 9000);
    log(`trip replay: ${m.mode === "trip" ? "running" : "ended"}, at stop ${m.replay.i + 1}`);
    m.endTrip();
    await wait(1800);
  }
  // at rest: nothing drawn
  await wait(2500);
  const f0 = m.frames; await wait(1500);
  log(`at rest: ${m.frames - f0} frames in 1.5 s`);
  log(`done in ${((Date.now() - T0) / 1000).toFixed(0)} s`);
  __native.sys.exit(0);
})().catch((e) => { console.error(`[real] ${e?.stack ?? e}`); __native.sys.exit(1); });
