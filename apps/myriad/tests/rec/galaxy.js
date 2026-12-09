// Galaxy: the launch (the mark, then every photo unfolding from a point at the core into the
// spiral), a turn of the whole galaxy, a pinch into a dense arm while the thumbnails sharpen, a
// drift across it, a photo opened (a Live Photo plays) and folded back into its star, the Colour
// lens and back to the galaxy.
// Works on the sample library (--scene demo) and on a real one (record.mjs --bundle: private takes
// only). The beats run once off the record to choose the arm and the photo by score (never by id)
// and to fetch that photo's original (and Live movie) from iCloud ahead, then once on the record:
// input on the virtual clock is deterministic, so the take follows the rehearsal.
(async () => {
  const M = await ready();
  const { W, H } = M.size;
  const g = M.galaxy, m = g.model, real = g.provider.kind !== "demo";
  const fake = real ? null : g.provider.fake;
  const aspect = (i) => g.saved.aspect[i] || 1;
  /** how good a photo is to show (−Infinity: never): videos, screenshots and documents are out;
   *  the real library prefers Vision's aesthetics and favourites, the sample one its prettiest
   *  genres (sunsets, beaches, mountains, cities at night); Live and landscape photos win ties */
  const quality = (i) => {
    const f = m.flags[i];
    if (f & (1 | 16) || m.util[i] > 0.5) return -Infinity;
    let q = 0;
    if (real) { const a = m.aes[i]; q += a === a ? a * 2 : 0; if (f & 64) q += 1; }
    else q += fake.genre[g.asset[i]] <= 3 ? 2 : -2;
    if (aspect(i) > 1.2) q += 0.7;
    if (f & 2) q += 0.8;
    return q;
  };
  /** where on screen many stars are close together: counts on a 24 px grid, 3×3 around */
  const density = () => {
    const s = M.streamer.seen, cw = 24, gw = Math.ceil(W / cw) + 2, gh = Math.ceil(H / cw) + 2;
    const grid = new Uint16Array(gw * gh);
    for (let j = 0; j < s.n; j++) { const x = Math.floor(s.x[j] / cw) + 1, y = Math.floor(s.y[j] / cw) + 1; if (x > 0 && y > 0 && x < gw - 1 && y < gh - 1) grid[y * gw + x]++; }
    return (x, y) => { const cx = Math.floor(x / cw) + 1, cy = Math.floor(y / cw) + 1; let n = 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) n += grid[(cy + dy) * gw + cx + dx] ?? 0; return n; };
  };
  const central = (x, y) => Math.abs(x - W / 2) < W * 0.22 && Math.abs(y - H / 2) < H * 0.2;
  /** the dive: a good photo in a crowded part of the middle of the view */
  const diveTarget = () => {
    const s = M.streamer.seen, d = density();
    let max = 1;
    for (let j = 0; j < s.n; j++) if (central(s.x[j], s.y[j])) max = Math.max(max, d(s.x[j], s.y[j]));
    let b = -1, bs = -Infinity;
    for (let j = 0; j < s.n; j++) {
      if (!central(s.x[j], s.y[j])) continue;
      const q = quality(s.idx[j]);
      if (q === -Infinity) continue;
      const score = (2 * d(s.x[j], s.y[j])) / max + 0.4 * q - Math.hypot(s.x[j] - W / 2, s.y[j] - H / 2) / (W * 0.5);
      if (score > bs) { bs = score; b = s.idx[j]; }
    }
    return b;
  };
  /** the photo to open: big on screen, well inside the view, in front, the best by quality */
  const openTarget = () => {
    const s = M.streamer.seen;
    let b = -1, bs = -Infinity;
    for (let j = 0; j < s.n; j++) {
      const i = s.idx[j];
      if (s.px[j] < 40 || s.x[j] < W * 0.18 || s.x[j] > W * 0.82 || s.y[j] < H * 0.18 || s.y[j] > H * 0.78) continue;
      const q = quality(i);
      if (q === -Infinity || M.streamer.pick(s.x[j], s.y[j], 0) !== i) continue;
      const score = q + Math.min(1, s.px[j] / 140) - Math.hypot(s.x[j] - W / 2, s.y[j] - H / 2) / (W * 0.6);
      if (score > bs) { bs = score; b = i; }
    }
    return b;
  };
  const inView = (i) => {
    const r = i >= 0 ? M.rect(i) : null;
    return r && r.s >= 30 && r.x > W * 0.12 && r.x < W * 0.88 && r.y > H * 0.12 && r.y < H * 0.85 && M.streamer.pick(r.x, r.y, 0) === i ? r : null;
  };

  /** the beats; `plan` holds what the rehearsal chose (the take reuses it) */
  async function beats(take, plan) {
    // the launch again, with the galaxy as it is now; the panels fade out first, off the record
    M.relaunch();
    await wait(1500);
    M.relaunch();
    if (take) startRecording();
    at("splash");
    await wait(1400);
    at("unfold");
    M.unfold();
    await wait(3400);

    // turn the whole galaxy: a slow drag, let go while it still moves
    at("turn");
    M.pointer(true);
    enter(W * 0.3, H * 0.6);
    await glide(W * 0.34, H * 0.58, 400);
    await drag(W * 0.24, -H * 0.06, 1400);
    await wait(1100);

    // dive into a dense arm: a pinch at a good photo near the middle
    const d = plan.dive ?? diveTarget();
    if (d < 0) throw new Error("no photo to dive toward");
    plan.dive = d;
    let r = M.rect(d);
    at(`dive (${r.s.toFixed(1)} px)`);
    await glide(r.x, r.y, 700);
    r = M.rect(d);
    await pinch(Math.min(0.5, r.s / 80), 2200);
    await wait(800);

    // drift across the arm with two fingers (thumbnails stream in as they come close)
    at("drift");
    await pan(-W * 0.12, H * 0.035, 1100);
    await wait(500);
    // the photo to open: the rehearsal's, if it is where the rehearsal saw it
    let o = plan.open ?? -1;
    r = inView(o);
    if (!r) {
      if (take && o >= 0) at("the rehearsal's photo is not in view: choosing again");
      o = openTarget();
      if (o < 0) o = M.biggest();
      r = M.rect(o);
    }
    plan.open = o;
    if (!take) return;

    // open it: hover (its date), click; the original arrives (from iCloud with a ring), a Live
    // Photo plays once
    at(`open (${r.s.toFixed(1)} px, ${m.flags[o] & 2 ? "live" : "still"})`);
    await glide(r.x, r.y, 800);
    await wait(450);
    await click();
    await wait(200);
    if (M.viewer.star < 0) throw new Error("the click opened nothing");
    emit({ kind: "leave" });
    const t0 = performance.now();
    while (M.viewer.loading !== "done" && M.viewer.loading !== "failed" && performance.now() - t0 < 4000) await wait(FRAME);
    at(`original ${M.viewer.loading}`);
    await wait(m.flags[o] & 2 ? 2900 : 2400);

    // back into its star, exactly where we were
    at("close");
    key("Escape");
    await wait(1100);

    // the Colour lens: hue around, saturation outward, lightness up; a turn to see it is a solid
    at("colour");
    key("4");
    await wait(2700);
    enter(W * 0.66, H * 0.62);
    await glide(W * 0.62, H * 0.6, 300);
    await drag(-W * 0.2, 0, 1500);
    await wait(500);
    emit({ kind: "leave" });
    await wait(600);

    // and home: the galaxy again, the whole of it
    at("galaxy");
    key("1");
    await wait(4700);
  }

  const plan = {};
  await beats(false, plan);
  // the chosen photo's original and Live movie, fetched now (from iCloud when that is where they
  // live) so the take shows them as quickly as on a Mac that has them
  const t0 = Date.now(), a = g.asset[plan.open];
  try {
    (await g.provider.image(a, { maxSize: Math.min(4096, Math.ceil(Math.max(W, H) * M.dpr * 1.05)), network: true }))?.close?.();
    if (m.flags[plan.open] & 2) { const f = await g.provider.live(a, { maxSize: 1280, fps: 20, maxFrames: 60 }); for (const x of f?.frames ?? []) x.close?.(); }
  } catch (e) { console.log(`[rec] fetching ahead failed: ${e}`); }
  console.log(`[rec] rehearsed; the photo fetched ahead in ${Date.now() - t0} ms`);
  M.pointer(false);
  emit({ kind: "leave" });
  await beats(true, plan);
  finish();
})().catch((e) => { console.error(`[rec] ${e}\n${e?.stack ?? ""}`); __native.sys.exit(1); });
