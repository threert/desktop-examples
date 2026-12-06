// Look check: home view, turned, from above, zoomed in, the handset up close, the input bar.
(async () => {
  await globalThis.__hotline_boot;
  const T = globalThis.__hotline_test;
  const out = "/tmp/hotline-shots/";
  const v = (yaw, pitch, zoom) => T.view(yaw, pitch, zoom);
  await T.wait(600);
  await T.shot(out + "v-home.png");
  v(0.8, 0.1, 1); await T.wait(900); await T.shot(out + "v-turn45.png");
  v(2.6, 0.2, 1); await T.wait(900); await T.shot(out + "v-back.png");
  v(0.3, 0.8, 1); await T.wait(900); await T.shot(out + "v-top.png");
  v(0.2, 0.15, 1.6); await T.wait(900); await T.shot(out + "v-zoom.png");
  v(-0.35, 0.35, 1.0); await T.wait(900); await T.shot(out + "v-handset.png");
  v(0, 0, 1); await T.wait(900);
  const rb = T.where("robot"); T.click(rb.x, rb.y); T.type("帮我看看");
  await T.wait(400); await T.shot(out + "v-input.png");
  T.exit(0);
})().catch((e) => { console.error("[test] failed:", e?.stack ?? e); __native.sys.exit(1); });
