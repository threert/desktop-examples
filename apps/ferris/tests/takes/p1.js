// Take P1 (launch MV v2), Ferris's part: small on his gear stand in the bottom-right corner, just
// above the Dock, with Pocketling beside him (her part takes turns with this one on the take's
// shared clock), ~25 s: the hand clicks him three times between her beats: he waves, snaps his
// claws, hops for joy. Run at --size 240x228 (tools/takes/run.mjs does), like T6.
(async () => {
  const L = globalThis.__ferris_layout;
  const W = L.width, H = L.height, vis = screen().visible;
  placeWindow(vis[0] + vis[2] - 30 - L.stand.right, vis[1] + vis[3] - 2 - L.stand.bottom);
  await ready("__ferris_boot", () => (globalThis.__ferris_test?.state.frames ?? 0) > 2);
  const T = __ferris_test;
  const find = (part) => {
    let sx = 0, sy = 0, n = 0;
    for (let y = 3; y < H; y += 5) for (let x = 3; x < W; x += 5) if (T.hit(x, y) === part) { sx += x; sy += y; n++; }
    return n ? { x: sx / n, y: sy / n } : { x: W / 2, y: H * 0.45 };
  };
  const on = (part, dx = 0, dy = 0) => () => { const c = find(part); return toScreen({ x: c.x + dx, y: c.y + dy }); };
  const at = (x, y) => () => toScreen({ x: W * x, y: H * y });
  const shell = on("ferris", W * 0.13, -H * 0.1);
  const clickHim = async () => {
    const l = () => ({ x: hand.x - frameOf()[0], y: hand.y - frameOf()[1] });
    if (T.hit(l().x, l().y) !== "ferris") await glide(on("ferris"), 160);
    await click(90);
  };
  const poke = async (t, what) => {
    await beat(t - 1.2);
    { const p = at(1.25, -0.2)(); moveTo(p.x, p.y); }
    await glide(shell, 900);
    await beat(t);
    await clickHim();
    mark(`ferris: ${what} (${T.state.clip ?? ""})`);
    await wait(700);
    await glide(at(1.3, -0.35), 900);
  };
  T.wake?.(60000);
  await actionAt();
  await showHand(true, 0);
  await poke(5, "wave");
  await poke(13, "snap");
  await poke(21, "happy");
  await beat(25, "ferris: end");
  await cut();
})().catch(fail);
