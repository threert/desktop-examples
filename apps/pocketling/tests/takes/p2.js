// Ported from Pocketling by Kevin Ngo (https://x.com/kevin_t_ngo), https://github.com/kevintngo/pocketling, MIT.
//
// Take P2 (launch MV v2), Pocketling's part: small in the bottom-right corner beside Ferris, left
// alone for ~10 s (the proof b-roll).
(async () => {
  const p = cornerOf(globalThis.__take_right ?? 205, globalThis.__take_bottom ?? -6);
  placeWindow(p.x, p.y);
  await globalThis.__pocketling_boot;
  const P = globalThis.__pocketling;
  P.device.sound.enabled = false;
  await ready(null, () => P.frames > 2);
  await actionAt();
  await beat(10, "pocketling: end");
  await cut();
})().catch(fail);
