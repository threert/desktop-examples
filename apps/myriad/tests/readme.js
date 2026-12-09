// README renders from the sample library (never the user's photos): waits until the sample galaxy
// has learned its similarity arms, then shoots a few views to $out (default /tmp/myriad-readme).
//   target/release/myriad --resources out/myriad --headless 1600x1000@2 --scene demo --test $PWD/apps/myriad/tests/readme.js --timeout 300
//   python3 apps/myriad/tools/readme-images.py /tmp/myriad-readme docs
(async () => {
  const out = "/tmp/myriad-readme";
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (fn, ms = 240000) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) return false; __myriad && __myriad.kick(); await wait(100); } return true; };
  const shot = async (name) => { __native.sys.shot(`${out}/${name}.png`); __myriad.kick(); await wait(400); };
  const settle = async (ms) => { const t = Date.now(); while (Date.now() - t < ms) { __myriad.kick(); await wait(30); } await until(() => !__myriad.streamer.busy && !__myriad.stars.morphing, 20000); await wait(300); };
  await until(() => globalThis.__myriad && __myriad.ready);
  const M = __myriad, V = M.flyer.target.constructor;
  if (!(await until(() => M.galaxy.saved.armKind === 2 && !M.galaxy.work.pending && !M.stars.morphing))) { console.log("[readme] arms not learned"); __native.sys.exit(1); }
  await settle(3000);
  M.flyer.jump(new V(0, 0, 0), 265, 0.5, 0.88); await settle(1500); await shot("galaxy");
  M.flyer.jump(new V(52, 0, -18), 44, 2.3, 0.42); await settle(3500); await shot("dive");
  M.flyer.jump(new V(60, 1, -22), 11, 2.4, 0.3); await settle(3500); await shot("close");
  const b = M.biggest(); M.open(b); await wait(1500); await shot("photo"); M.close(); await wait(900);
  M.reshape("seasons"); await settle(4500); await shot("seasons");
  M.reshape("colour"); await settle(4500); await shot("colour");
  M.reshape("places"); await settle(4500); await shot("places");
  M.reshape("people"); await settle(4500); await shot("people");
  console.log("[readme] ok");
  __native.sys.exit(0);
})();
