// Year markers over the row, seen when you step back: one small sprite above the newest stage of
// each year, fading in as the row comes into view.
import * as THREE from "three/webgpu";
import { FONT, PALETTE } from "./brand.ts";

export class YearLabels {
  readonly group = new THREE.Group();
  private sprites: THREE.Sprite[] = [];

  set(count: number, time: (k: number) => number, xs: Float64Array, dpr: number) {
    for (const s of this.sprites) { s.material.map?.dispose(); s.material.dispose(); this.group.remove(s); }
    this.sprites = [];
    let last = NaN;
    for (let k = 0; k < count; k++) {
      const t = time(k);
      if (!(t > 0)) continue;
      const y = new Date(t).getFullYear();
      if (y === last) continue;
      last = y;
      const c = new OffscreenCanvas(Math.round(160 * dpr), Math.round(48 * dpr));
      const g = c.getContext("2d")!;
      g.scale(dpr, dpr);
      g.font = `300 30px ${FONT}`;
      g.textBaseline = "middle";
      g.fillStyle = PALETTE.paper;
      g.fillText(String(y), 4, 24);
      g.fillStyle = PALETTE.amber;
      g.fillRect(4, 44, 22, 2);
      const tex = new THREE.CanvasTexture(c as unknown as HTMLCanvasElement);
      tex.colorSpace = THREE.SRGBColorSpace;
      const m = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false, opacity: 0 });
      const s = new THREE.Sprite(m);
      s.center.set(0, 0);
      s.scale.set(0.5, 0.15, 1);
      s.position.set(xs[k] - 0.38, 0.56, 0);
      s.renderOrder = 5;
      s.visible = false;
      this.group.add(s);
      this.sprites.push(s);
    }
  }
  /** opacity 0..1; true while it changes */
  show(o: number): boolean {
    let changed = false;
    for (const s of this.sprites) {
      if (s.material.opacity !== o) { s.material.opacity = o; changed = true; }
      s.visible = o > 0.01;
    }
    return changed;
  }
}
