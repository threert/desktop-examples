// The room inside the dome: tiled floor, plank-and-yellow walls, a filing cabinet with a CRT on
// top, a control console, the robot's desk, a wall keypad with a red handset, a plant and steps.
import * as THREE from "three/webgpu";
import { C, FONT, FONT_DISPLAY, FONT_MONO, box, canvasTexture, cyl, pickable, rbox, rng, std, type Ctx2D } from "./kit.ts";

export interface Room {
  group: THREE.Group;
  drawers: THREE.Group[];
  crt: { tex: ReturnType<typeof canvasTexture>; draw: (lines: string[], title: string, on: boolean) => void };
  leds: THREE.MeshStandardMaterial[];
  sign: THREE.MeshStandardMaterial;
  plant: THREE.Group;
  setPlant: (leaves: number) => void;
  lights: { interior: THREE.PointLight };
  sliders: THREE.Mesh[];
}

/** The room has a space of its own ("room space", cm): the floor is at y = ROOM_FY, the back wall
 *  at z = floor.z0, the right wall at x = floor.x1. The shell (the payphone) decides where this
 *  space sits inside it and at what scale. */
export const ROOM_FY = 3;
const FY = ROOM_FY;

export interface RoomOptions {
  /** floor extent; z0 is the back wall, x1 the right wall */
  floor: { x0: number; x1: number; z0: number; z1: number };
  /** wall heights above the floor */
  wallHeight: number;
  rightHeight: number;
  sign: string;
  /** the back wall's left edge, when the shell is narrower up there than the floor */
  wallX0?: number;
  /** the right wall's outline as [z, height] points, when the shell cuts it (a sloped front) */
  rightShape?: [number, number][];
}

export const DEFAULT_ROOM: RoomOptions = {
  floor: { x0: -13.4, x1: 12.65, z0: -5.95, z1: 12.2 },
  wallHeight: 18, rightHeight: 18, sign: "HOTLINE",
};

function floorTexture() {
  const r = rng(7);
  return canvasTexture(1024, 720, (g, w, h) => {
    const n = 12, m = Math.round(n * (h / w));
    const tw = w / n, th = h / m;
    g.fillStyle = "#f7e9b8";
    g.fillRect(0, 0, w, h);
    for (let j = 0; j < m; j++) {
      for (let i = 0; i < n; i++) {
        const k = r();
        let col = k < 0.5 ? "#f6d77e" : k < 0.8 ? "#f3cc6c" : "#f8dd8e";
        // a few coloured tiles near the front-left, like stickers left on the floor
        if (j >= m - 3 && i < 3 && r() < 0.5) col = ["#8fd3a0", "#f29a6b", "#f5b8c4"][Math.floor(r() * 3)];
        g.fillStyle = col;
        g.fillRect(i * tw + 2, j * th + 2, tw - 4, th - 4);
        g.fillStyle = "rgba(255,255,255,0.18)";
        g.fillRect(i * tw + 4, j * th + 4, tw - 8, 3);
      }
    }
    // a faint perspective guide, like a printed floor plan
    g.strokeStyle = "rgba(220,150,40,0.25)";
    g.lineWidth = 3;
    g.beginPath(); g.moveTo(w * 0.15, h); g.lineTo(w * 0.45, 0); g.stroke();
  });
}

function planks(g: Ctx2D, x: number, y: number, w: number, h: number, r: () => number) {
  const pw = 26;
  for (let px = x; px < x + w; px += pw) {
    const k = r();
    g.fillStyle = k < 0.33 ? "#7f2a22" : k < 0.66 ? "#742420" : "#8a3026";
    g.fillRect(px, y, pw, h);
    g.fillStyle = "rgba(0,0,0,0.35)";
    g.fillRect(px, y, 2, h);
    g.fillStyle = "rgba(255,180,160,0.08)";
    g.fillRect(px + 3, y, 3, h);
    // knots and grain
    g.strokeStyle = "rgba(40,6,6,0.25)";
    g.lineWidth = 1;
    for (let i = 0; i < 3; i++) {
      const gx = px + 6 + r() * (pw - 12);
      g.beginPath(); g.moveTo(gx, y); g.lineTo(gx + (r() - 0.5) * 4, y + h); g.stroke();
    }
  }
}

function wallTexture(lowerFrac: number) {
  const r = rng(11);
  return canvasTexture(1024, 1024, (g, w, h) => {
    const split = h * (1 - lowerFrac);
    g.fillStyle = "#f5d06a";
    g.fillRect(0, 0, w, split);
    // soft vignette and a subtle square pattern on the yellow
    const grad = g.createLinearGradient(0, 0, 0, split);
    grad.addColorStop(0, "rgba(255,240,190,0.35)");
    grad.addColorStop(1, "rgba(230,160,40,0.25)");
    g.fillStyle = grad;
    g.fillRect(0, 0, w, split);
    g.strokeStyle = "rgba(220,150,30,0.18)";
    g.lineWidth = 2;
    for (let y = split - 64; y > 0; y -= 64) { g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke(); }
    planks(g, 0, split, w, h - split, r);
    // chair rail
    g.fillStyle = "#5a1713";
    g.fillRect(0, split - 10, w, 14);
    g.fillStyle = "#c9572f";
    g.fillRect(0, split - 12, w, 4);
  });
}

function signTexture(word: string) {
  return canvasTexture(1024, 256, (g, w, h) => {
    g.clearRect(0, 0, w, h);
    g.font = `900 150px ${FONT_DISPLAY}`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.lineJoin = "round";
    g.lineWidth = 26;
    g.strokeStyle = "#2b1a10";
    g.strokeText(word, w / 2, h / 2 + 8);
    g.lineWidth = 10;
    g.strokeStyle = "#f2a33a";
    g.strokeText(word, w / 2, h / 2 + 8);
    const grad = g.createLinearGradient(0, h * 0.2, 0, h * 0.8);
    grad.addColorStop(0, "#fff2b0");
    grad.addColorStop(1, "#f7c443");
    g.fillStyle = grad;
    g.fillText(word, w / 2, h / 2 + 8);
  });
}

function posterTexture(lang: "zh" | "en") {
  return canvasTexture(256, 340, (g, w, h) => {
    g.fillStyle = "#fbf3df";
    g.fillRect(0, 0, w, h);
    g.strokeStyle = "#d2332f";
    g.lineWidth = 14;
    g.strokeRect(7, 7, w - 14, h - 14);
    g.fillStyle = "#d2332f";
    g.textAlign = "left";
    g.textBaseline = "alphabetic";
    if (lang === "zh") {
      g.font = `800 26px ${FONT}`;
      g.fillText("守则", 26, 58);
      g.font = `900 120px ${FONT_DISPLAY}`;
      g.fillText("1", 150, 120);
      g.font = `900 46px ${FONT}`;
      g.fillText("先读代码", 26, 200);
      g.fillText("再动手", 26, 258);
      g.font = `700 20px ${FONT}`;
      g.fillText("READ · THEN · WRITE", 26, 304);
    } else {
      g.font = `800 24px ${FONT}`;
      g.fillText("RULE", 26, 56);
      g.font = `900 120px ${FONT_DISPLAY}`;
      g.fillText("1", 150, 120);
      g.font = `900 40px ${FONT_DISPLAY}`;
      g.fillText("READ", 26, 186);
      g.fillText("BEFORE", 26, 232);
      g.fillText("YOU WRITE", 26, 278);
    }
    // a little worn: tape at the corners
    g.fillStyle = "rgba(240,230,180,0.8)";
    g.fillRect(-6, 4, 44, 16);
    g.fillRect(w - 38, h - 22, 44, 16);
  });
}

function stickerTexture() {
  return canvasTexture(256, 512, (g, w) => {
    g.clearRect(0, 0, w, 512);
    // smiley
    g.fillStyle = "#f4b62e"; g.beginPath(); g.arc(128, 96, 70, 0, Math.PI * 2); g.fill();
    g.strokeStyle = "#2b2118"; g.lineWidth = 8; g.stroke();
    g.fillStyle = "#2b2118";
    g.beginPath(); g.ellipse(104, 82, 9, 14, 0, 0, Math.PI * 2); g.fill();
    g.beginPath(); g.ellipse(152, 82, 9, 14, 0, 0, Math.PI * 2); g.fill();
    g.lineWidth = 9; g.lineCap = "round";
    g.beginPath(); g.arc(128, 104, 38, 0.2 * Math.PI, 0.8 * Math.PI); g.stroke();
    // green badge with a lightning bolt
    g.fillStyle = "#3fae6a"; g.beginPath(); g.arc(128, 262, 66, 0, Math.PI * 2); g.fill();
    g.strokeStyle = "#1d3a28"; g.lineWidth = 8; g.stroke();
    g.fillStyle = "#f3f7ea";
    g.beginPath(); g.moveTo(140, 214); g.lineTo(100, 272); g.lineTo(128, 272); g.lineTo(114, 314); g.lineTo(160, 248); g.lineTo(132, 248); g.closePath(); g.fill();
    // blue triangle
    g.fillStyle = "#4f6fe0";
    g.beginPath(); g.moveTo(92, 380); g.lineTo(92, 470); g.lineTo(170, 425); g.closePath(); g.fill();
  });
}

function consoleFaceTexture() {
  return canvasTexture(512, 256, (g, w, h) => {
    g.fillStyle = "#6f8ea7";
    g.fillRect(0, 0, w, h);
    g.fillStyle = "rgba(255,255,255,0.08)";
    g.fillRect(0, 0, w, 10);
    // LCD window (left) and speaker grid (right)
    g.fillStyle = "#26333d";
    g.beginPath(); g.roundRect(26, 30, 210, 70, 8); g.fill();
    g.fillStyle = "#3b5262";
    for (let i = 0; i < 5; i++) { g.fillRect(40 + i * 40, 44, 26, 42); }
    // knob dials
    for (let i = 0; i < 3; i++) {
      g.fillStyle = "#2e3e4b"; g.beginPath(); g.arc(300 + i * 62, 170, 24, 0, Math.PI * 2); g.fill();
    }
    // button grid
    g.fillStyle = "#2e3e4b";
    for (let j = 0; j < 3; j++) for (let i = 0; i < 5; i++) g.fillRect(30 + i * 34, 128 + j * 34, 26, 22);
    g.strokeStyle = "rgba(0,0,0,0.25)";
    g.lineWidth = 4;
    g.strokeRect(2, 2, w - 4, h - 4);
  });
}

function deskTopTexture() {
  return canvasTexture(512, 256, (g, w, h) => {
    g.fillStyle = "#6f8ea7";
    g.fillRect(0, 0, w, h);
    // slider slots
    for (let i = 0; i < 5; i++) {
      g.fillStyle = "#26333d";
      g.beginPath(); g.roundRect(30 + i * 46, 30, 16, 190, 8); g.fill();
    }
    // keypad
    g.fillStyle = "#dfe6ea";
    for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) {
      g.beginPath(); g.roundRect(300 + i * 48, 40 + j * 46, 38, 34, 6); g.fill();
    }
    g.fillStyle = "rgba(0,0,0,0.25)";
    for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) g.fillRect(300 + i * 48, 40 + j * 46 + 30, 38, 4);
  });
}

function keyboardTexture() {
  return canvasTexture(512, 192, (g, w, h) => {
    g.fillStyle = "#d9dcdf";
    g.fillRect(0, 0, w, h);
    g.fillStyle = "#ffffff";
    const rows = 4, cols = 12;
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const off = j % 2 ? 10 : 0;
      g.beginPath(); g.roundRect(14 + i * 40 + off, 14 + j * 42, 32, 32, 5); g.fill();
    }
    g.fillStyle = "rgba(0,0,0,0.12)";
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) g.fillRect(14 + i * 40 + (j % 2 ? 10 : 0), 14 + j * 42 + 29, 32, 3);
  });
}

function keypadTexture() {
  return canvasTexture(256, 320, (g, w, h) => {
    g.fillStyle = "#f2e6c9";
    g.beginPath(); g.roundRect(0, 0, w, h, 18); g.fill();
    g.fillStyle = "#2b2b31";
    for (let j = 0; j < 4; j++) for (let i = 0; i < 3; i++) {
      g.beginPath(); g.roundRect(36 + i * 66, 60 + j * 62, 50, 44, 8); g.fill();
    }
    g.fillStyle = "#f2e6c9";
    g.font = `700 26px ${FONT}`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    const keys = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "*", "0", "#"];
    keys.forEach((k, n) => g.fillText(k, 61 + (n % 3) * 66, 84 + Math.floor(n / 3) * 62));
    g.fillStyle = "#2b2b31";
    g.beginPath(); g.roundRect(36, 18, 182, 28, 6); g.fill();
    g.fillStyle = "#56e08a";
    g.font = `700 18px ${FONT_MONO}`;
    g.fillText("SPEED DIAL", 128, 33);
  });
}

export function buildRoom(lang: "zh" | "en", opts: RoomOptions = DEFAULT_ROOM): Room {
  const group = new THREE.Group();
  const r = rng(3);
  const { x0: X0, x1: X1, z0: Z0, z1: Z1 } = opts.floor;

  // ---- floor
  const floorTex = floorTexture();
  floorTex.wrapS = floorTex.wrapT = THREE.RepeatWrapping;
  floorTex.repeat.set((X1 - X0) / 26, (Z1 - Z0) / 18.2);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(X1 - X0, Z1 - Z0), std(0xffffff, 0.75, 0, { map: floorTex }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.set((X0 + X1) / 2, FY + 0.01, (Z0 + Z1) / 2);
  floor.receiveShadow = true;
  group.add(floor);

  // ---- back wall
  const WX0 = opts.wallX0 ?? X0;
  const back = new THREE.Mesh(new THREE.PlaneGeometry(X1 - WX0, opts.wallHeight), std(0xffffff, 0.85, 0, { map: wallTexture(0.34 * 18 / opts.wallHeight) }));
  back.position.set((WX0 + X1) / 2, FY + opts.wallHeight / 2, Z0);
  back.receiveShadow = true;
  group.add(back);

  // ---- right wall (inner face of the side panel)
  const rwH = opts.rightHeight;
  let rightGeo: THREE.BufferGeometry;
  if (opts.rightShape) {
    // outline in (z, h): rotated -90° about y, the wall's local +x runs along world +z
    const sh = new THREE.Shape(opts.rightShape.map(([z, h]) => new THREE.Vector2(z, h)));
    rightGeo = new THREE.ShapeGeometry(sh);
    rightGeo.computeBoundingBox();
    const bb = rightGeo.boundingBox!, pos = rightGeo.getAttribute("position");
    const uv = new Float32Array(pos.count * 2);
    for (let i = 0; i < pos.count; i++) { uv[i * 2] = (pos.getX(i) - bb.min.x) / (bb.max.x - bb.min.x); uv[i * 2 + 1] = (pos.getY(i) - bb.min.y) / (bb.max.y - bb.min.y); }
    rightGeo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  } else {
    rightGeo = new THREE.PlaneGeometry(Z1 - Z0, rwH);
    rightGeo.translate((Z0 + Z1) / 2, rwH / 2, 0);
  }
  const right = new THREE.Mesh(rightGeo, std(0xffffff, 0.85, 0, { map: wallTexture(0.32 * 18 / rwH) }));
  right.rotation.y = -Math.PI / 2;
  right.position.set(X1 - 0.01, FY, 0);
  right.receiveShadow = true;
  group.add(right);

  // ---- sign on the back wall
  const signMat = new THREE.MeshStandardMaterial({ map: signTexture(opts.sign), transparent: true, emissive: 0xffd36a, emissiveMap: null, emissiveIntensity: 0.0, roughness: 0.6 });
  signMat.emissiveMap = signMat.map;
  const sign = new THREE.Mesh(new THREE.PlaneGeometry(15, 3.75), signMat);
  sign.position.set(0, FY + opts.wallHeight - 2.4, Z0 + 0.05);
  group.add(sign);

  // ---- poster
  const poster = new THREE.Mesh(new THREE.PlaneGeometry(3.6, 4.8), std(0xffffff, 0.8, 0, { map: posterTexture(lang) }));
  poster.position.set(-3.4, FY + 12.6, Z0 + 0.06);
  poster.rotation.z = 0.03;
  pickable(poster, "poster");
  group.add(poster);

  // ---- filing cabinet + CRT
  const cab = new THREE.Group();
  cab.position.set(-9.3, FY, -2.4);
  const cabMat = std(C.cabinet, 0.42, 0.55);
  const W = 5.6, H = 9.0, D = 5.2;
  const shell = rbox(W, H, D, 0.25, cabMat, 2);
  shell.position.y = H / 2;
  pickable(shell, "cabinet");
  cab.add(shell);
  const stickers = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 5.2), new THREE.MeshStandardMaterial({ map: stickerTexture(), transparent: true, roughness: 0.5 }));
  stickers.rotation.y = -Math.PI / 2;
  stickers.position.set(-W / 2 - 0.01, H * 0.55, 0.2);
  pickable(stickers, "cabinet");
  cab.add(stickers);
  const drawers: THREE.Group[] = [];
  const drawerMat = std(0xc9ccd0, 0.38, 0.6);
  const chrome = std(C.chrome, 0.2, 1.0);
  for (let i = 0; i < 4; i++) {
    const dg = new THREE.Group();
    const dh = (H - 0.8) / 4;
    const front = rbox(W - 0.5, dh - 0.25, 0.5, 0.12, drawerMat, 2);
    dg.add(front);
    const tray = box(W - 0.9, dh - 0.6, D - 0.8, std(0x9ea3a8, 0.6, 0.3));
    tray.position.z = -(D - 0.8) / 2;
    dg.add(tray);
    const handle = rbox(1.8, 0.28, 0.35, 0.1, chrome, 2);
    handle.position.set(0, dh * 0.15, 0.4);
    dg.add(handle);
    const label = new THREE.Mesh(new THREE.PlaneGeometry(1.2, 0.5), std(0xf3ead2, 0.8));
    label.position.set(0, -dh * 0.18, 0.27);
    dg.add(label);
    dg.position.set(0, 0.4 + dh * (3 - i) + dh / 2, D / 2 + 0.02);
    dg.userData.closedZ = dg.position.z;
    dg.traverse((o) => pickable(o, `drawer:${i}`));
    cab.add(dg);
    drawers.push(dg);
  }
  // CRT on top, turned toward the room
  const crt = new THREE.Group();
  crt.position.set(0.3, H, 0.1);
  crt.rotation.y = 0.32;
  const crtBody = rbox(5.4, 4.3, 4.6, 0.45, std(C.charcoal, 0.45, 0.2), 3);
  crtBody.position.y = 2.25;
  crt.add(crtBody);
  const crtBack = rbox(4.0, 3.2, 2.2, 0.6, std(C.charcoal, 0.5, 0.2), 3);
  crtBack.position.set(0, 2.15, -2.9);
  crt.add(crtBack);
  const crtTex = canvasTexture(320, 240, () => {});
  const crtMat = new THREE.MeshBasicMaterial({ map: crtTex });
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(4.3, 3.2), crtMat);
  screen.position.set(0, 2.3, 2.32);
  crt.add(screen);
  const screenGlass = new THREE.Mesh(new THREE.PlaneGeometry(4.3, 3.2), new THREE.MeshPhysicalMaterial({ color: 0x000000, roughness: 0.08, transparent: true, opacity: 0.18, clearcoat: 1 }));
  screenGlass.position.set(0, 2.3, 2.34);
  crt.add(screenGlass);
  crt.traverse((o) => pickable(o, "crt"));
  cab.add(crt);
  group.add(cab);

  const drawCrt = (lines: string[], title: string, on: boolean) => {
    crtTex.redraw((g, w, h) => {
      g.fillStyle = on ? "#06140c" : "#0b0e0d";
      g.fillRect(0, 0, w, h);
      if (!on) return;
      g.fillStyle = "#43f08f";
      g.font = `700 17px ${FONT_MONO}`;
      g.textBaseline = "top";
      g.textAlign = "left";
      g.fillText(title, 12, 10);
      g.fillStyle = "rgba(67,240,143,0.35)";
      g.fillRect(12, 32, w - 24, 2);
      g.font = `15px ${FONT_MONO}`;
      const show = lines.slice(-9);
      show.forEach((l, i) => {
        g.fillStyle = i === show.length - 1 ? "#b9ffd6" : "#43f08f";
        let s = l;
        while (s.length > 2 && g.measureText(s).width > w - 24) s = s.slice(0, -2);
        g.fillText(s === l ? s : s + "…", 12, 42 + i * 21);
      });
      // scanlines
      g.fillStyle = "rgba(0,0,0,0.22)";
      for (let y = 0; y < h; y += 3) g.fillRect(0, y, w, 1);
    });
  };
  drawCrt([], "", false);

  // ---- console (back, right of centre)
  const con = new THREE.Group();
  con.position.set(6.0, FY, -3.7);
  const steel = std(C.steel, 0.55, 0.15);
  // lower desk with a sloped top: a side profile extruded across x
  const prof = new THREE.Shape();
  prof.moveTo(-2.2, 0); prof.lineTo(2.2, 0); prof.lineTo(2.2, 4.6); prof.lineTo(-1.0, 6.2); prof.lineTo(-2.2, 6.2); prof.closePath();
  const lowerGeo = new THREE.ExtrudeGeometry(prof, { depth: 10.4, bevelEnabled: true, bevelSize: 0.15, bevelThickness: 0.15, bevelSegments: 2 });
  lowerGeo.translate(0, 0, -5.2);
  const lower = new THREE.Mesh(lowerGeo, steel);
  lower.rotation.y = -Math.PI / 2; // profile's x → world z
  lower.castShadow = lower.receiveShadow = true;
  con.add(lower);
  // sloped panel art (sliders + keypad)
  const slope = new THREE.Mesh(new THREE.PlaneGeometry(10.2, Math.hypot(3.2, 1.6)), std(0xffffff, 0.6, 0.1, { map: deskTopTexture() }));
  slope.position.set(0, 5.4 + 0.02, 0.6);
  slope.rotation.x = -Math.atan2(3.2, 1.6);
  con.add(slope);
  // upright back panel
  const upright = rbox(10.4, 5.2, 1.6, 0.25, steel, 2);
  upright.position.set(0, 6.2 + 2.6, -1.4);
  con.add(upright);
  const face = new THREE.Mesh(new THREE.PlaneGeometry(10.0, 4.9), std(0xffffff, 0.55, 0.1, { map: consoleFaceTexture() }));
  face.position.set(0, 6.2 + 2.6, -0.59);
  con.add(face);
  // four green status blocks (emissive; the app drives them)
  const leds: THREE.MeshStandardMaterial[] = [];
  for (let i = 0; i < 4; i++) {
    const m = new THREE.MeshStandardMaterial({ color: 0x1c5c36, emissive: C.green, emissiveIntensity: 0.0, roughness: 0.3 });
    const b = box(1.0, 0.75, 0.25, m);
    b.position.set(-1.6 + i * 1.18 + 3.2, 6.2 + 3.9, -0.5);
    con.add(b);
    leds.push(m);
  }
  // knobs
  for (let i = 0; i < 3; i++) {
    const k = cyl(0.42, 0.48, 0.5, std(0xf3f1ea, 0.4), 20);
    k.rotation.x = Math.PI / 2;
    k.position.set(0.85 + i * 1.22, 6.2 + 1.55, -0.38);
    con.add(k);
  }
  const yb = cyl(0.42, 0.42, 0.4, std(0xf4c534, 0.4), 20); yb.rotation.x = Math.PI / 2; yb.position.set(4.1, 6.2 + 1.2, -0.42); con.add(yb);
  const rb = cyl(0.32, 0.32, 0.4, std(0xe0413a, 0.4), 20); rb.rotation.x = Math.PI / 2; rb.position.set(4.1, 6.2 + 2.3, -0.42); con.add(rb);
  // slider knobs (red), on the slope
  const sliders: THREE.Mesh[] = [];
  for (let i = 0; i < 5; i++) {
    const s = rbox(0.62, 0.42, 0.62, 0.14, std(0xe24a3b, 0.4), 2);
    const u = 0.2 + r() * 0.6;
    s.userData.u = u;
    s.userData.i = i;
    placeSlider(s, i, u);
    con.add(s);
    sliders.push(s);
  }
  con.traverse((o) => pickable(o, "console"));
  group.add(con);

  // ---- desk + keyboard + little monitor
  const desk = new THREE.Group();
  desk.position.set(-0.6, FY, 7.25);
  desk.scale.set(1.12, 1.18, 1.12);
  const deskMat = std(C.desk, 0.62, 0.05);
  const top = rbox(9.6, 0.75, 4.8, 0.18, deskMat, 2);
  top.position.y = 4.3;
  desk.add(top);
  for (const sx of [-1, 1]) {
    const leg = rbox(1.3, 3.95, 4.2, 0.15, deskMat, 2);
    leg.position.set(sx * 3.7, 3.95 / 2, 0);
    desk.add(leg);
  }
  const kb = rbox(5.2, 0.32, 1.9, 0.1, std(0xffffff, 0.5, 0, { map: keyboardTexture() }), 2);
  kb.position.set(0, 4.85, -1.3);
  pickable(kb, "keyboard");
  desk.add(kb);
  const monStand = rbox(1.4, 0.25, 1.0, 0.08, std(C.charcoal, 0.5), 2);
  monStand.position.set(-0.4, 4.8, 1.3);
  desk.add(monStand);
  const monNeck = box(0.3, 1.0, 0.25, std(C.charcoal, 0.5));
  monNeck.position.set(-0.4, 5.35, 1.35);
  monNeck.rotation.x = 0.25;
  desk.add(monNeck);
  const mon = rbox(3.6, 2.5, 0.28, 0.12, std(C.charcoal, 0.45, 0.2), 2);
  mon.position.set(-0.4, 6.75, 1.55);
  mon.rotation.x = 0.22;
  desk.add(mon);
  desk.traverse((o) => { if (!o.userData.pick) pickable(o, "desk"); });
  group.add(desk);

  // ---- wall keypad + red wall handset + plant (back-right corner)
  const unit = new THREE.Group();
  unit.position.set(X1 - 0.35, FY + 8.6, -3.0);
  unit.rotation.y = -Math.PI / 2;
  const pad = rbox(3.2, 4.0, 0.6, 0.35, std(0xf2e6c9, 0.6), 2);
  unit.add(pad);
  const padFace = new THREE.Mesh(new THREE.PlaneGeometry(3.0, 3.75), std(0xffffff, 0.6, 0, { map: keypadTexture() }));
  padFace.position.z = 0.31;
  unit.add(padFace);
  const shelf = rbox(3.4, 0.3, 1.6, 0.1, std(C.cream, 0.7), 2);
  shelf.position.set(0, 2.2, 0.5);
  unit.add(shelf);
  const wh = new THREE.Group();
  const whBar = rbox(0.9, 3.2, 0.8, 0.4, std(0xd9302f, 0.35, 0.1, {}), 3);
  wh.add(whBar);
  for (const sy of [-1, 1]) {
    const c = rbox(1.25, 0.9, 1.0, 0.4, std(0xd9302f, 0.35, 0.1), 3);
    c.position.set(0.15, sy * 1.6, 0.15);
    wh.add(c);
  }
  wh.position.set(-2.4, -0.2, 0.55);
  unit.add(wh);
  unit.traverse((o) => pickable(o, "keypad"));
  group.add(unit);

  // plant (on the shelf): pot + leaves that grow with finished tasks
  const plant = new THREE.Group();
  plant.position.set(X1 - 0.85, FY + 10.95, -3.0);
  const pot = cyl(0.75, 0.55, 1.2, std(0x232326, 0.6), 20);
  pot.position.y = 0.6;
  plant.add(pot);
  const soil = cyl(0.68, 0.68, 0.1, std(0x3a2a1f, 1), 16);
  soil.position.y = 1.15;
  plant.add(soil);
  const leafMat = std(0x4fae55, 0.55);
  const leafGeo = new THREE.SphereGeometry(0.42, 10, 8);
  leafGeo.scale(0.55, 1.5, 0.35);
  const leaves: THREE.Mesh[] = [];
  for (let i = 0; i < 14; i++) {
    const l = new THREE.Mesh(leafGeo, leafMat);
    const a = i * 2.39996;
    const ring = Math.floor(i / 5);
    l.position.set(Math.cos(a) * (0.15 + ring * 0.12), 1.55 + ring * 0.42, Math.sin(a) * (0.15 + ring * 0.12));
    l.rotation.set(Math.sin(a) * (0.6 - ring * 0.1), 0, -Math.cos(a) * (0.6 - ring * 0.1));
    l.castShadow = true;
    plant.add(l);
    leaves.push(l);
  }
  plant.traverse((o) => pickable(o, "plant"));
  group.add(plant);
  const setPlant = (n: number) => leaves.forEach((l, i) => { l.visible = i < Math.max(3, Math.min(14, 3 + n)); });
  setPlant(0);

  // ---- interior light
  const interior = new THREE.PointLight(0xffe2b0, 0, 40, 1.6);
  interior.position.set(0, FY + opts.wallHeight - 2, 3.5);
  group.add(interior);

  return { group, drawers, crt: { tex: crtTex, draw: drawCrt }, leds, sign: signMat, plant, setPlant, lights: { interior }, sliders };
}

/** Slider `i` at position u (0..1) along its slot on the console's slope. */
export function placeSlider(s: THREE.Object3D, i: number, u: number) {
  const ang = Math.atan2(3.2, 1.6);
  const along = (u - 0.5) * 2.4;
  s.position.set(-4.2 + i * 0.93, 5.4 + 0.3 + Math.sin(ang) * along * 0.45, 0.6 - Math.cos(ang) * along * 0.9);
  s.rotation.x = -ang + Math.PI / 2 - Math.PI / 2;
}
