// Place names next to the biggest places in view: names from the offline gazetteer, placed
// greedily without overlaps, keyed by name so a label stays put while clusters merge and split.
import * as THREE from "three/webgpu";
import type { GlobeCamera } from "./camera.ts";
import type { Hierarchy } from "./cluster.ts";
import { radiusOf } from "./cluster.ts";
import type { Gazetteer } from "./gazetteer.ts";
import { COLORS, Sprite2D, begin, dpr, font, textWidth, upload } from "./ui.ts";

const MAX = 16;
const NAME = font(13, 600);
const COUNT = font(11, 500);

interface Slot { s: Sprite2D; name: string; count: number; used: boolean }

export class Labels {
  group = new THREE.Group();
  private slots: Slot[] = [];
  private names = new Map<string, string | null>();
  private order: Uint32Array[] = [];
  enabled = true;

  constructor(private h: Hierarchy, private gaz: Gazetteer) {
    for (let i = 0; i < MAX; i++) {
      const s = new Sprite2D(300, 22, undefined, 60);
      s.world.value = 1;
      s.opacity.value = 0; s.target = 0;
      s.visible = false;
      this.group.add(s.mesh);
      this.slots.push({ s, name: "", count: 0, used: false });
    }
  }

  nameOf(L: number, i: number): string | null {
    const key = L * 1e7 + i;
    const k = String(key);
    if (this.names.has(k)) return this.names.get(k)!;
    const lv = this.h.levels[L];
    const reach = Math.max(15, Math.min(45, radiusOf(L) * 6371 * 0.5));
    const p = this.gaz.nameAt(lv.peak[i * 3], lv.peak[i * 3 + 1], lv.peak[i * 3 + 2], reach, 150);
    const name = p ? p.name : null;
    this.names.set(k, name);
    return name;
  }

  /** choose labels for the view; call while the view changes */
  update(cam: GlobeCamera, level: number, nowDay: number, dimmed = false) {
    for (const s of this.slots) s.used = false;
    if (!this.enabled) { this.fadeAll(); return; }
    const lv = this.h.levels[level];
    // candidates: the heaviest visible clusters (levels presorted by weight once)
    let order = this.order[level];
    if (!order) {
      order = new Uint32Array(lv.n);
      for (let i = 0; i < lv.n; i++) order[i] = i;
      order.sort((a, b) => lv.weight[b] - lv.weight[a]);
      this.order[level] = order;
    }
    const cand: number[] = [];
    const sp: [number, number, number] = [0, 0, 0];
    // heaviest first; bounded, so a fine level of tens of thousands costs the same
    for (let o = 0; o < order.length && o < 4000 && cand.length < 48; o++) {
      const i = order[o];
      if (lv.first[i] > nowDay) continue;
      const p = lv.pos.subarray(i * 3, i * 3 + 3);
      if (!cam.facing(p)) continue;
      cam.project(p, sp);
      if (sp[0] < 0 || sp[0] > cam.width || sp[1] < 0 || sp[1] > cam.height) continue;
      cand.push(i);
    }
    const boxes: number[][] = [];
    const picked: { name: string; i: number; x: number; y: number; w: number }[] = [];
    const seen = new Set<string>();
    for (const i of cand) {
      if (picked.length >= (dimmed ? 4 : MAX)) break;
      const p = lv.pos.subarray(i * 3, i * 3 + 3);
      cam.project(p, sp);
      if (sp[0] < 20 || sp[0] > cam.width - 60 || sp[1] < 60 || sp[1] > cam.height - 110) continue;
      const name = this.nameOf(level, i);
      if (!name || seen.has(name) || name === this.hidden) continue;
      const disc = Math.min(7 + Math.log2(lv.weight[i] + 1) * 4.2, 52) * 0.5;
      const w = textWidth(name, NAME) + textWidth(fmt(lv.weight[i]), COUNT) + 14;
      const box = [sp[0] + disc * 0.5 + 4, sp[1] - 11, sp[0] + disc * 0.5 + 8 + w, sp[1] + 11];
      if (boxes.some((b) => !(box[2] < b[0] || box[0] > b[2] || box[3] < b[1] || box[1] > b[3]))) continue;
      boxes.push(box, [sp[0] - disc * 0.5, sp[1] - disc * 0.5, sp[0] + disc * 0.5, sp[1] + disc * 0.5]);
      seen.add(name);
      picked.push({ name, i, x: disc * 0.5 + 6, y: -11, w });
    }
    // keep slots that show the same name; a new text is drawn at most once a frame (the rest wait
    // a frame or two: they fade in anyway) and kept for when it comes back
    let budget = 1;
    for (const pk of picked) {
      let slot = this.slots.find((s) => s.name === pk.name && !s.used);
      if (!slot) slot = this.slots.find((s) => !s.used && s.s.target === 0 && s.s.opacity.value < 0.02);
      if (!slot) continue;
      const count = lv.weight[pk.i];
      if (slot.name !== pk.name || slot.count !== count) {
        const tex = this.textureFor(pk.name, count, budget > 0);
        if (!tex) continue;
        if (tex.fresh) budget--;
        slot.s.show(tex.tex);
        slot.name = pk.name; slot.count = count;
      }
      slot.used = true;
      slot.s.anchor.value.set(lv.pos[pk.i * 3], lv.pos[pk.i * 3 + 1], lv.pos[pk.i * 3 + 2]);
      slot.s.pos.value.set(pk.x, pk.y);
      slot.s.target = dimmed ? 0.55 : 1;
    }
    for (const s of this.slots) if (!s.used) s.s.target = 0;

  }

  fadeAll() { for (const s of this.slots) s.s.target = 0; }

  /** label textures: a fixed pool (made while loading), each holding one text, reused least
   *  recently used first; a new text redraws a pooled canvas instead of creating a texture */
  private pool: { c: OffscreenCanvas; g: OffscreenCanvasRenderingContext2D; tex: THREE.DataTexture; key: string; used: number }[] = [];
  private tick = 0;
  /** the pool's textures, to upload while loading */
  get textures() { if (!this.pool.length) this.makePool(); return this.pool.map((p) => p.tex); }
  private makePool() {
    const s = dpr();
    for (let i = 0; i < 64; i++) {
      const c = new OffscreenCanvas(Math.ceil(300 * s), Math.ceil(22 * s));
      const g = c.getContext("2d") as OffscreenCanvasRenderingContext2D;
      const tex = new THREE.DataTexture(new Uint8Array(c.width * c.height * 4), c.width, c.height);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.generateMipmaps = false;
      tex.minFilter = THREE.LinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.needsUpdate = true;
      this.pool.push({ c, g, tex, key: "", used: 0 });
    }
  }
  private textureFor(name: string, count: number, mayDraw: boolean): { tex: THREE.Texture; fresh: boolean } | null {
    if (!this.pool.length) this.makePool();
    const key = name + "\u0000" + count;
    this.tick++;
    const hit = this.pool.find((p) => p.key === key);
    if (hit) { hit.used = this.tick; return { tex: hit.tex, fresh: false }; }
    if (!mayDraw) return null;
    // the least recently used entry no slot is showing
    const shown = new Set(this.slots.map((sl) => sl.name + "\u0000" + sl.count));
    let e = null as (typeof this.pool)[number] | null;
    for (const p of this.pool) if (!shown.has(p.key) && (!e || p.used < e.used)) e = p;
    if (!e) return null;
    (globalThis as any).__mark?.("label");
    const g = e.g;
    begin(e.c, g);
    g.font = NAME;
    g.textBaseline = "middle";
    g.lineJoin = "round";
    // a soft dark edge drawn as a stroke (a blurred shadow costs CoreGraphics far more)
    g.strokeStyle = "rgba(4,6,12,0.55)";
    g.lineWidth = 3;
    g.strokeText(name, 2, 11);
    g.fillStyle = COLORS.ivory;
    g.fillText(name, 2, 11);
    const nw = g.measureText(name).width;
    g.font = COUNT;
    g.strokeText(fmt(count), nw + 9, 11.5);
    g.fillStyle = COLORS.gold;
    g.fillText(fmt(count), nw + 9, 11.5);
    e.key = key;
    e.used = this.tick;
    upload(e.c, e.g, e.tex);
    return { tex: e.tex, fresh: true };
  }

  /** hide the label with this name (the hover card shows it) */
  private hidden: string | null = null;
  hide(name: string | null) { this.hidden = name; }

  /** animate fades; true while any label is changing */
  step(dt: number) {
    let busy = false;
    for (const s of this.slots) busy = s.s.step(dt, 0.1) || busy;
    return busy;
  }
}

export function fmt(n: number) {
  if (n >= 10000) return (n / 1000).toFixed(n >= 100000 ? 0 : 1).replace(/\.0$/, "") + "k";
  return n.toLocaleString ? n.toLocaleString("en-US") : String(n);
}
