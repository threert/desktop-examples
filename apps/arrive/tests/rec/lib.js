// Shared by the recording scripts (tools/record.mjs prepends it). The take itself is the app's own
// (--scene launch): it starts writing frames at its start and quits at its end.
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function ready() { await globalThis.__arrive_boot; return globalThis.__arrive; }
