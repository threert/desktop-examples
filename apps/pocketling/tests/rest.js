// Ported from Pocketling by Kevin Ngo (https://x.com/kevin_t_ngo), https://github.com/kevintngo/pocketling, MIT.
//
// Headless check of the resting pet (desktop port): left alone it dozes (the sway fades, its lit frame
// is baked once, and the creature's picture is redrawn on it in one pass), the picture such a frame
// gives is the one a full render gives, the light off puts it to sleep and it stops drawing at all,
// a touch wakes it and the frozen time is counted. Needs a hatched pet: run with
//   --data-dir <dir> where config.json holds {"pocketling.pet.v1":{"food":0.7,"joy":0.55,"energy":0.8,"lights":true,"t":<now ms>,"hatched":true}}
// (tools/rest.mjs makes one). Shots in /tmp/pocketling-rest/ (cached.png, full.png: compare them).
(async () => {
  await globalThis.__pocketling_boot;
  const P = globalThis.__pocketling, D = P.device, pet = P.pet, wait = P.wait;
  const out = "/tmp/pocketling-rest/";
  let failed = false;
  const check = (what, ok, extra = "") => { console.log(`[rest] ${ok ? "ok  " : "FAIL"} ${what}${extra ? ` (${extra})` : ""}`); if (!ok) failed = true; };
  check("hatched (the test needs a hatched pet)", pet.debug.care.hatched);
  await wait(3000);
  check("awake at first", !pet.dozing && D.rig.swayAmp > 0.5);
  await wait(23000);
  check("dozes after 20 s alone", pet.dozing);
  check("the sway has faded out", D.rig.swayAmp === 0, `amp ${D.rig.swayAmp}`);
  const c0 = { ...D.counts }, f0 = P.frames, t0 = performance.now();
  await wait(10000);
  const dt = (performance.now() - t0) / 1000, c1 = { ...D.counts };
  const fps = (P.frames - f0) / dt;
  check("resting frames only redraw the picture", c1.full === c0.full && c1.screen > c0.screen, `full +${c1.full - c0.full}, bakes +${c1.bake - c0.bake}, screen +${c1.screen - c0.screen}`);
  check("a few frames a second while dozing", fps > 1 && fps < 7, `${fps.toFixed(1)} frames/s, ${((c1.ticks - c0.ticks) / dt).toFixed(1)} ticks/s`);

  // the same picture from a resting frame and from a full render: hold the creature still, no grain
  const update = pet.update;
  pet.update = () => false;
  const grain = D.post.grain;
  D.post.grain = 0;
  const frame = async (path) => { __native.sys.shot(path); D["dirty"] = true; D.wake(); await wait(200); };
  const before = { ...D.counts };
  await frame(out + "cached.png");
  const s0 = D.counts.screen;
  D.fullFrames = true;
  D.post.baked = false;
  await frame(out + "full.png");
  check("the comparison frames took both paths", s0 > before.screen && D.counts.full > before.full, `screen +${s0 - before.screen}, full +${D.counts.full - before.full}`);
  D.fullFrames = false;
  D.post.grain = grain;
  pet.update = update;

  // the light off: it settles, sleeps, and stops drawing entirely
  D.setKey("c", "test", true); await wait(120); D.setKey("c", "test", false);
  check("light off", !pet.debug.care.lights);
  for (let i = 0; i < 60 && !pet.frozen; i++) await wait(1000);
  check("asleep and frozen once nobody is about", pet.frozen);
  const fz = P.frames, tz = D.counts.ticks;
  const energy0 = pet.debug.care.energy;
  await wait(8000);
  check("frozen: no frames, no ticks", P.frames === fz && D.counts.ticks - tz <= 1, `frames +${P.frames - fz}, ticks +${D.counts.ticks - tz}`);
  // a touch wakes it to full rate; the frozen time counts (asleep, energy comes back)
  const s = D.where(-2.75, 0.4, 1.0);
  D.input("move", s.x, s.y, 0);
  await wait(300);
  check("a touch thaws it", !pet.frozen && !pet.dozing);
  check("the frozen time was counted", pet.debug.care.energy > energy0, `energy ${energy0.toFixed(4)} → ${pet.debug.care.energy.toFixed(4)}`);
  D.setKey("c", "test", true); await wait(120); D.setKey("c", "test", false);
  await wait(1500);
  check("light on again", pet.debug.care.lights && !pet.frozen);
  console.log(`[rest] ${failed ? "FAILED" : "all ok"}`);
  P.sys.exit(failed ? 1 : 0);
})().catch((e) => { console.error("[rest] crashed:", e?.stack ?? e); __native.sys.exit(1); });
