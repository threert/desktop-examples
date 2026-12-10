// Equirectangular HDR sky baking (HalfFloatType) for three/webgpu PMREM & background.
import * as THREE from "three/webgpu";

export type V3 = [number, number, number];

export interface GradientSkyDesc {
  zenith: V3;
  horizon: V3;
  ground: V3;
  intensity: number;
  horizonExponent?: number;
  glow?: { color: V3; intensity: number; height?: number; width?: number; power?: number };
}

const sat = (x: number) => Math.min(1, Math.max(0, x));
const lerp3 = (a: V3, b: V3, t: number): V3 => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];
const scale3 = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];

export function gradientRadiance(g: GradientSkyDesc, d: V3): V3 {
  const I = g.intensity;
  const zenith = scale3(g.zenith, I);
  const horizon = scale3(g.horizon, I);
  const ground = scale3(g.ground, I);
  const glow = g.glow
    ? {
        c: scale3(g.glow.color, g.glow.intensity * I),
        h: Math.max(g.glow.height ?? 0.15, 1e-3),
        band: g.glow.width !== undefined ? [g.glow.width, g.glow.power ?? 6] : null,
      }
    : null;
  if (g.horizonExponent !== undefined) {
    const h = d[1];
    let c = lerp3(zenith, horizon, Math.pow(sat(1 - Math.max(h, 0)), g.horizonExponent));
    if (glow?.band) {
      const k = Math.pow(sat(1 - Math.abs(h) * glow.band[0]), glow.band[1]);
      c = [c[0] + glow.c[0] * k, c[1] + glow.c[1] * k, c[2] + glow.c[2] * k];
    }
    return c;
  }
  if (d[1] < 0) return lerp3(horizon, ground, Math.min(-d[1] / 0.08, 1));
  const e = Math.asin(Math.min(1, d[1]));
  let l = lerp3(horizon, zenith, Math.pow(e / (0.5 * Math.PI), 0.45));
  if (glow) {
    const k = Math.exp(-e / glow.h);
    l = [l[0] + glow.c[0] * k, l[1] + glow.c[1] * k, l[2] + glow.c[2] * k];
  }
  return l;
}

/** Bake an equirectangular HDR HalfFloat DataTexture (filterable everywhere in WebGPU). */
export function bakeEquirectHalfFloat(width: number, height: number, radiance: (d: V3) => V3): THREE.DataTexture {
  const out = new Uint16Array(width * height * 4);
  const one = THREE.DataUtils.toHalfFloat(1);
  for (let y = 0; y < height; y++) {
    const lat = ((y + 0.5) / height - 0.5) * Math.PI;
    const cl = Math.cos(lat);
    const sl = Math.sin(lat);
    for (let x = 0; x < width; x++) {
      const phi = ((x + 0.5) / width - 0.5) * 2 * Math.PI;
      const l = radiance([Math.cos(phi) * cl, sl, Math.sin(phi) * cl]);
      const o = (y * width + x) * 4;
      out[o] = THREE.DataUtils.toHalfFloat(Math.min(65504, Math.max(0, l[0])));
      out[o + 1] = THREE.DataUtils.toHalfFloat(Math.min(65504, Math.max(0, l[1])));
      out[o + 2] = THREE.DataUtils.toHalfFloat(Math.min(65504, Math.max(0, l[2])));
      out[o + 3] = one;
    }
  }
  const tex = new THREE.DataTexture(out, width, height, THREE.RGBAFormat, THREE.HalfFloatType);
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}
