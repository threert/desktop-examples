// Real-library verification (run as the bundle, which holds the Photos grant). Logs counts and
// timings only: nothing about the photos themselves.
//   open -W -n out/Diorama.app --stdout /tmp/v.log --stderr /tmp/v.log --args --headless 1440x900@2 --scene nolive --test $PWD/apps/diorama/tests/verify.js --timeout 900
(() => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const say = (s) => console.log(`[verify] ${s}`);
  // native work runs in real time: wait on the app's state with a real-time limit
  const until = async (fn, ms) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) return false; await wait(30); } return true; };
  (async () => {
    if (!(await until(() => globalThis.__diorama && __diorama.source, 60000))) { say("no source"); return __native.sys.exit(1); }
    const D = __diorama, src = D.source;
    if (src.kind !== "photos") { say(`source is ${src.kind} (access ${ThreeRT.os.photos.access()})`); return __native.sys.exit(2); }
    let live = 0;
    for (let k = 0; k < src.count; k++) if (src.isLive(k)) live++;
    say(`${src.count} portraits, ${live} Live`);
    const slotOf = (k) => D.slots.find((s) => s.k === k);
    const stats = { ok: 0, flat: 0, fail: 0, person: 0, derived: 0, sky: 0, times: [], hires: 0 };
    const picks = [0, 1, 2, 40, 150, 300, 500, 700, 900, 1100, 1300, src.count - 1].filter((k, i, a) => k < src.count && a.indexOf(k) === i);
    for (const k of picks) {
      const t0 = Date.now();
      D.go(k);
      const got = await until(() => { const s = slotOf(k); return s && s.state === "ready" && (s.deep || s.tilt); }, 20000);
      const s = slotOf(k);
      if (!got || !s) { stats.fail++; say(`stage ${k}: not ready after 20 s`); continue; }
      const ms = Date.now() - t0;
      stats.times.push(ms);
      if (s.tilt) stats.flat++; else stats.ok++;
      const p = s.prep;
      if (p?.hasPerson && !p.derived) stats.person++;
      if (p?.derived) stats.derived++;
      if (p?.hasSky) stats.sky++;
      await until(() => s.hires !== "loading", 15000);
      if (s.hires === "done") stats.hires++;
      say(`stage ${k}: ${ms} ms to depth, ${s.tilt ? "flat" : "layered"}, picture ${s.photoSize} px${s.hires === "done" ? " (refined from iCloud)" : ""}, span ${s.depthSpan.toFixed(2)}`);
    }
    stats.times.sort((a, b) => a - b);
    say(`stages: ${stats.ok} layered, ${stats.flat} flat, ${stats.fail} failed; person matte ${stats.person}, cut-out from depth ${stats.derived}, sky ${stats.sky}; refined ${stats.hires}; time to depth p50 ${stats.times[stats.times.length >> 1]} ms, max ${stats.times[stats.times.length - 1]} ms`);
    // a Live stage
    let lk = -1;
    for (let k = 0; k < src.count; k++) if (src.isLive(k)) { lk = k; break; }
    if (lk >= 0) {
      D.go(lk);
      await until(() => { const s = slotOf(lk); return s && s.state === "ready" && (s.deep || s.tilt); }, 20000);
      const s = slotOf(lk);
      const t0 = Date.now();
      D.playLive(s);
      const played = await until(() => s.card.U.liveMix.value > 0.99, 20000);
      say(`Live stage: ${played ? `playing after ${Date.now() - t0} ms, ${s.live ? s.live.length : 0} frames` : "did not play"}`);
      await until(() => s.livePlayed, 20000);
    }
    // travel along the row
    const t1 = Date.now();
    for (let i = 0; i < 6; i++) { D.go(D.focusIndex() + 1); await wait(700); }
    await until(() => !!D.focusSlot() && D.focusSlot().deep, 20000);
    say(`six steps along the row, then the stage up after ${Date.now() - t1} ms`);
    // at rest: no frames
    await wait(14000);
    const f0 = D.frames;
    await wait(2500);
    say(`frames while resting: ${D.frames - f0}`);
    __native.sys.exit(0);
  })().catch((e) => { say(`crashed ${e}`); __native.sys.exit(1); });
})();
