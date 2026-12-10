// Ported from Pocketling by Kevin Ngo (https://x.com/kevin_t_ngo), https://github.com/kevintngo/pocketling, MIT.
//
// The lens: the scene in a 4x multisampled half-float target, a little bloom from the brightest
// highlights (a prefilter with a soft knee, five halvings, a tent upsample back), then one pass to
// the window: bloom, a soft vignette, exposure, three's Neutral tone mapping, sRGB and fine grain.
// Upstream's ShaderMaterials as NodeMaterials on QuadMesh passes. One change for the desktop: the
// window is transparent, so the picture carries alpha (the toy's coverage and its shadow) and the
// final pass tone maps the colour un-premultiplied, then premultiplies it again for the compositor.
import {
  AdditiveBlending, HalfFloatType, LinearFilter, Matrix4, NoBlending, NodeMaterial, QuadMesh, RenderTarget, Vector2,
  type Camera, type Scene, type WebGPURenderer,
} from 'three/webgpu';
import { Fn, float, normalize, screenCoordinate, screenUV, texture, uniform, vec2, vec3, vec4 } from 'three/tsl';
import type { Lcd } from './lcd';
import { wgsl } from './tsl';

const prefilterFn = wgsl(/* wgsl */ `
fn pkf_bloomPrefilter(a0: vec3f, b0: vec3f, c0: vec3f, d0: vec3f, threshold: f32, knee: f32) -> vec4f {
  let a = pk_pick(a0, threshold, knee); let b = pk_pick(b0, threshold, knee);
  let c = pk_pick(c0, threshold, knee); let d = pk_pick(d0, threshold, knee);
  let wt = 1.0 / (1.0 + vec4f(dot(a, vec3f(0.33)), dot(b, vec3f(0.33)), dot(c, vec3f(0.33)), dot(d, vec3f(0.33))));
  return vec4f((a * wt.x + b * wt.y + c * wt.z + d * wt.w) / (wt.x + wt.y + wt.z + wt.w), 1.0);
}`, [wgsl(/* wgsl */ `
fn pk_pick(c: vec3f, threshold: f32, knee: f32) -> vec3f {
  let l = max(c.r, max(c.g, c.b));
  var soft = clamp(l - threshold + knee, 0.0, 2.0 * knee);
  soft = soft * soft / (4.0 * knee + 1e-4);
  let w = max(soft, l - threshold) / max(l, 1e-4);
  return c * w;
}`)]);

const finalFn = wgsl(/* wgsl */ `
fn pkf_final(scene: vec4f, bloom: vec3f, uv: vec2f, frag: vec2f, bloomStrength: f32, exposure: f32, vignette: f32, grain: f32, seed: f32, aspect: f32) -> vec4f {
  let a = scene.a;
  // un-premultiply: the colour of what covers the pixel
  var c = scene.rgb / max(a, 1e-4);
  // the bloom is light: it adds to the colour, and covers what it lights beyond the toy's edge
  let bl = bloom * bloomStrength;
  let lb = max(bl.r, max(bl.g, bl.b));
  let a2 = clamp(a + lb * (1.0 - a), 0.0, 1.0);
  c = (c * a + bl) / max(a2, 1e-4);
  let q = (uv - 0.5) * vec2f(aspect, 1.0) / max(aspect, 1.0);
  let r2 = dot(q, q);
  c *= mix(1.0, 1.0 / (1.0 + r2 * 1.6) * (1.0 / (1.0 + r2 * 1.6)), vignette);
  c *= exposure;
  c = pk_neutral(c);
  var o = pk_srgb(clamp(c, vec3f(0.0), vec3f(1.0)));
  let l = dot(o, vec3f(0.299, 0.587, 0.114));
  let n1 = pk_ign(frag + seed * 17.0) + pk_ign(frag * 1.37 + seed * 31.0) - 1.0;
  o += n1 * grain * (0.35 + 2.6 * l * (1.0 - l));
  o += (pk_ign(frag.yx + seed * 7.0) - 0.5) / 255.0;
  return vec4f(clamp(o, vec3f(0.0), vec3f(1.0)) * a2, a2);
}`, [wgsl(/* wgsl */ `
fn pk_ign(p: vec2f) -> f32 { return fract(52.9829189 * fract(dot(p, vec2f(0.06711056, 0.00583715)))); }`), wgsl(/* wgsl */ `
fn pk_srgb(c: vec3f) -> vec3f {
  return select(c * 12.92, pow(c, vec3f(0.41666)) * 1.055 - 0.055, c > vec3f(0.0031308));
}`), wgsl(/* wgsl */ `
fn pk_neutral(color0: vec3f) -> vec3f {
  let StartCompression = 0.8 - 0.04;
  let Desaturation = 0.15;
  var color = color0;
  let x = min(color.r, min(color.g, color.b));
  let offset = select(0.04, x - 6.25 * x * x, x < 0.08);
  color -= offset;
  let peak = max(color.r, max(color.g, color.b));
  if (peak < StartCompression) { return color; }
  let d = 1.0 - StartCompression;
  let newPeak = 1.0 - d * d / (peak + d - StartCompression);
  color *= newPeak / peak;
  let g = 1.0 - 1.0 / (Desaturation * (peak - newPeak) + 1.0);
  return mix(color, vec3f(newPeak), g);
}`)]);

export class Post {
  private scene: RenderTarget;
  private readonly down: RenderTarget[] = [];
  private readonly quad = new QuadMesh(new NodeMaterial());
  private readonly prefilter: NodeMaterial;
  private readonly downMat: NodeMaterial;
  private readonly upMat: NodeMaterial;
  private readonly finalMat: NodeMaterial;
  // ---- a resting toy (desktop port): its lit frame is rendered twice, once with the screen dark (s0)
  // and once with it white (the scene target), and every later picture of the creature is rebuilt in
  // the final pass as s0 + E·(white − s0), E being the screen's light at the pixel: the lens over it
  // and the multisample resolve are linear in that light, so this is the frame a full render gives
  private readonly s0: RenderTarget;
  private readonly copyMat: NodeMaterial;
  private finalScreenMat: NodeMaterial | null = null;
  /** clip space → the toy's space, for the rays to the screen's plane (the pose the frame was baked in) */
  private readonly toToy = uniform(new Matrix4());
  private lcd: Lcd | null = null;
  /** the two renders are current: finalScreen() may be used */
  baked = false;
  private readonly tMap = texture(null as any);
  private readonly texel = uniform(new Vector2());
  private readonly u = {
    bloomStrength: uniform(0), exposure: uniform(1), vignette: uniform(0.3), grain: uniform(0.02), seed: uniform(0), aspect: uniform(1),
  };
  private readonly tScene: any;
  private readonly tBloom: any;
  bloom = true;
  bloomReady = false;
  bloomStrength = 0.09;
  grain = 0.022;
  vignette = 0.22;
  exposure = 1.0;

  constructor(private readonly renderer: WebGPURenderer, samples = 4) {
    this.scene = new RenderTarget(1, 1, { type: HalfFloatType, samples, depthBuffer: true, minFilter: LinearFilter, magFilter: LinearFilter });
    for (let i = 0; i < 5; i++) this.down.push(new RenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false, minFilter: LinearFilter, magFilter: LinearFilter }));

    const tap = (dx: number, dy: number) => this.tMap.sample(screenUV.add(this.texel.mul(vec2(dx, dy)))).rgb;
    const mat = (node: any, blending: number = NoBlending) => {
      const m = new NodeMaterial();
      m.fragmentNode = node;
      m.depthTest = m.depthWrite = false;
      m.blending = blending as typeof m.blending;
      m.toneMapped = false;
      return m;
    };
    this.prefilter = mat(prefilterFn({ a0: tap(-1, -1), b0: tap(1, -1), c0: tap(-1, 1), d0: tap(1, 1), threshold: float(1.05), knee: float(0.25) }));
    this.downMat = mat(Fn(() => {
      const s = tap(0, 0).mul(4).add(tap(-1, -1)).add(tap(1, -1)).add(tap(-1, 1)).add(tap(1, 1));
      return vec4(s.div(8), 1);
    })());
    this.upMat = mat(Fn(() => {
      const s = vec3(0).toVar();
      s.addAssign(tap(-1, 0).mul(2)); s.addAssign(tap(1, 0).mul(2)); s.addAssign(tap(0, -1).mul(2)); s.addAssign(tap(0, 1).mul(2));
      s.addAssign(tap(-1, -1)); s.addAssign(tap(1, -1)); s.addAssign(tap(-1, 1)); s.addAssign(tap(1, 1));
      s.addAssign(tap(0, 0).mul(4));
      return vec4(s.div(16), 1);
    })(), AdditiveBlending);
    this.s0 = new RenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false, minFilter: LinearFilter, magFilter: LinearFilter });
    this.copyMat = mat(this.tMap.sample(screenUV));
    this.tScene = texture(this.scene.texture);
    this.tBloom = texture(this.down[0].texture);
    const u = this.u;
    this.finalMat = mat(finalFn({
      scene: this.tScene.sample(screenUV), bloom: this.tBloom.sample(screenUV).rgb, uv: screenUV, frag: screenCoordinate,
      bloomStrength: u.bloomStrength, exposure: u.exposure, vignette: u.vignette, grain: u.grain, seed: u.seed, aspect: u.aspect,
    }));
  }

  /** the scene's target: what the toy is drawn into before the lens */
  get target() { return this.scene; }

  /** the screen whose picture finalScreen() redraws; lcdZ: its plane in the toy's space */
  attachScreen(lcd: Lcd, lcdZ: number) {
    this.lcd = lcd;
    const rect = lcd.rect, u = this.u;
    const ndc = vec2(screenUV.x.mul(2).sub(1), screenUV.y.mul(-2).add(1));
    const p0 = this.toToy.mul(vec4(ndc, 0.25, 1)), p1 = this.toToy.mul(vec4(ndc, 0.75, 1));
    const a = p0.xyz.div(p0.w), b = p1.xyz.div(p1.w);
    const d = b.sub(a);
    const hit = a.add(d.mul(float(lcdZ).sub(a.z).div(d.z)));
    const uv = hit.xy.sub(vec2(rect.x, rect.y)).div(rect.z);
    // the screen faces +z in the toy's space: the cosine of the view is the ray's own z
    const cosV = normalize(d).z.negate().clamp(0, 1);
    const e = d.z.abs().greaterThan(1e-4).select(lcd.emission(uv, cosV), vec3(0));
    const dark = texture(this.s0.texture).sample(screenUV), white = this.tScene.sample(screenUV);
    const scene = vec4(dark.rgb.add(e.mul(white.rgb.sub(dark.rgb))), dark.a);
    const m = new NodeMaterial();
    m.fragmentNode = finalFn({
      scene, bloom: this.tBloom.sample(screenUV).rgb, uv: screenUV, frag: screenCoordinate,
      bloomStrength: u.bloomStrength, exposure: u.exposure, vignette: u.vignette, grain: u.grain, seed: u.seed, aspect: u.aspect,
    });
    m.depthTest = m.depthWrite = false;
    m.blending = NoBlending;
    m.toneMapped = false;
    this.finalScreenMat = m;
  }

  /** a resting toy: its frame with the screen dark and white (toToy: clip space → the toy's space) */
  bake(scene: Scene, camera: Camera, toToy: Matrix4) {
    const r = this.renderer, lcd = this.lcd!;
    r.setClearColor(0x000000, 0);
    lcd.mode.value = 1;
    r.setRenderTarget(this.scene);
    r.clear();
    r.render(scene, camera);
    this.tMap.value = this.scene.texture;
    this.quad.material = this.copyMat;
    r.setRenderTarget(this.s0);
    this.quad.render(r);
    lcd.mode.value = 2;
    r.setRenderTarget(this.scene);
    r.clear();
    r.render(scene, camera);
    lcd.mode.value = 0;
    this.toToy.value.copy(toToy);
    this.baked = true;
  }

  /** the creature's new picture on the resting toy: one pass, no scene */
  finalScreen(seed: number, out: RenderTarget | null = null) {
    const r = this.renderer;
    this.setFinal(seed, this.bloom && this.bloomReady);
    this.quad.material = this.finalScreenMat!;
    r.setRenderTarget(out);
    this.quad.render(r);
  }

  private setFinal(seed: number, bloom: boolean) {
    this.u.bloomStrength.value = bloom ? this.bloomStrength : 0;
    this.u.exposure.value = this.exposure;
    this.u.vignette.value = this.vignette;
    this.u.grain.value = this.grain;
    this.u.seed.value = seed % 61;
  }

  setSize(w: number, h: number) {
    this.scene.setSize(w, h);
    this.s0.setSize(w, h);
    this.baked = false;
    let dw = Math.max(1, w >> 1), dh = Math.max(1, h >> 1);
    for (const t of this.down) { t.setSize(dw, dh); dw = Math.max(1, dw >> 1); dh = Math.max(1, dh >> 1); }
    this.u.aspect.value = w / h;
  }

  /** `freshBloom` false: the toy has not moved since the last frame (only the creature's picture
   *  changed, which never reaches the bloom threshold), so the last bloom is reused */
  render(scene: Scene, camera: Camera, seed: number, out: RenderTarget | null = null, freshBloom = true) {
    const r = this.renderer;
    this.baked = false;
    r.setRenderTarget(this.scene);
    r.setClearColor(0x000000, 0);
    r.clear();
    r.render(scene, camera);
    const ac = r.autoClear;
    if (this.bloom && !freshBloom && this.bloomReady) {
      this.u.bloomStrength.value = this.bloomStrength;
    } else if (this.bloom) {
      this.bloomReady = true;
      const src = this.scene;
      this.tMap.value = src.texture;
      this.texel.value.set(1 / src.width, 1 / src.height);
      this.quad.material = this.prefilter;
      r.setRenderTarget(this.down[0]);
      this.quad.render(r);
      this.quad.material = this.downMat;
      for (let i = 1; i < this.down.length; i++) {
        const s = this.down[i - 1];
        this.tMap.value = s.texture;
        this.texel.value.set(0.5 / s.width, 0.5 / s.height);
        r.setRenderTarget(this.down[i]);
        this.quad.render(r);
      }
      this.quad.material = this.upMat;
      r.autoClear = false;
      for (let i = this.down.length - 1; i > 0; i--) {
        const s = this.down[i];
        this.tMap.value = s.texture;
        this.texel.value.set(1 / s.width, 1 / s.height);
        r.setRenderTarget(this.down[i - 1]);
        this.quad.render(r);
      }
      r.autoClear = ac;
      this.u.bloomStrength.value = this.bloomStrength;
    } else {
      this.u.bloomStrength.value = 0;
    }
    this.setFinal(seed, this.bloom);
    this.quad.material = this.finalMat;
    r.setRenderTarget(out);
    this.quad.render(r);
  }
}
