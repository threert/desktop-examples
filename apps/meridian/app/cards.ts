// Photo cards in 3D: instanced rounded quads showing thumbnails from the GPU cache, sorted back to
// front each frame (there are at most a few hundred), plus one Live Photo player that plays its
// frames on top of a card.
import * as THREE from "three/webgpu";
import {
  Fn, attribute, abs, float, fwidth, length, max, min, mix, positionGeometry, smoothstep, sin, texture, uniform, uv,
  varying, vec2, vec3, vec4,
} from "three/tsl";
import { enc } from "./ui.ts";
import type { Thumbs } from "./thumbs.ts";

export interface Card {
  item: number;
  /** centre, half-width vector, half-height vector (world) */
  c: [number, number, number];
  r: [number, number, number];
  u: [number, number, number];
  alpha: number;
  est: boolean;
  hi: number;
  /** depth for sorting (filled by Cards) */
  z?: number;
}

const MAX = 320;

function cardSurface(uvn: any, aspect: any) {
  // rounded corners, a hairline edge
  const p = uvn.mul(2).sub(1).mul(vec2(aspect, 1));
  const r = float(0.06);
  const q = abs(p).sub(vec2(aspect, 1).sub(r));
  const d = length(max(q, 0)).add(min(max(q.x, q.y), 0)).sub(r);
  const aa = fwidth(d);
  const inside = smoothstep(aa, aa.negate(), d);
  const edge = smoothstep(aa.mul(2.5), 0, abs(d.add(aa.mul(1.5))));
  return { inside, edge, d, aa };
}

export class Cards {
  group = new THREE.Group();
  private geo: THREE.InstancedBufferGeometry;
  private aC: THREE.InstancedBufferAttribute;
  private aR: THREE.InstancedBufferAttribute;
  private aU: THREE.InstancedBufferAttribute;
  private aUV: THREE.InstancedBufferAttribute;
  private aF: THREE.InstancedBufferAttribute;
  private mesh: THREE.Mesh;
  // live player
  private liveTex: THREE.Texture;
  private liveNode: ReturnType<typeof texture>;
  private liveMesh: THREE.Mesh;
  private liveC = uniform(new THREE.Vector3());
  private liveR = uniform(new THREE.Vector3());
  private liveU = uniform(new THREE.Vector3());
  private liveA = uniform(0);
  liveItem = -1;
  private liveAspect = uniform(1);

  constructor(private thumbs: Thumbs) {
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    const mk = (n: number) => new THREE.InstancedBufferAttribute(new Float32Array(MAX * n), n).setUsage(THREE.DynamicDrawUsage);
    this.aC = mk(3); this.aR = mk(3); this.aU = mk(3); this.aUV = mk(4); this.aF = mk(4);
    g.setAttribute("aC", this.aC); g.setAttribute("aR", this.aR); g.setAttribute("aU", this.aU); g.setAttribute("aUV", this.aUV); g.setAttribute("aF", this.aF);
    g.instanceCount = 0;
    this.geo = g;

    const C = attribute("aC", "vec3"), R = attribute("aR", "vec3"), U = attribute("aU", "vec3"), UV = attribute("aUV", "vec4"), F = attribute("aF", "vec4");
    const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, depthTest: true, side: THREE.DoubleSide });
    m.positionNode = C.add(R.mul(positionGeometry.x)).add(U.mul(positionGeometry.y));
    const vUV = varying(UV), vF = varying(F), vAsp = varying(length(R).div(length(U)));
    const thumb = texture(thumbs.texture);
    m.colorNode = enc(Fn(() => {
      const t = uv();
      const s = cardSurface(t, vAsp);
      const tuv = mix(vUV.xy, vUV.zw, t);
      const img = thumb.sample(tuv).rgb;
      const ready = vF.y;
      // waiting: a dim card with a soft light in the middle
      const wait = mix(vec3(0.07, 0.085, 0.11), vec3(0.16, 0.15, 0.14), smoothstep(1.2, 0.0, length(t.sub(0.5)).mul(2)));
      const col = mix(wait, img, ready);
      // estimated places: a dashed gold edge; others a fine ivory edge
      const dash = smoothstep(0.35, 0.65, sin(t.x.add(t.y).mul(40)).mul(0.5).add(0.5));
      const edgeCol = mix(vec3(1.0, 0.97, 0.92).mul(0.5), vec3(1.0, 0.77, 0.43), vF.z);
      const edgeK = s.edge.mul(mix(float(0.55), dash, vF.z)).add(s.edge.mul(vF.w));
      const out = mix(col, edgeCol, min(edgeK, 1));
      return vec4(out.mul(float(1).add(vF.w.mul(0.12))), s.inside.mul(vF.x));
    })());
    this.mesh = new THREE.Mesh(g, m);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 20;
    this.group.add(this.mesh);

    // the Live Photo player: one quad on top of its card
    this.liveTex = new THREE.DataTexture(new Uint8Array([20, 24, 32, 255]), 1, 1);
    this.liveTex.colorSpace = THREE.SRGBColorSpace;
    this.liveTex.minFilter = THREE.LinearFilter;
    this.liveTex.magFilter = THREE.LinearFilter;
    this.liveTex.generateMipmaps = false;
    this.liveTex.needsUpdate = true;
    // frames keep the photo's aspect: crop them square like the thumbnails
    const asp = this.liveAspect;
    const luv = uv().sub(0.5).mul(vec2(min(float(1).div(asp), 1), min(asp, 1))).add(0.5);
    this.liveNode = texture(this.liveTex, luv);
    const lm = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, depthTest: true, side: THREE.DoubleSide });
    lm.positionNode = this.liveC.add(this.liveR.mul(positionGeometry.x.mul(0.999))).add(this.liveU.mul(positionGeometry.y.mul(0.999)));
    const ln = this.liveNode as any;
    const la = this.liveA;
    lm.colorNode = enc(Fn(() => {
      const t = uv();
      const s = cardSurface(t, length(this.liveR).div(length(this.liveU)));
      return vec4(ln.rgb, s.inside.mul(la));
    })());
    this.liveMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), lm);
    this.liveMesh.frustumCulled = false;
    this.liveMesh.renderOrder = 21;
    this.liveMesh.visible = false;
    this.group.add(this.liveMesh);
  }

  private order: Card[] = [];
  /** upload this frame's cards (sorted far to near from the camera) */
  set(cards: Card[], cam: THREE.Camera) {
    const cp = cam.position;
    const list = this.order;
    list.length = 0;
    for (const c of cards) {
      if (c.alpha <= 0.002) continue;
      c.z = (c.c[0] - cp.x) ** 2 + (c.c[1] - cp.y) ** 2 + (c.c[2] - cp.z) ** 2;
      list.push(c);
      if (list.length >= MAX) break;
    }
    list.sort((a, b) => b.z! - a.z!);
    const C = this.aC.array as Float32Array, R = this.aR.array as Float32Array, U = this.aU.array as Float32Array, UV = this.aUV.array as Float32Array, F = this.aF.array as Float32Array;
    list.forEach((c, i) => {
      C.set(c.c, i * 3); R.set(c.r, i * 3); U.set(c.u, i * 3);
      const uv = this.thumbs.uv(c.item, c.alpha + c.hi);
      if (uv) UV.set(uv, i * 4);
      F[i * 4] = c.alpha; F[i * 4 + 1] = uv ? 1 : 0; F[i * 4 + 2] = c.est ? 1 : 0; F[i * 4 + 3] = c.hi;
      if (c.item === this.liveItem) {
        this.liveC.value.set(c.c[0], c.c[1], c.c[2]);
        this.liveR.value.set(c.r[0], c.r[1], c.r[2]);
        this.liveU.value.set(c.u[0], c.u[1], c.u[2]);
        this.liveA.value = c.alpha;
      }
    });
    for (const a of [this.aC, this.aR, this.aU, this.aUV, this.aF]) {
      a.clearUpdateRanges();
      a.addUpdateRange(0, list.length * a.itemSize);
      a.needsUpdate = true;
    }
    this.geo.instanceCount = list.length;
    this.liveMesh.visible = this.liveItem >= 0 && list.some((c) => c.item === this.liveItem);
  }

  /** show a Live Photo frame on card `item` (null stops) */
  setLive(item: number, frame: { width: number; height: number } | null) {
    if (!frame) { this.liveItem = -1; this.liveMesh.visible = false; return; }
    this.liveItem = item;
    if (this.liveTex.image !== frame) {
      // same size: update in place; a new size needs a new texture
      const img = this.liveTex.image as { width: number; height: number } | null;
      if (img && (img.width !== frame.width || img.height !== frame.height)) {
        const t = new THREE.Texture();
        t.colorSpace = THREE.SRGBColorSpace; t.minFilter = THREE.LinearFilter; t.generateMipmaps = false;
        this.liveTex.dispose();
        this.liveTex = t;
        this.liveNode.value = t;
      }
      this.liveTex.image = frame as any;
      this.liveAspect.value = frame.width / frame.height;
      this.liveTex.needsUpdate = true;
    }
  }

  get count() { return this.geo.instanceCount; }

  /** make the next frame draw everything once (invisible), so no shader compiles mid-animation */
  warm(on: boolean) {
    if (on) {
      (this.aF.array as Float32Array).fill(0, 0, 4);
      this.aF.needsUpdate = true;
      this.geo.instanceCount = 1;
      this.liveA.value = 0;
    } else this.geo.instanceCount = 0;
    this.liveMesh.visible = on;
  }
}
