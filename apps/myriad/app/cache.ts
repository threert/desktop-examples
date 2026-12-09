// What Myriad keeps between launches (in the app's cache directory, never anywhere else): every
// star's facts and what was learned about it (colours, the similarity vector, faces, aesthetics, its
// place on the ring) in `galaxy.bin`, and the 16 px atlas as `atlas-<j>.jpg` strips. With both, the next
// launch draws the whole galaxy before the library has even been read.
import { desktop } from "../../../packages/shell/index.ts";
import { EMB } from "./embed.ts";

const MAGIC = 0x3152594d; // "MYR1"
const VERSION = 4;

export interface Saved {
  n: number;
  ids: string[];
  modified: Float64Array;
  time: Float64Array;
  flags: Uint32Array;
  lat: Float32Array;
  lon: Float32Array;
  aspect: Float32Array;
  cell: Uint32Array;
  /** 0 none, 1 colours read, 2 + analysed */
  state: Uint8Array;
  /** 1: the star's 16 px picture is in the cached atlas (atlas-<j>.jpg) at its cell */
  cached: Uint8Array;
  mean: Uint8Array; // n×3
  desc: Uint8Array; // n×48
  emb: Int8Array; // n×EMB
  faces: Int16Array;
  faceArea: Float32Array;
  aes: Float32Array;
  util: Uint8Array;
  arm: Float32Array;
  /** where the arms came from: 0 none, 1 colours, 2 feature prints */
  armKind: number;
  atlasCols: number;
  atlasRows: number;
}

export function emptySaved(n: number): Saved {
  return {
    n, ids: new Array(n).fill(""), modified: new Float64Array(n), time: new Float64Array(n), flags: new Uint32Array(n), lat: new Float32Array(n), lon: new Float32Array(n),
    aspect: new Float32Array(n).fill(1), cell: new Uint32Array(n), state: new Uint8Array(n), cached: new Uint8Array(n), mean: new Uint8Array(n * 3), desc: new Uint8Array(n * 48), emb: new Int8Array(n * EMB),
    faces: new Int16Array(n).fill(-1), faceArea: new Float32Array(n), aes: new Float32Array(n).fill(NaN), util: new Uint8Array(n), arm: new Float32Array(n), armKind: 0, atlasCols: 256, atlasRows: 256,
  };
}

function utf8(s: string): Uint8Array {
  const TE = (globalThis as any).TextEncoder;
  if (TE) return new TE().encode(s);
  const b = unescape(encodeURIComponent(s));
  const out = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i);
  return out;
}
function fromUtf8(b: Uint8Array): string {
  const TD = (globalThis as any).TextDecoder;
  if (TD) return new TD().decode(b);
  let s = "";
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode.apply(null, b.subarray(i, i + 8192) as unknown as number[]);
  return decodeURIComponent(escape(s));
}

type Arr = Float64Array | Float32Array | Uint32Array | Uint8Array | Int8Array | Int16Array;
const FIELDS: (keyof Saved)[] = ["modified", "time", "flags", "lat", "lon", "aspect", "cell", "state", "cached", "mean", "desc", "emb", "faces", "faceArea", "aes", "util", "arm"];

export function save(s: Saved, name = "galaxy.bin"): boolean {
  const ids = utf8(s.ids.join("\n"));
  let size = 32 + ((ids.length + 7) & ~7);
  for (const f of FIELDS) size += ((s[f] as Arr).byteLength + 7) & ~7;
  const buf = new ArrayBuffer(size);
  const dv = new DataView(buf);
  dv.setUint32(0, MAGIC, true); dv.setUint32(4, VERSION, true); dv.setUint32(8, s.n, true); dv.setUint32(12, ids.length, true);
  dv.setUint32(16, s.armKind, true); dv.setUint32(20, s.atlasCols, true); dv.setUint32(24, s.atlasRows, true); dv.setUint32(28, EMB, true);
  let off = 32;
  new Uint8Array(buf, off, ids.length).set(ids);
  off += (ids.length + 7) & ~7;
  for (const f of FIELDS) {
    const a = s[f] as Arr;
    new Uint8Array(buf, off, a.byteLength).set(new Uint8Array(a.buffer, a.byteOffset, a.byteLength));
    off += (a.byteLength + 7) & ~7;
  }
  return desktop.writeCache(name, buf);
}

export function load(name = "galaxy.bin"): Saved | null {
  let buf: ArrayBuffer | null = null;
  try { buf = desktop.readCache(name); } catch { return null; }
  if (!buf || buf.byteLength < 32) return null;
  const dv = new DataView(buf);
  if (dv.getUint32(0, true) !== MAGIC || dv.getUint32(4, true) !== VERSION || dv.getUint32(28, true) !== EMB) return null;
  const n = dv.getUint32(8, true), idLen = dv.getUint32(12, true);
  const s = emptySaved(n);
  s.armKind = dv.getUint32(16, true); s.atlasCols = dv.getUint32(20, true); s.atlasRows = dv.getUint32(24, true);
  let off = 32;
  s.ids = n ? fromUtf8(new Uint8Array(buf, off, idLen)).split("\n") : [];
  if (s.ids.length !== n) return null;
  off += (idLen + 7) & ~7;
  for (const f of FIELDS) {
    const a = s[f] as Arr;
    if (off + a.byteLength > buf.byteLength) return null;
    new Uint8Array(a.buffer, a.byteOffset, a.byteLength).set(new Uint8Array(buf, off, a.byteLength));
    off += (a.byteLength + 7) & ~7;
  }
  return s;
}

/** the 16 px atlas as JPEG bytes (Canvas 2D's encoder; a few tens of ms: call it when idle) */
export async function encodeAtlas(img: ImageBitmap, quality = 0.9): Promise<Uint8Array | null> {
  const cv = new OffscreenCanvas(img.width, img.height);
  const g = cv.getContext("2d") as OffscreenCanvasRenderingContext2D;
  g.drawImage(img as any, 0, 0);
  const blob: any = await (cv as any).convertToBlob({ type: "image/jpeg", quality });
  if (!blob) return null;
  if (blob instanceof Uint8Array) return blob;
  return new Uint8Array(await blob.arrayBuffer());
}

/** decode cached JPEG bytes into an image */
export function decodeAtlas(bytes: ArrayBuffer): Promise<ImageBitmap> {
  return createImageBitmap({ arrayBuffer: () => Promise.resolve(bytes) } as any);
}
