// Headless walkthrough: first run → onboarding (demo agent) → a typed turn → cabinet → settings.
//   hotline --headless 700x480@2 --data-dir /tmp/h --test tests/onboard.js
(async () => {
  await globalThis.__hotline_boot;
  const T = globalThis.__hotline_test;
  const out = (globalThis.__hotlineShotDir || "/tmp/hotline-shots") + "/";
  const log = (...a) => console.log("[test]", ...a);
  await T.wait(400);
  await T.shot(out + "t0-first-run.png");
  log("agents:", JSON.stringify(T.app.agents.list.map((a) => [a.id, a.installed, a.version ?? ""])));

  // click the robot like a user would → onboarding opens
  const r = T.where("robot");
  log("robot at", JSON.stringify(r));
  T.click(r.x, r.y);
  await T.wait(700);
  await T.shot(out + "t1-onboard-welcome.png");
  T.tap("ob:next");
  await T.wait(300);
  // choose the demo agent (so the test spends no tokens)
  const demo = T.app.agents.list.find((a) => a.id === "demo");
  T.tap("ob:agent:x", demo);
  await T.wait(200);
  await T.shot(out + "t2-onboard-agent.png");
  T.tap("ob:next");
  await T.wait(300);
  log("workspaces:", JSON.stringify(T.app.workspaces.slice(0, 4)));
  T.tap("ob:cwd:x", { path: globalThis.__hotlineTestCwd || T.app.workspaces[0]?.path });
  await T.shot(out + "t3-onboard-workspace.png");
  T.tap("ob:next");
  await T.wait(200);
  await T.shot(out + "t4-onboard-rules.png");
  T.tap("ob:next");
  await T.wait(300);
  await T.shot(out + "t5-onboard-context.png");
  T.tap("ob:next");
  await T.wait(1200);
  await T.shot(out + "t6-connected.png");
  log("config:", JSON.stringify({ agent: T.app.cfg.agent, cwd: T.app.cfg.cwd, onboarded: T.app.cfg.onboarded }));

  // type a prompt
  const rb = T.where("robot"); T.click(rb.x, rb.y);
  T.type("看看这个项目");
  await T.wait(200);
  await T.shot(out + "t7-typing.png");
  T.key("Enter");
  await T.wait(1600);
  await T.shot(out + "t8-working.png");
  await T.wait(4200);
  await T.shot(out + "t9-reply.png");
  log("status:", T.app.convo.status, "lines:", T.app.convo.lines.length);

  // cabinet drawer 3 (sessions) and drawer 1 (workspace)
  const d0 = T.where("drawer:0");
  T.click(d0.x, d0.y);
  await T.wait(900);
  await T.shot(out + "t10-cabinet.png");
  T.tap("tab:1", 1);
  await T.wait(500);
  await T.shot(out + "t11-memory.png");
  const crt = T.where("crt");
  T.click(crt.x, crt.y);
  await T.wait(600);
  await T.shot(out + "t12-transcript.png");
  const con = T.where("console");
  T.click(con.x, con.y);
  await T.wait(600);
  await T.shot(out + "t13-settings.png");
  T.tap("close");
  T.click(T.where("keypad").x, T.where("keypad").y);
  await T.wait(600);
  await T.shot(out + "t14-dial.png");
  T.tap("close");
  T.click(10, 10, 2);
  await T.wait(400);
  await T.shot(out + "t15-menu.png");
  log("done");
  T.exit(0);
})().catch((e) => { console.error("[test] failed:", e?.stack ?? e); globalThis.__hotline_test?.exit(1) ?? __native.sys.exit(1); });
