// Binary glTF (.glb) → plain data: node hierarchy, triangle primitives (typed arrays), metal/
// roughness materials and decoded images. No scene graph, no renderer objects: lite.Renderer
// turns this into GPU buffers, the app keeps the transforms.

export interface GltfPrimitive {
  positions: Float32Array;
  normals: Float32Array | null;
  uvs: Float32Array | null;
  indices: Uint16Array | Uint32Array | null;
  material: number;
  /** position bounds as stored (accessor values) */
  min: [number, number, number];
  max: [number, number, number];
}

export interface TextureRef { image: number; texCoord: number; wrapS: GPUAddressMode; wrapT: GPUAddressMode }

export interface GltfMaterial {
  name: string;
  /** linear RGBA */
  baseColor: [number, number, number, number];
  metallic: number;
  roughness: number;
  /** linear RGB */
  emissive: [number, number, number];
  emissiveStrength: number;
  normalScale: number;
  occlusionStrength: number;
  alphaMode: "opaque" | "mask" | "blend";
  alphaCutoff: number;
  doubleSided: boolean;
  baseMap: TextureRef | null;
  metalRoughMap: TextureRef | null;
  normalMap: TextureRef | null;
  aoMap: TextureRef | null;
  emissiveMap: TextureRef | null;
}

export interface GltfNode {
  name: string;
  mesh: number | null;
  translation: [number, number, number];
  rotation: [number, number, number, number];
  scale: [number, number, number];
  matrix: number[] | null;
  children: number[];
}

export interface Gltf {
  nodes: GltfNode[];
  roots: number[];
  meshes: GltfPrimitive[][];
  materials: GltfMaterial[];
  images: { bytes: Uint8Array; mime: string }[];
}

const COMPONENT: Record<number, { new (b: ArrayBuffer): ArrayLike<number>; BYTES_PER_ELEMENT: number }> = {
  5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array,
};
const WIDTH: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
const WRAP: Record<number, GPUAddressMode> = { 33071: "clamp-to-edge", 33648: "mirror-repeat", 10497: "repeat" };

export function parseGlb(buf: ArrayBuffer): Gltf {
  const dv = new DataView(buf);
  if (dv.getUint32(0, true) !== 0x46546c67) throw new Error("not a binary glTF");
  let json: any = null;
  let bin: Uint8Array | null = null;
  for (let off = 12; off + 8 <= dv.byteLength;) {
    const len = dv.getUint32(off, true), type = dv.getUint32(off + 4, true);
    const body = new Uint8Array(buf, off + 8, len);
    if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(body));
    else if (type === 0x004e4942) bin = body;
    off += 8 + len;
  }
  if (!json || !bin) throw new Error("glb without JSON or BIN chunk");
  const data = bin;
  const view = (i: number) => {
    const v = json.bufferViews[i];
    return new Uint8Array(data.buffer, data.byteOffset + (v.byteOffset ?? 0), v.byteLength);
  };
  const accessor = <T>(i: number): T => {
    const a = json.accessors[i];
    const T = COMPONENT[a.componentType], n = WIDTH[a.type], size = T.BYTES_PER_ELEMENT;
    const stride = json.bufferViews[a.bufferView].byteStride ?? n * size;
    const src = view(a.bufferView).subarray(a.byteOffset ?? 0);
    const out = new Uint8Array(a.count * n * size); // copied: aligned, de-interleaved
    for (let k = 0; k < a.count; k++) out.set(src.subarray(k * stride, k * stride + n * size), k * n * size);
    return new T(out.buffer) as unknown as T;
  };
  const tex = (ref: any): TextureRef | null => {
    if (!ref) return null;
    const t = json.textures[ref.index];
    const s = json.samplers?.[t.sampler] ?? {};
    return { image: t.source, texCoord: ref.texCoord ?? 0, wrapS: WRAP[s.wrapS ?? 10497], wrapT: WRAP[s.wrapT ?? 10497] };
  };
  const materials: GltfMaterial[] = (json.materials ?? []).map((m: any) => {
    const pbr = m.pbrMetallicRoughness ?? {};
    return {
      name: m.name ?? "",
      baseColor: (pbr.baseColorFactor ?? [1, 1, 1, 1]) as [number, number, number, number],
      metallic: pbr.metallicFactor ?? 1,
      roughness: pbr.roughnessFactor ?? 1,
      emissive: (m.emissiveFactor ?? [0, 0, 0]) as [number, number, number],
      emissiveStrength: m.extensions?.KHR_materials_emissive_strength?.emissiveStrength ?? 1,
      normalScale: m.normalTexture?.scale ?? 1,
      occlusionStrength: m.occlusionTexture?.strength ?? 1,
      alphaMode: (m.alphaMode ?? "OPAQUE").toLowerCase(),
      alphaCutoff: m.alphaCutoff ?? 0.5,
      doubleSided: !!m.doubleSided,
      baseMap: tex(pbr.baseColorTexture),
      metalRoughMap: tex(pbr.metallicRoughnessTexture),
      normalMap: tex(m.normalTexture),
      aoMap: tex(m.occlusionTexture),
      emissiveMap: tex(m.emissiveTexture),
    };
  });
  const meshes: GltfPrimitive[][] = (json.meshes ?? []).map((m: any) => m.primitives
    .filter((p: any) => (p.mode ?? 4) === 4)
    .map((p: any) => {
      const pa = json.accessors[p.attributes.POSITION];
      const positions = accessor<Float32Array>(p.attributes.POSITION);
      let min = pa.min, max = pa.max;
      if (!min || !max) {
        min = [Infinity, Infinity, Infinity]; max = [-Infinity, -Infinity, -Infinity];
        for (let i = 0; i < positions.length; i += 3) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], positions[i + k]); max[k] = Math.max(max[k], positions[i + k]); }
      }
      return {
        positions,
        normals: p.attributes.NORMAL !== undefined ? accessor<Float32Array>(p.attributes.NORMAL) : null,
        uvs: p.attributes.TEXCOORD_0 !== undefined ? accessor<Float32Array>(p.attributes.TEXCOORD_0) : null,
        indices: p.indices !== undefined ? accessor<Uint16Array | Uint32Array>(p.indices) : null,
        material: p.material ?? -1,
        min, max,
      };
    }));
  const nodes: GltfNode[] = (json.nodes ?? []).map((n: any) => ({
    name: n.name ?? "",
    mesh: n.mesh ?? null,
    translation: n.translation ?? [0, 0, 0],
    rotation: n.rotation ?? [0, 0, 0, 1],
    scale: n.scale ?? [1, 1, 1],
    matrix: n.matrix ?? null,
    children: n.children ?? [],
  }));
  const images = (json.images ?? []).map((im: any) => ({ bytes: view(im.bufferView), mime: im.mimeType ?? "image/png" }));
  return { nodes, roots: json.scenes?.[json.scene ?? 0]?.nodes ?? [], meshes, materials, images };
}

/** Decode an embedded image the way three's loaders do (no premultiply, no colour conversion).
 *  The desktop host has no Blob; its createImageBitmap takes anything with arrayBuffer(). */
export function decodeImage(bytes: Uint8Array, mime: string): Promise<ImageBitmap> {
  const src = typeof Blob === "function"
    ? new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mime })
    : ({ type: mime, size: bytes.length, arrayBuffer: () => Promise.resolve(bytes.slice().buffer) } as unknown as Blob);
  return createImageBitmap(src, { premultiplyAlpha: "none", colorSpaceConversion: "none" });
}
