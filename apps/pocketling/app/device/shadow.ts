// Ported from Pocketling by Kevin Ngo (https://x.com/kevin_t_ngo), https://github.com/kevintngo/pocketling, MIT.
//
// The toy's one soft shadow. Upstream throws it onto a peach paper sweep a few centimetres behind
// the toy: a depth map from the key light, then a PCSS bake (blocker search, then a penumbra as wide
// as the light and the gap allow) into a small texture the paper samples. On the desktop there is no
// paper: the same bake lands on an invisible wall at the paper's distance that keeps only the
// darkening, so the shadow falls on whatever wallpaper is behind the window, like a window's own.
import {
  DepthTexture, FloatType, LinearFilter, Matrix4, Mesh, MeshBasicNodeMaterial, NearestFilter, NodeMaterial, PerspectiveCamera,
  PlaneGeometry, QuadMesh, RenderTarget, Scene, Vector4, type Material, type WebGPURenderer,
} from 'three/webgpu';
import { float, positionWorld, screenCoordinate, screenUV, texture, uniform, vec2, vec4 } from 'three/tsl';
import { wgsl } from './tsl';
import { KEY } from './studio';
import { lib } from './wgsl';

export const WALL_Z = -4.8;
const SHADOW_RES = 256;
const DEPTH_RES = 512;

const bake = wgsl(/* wgsl */ `
fn pkf_shadowBake(uv: vec2f, frag: vec2f, tDepth: texture_depth_2d, lightVP: mat4x4f, rect: vec4f, near: f32, far: f32, tanHalf: f32, lightSize: f32, wallZ: f32) -> f32 {
  let world = vec3f(rect.x + uv.x * rect.z, rect.y + (1.0 - uv.y) * rect.w, wallZ);
  let lp = lightVP * vec4f(world, 1.0);
  let luv = lp.xy / lp.w * 0.5 + 0.5;
  let zR = lp.w;
  let rot = 6.2831853 * fract(52.9829189 * fract(dot(frag, vec2f(0.06711056, 0.00583715))));
  let zMin = near + 20.0;
  let search = 0.5 * lightSize * (zR - zMin) / zR / (2.0 * zMin * tanHalf);
  var sum = 0.0; var n = 0.0;
  for (var i = 0; i < 20; i++) {
    let z = pk_blockerZ(tDepth, luv + pk_vogel(i, 20, rot) * search, near, far);
    if (z < zR - 0.3) { sum += z; n += 1.0; }
  }
  if (n < 0.5) { return 1.0; }
  let zB = sum / n;
  let radius = 0.5 * lightSize * (zR - zB) / zB / (2.0 * zR * tanHalf);
  var lit = 0.0;
  for (var i = 0; i < 36; i++) {
    let z = pk_blockerZ(tDepth, luv + pk_vogel(i, 36, rot + 1.7) * radius, near, far);
    lit += select(1.0, 0.0, z < zR - 0.3);
  }
  return lit / 36.0;
}`, [wgsl(/* wgsl */ `
fn pk_blockerZ(t: texture_depth_2d, uv: vec2f, near: f32, far: f32) -> f32 {
  let size = vec2f(textureDimensions(t));
  let ip = clamp(vec2i(vec2f(uv.x, 1.0 - uv.y) * size), vec2i(0), vec2i(size) - 1);
  let d = textureLoad(t, ip, 0);
  return -((near * far) / ((far - near) * d - far));
}`), wgsl(/* wgsl */ `
fn pk_vogel(i: i32, n: i32, rot: f32) -> vec2f {
  let r = sqrt((f32(i) + 0.5) / f32(n));
  let a = f32(i) * 2.39996323 + rot;
  return r * vec2f(cos(a), sin(a));
}`)]);

// how much the wall is darkened, from upstream's paper lighting: (lit - shadowed) / lit
const darken = wgsl(/* wgsl */ `
fn pkf_shadowDarken(world: vec3f, sh: f32, keyPos: vec3f, keyDist: f32, strength: f32) -> f32 {
  let n = vec3f(0.0, 0.0, 1.0);
  var L = keyPos - world;
  let dist = length(L);
  L /= dist;
  let ndl = max(dot(n, L), 0.0);
  let fall = pow(keyDist / dist, 2.0);
  let key = vec3f(1.0, 0.96, 0.9) * 0.72 * ndl * fall;
  let amb = vec3f(1.0, 0.97, 0.95) * 0.66 * 0.8;
  let lit = dot(key + amb, vec3f(0.2126, 0.7152, 0.0722));
  let dark = dot(key * sh + amb, vec3f(0.2126, 0.7152, 0.0722));
  return clamp(1.0 - dark / lit, 0.0, 1.0) * strength;
}`, [lib]);

export class Shadow {
  readonly mesh: Mesh;
  private readonly lightCam: PerspectiveCamera;
  private readonly depthRT: RenderTarget;
  private readonly shadowRT: RenderTarget;
  private readonly bakeQuad: QuadMesh;
  private readonly depthMat = new MeshBasicNodeMaterial({ colorWrite: false });
  readonly rect = new Vector4(-9, -12.5, 24, 24);
  readonly strength = uniform(0.85);

  constructor() {
    this.lightCam = new PerspectiveCamera(15, 1, 30, 90);
    this.lightCam.position.copy(KEY.shadowDir).multiplyScalar(KEY.dist);
    this.lightCam.lookAt(0, 0, 0);
    this.lightCam.updateMatrixWorld();
    this.lightCam.updateProjectionMatrix();

    this.depthRT = new RenderTarget(DEPTH_RES, DEPTH_RES, { depthBuffer: true });
    this.depthRT.depthTexture = new DepthTexture(DEPTH_RES, DEPTH_RES, FloatType);
    this.depthRT.depthTexture.minFilter = NearestFilter;
    this.depthRT.depthTexture.magFilter = NearestFilter;
    this.shadowRT = new RenderTarget(SHADOW_RES, SHADOW_RES, { depthBuffer: false, minFilter: LinearFilter, magFilter: LinearFilter });

    const lightVP = new Matrix4().multiplyMatrices(this.lightCam.projectionMatrix, this.lightCam.matrixWorldInverse);
    const bakeMat = new NodeMaterial();
    bakeMat.fragmentNode = vec4(bake({
      uv: screenUV, frag: screenCoordinate, tDepth: texture(this.depthRT.depthTexture), lightVP: uniform(lightVP),
      rect: uniform(this.rect), near: float(this.lightCam.near), far: float(this.lightCam.far),
      tanHalf: float(Math.tan((this.lightCam.fov * Math.PI) / 360)), lightSize: float(KEY.size), wallZ: float(WALL_Z),
    }), 0, 0, 1);
    bakeMat.depthTest = bakeMat.depthWrite = false;
    this.bakeQuad = new QuadMesh(bakeMat);

    // the wall: black, as transparent as the paper was lit
    const r = this.rect;
    const mat = new NodeMaterial();
    mat.transparent = true;
    mat.depthWrite = false;
    const keyPos = KEY.shadowDir.clone().multiplyScalar(KEY.dist);
    const suv = positionWorld.xy.sub(vec2(r.x, r.y)).div(vec2(r.z, r.w));
    const sh = texture(this.shadowRT.texture, vec2(suv.x, float(1).sub(suv.y))).r;
    const a = darken({ world: positionWorld, sh, keyPos: uniform(keyPos), keyDist: float(KEY.dist), strength: this.strength });
    // premultiplied: nothing of its own to add, only what it takes away
    mat.fragmentNode = vec4(0, 0, 0, a);
    mat.premultipliedAlpha = true;
    this.mesh = new Mesh(new PlaneGeometry(r.z, r.w), mat);
    this.mesh.position.set(r.x + r.z / 2, r.y + r.w / 2, WALL_Z);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -1;
  }

  update(renderer: WebGPURenderer, scene: Scene) {
    const prevTarget = renderer.getRenderTarget();
    const prevOverride = scene.overrideMaterial;
    const prevBg = scene.background;
    this.mesh.visible = false;
    scene.overrideMaterial = this.depthMat as Material;
    scene.background = null;
    renderer.setRenderTarget(this.depthRT);
    renderer.clear(true, true, false);
    renderer.render(scene, this.lightCam);
    scene.overrideMaterial = prevOverride;
    scene.background = prevBg;
    this.mesh.visible = true;

    renderer.setRenderTarget(this.shadowRT);
    this.bakeQuad.render(renderer);
    renderer.setRenderTarget(prevTarget);
  }
}

