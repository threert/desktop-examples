// Ported from Pocketling by Kevin Ngo (https://x.com/kevin_t_ngo), https://github.com/kevintngo/pocketling, MIT.
//
// The screen is drawn as a real LCD: red, green and blue stripes with a dark grid up close, melting
// into the smooth picture at a distance (no shimmer, no moiré), an uneven backlight, a black that is not
// quite black and a little contrast lost at a steep angle. Upstream's ShaderMaterial as a NodeMaterial:
// the derivatives and texture fetches in the node graph, the rest in WGSL (wgsl.ts's noise).
import { NodeMaterial, Vector4, type Texture } from 'three/webgpu';
import { dFdx, dFdy, float, fwidth, max, normalView, positionLocal, positionViewDirection, texture, uniform, vec2, vec3, vec4 } from 'three/tsl';
import { wgsl, code } from './tsl';
import { lib } from './wgsl';
import type { Dims } from './shape';

const lcdFn = wgsl(/* wgsl */ `
fn pkf_lcd(uv: vec2f, w: vec2f, cellCol: vec3f, smoothCol: vec3f, cosV: f32, cells: f32, backlight: f32, gain: f32) -> vec3f {
  let GX = 0.045;
  let GY = 0.075;
  let fw = max(w.x, w.y);
  let cuv = uv * cells;
  let f = cuv - floor(cuv);
  let wf = max(w, vec2f(0.035));
  var xs = vec3f(
    pk_cover(f.x, wf.x, GX, 1.0 / 3.0 - GX),
    pk_cover(f.x, wf.x, 1.0 / 3.0 + GX, 2.0 / 3.0 - GX),
    pk_cover(f.x, wf.x, 2.0 / 3.0 + GX, 1.0 - GX)) / (1.0 / 3.0 - 2.0 * GX);
  xs = mix(xs, vec3f(1.0), smoothstep(0.07, 0.16, w.x));
  var ys = pk_cover(f.y, wf.y, GY, 1.0 - GY) / (1.0 - 2.0 * GY);
  ys = mix(ys, 1.0, smoothstep(0.12, 0.3, w.y));
  let structured = cellCol * xs * ys;
  let fade = smoothstep(0.3, 0.5, fw);
  var col = mix(structured, smoothCol, fade);

  let c = uv - vec2f(0.5, 0.46);
  let bl = 1.0 - 0.22 * dot(c, c) + 0.035 * exp(-uv.y * 9.0) + 0.02 * pk_noise(vec3f(uv * 2.6, 3.1)) + 0.012 * pk_noise(vec3f(uv * 7.0, 8.4));
  let black = vec3f(0.012, 0.0125, 0.016);
  col = black + col * (1.0 - black);
  let steep = smoothstep(0.92, 0.35, cosV);
  let lum = dot(col, vec3f(0.2126, 0.7152, 0.0722));
  col = mix(col, vec3f(lum) * vec3f(1.0, 0.98, 0.93) * 0.9 + black * 2.0, steep * 0.32) * (1.0 - steep * 0.18);
  var e = col * bl * gain * backlight;
  let inside = smoothstep(vec2f(-0.5) * w / cells, vec2f(0.5) * w / cells, min(uv, 1.0 - uv));
  e *= inside.x * inside.y;
  e += black * 0.15 * backlight;
  return e;
}`, [lib, code(/* wgsl */ `
fn pk_cover(x: f32, w: f32, a: f32, b: f32) -> f32 {
  let lo = x - 0.5 * w; let hi = x + 0.5 * w;
  var s = 0.0;
  for (var k = -1; k <= 1; k++) { s += max(0.0, min(hi, b + f32(k)) - max(lo, a + f32(k))); }
  return s / w;
}`)]);

export class Lcd {
  readonly material: NodeMaterial;
  readonly backlight = uniform(1);
  readonly cells = uniform(240);
  /** 0: the picture; 1: black, 2: white (the two renders a resting toy's frame is rebuilt from, see Post) */
  readonly mode = uniform(0);
  /** the active area in the toy's cm: x, y (lower left), size */
  readonly rect: Vector4;
  private readonly tex: any;

  constructor(dims: Dims, picture: Texture, cells: number) {
    this.cells.value = cells;
    this.tex = texture(picture);
    const half = dims.LCD_ACTIVE / 2;
    this.rect = new Vector4(dims.BX - half, dims.BY - half, dims.LCD_ACTIVE, 0);
    const uv = positionLocal.xy.sub(vec2(this.rect.x, this.rect.y)).div(this.rect.z).toVar('lcdUv');
    const cosV = normalView.dot(positionViewDirection).clamp(0, 1);
    const e = this.emission(uv, cosV);
    this.material = new NodeMaterial();
    this.material.name = 'lcd';
    this.material.fragmentNode = vec4(this.mode.lessThan(0.5).select(e, this.mode.lessThan(1.5).select(vec3(0), vec3(1))), 1);
  }

  /** the light the screen gives at a point of it: `uv` on the active area, `cosV` the view's angle.
   *  Used by the screen's own material and by the final pass that redraws only the picture (Post). */
  emission(uv: any, cosV: any): any {
    const tex = this.tex;
    const cuv = uv.mul(this.cells);
    const w = max(fwidth(cuv), vec2(1e-4));
    const cell = cuv.floor().clamp(0, this.cells.sub(1));
    // the picture's rows are WebGPU's (top first): v runs down there, up here
    const flip = (p: any) => vec2(p.x, float(1).sub(p.y));
    const cellCol = tex.sample(flip(cell.add(0.5).div(this.cells))).level(float(0)).rgb;
    const dx: any = dFdx(uv).mul(1.7), dy: any = dFdy(uv).mul(1.7);
    const smoothCol = tex.sample(flip(uv)).grad(vec2(dx.x, dx.y.negate()), vec2(dy.x, dy.y.negate())).rgb;
    return lcdFn({ uv, w, cellCol, smoothCol, cosV, cells: this.cells, backlight: this.backlight, gain: float(1.05) });
  }

  /** upstream copies the pet's picture into a mipmapped target here; ours renders straight into one */
  refresh() {}

  setBacklight(v: number) { this.backlight.value = v; }
}
