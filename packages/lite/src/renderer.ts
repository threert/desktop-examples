// lite: a small WebGPU renderer for desktop pets and other small, mostly still scenes.
//
// What it does each frame is what changed and little else: the frame's uniforms and the dirty
// meshes' uniforms are written, the draws replay from a render bundle recorded when the scene
// changed, the HDR image is resolved and tone-mapped in a second pass. It renders like three.js
// r187's WebGPURenderer does for MeshStandardMaterial (see shaders.ts), into the same kind of
// targets (4× MSAA RGBA16F + depth, then an output pass to the canvas), so the pictures match.
import { DFG_DATA, DFG_SIZE } from "./dfg.ts";
import { multiply, normalMatrix, projectedZ } from "./math.ts";
import { MAP_BINDINGS, featureKey, mipmapShader, outputShader, spriteShader, standardShader, type StandardFeatures } from "./shaders.ts";

export type Mat4 = ArrayLike<number>;
type RGB = [number, number, number];

export interface RendererOptions {
  canvas: HTMLCanvasElement;
  /** drawing-buffer size in device pixels */
  width: number;
  height: number;
  /** 1 or 4 */
  msaa?: number;
  toneMapping?: "aces" | "none";
  exposure?: number;
}

export interface Texture { texture: GPUTexture; view: GPUTextureView; sampler: GPUSampler }

export interface TextureOptions {
  /** colour data (sRGB-encoded): sampled as linear through an -srgb format */
  srgb?: boolean;
  mipmaps?: boolean;
  anisotropy?: number;
  wrapS?: GPUAddressMode;
  wrapT?: GPUAddressMode;
  /** keep at most this size: larger images lose their top mip levels after the chain is built
   *  (the remaining levels are the same texels a full-size chain has) */
  maxSize?: number;
}

export interface MaterialParams {
  /** linear RGB */
  color?: RGB;
  opacity?: number;
  metalness?: number;
  roughness?: number;
  /** linear RGB */
  emissive?: RGB;
  emissiveIntensity?: number;
  aoIntensity?: number;
  normalScale?: [number, number];
  alphaMode?: "opaque" | "mask" | "blend";
  alphaCutoff?: number;
  doubleSided?: boolean;
  baseMap?: Texture | null;
  aoMap?: Texture | null;
  metalRoughMap?: Texture | null;
  normalMap?: Texture | null;
  emissiveMap?: Texture | null;
}

export type Material = Required<Omit<MaterialParams, "baseMap" | "aoMap" | "metalRoughMap" | "normalMap" | "emissiveMap">> &
  Pick<MaterialParams, "baseMap" | "aoMap" | "metalRoughMap" | "normalMap" | "emissiveMap"> & { version: number };

export interface Geometry {
  position: GPUBuffer;
  normal: GPUBuffer;
  uv: GPUBuffer | null;
  index: GPUBuffer | null;
  indexFormat: GPUIndexFormat;
  count: number;
}

export interface DirectionalLight {
  /** linear RGB */
  color: RGB;
  intensity: number;
  /** world position and target: the light shines from position toward target */
  position: [number, number, number];
  target: [number, number, number];
}

export interface Environment {
  texture: GPUTexture;
  view: GPUTextureView;
  /** the roughest mip level */
  maxMip: number;
  intensity: number;
}

export class Mesh {
  /** world matrix, column-major */
  readonly matrix = new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  visible = true;
  /** @internal */ uniforms: GPUBuffer;
  /** @internal */ group: GPUBindGroup | null = null;
  /** @internal */ pipeline: GPURenderPipeline | null = null;
  /** @internal */ dirtyMatrix = true;
  /** @internal */ materialVersion = -1;
  /** @internal */ featureKey = "";
  /** @internal */ readonly id: number;
  constructor(readonly geometry: Geometry, readonly material: Material, device: GPUDevice, id: number) {
    this.uniforms = device.createBuffer({ size: OBJECT_SIZE, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.id = id;
  }
  setMatrix(m: Mat4) {
    for (let i = 0; i < 16; i++) this.matrix[i] = m[i];
    this.dirtyMatrix = true;
  }
}

export interface Sprite {
  texture: Texture;
  /** window rectangle in device pixels: x, y (top left), width, height */
  rect: [number, number, number, number];
  opacity: number;
  visible: boolean;
}

// byte layouts, mirrored from the WGSL structs in shaders.ts
const OBJECT_SIZE = 240;
const LIGHT_STRIDE = 48;
const frameSize = (lights: number) => 192 + LIGHT_STRIDE * Math.max(1, lights);
const HDR = "rgba16float" as const;
const DEPTH = "depth24plus" as const;

export class Renderer {
  readonly device: GPUDevice;
  readonly context: GPUCanvasContext;
  readonly format: GPUTextureFormat;
  readonly width: number;
  readonly height: number;
  readonly msaa: number;
  exposure: number;
  readonly toneMapping: "aces" | "none";
  environment: Environment | null = null;
  readonly meshes: Mesh[] = [];
  readonly sprites: Sprite[] = [];
  /** set and then call `lightsChanged()` (a change of count rebuilds the pipelines) */
  lights: DirectionalLight[] = [];

  private frameBuf: GPUBuffer;
  private frameData: Float32Array<ArrayBuffer>;
  private frameLights = -1;
  private frameDirty = true;
  private objectData: Float32Array<ArrayBuffer> = new Float32Array(OBJECT_SIZE / 4);
  private readonly camera = { projection: new Float64Array(16), view: new Float64Array(16), world: new Float64Array(16), projView: new Float64Array(16) };
  private msaaTex!: GPUTexture;
  private resolveTex!: GPUTexture;
  private depthTex!: GPUTexture;
  private msaaView!: GPUTextureView;
  private resolveView!: GPUTextureView;
  private depthView!: GPUTextureView;
  private dfg: Texture;
  private envSampler: GPUSampler;
  private linearClamp: GPUSampler;
  private pipelines = new Map<string, GPURenderPipeline>();
  private layouts = new Map<string, GPUBindGroupLayout>();
  private frameLayout: GPUBindGroupLayout;
  private frameGroup: GPUBindGroup;
  private bundle: GPURenderBundle | null = null;
  private order: Mesh[] = [];
  private output: { pipeline: GPURenderPipeline; group: GPUBindGroup; uniforms: GPUBuffer };
  private sprite: { pipeline: GPURenderPipeline; layout: GPUBindGroupLayout; groups: WeakMap<Sprite, { group: GPUBindGroup; buf: GPUBuffer }> } | null = null;
  private mipmap: { module: GPUShaderModule; pipelines: Map<string, GPURenderPipeline>; sampler: GPUSampler; flip: GPUBuffer } | null = null;
  private nextId = 1;
  private colorAttachment: GPURenderPassColorAttachment;
  private depthAttachment: GPURenderPassDepthStencilAttachment;
  private outputAttachment: GPURenderPassColorAttachment;

  static async create(o: RendererOptions): Promise<Renderer> {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: "low-power" });
    if (!adapter) throw new Error("no WebGPU adapter");
    const wanted = ["texture-compression-astc", "texture-compression-bc"].filter((f) => adapter.features.has(f)) as GPUFeatureName[];
    const device = await adapter.requestDevice({ requiredFeatures: wanted });
    return new Renderer(device, o);
  }

  private constructor(device: GPUDevice, o: RendererOptions) {
    this.device = device;
    this.width = o.width; this.height = o.height;
    this.msaa = o.msaa ?? 4;
    this.exposure = o.exposure ?? 1;
    this.toneMapping = o.toneMapping ?? "aces";
    this.context = o.canvas.getContext("webgpu") as unknown as GPUCanvasContext;
    this.format = navigator.gpu.getPreferredCanvasFormat();
    this.context.configure({ device, format: this.format, alphaMode: "premultiplied", usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
    this.createTargets();
    this.linearClamp = device.createSampler({ magFilter: "linear", minFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" });
    this.envSampler = device.createSampler({ addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge", addressModeW: "clamp-to-edge", magFilter: "linear", minFilter: "linear", mipmapFilter: "linear", lodMinClamp: 0, lodMaxClamp: 32, maxAnisotropy: 1 });
    // the DFG table
    const dfg = device.createTexture({ size: [DFG_SIZE, DFG_SIZE], format: "rg16float", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    device.queue.writeTexture({ texture: dfg }, DFG_DATA, { bytesPerRow: DFG_SIZE * 4 }, [DFG_SIZE, DFG_SIZE]);
    this.dfg = { texture: dfg, view: dfg.createView(), sampler: this.linearClamp };
    // frame uniforms
    this.frameData = new Float32Array(frameSize(4) / 4);
    this.frameBuf = device.createBuffer({ size: frameSize(4), usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.frameLayout = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: {} }] });
    this.frameGroup = device.createBindGroup({ layout: this.frameLayout, entries: [{ binding: 0, resource: { buffer: this.frameBuf } }] });
    // output pass
    const om = device.createShaderModule({ code: outputShader(this.toneMapping), label: "lite-output" });
    const outLayout = device.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: {} },
      { binding: 2, visibility: GPUShaderStage.FRAGMENT, buffer: {} },
    ] });
    const outPipeline = device.createRenderPipeline({
      label: "lite-output",
      layout: device.createPipelineLayout({ bindGroupLayouts: [outLayout] }),
      vertex: { module: om, entryPoint: "vs" },
      fragment: { module: om, entryPoint: "fs", targets: [{ format: this.format }] },
      primitive: { topology: "triangle-list" },
    });
    const outBuf = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.output = { pipeline: outPipeline, uniforms: outBuf, group: device.createBindGroup({ layout: outLayout, entries: [
      { binding: 0, resource: this.linearClamp }, { binding: 1, resource: this.resolveView }, { binding: 2, resource: { buffer: outBuf } },
    ] }) };
    this.writeOutput();
    // attachments (reused every frame)
    this.colorAttachment = { view: this.msaa > 1 ? this.msaaView : this.resolveView, resolveTarget: this.msaa > 1 ? this.resolveView : undefined, clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: "clear", storeOp: this.msaa > 1 ? "discard" : "store" };
    this.depthAttachment = { view: this.depthView, depthClearValue: 1, depthLoadOp: "clear", depthStoreOp: "discard" };
    this.outputAttachment = { view: undefined as unknown as GPUTextureView, clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: "clear", storeOp: "store" };
  }

  private createTargets() {
    const { device, width, height } = this;
    const usage = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING;
    this.resolveTex = device.createTexture({ size: [width, height], format: HDR, usage });
    this.resolveView = this.resolveTex.createView();
    if (this.msaa > 1) {
      this.msaaTex = device.createTexture({ size: [width, height], format: HDR, sampleCount: this.msaa, usage: GPUTextureUsage.RENDER_ATTACHMENT });
      this.msaaView = this.msaaTex.createView();
    }
    this.depthTex = device.createTexture({ size: [width, height], format: DEPTH, sampleCount: this.msaa, usage: GPUTextureUsage.RENDER_ATTACHMENT });
    this.depthView = this.depthTex.createView();
  }

  private writeOutput() {
    this.device.queue.writeBuffer(this.output.uniforms, 0, new Float32Array([this.width, this.height, this.exposure, 0]));
  }

  // ----------------------------------------------------------------------------- resources

  /** Upload a decoded image (and build its mip chain the way three.js does). With `maxSize`, a
   *  larger image goes through a single-level temporary texture: its next levels are rendered
   *  exactly as a full chain would have them, and only the levels that fit are kept. */
  texture(image: ImageBitmap, o: TextureOptions = {}): Texture {
    const { device } = this;
    const w = image.width, h = image.height;
    const levels = o.mipmaps === false ? 1 : Math.floor(Math.log2(Math.max(w, h))) + 1;
    const format: GPUTextureFormat = o.srgb ? "rgba8unorm-srgb" : "rgba8unorm";
    const usage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC | GPUTextureUsage.RENDER_ATTACHMENT;
    const drop = o.maxSize && levels > 1 ? Math.min(levels - 1, Math.max(0, Math.ceil(Math.log2(Math.max(w, h) / o.maxSize)))) : 0;
    const upload = (texture: GPUTexture) => device.queue.copyExternalImageToTexture({ source: image, flipY: false }, { texture, mipLevel: 0, origin: { x: 0, y: 0, z: 0 }, premultipliedAlpha: false }, { width: w, height: h, depthOrArrayLayers: 1 });
    let texture: GPUTexture;
    if (drop === 0) {
      texture = device.createTexture({ size: [w, h, 1], mipLevelCount: levels, format, usage });
      upload(texture);
      if (levels > 1) this.generateMipmaps(texture, format, 1, levels);
    } else {
      // levels 0..drop-1 live only in the temporary texture
      const tmp = device.createTexture({ size: [w, h, 1], mipLevelCount: drop, format, usage });
      upload(tmp);
      if (drop > 1) this.generateMipmaps(tmp, format, 1, drop);
      texture = device.createTexture({ size: [Math.max(1, w >> drop), Math.max(1, h >> drop), 1], mipLevelCount: levels - drop, format, usage });
      this.generateMipmaps(texture, format, 0, levels - drop, { texture: tmp, level: drop - 1 });
      tmp.destroy();
    }
    const sampler = device.createSampler({
      addressModeU: o.wrapS ?? "repeat", addressModeV: o.wrapT ?? "repeat", addressModeW: "clamp-to-edge",
      magFilter: "linear", minFilter: "linear", mipmapFilter: levels > 1 ? "linear" : "nearest", lodMinClamp: 0, lodMaxClamp: 32, maxAnisotropy: levels > 1 ? (o.anisotropy ?? 1) : 1,
    });
    return { texture, view: texture.createView(), sampler };
  }

  /** Whether the device takes ASTC (Apple GPUs; Chromium on them) or BC textures. */
  supports(kind: "astc" | "bc"): boolean {
    return this.device.features.has(kind === "astc" ? "texture-compression-astc" : "texture-compression-bc");
  }

  /** A block-compressed texture with its mip chain, from a .ltx file (tools/astc-pack.py). */
  compressedTexture(buf: ArrayBuffer, o: TextureOptions = {}): Texture {
    const dv = new DataView(buf);
    if (dv.getUint32(0, true) !== 0x3158544c) throw new Error("not a .ltx texture");
    const jsonLen = dv.getUint32(4, true);
    const h = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, jsonLen))) as { format: GPUTextureFormat; width: number; height: number; levels: [number, number, number, number][] };
    const m = /^astc-(\d+)x(\d+)-/.exec(h.format) ?? (/^bc/.test(h.format) ? [null, "4", "4"] : null);
    if (!m) throw new Error(`unsupported .ltx format ${h.format}`);
    const bw = Number(m[1]), bh = Number(m[2]);
    if (!this.supports(h.format.startsWith("astc") ? "astc" : "bc")) throw new Error(`${h.format}: not supported by this GPU`);
    const texture = this.device.createTexture({ size: [h.width, h.height, 1], mipLevelCount: h.levels.length, format: h.format, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    const data = 8 + jsonLen;
    h.levels.forEach(([off, size, w, hh], level) => {
      const bx = Math.ceil(w / bw), by = Math.ceil(hh / bh);
      const blockBytes = size / (bx * by);
      this.device.queue.writeTexture({ texture, mipLevel: level }, new Uint8Array(buf, data + off, size), { bytesPerRow: bx * blockBytes, rowsPerImage: by }, [bx * bw, by * bh, 1]);
    });
    const levels = h.levels.length;
    const sampler = this.device.createSampler({
      addressModeU: o.wrapS ?? "repeat", addressModeV: o.wrapT ?? "repeat", addressModeW: "clamp-to-edge",
      magFilter: "linear", minFilter: "linear", mipmapFilter: levels > 1 ? "linear" : "nearest", lodMinClamp: 0, lodMaxClamp: 32, maxAnisotropy: levels > 1 ? (o.anisotropy ?? 1) : 1,
    });
    return { texture, view: texture.createView(), sampler };
  }

  /** Wait for the GPU to finish what was submitted (lets the driver reuse freed memory). */
  settle(): Promise<void> { return this.device.queue.onSubmittedWorkDone(); }

  /** Mips as three.js makes them: each level rendered from the one above with a linear sampler.
   *  Renders levels [from, levels) of `texture`; level `from` comes from `source` when given. */
  private generateMipmaps(texture: GPUTexture, format: GPUTextureFormat, from: number, levels: number, source?: { texture: GPUTexture; level: number }) {
    const { device } = this;
    if (!this.mipmap) {
      const module = device.createShaderModule({ code: mipmapShader, label: "mipmap" });
      const flip = device.createBuffer({ size: 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(flip, 0, new Uint32Array([0]));
      this.mipmap = { module, pipelines: new Map(), sampler: device.createSampler({ minFilter: "linear" }), flip };
    }
    const mm = this.mipmap;
    let pipeline = mm.pipelines.get(format);
    if (!pipeline) {
      pipeline = device.createRenderPipeline({ label: `mipmap-${format}`, layout: "auto", vertex: { module: mm.module, entryPoint: "mainVS" }, fragment: { module: mm.module, entryPoint: "main_2d_array", targets: [{ format }] } });
      mm.pipelines.set(format, pipeline);
    }
    const encoder = device.createCommandEncoder({ label: "mipmapEncoder" });
    for (let level = from; level < levels; level++) {
      const src = level === from && source
        ? source.texture.createView({ dimension: "2d-array", baseMipLevel: source.level, mipLevelCount: 1 })
        : texture.createView({ dimension: "2d-array", baseMipLevel: level - 1, mipLevelCount: 1 });
      const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: mm.sampler }, { binding: 1, resource: src }, { binding: 2, resource: { buffer: mm.flip } }] });
      const dst = texture.createView({ dimension: "2d", baseMipLevel: level, mipLevelCount: 1, baseArrayLayer: 0, arrayLayerCount: 1 });
      const pass = encoder.beginRenderPass({ colorAttachments: [{ view: dst, loadOp: "clear", storeOp: "store" }] });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.draw(3, 1, 0, 0);
      pass.end();
    }
    device.queue.submit([encoder.finish()]);
  }

  /** A prefiltered environment baked by tools (lite PMREM file: "LPM1", size, levels, RGB16F mips). */
  loadEnvironment(buf: ArrayBuffer, intensity = 1): Environment {
    const dv = new DataView(buf);
    if (dv.getUint32(0, true) !== 0x314d504c) throw new Error("not a lite PMREM file");
    const size = dv.getUint32(4, true), levels = dv.getUint32(8, true);
    const texture = this.device.createTexture({ size: [size, size, 6], mipLevelCount: levels, format: "rgba16float", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    let off = 16;
    for (let level = 0; level < levels; level++) {
      const s = size >> level;
      const rgba = new Uint16Array(s * s * 4);
      for (let face = 0; face < 6; face++) {
        const rgb = new Uint16Array(buf, off, s * s * 3);
        off += s * s * 6;
        for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) { rgba[i] = rgb[j]; rgba[i + 1] = rgb[j + 1]; rgba[i + 2] = rgb[j + 2]; rgba[i + 3] = 0x3c00; }
        this.device.queue.writeTexture({ texture, mipLevel: level, origin: { x: 0, y: 0, z: face } }, rgba, { bytesPerRow: s * 8, rowsPerImage: s }, [s, s, 1]);
      }
    }
    const env = { texture, view: texture.createView({ dimension: "cube" }), maxMip: levels - 1, intensity };
    this.environment = env;
    for (const m of this.meshes) m.group = null;
    return env;
  }

  geometry(g: { positions: Float32Array; normals: Float32Array; uvs?: Float32Array | null; indices?: Uint16Array | Uint32Array | null }): Geometry {
    const buf = (data: ArrayBufferView, usage: number) => {
      const b = this.device.createBuffer({ size: (data.byteLength + 3) & ~3, usage: usage | GPUBufferUsage.COPY_DST, mappedAtCreation: true });
      new Uint8Array(b.getMappedRange()).set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
      b.unmap();
      return b;
    };
    return {
      position: buf(g.positions, GPUBufferUsage.VERTEX),
      normal: buf(g.normals, GPUBufferUsage.VERTEX),
      uv: g.uvs ? buf(g.uvs, GPUBufferUsage.VERTEX) : null,
      index: g.indices ? buf(g.indices, GPUBufferUsage.INDEX) : null,
      indexFormat: g.indices instanceof Uint16Array ? "uint16" : "uint32",
      count: g.indices ? g.indices.length : g.positions.length / 3,
    };
  }

  material(p: MaterialParams): Material {
    return {
      color: p.color ?? [1, 1, 1], opacity: p.opacity ?? 1, metalness: p.metalness ?? 0, roughness: p.roughness ?? 1,
      emissive: p.emissive ?? [0, 0, 0], emissiveIntensity: p.emissiveIntensity ?? 1, aoIntensity: p.aoIntensity ?? 1,
      normalScale: p.normalScale ?? [1, 1], alphaMode: p.alphaMode ?? "opaque", alphaCutoff: p.alphaCutoff ?? 0.5,
      doubleSided: p.doubleSided ?? false,
      baseMap: p.baseMap ?? null, aoMap: p.aoMap ?? null, metalRoughMap: p.metalRoughMap ?? null, normalMap: p.normalMap ?? null, emissiveMap: p.emissiveMap ?? null,
      version: 0,
    };
  }

  add(geometry: Geometry, material: Material): Mesh {
    const m = new Mesh(geometry, material, this.device, this.nextId++);
    this.meshes.push(m);
    this.bundle = null;
    return m;
  }

  addSprite(texture: Texture, rect: [number, number, number, number], opacity = 1): Sprite {
    const s: Sprite = { texture, rect, opacity, visible: true };
    this.sprites.push(s);
    return s;
  }

  /** The camera: projection, view (world → camera) and world (camera → world) matrices. */
  setCamera(projection: Mat4, view: Mat4, world: Mat4) {
    const c = this.camera;
    for (let i = 0; i < 16; i++) { c.projection[i] = projection[i]; c.view[i] = view[i]; c.world[i] = world[i]; }
    multiply(c.projection, c.view, c.projView);
    this.frameDirty = true;
  }

  lightsChanged() { this.frameDirty = true; }

  // ----------------------------------------------------------------------------- per frame

  render() {
    const { device } = this;
    if (this.frameDirty) this.writeFrame();
    let order = false;
    for (const m of this.meshes) {
      if (m.dirtyMatrix || m.materialVersion !== m.material.version) { this.writeObject(m); order ||= m.dirtyMatrix; }
      if (!m.group || !m.pipeline) { this.prepare(m); this.bundle = null; }
    }
    if (order || this.frameDirtyOrder) { this.frameDirtyOrder = false; if (this.sortChanged()) this.bundle = null; }
    if (!this.bundle) this.record();

    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({ colorAttachments: [this.colorAttachment], depthStencilAttachment: this.depthAttachment });
    pass.executeBundles([this.bundle!]);
    for (const s of this.sprites) if (s.visible && s.opacity > 0) this.drawSprite(pass, s);
    pass.end();
    this.outputAttachment.view = this.context.getCurrentTexture().createView();
    const out = encoder.beginRenderPass({ colorAttachments: [this.outputAttachment] });
    out.setPipeline(this.output.pipeline);
    out.setBindGroup(0, this.output.group);
    out.draw(3);
    out.end();
    device.queue.submit([encoder.finish()]);
  }

  private frameDirtyOrder = true;

  private writeFrame() {
    const d = this.frameData, c = this.camera;
    for (let i = 0; i < 16; i++) { d[i] = c.projection[i]; d[16 + i] = c.view[i]; d[32 + i] = c.world[i]; }
    this.lights.forEach((l, i) => {
      const o = 48 + i * (LIGHT_STRIDE / 4);
      d[o] = l.color[0] * l.intensity; d[o + 1] = l.color[1] * l.intensity; d[o + 2] = l.color[2] * l.intensity;
      d[o + 4] = l.position[0]; d[o + 5] = l.position[1]; d[o + 6] = l.position[2];
      d[o + 8] = l.target[0]; d[o + 9] = l.target[1]; d[o + 10] = l.target[2];
    });
    this.device.queue.writeBuffer(this.frameBuf, 0, d, 0, frameSize(this.lights.length) / 4);
    if (this.frameLights !== this.lights.length) {
      this.frameLights = this.lights.length;
      for (const m of this.meshes) m.pipeline = null; // the light count is compiled in
    }
    this.frameDirty = false;
    this.frameDirtyOrder = true;
  }

  private writeObject(m: Mesh) {
    const d = this.objectData, mat = m.material, env = this.environment;
    for (let i = 0; i < 16; i++) d[i] = m.matrix[i];
    // environment rotation: identity
    d.fill(0, 16, 32); d[16] = d[21] = d[26] = d[31] = 1;
    const n = normalMatrix(m.matrix);
    for (let c = 0; c < 3; c++) { d[32 + c * 4] = n[c * 3]; d[33 + c * 4] = n[c * 3 + 1]; d[34 + c * 4] = n[c * 3 + 2]; d[35 + c * 4] = 0; }
    d[44] = mat.color[0]; d[45] = mat.color[1]; d[46] = mat.color[2]; d[47] = mat.opacity;
    d[48] = mat.emissive[0]; d[49] = mat.emissive[1]; d[50] = mat.emissive[2]; d[51] = mat.emissiveIntensity;
    d[52] = mat.normalScale[0]; d[53] = mat.normalScale[1]; d[54] = mat.metalness; d[55] = mat.roughness;
    d[56] = mat.aoIntensity; d[57] = env?.maxMip ?? 0; d[58] = env?.intensity ?? 0; d[59] = mat.alphaCutoff;
    this.device.queue.writeBuffer(m.uniforms, 0, d);
    m.dirtyMatrix = false;
    if (m.materialVersion !== mat.version) {
      // a different set of maps (or alpha mode, sidedness) needs another pipeline and bind group
      const key = this.featuresOf(mat).key;
      if (key !== m.featureKey) { m.featureKey = key; m.pipeline = null; m.group = null; }
      m.materialVersion = mat.version;
    }
  }

  private featuresOf(mat: Material): StandardFeatures & { key: string } {
    const f: StandardFeatures = {
      baseMap: !!mat.baseMap, aoMap: !!mat.aoMap, metalRoughMap: !!mat.metalRoughMap, normalMap: !!mat.normalMap, emissiveMap: !!mat.emissiveMap,
      alpha: mat.alphaMode, lights: this.lights.length,
    };
    return { ...f, key: `${featureKey(f)}${mat.doubleSided ? "d" : "s"}` };
  }

  private prepare(m: Mesh) {
    const { device } = this;
    const env = this.environment;
    if (!env) throw new Error("lite: set an environment before rendering");
    const f = this.featuresOf(m.material);
    let layout = this.layouts.get(f.key);
    if (!layout) {
      const entries: GPUBindGroupLayoutEntry[] = [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: {} },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: {} },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
        { binding: 4, visibility: GPUShaderStage.FRAGMENT, texture: { viewDimension: "cube" } },
        { binding: 5, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
      ];
      for (const [k, b] of Object.entries(MAP_BINDINGS)) if (f[k as keyof typeof MAP_BINDINGS]) entries.push({ binding: b, visibility: GPUShaderStage.FRAGMENT, texture: {} });
      layout = device.createBindGroupLayout({ entries });
      this.layouts.set(f.key, layout);
    }
    let pipeline = this.pipelines.get(f.key);
    if (!pipeline) {
      const module = device.createShaderModule({ code: standardShader(f), label: `lite-standard-${f.key}` });
      const uv = f.baseMap || f.aoMap || f.metalRoughMap || f.normalMap || f.emissiveMap;
      const buffers: GPUVertexBufferLayout[] = uv
        ? [{ arrayStride: 8, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x2" }] }, { arrayStride: 12, attributes: [{ shaderLocation: 1, offset: 0, format: "float32x3" }] }, { arrayStride: 12, attributes: [{ shaderLocation: 2, offset: 0, format: "float32x3" }] }]
        : [{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }] }, { arrayStride: 12, attributes: [{ shaderLocation: 1, offset: 0, format: "float32x3" }] }];
      const blend = m.material.alphaMode === "blend";
      pipeline = device.createRenderPipeline({
        label: `lite-standard-${f.key}`,
        layout: device.createPipelineLayout({ bindGroupLayouts: [this.frameLayout, layout] }),
        vertex: { module, entryPoint: "vs", buffers },
        fragment: { module, entryPoint: "fs", targets: [{ format: HDR, writeMask: GPUColorWrite.ALL, blend: blend ? { color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha" }, alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha" } } : undefined }] },
        primitive: { topology: "triangle-list", frontFace: "ccw", cullMode: m.material.doubleSided ? "none" : "back" },
        depthStencil: { format: DEPTH, depthWriteEnabled: !blend, depthCompare: "less-equal" },
        multisample: { count: this.msaa },
      });
      this.pipelines.set(f.key, pipeline);
    }
    m.pipeline = pipeline;
    const mat = m.material;
    const entries: GPUBindGroupEntry[] = [
      { binding: 0, resource: { buffer: m.uniforms } },
      { binding: 1, resource: this.dfg.sampler },
      { binding: 2, resource: this.dfg.view },
      { binding: 3, resource: this.envSampler },
      { binding: 4, resource: env.view },
      { binding: 5, resource: (mat.baseMap ?? mat.metalRoughMap ?? mat.normalMap ?? mat.aoMap ?? mat.emissiveMap)?.sampler ?? this.linearClamp },
    ];
    for (const [k, b] of Object.entries(MAP_BINDINGS)) {
      const t = mat[k as keyof typeof MAP_BINDINGS];
      if (t) entries.push({ binding: b, resource: t.view });
    }
    m.group = device.createBindGroup({ layout, entries });
  }

  /** Opaque front to back (three's painter sort: z, then creation order), blended back to front. */
  private sortChanged(): boolean {
    const pv = this.camera.projView;
    const z = new Map<Mesh, number>();
    for (const m of this.meshes) z.set(m, projectedZ(pv, m.matrix[12], m.matrix[13], m.matrix[14]));
    const vis = this.meshes.filter((m) => m.visible);
    const opaque = vis.filter((m) => m.material.alphaMode !== "blend").sort((a, b) => (z.get(a)! - z.get(b)!) || a.id - b.id);
    const blend = vis.filter((m) => m.material.alphaMode === "blend").sort((a, b) => (z.get(b)! - z.get(a)!) || a.id - b.id);
    const next = [...opaque, ...blend];
    const same = next.length === this.order.length && next.every((m, i) => m === this.order[i]);
    this.order = next;
    return !same;
  }

  private record() {
    if (!this.order.length) this.sortChanged();
    const enc = this.device.createRenderBundleEncoder({ colorFormats: [HDR], depthStencilFormat: DEPTH, sampleCount: this.msaa });
    enc.setBindGroup(0, this.frameGroup);
    let last: GPURenderPipeline | null = null;
    for (const m of this.order) {
      if (m.pipeline !== last) { enc.setPipeline(m.pipeline!); last = m.pipeline; }
      enc.setBindGroup(1, m.group!);
      const g = m.geometry;
      if (g.uv) { enc.setVertexBuffer(0, g.uv); enc.setVertexBuffer(1, g.normal); enc.setVertexBuffer(2, g.position); }
      else { enc.setVertexBuffer(0, g.normal); enc.setVertexBuffer(1, g.position); }
      if (g.index) { enc.setIndexBuffer(g.index, g.indexFormat); enc.drawIndexed(g.count); }
      else enc.draw(g.count);
    }
    this.bundle = enc.finish();
  }

  private drawSprite(pass: GPURenderPassEncoder, s: Sprite) {
    const { device } = this;
    if (!this.sprite) {
      const module = device.createShaderModule({ code: spriteShader, label: "lite-sprite" });
      const layout = device.createBindGroupLayout({ entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: {} },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: {} },
      ] });
      const pipeline = device.createRenderPipeline({
        label: "lite-sprite",
        layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
        vertex: { module, entryPoint: "vs" },
        fragment: { module, entryPoint: "fs", targets: [{ format: HDR, blend: { color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha" }, alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha" } } }] },
        primitive: { topology: "triangle-strip" },
        depthStencil: { format: DEPTH, depthWriteEnabled: false, depthCompare: "always" },
        multisample: { count: this.msaa },
      });
      this.sprite = { pipeline, layout, groups: new WeakMap() };
    }
    let g = this.sprite.groups.get(s);
    if (!g) {
      const buf = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      g = { buf, group: device.createBindGroup({ layout: this.sprite.layout, entries: [{ binding: 0, resource: { buffer: buf } }, { binding: 1, resource: s.texture.sampler }, { binding: 2, resource: s.texture.view }] }) };
      this.sprite.groups.set(s, g);
    }
    device.queue.writeBuffer(g.buf, 0, new Float32Array([...s.rect, this.width, this.height, s.opacity, 0]));
    pass.setPipeline(this.sprite.pipeline);
    pass.setBindGroup(0, g.group);
    pass.draw(4);
  }
}
