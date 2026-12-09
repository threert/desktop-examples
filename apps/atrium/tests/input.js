// --test: walking and looking from input, fed to the page's own input entry point (headless; no
// system events). Two-finger scroll walks and coasts; resting fingers stop; W walks and stops;
// a drag turns the view.
//   atrium --headless 1280x800@2 --scene demo --test $PWD/apps/atrium/tests/input.js
(async () => {
  while (!globalThis.atrium) await new Promise((r) => setTimeout(r, 50));
  const at = globalThis.atrium;
  await at.ready;
  const w = at.walker;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const input = (kind, a, b, d, text) => globalThis.__desktop_input(kind, a, b, d, text);
  const fail = [];
  const pos = () => [w.x, w.z];
  const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
  w.stop(); w.x = 24 - 4.5; w.z = 34; w.yaw = 0; w.pitch = 0;
  await sleep(300);

  // 1. scroll: fingers pushed up for 0.4 s, lifted: walks forward, coasts, stops
  let p0 = pos();
  const s0 = p0;
  input("wheel", 0, 0, 0, "start");
  for (let k = 0; k < 50; k++) { input("wheel", 0, -6, 0, "move"); await sleep(8); }
  const mid = pos();
  input("wheel", 0, 0, 0, "end");
  await sleep(150);
  const coast = pos();
  await sleep(2200);
  const end = pos();
  if (!(mid[1] < p0[1] - 0.2)) fail.push(`scroll did not walk forward (${(p0[1] - mid[1]).toFixed(2)} m)`);
  if (!(dist(coast, mid) > 0.02)) fail.push("no coasting after the fingers lifted");
  if (w.moving) fail.push("still moving 2.2 s after the scroll ended");

  // 2. fingers resting on the pad: stop within ~0.3 s
  input("wheel", 0, 0, 0, "start");
  for (let k = 0; k < 20; k++) { input("wheel", 0, -6, 0, "move"); await sleep(8); }
  await sleep(350);
  const r0 = pos(); await sleep(200); const r1 = pos();
  if (dist(r0, r1) > 0.03) fail.push(`fingers resting, still walking (${dist(r0, r1).toFixed(3)} m in 0.2 s)`);
  input("wheel", 0, 0, 0, "end");

  // 3. W: walks while held, stops after
  p0 = pos();
  input("key", 0, 0, 0, "w\u0000w");
  await sleep(1000);
  input("keyup", 0, 0, 0, "w");
  await sleep(800);
  const walked = dist(pos(), p0);
  if (walked < 0.8 || walked > 2.2) fail.push(`W for 1 s walked ${walked.toFixed(2)} m`);
  if (w.moving) fail.push("still moving 0.8 s after W was released");

  // 4. drag: 100 px to the left turns right by about 0.36 rad
  const y0 = w.yaw;
  input("down", 640, 400, 0);
  for (let k = 1; k <= 10; k++) { input("move", 640 - k * 10, 400, 0); await sleep(10); }
  await sleep(120);
  input("up", 540, 400, 0);
  const turned = w.yaw - y0;
  if (!(turned < -0.25 && turned > -0.5)) fail.push(`a 100 px drag turned ${turned.toFixed(3)} rad`);

  console.log(`[input] ${fail.length ? "FAIL\n  " + fail.join("\n  ") : "ok"} (scroll ${(s0[1] - mid[1]).toFixed(2)} m + coast ${dist(end, mid).toFixed(2)} m, W ${walked.toFixed(2)} m, drag ${turned.toFixed(2)} rad)`);
  __native.sys.exit(fail.length ? 1 : 0);
})();
