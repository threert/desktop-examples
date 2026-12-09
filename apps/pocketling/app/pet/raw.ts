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

  /** the picture from the uniforms in marchData / compData: march, ink, mip levels; one submit */
  draw() {
    const d = this.device;
    d.queue.writeBuffer(this.marchBuf, 0, this.marchData);
    d.queue.writeBuffer(this.compBuf, 0, this.compData);
    const enc = d.createCommandEncoder();
    const run = (views: GPUTextureView[], pipeline: GPURenderPipeline, bind: GPUBindGroup) => {
      const pass = enc.beginRenderPass({ colorAttachments: views.map((view) => ({ view, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] })) });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bind);
      pass.draw(3);
      pass.end();
    };
    run(this.gbufViews, this.marchPipe, this.marchBind);
    run([this.levelViews[0]], this.compPipe, this.compBind);
    for (let l = 1; l < this.levelViews.length; l++) run([this.levelViews[l]], this.mipPipe, this.mipBinds[l - 1]);
    d.queue.submit([enc.finish()]);
  }

  dispose() {
    this.marchBuf.destroy();
    this.compBuf.destroy();
    for (const t of this.gbuf) t.destroy();
  }
}
