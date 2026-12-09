// Blast: from Drift, B: the drifting icons fly into a grid and pour into one heap; the pointer wades
// through it (it pokes the icons), then clicks into it: the blast. When they have rained down, a
// click into the icons on the floor sets off another one there. Then the pointer leaves: they are
// gathered into a heap again, and it goes off by itself (the screensaver's cycle). Seeded.
(async () => {
  hookSounds();
  const R = await ready();
  await wait(4200); // the opening, not recorded
  startRecording();
  R.demoCursor(true);
  const b = R.modes.blast;
  b.seed = 7;
  R.switchTo("blast");
  const W = R.stage.W, H = R.stage.H;
  while (b.phase !== "settle" && b.phase !== "still") await wait(FRAME);
  await wait(400);
  // wade through the heap: the icons it touches are shoved along
  R.emit({ kind: "move", x: W * 0.12, y: H * 0.74 });
  await glide(R, { x: W * 0.36, y: H * 0.8 }, 700);
  await glide(R, { x: W * 0.64, y: H * 0.76 }, 900);
  await wait(500);
  // a click into the heap's core
  const core = screenOf(R, b.heapCore());
  await glide(R, core, 600);
  await wait(250);
  await click(R, core.x, core.y);
  await glide(R, { x: W * 0.8, y: H * 0.3 }, 900);
  await wait(3600);
  // a click into the icons on the floor, left of the middle
  await glide(R, { x: W * 0.3, y: H * 0.92 }, 800);
  await wait(200);
  await click(R, W * 0.3, H * 0.92);
  await wait(400);
  await glide(R, { x: W * 0.55, y: H * 0.25 }, 700);
  R.emit({ kind: "leave" });
  // gathered into a heap again; it goes off by itself
  while (b.blasts < 3) await wait(FRAME);
  await wait(4000);
  finish();
})();
