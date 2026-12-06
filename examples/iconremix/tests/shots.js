// Headless walk-through: Drift (intro grid, then drifting), Knock 'em down (a throw), Hop (a run and
// a jump), back to Drift. Writes PNGs to $SHOTS (default /tmp/iconremix-shots) and exits 0, or 1 on
// a failed check.
//   iconremix --headless 1440x900@2 --resources out/iconremix --test examples/iconremix/tests/shots.js
(() => {
  const dir = "/tmp/iconremix-shots";
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const fail = (m) => { console.error(`[test] FAIL ${m}`); __native.sys.exit(1); };
  const shot = async (name) => { __native.sys.shot(`${dir}/${name}.png`); await wait(400); };
  const until = async (fn, ms = 20000) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) return false; await wait(50); } return true; };
  (async () => {
    if (!(await until(() => globalThis.__iconremix && __iconremix.frames > 2))) return fail("no frames");
    const R = __iconremix;
    console.log(`[test] apps=${R.assets.apps.length} providers=${[...R.os.providers].join(",")} timings=${JSON.stringify(R.assets.timings)}`);
    if (!R.assets.atlas) return fail("no icon atlas");
    await wait(600);
    await shot("1-drift-grid");
    await wait(4200);
    await shot("2-drift");
    // wade through with the cursor
    for (let i = 0; i < 30; i++) { R.emit({ kind: "move", x: 300 + i * 25, y: 450 + Math.sin(i / 4) * 80 }); await wait(16); }
    await wait(300);
    await shot("3-drift-wade");
    R.switchTo("knock");
    await wait(2600);
    await shot("4-knock");
    R.emit({ kind: "move", x: 720, y: 520 });
    R.emit({ kind: "down", x: 720, y: 520, button: 0 });
    R.emit({ kind: "up", x: 720, y: 520, button: 0 });
    await wait(700);
    await shot("5-knock-hit");
    await wait(1500);
    await shot("6-knock-after");
    R.switchTo("hop");
    await wait(2200);
    await shot("7-hop");
    const hop = R.modes.hop;
    hop.hold(["ArrowRight"], true);
    await wait(900);
    hop.hold([" "], true);
    await wait(350);
    await shot("8-hop-jump");
    hop.hold([" "], false);
    await wait(1600);
    hop.hold(["ArrowRight"], false);
    const p = hop.player;
    console.log(`[test] hop player x=${p.x.toFixed(2)} y=${p.y.toFixed(2)} ground=${p.ground}`);
    await shot("9-hop-run");
    R.switchTo("drift");
    await wait(1600);
    await shot("10-drift-back");
    console.log(`[test] ok, ${R.frames} frames`);
    __native.sys.exit(0);
  })().catch((e) => fail(e?.stack ?? e));
})();
