// The galaxy: every photo is one instance of a camera-facing quad, drawn twice — an opaque thumbnail
// "core" (depth-tested, rounded corners through alpha-to-coverage) and an additive "glow" that is
// all you see of a star far away. Positions morph between layouts on the GPU: each instance holds
// where it was (A) and where it goes (B) plus a delay, and the shader eases between them, sweeping
// around the galaxy's axis. The CPU keeps the same numbers (picking, streaming) and computes the
// same curve when it needs a star's position.
//
// Pictures come in three tiers, each a texture "pool" of square cells:
//   L0: every star at 16 px (one atlas, mip level 4 = each photo's mean colour)
//   L1: 64 px cells for stars ~14–90 px on screen, L2: 256 px cells for stars bigger than that.
import * as THREE from "three/webgpu";
import {
  Fn, PI, abs, atan, attribute, cameraProjectionMatrix, cameraViewMatrix, clamp, cos, exp, float, floor, length, log2, max, min, mix,
  positionGeometry, select, sin, smoothstep, textureLevel, uniform, varyingProperty, vec2, vec3, vec4, instanceIndex, dot, sqrt, color,
} from "three/tsl";
import { RAMP } from "./mark.ts";

/** stars nearer the eye than these fractions of the focus distance shrink away (GPU and CPU agree) */
export const NEAR = [0.12, 0.3] as const;
export const TIER = [
  { cell: 16 },
  { cell: 64, size: 4096 },
  { cell: 256, size: 4096 },
] as const;

export class Stars {
  n = 0;
  cap = 0;
  posA = new Float32Array(0);
  posB = new Float32Array(0);
  /** [L0 cell, delay (0..1), size, when its 16 px picture arrived (s; −1 not yet)] */
  meta = new Float32Array(0);
  /** [L1 slot, L2 slot, L1 time, L2 time] (-1: none) */
  lod = new Float32Array(0);
  geometry = new THREE.InstancedBufferGeometry();
  core: THREE.Mesh;
  glow: THREE.Mesh;
  group = new THREE.Group();
  private attrA!: THREE.InstancedBufferAttribute;
  private attrB!: THREE.InstancedBufferAttribute;
  private attrM!: THREE.InstancedBufferAttribute;
  private attrL!: THREE.InstancedBufferAttribute;

  // morph
  readonly uNow = uniform(0);
  readonly uMorphT0 = uniform(-100);
  readonly uMorphDur = uniform(1.6);
  readonly uMorphSpread = uniform(0.7);
  readonly uPolar = uniform(1);
  readonly uLift = uniform(4);
  // view
  readonly uProjScale = uniform(800);
  /** how far the camera is from what it looks at: stars much nearer the eye than that shrink away
   *  (a glide between lenses can sweep one past the lens, where it would fill the window) */
  readonly uFocus = uniform(300);
  readonly uDpr = uniform(2);
  readonly uHover = uniform(-1);
  readonly uHidden = uniform(-1);
  readonly uGlow = uniform(1);
  readonly uDim = uniform(1);
  readonly uIntro = uniform(1);
  readonly uN = uniform(1);
  // textures
  readonly uL0Grid = uniform(new THREE.Vector4(256, 160, 1 / 256, 1 / 160));
  readonly l0Tex: THREE.Texture;
  readonly l1Tex: THREE.Texture;
  readonly l2Tex: THREE.Texture;
  morphStart = -100;
  morphDur = 1.6;
  morphSpread = 0.7;
  polar = 1;
  lift = 4;

  constructor(l0: THREE.Texture, l1: THREE.Texture, l2: THREE.Texture) {
    this.l0Tex = l0; this.l1Tex = l1; this.l2Tex = l2;
    const quad = new THREE.PlaneGeometry(1, 1);
    this.geometry.index = quad.index;
    this.geometry.setAttribute("position", quad.getAttribute("position"));
    this.geometry.setAttribute("uv", quad.getAttribute("uv"));
    this.alloc(1024);

    const A = attribute("aPosA", "vec4"), B = attribute("aPosB", "vec4"), M = attribute("aMeta", "vec4"), L = attribute("aLod", "vec4");
    const { uNow, uMorphT0, uMorphDur, uMorphSpread, uPolar, uLift, uProjScale, uFocus, uDpr, uHover, uHidden, uGlow, uDim, uIntro, uL0Grid, uN } = this;
    // before its picture arrives a star shows the brand's ramp by its time (core warm, rim cool)
    const placeholder = Fn(() => {
      const t = clamp(float(instanceIndex).div(uN), 0, 1).mul(RAMP.length - 1).toVar();
      let c = color(RAMP[0]) as any;
      for (let k = 1; k < RAMP.length; k++) c = mix(c, color(RAMP[k]), clamp(t.sub(k - 1), 0, 1));
      return c.mul(0.5);
    });
    const arrived = Fn(() => select(M.w.greaterThanEqual(0), clamp(uNow.sub(M.w).div(0.6), 0, 1), float(0)));

    // where the star is now (xyz) and its weight (w: 1 = a full star, 0 = dust)
    const morph = Fn(() => {
      const k = clamp(uNow.sub(uMorphT0).sub(M.y.mul(uMorphSpread)).div(uMorphDur), 0, 1);
      const e = k.mul(k).mul(k).mul(k.mul(k.mul(6).sub(15)).add(10));
      const rA = length(A.xz), rB = length(B.xz);
      const tA = atan(A.z, A.x), tB = atan(B.z, B.x);
      const d0 = tB.sub(tA);
      const d = d0.sub(floor(d0.add(PI).div(PI.mul(2))).mul(PI.mul(2)));
      const r = mix(rA, rB, e), th = tA.add(d.mul(e));
      const polar = vec3(cos(th).mul(r), 0, sin(th).mul(r));
      const lin = mix(A.xyz, B.xyz, e);
      const xz = mix(lin.xz, polar.xz, uPolar);
      const lift = sin(e.mul(PI)).mul(uLift).mul(abs(rA.sub(rB)).mul(0.04).add(0.5));
      return vec4(xz.x, mix(A.y, B.y, e).add(lift), xz.y, mix(A.w, B.w, e));
    });

    const common = (glow: boolean) => Fn(() => {
      const pw = morph().toVar();
      const w = pw.w;
      const mv = cameraViewMatrix.mul(vec4(pw.xyz, 1)).toVar();
      const depth = max(mv.z.negate(), 0.001);
      const idx = float(instanceIndex);
      const hovered = select(idx.equal(uHover), float(1), float(0));
      const hidden = select(idx.equal(uHidden), float(0), float(1));
      const nearEye = smoothstep(uFocus.mul(NEAR[0]), uFocus.mul(NEAR[1]), depth);
      const size = M.z.mul(w.mul(0.6).add(0.4)).mul(hovered.mul(0.22).add(1)).mul(hidden).mul(uIntro).mul(nearEye);
      const px = size.mul(uProjScale).div(depth); // css px
      const corner = positionGeometry.xy;
      // the mean colour: mip 4 of L0 is one texel per 16 px cell
      const cell = M.x;
      const col = cell.sub(floor(cell.div(uL0Grid.x)).mul(uL0Grid.x));
      const row = floor(cell.div(uL0Grid.x));
      const rect0 = vec4(col.mul(uL0Grid.z), row.mul(uL0Grid.w), uL0Grid.z, uL0Grid.w);
      if (glow) {
        const meanRaw = mix(placeholder(), textureLevel(this.l0Tex, rect0.xy.add(rect0.zw.mul(0.5)), float(4)).rgb, arrived());
        // a little more saturated than the photo's average: stars read as colour from afar
        const lum = dot(meanRaw, vec3(0.2126, 0.7152, 0.0722));
        const mean = max(mix(vec3(lum), meanRaw, 1.45), vec3(0));
        // the halo: wide around a point of light, smaller and gone by 9 px (bigger stars show their
        // picture; their faint halos cost most of the glow's GPU time for little light)
        const gpx = max(px.mul(mix(2.4, 1.6, smoothstep(3.0, 9.0, px))), 3.4);
        const far = float(1).sub(smoothstep(1.0, 5.0, px));
        const near = float(1).sub(smoothstep(3.5, 9.0, px));
        const inten = mix(near.mul(0.32), clamp(px.mul(0.55).add(0.32), 0.2, 1), far).mul(uGlow).mul(mix(0.25, 1, w)).mul(uDim).mul(hidden);
        varyingProperty("vec3", "vGlow").assign(mean.mul(inten));
        const show = select(inten.greaterThan(0.004), float(1), float(0));
        const off = corner.mul(gpx.mul(depth).div(uProjScale)).mul(show);
        return cameraProjectionMatrix.mul(vec4(mv.xy.add(off), mv.z.sub(size.mul(0.02)), 1));
      }
      // tiers: rects (uv) of this star's picture in each pool, and how much each shows
      const pxd = px.mul(uDpr);
      const s1 = L.x, s2 = L.y;
      const c1 = TIER[1].size / TIER[1].cell, c2 = TIER[2].size / TIER[2].cell;
      const rect1 = vec4(s1.sub(floor(s1.div(c1)).mul(c1)).div(c1), floor(s1.div(c1)).div(c1), 1 / c1, 1 / c1);
      const rect2 = vec4(s2.sub(floor(s2.div(c2)).mul(c2)).div(c2), floor(s2.div(c2)).div(c2), 1 / c2, 1 / c2);
      const f1 = select(s1.greaterThanEqual(0), smoothstep(10, 18, px).mul(clamp(uNow.sub(L.z).div(0.3), 0, 1)), float(0));
      const f2 = select(s2.greaterThanEqual(0), smoothstep(64, 90, px).mul(clamp(uNow.sub(L.w).div(0.3), 0, 1)), float(0));
      varyingProperty("vec4", "vRect0").assign(rect0);
      varyingProperty("vec4", "vRect1").assign(rect1);
      varyingProperty("vec4", "vRect2").assign(rect2);
      varyingProperty("vec4", "vLod").assign(vec4(
        clamp(log2(float(TIER[0].cell).div(max(pxd, 0.5))), 0, 4),
        clamp(log2(float(TIER[1].cell).div(max(pxd, 0.5))), 0, 5),
        clamp(log2(float(TIER[2].cell).div(max(pxd, 0.5))), 0, 7),
        pxd,
      ));
      varyingProperty("vec4", "vMix").assign(vec4(f1, f2, mix(0.22, 1, w).mul(uDim).mul(hovered.mul(0.12).add(1)), arrived()));
      varyingProperty("vec3", "vPlace").assign(placeholder());
      const show = select(px.greaterThan(1.1), float(1), float(0));
      const off = corner.mul(size).mul(show);
      return cameraProjectionMatrix.mul(vec4(mv.xy.add(off), mv.z.add(hovered.mul(size).mul(0.5)), 1));
    })();

    // the thumbnail
    const coreMat = new THREE.MeshBasicNodeMaterial({ depthWrite: true, depthTest: true });
    coreMat.alphaToCoverage = true;
    coreMat.vertexNode = common(false);
    const coreColor = Fn(() => {
      const r0 = varyingProperty("vec4", "vRect0"), r1 = varyingProperty("vec4", "vRect1"), r2 = varyingProperty("vec4", "vRect2");
      const lod = varyingProperty("vec4", "vLod"), mx = varyingProperty("vec4", "vMix");
      const uvq = vec2(attribute("uv", "vec2").x, float(1).sub(attribute("uv", "vec2").y));
      const inset0 = float(0.5 / TIER[0].cell), inset1 = float(1 / TIER[1].cell), inset2 = float(1 / TIER[2].cell);
      const q0 = uvq.mul(float(1).sub(inset0.mul(2))).add(inset0), q1 = uvq.mul(float(1).sub(inset1.mul(2))).add(inset1), q2 = uvq.mul(float(1).sub(inset2.mul(2))).add(inset2);
      const c0 = textureLevel(this.l0Tex, r0.xy.add(q0.mul(r0.zw)), lod.x).rgb;
      // L1/L2 have no mips: four bilinear taps over the pixel's footprint, kept inside the cell
      const tap4 = (tex: THREE.Texture, r: any, q: any, lodv: any, cellPx: number, size: number, inset: any) => {
        const uvc = r.xy.add(q.mul(r.zw));
        const off = exp(lodv.mul(Math.LN2)).mul(0.25 / size);
        const lo = r.xy.add(r.zw.mul(inset)), hi = r.xy.add(r.zw.mul(float(1).sub(inset)));
        const t = (dx: number, dy: number) => textureLevel(tex, clamp(uvc.add(vec2(off.mul(dx), off.mul(dy))), lo, hi), float(0)).rgb;
        void cellPx;
        return t(-1, -1).add(t(1, -1)).add(t(-1, 1)).add(t(1, 1)).mul(0.25);
      };
      const c1 = tap4(this.l1Tex, r1, uvq, lod.y, TIER[1].cell, TIER[1].size, inset1);
      const c2 = tap4(this.l2Tex, r2, uvq, lod.z, TIER[2].cell, TIER[2].size, inset2);
      const c = mix(mix(mix(varyingProperty("vec3", "vPlace"), c0, mx.w), c1, mx.x), c2, mx.y);
      return vec4(c.mul(mx.z), 1);
    })();
    coreMat.colorNode = coreColor;
    coreMat.opacityNode = Fn(() => {
      const lod = varyingProperty("vec4", "vLod");
      const uvq = attribute("uv", "vec2").sub(0.5);
      const rr = float(0.085);
      const q = abs(uvq).sub(float(0.5).sub(rr));
      const d = length(max(q, vec2(0))).add(min(max(q.x, q.y), 0)).sub(rr);
      const aa = float(1.2).div(max(lod.w, 1));
      return clamp(float(0.5).sub(d.div(aa)), 0, 1);
    })();
    this.core = new THREE.Mesh(this.geometry, coreMat);
    this.core.frustumCulled = false;

    // the glow
    const glowMat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, depthTest: true, blending: THREE.AdditiveBlending });
    glowMat.vertexNode = common(true);
    glowMat.colorNode = Fn(() => {
      const p = attribute("uv", "vec2").sub(0.5).mul(2);
      const d2 = dot(p, p);
      const fall = exp(d2.mul(-4.2)).sub(0.015).max(0);
      return vec4(varyingProperty("vec3", "vGlow").mul(fall), 1);
    })();
    glowMat.toneMapped = false;
    this.glow = new THREE.Mesh(this.geometry, glowMat);
    this.glow.frustumCulled = false;
    this.glow.renderOrder = 2;
    this.core.renderOrder = 1;
    this.group.add(this.core, this.glow);
    void sqrt;
  }

  private alloc(cap: number) {
    const keep = Math.min(this.n, cap);
    const grow = (old: Float32Array, fill = 0) => { const a = new Float32Array(cap * 4).fill(fill); a.set(old.subarray(0, keep * 4)); return a; };
    this.posA = grow(this.posA); this.posB = grow(this.posB); this.meta = grow(this.meta); this.lod = grow(this.lod, -1);
    this.cap = cap;
    // static usage: they go up only when touched (needsUpdate, with update ranges); three.js
    // re-uploads a DynamicDrawUsage attribute on every render whether it changed or not (four of
    // these were ~2.6 MB and ~1.5 ms of the page's time each frame at 40k stars)
    const mk = (a: Float32Array, name: string, _dynamic: boolean) => {
      const at = new THREE.InstancedBufferAttribute(a, 4);
      this.geometry.setAttribute(name, at);
      return at;
    };
    this.attrA = mk(this.posA, "aPosA", true);
    this.attrB = mk(this.posB, "aPosB", true);
    this.attrM = mk(this.meta, "aMeta", true);
    this.attrL = mk(this.lod, "aLod", true);
  }

  /** Make room for `n` stars (keeps the first ones). */
  resize(n: number) {
    if (n > this.cap) this.alloc(Math.max(n, Math.ceil(this.cap * 1.25)));
    this.n = n;
    this.geometry.instanceCount = n;
  }

  /** the morph's progress for star i at time `now` (seconds), eased */
  ease(i: number, now: number): number {
    const k = Math.min(1, Math.max(0, (now - this.morphStart - this.meta[i * 4 + 1] * this.morphSpread) / this.morphDur));
    return k * k * k * (k * (k * 6 - 15) + 10);
  }

  /** where star i is at `now` → out[o..o+3] (xyz, weight) — the shader's curve */
  at(i: number, now: number, out: Float32Array | number[], o = 0) {
    const A = this.posA, B = this.posB, j = i * 4;
    const e = this.ease(i, now);
    if (e <= 0) { out[o] = A[j]; out[o + 1] = A[j + 1]; out[o + 2] = A[j + 2]; out[o + 3] = A[j + 3]; return; }
    if (e >= 1) { out[o] = B[j]; out[o + 1] = B[j + 1]; out[o + 2] = B[j + 2]; out[o + 3] = B[j + 3]; return; }
    const ax = A[j], az = A[j + 2], bx = B[j], bz = B[j + 2];
    let x = ax + (bx - ax) * e, z = az + (bz - az) * e;
    const rA = Math.hypot(ax, az), rB = Math.hypot(bx, bz);
    if (this.polar > 0) {
      const tA = Math.atan2(az, ax), tB = Math.atan2(bz, bx);
      let d = tB - tA;
      d -= Math.floor((d + Math.PI) / (2 * Math.PI)) * 2 * Math.PI;
      const r = rA + (rB - rA) * e, th = tA + d * e;
      x += (Math.cos(th) * r - x) * this.polar; z += (Math.sin(th) * r - z) * this.polar;
    }
    out[o] = x;
    out[o + 1] = A[j + 1] + (B[j + 1] - A[j + 1]) * e + Math.sin(e * Math.PI) * this.lift * (Math.abs(rA - rB) * 0.04 + 0.5);
    out[o + 2] = z;
    out[o + 3] = A[j + 3] + (B[j + 3] - A[j + 3]) * e;
  }

  get morphing() { return this.uNow.value < this.morphStart + this.morphDur + this.morphSpread + 0.05; }

  /** Glide every star from where it is now to `to` (n×4: xyz, weight). */
  morphTo(to: Float32Array, now: number, o: { dur?: number; spread?: number; polar?: number; lift?: number; delays?: Float32Array; from?: Float32Array } = {}) {
    if (o.from) this.posA.set(o.from.subarray(0, this.n * 4));
    else if (this.morphing) {
      // interrupted mid-flight: start from where each star is now
      const tmp = [0, 0, 0, 0];
      for (let i = 0; i < this.n; i++) { this.at(i, now, tmp); this.posA.set(tmp, i * 4); }
    } else this.posA.set(this.posB.subarray(0, this.n * 4));
    this.posB.set(to.subarray(0, this.n * 4));
    if (o.delays) for (let i = 0; i < this.n; i++) this.meta[i * 4 + 1] = o.delays[i];
    this.morphStart = now;
    this.morphDur = o.dur ?? 1.8;
    this.morphSpread = o.spread ?? 0.8;
    this.polar = o.polar ?? 1;
    this.lift = o.lift ?? 3;
    this.uMorphT0.value = now; this.uMorphDur.value = this.morphDur; this.uMorphSpread.value = this.morphSpread;
    this.uPolar.value = this.polar; this.uLift.value = this.lift;
    this.touch("A"); this.touch("B"); if (o.delays) this.touch("M");
  }

  /** where star i is at `now`, roughly (straight lines instead of arcs): for streaming during morphs */
  near(i: number, now: number, out: Float32Array | number[]) {
    const A = this.posA, B = this.posB, j = i * 4;
    const e = this.ease(i, now);
    out[0] = A[j] + (B[j] - A[j]) * e; out[1] = A[j + 1] + (B[j + 1] - A[j + 1]) * e;
    out[2] = A[j + 2] + (B[j + 2] - A[j + 2]) * e; out[3] = A[j + 3] + (B[j + 3] - A[j + 3]) * e;
  }

  /** Put every star at `to` at once. */
  place(to: Float32Array) {
    this.posA.set(to.subarray(0, this.n * 4));
    this.posB.set(to.subarray(0, this.n * 4));
    this.morphStart = -100; this.uMorphT0.value = -100;
    this.touch("A"); this.touch("B");
  }

  touch(which: "A" | "B" | "M" | "L", start = 0, count = -1) {
    const at = which === "A" ? this.attrA : which === "B" ? this.attrB : which === "M" ? this.attrM : this.attrL;
    if (count >= 0) at.addUpdateRange(start * 4, count * 4);
    else at.clearUpdateRanges();
    at.needsUpdate = true;
  }

  setLod(i: number, tier: 1 | 2, slot: number, now: number) {
    this.lod[i * 4 + tier - 1] = slot;
    this.lod[i * 4 + tier + 1] = now;
    this.lodDirty.push(i);
  }
  private lodDirty: number[] = [];
  flushLod() {
    if (!this.lodDirty.length) return;
    const at = this.attrL;
    // a few runs go up as ranges; more than that as one upload of the whole buffer (each range is
    // a call of its own, and many small calls cost more than copying ~16 bytes a star once)
    this.lodDirty.sort((a, b) => a - b);
    const runs: number[] = [];
    let s = this.lodDirty[0], e = s;
    for (let k = 1; k <= this.lodDirty.length && runs.length <= 16; k++) {
      const v = this.lodDirty[k];
      if (k < this.lodDirty.length && v <= e + 8) { e = Math.max(e, v); continue; }
      runs.push(s, e);
      if (k < this.lodDirty.length) { s = v; e = v; }
    }
    at.clearUpdateRanges();
    if (runs.length <= 16) for (let k = 0; k < runs.length; k += 2) at.addUpdateRange(runs[k] * 4, (runs[k + 1] - runs[k] + 1) * 4);
    at.needsUpdate = true;
    this.lodDirty.length = 0;
  }
}
