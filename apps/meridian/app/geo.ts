// Sphere maths on the unit globe: y is north, longitude 0 faces +z, east is +x.
export const DEG = Math.PI / 180;
export const EARTH_KM = 6371;

export type V3 = [number, number, number];

export function toVec(latDeg: number, lonDeg: number, out: V3 = [0, 0, 0]): V3 {
  const la = latDeg * DEG, lo = lonDeg * DEG;
  const c = Math.cos(la);
  out[0] = c * Math.sin(lo);
  out[1] = Math.sin(la);
  out[2] = c * Math.cos(lo);
  return out;
}

export function toLatLon(x: number, y: number, z: number): [number, number] {
  const l = Math.hypot(x, y, z) || 1;
  return [Math.asin(Math.max(-1, Math.min(1, y / l))) / DEG, Math.atan2(x, z) / DEG];
}

export function dot(a: ArrayLike<number>, b: ArrayLike<number>) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
export function cross(a: ArrayLike<number>, b: ArrayLike<number>, out: V3 = [0, 0, 0]): V3 {
  const x = a[1] * b[2] - a[2] * b[1], y = a[2] * b[0] - a[0] * b[2], z = a[0] * b[1] - a[1] * b[0];
  out[0] = x; out[1] = y; out[2] = z;
  return out;
}
export function norm(a: V3): V3 { const l = Math.hypot(a[0], a[1], a[2]) || 1; a[0] /= l; a[1] /= l; a[2] /= l; return a; }

/** central angle between unit vectors, radians */
export function angle(a: ArrayLike<number>, b: ArrayLike<number>) {
  const c = cross(a, b);
  return Math.atan2(Math.hypot(c[0], c[1], c[2]), dot(a, b));
}

export function km(a: ArrayLike<number>, b: ArrayLike<number>) { return angle(a, b) * EARTH_KM; }

/** great-circle interpolation between unit vectors */
export function slerp(a: ArrayLike<number>, b: ArrayLike<number>, t: number, out: V3 = [0, 0, 0]): V3 {
  const th = angle(a, b);
  if (th < 1e-9) { out[0] = a[0]; out[1] = a[1]; out[2] = a[2]; return out; }
  const s = Math.sin(th);
  const ka = Math.sin((1 - t) * th) / s, kb = Math.sin(t * th) / s;
  out[0] = a[0] * ka + b[0] * kb;
  out[1] = a[1] * ka + b[1] * kb;
  out[2] = a[2] * ka + b[2] * kb;
  return out;
}

/** rotate v about unit axis k by angle a (Rodrigues) */
export function rotate(v: ArrayLike<number>, k: ArrayLike<number>, a: number, out: V3 = [0, 0, 0]): V3 {
  const c = Math.cos(a), s = Math.sin(a), d = dot(k, v) * (1 - c);
  const cx = k[1] * v[2] - k[2] * v[1], cy = k[2] * v[0] - k[0] * v[2], cz = k[0] * v[1] - k[1] * v[0];
  out[0] = v[0] * c + cx * s + k[0] * d;
  out[1] = v[1] * c + cy * s + k[1] * d;
  out[2] = v[2] * c + cz * s + k[2] * d;
  return out;
}

/** east and north unit vectors at a point (north undefined at the poles: picks +z) */
export function frame(p: ArrayLike<number>): { east: V3; north: V3 } {
  let east: V3 = [p[2], 0, -p[0]];
  const l = Math.hypot(east[0], east[2]);
  if (l < 1e-9) east = [1, 0, 0];
  else { east[0] /= l; east[2] /= l; }
  const north = cross(p, east);
  return { east, north: norm(north) };
}

/** the sub-solar point at a UTC time: [lat, lon] in degrees (NOAA's low-precision formulas) */
export function subsolar(ms: number): [number, number] {
  const d = ms / 86400000 + 2440587.5 - 2451545.0;
  const g = (357.529 + 0.98560028 * d) * DEG;
  const q = 280.459 + 0.98564736 * d;
  const L = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * DEG;
  const e = (23.439 - 0.00000036 * d) * DEG;
  const dec = Math.asin(Math.sin(e) * Math.sin(L));
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L));
  const gmst = ((18.697374558 + 24.06570982441908 * d) % 24 + 24) % 24;
  let lon = ra / DEG - gmst * 15;
  lon = ((lon + 540) % 360) - 180;
  return [dec / DEG, lon];
}

export const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const smooth = (t: number) => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };
export const easeInOut = (t: number) => { t = clamp(t, 0, 1); return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; };
/** frame-rate independent exponential approach: fraction to move this frame */
export const approach = (dt: number, tau: number) => 1 - Math.exp(-dt / Math.max(1e-4, tau));
