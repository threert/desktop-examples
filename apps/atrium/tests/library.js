// --test against YOUR library (needs the Photos permission, so launch the bundle through LaunchServices):
//   open -W -n out/Atrium.app --stdout /tmp/atrium-lib.out --stderr /tmp/atrium-lib.err \
//     --args --headless 1440x900@2 --test $PWD/apps/atrium/tests/library.js --timeout 1500
// The first hang, Vision's curation (per room, from the app's log), the hang's invariants, the
// atrium's large picture and an iCloud-only original stepped up to, a Live Photo. Logs counts and
// timings only. Screenshots go to /tmp/atrium-library/ for your own eyes (your photos: delete them).
(async () => {
  const say = (s) => console.log("[library] " + s);
  const OUT = "/tmp/atrium-library";
  const p = ThreeRT.os.photos;
  if (p.access() !== "authorized" && p.access() !== "limited") { say(`access ${p.access()}: nothing to test`); __native.sys.exit(2); return; }
  const t0 = performance.now();
  while (!globalThis.atrium) await new Promise((r) => setTimeout(r, 50));
  const at = globalThis.atrium;
  await at.ready;
  const fails = [];
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const settle = async (ms) => { const end = Date.now() + ms; while (Date.now() < end) { at.frame(); await sleep(40); } };
  const shot = async (name) => { __native.sys.shot(`${OUT}/${name}.png`); at.frame(); await settle(300); };
  const rooms = () => { const m = new Map(); for (const h of at.pictures.hung) m.set(h.p.room, (m.get(h.p.room) ?? 0) + 1); return [...m.entries()].sort((a, b) => a[0] - b[0]).map(([r, n]) => `${r}:${n}`).join(" "); };
  const checked = (when) => { const f = at.check(); say(`hang ${when}: ${f.length ? "FAIL " + f.slice(0, 6).join("; ") : "ok"}`); fails.push(...f); };
  say(`ready ${(performance.now() - t0).toFixed(0)} ms: ${at.pictures.hung.length} pictures, rooms ${rooms()}`);
  checked("at first");
  await settle(2500);
  await shot("01-first");

  // Vision, a room at a time (the app logs each); it goes on while we stand in the atrium
  const w = at.walker;
  const tc = Date.now();
  while (!at.state().scored && Date.now() - tc < 900000) await settle(1000);
  say(`scored after ${((Date.now() - tc) / 1000).toFixed(1)} s more`);
  // then the re-hangs wait for each room to be out of sight: look into a corner of one far room, then of another
  const corner = async (x, z, yaw) => { w.stop(); w.x = x; w.z = z; w.yaw = yaw; w.pitch = 0; await settle(2500); };
  const th = Date.now();
  for (let k = 0; !at.state().curated && Date.now() - th < 60000; k++) await corner(k % 2 ? 42 : 6, 6, k % 2 ? -Math.PI / 4 : Math.PI / 4);
  say(`curated ${at.state().curated ? "" : "NOT "}${((Date.now() - th) / 1000).toFixed(1)} s after scoring: ${at.pictures.hung.length} pictures, rooms ${rooms()}`);
  if (!at.state().curated) fails.push("not curated");
  checked("after curation");

  // a gallery from its doorway
  w.stop(); w.x = 18; w.z = 9.6; w.yaw = 0; w.pitch = 0.03;
  await settle(3000);
  const tiers = at.pictures.hung.reduce((a, h) => { a[h.tier] = (a[h.tier] ?? 0) + 1; return a; }, {});
  say(`in a gallery: tiers ${JSON.stringify(tiers)}`);
  await shot("02-gallery");

  const src = at.pictures.src;
  // step up to a picture: from 3 m in front of it, as a click would; its full resolution
  const stepUp = async (h, name) => {
    const q = h.p;
    w.stop(); w.x = q.x + q.wall.nx * 3.2; w.z = q.z + q.wall.nz * 3.2; w.yaw = Math.atan2(q.wall.nx, q.wall.nz); w.pitch = 0;
    await settle(800);
    at.focus(h);
    while (w.glide) await settle(100);
    const tf = performance.now();
    let sawProgress = false;
    while (h.tier < 3 && performance.now() - tf < 60000) { if (h.progress >= 0) sawProgress = true; await settle(100); }
    await settle(1200);
    const s = at.state();
    const img = h.tex[3]?.image, i = h.p.index;
    say(`${name}: full picture (tier ${h.tier}, ${img ? Math.max(img.width, img.height) : 0} px of the original's ${Math.max(src.width[i], src.height[i])}) ${Math.max(0, performance.now() - tf - 1200).toFixed(0)} ms after arriving; progress reported ${sawProgress}; caption ${s.caption ? "shown" : "MISSING"}`);
    if (h.tier < 3) fails.push(`${name}: no full picture`);
    if (!s.caption) fails.push(`${name}: no caption`);
    await shot(name);
  };
  const hero = at.pictures.hung.find((h) => h.p.hero);
  if (hero) await stepUp(hero, "03-atrium-picture"); else fails.push("no atrium picture");

  // an original that lives only in iCloud: offline, the Mac gives its ~768 px preview
  let cloud = null, probed = 0;
  for (const h of at.pictures.hung) {
    if (h.p.hero || probed >= 80) continue;
    const i = h.p.index;
    if (Math.max(src.width[i], src.height[i]) < 1600) continue;
    probed++;
    const img = await p.image(i, { maxSize: 2048, network: false }).catch(() => null);
    const long = img ? Math.max(img.width, img.height) : 0;
    img?.close?.();
    if (long && long < 1100) { cloud = h; break; }
  }
  say(`iCloud-only originals: ${cloud ? `found one after ${probed} probed` : `none in ${probed} probed`}`);
  if (cloud) await stepUp(cloud, "04-icloud");

  // a Live Photo plays when you stand at it
  const live = at.pictures.hung.find((x) => !x.p.hero && src.flags[x.p.index] & 2);
  if (live) {
    const before = at.state().livePlays;
    await stepUp(live, "05-live");
    const tl = performance.now();
    while (at.state().livePlays === before && performance.now() - tl < 20000) await settle(100);
    const ok = at.state().livePlays > before;
    say(`a Live Photo ${ok ? "played" : "did NOT play"}`);
    if (!ok) fails.push("Live Photo did not play");
  } else say("no Live Photo hung");
  say(`${fails.length ? "FAIL" : "ok"} (${((performance.now() - t0) / 1000).toFixed(0)} s)`);
  __native.sys.exit(fails.length ? 1 : 0);
})();
