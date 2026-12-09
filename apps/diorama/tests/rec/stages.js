// Diorama, the demo stages (made up, not anyone's photos), ≈29 s:
//   look around a stage → a lamp through the scene → step closer → travel to the next stage →
//   a Live stage moving → step back to the row and into another stage.
(async () => {
  const D = await ready(0);
  D.state.hintUntil = 0;
  // the first stage's Live motion is for later in the clip
  const s0 = D.slots.find((s) => s.k === 0);
  if (s0) s0.livePlayed = true;
  // start from the middle, at rest
  D.emit({ kind: "move", x: W() / 2, y: H() * 0.5 });
  await wait(1200);
  startRecording();

  // 1. look around: the background slides behind the window, the person stays put
  await wait(500);
  await look(D, -2.0, 0.7, 2300);
  await look(D, 2.0, -0.6, 3000);
  await look(D, 0, 0, 1400);

  // 2. a lamp: drag it across the stage (the room dims, a warm rim on the figure)
  D.emit({ kind: "move", x: W() * 0.72, y: H() * 0.24 });
  await drag(D, [[0.62, 0.3, 300], [0.3, 0.36, 1800], [0.55, 0.22, 1200]]);
  await wait(500);
  key(D, "l");
  await wait(600);

  // 3. step closer: the background falls out of focus, the pointer pans
  D.setZoom(1.7);
  await glide(D, 0.62, 0.45, 1300);
  await glide(D, 0.42, 0.52, 1100);
  D.setZoom(1);
  await glide(D, 0.5, 0.5, 900);

  // 4. travel to the next stage (a camera move, not a cut), look around it
  key(D, "ArrowRight");
  await wait(1300);
  await look(D, -1.6, 0.5, 1500);
  await look(D, 0.2, 0, 1000);

  // 5. on to a Live stage: its moment plays inside the diorama
  key(D, "ArrowRight");
  await wait(3900);

  // 6. step back to the whole row, glide along it, and into another stage
  key(D, "ArrowDown");
  await wait(1500);
  key(D, "ArrowRight");
  await wait(1300);
  key(D, "ArrowUp");
  await look(D, 0.9, 0.3, 2100);
  await look(D, 0.3, 0.1, 1400);
  await wait(500);
  finish();
})().catch((e) => { console.log(`[rec] FAIL ${e && e.stack || e}`); __native.sys.exit(1); });
