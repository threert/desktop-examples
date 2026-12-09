// The film's motion: a vertical soap film is a thin 2D fluid. Two grids, both rgba16float storage
// textures run by compute kernels (three.js TSL, on the GPU):
//
//   velocity  (VW × VH, ~1/12 of the screen)  stable fluids: advect, forces, project (Jacobi)
//   thickness (TW × TH, ~1/3 of the screen)   the film's thickness in µm, carried by the flow
//
// What moves it is gravity. The film drains: thick at the bottom, thinning to "black film" at the
// top. Film thinner than its surroundings is lighter and rises; thicker sinks (a buoyancy force
// on the velocity, proportional to the thickness's departure from the resting profile). At the
// bottom and the sides the film meets its frame, where thin film keeps being pulled out of the
// thick border (marginal regeneration): those thin patches rise through the colours as plumes,
// the motion everyone who has watched a soap film knows. Vorticity confinement keeps the eddies
// crisp; the pointer drags the fluid (and thins it where it moves fast, like breath).
//
// References: J. Stam, "Stable Fluids", SIGGRAPH 1999 (semi-Lagrangian advection + pressure
// projection); M. Harris, "Fast Fluid Dynamics Simulation on the GPU", GPU Gems ch. 38 (the
// Jacobi pressure solve on a grid); R. Fedkiw, J. Stam, H. W. Jensen, "Visual Simulation of
// Smoke", SIGGRAPH 2001 (vorticity confinement); A. Selle et al., "An Unconditionally Stable
// MacCormack Method", J. Sci. Comput. 2008 (the thickness advection, sharp filaments);
// Y. Couder et al., "Experimental investigation of the marginal regeneration of soap films" and
// the soap-film literature for the physics; M. Jarzynski, M. Olano, "Hash Functions for GPU
// Rendering", JCGT 9(3), 2020 (pcg2d).
import * as THREE from "three/webgpu";
import {
  Fn, abs, clamp, exp, float, floor, globalId, ivec2, length, max, min, mix, smoothstep, sqrt, texture,
  textureLoad, textureStore, uniform, vec2, vec4,
} from "three/tsl";
import { wgsl } from "./tsl.ts";

const round8 = (x: number) => Math.max(8, Math.round(x / 8) * 8);

/** a filtered read in a compute kernel: an explicit float level (three writes an integer 0 there,
 *  which naga rejects) */
const sample = (t: THREE.Texture, uv: any) => texture(t, uv).level(float(0));

function storage(w: number, h: number, name: string): THREE.StorageTexture {
  const t = new THREE.StorageTexture(w, h);
  t.type = THREE.HalfFloatType;
  t.format = THREE.RGBAFormat;
  t.minFilter = THREE.LinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.generateMipmaps = false;
  t.name = name;
  return t;
}

/** pcg2d (Jarzynski & Olano 2020) → [0,1)², and smooth value noise on top of it */
export const noiseLib = wgsl(/* wgsl */ `
fn lm_noise(p: vec2f) -> f32 {
  let i = floor(p);
  let f = p - i;
  let u = f * f * (3.0 - 2.0 * f);
  let a = lm_hash(i).x; let b = lm_hash(i + vec2f(1.0, 0.0)).x;
  let c = lm_hash(i + vec2f(0.0, 1.0)).x; let d = lm_hash(i + vec2f(1.0, 1.0)).x;
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}`, [wgsl(/* wgsl */ `
fn lm_hash(p: vec2f) -> vec2f {
  var v = vec2u(vec2i(p) + vec2i(1 << 20));
  v = v * 1664525u + 1013904223u;
  v.x += v.y * 1664525u; v.y += v.x * 1664525u;
  v = v ^ (v >> vec2u(16u));
  v.x += v.y * 1664525u; v.y += v.x * 1664525u;
  v = v ^ (v >> vec2u(16u));
  return vec2f(v) * (1.0 / 4294967296.0);
}`)]);

/** The resting thickness profile (µm) at height y (0 top … 1 bottom), plus the frame's rim. */
const profileFn = wgsl(/* wgsl */ `
fn lm_profile(uv: vec2f, top: f32, bottom: f32, gamma: f32, rim: f32) -> f32 {
  let y = clamp(uv.y, 0.0, 1.0);
  var h = top + (bottom - top) * pow(y, gamma);
  // the frame: thicker towards every edge (the Plateau border's meniscus)
  let e = min(min(uv.x, 1.0 - uv.x) * 1.6, min(uv.y, 1.0 - uv.y));
  h += rim * exp(-e * 38.0);
  return h;
}`);

export interface SimParams {
  /** resting profile: thickness at the top and bottom (µm) and its curve */
  top: number; bottom: number; gamma: number; rim: number;
  /** buoyancy: acceleration (cells/s²) per µm of departure from the profile */
  buoyancy: number;
  /** vorticity confinement strength */
  vorticity: number;
  /** velocity damping (1/s) */
  damping: number;
  /** how strongly the film relaxes to its profile inside (1/s) and at the frame (1/s); drainage:
   *  extra relaxation at the top, where a vertical film thins fastest (1/s) */
  relax: number; edgeRelax: number; drain: number;
  /** a fresh film drains fast for its first seconds, from the top (1/s, decaying) */
  fresh: number;
  /** marginal regeneration: how much of the bottom edge sheds thin film, and how thin (µm) */
  regen: number; regenThin: number;
  /** a slow ambient swirl (cells/s) */
  wind: number;
  /** a touch of diffusion in the thickness (fraction per step towards its neighbours) */
  diffuse: number;
}

export const DEFAULT_PARAMS: SimParams = {
  top: 0.005, bottom: 0.42, gamma: 2.4, rim: 0,
  buoyancy: 40, vorticity: 0.35, damping: 0.18,
  relax: 0.03, edgeRelax: 0, drain: 0.6, fresh: 1.7,
  regen: 0.65, regenThin: 0.002, diffuse: 0.03,
  wind: 4,
};

export class FilmSim {
  readonly VW: number; readonly VH: number; readonly TW: number; readonly TH: number;
  readonly vel: THREE.StorageTexture[];
  readonly curl: THREE.StorageTexture;
  readonly prs: THREE.StorageTexture[];
  readonly thk: THREE.StorageTexture[];
  steps = 0;
  readonly params: SimParams = { ...DEFAULT_PARAMS };

  // uniforms shared by the kernels
  private readonly u = {
    dt: uniform(1 / 120),
    time: uniform(0),
    seed: uniform(0),
    // the pointer's path this step: from p0 to p1 (uv), its velocity (cells/s), radius (uv of height), strength
    p0: uniform(new THREE.Vector2(-1, -1)),
    p1: uniform(new THREE.Vector2(-1, -1)),
    pvel: uniform(new THREE.Vector2()),
    pr: uniform(0.05),
    pk: uniform(0),
    pthin: uniform(0),
    top: uniform(0), bottom: uniform(0), gamma: uniform(0), rim: uniform(0),
    buoy: uniform(0), vort: uniform(0), damp: uniform(0), relax: uniform(0), edgeRelax: uniform(0),
    regen: uniform(0), regenThin: uniform(0), wind: uniform(0), drain: uniform(0), fresh: uniform(0), diffuse: uniform(0),
    /** init: extra thickness for a fresh film (µm), and its lumpiness */
    initExtra: uniform(0.4),
  };
  private readonly velStep: THREE.ComputeNode[];
  private readonly thkStep: THREE.ComputeNode[];
  private readonly init: THREE.ComputeNode[];

  constructor(aspect: number, velWidth = 256, thkWidth = 1024) {
    this.VW = round8(velWidth); this.VH = round8(velWidth / aspect);
    this.TW = round8(thkWidth); this.TH = round8(thkWidth / aspect);
    const { VW, VH, TW, TH } = this;
    this.vel = [storage(VW, VH, "vel0"), storage(VW, VH, "vel1")];
    this.curl = storage(VW, VH, "curl");
    this.prs = [storage(VW, VH, "prs0"), storage(VW, VH, "prs1")];
    this.thk = [storage(TW, TH, "thk0"), storage(TW, TH, "thk1"), storage(TW, TH, "thk2")];
    const u = this.u;
    const vsize = vec2(VW, VH), tsize = vec2(TW, TH);
    const vmax = ivec2(VW - 1, VH - 1), tmax = ivec2(TW - 1, TH - 1);
    const aspect2 = vec2(aspect, 1);

    const kernel = (w: number, h: number, body: (id: any, uv: any) => void): THREE.ComputeNode => {
      const node = Fn(() => {
        const id = ivec2(globalId.xy).toVar();
        const uv = vec2(id).add(0.5).div(vec2(w, h)).toVar();
        body(id, uv);
      })().computeKernel([8, 8, 1]);
      (node as any).dispatchSize = [w / 8, h / 8, 1];
      return node;
    };
    // (three's typings know clamp() for floats and vec4s only)
    const at = (id: any, dx: number, dy: number, hi: any) => (clamp as any)(id.add(ivec2(dx, dy)), ivec2(0, 0), hi);
    const profile = (uv: any) => profileFn({ uv, top: u.top, bottom: u.bottom, gamma: u.gamma, rim: u.rim });
    /** distance (in screen-height units) from uv to the pointer's segment this step */
    const segDist = (uv: any) => {
      const p = uv.mul(aspect2), a = u.p0.mul(aspect2), b = u.p1.mul(aspect2);
      const ab = b.sub(a), ap = p.sub(a);
      const t = clamp(ap.dot(ab).div(max(ab.dot(ab), 1e-8)), 0, 1);
      return length(ap.sub(ab.mul(t)));
    };

    // ---- velocity: advect + forces (vel0 → vel1); it reads the thickness, so one per texture
    const advect = (thk: THREE.StorageTexture) => kernel(VW, VH, (id, uv) => {
      const v0 = this.vel[0], v1 = this.vel[1];
      const vel = textureLoad(v0, id).xy;
      const back = uv.sub(vel.mul(u.dt).div(vsize));
      const adv = sample(v0, back).xy.toVar();
      // vorticity confinement: push along N × ω, N towards stronger vorticity
      const wC = textureLoad(this.curl, id).x;
      const wL = abs(textureLoad(this.curl, at(id, -1, 0, vmax)).x), wR = abs(textureLoad(this.curl, at(id, 1, 0, vmax)).x);
      const wT = abs(textureLoad(this.curl, at(id, 0, -1, vmax)).x), wB = abs(textureLoad(this.curl, at(id, 0, 1, vmax)).x);
      const N = vec2(wR.sub(wL), wB.sub(wT)).mul(0.5);
      const Nn = N.div(length(N).add(1e-5));
      const f = vec2(Nn.y.mul(wC), Nn.x.mul(wC).negate()).mul(u.vort).toVar();
      // buoyancy: thicker than the profile sinks (+y is down), thinner rises
      // (box-filtered over the cell: the thickness grid is 4x finer, and point samples alias into
      // the force as grid-scale streaks)
      const o = vec2(0.5 / VW, 0.5 / VH);
      const hbox = sample(thk, uv.add(o)).x.add(sample(thk, uv.sub(o)).x)
        .add(sample(thk, uv.add(vec2(o.x, o.y.negate()))).x).add(sample(thk, uv.add(vec2(o.x.negate(), o.y))).x).mul(0.25);
      f.y.addAssign(u.buoy.mul(hbox.sub(profile(uv))));
      // a slow ambient swirl: the curl of a drifting noise field
      const q = uv.mul(aspect2).mul(3.4).add(vec2(u.seed, u.time.mul(0.045)));
      const e = 0.02;
      const n0 = noiseLib({ p: q }), nx = noiseLib({ p: q.add(vec2(e, 0)) }), ny = noiseLib({ p: q.add(vec2(0, e)) });
      f.addAssign(vec2(ny.sub(n0), n0.sub(nx)).div(e).mul(u.wind));
      adv.addAssign(f.mul(u.dt));
      // the pointer drags the film along with it
      const d = segDist(uv);
      const w = exp(d.mul(d).div(u.pr.mul(u.pr)).negate()).mul(u.pk);
      adv.assign(mix(adv, u.pvel, clamp(w, 0, 0.9)));
      adv.mulAssign(exp(u.damp.mul(u.dt).negate()));
      // the frame: no slip
      const edge = id.x.equal(0).or(id.y.equal(0)).or(id.x.equal(VW - 1)).or(id.y.equal(VH - 1));
      textureStore(v1, id, vec4(edge.select(vec2(0, 0), adv), 0, 1));
    });

    // ---- divergence (vel1 → prs1: r = last pressure, warm start; g = divergence)
    const divergence = kernel(VW, VH, (id) => {
      const v1 = this.vel[1];
      const uL = textureLoad(v1, at(id, -1, 0, vmax)).x, uR = textureLoad(v1, at(id, 1, 0, vmax)).x;
      const vT = textureLoad(v1, at(id, 0, -1, vmax)).y, vB = textureLoad(v1, at(id, 0, 1, vmax)).y;
      const div = uR.sub(uL).add(vB.sub(vT)).mul(0.5);
      const p = textureLoad(this.prs[0], id).x.mul(0.92);
      textureStore(this.prs[1], id, vec4(p, div, 0, 1));
    });
    // ---- Jacobi (prs a → prs b)
    const jacobi = (a: THREE.StorageTexture, b: THREE.StorageTexture) => kernel(VW, VH, (id) => {
      const c = textureLoad(a, id);
      const s = textureLoad(a, at(id, -1, 0, vmax)).x.add(textureLoad(a, at(id, 1, 0, vmax)).x)
        .add(textureLoad(a, at(id, 0, -1, vmax)).x).add(textureLoad(a, at(id, 0, 1, vmax)).x);
      textureStore(b, id, vec4(s.sub(c.y).mul(0.25), c.y, 0, 1));
    });
    const j10 = jacobi(this.prs[1], this.prs[0]), j01 = jacobi(this.prs[0], this.prs[1]);
    // ---- project (vel1 − ∇p → vel0)
    const project = kernel(VW, VH, (id) => {
      const p = this.prs[0];
      const pL = textureLoad(p, at(id, -1, 0, vmax)).x, pR = textureLoad(p, at(id, 1, 0, vmax)).x;
      const pT = textureLoad(p, at(id, 0, -1, vmax)).x, pB = textureLoad(p, at(id, 0, 1, vmax)).x;
      const v = textureLoad(this.vel[1], id).xy.sub(vec2(pR.sub(pL), pB.sub(pT)).mul(0.5));
      const edge = id.x.equal(0).or(id.y.equal(0)).or(id.x.equal(VW - 1)).or(id.y.equal(VH - 1));
      textureStore(this.vel[0], id, vec4(edge.select(vec2(0, 0), v), 0, 1));
    });
    // ---- curl (vel0 → curl)
    const curl = kernel(VW, VH, (id) => {
      const v = this.vel[0];
      const vL = textureLoad(v, at(id, -1, 0, vmax)).y, vR = textureLoad(v, at(id, 1, 0, vmax)).y;
      const uT = textureLoad(v, at(id, 0, -1, vmax)).x, uB = textureLoad(v, at(id, 0, 1, vmax)).x;
      textureStore(this.curl, id, vec4(vR.sub(vL).sub(uB.sub(uT)).mul(0.5), 0, 0, 1));
    });

    // ---- thickness: MacCormack advection + sources; three textures rotate (cur → tmp → next)
    const thickness = (cur: THREE.StorageTexture, tmp: THREE.StorageTexture, next: THREE.StorageTexture) => {
      const predict = kernel(TW, TH, (id, uv) => {
        const vel = sample(this.vel[0], uv).xy;
        const back = uv.sub(vel.mul(u.dt).div(vsize));
        textureStore(tmp, id, vec4(sample(cur, back).x, 0, 0, 1));
      });
      const correct = kernel(TW, TH, (id, uv) => {
        const vel = sample(this.vel[0], uv).xy;
        const step = vel.mul(u.dt).div(vsize);
        const fwd = textureLoad(tmp, id).x;
        const backAgain = sample(tmp, uv.add(step)).x;
        const old = textureLoad(cur, id).x;
        const h = fwd.add(old.sub(backAgain).mul(0.5)).toVar();
        // keep it within what the four texels it came from held (no new extremes)
        const c = uv.sub(step).mul(tsize).sub(0.5);
        const i0 = ivec2(floor(c) as any);
        const a = textureLoad(cur, at(i0, 0, 0, tmax)).x, b = textureLoad(cur, at(i0, 1, 0, tmax)).x;
        const cc = textureLoad(cur, at(i0, 0, 1, tmax)).x, d = textureLoad(cur, at(i0, 1, 1, tmax)).x;
        h.assign(clamp(h, min(min(a, b), min(cc, d)), max(max(a, b), max(cc, d))));
        // a touch of diffusion: grid-scale ripples die out, filaments stay
        const nb = textureLoad(cur, at(id, -1, 0, tmax)).x.add(textureLoad(cur, at(id, 1, 0, tmax)).x)
          .add(textureLoad(cur, at(id, 0, -1, tmax)).x).add(textureLoad(cur, at(id, 0, 1, tmax)).x).mul(0.25);
        h.assign(mix(h, nb, u.diffuse));
        // relax towards the resting profile: gently inside, strongly at the frame
        const prof = profile(uv);
        const e = min(min(uv.x, uv.x.oneMinus()).mul(aspect), min(uv.y, uv.y.oneMinus()));
        const k = u.relax.add(u.edgeRelax.mul(exp(e.mul(-110)))).add(u.drain.mul(uv.y.oneMinus().pow(3)))
          .add(u.fresh.mul(exp(u.time.mul(-0.6))).mul(uv.y.mul(-0.45).add(1)));
        h.assign(mix(h, prof, float(1).sub(exp(k.mul(u.dt).negate()))));
        // marginal regeneration: thin film pulled out of the bottom border (and the lower sides) in
        // patches that come and go; they rise as plumes
        const band = exp(uv.y.oneMinus().mul(-70));
        const pat = noiseLib({ p: vec2(uv.x.mul(aspect).mul(11).add(u.seed.mul(3.1)), u.time.mul(0.33).add(uv.y.mul(4))) });
        const on = smoothstep(float(1).sub(u.regen), float(1).sub(u.regen).add(0.12), pat).mul(band);
        h.assign(mix(h, u.regenThin, clamp(on.mul(u.dt).mul(28), 0, 1)));
        // the pointer, moving fast, thins the film it passes over (like breath)
        const dd = segDist(uv);
        const w = exp(dd.mul(dd).div(u.pr.mul(u.pr).mul(0.45)).negate()).mul(u.pthin);
        h.assign(mix(h, u.regenThin.mul(0.6), clamp(w.mul(u.dt).mul(30), 0, 0.5)));
        textureStore(next, id, vec4(clamp(h, 0.004, 2.4), 0, 0, 1));
      });
      return [predict, correct];
    };
    // the film always lives in thk[0]: predict into thk[2], correct into thk[1], copy back
    const copy = kernel(TW, TH, (id) => { textureStore(this.thk[0], id, textureLoad(this.thk[1], id)); });
    this.thkStep = [...thickness(this.thk[0], this.thk[2], this.thk[1]), copy];
    // a step: advect, divergence, 19 Jacobi iterations (ending in prs0), project, curl
    this.velStep = [advect(this.thk[0]), divergence];
    for (let i = 0; i < 9; i++) this.velStep.push(j10, j01);
    this.velStep.push(j10, project, curl);

    // ---- a fresh film: at rest, thick (it will drain), lumpy
    const initVel = kernel(VW, VH, (id) => {
      textureStore(this.vel[0], id, vec4(0, 0, 0, 1));
      textureStore(this.curl, id, vec4(0, 0, 0, 1));
    });
    const initPrs = kernel(VW, VH, (id) => {
      textureStore(this.prs[0], id, vec4(0, 0, 0, 1));
    });
    const initThk = kernel(TW, TH, (id, uv) => {
      const n = noiseLib({ p: uv.mul(aspect2).mul(5).add(u.seed) }).mul(0.6)
        .add(noiseLib({ p: uv.mul(aspect2).mul(13).add(u.seed.mul(1.7)) }).mul(0.4));
      const h = profile(uv).add(u.initExtra.mul(n.mul(0.35).add(0.75)).mul(uv.y.mul(0.5).add(0.5)));
      textureStore(this.thk[0], id, vec4(h, 0, 0, 1));
    });
    this.init = [initVel, initPrs, initThk];
  }

  /** the texture holding the film (thk[1], thk[2] are scratch) */
  get thickness(): THREE.StorageTexture { return this.thk[0]; }

  private sync(time: number, dt: number) {
    const u = this.u, p = this.params;
    u.dt.value = dt;
    u.time.value = time;
    u.top.value = p.top; u.bottom.value = p.bottom; u.gamma.value = p.gamma; u.rim.value = p.rim;
    u.buoy.value = p.buoyancy; u.vort.value = p.vorticity; u.damp.value = p.damping;
    u.relax.value = p.relax; u.edgeRelax.value = p.edgeRelax;
    u.regen.value = p.regen; u.regenThin.value = p.regenThin; u.wind.value = p.wind; u.drain.value = p.drain; u.fresh.value = p.fresh; u.diffuse.value = p.diffuse;
  }

  /** A fresh film: still, thick and lumpy (it drains into its profile over the next seconds). */
  reset(renderer: THREE.WebGPURenderer, seed: number, extra = 1.7) {
    this.u.seed.value = seed;
    this.u.initExtra.value = extra;
    this.sync(0, 1 / 120);
    renderer.compute(this.init);
    this.steps = 0;
  }

  /** Run the film for `seconds` out of sight: what shows is a film that has drained and come
   *  alive, not a fresh one (whose thick film runs through every interference order at once, a
   *  rainbow). */
  warm(renderer: THREE.WebGPURenderer, seconds: number, dt = 1 / 120) {
    this.pointer(null, null, new THREE.Vector2(), 0, 0);
    // a second of steps per compute() call: each call is one command buffer, and the runtime
    // submits them at the frame's end, so a thousand separate calls before a frame would run out
    // of Metal's in-flight command buffers (64) and wait forever
    const n = Math.round(seconds / dt), batch = 120;
    const one = [...this.velStep, ...this.thkStep];
    for (let i = 0; i < n; i += batch) {
      const k = Math.min(batch, n - i);
      this.sync(i * dt, dt);
      renderer.compute(Array.from({ length: k }, () => one).flat());
      this.steps += k;
    }
  }

  /** The pointer for the next step: its path p0 → p1 (uv), its speed (uv/s), and how hard it drags. */
  pointer(p0: THREE.Vector2 | null, p1: THREE.Vector2 | null, velUv: THREE.Vector2, drag: number, thin: number, radius = 0.05) {
    const u = this.u;
    if (!p0 || !p1) { u.pk.value = 0; u.pthin.value = 0; return; }
    u.p0.value.copy(p0); u.p1.value.copy(p1);
    u.pvel.value.set(velUv.x * this.VW, velUv.y * this.VH);
    u.pk.value = drag; u.pthin.value = thin; u.pr.value = radius;
  }

  /** One step of dt seconds at page time `time` (s). */
  step(renderer: THREE.WebGPURenderer, time: number, dt: number) {
    this.sync(time, dt);
    renderer.compute([...this.velStep, ...this.thkStep]);
    this.steps++;
  }
}
