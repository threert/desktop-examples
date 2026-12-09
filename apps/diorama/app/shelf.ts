// The shelf: every photo as a flat card from the thumbnail atlas, one instanced draw. It stands in
// for a diorama until its slot is ready (and for every card too far away to have one), dimmed
// with its distance from the middle of the view.
import * as THREE from "three/webgpu";
import * as TSL from "three/tsl";
// TSL's typings fight shader-style code: the nodes are typed loosely here
const { Fn, uniform, texture, uv, vec2, vec4, float, mix, smoothstep, clamp, max, min, abs, length, attribute, fwidth, positionWorld } = TSL as any;
import type { Thumbs } from "./source.ts";

type Node = any;

export class Shelf {
  readonly mesh: THREE.InstancedMesh;
  readonly U = {
    camX: uniform(0),
    halfW: uniform(1),
    dimFar: uniform(0.3),
    corner: uniform(0.022),
    fade: uniform(0),
  };
  private meta: THREE.InstancedBufferAttribute;
  private blank: THREE.Texture;
  private atlasNode: Node;

  /** `capacity`: the most cards it can hold (one material and buffer for the app's life) */
  constructor(readonly capacity: number) {
    const geo = new THREE.PlaneGeometry(1, 1, 1, 1);
    const rect = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
    this.meta = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 2), 2);
    geo.setAttribute("aRect", rect);
    geo.setAttribute("aMeta", this.meta);
    const blank = new THREE.DataTexture(new Uint8Array([18, 22, 34, 255]), 1, 1);
    blank.colorSpace = THREE.SRGBColorSpace;
    // linear like the atlas that replaces it (the sampler is set up from the first texture)
    blank.magFilter = THREE.LinearFilter;
    blank.minFilter = THREE.LinearFilter;
    blank.generateMipmaps = false;
    blank.needsUpdate = true;
    this.blank = blank;
    this.atlasNode = texture(blank);
    const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, depthTest: false });
    const U = this.U;
    m.colorNode = Fn(() => {
      const r: Node = attribute("aRect", "vec4");
      const meta: Node = attribute("aMeta", "vec2");
      const q = uv();
      const auv = vec2(mix(r.x, r.z, q.x), mix(r.y, r.w, float(1).sub(q.y)));
      const c = this.atlasNode.sample(auv).rgb;
      // the rounded window
      const p = q.sub(0.5).mul(vec2(meta.x, 1));
      const half = vec2(meta.x.mul(0.5), 0.5);
      const dd = abs(p).sub(half).add(U.corner);
      const sd = length(max(dd, vec2(0))).add(min(max(dd.x, dd.y), 0)).sub(U.corner);
      const win = clamp(float(0.5).sub(sd.div(max(fwidth(sd), 1e-5))), 0, 1);
      const d = abs(positionWorld.x.sub(U.camX)).div(U.halfW);
      const dim = mix(float(1), U.dimFar, smoothstep(0.1, 0.95, d));
      return vec4(c.mul(dim), win.mul(meta.y).mul(U.fade));
    })();
    this.mesh = new THREE.InstancedMesh(geo, m, capacity);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -1;
    this.mesh.count = 1;
    this.rect = rect;
  }

  /** Lay out `count` cards (the first `capacity`) at `xs`. */
  setup(count: number, aspects: (k: number) => number, xs: Float64Array) {
    const n = Math.min(count, this.capacity);
    const mat = new THREE.Matrix4();
    for (let k = 0; k < n; k++) {
      mat.makeScale(aspects(k), 1, 1).setPosition(xs[k], 0, 0);
      this.mesh.setMatrixAt(k, mat);
      this.meta.setXY(k, aspects(k), 1);
      this.rect.setXYZW(k, 0, 0, 0, 0);
    }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.meta.needsUpdate = true;
    this.rect.needsUpdate = true;
    this.U.fade.value = 0;
  }
  private rect: THREE.InstancedBufferAttribute;

  /** the atlas texture (already on the GPU) and where each card sits in it */
  setThumbs(tex: THREE.Texture, t: Thumbs, count: number) {
    count = Math.min(count, this.capacity);
    const old = this.atlasNode.value as THREE.Texture;
    this.atlasNode.value = tex;
    if (old !== this.blank) old.dispose();
    for (let k = 0; k < count; k++) { const [a, b, c, d] = t.rect(k); this.rect.setXYZW(k, a, b, c, d); }
    this.rect.needsUpdate = true;
  }

  /** hide card k's flat stand-in (its diorama covers it) */
  show(k: number, on: boolean) {
    if (k >= this.capacity) return;
    const v = on ? 1 : 0;
    if (this.meta.getY(k) === v) return;
    this.meta.setY(k, v);
    this.meta.needsUpdate = true;
  }
}
