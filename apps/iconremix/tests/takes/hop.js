// Take T4 (launch MV): Hop, ~20 s (--mode hop): the platformer whose ground is your apps, played by
// an autopilot that reads the level (the one tests/rec/hop.js uses): run right, jump walls, gaps and
// stars, ride the moving platform, bounce off the Games block, and jump into the Trash.
(async () => {
  const R = await remix();
  action();
  if (R.mode !== "hop") R.switchTo("hop");
  const hop = R.modes.hop;
  const solid = (c, r) => { const b = hop.blocks.get(`${c},${r}`); return !!b && !b.fallen; };
  let jumpUntil = -1;
  // real key events (the app's idle timer and the game see a player), sent only on change
  const down = new Set();
  const press = (keys, on) => {
    for (const key of keys) {
      if (on === down.has(key)) continue;
      if (on) down.add(key); else down.delete(key);
      R.emit(on ? { kind: "key", key, text: key === " " ? " " : "", mods: 0, repeat: false } : { kind: "keyup", key, mods: 0 });
    }
  };
  // the game's own constants (app/hop.ts): a jump planner simulates the arc for a few hold
  // times and picks the shortest that lands on ground ahead (a tap for one step, a full press for
  // a high ledge or a wide pit)
  const G = 42, MAX_FALL = 22, RUN = 7.4, AIR = 34, JUMP = 15.4, HW = 0.3, HH = 0.42;
  const hits = (x, y) => {
    const c0 = Math.floor(x - HW + 0.5), c1 = Math.floor(x + HW + 0.5 - 1e-6);
    const r0 = Math.floor(y - HH + 0.5), r1 = Math.floor(y + HH + 0.5 - 1e-6);
    for (let c = c0; c <= c1; c++) for (let r = r0; r <= r1; r++) if (solid(c, r)) return true;
    return false;
  };
  const plan = (p) => {
    for (const hold of [0.06, 0.1, 0.14, 0.19, 0.25, 0.33]) {
      let x = p.x, y = p.y, vx = Math.max(p.vx, 5), vy = JUMP, t = 0;
      const dt = 1 / 120;
      for (let i = 0; i < 300; i++) {
        t += dt;
        vx = Math.min(RUN, vx + AIR * dt);
        if (t > hold && vy > 4) vy *= Math.pow(0.0008, dt);
        vy = Math.max(-MAX_FALL, vy - G * dt);
        if (hits(x + vx * dt, y)) break; // into a wall: not this one
        x += vx * dt;
        const ny = y + vy * dt;
        if (hits(x, ny)) {
          if (vy > 0) { vy = 0; continue; }
          if (x > p.x + 1.2) return hold; // landed, ahead
          break;
        }
        y = ny;
        if (y < p.y - 7) break;
      }
    }
    return 0.33;
  };
  await wait(1300);
  const t0 = performance.now();
  while (hop.won < 0 && performance.now() - t0 < 90000) {
    const p = hop.p, now = performance.now();
    if (jumpUntil > 0 && now > jumpUntil) { press([" "], false); jumpUntil = -1; }
    if (hop.dead >= 0) { press(["ArrowRight"], false); await wait(FRAME); continue; }
    const c = Math.round(p.x);
    let run = true, jump = false, back = false;
    if (p.standing) {
      // riding the platform: stay near its middle, leave at the far end
      const m = p.standing;
      run = p.x < m.x + 0.4;
      if (m.x >= m.x1 - 0.35 || solid(c + 1, Math.round(p.y - 0.92))) { run = true; jump = true; }
    } else if (p.ground) {
      const row = Math.round(p.y - 0.92);
      const wall = solid(c + 1, row + 1) || solid(c + 1, row + 2);
      const gap = ![0, 1, 2, 3].some((d) => solid(c + 1, row - d));
      const mover = hop.movers.find((m) => m.x0 - 3 < c + 1 && m.x0 > c - 2);
      if (gap && mover) {
        // wait at the edge for the platform to come close
        const near = mover.x - mover.w / 2 <= c + 1.6 && mover.dx <= 0.004;
        if (!near) run = p.x < c - 0.15; else if (p.x > c - 0.35) jump = true;
      } else if (gap) {
        jump = p.x > c + 0.05;
      } else if (wall && solid(c + 1, row + 3)) {
        // too tall to jump: go back to the bounce block before it
        const bb = [c, c - 1, c - 2, c - 3].find((x) => hop.blocks.get(`${x},${row}`)?.kind === "bounce");
        if (bb !== undefined) { run = false; back = true; } else jump = p.x > c - 0.25;
      } else if (wall) {
        jump = p.x > c - 0.25;
      } else {
        // a star overhead just ahead
        jump = hop.coins.some((s) => !s.taken && s.x - p.x > 0.4 && s.x - p.x < 1.6 && s.y - p.y > 0.9 && s.y - p.y < 2.6);
      }
    }
    press(["ArrowRight"], run && !back);
    press(["ArrowLeft"], back);
    if (jump && jumpUntil < 0 && (p.ground || p.standing)) {
      const hold = p.standing || hop.movers.some((m) => m.x0 - 3 < c + 1 && m.x0 > c - 2) ? 0.33 : plan(p);
      press([" "], true);
      jumpUntil = now + hold * 1000;
    }
    await wait(FRAME);
  }
  press(["ArrowRight"], false);
  press(["ArrowLeft"], false);
  console.log(`[take] hop: ${hop.won >= 0 ? "won" : "did not finish"} at x=${hop.p.x.toFixed(1)}, stars ${hop.stars}/${hop.coins.length}, mode ${R.mode}`);
  mark(`hop: ${hop.won >= 0 ? "won" : "did not finish"}`);
  await wait(3000);
  await cut();
})().catch(fail);
