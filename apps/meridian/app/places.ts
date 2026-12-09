// The places on the globe: every cluster of photos as a pool of warm light with a pillar standing
// on it (taller for more photos), blended between two levels of the hierarchy so clusters split
// and merge continuously as the zoom changes. Additive light: a cluster with one child looks the
// same at both levels, so only real splits are seen to move.
import * as THREE from "three/webgpu";
import {
  Fn, attribute, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, dot, exp, float, length, log2, min, mix,
  normalize, positionGeometry, select, smoothstep, uniform, uv, varying, vec2, vec3, vec4, abs,
} from "three/tsl";
import { enc } from "./ui.ts";
import { R0, LMAX, type Hierarchy, radiusOf } from "./cluster.ts";
import type { GlobeCamera } from "./camera.ts";

function quad(y0 = -1): THREE.InstancedBufferGeometry {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute([-1, y0, 0, 1, y0, 0, 1, 1, 0, -1, 1, 0], 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  return g;
}

export class Places {
  group = new THREE.Group();
  /** blend between the coarse (0) and fine (1) level */
  t = uniform(0);
  viewport = uniform(new THREE.Vector2(1, 1));
  /** journey: day shown (photos after it are not lit yet); 1e9 = everything */
  now = uniform(1e9);
  /** 0..1: dim everything but the current place (journey, trip replay) */
  dim = uniform(0);
  hover = uniform(new THREE.Vector3(9, 9, 9));
  /** how much the pillars stand (0 straight down .. 1 tilted views) */
  pillars = uniform(1);
  /** overall opacity (fades out while a place is open) */
  fade = uniform(1);
  level = -1;
  /** the coarse level shown and the fine blend (for picking and labels) */
  coarse = 0;
  blend = 0;
  private glow: THREE.Mesh;
  private pillar: THREE.Mesh;
  private gGlow: THREE.InstancedBufferGeometry;
  private gPillar: THREE.InstancedBufferGeometry;

  constructor(private h: Hierarchy) {
    const first = this.levelGeo(0);
    this.gGlow = first.glow;
    this.gPillar = first.pillar;

    // ---- shared per-instance logic
    const t = this.t, vp = this.viewport, now = this.now, dim = this.dim, hover = this.hover, fade = this.fade;
    const from = attribute("aFrom", "vec3"), to = attribute("aTo", "vec3"), info = attribute("aInfo", "vec4"), day = attribute("aDay", "vec2");
    // info: weight, role (0 coarse / 1 fine), estimated fraction, highlight
    const role = info.y;
    const st = smoothstep(0.0, 1.0, t);
    const P = normalize(mix(from, to, select(role.greaterThan(0.5), st, float(1))));
    const roleAlpha = select(role.greaterThan(0.5), smoothstep(0.15, 0.85, t), float(1).sub(smoothstep(0.15, 0.85, t)));
    const facing = dot(P, normalize(cameraPosition.sub(P)));
    const horizon = smoothstep(-0.01, 0.06, facing);
    const lit = smoothstep(day.x.sub(0.5), day.x.add(1.0), now);
    const fresh = exp(now.sub(day.x).max(0).div(12).negate()).mul(lit);
    const isHover = select(length(to.sub(hover)).lessThan(1e-6), float(1), float(0));
    const w = info.x;
    const sizePx = min(float(7).add(log2(w.add(1)).mul(4.2)), float(52)).mul(float(1).add(fresh.mul(0.8)).add(isHover.mul(0.35)));
    const alpha = roleAlpha.mul(horizon).mul(lit).mul(fade).mul(mix(float(1), float(0.35), dim));

    // ---- glow: a screen-aligned disc of light
    const gm = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending });
    const vAlpha = varying(alpha), vEst = varying(info.z), vHover = varying(isHover), vFresh = varying(fresh);
    gm.vertexNode = Fn(() => {
      const clip = cameraProjectionMatrix.mul(cameraViewMatrix).mul(vec4(P.mul(1.0003), 1));
      const off = positionGeometry.xy.mul(sizePx).div(vp).mul(2).mul(clip.w);
      return vec4(clip.xy.add(off), clip.z, clip.w);
    })();
    gm.colorNode = enc(Fn(() => {
      const q = uv().mul(2).sub(1);
      const d = length(q);
      const core = exp(d.mul(d).mul(-26));
      const halo = exp(d.mul(d).mul(-5.5)).mul(0.42);
      // estimated places: a ring instead of a full pool
      const ring = exp(abs(d.sub(0.42)).mul(-22)).mul(0.6);
      const body = mix(halo.add(core), ring.add(core.mul(0.5)), vEst.mul(0.8));
      const gold = vec3(1.0, 0.74, 0.40);
      const white = vec3(1.0, 0.95, 0.88);
      const c = gold.mul(body).add(white.mul(core).mul(0.85)).add(vec3(0.6, 0.85, 1.0).mul(vHover.mul(halo)));
      return vec4(c.mul(float(1).add(vFresh.mul(1.5))), vAlpha);
    })());
    this.glow = new THREE.Mesh(this.gGlow, gm);
    this.glow.frustumCulled = false;
    this.glow.renderOrder = 10;

    // ---- pillar: a thin beam standing on the place, its height following the photo count
    const pillars = this.pillars;
    const pm = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, depthTest: true, blending: THREE.AdditiveBlending });
    const vY = varying(positionGeometry.y);
    pm.vertexNode = Fn(() => {
      const base = P.mul(1.0002);
      const dist = length(cameraPosition.sub(base));
      // world height for a pixel height at this distance (34 degree field of view)
      const pxWorld = dist.mul(0.6114).div(vp.y);
      const hPx = min(log2(w.add(1)).mul(15).add(6), float(190)).mul(pillars);
      const top = base.add(P.mul(hPx.mul(pxWorld)));
      const y = positionGeometry.y;
      const pos = mix(base, top, y);
      const clip = cameraProjectionMatrix.mul(cameraViewMatrix).mul(vec4(pos, 1));
      const c0 = cameraProjectionMatrix.mul(cameraViewMatrix).mul(vec4(base, 1));
      const c1 = cameraProjectionMatrix.mul(cameraViewMatrix).mul(vec4(top, 1));
      const s0 = c0.xy.div(c0.w).mul(vp), s1 = c1.xy.div(c1.w).mul(vp);
      const dir = s1.sub(s0);
      const n = normalize(vec2(dir.y.negate(), dir.x).add(vec2(1e-6, 0)));
      const widthPx = mix(float(1.2), float(2.6), smoothstep(1.0, 9.0, log2(w.add(1))));
      const off = n.mul(positionGeometry.x).mul(widthPx).div(vp).mul(2).mul(clip.w);
      return vec4(clip.xy.add(off), clip.z, clip.w);
    })();
    pm.colorNode = enc(Fn(() => {
      const x = abs(uv().x.mul(2).sub(1));
      const across = exp(x.mul(x).mul(-3));
      const along = float(1).sub(vY).pow(1.6).mul(0.85).add(0.15).mul(smoothstep(0.0, 0.04, vY));
      const c = mix(vec3(1.0, 0.78, 0.45), vec3(1.0, 0.95, 0.85), across.mul(0.5));
      return vec4(c.mul(across).mul(along).mul(0.9), vAlpha.mul(pillars));
    })());
    this.pillar = new THREE.Mesh(this.gPillar, pm);
    this.pillar.frustumCulled = false;
    this.pillar.renderOrder = 9;
    this.group.add(this.pillar, this.glow);
  }

  /** the zoom level (float) for the current camera: clusters about `px` CSS pixels apart */
  static levelFor(cam: GlobeCamera, px = 38) {
    const r = px * cam.groundPerPx();
    return Math.max(0, Math.min(LMAX, Math.log2(R0 / r)));
  }

  /** show the blend of level floor(z) and floor(z)+1 */
  setZoom(z: number) {
    const L = Math.min(LMAX - 1, Math.floor(z));
    this.coarse = L;
    this.blend = Math.min(1, z - L);
    this.t.value = this.blend;
    if (L !== this.level) this.fill(L);
  }

  /** one geometry pair per level, built and uploaded once (zooming then never uploads) */
  private cache: ({ glow: THREE.InstancedBufferGeometry; pillar: THREE.InstancedBufferGeometry } | undefined)[] = [];
  private levelGeo(L: number) {
    const hit = this.cache[L];
    if (hit) return hit;
    const A = this.h.levels[L], B = this.h.levels[L + 1];
    const n = A.n + B.n;
    const f = new Float32Array(n * 3), to = new Float32Array(n * 3), inf = new Float32Array(n * 4), dy = new Float32Array(n * 2);
    let k = 0;
    for (let i = 0; i < A.n; i++, k++) {
      f.set(A.pos.subarray(i * 3, i * 3 + 3), k * 3);
      to.set(A.pos.subarray(i * 3, i * 3 + 3), k * 3);
      inf[k * 4] = A.weight[i]; inf[k * 4 + 1] = 0; inf[k * 4 + 2] = A.est[i] / A.weight[i]; inf[k * 4 + 3] = 0;
      dy[k * 2] = A.first[i]; dy[k * 2 + 1] = A.last[i];
    }
    for (let i = 0; i < B.n; i++, k++) {
      const p = B.parent[i];
      f.set(A.pos.subarray(p * 3, p * 3 + 3), k * 3);
      to.set(B.pos.subarray(i * 3, i * 3 + 3), k * 3);
      inf[k * 4] = B.weight[i]; inf[k * 4 + 1] = 1; inf[k * 4 + 2] = B.est[i] / B.weight[i]; inf[k * 4 + 3] = 0;
      dy[k * 2] = B.first[i]; dy[k * 2 + 1] = B.last[i];
    }
    const attrs = {
      aFrom: new THREE.InstancedBufferAttribute(f, 3), aTo: new THREE.InstancedBufferAttribute(to, 3),
      aInfo: new THREE.InstancedBufferAttribute(inf, 4), aDay: new THREE.InstancedBufferAttribute(dy, 2),
    };
    const glow = quad(), pillar = quad(0);
    for (const g of [glow, pillar]) {
      for (const [k2, a] of Object.entries(attrs)) g.setAttribute(k2, a);
      g.instanceCount = n;
    }
    return (this.cache[L] = { glow, pillar });
  }

  private fill(L: number) {
    this.level = L;
    const g = this.levelGeo(L);
    this.glow.geometry = g.glow;
    this.pillar.geometry = g.pillar;
  }

  /** show level L for a frame (invisibly, while loading) so its buffers are uploaded */
  warmLevel(L: number) { this.fill(Math.min(LMAX - 1, L)); }


  /** per level: clusters bucketed in a 3D grid of the level's radius (picking looks nearby) */
  private grids: (Map<number, number[]> | undefined)[] = [];
  private grid(L: number) {
    let g = this.grids[L];
    if (g) return g;
    g = new Map();
    const lv = this.h.levels[L], inv = 1 / radiusOf(L);
    for (let i = 0; i < lv.n; i++) {
      const k = gridKey(Math.floor(lv.pos[i * 3] * inv), Math.floor(lv.pos[i * 3 + 1] * inv), Math.floor(lv.pos[i * 3 + 2] * inv));
      const b = g.get(k);
      if (b) b.push(i); else g.set(k, [i]);
    }
    return (this.grids[L] = g);
  }

  /** the cluster (level, index) nearest a screen point within its disc, or null */
  pick(cam: GlobeCamera, x: number, y: number, nowDay = 1e9): { level: number; index: number } | null {
    const L = this.blend > 0.5 ? this.coarse + 1 : this.coarse;
    const lv = this.h.levels[L];
    const ground = cam.pick(x, y);
    if (!ground) return null;
    // how far 60 px reach on the globe around the point under the cursor
    const c = cam.camera.position;
    const dist = Math.hypot(c.x - ground[0], c.y - ground[1], c.z - ground[2]);
    const reach = Math.max(1e-6, (60 * dist * 0.6114) / cam.height);
    const rad = radiusOf(L), inv = 1 / rad;
    const span = Math.min(6, Math.ceil(reach * inv));
    const gx = Math.floor(ground[0] * inv), gy = Math.floor(ground[1] * inv), gz = Math.floor(ground[2] * inv);
    const g = this.grid(L);
    let best = -1, bestD = Infinity;
    const s: [number, number, number] = [0, 0, 0];
    for (let dx = -span; dx <= span; dx++) for (let dy = -span; dy <= span; dy++) for (let dz = -span; dz <= span; dz++) {
      const b = g.get(gridKey(gx + dx, gy + dy, gz + dz));
      if (!b) continue;
      for (const i of b) {
        const p = lv.pos.subarray(i * 3, i * 3 + 3);
        if (!cam.facing(p) || lv.first[i] > nowDay) continue;
        cam.project(p, s);
        const r = Math.max(14, Math.min(7 + Math.log2(lv.weight[i] + 1) * 4.2, 52) * 0.6);
        const d = Math.hypot(s[0] - x, s[1] - y);
        if (d < r && d - r * 0.3 < bestD) { bestD = d - r * 0.3; best = i; }
      }
    }
    return best >= 0 ? { level: L, index: best } : null;
  }


  setHover(p: ArrayLike<number> | null) {
    if (p) this.hover.value.set(p[0], p[1], p[2]); else this.hover.value.set(9, 9, 9);
  }

  /** the radius (km) a cluster at this level stands for */
  static levelKm(L: number) { return radiusOf(L) * 6371; }
}

function gridKey(x: number, y: number, z: number) { return (x + 65536) + (y + 65536) * 131072 + (z + 65536) * 17179869184; }
