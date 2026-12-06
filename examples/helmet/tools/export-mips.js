// Export the helmet's texture mip chains (as built on the GPU, identical to three's) to
// /tmp/helmet-mips/<image>-<srgb|linear>/L<level>.rgba + manifest.json, for tools/astc-pack.py.
//   target/release/helmet --headless 64x64@1 --resources out/helmet --test examples/helmet/tools/export-mips.js
(async () => {
  await globalThis.__helmet_boot;
  const T = globalThis.__helmet_test;
  const maps = await T.exportTextures();
  const manifest = [];
  for (const m of maps) {
    const dir = `/tmp/helmet-mips/${m.image}-${m.srgb ? "srgb" : "linear"}`;
    m.levels.forEach((l, i) => __native.sys.writeFile(`${dir}/L${i}.rgba`, l.bytes.buffer));
    manifest.push({ image: m.image, srgb: m.srgb, dir, levels: m.levels.map((l) => [l.width, l.height]) });
  }
  __native.sys.writeFile("/tmp/helmet-mips/manifest.json", new TextEncoder().encode(JSON.stringify(manifest, null, 1)).buffer);
  console.log(`[export] ${maps.length} textures, ${manifest.reduce((n, m) => n + m.levels.length, 0)} levels`);
  T.exit(0);
})().catch((e) => { console.error("[export] failed:", e?.stack ?? e); __native.sys.exit(1); });
