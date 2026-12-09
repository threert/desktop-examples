// Take P2 (launch MV v2), Ferris's part: small on his gear stand in the bottom-right corner beside
// Pocketling, left alone for ~10 s (the proof b-roll). Run at --size 240x228, like T6.
(async () => {
  const L = globalThis.__ferris_layout;
  const vis = screen().visible;
  placeWindow(vis[0] + vis[2] - 30 - L.stand.right, vis[1] + vis[3] - 2 - L.stand.bottom);
  await ready("__ferris_boot", () => (globalThis.__ferris_test?.state.frames ?? 0) > 2);
  await actionAt();
  await beat(10, "ferris: end");
  await cut();
})().catch(fail);
