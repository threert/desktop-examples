// Ported from Pocketling by Kevin Ngo (https://x.com/kevin_t_ngo), https://github.com/kevintngo/pocketling, MIT.
//
// The toy's shader library, from upstream's src/device/glsl.ts (GLSL for WebGLRenderer's
// onBeforeCompile patches) to WGSL for three's WebGPURenderer. The functions are the same, line for
// line; what WGSL changes: no overloading, no `out` parameters (they return vectors instead), ternaries
// become select(), and nothing here takes a derivative (WGSL wants those in uniform control flow, so
// the filter width `fw` is computed by the node graph and passed in).
import { wgsl, code } from './tsl';

export const NOISE = /* wgsl */ `
fn pk_pcg3(v0: vec3<u32>) -> vec3<u32> {
  var v = v0 * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> vec3<u32>(16u);
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return v;
}
fn pk_hash33(p: vec3f) -> vec3f {
  let h = pk_pcg3(vec3<u32>(vec3<i32>(floor(p)) + vec3<i32>(65536)));
  return vec3f(h) * (1.0 / 4294967295.0);
}
fn pk_hash12(p: vec2f) -> f32 { return pk_hash33(vec3f(p, 17.0)).x; }
fn pk_grad(i: vec3f) -> vec3f { return pk_hash33(i) * 2.0 - 1.0; }

fn pk_noised(x: vec3f) -> vec4f {
  let i = floor(x);
  let f = fract(x);
  let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  let du = 30.0 * f * f * (f * (f - 2.0) + 1.0);
  let ga = pk_grad(i); let gb = pk_grad(i + vec3f(1, 0, 0)); let gc = pk_grad(i + vec3f(0, 1, 0)); let gd = pk_grad(i + vec3f(1, 1, 0));
  let ge = pk_grad(i + vec3f(0, 0, 1)); let gf = pk_grad(i + vec3f(1, 0, 1)); let gg = pk_grad(i + vec3f(0, 1, 1)); let gh = pk_grad(i + vec3f(1, 1, 1));
  let va = dot(ga, f); let vb = dot(gb, f - vec3f(1, 0, 0)); let vc = dot(gc, f - vec3f(0, 1, 0)); let vd = dot(gd, f - vec3f(1, 1, 0));
  let ve = dot(ge, f - vec3f(0, 0, 1)); let vf = dot(gf, f - vec3f(1, 0, 1)); let vg = dot(gg, f - vec3f(0, 1, 1)); let vh = dot(gh, f - vec3f(1, 1, 1));
  let v = va + u.x * (vb - va) + u.y * (vc - va) + u.z * (ve - va) + u.x * u.y * (va - vb - vc + vd)
    + u.y * u.z * (va - vc - ve + vg) + u.z * u.x * (va - vb - ve + vf) + (-va + vb + vc - vd + ve - vf - vg + vh) * u.x * u.y * u.z;
  let g = ga + u.x * (gb - ga) + u.y * (gc - ga) + u.z * (ge - ga) + u.x * u.y * (ga - gb - gc + gd)
    + u.y * u.z * (ga - gc - ge + gg) + u.z * u.x * (ga - gb - ge + gf) + (-ga + gb + gc - gd + ge - gf - gg + gh) * u.x * u.y * u.z
    + du * (vec3f(vb, vc, ve) - va + u.yzx * vec3f(va - vb - vc + vd, va - vc - ve + vg, va - vb - ve + vf)
    + u.zxy * vec3f(va - vb - ve + vf, va - vb - vc + vd, va - vc - ve + vg) + u.yzx * u.zxy * (-va + vb + vc - vd + ve - vf - vg + vh));
  return vec4f(v * 1.6, g * 1.6);
}
fn pk_noise(x: vec3f) -> f32 { return pk_noised(x).x; }
`;

export const WEAR = /* wgsl */ `
fn pk_print(p: vec2f, c: vec2f, ang: f32, rad: vec2f, seed: f32, fw: f32) -> f32 {
  var d = p - c;
  let cs = cos(ang); let sn = sin(ang);
  d = vec2f(cs * d.x + sn * d.y, -sn * d.x + cs * d.y);
  let q = d / rad;
  let r = length(q);
  if (r > 1.4) { return 0.0; }
  let warp = pk_noise(vec3f(d * 2.4, seed)) * 0.9 + pk_noise(vec3f(d * 6.0, seed + 4.0)) * 0.25;
  let e = vec2f(d.x * 1.1, d.y * 0.9 + 0.1 * d.x * d.x / rad.x);
  let ridge = length(e) / 0.047 + warp * 2.2;
  let period = 0.047;
  let aa = 1.0 - smoothstep(0.18, 0.42, fw / period);
  var ridges = mix(0.5, 0.5 + 0.5 * cos(6.2831853 * ridge), aa);
  ridges *= mix(1.0, smoothstep(-0.3, 0.4, pk_noise(vec3f(d * 18.0, seed + 9.0))), aa * 0.6);
  let edge = r + pk_noise(vec3f(d * 3.5, seed + 2.0)) * 0.22;
  let pressure = smoothstep(1.05, 0.55, edge) * (0.55 + 0.45 * smoothstep(-0.4, 0.5, pk_noise(vec3f(d * 2.0, seed + 6.0))));
  return ridges * pressure;
}

fn pk_smear(p: vec2f, c: vec2f, dir: vec2f, rad: vec2f, seed: f32, fw: f32) -> f32 {
  let d = p - c;
  let q = vec2f(dot(d, dir), dot(d, vec2f(-dir.y, dir.x)));
  let blob = smoothstep(1.0, 0.3, length(q / rad) + pk_noise(vec3f(q * 2.0, seed)) * 0.3);
  if (blob <= 0.0) { return 0.0; }
  let aa = 1.0 - smoothstep(0.1, 0.3, fw / 0.02);
  var streak = 0.5 + 0.5 * pk_noise(vec3f(q.x * 1.5, q.y * 38.0, seed + 1.0));
  streak = mix(0.5, streak, aa);
  return blob * streak;
}

fn pk_scratches(p: vec2f, cell: f32, density: f32, fw: f32, seed: f32) -> f32 {
  let c0 = floor(p / cell);
  var acc = 0.0;
  for (var j = -1; j <= 1; j++) {
    for (var i = -1; i <= 1; i++) {
      let c = c0 + vec2f(f32(i), f32(j));
      let h = pk_hash33(vec3f(c, seed));
      if (h.z > density) { continue; }
      let h2 = pk_hash33(vec3f(c, seed + 1.0));
      let a = (c + h.xy) * cell;
      let ang = h2.x * 6.2831853;
      let len = cell * (0.3 + 1.1 * h2.y);
      let dir = vec2f(cos(ang), sin(ang));
      let pa = p - a;
      let t = clamp(dot(pa, dir), 0.0, len);
      let dist = length(pa - dir * t);
      let w = 0.0007 + 0.0012 * h2.z;
      var cov = min(1.0, 2.0 * w / max(fw, 1e-5)) * (1.0 - smoothstep(0.0, w + fw, dist));
      cov *= smoothstep(0.0, 0.25, t / len) * smoothstep(1.0, 0.6, t / len);
      acc = max(acc, cov * (0.35 + 0.65 * h.x));
    }
  }
  return acc;
}

fn pk_dust(p: vec2f, cell: f32, density: f32, fw: f32, seed: f32) -> f32 {
  let c = floor(p / cell);
  let h = pk_hash33(vec3f(c, seed));
  if (h.z > density) { return 0.0; }
  let sp = (c + 0.15 + 0.7 * h.xy) * cell;
  let r = 0.0025 + 0.006 * pk_hash12(c + seed);
  let d = length(p - sp) + pk_noise(vec3f((p - sp) * 900.0, seed)) * r * 0.3;
  let cov = 1.0 - smoothstep(r - fw * 0.5, r + fw * 0.5, d);
  return cov * min(1.0, (r * r) / max(fw * fw, 1e-9) * 2.0 + 0.0);
}
`;

export const KEYS = /* wgsl */ `
fn pk_dot2(v: vec2f) -> f32 { return dot(v, v); }

fn pk_bez(pos: vec2f, A: vec2f, B: vec2f, C: vec2f) -> f32 {
  let a = B - A; let b = A - 2.0 * B + C; let c = a * 2.0; let d = A - pos;
  let kk = 1.0 / dot(b, b);
  let kx = kk * dot(a, b);
  let ky = kk * (2.0 * dot(a, a) + dot(d, b)) / 3.0;
  let kz = kk * dot(d, a);
  let p = ky - kx * kx; let q = kx * (2.0 * kx * kx - 3.0 * ky) + kz;
  var h = q * q + 4.0 * p * p * p;
  var res: f32;
  if (h >= 0.0) {
    h = sqrt(h);
    let x = (vec2f(h, -h) - q) / 2.0;
    let uv = sign(x) * pow(abs(x), vec2f(1.0 / 3.0));
    let t = clamp(uv.x + uv.y - kx, 0.0, 1.0);
    res = pk_dot2(d + (c + b * t) * t);
  } else {
    let z = sqrt(-p);
    let v = acos(clamp(q / (p * z * 2.0), -1.0, 1.0)) / 3.0;
    let m = cos(v); let n = sin(v) * 1.732050808;
    let t = clamp(vec2f(m + m, -n - m) * z - kx, vec2f(0.0), vec2f(1.0));
    res = min(pk_dot2(d + (c + b * t.x) * t.x), pk_dot2(d + (c + b * t.y) * t.y));
  }
  return sqrt(res);
}

fn pk_vesica(p0: vec2f, r: f32, d: f32) -> f32 {
  let p = abs(p0);
  let b = sqrt(r * r - d * d);
  return select(length(p - vec2f(-d, 0.0)) - r, length(p - vec2f(0.0, b)), (p.y - b) * d > p.x * b);
}

fn pk_interRound(a: f32, b: f32, r: f32) -> f32 {
  return min(-r, max(a, b)) + length(max(vec2f(a, b) + r, vec2f(0.0)));
}

fn pk_iconShape(p: vec2f, id: f32, hw: f32) -> f32 {
  if (id < 0.5) {
    let c = vec2f(-0.02, -0.12);
    var d = abs(length(p - c) - 0.42);
    d = min(d, pk_bez(p, vec2f(-0.035, 0.30), vec2f(-0.05, 0.39), vec2f(0.0, 0.455)));
    d = min(d, pk_bez(p, c + vec2f(-0.089, 0.190), c + vec2f(-0.167, 0.153), c + vec2f(-0.197, 0.072)));
    d -= hw;
    let axis = vec2f(0.906, 0.423);
    var lp = p - (vec2f(0.0, 0.455) + axis * 0.16);
    lp = vec2f(dot(lp, vec2f(axis.y, -axis.x)), dot(lp, axis));
    return min(d, pk_vesica(lp, 0.2, 0.14) - 0.018);
  }
  if (id < 1.5) {
    let rho = length(p);
    var d = abs(rho - 0.52) - hw;
    var s = pk_bez(p, vec2f(-0.160, 0.243), vec2f(-0.594, -0.043), vec2f(-0.434, -0.286));
    s = min(s, pk_bez(p, vec2f(-0.160, 0.243), vec2f(0.274, 0.529), vec2f(0.434, 0.286)));
    s = min(s, pk_bez(p, vec2f(-0.160, 0.243), vec2f(-0.167, -0.020), vec2f(-0.090, -0.273)));
    s = min(s, pk_bez(p, vec2f(-0.090, -0.273), vec2f(-0.013, -0.527), vec2f(0.071, -0.515)));
    s = min(s, pk_bez(p, vec2f(-0.160, 0.243), vec2f(0.085, 0.145), vec2f(0.287, -0.025)));
    s = min(s, pk_bez(p, vec2f(0.287, -0.025), vec2f(0.489, -0.196), vec2f(0.445, -0.268)));
    s = max(s - hw, rho - 0.52);
    d = min(d, s);
    return min(d, length(p - vec2f(-0.160, 0.243)) - 0.085);
  }
  let a = length(p - vec2f(0.021, -0.021)) - 0.562;
  let b = 0.456 - length(p - vec2f(0.254, 0.138));
  return pk_interRound(a, b, 0.053);
}

// upstream: float pk_icon(vec2 p, float id, float hw, out vec2 g) -> here vec3(d, g)
fn pk_icon(p0: vec2f, id: f32, hw0: f32) -> vec3f {
  let w = vec2f(pk_noise(vec3f(p0 * 2.7, id * 5.0 + 1.0)), pk_noise(vec3f(p0 * 2.7 + 9.1, id * 5.0 + 3.0)));
  let p = p0 + w * 0.01;
  let hw = hw0 * (1.0 + 0.07 * pk_noise(vec3f(p * 3.9, id * 5.0 + 2.0)));
  let d = pk_iconShape(p, id, hw);
  let e = 0.004;
  var g = vec2f(pk_iconShape(p + vec2f(e, 0.0), id, hw), pk_iconShape(p + vec2f(0.0, e), id, hw)) - d;
  let gl = length(g);
  g = select(vec2f(0.0), g / gl, gl > 1e-7);
  return vec3f(d, g);
}

// upstream: float pk_lint(vec2 p, float id, float r, float fw, out float shade) -> here vec2(cov, shade)
fn pk_lint(p: vec2f, id: f32, r: f32, fw: f32) -> vec2f {
  var cov = 0.0;
  var shade = 0.86;
  for (var i = 0; i < 3; i++) {
    let h = pk_hash33(vec3f(id * 13.0 + 101.0, f32(i), 3.0));
    let h2 = pk_hash33(vec3f(id * 13.0 + 101.0, f32(i), 7.0));
    let ang = h.x * 6.2831853;
    let rad = select(0.84 + 0.08 * h.y, 0.64 + 0.1 * h.y, i == 0);
    let c = rad * vec2f(cos(ang), sin(ang));
    let len = 0.08 + 0.1 * h.z;
    if (length(p - c) > len) { continue; }
    let fa = h2.x * 6.2831853;
    let dir = vec2f(cos(fa), sin(fa)); let nrm = vec2f(-dir.y, dir.x);
    let dist = pk_bez(p, c - dir * len * 0.5, c + nrm * (h2.y - 0.5) * len * 0.5, c + dir * len * 0.5) * r;
    let wid = 0.0012 + 0.0008 * h2.z;
    let cv = min(1.0, 2.0 * wid / fw) * (1.0 - smoothstep(wid - 0.5 * fw, wid + 0.5 * fw, dist));
    if (cv > cov) { cov = cv; shade = select(0.86, 0.32, i == 2); }
  }
  return vec2f(cov, shade);
}
`;

/**
 * The per-material pieces upstream spliced into three's physical shader chunks (materials.ts:
 * SITE_WEAR, the prelude, and each kind's colour / roughness / normal code), as functions of the
 * object-space position `o`, normal `n` and filter width `fw`.
 */
export const SURFACE = /* wgsl */ `
// the 2D chart a site's wear is drawn in (upstream's p2)
fn pk_chart(o: vec3f, n: vec3f) -> vec2f {
  var p2: vec2f;
  if (abs(n.z) > 0.55) { p2 = o.xy; }
  else if (abs(n.x) > abs(n.y)) { p2 = vec2f(o.z * sign(n.x) + select(40.0, 20.0, n.x > 0.0), o.y); }
  else { p2 = vec2f(o.x, o.z + select(80.0, 60.0, n.y > 0.0)); }
  if (n.z < -0.55) { p2.x = -p2.x; }
  return p2;
}

// fingerprints and smears (oil), hair-fine scratches, dust, per site: vec3(oil, scr, dust)
fn pk_wear(o: vec3f, n: vec3f, fw: f32, site: i32) -> vec3f {
  let p2 = pk_chart(o, n);
  var oil = 0.0; var scr = 0.0; var dust = 0.0;
  switch site {
    case 1: { // front
      oil += pk_print(p2, vec2f(2.45, -0.55), 1.15, vec2f(0.62, 0.78), 3.0, fw) * 0.9;
      oil += pk_print(p2, vec2f(-2.1, -2.95), -0.5, vec2f(0.55, 0.68), 7.0, fw) * 0.55;
      oil += pk_print(p2, vec2f(20.35, -0.2), 0.1, vec2f(0.6, 0.75), 11.0, fw) * 0.8;
      oil += pk_smear(p2, vec2f(-1.2, 2.9), normalize(vec2f(1.0, -0.25)), vec2f(1.3, 0.35), 5.0, fw) * 0.6;
      oil += pk_smear(p2, vec2f(1.6, -3.0), normalize(vec2f(1.0, 0.3)), vec2f(0.9, 0.25), 9.0, fw) * 0.5;
      scr = pk_scratches(p2, 0.55, 0.42, fw, 1.0);
      scr = max(scr, pk_scratches(p2 * vec2f(1.0, 0.7) + 3.0, 0.9, 0.25, fw, 2.0));
      dust = pk_dust(p2, 0.33, 0.13, fw, 4.0);
    }
    case 2: { // bezel
      oil += pk_print(p2, vec2f(-1.55, 2.6), 0.6, vec2f(0.5, 0.62), 13.0, fw) * 0.6;
      scr = pk_scratches(p2, 0.5, 0.35, fw, 5.0);
      dust = pk_dust(p2, 0.3, 0.12, fw, 6.0);
    }
    case 3: { // lens
      oil += pk_print(p2, vec2f(1.05, -0.35), 2.3, vec2f(0.55, 0.7), 17.0, fw) * 0.75;
      oil += pk_smear(p2, vec2f(-0.6, 1.9), normalize(vec2f(1.0, 0.45)), vec2f(1.1, 0.3), 19.0, fw) * 0.7;
      scr = pk_scratches(p2, 0.6, 0.3, fw, 7.0) * 0.8;
      dust = pk_dust(p2, 0.28, 0.16, fw, 8.0);
    }
    case 4: { // back
      oil += pk_print(p2, vec2f(-1.2, 0.9), 0.4, vec2f(0.65, 0.8), 23.0, fw) * 0.9;
      oil += pk_print(p2, vec2f(1.4, -2.6), -0.9, vec2f(0.6, 0.72), 29.0, fw) * 0.6;
      scr = pk_scratches(p2, 0.7, 0.3, fw, 9.0) * 0.6;
      dust = pk_dust(p2, 0.3, 0.16, fw, 10.0);
    }
    case 5: { // button
      dust = pk_dust(p2, 0.16, 0.07, fw, 12.0);
    }
    default: {}
  }
  return vec3f(clamp(oil, 0.0, 1.0), scr, dust);
}

// brighter worn edges, from the baked curvature (bake.g)
fn pk_worn(o: vec3f, bakeG: f32) -> f32 {
  let lap = (bakeG - 0.5) * 60.0;
  return smoothstep(7.0, 22.0, lap) * smoothstep(-0.2, 0.6, pk_noise(o * 4.0 + 1.3));
}

// baked ambient occlusion
fn pk_occ(bake: vec4f) -> f32 {
  return 0.15 + 0.85 * pow(max(bake.r * bake.b, 1e-4), 0.7);
}

// ---- gloss (front shell, bezel)
fn pk_glossColor(c0: vec3f, nv: f32, front: f32, worn: f32, dust: f32, scr: f32) -> vec3f {
  var c = c0;
  if (front > 0.5) {
    let turn = clamp((1.0 - nv) * 2.4, 0.0, 1.0);
    c = mix(c, pow(c, vec3f(1.3)) * 0.92, turn * 0.6);
  }
  c = mix(c, c * 1.18 + 0.025, worn * 0.55);
  c = mix(c, vec3f(0.52, 0.5, 0.47), dust * 0.9);
  c += scr * 0.012;
  return c;
}
// the clear coat's faint orange peel: an object-space normal
fn pk_coatNormal(o: vec3f, n: vec3f, fw: f32) -> vec3f {
  let a = pk_noised(o * 7.0);
  let b = pk_noised(o * 19.0 + 4.0);
  let fa = 1.0 - smoothstep(0.12, 0.4, fw * 7.0);
  let fb = 1.0 - smoothstep(0.12, 0.4, fw * 19.0);
  var g = a.yzw * 0.0019 * fa + b.yzw * 0.0011 * fb;
  g -= n * dot(g, n);
  return normalize(n - g);
}

// ---- grain (the spark-eroded back): vec4(object-space normal, extra roughness)
fn pk_grain(o: vec3f, n: vec3f, fw: f32, oil: f32) -> vec4f {
  let gFa = 1.0 - smoothstep(0.15, 0.45, fw * 60.0);
  let gFb = 1.0 - smoothstep(0.15, 0.45, fw * 150.0);
  let a = pk_noised(o * 60.0);
  let b = pk_noised(o * 150.0 + 3.0);
  var g = a.yzw * (0.11 / 60.0) * 60.0 * gFa * 0.55 + b.yzw * 0.32 * gFb * 0.55;
  g -= n * dot(g, n);
  g *= 1.0 - oil * 0.7;
  let rough = (1.0 - gFa) * 0.05 + (1.0 - gFb) * 0.04;
  return vec4f(normalize(n - g * 0.68), rough);
}
fn pk_grainColor(c0: vec3f, oil: f32, dust: f32) -> vec3f {
  var c = mix(c0, c0 * 0.9, oil * 0.5);
  return mix(c, vec3f(0.5, 0.49, 0.47), dust * 0.9);
}

// ---- rubber keys: key = vec4(x, y, r, id)
// the ink drawing's distance (cm) and its gradient: vec3(inkD, g)
fn pk_keyIcon(o: vec3f, key: vec4f) -> vec3f {
  let kq = (o.xy - key.xy) / key.z;
  if (length(kq) >= 0.74) { return vec3f(1.0, 0.0, 0.0); }
  let ic = pk_icon(kq, key.w, 0.0275 / key.z);
  return vec3f(ic.x * key.z, ic.yz);
}
// vec4(inkD, ink, polish, extra roughness)
fn pk_keyInk(o: vec3f, key: vec4f, fw: f32, inkD: f32) -> vec4f {
  let kq = (o.xy - key.xy) / key.z;
  let ink = 1.0 - smoothstep(-0.6 * fw, 0.6 * fw, inkD);
  let polish = 1.0 - smoothstep(0.18, 0.55, length(kq - vec2f(0.02, -0.04)) + 0.08 * pk_noise(vec3f(kq * 4.0, key.w + 3.0)));
  let kFa = 1.0 - smoothstep(0.15, 0.45, fw * 90.0);
  let kFs = 1.0 - smoothstep(0.15, 0.4, fw * 24.0);
  let rough = ((1.0 - kFa) * 0.04 + (1.0 - kFs) * 0.05) * (1.0 - ink);
  return vec4f(inkD, ink, polish, rough);
}
fn pk_keyLint(o: vec3f, key: vec4f, fw: f32) -> vec2f {
  let kq = (o.xy - key.xy) / key.z;
  return pk_lint(kq, key.w, key.z, fw);
}
fn pk_keyColor(c0: vec3f, inkCol: vec3f, inkD: f32, ink: f32, dust: f32, lint: vec2f) -> vec3f {
  var c = mix(c0, inkCol * mix(0.8, 1.0, smoothstep(0.0, 0.012, -inkD)), ink);
  c = mix(c, vec3f(0.6, 0.58, 0.55), dust * 0.85);
  return mix(c, vec3f(lint.y), lint.x * 0.6);
}
// the stipple, the ink's sunk edge and the polished crown: an object-space normal
fn pk_keyNormal(o: vec3f, n: vec3f, key: vec4f, fw: f32, inkD: f32, inkG: vec2f, ink: f32, polish: f32) -> vec3f {
  let kq = (o.xy - key.xy) / key.z;
  let kRho = length(kq);
  let kFa = 1.0 - smoothstep(0.15, 0.45, fw * 90.0);
  let kFs = 1.0 - smoothstep(0.15, 0.4, fw * 24.0);
  let a = pk_noised(o * 90.0);
  let sc = o * 24.0; let ci = floor(sc);
  let hc = pk_hash33(ci + 17.0);
  let dv = sc - (ci + 0.3 + 0.4 * hc);
  let rr = 0.2 + 0.1 * hc.x;
  let q = max(0.0, 1.0 - dot(dv, dv) / (rr * rr));
  var g = a.yzw * 0.03 * kFa - dv * (4.0 * q / (rr * rr)) * 0.045 * kFs;
  g *= (1.0 - ink) * (1.0 - 0.6 * polish);
  let E = max(0.007, 1.2 * fw);
  let tw = clamp((inkD + E) / (2.0 * E), 0.0, 1.0);
  g = vec3f(g.xy + inkG * min(0.02 * 6.0 * tw * (1.0 - tw) / (2.0 * E), 1.3), g.z);
  let E2 = max(0.006, 1.2 * fw);
  let tr = clamp(((kRho - 0.8) * key.z + E2) / (2.0 * E2), 0.0, 1.0);
  g = vec3f(g.xy - kq / max(kRho, 1e-4) * (0.005 * 6.0 * tr * (1.0 - tr) / (2.0 * E2)), g.z);
  g -= n * dot(g, n);
  return normalize(n - g);
}
// a key pressed into its well loses the light that reaches it (upstream's uSink)
fn pk_keySink(o: vec3f, sink: vec2f) -> f32 {
  let below = clamp((sink.y - (o.z - sink.x)) / 0.14, 0.0, 1.0) - clamp((sink.y - o.z) / 0.14, 0.0, 1.0);
  return (1.0 - 0.7 * max(below, 0.0)) * (1.0 - 1.5 * sink.x);
}

// ---- zinc screws: vec4(object-space normal, roughness offset)
fn pk_zinc(o: vec3f, n: vec3f, fw: f32) -> vec4f {
  let a = pk_noised(o * vec3f(220.0, 220.0, 40.0));
  let fa = 1.0 - smoothstep(0.15, 0.45, fw * 220.0);
  var g = a.yzw * vec3f(220.0, 220.0, 40.0) / 220.0 * 0.05 * fa;
  g -= n * dot(g, n);
  return vec4f(normalize(n - g), 0.08 * pk_noise(o * 30.0));
}
`;

/** everything above, as one block the materials' functions include */
export const lib = code(NOISE + WEAR + KEYS + SURFACE);

const fn = (src: string) => wgsl(src, [lib]);

export const wear = fn('fn pkf_wear(o: vec3f, n: vec3f, fw: f32, site: i32) -> vec3f { return pk_wear(o, n, fw, site); }');
export const worn = fn('fn pkf_worn(o: vec3f, g: f32) -> f32 { return pk_worn(o, g); }');
export const occ = fn('fn pkf_occ(b: vec4f) -> f32 { return pk_occ(b); }');
export const glossColor = fn('fn pkf_glossColor(c: vec3f, nv: f32, front: f32, worn: f32, dust: f32, scr: f32) -> vec3f { return pk_glossColor(c, nv, front, worn, dust, scr); }');
export const coatNormal = fn('fn pkf_coatNormal(o: vec3f, n: vec3f, fw: f32) -> vec3f { return pk_coatNormal(o, n, fw); }');
export const grain = fn('fn pkf_grain(o: vec3f, n: vec3f, fw: f32, oil: f32) -> vec4f { return pk_grain(o, n, fw, oil); }');
export const grainColor = fn('fn pkf_grainColor(c: vec3f, oil: f32, dust: f32) -> vec3f { return pk_grainColor(c, oil, dust); }');
export const keyIcon = fn('fn pkf_keyIcon(o: vec3f, key: vec4f) -> vec3f { return pk_keyIcon(o, key); }');
export const keyInk = fn('fn pkf_keyInk(o: vec3f, key: vec4f, fw: f32, inkD: f32) -> vec4f { return pk_keyInk(o, key, fw, inkD); }');
export const keyLint = fn('fn pkf_keyLint(o: vec3f, key: vec4f, fw: f32) -> vec2f { return pk_keyLint(o, key, fw); }');
export const keyColor = fn('fn pkf_keyColor(c: vec3f, inkCol: vec3f, inkD: f32, ink: f32, dust: f32, lint: vec2f) -> vec3f { return pk_keyColor(c, inkCol, inkD, ink, dust, lint); }');
export const keyNormal = fn('fn pkf_keyNormal(o: vec3f, n: vec3f, key: vec4f, fw: f32, inkD: f32, inkG: vec2f, ink: f32, polish: f32) -> vec3f { return pk_keyNormal(o, n, key, fw, inkD, inkG, ink, polish); }');
export const keySink = fn('fn pkf_keySink(o: vec3f, sink: vec2f) -> f32 { return pk_keySink(o, sink); }');
export const zinc = fn('fn pkf_zinc(o: vec3f, n: vec3f, fw: f32) -> vec4f { return pk_zinc(o, n, fw); }');
export const noise = fn('fn pkf_noise(x: vec3f) -> f32 { return pk_noise(x); }');
