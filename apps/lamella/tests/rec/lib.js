// Shared by the recording scripts (tools/record.mjs prepends it). The take itself lives in the app
// (`--scene launch`, app/launch.ts): it starts writing frames on its first frame and quits at its end,
// so the same choreography plays windowed (screen-recorded live) and headless (this recording).
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function ready() {
  await globalThis.__lamella_boot;
  return globalThis.__lamella;
}
