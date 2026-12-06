// ThreeRT Helmet: the glTF DamagedHelmet as a desktop pet, drawn by lite (packages/lite), a
// small WebGPU renderer that does per frame only what changed. Behaviour is pet.ts (shared with
// the three.js version in examples/helmet-three, which is the pixel reference); the transforms
// use three's math classes (no renderer), so both compute the same matrices.
import { Object3D } from "three/src/core/Object3D.js";
import { PerspectiveCamera } from "three/src/cameras/PerspectiveCamera.js";
import { CylinderGeometry } from "three/src/geometries/CylinderGeometry.js";
import { TorusGeometry } from "three/src/geometries/TorusGeometry.js";
import { Box3 } from "three/src/math/Box3.js";
import { Color } from "three/src/math/Color.js";
import { MathUtils } from "three/src/math/MathUtils.js";
import { Matrix4 } from "three/src/math/Matrix4.js";
import { Vector3 } from "three/src/math/Vector3.js";
import { WebGPUCoordinateSystem } from "three/src/constants.js";
import type { BufferGeometry } from "three/src/core/BufferGeometry.js";
import { Renderer, decodeImage, parseGlb, type Material, type Texture } from "../../../packages/lite/src/index.ts";
import { canvas, desktop, sys } from "./desktop.ts";
import { HitMask, type HitMesh } from "./hitmask.ts";
import { runPet, type Pose, type View } from "./pet.ts";
import { CLOSE, SCENE, drawCloseButton } from "./scene.ts";

const rgb = (hex: number): [number, number, number] => { const c = new Color(hex); return [c.r, c.g, c.b]; };

async function main() {
  const W = window.innerWidth, H = window.innerHeight;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.floor(W * dpr);
  canvas.height = Math.floor(H * dpr);
  const r = await Renderer.create({ canvas, width: canvas.width, height: canvas.height, msaa: 4, toneMapping: "aces", exposure: SCENE.exposure });

  // ---- light: the environment three's PMREMGenerator made from RoomEnvironment (baked by
  // examples/helmet-three/tools/bake-env.js), plus the key light
  // (file buffers are dropped as soon as they are on the GPU: the page's long-lived closures share
  // this scope, and anything still referenced here would stay in memory for the pet's lifetime)
  let env = desktop.readBinary("studio.pmrem");
  if (!env) throw new Error("studio.pmrem missing from the resources");
  r.loadEnvironment(env, 1);
  env = null;
  r.lights = [{ color: rgb(SCENE.light.color), intensity: SCENE.light.intensity, position: [...SCENE.light.position], target: [0, 0, 0] }];

  // ---- the helmet, centred, its largest side 2 units (three's Box3.setFromObject, step by step)
  const t0 = performance.now();
  let buf = desktop.readBinary("DamagedHelmet.glb");
  if (!buf) throw new Error("DamagedHelmet.glb missing from the resources");
  const gltf = parseGlb(buf);
  buf = null;
  // Variants (`--scene …`), none pixel-identical to the reference:
  //   tex1024: textures decoded at 1024² (a quarter of the texture memory)
  //   astc4x4 / astc8x8: the reference's own mip chains, ASTC-compressed (assets/astc-*, made by
  //   tools/astc-pack.py): 4× / 16× less texture memory, no JPEG decoding at start
  //   astc (= astc4x4-1024, shipped): the same from the 1024² level down (16× less), which a
  //   360-pt window hardly ever samples above: 75 MB at rest instead of 178, first frame in 60 ms
  const variant = (desktop.info().scene ?? "").replace(/^astc$/, "astc4x4-1024");
  const maxSize = variant === "tex1024" ? 1024 : undefined;
  const astc = /^astc(\d+x\d+(?:-\d+)?)$/.exec(variant)?.[1] ?? null;
  let packs = astc && r.supports("astc") ? gltf.images.map((_, i) => desktop.readBinary(`astc-${astc}/${i}.ltx`)) : null;
  if (astc && !packs?.every(Boolean)) console.log(`[helmet] ASTC ${astc} unavailable here: using the JPEGs`);
  let compressed = packs?.every(Boolean) ? packs as ArrayBuffer[] : null;
  packs = null;
  const bitmaps = compressed ? [] : await Promise.all(gltf.images.map((im) => decodeImage(im.bytes, im.mime)));
  const loadMs = performance.now() - t0;
  const textures = new Map<string, Texture>();
  // shrink while decoding: a full-size texture, once on the GPU, keeps its memory even destroyed
  if (maxSize) for (let i = 0; i < bitmaps.length; i++) {
    const b = bitmaps[i];
    if (Math.max(b.width, b.height) <= maxSize) continue;
    const k = maxSize / Math.max(b.width, b.height);
    bitmaps[i] = await createImageBitmap(b, { resizeWidth: Math.round(b.width * k), resizeHeight: Math.round(b.height * k), resizeQuality: "high" });
    b.close();
  }
  for (const m of gltf.materials) for (const [ref, srgb] of [[m.baseMap, true], [m.metalRoughMap, false], [m.normalMap, false], [m.aoMap, false], [m.emissiveMap, true]] as const) {
    if (!ref || textures.has(`${ref.image}:${srgb}`)) continue;
    const o = { srgb, anisotropy: 8, wrapS: ref.wrapS, wrapT: ref.wrapT };
    textures.set(`${ref.image}:${srgb}`, compressed ? r.compressedTexture(compressed[ref.image], o) : r.texture(bitmaps[ref.image], o));
  }
  const tex = (ref: { image: number } | null, srgb: boolean) => (ref ? textures.get(`${ref.image}:${srgb}`)! : null);
  const materials: Material[] = gltf.materials.map((m) => r.material({
    color: [m.baseColor[0], m.baseColor[1], m.baseColor[2]], opacity: m.baseColor[3], metalness: m.metallic, roughness: m.roughness,
    emissive: m.emissive, emissiveIntensity: m.emissiveStrength, aoIntensity: m.occlusionStrength, normalScale: [m.normalScale, m.normalScale],
    alphaMode: m.alphaMode, alphaCutoff: m.alphaCutoff, doubleSided: m.doubleSided,
    baseMap: tex(m.baseMap, true), metalRoughMap: tex(m.metalRoughMap, false), normalMap: tex(m.normalMap, false), aoMap: tex(m.aoMap, false), emissiveMap: tex(m.emissiveMap, true),
  }));

  const root = new Object3D();
  const float = new Object3D();
  const turn = new Object3D();
  const model = new Object3D();
  root.add(float); float.add(turn);
  float.position.y = SCENE.floatY;
  // glTF nodes → Object3D (as the three version's loader builds them: node → primitive)
  const parts: { obj: Object3D; prim: (typeof gltf.meshes)[number][number] }[] = [];
  const node = (i: number): Object3D => {
    const n = gltf.nodes[i];
    const o = new Object3D();
    if (n.matrix) new Matrix4().fromArray(n.matrix).decompose(o.position, o.quaternion, o.scale);
    else { o.position.fromArray(n.translation); o.quaternion.fromArray(n.rotation); o.scale.fromArray(n.scale); }
    if (n.mesh !== null) for (const prim of gltf.meshes[n.mesh]) {
      const p = new Object3D();
      // the bounds Box3.setFromObject uses: geometry.computeBoundingBox() over the float32 positions
      const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (let k = 0; k < prim.positions.length; k += 3) for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], prim.positions[k + a]); hi[a] = Math.max(hi[a], prim.positions[k + a]); }
      (p as unknown as { geometry: unknown }).geometry = { boundingBox: new Box3(new Vector3(...lo), new Vector3(...hi)), getAttribute: () => undefined };
      o.add(p);
      parts.push({ obj: p, prim });
    }
    for (const c of n.children) o.add(node(c));
    return o;
  };
  for (const i of gltf.roots) model.add(node(i));
  const box = new Box3().setFromObject(model);
  const size = box.getSize(new Vector3());
  const unit = 2 / Math.max(size.x, size.y, size.z);
  model.position.sub(box.getCenter(new Vector3())).multiplyScalar(unit);
  model.scale.multiplyScalar(unit);
  turn.add(model);
  const helmet = parts.map(({ obj, prim }) => ({ obj, prim, mesh: r.add(r.geometry({ positions: prim.positions, normals: prim.normals!, uvs: prim.uvs, indices: prim.indices }), materials[prim.material]) }));
  const visor = materials[0];
  compressed = null;
  gltf.images.length = 0; // views into the GLB's buffer: decoded and uploaded by now

  // ---- the stand (three's geometry generators: the same vertices as the reference)
  const S = SCENE;
  const stand = new Object3D();
  stand.position.y = S.standY;
  root.add(stand);
  const solid = (g: BufferGeometry, mat: Material, place: (o: Object3D) => void) => {
    const o = new Object3D(); place(o); stand.add(o);
    const pos = g.getAttribute("position").array as Float32Array, nrm = g.getAttribute("normal").array as Float32Array;
    const idx = g.getIndex()!.array as Uint16Array | Uint32Array;
    return { obj: o, positions: pos, indices: idx, mesh: r.add(r.geometry({ positions: pos, normals: nrm, indices: idx }), mat) };
  };
  const puck = solid(new CylinderGeometry(S.puck.radiusTop, S.puck.radiusBottom, S.puck.height, S.puck.segments), r.material({ color: rgb(S.puck.color), metalness: S.puck.metalness, roughness: S.puck.roughness }), () => {});
  const top = solid(new CylinderGeometry(S.top.radius, S.top.radius, S.top.height, S.top.segments), r.material({ color: rgb(S.top.color), metalness: S.top.metalness, roughness: S.top.roughness }), (o) => { o.position.y = S.top.y; });
  const rimMat = r.material({ color: [0, 0, 0], emissive: rgb(S.rim.emissive), emissiveIntensity: S.rim.emissiveIntensity });
  const rim = solid(new TorusGeometry(S.rim.radius, S.rim.tube, S.rim.radialSegments, S.rim.tubularSegments), rimMat, (o) => { o.rotation.x = Math.PI / 2; o.position.y = S.rim.y; });

  // ---- camera
  const camera = new PerspectiveCamera(S.camera.fov, W / H, S.camera.near, S.camera.far);
  camera.coordinateSystem = WebGPUCoordinateSystem;
  const target = new Vector3(...S.camera.target);
  const dist = S.camera.span / Math.tan(MathUtils.degToRad(camera.fov / 2));
  camera.position.copy(target).add(new Vector3(...S.camera.direction).normalize().multiplyScalar(dist));
  camera.lookAt(target);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  r.setCamera(camera.projectionMatrix.elements, camera.matrixWorldInverse.elements, camera.matrixWorld.elements);
  const viewProj = new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).elements;

  // ---- the close button
  const closeImage = await createImageBitmap(drawCloseButton() as unknown as ImageBitmapSource);
  const closeSprite = r.addSprite(r.texture(closeImage, { srgb: true }), [(CLOSE.x(W) - CLOSE.r) * dpr, (CLOSE.y - CLOSE.r) * dpr, CLOSE.r * 2 * dpr, CLOSE.r * 2 * dpr], 0);

  // ---- picking
  const helmetMask = new HitMask((): HitMesh[] => helmet.map((h) => ({ positions: h.prim.positions, indices: h.prim.indices, matrix: h.obj.matrixWorld.elements })), () => viewProj, W, H, 3);
  const standMask = new HitMask((): HitMesh[] => [{ positions: puck.positions, indices: puck.indices, matrix: puck.obj.matrixWorld.elements }], () => viewProj, W, H, 3);

  let first = true;
  const view: View = {
    W, H,
    render(p: Pose) {
      float.position.y = p.floatY;
      turn.rotation.set(p.pitch, p.yaw, p.roll, "YXZ");
      root.updateMatrixWorld();
      for (const h of helmet) h.mesh.setMatrix(h.obj.matrixWorld.elements);
      if (first) { for (const s of [puck, top, rim]) s.mesh.setMatrix(s.obj.matrixWorld.elements); first = false; }
      if (visor.emissiveIntensity !== p.visorEmissive) { visor.emissiveIntensity = p.visorEmissive; visor.version++; }
      if (rimMat.emissiveIntensity !== p.rimEmissive) { rimMat.emissiveIntensity = p.rimEmissive; rimMat.version++; }
      closeSprite.opacity = p.closeOpacity;
      r.render();
      helmetMask.dirty = true;
    },
    pick(x, y) {
      if (helmetMask.hit(x, y)) return "helmet";
      if (standMask.hit(x, y)) return "stand";
      return null;
    },
    project(x, y, z) {
      const v = new Vector3(x, y, z).applyMatrix4(new Matrix4().fromArray(viewProj));
      return { x: (v.x + 1) / 2 * W, y: (1 - v.y) / 2 * H };
    },
    afterFirstFrame() { for (const b of bitmaps) b.close(); closeImage.close(); },
    hooks: {
      /** Every map's full mip chain as the GPU holds it (RGBA8, the bytes as stored: sRGB-encoded
       *  for colour maps), for tools/astc-pack.py. */
      async exportTextures(): Promise<{ image: number; srgb: boolean; levels: { width: number; height: number; bytes: Uint8Array }[] }[]> {
        const out = [];
        for (const [key, t] of textures) {
          const [image, srgb] = key.split(":");
          const levels = [];
          for (let l = 0; l < t.texture.mipLevelCount; l++) {
            const w = Math.max(1, t.texture.width >> l), h = Math.max(1, t.texture.height >> l);
            const bpr = Math.ceil((w * 4) / 256) * 256;
            const buf = r.device.createBuffer({ size: bpr * h, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
            const enc = r.device.createCommandEncoder();
            enc.copyTextureToBuffer({ texture: t.texture, mipLevel: l }, { buffer: buf, bytesPerRow: bpr, rowsPerImage: h }, [w, h, 1]);
            r.device.queue.submit([enc.finish()]);
            await buf.mapAsync(GPUMapMode.READ);
            const src = new Uint8Array(buf.getMappedRange().slice(0));
            buf.unmap(); buf.destroy();
            const bytes = new Uint8Array(w * h * 4);
            for (let y = 0; y < h; y++) bytes.set(src.subarray(y * bpr, y * bpr + w * 4), y * w * 4);
            levels.push({ width: w, height: h, bytes });
          }
          out.push({ image: Number(image), srgb: srgb === "true", levels });
        }
        return out;
      },
    },
  };
  runPet(view, { tag: "helmet", loadMs });
}

(globalThis as any).__helmet_boot = main().catch((e) => {
  console.error("helmet boot failed:", e?.stack ?? e);
  sys.exit(1);
});
