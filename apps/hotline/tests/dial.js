// Dial calibration: straight at the dial, hit targets shown; then turned by dialling 0.
(async () => {
  await globalThis.__hotline_boot;
  const T = globalThis.__hotline_test;
  const out = "/tmp/hotline-shots/dial-";
  const shell = T.stage.shell;
  await T.wait(500);
  const hits = [];
  shell.group.traverse((o) => { if (String(o.userData.pick ?? "").startsWith("dial:")) { o.material = o.material.clone(); o.material.visible = true; o.material.transparent = true; o.material.opacity = 0.55; o.material.color?.set?.(0x00ff66); hits.push(o); } });
  T.view(-0.4, -0.15, 1.0); await T.wait(900); await T.shot(out + "a.png");
  const P = (x, y, z) => { const v = shell.group.localToWorld(new hits[0].position.constructor(x, y, z)); const q = T.stage.project(v); return [Math.round(q.x * 2), Math.round(q.y * 2)]; };
  console.log("[test] px (2x):", JSON.stringify({ c: P(1.0, 24.2, 7.8), x1: P(2.0, 24.2, 7.8), y1: P(1.0, 25.2, 7.8 - 0.124) }));
  for (const h of hits) h.material.visible = false;
  shell.press("dial:5"); T.app.dirty(); await T.wait(200); await T.shot(out + "b.png");
  T.exit(0);
})().catch((e) => { console.error("[test] failed:", e?.stack ?? e); __native.sys.exit(1); });
