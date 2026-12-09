// The museum: the title on warm dark, then the atrium fades in and you walk across it under the
// skylight (sun through the beams on floor and walls, the shafts in the air, the bronze), up to
// the large picture on the north wall (its caption comes up), on through a doorway into a
// gallery (its title as you enter), up to a Live Photo that plays, and back to the title. The
// pictures are the curation's choice, so the same script records a real library (a private take:
// node tools/record.mjs atrium --bundle --out out/recordings-private/atrium).
(async () => {
  const at = await ready();
  at.titleCard(true, true);
  await curated(at);
  await settled(at);
  // chosen by the curation's own ranking: the atrium's best picture (the north wall's); then, of
  // the galleries off the atrium, nearest first, the best-ranked Live Photo (in the top half of a
  // room's ranking if there is one); failing that, the nearest gallery's best picture
  const hero = hungOf(at, at.ranked(0)[0]);
  if (!hero) throw new Error("no atrium picture");
  const flags = at.pictures.src.flags;
  const [hx0, hz0] = focusPose(hero);
  const rooms = [...new Set(at.plan.doors.filter((d) => d.a === 0 || d.b === 0).map((d) => (d.a === 0 ? d.b : d.a)))]
    .map((r) => at.plan.rooms[r])
    .sort((a, b) => Math.hypot((a.x0 + a.x1) / 2 - hx0, (a.z0 + a.z1) / 2 - hz0) - Math.hypot((b.x0 + b.x1) / 2 - hx0, (b.z0 + b.z1) / 2 - hz0));
  const orders = rooms.map((r) => at.ranked(r.id).filter((i) => hungOf(at, i)));
  let pick = -1, order = orders[0];
  for (const part of [0.5, 1]) for (const o of orders) {
    const i = pick < 0 ? o.slice(0, Math.ceil(o.length * part)).find((j) => flags[j] & 2) : undefined;
    if (i !== undefined) { pick = i; order = o; }
  }
  if (pick < 0) pick = orders[0][0];
  const live = hungOf(at, pick);
  console.log(`[rec] stepping up to the atrium's best and a gallery's #${order.indexOf(pick) + 1} of ${order.length}${flags[pick] & 2 ? " (Live)" : ""}`);
  if (!live || hero.p.wall.nz !== 1) throw new Error("the atrium's best is not on the north wall, or the galleries are empty");
  startRecording();
  await wait(1100);
  at.titleCard(false);
  // across the atrium: from under the skylight (its beams, the sun's shafts, the bronze), down to
  // the sun on the floor, and on through it to the picture
  const [hx, hz, hyaw, hpitch] = focusPose(hero);
  await fly(at, [
    [26.6, 28.6, 0.2, 0.3],
    [27.3, 25.3, 0.08, 0.15],
    [27.0, 22.0, 0.1, 0.15],
    [26.1, 19.2, 0.08, 0.18],
    [hx, hz, hyaw, hpitch],
  ], 9600);
  at.focus(hero); // already there: its caption comes up
  await wait(2700);
  // through the doorway to the Live Photo
  // at a pace that takes about 7 s, wherever the picture hangs
  const [lx, lz] = focusPose(live), w = at.walker;
  const pts = w.route(w.x, w.z, lx, lz);
  let len = 0;
  for (let k = 1; k < pts.length; k++) len += Math.hypot(pts[k].x - pts[k - 1].x, pts[k].y - pts[k - 1].y);
  at.focus(live, Math.min(2.3, Math.max(1.6, len / 6.8)));
  while (at.walker.glide) await wait(FRAME);
  const plays = at.state().livePlays;
  const isLive = !!(flags[live.p.index] & 2);
  const until = Date.now() + 15000;
  while (isLive && Date.now() < until && at.state().livePlays === plays) await wait(FRAME);
  if (isLive) console.log(`[rec] the Live Photo ${at.state().livePlays > plays ? "plays" : "did not play"} at ${((performance.now() - recStart) / 1000).toFixed(1)} s`);
  // the movie to its end, and a beat on the still
  while (isLive && Date.now() < until + 8000 && at.state().livePlaying) await wait(FRAME);
  await wait(isLive ? 700 : 1500);
  at.titleCard(true);
  await wait(2300);
  finish();
})().catch((e) => { console.error(`[rec] ${e?.stack ?? e}`); __native.sys.exit(1); });
