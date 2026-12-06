// The helmet pet's scene, shared by both renderers so they draw the same thing.
export const SCENE = {
  /** the helmet's centre, a hand's breadth above the stand */
  floatY: 0.28,
  standY: -0.92,
  camera: { fov: 26, near: 0.1, far: 50, target: [0, 0.12, 0] as const, direction: [0, 0.24, 1] as const, span: 1.34 },
  /** a soft key so the dents and scratches read (sRGB hex, as three takes it) */
  light: { color: 0xfff0dd, intensity: 1.1, position: [-2.5, 3, 3] as const },
  exposure: 1,
  /** a dark brushed puck */
  puck: { radiusTop: 0.74, radiusBottom: 0.82, height: 0.13, segments: 64, color: 0x24272d, metalness: 1, roughness: 0.32 },
  /** its glossy top */
  top: { radius: 0.66, height: 0.012, segments: 64, y: 0.068, color: 0x0d0f12, metalness: 0.6, roughness: 0.18 },
  /** the glowing rim */
  rim: { radius: 0.7, tube: 0.012, radialSegments: 8, tubularSegments: 96, y: 0.074, emissive: 0x56c8ff, emissiveIntensity: 1.6 },
};

/** The close button (window px; x from the right edge). */
export const CLOSE = { x: (W: number) => W - 26, y: 26, r: 13 };

/** The close button's picture (96×96, drawn once). */
export function drawCloseButton(): OffscreenCanvas {
  const c = new OffscreenCanvas(96, 96);
  const g = c.getContext("2d")!;
  g.fillStyle = "rgba(22,24,30,0.86)"; g.beginPath(); g.arc(48, 48, 44, 0, Math.PI * 2); g.fill();
  g.strokeStyle = "rgba(255,255,255,0.22)"; g.lineWidth = 3; g.stroke();
  g.strokeStyle = "#f2f4f8"; g.lineWidth = 8; g.lineCap = "round";
  g.beginPath(); g.moveTo(32, 32); g.lineTo(64, 64); g.moveTo(64, 32); g.lineTo(32, 64); g.stroke();
  return c;
}
