// The Earth: NASA Blue Marble colour graded toward Meridian's night palette, city lights on the
// night side, an atmosphere, a faint graticule (the brand's lines of
// longitude and latitude), coastlines that sharpen as you come close, and a procedural star field.
import * as THREE from "three/webgpu";
import {
  Fn, attribute, cameraPosition, clamp, dot, exp, float, fract, max, mix, normalize, positionWorld, pow, smoothstep,
  texture, uniform, uv, vec3, vec4, length, cameraProjectionMatrix, cameraViewMatrix, positionGeometry, varying,
} from "three/tsl";
import { enc, viewportU } from "./ui.ts";
const cameraFarU = uniform(10);
import { desktop } from "../../../packages/shell/index.ts";

export const PALETTE = {
  night: new THREE.Color(0x05070d),
  gold: new THREE.Color(0xffc56e),
  ivory: new THREE.Color(0xf4efe6),
  teal: new THREE.Color(0x8fd8e8),
};

async function decode(name: string): Promise<ImageBitmap | null> {
  const buf = desktop.readBinary(name);
  if (!buf) return null;
  try {
    return await createImageBitmap({ arrayBuffer: async () => buf } as unknown as Blob);
  } catch (e) {
    console.error(`[meridian] ${name}: ${e}`);
    return null;
  }
}

function sphere(segW: number, segH: number, r = 1): THREE.BufferGeometry {
  const pos: number[] = [], uvs: number[] = [], idx: number[] = [];
  for (let j = 0; j <= segH; j++) {
    const lat = 90 - (j / segH) * 180;
    const la = (lat * Math.PI) / 180;
    for (let i = 0; i <= segW; i++) {
      const lon = -180 + (i / segW) * 360;
      const lo = (lon * Math.PI) / 180;
      pos.push(r * Math.cos(la) * Math.sin(lo), r * Math.sin(la), r * Math.cos(la) * Math.cos(lo));
      uvs.push(i / segW, 1 - j / segH);
    }
  }
  for (let j = 0; j < segH; j++) for (let i = 0; i < segW; i++) {
    const a = j * (segW + 1) + i, b = a + segW + 1;
    if (j > 0) idx.push(a, b, a + 1);
    if (j < segH - 1) idx.push(a + 1, b, b + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(pos.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(idx, 1) : new THREE.Uint16BufferAttribute(idx, 1));
  return g;
}

/** lines.bin (tools/prepare-assets.py) → line segments on a sphere of radius r, one geometry per kind */
function readLines(buf: ArrayBuffer, r: number): Map<number, THREE.BufferGeometry> {
  const dv = new DataView(buf);
  const bytes = new Uint8Array(buf);
  const out = new Map<number, THREE.BufferGeometry>();
  let o = 8;
  const layers = dv.getUint32(4, true);
  for (let L = 0; L < layers; L++) {
    const kind = dv.getUint32(o, true), parts = dv.getUint32(o + 4, true), total = dv.getUint32(o + 8, true), size = dv.getUint32(o + 12, true);
    o += 16;
    const end = o + size;
    const pos = new Float32Array(total * 3);
    const idx = new Uint32Array((total - parts) * 2);
    let p = 0, ii = 0;
    const varint = () => { let v = 0, s = 0, b; do { b = bytes[o++]; v += (b & 0x7f) * Math.pow(2, s); s += 7; } while (b & 0x80); return v; };
    const unzig = (v: number) => (v % 2 ? -(v + 1) / 2 : v / 2);
    for (let k = 0; k < parts && o < end; k++) {
      const count = varint();
      let x = 0, y = 0;
      for (let q = 0; q < count; q++) {
        x += unzig(varint()); y += unzig(varint());
        const lo = (x / 4096) * Math.PI / 180, la = (y / 4096) * Math.PI / 180;
        const c = Math.cos(la);
        pos[p * 3] = r * c * Math.sin(lo); pos[p * 3 + 1] = r * Math.sin(la); pos[p * 3 + 2] = r * c * Math.cos(lo);
        if (q > 0) { idx[ii++] = p - 1; idx[ii++] = p; }
        p++;
      }
    }
    o = end;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos.subarray(0, p * 3), 3));
    g.setIndex(new THREE.BufferAttribute(idx.subarray(0, ii), 1));
    out.set(kind, g);
  }
  return out;
}

function graticule(stepDeg: number, r: number): THREE.BufferGeometry {
  const pos: number[] = [];
  const P = (la: number, lo: number) => { const a = la * Math.PI / 180, b = lo * Math.PI / 180; return [r * Math.cos(a) * Math.sin(b), r * Math.sin(a), r * Math.cos(a) * Math.cos(b)]; };
  for (let lo = -180; lo < 180; lo += stepDeg) for (let la = -80; la < 80; la += 2) pos.push(...P(la, lo), ...P(la + 2, lo));
  for (let la = -75; la <= 75; la += stepDeg) for (let lo = -180; lo < 180; lo += 2) pos.push(...P(la, lo), ...P(la, lo + 2));
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  return g;
}

export class Earth {
  group = new THREE.Group();
  sun = uniform(new THREE.Vector3(0.5, 0.4, 0.8).normalize());
  /** 0 far .. 1 close: coastlines and detail */
  near = uniform(0);
  /** how far out: fades the graticule and the atmosphere */
  far = uniform(1);
  /** 0..1 how much the night side shows (journey mode uses the real sun) */
  nightK = uniform(1);
  private atmo: THREE.Mesh;
  private stars: THREE.Mesh;
  private coast: THREE.LineSegments[] = [];

  constructor() {
    // four slots: the tiny colour and lights/land (a first frame within ~100 ms), then the full
    // ones, cross-faded in by `sharp` when they arrive. Placeholders until then: a navy 1x1 and
    // "no lights, all water". (The sampler stays the one made for the first texture of a slot, so
    // the placeholders carry the real filters.)
    const slot = (rgba: number[], srgb: boolean) => {
      const t = new THREE.DataTexture(new Uint8Array(rgba), 1, 1);
      t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.anisotropy = 4;
      t.needsUpdate = true;
      return { tex: t as THREE.Texture, node: texture(t, uv()), srgb };
    };
    this.slots = { tinyDay: slot([12, 18, 40, 255], true), tinyAux: slot([0, 0, 0, 255], false), day: slot([12, 18, 40, 255], true), aux: slot([0, 0, 0, 255], false) };
    const sl = this.slots, sharp = this.sharp;
    const n = (k: keyof typeof sl) => sl[k].node as any;
    const dayNode = { rgb: mix(n("tinyDay").rgb, n("day").rgb, sharp) as any };
    const auxNode = mix(n("tinyAux"), n("aux"), sharp) as any;
    const sun = this.sun, nightK = this.nightK, near = this.near;

    const mat = new THREE.MeshBasicNodeMaterial();
    mat.colorNode = enc(Fn(() => {
      const n = normalize(positionWorld);
      const V = normalize(cameraPosition.sub(positionWorld));
      const ndl = dot(n, sun);
      const day = dayNode.rgb;
      const aux = auxNode;
      const land = aux.g;
      // close up the lights texture (~10 km a texel) smears a city into one glow: steeper and dimmer
      // there, so the cores stay and the suburbs fall away
      const lights = pow(aux.r, mix(float(2.0), float(3.2), near)).mul(mix(float(1.0), float(0.55), near));
      // water: Blue Marble's flat navy becomes a deep blue-teal, lighter over shallows
      const lum = dot(day, vec3(0.299, 0.587, 0.114));
      const shallow = smoothstep(0.035, 0.16, lum);
      const water = mix(vec3(0.004, 0.018, 0.045), vec3(0.03, 0.12, 0.17), shallow);
      // land: a touch less saturated and darker, so the photo lights carry the colour
      const grey = vec3(lum);
      const ground = mix(grey, day, 0.82).mul(0.78);
      const albedo0 = mix(water, ground, land);
      // close up the imagery is soft: grade it darker and calmer so the lines and lights lead
      const albedo = mix(albedo0, mix(vec3(dot(albedo0, vec3(0.3, 0.59, 0.11))), albedo0, 0.6).mul(0.62), near);
      const dayK = smoothstep(-0.10, 0.28, ndl);
      const diffuse = pow(max(ndl, 0.0), 0.75);
      const lit = albedo.mul(diffuse.mul(1.25).add(0.05));
      const nightBase = albedo.mul(0.10).add(vec3(0.006, 0.012, 0.03));
      const base = mix(mix(albedo.mul(0.55), nightBase, nightK), lit, dayK);
      const city = vec3(1.0, 0.70, 0.40).mul(lights).mul(float(1).sub(dayK)).mul(nightK).mul(1.8);
      const fres = pow(float(1).sub(max(dot(n, V), 0.0)), 3.0);
      const haze = vec3(0.30, 0.55, 1.0).mul(fres).mul(smoothstep(-0.25, 0.6, ndl).mul(0.85).add(0.06)).mul(float(1).sub(near.mul(0.7)));
      return vec4(base.add(city).add(haze), 1);
    })());
    const globe = new THREE.Mesh(sphere(512, 256), mat);
    globe.renderOrder = 0;
    this.group.add(globe);

    // atmosphere: the light scattered along each view ray's path through a thin shell (radius
    // ATMO), brightest for rays grazing the globe; works from space and from just above the ground
    const am = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
    const far = this.far;
    const ATMO = 1.05;
    am.colorNode = enc(Fn(() => {
      const o = cameraPosition;
      const d = normalize(positionWorld.sub(o));
      const b = dot(o, d);
      const c = dot(o, o).sub(ATMO * ATMO);
      const disc = max(b.mul(b).sub(c), 0.0);
      const sq = disc.sqrt();
      // from inside: start at the camera; from outside: enter the shell
      const t0 = max(b.negate().sub(sq), 0.0);
      const t1 = b.negate().add(sq);
      const L = max(t1.sub(t0), 0.0);
      const Lmax = float(2 * Math.sqrt(ATMO * ATMO - 1));
      const k = clamp(L.div(Lmax), 0.0, 1.0);
      // closest approach to the ground: haze thickens toward the surface
      const tm = clamp(b.negate(), t0, t1);
      const pm = o.add(d.mul(tm));
      const hgt = clamp(length(pm).sub(1).div(ATMO - 1), 0.0, 1.0);
      const dens = exp(hgt.mul(-3.2));
      const nm = normalize(pm);
      const lit = smoothstep(-0.32, 0.45, dot(nm, sun));
      const warm = smoothstep(0.35, -0.05, dot(nm, sun)).mul(lit);
      const col = mix(vec3(0.30, 0.58, 1.0), vec3(1.0, 0.62, 0.38), warm.mul(0.55));
      const glow = pow(k, 1.6).mul(dens).mul(lit.mul(0.95).add(0.05));
      return vec4(col.mul(glow).mul(1.25), 1);
    })());
    this.atmo = new THREE.Mesh(new THREE.SphereGeometry(ATMO, 192, 96), am);
    this.atmo.renderOrder = 1;
    this.atmo.frustumCulled = false;
    this.group.add(this.atmo);

    // graticule every 15 degrees
    const gm = new THREE.LineBasicNodeMaterial({ transparent: true, depthWrite: false });
    gm.colorNode = enc(vec4(0.62, 0.74, 1.0, 1));
    gm.opacityNode = float(0.11).mul(far).add(near.mul(0.05));
    const grat = new THREE.LineSegments(graticule(15, 1.0006), gm);
    grat.renderOrder = 2;
    this.group.add(grat);

    // coastlines and borders
    const lines = desktop.readBinary("lines.bin");
    if (lines) {
      const geos = readLines(lines, 1.0004);
      const cm = new THREE.LineBasicNodeMaterial({ transparent: true, depthWrite: false });
      cm.colorNode = enc(vec4(0.78, 0.9, 1.0, 1));
      cm.opacityNode = near.mul(0.42).add(0.04);
      const bm = new THREE.LineBasicNodeMaterial({ transparent: true, depthWrite: false });
      bm.colorNode = enc(vec4(1.0, 0.9, 0.75, 1));
      bm.opacityNode = near.mul(0.22);
      for (const [kind, g] of geos) {
        const l = new THREE.LineSegments(g, kind === 0 ? cm : bm);
        this.coast.push(l);
        l.renderOrder = 2;
        l.frustumCulled = false;
        this.group.add(l);
      }
    }

    // stars: 2,600 small sprites on a sphere around the camera (only star pixels are shaded)
    const N = 2600;
    const sg = new THREE.InstancedBufferGeometry();
    sg.setAttribute("position", new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
    sg.setAttribute("uv", new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
    sg.setIndex([0, 1, 2, 0, 2, 3]);
    const dirs = new Float32Array(N * 4);
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < N; i++) {
      const z = rnd() * 2 - 1, a = rnd() * Math.PI * 2, r = Math.sqrt(1 - z * z);
      // brightness: many faint, few bright
      dirs.set([r * Math.cos(a), z, r * Math.sin(a), Math.pow(rnd(), 3.2)], i * 4);
    }
    sg.setAttribute("aStar", new THREE.InstancedBufferAttribute(dirs, 4));
    sg.instanceCount = N;
    // far away and depth tested: hidden behind the globe and its atmosphere's depth
    const sm = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, depthTest: true, blending: THREE.AdditiveBlending });
    const star = attribute("aStar", "vec4");
    const vB = varying(star.w);
    sm.vertexNode = Fn(() => {
      const clip = cameraProjectionMatrix.mul(cameraViewMatrix).mul(vec4(cameraPosition.add(star.xyz.mul(cameraFarU.mul(0.8))), 1));
      const sizePx = mix(float(0.9), float(2.4), star.w);
      return vec4(clip.xy.add(positionGeometry.xy.mul(sizePx).div(viewportU).mul(2).mul(clip.w)), clip.w.mul(0.999), clip.w);
    })();
    sm.colorNode = enc(Fn(() => {
      const q = uv().mul(2).sub(1);
      const d2 = dot(q, q);
      const s = exp(d2.mul(-4.5)).mul(mix(float(0.18), float(1.0), vB));
      const tint = mix(vec3(0.72, 0.8, 1.0), vec3(1.0, 0.9, 0.78), fract(vB.mul(37.0)));
      return vec4(tint.mul(s), 1);
    })());
    this.stars = new THREE.Mesh(sg, sm);
    this.stars.renderOrder = -10;
    this.stars.frustumCulled = false;
    this.group.add(this.stars);
  }
  private slots!: Record<"tinyDay" | "tinyAux" | "day" | "aux", { tex: THREE.Texture; node: ReturnType<typeof texture>; srgb: boolean }>;
  private sharp = uniform(0);

  /** the tiny textures first (a frame within ~100 ms), then the full ones */
  async load(onChange: () => void) {
    const t0 = performance.now();
    const [td, ta] = await Promise.all([decode("earth-tiny.jpg"), decode("earth-tiny-aux.png")]);
    if (td) this.set("tinyDay", td);
    if (ta) this.set("tinyAux", ta);
    onChange();
    const [day, aux] = await Promise.all([decode("earth-day.avif"), decode("earth-aux.avif")]);
    console.log(`[meridian] earth decoded in ${(performance.now() - t0).toFixed(0)} ms`);
    if (day) this.set("day", day);
    if (aux) this.set("aux", aux);
    this.refine = !!(day && aux);
    onChange();
  }

  private set(name: keyof Earth["slots"], img: ImageBitmap) {
    const s = this.slots[name];
    const t = new THREE.Texture(img as any);
    t.colorSpace = s.srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.anisotropy = 4;
    t.needsUpdate = true;
    s.node.value = t;
    s.tex.dispose();
    s.tex = t;
  }

  /** the cross-fade to the full textures; true while it runs */
  private refine = false;
  step(dt: number) {
    if (!this.refine || this.sharp.value >= 1) return false;
    this.sharp.value = Math.min(1, this.sharp.value + dt / 0.35);
    return true;
  }

  /** loading: draw the coastlines once (invisible at that zoom) so their buffers are uploaded */
  warmCoast(on: boolean) { for (const l of this.coast) l.visible = on; this.coastWarm = on; }
  private coastWarm = false;

  /** per frame: stars follow the camera; atmosphere fades when we are inside it */
  update(camera: THREE.PerspectiveCamera, alt: number) {
    cameraFarU.value = camera.far;
    if (!this.coastWarm) this.coast.forEach((l) => (l.visible = this.near.value > 0.03));
    this.far.value = THREE.MathUtils.smoothstep(alt, 0.08, 0.6);
    this.near.value = 1 - THREE.MathUtils.smoothstep(alt, 0.02, 0.35);
  }
}
