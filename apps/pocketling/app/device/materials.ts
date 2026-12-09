// Ported from Pocketling by Kevin Ngo (https://x.com/kevin_t_ngo), https://github.com/kevintngo/pocketling, MIT.
//
// The toy's materials. Upstream patches three's WebGL physical shader with onBeforeCompile (wear,
// orange peel, grain, inked keys, baked occlusion, the lens's own reflection); here the same code is
// hung on MeshPhysicalNodeMaterial's node slots: colorNode, roughnessNode, normalNode,
// clearcoatNormalNode, clearcoat(Roughness)Node, sheenNode, aoNode, emissiveNode and, for the lens,
// outputNode. The surface functions themselves are WGSL (wgsl.ts), the same maths as upstream's GLSL.
import {
  Color, CustomBlending, MeshPhysicalNodeMaterial, MeshStandardNodeMaterial, OneFactor, OneMinusSrcAlphaFactor,
  Texture, Vector2, Vector4,
} from 'three/webgpu';
import { Fn, attribute, cameraPosition, clamp, dFdx, dFdy, dot, float, int, length, materialClearcoat, materialClearcoatRoughness, materialColor, materialRoughness, materialSheen, max, mix, modelWorldMatrix, normalLocal, normalView, normalize, output, pmremTexture, positionLocal, positionViewDirection, positionWorld, pow, reflect, transformNormalToView, uniform, vec3, vec4 } from 'three/tsl';
import { wgsl } from './tsl';
import * as W from './wgsl';
import type { ButtonDims } from './shape';

type Kind = 'gloss' | 'grain' | 'rubber' | 'zinc' | 'lens' | 'mask';
const SITE: Record<string, number> = { none: 0, front: 1, bezel: 2, lens: 3, back: 4, button: 5 };

export const shared = {
  uLensRect: uniform(new Vector4(0, 0.8, 1.744, 0.394)),
  uLensBox: uniform(new Vector4(0, 1.5, 82, 1.4)),
};

// the lens: the soft box's sweep and the bevel around the window (upstream's opaque_fragment patch)
const lensBevel = wgsl(/* wgsl */ `
fn pkf_lensBevel(o: vec3f, rect: vec4f, fw: f32) -> vec3f {
  let q0 = o.xy - rect.xy;
  let q = abs(q0) - (rect.z - rect.w);
  let dE = length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0) - rect.w;
  var g2 = select(select(vec2f(0.0, 1.0), vec2f(1.0, 0.0), q.x > q.y), normalize(q), q.x > 0.0 && q.y > 0.0);
  g2 *= sign(q0);
  let BEV = 0.016;
  let band = smoothstep(-BEV - fw, -BEV + fw, dE) * (1.0 - smoothstep(-fw, 0.0, dE));
  return vec3f(g2, band);
}`);
const lensAdd = wgsl(/* wgsl */ `
fn pkf_lensAdd(P: vec3f, Nw: vec3f, cam: vec3f, box: vec4f, lensF: f32, oil: f32, dust: f32, refl: f32, band: f32, bev: vec3f) -> vec4f {
  let R = reflect(normalize(P - cam), Nw);
  let t = (box.z - P.z) / max(R.z, 1e-3);
  let H = P.xy + R.xy * t - box.xy;
  let u = dot(H, vec2f(-0.7071, 0.7071));
  let bx = smoothstep(0.2, 5.6, u) * step(0.0, R.z);
  let boxL = bx * box.w * (0.75 + 2.2 * oil);
  var add = vec3f(0.98, 0.99, 1.0) * boxL * lensF;
  add += dust * (0.08 * boxL + 1.5 * refl + 0.003);
  var a = dust * 0.08;
  add += band * (bev + 0.003);
  a += band * 0.55;
  return vec4f(add, a);
}`);

interface Opts { kind: Kind; site: keyof typeof SITE; env: Texture; haze?: number }

/** upstream's patch(): the common prelude, then each kind's colour / normal / roughness / extras */
function patch(mat: MeshPhysicalNodeMaterial, o: Opts) {
  const { kind } = o;
  const vObj = positionLocal;
  const pkN = normalize(normalLocal);
  const bake = attribute('bake', 'vec4');
  // the filter width, in object-space cm per pixel (derivatives here, in uniform control flow)
  const fw = max(length(dFdx(vObj)), length(dFdy(vObj))).add(1e-6).toVar('pkFw');
  const wr = W.wear({ o: vObj, n: pkN, fw, site: int(SITE[o.site]) }).toVar('pkWear');
  const oil = wr.x, scr = wr.y, dust = wr.z;
  const worn = W.worn({ o: vObj, g: bake.g }).toVar('pkWorn');
  const occD = W.occ({ b: bake }).toVar('pkOcc');
  const toView = (n: any) => normalize(transformNormalToView(n));
  mat.aoNode = occD;

  if (kind === 'gloss') {
    const nv = toView(pkN).dot(positionViewDirection).saturate();
    mat.colorNode = W.glossColor({ c: materialColor.rgb, nv, front: float(o.site === 'front' ? 1 : 0), worn, dust, scr });
    mat.clearcoatNormalNode = toView(W.coatNormal({ o: vObj, n: pkN, fw }));
    mat.clearcoatRoughnessNode = clamp(materialClearcoatRoughness.add(oil.mul(0.2)).add(scr.mul(0.35)).add(worn.mul(0.06)).add(dust.mul(0.5)), 0, 1);
    mat.clearcoatNode = materialClearcoat.mul(dust.mul(0.9).oneMinus());
    mat.roughnessNode = clamp(materialRoughness.add(dust.mul(0.5)), 0, 1);
    if (o.haze) {
      // a faint milky haze in the coat (upstream adds it to the coat's indirect light)
      const nW = normalize(modelWorldMatrix.mul(vec4(W.coatNormal({ o: vObj, n: pkN, fw }), 0)).xyz);
      const vW = normalize(cameraPosition.sub(positionWorld));
      const r = normalize(mix(reflect(vW.negate(), nW), nW, 0.55 * 0.55));
      mat.emissiveNode = pmremTexture(o.env, r, float(0.55)).rgb.mul(o.haze).mul(occD);
    }
  } else if (kind === 'grain') {
    const g = W.grain({ o: vObj, n: pkN, fw, oil }).toVar('pkGrain');
    mat.normalNode = toView(g.xyz);
    mat.colorNode = W.grainColor({ c: materialColor.rgb, oil, dust });
    mat.roughnessNode = clamp(materialRoughness.add(g.w).sub(oil.mul(0.2)).sub(worn.mul(0.16)).add(dust.mul(0.3)).add(scr.mul(0.15)), 0.05, 1);
  } else if (kind === 'rubber') {
    const key = uniform(mat.userData.key as Vector4);
    const sink = mat.userData.sink as ReturnType<typeof uniform>;
    const ic = W.keyIcon({ o: vObj, key }).toVar('pkIcon');
    const ki = W.keyInk({ o: vObj, key, fw, inkD: ic.x }).toVar('pkInk');
    const inkD = ki.x, ink = ki.y, polish = ki.z;
    const lint = W.keyLint({ o: vObj, key, fw }).toVar('pkLint');
    mat.colorNode = W.keyColor({ c: materialColor.rgb, inkCol: uniform(mat.userData.ink as Color), inkD, ink, dust, lint });
    mat.normalNode = toView(W.keyNormal({ o: vObj, n: pkN, key, fw, inkD, inkG: ic.yz, ink, polish }));
    const r0 = clamp(materialRoughness.add(ki.w).sub(polish.mul(0.14)).add(dust.mul(0.3)).add(lint.x.mul(0.3)), 0.05, 1);
    mat.roughnessNode = mix(r0, float(0.34), ink);
    mat.sheenNode = materialSheen.mul(ink.mul(0.85).oneMinus());
    mat.aoNode = occD.mul(W.keySink({ o: vObj, sink }));
  } else if (kind === 'zinc') {
    const z = W.zinc({ o: vObj, n: pkN, fw }).toVar('pkZinc');
    mat.normalNode = toView(z.xyz);
    mat.roughnessNode = clamp(materialRoughness.add(z.w), 0.05, 1);
  } else if (kind === 'lens') {
    mat.roughnessNode = clamp(materialRoughness.add(oil.mul(0.16)).add(scr.mul(0.3)).add(dust.mul(0.6)), 0, 1);
    mat.outputNode = Fn(() => {
      const lensF = float(0.04).add(pow(normalView.dot(positionViewDirection).saturate().oneMinus(), 5).mul(0.96));
      const bv = lensBevel({ o: vObj, rect: shared.uLensRect, fw });
      const nbW = normalize(modelWorldMatrix.mul(vec4(bv.xy.mul(0.6), 0.8, 0)).xyz);
      const vW = normalize(cameraPosition.sub(positionWorld));
      const rW = normalize(mix(reflect(vW.negate(), nbW), nbW, 0.12 * 0.12));
      const bev = pmremTexture(o.env, nbW, float(1)).rgb.mul(Math.PI * 0.08).add(pmremTexture(o.env, rW, float(0.12)).rgb.mul(0.12));
      const Nw = normalize(modelWorldMatrix.mul(vec4(0, 0, 1, 0)).xyz);
      const refl = dot(output.rgb, vec3(0.3, 0.59, 0.11));
      const la = lensAdd({ P: positionWorld, Nw, cam: cameraPosition, box: shared.uLensBox, lensF, oil, dust, refl, band: bv.z, bev });
      return vec4(output.rgb.add(la.rgb), clamp(lensF.add(la.a), 0, 1));
    })();
  }
  return mat;
}

const srgb = (hex: string) => new Color(hex);

export function makeMaterials(keys: ButtonDims[], env: Texture) {
  const shellFront = patch(new MeshPhysicalNodeMaterial({
    name: 'shell_front', color: srgb('#10B3A3'), roughness: 0.42, metalness: 0,
    clearcoat: 1, clearcoatRoughness: 0.03, specularIntensity: 0.18, ior: 1.5,
  }), { kind: 'gloss', site: 'front', env, haze: 0.025 });

  const shellBack = patch(new MeshPhysicalNodeMaterial({
    name: 'shell_back', color: srgb('#0B8C84'), roughness: 0.6, metalness: 0, specularIntensity: 0.9,
  }), { kind: 'grain', site: 'back', env });

  const bezel = patch(new MeshPhysicalNodeMaterial({
    name: 'bezel', color: srgb('#F3E7CB'), roughness: 0.4, metalness: 0,
    clearcoat: 1, clearcoatRoughness: 0.14, specularIntensity: 0.2,
  }), { kind: 'gloss', site: 'bezel', env });

  const rubber = (id: ButtonDims['id'], hex: string, sheen: string, ink: string) => {
    const b = keys.find((k) => k.id === id)!;
    const m = new MeshPhysicalNodeMaterial({
      name: 'btn_' + id, color: srgb(hex), roughness: 0.4, metalness: 0, specularIntensity: 0.45,
      sheen: 0.25, sheenRoughness: 0.45, sheenColor: srgb(sheen),
    });
    m.userData.sink = uniform(new Vector2(0, 0));
    m.userData.key = new Vector4(b.x, b.y, b.r, 'abc'.indexOf(id));
    m.userData.ink = srgb(ink);
    return patch(m, { kind: 'rubber', site: 'button', env });
  };
  const btnA = rubber('a', '#FF6A55', '#ffb3a6', '#2B2430');
  const btnB = rubber('b', '#E2B034', '#f5d488', '#2B2430');
  const btnC = rubber('c', '#7A5AD0', '#b9a3f0', '#F3E7CB');

  const zinc = patch(new MeshPhysicalNodeMaterial({
    name: 'zinc', color: srgb('#c9ccd0'), metalness: 1, roughness: 0.3,
  }), { kind: 'zinc', site: 'none', env });

  const mask = patch(new MeshPhysicalNodeMaterial({
    name: 'mask', color: srgb('#050505'), roughness: 0.55, metalness: 0, specularIntensity: 0.5,
  }), { kind: 'mask', site: 'none', env });

  const lens = patch(new MeshPhysicalNodeMaterial({
    name: 'lens', color: 0x000000, roughness: 0.02, metalness: 0, ior: 1.5, specularIntensity: 1,
    transparent: true, depthWrite: false,
    blending: CustomBlending, blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor,
    blendSrcAlpha: OneFactor, blendDstAlpha: OneMinusSrcAlphaFactor,
  }), { kind: 'lens', site: 'lens', env });

  const chain = new MeshStandardNodeMaterial({ name: 'chain', color: srgb('#d4d6d9'), metalness: 1, roughness: 0.16 });

  return { shellFront, shellBack, bezel, btnA, btnB, btnC, zinc, mask, lens, chain };
}

