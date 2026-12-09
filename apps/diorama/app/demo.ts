// A synthetic library: paper-cut stages drawn with Canvas 2D, each with the parts a Portrait photo
// has (a picture with a soft "portrait mode" background, a disparity map, a person matte, a sky
// matte) and two with Live motion. Used for README renders, tests and when the library has no
// Portrait photos. Nothing here comes from the user's photos.
import type { LiveFrames, Matte, PhotoParts, Picture, Source, Thumbs } from "./source.ts";

type Mode = "color" | "depth" | "person" | "sky";
type G = OffscreenCanvasRenderingContext2D;

interface Ridge { y: number; amp: number; color: string; d: number; seed: number; trees?: string }
interface Look {
  aspect: number;
  sky: [string, string, string];
  sun: { x: number; y: number; r: number; color: string; glow: string };
  ridges: Ridge[];
  ground: { y: number; a: string; b: string; d0: number; d1: number };
  bokeh: { n: number; colors: string[]; y0: number; y1: number; d: number; r: number };
  city?: { y: number; color: string; lit: string; d: number };
  fig: { x: number; s: number; coat: string; coat2: string; skin: string; hair: string; style: "bob" | "bun" | "long" | "hat"; accent: string; light: number };
  fg: { color: string; d: number };
  date: number;
  live?: boolean;
}

const LOOKS: Look[] = [
  { // dusk over hills
    aspect: 3 / 4,
    sky: ["#2b2f6b", "#d9708a", "#ffc58a"],
    sun: { x: 0.26, y: 0.47, r: 0.06, color: "#fff1c9", glow: "rgba(255,190,120,0.55)" },
    ridges: [
      { y: 0.5, amp: 0.05, color: "#8a5f8f", d: 0.1, seed: 1 },
      { y: 0.57, amp: 0.04, color: "#5d4377", d: 0.2, seed: 2 },
      { y: 0.66, amp: 0.035, color: "#3a2d57", d: 0.32, seed: 3, trees: "#2c2346" },
    ],
    ground: { y: 0.76, a: "#2b2240", b: "#171226", d0: 0.4, d1: 0.62 },
    bokeh: { n: 14, colors: ["#ffd29a", "#ffb07a", "#ffe8c0"], y0: 0.6, y1: 0.8, d: 0.36, r: 0.018 },
    fig: { x: 0.56, s: 1, coat: "#2f8f8a", coat2: "#15504f", skin: "#f0b89a", hair: "#2a1a1a", style: "bob", accent: "#ffb35a", light: -1 },
    fg: { color: "#120d1c", d: 0.97 },
    date: Date.UTC(2025, 9, 18, 9),
    live: true,
  },
  { // harbour at night
    aspect: 4 / 3,
    sky: ["#060a1e", "#13214a", "#2c3f74"],
    sun: { x: 0.78, y: 0.2, r: 0.045, color: "#f4f1ff", glow: "rgba(170,190,255,0.35)" },
    ridges: [{ y: 0.55, amp: 0.025, color: "#1a2448", d: 0.08, seed: 4 }],
    ground: { y: 0.7, a: "#0e1630", b: "#060a18", d0: 0.3, d1: 0.6 },
    city: { y: 0.6, color: "#0c1330", lit: "#ffd58a", d: 0.18 },
    bokeh: { n: 26, colors: ["#ffcf7a", "#ff8f6a", "#8fd0ff", "#ffe6b0"], y0: 0.55, y1: 0.75, d: 0.25, r: 0.02 },
    fig: { x: 0.36, s: 1.02, coat: "#b5473f", coat2: "#5d1f22", skin: "#e8b08f", hair: "#1c1414", style: "bun", accent: "#ffd58a", light: 1 },
    fg: { color: "#03050c", d: 0.97 },
    date: Date.UTC(2024, 11, 24, 12),
  },
  { // morning forest
    aspect: 3 / 4,
    sky: ["#a8d5cf", "#d8eee0", "#f6f2d8"],
    sun: { x: 0.7, y: 0.22, r: 0.05, color: "#fffbe8", glow: "rgba(255,250,220,0.6)" },
    ridges: [
      { y: 0.4, amp: 0.05, color: "#8fbcae", d: 0.1, seed: 5, trees: "#7fb0a1" },
      { y: 0.5, amp: 0.05, color: "#5f9783", d: 0.2, seed: 6, trees: "#4f8673" },
      { y: 0.62, amp: 0.04, color: "#356c5a", d: 0.33, seed: 7, trees: "#285a49" },
    ],
    ground: { y: 0.75, a: "#2c5a45", b: "#16352a", d0: 0.4, d1: 0.65 },
    bokeh: { n: 10, colors: ["#fffbe0", "#eaffd8"], y0: 0.3, y1: 0.6, d: 0.22, r: 0.015 },
    fig: { x: 0.45, s: 0.98, coat: "#e0a640", coat2: "#8d5a1b", skin: "#f3c2a2", hair: "#5a3420", style: "long", accent: "#fff3c4", light: 1 },
    fg: { color: "#0e2a1f", d: 0.96 },
    date: Date.UTC(2023, 4, 3, 1),
    live: true,
  },
  { // snow peaks
    aspect: 3 / 4,
    sky: ["#4d7fc4", "#9cc3ec", "#e8f1fb"],
    sun: { x: 0.2, y: 0.15, r: 0.04, color: "#ffffff", glow: "rgba(255,255,255,0.5)" },
    ridges: [
      { y: 0.42, amp: 0.12, color: "#e9eef8", d: 0.08, seed: 8 },
      { y: 0.55, amp: 0.07, color: "#b8c7e0", d: 0.18, seed: 9 },
      { y: 0.66, amp: 0.04, color: "#6d82a8", d: 0.3, seed: 10, trees: "#3c4d6e" },
    ],
    ground: { y: 0.78, a: "#dfe8f5", b: "#aebfd9", d0: 0.4, d1: 0.65 },
    bokeh: { n: 6, colors: ["#ffffff"], y0: 0.65, y1: 0.8, d: 0.35, r: 0.012 },
    fig: { x: 0.52, s: 1, coat: "#c33d57", coat2: "#6a1a2b", skin: "#f1bea0", hair: "#3b2418", style: "hat", accent: "#ffffff", light: -1 },
    fg: { color: "#8b9cbb", d: 0.96 },
    date: Date.UTC(2024, 1, 10, 3),
  },
  { // desert evening
    aspect: 3 / 4,
    sky: ["#5a4a8f", "#e9a07a", "#ffe0a6"],
    sun: { x: 0.62, y: 0.52, r: 0.09, color: "#fff4d0", glow: "rgba(255,210,150,0.6)" },
    ridges: [
      { y: 0.6, amp: 0.03, color: "#d98a5f", d: 0.12, seed: 11 },
      { y: 0.68, amp: 0.035, color: "#b8643f", d: 0.24, seed: 12 },
    ],
    ground: { y: 0.76, a: "#9c4f31", b: "#5c2a1a", d0: 0.36, d1: 0.62 },
    bokeh: { n: 0, colors: [], y0: 0, y1: 0, d: 0, r: 0 },
    fig: { x: 0.4, s: 1.04, coat: "#f2e6d0", coat2: "#a89272", skin: "#c98a68", hair: "#1a1010", style: "bob", accent: "#ffd08a", light: 1 },
    fg: { color: "#3a170d", d: 0.96 },
    date: Date.UTC(2022, 8, 2, 11),
  },
  { // lantern street
    aspect: 3 / 4,
    sky: ["#1c0f26", "#3d1f3a", "#6a3446"],
    sun: { x: 0.5, y: -1, r: 0, color: "#000", glow: "rgba(0,0,0,0)" },
    ridges: [{ y: 0.45, amp: 0.0, color: "#2a1524", d: 0.12, seed: 13 }],
    city: { y: 0.36, color: "#22101e", lit: "#ffb36a", d: 0.14 },
    ground: { y: 0.74, a: "#3a1d26", b: "#1a0c12", d0: 0.35, d1: 0.6 },
    bokeh: { n: 34, colors: ["#ff9a4a", "#ffcf6a", "#ff6a4a"], y0: 0.15, y1: 0.6, d: 0.26, r: 0.028 },
    fig: { x: 0.5, s: 1.02, coat: "#3d5a9c", coat2: "#1a2650", skin: "#efb898", hair: "#140c0c", style: "long", accent: "#ffb36a", light: -1 },
    fg: { color: "#0d0509", d: 0.97 },
    date: Date.UTC(2021, 1, 12, 13),
  },
];

function rand(seed: number) {
  let s = seed * 9301 + 49297;
  return () => { s = (s * 9301 + 49297) % 233280; return s / 233280; };
}
function ridgeY(x: number, r: Ridge) {
  const k = r.seed * 1.7;
  return r.y - r.amp * (0.55 * Math.sin(x * 5.1 + k) + 0.3 * Math.sin(x * 11.3 + k * 2.3) + 0.15 * Math.sin(x * 23.7 + k * 4.1));
}
const grey = (d: number) => { const v = Math.max(0, Math.min(255, Math.round(d * 255))); return `rgb(${v},${v},${v})`; };

/** Paint the scene's background (everything behind the figure). `phase` moves the live bits. */
function paintBack(g: G, L: Look, mode: Mode, W: number, H: number, phase: number) {
  const on = mode === "color";
  const fill = (d: number, color: string | CanvasGradient, isSky = false) => {
    g.fillStyle = mode === "color" ? color : mode === "depth" ? grey(d) : mode === "sky" ? (isSky ? "#fff" : "#000") : "#000";
  };
  // sky
  if (on) {
    const sg = g.createLinearGradient(0, 0, 0, H * 0.8);
    sg.addColorStop(0, L.sky[0]); sg.addColorStop(0.55, L.sky[1]); sg.addColorStop(1, L.sky[2]);
    g.fillStyle = sg;
  } else fill(0.02, "", true);
  g.fillRect(0, 0, W, H);
  if (on && L.sun.r > 0) {
    const sx = L.sun.x * W, sy = L.sun.y * H, sr = L.sun.r * H;
    const glow = g.createRadialGradient(sx, sy, 0, sx, sy, sr * 6);
    glow.addColorStop(0, L.sun.glow); glow.addColorStop(1, "rgba(0,0,0,0)");
    g.fillStyle = glow; g.fillRect(0, 0, W, H);
    g.beginPath(); g.arc(sx, sy, sr, 0, Math.PI * 2); g.fillStyle = L.sun.color; g.fill();
    // soft clouds
    const rr = rand(L.ridges[0].seed + 40);
    for (let i = 0; i < 5; i++) {
      const cx = ((rr() + phase * 0.01) % 1) * W, cy = (0.08 + rr() * 0.3) * H, cw = (0.18 + rr() * 0.2) * W;
      const cg = g.createRadialGradient(cx, cy, 0, cx, cy, cw);
      cg.addColorStop(0, "rgba(255,255,255,0.22)"); cg.addColorStop(1, "rgba(255,255,255,0)");
      g.fillStyle = cg;
      g.beginPath(); g.ellipse(cx, cy, cw, cw * 0.22, 0, 0, Math.PI * 2); g.fill();
    }
  }
  // ridges (with tree rows)
  for (const r of L.ridges) {
    g.beginPath();
    g.moveTo(0, H);
    for (let i = 0; i <= 80; i++) { const x = i / 80; g.lineTo(x * W, ridgeY(x, r) * H); }
    g.lineTo(W, H); g.closePath();
    fill(r.d, r.color); g.fill();
    if (r.trees) {
      const rr = rand(r.seed + 7);
      for (let x = -0.02; x < 1.02; x += 0.025 + rr() * 0.03) {
        const y = ridgeY(x, r) * H + 2, th = (0.04 + rr() * 0.05) * H, tw = th * 0.32;
        g.beginPath(); g.moveTo(x * W - tw, y + th * 0.1); g.lineTo(x * W, y - th); g.lineTo(x * W + tw, y + th * 0.1); g.closePath();
        fill(r.d + 0.02, r.trees); g.fill();
      }
    }
  }
  // a skyline with lit windows
  if (L.city) {
    const c = L.city, rr = rand(99);
    for (let x = 0; x < 1; ) {
      const bw = 0.04 + rr() * 0.07, bh = 0.05 + rr() * 0.22;
      const y0 = (c.y - bh) * H;
      fill(c.d + rr() * 0.04, c.color);
      g.fillRect(x * W, y0, bw * W + 1, H - y0);
      if (on) {
        g.fillStyle = c.lit;
        for (let wy = y0 + 0.012 * H; wy < c.y * H + 0.12 * H; wy += 0.016 * H)
          for (let wx = x * W + 0.008 * W; wx < (x + bw) * W - 0.008 * W; wx += 0.014 * W)
            if (rr() < 0.32) { g.globalAlpha = 0.5 + rr() * 0.5; g.fillRect(wx, wy, 0.006 * W, 0.007 * H); }
        g.globalAlpha = 1;
      }
      x += bw + rr() * 0.01;
    }
  }
  // ground, nearer toward the bottom
  {
    const y0 = L.ground.y * H;
    if (mode === "color") {
      const gg = g.createLinearGradient(0, y0, 0, H);
      gg.addColorStop(0, L.ground.a); gg.addColorStop(1, L.ground.b);
      g.fillStyle = gg;
    } else if (mode === "depth") {
      const gg = g.createLinearGradient(0, y0, 0, H);
      gg.addColorStop(0, grey(L.ground.d0)); gg.addColorStop(1, grey(L.ground.d1));
      g.fillStyle = gg;
    } else g.fillStyle = "#000";
    g.beginPath();
    g.moveTo(0, y0 + 0.01 * H);
    g.bezierCurveTo(W * 0.3, y0 - 0.02 * H, W * 0.7, y0 + 0.02 * H, W, y0);
    g.lineTo(W, H); g.lineTo(0, H); g.closePath(); g.fill();
  }
  // bokeh lights
  if (L.bokeh.n) {
    const rr = rand(L.ridges[0].seed + 21);
    for (let i = 0; i < L.bokeh.n; i++) {
      const x = rr() * W, y = (L.bokeh.y0 + rr() * (L.bokeh.y1 - L.bokeh.y0)) * H, r = L.bokeh.r * H * (0.6 + rr() * 0.9);
      const col = L.bokeh.colors[Math.floor(rr() * L.bokeh.colors.length)];
      const flick = 0.75 + 0.25 * Math.sin(phase * 2.1 + i * 1.7);
      if (mode === "color") {
        const bg = g.createRadialGradient(x, y, 0, x, y, r * 2.2);
        bg.addColorStop(0, col); bg.addColorStop(0.45, col); bg.addColorStop(1, "rgba(0,0,0,0)");
        g.globalAlpha = 0.55 * flick;
        g.fillStyle = bg;
        g.beginPath(); g.arc(x, y, r * 2.2, 0, Math.PI * 2); g.fill();
        g.globalAlpha = 1;
      } else if (mode === "depth") {
        g.fillStyle = grey(L.bokeh.d);
        g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
      } else if (mode === "sky") {
        g.fillStyle = "#000";
        g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
      }
    }
  }
}

/** The figure: a faceless paper-cut person, head and shoulders, cut by the bottom edge. */
function paintFigure(g: G, L: Look, mode: Mode, W: number, H: number, phase: number) {
  const f = L.fig;
  const sway = Math.sin(phase) * 0.008, nod = Math.sin(phase * 0.7 + 1) * 0.004;
  const cx = (f.x + sway) * W, s = f.s * H;
  const headY = H * (0.455 + nod), hr = 0.08 * s, hw = 0.062 * s;
  const shoulderY = H * 0.655;
  const pick = (color: string | CanvasGradient, d: number) => {
    g.fillStyle = mode === "color" ? color : mode === "depth" ? grey(d) : mode === "person" ? "#fff" : "#000";
  };
  const lit = (a: string, b: string, x0: number, x1: number) => {
    const gr = g.createLinearGradient(f.light < 0 ? x0 : x1, 0, f.light < 0 ? x1 : x0, 0);
    gr.addColorStop(0, a); gr.addColorStop(1, b);
    return gr;
  };
  const radial = (x: number, y: number, r: number, d0: number, d1: number) => {
    const dg = g.createRadialGradient(x, y, 0, x, y, r);
    dg.addColorStop(0, grey(d0)); dg.addColorStop(1, grey(d1));
    return dg;
  };
  // hair behind the head (and down the back for long hair)
  if (f.style === "long" || f.style === "bob") {
    g.beginPath();
    if (f.style === "long") {
      g.moveTo(cx - hw * 1.18, headY - hr * 0.1);
      g.bezierCurveTo(cx - hw * 1.45, headY + hr * 1.2, cx - hw * 1.5, shoulderY + 0.02 * s, cx - hw * 1.25, shoulderY + 0.07 * s);
      g.lineTo(cx + hw * 1.25, shoulderY + 0.07 * s);
      g.bezierCurveTo(cx + hw * 1.5, shoulderY + 0.02 * s, cx + hw * 1.45, headY + hr * 1.2, cx + hw * 1.18, headY - hr * 0.1);
      g.ellipse(cx, headY - hr * 0.05, hw * 1.18, hr * 1.08, 0, 0, Math.PI, true);
    } else {
      g.ellipse(cx, headY + hr * 0.12, hw * 1.24, hr * 1.12, 0, 0, Math.PI * 2);
    }
    if (mode === "depth") g.fillStyle = radial(cx, headY, hr * 1.4, 0.86, 0.82);
    else pick(lit(f.hair, "#000", cx - hw * 1.3, cx + hw * 1.3), 0.84);
    g.fill();
  }
  // shoulders and coat
  g.beginPath();
  g.moveTo(cx - 0.31 * s, H * 1.02);
  g.bezierCurveTo(cx - 0.31 * s, shoulderY + 0.04 * s, cx - 0.24 * s, shoulderY - 0.004 * s, cx - 0.07 * s, shoulderY - 0.018 * s);
  g.lineTo(cx + 0.07 * s, shoulderY - 0.018 * s);
  g.bezierCurveTo(cx + 0.24 * s, shoulderY - 0.004 * s, cx + 0.31 * s, shoulderY + 0.04 * s, cx + 0.31 * s, H * 1.02);
  g.closePath();
  if (mode === "depth") g.fillStyle = radial(cx, shoulderY + 0.12 * s, 0.34 * s, 0.86, 0.8);
  else pick(lit(f.coat, f.coat2, cx - 0.3 * s, cx + 0.3 * s), 0.82);
  g.fill();
  // a fold line down the coat
  if (mode === "color") {
    g.beginPath();
    g.moveTo(cx + 0.012 * s, shoulderY + 0.01 * s);
    g.quadraticCurveTo(cx + 0.03 * s, shoulderY + 0.12 * s, cx + 0.02 * s, H * 1.02);
    g.strokeStyle = "rgba(0,0,0,0.16)"; g.lineWidth = 0.006 * s; g.stroke();
  }
  // neck
  g.beginPath();
  g.roundRect(cx - hw * 0.4, headY + hr * 0.45, hw * 0.8, shoulderY - headY - hr * 0.35, hw * 0.25);
  if (mode === "depth") g.fillStyle = grey(0.84);
  else pick(lit("#c48e78", "#8a5a4a", cx - hw * 0.4, cx + hw * 0.4), 0.84);
  g.fill();
  // collar or scarf
  g.beginPath();
  g.ellipse(cx, shoulderY - 0.016 * s, hw * 1.1, 0.024 * s, 0, 0, Math.PI * 2);
  pick(lit(f.accent, f.coat2, cx - hw, cx + hw * 1.4), 0.86); g.fill();
  // face
  g.beginPath();
  g.ellipse(cx, headY + hr * 0.04, hw, hr, 0, 0, Math.PI * 2);
  if (mode === "depth") g.fillStyle = radial(cx, headY, hr, 0.9, 0.85);
  else pick(lit(f.skin, "#9c6a58", cx - hw, cx + hw), 0.88);
  g.fill();
  // ears
  for (const side of [-1, 1]) {
    if (f.style === "long" || f.style === "bob" || f.style === "hat") break;
    g.beginPath(); g.ellipse(cx + side * hw * 0.98, headY + hr * 0.12, hw * 0.16, hr * 0.2, 0, 0, Math.PI * 2);
    pick(f.skin, 0.86); g.fill();
  }
  // hair on top: a cap with swept bangs
  if (f.style === "hat") {
    g.beginPath();
    g.ellipse(cx, headY - hr * 0.22, hw * 1.1, hr * 0.86, 0, Math.PI, 0);
    g.closePath();
    pick(lit(f.coat, f.coat2, cx - hw, cx + hw), 0.89); g.fill();
    g.beginPath(); g.roundRect(cx - hw * 1.13, headY - hr * 0.34, hw * 2.26, hr * 0.3, hr * 0.13); pick(f.coat2, 0.89); g.fill();
    g.beginPath(); g.arc(cx, headY - hr * 1.12, hw * 0.3, 0, Math.PI * 2); pick("#f6f2ee", 0.88); g.fill();
  } else {
    g.beginPath();
    g.ellipse(cx, headY - hr * 0.02, hw * 1.09, hr * 1.04, 0, Math.PI * 1.02, Math.PI * 1.98);
    g.bezierCurveTo(cx + hw * 0.75, headY - hr * 0.05, cx + hw * 0.1, headY - hr * 0.62, cx - hw * 1.07, headY - hr * 0.02);
    g.closePath();
    if (mode === "depth") g.fillStyle = grey(0.9);
    else pick(lit(f.hair, "#000", cx - hw, cx + hw), 0.9);
    g.fill();
    if (f.style === "bun") { g.beginPath(); g.arc(cx + hw * 0.12, headY - hr * 1.12, hw * 0.42, 0, Math.PI * 2); pick(f.hair, 0.87); g.fill(); }
  }
  // a rim of light on the lit side of the face
  if (mode === "color") {
    g.save();
    g.beginPath(); g.ellipse(cx, headY + hr * 0.04, hw, hr, 0, 0, Math.PI * 2); g.clip();
    g.beginPath(); g.ellipse(cx - f.light * hw * 0.18, headY + hr * 0.04, hw, hr * 1.04, 0, 0, Math.PI * 2);
    g.lineWidth = hw * 0.1; g.strokeStyle = "rgba(255,236,205,0.32)"; g.stroke();
    g.restore();
  }
}

function paintFront(g: G, L: Look, mode: Mode, W: number, H: number, phase: number) {
  // grasses in the near corners, in front of the figure
  const rr = rand(L.ridges[0].seed + 77);
  g.fillStyle = mode === "color" ? L.fg.color : mode === "depth" ? grey(L.fg.d) : "#000";
  for (const side of [0, 1]) {
    for (let i = 0; i < 9; i++) {
      const bx = side ? W * (0.86 + rr() * 0.16) : W * (rr() * 0.16), h = H * (0.1 + rr() * 0.16), w = W * 0.012;
      const lean = (side ? -1 : 1) * (0.05 + rr() * 0.1) * H + Math.sin(phase + i) * 0.004 * H;
      g.beginPath();
      g.moveTo(bx - w, H); g.quadraticCurveTo(bx, H - h * 0.6, bx + lean, H - h); g.quadraticCurveTo(bx + w * 0.4, H - h * 0.5, bx + w, H);
      g.closePath(); g.fill();
    }
  }
}

let grain: OffscreenCanvas | null = null;
function grainTile(): OffscreenCanvas {
  if (grain) return grain;
  grain = new OffscreenCanvas(128, 128);
  const g = grain.getContext("2d")!;
  const img = g.createImageData(128, 128);
  const r = rand(5);
  for (let i = 0; i < 128 * 128; i++) { const v = Math.floor(r() * 255); img.data[i * 4] = v; img.data[i * 4 + 1] = v; img.data[i * 4 + 2] = v; img.data[i * 4 + 3] = 255; }
  g.putImageData(img, 0, 0);
  return grain;
}

/** The picture: background blurred like a portrait-mode photo, the figure sharp. */
function paintColor(L: Look, W: number, H: number, phase: number): OffscreenCanvas {
  const c = new OffscreenCanvas(W, H);
  const g = c.getContext("2d")!;
  // a lens blur: draw small, then scale up in steps of two (each step bilinear)
  const soft = (paint: (g: G, w: number, h: number) => void, div: number) => {
    let w = Math.max(8, Math.round(W / div)), h = Math.max(8, Math.round(H / div));
    let c: OffscreenCanvas = new OffscreenCanvas(w, h);
    paint(c.getContext("2d")!, w, h);
    while (w * 2 < W) {
      const next = new OffscreenCanvas(w * 2, h * 2);
      const ng = next.getContext("2d")!;
      ng.imageSmoothingQuality = "high";
      ng.drawImage(c, 0, 0, w * 2, h * 2);
      c = next; w *= 2; h *= 2;
    }
    g.imageSmoothingQuality = "high";
    g.drawImage(c, 0, 0, W, H);
  };
  soft((sg, w, h) => paintBack(sg, L, "color", w, h, phase), 10);
  paintFigure(g, L, "color", W, H, phase);
  soft((sg, w, h) => paintFront(sg, L, "color", w, h, phase), 6);
  g.globalAlpha = 0.045;
  g.fillStyle = g.createPattern(grainTile(), "repeat")!;
  g.fillRect(0, 0, W, H);
  g.globalAlpha = 1;
  return c;
}

function paintMap(L: Look, mode: Mode, W: number, H: number): Uint8ClampedArray {
  const c = new OffscreenCanvas(W, H);
  const g = c.getContext("2d")!;
  paintBack(g, L, mode, W, H, 0);
  paintFigure(g, L, mode, W, H, 0);
  paintFront(g, L, mode, W, H, 0);
  return g.getImageData(0, 0, W, H).data;
}

function red(px: Uint8ClampedArray): Uint8Array {
  const out = new Uint8Array(px.length >> 2);
  for (let i = 0; i < out.length; i++) out[i] = px[i * 4];
  return out;
}

export let DEMO_LOG = false;
export function demoLog(on: boolean) { DEMO_LOG = on; }

export class DemoSource implements Source {
  readonly kind = "demo" as const;
  readonly count: number;
  /** `repeat`: the six stages over and over (a longer row, for tests that need slots to churn) */
  constructor(readonly repeat = 1) { this.count = LOOKS.length * repeat; }
  /** which look stage k shows */
  private j(k: number) { return k % LOOKS.length; }
  aspect(k: number) { return LOOKS[this.j(k)].aspect; }
  time(k: number) { return LOOKS[this.j(k)].date - Math.floor(k / LOOKS.length) * 41 * 86400e3; }
  isLive(k: number) { return !!LOOKS[this.j(k)].live; }
  private size(k: number, long: number): [number, number] {
    const a = LOOKS[this.j(k)].aspect;
    return a >= 1 ? [long, Math.round(long / a)] : [Math.round(long * a), long];
  }
  private cache = new Map<number, { parts: PhotoParts; pic: ImageBitmap; tiny: ImageBitmap; live: ImageBitmap[] | null }>();
  /** Draw every stage now (≈0.1 s each, Live frames included), so browsing never waits on the
   *  painter: the demo then costs what the library costs, where pictures decode off the main thread. */
  async warm() {
    const yieldNow = () => new Promise((r) => setTimeout(r, 0));
    for (let k = 0; k < LOOKS.length; k++) {
      const [w, h] = this.size(k, 1800);
      const canvas = paintColor(LOOKS[k], w, h, 0);
      const [tw, th] = this.size(k, 320);
      const tiny = (await createImageBitmap(canvas as any, { resizeWidth: tw, resizeHeight: th, resizeQuality: "high" } as any)) as ImageBitmap;
      this.cache.set(k, { parts: this.partsNow(k), pic: canvas.transferToImageBitmap(), tiny, live: null });
      await yieldNow();
    }
    for (let k = 0; k < LOOKS.length; k++) {
      if (!LOOKS[k].live) continue;
      const [w, h] = this.size(k, 720);
      const frames: ImageBitmap[] = [];
      const n = 36;
      for (let i = 0; i < n; i++) {
        // a breath of motion that starts and ends on the still (phase 0)
        const ph = Math.sin((i / (n - 1)) * Math.PI) * 2.2;
        frames.push(paintColor(LOOKS[k], w, h, ph).transferToImageBitmap());
      }
      this.cache.get(k)!.live = frames;
      await yieldNow();
    }
  }
  /** a cached bitmap handed out without its ownership: the caller's close() leaves it alone */
  private view(bm: ImageBitmap): Picture {
    const id = (bm as any)._imageId;
    return { _imageId: id, width: bm.width, height: bm.height, naturalWidth: bm.width, naturalHeight: bm.height, close() {} } as unknown as Picture;
  }
  async parts(k: number): Promise<PhotoParts> {
    k = this.j(k);
    const c = this.cache.get(k);
    if (c) return c.parts;
    const t0 = performance.now();
    try { return this.partsNow(k); } finally { if (DEMO_LOG) console.log(`[perf] demo parts ${k} ${(performance.now() - t0).toFixed(1)} ms`); }
  }
  private partsNow(k: number): PhotoParts {
    const L = LOOKS[k];
    const [dw, dh] = this.size(k, 768);
    const dpx = paintMap(L, "depth", dw, dh);
    const depth = new Float32Array(dw * dh);
    for (let i = 0; i < depth.length; i++) depth[i] = dpx[i * 4] / 255;
    const [mw, mh] = this.size(k, 1536);
    const person: Matte = { width: mw, height: mh, data: red(paintMap(L, "person", mw, mh)) };
    const sky: Matte = { width: mw, height: mh, data: red(paintMap(L, "sky", mw, mh)) };
    return { depth: { width: dw, height: dh, data: depth }, person, sky };
  }
  async picture(k: number, maxSize: number): Promise<Picture> {
    k = this.j(k);
    const c = this.cache.get(k);
    if (c) return this.view(maxSize <= 400 ? c.tiny : c.pic);
    const t0 = performance.now();
    const [w, h] = this.size(k, Math.min(maxSize, 2400));
    const p = paintColor(LOOKS[k], w, h, 0).transferToImageBitmap() as unknown as Picture;
    if (DEMO_LOG) console.log(`[perf] demo picture ${k} ${(performance.now() - t0).toFixed(1)} ms`);
    return p;
  }
  async live(k: number): Promise<LiveFrames | null> {
    const frames = this.cache.get(this.j(k))?.live;
    return frames ? { frames: frames.map((f) => this.view(f)), fps: 15, still: 0 } : null;
  }
  async thumbs(cell: number): Promise<Thumbs | null> {
    const cols = this.count;
    const c = new OffscreenCanvas(cols * cell, cell);
    const g = c.getContext("2d")!;
    const rects: [number, number, number, number][] = [];
    for (let k = 0; k < this.count; k++) {
      const [w, h] = this.size(k, cell);
      const x = k * cell + (cell - w) / 2, y = (cell - h) / 2;
      const cached = this.cache.get(this.j(k));
      g.drawImage(cached ? (cached.pic as any) : paintColor(LOOKS[this.j(k)], w * 2, h * 2, 0), x, y, w, h);
      rects.push([x / c.width, y / c.height, (x + w) / c.width, (y + h) / c.height]);
    }
    return { image: c.transferToImageBitmap() as unknown as Picture, rect: (k) => rects[k] };
  }
}
