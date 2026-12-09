// Live Photos come alive when you look at one: stand in front of it a moment and its movie plays
// once in the frame (one texture, refilled from the frames at the movie's rate), then the still
// returns. It plays again after you have looked away or walked off.
import * as THREE from "three/webgpu";
import type { Pictures, Hung } from "./pictures.ts";
import { fullRect } from "./pictures.ts";
import type { Source, Picture } from "./source.ts";

const LIVE = 2;

export class Live {
  private watching: Hung | null = null;
  private dwell = 0;
  private loading: Hung | null = null;
  private playing: { h: Hung; frames: Picture[]; fps: number; tex: THREE.Texture; t: number; k: number } | null = null;
  private played = new Set<Hung>();
  /** how many have played (tests) */
  plays = 0;
  /** a movie loading or playing */
  get active() { return !!this.playing || !!this.loading; }

  constructor(private src: Source, private pictures: Pictures, private kick: () => void) {}

  update(dt: number, cam: THREE.Camera, dir: THREE.Vector3, moving: boolean): boolean {
    // the Live Photo straight ahead, close enough to be looked at
    let best: Hung | null = null, bestScore = 0;
    for (const h of this.pictures.hung) {
      if (!h.visible || !(this.src.flags[h.p.index] & LIVE) || h.dist > 5.5) continue;
      const dx = h.center.x - cam.position.x, dy = h.center.y - cam.position.y, dz = h.center.z - cam.position.z;
      const look = (dx * dir.x + dy * dir.y + dz * dir.z) / Math.max(h.dist, 1e-3);
      const facing = -(dx * h.normal.x + dz * h.normal.z) / Math.max(h.dist, 1e-3);
      if (look < 0.95 || facing < 0.4) continue;
      const score = look - h.dist * 0.02;
      if (score > bestScore) { bestScore = score; best = h; }
    }
    // looked away: it may play again next time
    for (const h of [...this.played]) if (h !== best && (h.dist > 7 || h !== this.watching)) this.played.delete(h);
    if (best !== this.watching) { this.watching = best; this.dwell = 0; }
    let busy = false;
    if (best && !moving && !this.played.has(best) && !this.playing && this.loading !== best) {
      this.dwell += dt;
      busy = true;
      if (this.dwell > 0.45) this.load(best);
    }
    if (this.loading) busy = true;
    const p = this.playing;
    if (p) {
      busy = true;
      p.t += dt;
      const k = Math.min(p.frames.length - 1, Math.floor(p.t * p.fps));
      if (k !== p.k) {
        p.k = k;
        p.tex.image = p.frames[k] as any;
        p.tex.needsUpdate = true;
      }
      // the movie, a beat on its last frame, then the still again
      if (p.t > p.frames.length / p.fps + 0.25 || p.h !== this.watching) this.stop();
    }
    return busy;
  }

  private load(h: Hung) {
    this.loading = h;
    this.src.live(h.p.index, 720).then((f) => {
      if (this.loading !== h) return;
      this.loading = null;
      this.played.add(h);
      if (!f || !f.frames.length || this.watching !== h) return;
      const tex = new THREE.Texture(f.frames[0] as any);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.generateMipmaps = false;
      tex.minFilter = THREE.LinearFilter;
      tex.needsUpdate = true;
      this.playing = { h, frames: f.frames, fps: f.fps || 15, tex, t: 0, k: 0 };
      this.plays++;
      this.pictures.showFrame(h, tex, fullRect(h, tex));
      this.kick();
    }).catch(() => { this.loading = null; this.played.add(h); });
  }

  private stop() {
    const p = this.playing;
    if (!p) return;
    this.playing = null;
    // the still fades back in over the last frame; the movie's texture goes after
    this.pictures.showFrame(p.h, null, undefined, () => p.tex.dispose());
    this.kick();
  }
}
