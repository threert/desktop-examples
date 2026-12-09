// Meridian's mark, drawn with Canvas 2D (the same drawing as tools/icon.svg): a globe's outline,
// one golden meridian, and a journey arc between two lit places.
import type { Ctx } from "./ui.ts";

export function drawMark(g: Ctx, cx: number, cy: number, r: number, glow = true) {
  g.save();
  // the globe
  const body = g.createRadialGradient(cx - r * 0.35, cy - r * 0.4, r * 0.1, cx, cy, r);
  body.addColorStop(0, "rgba(40,62,104,0.95)");
  body.addColorStop(1, "rgba(9,14,28,0.95)");
  g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.fillStyle = body; g.fill();
  g.lineWidth = Math.max(1, r * 0.06);
  g.strokeStyle = "rgba(244,239,230,0.85)";
  g.stroke();
  // the meridian, tilted like the icon's, and a faint equator
  g.save();
  g.beginPath(); g.arc(cx, cy, r * 0.97, 0, Math.PI * 2); g.clip();
  g.beginPath(); g.ellipse(cx, cy, r, r * 0.3, 0, 0, Math.PI * 2);
  g.strokeStyle = "rgba(244,239,230,0.28)"; g.lineWidth = Math.max(0.75, r * 0.04); g.stroke();
  g.beginPath(); g.ellipse(cx, cy, r * 0.42, r, -16 * Math.PI / 180, 0, Math.PI * 2);
  g.strokeStyle = "#ffc56e"; g.lineWidth = Math.max(1, r * 0.075); g.stroke();
  g.restore();
  // the journey: lifting off a place low on the left, landing high on the right
  const a = { x: cx - r * 0.42, y: cy + r * 0.37 }, b = { x: cx + r * 0.73, y: cy - r * 0.68 };
  g.beginPath(); g.moveTo(a.x, a.y);
  g.bezierCurveTo(cx - r * 0.45, cy - r * 0.42, cx + r * 0.18, cy - r * 0.88, b.x, b.y);
  g.strokeStyle = "rgba(255,240,215,0.95)"; g.lineWidth = Math.max(1, r * 0.06); g.lineCap = "round"; g.stroke();
  for (const [p, s] of [[a, 0.11], [b, 0.15]] as const) {
    if (glow) {
      const gl = g.createRadialGradient(p.x, p.y, 0, p.x, p.y, r * s * 2.8);
      gl.addColorStop(0, "rgba(255,214,150,0.9)"); gl.addColorStop(1, "rgba(255,197,110,0)");
      g.fillStyle = gl; g.beginPath(); g.arc(p.x, p.y, r * s * 2.8, 0, Math.PI * 2); g.fill();
    }
    g.fillStyle = "#fff6e6"; g.beginPath(); g.arc(p.x, p.y, r * s * 0.75, 0, Math.PI * 2); g.fill();
  }
  g.restore();
}
