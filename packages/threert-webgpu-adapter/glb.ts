// Binary glTF (.glb) loader for three/webgpu inside ThreeRT's native JSC runtime.
// Decodes embedded images via createImageBitmap (no blob: URLs needed).
import * as THREE from "three/webgpu";

const COMPONENT: Record<
  number,
  { new (b: ArrayBuffer): ArrayLike<number> & { BYTES_PER_ELEMENT: number } } & { BYTES_PER_ELEMENT: number }
> = {
  5120: Int8Array,
  5121: Uint8Array,
  5122: Int16Array,
  5123: Uint16Array,
  5125: Uint32Array,
  5126: Float32Array,
};
const WIDTH: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
const ATTRIBUTE: Record<string, string> = {
  POSITION: "position",
  NORMAL: "normal",
  TANGENT: "tangent",
  TEXCOORD_0: "uv",
  TEXCOORD_1: "uv1",
  COLOR_0: "color",
};
const WRAP: Record<number, THREE.Wrapping> = {
  33071: THREE.ClampToEdgeWrapping,
  33648: THREE.MirroredRepeatWrapping,
  10497: THREE.RepeatWrapping,
};

export interface LoadedGlb {
  scene: THREE.Group;
  bitmaps: ImageBitmap[];
  materials: THREE.MeshStandardMaterial[];
}

export function bytesToBlob(bytes: Uint8Array, type: string): Blob {
  if (typeof Blob === "function") {
    return new Blob([bytes as Uint8Array<ArrayBuffer>], { type });
  }
  return {
    type,
    size: bytes.length,
    arrayBuffer: () => Promise.resolve(bytes.slice().buffer),
  } as unknown as Blob;
}

export async function loadGlb(buf: ArrayBuffer): Promise<LoadedGlb> {
  const dv = new DataView(buf);
  if (dv.getUint32(0, true) !== 0x46546c67) throw new Error("not a binary glTF");
  let json: any = null;
  let bin: Uint8Array | null = null;
  for (let off = 12; off + 8 <= dv.byteLength; ) {
    const len = dv.getUint32(off, true);
    const type = dv.getUint32(off + 4, true);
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

  const accessor = (i: number) => {
    const a = json.accessors[i];
    const T = COMPONENT[a.componentType];
    const n = WIDTH[a.type];
    const size = T.BYTES_PER_ELEMENT;
    const out = new Uint8Array(a.count * n * size);
    if (a.bufferView !== undefined) {
      const v = json.bufferViews[a.bufferView];
      const stride = v.byteStride ?? n * size;
      const src = view(a.bufferView).subarray(a.byteOffset ?? 0);
      for (let k = 0; k < a.count; k++) {
        out.set(src.subarray(k * stride, k * stride + n * size), k * n * size);
      }
    }
    return new THREE.BufferAttribute(new T(out.buffer) as unknown as THREE.TypedArray, n, a.normalized ?? false);
  };

  const bitmaps: ImageBitmap[] = await Promise.all(
    (json.images ?? []).map((im: any) =>
      createImageBitmap(bytesToBlob(view(im.bufferView), im.mimeType ?? "image/png"), {
        premultiplyAlpha: "none",
        colorSpaceConversion: "none",
      })
    )
  );

  const textures = new Map<string, THREE.Texture>();
  const texture = (ref: { index: number; texCoord?: number; extensions?: any } | undefined, srgb: boolean) => {
    if (!ref) return null;
    const xform = ref.extensions?.KHR_texture_transform;
    const key = `${ref.index}:${srgb}:${ref.texCoord ?? 0}:${xform ? JSON.stringify(xform) : ""}`;
    let t = textures.get(key);
    if (!t) {
      const td = json.textures[ref.index];
      const s = json.samplers?.[td.sampler] ?? {};
      t = new THREE.Texture(bitmaps[td.source] as unknown as HTMLImageElement);
      t.flipY = false;
      t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      t.wrapS = WRAP[s.wrapS ?? 10497] ?? THREE.RepeatWrapping;
      t.wrapT = WRAP[s.wrapT ?? 10497] ?? THREE.RepeatWrapping;
      t.anisotropy = 8;
      t.channel = ref.texCoord ?? 0;
      if (xform) {
        if (xform.offset) t.offset.set(xform.offset[0], xform.offset[1]);
        if (xform.scale) t.repeat.set(xform.scale[0], xform.scale[1]);
        if (xform.rotation) t.rotation = xform.rotation;
        if (xform.texCoord !== undefined) t.channel = xform.texCoord;
      }
      t.needsUpdate = true;
      textures.set(key, t);
    }
    return t;
  };

  const materials: THREE.MeshStandardMaterial[] = (json.materials ?? []).map((m: any) => {
    const pbr = m.pbrMetallicRoughness ?? {};
    const bf = pbr.baseColorFactor ?? [1, 1, 1, 1];
    const ef = m.emissiveFactor ?? [0, 0, 0];
    const emStrength = m.extensions?.KHR_materials_emissive_strength?.emissiveStrength ?? 1;
    const mat = new THREE.MeshStandardMaterial({
      name: m.name ?? "",
      color: new THREE.Color().setRGB(bf[0], bf[1], bf[2], THREE.LinearSRGBColorSpace),
      opacity: bf[3] ?? 1,
      transparent: m.alphaMode === "BLEND",
      alphaTest: m.alphaMode === "MASK" ? (m.alphaCutoff ?? 0.5) : 0,
      side: m.doubleSided ? THREE.DoubleSide : THREE.FrontSide,
      metalness: pbr.metallicFactor ?? 1,
      roughness: pbr.roughnessFactor ?? 1,
      emissive: new THREE.Color().setRGB(ef[0], ef[1], ef[2], THREE.LinearSRGBColorSpace),
      emissiveIntensity: emStrength,
    });
    mat.map = texture(pbr.baseColorTexture, true);
    mat.metalnessMap = mat.roughnessMap = texture(pbr.metallicRoughnessTexture, false);
    mat.normalMap = texture(m.normalTexture, false);
    if (mat.normalMap) mat.normalScale.setScalar(m.normalTexture.scale ?? 1);
    mat.aoMap = texture(m.occlusionTexture, false);
    if (mat.aoMap) mat.aoMapIntensity = m.occlusionTexture.strength ?? 1;
    mat.emissiveMap = texture(m.emissiveTexture, true);
    return mat;
  });
  const fallback = new THREE.MeshStandardMaterial({ color: 0xcccccc, roughness: 0.6 });

  const meshes = (json.meshes ?? []).map((m: any) => {
    const group = new THREE.Group();
    group.name = m.name ?? "";
    for (const p of m.primitives) {
      if ((p.mode ?? 4) !== 4) continue;
      const g = new THREE.BufferGeometry();
      for (const [k, name] of Object.entries(ATTRIBUTE)) {
        if (p.attributes[k] !== undefined) g.setAttribute(name, accessor(p.attributes[k]));
      }
      if (p.indices !== undefined) g.setIndex(accessor(p.indices));
      if (!g.getAttribute("normal")) g.computeVertexNormals();
      g.computeBoundingSphere();
      const mesh = new THREE.Mesh(g, p.material !== undefined ? materials[p.material] : fallback);
      group.add(mesh);
    }
    return group;
  });

  const node = (i: number): THREE.Object3D => {
    const n = json.nodes[i];
    const o = n.mesh !== undefined ? meshes[n.mesh].clone() : new THREE.Group();
    o.name = n.name ?? "";
    if (n.matrix) {
      new THREE.Matrix4().fromArray(n.matrix).decompose(o.position, o.quaternion, o.scale);
    } else {
      if (n.translation) o.position.fromArray(n.translation);
      if (n.rotation) o.quaternion.fromArray(n.rotation);
      if (n.scale) o.scale.fromArray(n.scale);
    }
    for (const c of n.children ?? []) o.add(node(c));
    return o;
  };

  const scene = new THREE.Group();
  for (const i of json.scenes?.[json.scene ?? 0]?.nodes ?? []) scene.add(node(i));
  return { scene, bitmaps, materials };
}
