// The launch film's take T1, 35 s: the desktop, the film forming over it, draining, stirred twice by
// the pointer, thinning to gold and black, burst by a click, the desktop again. Record with
//   apps/lamella/tools/desk.sh /tmp/lamella-desk Sonoma 2400x1559
//   node tools/record.mjs lamella --scene launch --resources /tmp/lamella-desk --size 1536x998@1.25
(async () => {
  const L = await ready();
  for (let s = 5; s <= 35; s += 5) {
    while (performance.now() / 1000 < s) await wait(250);
    console.log(`[rec] ${s} s: ${L.phase}, ${L.frames} frames`);
  }
})();
