// Lab: measures what this runtime costs (draw calls, TSL textures, post-processing, reflector).
// Run: atrium --headless 1440x900@2 --scene lab:<case> --test <noop exit script>
import * as THREE from "three/webgpu";
import { texture, uv, vec3, float, positionWorld, mix, uniform, reflector, pass, mrt, output, emissive, normalView, screenUV } from "three/tsl";
import { bloom } from "three/examples/jsm/tsl/display/BloomNode.js";
import { canvas, desktop, sys } from "../../../packages/shell/index.ts";

export async function lab(kind: string) {
  const W = innerWidth, H = innerHeight;
  const renderer = new THREE.WebGPURenderer({ canvas, antialias: false });
  await renderer.init();
  if (kind.includes("dump")) {
    const dev = (renderer as any).backend.device;
    const orig = dev.createShaderModule.bind(dev);
    let k = 0;
    dev.createShaderModule = (d: any) => { (sys as any).writeFile?.(`out/atrium-test/sh${k++}.wgsl`, new TextEncoder().encode(d.code)); return orig(d); };
  }
  renderer.setPixelRatio(devicePixelRatio);
  renderer.setSize(W, H, false);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x202020);
  const camera = new THREE.PerspectiveCamera(55, W / H, 0.05, 200);
  camera.position.set(0, 1.6, 8);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x404040, 2));
  const N = parseInt(kind.split(":")[1] ?? "300");
  const mode = kind.split(":")[0];
  const texs: THREE.Texture[] = [];
  for (let i = 0; i < Math.min(N, 64); i++) {
    const d = new Uint8Array(64 * 64 * 4);
    for (let k = 0; k < 64 * 64; k++) { d[k * 4] = (i * 37) & 255; d[k * 4 + 1] = (k * 3) & 255; d[k * 4 + 2] = (i * 91 + k) & 255; d[k * 4 + 3] = 255; }
    const t = new THREE.DataTexture(d, 64, 64); if (kind.includes("lin")) { t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; } t.needsUpdate = true; t.colorSpace = THREE.SRGBColorSpace; texs.push(t);
  }
  const geo = new THREE.PlaneGeometry(1, 0.75);
  let shared: THREE.Material | null = null;
  if (mode === "shared") {
    const m = new THREE.MeshBasicNodeMaterial();
    const rect = uniform(new THREE.Vector4(0, 0, 1, 1)).onObjectUpdate(({ object }: any) => object.userData.rect);
    const uvx = uv().mul(rect.zw).add(rect.xy);
    const tn = texture(texs[0], uvx).onObjectUpdate(({ object }: any) => object.userData.tex);
    m.colorNode = tn.rgb.mul(vec3(1, 0.95, 0.9));
    shared = m;
  }
  for (let i = 0; i < N; i++) {
    let mat: THREE.Material;
    if (shared) {
      mat = shared;
    } else if (mode === "tsl") {
      const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.6 });
      m.colorNode = texture(texs[i % texs.length], uv()).rgb.mul(vec3(1, 0.9, 0.8));
      mat = m;
    } else if (mode === "basic") {
      mat = new THREE.MeshBasicMaterial({ map: texs[i % texs.length] });
    } else {
      mat = new THREE.MeshStandardMaterial({ map: texs[i % texs.length], roughness: 0.6 });
    }
    const m = new THREE.Mesh(geo, mat);
    m.userData.tex = texs[i % texs.length];
    m.userData.rect = new THREE.Vector4((i % 4) * 0.25, 0, 0.25 + (i % 3) * 0.25, 1);
    m.position.set((i % 20) - 10, 0.5 + Math.floor(i / 20) * 0.9, -Math.floor(i / 60) * 2);
    scene.add(m);
  }
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), new THREE.MeshStandardNodeMaterial({ color: 0x777777, roughness: 0.2 }));
  floor.rotation.x = -Math.PI / 2;
  scene.add(floor);
  let post: any = null;
  if (kind.includes("refl")) {
    const r = reflector({ resolutionScale: 0.5 });
    r.target.rotateX(-Math.PI / 2);
    scene.add(r.target);
    (floor.material as any).colorNode = mix(vec3(0.3), r.rgb, 0.4);
  }
  if (kind.includes("post")) {
    const P = (THREE as any).RenderPipeline ?? (THREE as any).PostProcessing;
    post = new P(renderer);
    const sp = pass(scene, camera);
    const col = sp.getTextureNode("output");
    post.outputNode = col.add(bloom(col, 0.3, 0.4, 0.8));
  }
  const stop = () => (renderer as any)._animation?.stop();
  let n = 0; const times: number[] = []; let t0 = performance.now(); let last = t0;
  const frame = () => {
    camera.position.x = Math.sin(n / 30) * 2;
    const a = performance.now();
    if (post) post.render(); else renderer.render(scene, camera);
    stop();
    const b = performance.now();
    if (n > 20) times.push(b - a);
    if (n < 3) console.log(`[lab] frame ${n}: ${(b - a).toFixed(1)} ms`);
    n++;
    if (n === 140) {
      times.sort((x, y) => x - y);
      const tot = performance.now() - t0;
      console.log(`[lab] ${kind}: render() js p50 ${times[times.length >> 1].toFixed(2)} ms p90 ${times[Math.floor(times.length * 0.9)].toFixed(2)} ms; frame ${(tot / (n - 20)).toFixed(2)} ms avg (incl gpu wait)`);
      sys.shot(`out/atrium-test/lab-${kind.replace(":", "-")}.png`);
      setTimeout(() => sys.exit(0), 200);
      return;
    }
    if (n === 20) t0 = performance.now();
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}
