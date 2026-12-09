// Binary glTF 2.0 (.glb) reader with full Skeletal Animation support for ThreeRT:
// nodes, Bone hierarchy, Skins (JOINTS_0, WEIGHTS_0, inverseBindMatrices -> THREE.SkinnedMesh +
// THREE.Skeleton), PBR metallic-roughness + occlusion + emissive materials decoded via
// createImageBitmap (no blob: URLs needed), and glTF AnimationClips for THREE.AnimationMixer.
import * as THREE from "three/webgpu";

type TypedArrayCtor = {
  new (b: ArrayBuffer): ArrayLike<number> & { BYTES_PER_ELEMENT: number };
  BYTES_PER_ELEMENT: number;
};

const COMPONENT: Record<number, TypedArrayCtor> = {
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
  JOINTS_0: "skinIndex",
  WEIGHTS_0: "skinWeight",
};
const WRAP: Record<number, THREE.Wrapping> = {
  33071: THREE.ClampToEdgeWrapping,
  33648: THREE.MirroredRepeatWrapping,
  10497: THREE.RepeatWrapping,
};

export interface SkinnedGlb {
  scene: THREE.Group;
  bitmaps: ImageBitmap[];
  materials: THREE.MeshStandardMaterial[];
  skinnedMeshes: THREE.SkinnedMesh[];
  skeletons: THREE.Skeleton[];
  bones: Map<string, THREE.Bone>;
  animations: THREE.AnimationClip[];
}

export async function loadSkinnedGlb(buf: ArrayBuffer): Promise<SkinnedGlb> {
  const dv = new DataView(buf);
  if (dv.getUint32(0, true) !== 0x46546c67) throw new Error("not a binary glTF");
  let json: any = null;
  let bin: Uint8Array | null = null;
  for (let off = 12; off + 8 <= dv.byteLength;) {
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

  const readTyped = (i: number): { arr: THREE.TypedArray; itemSize: number; normalized: boolean } => {
    const a = json.accessors[i];
    const T = COMPONENT[a.componentType];
    const n = WIDTH[a.type];
    const size = T.BYTES_PER_ELEMENT;
    const v = json.bufferViews[a.bufferView];
    const stride = v.byteStride ?? n * size;
    const src = view(a.bufferView).subarray(a.byteOffset ?? 0);
    const out = new Uint8Array(a.count * n * size);
    for (let k = 0; k < a.count; k++) {
      out.set(src.subarray(k * stride, k * stride + n * size), k * n * size);
    }
    return { arr: new T(out.buffer) as unknown as THREE.TypedArray, itemSize: n, normalized: a.normalized ?? false };
  };

  const accessor = (i: number, forceFloat = false): THREE.BufferAttribute => {
    const { arr, itemSize, normalized } = readTyped(i);
    if (forceFloat && !(arr instanceof Float32Array)) {
      const f = new Float32Array(arr.length);
      const scale = normalized ? (arr instanceof Uint8Array ? 1 / 255 : arr instanceof Uint16Array ? 1 / 65535 : 1) : 1;
      for (let k = 0; k < arr.length; k++) f[k] = arr[k] * scale;
      return new THREE.BufferAttribute(f, itemSize, false);
    }
    return new THREE.BufferAttribute(arr, itemSize, normalized);
  };

  // Decode embedded PNG/JPEG textures via createImageBitmap (works identically in ThreeRT JSC and browsers)
  const encoded = (bytes: Uint8Array, type: string): Blob =>
    typeof Blob === "function"
      ? new Blob([bytes as Uint8Array<ArrayBuffer>], { type })
      : ({ type, size: bytes.length, arrayBuffer: () => Promise.resolve(bytes.slice().buffer) } as unknown as Blob);

  const bitmaps: ImageBitmap[] = await Promise.all(
    (json.images ?? []).map((im: any) =>
      createImageBitmap(encoded(view(im.bufferView), im.mimeType ?? "image/png"), {
        premultiplyAlpha: "none",
        colorSpaceConversion: "none",
      }),
    ),
  );

  const textures = new Map<string, THREE.Texture>();
  const texture = (ref: { index: number; texCoord?: number } | undefined, srgb: boolean) => {
    if (!ref) return null;
    const key = `${ref.index}:${srgb}`;
    let t = textures.get(key);
    if (!t) {
      const td = json.textures[ref.index];
      const s = json.samplers?.[td.sampler] ?? {};
      t = new THREE.Texture(bitmaps[td.source] as unknown as HTMLImageElement);
      t.flipY = false;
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
    const emStrength = m.extensions?.KHR_materials_emissive_strength?.emissiveStrength ?? 1.0;
    const mat = new THREE.MeshStandardMaterial({
      name: m.name ?? "",
      color: new THREE.Color().setRGB(
        ...((pbr.baseColorFactor ?? [1, 1, 1, 1]).slice(0, 3) as [number, number, number]),
        THREE.LinearSRGBColorSpace,
      ),
      opacity: pbr.baseColorFactor?.[3] ?? 1,
      transparent: m.alphaMode === "BLEND",
      alphaTest: m.alphaMode === "MASK" ? (m.alphaCutoff ?? 0.5) : 0,
      side: m.doubleSided ? THREE.DoubleSide : THREE.FrontSide,
      metalness: pbr.metallicFactor ?? 1,
      roughness: pbr.roughnessFactor ?? 1,
      emissive: new THREE.Color().setRGB(
        ...((m.emissiveFactor ?? [0, 0, 0]) as [number, number, number]),
        THREE.LinearSRGBColorSpace,
      ),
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

  // Identify every node referenced as a skin joint so we instantiate it as a THREE.Bone
  const jointIndices = new Set<number>();
  for (const skin of json.skins ?? []) {
    for (const j of skin.joints ?? []) jointIndices.add(j);
  }

  // Build BufferGeometries per mesh definition
  type PrimDef = { geometry: THREE.BufferGeometry; material: THREE.MeshStandardMaterial; hasSkin: boolean };
  const meshDefs: { name: string; prims: PrimDef[] }[] = (json.meshes ?? []).map((m: any) => {
    const prims: PrimDef[] = [];
    for (const p of m.primitives) {
      if ((p.mode ?? 4) !== 4) continue;
      const g = new THREE.BufferGeometry();
      for (const [k, name] of Object.entries(ATTRIBUTE)) {
        if (p.attributes[k] === undefined) continue;
        if (k === "JOINTS_0") {
          // Ensure Uint16Array for WebGPU skinIndex storage/vertex attribute compatibility
          const { arr, itemSize } = readTyped(p.attributes[k]);
          const u16 = arr instanceof Uint16Array ? arr : Uint16Array.from(arr);
          g.setAttribute(name, new THREE.Uint16BufferAttribute(u16, itemSize));
        } else if (k === "WEIGHTS_0") {
          g.setAttribute(name, accessor(p.attributes[k], true));
        } else {
          g.setAttribute(name, accessor(p.attributes[k]));
        }
      }
      if (p.indices !== undefined) g.setIndex(accessor(p.indices));
      if (!g.getAttribute("normal")) g.computeVertexNormals();
      g.computeBoundingSphere();
      const mat = p.material !== undefined ? materials[p.material] : fallback;
      prims.push({ geometry: g, material: mat, hasSkin: p.attributes.JOINTS_0 !== undefined });
    }
    return { name: m.name ?? "", prims };
  });

  // Pass 1: create all Object3D / Bone / SkinnedMesh nodes
  const nodes: THREE.Object3D[] = [];
  const bones = new Map<string, THREE.Bone>();
  const skinnedMeshes: THREE.SkinnedMesh[] = [];
  const pendingSkins: { mesh: THREE.SkinnedMesh; skinIndex: number }[] = [];

  for (let i = 0; i < (json.nodes ?? []).length; i++) {
    const n = json.nodes[i];
    const name = n.name ?? `node_${i}`;
    let obj: THREE.Object3D;

    if (jointIndices.has(i)) {
      const bone = new THREE.Bone();
      bone.name = name;
      bones.set(name, bone);
      obj = bone;
    } else if (n.mesh !== undefined) {
      const def = meshDefs[n.mesh];
      const isSkinned = n.skin !== undefined;
      if (def.prims.length === 1) {
        const p = def.prims[0];
        if (isSkinned && p.hasSkin) {
          const sm = new THREE.SkinnedMesh(p.geometry, p.material);
          sm.name = name;
          sm.frustumCulled = false;
          skinnedMeshes.push(sm);
          pendingSkins.push({ mesh: sm, skinIndex: n.skin });
          obj = sm;
        } else {
          const mesh = new THREE.Mesh(p.geometry, p.material);
          mesh.name = name;
          obj = mesh;
        }
      } else {
        const group = new THREE.Group();
        group.name = name;
        for (let pi = 0; pi < def.prims.length; pi++) {
          const p = def.prims[pi];
          if (isSkinned && p.hasSkin) {
            const sm = new THREE.SkinnedMesh(p.geometry, p.material);
            sm.name = `${name}_prim${pi}`;
            sm.frustumCulled = false;
            skinnedMeshes.push(sm);
            pendingSkins.push({ mesh: sm, skinIndex: n.skin });
            group.add(sm);
          } else {
            const mesh = new THREE.Mesh(p.geometry, p.material);
            mesh.name = `${name}_prim${pi}`;
            group.add(mesh);
          }
        }
        obj = group;
      }
    } else {
      obj = new THREE.Group();
      obj.name = name;
    }

    if (n.matrix) {
      new THREE.Matrix4().fromArray(n.matrix).decompose(obj.position, obj.quaternion, obj.scale);
    } else {
      if (n.translation) obj.position.fromArray(n.translation);
      if (n.rotation) obj.quaternion.fromArray(n.rotation);
      if (n.scale) obj.scale.fromArray(n.scale);
    }
    nodes.push(obj);
  }

  // Pass 2: assemble parent-child hierarchy
  for (let i = 0; i < (json.nodes ?? []).length; i++) {
    for (const c of json.nodes[i].children ?? []) {
      nodes[i].add(nodes[c]);
    }
  }

  const scene = new THREE.Group();
  scene.name = "GlbRoot";
  for (const i of json.scenes?.[json.scene ?? 0]?.nodes ?? []) {
    scene.add(nodes[i]);
  }
  scene.updateMatrixWorld(true);

  // Pass 3: construct Skeletons and bind SkinnedMeshes
  const skeletons: THREE.Skeleton[] = (json.skins ?? []).map((s: any) => {
    const skBones: THREE.Bone[] = s.joints.map((ji: number) => nodes[ji] as THREE.Bone);
    let inverses: THREE.Matrix4[] | undefined;
    if (s.inverseBindMatrices !== undefined) {
      const { arr } = readTyped(s.inverseBindMatrices);
      inverses = [];
      for (let k = 0; k < skBones.length; k++) {
        inverses.push(new THREE.Matrix4().fromArray(arr as Float32Array, k * 16));
      }
    }
    return new THREE.Skeleton(skBones, inverses);
  });

  for (const { mesh, skinIndex } of pendingSkins) {
    mesh.bind(skeletons[skinIndex], mesh.matrixWorld);
  }

  // Pass 4: build AnimationClips from glTF animations
  const animations: THREE.AnimationClip[] = (json.animations ?? []).map((anim: any, ai: number) => {
    const tracks: THREE.KeyframeTrack[] = [];
    for (const ch of anim.channels ?? []) {
      if (ch.target?.node === undefined) continue;
      const targetNode = nodes[ch.target.node];
      const sampler = anim.samplers[ch.sampler];
      const times = readTyped(sampler.input).arr as Float32Array;
      const valsRaw = readTyped(sampler.output);
      const values = valsRaw.arr instanceof Float32Array ? valsRaw.arr : Float32Array.from(valsRaw.arr);
      const path = ch.target.path;
      const interp =
        sampler.interpolation === "STEP"
          ? THREE.InterpolateDiscrete
          : THREE.InterpolateLinear;

      // Handle CUBICSPLINE by extracting middle value tuples (inTangent, value, outTangent)
      const isCubic = sampler.interpolation === "CUBICSPLINE";
      const extractCubic = (stride: number) => {
        if (!isCubic) return values;
        const out = new Float32Array(times.length * stride);
        for (let k = 0; k < times.length; k++) {
          const srcOff = k * stride * 3 + stride;
          for (let j = 0; j < stride; j++) out[k * stride + j] = values[srcOff + j];
        }
        return out;
      };

      const nodeName = targetNode.name;
      if (path === "translation") {
        tracks.push(new THREE.VectorKeyframeTrack(`${nodeName}.position`, times, extractCubic(3), interp));
      } else if (path === "rotation") {
        tracks.push(new THREE.QuaternionKeyframeTrack(`${nodeName}.quaternion`, times, extractCubic(4), interp));
      } else if (path === "scale") {
        tracks.push(new THREE.VectorKeyframeTrack(`${nodeName}.scale`, times, extractCubic(3), interp));
      }
    }
    return new THREE.AnimationClip(anim.name ?? `Clip_${ai}`, -1, tracks);
  });

  return { scene, bitmaps, materials, skinnedMeshes, skeletons, bones, animations };
}
