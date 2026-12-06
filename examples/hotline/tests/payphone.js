// Payphone check: receiver lifted, dial targets shown, status light, a dial press.
(async () => {
  await globalThis.__hotline_boot;
  const T = globalThis.__hotline_test;
  const out = "/tmp/hotline-shots/pp-";
  const shell = T.stage.shell;
  await T.wait(600);
  // dial targets made visible
  const hits = [];
  shell.group.traverse((o) => { if (String(o.userData.pick ?? "").startsWith("dial:")) { o.material = o.material.clone(); o.material.visible = true; o.material.color?.set?.(0x00ff66); hits.push(o); } });
  T.view(0.1, 0.1, 1.45); await T.wait(900); await T.shot(out + "dial.png");
  for (const h of hits) h.material.visible = false;
  T.view(0, 0, 1); await T.wait(700);
  // hold the receiver up (the frame loop poses it every frame)
  const pose = shell.poseHandset.bind(shell);
  let force = 1;
  shell.poseHandset = (l, t) => pose(force, 0.4);
  T.view(0, 0, 1); await T.wait(400); await T.shot(out + "lift.png");
  force = 0.5; T.view(0.0001, 0, 1); await T.wait(400); await T.shot(out + "lift-half.png");
  force = 0; T.view(0, 0, 1); await T.wait(400);
  shell.poseHandset = pose;
  const d = T.where("dial:5"); console.log("[test] dial:5 at", JSON.stringify(d));
  if (d) { T.click(d.x, d.y); await T.wait(250); }
  await T.shot(out + "after-dial.png");
  T.exit(0);
})().catch((e) => { console.error("[test] failed:", e?.stack ?? e); __native.sys.exit(1); });
