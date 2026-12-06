// Real-agent smoke test: config is pre-written (onboarded, agent + cwd from env-ish globals);
// sends one read-only prompt and prints the transcript.
(async () => {
  await globalThis.__hotline_boot;
  const T = globalThis.__hotline_test;
  const log = (...a) => console.log("[test]", ...a);
  const out = "/tmp/hotline-shots/";
  await T.wait(300);
  log("agent:", T.app.cfg.agent, "cwd:", T.app.cfg.cwd, "perm:", T.app.cfg.permission);
  const rb = T.where("robot");
  T.click(rb.x, rb.y);
  T.type("In one short sentence: what is in this folder? Do not modify anything.");
  T.key("Enter");
  const t0 = Date.now();
  let shot = false;
  while (Date.now() - t0 < 150000) {
    await T.wait(500);
    const c = T.app.convo;
    if (!shot && c.status === "working") { await T.shot(out + `a-${T.app.cfg.agent}-working.png`); shot = true; }
    if (c.status === "idle" || c.status === "error") break;
  }
  const c = T.app.convo;
  await T.wait(600);
  await T.shot(out + `a-${T.app.cfg.agent}-done.png`);
  log("status:", c.status, "session:", c.sessionId, "cost:", c.costUsd, "error:", c.error);
  for (const l of c.lines) log(`  ${l.role}: ${l.text.slice(0, 160).replace(/\n/g, " ")}`);
  log("bubble:", T.app.bubble.text.slice(0, 200));
  T.exit(c.status === "idle" && c.lines.some((l) => l.role === "agent") ? 0 : 1);
})().catch((e) => { console.error("[test] failed:", e?.stack ?? e); __native.sys.exit(1); });
