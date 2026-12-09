// Headless walk-through: Drift (intro grid, then drifting), Knock 'em down (a throw), Hop (a run and
// a jump), Blast (the pour, the heap, a blast with space, a click into the fallen icons), back to
// Drift. Writes PNGs to $SHOTS (default /tmp/iconremix-shots) and exits 0, or 1 on
// a failed check.
//   iconremix --headless 1440x900@2 --resources out/iconremix --test apps/iconremix/tests/shots.js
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
    // Blast: B from a game, the pour, the heap, space, a click into the fallen icons
    R.emit({ kind: "key", key: "b", text: "b", mods: 0, repeat: false });
    const b = R.modes.blast;
    if (R.mode !== "blast") return fail(`B did not switch to blast (${R.mode})`);
    b.auto = false;
    await wait(2400);
    await shot("10-blast-pour");
    if (!(await until(() => b.phase === "still", 15000))) return fail(`the heap did not settle (${b.phase})`);
    await wait(600);
    await shot("11-blast-heap");
    const heapTop = Math.max(...b.tiles.map((t) => t.p.y));
    R.emit({ kind: "key", key: " ", text: " ", mods: 0, repeat: false });
    await wait(250);
    await shot("12-blast-burst");
    if (b.blasts !== 1) return fail(`space did not set it off (${b.blasts} blasts)`);
    await wait(900);
    await shot("13-blast-fly");
    const flyTop = Math.max(...b.tiles.map((t) => t.p.y));
    if (!(flyTop > heapTop + 4)) return fail(`the icons did not fly (top ${heapTop.toFixed(1)} → ${flyTop.toFixed(1)})`);
    if (!(await until(() => b.phase === "rest", 15000))) return fail(`they did not come to rest (${b.phase})`);
    const lost = b.tiles.filter((t) => !t.body || !Number.isFinite(t.p.x) || t.p.y < b.floorY - 0.5 || Math.abs(t.p.x) > 40).length;
    if (lost) return fail(`${lost} icons out of the box`);
    await shot("14-blast-rest");
    R.emit({ kind: "move", x: 500, y: 860 });
    R.emit({ kind: "down", x: 500, y: 860, button: 0 });
    R.emit({ kind: "up", x: 500, y: 860, button: 0 });
    await wait(500);
    await shot("15-blast-click");
    if (b.blasts !== 2) return fail(`a click did not set it off (${b.blasts} blasts)`);
    console.log(`[test] blast: ${b.tiles.length} icons, ${b.steps} steps, physics ${(b.prof.ms / Math.max(1, b.prof.steps)).toFixed(2)} ms/step`);
    R.switchTo("drift");
    await wait(1600);
    await shot("16-drift-back");
    console.log(`[test] ok, ${R.frames} frames`);
    __native.sys.exit(0);
  })().catch((e) => fail(e?.stack ?? e));
})();
