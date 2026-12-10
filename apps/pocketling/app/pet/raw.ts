// Ported from Pocketling by Kevin Ngo (https://x.com/kevin_t_ngo), https://github.com/kevintngo/pocketling, MIT.
//
// The creature's two passes (the ray-march into colour + aux, then the inking) and the picture's
// mip levels, as plain WebGPU on three's own device: one command encoder, one submit, every pipeline,
// bind group and view made once. The shaders are the same WGSL as shaders.ts (view.ts runs them
// through three's node materials when this is not available). Desktop port, for the resting pet:
// a dozing creature's picture costs a fraction of what three's render() calls around it did.
import type { RenderTarget, WebGPURenderer } from 'three/webgpu';
import { COMPOSITE, MARCH, MARCH_ENTRY } from './shaders';
import { RES } from './world';

const VERTEX = /* wgsl */ `
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4f(p * 2.0 - 1.0, 0.0, 1.0);
}`;

/** the march's uniforms, in this order (vec4 slots, mat4 = 4 slots, the ball's mat3 = 3) */
export const MARCH_FIELDS = [
  'night', 'creInv:4', 'creBound', 'body', 'hornL', 'hornR', 'armL', 'armR', 'tailDir', 'footL', 'footR', 'eye', 'eye2',
  'mouth', 'face', 'egg', 'shadow', 'berry', 'berryB', 'ball', 'ballRot:3', 'near0', 'near1', 'near2', 'near3', 'near4',
  'capInv:4', 'cupInv:4', 'shell', 'shellBound',
] as const;
export const COMP_FIELDS = ['night', 'heart0', 'heart1', 'heart2', 'bubble', 'dizzy', 'burst'] as const;
const slots = (f: readonly string[]) => f.reduce((n, s) => n + Number(s.split(':')[1] ?? 1), 0);

const marchStruct = MARCH_FIELDS.map((f) => {
  const [name, n] = f.split(':');
  return `  ${name}: ${n === '4' ? 'mat4x4f' : n === '3' ? 'array<vec4f, 3>' : 'vec4f'},`;
}).join('\n');

const MARCH_MODULE = /* wgsl */ `
struct U {
${marchStruct}
}
@group(0) @binding(0) var<uniform> u: U;
${MARCH}
${MARCH_ENTRY}
struct Out { @location(0) col: vec4f, @location(1) aux: vec4f }
${VERTEX}
@fragment fn fs(@builtin(position) p: vec4f) -> Out {
  let c = pk_march(p.xy, u.night.x, u.creInv, u.creBound, u.body, u.hornL.xyz, u.hornR.xyz, u.armL.xyz, u.armR.xyz,
    u.tailDir.xyz, u.footL, u.footR, u.eye, u.eye2, u.mouth, u.face, u.egg, u.shadow, u.berry, u.berryB, u.ball,
    mat3x3f(u.ballRot[0].xyz, u.ballRot[1].xyz, u.ballRot[2].xyz), u.near0, u.near1, u.near2, u.near3, u.near4,
    u.capInv, u.cupInv, u.shell, u.shellBound);
  return Out(c, pk_aux);
}`;

const COMP_MODULE = /* wgsl */ `
struct C { ${COMP_FIELDS.map((f) => `${f}: vec4f,`).join(' ')} }
@group(0) @binding(0) var<uniform> c: C;
@group(0) @binding(1) var tCol: texture_2d<f32>;
@group(0) @binding(2) var tAux: texture_2d<f32>;
${COMPOSITE}
${VERTEX}
@fragment fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {
  return pk_composite(p.xy, tCol, tAux, c.night.x, c.heart0, c.heart1, c.heart2, c.bubble, c.dizzy, c.burst);
}`;

// a 2x downsample: the bilinear tap at the middle of each 2x2 block is their average
const MIP_MODULE = /* wgsl */ `
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var smp: sampler;
${VERTEX}
@fragment fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let size = vec2f(textureDimensions(src));
  return textureSampleLevel(src, smp, (floor(p.xy) * 2.0 + 1.0) / size, 0.0);
}`;

export class RawPasses {
  readonly marchData = new Float32Array(slots(MARCH_FIELDS) * 4);
  readonly compData = new Float32Array(slots(COMP_FIELDS) * 4);
  private readonly device: GPUDevice;
  private readonly marchBuf: GPUBuffer;
  private readonly compBuf: GPUBuffer;
  private readonly marchPipe: GPURenderPipeline;
  private readonly compPipe: GPURenderPipeline;
  private readonly mipPipe: GPURenderPipeline;
  private readonly marchBind: GPUBindGroup;
  private readonly compBind: GPUBindGroup;
  private readonly mipBinds: GPUBindGroup[] = [];
  private readonly gbuf: GPUTexture[];
  private readonly gbufViews: GPUTextureView[];
  private readonly levelViews: GPUTextureView[] = [];

  /** `target`: the picture three's LCD samples (its GPU texture must exist: render into it once first) */
  constructor(renderer: WebGPURenderer, target: RenderTarget) {
    const backend = (renderer as unknown as { backend: { device: GPUDevice; get(o: object): { texture?: GPUTexture } } }).backend;
    const device = (this.device = backend.device);
    const tex = backend.get(target.texture).texture;
    if (!device || !tex) throw new Error('raw passes: no device or no picture texture yet');
    const usage = GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST;
    this.marchBuf = device.createBuffer({ size: this.marchData.byteLength, usage });
    this.compBuf = device.createBuffer({ size: this.compData.byteLength, usage });
    this.gbuf = [0, 1].map(() => device.createTexture({
      size: [RES, RES], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    }));
    this.gbufViews = this.gbuf.map((t) => t.createView());
    const pipe = (code: string, formats: GPUTextureFormat[]) => {
      const module = device.createShaderModule({ code });
      return device.createRenderPipeline({
        layout: 'auto',
        vertex: { module, entryPoint: 'vs' },
        fragment: { module, entryPoint: 'fs', targets: formats.map((format) => ({ format })) },
        primitive: { topology: 'triangle-list' },
      });
    };
    this.marchPipe = pipe(MARCH_MODULE, ['rgba8unorm', 'rgba8unorm']);
    this.compPipe = pipe(COMP_MODULE, [tex.format]);
    this.mipPipe = pipe(MIP_MODULE, [tex.format]);
    this.marchBind = device.createBindGroup({ layout: this.marchPipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: this.marchBuf } }] });
    this.compBind = device.createBindGroup({
      layout: this.compPipe.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: this.compBuf } }, { binding: 1, resource: this.gbufViews[0] }, { binding: 2, resource: this.gbufViews[1] }],
    });
    const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    for (let l = 0; l < tex.mipLevelCount; l++) {
      this.levelViews.push(tex.createView({ baseMipLevel: l, mipLevelCount: 1, dimension: '2d' }));
      if (l > 0) this.mipBinds.push(device.createBindGroup({ layout: this.mipPipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: this.levelViews[l - 1] }, { binding: 1, resource: sampler }] }));
    }
  }

  /** where the last picture changed (GL pixels: x0, y0, x1, y1); null: everywhere */
  private prev: number[] | null = null;
  /** pixels marched, for tests and the stats */
  marched = 0;

  /** the picture from the uniforms in marchData / compData: march, ink, mip levels; one submit.
   *  `region` (GL pixels x0, y0, x1, y1, the y axis up): where anything moves in this picture; the
   *  passes only redraw it and where things were in the last one, the rest stays (null: all of it) */
  draw(region: number[] | null = null) {
    const d = this.device;
    d.queue.writeBuffer(this.marchBuf, 0, this.marchData);
    d.queue.writeBuffer(this.compBuf, 0, this.compData);
    const enc = d.createCommandEncoder();
    const prev = this.prev;
    this.prev = region;
    // the inking reads its neighbours' ids and distances: the march covers one more pixel around
    let ink: number[] | null = region && prev ? [Math.min(region[0], prev[0]) - 2, Math.min(region[1], prev[1]) - 2, Math.max(region[2], prev[2]) + 2, Math.max(region[3], prev[3]) + 2] : null;
    if (ink && (ink[2] - ink[0]) * (ink[3] - ink[1]) > RES * RES * 0.6) ink = null;
    const rect = (r: number[] | null, grow: number): [number, number, number, number] => {
      if (!r) return [0, 0, RES, RES];
      const x0 = Math.max(0, Math.floor(r[0] - grow)), x1 = Math.min(RES, Math.ceil(r[2] + grow));
      const y0 = Math.max(0, Math.floor(r[1] - grow)), y1 = Math.min(RES, Math.ceil(r[3] + grow));
      // WebGPU's framebuffer rows run down
      return [x0, RES - y1, Math.max(0, x1 - x0), Math.max(0, y1 - y0)];
    };
    const run = (views: GPUTextureView[], pipeline: GPURenderPipeline, bind: GPUBindGroup, sc?: [number, number, number, number]) => {
      const pass = enc.beginRenderPass({ colorAttachments: views.map((view) => ({ view, loadOp: 'load', storeOp: 'store' })) });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bind);
      if (sc) pass.setScissorRect(sc[0], sc[1], sc[2], sc[3]);
      if (!sc || (sc[2] > 0 && sc[3] > 0)) pass.draw(3);
      pass.end();
    };
    const m = rect(ink, 1), c = rect(ink, 0);
    this.marched += m[2] * m[3];
    run(this.gbufViews, this.marchPipe, this.marchBind, m);
    run([this.levelViews[0]], this.compPipe, this.compBind, c);
    for (let l = 1; l < this.levelViews.length; l++) run([this.levelViews[l]], this.mipPipe, this.mipBinds[l - 1]);
    d.queue.submit([enc.finish()]);
  }

  dispose() {
    this.marchBuf.destroy();
    this.compBuf.destroy();
    for (const t of this.gbuf) t.destroy();
  }
}
