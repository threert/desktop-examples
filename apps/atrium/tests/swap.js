// --test: one library taken down and another hung in its place (what happens when Photos access
// arrives while the demo is up): nothing of the first remains, the invariants hold.
//   atrium --headless 640x400@1 --scene demo --test $PWD/apps/atrium/tests/swap.js
(async () => {
  while (!globalThis.atrium) await new Promise((r) => setTimeout(r, 50));
  const at = globalThis.atrium;
  await at.ready;
  for (let k = 0; k < 20; k++) { at.frame(); await new Promise((r) => setTimeout(r, 40)); }
  const before = at.pictures.hung.length;
  await at.reopen(900);
  for (let k = 0; k < 40; k++) { at.frame(); await new Promise((r) => setTimeout(r, 40)); }
  const hung = at.pictures.hung;
  const fail = [];
  if (hung.some((h) => h.p.index >= 900)) fail.push("pictures from the first library remain");
  if (new Set(hung.map((h) => h.p.index)).size !== hung.length) fail.push("a photo hangs twice");
  if (at.pictures.group.children.length !== hung.length + 2 * new Set(hung.map((h) => h.p.room)).size) fail.push(`stray meshes: ${at.pictures.group.children.length} children for ${hung.length} pictures`);
  if (hung.some((h) => h.tier < 0)) fail.push("pictures without a picture");
  console.log(`[swap] ${before} → ${hung.length} pictures: ${fail.length ? "FAIL " + fail.join("; ") : "ok"}`);
  __native.sys.exit(fail.length ? 1 : 0);
})();
