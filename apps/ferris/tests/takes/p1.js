// Take P1 (launch MV v2), Ferris's part: small in the bottom-right corner beside Pocketling (whose
// part takes turns with this one on the take's shared clock), ~25 s: the hand clicks him three
// times (his reactions: a wave, a claw snap, a happy hop), between Pocketling's beats.
(async () => {
  const p = cornerOf(globalThis.__take_right ?? 12, globalThis.__take_bottom ?? -6);
  placeWindow(p.x, p.y);
  await ready("__ferris_boot", () => (globalThis.__ferris_test?.state.frames ?? 0) > 2);
  const T = __ferris_test;
  const f0 = frameOf(), W = f0[2], H = f0[3];
  /** the middle of the window pixels that are him (not his stand), window px */
  const body = () => {
    let sx = 0, sy = 0, n = 0;
    for (let y = 4; y < H; y += 6) for (let x = 4; x < W; x += 6) if (T.hit(x, y) === "ferris") { sx += x; sy += y; n++; }
    return n ? toScreen({ x: sx / n, y: sy / n - 4 }) : toScreen({ x: W / 2, y: H * 0.45 });
  };
  const clip = () => T.state.clip ?? T.state.shot ?? "";
  const poke = async (at, what) => {
    await beat(at - 1.1);
    const f = frameOf();
    moveTo(f[0] + f[2] + 30, f[1] + f[3] * 0.5);
    await glide(body, 800);
    await beat(at);
    await click(90);
    await wait(120);
    mark(`ferris: ${what} (${clip()})`);
    await wait(500);
    await glide({ x: f[0] + f[2] + 30, y: f[1] + f[3] * 0.55 }, 700);
  };
  await actionAt();
  await showHand(true, 0);
  await poke(5, "wave");
  await poke(13, "snap");
  await poke(21, "happy");
  await beat(25, "ferris: end");
  await cut();
})().catch(fail);
