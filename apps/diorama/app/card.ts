// One diorama: a Portrait photo as up to three layers seen through a window.
//
//   sky     a flat backdrop far behind (only when the photo has a sky matte): the sky, extended under
//           the skyline, slowly breathing
//   back    the background as a relief from its disparity, the person's hole filled (prep.ts)
//   person  the person cut out by their matte, a gentle relief from the matte's interior
//
// Every layer's vertex sits on the ray from the canonical eye (where the camera rests) through its
// pixel, so from that eye the layers line up exactly. Their colours are de-contaminated against what
// is behind them (F = (C - (1 - a)·B) / a), so at rest the composite is the photo itself, pixel for
// pixel; looking around reveals the filled background instead of a halo. Everything is clipped by the
// window: a rounded rectangle in the plane of the subject (z = 0), so the subject stays put while
// the background slides behind the frame.
//
// Uniform-only updates per frame; a slot's materials are built once and reused for every photo it
// shows (textures swapped), so loading a photo never compiles a shader.
import * as THREE from "three/webgpu";
import * as TSL from "three/tsl";
// TSL's typings fight shader-style code: the nodes are typed loosely here
const {
  Fn, uniform, texture, uv, vec2, vec3, vec4, float, mix, smoothstep, clamp, max, min, abs, varying,
  fwidth, normalize, dot, length, sin, cos, inverseSqrt, pow, exp, If, select, floor, fract,
} = TSL as any;
import type { Prepared } from "./prep.ts";

type Node = any;

function dataTex(data: ArrayBufferView, w: number, h: number, format: THREE.PixelFormat, type: THREE.TextureDataType, srgb = false): THREE.DataTexture {
  const t = new THREE.DataTexture(data as any, w, h, format, type);
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearFilter;
  t.generateMipmaps = false;
  t.wrapS = t.wrapT = THREE.MirroredRepeatWrapping;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}

/** A placeholder with the format the real texture has, so swapping never changes a pipeline. Every
 *  texture node gets its own: three.js merges texture nodes that share a texture when it builds a
 *  shader, and two slots (the person and the sky matte) would become one binding. */
function blank(kind: "rgba" | "red" | "pack" | "photo"): THREE.DataTexture {
  if (kind === "red") return dataTex(new Uint8Array([0]), 1, 1, THREE.RedFormat, THREE.UnsignedByteType);
  if (kind === "pack") return dataTex(new Float32Array([0, 0, 0, 0]), 1, 1, THREE.RGBAFormat, THREE.FloatType);
  if (kind === "rgba") return dataTex(new Uint8Array([0, 0, 0, 255]), 1, 1, THREE.RGBAFormat, THREE.UnsignedByteType, true);
  const t = dataTex(new Uint8Array(4 * 4 * 4).fill(0), 4, 4, THREE.RGBAFormat, THREE.UnsignedByteType, true);
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  return t;
}

/** A matte, mipmapped: sampled with the same blur as the picture, it says how far a blurred
 *  picture is coloured by the person (depth of field must not spread their edge into the sky). */
export function matteTexture(m: { width: number; height: number; data: Uint8Array }) {
  const t = dataTex(m.data, m.width, m.height, THREE.RedFormat, THREE.UnsignedByteType);
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  return t;
}
export function prepTextures(p: Prepared) {
  return {
    fill: dataTex(p.fill, p.gw, p.gh, THREE.RGBAFormat, THREE.UnsignedByteType, true),
    skyFill: p.skyFill ? dataTex(p.skyFill, p.gw, p.gh, THREE.RGBAFormat, THREE.UnsignedByteType, true) : null,
    pack: dataTex(p.pack, p.gw, p.gh, THREE.RGBAFormat, THREE.FloatType),
  };
}

import { DEPTH_BACK } from "./prep.ts";
export { DEPTH_BACK };
/** how much the person's own relief counts */
const PERSON_RELIEF = 0.45;

export class Card {
  readonly group = new THREE.Group();
  readonly U = {
    aspect: uniform(0.75),
    d0: uniform(2.0),
    relief: uniform(0.0),
    kbg: uniform(0.5),
    kfg: uniform(0.1),
    kp: uniform(PERSON_RELIEF),
    dp: uniform(0.7),
    skyT: uniform(-0.3),
    cam: uniform(new THREE.Vector3(0, 0, 2)),
    fade: uniform(0.0),
    bright: uniform(1.0),
    dof: uniform(0.0),
    focus: uniform(0.0),
    light: uniform(new THREE.Vector3(0, 0.4, 1.2)),
    lightAmt: uniform(0.0),
    time: uniform(0.0),
    skyAnim: uniform(0.0),
    hasPerson: uniform(0.0),
    hasSky: uniform(0.0),
    corner: uniform(0.022),
    texel: uniform(new THREE.Vector2(1 / 240, 1 / 320)),
    mtexel: uniform(new THREE.Vector2(1 / 1512, 1 / 2016)),
    /** the matte mip level whose blur spans about 1 % of the picture */
    mLod: uniform(4.0),
    liveMix: uniform(0.0),
    liveBlend: uniform(0.0),
    tilt: uniform(0.0),
    glow: uniform(0.0),
    glowLod: uniform(8.0),
  };
  private readonly blanks = {
    photo: blank("photo"), fill: blank("rgba"), skyFill: blank("rgba"), pack: blank("pack"),
    person: blank("red"), sky: blank("red"), liveA: blank("rgba"), liveB: blank("rgba"),
  };
  readonly T = {
    photo: texture(this.blanks.photo),
    fill: texture(this.blanks.fill),
    skyFill: texture(this.blanks.skyFill),
    pack: texture(this.blanks.pack),
    person: texture(this.blanks.person),
    sky: texture(this.blanks.sky),
    liveA: texture(this.blanks.liveA),
    liveB: texture(this.blanks.liveB),
  };
  readonly sky: THREE.Mesh;
  readonly back: THREE.Mesh;
  readonly person: THREE.Mesh;
  /** the stage's light spilling onto the wall behind it */
  readonly glow: THREE.Mesh;

  constructor(geos: { back: THREE.BufferGeometry; person: THREE.BufferGeometry; sky: THREE.BufferGeometry }) {
    this.sky = new THREE.Mesh(geos.sky, this.material(0, 0.5));
    this.back = new THREE.Mesh(geos.back, this.material(1, 0.12));
    this.person = new THREE.Mesh(geos.person, this.material(2, 0));
    this.glow = new THREE.Mesh(geos.sky, this.glowMaterial());
    for (const [i, m] of [this.sky, this.back, this.person].entries()) {
      m.frustumCulled = false;
      m.renderOrder = i;
      this.group.add(m);
    }
    this.glow.frustumCulled = false;
    this.glow.renderOrder = -0.5;
    this.group.add(this.glow);
  }

  /** A wide soft wash of the picture's colours (its smallest mips) behind the window, fading out
   *  away from it, added to the room. */
  private glowMaterial(): THREE.MeshBasicNodeMaterial {
    const { U, T } = this;
    const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending });
    const SPREAD = 1.1; // past the edge, in picture widths / heights
    const uvL = uv().mul(1 + 2 * SPREAD).sub(SPREAD);
    m.positionNode = vec3(uvL.x.sub(0.5).mul(U.aspect), uvL.y.sub(0.5), float(-0.3));
    const vQ: Node = varying(vec2(uvL.x.sub(0.5).mul(U.aspect), uvL.y.sub(0.5)), "vQ");
    m.colorNode = Fn(() => {
      const q = vQ;
      const half = vec2(U.aspect.mul(0.5), 0.5);
      const dd = abs(q).sub(half);
      const d = length(max(dd, vec2(0))).add(min(max(dd.x, dd.y), 0));
      const fall = float(1).sub(smoothstep(-0.05, 0.85, d));
      const iuv = vec2(q.x.div(U.aspect).add(0.5), float(0.5).sub(q.y));
      const c = T.photo.sample(clamp(iuv, 0, 1)).level(U.glowLod).rgb;
      return vec4(c.mul(fall.mul(fall)).mul(U.glow), 1);
    })();
    return m;
  }

  /** layer 0 sky, 1 background, 2 person; `margin`: how far the layer runs past the photo (uv) */
  private material(layer: 0 | 1 | 2, margin: number): THREE.MeshBasicNodeMaterial {
    const { U, T } = this;
    const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, depthTest: false, side: THREE.DoubleSide });

    // ---- vertex: the relief along the canonical eye's rays
    const uvL = uv().mul(1 + 2 * margin).sub(margin);
    const iuvV = vec2(uvL.x, float(1).sub(uvL.y));
    const pkv: Node = T.pack.sample(iuvV).level(0);
    const dBack: Node = pkv.x.sub(U.dp);
    const tRaw: Node = layer === 1 ? select(dBack.lessThan(0), U.kbg.mul(dBack), U.kfg.mul(dBack)) : layer === 2 ? U.kp.mul(pkv.y.sub(U.dp)) : U.skyT;
    const tDepth: Node = tRaw.mul(U.relief);
    const sc = float(1).sub(tDepth.div(U.d0));
    // the no-depth fallback: a gentle tilt of the whole picture about its centre line
    const tilted = tDepth.add(U.tilt.mul(uvL.y.sub(0.5)));
    const pos = vec3(uvL.x.sub(0.5).mul(U.aspect).mul(sc), uvL.y.sub(0.5).mul(sc), tilted);
    m.positionNode = pos;
    const vLocal: Node = varying(pos, "vLocal");
    const vIuv: Node = varying(iuvV, "vIuv");
    const vT: Node = varying(tDepth, "vT");

    // ---- fragment
    m.colorNode = Fn(() => {
      const iuv = vIuv;
      // the window: where the ray from the eye through this fragment crosses z = 0
      const C = U.cam;
      const s = C.z.div(max(C.z.sub(vLocal.z), 1e-4));
      const q = C.xy.add(vLocal.xy.sub(C.xy).mul(s));
      const half = vec2(U.aspect.mul(0.5), 0.5);
      const dd = abs(q).sub(half).add(U.corner);
      const sd = length(max(dd, vec2(0))).add(min(max(dd.x, dd.y), 0)).sub(U.corner);
      const win = clamp(float(0.5).sub(sd.div(max(fwidth(sd), 1e-5))), 0, 1);

      // depth of field: blur grows with the distance from the focus plane
      const coc = clamp(abs(vT.sub(U.focus)).mul(14), 0, 4.5).mul(U.dof);
      // the picture: the still, or a Live Photo's frames (two, blended at display rate) while it plays
      const photoAt = (p: Node, bias: Node) => {
        const c = T.photo.sample(p).bias(bias).rgb.toVar();
        If(U.liveMix.greaterThan(0.0), () => {
          c.assign(mix(c, mix(T.liveA.sample(p).rgb, T.liveB.sample(p).rgb, U.liveBlend), U.liveMix));
        });
        return c;
      };

      const rgb = vec3(0).toVar();
      const alpha = float(1).toVar();
      let hScale: Node = float(0);
      if (layer === 0) {
        // the sky breathes: a slow warp and a band of light drifting through it
        const tt = U.time;
        const w = vec2(
          sin(iuv.y.mul(9.0).add(tt.mul(0.31))).add(sin(iuv.x.mul(6.3).sub(tt.mul(0.23)).add(iuv.y.mul(4.0)))),
          cos(iuv.x.mul(7.7).add(tt.mul(0.27))).add(sin(iuv.y.mul(5.1).add(tt.mul(0.19)))),
        ).mul(0.0022).mul(U.skyAnim);
        const wuv = iuv.add(w);
        const band = exp(pow(iuv.x.mul(0.8).add(iuv.y.mul(0.6)).sub(tt.mul(0.045).mod(2.4).sub(0.6)), 2).mul(-18));
        // the photo's own sky where it is surely sky (and not the edge of a person), its fill elsewhere
        const wP = smoothstep(0.3, 1.0, T.sky.sample(wuv).x).mul(float(1).sub(smoothstep(0.0, 0.06, T.person.sample(wuv).bias(coc.add(0.5)).x.mul(U.hasPerson))));
        const sky = mix(T.skyFill.sample(wuv).rgb, photoAt(wuv, coc), wP);
        rgb.assign(sky.mul(float(1).add(band.mul(0.09).mul(U.skyAnim))));
      } else {
        const aP = T.person.sample(iuv).x.mul(U.hasPerson);
        // the person's coverage of the picture as blurred here (= aP at rest)
        // (a little: a wide band would put the smooth fill where the real background is)
        const aPb = max(aP, T.person.sample(iuv).bias(min(coc, 1.2)).x.mul(U.hasPerson).sub(0.08).mul(1.6));
        // what is behind the person: near their edge, the real background just outside it (sampled
        // along the matte's outward normal: it keeps a shadow or a wall's tone that the smooth fill
        // averages away), deeper in, the fill
        const behind = (bias: Node) => {
          const L = U.mLod;
          const st = U.mtexel.mul(pow(float(2), L));
          const mb = T.person.sample(iuv).level(L).x;
          const gx = T.person.sample(iuv.add(vec2(st.x, 0))).level(L).x.sub(T.person.sample(iuv.sub(vec2(st.x, 0))).level(L).x);
          const gy = T.person.sample(iuv.add(vec2(0, st.y))).level(L).x.sub(T.person.sample(iuv.sub(vec2(0, st.y))).level(L).x);
          // in texel units: the outward normal, and how far inside the 0.5 contour this is
          const g = vec2(gx, gy);
          const glen = max(length(g), 1e-4);
          const nOut = g.negate().div(glen);
          const span = pow(float(2), L).mul(2);
          const inside = mb.sub(0.5).mul(span).div(glen);
          const reach = inside.add(span.mul(0.35));
          const off = nOut.mul(clamp(reach, 0, span.mul(3))).mul(U.mtexel);
          const q2 = iuv.add(off);
          const far = T.person.sample(q2).x;
          const w = float(1).sub(smoothstep(span.mul(1.2), span.mul(2.6), reach)).mul(float(1).sub(smoothstep(0.03, 0.25, far))).mul(smoothstep(0.02, 0.2, glen));
          // the smooth fill gets a photo's grain (a fixed hash per texel), so it doesn't read as a
          // plastic patch beside real pixels
          const px = floor(iuv.mul(vec2(1).div(U.mtexel)).mul(2));
          const grain = fract(sin(dot(px, vec2(12.9898, 78.233))).mul(43758.5453)).sub(0.5).mul(0.035);
          const smooth = T.fill.sample(iuv).rgb.mul(float(1).add(grain));
          return mix(smooth, photoAt(q2, bias), w.mul(U.hasPerson));
        };
        const P = photoAt(iuv, coc);
        // the background without the person (G)...
        if (layer === 1) {
          const G = mix(P, behind(coc), smoothstep(0.02, 0.14, aPb));
          rgb.assign(G);
          // ...de-contaminated against the sky behind it (as the sky layer shows it at rest)
          If(U.hasSky.greaterThan(0.0), () => {
            const aSky = T.sky.sample(iuv).x;
            const S0 = mix(T.skyFill.sample(iuv).rgb, P, smoothstep(0.3, 1.0, aSky).mul(float(1).sub(smoothstep(0.0, 0.06, max(aPb, T.person.sample(iuv).bias(coc.add(0.5)).x.mul(U.hasPerson))))));
            // where the sky goes on behind the person, the background is open to it too
            const aS = max(aSky, T.pack.sample(iuv).w);
            const aB = float(1).sub(aS);
            rgb.assign(clamp(G.sub(S0.mul(aS)).div(max(aB, 0.02)), 0, 1));
            alpha.assign(aB);
          });
          hScale = U.kbg.mul(U.relief).mul(2.5);
        } else {
          // ...and the person de-contaminated against it: F = (C - (1 - a)·G) / a
          const cocBack = clamp(abs(float(-DEPTH_BACK * 0.6).sub(U.focus)).mul(14), 0, 4.5).mul(U.dof);
          const aPbb = max(aP, T.person.sample(iuv).bias(min(cocBack, 1.2)).x.mul(U.hasPerson).sub(0.08).mul(1.6));
          const G = mix(photoAt(iuv, cocBack), behind(cocBack), smoothstep(0.02, 0.14, aPbb));
          rgb.assign(clamp(P.sub(G.mul(float(1).sub(aP))).div(max(aP, 0.02)), 0, 1));
          alpha.assign(aP);
          hScale = U.kp.mul(6.0);
        }
      }

      // the movable light: a dimmed room, a warm key with falloff, shading from the relief's normals
      if (layer !== 0) {
        If(U.lightAmt.greaterThan(0.001), () => {
          const ex = vec2(U.texel.x, 0), ey = vec2(0, U.texel.y);
          const hAt = (p: Node) => { const s4 = T.pack.sample(p); return layer === 1 ? s4.x : s4.y; };
          const hx = hAt(iuv.add(ex)).sub(hAt(iuv.sub(ex)));
          const hy = hAt(iuv.sub(ey)).sub(hAt(iuv.add(ey)));
          const N = normalize(vec3(hx.mul(hScale).div(U.texel.x.mul(2).mul(U.aspect)).negate(), hy.mul(hScale).div(U.texel.y.mul(2)).negate(), 1));
          const l = U.light.sub(vLocal);
          const d2 = dot(l, l);
          const ln = l.mul(inverseSqrt(d2));
          const diff = max(dot(N, ln), 0);
          const att = float(1).div(float(1).add(d2.mul(1.3)));
          const key = diff.mul(att).mul(1.05);
          const lit = vec3(0.44, 0.47, 0.56).add(vec3(1.0, 0.86, 0.68).mul(key));
          let shaded: Node = rgb.mul(mix(vec3(1), lit, U.lightAmt));
          if (layer === 2) {
            // a rim where the matte's edge faces the light
            const e = U.mtexel.mul(2.5);
            const gx = T.person.sample(iuv.add(vec2(e.x, 0))).x.sub(T.person.sample(iuv.sub(vec2(e.x, 0))).x);
            const gy = T.person.sample(iuv.sub(vec2(0, e.y))).x.sub(T.person.sample(iuv.add(vec2(0, e.y))).x);
            const g2 = vec2(gx, gy);
            const edge = clamp(length(g2).mul(1.4), 0, 1);
            const out2 = g2.negate().div(max(length(g2), 1e-4));
            const toL = normalize(U.light.xy.sub(vLocal.xy).add(vec2(1e-4, 0)));
            const rim = edge.mul(max(dot(out2, toL), 0)).mul(att).mul(1.6);
            shaded = shaded.add(vec3(1.0, 0.72, 0.42).mul(rim).mul(U.lightAmt));
          }
          rgb.assign(shaded);
        });
      }
      return vec4(rgb.mul(U.bright), alpha.mul(win).mul(U.fade));
    })();
    return m;
  }

  /** Point the slot at a photo's textures. */
  setTextures(t: { photo: THREE.Texture; fill: THREE.Texture; skyFill: THREE.Texture | null; pack: THREE.Texture; person: THREE.Texture | null; sky: THREE.Texture | null }) {
    this.T.photo.value = t.photo;
    this.T.fill.value = t.fill;
    this.T.skyFill.value = t.skyFill ?? t.fill;
    this.T.pack.value = t.pack;
    this.T.person.value = t.person ?? this.blanks.person;
    this.T.sky.value = t.sky ?? this.blanks.sky;
  }
  setPhoto(tex: THREE.Texture) { this.T.photo.value = tex; }
  setLive(a: THREE.Texture | null, b: THREE.Texture | null) {
    this.T.liveA.value = a ?? this.blanks.liveA;
    this.T.liveB.value = b ?? a ?? this.blanks.liveB;
  }
  /** back to placeholders (no picture, no depth) */
  clear() {
    for (const k of Object.keys(this.blanks) as (keyof Card["blanks"])[]) this.T[k].value = this.blanks[k];
    this.setLive(null, null);
    this.U.fade.value = 0;
    this.U.liveMix.value = 0;
  }
}

/** A grid in the unit square (uv 0..1, v up) for the layers. */
export function grid(nx: number, ny: number): THREE.BufferGeometry {
  return new THREE.PlaneGeometry(1, 1, nx, ny);
}
