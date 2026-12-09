// --test script: exercise every ThreeRT.os.photos call against the real library and time it.
//   open -W -n out/Myriad.app --stdout log --stderr log --args --headless 640x400@2 --test $PWD/tools/photos-api-check.js
// Prints one line per call (counts and milliseconds only: no photo content leaves the app).
(async () => {
  const p = ThreeRT.os.photos;
  const now = () => performance.now();
  const say = (s) => console.log("[check] " + s);
  const time = async (name, f) => {
    const t = now();
    try {
      const r = await f();
      say(`${name}: ${(now() - t).toFixed(0)} ms`);
      return r;
    } catch (e) {
      say(`${name}: FAILED ${e && e.message}`);
      return null;
    }
  };
  say("access " + p.access());
  const lib = await time("library", () => p.library());
  if (!lib) return __native.sys.exit(1);
  say(`library: ${lib.count} assets, native ${lib.elapsed.toFixed(0)} ms, located ${lib.select({ located: true }).length}, portrait ${lib.select({ with: ["portrait"] }).length}, live ${lib.select({ with: ["live"] }).length}, screenshots ${lib.select({ with: ["screenshot"] }).length}`);
  const albums = await time("albums", () => p.albums());
  if (albums) say(`albums: ${albums.length} (${albums.filter((a) => a.kind === "album").length} yours, ${albums.filter((a) => a.kind === "smart").length} smart)`);
  const photos = lib.select({ without: ["video", "screenshot"] });
  const last = (n) => photos.slice(Math.max(0, photos.length - n));
  for (const [n, cell] of [[256, 64], [1024, 64], [4096, 32], [4096, 64]]) {
    const a = await time(`atlas ${n} x ${cell}px`, () => p.atlas(last(n), { cell }));
    if (a) say(`  -> ${a.image.width}x${a.image.height}, missing ${a.missing.size}`);
  }
  // every photo at 16 px: the whole library as one texture
  const all = await time(`atlas ALL ${photos.length} x 16px`, () => p.atlas(photos, { cell: 16, cols: 256 }));
  if (all) say(`  -> ${all.image.width}x${all.image.height}, missing ${all.missing.size}`);
  const i = photos[photos.length - 1];
  const img = await time("image 2048 (newest)", () => p.image(i, { maxSize: 2048 }));
  if (img) say(`  -> ${img.width}x${img.height}`);
  const old = photos[Math.floor(photos.length * 0.3)];
  let ticks = 0, lastP = 0;
  const img2 = await time("image 4096 (older, may download)", () => p.image(old, { maxSize: 4096, onProgress: (f) => { ticks++; lastP = f; } }));
  if (img2) say(`  -> ${img2.width}x${img2.height}, progress events ${ticks} (last ${lastP.toFixed(2)})`);
  await time("thumbnail 256", () => p.thumbnail(i));
  const portraits = lib.select({ with: ["portrait"] });
  if (portraits.length) {
    const d = await time("depth + person/sky mattes (newest portrait)", () => p.depth(portraits[portraits.length - 1], { mattes: ["person", "sky", "hair"] }));
    if (d) say(`  -> ${d.width}x${d.height} ${d.kind} (photo ${d.photoWidth}x${d.photoHeight}), available [${d.available}], got [${Object.keys(d.mattes).map((k) => `${k} ${d.mattes[k].width}x${d.mattes[k].height}`)}]`);
    const d2 = await time("depth (older portrait)", () => p.depth(portraits[Math.floor(portraits.length / 3)]));
    if (d2) say(`  -> ${d2.width}x${d2.height}`);
  }
  const lives = lib.select({ with: ["live"] });
  if (lives.length) {
    const f = await time("live frames 512px @15", () => p.live(lives[lives.length - 1], { maxSize: 512, fps: 15 }));
    if (f) say(`  -> ${f.frames.length} frames ${f.frames[0].width}x${f.frames[0].height}, ${f.duration.toFixed(2)} s, still ${f.still}`);
  }
  const videos = lib.select({ with: ["video"] });
  if (videos.length) {
    const f = await time("video frames 512px @10, 20", () => p.video(videos[videos.length - 1], { maxSize: 512, fps: 10, maxFrames: 20 }));
    if (f) say(`  -> ${f.frames.length} frames ${f.frames[0].width}x${f.frames[0].height}, ${f.duration.toFixed(1)} s`);
  }
  const m = await time("metadata (newest)", () => p.metadata(i));
  if (m) say(`  -> keys ${Object.keys(m).join(",")}`);
  const sample = last(64);
  const an = await time("analyze 64 (all features)", () => p.analyze(sample, { features: ["labels", "aesthetics", "featurePrint", "faces", "color", "saliency", "horizon"] }));
  if (an) {
    const ok = an.ok.reduce((s, v) => s + v, 0);
    const aes = Array.from(an.aesthetics).filter((v) => v === v);
    say(`  -> ok ${ok}/${an.count}, featurePrint dim ${an.featurePrint.dim}, aesthetics avg ${(aes.reduce((s, v) => s + v, 0) / Math.max(1, aes.length)).toFixed(2)}, utility ${an.utility.reduce((s, v) => s + v, 0)}, faces>0 ${Array.from(an.faces).filter((v) => v > 0).length}, labelled ${an.labels.filter((l) => l.length).length}`);
  }
  await time("analyze 256 (color only)", () => p.analyze(last(256), { features: ["color"] }));
  await time("analyze 256 (featurePrint only)", () => p.analyze(last(256), { features: ["featurePrint"] }));
  say("done");
  __native.sys.exit(0);
})().catch((e) => { console.log("[check] crashed " + e); __native.sys.exit(1); });
