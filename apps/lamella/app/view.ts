// The picture: one full-screen pass at the display's resolution. Per pixel:
//
//   1. the film's thickness, B-spline filtered from the simulation's grid (4 bilinear taps:
//      C. Sigg, M. Hadwiger, "Fast Third-Order Texture Filtering", GPU Gems 2 ch. 20), and its slope
//   2. the surface: a slow breathing bulge plus the film's own ridges tilt the normal; from the
//      eye's ray and Snell's law, the optical path through the film → the interference colour
//      (spectrum.ts's table), and where the reflected ray goes
//   3. what it reflects: a studio behind the viewer — a large tungsten softbox up and to the left,
//      a narrow strip light on the right in the system accent colour — and, as fill, the desktop
//      picture itself, blurred: the film is lit by this Mac's own wallpaper
//   4. behind the film the desktop, dimmed (the lights go down while the saver runs); a forming
//      film's rim and a bursting film's rim and droplets; the drawn pointer of a recording
//   5. exposure, Khronos PBR Neutral tone mapping, sRGB, dither; premultiplied for the window
//      compositor (or composed over the desktop picture where nothing is behind the window)
import * as THREE from "three/webgpu";
import { float, floor, screenCoordinate, screenUV, texture, uniform, vec2, vec3 } from "three/tsl";
import { wgsl } from "./tsl.ts";
import { MAX_OPD } from "./spectrum.ts";
import { noiseLib, type FilmSim } from "./sim.ts";

const geomFn = wgsl(/* wgsl */ `
fn lm_geom(uv: vec2f, h0: f32, grad: vec2f, asp: f32, t: f32, bulge: f32, ripple: f32,
           bo: vec2f, br: f32, bthick: f32, xo: vec2f, xr: f32, xthick: f32) -> vec4f {
  let p = vec2f(uv.x * asp, uv.y);
  var h = h0;
  // a forming film is thick just inside its growing rim; a bursting film gathers ahead of its rim
  if (br > 0.0) {
    let d = length(p - bo);
    h += bthick * exp(-max(br - d, 0.0) * 34.0);
  }
  if (xr > 0.0) {
    let d = length(p - xo);
    h += xthick * exp(-max(d - xr, 0.0) * 16.0);
  }
  // the surface: a slow breathing bulge, long swells, and the film's own ridges (thicker bulges)
  let c = p - vec2f(asp * 0.5, 0.5);
  let s = -grad * ripple + c * bulge
        + vec2f(sin(p.y * 2.1 + t * 0.19) + 0.6 * sin(p.x * 1.3 - t * 0.13), cos(p.x * 1.7 - t * 0.16) + 0.5 * sin(p.y * 2.9 + t * 0.11)) * 0.010;
  let n = normalize(vec3f(-s, 1.0));
  let eye = vec3f(asp * 0.5, 0.5, 1.7);
  let v = normalize(vec3f(p, 0.0) - eye);
  let cosI = max(-dot(v, n), 0.05);
  let cosT = sqrt(max(1.0 - (1.0 - cosI * cosI) / (1.33 * 1.33), 0.0));
  let opd = 2.0 * 1.33 * h * 1000.0 * cosT;
  let r = reflect(v, n);
  let q = r.xy / max(r.z, 0.2);
  return vec4f(opd / ${MAX_OPD.toFixed(1)}, q, h);
}`);

const composeFn = wgsl(/* wgsl */ `
fn lm_compose(uv: vec2f, frag: vec2f, geom: vec4f, key: vec3f, fill: vec3f, wallFill: vec3f, wallBack: vec3f, desk: vec3f,
              asp: f32, px: f32, t: f32, keyI: f32, fillI: f32, stripI: f32, accent: vec3f, backDim: f32,
              bo: vec2f, br: f32, dim: f32, xo: vec2f, xr: f32, xage: f32, seed: f32,
              exposure: f32, drawDesk: f32, cursor: vec4f, debug: f32) -> vec4f {
  // debug views: 1 = thickness (white = 0.6 µm), 2 = the colour table along x
  if (debug > 1.5) { return vec4f(lm_srgb(clamp(key * 0.5, vec3f(0.0), vec3f(1.0))), 1.0); }
  if (debug > 0.5) { return vec4f(vec3f(geom.w / 0.6), 1.0); }
  let p = vec2f(uv.x * asp, uv.y);
  let q = geom.yz;
  // the studio, seen in the film: a broad warm key, brighter towards the top left, and the
  // wallpaper as fill
  // the key: a broad warm light filling the film, brighter towards the top left, falling off at
  // the far corners
  let kg = (0.5 + 0.5 * smoothstep(0.75, -0.55, q.x + 0.7 * q.y)) * (1.0 - smoothstep(0.35, 0.75, length(q * vec2f(0.8, 1.15))));
  let flm = key * (kg * keyI) + fill * (wallFill * fillI);
  // behind the film: the desktop picture with the lights down (a trace of its colour: the room's
  // warm near-black, not the picture's hue), and the room itself
  let wl = dot(wallBack, vec3f(0.2126, 0.7152, 0.0722));
  let back = mix(vec3f(wl) * vec3f(1.0, 0.93, 0.84), wallBack, 0.2) * backDim + vec3f(0.0022, 0.0021, 0.0020);

  // the film's extent: forming (a disc growing from bo) and bursting (a hole growing from xo)
  var film = 1.0;
  var cover = 1.0;
  var rim = vec3f(0.0);
  if (br >= 0.0) {
    let d = length(p - bo);
    // a forming film is a weak reflector: the desktop shows through it while the lights go down
    film = smoothstep(br + px * 1.5, br - px * 1.5, d) * (0.3 + 0.7 * dim);
    cover = dim;
    let e = (d - br) / (px * 3.0);
    // the forming rim: warm light with a touch of the system accent colour
    rim += mix(vec3f(1.0, 0.82, 0.58), accent * 1.4, 0.3 * stripI) * exp(-e * e) * 0.55 * (1.0 - smoothstep(0.75, 1.0, dim)) * smoothstep(0.0, 0.03, br);
  }
  if (xr > 0.0) {
    let d = length(p - xo);
    let a = atan2(p.y - xo.y, p.x - xo.x);
    let rr = xr * (1.0 + 0.022 * (lm_noise(vec2f(a * 3.0 + seed, 1.7)) - 0.5) + 0.012 * (lm_noise(vec2f(a * 19.0, seed)) - 0.5));
    let outside = smoothstep(rr - px * 1.5, rr + px * 1.5, d);
    film *= outside;
    // a short shade trailing the rim, then the desktop as it is
    cover *= max(outside, smoothstep(rr - 0.22, rr, d) * 0.45);
    let e = (d - rr) / (px * 2.2);
    rim += vec3f(1.0, 0.9, 0.72) * exp(-e * e) * 1.6;
    // droplets flung behind the rim
    let bins = 220.0;
    let bi = floor((a + 3.14159265) / 6.2831853 * bins);
    let hsh = lm_hash(vec2f(bi, 17.0 + seed));
    let ang = (bi + 0.5 + (hsh.x - 0.5) * 0.8) / bins * 6.2831853 - 3.14159265;
    let rd = rr * (0.78 + 0.2 * hsh.y);
    let dp = xo + vec2f(cos(ang), sin(ang)) * rd;
    let dd = length(p - dp) / (px * (1.2 + 2.2 * hsh.x));
    rim += vec3f(1.0, 0.92, 0.8) * exp(-dd * dd) * step(0.45, hsh.y) * 2.2 * exp(-xage * 5.0);
  }
  var L = flm * film + back * cover + rim;
  var a = clamp(max(cover, film), 0.0, 1.0);

  // exposure, tone mapping, sRGB, dither
  var o = lm_srgb(clamp(lm_neutral(L * exposure), vec3f(0.0), vec3f(1.0)));
  o += (lm_ign(frag + seed * 13.0) + lm_ign(frag.yx * 1.31 + 7.0 + seed) - 1.0) / 255.0;
  o = clamp(o, vec3f(0.0), vec3f(1.0));
  // nothing behind the window (headless, a development window): the desktop is drawn here
  o += (1.0 - a) * desk * drawDesk;
  a = mix(a, 1.0, drawDesk);
  // the drawn pointer (recordings)
  if (cursor.z > 0.0 && cursor.w > 0.0) {
    let c = lm_cursor(frag, cursor.xy, cursor.z) * cursor.w;
    o = mix(o * (1.0 - c.z * 0.35), vec3f(c.y / max(cursor.w, 1e-3)), c.x);
    a = max(a, max(c.x, c.z * 0.35));
  }
  return vec4f(o, a);
}`, [
  noiseLib,
  wgsl(/* wgsl */ `
fn lm_box(q: vec2f, c: vec2f, half: vec2f, r: f32, soft: f32) -> f32 {
  let d = abs(q - c) - half + vec2f(r);
  let sd = length(max(d, vec2f(0.0))) + min(max(d.x, d.y), 0.0) - r;
  return 1.0 - smoothstep(-soft, soft, sd);
}`),
  wgsl(/* wgsl */ `
fn lm_ign(p: vec2f) -> f32 { return fract(52.9829189 * fract(dot(p, vec2f(0.06711056, 0.00583715)))); }`),
  wgsl(/* wgsl */ `
fn lm_srgb(c: vec3f) -> vec3f {
  return select(c * 12.92, pow(c, vec3f(1.0 / 2.4)) * 1.055 - 0.055, c > vec3f(0.0031308));
}`),
  // Khronos PBR Neutral tone mapping (Khronos 3D Formats Working Group, 2024)
  wgsl(/* wgsl */ `
fn lm_neutral(c0: vec3f) -> vec3f {
  let start = 0.8 - 0.04;
  let desat = 0.15;
  var c = c0;
  let x = min(c.r, min(c.g, c.b));
  let off = select(0.04, x - 6.25 * x * x, x < 0.08);
  c -= off;
  let peak = max(c.r, max(c.g, c.b));
  if (peak < start) { return c; }
  let d = 1.0 - start;
  let np = 1.0 - d * d / (peak + d - start);
  c *= np / peak;
  let g = 1.0 - 1.0 / (desat * (peak - np) + 1.0);
  return mix(c, vec3f(np), g);
}`),
  // the pointer: an arrow (tip at 'at', 'scale' device px per point) as a signed distance to its
  // outline: x = coverage, y = 1 inside the white fill / 0 on the black outline, z = its shadow
  wgsl(/* wgsl */ `
fn lm_cursor(frag: vec2f, at: vec2f, scale: f32) -> vec3f {
  var pts = array<vec2f, 7>(vec2f(0.0, 0.0), vec2f(0.0, 16.6), vec2f(4.1, 12.9), vec2f(6.9, 19.3),
                            vec2f(9.5, 18.2), vec2f(6.8, 12.0), vec2f(12.0, 12.0));
  let pp = (frag - at) / scale;
  var dmin = 1e9;
  var inside = false;
  for (var i = 0u; i < 7u; i++) {
    let a = pts[i];
    let b = pts[(i + 1u) % 7u];
    let ab = b - a;
    let t = clamp(dot(pp - a, ab) / dot(ab, ab), 0.0, 1.0);
    dmin = min(dmin, length(pp - a - ab * t));
    if ((a.y > pp.y) != (b.y > pp.y) && pp.x < (b.x - a.x) * (pp.y - a.y) / (b.y - a.y) + a.x) { inside = !inside; }
  }
  let sd = select(dmin, -dmin, inside) * scale; // device px
  let cover = 1.0 - smoothstep(-0.5, 0.5, sd - 1.3 * scale);
  let fillv = 1.0 - smoothstep(-0.6, 0.6, sd + 0.15 * scale);
  // the shadow: the same shape, a little lower, soft
  var sdmin = 1e9;
  var sin_ = false;
  let ps = pp - vec2f(0.0, 1.6);
  for (var i = 0u; i < 7u; i++) {
    let a = pts[i];
    let b = pts[(i + 1u) % 7u];
    let ab = b - a;
    let t = clamp(dot(ps - a, ab) / dot(ab, ab), 0.0, 1.0);
    sdmin = min(sdmin, length(ps - a - ab * t));
    if ((a.y > ps.y) != (b.y > ps.y) && ps.x < (b.x - a.x) * (ps.y - a.y) / (b.y - a.y) + a.x) { sin_ = !sin_; }
  }
  let ssd = select(sdmin, -sdmin, sin_);
  let shadow = (1.0 - smoothstep(-1.5, 3.0, ssd)) * 0.55;
  return vec3f(cover, fillv, shadow);
}`),
]);

/** The parameters of a picture: the studio, the film's extent, the pointer. */
export interface ViewState {
  time: number;
  keyI: number; fillI: number; stripI: number;
  accent: THREE.Color;
  /** how much of the desktop picture shows behind the film (lights down: ~0.05) */
  backDim: number;
  bulge: number; ripple: number;
  exposure: number;
  /** forming: disc centre (uv), radius (screen heights; < 0: not forming, full film), how dark the
   *  desktop outside it is already (0..1), extra thickness at its rim (µm) */
  bloom: { o: THREE.Vector2; r: number; dim: number; thick: number };
  /** bursting: hole centre (uv), radius (screen heights; 0: none), seconds since it burst */
  burst: { o: THREE.Vector2; r: number; age: number; thick: number };
  /** the drawn pointer: device px, scale (device px per point), opacity (0: hidden) */
  cursor: { x: number; y: number; scale: number; alpha: number };
  seed: number;
}

/** a cubic B-spline read of a texture of `size` texels from four bilinear taps (Sigg & Hadwiger) */
export function bspline(t: THREE.Texture, uv: any, size: any) {
  const coord = uv.mul(size).sub(0.5);
  const i: any = floor(coord);
  const f = coord.sub(i);
  const f2 = f.mul(f), f3 = f2.mul(f);
  const w0 = f.oneMinus().mul(f.oneMinus()).mul(f.oneMinus()).div(6);
  const w1 = f3.mul(3).sub(f2.mul(6)).add(4).div(6);
  const w2 = f3.mul(-3).add(f2.mul(3)).add(f.mul(3)).add(1).div(6);
  const w3 = f3.div(6);
  const g0 = w0.add(w1), g1 = w2.add(w3);
  const h0 = i.sub(0.5).add(w1.div(g0)).div(size);
  const h1 = i.add(1.5).add(w3.div(g1)).div(size);
  const tap = (x: any, y: any) => texture(t, vec2(x, y));
  return g0.y.mul(g0.x.mul(tap(h0.x, h0.y)).add(g1.x.mul(tap(h1.x, h0.y))))
    .add(g1.y.mul(g0.x.mul(tap(h0.x, h1.y)).add(g1.x.mul(tap(h1.x, h1.y)))));
}

export class FilmView {
  readonly material = new THREE.NodeMaterial();
  readonly quad: THREE.QuadMesh;
  private readonly u = {
    time: uniform(0), asp: uniform(1), px: uniform(0.001),
    keyI: uniform(0.6), fillI: uniform(0.3), stripI: uniform(1), accent: uniform(new THREE.Color(0.2, 0.45, 1)),
    backDim: uniform(0.05), bulge: uniform(0.05), ripple: uniform(0.0016), exposure: uniform(1),
    bo: uniform(new THREE.Vector2()), br: uniform(-1), dim: uniform(1), bthick: uniform(0),
    xo: uniform(new THREE.Vector2()), xr: uniform(0), xage: uniform(0), xthick: uniform(0),
    seed: uniform(0), drawDesk: uniform(0), cursor: uniform(new THREE.Vector4()), debug: uniform(0),
    wallScale: uniform(new THREE.Vector2(1, 1)),
  };

  /** `wall`: the desktop picture; `blur`: the same, tiny (a few dozen texels across: smooth light) */
  constructor(sim: FilmSim, lut: THREE.Texture, wall: THREE.Texture, blur: THREE.Texture) {
    const u = this.u;
    const T = sim.thickness;
    const uv = screenUV;
    // 1. thickness: cubic B-spline from four bilinear taps
    const h = bspline(T, uv, vec2(sim.TW, sim.TH)).x;
    // its slope, per screen height (central differences 1.5 texels apart)
    const dx = float(1.5 / sim.TW), dy = float(1.5 / sim.TH);
    const gx = texture(T, uv.add(vec2(dx, 0))).x.sub(texture(T, uv.sub(vec2(dx, 0))).x).div(dx.mul(2).mul(u.asp));
    const gy = texture(T, uv.add(vec2(0, dy))).x.sub(texture(T, uv.sub(vec2(0, dy))).x).div(dy.mul(2));
    // 2. geometry → where in the colour table, where the reflection looks
    const geom = geomFn({
      uv, h0: h, grad: vec2(gx, gy), asp: u.asp, t: u.time, bulge: u.bulge, ripple: u.ripple,
      bo: u.bo, br: u.br, bthick: u.bthick, xo: u.xo, xr: u.xr, xthick: u.xthick,
    });
    const key = texture(lut, vec2(geom.x, 0.25)).rgb;
    const fill = texture(lut, vec2(geom.x, 0.75)).rgb;
    // 3./4. the wallpaper: as the film's fill light (blurred, seen in reflection) and behind it
    const wuv = (p: any) => p.sub(0.5).mul(u.wallScale).add(0.5);
    const img = blur.image as { width: number; height: number };
    const bsize = vec2(img.width, img.height);
    const wallFill = bspline(blur, wuv(uv.add(geom.yz.mul(0.32))), bsize).rgb;
    const wallBack = bspline(blur, wuv(uv), bsize).rgb;
    const desk = texture(wall, wuv(uv)).level(float(0)).rgb;
    const deskSrgb = desk.pow(vec3(1 / 2.2)); // the desktop as the compositor would show it (encoded)
    this.material.fragmentNode = composeFn({
      uv, frag: screenCoordinate.xy, geom, key, fill, wallFill, wallBack, desk: deskSrgb,
      asp: u.asp, px: u.px, t: u.time, keyI: u.keyI, fillI: u.fillI, stripI: u.stripI, accent: u.accent, backDim: u.backDim,
      bo: u.bo, br: u.br, dim: u.dim, xo: u.xo, xr: u.xr, xage: u.xage, seed: u.seed,
      exposure: u.exposure, drawDesk: u.drawDesk, cursor: u.cursor, debug: u.debug,
    });
    this.material.blending = THREE.NoBlending;
    this.material.depthTest = false;
    this.material.depthWrite = false;
    this.quad = new THREE.QuadMesh(this.material);
  }

  /** the screen (logical px) and the desktop picture's aspect, for the cover fit */
  layout(W: number, H: number, dpr: number, wallAspect: number) {
    const u = this.u;
    const asp = W / H;
    u.asp.value = asp;
    u.px.value = 1 / (H * dpr);
    if (wallAspect > asp) u.wallScale.value.set(asp / wallAspect, 1);
    else u.wallScale.value.set(1, wallAspect / asp);
  }

  set drawDesktop(on: boolean) { this.u.drawDesk.value = on ? 1 : 0; }
  /** 0: the picture; 1: thickness as grey; 2: the colour table (tests) */
  set debug(v: number) { this.u.debug.value = v; }

  update(s: ViewState) {
    const u = this.u;
    u.time.value = s.time;
    u.keyI.value = s.keyI; u.fillI.value = s.fillI; u.stripI.value = s.stripI;
    (u.accent.value as THREE.Color).copy(s.accent);
    u.backDim.value = s.backDim; u.bulge.value = s.bulge; u.ripple.value = s.ripple; u.exposure.value = s.exposure;
    u.bo.value.set(s.bloom.o.x * u.asp.value, s.bloom.o.y); u.br.value = s.bloom.r; u.dim.value = s.bloom.dim; u.bthick.value = s.bloom.thick;
    u.xo.value.set(s.burst.o.x * u.asp.value, s.burst.o.y); u.xr.value = s.burst.r; u.xage.value = s.burst.age; u.xthick.value = s.burst.thick;
    u.seed.value = s.seed;
    u.cursor.value.set(s.cursor.x, s.cursor.y, s.cursor.scale, s.cursor.alpha);
  }

  render(renderer: THREE.WebGPURenderer) {
    this.quad.render(renderer);
  }
}
