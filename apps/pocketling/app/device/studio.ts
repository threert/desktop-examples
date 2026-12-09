// Ported from Pocketling by Kevin Ngo (https://x.com/kevin_t_ngo), https://github.com/kevintngo/pocketling, MIT.
//
// The studio the toy is lit by: a dark room with the peach paper sweep behind and below, and soft
// boxes (a broad warm key from the upper left, a long strip for the rim, fills), prefiltered by
// PMREMGenerator into the environment. Upstream's two ShaderMaterials become node materials.
import {
  BackSide, Color, DoubleSide, Mesh, NodeMaterial, PlaneGeometry, PMREMGenerator, Scene, SphereGeometry, Texture, Vector3,
  type WebGPURenderer,
} from 'three/webgpu';
import { Fn, abs, dot, max, mix, normalize, positionLocal, smoothstep, uniform, uv, vec2, vec3, vec4 } from 'three/tsl';

export const KEY = {
  dir: new Vector3(-0.36, 0.42, 0.83).normalize(),
  dist: 55,
  size: 15,
  shadowDir: new Vector3(-0.27, 0.34, 0.9).normalize(),
};

const PAPER = new Color('#F3CDB8');

function roomMaterial() {
  const m = new NodeMaterial();
  m.side = BackSide;
  m.depthWrite = false;
  const paper = uniform(PAPER);
  m.fragmentNode = Fn(() => {
    const d = normalize(positionLocal);
    const room = mix(vec3(0.030, 0.027, 0.024), vec3(0.012, 0.012, 0.013), smoothstep(0.0, 0.9, d.y));
    const behind = smoothstep(0.05, -0.35, d.z);
    const floorUnder = smoothstep(-0.15, -0.55, d.y).mul(smoothstep(0.85, 0.2, d.z));
    const lit = smoothstep(-0.6, 0.5, d.y).mul(0.25).add(0.42).add(smoothstep(0.2, -0.8, d.x).mul(0.12));
    const sweep = paper.mul(lit);
    return vec4(mix(room, sweep, max(behind, floorUnder.mul(0.8))), 1);
  })();
  return m;
}

function softbox(scene: Scene, dir: Vector3, dist: number, w: number, h: number, color: Color, intensity: number, roll = 0, grad = 0) {
  const mat = new NodeMaterial();
  mat.side = DoubleSide;
  const c = color.clone().multiplyScalar(intensity);
  const edge = vec2((0.06 * Math.min(w, h)) / w, (0.06 * Math.min(w, h)) / h);
  mat.fragmentNode = Fn(() => {
    const q = abs(uv().sub(0.5)).mul(2.0);
    const m = smoothstep(edge.x.oneMinus(), 1.0, q.x).oneMinus().mul(smoothstep(edge.y.oneMinus(), 1.0, q.y).oneMinus());
    const hot = dot(q, q).mul(0.5).oneMinus().mul(0.18).add(1.0);
    const g = mix(1.0, uv().y.mul(uv().y), grad);
    return vec4(vec3(c.r, c.g, c.b).mul(m).mul(hot).mul(g), 1);
  })();
  const m = new Mesh(new PlaneGeometry(w, h), mat);
  m.position.copy(dir).normalize().multiplyScalar(dist);
  m.lookAt(0, 0, 0);
  m.rotateZ(roll);
  scene.add(m);
  return m;
}

export function buildStudio(renderer: WebGPURenderer, size = 512): Texture {
  const scene = new Scene();
  scene.add(new Mesh(new SphereGeometry(90, 48, 24), roomMaterial()));
  const warm = new Color(1.0, 0.93, 0.84), cool = new Color(0.86, 0.93, 1.05), neutral = new Color(0.97, 0.98, 1.0);
  softbox(scene, KEY.dir, 50, 34, 27, warm, 10);
  softbox(scene, new Vector3(0.1, 0.55, 0.83), 52, 64, 4.2, neutral, 9, 0.06);
  softbox(scene, new Vector3(0.9, 0.1, -0.42), 50, 5.5, 62, cool, 11);
  softbox(scene, new Vector3(0.05, 0.93, 0.36), 50, 44, 10, neutral, 2.6);
  softbox(scene, new Vector3(-0.94, 0.02, -0.34), 50, 4.5, 48, warm, 4);
  softbox(scene, new Vector3(-0.05, 0.07, 1.0), 52, 40, 40, neutral, 2.0, 0, 1);
  softbox(scene, new Vector3(-0.19, 0.21, 0.96), 52, 13, 17, warm, 5.5, -0.12);
  softbox(scene, new Vector3(0.18, -0.62, 0.76), 50, 52, 20, cool, 0.55);
  softbox(scene, new Vector3(0.75, -0.05, 0.66), 50, 18, 30, neutral, 0.3);

  const pmrem = new PMREMGenerator(renderer);
  const rt = pmrem.fromScene(scene, 0, 1, 200, { size });
  pmrem.dispose();
  scene.traverse((o) => {
    const m = o as Mesh;
    if (m.isMesh) { m.geometry.dispose(); (m.material as NodeMaterial).dispose(); }
  });
  return rt.texture;
}
