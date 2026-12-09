// The pictures on the walls: frames, mats and soft contact shadows (merged per room), and each
// picture's own quad, drawn by one shared material that reads its texture, UV rectangle and fade
// per object (one shader for every picture, whatever its tier). Pictures stream in tiers by
// proximity: every hung photo from one small atlas at once, then 640 px copies for what is near or
// visible, 1600 px for what you stand in front of, and the full picture (from iCloud if need be)
// for the one you step up to. Each tier crossfades in; uploads are budgeted per frame; textures far
// away are released.
import * as THREE from "three/webgpu";
import {
  texture, uv, uniform, vec2, vec3, float, mix, positionWorld, normalWorld, cameraPosition, reflect, normalize, select,
  smoothstep, abs, max, min, floor, attribute, length, pow, dot,
} from "three/tsl";
import { S, H_GAL, H_ATR, SKY_HALF, LAY_HALF, SKY_DEPTH, type Plan } from "./plan.ts";
import type { Placement } from "./hang.ts";
import type { Source, Picture } from "./source.ts";
import { irradianceCPU, LIGHT } from "./light.ts";

type N = any;

export interface Hung {
  p: Placement;
  mesh: THREE.Mesh;
  /** the tier on screen (0 atlas … 3 full) and the one wanted */
  tier: number;
  want: number;
  loading: number;
  tex: (THREE.Texture | null)[];
  rect0: THREE.Vector4;
  /** last time it was wanted above tier 0 (for eviction) */
  seen: number;
  /** iCloud download of the tier being loaded, 0..1 (-1: none reported) */
  progress: number;
  /** distance to the camera (updated each pass) */
  dist: number;
  visible: boolean;
  normal: THREE.Vector3;
  center: THREE.Vector3;
}

const placeholder = () => {
  const t = new THREE.DataTexture(new Uint8Array([200, 196, 188, 255]), 1, 1);
  t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  return t;
};
const PLACEHOLDER = placeholder();

/** One material for every picture (and placard): per-object texture A → B crossfade, UV rects, exposure. */
export function pictureMaterial(glass: boolean): THREE.Material {
  const m = new THREE.MeshBasicNodeMaterial();
  const rectA = uniform(new THREE.Vector4(0, 0, 1, 1)).onObjectUpdate(({ object }: any) => object.userData.rectA);
  const rectB = uniform(new THREE.Vector4(0, 0, 1, 1)).onObjectUpdate(({ object }: any) => object.userData.rectB);
  const fade = uniform(0).onObjectUpdate(({ object }: any) => object.userData.fade);
  const bright = uniform(1).onObjectUpdate(({ object }: any) => object.userData.bright);
  // two bindings, always: three merges texture uniforms that hold the same texture when the shader
  // is built (A and B both the atlas page, say), and B would then sample A's texture with B's
  // rectangle (a whole atlas page in the frame mid-fade)
  const tA = texture(placeholder(), uv().mul(rectA.zw).add(rectA.xy)).onObjectUpdate(({ object }: any) => object.userData.texA ?? PLACEHOLDER);
  const tB = texture(placeholder(), uv().mul(rectB.zw).add(rectB.xy)).onObjectUpdate(({ object }: any) => object.userData.texB ?? PLACEHOLDER);
  (tA as any).mergeable = false;
  (tB as any).mergeable = false;
  let col: N = mix(tA.rgb, tB.rgb, fade).mul(bright);
  if (glass) {
    // the glazing: the room's light rectangle mirrored in it (exact for a flat pane), Schlick fresnel
    const p = positionWorld;
    const v = normalize(p.sub(cameraPosition));
    const r = reflect(v, normalWorld);
    const cell = floor(p.xz.div(S));
    const atr = cell.x.greaterThanEqual(1).and(cell.x.lessThanEqual(2)).and(cell.y.greaterThanEqual(1)).and(cell.y.lessThanEqual(2));
    const c = select(atr, vec2(2 * S), cell.add(0.5).mul(S));
    const half = select(atr, float(SKY_HALF), float(LAY_HALF));
    const h = select(atr, float(H_ATR + SKY_DEPTH), float(H_GAL + 0.4));
    const t = h.sub(p.y).div(max(r.y, 0.001));
    const hit = p.xz.add(r.xz.mul(t)).sub(c);
    const inside = smoothstep(0.1, -0.1, max(abs(hit.x), abs(hit.y)).sub(half)).mul(select(r.y.greaterThan(0), float(1), float(0)));
    const cosT = abs(dot(v, normalWorld));
    const fres = float(0.04).add(float(0.96).mul(pow(float(1).sub(cosT), 5)));
    const light = select(atr, vec3(LIGHT.sky.r, LIGHT.sky.g, LIGHT.sky.b).mul(1.6), vec3(LIGHT.lay.r, LIGHT.lay.g, LIGHT.lay.b));
    col = col.add(light.mul(inside).mul(fres).mul(0.55));
  }
  m.colorNode = col;
  return m;
}

/** soft shadows behind the frames: the light comes from above, so they fall a little low */
function shadowMaterial(): THREE.Material {
  const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
  m.polygonOffset = true;
  m.polygonOffsetFactor = -1;
  m.polygonOffsetUnits = -4;
  const local = attribute("local", "vec2");
  const half = attribute("half", "vec2");
  const q = abs(local.sub(vec2(0, -0.03))).sub(half);
  const d = length(max(q, 0)).add(min(max(q.x, q.y), 0));
  m.colorNode = vec3(0.0, 0.0, 0.0);
  m.opacityNode = float(0.5).mul(smoothstep(0.1, -0.01, d));
  return m;
}

const FRAME_DARK = new THREE.Color("#262220");
const FRAME_OAK = new THREE.Color("#9a7048");
const MAT = new THREE.Color("#f3f1ec");

export class Pictures {
  readonly group = new THREE.Group();
  hung: Hung[] = [];
  private byRoom = new Map<number, { frames: THREE.Mesh; shadows: THREE.Mesh; pics: Hung[] }>();
  readonly material = pictureMaterial(true);
  private shadowMat = shadowMaterial();
  private inflight = 0;
  private ready: { h: Hung; tier: number; tex: THREE.Texture }[] = [];
  private quad = new THREE.PlaneGeometry(1, 1);
  /** screen pixels (long side), for the full tier's size */
  screenPx = 2880;
  onChange: () => void = () => {};
  /** set while an upload or a fade is under way */
  busy = false;

  constructor(public src: Source, readonly building: Plan, private frameMat: THREE.Material) {
    this.group.name = "pictures";
  }

  /** (Re)hang a room. */
  hang(room: number, placements: Placement[]) {
    const old = this.byRoom.get(room);
    if (old) {
      this.group.remove(old.frames, old.shadows);
      old.frames.geometry.dispose();
      old.shadows.geometry.dispose();
      for (const h of old.pics) { this.group.remove(h.mesh); this.release(h, 0); }
      this.hung = this.hung.filter((h) => h.p.room !== room);
    }
    const pos: number[] = [], nor: number[] = [], col: number[] = [];
    const spos: number[] = [], sloc: number[] = [], shalf: number[] = [];
    const pics: Hung[] = [];
    for (const p of placements) {
      const w = p.wall;
      const ow = p.w + 2 * (p.mat + p.frame), oh = p.h + 2 * (p.mat + p.frame);
      const depth = p.hero ? 0.06 : 0.045;
      const fc = p.hero || p.feature ? FRAME_OAK : FRAME_DARK;
      // wall-local (t along, y up, d out) to world
      const W = (t: number, y: number, d: number) => [w.x0 + w.dx * t + w.nx * d, y, w.z0 + w.dz * t + w.nz * d];
      const box = (t0: number, t1: number, y0: number, y1: number, d0: number, d1: number, c: THREE.Color) => {
        const a = W(t0, y0, d0), b = W(t1, y1, d1);
        boxInto(pos, nor, col, Math.min(a[0], b[0]), y0, Math.min(a[2], b[2]), Math.max(a[0], b[0]), y1, Math.max(a[2], b[2]), c);
      };
      const t0 = p.t - ow / 2, t1 = p.t + ow / 2, y0 = p.y - oh / 2, y1 = p.y + oh / 2, f = p.frame;
      box(t0, t1, y1 - f, y1, 0, depth, fc);
      box(t0, t1, y0, y0 + f, 0, depth, fc);
      box(t0, t0 + f, y0 + f, y1 - f, 0, depth, fc);
      box(t1 - f, t1, y0 + f, y1 - f, 0, depth, fc);
      // the mat, a little behind the frame's face
      const m0 = W(t0 + f, 0, depth - 0.015), m1 = W(t1 - f, 0, depth - 0.015);
      quadInto(pos, nor, col, [m0[0], y0 + f, m0[2]], [m1[0], y0 + f, m1[2]], [m1[0], y1 - f, m1[2]], [m0[0], y1 - f, m0[2]], [w.nx, 0, w.nz], MAT);
      // its shadow on the wall
      const sp = 0.12;
      const a = W(t0 - sp, 0, 0.002), b = W(t1 + sp, 0, 0.002);
      const sy0 = y0 - sp - 0.03, sy1 = y1 + sp;
      const corners = [[a, sy0, -ow / 2 - sp, -oh / 2 - sp - 0.03], [b, sy0, ow / 2 + sp, -oh / 2 - sp - 0.03], [b, sy1, ow / 2 + sp, oh / 2 + sp], [a, sy1, -ow / 2 - sp, oh / 2 + sp]] as const;
      for (const k of [0, 1, 2, 0, 2, 3]) {
        const [cw, cy, lx, ly] = corners[k];
        spos.push(cw[0], cy, cw[2]);
        sloc.push(lx, ly + (p.y - (sy0 + sy1) / 2) * 0);
        shalf.push(ow / 2, oh / 2);
      }

      // the picture itself
      const mesh = new THREE.Mesh(this.quad, this.material);
      const c = W(p.t, p.y, depth - 0.011);
      mesh.position.set(c[0], p.y, c[2]);
      mesh.rotation.y = Math.atan2(w.nx, w.nz);
      mesh.scale.set(p.w, p.h, 1);
      mesh.updateMatrix();
      mesh.matrixAutoUpdate = false;
      const center = new THREE.Vector3(c[0], p.y, c[2]);
      const normal = new THREE.Vector3(w.nx, 0, w.nz);
      // exposure: the light where it hangs, as a print under the room's light would take it
      const e = irradianceCPU(center, normal);
      mesh.userData = { texA: PLACEHOLDER, texB: PLACEHOLDER, rectA: new THREE.Vector4(0, 0, 1, 1), rectB: new THREE.Vector4(0, 0, 1, 1), fade: 0, bright: Math.min(1.15, 0.5 + e * 0.42), hung: null as Hung | null };
      const h: Hung = { p, mesh, tier: -1, want: 0, loading: 0, tex: [null, null, null, null], rect0: new THREE.Vector4(0, 0, 1, 1), seen: 0, dist: 1e9, visible: false, normal, center, progress: -1 };
      mesh.userData.hung = h;
      this.group.add(mesh);
      pics.push(h);
    }
    const frames = new THREE.Mesh(geometry(pos, nor, col), this.frameMat);
    frames.matrixAutoUpdate = false;
    const sg = new THREE.BufferGeometry();
    sg.setAttribute("position", new THREE.Float32BufferAttribute(spos, 3));
    sg.setAttribute("local", new THREE.Float32BufferAttribute(sloc, 2));
    sg.setAttribute("half", new THREE.Float32BufferAttribute(shalf, 2));
    sg.computeBoundingSphere();
    const shadows = new THREE.Mesh(sg, this.shadowMat);
    shadows.matrixAutoUpdate = false;
    shadows.renderOrder = 1;
    this.group.add(frames, shadows);
    this.byRoom.set(room, { frames, shadows, pics });
    this.hung.push(...pics);
    for (const h of pics) this.useAtlasIfListed(h);
    return pics;
  }

  /** each photo's tier-0 picture: which atlas page, and its rectangle there (flipY UVs) */
  private atlasOf = new Map<number, { tex: THREE.Texture; rect: THREE.Vector4 }>();
  private pages: { tex: THREE.Texture; indices: number[] }[] = [];

  /**
   * Tier 0: small pictures of every hung photo, from atlas pages (aspect-fit cells). The first
   * call makes one page for everything; later ones (a room re-hung) a small page for just the new
   * photos, uploaded at once (it is small). Pages nobody uses any more are released.
   */
  async loadAtlas() {
    const list = [...new Set(this.hung.map((h) => h.p.index))].filter((i) => !this.atlasOf.has(i));
    if (list.length) {
      const cell = 128, cols = Math.min(32, Math.ceil(Math.sqrt(list.length)));
      const a = await this.src.atlas(list, cell, cols);
      const tex = makeTexture(a.image, true);
      this.renderer?.initTexture(tex);
      const img = a.image as Picture;
      const px = 1.0 / img.width, py = 1.0 / img.height;
      list.forEach((i, k) => {
        if (a.missing.has(k)) return;
        const [u0, v0, u1, v1] = a.uv(k);
        // the picture inside its square cell (aspect fit), pulled in half a texel against bleeding
        const aspect = this.src.width[i] / this.src.height[i];
        const iw = (u1 - u0) * (aspect >= 1 ? 1 : aspect), ih = (v1 - v0) * (aspect >= 1 ? 1 / aspect : 1);
        const cu = (u0 + u1) / 2, cv = (v0 + v1) / 2;
        const ru0 = cu - iw / 2 + px, ru1 = cu + iw / 2 - px, rv0 = cv - ih / 2 + py, rv1 = cv + ih / 2 - py;
        this.atlasOf.set(i, { tex, rect: new THREE.Vector4(ru0, 1 - rv1, ru1 - ru0, rv1 - rv0) });
      });
      this.pages.push({ tex, indices: list });
    }
    for (const h of this.hung) this.useAtlasIfListed(h);
    // pages none of whose photos hang any more
    const hungNow = new Set(this.hung.map((h) => h.p.index));
    this.pages = this.pages.filter((pg) => {
      if (pg.indices.some((i) => hungNow.has(i))) return true;
      for (const i of pg.indices) this.atlasOf.delete(i);
      pg.tex.dispose();
      return false;
    });
    this.onChange();
  }

  /** the tier-0 texture of a picture (its atlas page, or the placeholder) */
  private atlasTex(h: Hung): THREE.Texture { return this.atlasOf.get(h.p.index)?.tex ?? PLACEHOLDER; }

  /** Show the best picture `h` still holds (a tier's own texture, else its atlas cell), at once. */
  private showBest(h: Hung) {
    let k = 3;
    while (k > 0 && !h.tex[k]) k--;
    const tex = k > 0 ? h.tex[k]! : this.atlasTex(h);
    const rect = k > 0 ? fullRect(h, tex) : h.rect0;
    const ud = h.mesh.userData;
    ud.texA = tex; ud.rectA = rect; ud.texB = tex; ud.rectB = rect; ud.fade = 0;
    h.tier = k > 0 ? k : this.atlasOf.has(h.p.index) ? 0 : -1;
  }

  private useAtlasIfListed(h: Hung) {
    const e = this.atlasOf.get(h.p.index);
    if (!e) return;
    h.rect0.copy(e.rect);
    if (h.tier <= 0) {
      const ud = h.mesh.userData;
      ud.texA = e.tex; ud.rectA = h.rect0; ud.texB = e.tex; ud.rectB = h.rect0; ud.fade = 0;
      h.tier = 0;
    }
  }

  /** Which tier each picture wants, from where the camera is and what it can see. */
  want(cam: THREE.Vector3, dir: THREE.Vector3, visibleRooms: Set<number>, focus: Hung | null, now: number) {
    for (const h of this.hung) {
      const dx = h.center.x - cam.x, dz = h.center.z - cam.z, dy = h.center.y - cam.y;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      h.dist = d;
      h.visible = visibleRooms.has(h.p.room);
      // in front of it, and roughly looked at
      const facing = -(dx * h.normal.x + dz * h.normal.z) / Math.max(d, 1e-3);
      const look = (dx * dir.x + dy * dir.y + dz * dir.z) / Math.max(d, 1e-3);
      let want = 0;
      const size = Math.max(h.p.w, h.p.h);
      if (h.visible && d < 16 + size * 3) want = 1;
      if (h.visible && facing > 0.25 && d < 3.2 + size * 1.6 && look > 0.55) want = 2;
      if (h === focus) want = 3;
      h.want = want;
      if (want > 0) h.seen = now;
    }
  }

  /** Fetch what is wanted (a few at a time, nearest first); keep memory bounded. */
  pump(now: number) {
    const MAX_INFLIGHT = 3;
    if (this.inflight < MAX_INFLIGHT) {
      const todo = this.hung.filter((h) => h.want > Math.max(h.tier, 0) && !h.loading && !h.tex[h.want])
        .sort((a, b) => b.want - a.want || a.dist - b.dist);
      for (const h of todo) {
        if (this.inflight >= MAX_INFLIGHT) break;
        // the full picture is only for the focused one; tiers below come first
        const tier = h.want === 3 ? 3 : h.want;
        this.fetch(h, tier);
      }
    }
    // bounded memory: drop tiers nobody has wanted for a while, oldest first
    const LIMIT = [0, 44, 8, 1];
    for (let tier = 1; tier <= 3; tier++) {
      const holding = this.hung.filter((h) => h.tex[tier]);
      if (holding.length <= LIMIT[tier]) continue;
      holding.sort((a, b) => (a.want >= tier ? 1 : 0) - (b.want >= tier ? 1 : 0) || a.seen - b.seen || b.dist - a.dist);
      for (const h of holding.slice(0, holding.length - LIMIT[tier])) if (h.want < tier) this.release(h, tier);
    }
  }

  private fetch(h: Hung, tier: number) {
    const size = tier === 1 ? 640 : tier === 2 ? 1600 : Math.min(4096, Math.max(1600, Math.round(this.screenPx * 1.2)));
    h.loading = tier;
    this.inflight++;
    const i = h.p.index;
    // walking past and standing in front show what the Mac keeps (the original, or the local
    // preview, ~768 px, when the original lives in iCloud: instant either way); only stepping up
    // to a picture fetches it whole from iCloud, with progress
    h.progress = -1;
    const progress = tier === 3 ? (f: number) => { h.progress = f; this.onChange(); } : undefined;
    this.src.image(i, size, tier === 3, progress).then((img) => {
      const tex = makeTexture(img, tier < 3);
      this.ready.push({ h, tier, tex });
    }).catch(() => { /* not available (offline, gone): keep what is shown */ }).finally(() => {
      this.inflight--;
      h.loading = 0;
      this.onChange();
    });
  }

  private release(h: Hung, tier: number) {
    if (tier === 0) { for (let t = 1; t <= 3; t++) this.release(h, t); return; }
    const t = h.tex[tier];
    if (!t) return;
    h.tex[tier] = null;
    const ud = h.mesh.userData;
    // whatever showed it (the tier on the wall, or the start of a crossfade) moves to what is held
    if (h.tier === tier || ud.texA === t || ud.texB === t) this.showBest(h);
    t.dispose();
  }

  /** uploads the renderer has done for us, ms (the last few), to budget by time */
  uploadMs = 0;
  renderer: THREE.WebGPURenderer | null = null;

  /**
   * Put arrived pictures on the walls (uploading them now, within `budgetMs` of this frame; the
   * full tier only when standing still) and advance fades. Returns true while something changes.
   */
  /** what the last apply() put up (tiers), for traces */
  appliedLast = "";
  apply(dt: number, budgetMs: number, still: boolean): boolean {
    let changing = false;
    this.appliedLast = "";
    this.ready.sort((a, b) => b.tier - a.tier || a.h.dist - b.h.dist);
    const start = performance.now();
    let first = true;
    for (let k = 0; k < this.ready.length;) {
      if (!first && performance.now() - start > budgetMs) break;
      const { h, tier, tex } = this.ready[k];
      if (tier === 3 && !still) { k++; continue; }
      this.ready.splice(k, 1);
      if (h.tex[tier] || h.tier > tier || !this.hung.includes(h)) { tex.dispose(); continue; }
      // upload now (a frame's spare time), not inside the next render
      const t0 = performance.now();
      this.renderer?.initTexture(tex);
      this.uploadMs = this.uploadMs * 0.8 + (performance.now() - t0) * 0.2;
      first = false;
      h.tex[tier] = tex;
      this.appliedLast += `${tier}:${(performance.now() - t0).toFixed(1)} `;
      const ud = h.mesh.userData;
      // a Live Photo's movie on it: the sharper still waits for the movie's end (showFrame(null))
      if (ud.live) { h.tier = tier; continue; }
      // crossfade from what is shown now
      ud.texA = ud.fade > 0.5 ? ud.texB : ud.texA;
      ud.rectA = ud.fade > 0.5 ? ud.rectB : ud.rectA;
      ud.texB = tex;
      ud.rectB = fullRect(h, tex);
      ud.fade = 0;
      h.tier = tier;
    }
    for (const h of this.hung) {
      const ud = h.mesh.userData;
      if (ud.texB !== ud.texA && ud.fade < 1) {
        ud.fade = Math.min(1, ud.fade + dt / (h.tier === 0 ? 0.01 : 0.35));
        changing = true;
        if (ud.fade >= 1) {
          ud.texA = ud.texB; ud.rectA = ud.rectB; ud.fade = 0;
          if (ud.after) { const f = ud.after; ud.after = null; f(); }
        }
      }
    }
    // fetches in flight wake us when they land (onChange): no frames while waiting for them
    this.busy = changing || this.ready.length > 0;
    return changing || this.ready.length > 0;
  }

  /** A Live Photo's movie on the picture: crossfaded in (its frames then refill `tex`), and with
   *  null back out to the best still, after which `done` runs (free the movie's texture then). */
  showFrame(h: Hung, tex: THREE.Texture | null, rect?: THREE.Vector4, done?: () => void) {
    const ud = h.mesh.userData;
    const shown = ud.fade > 0.5 ? ud.texB : ud.texA, shownRect = ud.fade > 0.5 ? ud.rectB : ud.rectA;
    if (tex) {
      ud.live = true;
      ud.texA = shown; ud.rectA = shownRect; ud.texB = tex; ud.rectB = rect ?? fullRect(h, tex); ud.fade = 0;
    } else {
      ud.live = false;
      this.showBest(h);
      ud.texA = shown; ud.rectA = shownRect; ud.fade = 0;
      if (ud.texA === ud.texB) done?.(); else ud.after = done ?? null;
    }
    this.busy = true;
    this.onChange();
  }

  /** Take everything down (another library is about to be hung). */
  reset() {
    for (const room of [...this.byRoom.keys()]) {
      const r = this.byRoom.get(room)!;
      this.group.remove(r.frames, r.shadows);
      r.frames.geometry.dispose(); r.shadows.geometry.dispose();
      for (const h of r.pics) { this.group.remove(h.mesh); this.release(h, 0); }
    }
    this.byRoom.clear();
    this.hung = [];
    for (const pg of this.pages) pg.tex.dispose();
    this.pages = [];
    this.atlasOf.clear();
    for (const r of this.ready) r.tex.dispose();
    this.ready = [];
  }

  roomPictures(room: number) { return this.byRoom.get(room)?.pics ?? []; }
  rooms() { return [...this.byRoom.keys()]; }
  setRoomVisible(room: number, on: boolean) {
    const r = this.byRoom.get(room);
    if (!r) return;
    r.frames.visible = on; r.shadows.visible = on;
    for (const h of r.pics) h.mesh.visible = on;
  }
}

/** UV rectangle showing the picture centre-cropped to its frame's aspect (edits can change a photo's crop). */
export function fullRect(h: Hung, tex: THREE.Texture): THREE.Vector4 {
  const img = tex.image as Picture;
  const ia = img.width / img.height, fa = h.p.w / h.p.h;
  if (Math.abs(ia - fa) < 0.01) return new THREE.Vector4(0, 0, 1, 1);
  if (ia > fa) { const s = fa / ia; return new THREE.Vector4((1 - s) / 2, 0, s, 1); }
  const s = ia / fa;
  return new THREE.Vector4(0, (1 - s) / 2, 1, s);
}

export function makeTexture(img: Picture, mips: boolean): THREE.Texture {
  const t = new THREE.Texture(img as any);
  t.colorSpace = THREE.SRGBColorSpace;
  t.generateMipmaps = mips;
  t.minFilter = mips ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}

function geometry(pos: number[], nor: number[], col: number[]) {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  g.computeBoundingSphere();
  return g;
}

function quadInto(pos: number[], nor: number[], col: number[], a: number[], b: number[], c: number[], d: number[], n: number[], color: THREE.Color) {
  // winding: make the face point along n
  const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const cr = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
  const flip = cr[0] * n[0] + cr[1] * n[1] + cr[2] * n[2] < 0;
  const order = flip ? [a, c, b, a, d, c] : [a, b, c, a, c, d];
  for (const v of order) { pos.push(v[0], v[1], v[2]); nor.push(n[0], n[1], n[2]); col.push(color.r, color.g, color.b); }
}

function boxInto(pos: number[], nor: number[], col: number[], x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, c: THREE.Color) {
  quadInto(pos, nor, col, [x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1], [0, 1, 0], c);
  quadInto(pos, nor, col, [x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0], c);
  quadInto(pos, nor, col, [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1], [1, 0, 0], c);
  quadInto(pos, nor, col, [x0, y0, z0], [x0, y1, z0], [x0, y1, z1], [x0, y0, z1], [-1, 0, 0], c);
  quadInto(pos, nor, col, [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1], c);
  quadInto(pos, nor, col, [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [0, 0, -1], c);
}
