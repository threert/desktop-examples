// One photo, unfolded: the star's thumbnail grows from where it is in the galaxy to fill the window
// at the photo's own shape, the local preview and then the original (from iCloud when it lives
// there) fade in over it, Live Photos play their movie once, and closing folds it back into its
// star. The galaxy underneath never moves, so you come back to the exact spot.
import * as THREE from "three/webgpu";
import { Fn, float, mix, texture, uniform, uv, vec2, vec4, abs, length, max, min, clamp } from "three/tsl";

type Img = ImageBitmap;

export interface Source {
  /** the pool texture and the star's cell rect in it (uv, origin top-left) */
  tex: THREE.Texture;
  rect: [number, number, number, number];
}

function crop(texAspect: number, quadAspect: number): [number, number, number, number] {
  // centre crop of a texture of aspect texAspect shown in a quad of aspect quadAspect: [u0, v0, du, dv]
  if (quadAspect > texAspect) { const h = texAspect / quadAspect; return [0, 0.5 - h / 2, 1, h]; }
  const w = quadAspect / texAspect;
  return [0.5 - w / 2, 0, w, 1];
}

const ease = (k: number) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);
const out = (k: number) => 1 - Math.pow(1 - k, 3);

export class Viewer {
  readonly scene = new THREE.Scene();
  readonly backdrop: THREE.Mesh;
  readonly quad: THREE.Mesh;
  private uRectA = uniform(new THREE.Vector4(0, 0, 1, 1));
  private uRectB = uniform(new THREE.Vector4(0, 0, 1, 1));
  private uFade = uniform(0);
  private uSize = uniform(new THREE.Vector2(100, 100));
  private uRadius = uniform(10);
  private uAlpha = uniform(0);
  private uBack = uniform(0);
  private texA: ReturnType<typeof texture>;
  private texB: ReturnType<typeof texture>;
  private blank: THREE.Texture;
  private photoTex: THREE.Texture | null = null;
  private liveTex: THREE.Texture | null = null;
  private live: { frames: Img[]; fps: number; still: number; t0: number; k: number; loop: boolean } | null = null;
  // state
  star = -1;
  open = 0; // 0..1 (eased below)
  private goal = 0;
  private t = 0;
  private from = { x: 0, y: 0, s: 10 };
  private aspect = 1;
  private fade = 0;
  private fadeGoal = 0;
  private srcAspect = 1;
  private token = 0;
  loading: "none" | "preview" | "original" | "done" | "failed" = "none";
  loadingSince = 0;
  /** the original's iCloud download, 0..1 (−1: not reported) */
  progress = -1;
  fromICloud = false;
  W = 1;
  H = 1;
  /** the star's rect on screen when it closes (updated by the app; null = off screen) */
  home: (() => { x: number; y: number; s: number } | null) | null = null;

  constructor() {
    const blank = new THREE.DataTexture(new Uint8Array([20, 20, 30, 255]), 1, 1);
    blank.needsUpdate = true;
    this.blank = blank;
    // each sampler starts on its own texture (sharing one let the GPU keep sampling texA's pool
    // through texB once texA changed)
    const blankA = new THREE.DataTexture(new Uint8Array([20, 20, 30, 255]), 1, 1);
    blankA.needsUpdate = true;
    this.texA = texture(blankA);
    this.texB = texture(blank);
    const back = new THREE.MeshBasicNodeMaterial({ transparent: true, depthTest: false, depthWrite: false });
    back.colorNode = vec4(0.0015, 0.0018, 0.004, 1);
    back.opacityNode = this.uBack;
    this.backdrop = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), back);
    this.backdrop.renderOrder = 0;
    const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthTest: false, depthWrite: false });
    const q = vec2(uv().x, float(1).sub(uv().y));
    mat.colorNode = Fn(() => {
      const a = (this.texA.sample(this.uRectA.xy.add(q.mul(this.uRectA.zw))) as any).rgb;
      const b = (this.texB.sample(this.uRectB.xy.add(q.mul(this.uRectB.zw))) as any).rgb;
      return vec4(mix(a, b, this.uFade) as any, 1);
    })();
    mat.opacityNode = Fn(() => {
      const p = uv().sub(0.5).mul(this.uSize);
      const r = this.uRadius;
      const qq = abs(p).sub(this.uSize.mul(0.5).sub(r));
      const d = length(max(qq, vec2(0))).add(min(max(qq.x, qq.y), 0)).sub(r);
      return clamp(float(0.5).sub(d), 0, 1).mul(this.uAlpha);
    })();
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
    this.quad.renderOrder = 1;
    this.scene.add(this.backdrop, this.quad);
    this.scene.visible = false;
  }

  get active() { return this.goal > 0 || this.open > 0.001; }
  get isOpen() { return this.goal > 0; }
  get moving() { return Math.abs(this.goal - this.open) > 0.001 || Math.abs(this.fadeGoal - this.fade) > 0.002 || !!this.live || ((this.loading === "preview" || this.loading === "original") && this.goal > 0); }
  /** a video plays: frames run at its own rate (the app lowers the frame rate meanwhile) */
  get playing() { return !!this.live; }
  /** the photo fills the window and covers the galaxy entirely (nothing to draw under it) */
  get covering() { return this.goal > 0 && this.open >= 0.999; }
  /** opening, closing or cross-fading (not just playing) */
  get transitioning() { return Math.abs(this.goal - this.open) > 0.001 || Math.abs(this.fadeGoal - this.fade) > 0.002; }

  resize(W: number, H: number) { this.W = W; this.H = H; }

  /** unfold star `i` from its screen rect, showing `src` until the picture arrives */
  show(i: number, from: { x: number; y: number; s: number }, src: Source, aspect: number) {
    this.reset();
    this.star = i;
    this.from = from;
    this.aspect = aspect > 0 ? aspect : 1;
    this.texA.value = src.tex;
    const [u0, v0, u1, v1] = src.rect;
    this.texARect = [u0, v0, u1 - u0, v1 - v0];
    this.goal = 1;
    this.open = 0.0001;
    this.t = 0;
    // unfold once the local preview is here (it usually takes a few tens of ms), or after 160 ms
    this.holdUntil = performance.now() + 160;
    this.fade = 0; this.fadeGoal = 0;
    this.scene.visible = true;
    this.loading = "preview";
    this.loadingSince = performance.now();
    this.fromICloud = false;
    return ++this.token;
  }
  private texARect: [number, number, number, number] = [0, 0, 1, 1];
  private holdUntil = 0;
  private content: [number, number, number, number] = [0, 0, 1, 1];

  /** swap to another star while open (← →): no unfolding, a quick cross-fade */
  swap(i: number, src: Source, aspect: number) {
    this.reset();
    this.star = i;
    this.aspect = aspect > 0 ? aspect : 1;
    this.texA.value = src.tex;
    const [u0, v0, u1, v1] = src.rect;
    this.texARect = [u0, v0, u1 - u0, v1 - v0];
    this.fade = 0; this.fadeGoal = 0;
    this.loading = "preview";
    this.loadingSince = performance.now();
    return ++this.token;
  }

  /** a picture for the current star (ignored if the star changed since `token`); `content`: where
   *  the photo is inside the image (uv: u0, v0, du, dv) when it is letterboxed */
  picture(token: number, img: Img, kind: "preview" | "original", content: [number, number, number, number] = [0, 0, 1, 1]) {
    if (token !== this.token) { img.close?.(); return; }
    if (kind === "preview" && this.loading === "done") { img.close?.(); return; }
    this.content = content;
    const tex = new THREE.Texture(img as any);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.flipY = false;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.needsUpdate = true;
    const old = this.photoTex;
    this.photoTex = tex;
    this.texB.value = tex;
    this.srcAspect = img.width / Math.max(1, img.height);
    this.fadeGoal = 1;
    // the first picture shows at once when the unfold has not started yet (no cross-fade to see)
    if (this.t === 0 && this.goal > 0) { this.fade = 1; this.holdUntil = 0; }
    if (old) setTimeout(() => { (old.image as any)?.close?.(); old.dispose(); }, 100);
    this.loading = kind === "original" ? "done" : "original";
  }

  failed(token: number) { if (token === this.token) this.loading = "failed"; }

  /** a Live Photo's frames: play once, then rest on the still (a video's: loop) */
  playLive(token: number, frames: Img[], fps: number, still: number, loop = false) {
    if (token !== this.token || !frames.length) { for (const f of frames) f.close?.(); return; }
    this.stopLive();
    const tex = new THREE.Texture(frames[0] as any);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.flipY = false;
    tex.generateMipmaps = false;
    tex.minFilter = THREE.LinearFilter;
    tex.needsUpdate = true;
    this.liveTex = tex;
    this.live = { frames, fps, still, t0: performance.now(), k: 0, loop };
    this.liveAspect = frames[0].width / Math.max(1, frames[0].height);
  }
  private liveAspect = 1;
  get hasLive() { return !!this.liveFrames; }
  private liveFrames: Img[] | null = null;
  replay() { if (this.liveFrames && !this.live) this.playLive(this.token, this.liveFrames, 15, 0); }

  private stopLive() {
    if (this.liveTex) { this.liveTex.dispose(); this.liveTex = null; }
    this.live = null;
  }

  close() { this.goal = 0; this.t = 0; }

  private reset() {
    this.content = [0, 0, 1, 1];
    this.progress = -1;
    this.stopLive();
    if (this.liveFrames) { for (const f of this.liveFrames) f.close?.(); this.liveFrames = null; }
    if (this.photoTex) { const t = this.photoTex; this.photoTex = null; setTimeout(() => { (t.image as any)?.close?.(); t.dispose(); }, 100); }
    this.texB.value = this.blank;
    this.srcAspect = 1;
  }

  /** the rect the photo fills (css px, centre + size) */
  fit() {
    const W = this.W, H = this.H, m = 24, top = 44, bottom = 64;
    const aw = W - 2 * m, ah = H - top - bottom;
    let w = aw, h = aw / this.aspect;
    if (h > ah) { h = ah; w = ah * this.aspect; }
    return { x: W / 2, y: top + ah / 2, w, h };
  }

  update(dt: number) {
    if (!this.scene.visible) return;
    const opening = this.goal > 0;
    if (opening && this.t === 0 && performance.now() < this.holdUntil) { this.scene.visible = true; this.quad.visible = false; return; }
    this.quad.visible = true;
    this.t = Math.min(1, this.t + dt / (opening ? 0.52 : 0.42));
    this.open = opening ? Math.max(this.open, out(this.t)) : Math.min(this.open, 1 - ease(this.t));
    if (!opening && this.t >= 1) { this.open = 0; this.scene.visible = false; this.reset(); this.star = -1; return; }
    this.fade += (this.fadeGoal - this.fade) * (1 - Math.exp(-dt * 9));
    if (Math.abs(this.fadeGoal - this.fade) < 0.003) this.fade = this.fadeGoal;
    // live playback
    let showTex: THREE.Texture | null = null;
    let showAspect = this.srcAspect;
    if (this.live && this.liveTex) {
      const L = this.live;
      let k = Math.floor(((performance.now() - L.t0) / 1000) * L.fps);
      if (L.loop) k %= L.frames.length;
      if (k >= L.frames.length) {
        this.liveFrames = L.frames;
        this.stopLive();
      } else {
        if (k !== L.k) { L.k = k; this.liveTex.image = L.frames[k] as any; this.liveTex.needsUpdate = true; }
        showTex = this.liveTex;
        showAspect = this.liveAspect;
      }
    }
    this.texB.value = showTex ?? this.photoTex ?? this.blank;
    if (showTex) this.fade = 1;
    // where the quad is: the region of the photo shown grows from its centre square (the star) to
    // the whole frame, and the quad takes that region's shape
    const f = this.fit();
    const home = opening ? this.from : (this.home?.() ?? null);
    const e = this.open;
    const pa = this.aspect;
    // region in photo uv: width/height fractions
    const sqW = pa >= 1 ? 1 / pa : 1, sqH = pa >= 1 ? 1 : pa;
    const rw = sqW + (1 - sqW) * e, rh = sqH + (1 - sqH) * e;
    const qa = (rw * pa) / rh;
    const s0 = home?.s ?? Math.min(f.w, f.h) * 0.2;
    const fromX = home?.x ?? f.x, fromY = home?.y ?? f.y;
    let w: number, h: number;
    if (pa >= 1) { h = s0 + (f.h - s0) * e; w = h * qa; } else { w = s0 + (f.w - s0) * e; h = w / qa; }
    const x = fromX + (f.x - fromX) * e, y = fromY + (f.y - fromY) * e;
    this.quad.position.set(x, -y, 0);
    this.quad.scale.set(w, h, 1);
    this.uSize.value.set(w, h);
    this.uRadius.value = Math.min(w, h) * 0.085 * (1 - e) + 6 * e;
    this.uAlpha.value = home || opening ? 1 : Math.min(1, e * 2);
    const [ax, ay, aw, ah] = this.texARect;
    const ca = crop(1, qa);
    this.uRectA.value.set(ax + ca[0] * aw, ay + ca[1] * ah, ca[2] * aw, ca[3] * ah);
    // the picture (preview, original or a Live Photo frame): the same centred region of the photo
    // inside it
    void showAspect;
    const [cu, cv, cw, ch] = showTex ? [0, 0, 1, 1] : this.content;
    this.uRectB.value.set(cu + cw * (0.5 - rw / 2), cv + ch * (0.5 - rh / 2), cw * rw, ch * rh);
    this.uFade.value = this.fade;
    this.uBack.value = Math.min(1, e * 1.02);
    this.backdrop.position.set(this.W / 2, -this.H / 2, -1);
    this.backdrop.scale.set(this.W, this.H, 1);
  }

  /** the photo's rect now (for clicks and the caption) */
  rect() { const s = this.quad.scale, p = this.quad.position; return { x: p.x - s.x / 2, y: -p.y - s.y / 2, w: s.x, h: s.y }; }
}
