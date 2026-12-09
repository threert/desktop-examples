// The user's own library (run through LaunchServices with photo access; see README). Logs counts and
// timings only; screenshots go to $MYRIAD_REAL_SHOTS or /tmp/myriad-real for a local look and must
// never be committed or shared (delete them afterwards).
//   open -W -n out/Myriad.app --stdout /tmp/myriad.log --args --headless 1440x900@2 --test $PWD/apps/myriad/tests/real.js --timeout 3600
// A first launch waits for the whole first-run learning (feature prints, then aesthetics); a later
// one starts from the cache.
(async () => {
  const out = globalThis.MYRIAD_REAL_SHOTS || "/tmp/myriad-real";
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const T0 = performance.now();
  const t = () => ((performance.now() - T0) / 1000).toFixed(1) + " s";
  const say = (s) => console.log(`[real] ${t()} ${s}`);
  const until = async (fn, ms = 120000) => { const s = Date.now(); while (!fn()) { if (Date.now() - s > ms) return false; globalThis.__myriad && __myriad.kick(); await wait(50); } return true; };
  const shot = async (name) => { __native.sys.shot(`${out}/${name}.png`); __myriad.kick(); await wait(400); };
  const settle = async (ms) => { const s = Date.now(); while (Date.now() - s < ms) { __myriad.kick(); await wait(30); } await until(() => !__myriad.streamer.busy && !__myriad.stars.morphing, 20000); await wait(200); };
  if (!(await until(() => globalThis.__myriad && __myriad.galaxy && __myriad.galaxy.attached, 120000))) { say("no library"); return __native.sys.exit(1); }
  const M = __myriad, g = M.galaxy, V = M.flyer.target.constructor;
  say(`stars ${g.n}: ${g.counts.photos} photos, ${g.counts.videos} videos, located ${g.counts.located}, favourites ${g.counts.favourites}`);
  await until(() => M.ready);
  say("intro done");
  await until(() => g.saved.armKind >= 1 && !g.work.pending && !M.stars.morphing, 120000);
  say(`colour arms in (arm kind ${g.saved.armKind}); analysed ${g.progress.analysed}/${g.progress.total}`);
  await settle(1500);
  M.flyer.jump(new V(0, 0, -10), 335, 0.35, 0.95); await settle(1500); await shot("1-galaxy");
  M.flyer.jump(new V(55, 0, 25), 40, 1.2, 0.5); await settle(4000); await shot("2-dive");
  say(`streaming: ${M.perfLine()}`);

  // photos: previews and originals across the library's years (older ones are the likeliest to
  // live only in iCloud), a Live Photo and a video
  const kind = (i) => (g.model.flags[i] & 1 ? "video" : g.model.flags[i] & 2 ? "live" : "photo");
  const probe = async (i, label) => {
    const t0 = performance.now();
    let icloud = false, maxP = 0;
    const seen = () => { const p = M.viewer.progress; if (p >= 0) { icloud = true; maxP = Math.max(maxP, p); } };
    M.open(i);
    await until(() => { seen(); return M.viewer.loading === "original" || M.viewer.loading === "done" || M.viewer.loading === "failed"; }, 15000);
    const pv = performance.now() - t0;
    await until(() => { seen(); return M.viewer.loading === "done" || M.viewer.loading === "failed"; }, 90000);
    const og = performance.now() - t0;
    let moving = "";
    if (kind(i) !== "photo") { const ok = await until(() => M.viewer.playing, 20000); moving = ok ? `, ${kind(i)} frames after ${(performance.now() - t0).toFixed(0)} ms` : `, ${kind(i)} frames never came`; }
    say(`open ${label} (${kind(i)}): preview ${pv.toFixed(0)} ms, original ${M.viewer.loading} ${og.toFixed(0)} ms${icloud ? `, from iCloud (progress to ${(maxP * 100).toFixed(0)} %)` : ""}${moving}`);
    return icloud;
  };
  const b = M.biggest();
  await probe(b, "the biggest star on screen");
  await wait(600); await shot("3-photo");
  M.close(); await wait(900);
  let clouds = 0;
  for (let k = 0; k < 10; k++) {
    let i = Math.floor(((k + 0.5) / 10) * g.n);
    while (i < g.n - 1 && g.model.flags[i] & 3) i++;
    if (await probe(i, `a photo ${k + 1}/10 through the years`)) clouds++;
    M.close(); await wait(700);
  }
  say(`${clouds} of 10 originals came from iCloud`);
  for (const [bit, name] of [[2, "a Live Photo"], [1, "a video"]]) {
    let i = Math.floor(g.n * 0.7);
    while (i < g.n - 1 && !(g.model.flags[i] & bit)) i++;
    if (g.model.flags[i] & bit) { await probe(i, name); if (bit === 2) { await wait(800); await shot("4-live"); } M.close(); await wait(900); }
  }

  // the whole first-run learning (feature prints, faces, then aesthetics)
  const tl = performance.now();
  let last = 0;
  const done = await until(() => {
    if (Date.now() - last > 30000) { last = Date.now(); say(`learning: analysed ${g.progress.analysed}/${g.progress.total}${g.progress.running ? "" : " (aesthetics)"}, arm kind ${g.saved.armKind}`); }
    return M.settled;
  }, 3000000);
  say(done ? `learned (arm kind ${g.saved.armKind}) after ${((performance.now() - tl) / 1000).toFixed(0)} s more` : "learning did not finish in time");
  M.reshape("galaxy"); await settle(3000);
  M.flyer.jump(new V(0, 0, -10), 335, 0.35, 0.95); await settle(1500); await shot("5-galaxy-learned");
  for (const l of ["seasons", "places", "colour", "people"]) { M.reshape(l); await settle(4200); await shot(`6-${l}`); }
  M.reshape("galaxy"); await settle(3000);
  say(`work worst steps ${JSON.stringify(g.work.worst)}`);
  say(`perf ${M.perfLine()}`);
  // the cache is written in idle moments: give it time before quitting
  await wait(8000);
  __native.sys.exit(0);
})().catch((e) => { console.log("[real] crashed " + e); __native.sys.exit(1); });
