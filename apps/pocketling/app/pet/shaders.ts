// Ported from Pocketling by Kevin Ngo (https://x.com/kevin_t_ngo), https://github.com/kevintngo/pocketling, MIT.
//
// The Tumblenub's picture: a signed-distance scene ray-marched per pixel and cel shaded (two flat
// tones per colour, hard ground shadows), then inked by a composite pass (bold outer contour, finer
// inner lines, hearts, the sleep bubble, dizzy stars, the egg's burst). Upstream's GLSL 3 fragment
// shaders (MARCH_FRAG with two outputs, COMPOSITE_FRAG), translated to WGSL for three's
// WebGPURenderer, where they run through TSL's wgslFn as the fragment nodes of two full-screen passes
// (view.ts). Same maths, line for line; what changed for WGSL:
//  - uniforms arrive as function arguments and are copied into private globals, so the helpers read
//    them as upstream's do;
//  - `out` parameters become pointers or returned vectors; no overloading, no swizzle assignment;
//  - gl_FragCoord's origin is the bottom left, @builtin(position)'s (TSL's screenCoordinate) the top
//    left: `fc` below is the GL-style coordinate, so every projected position from world.ts keeps its
//    meaning; the textures keep WebGPU's rows (the LCD samples the picture with v flipped);
//  - the march's second output (the ids and distances the inking reads) goes out through a private
//    global that a second call returns (TSL builds the pass's two outputs from two expressions).
import { LIGHT, MOUND_C, MOUND_R, PALETTE, PEBBLE, PEBBLE_C, RES, INK_DAY, INK_NIGHT, TUFTS, CAM, groundY, project } from './world';
import { Vector3 } from 'three/webgpu';

const f = (n: number) => (Number.isInteger(n) ? n.toFixed(1) : n.toFixed(6));
const v3 = (v: { x: number; y: number; z: number }) => `vec3f(${f(v.x)}, ${f(v.y)}, ${f(v.z)})`;
const rgb = (c: number[]) => `vec3f(${f(c[0] / 255)}, ${f(c[1] / 255)}, ${f(c[2] / 255)})`;

const names = Object.keys(PALETTE);
const matDefs = names.map((k, i) => `const M_${k.toUpperCase()}: i32 = ${i};`).join('\n');
// upstream indexes two const arrays; a switch is the same and needs no dynamic array indexing
const palCases = names.map((k, i) => {
  const [d0, d1, n0, n1] = PALETTE[k];
  return `    case ${i}: { d = mix(${rgb(d1)}, ${rgb(d0)}, tone); n = mix(${rgb(n1)}, ${rgb(n0)}, tone); }`;
}).join('\n');

// the tufts are fixed: project them here (upstream does it once in PetView's constructor)
const tuftConsts = (() => {
  const pt = { x: 0, y: 0, depth: 0 };
  return TUFTS.map(([x, z, s]) => {
    project(new Vector3(x, groundY(x, z) - 0.006, z), pt);
    const scale = (s * 0.0034) / (pt.depth * CAM.pix);
    return `vec4f(${f(pt.x)}, ${f(pt.y)}, ${f(pt.depth)}, ${f(scale)})`;
  }).join(', ');
})();

const COMMON = /* wgsl */ `
const PI: f32 = 3.14159265;
const TAU: f32 = 6.2831853;
const RES: f32 = ${f(RES)};
const ID_PAPER: f32 = 0.0; const ID_MOUND: f32 = 1.0; const ID_TUFT: f32 = 2.0; const ID_PEBBLE: f32 = 3.0;
const ID_BERRY: f32 = 4.0; const ID_LEAF: f32 = 5.0; const ID_BALL: f32 = 6.0; const ID_SHELL: f32 = 7.0;
const ID_BODY: f32 = 10.0; const ID_BELLY: f32 = 11.0; const ID_FOOTL: f32 = 12.0; const ID_FOOTR: f32 = 13.0;
const ID_ARML: f32 = 14.0; const ID_ARMR: f32 = 15.0; const ID_HORNL: f32 = 16.0; const ID_HORNR: f32 = 17.0;
const ID_TAIL: f32 = 18.0; const ID_EGG: f32 = 19.0;
${matDefs}
var<private> uNight: f32;
fn pal(m: i32, tone: f32) -> vec3f {
  var d = vec3f(0.0); var n = vec3f(0.0);
  switch m {
${palCases}
    default: {}
  }
  return mix(d, n, uNight);
}
fn dot2(v: vec2f) -> f32 { return dot(v, v); }
fn nonFinite(x: f32) -> bool { return (bitcast<u32>(x) & 0x7f800000u) == 0x7f800000u; }
fn nonFinite3(v: vec3f) -> bool { return nonFinite(v.x) || nonFinite(v.y) || nonFinite(v.z); }
fn rot2(a: f32) -> mat2x2f { let c = cos(a); let s = sin(a); return mat2x2f(c, -s, s, c); }
fn sdSeg(p: vec2f, a: vec2f, b: vec2f) -> f32 {
  let pa = p - a; let ba = b - a;
  let h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * h);
}
`;

export const MARCH = /* wgsl */ `
${COMMON}
var<private> uCreInv: mat4x4f;
var<private> uCreBound: vec4f;
var<private> uBody: vec4f;
var<private> uHornL: vec3f; var<private> uHornR: vec3f;
var<private> uArmL: vec3f; var<private> uArmR: vec3f;
var<private> uTailDir: vec3f;
var<private> uFootL: vec4f; var<private> uFootR: vec4f;
var<private> uEye: vec4f; var<private> uEye2: vec4f;
var<private> uMouth: vec4f; var<private> uFace: vec4f;
var<private> uEgg: vec4f; var<private> uShadow: vec4f;
var<private> uBerry: vec4f; var<private> uBerryB: vec4f;
var<private> uBall: vec4f; var<private> uBallRot: mat3x3f;
var<private> uNear: array<vec4f, 5>;
var<private> uCapInv: mat4x4f; var<private> uCupInv: mat4x4f;
var<private> uShell: vec4f; var<private> uShellBound: vec4f;
var<private> uTuft: array<vec4f, 4> = array<vec4f, 4>(${tuftConsts});
var<private> pk_aux: vec4f;

const CAM_POS: vec3f = ${v3(CAM.pos)};
const CAM_R: vec3f = ${v3(CAM.right)};
const CAM_U: vec3f = ${v3(CAM.up)};
const CAM_F: vec3f = ${v3(CAM.fwd)};
const TAN_HALF: f32 = ${f(CAM.tanHalf)};
const PIX: f32 = ${f(CAM.pix)};

const LIGHT: vec3f = ${v3(LIGHT)};
const MOUND_C: vec3f = ${v3(MOUND_C)};
const MOUND_R: vec3f = ${v3(MOUND_R)};
const PEB_C: vec3f = ${v3(PEBBLE_C)};
const PEB_R: vec3f = ${v3(PEBBLE.r)};
const BOX_MIN: vec3f = vec3f(-1.6, -0.01, -1.1);
const BOX_MAX: vec3f = vec3f(1.6, 2.6, 1.1);

const BODY_CY: f32 = 0.34;
const BODY_R: vec3f = vec3f(0.34, 0.30, 0.32);
const BELLY_DIR: vec3f = vec3f(0.0, -0.62, 0.785);
const BELLY_COS: f32 = 0.9;
const BELLY_SIN: f32 = 0.436;
const EGG_CY: f32 = 0.27;
const EGG_R: vec3f = vec3f(0.215, 0.28, 0.215);

fn sdEllipsoid(p: vec3f, r: vec3f) -> f32 { let k0 = length(p / r); let k1 = length(p / (r * r)); return k0 * (k0 - 1.0) / max(k1, 1e-4); }
fn sdTaper(p: vec3f, a: vec3f, b: vec3f, ra: f32, rb: f32) -> f32 {
  let pa = p - a; let ba = b - a;
  let h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * h) - mix(ra, rb, h);
}
fn groundY(xz: vec2f) -> f32 {
  let k = xz / MOUND_R.xz;
  return max(0.0, MOUND_C.y + MOUND_R.y * sqrt(max(1.0 - dot(k, k), 0.0)));
}
fn boxHit(ro: vec3f, rd: vec3f) -> vec2f {
  let inv = 1.0 / rd;
  let t0 = (BOX_MIN - ro) * inv; let t1 = (BOX_MAX - ro) * inv;
  let lo = min(t0, t1); let hi = max(t0, t1);
  return vec2f(max(max(lo.x, lo.y), lo.z), min(min(hi.x, hi.y), hi.z));
}
fn sphEntry(ro: vec3f, rd: vec3f, c: vec3f, r: f32) -> f32 {
  let oc = ro - c;
  let b = dot(oc, rd); let h = b * b - dot(oc, oc) + r * r;
  return select(-b - sqrt(max(h, 0.0)), 1e4, h < 0.0);
}
fn ellEntry(ro: vec3f, rd: vec3f, c: vec3f, R: vec3f) -> f32 {
  let o = (ro - c) / R; let d = rd / R;
  let a = dot(d, d); let b = dot(o, d); let h = b * b - a * (dot(o, o) - 1.0);
  return select((-b - sqrt(max(h, 0.0))) / a, 1e4, h < 0.0);
}
fn moundHit(ro: vec3f, rd: vec3f) -> f32 {
  let o = (ro - MOUND_C) / MOUND_R; let d = rd / MOUND_R;
  let a = dot(d, d); let b = dot(o, d); let c = dot(o, o) - 1.0;
  let h = b * b - a * c;
  if (h < 0.0) { return 1e4; }
  let t = (-b - sqrt(h)) / a;
  return select(1e4, t, t > 0.0 && ro.y + rd.y * t >= 0.0);
}

var<private> gSq: f32; var<private> gSqI: f32; var<private> gDs: f32;
var<private> gGA: f32; var<private> gGB: f32;
fn toRef(q: vec3f) -> vec3f { return vec3f(q.x / gSqI, q.y / gSq, q.z / gSqI); }

fn sdBody(r: vec3f) -> f32 {
  var b = r - vec3f(0.0, BODY_CY, 0.0);
  let w = 1.0 - 0.08 * clamp(b.y / BODY_R.y, -1.0, 1.0);
  b = vec3f(b.x / w, b.y, b.z / w);
  return sdEllipsoid(b, BODY_R) * 0.9;
}

fn sdEgg(r: vec3f) -> f32 {
  var e = r - vec3f(0.0, EGG_CY, 0.0);
  let w = 1.0 - 0.13 * clamp(e.y / EGG_R.y, -1.0, 1.0);
  e = vec3f(e.x / w, e.y, e.z / w);
  return sdEllipsoid(e, EGG_R) * 0.85;
}

fn creMap(p: vec3f, id: ptr<function, f32>) -> f32 {
  let q = (uCreInv * vec4f(p, 1.0)).xyz;
  let r = toRef(q);
  let S = uBody.y;
  if (uEgg.x > 0.5) { *id = ID_EGG; gGA = sdEgg(r) * gDs * S; gGB = 1e3; return gGA; }
  var d = sdBody(r) * gDs;
  let dBody = d;
  var dl = 1e3;
  *id = ID_BODY;
  let sx = select(-1.0, 1.0, r.x >= 0.0);
  let m = vec3f(abs(r.x), r.y, r.z);
  {
    let sh = vec3f(0.28, 0.25, 0.04);
    let da = sdTaper(m, sh, sh + select(uArmR, uArmL, sx > 0.0) * 0.085, 0.045, 0.038) * gDs;
    dl = min(dl, da);
    if (da < d) { d = da; *id = select(ID_ARMR, ID_ARML, sx > 0.0); }
  }
  {
    let hb = vec3f(0.12, 0.555, 0.02);
    let dh = sdTaper(m, hb, hb + select(uHornR, uHornL, sx > 0.0) * 0.1, 0.058, 0.045) * gDs;
    dl = min(dl, dh);
    if (dh < d) { d = dh; *id = select(ID_HORNR, ID_HORNL, sx > 0.0); }
  }
  {
    let ta = vec3f(0.0, 0.17, -0.25);
    let dt = sdTaper(r, ta, ta + uTailDir * 0.11, 0.058, 0.032) * gDs;
    dl = min(dl, dt);
    if (dt < d) { d = dt; *id = ID_TAIL; }
  }
  {
    let fx = select(-1.0, 1.0, q.x >= 0.0);
    let fq = vec3f(abs(q.x), q.y, q.z);
    let F = select(uFootR, uFootL, fx > 0.0);
    var fp = fq - vec3f(0.15, 0.07 + F.x, 0.1 + F.y);
    let a = mat2x2f(0.95534, 0.29552, -0.29552, 0.95534) * fp.xz;
    fp = vec3f(a.x, fp.y, a.y);
    let b = mat2x2f(F.z, -F.w, F.w, F.z) * fp.yz;
    fp = vec3f(fp.x, b.x, b.y);
    let df = sdEllipsoid(fp, vec3f(0.088, 0.07, 0.108)) * 0.9;
    dl = min(dl, df);
    if (df < d) { d = df; *id = select(ID_FOOTR, ID_FOOTL, fx > 0.0); }
  }
  gGA = dBody * S;
  gGB = dl * S;
  return d * S;
}
fn creDist(p: vec3f, id: ptr<function, f32>) -> f32 {
  *id = ID_BODY;
  let db = length(p - uCreBound.xyz) - uCreBound.w;
  if (db > 0.04) { gGA = db; gGB = db; return db; }
  return creMap(p, id);
}
fn creNormal(p: vec3f) -> vec3f {
  let k = vec2f(1.0, -1.0);
  let h = 0.0012;
  var i: f32;
  return normalize(k.xyy * creMap(p + k.xyy * h, &i) + k.yyx * creMap(p + k.yyx * h, &i) +
                   k.yxy * creMap(p + k.yxy * h, &i) + k.xxx * creMap(p + k.xxx * h, &i));
}

fn berryMap(p: vec3f, id: ptr<function, f32>) -> f32 {
  *id = ID_BERRY;
  gGA = 1e3; gGB = 1e3;
  if (uBerry.w <= 0.0) { return 1e3; }
  var b = (p - uBerry.xyz) / uBerry.w;
  let bound = length(b - vec3f(0.0, 0.08, 0.0)) - 0.13;
  if (bound > 0.05) { gGA = bound * uBerry.w; gGB = gGA; return gGA; }
  let sq = uBerryB.y; let si = 1.0 / sqrt(sq);
  b = vec3f(b.x / si, b.y / sq, b.z / si);
  var d = length(b - vec3f(0.0, 0.07, 0.0)) - 0.07;
  let bd = vec2f(sin(uBerryB.z), cos(uBerryB.z));
  let bs = vec2f(bd.y, -bd.x);
  if (uBerryB.x > 0.5) { d = max(d, 0.045 - length(b - vec3f(bd.x * 0.07 + bs.x * 0.02, 0.105, bd.y * 0.07 + bs.y * 0.02))); }
  if (uBerryB.x > 1.5) { d = max(d, 0.05 - length(b - vec3f(bd.x * 0.07 - bs.x * 0.035, 0.045, bd.y * 0.07 - bs.y * 0.035))); }
  var l = b - vec3f(0.0, 0.14, 0.0);
  let lr = rot2(-0.45) * l.xy;
  l = vec3f(lr, l.z);
  let dl = sdEllipsoid(l - vec3f(0.03, 0.0, 0.0), vec3f(0.038, 0.012, 0.022));
  let k = uBerry.w * min(sq, si) * 0.9;
  gGA = d * k;
  gGB = dl * k;
  if (dl < d) { d = dl; *id = ID_LEAF; }
  return d * k;
}
fn berryDist(p: vec3f) -> f32 { var i: f32; return berryMap(p, &i); }
fn berryNormal(p: vec3f) -> vec3f {
  let k = vec2f(1.0, -1.0);
  let h = 0.0012;
  return normalize(k.xyy * berryDist(p + k.xyy * h) + k.yyx * berryDist(p + k.yyx * h) +
                   k.yxy * berryDist(p + k.yxy * h) + k.xxx * berryDist(p + k.xxx * h));
}
fn ballDist(p: vec3f) -> f32 { return select(1e3, length(p - uBall.xyz) - uBall.w, uBall.w > 0.0); }
fn pebbleDist(p: vec3f) -> f32 { return sdEllipsoid(p - PEB_C, PEB_R); }

fn crackZig(e: vec3f) -> f32 {
  let ph = atan2(e.x, e.z + 1e-6);
  let tri = abs(fract(ph * 7.0 / PI) - 0.5) * 2.0;
  return 0.025 + 0.045 * (tri - 0.5);
}
fn shellPiece(q: vec3f, top: f32) -> f32 {
  let e = q - vec3f(0.0, EGG_CY, 0.0);
  let d = abs(sdEgg(q)) - 0.011;
  let cut = (e.y - crackZig(e)) / 1.3;
  return max(d, select(cut, -cut, top > 0.5));
}
fn shellDist(p: vec3f) -> f32 {
  if (uShell.x < 0.5) { return 1e3; }
  let qa = (uCapInv * vec4f(p, 1.0)).xyz; let qb = (uCupInv * vec4f(p, 1.0)).xyz;
  return min(shellPiece(qa, 1.0), shellPiece(qb, 0.0)) * uShell.y;
}
fn shellNormal(p: vec3f) -> vec3f {
  let k = vec2f(1.0, -1.0);
  let h = 0.0008;
  return normalize(k.xyy * shellDist(p + k.xyy * h) + k.yyx * shellDist(p + k.yyx * h) +
                   k.yxy * shellDist(p + k.yxy * h) + k.xxx * shellDist(p + k.xxx * h));
}

fn pen(d: f32, w: f32, aa: f32) -> f32 { return smoothstep(w + aa, w - aa, d); }
fn fill(d: f32, aa: f32) -> f32 { return smoothstep(aa, -aa, d); }
fn sdArc(p: vec2f, w: f32, h: f32) -> f32 {
  let x = clamp(p.x, -w, w);
  let y = h * (1.0 - (x / w) * (x / w));
  let s = -2.0 * h * x / (w * w);
  let dx = abs(p.x) - w;
  return select(abs(p.y - y) / sqrt(1.0 + s * s), length(vec2f(dx, p.y)), dx > 0.0);
}
fn sdOval(p: vec2f, s: vec2f) -> f32 { return (length(p / s) - 1.0) * min(s.x, s.y); }

fn paintEye(e: vec2f, side: f32, aa: f32) -> vec2f {
  let open = uEye.x; let mode = uEye.y; let lid = uEye2.x;
  let sz = vec2f(0.047, 0.066) * uEye2.y;
  let pw = 0.0058;
  if (mode < 0.5) {
    if (open > 0.3) {
      let s2 = vec2f(sz.x, sz.y * open);
      var d = sdOval(e, s2);
      let cut = s2.y * (1.0 - 1.7 * lid);
      let tilt = -0.6 * side * lid; let bow = 0.6 * lid / sz.x;
      let le = e.y - cut - tilt * e.x + bow * e.x * e.x;
      let sl = tilt - 2.0 * bow * e.x;
      let lg = sqrt(1.0 + sl * sl);
      d = max(d, le / lg);
      var ink = fill(d, aa);
      let heavy = smoothstep(0.4, 0.6, lid);
      if (lid > 0.02) {
        let xo = e.x * side;
        let span = max(xo - sz.x * 1.25, -xo - sz.x * 0.95);
        ink = max(ink, pen(max(abs(le - 0.002) / lg, span), pw * mix(0.85, 1.15, heavy), aa));
        if (heavy > 0.0) { ink = max(ink, heavy * pen(sdArc(e - vec2f(0.12 * side * sz.x, -s2.y * 1.18), sz.x * 0.62, -sz.y * 0.14), pw * 0.6, aa)); }
      }
      let gc = vec2f(-0.32 * sz.x, min(0.4 * s2.y, cut - 0.45 * sz.x));
      let gl = fill(length(e - gc) - 0.36 * sz.x * (1.0 - 0.45 * heavy), aa) * step(0.55, open) * fill(d + 0.006, aa);
      return vec2f(ink, gl);
    }
    return vec2f(pen(sdArc(e - vec2f(0.0, 0.004), sz.x * 0.95, -0.012), pw, aa), 0.0);
  }
  if (mode < 1.5) { return vec2f(pen(sdArc(e - vec2f(0.0, -0.35 * sz.y), sz.x * 1.02, sz.y * 0.75), pw, aa), 0.0); }
  if (mode < 2.5) { return vec2f(pen(sdArc(e - vec2f(0.0, 0.05 * sz.y), sz.x * 1.0, -sz.y * 0.42), pw, aa), 0.0); }
  if (mode < 3.5) {
    let r = length(e);
    let a = atan2(e.y, e.x * side + 1e-6) + uEye2.z;
    let pitch = sz.y * 0.5;
    let s = r / pitch - a / TAU;
    let d = abs(s - floor(s + 0.5)) * pitch;
    return vec2f(pen(d, pw * 0.85, aa) * fill(r - sz.y * 0.95, aa), 0.0);
  }
  let q = vec2f(e.x * side, e.y);
  let d = min(sdSeg(q, vec2f(0.75 * sz.x, 0.55 * sz.y), vec2f(-0.6 * sz.x, 0.0)),
              sdSeg(q, vec2f(-0.6 * sz.x, 0.0), vec2f(0.75 * sz.x, -0.55 * sz.y)));
  return vec2f(pen(d, pw, aa), 0.0);
}

fn paintMouth(m: vec2f, aa: f32) -> vec2f {
  let open = uMouth.x; let curve = uMouth.y; let hw = 0.036 * uMouth.z;
  if (open < 0.08) {
    let h = -curve * 0.011;
    return vec2f(pen(sdArc(m - vec2f(0.0, -h * 0.5), hw, h), 0.0046, aa), 0.0);
  }
  let s = vec2f(hw * (0.7 + 0.25 * open), 0.01 + 0.034 * open);
  let c = m - vec2f(0.0, -s.y * 0.55);
  let d = sdOval(c, s);
  let ink = fill(d, aa);
  let tg = fill(sdOval(c - vec2f(0.0, -s.y * 0.72), vec2f(s.x * 0.72, s.y * 0.5)), aa) * fill(d + 0.0045, aa);
  return vec2f(ink, tg * uMouth.w);
}

fn cel(n: vec3f, rd: vec3f, fp: f32, th: f32) -> f32 {
  let nv = max(abs(dot(n, rd)), 0.25);
  let w = fp * 1.6 / nv;
  return smoothstep(th - w, th + w, dot(n, LIGHT));
}

fn blob(P: vec3f, c: vec2f, r: vec2f, aa: f32) -> f32 {
  return fill((length((P.xz - c) / r) - 1.0) * min(r.x, r.y), aa);
}
fn shadows(P: vec3f, aa: f32) -> f32 {
  var s = blob(P, uShadow.xy, uShadow.zw, aa);
  if (uBerry.w > 0.0) {
    let k = clamp(1.0 - (uBerry.y - groundY(uBerry.xz)) * 1.4, 0.25, 1.0);
    s = max(s, blob(P, uBerry.xz + vec2f(0.02, -0.01), vec2f(0.072, 0.06) * k * uBerry.w, aa));
  }
  if (uBall.w > 0.0) {
    let k = clamp(1.0 - (uBall.y - uBall.w - groundY(uBall.xz)) * 1.2, 0.25, 1.0);
    s = max(s, blob(P, uBall.xz + vec2f(0.025, -0.015), vec2f(uBall.w * 0.95, uBall.w * 0.8) * k, aa));
  }
  return s;
}

fn paintEgg(r: vec3f, tone: f32, aa: f32, crack: f32) -> vec3f {
  var col = pal(M_EGG, tone);
  let e = r - vec3f(0.0, EGG_CY, 0.0);
  let u = normalize(e / EGG_R);
  var SPK = array<vec3f, 8>(vec3f(0.42, 0.55, 0.72), vec3f(-0.35, 0.2, 0.92), vec3f(0.15, -0.3, 0.94), vec3f(0.85, -0.1, 0.5),
                            vec3f(-0.8, 0.45, 0.4), vec3f(-0.25, 0.85, 0.45), vec3f(0.6, 0.15, -0.78), vec3f(-0.6, -0.35, -0.7));
  var SPR = array<f32, 8>(0.17, 0.12, 0.14, 0.11, 0.15, 0.1, 0.16, 0.13);
  var sp = 0.0;
  for (var i = 0; i < 8; i++) { sp = max(sp, fill((length(u - normalize(SPK[i])) - SPR[i]) * 0.22, aa)); }
  col = mix(col, pal(M_BODY, tone), sp * (1.0 - uNight));
  if (crack > 0.0) {
    let ph = atan2(e.x, e.z + 1e-6);
    let tri = abs(fract(ph * 7.0 / PI) - 0.5) * 2.0;
    let zig = 0.025 + 0.045 * (tri - 0.5);
    var d = abs(e.y - zig) / 1.3;
    d = max(d, (abs(ph) - crack * PI) * 0.21);
    col = mix(col, pal(M_INK, 1.0), pen(d, 0.006, aa));
  }
  return col;
}

// upstream: void shadeCreature(..., out vec3 col, out float id) -> vec4(col, id)
fn shadeCreature(P: vec3f, rd: vec3f, fp: f32, pid: f32) -> vec4f {
  let n = creNormal(P);
  let nv = max(abs(dot(n, rd)), 0.3);
  let aa = fp * 0.5 / nv / uBody.y;
  let tone = cel(n, rd, fp, 0.02);
  let r = toRef((uCreInv * vec4f(P, 1.0)).xyz);
  var id = pid;
  if (pid == ID_EGG) { return vec4f(paintEgg(r, tone, aa, uEgg.y), id); }
  var m = M_BODY;
  if (pid == ID_FOOTL || pid == ID_FOOTR) { m = M_FEET; }
  else if (pid == ID_HORNL || pid == ID_HORNR) { m = M_HORN; }
  var col = pal(m, tone);
  if (pid != ID_BODY) { return vec4f(col, id); }
  let b = r - vec3f(0.0, BODY_CY, 0.0);
  let u = normalize(b / BODY_R);
  let bel = fill(-(dot(u, normalize(BELLY_DIR)) - BELLY_COS) * BODY_R.y / BELLY_SIN, aa);
  if (bel > 0.5) { id = ID_BELLY; }
  col = mix(col, pal(M_BELLY, tone), bel);
  if (r.z <= 0.0) { return vec4f(col, id); }
  let fc = r.xy - vec2f(0.0, BODY_CY);
  let side = select(-1.0, 1.0, fc.x >= 0.0);
  let g = vec2f(uEye.z * 0.03, uEye.w * 0.022);
  let cs = vec2f(0.046, 0.026) * (1.0 + 0.25 * uFace.x);
  let ch = fill(sdOval(vec2f(abs(fc.x) - 0.205, fc.y + 0.028) - g * vec2f(side * 0.3, 0.3), cs), aa);
  col = mix(col, pal(M_CHEEK, tone), ch);
  let ey = paintEye(vec2f(fc.x - side * 0.118, fc.y - 0.07) - g, side, aa);
  col = mix(col, pal(M_INK, 1.0), ey.x);
  col = mix(col, pal(M_GLINT, 1.0), ey.y);
  let mo = paintMouth(fc - vec2f(g.x * 0.55, -0.028 + g.y * 0.4), aa);
  col = mix(col, pal(M_INK, 1.0), mo.x);
  col = mix(col, pal(M_TONGUE, 1.0), mo.y);
  return vec4f(col, id);
}

fn shadeShell(P: vec3f, rd: vec3f, fp: f32) -> vec3f {
  let n = shellNormal(P);
  let nv = max(abs(dot(n, rd)), 0.3);
  let aa = fp * 0.5 / nv / max(uShell.y, 0.05);
  let qa = (uCapInv * vec4f(P, 1.0)).xyz; let qb = (uCupInv * vec4f(P, 1.0)).xyz;
  let q = select(qb, qa, shellPiece(qa, 1.0) < shellPiece(qb, 0.0));
  let tone = cel(n, rd, fp, 0.05);
  if (sdEgg(q) < 0.0) { return pal(M_EGG, 0.0); }
  return paintEgg(q, tone, aa, 0.0);
}

fn tuftDist(p0: vec2f, s: f32) -> f32 {
  let p = p0 / s;
  var d = sdSeg(p, vec2f(-3.5, 0.0), vec2f(-11.0, 13.0)) - mix(1.5, 0.7, clamp(p.y / 13.0, 0.0, 1.0));
  d = min(d, sdSeg(p, vec2f(0.0, 0.0), vec2f(1.5, 19.0)) - mix(1.6, 0.7, clamp(p.y / 19.0, 0.0, 1.0)));
  d = min(d, sdSeg(p, vec2f(3.5, 0.0), vec2f(11.5, 11.0)) - mix(1.5, 0.7, clamp(p.y / 11.0, 0.0, 1.0)));
  return d * s;
}

fn pk_marchMain(fc: vec2f) -> vec4f {
  gSq = uBody.x; gSqI = 1.0 / sqrt(gSq); gDs = min(gSq, gSqI);
  let ndc = fc / RES * 2.0 - 1.0;
  let ro = CAM_POS;
  let rd = normalize(CAM_F + TAN_HALF * (ndc.x * CAM_R + ndc.y * CAM_U));

  let tPaper = select(1e4, -ro.y / rd.y, rd.y < 0.0);
  let tMound = moundHit(ro, rd);
  let hitsMound = tMound < tPaper;
  let tEnd = min(tPaper, tMound);
  let bx = boxHit(ro, rd);
  var t = max(bx.x, 0.0);
  let tStop = min(tEnd, bx.y);

  let px = fc;
  let nC = length(px - uNear[0].xy) < uNear[0].z; let nB = length(px - uNear[1].xy) < uNear[1].z;
  let nBa = length(px - uNear[2].xy) < uNear[2].z; let nP = length(px - uNear[3].xy) < uNear[3].z;
  let nS = length(px - uNear[4].xy) < uNear[4].z;
  var t0 = 1e4;
  if (nC) { t0 = min(t0, sphEntry(ro, rd, uCreBound.xyz, uCreBound.w + 0.03)); }
  if (nB) { t0 = min(t0, sphEntry(ro, rd, uBerry.xyz + vec3f(0.0, 0.08 * uBerry.w, 0.0), 0.16 * uBerry.w)); }
  if (nBa) { t0 = min(t0, sphEntry(ro, rd, uBall.xyz, uBall.w + 0.03)); }
  if (nP) { t0 = min(t0, sphEntry(ro, rd, PEB_C, 0.1)); }
  if (nS) { t0 = min(t0, sphEntry(ro, rd, uShellBound.xyz, uShellBound.w)); }
  if (!hitsMound) { t0 = min(t0, ellEntry(ro, rd, MOUND_C, MOUND_R * 1.06 + 0.03)); }
  t = max(t, t0);

  var mC = 1e3; var mB = 1e3; var mBa = 1e3; var mP = 1e3; var mS = 1e3; var mM = 1e3; var tC = 1e4;
  var mCA = 1e3; var mCB = 1e3; var mBA = 1e3; var mBB = 1e3;
  var hitId = -1.0;
  var lastD = 1e3; var lastId = -1.0;
  if (t < tStop) {
    for (var i = 0; i < 72; i++) {
      let p = ro + rd * t;
      let ifp = 1.0 / (t * PIX);
      var cid = ID_BODY; var bid = ID_BERRY;
      gGA = 1e3; gGB = 1e3;
      var dC = 1e3;
      if (nC) { dC = creDist(p, &cid); }
      mCA = min(mCA, gGA * ifp); mCB = min(mCB, gGB * ifp);
      gGA = 1e3; gGB = 1e3;
      var dB = 1e3;
      if (nB) { dB = berryMap(p, &bid); }
      mBA = min(mBA, gGA * ifp); mBB = min(mBB, gGB * ifp);
      var dBa = 1e3; var dP = 1e3; var dS = 1e3;
      if (nBa) { dBa = ballDist(p); }
      if (nP) { dP = pebbleDist(p); }
      if (nS) { dS = shellDist(p); }
      let dO = min(min(min(dC, dB), min(dBa, dP)), dS);
      if (dC * ifp < mC) { mC = dC * ifp; tC = t; }
      mB = min(mB, dB * ifp); mBa = min(mBa, dBa * ifp); mP = min(mP, dP * ifp); mS = min(mS, dS * ifp);
      var d = dO;
      if (!hitsMound) { let dM = sdEllipsoid(p - MOUND_C, MOUND_R); mM = min(mM, dM * ifp); d = min(d, max(dM, 0.0)); }
      lastD = dO * ifp;
      lastId = select(select(select(select(ID_SHELL, ID_PEBBLE, dO == dP), ID_BALL, dO == dBa), bid, dO == dB), cid, dO == dC);
      if (dO * ifp < 0.3) { hitId = lastId; break; }
      t += max(d, 0.35 / ifp);
      if (t >= tStop) { break; }
    }
  }
  if (hitId < 0.0 && lastD < 1.5 && t < tStop) { hitId = lastId; }
  if (hitId < 0.0) {
    t = tEnd;
    hitId = select(ID_PAPER, ID_MOUND, hitsMound);
    let p = ro + rd * t;
    let ifp = 1.0 / (t * PIX);
    var cid: f32; var bid: f32;
    if (nC) { let dC = creDist(p, &cid) * ifp; if (dC < mC) { mC = dC; tC = t; } }
    if (nB) { mB = min(mB, berryMap(p, &bid) * ifp); }
    if (nBa) { mBa = min(mBa, ballDist(p) * ifp); }
    if (nP) { mP = min(mP, pebbleDist(p) * ifp); }
    if (nS) { mS = min(mS, shellDist(p) * ifp); }
    if (!hitsMound) { mM = min(mM, max(sdEllipsoid(p - MOUND_C, MOUND_R), 0.0) * ifp); }
  }

  let P = ro + rd * t;
  let fp = t * PIX;
  var col: vec3f;
  var id = hitId;
  if (hitId == ID_PAPER || hitId == ID_MOUND) {
    let n = select(vec3f(0.0, 1.0, 0.0), normalize((P - MOUND_C) / (MOUND_R * MOUND_R)), hitId == ID_MOUND);
    let aa = fp * 0.5 / max(abs(dot(n, rd)), 0.3);
    let sh = shadows(P, aa);
    if (hitId == ID_MOUND) { col = pal(M_MOUND, cel(n, rd, fp, -0.2) * (1.0 - sh)); }
    else { col = mix(pal(M_PAPER, 1.0), pal(M_MOUND, 0.0) * 0.25 + pal(M_PAPER, 1.0) * 0.75, sh); }
  } else if (hitId == ID_PEBBLE) {
    let n = normalize((P - PEB_C) / (PEB_R * PEB_R));
    let aa = fp * 0.5 / max(abs(dot(n, rd)), 0.3);
    col = pal(M_PEBBLE, cel(n, rd, fp, 0.25) * (1.0 - shadows(P, aa)));
  } else if (hitId == ID_BERRY || hitId == ID_LEAF) {
    let n = berryNormal(P);
    col = pal(select(M_BERRY, M_LEAF, hitId == ID_LEAF), cel(n, rd, fp, 0.15));
  } else if (hitId == ID_BALL) {
    let n = normalize(P - uBall.xyz);
    let aa = fp * 0.5 / max(abs(dot(n, rd)), 0.3) / uBall.w;
    let l = transpose(uBallRot) * n;
    let band = abs(l.y);
    let teal = max(fill(band - 0.3, aa), fill(0.78 - band, aa));
    let tone = cel(n, rd, fp, 0.1);
    col = mix(pal(M_BALLCREAM, tone), pal(M_BALLTEAL, tone), teal);
  } else if (hitId == ID_SHELL) {
    col = shadeShell(P, rd, fp);
  } else {
    let sc = shadeCreature(P, rd, fp, hitId);
    col = sc.rgb; id = sc.w;
  }

  var tuftOver = 0.0; var tuftNearC = 0.0;
  for (var i = 0; i < 4; i++) {
    let T = uTuft[i];
    if (T.z > t + 0.02) { continue; }
    let cov = fill(tuftDist(fc - T.xy, T.w), 0.5);
    if (cov > 0.0) {
      col = mix(col, pal(M_TUFT, 1.0), cov);
      if (cov > 0.5) { id = ID_TUFT; tuftOver = 1.0; if (T.z < tC) { tuftNearC = 1.0; } }
    }
  }

  let W_REF = 3.5; let W_MOUND = 2.4;
  let hitFig = select(select(select(select(select(0.0, 5.0, id == ID_SHELL), 4.0, id == ID_PEBBLE), 3.0, id == ID_BALL), 2.0, id == ID_BERRY || id == ID_LEAF), 1.0, id >= 10.0);
  var mm = 1e3;
  if (hitFig != 5.0) { mm = min(mm, mS); }
  var inner = 1e3;
  if (id == ID_BODY || id == ID_BELLY) { inner = mCB; }
  else if (id >= 12.0 && id <= 18.0) { inner = mCA; }
  else if (id == ID_BERRY) { inner = mBB; }
  else if (id == ID_LEAF) { inner = mBA; }
  if (hitFig != 1.0 && tuftNearC < 0.5) { mm = min(mm, mC); }
  if (hitFig != 2.0) { mm = min(mm, mB); }
  if (hitFig != 3.0) { mm = min(mm, mBa); }
  if (hitFig != 4.0) { mm = min(mm, mP); }
  if (hitId == ID_PAPER && tuftOver < 0.5) { mm = min(mm, mM + (W_REF - W_MOUND)); }

  if (nonFinite3(col)) { col = pal(M_PAPER, 1.0); }
  if (nonFinite3(vec3f(id, mm, inner))) { id = ID_PAPER; mm = 16.0; inner = 8.0; }
  pk_aux = vec4f(id / 255.0, clamp(mm / 16.0, 0.0, 1.0), clamp(inner / 8.0, 0.0, 1.0), 1.0);
  return vec4f(clamp(col, vec3f(0.0), vec3f(1.0)), 1.0);
}
`;

/** the march's entry: the uniforms in, the colour out (the aux output waits in pk_aux) */
export const MARCH_ENTRY = /* wgsl */ `
fn pk_march(pos: vec2f, night: f32, creInv: mat4x4f, creBound: vec4f, body: vec4f, hornL: vec3f, hornR: vec3f,
  armL: vec3f, armR: vec3f, tailDir: vec3f, footL: vec4f, footR: vec4f, eye: vec4f, eye2: vec4f, mouth: vec4f,
  face: vec4f, egg: vec4f, shadow: vec4f, berry: vec4f, berryB: vec4f, ball: vec4f, ballRot: mat3x3f,
  near0: vec4f, near1: vec4f, near2: vec4f, near3: vec4f, near4: vec4f, capInv: mat4x4f, cupInv: mat4x4f,
  shell: vec4f, shellBound: vec4f) -> vec4f {
  uNight = night; uCreInv = creInv; uCreBound = creBound; uBody = body; uHornL = hornL; uHornR = hornR;
  uArmL = armL; uArmR = armR; uTailDir = tailDir; uFootL = footL; uFootR = footR; uEye = eye; uEye2 = eye2;
  uMouth = mouth; uFace = face; uEgg = egg; uShadow = shadow; uBerry = berry; uBerryB = berryB; uBall = ball;
  uBallRot = ballRot; uNear = array<vec4f, 5>(near0, near1, near2, near3, near4); uCapInv = capInv; uCupInv = cupInv;
  uShell = shell; uShellBound = shellBound;
  return pk_marchMain(vec2f(pos.x, RES - pos.y));
}`;
export const AUX_ENTRY = 'fn pk_marchAux(col: vec4f) -> vec4f { return pk_aux; }';

export const COMPOSITE = /* wgsl */ `
${COMMON}
const INK_D: vec3f = ${rgb(INK_DAY)};
const INK_N: vec3f = ${rgb(INK_NIGHT)};
const W_REF: f32 = 3.5;
const W_IN: f32 = 1.5;

fn figOf(id: f32) -> f32 {
  return select(select(select(select(select(0.0, 5.0, id == ID_SHELL), 4.0, id == ID_PEBBLE), 3.0, id == ID_BALL), 2.0, id == ID_BERRY || id == ID_LEAF), 1.0, id >= 10.0);
}
fn partGroup(id: f32) -> f32 {
  if (id == ID_BODY || id == ID_BELLY || id == ID_BERRY) { return 0.0; }
  if ((id >= 12.0 && id <= 18.0) || id == ID_LEAF) { return 1.0; }
  return -1.0;
}
fn sdHeart(p0: vec2f) -> f32 {
  let p = vec2f(abs(p0.x), p0.y);
  if (p.y + p.x > 1.0) { return sqrt(dot2(p - vec2f(0.25, 0.75))) - sqrt(2.0) / 4.0; }
  return sqrt(min(dot2(p - vec2f(0.0, 1.0)), dot2(p - 0.5 * max(p.x + p.y, 0.0)))) * sign(p.x - p.y);
}
fn srgbToLinear(c: vec3f) -> vec3f {
  return select(c / 12.92, pow((c + 0.055) / 1.055, vec3f(2.4)), c >= vec3f(0.04045));
}
fn sdTri(p: vec2f, p0: vec2f, p1: vec2f, p2: vec2f) -> f32 {
  let e0 = p1 - p0; let e1 = p2 - p1; let e2 = p0 - p2;
  let v0 = p - p0; let v1 = p - p1; let v2 = p - p2;
  let pq0 = v0 - e0 * clamp(dot(v0, e0) / dot(e0, e0), 0.0, 1.0);
  let pq1 = v1 - e1 * clamp(dot(v1, e1) / dot(e1, e1), 0.0, 1.0);
  let pq2 = v2 - e2 * clamp(dot(v2, e2) / dot(e2, e2), 0.0, 1.0);
  let s = sign(e0.x * e2.y - e0.y * e2.x);
  let d = min(min(vec2f(dot(pq0, pq0), s * (v0.x * e0.y - v0.y * e0.x)),
                  vec2f(dot(pq1, pq1), s * (v1.x * e1.y - v1.y * e1.x))),
                  vec2f(dot(pq2, pq2), s * (v2.x * e2.y - v2.y * e2.x)));
  return -sqrt(d.x) * sign(d.y);
}
fn inked(col: vec3f, d: f32, fillC: vec3f, ink: vec3f, rim: f32) -> vec3f {
  let c = mix(col, ink, smoothstep(0.5, -0.5, d));
  return mix(c, fillC, smoothstep(0.5, -0.5, d + rim));
}

fn pk_composite(pos: vec2f, tCol: texture_2d<f32>, tAux: texture_2d<f32>, night: f32,
  heart0: vec4f, heart1: vec4f, heart2: vec4f, uBubble: vec4f, uDizzy: vec4f, uBurst: vec4f) -> vec4f {
  uNight = night;
  var uHearts = array<vec4f, 3>(heart0, heart1, heart2);
  let ip = vec2i(pos.xy);
  let px = vec2f(pos.x, RES - pos.y);
  var col = textureLoad(tCol, ip, 0).rgb;
  let a = textureLoad(tAux, ip, 0).rgb;
  let id = floor(a.x * 255.0 + 0.5);
  let fig = figOf(id);
  let grp = partGroup(id);
  var ink = clamp(W_REF + 0.5 - a.y * 16.0, 0.0, 1.0);
  if (grp >= 0.0) { ink = max(ink, clamp(W_IN + 0.5 - a.z * 8.0, 0.0, 1.0)); }
  var nb = array<vec2i, 4>(vec2i(1, 0), vec2i(-1, 0), vec2i(0, 1), vec2i(0, -1));
  for (var i = 0; i < 4; i++) {
    let q = clamp(ip + nb[i], vec2i(0), vec2i(i32(RES) - 1));
    let an = textureLoad(tAux, q, 0).rgb;
    let idn = floor(an.x * 255.0 + 0.5);
    let fn_ = figOf(idn);
    let mn = an.y * 16.0;
    if (fig > 0.5 && fn_ != fig && mn < 1.5) { ink = max(ink, clamp(mn, 0.0, 1.0)); }
    if (id == ID_MOUND && idn == ID_PAPER && mn < 2.6) { ink = max(ink, clamp(mn - 1.1, 0.0, 1.0)); }
    let gn = partGroup(idn);
    if (grp >= 0.0 && fn_ == fig && gn >= 0.0 && gn != grp) {
      let mi = an.z * 8.0;
      if (mi < 1.5) { ink = max(ink, clamp(mi, 0.0, 1.0)); }
    }
  }
  let inkC = mix(INK_D, INK_N, uNight);
  col = mix(col, inkC, ink);

  if (uBubble.z > 0.5 && uBubble.z < 400.0) {
    let c = uBubble.xy;
    let r = uBubble.z;
    let bubRim = mix(inkC, pal(M_BUBBLE, 0.0), uNight);
    if (uBubble.w > 0.5) {
      let d = px - c;
      let ang = atan2(d.y, d.x);
      let seg = abs(fract(ang / TAU * 8.0) - 0.5);
      let ring = abs(length(d) - r * 1.15) - 1.0;
      col = mix(col, bubRim, smoothstep(0.5, -0.5, max(ring, seg * 8.0 - 1.6)));
    } else {
      let d = length(px - c) - r;
      let fillC = mix(col, pal(M_BUBBLE, 1.0), 0.45 - 0.1 * uNight);
      col = inked(col, d, fillC, bubRim, 1.6);
      let g = px - c - vec2f(-0.42, 0.42) * r;
      col = mix(col, pal(M_GLINT, 1.0), smoothstep(0.5, -0.5, length(g / vec2f(1.0, 0.7)) - max(r * 0.2, 1.2)));
    }
  }
  for (var i = 0; i < 3; i++) {
    let H = uHearts[i];
    if (H.w < 0.5 || !(H.z > 0.5)) { continue; }
    let p = (px - H.xy) / H.z + vec2f(0.0, 0.55);
    let d = sdHeart(p) * H.z;
    col = inked(col, d, pal(M_HEART, 1.0), inkC, 1.7);
    let g = (px - H.xy) / H.z - vec2f(-0.24, 0.2);
    col = mix(col, pal(M_GLINT, 1.0), smoothstep(0.5, -0.5, (length(g) - 0.11) * H.z) * step(d, -1.0));
  }
  if (uDizzy.w > 0.0) {
    for (var i = 0; i < 3; i++) {
      let ph = uDizzy.w + f32(i) * TAU / 3.0;
      let c = uDizzy.xy + vec2f(cos(ph), sin(ph) * 0.32) * uDizzy.z;
      let back = sin(ph) > 0.0;
      if (back && fig == 1.0) { continue; }
      let d = length(px - c) - 8.0;
      col = inked(col, d, pal(M_GLINT, 1.0), inkC, 2.0);
    }
  }
  if (uBurst.w >= 0.0 && uBurst.z > 0.0) {
    var V = array<vec2f, 5>(vec2f(-1.1, 0.7), vec2f(-0.5, 1.25), vec2f(0.4, 1.3), vec2f(1.0, 0.75), vec2f(1.25, 0.2));
    let a2 = uBurst.w + 2.0; let k = uBurst.z;
    let fade = clamp(1.0 - (uBurst.w - 6.0) / 4.0, 0.0, 1.0);
    for (var i = 0; i < 5; i++) {
      let c = uBurst.xy + (V[i] * 7.5 * a2 - vec2f(0.0, 1.25 * a2 * a2)) * k;
      let sz = (6.4 - 0.7 * f32(i % 3)) * k * fade;
      if (sz < 0.5) { continue; }
      let q = rot2(a2 * (0.8 + 0.35 * f32(i)) * select(-1.0, 1.0, i % 2 == 0) + f32(i) * 1.3) * (px - c) / sz;
      var d = sdTri(q, vec2f(-1.0, -0.62), vec2f(0.95, -0.85), vec2f(0.15 + 0.3 * f32(i % 2), 0.95));
      if (i % 3 == 1) { d = min(d, sdTri(q, vec2f(0.95, -0.85), vec2f(0.15 + 0.3 * f32(i % 2), 0.95), vec2f(1.05, 0.35))); }
      d *= sz;
      if (fig == 1.0) { continue; }
      col = inked(col, d, pal(M_EGG, 1.0), inkC, 1.6);
      if (i % 2 == 0) { col = mix(col, pal(M_BODY, 1.0), smoothstep(0.5, -0.5, length(q - vec2f(0.05, -0.15)) * sz - 0.3 * sz) * step(d, -1.6)); }
    }
  }
  if (nonFinite3(col)) { col = pal(M_PAPER, 1.0); }
  return vec4f(srgbToLinear(clamp(col, vec3f(0.0), vec3f(1.0))), 1.0);
}
`;
