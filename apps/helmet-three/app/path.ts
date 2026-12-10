// Hardware path-traced build of ThreeRT Helmet (`--renderer path`).
// Uses vanilla `three`, official `GLTFLoader`, `RoomEnvironment`, `OrbitControls`, and `@threert/three`
// (`ThreeRTRenderer` + `PMREMGenerator`) with the exact same `DamagedHelmet.glb` and shared `SCENE`
// stand/camera/lighting constants as the WebGPU desk-pet build.
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { PMREMGenerator, ThreeRTRenderer } from "@threert/three";
import { canvas } from "../../helmet/app/desktop.ts";
import { SCENE } from "../../helmet/app/scene.ts";

export async function runPath(): Promise<void> {
  const W = window.innerWidth;
  const H = window.innerHeight;
  const S = SCENE;

  const renderer = new ThreeRTRenderer({
    canvas,
    antialias: true,
    preset: "cinematic",
  });
  renderer.setPixelRatio(window.devicePixelRatio || 1);
  renderer.setSize(W, H, false);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = S.exposure;
  await renderer.init();

  const scene = new THREE.Scene();
  scene.name = "helmet_three_path";
  scene.background = new THREE.Color(0x0b0e14);
  scene.fog = new THREE.FogExp2(0x0b0e14, 0.075);

  // Studio IBL via `@threert/three` PMREMGenerator + vanilla `RoomEnvironment`
  const pmrem = new PMREMGenerator(renderer);
  const envTarget = pmrem.fromScene(new RoomEnvironment(), 0.04);
  scene.environment = envTarget.texture;
  scene.environmentIntensity = 0.9;
  pmrem.dispose();

  // Same key light as the WebGPU scene, plus off-camera studio fill cards for physical specular depth
  const key = new THREE.DirectionalLight(S.light.color, S.light.intensity * 2.0);
  key.position.set(...S.light.position);
  key.target.position.set(0, S.floatY, 0);
  scene.add(key);

  const warmFill = new THREE.RectAreaLight(0xffb87a, 7.5, 2.4, 2.8);
  warmFill.position.set(-3.4, 1.8, 1.8);
  warmFill.lookAt(0, S.floatY, 0);
  warmFill.userData.visible = false;
  scene.add(warmFill);

  const coolRim = new THREE.RectAreaLight(0x66b8ff, 6.5, 2.2, 2.6);
  coolRim.position.set(3.4, 1.7, -1.6);
  coolRim.lookAt(0, S.floatY, 0);
  coolRim.userData.visible = false;
  scene.add(coolRim);

  // ---- the helmet, centred, its largest side 2 units (same normalization as WebGPU)
  const loader = new GLTFLoader();
  const gltf = await loader.loadAsync("DamagedHelmet.glb");
  const model = gltf.scene;
  const box = new THREE.Box3().setFromObject(model);
  const size = box.getSize(new THREE.Vector3());
  const unit = 2 / Math.max(size.x, size.y, size.z);
  model.position.sub(box.getCenter(new THREE.Vector3())).multiplyScalar(unit);
  model.scale.multiplyScalar(unit);

  const floatGroup = new THREE.Group();
  floatGroup.add(model);
  floatGroup.position.y = S.floatY;
  scene.add(floatGroup);

  // ---- the stand: dark brushed puck with a glowing cyan rim (same geometry & proportions)
  const stand = new THREE.Group();
  const puck = new THREE.Mesh(
    new THREE.CylinderGeometry(S.puck.radiusTop, S.puck.radiusBottom, S.puck.height, S.puck.segments),
    new THREE.MeshStandardMaterial({
      color: S.puck.color,
      metalness: S.puck.metalness,
      roughness: S.puck.roughness,
    }),
  );
  const top = new THREE.Mesh(
    new THREE.CylinderGeometry(S.top.radius, S.top.radius, S.top.height, S.top.segments),
    new THREE.MeshStandardMaterial({
      color: S.top.color,
      metalness: S.top.metalness,
      roughness: S.top.roughness,
    }),
  );
  top.position.y = S.top.y;
  const rim = new THREE.Mesh(
    new THREE.TorusGeometry(S.rim.radius, S.rim.tube, S.rim.radialSegments, S.rim.tubularSegments),
    new THREE.MeshStandardMaterial({
      color: 0x000000,
      emissive: new THREE.Color(S.rim.emissive),
      emissiveIntensity: S.rim.emissiveIntensity * 5.0,
      roughness: 0.2,
    }),
  );
  rim.rotation.x = Math.PI / 2;
  rim.position.y = S.rim.y;
  stand.add(puck, top, rim);
  stand.position.y = S.standY;
  scene.add(stand);

  // Dark satin studio surface under the stand to catch ray-traced shadows and cyan rim bounce light
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(60, 60),
    new THREE.MeshStandardMaterial({
      color: 0x10141c,
      roughness: 0.24,
      metalness: 0.25,
    }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = S.standY - S.puck.height * 0.5;
  scene.add(floor);

  // ---- camera: same framing as the WebGPU pet (slightly pulled back to include floor reflection)
  const camera = new THREE.PerspectiveCamera(S.camera.fov, W / H, S.camera.near, S.camera.far);
  const target = new THREE.Vector3(S.camera.target[0], S.camera.target[1] - 0.06, S.camera.target[2]);
  const dist = (S.camera.span * 1.12) / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  camera.position.copy(target).add(new THREE.Vector3(...S.camera.direction).normalize().multiplyScalar(dist));
  camera.lookAt(target);

  const controls = new OrbitControls(camera, renderer.domElement as HTMLElement);
  controls.target.copy(target);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.minDistance = 2.4;
  controls.maxDistance = 14.0;
  controls.maxPolarAngle = Math.PI * 0.49;
  controls.update();

  window.addEventListener("resize", () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight, false);
  });

  renderer.setAnimationLoop(() => {
    controls.update();
    renderer.render(scene, camera);
  });
}
