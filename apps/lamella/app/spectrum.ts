// The colours of a soap film: how much light of each colour a film of water of a given thickness
// reflects, worked out once per wavelength and stored as a lookup table for the shader.
//
// A film reflects light from its front and its back surface; the two reflections interfere. With
// optical path difference OPD = 2·n·d·cos θt between them (n = 1.33, d the thickness, θt the angle
// inside the film) a single film in air reflects, per wavelength λ (Airy's formula, the two
// interfaces' amplitude coefficients being −r and +r, δ = 2π·OPD/λ):
//
//     R(λ) = 2r²(1 − cos δ) / (1 − 2r² cos δ + r⁴)          r = (n − 1)/(n + 1)
//
// R is zero for every λ as d → 0: the thinnest film ("black film") reflects nothing and looks
// black. Integrating R against a light's spectrum and the CIE 1931 2° colour-matching functions
// gives the colour: Newton's series, black → silver → straw → amber → red → violet → blue → green…
// We integrate under two lights: a warm key (a 3400 K black body, a halogen lamp: the first-order
// colours come out as ThreeRT's own cream, tungsten amber and ember) and a neutral fill (6500 K)
// that carries the wallpaper's colour.
//
// References: M. Born & E. Wolf, Principles of Optics, §7.6 (thin films); C. Wyman, P.-P. Sloan,
// P. Shirley, "Simple Analytic Approximations to the CIE XYZ Color Matching Functions", JCGT 2(2),
// 2013 (the multi-lobe fit below); IEC 61966-2-1 (sRGB primaries).
import * as THREE from "three/webgpu";

/** table width: OPD from 0 to MAX_OPD nm */
export const LUT_SIZE = 4096;
export const MAX_OPD = 8000;
/** the table stores reflectance × LUT_GAIN (a thick film reflects ~8 % at most) */
export const LUT_GAIN = 12;
const N_FILM = 1.33;

const lobe = (x: number, mu: number, s1: number, s2: number) => {
  const t = (x - mu) / (x < mu ? s1 : s2);
  return Math.exp(-0.5 * t * t);
};
/** CIE 1931 2° observer, Wyman–Sloan–Shirley multi-lobe fit */
function cmf(l: number): [number, number, number] {
  const x = 1.056 * lobe(l, 599.8, 37.9, 31.0) + 0.362 * lobe(l, 442.0, 16.0, 26.7) - 0.065 * lobe(l, 501.1, 20.4, 26.2);
  const y = 0.821 * lobe(l, 568.8, 46.9, 40.5) + 0.286 * lobe(l, 530.9, 16.3, 31.1);
  const z = 1.217 * lobe(l, 437.0, 11.8, 36.0) + 0.681 * lobe(l, 459.0, 26.0, 13.8);
  return [x, y, z];
}
/** black-body spectral radiance (relative), λ in nm */
function planck(l: number, T: number) {
  const m = l * 1e-9;
  return 1 / (m ** 5 * (Math.exp(0.014388 / (m * T)) - 1));
}
const xyzToRgb = (X: number, Y: number, Z: number): [number, number, number] => [
  3.2406 * X - 1.5372 * Y - 0.4986 * Z,
  -0.9689 * X + 1.8758 * Y + 0.0415 * Z,
  0.0557 * X - 0.2040 * Y + 1.0570 * Z,
];

/** film reflectance at one wavelength for a given optical path difference (nm) */
export function airy(opd: number, l: number) {
  const r = (N_FILM - 1) / (N_FILM + 1), r2 = r * r;
  const c = Math.cos((2 * Math.PI * opd) / l);
  return (2 * r2 * (1 - c)) / (1 - 2 * r2 * c + r2 * r2);
}

/** linear-sRGB reflectance of a film under a black body of temperature T, for every OPD in the
 *  table. Normalised so a perfect white reflector under 6500 K is (1, 1, 1): the warm light keeps
 *  its colour. */
function row(T: number, white: [number, number, number]): Float32Array {
  const out = new Float32Array(LUT_SIZE * 4);
  const L0 = 380, L1 = 780, dl = 2;
  const spec: { l: number; w: [number, number, number] }[] = [];
  let Yn = 0;
  for (let l = L0; l <= L1; l += dl) {
    const s = planck(l, T);
    const [x, y, z] = cmf(l);
    spec.push({ l, w: [x * s, y * s, z * s] });
    Yn += y * s;
  }
  for (let i = 0; i < LUT_SIZE; i++) {
    const opd = (i / (LUT_SIZE - 1)) * MAX_OPD;
    let X = 0, Y = 0, Z = 0;
    for (const { l, w } of spec) {
      const R = airy(opd, l);
      X += R * w[0]; Y += R * w[1]; Z += R * w[2];
    }
    const [r, g, b] = xyzToRgb(X / Yn, Y / Yn, Z / Yn);
    out[i * 4 + 0] = Math.max(0, r / white[0]) * LUT_GAIN;
    out[i * 4 + 1] = Math.max(0, g / white[1]) * LUT_GAIN;
    out[i * 4 + 2] = Math.max(0, b / white[2]) * LUT_GAIN;
    out[i * 4 + 3] = 1;
  }
  return out;
}

/** the colour of a white reflector under a black body, before balancing */
function whiteOf(T: number): [number, number, number] {
  let X = 0, Y = 0, Z = 0;
  for (let l = 380; l <= 780; l += 2) {
    const s = planck(l, T);
    const [x, y, z] = cmf(l);
    X += x * s; Y += y * s; Z += z * s;
  }
  return xyzToRgb(X / Y, 1, Z / Y);
}

export const KEY_K = 3400;
export const FILL_K = 6500;

/** Row 0: under the warm key; row 1: under the neutral fill. RGBA half floats, linear. */
export function filmLut(): THREE.DataTexture {
  const white = whiteOf(FILL_K);
  const key = row(KEY_K, white), fill = row(FILL_K, white);
  const data = new Uint16Array(LUT_SIZE * 2 * 4);
  for (let i = 0; i < LUT_SIZE * 4; i++) {
    data[i] = THREE.DataUtils.toHalfFloat(key[i]);
    data[LUT_SIZE * 4 + i] = THREE.DataUtils.toHalfFloat(fill[i]);
  }
  const t = new THREE.DataTexture(data, LUT_SIZE, 2, THREE.RGBAFormat, THREE.HalfFloatType);
  t.minFilter = THREE.LinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.generateMipmaps = false;
  t.colorSpace = THREE.NoColorSpace;
  t.needsUpdate = true;
  return t;
}

/** The thickness (µm) whose colour is first-order of a given name: what the timeline aims at. */
export const OPD_PER_UM = 2 * N_FILM * 1000;
