// Ported from Pocketling by Kevin Ngo (https://x.com/kevin_t_ngo), https://github.com/kevintngo/pocketling, MIT.
//
// Take A1 (launch MV v2), Pocketling's part: the arrival. The pet boots out of sight (beyond the
// screen's right edge) and appears in the bottom-right corner on the light ray's second bounce: the
// runner writes the cue file "take-cue-arrive" into this take's resources when the overlay logs it.
(async () => {
  const p = cornerOf(globalThis.__take_right ?? 205, globalThis.__take_bottom ?? -6);
  const s = screen().frame;
  placeWindow(s[0] + s[2] + 400, p.y); // out of sight until the cue
  await globalThis.__pocketling_boot;
  const P = globalThis.__pocketling;
  P.device.sound.enabled = false;
  await ready(null, () => true); // out of sight it is occluded: it draws again once it is in view
  const f = D.windowFrame() ?? [0, 0, innerWidth, innerHeight];
  mark(`pocketling: waiting for the cue at ${Math.round(p.x)},${Math.round(p.y)},${Math.round(f[2])},${Math.round(f[3])}`);
  for (let i = 0; !cue("take-cue-arrive"); i++) await wait(4);
  placeWindow(p.x, p.y);
  action();
  mark("pocketling: appears");
  await wait(7000);
  await cut();
})().catch(fail);
