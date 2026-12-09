// Headless walk-through on the sample library (--scene demo): the intro, the galaxy, a dive into an
// arm (thumbnails stream in), a photo opened and closed, every lens. PNGs go to $MYRIAD_SHOTS or
// out/shots/myriad; exits 0, or 1 on a failed check.
//   target/release/myriad --resources out/myriad --headless 1440x900@2 --scene demo --test $PWD/apps/myriad/tests/shots.js --timeout 300
(() => {
  const out = globalThis.MYRIAD_SHOTS || "/tmp/myriad-shots";
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const fail = (m) => { console.error(`[test] FAIL ${m}`); __native.sys.exit(1); };
  // frames run only while something moves: ask for one so the shot is of now
  const shot = async (name) => { __native.sys.shot(`${out}/${name}.png`); __myriad.kick(); await wait(300); };
  const until = async (fn, ms = 30000) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) return false; await wait(50); } return true; };
  (async () => {
    if (!(await until(() => globalThis.__myriad && __myriad.frames > 1))) return fail("no frames");
    const M = __myriad;
    await wait(250);
    await shot("0-splash");
    if (!(await until(() => M.galaxy && M.galaxy.n > 0, 60000))) return fail("no stars");
    console.log(`[test] stars ${M.galaxy.n}`);
    await wait(900);
    await shot("1-intro");
    if (!(await until(() => M.ready, 60000))) return fail("never settled");
    await wait(1500);
    await shot("2-galaxy");
    // dive into an arm
    const f = M.flyer;
    f.flyTo({ x: 55, y: 0, z: 25, clone() { return this; } }, 26, 1.2, 0.5, 0.01);
    M.kick();
    await wait(2500);
    await shot("3-dive");
    await until(() => !M.streamer.busy, 20000);
    await wait(600);
    await shot("4-dive-sharp");
    console.log(`[test] ${M.perfLine()}`);
    const b = M.biggest();
    if (b < 0) return fail("nothing on screen after the dive");
    M.open(b);
    await wait(250);
    await shot("5-open-mid");
    await wait(900);
    await shot("6-open");
    M.close();
    await wait(700);
    await shot("7-closed");
    for (const l of ["seasons", "places", "colour", "people", "favourites", "galaxy"]) {
      M.reshape(l);
      await wait(900);
      await shot(`8-${l}-mid`);
      await wait(2200);
      await shot(`9-${l}`);
    }
    console.log(`[test] ${M.perfLine()}`);
    console.log("[test] ok");
    __native.sys.exit(0);
  })().catch((e) => fail(e && e.stack || e));
})();
