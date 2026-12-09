// Words on the walls: a small placard beside every picture (its date; roughly where, if the photo
// knows and the bundled gazetteer has a place near it; whether it is a Live Photo), drawn for a
// room at a time into one canvas page, and each gallery's title painted high on its outer walls
// and above its doorway from the atrium.
import * as THREE from "three/webgpu";
import { attribute, texture, uv, vec3, float, positionWorld, normalWorld } from "three/tsl";
import { type Plan, ATRIUM_DOOR_H } from "./plan.ts";
import type { Hung } from "./pictures.ts";
import type { Source } from "./source.ts";
import type { Exhibit } from "./curate.ts";
import { irradiance, irradianceCPU } from "./light.ts";
import { SERIF, SANS } from "./hud.ts";
import { longDate, t } from "./i18n.ts";
import { placeName } from "./places.ts";
import { pictureMaterial } from "./pictures.ts";

const PW = 0.21, PH = 0.072;        // a placard, m
const CW = 512, CH = 176;           // its cell, px
const COLS = 3;

interface Page {
  tex: THREE.Texture | null; meshes: THREE.Mesh[]; dirty: boolean; hung: Hung[];
  /** being painted: the canvas and the next placard to draw on it */
  canvas: OffscreenCanvas | null; next: number;
}

export class Labels {
  readonly group = new THREE.Group();
  private pages = new Map<number, Page>();
  private visible = new Set<number>();
  private quad = new THREE.PlaneGeometry(1, 1);
  private mat = pictureMaterial(false);
  private titles: THREE.Mesh[] = [];

  /** uploads finished pages at once (else the next render does it) */
  renderer: THREE.WebGPURenderer | null = null;

  constructor(private plan: Plan, private src: Source, scene: THREE.Scene, titles: string[], exhibits: { room: number; e: Exhibit }[]) {
    scene.add(this.group);
    this.paintTitles(titles, exhibits.map((x) => x.room));
  }

  /** (Re)make the placards of every room (or one room). */
  placards(hung: Hung[], only?: number) {
    const rooms = new Map<number, Hung[]>();
    for (const h of hung) { if (only !== undefined && h.p.room !== only) continue; if (!rooms.has(h.p.room)) rooms.set(h.p.room, []); rooms.get(h.p.room)!.push(h); }
    for (const [room, list] of rooms) {
      const old = this.pages.get(room);
      if (old) { for (const m of old.meshes) this.group.remove(m); old.tex?.dispose(); }
      // (re-hung out of sight: its placards show again once the new page is painted)
      const page: Page = { tex: null, meshes: [], dirty: true, hung: list, canvas: null, next: 0 };
      list.forEach((h, k) => {
        const p = h.p, w = p.wall;
        const ow = p.w + 2 * (p.mat + p.frame);
        const tt = p.t + ow / 2 + 0.12 + PW / 2;
        const y = p.hero ? 1.42 : 1.3;
        const m = new THREE.Mesh(this.quad, this.mat);
        m.position.set(w.x0 + w.dx * tt + w.nx * 0.006, y, w.z0 + w.dz * tt + w.nz * 0.006);
        m.rotation.y = Math.atan2(w.nx, w.nz);
        m.scale.set(PW, PH, 1);
        m.updateMatrix();
        m.matrixAutoUpdate = false;
        const e = irradianceCPU(m.position, new THREE.Vector3(w.nx, 0, w.nz));
        const rows = Math.ceil(list.length / COLS);
        const r = new THREE.Vector4((k % COLS) / COLS, 1 - (Math.floor(k / COLS) + 1) / rows, 1 / COLS, 1 / rows);
        m.userData = { texA: null, texB: null, rectA: r, rectB: r, fade: 0, bright: Math.min(1.05, 0.45 + e * 0.4) };
        m.visible = false;
        page.meshes.push(m);
        this.group.add(m);
      });
      this.pages.set(room, page);
    }
  }

  /** Take the words down. */
  dispose() {
    this.group.parent?.remove(this.group);
    for (const p of this.pages.values()) p.tex?.dispose();
    for (const m of this.titles) { m.geometry.dispose(); }
  }

  setVisible(rooms: Set<number>) {
    this.visible = rooms;
    for (const [room, page] of this.pages) for (const m of page.meshes) m.visible = rooms.has(room) && !!page.tex;
  }

  /**
   * Paint placards within `budgetMs` of a frame (the rooms in sight first, then the others), a
   * placard at a time; a finished page goes up whole. Returns the room worked on, or -1.
   */
  pump(budgetMs = 1.5): number {
    let page: Page | null = null, room = -1;
    for (const [r, p] of this.pages) if (p.dirty && this.visible.has(r)) { page = p; room = r; break; }
    if (!page) for (const [r, p] of this.pages) if (p.dirty) { page = p; room = r; break; }
    if (!page) return -1;
    this.paint(page, budgetMs);
    return room;
  }

  /** Every page now (behind the title, before the museum is shown), uploaded. */
  paintAll() {
    for (const p of this.pages.values()) if (p.dirty) this.paint(p, Infinity);
  }

  private paint(page: Page, budgetMs: number) {
    const t0 = performance.now();
    const rows = Math.max(1, Math.ceil(page.hung.length / COLS));
    if (!page.canvas) { page.canvas = new OffscreenCanvas(CW * COLS, CH * rows); page.next = 0; }
    const g = page.canvas.getContext("2d")! as OffscreenCanvasRenderingContext2D;
    while (page.next < page.hung.length) {
      if (page.next > 0 && performance.now() - t0 > budgetMs) return;
      const k = page.next++, h = page.hung[k];
      const x = (k % COLS) * CW, y = Math.floor(k / COLS) * CH;
      const i = h.p.index;
      g.fillStyle = "#f7f4ee";
      g.fillRect(x, y, CW, CH);
      g.strokeStyle = "rgba(0,0,0,0.08)"; g.lineWidth = 3;
      g.strokeRect(x + 1.5, y + 1.5, CW - 3, CH - 3);
      g.fillStyle = "#2b2621";
      g.textBaseline = "alphabetic";
      g.font = `600 40px ${SERIF}`;
      g.fillText(longDate(this.src.time[i]), x + 26, y + 60);
      const place = this.src.lat[i] === this.src.lat[i] ? placeName(this.src.lat[i], this.src.lon[i]) : null;
      g.font = `400 29px ${SANS}`;
      g.fillStyle = "rgba(43,38,33,0.78)";
      if (place) g.fillText(place, x + 26, y + 104);
      const extra: string[] = [];
      if (this.src.flags[i] & 2) extra.push(t("live"));
      if (this.src.flags[i] & 64) extra.push("♥");
      if (extra.length) {
        g.font = `600 21px ${SANS}`;
        g.fillStyle = "rgba(43,38,33,0.5)";
        g.fillText(extra.join("   "), x + 26, y + 148);
      }
    }
    const tex = new THREE.Texture(page.canvas as any);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.anisotropy = 8;
    tex.needsUpdate = true;
    this.renderer?.initTexture(tex);
    page.tex = tex;
    page.canvas = null;
    page.dirty = false;
    for (const m of page.meshes) { m.userData.texA = tex; m.userData.texB = tex; }
    this.setVisible(this.visible);
  }

  /** Gallery titles: high on the outer walls, and over each doorway from the atrium. */
  private paintTitles(titles: string[], rooms: number[]) {
    const cols = 2, cw = 1024, ch = 256;
    const list = rooms.filter((r) => titles[r]);
    if (!list.length) return;
    const rowsN = Math.ceil(list.length / cols);
    const c = new OffscreenCanvas(cw * cols, ch * rowsN);
    const g = c.getContext("2d")! as OffscreenCanvasRenderingContext2D;
    g.textAlign = "center"; g.textBaseline = "middle";
    g.fillStyle = "#ffffff";
    const cell = new Map<number, number>();
    list.forEach((room, k) => {
      cell.set(room, k);
      const s = titles[room];
      let size = 170;
      g.font = `400 ${size}px ${SERIF}`;
      while (g.measureText(s).width > cw - 60 && size > 40) { size -= 10; g.font = `400 ${size}px ${SERIF}`; }
      g.fillText(s, (k % cols) * cw + cw / 2, Math.floor(k / cols) * ch + ch / 2 + 8);
    });
    const tex = new THREE.Texture(c as any);
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.anisotropy = 8;
    tex.needsUpdate = true;
    // painted letters: the wall's own light, a dark warm ink, the canvas as coverage
    const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
    m.polygonOffset = true; m.polygonOffsetFactor = -1; m.polygonOffsetUnits = -4;
    const rect = attribute("rect", "vec4");
    const tn = texture(tex, uv().mul(rect.zw).add(rect.xy));
    const { e, ao } = irradiance(positionWorld, normalWorld);
    m.colorNode = vec3(0.075, 0.062, 0.05).mul(e).mul(ao);
    m.opacityNode = tn.r.mul(float(0.88));
    const pos: number[] = [], uvs: number[] = [], rects: number[] = [];
    const add = (room: number, x: number, y: number, z: number, nx: number, nz: number, w: number, h: number) => {
      const k = cell.get(room)!;
      const r = [(k % cols) / cols, 1 - (Math.floor(k / cols) + 1) / rowsN, 1 / cols, 1 / rowsN];
      // facing the wall (looking along -n) your right is (n.z, -n.x)
      const rx = nz, rz = -nx;
      const corners = [[-w / 2, -h / 2, 0, 0], [w / 2, -h / 2, 1, 0], [w / 2, h / 2, 1, 1], [-w / 2, h / 2, 0, 1]];
      for (const q of [0, 1, 2, 0, 2, 3]) {
        const [a, b, u, v] = corners[q];
        pos.push(x + rx * a + nx * 0.004, y + b, z + rz * a + nz * 0.004);
        uvs.push(u, v);
        rects.push(...r);
      }
    };
    for (const room of list) {
      const r = this.plan.rooms[room];
      // high on each outer wall
      for (const w of r.walls) {
        if (w.doors.length) continue;
        add(room, w.x0 + w.dx * w.len / 2, 3.75, w.z0 + w.dz * w.len / 2, w.nx, w.nz, 2.8, 0.7);
      }
      // over the doorway from the atrium, on the atrium's side
      for (const w of this.plan.atrium.walls) for (const d of w.doors) {
        const door = this.plan.doors[d.door];
        if (door.a !== room && door.b !== room) continue;
        add(room, w.x0 + w.dx * d.t, ATRIUM_DOOR_H + 0.95, w.z0 + w.dz * d.t, w.nx, w.nz, 3.2, 0.8);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
    geo.setAttribute("rect", new THREE.Float32BufferAttribute(rects, 4));
    // flat quads facing the room (wound counter-clockwise seen from it)
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, m);
    mesh.renderOrder = 2;
    mesh.matrixAutoUpdate = false;
    this.group.add(mesh);
    this.titles.push(mesh);
  }
}
