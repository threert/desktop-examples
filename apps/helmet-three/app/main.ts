// ThreeRT Helmet (three.js): the helmet pet drawn by three.js r187's WebGPURenderer, written the
// way a three.js app would be: MeshStandardMaterial, PMREMGenerator + RoomEnvironment, ACES tone
// mapping, a Sprite overlay. Behaviour is shared with apps/helmet (pet.ts); this is the
// pixel reference for the lite renderer there, and it bakes the environment lite uses.
import * as THREE from "three/webgpu";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { canvas, desktop, sys } from "../../helmet/app/desktop.ts";
import { HitMask } from "../../helmet/app/hitmask.ts";
import { runPet, type Pose, type View } from "../../helmet/app/pet.ts";
import { CLOSE, SCENE, drawCloseButton } from "../../helmet/app/scene.ts";
import { loadGlb } from "./glb.ts";
import { runPath } from "./path.ts";

declare const __THREERT_RENDERER__: "webgpu" | "path" | undefined;

/** three r187's WebGPURenderer.render() (re)starts an internal requestAnimationFrame loop that
 *  never ends: a resting pet would wake every vsync forever. Its per-frame bookkeeping already
 *  ran inside render(); stop it, so frames happen only when the app asks for them. */
function stopLoop(renderer: THREE.WebGPURenderer) {
  (renderer as unknown as { _animation?: { stop(): void } })._animation?.stop();
}

async function main() {
  if (typeof __THREERT_RENDERER__ !== "undefined" && __THREERT_RENDERER__ === "path") {
    return runPath();
  }
  const W = window.innerWidth, H = window.innerHeight;
  const renderer = new THREE.WebGPURenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(window.devicePixelRatio || 1);
  renderer.setSize(W, H, false);
  renderer.setClearColor(0x000000, 0);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = SCENE.exposure;
  await renderer.init();

  // ---- light: a prefiltered studio for the reflections, plus a soft key for the dents
  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envTarget = pmrem.fromScene(new RoomEnvironment(), 0.04);
  scene.environment = envTarget.texture;
  pmrem.dispose();
  stopLoop(renderer);
  const key = new THREE.DirectionalLight(SCENE.light.color, SCENE.light.intensity);
  key.position.set(...SCENE.light.position);
  scene.add(key);

  // ---- the helmet, centred, its largest side 2 units
  const t0 = performance.now();
  const buf = desktop.readBinary("DamagedHelmet.glb");
  if (!buf) throw new Error("DamagedHelmet.glb missing from the resources");
  const glb = await loadGlb(buf);
  const loadMs = performance.now() - t0;
  const model = glb.scene;
  const box = new THREE.Box3().setFromObject(model);
  const size = box.getSize(new THREE.Vector3());
  const unit = 2 / Math.max(size.x, size.y, size.z);
  model.position.sub(box.getCenter(new THREE.Vector3())).multiplyScalar(unit);
  model.scale.multiplyScalar(unit);
  const visor = glb.materials[0];
  const turn = new THREE.Group(); // the user's orientation + the look at the cursor
  turn.add(model);
  const float = new THREE.Group(); // hovering above the stand
  float.add(turn);
  float.position.y = SCENE.floatY;
  scene.add(float);

  // ---- the stand: a dark brushed puck with a glowing rim
  const S = SCENE;
  const stand = new THREE.Group();
  const puck = new THREE.Mesh(new THREE.CylinderGeometry(S.puck.radiusTop, S.puck.radiusBottom, S.puck.height, S.puck.segments), new THREE.MeshStandardMaterial({ color: S.puck.color, metalness: S.puck.metalness, roughness: S.puck.roughness }));
  const top = new THREE.Mesh(new THREE.CylinderGeometry(S.top.radius, S.top.radius, S.top.height, S.top.segments), new THREE.MeshStandardMaterial({ color: S.top.color, metalness: S.top.metalness, roughness: S.top.roughness }));
  top.position.y = S.top.y;
  const rimMat = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: new THREE.Color(S.rim.emissive), emissiveIntensity: S.rim.emissiveIntensity });
  const rim = new THREE.Mesh(new THREE.TorusGeometry(S.rim.radius, S.rim.tube, S.rim.radialSegments, S.rim.tubularSegments), rimMat);
  rim.rotation.x = Math.PI / 2;
  rim.position.y = S.rim.y;
  stand.add(puck, top, rim);
  stand.position.y = S.standY;
  scene.add(stand);

  // ---- camera: everything fits with a margin, seen slightly from above
  const camera = new THREE.PerspectiveCamera(S.camera.fov, W / H, S.camera.near, S.camera.far);
  const target = new THREE.Vector3(...S.camera.target);
  const dist = S.camera.span / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  camera.position.copy(target).add(new THREE.Vector3(...S.camera.direction).normalize().multiplyScalar(dist));
  camera.lookAt(target);

  // ---- the close button, in a pixel-space overlay pass
  const hud = new THREE.Scene();
  const hudCam = new THREE.OrthographicCamera(0, W, 0, -H, -1, 1); // y down: (x, -y)
  const closeTex = new THREE.CanvasTexture(drawCloseButton() as unknown as HTMLCanvasElement);
  closeTex.colorSpace = THREE.SRGBColorSpace;
  const closeMat = new THREE.SpriteMaterial({ map: closeTex, transparent: true, opacity: 0, depthTest: false });
  const close = new THREE.Sprite(closeMat);
  close.position.set(CLOSE.x(W), -CLOSE.y, 0);
  close.scale.set(CLOSE.r * 2, CLOSE.r * 2, 1);
  hud.add(close);

  // ---- picking: pixel coverage of the helmet and of the puck
  const meshesOf = (o: THREE.Object3D) => { const out: THREE.Mesh[] = []; o.traverse((x) => { if ((x as THREE.Mesh).isMesh) out.push(x as THREE.Mesh); }); return out; };
  const hitMeshes = (o: THREE.Object3D) => () => meshesOf(o).map((m) => ({ positions: m.geometry.getAttribute("position").array, indices: m.geometry.getIndex()?.array ?? null, matrix: m.matrixWorld.elements }));
  const viewProj = () => new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).elements;
  const helmetMask = new HitMask(hitMeshes(model), viewProj, W, H, 3);
  const standMask = new HitMask(hitMeshes(puck), viewProj, W, H, 3);

  const view: View = {
    W, H,
    render(p: Pose) {
      float.position.y = p.floatY;
      turn.rotation.set(p.pitch, p.yaw, p.roll, "YXZ");
      visor.emissiveIntensity = p.visorEmissive;
      rimMat.emissiveIntensity = p.rimEmissive;
      closeMat.opacity = p.closeOpacity;
      renderer.autoClear = true;
      renderer.render(scene, camera);
      if (p.closeOpacity > 0.005) { renderer.autoClear = false; renderer.render(hud, hudCam); }
      stopLoop(renderer);
      helmetMask.dirty = standMask.dirty = true;
    },
    pick(x, y) {
      if (helmetMask.hit(x, y)) return "helmet";
      if (standMask.hit(x, y)) return "stand";
      return null;
    },
    project(x, y, z) {
      const v = new THREE.Vector3(x, y, z).project(camera);
      return { x: (v.x + 1) / 2 * W, y: (1 - v.y) / 2 * H };
    },
    afterFirstFrame() { for (const b of glb.bitmaps) b.close(); },
    hooks: {
      /** The PMREM as lite reads it ("LPM1", size, levels, then RGB16F faces per level). */
      async bakeEnvironment(): Promise<ArrayBuffer> {
        const backend = (renderer as any).backend;
        const device: GPUDevice = backend.device;
        const tex: GPUTexture = backend.get(envTarget.texture).texture;
        const size = tex.width, levels = tex.mipLevelCount;
        const chunks: Uint16Array[] = [];
        for (let level = 0; level < levels; level++) {
          const s = size >> level;
          const bpr = Math.ceil((s * 8) / 256) * 256;
          for (let face = 0; face < 6; face++) {
            const out = device.createBuffer({ size: bpr * s, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
            const enc = device.createCommandEncoder();
            enc.copyTextureToBuffer({ texture: tex, mipLevel: level, origin: { x: 0, y: 0, z: face } }, { buffer: out, bytesPerRow: bpr, rowsPerImage: s }, [s, s, 1]);
            device.queue.submit([enc.finish()]);
            await out.mapAsync(GPUMapMode.READ);
            const src = new Uint16Array(out.getMappedRange().slice(0));
            out.unmap(); out.destroy();
            const rgb = new Uint16Array(s * s * 3);
            for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) {
              const i = y * (bpr / 2) + x * 4, j = (y * s + x) * 3;
              rgb[j] = src[i]; rgb[j + 1] = src[i + 1]; rgb[j + 2] = src[i + 2];
            }
            chunks.push(rgb);
          }
        }
        const bytes = 16 + chunks.reduce((n, c) => n + c.byteLength, 0);
        const file = new Uint8Array(bytes);
        new Uint32Array(file.buffer, 0, 4).set([0x314d504c, size, levels, 0]);
        let off = 16;
        for (const c of chunks) { file.set(new Uint8Array(c.buffer), off); off += c.byteLength; }
        return file.buffer;
      },
    },
  };
  runPet(view, { tag: "helmet", loadMs });
}

(globalThis as any).__helmet_boot = main().catch((e) => {
  console.error("helmet boot failed:", e?.stack ?? e);
  sys.exit(1);
});
