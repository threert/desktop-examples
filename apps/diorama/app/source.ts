// Where the dioramas come from: the user's Portrait photos (ThreeRT.os.photos), or a synthetic
// library of generated stages (demo.ts) for README renders, tests and an empty library. Both give the
// same thing per photo: a picture, a normalised disparity map oriented like it, and mattes.
import type { OSPhotos, PhotoLibrary } from "../../../packages/shell/index.ts";

export interface Matte { width: number; height: number; data: Uint8Array }
export interface DepthMap { width: number; height: number; data: Float32Array }

/** A picture the GPU can take (ImageBitmap from the OS or from a canvas). */
export type Picture = ImageBitmap;

export interface PhotoParts {
  depth: DepthMap | null;
  person?: Matte;
  hair?: Matte;
  sky?: Matte;
}

export interface LiveFrames { frames: Picture[]; fps: number; still: number }

export interface Thumbs {
  image: Picture;
  /** UV rectangle (origin top-left) of the k-th photo's picture inside the atlas, letterboxing removed */
  rect(k: number): [number, number, number, number];
}

export interface Source {
  readonly kind: "photos" | "demo";
  readonly count: number;
  /** width / height of photo k (as shown) */
  aspect(k: number): number;
  /** ms since 1970 (NaN unknown) */
  time(k: number): number;
  isLive(k: number): boolean;
  /** depth + mattes (null depth: not a depth photo) */
  parts(k: number): Promise<PhotoParts>;
  /** the picture, longest side ≤ maxSize; `local`: only what is on this Mac already (fast);
   *  `onProgress(0..1)` while it downloads */
  picture(k: number, maxSize: number, local: boolean, onProgress?: (f: number) => void): Promise<Picture>;
  /** a Live Photo's motion */
  live(k: number, maxSize: number): Promise<LiveFrames | null>;
  /** every photo's thumbnail in one picture */
  thumbs(cell: number): Promise<Thumbs | null>;
}

/** The user's Portrait photos, newest first. */
export class PhotoSource implements Source {
  readonly kind = "photos" as const;
  readonly count: number;
  /** snapshot indices, newest first */
  readonly order: Uint32Array;
  constructor(private photos: OSPhotos, private lib: PhotoLibrary) {
    const por = lib.select({ with: ["portrait"], without: ["video", "hidden"] });
    const list = Array.from(por);
    list.sort((a, b) => (lib.time[b] || 0) - (lib.time[a] || 0));
    this.order = Uint32Array.from(list);
    this.count = list.length;
  }
  private idx(k: number) { return this.order[k]; }
  /** the stable id of photo k (persist this, not k) */
  id(k: number) { return this.lib.ids[this.idx(k)]; }
  /** the position of a photo by id, -1 if gone */
  find(id: string) { const i = this.lib.indexOf(id); return i < 0 ? -1 : this.order.indexOf(i); }
  aspect(k: number) {
    const i = this.idx(k);
    const w = this.lib.width[i], h = this.lib.height[i];
    return w > 0 && h > 0 ? w / h : 0.75;
  }
  time(k: number) { return this.lib.time[this.idx(k)]; }
  isLive(k: number) { return this.lib.is(this.idx(k), "live"); }
  async parts(k: number): Promise<PhotoParts> {
    const d = await this.photos.depth(this.idx(k), { mattes: ["person", "hair", "sky"] });
    if (!d) return { depth: null };
    return {
      depth: { width: d.width, height: d.height, data: d.data },
      person: d.mattes.person, hair: d.mattes.hair, sky: d.mattes.sky,
    };
  }
  picture(k: number, maxSize: number, local: boolean, onProgress?: (f: number) => void) {
    return this.photos.image(this.idx(k), { maxSize, network: !local, onProgress }) as unknown as Promise<Picture>;
  }
  async live(k: number, maxSize: number): Promise<LiveFrames | null> {
    const f = await this.photos.live(this.idx(k), { maxSize, fps: 15, maxFrames: 60 });
    return f ? { frames: f.frames as unknown as Picture[], fps: f.fps, still: f.still } : null;
  }
  async thumbs(cell: number): Promise<Thumbs | null> {
    return this.thumbsOf(Array.from({ length: this.count }, (_, k) => k), cell);
  }
  /** the thumbnails of photos `ks` (positions in this source), in that order */
  async thumbsOf(ks: number[], cell: number): Promise<Thumbs | null> {
    if (!ks.length) return null;
    const cols = Math.min(ks.length, Math.max(1, Math.floor(16384 / cell)), Math.ceil(Math.sqrt(ks.length)));
    const atlas = await this.photos.atlas(Uint32Array.from(ks, (k) => this.order[k]), { cell, cols, crop: false });
    return {
      image: atlas.image as unknown as Picture,
      rect: (j) => {
        const [u0, v0, u1, v1] = atlas.uv(j);
        return letterbox(u0, v0, u1, v1, this.aspect(ks[j]));
      },
    };
  }
}

/** Some of another source's photos, in a given order (a short row: a slideshow, a recording). */
export class SubsetSource implements Source {
  readonly kind: Source["kind"];
  readonly count: number;
  constructor(readonly base: Source, readonly ks: number[]) { this.kind = base.kind; this.count = ks.length; }
  aspect(k: number) { return this.base.aspect(this.ks[k]); }
  time(k: number) { return this.base.time(this.ks[k]); }
  isLive(k: number) { return this.base.isLive(this.ks[k]); }
  parts(k: number) { return this.base.parts(this.ks[k]); }
  picture(k: number, maxSize: number, local: boolean, onProgress?: (f: number) => void) { return this.base.picture(this.ks[k], maxSize, local, onProgress); }
  live(k: number, maxSize: number) { return this.base.live(this.ks[k], maxSize); }
  thumbs(cell: number) { return this.base instanceof PhotoSource ? this.base.thumbsOf(this.ks, cell) : Promise.resolve(null); }
}

/** The part of a square atlas cell a picture of aspect `a` fills when fitted inside it. */
export function letterbox(u0: number, v0: number, u1: number, v1: number, a: number): [number, number, number, number] {
  const cu = (u0 + u1) / 2, cv = (v0 + v1) / 2, hu = (u1 - u0) / 2, hv = (v1 - v0) / 2;
  return a >= 1 ? [u0, cv - hv / a, u1, cv + hv / a] : [cu - hu * a, v0, cu + hu * a, v1];
}
