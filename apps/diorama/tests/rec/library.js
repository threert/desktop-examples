// Diorama through the user's own library (a private take: run as the bundle, which holds the Photos
// grant; the video stays on this Mac):
//   node tools/record.mjs diorama library --bundle --out out/recordings-private/diorama
// It picks six stages by what their depth and mattes say (scenery with sky and a small person read
// best, close-ups are left out; one of them a Live photo), shows only those as a short row, loads
// them (and the Live frames) before recording, then plays the same beats as the demo clip. Logs
// counts and scores only.
(async () => {
  // native work runs in real time while page waits jump: wait on state with a real-time limit
  const until = async (fn, ms) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) return false; await wait(FRAME); } return true; };
  if (!(await until(() => globalThis.__diorama && __diorama.source, 90000))) { console.log("[rec] FAIL no source"); return __native.sys.exit(1); }
  const D = __diorama;
  const lib = D.source;
  if (lib.kind !== "photos") { console.log(`[rec] FAIL source ${lib.kind}: run it as the bundle (--bundle)`); return __native.sys.exit(2); }
  D.state.hintUntil = 0;

  // 1. score a spread of the library by its parts
  const frac = (m) => { if (!m) return 0; let s = 0, c = 0; for (let i = 0; i < m.data.length; i += 61) { s += m.data[i]; c++; } return s / c / 255; };
  const step = Math.max(1, Math.floor(lib.count / 150));
  const scored = [];
  const t0 = Date.now();
  for (let k = 0; k < lib.count; k += step) {
    const p = await lib.parts(k).catch(() => null);
    if (!p || !p.depth) continue;
    const person = frac(p.person), sky = frac(p.sky);
    const v = [];
    for (let i = 0; i < p.depth.data.length; i += 97) v.push(p.depth.data[i]);
    v.sort((a, b) => a - b);
    const spread = v[Math.floor(v.length * 0.9)] - v[Math.floor(v.length * 0.1)];
    // a person, but small (no close-ups); sky and depth make the best stages
    const who = person > 0.015 && person < 0.16 ? 0.6 : person <= 0.015 ? 0.15 : -3;
    scored.push({ k, live: lib.isLive(k), score: Math.min(sky, 0.4) * 3 + Math.min(spread, 0.8) + who });
  }
  scored.sort((a, b) => b.score - a.score);
  const apart = (list, k) => list.every((x) => Math.abs(x.k - k) > 3);
  const picks = [];
  const live = scored.find((x) => x.live && x.score > 0.6);
  if (live) picks.push(live);
  for (const x of scored) { if (picks.length >= 6) break; if (!x.live && x.score > 0.4 && apart(picks, x.k)) picks.push(x); }
  if (picks.length < 5) { console.log(`[rec] FAIL only ${picks.length} usable stages`); return __native.sys.exit(1); }
  picks.sort((a, b) => a.k - b.k);
  console.log(`[rec] scored ${scored.length} portraits in ${((Date.now() - t0) / 1000).toFixed(0)} s, picked ${picks.length} (Live ${live ? "yes" : "no"}), scores ${picks.map((x) => x.score.toFixed(2)).join(" ")}`);

  // 2. only those, all loaded (and the Live frames fetched) before recording
  await D.showOnly(picks.map((x) => x.k));
  const n = picks.length;
  const L = Math.max(0, picks.findIndex((x) => x.live));
  const a = L >= 2 ? L - 2 : Math.min(n - 1, L + 2);
  const dir = L >= a ? 1 : -1;
  const fwd = dir > 0 ? "ArrowRight" : "ArrowLeft";
  D.go(a);
  const slot = (k) => D.slots.find((s) => s.k === k);
  const loaded = () => picks.every((_, j) => { const s = slot(j); return s && s.state === "ready" && (s.deep || s.tilt) && s.hires !== "loading"; });
  if (!(await until(loaded, 120000))) console.log("[rec] not every stage loaded in time");
  if (live) {
    D.prefetchLive(L);
    await until(() => (slot(L) || {}).liveState === "ready", 30000);
  }
  for (let j = 0; j < n; j++) if (j !== L && slot(j)) slot(j).livePlayed = true;
  D.emit({ kind: "move", x: W() / 2, y: H() * 0.5 });
  await until(() => D.ready(a) && Math.abs(D.state.s - a) < 0.001, 20000);
  await wait(1500);
  startRecording();

  // 3. the beats (as the demo clip)
  await wait(500);
  await look(D, -2.0, 0.6, 2300);
  await look(D, 2.0, -0.5, 3000);
  await look(D, 0, 0, 1400);
  D.emit({ kind: "move", x: W() * 0.72, y: H() * 0.24 });
  await drag(D, [[0.62, 0.3, 300], [0.3, 0.36, 1800], [0.55, 0.22, 1200]]);
  await wait(500);
  key(D, "l");
  await wait(600);
  D.setZoom(1.6);
  await glide(D, 0.6, 0.45, 1300);
  await glide(D, 0.42, 0.52, 1100);
  D.setZoom(1);
  await glide(D, 0.5, 0.5, 900);
  key(D, fwd);
  await wait(1300);
  await look(D, -1.6, 0.4, 1500);
  await look(D, 0.2, 0, 1000);
  key(D, fwd);
  await wait(live ? 4300 : 2500);
  key(D, "ArrowDown");
  await wait(1500);
  const last = L + dir < n && L + dir >= 0 ? fwd : (dir > 0 ? "ArrowLeft" : "ArrowRight");
  key(D, last);
  await wait(1300);
  key(D, "ArrowUp");
  await look(D, 0.9, 0.3, 2100);
  await look(D, 0.3, 0.1, 1400);
  await wait(500);
  finish();
})().catch((e) => { console.log(`[rec] FAIL ${e && e.stack || e}`); __native.sys.exit(1); });
