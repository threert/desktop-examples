// A small binary glTF (.glb) reader: node hierarchy with TRS/matrix, triangle meshes, and
// metal/roughness materials with embedded JPEG/PNG textures. three's GLTFLoader turns embedded
// images into blob: URLs, which the ThreeRT runtime does not have (yet); this decodes them with
// createImageBitmap(Blob) instead, the same call in the native runtime and in Chromium.
import * as THREE from "three/webgpu";

const COMPONENT: Record<number, { new (b: ArrayBuffer): ArrayLike<number> & { BYTES_PER_ELEMENT: number } } & { BYTES_PER_ELEMENT: number }> = {
  5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array,
};
const WIDTH: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
const ATTRIBUTE: Record<string, string> = { POSITION: "position", NORMAL: "normal", TANGENT: "tangent", TEXCOORD_0: "uv", TEXCOORD_1: "uv1", COLOR_0: "color" };
const WRAP: Record<number, THREE.Wrapping> = { 33071: THREE.ClampToEdgeWrapping, 33648: THREE.MirroredRepeatWrapping, 10497: THREE.RepeatWrapping };

export interface Glb {
  scene: THREE.Group;
  /** decoded images: close them once the textures are on the GPU (frees the CPU copies) */
  bitmaps: ImageBitmap[];
  materials: THREE.MeshStandardMaterial[];
}

export async function loadGlb(buf: ArrayBuffer): Promise<Glb> {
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
  const accessor = (i: number) => {
    const a = json.accessors[i];
    const T = COMPONENT[a.componentType], n = WIDTH[a.type], size = T.BYTES_PER_ELEMENT;
    const v = json.bufferViews[a.bufferView];
    const stride = v.byteStride ?? n * size;
    const src = view(a.bufferView).subarray(a.byteOffset ?? 0);
    // copy out (alignment, and de-interleave a strided view)
    const out = new Uint8Array(a.count * n * size);
    for (let k = 0; k < a.count; k++) out.set(src.subarray(k * stride, k * stride + n * size), k * n * size);
    return new THREE.BufferAttribute(new T(out.buffer) as unknown as THREE.TypedArray, n, a.normalized ?? false);
  };

  // textures: decode every image once, in parallel. The desktop host has no Blob (it leaves out
  // the runtime's network module); its createImageBitmap takes anything with arrayBuffer().
  const encoded = (bytes: Uint8Array, type: string): Blob => typeof Blob === "function"
    ? new Blob([bytes as Uint8Array<ArrayBuffer>], { type })
    : ({ type, size: bytes.length, arrayBuffer: () => Promise.resolve(bytes.slice().buffer) } as unknown as Blob);
  const bitmaps: ImageBitmap[] = await Promise.all((json.images ?? []).map((im: any) =>
    createImageBitmap(encoded(view(im.bufferView), im.mimeType ?? "image/png"), { premultiplyAlpha: "none", colorSpaceConversion: "none" })));
  const textures = new Map<string, THREE.Texture>();
  const texture = (ref: { index: number; texCoord?: number } | undefined, srgb: boolean) => {
    if (!ref) return null;
    const key = `${ref.index}:${srgb}`;
    let t = textures.get(key);
    if (!t) {
      const td = json.textures[ref.index];
      const s = json.samplers?.[td.sampler] ?? {};
      t = new THREE.Texture(bitmaps[td.source] as unknown as HTMLImageElement);
      t.flipY = false; // glTF's UV origin is the top left
      t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      t.wrapS = WRAP[s.wrapS ?? 10497];
      t.wrapT = WRAP[s.wrapT ?? 10497];
      t.anisotropy = 8;
      t.channel = ref.texCoord ?? 0;
      t.needsUpdate = true;
      textures.set(key, t);
    }
    return t;
  };

  const materials: THREE.MeshStandardMaterial[] = (json.materials ?? []).map((m: any) => {
    const pbr = m.pbrMetallicRoughness ?? {};
    const mat = new THREE.MeshStandardMaterial({
      name: m.name ?? "",
      color: new THREE.Color().setRGB(...((pbr.baseColorFactor ?? [1, 1, 1, 1]).slice(0, 3) as [number, number, number]), THREE.LinearSRGBColorSpace),
      opacity: pbr.baseColorFactor?.[3] ?? 1,
      transparent: m.alphaMode === "BLEND",
      alphaTest: m.alphaMode === "MASK" ? m.alphaCutoff ?? 0.5 : 0,
      side: m.doubleSided ? THREE.DoubleSide : THREE.FrontSide,
      metalness: pbr.metallicFactor ?? 1,
      roughness: pbr.roughnessFactor ?? 1,
      emissive: new THREE.Color().setRGB(...((m.emissiveFactor ?? [0, 0, 0]) as [number, number, number]), THREE.LinearSRGBColorSpace),
    });
    mat.map = texture(pbr.baseColorTexture, true);
    // glTF packs metalness in B and roughness in G: three reads the same channels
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
      if ((p.mode ?? 4) !== 4) continue; // triangles only
      const g = new THREE.BufferGeometry();
      for (const [k, name] of Object.entries(ATTRIBUTE)) if (p.attributes[k] !== undefined) g.setAttribute(name, accessor(p.attributes[k]));
      if (p.indices !== undefined) g.setIndex(accessor(p.indices));
      if (!g.getAttribute("normal")) g.computeVertexNormals();
      g.computeBoundingSphere();
      group.add(new THREE.Mesh(g, p.material !== undefined ? materials[p.material] : fallback));
    }
    return group;
  });

  const node = (i: number): THREE.Object3D => {
    const n = json.nodes[i];
    const o = n.mesh !== undefined ? meshes[n.mesh].clone() : new THREE.Group();
    o.name = n.name ?? "";
    if (n.matrix) new THREE.Matrix4().fromArray(n.matrix).decompose(o.position, o.quaternion, o.scale);
    else {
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
