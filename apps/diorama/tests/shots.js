// Headless walk-through of the demo stages (or the library with --scene photos): rest, look around,
// the light, stepping closer, a travel between two stages, the whole row. PNGs go to $DIR (below).
//   Diorama --headless 1440x900@2 --scene demo,nolive --test $PWD/apps/diorama/tests/shots.js --timeout 300
(() => {
  // --scene ...,shots:<dir> puts the pictures elsewhere (real-library shots stay under out/)
  const flag = String(__native.desktop.info().scene || "").split(/[, ]/).find((f) => f.startsWith("shots:"));
  const dir = flag ? flag.slice(6) : "/tmp/diorama-shots";
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const fail = (m) => { console.error(`[test] FAIL ${m}`); __native.sys.exit(1); };
  const shot = async (name) => { __native.sys.shot(`${dir}/${name}.png`); await wait(300); };
  const until = async (fn, ms = 30000) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) return false; await wait(40); } return true; };
  (async () => {
    if (!(await until(() => globalThis.__diorama && __diorama.source))) return fail("no source");
    const D = __diorama;
    console.log(`[test] source ${D.source.kind}, ${D.source.count} photos`);
    if (!(await until(() => D.ready(D.focusIndex()), 60000))) return fail("first stage never ready");
    await wait(1800);
    await shot("01-rest");
    D.pointer(1440 * 0.95, 900 * 0.5);
    await wait(1600);
    await shot("02-look-right");
    D.pointer(1440 * 0.1, 900 * 0.15);
    await wait(1600);
    await shot("03-look-up-left");
    D.pointer(720, 450);
    D.setLight(1440 * 0.72, 900 * 0.3);
    await wait(1500);
    await shot("04-light");
    D.setLight(1440 * 0.72, 900 * 0.3, false);
    D.setZoom(1.8);
    await wait(1500);
    await shot("05-closer");
    D.setZoom(1);
    await wait(900);
    D.go(1);
    await wait(380);
    await shot("06-travel");
    if (!(await until(() => D.ready(1), 30000))) return fail("second stage never ready");
    await wait(2200);
    await shot("07-second");
    D.setZoom(0.22);
    await wait(2500);
    await shot("08-row");
    D.setZoom(1);
    D.go(0);
    await wait(2500);
    const s0 = D.focusSlot();
    if (s0 && D.source.isLive(s0.k)) {
      D.playLive(s0);
      if (!(await until(() => s0.card.U.liveMix.value > 0.99, 15000))) return fail("live never played");
      await wait(900);
      await shot("08b-live");
      await until(() => s0.livePlayed, 15000);
    }
    D.setZoom(1);
    D.go(2);
    await until(() => D.ready(2), 30000);
    await wait(2000);
    await shot("09-third");
    // at rest the app draws nothing: after the arrival's slow push-in (11 s), no frames
    await wait(13000);
    const f0 = D.frames;
    await wait(2500);
    const idle = D.frames - f0;
    console.log(`[test] frames while resting: ${idle}`);
    if (idle > 0) return fail(`${idle} frames at rest`);
    console.log(`[test] ok, ${D.frames} frames`);
    __native.sys.exit(0);
  })().catch((e) => fail(e?.stack ?? e));
})();
