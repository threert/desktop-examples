// One photo, large: it grows out of its card, shows the cached thumbnail at once and the full
// picture when it arrives (iCloud downloads show a ring), with the date, the place, whether the
// place is estimated, and Live Photos playing once.
import * as THREE from "three/webgpu";
import {
  Fn, abs, atan, float, fract, length, max, min, mix, positionGeometry, smoothstep, texture, uniform, uv, vec2, vec3,
  vec4, PI2,
} from "three/tsl";
import type { Model } from "./data.ts";
import { aspectOf, isLive } from "./data.ts";
import { dateTime, t as tr } from "./i18n.ts";
import { COLORS, Sprite2D, dprU, font, glass, viewportU, enc } from "./ui.ts";
import type { Thumbs } from "./thumbs.ts";
import { easeInOut } from "./geo.ts";

type Rect = [number, number, number, number];

export class Viewer {
  group = new THREE.Group();
  open = false;
  item = -1;
  private rect = uniform(new THREE.Vector4(0, 0, 1, 1));
  private alpha = uniform(0);
  private full = uniform(0);
  private thumbUV = uniform(new THREE.Vector4(0, 0, 1, 1));
  private hasThumb = uniform(0);
  private spin = uniform(0);
  private spinA = uniform(0);
  /** download progress 0..1 as Photos reports it (-1: not known yet, the ring spins) */
  private prog = uniform(-1);
  private progShown = -1;
  private aspect = uniform(1);
  private scrimA = uniform(0);
  private tex: THREE.Texture;
  private node: ReturnType<typeof texture>;
  private caption: Sprite2D;
  private from: Rect = [0, 0, 1, 1];
  private to: Rect = [0, 0, 1, 1];
  private k = 0;
  private dir = 0;
  private loadStart = 0;
  private loaded = false;
  private failed = false;
  private live: { frames: { width: number; height: number; close?(): void }[]; fps: number; t: number } | null = null;
  private token = 0;
  list: Uint32Array = new Uint32Array(0);
  pos = 0;
  placeName = "";

  /** set by the app: progress arrives between frames */
  wake: () => void = () => {};

  constructor(private m: Model, private thumbs: Thumbs, private W: () => number, private H: () => number) {
    // dim the world behind
    const sm = new THREE.MeshBasicNodeMaterial({ transparent: true, depthTest: false, depthWrite: false });
    sm.vertexNode = vec4(positionGeometry.xy.mul(2), 0, 1);
    sm.colorNode = enc(vec4(0.008, 0.01, 0.018, this.scrimA));
    const scrimMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), sm);
    scrimMesh.frustumCulled = false;
    scrimMesh.renderOrder = 200;
    this.group.add(scrimMesh);

    this.tex = new THREE.DataTexture(new Uint8Array([16, 20, 28, 255]), 1, 1);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.tex.magFilter = THREE.LinearFilter;
    this.tex.minFilter = THREE.LinearMipmapLinearFilter;
    this.tex.generateMipmaps = true;
    this.tex.needsUpdate = true;
    this.node = texture(this.tex, uv());
    const thumb = texture(thumbs.texture);
    const rect = this.rect, alpha = this.alpha, full = this.full, tuv = this.thumbUV, hasThumb = this.hasThumb, spin = this.spin, spinA = this.spinA, aspect = this.aspect, prog = this.prog;
    const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthTest: false, depthWrite: false });
    mat.vertexNode = Fn(() => {
      const px = rect.xy.add(positionGeometry.xy.add(0.5).mul(vec2(1, -1)).add(vec2(0, 1)).mul(rect.zw));
      const ndc = px.div(viewportU).mul(vec2(2, -2)).add(vec2(-1, 1));
      return vec4(ndc, 0, 1);
    })();
    const node = this.node as any;
    mat.colorNode = enc(Fn(() => {
      const t = uv();
      // rounded corners in px
      const sizePx = rect.zw;
      const p = t.sub(0.5).mul(sizePx);
      const r = float(10);
      const q = abs(p).sub(sizePx.mul(0.5).sub(r));
      const d = length(max(q, 0)).add(min(max(q.x, q.y), 0)).sub(r);
      const inside = smoothstep(float(0.75).div(dprU), float(-0.75).div(dprU), d);
      // the thumbnail is a centred square crop: show it in the middle while the picture loads
      const a = aspect;
      const tu = t.sub(0.5).mul(vec2(max(a, 1), max(float(1).div(a), 1))).add(0.5);
      const inSq = smoothstep(0.0, 0.01, tu.x).mul(smoothstep(1.0, 0.99, tu.x)).mul(smoothstep(0.0, 0.01, tu.y)).mul(smoothstep(1.0, 0.99, tu.y));
      const th = thumb.sample(mix(tuv.xy, tuv.zw, tu.clamp(0, 1))).rgb;
      const placeholder = mix(vec3(0.05, 0.06, 0.08), th.mul(0.92), inSq.mul(hasThumb));
      const img = node.rgb;
      const col = mix(placeholder, img, full);
      // the download ring
      const c = p.div(26);
      const rr = length(c);
      const band = smoothstep(0.08, 0.0, abs(rr.sub(1)));
      // spinning while the size of the download is unknown; then filling clockwise from the top
      const spinning = fract(atan(c.y, c.x).div(PI2).add(spin));
      const clock = fract(atan(c.x, c.y).div(PI2));
      const known = prog.greaterThanEqual(0);
      const fill = smoothstep(prog.add(0.004), prog.sub(0.004), clock);
      const arc = known.select(fill.add(0.18), smoothstep(0.0, 0.7, spinning));
      const ring = band.mul(arc).mul(spinA);
      const disc = smoothstep(1.55, 1.35, rr).mul(spinA);
      const out = mix(col.mul(float(1).sub(spinA.mul(0.25))).mul(float(1).sub(disc.mul(0.45))), vec3(1.0, 0.85, 0.6), ring);
      return vec4(out, inside.mul(alpha));
    })());
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
    quad.frustumCulled = false;
    quad.renderOrder = 201;
    this.group.add(quad);

    this.caption = new Sprite2D(640, 64, undefined, 202);
    this.caption.target = 0; this.caption.opacity.value = 0; this.caption.visible = false;
    this.group.add(this.caption.mesh);
    this.group.visible = false;
  }

  /** open item `list[pos]`, growing out of a screen rect */
  show(list: Uint32Array, pos: number, from: Rect | null, placeName: string) {
    this.list = list; this.pos = pos; this.placeName = placeName;
    const item = list[pos];
    this.open = true;
    this.group.visible = true;
    this.item = item;
    this.dir = 1;
    this.layout();
    this.from = from ?? [this.to[0] + this.to[2] * 0.4, this.to[1] + this.to[3] * 0.4, this.to[2] * 0.2, this.to[3] * 0.2];
    this.k = 0;
    this.load(item);
  }

  private load(item: number) {
    const tok = ++this.token;
    this.item = item;
    this.aspect.value = aspectOf(this.m, item);
    const uv = this.thumbs.uv(item, 10);
    this.hasThumb.value = uv ? 1 : 0;
    if (uv) this.thumbUV.value.set(...uv);
    this.full.value = 0;
    this.loaded = false; this.failed = false;
    this.stopLive();
    this.loadStart = performance.now();
    this.layout();
    this.drawCaption();
    const max = Math.min(4096, Math.ceil(Math.max(this.to[2], this.to[3]) * Math.max(1, devicePixelRatio)));
    this.prog.value = -1;
    const onProgress = (f: number) => { if (tok === this.token) { this.prog.value = Math.max(this.prog.value, f); this.wake(); } };
    const show = (img: { width: number; height: number; close?(): void }) => {
      const t = new THREE.Texture(img as any);
      t.colorSpace = THREE.SRGBColorSpace;
      t.generateMipmaps = true;
      t.minFilter = THREE.LinearMipmapLinearFilter;
      t.needsUpdate = true;
      const old = this.tex;
      this.tex = t;
      this.node.value = t;
      old.dispose();
      this.wake();
    };
    const full = () => this.m.src.image(this.m.lib[item], max, onProgress).then((img) => {
      if (tok !== this.token) { img.close?.(); return; }
      show(img);
      this.loaded = true;
      if (isLive(this.m, item)) this.playLive(item, tok);
    }, () => { if (tok === this.token) { this.failed = !this.previewed; this.loaded = this.previewed; this.drawCaption(); } });
    // what is on the Mac first (a local preview in ~20 ms when the original is in iCloud), then
    // the full picture if the preview is smaller than the screen wants
    this.previewed = false;
    this.m.src.preview(this.m.lib[item], max).then((img) => {
      if (tok !== this.token) { img.close?.(); return; }
      show(img);
      this.previewed = true;
      this.full.value = Math.max(this.full.value, 0.001);
      if (Math.max(img.width, img.height) >= max * 0.9) { this.loaded = true; if (isLive(this.m, item)) this.playLive(item, tok); }
      else full();
    }, () => { if (tok === this.token) full(); });
  }
  private previewed = false;

  private playLive(item: number, tok: number) {
    this.m.src.live(this.m.lib[item], 768).then((f) => {
      if (!f || tok !== this.token || !f.frames.length) return;
      this.live = { frames: f.frames as any, fps: f.fps || 15, t: 0 };
    }, () => {});
  }
  private liveTex: THREE.Texture | null = null;
  private stopLive() {
    if (this.live) for (const f of this.live.frames) f.close?.();
    this.live = null;
    if (this.liveTex) { this.node.value = this.tex; this.liveTex.dispose(); this.liveTex = null; }
  }

  close() {
    if (!this.open) return;
    this.open = false;
    this.dir = -1;
    this.token++;
    this.stopLive();
  }

  next(d: number) {
    const p = this.pos + d;
    if (p < 0 || p >= this.list.length) return;
    this.pos = p;
    this.load(this.list[p]);
  }

  layout() {
    const W = this.W(), H = this.H();
    const a = aspectOf(this.m, this.item);
    const maxW = W * 0.86, maxH = (H - 150) * 0.94;
    let w = maxW, h = w / a;
    if (h > maxH) { h = maxH; w = h * a; }
    this.to = [(W - w) / 2, (H - 110 - h) / 2 + 24, w, h];
    this.caption.at((W - 640) / 2, this.to[1] + h + 14);
  }

  private drawCaption() {
    const item = this.item;
    const est = this.m.est[item] === 1;
    const live = isLive(this.m, item);
    this.caption.redraw((g, w) => {
      const parts = [dateTime(this.m.time[item])];
      if (this.placeName) parts.push(this.placeName);
      const text = parts.join("  ·  ");
      g.font = font(14, 600);
      g.textBaseline = "middle";
      let tw = g.measureText(text).width;
      const badges: [string, string][] = [];
      if (est) badges.push([tr("estimated"), COLORS.gold]);
      if (live) badges.push([tr("live"), COLORS.ivory]);
      if (this.failed) badges.push([tr("failed"), "#ff9a8a"]);
      else if (!this.loaded && this.progShown >= 0) badges.push([`iCloud ${Math.round(this.progShown * 100)}%`, COLORS.teal]);
      g.font = font(11, 600);
      const bw = badges.map(([b]) => g.measureText(b).width + 18);
      tw += bw.reduce((s, x) => s + x + 8, 0);
      let x = (w - tw) / 2;
      g.font = font(14, 600);
      g.fillStyle = COLORS.ivory;
      g.fillText(text, x, 18);
      x += g.measureText(text).width + 10;
      badges.forEach(([b, c], i) => {
        glass(g, x, 7, bw[i], 22, 11, 0.6);
        g.strokeStyle = c; g.globalAlpha = 0.6; g.stroke(); g.globalAlpha = 1;
        g.font = font(11, 600);
        g.fillStyle = c;
        g.fillText(b, x + 9, 18.5);
        x += bw[i] + 8;
      });
      g.font = font(11.5, 500);
      g.fillStyle = COLORS.faint;
      const n = `${this.pos + 1} / ${this.list.length}`;
      g.fillText(n, (w - g.measureText(n).width) / 2, 46);
    });
  }

  contains(x: number, y: number) {
    const r = this.to;
    return x >= r[0] && y >= r[1] && x <= r[0] + r[2] && y <= r[1] + r[3];
  }

  /** animate; true while anything moves */
  step(dt: number): boolean {
    if (!this.group.visible) return false;
    let busy = false;
    if (this.dir !== 0) {
      this.k = Math.min(1, Math.max(0, this.k + this.dir * dt / 0.38));
      if ((this.dir > 0 && this.k >= 1) || (this.dir < 0 && this.k <= 0)) {
        if (this.dir < 0) { this.group.visible = false; this.caption.visible = false; }
        this.dir = 0;
      }
      busy = true;
    }
    const e = easeInOut(this.k);
    const r = this.from.map((v, i) => v + (this.to[i] - v) * e);
    this.rect.value.set(r[0], r[1], r[2], r[3]);
    this.alpha.value = Math.min(1, this.k * 2.5);
    this.scrimA.value = 0.82 * e;
    this.caption.target = this.open && this.k > 0.6 ? 1 : 0;
    busy = this.caption.step(dt) || busy;
    // the full picture fades in; the ring shows after a short wait
    if ((this.loaded || this.previewed) && this.full.value < 1) { this.full.value = Math.min(1, this.full.value + dt / 0.25); busy = true; }
    const waiting = this.open && !this.loaded && !this.failed && performance.now() - this.loadStart > 180;
    const sa = this.spinA.value;
    this.spinA.value = Math.max(0, Math.min(1, sa + (waiting ? dt : -dt) / 0.2));
    if (this.spinA.value > 0) { this.spin.value = (this.spin.value + dt * 0.9) % 1; busy = true; }
    // the caption follows the download in Photos' coarse steps
    const p = this.loaded ? -1 : this.prog.value;
    if (p !== this.progShown && this.open) { this.progShown = p; this.drawCaption(); }
    if (this.live) {
      const l = this.live;
      const f = Math.floor(l.t * l.fps);
      if (f >= l.frames.length) { this.stopLive(); busy = true; }
      else {
        if (!this.liveTex) {
          this.liveTex = new THREE.Texture();
          this.liveTex.colorSpace = THREE.SRGBColorSpace;
          this.liveTex.generateMipmaps = false;
          this.liveTex.minFilter = THREE.LinearFilter;
          this.node.value = this.liveTex;
        }
        if (this.liveTex.image !== l.frames[f]) { this.liveTex.image = l.frames[f] as any; this.liveTex.needsUpdate = true; }
        l.t += dt;
        busy = true;
      }
    }
    return busy;
  }
}
