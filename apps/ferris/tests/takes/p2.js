// Take P2 (launch MV v2), Ferris's part: small in the bottom-right corner beside Pocketling, left
// alone for ~10 s (the proof b-roll).
(async () => {
  const p = cornerOf(globalThis.__take_right ?? 12, globalThis.__take_bottom ?? -6);
  placeWindow(p.x, p.y);
  await ready("__ferris_boot", () => (globalThis.__ferris_test?.state.frames ?? 0) > 2);
  await actionAt();
  await beat(10, "ferris: end");
  await cut();
})().catch(fail);
