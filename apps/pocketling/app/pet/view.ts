// Ported from Pocketling by Kevin Ngo (https://x.com/kevin_t_ngo), https://github.com/kevintngo/pocketling, MIT.
//
// The creature's picture: the ray-march pass writes colour and an aux buffer (ids, distances to the
// figures) into a two-target G-buffer, the composite inks it into the LCD's picture. Upstream renders
// two ShaderMaterials on a full-screen triangle with WebGLRenderer; here they are NodeMaterials whose
// fragment nodes call the WGSL in shaders.ts, drawn with three's QuadMesh. The picture target keeps
// mip levels (the LCD samples it with explicit gradients, as upstream's copy pass gave it).
import {
  ClampToEdgeWrapping, Color, LinearFilter, LinearMipmapLinearFilter, Matrix3, Matrix4, NearestFilter, NodeMaterial,
  QuadMesh, RenderTarget, RGBAFormat, SRGBColorSpace, UnsignedByteType, Vector3, Vector4, type WebGPURenderer,
} from 'three/webgpu';
import { outputStruct, screenCoordinate, texture, uniform, vec4 } from 'three/tsl';
import { wgsl, code } from '../device/tsl';
import { AUX_ENTRY, COMPOSITE, MARCH, MARCH_ENTRY } from './shaders';
import { CAM, groundY, PALETTE, PEBBLE_C, project, RES, srgbToLinear } from './world';
import { neutralPose, neutralProps } from './pose';
import { COMP_FIELDS, MARCH_FIELDS, RawPasses } from './raw';
import type { Pose, Props, ShellPiece } from './pose';

export function allFinite(o: unknown): boolean {
  if (typeof o === 'number') return Number.isFinite(o);
  if (Array.isArray(o)) return o.every(allFinite);
  if (o && typeof o === 'object') return Object.values(o).every(allFinite);
  return true;
}

type U = { value: any };

export class PetView {
  readonly target: RenderTarget;
  private readonly gbuf: RenderTarget;
  private readonly march: NodeMaterial;
  private readonly comp: NodeMaterial;
  private readonly fillMat: NodeMaterial;
  private readonly q1: QuadMesh;
  private readonly q2: QuadMesh;
  private readonly q3: QuadMesh;
  private readonly u1: Record<string, U>;
  private readonly u2: Record<string, U>;
  private readonly fillCol = uniform(new Color());
  drawn = false;

  constructor() {
    this.target = new RenderTarget(RES, RES, {
      type: UnsignedByteType, format: RGBAFormat, colorSpace: SRGBColorSpace,
      minFilter: LinearMipmapLinearFilter, magFilter: LinearFilter, generateMipmaps: true,
      wrapS: ClampToEdgeWrapping, wrapT: ClampToEdgeWrapping, depthBuffer: false, stencilBuffer: false,
    });
    this.target.texture.name = 'pocketling-lcd';
    this.target.texture.anisotropy = 4;
    // four levels (480 to 60 texels) are all the LCD samples, even on a 1x display: three takes the
    // count from `mipmaps` and generates those, three passes a picture instead of eight
    this.target.texture.mipmaps = [0, 1, 2, 3].map((l) => ({ width: RES >> l, height: RES >> l, data: null })) as unknown as typeof this.target.texture.mipmaps;
    this.gbuf = new RenderTarget(RES, RES, {
      count: 2, type: UnsignedByteType, format: RGBAFormat,
      minFilter: NearestFilter, magFilter: NearestFilter, generateMipmaps: false, depthBuffer: false, stencilBuffer: false,
    });

    const v4 = () => uniform(new Vector4());
    const v3 = () => uniform(new Vector3());
    this.u1 = {
      uNight: uniform(0),
      uCreInv: uniform(new Matrix4()), uCreBound: v4(), uBody: v4(),
      uHornL: v3(), uHornR: v3(), uArmL: v3(), uArmR: v3(), uTailDir: v3(),
      uFootL: v4(), uFootR: v4(), uEye: v4(), uEye2: v4(), uMouth: v4(), uFace: v4(), uEgg: v4(),
      uShadow: v4(), uBerry: v4(), uBerryB: v4(), uBall: v4(), uBallRot: uniform(new Matrix3()),
      uNear0: v4(), uNear1: v4(), uNear2: v4(), uNear3: v4(), uNear4: v4(),
      uCapInv: uniform(new Matrix4()), uCupInv: uniform(new Matrix4()), uShell: v4(), uShellBound: v4(),
    };
    this.u2 = {
      uNight: uniform(0), uHeart0: v4(), uHeart1: v4(), uHeart2: v4(),
      uBubble: v4(), uDizzy: v4(), uBurst: v4(),
    };
    const u = this.u1 as Record<string, any>, w = this.u2 as Record<string, any>;

    const marchLib = code(MARCH);
    const marchFn = wgsl(MARCH_ENTRY, [marchLib]);
    const auxFn = wgsl(AUX_ENTRY, [marchLib]);
    const col = marchFn({
      pos: screenCoordinate, night: u.uNight, creInv: u.uCreInv, creBound: u.uCreBound, body: u.uBody,
      hornL: u.uHornL, hornR: u.uHornR, armL: u.uArmL, armR: u.uArmR, tailDir: u.uTailDir, footL: u.uFootL,
      footR: u.uFootR, eye: u.uEye, eye2: u.uEye2, mouth: u.uMouth, face: u.uFace, egg: u.uEgg, shadow: u.uShadow,
      berry: u.uBerry, berryB: u.uBerryB, ball: u.uBall, ballRot: u.uBallRot, near0: u.uNear0, near1: u.uNear1,
      near2: u.uNear2, near3: u.uNear3, near4: u.uNear4, capInv: u.uCapInv, cupInv: u.uCupInv, shell: u.uShell,
      shellBound: u.uShellBound,
    }).toVar('pkMarchCol');
    this.march = new NodeMaterial();
    this.march.fragmentNode = outputStruct(col, auxFn({ col }));

    const compFn = wgsl(COMPOSITE.replace(/[\s\S]*?(?=fn pk_composite)/, ''), [code(COMPOSITE.slice(0, COMPOSITE.indexOf('fn pk_composite')))]);
    this.comp = new NodeMaterial();
    this.comp.fragmentNode = compFn({
      pos: screenCoordinate, tCol: texture(this.gbuf.textures[0]), tAux: texture(this.gbuf.textures[1]), night: w.uNight,
      heart0: w.uHeart0, heart1: w.uHeart1, heart2: w.uHeart2, uBubble: w.uBubble, uDizzy: w.uDizzy, uBurst: w.uBurst,
    });
    this.fillMat = new NodeMaterial();
    this.fillMat.fragmentNode = vec4(this.fillCol, 1);
    for (const m of [this.march, this.comp, this.fillMat]) { m.depthTest = false; m.depthWrite = false; m.toneMapped = false; }
    this.q1 = new QuadMesh(this.march);
    this.q2 = new QuadMesh(this.comp);
    this.q3 = new QuadMesh(this.fillMat);
  }

  private readonly m4 = new Matrix4();
  private readonly m4b = new Matrix4();
  private readonly m4c = new Matrix4();
  private readonly tmp = new Vector3();
  private readonly pr = { x: 0, y: 0, depth: 0 };

  invalidate() { this.keyNow.length = 0; this.drawn = false; }

  setPose(p: Pose, props: Props, night: boolean): boolean {
    if (!allFinite(p) || !allFinite(props)) return false;
    if (this.load(p, props, night)) return this.changed();
    this.load(neutralPose(), neutralProps(), night);
    return this.changed();
  }

  /** the picture changes when a uniform does (to the precision upstream's key string compared at):
   *  compared as numbers here, without building that string every tick */
  private changed(): boolean {
    const k = this.keyNow;
    let n = 0, diff = k.length === 0;
    const put = (v: number, q: number) => {
      const x = Math.round(v * q);
      if (n >= k.length) { k.push(x); diff = true; } else if (k[n] !== x) { k[n] = x; diff = true; }
      n++;
    };
    for (const v of this.values() as any[]) {
      if (typeof v === 'number') put(v, 1e4);
      else if (v && 'elements' in v) for (const e of v.elements as number[]) put(e, 1e4);
      else if (v && 'w' in v) { put(v.x, 1e3); put(v.y, 1e3); put(v.z, 1e3); put(v.w, 1e3); }
      else if (v && 'z' in v) { put(v.x, 1e4); put(v.y, 1e4); put(v.z, 1e4); }
    }
    if (!diff && this.drawn) return false;
    return true;
  }
  private readonly keyNow: number[] = [];

  private load(p: Pose, props: Props, night: boolean): boolean {
    const u = this.u1, w = this.u2;
    const gy = groundY(p.x, p.z);
    this.m4.makeTranslation(p.x, gy + p.hop, p.z)
      .multiply(this.m4b.makeRotationY(p.yaw))
      .multiply(this.m4b.makeRotationX(p.pitch))
      .multiply(this.m4b.makeRotationZ(-p.roll))
      .multiply(this.m4b.makeScale(p.scale, p.scale, p.scale));
    (u.uCreInv.value as Matrix4).copy(this.m4).invert();
    const c = this.tmp.set(0, 0.36 * p.sq, 0).applyMatrix4(this.m4);
    (u.uCreBound.value as Vector4).set(c.x, c.y, c.z, 0.53 * Math.max(p.sq, 1 / Math.sqrt(p.sq)) * p.scale);
    (u.uBody.value as Vector4).set(p.sq, p.scale, 0, 0);
    const horn = (v: Vector3, a: number) => v.set(Math.sin(a), Math.cos(a), 0.1).normalize();
    const arm = (v: Vector3, raise: number, swing: number) => v.set(Math.cos(raise - 0.6), Math.sin(raise - 0.6), 0.08 + swing).normalize();
    horn(u.uHornL.value as Vector3, p.hornL);
    horn(u.uHornR.value as Vector3, p.hornR);
    arm(u.uArmL.value as Vector3, p.armL, p.swingL);
    arm(u.uArmR.value as Vector3, p.armR, p.swingR);
    (u.uTailDir.value as Vector3).set(Math.sin(p.tail) * 0.9, 0.95 + p.tailLift, -1).normalize();
    (u.uFootL.value as Vector4).set(p.footL[0], p.footL[1], Math.cos(p.footL[2]), Math.sin(p.footL[2]));
    (u.uFootR.value as Vector4).set(p.footR[0], p.footR[1], Math.cos(p.footR[2]), Math.sin(p.footR[2]));
    (u.uEye.value as Vector4).set(p.eyeOpen, p.eyeMode, p.gazeX, p.gazeY);
    (u.uEye2.value as Vector4).set(p.lid, p.eyeSize, p.spin, 0);
    (u.uMouth.value as Vector4).set(p.mouthOpen, p.mouthCurve, p.mouthWide, p.tongue);
    (u.uFace.value as Vector4).set(p.blush, 0, 0, 0);
    (u.uEgg.value as Vector4).set(props.egg > 0 ? 1 : 0, Math.max(0, props.egg - 1), 0, 0);
    const shrink = Math.max(0.45, 1 - p.hop * 2.2);
    const sw = (props.egg > 0 ? 0.72 : 1) / Math.sqrt(p.sq);
    (u.uShadow.value as Vector4).set(p.x + 0.05, p.z - 0.03, 0.36 * shrink * sw * p.scale, 0.31 * shrink * sw * p.scale);

    const sh = props.shell;
    (u.uShell.value as Vector4).set(sh.on ? 1 : 0, sh.s, 0, 0);
    const piece = (pc: ShellPiece, inv: Matrix4, cy: number) => {
      this.m4c.makeTranslation(pc.x, pc.y, pc.z)
        .multiply(this.m4b.makeRotationZ(pc.rz))
        .multiply(this.m4b.makeRotationX(pc.rx))
        .multiply(this.m4b.makeScale(sh.s, sh.s, sh.s))
        .multiply(this.m4b.makeTranslation(-pc.px, -pc.py, 0));
      inv.copy(this.m4c).invert();
      return new Vector3(0, cy, 0).applyMatrix4(this.m4c);
    };
    const ca = piece(sh.cap, u.uCapInv.value as Matrix4, 0.42), cu = piece(sh.cup, u.uCupInv.value as Matrix4, 0.18);
    const sc = ca.clone().add(cu).multiplyScalar(0.5);
    (u.uShellBound.value as Vector4).set(sc.x, sc.y, sc.z, sh.on ? ca.distanceTo(cu) * 0.5 + 0.3 * sh.s : 0);

    const b = props.berry;
    (u.uBerry.value as Vector4).set(b.x, b.y, b.z, b.on ? b.scale : 0);
    (u.uBerryB.value as Vector4).set(b.bites, b.sq, b.biteYaw, 0);
    const ba = props.ball;
    (u.uBall.value as Vector4).set(ba.x, ba.y, ba.z, ba.on ? ba.r : 0);
    (u.uBallRot.value as Matrix3).fromArray(ba.rot);
    u.uNight.value = w.uNight.value = night ? 1 : 0;

    const near = [u.uNear0, u.uNear1, u.uNear2, u.uNear3, u.uNear4].map((n) => n.value as Vector4);
    const circle = (i: number, x: number, y: number, z: number, r: number, on: boolean) => {
      if (!on) { near[i].set(-1e4, -1e4, 0, 0); return; }
      project(this.tmp.set(x, y, z), this.pr);
      near[i].set(this.pr.x, this.pr.y, r / (this.pr.depth * CAM.pix) + 8, 0);
    };
    const cb = u.uCreBound.value as Vector4;
    circle(0, cb.x, cb.y, cb.z, cb.w + 0.04, true);
    circle(1, b.x, b.y + 0.08 * b.scale, b.z, 0.15 * b.scale, b.on);
    circle(2, ba.x, ba.y, ba.z, ba.r, ba.on);
    circle(3, PEBBLE_C.x, PEBBLE_C.y, PEBBLE_C.z, 0.09, true);
    const shb = u.uShellBound.value as Vector4;
    circle(4, shb.x, shb.y, shb.z, shb.w, sh.on);

    const pr = this.pr;
    const hearts = [w.uHeart0, w.uHeart1, w.uHeart2].map((n) => n.value as Vector4);
    props.hearts.forEach((h, i) => {
      if (!h.on) { hearts[i].set(0, 0, 0, 0); return; }
      project(this.tmp.set(h.x, h.y, h.z), pr);
      hearts[i].set(pr.x, pr.y, h.size / (pr.depth * CAM.pix), 1);
    });
    if (props.bubble > 0) {
      const nose = this.tmp.set(0.03, (0.34 + 0.0) * p.sq + 0.0, 0.31).applyMatrix4(this.m4);
      project(nose, pr);
      const rpx = props.bubble / (pr.depth * CAM.pix);
      (w.uBubble.value as Vector4).set(pr.x + rpx * 0.75, pr.y - rpx * 0.15, rpx, props.bubblePop);
    } else (w.uBubble.value as Vector4).set(0, 0, 0, 0);
    if (props.dizzy > 0) {
      const top = this.tmp.set(0, 0.66 * p.sq, 0).applyMatrix4(this.m4);
      project(top, pr);
      (w.uDizzy.value as Vector4).set(pr.x, pr.y, 0.27 / (pr.depth * CAM.pix), props.dizzy);
    } else (w.uDizzy.value as Vector4).set(0, 0, 0, 0);
    if (props.burst.age >= 0) {
      const c = this.tmp.set(props.burst.x, props.burst.y, props.burst.z);
      project(c, pr);
      (w.uBurst.value as Vector4).set(pr.x, pr.y, 0.01 / (pr.depth * CAM.pix), props.burst.age);
    } else (w.uBurst.value as Vector4).set(0, 0, 0, -1);

    return this.uniformsFinite();
  }

  private values(): unknown[] {
    const out: unknown[] = [];
    for (const u of [this.u1, this.u2]) for (const k in u) out.push(u[k].value);
    return out;
  }

  private uniformsFinite(): boolean {
    const ok = (n: number) => Number.isFinite(n);
    for (const v of this.values() as any[]) {
      if (typeof v === 'number') { if (!ok(v)) return false; }
      else if (v && 'elements' in v) { if (!(v.elements as number[]).every(ok)) return false; }
      else if (v && 'x' in v) { if (![v.x, v.y, v.z, v.w ?? 0].every(ok)) return false; }
    }
    return true;
  }

  fill(renderer: WebGPURenderer, night: boolean) {
    this.fullNext = true;
    const c = PALETTE.paper[night ? 2 : 0];
    (this.fillCol.value as Color).setRGB(srgbToLinear(c[0]), srgbToLinear(c[1]), srgbToLinear(c[2]));
    this.pass(renderer, () => {
      renderer.setRenderTarget(this.target);
      this.q3.render(renderer);
    });
  }

  /** the creature's passes as plain WebGPU (raw.ts), once three has made the picture's texture;
   *  null: three's node-material passes below (also the fallback if the raw ones cannot start) */
  private raw: RawPasses | null = null;
  private rawTried = false;
  /** --three-passes (tests): the node-material passes, to compare with */
  threePasses = false;

  /** the next raw picture redraws everything (after a fill, the night's palette, a start) */
  private fullNext = true;
  private lastNight = -1;

  /** where this picture can differ from a still scene (GL pixels x0, y0, x1, y1; null: anywhere):
   *  the figures' own circles (the march looks for a figure only inside them), the creature's ground
   *  shadow, the berry's and the ball's shadows, the hearts, the bubble and the dizzy stars */
  private region(): number[] | null {
    const u = this.u1 as Record<string, any>, w = this.u2 as Record<string, any>;
    const night = u.uNight.value;
    if (night !== this.lastNight) { this.lastNight = night; return null; }
    if (u.uEgg.value.x > 0.5 || u.uShell.value.x > 0.5 || w.uBurst.value.w >= 0) return null;
    const r = [Infinity, Infinity, -Infinity, -Infinity];
    const box = (x0: number, y0: number, x1: number, y1: number) => { r[0] = Math.min(r[0], x0); r[1] = Math.min(r[1], y0); r[2] = Math.max(r[2], x1); r[3] = Math.max(r[3], y1); };
    const circle = (x: number, y: number, rad: number) => box(x - rad, y - rad, x + rad, y + rad);
    const n = [u.uNear0, u.uNear1, u.uNear2, u.uNear4].map((v) => v.value as Vector4);
    circle(n[0].x, n[0].y, n[0].z);
    // the berry's and the ball's shadows lie a little beside and below them
    if (n[1].z > 0) circle(n[1].x, n[1].y, n[1].z * 1.6);
    if (n[2].z > 0) circle(n[2].x, n[2].y, n[2].z * 1.6);
    if (n[3].z > 0) circle(n[3].x, n[3].y, n[3].z);
    const sh = u.uShadow.value as Vector4;
    for (const [dx, dz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      const x = sh.x + dx * sh.z, z = sh.y + dz * sh.w;
      project(this.tmp.set(x, groundY(x, z), z), this.pr);
      circle(this.pr.x, this.pr.y, 3);
    }
    for (const h of [w.uHeart0, w.uHeart1, w.uHeart2].map((v) => v.value as Vector4)) if (h.w > 0.5) circle(h.x, h.y, h.z * 1.7 + 3);
    const b = w.uBubble.value as Vector4;
    if (b.z > 0.5) circle(b.x, b.y, b.z * 1.3 + 4);
    const dz = w.uDizzy.value as Vector4;
    if (dz.w > 0) circle(dz.x, dz.y, dz.z + 12);
    return [r[0] - 3, r[1] - 3, r[2] + 3, r[3] + 3];
  }

  private pack(out: Float32Array, fields: readonly string[], u: Record<string, U>) {
    let o = 0;
    for (const f of fields) {
      const name = f.split(':')[0];
      const v = u['u' + name[0].toUpperCase() + name.slice(1)].value as any;
      if (typeof v === 'number') { out[o] = v; out[o + 1] = out[o + 2] = out[o + 3] = 0; o += 4; }
      else if (v.isMatrix4) { out.set(v.elements, o); o += 16; }
      else if (v.isMatrix3) { const e = v.elements; for (let c = 0; c < 3; c++) { out[o] = e[c * 3]; out[o + 1] = e[c * 3 + 1]; out[o + 2] = e[c * 3 + 2]; out[o + 3] = 0; o += 4; } }
      else { out[o] = v.x; out[o + 1] = v.y; out[o + 2] = v.z; out[o + 3] = v.w ?? 0; o += 4; }
    }
  }

  draw(renderer: WebGPURenderer) {
    if (!this.rawTried && !this.threePasses) {
      this.rawTried = true;
      try { this.raw = new RawPasses(renderer, this.target); } catch (e) { console.warn(`pocketling: three's passes for the creature (${(e as Error).message})`); }
    }
    if (this.raw && !this.threePasses) {
      this.pack(this.raw.marchData, MARCH_FIELDS, this.u1);
      this.pack(this.raw.compData, COMP_FIELDS, this.u2);
      const region = this.fullNext ? null : this.region();
      this.fullNext = false;
      this.raw.draw(region);
      this.drawn = true;
      return;
    }
    this.pass(renderer, () => {
      renderer.setRenderTarget(this.gbuf);
      this.q1.render(renderer);
      renderer.setRenderTarget(this.target);
      this.q2.render(renderer);
    });
    this.drawn = true;
  }

  private pass(renderer: WebGPURenderer, body: () => void) {
    const prevTarget = renderer.getRenderTarget();
    const prevAuto = renderer.autoClear;
    renderer.autoClear = false;
    try {
      body();
    } finally {
      renderer.setRenderTarget(prevTarget);
      renderer.autoClear = prevAuto;
    }
  }

  dispose() {
    this.raw?.dispose();
    this.target.dispose();
    this.gbuf.dispose();
    this.march.dispose();
    this.comp.dispose();
    this.fillMat.dispose();
  }
}
