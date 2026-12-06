// The agent: a yellow box robot at its desk. One rounded block is head and body; a black visor
// is its screen (the face is drawn on a canvas only when the expression changes), two black
// rails on top, bolts for ears, blocky arms with stacked-slab hands on the keyboard.
import * as THREE from "three/webgpu";
import { C, canvasTexture, cyl, damp, pickable, rbox, std } from "./kit.ts";
import { ROOM_FY } from "./room.ts";

export type Mood =
  | "idle" | "sleep" | "listen" | "think" | "work" | "write" | "talk" | "happy" | "alert" | "error" | "hello" | "dnd";

export interface Face {
  shape: "rect" | "arc" | "circle" | "x" | "line" | "bang" | "heart" | "dash";
  look: number;   // -1 left .. 1 right
  up: number;     // -1 down .. 1 up
  blink: number;  // 0 open .. 1 closed
  dots: number;   // thinking dots (0 = none)
  dim: boolean;
}

export interface Robot {
  group: THREE.Group;
  head: THREE.Group;
  mood: Mood;
  setMood(m: Mood): void;
  /** advance; returns true while something is still moving */
  update(t: number, dt: number): boolean;
  blink(): void;
  glance(dir: number): void;
  bounce(): void;
  talkLevel: number;
  face: Face;
  /** while still: the time (s) the next scheduled motion starts, or 0 */
  nextAt: number;
}

let faceBg: OffscreenCanvas | null = null;
function faceBackground(w: number, h: number): OffscreenCanvas {
  // the screen's static layer (dark glass + pixel grid), drawn once
  if (faceBg) return faceBg;
  faceBg = new OffscreenCanvas(w, h);
  const g = faceBg.getContext("2d") as unknown as CanvasRenderingContext2D;
  g.fillStyle = "#0a120e";
  g.fillRect(0, 0, w, h);
  g.fillStyle = "rgba(80,255,150,0.05)";
  for (let x = 0; x < w; x += 6) g.fillRect(x, 0, 1, h);
  for (let y = 0; y < h; y += 6) g.fillRect(0, y, w, 1);
  return faceBg;
}

function drawFace(g: CanvasRenderingContext2D, w: number, h: number, f: Face, t: number) {
  g.drawImage(faceBackground(w, h) as unknown as CanvasImageSource, 0, 0);
  if (f.dim) { g.fillStyle = "rgba(0,0,0,0.5)"; g.fillRect(0, 0, w, h); }
  const col = f.shape === "x" ? "#ff5a4e" : f.shape === "bang" ? "#ffc94a" : f.dim ? "#1d6b40" : "#4cf28c";
  g.fillStyle = col;
  g.strokeStyle = col;
  g.lineCap = "round";
  g.lineJoin = "round";
  const cx = w / 2 + f.look * 26, cy = h / 2 - f.up * 14;
  const sep = 62;
  const eyes = [cx - sep / 2, cx + sep / 2];
  const open = 1 - f.blink;
  for (const ex of eyes) {
    switch (f.shape) {
      case "rect": {
        const ew = 30, eh = Math.max(4, 42 * open);
        g.beginPath(); g.roundRect(ex - ew / 2, cy - eh / 2, ew, eh, 8); g.fill();
        if (open > 0.6) { g.fillStyle = "rgba(255,255,255,0.55)"; g.fillRect(ex - ew / 2 + 6, cy - eh / 2 + 6, 6, 8); g.fillStyle = col; }
        break;
      }
      case "circle": {
        const rr = 20 * Math.max(0.15, open);
        g.beginPath(); g.ellipse(ex, cy, 20, rr, 0, 0, Math.PI * 2); g.fill();
        g.fillStyle = "#0a120e"; g.beginPath(); g.arc(ex + f.look * 4, cy, 7 * Math.max(0.2, open), 0, Math.PI * 2); g.fill(); g.fillStyle = col;
        break;
      }
      case "arc":
        g.lineWidth = 9;
        g.beginPath(); g.arc(ex, cy + 10, 17, Math.PI * 1.1, Math.PI * 1.9); g.stroke();
        break;
      case "line":
      case "dash":
        g.lineWidth = 8;
        g.beginPath(); g.moveTo(ex - 16, cy + 4); g.lineTo(ex + 16, cy + 4); g.stroke();
        break;
      case "x":
        g.lineWidth = 8;
        g.beginPath(); g.moveTo(ex - 13, cy - 13); g.lineTo(ex + 13, cy + 13); g.moveTo(ex + 13, cy - 13); g.lineTo(ex - 13, cy + 13); g.stroke();
        break;
      case "bang":
        g.beginPath(); g.roundRect(ex - 6, cy - 24, 12, 30, 5); g.fill();
        g.beginPath(); g.arc(ex, cy + 17, 6, 0, Math.PI * 2); g.fill();
        break;
      case "heart": {
        const s = 1.1;
        g.beginPath();
        g.moveTo(ex, cy + 16 * s);
        g.bezierCurveTo(ex - 26 * s, cy - 2 * s, ex - 12 * s, cy - 22 * s, ex, cy - 9 * s);
        g.bezierCurveTo(ex + 12 * s, cy - 22 * s, ex + 26 * s, cy - 2 * s, ex, cy + 16 * s);
        g.fill();
        break;
      }
    }
  }
  if (f.dots > 0) {
    for (let i = 0; i < 3; i++) {
      const on = Math.floor(t * 3) % 3 >= i;
      g.globalAlpha = on ? 1 : 0.25;
      g.beginPath(); g.arc(w - 34 + i * 11, 20, 4, 0, Math.PI * 2); g.fill();
    }
    g.globalAlpha = 1;
  }
  if (f.shape === "dash" && f.dim) {
    g.font = "700 22px sans-serif"; g.fillStyle = "#2a8a55"; g.fillText("z", w - 38, 30);
  }
  // glass glare
  g.fillStyle = "rgba(255,255,255,0.06)";
  g.beginPath(); g.moveTo(0, 0); g.lineTo(w * 0.42, 0); g.lineTo(0, h * 0.8); g.closePath(); g.fill();
}

const MOOD_FACE: Record<Mood, Partial<Face>> = {
  idle: { shape: "rect", up: 0, dots: 0, dim: false },
  sleep: { shape: "dash", up: -0.3, dots: 0, dim: true },
  dnd: { shape: "dash", up: -0.3, dots: 0, dim: true },
  listen: { shape: "circle", up: 0.15, dots: 0, dim: false },
  think: { shape: "rect", up: 0.55, dots: 1, dim: false },
  work: { shape: "rect", up: -0.55, dots: 0, dim: false },
  write: { shape: "rect", up: -0.35, dots: 0, dim: false },
  talk: { shape: "rect", up: 0.1, dots: 0, dim: false },
  happy: { shape: "arc", up: 0, dots: 0, dim: false },
  hello: { shape: "heart", up: 0, dots: 0, dim: false },
  alert: { shape: "bang", up: 0, dots: 0, dim: false },
  error: { shape: "x", up: 0, dots: 0, dim: false },
};

/** height of the block's underside above the floor: the arms then rest on the desk */
export const SEAT = 5.2;

export function buildRobot(): Robot {
  const group = new THREE.Group();
  group.position.set(-0.6, ROOM_FY, 1.9);
  group.scale.setScalar(1.05);
  const yellow = new THREE.MeshPhysicalMaterial({ color: C.yellow, roughness: 0.55, metalness: 0.0, clearcoat: 0.25, clearcoatRoughness: 0.5 });
  const black = std(C.black, 0.45, 0.25);

  // its own office chair: five-star base on casters, gas lift, seat, backrest
  const chairMat = std(0x37404c, 0.55, 0.15);
  const metal = std(0xa7b0ba, 0.3, 0.85);
  const seat = rbox(4.7, 0.55, 4.5, 0.25, chairMat, 2);
  seat.position.y = SEAT - 0.3;
  group.add(seat);
  const back = rbox(4.3, 3.3, 0.55, 0.3, chairMat, 2);
  back.position.set(0, SEAT + 2.0, -2.85);
  back.rotation.x = -0.08;
  group.add(back);
  const spine = rbox(0.6, 2.2, 0.4, 0.15, metal, 1);
  spine.position.set(0, SEAT + 0.45, -2.55);
  group.add(spine);
  const lift = cyl(0.32, 0.32, SEAT - 1.0, metal, 14);
  lift.position.y = 0.45 + (SEAT - 1.0) / 2;
  group.add(lift);
  for (let k = 0; k < 5; k++) {
    const a = (k / 5) * Math.PI * 2 + 0.3;
    const leg = rbox(0.45, 0.32, 2.3, 0.12, metal, 1);
    leg.position.set(Math.sin(a) * 1.15, 0.55, Math.cos(a) * 1.15);
    leg.rotation.y = a;
    group.add(leg);
    const caster = new THREE.Mesh(new THREE.SphereGeometry(0.28, 12, 8), chairMat);
    caster.position.set(Math.sin(a) * 2.25, 0.28, Math.cos(a) * 2.25);
    group.add(caster);
  }

  // head = body
  const head = new THREE.Group();
  head.position.set(0, SEAT, 0);
  group.add(head);
  const HW = 5.4, HH = 5.1, HD = 4.9;
  const block = rbox(HW, HH, HD, 0.7, yellow, 4);
  block.position.y = HH / 2;
  head.add(block);
  // black visor bezel (a frame) on the upper front
  const frameShape = new THREE.Shape();
  const fw = 4.5, fh = 2.55, fr = 0.55;
  frameShape.moveTo(-fw / 2 + fr, -fh / 2);
  frameShape.absarc(fw / 2 - fr, -fh / 2 + fr, fr, -Math.PI / 2, 0, false);
  frameShape.absarc(fw / 2 - fr, fh / 2 - fr, fr, 0, Math.PI / 2, false);
  frameShape.absarc(-fw / 2 + fr, fh / 2 - fr, fr, Math.PI / 2, Math.PI, false);
  frameShape.absarc(-fw / 2 + fr, -fh / 2 + fr, fr, Math.PI, Math.PI * 1.5, false);
  const hole = new THREE.Path();
  const hw = 3.7, hh = 1.85, hr = 0.35;
  hole.moveTo(-hw / 2 + hr, -hh / 2);
  hole.absarc(hw / 2 - hr, -hh / 2 + hr, hr, -Math.PI / 2, 0, false);
  hole.absarc(hw / 2 - hr, hh / 2 - hr, hr, 0, Math.PI / 2, false);
  hole.absarc(-hw / 2 + hr, hh / 2 - hr, hr, Math.PI / 2, Math.PI, false);
  hole.absarc(-hw / 2 + hr, -hh / 2 + hr, hr, Math.PI, Math.PI * 1.5, false);
  frameShape.holes.push(hole);
  const frameGeo = new THREE.ExtrudeGeometry(frameShape, { depth: 0.45, bevelEnabled: true, bevelSize: 0.08, bevelThickness: 0.08, bevelSegments: 2, curveSegments: 6 });
  const frame = new THREE.Mesh(frameGeo, black);
  frame.position.set(0, HH * 0.6, HD / 2 - 0.12);
  frame.castShadow = true;
  head.add(frame);
  const face: Face = { shape: "rect", look: 0, up: 0, blink: 0, dots: 0, dim: false };
  let faceT = 0;
  const faceTex = canvasTexture(256, 128, (g, w, h) => drawFace(g, w, h, face, faceT));
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(hw, hh), new THREE.MeshBasicMaterial({ map: faceTex }));
  screen.position.set(0, HH * 0.6, HD / 2 + 0.12);
  head.add(screen);
  // mouth slit
  const mouth = rbox(1.7, 0.2, 0.16, 0.08, black, 1);
  mouth.position.set(0, HH * 0.24, HD / 2 + 0.02);
  head.add(mouth);
  // rails on top
  for (const sx of [-1, 1]) {
    const rail = rbox(0.62, 0.55, HD - 0.4, 0.2, black, 2);
    rail.position.set(sx * 1.35, HH + 0.18, 0);
    head.add(rail);
  }
  // ear bolts
  for (const sx of [-1, 1]) {
    const bolt = cyl(0.78, 0.78, 0.5, black, 22);
    bolt.rotation.z = Math.PI / 2;
    bolt.position.set(sx * (HW / 2 + 0.18), HH * 0.45, 0.2);
    head.add(bolt);
  }
  // vents on the side
  for (const sx of [-1, 1]) for (let i = 0; i < 3; i++) {
    const v = rbox(0.06, 0.14, 1.4, 0.03, black, 1);
    v.position.set(sx * (HW / 2 + 0.01), HH * 0.78 - i * 0.32, -1.2);
    head.add(v);
  }

  // arms: shoulder pivot at the bolt, upper arm down, forearm forward onto the desk
  const arms: { shoulder: THREE.Group; elbow: THREE.Group; hand: THREE.Group; side: number }[] = [];
  for (const sx of [-1, 1]) {
    const shoulder = new THREE.Group();
    shoulder.position.set(sx * (HW / 2 + 0.55), SEAT + HH * 0.45, 0.2);
    group.add(shoulder);
    const upper = rbox(1.15, 2.0, 1.15, 0.35, yellow, 2);
    upper.position.y = -0.9;
    shoulder.add(upper);
    const elbow = new THREE.Group();
    elbow.position.set(0, -1.75, 0);
    shoulder.add(elbow);
    const fore = rbox(1.1, 1.05, 3.4, 0.35, yellow, 2);
    fore.position.set(0, 0, 1.55);
    elbow.add(fore);
    const hand = new THREE.Group();
    hand.position.set(-sx * 0.25, -0.15, 3.45);
    elbow.add(hand);
    for (let i = 0; i < 3; i++) {
      const slab = rbox(1.45, 0.42, 1.05 - i * 0.12, 0.17, yellow, 2);
      slab.position.set(0, -0.2 + i * 0.4, i * 0.06);
      hand.add(slab);
    }
    const thumb = rbox(0.45, 0.45, 0.7, 0.16, yellow, 2);
    thumb.position.set(-sx * 0.75, 0.15, -0.15);
    hand.add(thumb);
    arms.push({ shoulder, elbow, hand, side: sx });
  }

  group.traverse((o) => pickable(o, "robot"));

  // ---- animation state
  let mood: Mood = "idle";
  let blinkT = -1, glanceAt = -1, glanceDir = 0, bounceT = -1, moodT = 0, lastT = 0;
  let lookCur = 0, upCur = 0, tilt = 0, turn = 0, nod = 0;
  let lastFaceKey = "";

  const robot: Robot = {
    group, head, face, talkLevel: 0, nextAt: 0,
    get mood() { return mood; },
    set mood(m: Mood) { mood = m; },
    setMood(m) { if (m !== mood) { mood = m; moodT = 0; } },
    blink() { blinkT = 0; },
    glance(dir) { glanceAt = lastT; glanceDir = dir; },
    bounce() { bounceT = 0; },
    update(t, dt) {
      moodT += dt;
      lastT = t;
      robot.nextAt = 0;
      let moving = false;
      const base = MOOD_FACE[mood];
      // targets
      let lookT = 0, upT = base.up ?? 0, tiltT = 0, turnT = 0, nodT = 0;
      if (glanceAt >= 0) {
        // look aside, hold (no frames while holding: the host sleeps), look back
        const held = t - glanceAt < 1.1;
        lookT = glanceDir * (held ? 1 : 0);
        turnT = glanceDir * 0.12 * (held ? 1 : 0);
        if (held) robot.nextAt = glanceAt + 1.1;
        else if (t - glanceAt > 2.2) glanceAt = -1;
      }
      if (mood === "think") { tiltT = 0.12; lookT = 0.4 * Math.sin(t * 0.8); moving = true; }
      if (mood === "listen") { tiltT = -0.1 + Math.sin(t * 1.3) * 0.03; turnT = -0.15; nodT = -0.05; moving = true; }
      if (mood === "work" || mood === "write") { nodT = 0.1; lookT = Math.floor(t * 0.7) % 3 === 0 ? -0.45 : 0.1; moving = true; }
      if (mood === "talk") { tiltT = Math.sin(t * 2.2) * 0.05; turnT = -0.12; moving = true; }
      if (mood === "sleep" || mood === "dnd") { nodT = 0.16; tiltT = 0.08; }
      if (mood === "alert") { turnT = -0.22; tiltT = Math.sin(t * 6) * 0.04; moving = true; }
      if (mood === "happy" || mood === "hello") { tiltT = Math.sin(t * 5) * 0.08; moving = moodT < 2.5; }
      lookCur = damp(lookCur, lookT, 9, dt);
      upCur = damp(upCur, upT, 9, dt);
      tilt = damp(tilt, tiltT, 6, dt);
      turn = damp(turn, turnT, 6, dt);
      nod = damp(nod, nodT, 6, dt);
      if (Math.abs(lookCur - lookT) + Math.abs(upCur - upT) + Math.abs(tilt - tiltT) + Math.abs(turn - turnT) + Math.abs(nod - nodT) > 0.004) moving = true;

      // breathing bob only while awake and animating (idle stays perfectly still: no frames)
      let bob = 0;
      if (bounceT >= 0) {
        bounceT += dt;
        bob = Math.sin(Math.min(1, bounceT / 0.45) * Math.PI) * 0.9;
        if (bounceT > 0.45) bounceT = -1; else moving = true;
      }
      head.position.y = SEAT + bob + (mood === "talk" ? Math.abs(Math.sin(t * 9)) * 0.08 * robot.talkLevel : 0);
      head.rotation.set(nod, turn, tilt);

      // arms
      const typing = mood === "work" || mood === "write";
      for (const a of arms) {
        let sh = 0, el = 0, handY = 0, shZ = 0;
        if (typing) {
          const ph = t * (mood === "write" ? 13 : 9) + (a.side > 0 ? Math.PI : 0);
          handY = Math.max(0, Math.sin(ph)) * 0.35;
          sh = -0.05 + Math.sin(ph) * 0.03;
        }
        if ((mood === "hello" || mood === "alert") && a.side > 0) {
          sh = -2.2; shZ = 0.35;
          el = -0.9 + Math.sin(t * 9) * 0.35;
        }
        if (mood === "listen" && a.side < 0) { sh = -0.5; el = -0.6; }
        a.shoulder.rotation.x = damp(a.shoulder.rotation.x, sh, 10, dt);
        a.shoulder.rotation.z = damp(a.shoulder.rotation.z, shZ * a.side, 10, dt);
        a.elbow.rotation.x = damp(a.elbow.rotation.x, el, 10, dt);
        a.hand.position.y = damp(a.hand.position.y, -0.15 + handY, 20, dt);
      }

      // face
      let blink = 0;
      if (blinkT >= 0) {
        blinkT += dt;
        blink = Math.sin(Math.min(1, blinkT / 0.16) * Math.PI);
        if (blinkT > 0.16) blinkT = -1; else moving = true;
      }
      face.shape = base.shape ?? "rect";
      face.dots = base.dots ?? 0;
      face.dim = base.dim ?? false;
      face.look = lookCur;
      face.up = upCur;
      face.blink = mood === "sleep" || mood === "dnd" ? 0 : blink;
      faceT = t;
      const q = (v: number, step: number) => Math.round(v / step) * step;
      face.look = q(face.look, 0.08); face.up = q(face.up, 0.08); face.blink = q(face.blink, 0.2);
      const key = `${face.shape}|${face.look.toFixed(2)}|${face.up.toFixed(2)}|${face.blink.toFixed(1)}|${face.dots ? Math.floor(t * 3) % 3 : 0}|${face.dim}`;
      if (key !== lastFaceKey) { lastFaceKey = key; faceTex.redraw(); }

      // mouth
      const talk = mood === "talk" ? 0.25 + robot.talkLevel * (0.6 + 0.4 * Math.abs(Math.sin(t * 17))) : mood === "happy" || mood === "hello" ? 0.6 : mood === "error" ? 0.15 : 0;
      mouth.scale.y = damp(mouth.scale.y, 1 + talk * 4, 18, dt);
      mouth.scale.x = damp(mouth.scale.x, mood === "listen" ? 0.6 : 1, 10, dt);
      if (Math.abs(mouth.scale.y - (1 + talk * 4)) > 0.02) moving = true;
      return moving;
    },
  };
  return robot;
}
