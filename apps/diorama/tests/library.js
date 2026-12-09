// A survey of the library's Portrait photos as Diorama sees them: how many carry depth, which mattes,
// how long depth and pictures take (counts and timings only: nothing about the photos themselves).
//   open -W -n out/Diorama.app --stdout /tmp/d.log --stderr /tmp/d.log --args --headless 640x400@1 --scene nolive --test $PWD/apps/diorama/tests/library.js --timeout 600
(() => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const say = (s) => console.log(`[library] ${s}`);
  (async () => {
    const t0 = Date.now();
    while (!(globalThis.__diorama && __diorama.source) && Date.now() - t0 < 60000) await wait(50);
    const D = globalThis.__diorama;
    if (!D || !D.source || D.source.kind !== "photos") { say(`no library (${D && D.source ? D.source.kind : "none"}; access ${ThreeRT.os.photos.access()})`); __native.sys.exit(2); return; }
    const src = D.source;
    let live = 0;
    for (let k = 0; k < src.count; k++) if (src.isLive(k)) live++;
    say(`${src.count} portraits, ${live} of them Live`);
    const N = Math.min(40, src.count);
    const stats = { depth: 0, person: 0, sky: 0, hair: 0, sizes: {}, ms: [] };
    for (let j = 0; j < N; j++) {
      const k = Math.floor((j * (src.count - 1)) / Math.max(1, N - 1));
      const t = performance.now();
      const p = await src.parts(k).catch(() => ({ depth: null }));
      stats.ms.push(performance.now() - t);
      if (p.depth) { stats.depth++; const key = `${p.depth.width}x${p.depth.height}`; stats.sizes[key] = (stats.sizes[key] || 0) + 1; }
      if (p.person) stats.person++;
      if (p.sky) stats.sky++;
      if (p.hair) stats.hair++;
    }
    stats.ms.sort((a, b) => a - b);
    say(`sample of ${N} (spread over time): depth ${stats.depth}, person matte ${stats.person}, sky matte ${stats.sky}, hair ${stats.hair}; depth sizes ${JSON.stringify(stats.sizes)}; parts ms p50 ${stats.ms[N >> 1].toFixed(0)} max ${stats.ms[N - 1].toFixed(0)}`);
    const pt = [];
    for (let j = 0; j < 6; j++) {
      const k = Math.floor((j * (src.count - 1)) / 5);
      const t = performance.now();
      const pic = await src.picture(k, 3300, true).catch(() => null);
      const t2 = performance.now();
      const full = await src.picture(k, 3300, false).catch(() => null);
      pt.push(`${pic ? Math.max(pic.width, pic.height) : 0}px ${(t2 - t).toFixed(0)}ms → ${full ? Math.max(full.width, full.height) : 0}px ${(performance.now() - t2).toFixed(0)}ms`);
      pic?.close?.(); full?.close?.();
    }
    say(`pictures (local, then original): ${pt.join("; ")}`);
    __native.sys.exit(0);
  })().catch((e) => { say(`crashed ${e}`); __native.sys.exit(1); });
})();
