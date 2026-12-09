// --test: the hang's invariants on the demo library (atrium.check()). Every photo hangs once; every
// frame sits inside a solid stretch of its wall (not over a doorway); frames and their placards
// don't overlap on a wall; every gallery has pictures.
//   atrium --headless 640x400@1 --scene demo --test $PWD/apps/atrium/tests/check.js
(async () => {
  while (!globalThis.atrium) await new Promise((r) => setTimeout(r, 50));
  const at = globalThis.atrium;
  await at.ready;
  const fail = at.check();
  const rooms = new Set(at.pictures.hung.map((h) => h.p.room));
  console.log(`[check] ${at.pictures.hung.length} pictures in ${rooms.size} rooms: ${fail.length ? "FAIL\n  " + fail.slice(0, 12).join("\n  ") : "ok"}`);
  __native.sys.exit(fail.length ? 1 : 0);
})();
