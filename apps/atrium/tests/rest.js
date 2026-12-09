// --test: no frames at rest. After the museum settles (hint faded, pictures in), 4 s without
// input must draw (almost) nothing.
//   atrium --headless 1280x800@2 --scene demo --test $PWD/apps/atrium/tests/rest.js
(async () => {
  while (!globalThis.atrium) await new Promise((r) => setTimeout(r, 50));
  const at = globalThis.atrium;
  await at.ready;
  await new Promise((r) => setTimeout(r, 12000));
  const f0 = at.state().frames;
  await new Promise((r) => setTimeout(r, 4000));
  const f1 = at.state().frames;
  const ok = f1 - f0 <= 2;
  console.log(`[rest] ${f1 - f0} frames in 4 s at rest: ${ok ? "ok" : "FAIL"}`);
  __native.sys.exit(ok ? 0 : 1);
})();
