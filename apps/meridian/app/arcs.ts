// The journey drawn on the globe: a great-circle arc for every move between stays, lifted with
// distance, as screen-space ribbons. One static geometry; the time shown is a uniform (`cur` =
// index of the move under way + its progress), so scrubbing costs nothing but a number.
import * as THREE from "three/webgpu";
import {
  Fn, attribute, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, exp, float, abs, max, mix, normalize, positionGeometry,
  select, smoothstep, uniform, uv, varying, vec2, vec3, vec4, length, dot, floor, min, clamp,
} from "three/tsl";
import type { Journey } from "./journey.ts";
import { angle, slerp, toLatLon, type V3 } from "./geo.ts";
import { viewportU, enc } from "./ui.ts";

/** 1 when the segment from the camera to p clears the globe, fading over a thin band */
export function sightTo(p: any) {
  const c = cameraPosition;
  const d = p.sub(c);
  const t = clamp(dot(c, d).negate().div(max(dot(d, d), 1e-12)), 0.0, 1.0);
  const closest = length(c.add(d.mul(t)));
  return smoothstep(0.990, 0.998, closest);
}

export function liftOf(theta: number) { return Math.min(0.075, Math.max(0.0015, theta * 0.14)); }

/** point at s along move m, lifted */
export function arcPoint(a: ArrayLike<number>, b: ArrayLike<number>, s: number, out: V3 = [0, 0, 0]): V3 {
  const th = angle(a, b);
  slerp(a, b, s, out);
  const h = 1 + liftOf(th) * Math.sin(Math.PI * s) + 0.0004;
  out[0] *= h; out[1] *= h; out[2] *= h;
  return out;
}

export class Arcs {
  group = new THREE.Group();
  /** moves completed + progress of the current one (set with `setCur`) */
  cur = uniform(1e9);
  /** overall strength */
  fade = uniform(1);
  /** 1 while a trip is in focus (routes outside it dim) */
  focusOn = uniform(0);
  private curRoute = uniform(-1);
  private curDir = uniform(1);
  private mesh: THREE.Mesh;
  private routeOf: Int32Array;
  private dirOf: Int8Array;
  private routes: { moves: number[]; v0: number; v1: number }[] = [];
  private aFocus: THREE.BufferAttribute;
  count = 0;

  /** one arc per route (moves between the same two places, either way, travelled once or a hundred
   *  times), revealed at its first use and brighter the more it was travelled */
  constructor(j: Journey) {
    const P: number[] = [], A: number[] = [], Q: number[] = [], S: number[] = [];
    const idx: number[] = [];
    const p: V3 = [0, 0, 0], q: V3 = [0, 0, 0];
    this.routeOf = new Int32Array(j.moves.length).fill(-1);
    this.dirOf = new Int8Array(j.moves.length).fill(1);
    const cell = (x: ArrayLike<number>) => { const [la, lo] = toLatLon(x[0], x[1], x[2]); return `${Math.round(la * 4)},${Math.round(lo * 4)}`; };
    const byKey = new Map<string, number>();
    const list: { a: V3; b: V3; first: number; count: number; km: number; ka: string }[] = [];
    j.moves.forEach((mv, k) => {
      if (mv.km < 30) return;
      const a = j.visits[mv.a].pos, b = j.visits[mv.b].pos;
      const ka = cell(a), kb = cell(b);
      const key = ka < kb ? ka + "|" + kb : kb + "|" + ka;
      let r = byKey.get(key);
      if (r === undefined) { r = list.length; byKey.set(key, r); list.push({ a, b, first: k, count: 0, km: mv.km, ka }); this.routes.push({ moves: [], v0: 0, v1: 0 }); }
      list[r].count++;
      this.routes[r].moves.push(k);
      this.routeOf[k] = r;
      this.dirOf[k] = ka === list[r].ka ? 1 : -1;
    });
    const maxCount = Math.max(1, ...list.map((r) => r.count));
    let v = 0;
    list.forEach((rt, r) => {
      const { a, b } = rt;
      const th = angle(a, b);
      const n = Math.max(6, Math.min(72, Math.ceil(th / 0.012)));
      const weight = Math.log2(1 + rt.count) / Math.log2(1 + maxCount);
      this.routes[r].v0 = v;
      for (let i = 0; i <= n; i++) {
        const s = i / n;
        arcPoint(a, b, s, p);
        // the direction along the arc: toward the next point (or away from the previous at the end)
        if (i < n) arcPoint(a, b, (i + 1) / n, q);
        else { arcPoint(a, b, (i - 1) / n, q); q[0] = 2 * p[0] - q[0]; q[1] = 2 * p[1] - q[1]; q[2] = 2 * p[2] - q[2]; }
        for (const side of [-1, 1]) {
          P.push(side, s, 0);
          A.push(p[0], p[1], p[2]);
          Q.push(q[0], q[1], q[2]);
          S.push(rt.first, rt.km, r, weight);
        }
        if (i < n) idx.push(v, v + 2, v + 1, v + 1, v + 2, v + 3);
        v += 2;
      }
      this.routes[r].v1 = v;
    });
    this.count = v;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(P, 3));
    g.setAttribute("aP", new THREE.Float32BufferAttribute(A, 3));
    g.setAttribute("aQ", new THREE.Float32BufferAttribute(Q, 3));
    g.setAttribute("aRoute", new THREE.Float32BufferAttribute(S, 4));
    this.aFocus = new THREE.BufferAttribute(new Float32Array(v), 1);
    g.setAttribute("aFocus", this.aFocus);
    g.setIndex(v > 65535 ? new THREE.Uint32BufferAttribute(idx, 1) : new THREE.Uint16BufferAttribute(idx, 1));

    const cur = this.cur, fade = this.fade, focusOn = this.focusOn, curRoute = this.curRoute, curDir = this.curDir;
    const aP = attribute("aP", "vec3"), aQ = attribute("aQ", "vec3"), rt = attribute("aRoute", "vec4"), aF = attribute("aFocus", "float");
    const side = positionGeometry.x, s = positionGeometry.y;
    const first = rt.x, km = rt.y, route = rt.z, weight = rt.w;
    const done = floor(cur);
    const prog = cur.sub(done);
    const isCur = select(route.equal(curRoute), float(1), float(0));
    // shown once first travelled; a first journey draws itself along with the playhead
    const shown = select(first.lessThan(done), float(1), select(first.equal(done), smoothstep(s.sub(0.002), s, prog), float(0)));
    const headS = select(curDir.greaterThan(0), prog, float(1).sub(prog));
    const head = isCur.mul(exp(abs(s.sub(headS)).mul(-30))).mul(select(prog.greaterThan(0.001), float(1), float(0)));
    const inFocus = mix(float(1), mix(float(0.1), float(1), aF), focusOn);
    // hidden where the globe stands between the camera and the point (true line of sight)
    const vis = sightTo(aP);
    const alpha = shown.mul(mix(float(0.16), float(0.8), weight).add(isCur.mul(0.35))).mul(inFocus).mul(vis).mul(fade);
    const vAlpha = varying(alpha), vSide = varying(side), vHead = varying(head), vS = varying(s);
    const widthPx = mix(float(1.0), float(2.0), smoothstep(200, 3000, km)).add(weight.mul(0.6)).add(head.mul(1.6));

    const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, depthTest: true, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
    m.vertexNode = Fn(() => {
      const vp = cameraProjectionMatrix.mul(cameraViewMatrix);
      const c0 = vp.mul(vec4(aP, 1)), c1 = vp.mul(vec4(aQ, 1));
      const s0 = c0.xy.div(c0.w).mul(viewportU), s1 = c1.xy.div(c1.w).mul(viewportU);
      const d = s1.sub(s0);
      const n = normalize(vec2(d.y.negate(), d.x).add(vec2(1e-5, 0)));
      const off = n.mul(side).mul(widthPx).div(viewportU).mul(2).mul(c0.w);
      return vec4(c0.xy.add(off), c0.z, c0.w);
    })();
    m.colorNode = enc(Fn(() => {
      const x = abs(vSide);
      const core = exp(x.mul(x).mul(-4.5));
      const ends = smoothstep(0.0, 0.04, vS).mul(smoothstep(1.0, 0.96, vS));
      const c = mix(vec3(1.0, 0.72, 0.42), vec3(1.0, 0.96, 0.9), min(vHead.mul(1.2), 1));
      return vec4(c.mul(core).mul(float(0.75).add(vHead.mul(2.5))), vAlpha.mul(mix(ends, float(1), 0.4)));
    })());
    this.mesh = new THREE.Mesh(g, m);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 8;
    this.group.add(this.mesh);
  }

  /** the journey's progress: moves done + the current one's fraction */
  setCur(c: number) {
    this.cur.value = c;
    const k = Math.floor(c);
    const r = k >= 0 && k < this.routeOf.length ? this.routeOf[k] : -1;
    this.curRoute.value = r;
    this.curDir.value = r >= 0 ? this.dirOf[k] : 1;
  }

  /** emphasise the routes travelled in moves [from, to) (a trip), or none */
  private focusKey = "";
  setFocus(from: number, to: number) {
    const key = `${from}:${to}`;
    if (key === this.focusKey) return;
    this.focusKey = key;
    this.focusOn.value = from >= 0 ? 1 : 0;
    if (from < 0) return;
    const f = this.aFocus.array as Float32Array;
    f.fill(0);
    for (const r of this.routes) if (r.moves.some((k) => k >= from && k < to)) f.fill(1, r.v0, r.v1);
    this.aFocus.needsUpdate = true;
  }
}

/** journey position for time `ms`: moves done + progress; and the point on the ground there */
export function journeyAt(j: Journey, ms: number, out: V3 = [0, 0, 0]): { cur: number; visit: number; moving: boolean } {
  const vs = j.visits;
  if (!vs.length) return { cur: 0, visit: -1, moving: false };
  let lo = 0, hi = vs.length - 1, a = -1;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (vs[mid].start <= ms) { a = mid; lo = mid + 1; } else hi = mid - 1; }
  if (a < 0) { out[0] = vs[0].pos[0]; out[1] = vs[0].pos[1]; out[2] = vs[0].pos[2]; return { cur: 0, visit: 0, moving: false }; }
  const v = vs[a];
  if (ms <= v.end || a === vs.length - 1) { out[0] = v.pos[0]; out[1] = v.pos[1]; out[2] = v.pos[2]; return { cur: a, visit: a, moving: false }; }
  const b = vs[a + 1];
  const p = Math.min(1, Math.max(0, (ms - v.end) / Math.max(1, b.start - v.end)));
  slerp(v.pos, b.pos, p, out);
  return { cur: a + p, visit: a, moving: true };
}

/** the bright head travelling along the journey */
export class Comet {
  pos = uniform(new THREE.Vector3(0, 0, 1));
  alpha = uniform(0);
  size = uniform(26);
  mesh: THREE.Mesh;
  constructor() {
    const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending });
    const pos = this.pos, alpha = this.alpha, size = this.size;
    m.vertexNode = Fn(() => {
      const clip = cameraProjectionMatrix.mul(cameraViewMatrix).mul(vec4(pos, 1));
      const off = positionGeometry.xy.mul(size).div(viewportU).mul(2).mul(clip.w);
      return vec4(clip.xy.add(off), clip.z, clip.w);
    })();
    const vis = sightTo(pos);
    m.colorNode = enc(Fn(() => {
      const q = uv().mul(2).sub(1);
      const d = length(q);
      const core = exp(d.mul(d).mul(-40));
      const halo = exp(d.mul(d).mul(-6)).mul(0.5);
      return vec4(vec3(1.0, 0.8, 0.5).mul(halo).add(vec3(1.0, 0.97, 0.92).mul(core).mul(1.4)), alpha.mul(vis));
    })());
    const g = new THREE.PlaneGeometry(2, 2);
    this.mesh = new THREE.Mesh(g, m);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 12;
  }
  set(p: ArrayLike<number> | null) {
    if (p) { this.pos.value.set(p[0], p[1], p[2]); this.alpha.value = 1; } else this.alpha.value = 0;
    this.mesh.visible = !!p;
  }
}
