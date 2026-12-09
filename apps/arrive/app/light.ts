// The light, one full-screen pass. Everything is drawn analytically per pixel, in logical points:
//
//   the ray       a white-hot head and the trail it leaves, which cools like a filament: white →
//                 #FFEBC4 → #FFB454 → #FF6A13 → deep red → gone (ThreeRT's own colours, in order)
//   a bounce      a flash at the point, the light running a little way along the edge it hit,
//                 rings spreading over the glass, sparks thrown back into the screen
//   the pet       bounce 2's twinkles over the corner where the pet appears
//   the mark      the traced triangle contracts and turns into the logo's light path; the logo's
//                 mesh grows out from where the light bounced (the path's corners are the mesh
//                 edges' midpoints), and the whole mark burns away upwards like paper, in embers
//
// The output is premultiplied light for the window compositor (light adds to the desktop and
// washes it out where it is bright), or, where nothing is behind the window, composed over a
// picture of the desktop.
import * as THREE from "three/webgpu";
import { screenCoordinate, screenUV, texture, uniform, vec3 } from "three/tsl";
import { code, wgsl } from "./tsl.ts";

/** The logo (site/brand/mark.svg, in its 64 box): the mesh triangle and its light path, whose
 *  corners are the midpoints of the mesh's edges (bottom–top-left, top-left–right, right–bottom). */
export const MESH: [number, number][] = [[18.39, 59.5], [4.78, 4.5], [59.22, 20.21]];
export const PATH: [number, number][] = [[11.59, 32], [32, 12.36], [38.81, 39.86]];
export const CENTROID: [number, number] = [(18.39 + 4.78 + 59.22) / 3, (59.5 + 4.5 + 20.21) / 3];

const lib = code(/* wgsl */ `
fn ar_hash(p: vec2f) -> vec4f {
  var v = vec4u(vec2u(vec2i(p) + vec2i(1 << 20)), 7u, 13u);
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.w; v.y += v.z * v.x; v.z += v.x * v.y; v.w += v.y * v.z;
  v = v ^ (v >> vec4u(16u));
  v.x += v.y * v.w; v.y += v.z * v.x; v.z += v.x * v.y; v.w += v.y * v.z;
  return vec4f(v) * (1.0 / 4294967296.0);
}`);

const helpers = code(/* wgsl */ `
// distance from p to segment ab, and where along it (0..1)
fn ar_seg(p: vec2f, a: vec2f, b: vec2f) -> vec2f {
  let ab = b - a;
  let s = clamp(dot(p - a, ab) / max(dot(ab, ab), 1e-6), 0.0, 1.0);
  return vec2f(length(p - a - ab * s), s);
}

// light of a heat: 0 deep red, .25 ember #FF6A13, .5 tungsten #FFB454, .75 filament #FFEBC4, 1 white
fn ar_heat(h0: f32) -> vec3f {
  let h = clamp(h0, 0.0, 1.0) * 4.0;
  let c0 = vec3f(0.16, 0.008, 0.0);
  let c1 = vec3f(1.0, 0.144, 0.0065);
  let c2 = vec3f(1.0, 0.456, 0.088);
  let c3 = vec3f(1.0, 0.83, 0.55);
  let c4 = vec3f(1.0, 0.97, 0.92);
  if (h < 1.0) { return mix(c0, c1, h); }
  if (h < 2.0) { return mix(c1, c2, h - 1.0); }
  if (h < 3.0) { return mix(c2, c3, h - 2.0); }
  return mix(c3, c4, h - 3.0);
}

// a lit stroke at distance d: a thin hot core, a tight glow and a wide soft halo
fn ar_line(d: f32, w: f32, heat: f32, amp: f32) -> vec3f {
  let core = exp(-(d * d) / (w * w));
  let glow = exp(-d / (w * 4.0)) * 0.34;
  let halo = 0.075 / (1.0 + (d * d) / (w * w * 300.0));
  return ar_heat(heat) * core * amp * 1.4 + ar_heat(heat * 0.75) * (glow + halo) * amp;
}

// a point of light of radius r
fn ar_dot(d: f32, r: f32, heat: f32, amp: f32) -> vec3f {
  return ar_heat(heat) * exp(-(d * d) / (r * r)) * amp * 1.5 + ar_heat(heat * 0.7) * amp * 0.12 / (1.0 + (d * d) / (r * r * 60.0));
}

fn ar_ease(k: f32) -> f32 { return select(1.0 - pow(-2.0 * k + 2.0, 3.0) / 2.0, 4.0 * k * k * k, k < 0.5); }

fn ar_noise(p: vec2f) -> f32 {
  let i = floor(p);
  let f = p - i;
  let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(ar_hash(i).x, ar_hash(i + vec2f(1.0, 0.0)).x, u.x), mix(ar_hash(i + vec2f(0.0, 1.0)).x, ar_hash(i + vec2f(1.0, 1.0)).x, u.x), u.y);
}

// one bounce: at point b on an edge with inward normal n, t - tb seconds ago; sparks: how many
fn ar_bounce(p: vec2f, b: vec2f, n: vec2f, dt: f32, sparks: f32, seed: f32) -> vec3f {
  var L = vec3f(0.0);
  if (dt < 0.0 || dt > 1.4) { return L; }
  let d = length(p - b);
  if (d > 1500.0) { return L; }
  // the flash
  L += ar_dot(d, 5.0, 1.0, 3.2 * exp(-dt / 0.07));
  L += ar_heat(0.55) * 0.7 * exp(-dt / 0.12) / (1.0 + d * d / 1600.0);
  // the light running along the edge it hit
  let tg = vec2f(-n.y, n.x);
  let de = abs(dot(p - b, n));
  let dl = abs(dot(p - b, tg));
  L += ar_heat(0.7) * exp(-de / 1.6) * exp(-dl / (30.0 + 380.0 * dt)) * 0.8 * exp(-dt / 0.24);
  // rings over the glass, on the screen's side of the edge
  let inside = smoothstep(-2.0, 10.0, dot(p - b, n));
  for (var j = 0u; j < 2u; j++) {
    let rr = 520.0 * (dt - 0.07 * f32(j));
    if (rr > 0.0) {
      let e = (d - rr) / 1.4;
      L += ar_heat(0.62) * exp(-e * e) * 0.5 * exp(-dt / 0.3) / (1.0 + rr / 240.0) * inside;
    }
  }
  // sparks thrown back into the screen: short streaks that slow, fall and cool
  let base = atan2(n.y, n.x);
  for (var k = 0u; k < 40u; k++) {
    if (f32(k) >= sparks) { break; }
    let h = ar_hash(vec2f(f32(k), seed));
    let life = 0.28 + 0.5 * h.z;
    if (dt > life) { continue; }
    let ang = base + (h.x - 0.5) * 2.5;
    let dir = vec2f(cos(ang), sin(ang));
    let v = 160.0 + 560.0 * h.y;
    let t1 = dt;
    let t0 = max(dt - 0.028, 0.0);
    let p1 = b + dir * v * (1.0 - exp(-t1 * 3.5)) / 3.5 + vec2f(0.0, 300.0) * t1 * t1;
    let p0 = b + dir * v * (1.0 - exp(-t0 * 3.5)) / 3.5 + vec2f(0.0, 300.0) * t0 * t0;
    let q = ar_seg(p, p0, p1);
    let k1 = 1.0 - dt / life;
    let sw = 0.6 + 0.5 * h.w;
    L += ar_heat(0.3 + 0.7 * k1) * (exp(-(q.x * q.x) / (sw * sw)) * 1.8 + 0.3 * exp(-q.x / (sw * 4.0))) * 1.3 * k1 * k1;
  }
  return L;
}

// the mark at centre c, scale s (points per unit of the logo's 64 box); the light path's corners
// v1 v2 v3 (bottom-left edge's midpoint, top edge's, right edge's), the mesh corners m1 m2 m3
// (bottom, top left, right) and how far the mesh has grown from the midpoints (0..1);
// burn: the dissolve's start time and the mark's extent, for the embers (y top, height)
fn ar_mark(p: vec2f, t: f32, v1: vec2f, v2: vec2f, v3: vec2f, m1: vec2f, m2: vec2f, m3: vec2f, s: f32,
           lit: f32, settle: f32, grow: f32, burn0: f32, top: f32, height: f32, seed: f32) -> vec3f {
  var L = vec3f(0.0);
  // where the mark burns: from its bottom up, unevenly; a point burns at bt
  let yn = clamp((p.y - top) / max(height, 1.0), 0.0, 1.0);
  let bt = burn0 + 0.42 * (1.0 - yn) + 0.3 * ar_noise(p / (s * 3.2) + vec2f(seed, 0.0));
  let alive = 1.0 - smoothstep(bt, bt + 0.07, t);
  let fb = (t - bt) / 0.06;
  let flare = exp(-fb * fb) * step(burn0, t);
  // the light path: a hot line that settles into the logo's gradient (ember at v1, filament at v2)
  let g = clamp(dot(p - v1, v2 - v1) / max(dot(v2 - v1, v2 - v1), 1.0), 0.0, 1.0);
  let heatG = mix(0.25, 0.78, g);
  let heat = mix(1.0, heatG, settle);
  let w = 1.8;
  let e1 = ar_seg(p, v1, v2).x; let e2 = ar_seg(p, v2, v3).x; let e3 = ar_seg(p, v3, v1).x;
  let dp = min(e1, min(e2, e3));
  // while it travels: a hot line; settled: the logo's stroke (3.2 of its 64 units wide, the
  // ember→filament gradient) in its glow (#FFAD4E, as the logo's own blurred under-stroke)
  L += ar_line(dp, w, heat, lit * 1.2 * (1.0 - settle)) * alive;
  let sw = 1.6 * s * settle;
  let stroke = 1.0 - smoothstep(sw - 0.8, sw + 0.8, dp);
  L += ar_heat(heatG) * 1.35 * stroke * settle * lit * alive;
  L += vec3f(1.0, 0.42, 0.075) * 0.55 * exp(-max(dp - sw, 0.0) / (1.6 * s)) * settle * lit * alive;
  // its fill: the logo fills the path faintly with the same gradient
  let d1 = (v2.x - v1.x) * (p.y - v1.y) - (v2.y - v1.y) * (p.x - v1.x);
  let d2 = (v3.x - v2.x) * (p.y - v2.y) - (v3.y - v2.y) * (p.x - v2.x);
  let d3 = (v1.x - v3.x) * (p.y - v3.y) - (v1.y - v3.y) * (p.x - v3.x);
  let inTri = (d1 >= 0.0 && d2 >= 0.0 && d3 >= 0.0) || (d1 <= 0.0 && d2 <= 0.0 && d3 <= 0.0);
  L += select(vec3f(0.0), ar_heat(heatG) * 0.1 * settle * lit, inTri) * alive;
  // the mesh, bone, growing from the light path's corners (its edges' midpoints) to its corners
  if (grow > 0.0) {
    let bone = vec3f(0.8388, 0.807, 0.753);
    let gg = ar_ease(clamp(grow, 0.0, 1.0));
    var dm = 1e9;
    var tip = 1e9;
    // edge m1–m2 (midpoint v1), m2–m3 (midpoint v2), m3–m1 (midpoint v3)
    var ends = array<vec4f, 3>(vec4f(m1, m2), vec4f(m2, m3), vec4f(m3, m1));
    for (var i = 0u; i < 3u; i++) {
      let a = ends[i].xy; let b = ends[i].zw;
      let m = (a + b) * 0.5;
      let ha = mix(m, a, gg); let hb = mix(m, b, gg);
      dm = min(dm, ar_seg(p, ha, hb).x);
      tip = min(tip, min(length(p - ha), length(p - hb)));
    }
    let mw = 1.6 * s;
    let stroke = 1.0 - smoothstep(mw - 0.8, mw + 0.8, dm);
    L += bone * stroke * 0.9 * alive;
    // the growing ends are hot
    L += ar_dot(tip, 0.9 * s, 0.95, 1.6 * (1.0 - gg)) * alive;
  }
  // burning: the line flares ember-hot where it burns
  if (t > burn0) {
    L += ar_line(dp, w * 0.8, 0.35, flare * lit * 1.4);
  }
  return L;
}

// embers rising from the burning mark: born on its strokes as they burn
fn ar_embers(p: vec2f, t: f32, v1: vec2f, v2: vec2f, v3: vec2f, m1: vec2f, m2: vec2f, m3: vec2f, s: f32,
             burn0: f32, top: f32, height: f32, seed: f32) -> vec3f {
  var L = vec3f(0.0);
  if (t < burn0) { return L; }
  var segs = array<vec4f, 6>(vec4f(v1, v2), vec4f(v2, v3), vec4f(v3, v1), vec4f(m1, m2), vec4f(m2, m3), vec4f(m3, m1));
  for (var k = 0u; k < 140u; k++) {
    let h = ar_hash(vec2f(f32(k) * 1.37, seed + 3.0));
    let sg = segs[k % 6u];
    let q0 = mix(sg.xy, sg.zw, h.x);
    let yn = clamp((q0.y - top) / max(height, 1.0), 0.0, 1.0);
    let bt = burn0 + 0.42 * (1.0 - yn) + 0.3 * ar_noise(q0 / (s * 3.2) + vec2f(seed, 0.0));
    let age = t - bt;
    let life = 0.55 + 0.75 * h.y;
    if (age < 0.0 || age > life) { continue; }
    let rise = (70.0 + 170.0 * h.z) * age + 60.0 * age * age;
    let sway = 16.0 * sin(age * (5.0 + 3.0 * h.w) + h.x * 6.283) * age;
    let q = q0 + vec2f(sway + (h.w - 0.5) * 40.0 * age, -rise);
    let d = length(p - q);
    let k1 = 1.0 - age / life;
    let flick = 0.75 + 0.25 * sin(age * 40.0 + h.z * 30.0);
    // (a tight glow only: a hundred long halos would add up to a haze)
    let r = (0.7 + 0.9 * h.w) * (0.6 + 0.4 * k1);
    L += ar_heat(0.32 + 0.45 * k1) * (exp(-(d * d) / (r * r)) * 1.6 + 0.25 * exp(-d / (r * 5.0))) * 1.1 * k1 * flick;
  }
  return L;
}

fn ar_srgb(c: vec3f) -> vec3f {
  return select(c * 12.92, pow(c, vec3f(1.0 / 2.4)) * 1.055 - 0.055, c > vec3f(0.0031308));
}
fn ar_ign(p: vec2f) -> f32 { return fract(52.9829189 * fract(dot(p, vec2f(0.06711056, 0.00583715)))); }

`, [lib]);

const fn = wgsl(/* wgsl */ `
fn ar_shade(frag: vec2f, desk: vec3f, u0: vec4f, u1: vec4f, u2: vec4f, u3: vec4f, u4: vec4f, u5: vec4f, u6: vec4f, u7: vec4f, u8: vec4f, u9: vec4f) -> vec4f {
  // u0: t, dpr, drawDesk, seed   u1: B1 B2   u2: B3, head   u3: tIn tb1 tb2 tb3
  // u4: mark lit, settle, grow, burn0   u5: v1 v2   u6: v3, pet centre   u7: m1 m2   u8: m3, s, petR
  // u9: mark top, height, pre-glow, trail fade
  let t = u0.x;
  let p = frag / u0.y;
  var L = vec3f(0.0);
  let B1 = u1.xy; let B2 = u1.zw; let B3 = u2.xy; let head = u2.zw;
  let tIn = u3.x; let tb1 = u3.y; let tb2 = u3.z; let tb3 = u3.w;
  // before it comes in: light gathering behind the top edge where it will break through
  L += ar_dot(length(p - B3), 18.0, 0.55, u9.z * 0.7);
  L += ar_heat(0.5) * exp(-abs(p.y - B3.y) / 2.0) * exp(-abs(p.x - B3.x) / 90.0) * u9.z * 0.9;
  // the trail: three legs, each lit from when the head passed
  var legs = array<vec4f, 3>(vec4f(B3, B1), vec4f(B1, B2), vec4f(B2, B3));
  var times = array<vec2f, 3>(vec2f(tIn, tb1), vec2f(tb1, tb2), vec2f(tb2, tb3));
  if (u9.w > 0.0) {
    for (var i = 0u; i < 3u; i++) {
      let q = ar_seg(p, legs[i].xy, legs[i].zw);
      let tp = mix(times[i].x, times[i].y, q.y);
      let age = t - tp;
      if (age < 0.0) { continue; }
      let heat = 0.22 + 0.8 * exp(-age / 0.1);
      let amp = (0.9 * exp(-age / 0.2) + 0.32 * exp(-age / 1.2)) * u9.w;
      L += ar_line(q.x, 1.4 + 1.6 * min(age, 1.0), heat, amp * 1.2);
    }
  }
  // the head
  if (t >= tIn && t < tb3) {
    let d = length(p - head);
    L += ar_dot(d, 3.6, 1.0, 3.2);
    L += ar_heat(0.6) * 0.6 / (1.0 + d * d / 900.0);
  }
  // the bounces: the Dock (normal up), the right edge (normal left), the top edge (normal down)
  L += ar_bounce(p, B1, vec2f(0.0, -1.0), t - tb1, 22.0, u0.w + 1.0);
  L += ar_bounce(p, B2, vec2f(-1.0, 0.0), t - tb2, 36.0, u0.w + 2.0);
  L += ar_bounce(p, B3, vec2f(0.0, 1.0), t - tb3, 22.0, u0.w + 3.0);
  // bounce 2's twinkles over the corner where the pet appears
  let pc = u6.zw; let pr = u8.w;
  let dt2 = t - tb2;
  if (dt2 > 0.0 && dt2 < 1.4 && length(p - pc) < pr * 3.5) {
    let gb = (dt2 - 0.12) / 0.2;
    L += ar_heat(0.7) * 0.35 * exp(-gb * gb) * exp(-dot(p - pc, p - pc) / (pr * pr * 0.6));
    for (var k = 0u; k < 34u; k++) {
      let h = ar_hash(vec2f(f32(k) * 2.11, u0.w + 9.0));
      let born = 0.04 + 0.75 * h.x;
      let life = 0.18 + 0.22 * h.y;
      let a = dt2 - born;
      if (a < 0.0 || a > life) { continue; }
      let ang = h.z * 6.283;
      let rad = pr * sqrt(h.w) * 0.9;
      let q = pc + vec2f(cos(ang), sin(ang)) * rad;
      let env = sin(3.14159 * a / life);
      L += ar_dot(length(p - q), 1.2 + 1.4 * h.y, 0.9, 1.6 * env * env);
    }
  }
  // the mark
  let lit = u4.x;
  if (lit > 0.0) {
    let s = u8.z;
    let top = u9.x; let height = u9.y;
    L += ar_mark(p, t, u5.xy, u5.zw, u6.xy, u7.xy, u7.zw, u8.xy, s, lit, u4.y, u4.z, u4.w, top, height, u0.w);
    if (t > u4.w && abs(p.x - (u5.x + u5.z + u6.x) / 3.0) < height * 1.4 && p.y < top + height * 1.2 && p.y > top - height * 3.0) {
      L += ar_embers(p, t, u5.xy, u5.zw, u6.xy, u7.xy, u7.zw, u8.xy, s, u4.w, top, height, u0.w);
    }
  }
  // tone, sRGB, dither; premultiplied light (it washes out what it covers in proportion)
  let lin = vec3f(1.0) - exp(-L);
  var o = ar_srgb(lin);
  o += (ar_ign(frag) - 0.5) / 255.0;
  o = clamp(o, vec3f(0.0), vec3f(1.0));
  // (faint light only adds; bright light also covers: a dim ember must not darken a bright sky)
  var a = clamp(pow(max(lin.r, max(lin.g, lin.b)), 1.6) * 0.95, 0.0, 1.0);
  // a soft shade behind the mark, so it reads on any wallpaper (a bright one behind it, too)
  let mc = (u5.xy + u5.zw + u6.xy) / 3.0;
  let sd = length(p - mc) / max(u9.y * 0.95, 1.0);
  a = max(a, 0.5 * u4.y * lit * exp(-sd * sd) * (1.0 - smoothstep(u4.w, u4.w + 0.7, t)));
  // nothing behind the window (headless): the desktop picture is drawn here
  o += (1.0 - a) * desk * u0.z;
  a = mix(a, 1.0, u0.z);
  return vec4f(o, a);
}`, [helpers]);

export class Light {
  readonly material = new THREE.NodeMaterial();
  readonly quad: THREE.QuadMesh;
  readonly u = Array.from({ length: 10 }, () => uniform(new THREE.Vector4()));

  /** `desk`: a picture of the desktop for when nothing is behind the window (headless) */
  constructor(desk: THREE.Texture) {
    const deskSrgb = texture(desk, screenUV).rgb.pow(vec3(1 / 2.2));
    const u = this.u;
    this.material.fragmentNode = fn({
      frag: screenCoordinate.xy, desk: deskSrgb,
      u0: u[0], u1: u[1], u2: u[2], u3: u[3], u4: u[4], u5: u[5], u6: u[6], u7: u[7], u8: u[8], u9: u[9],
    });
    this.material.blending = THREE.NoBlending;
    this.material.depthTest = false;
    this.material.depthWrite = false;
    this.quad = new THREE.QuadMesh(this.material);
  }

  set(i: number, x: number, y: number, z: number, w: number) { (this.u[i].value as THREE.Vector4).set(x, y, z, w); }

  render(renderer: THREE.WebGPURenderer) { this.quad.render(renderer); }
}
