// Bake the environment lite uses: three's PMREMGenerator.fromScene(RoomEnvironment) — the very
// texture the three.js helmet renders with — read back from the GPU into a lite PMREM file.
//   target/release/helmet-three --headless 64x64@1 --resources out/helmet-three --test examples/helmet-three/tools/bake-env.js
(async () => {
  await globalThis.__helmet_boot;
  const T = globalThis.__helmet_test;
  const buf = await T.bakeEnvironment();
  const out = "examples/helmet/assets/studio.pmrem";
  console.log(`[bake] ${out}: ${buf.byteLength} bytes, ${__native.sys.writeFile(out, buf) ? "written" : "FAILED"}`);
  T.exit(0);
})().catch((e) => { console.error("[bake] failed:", e?.stack ?? e); __native.sys.exit(1); });
