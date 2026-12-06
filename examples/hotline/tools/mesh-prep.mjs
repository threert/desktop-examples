// Prepare a generated mesh (GLB) for the app: merge its primitives, orient it (longest axis → x,
// the end masses — a receiver's cups — down), optionally trim away what isn't the part we want,
// centre it, scale it to a target length, and write a compact binary the app reads with
// __native.hotline.readBinary: "HLM1", u32 vertexCount, u32 indexCount, f32 positions[3n],
// f32 normals[3n], u32 indices[m].
//   node tools/mesh-prep.mjs in.glb out.hlm [--length 23.4] [--keep-above 0.55] [--flip-x] [--up y|z]
//        [--handle-up] (a receiver: handle straight above the cups, grilles down) [--axes] (keep the file's own axes: glTF y-up, front +z) [--component top] (keep the connected
//        piece that reaches highest — a receiver lying on a whole phone)
import { readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const [input, output] = args;
const targetLength = Number(opt("--length", "23.4"));
const keepAbove = opt("--keep-above", null);
const keepBox = opt("--keep-box", null); // "x0,x1,y0,y1,z0,z1" in normalized units (fraction of extent, -0.5..0.5)

// ---- GLB
const buf = readFileSync(input);
if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error("not a GLB");
let off = 12, json = null, bin = null;
while (off < buf.length) {
  const len = buf.readUInt32LE(off), type = buf.readUInt32LE(off + 4);
  const chunk = buf.subarray(off + 8, off + 8 + len);
  if (type === 0x4e4f534a) json = JSON.parse(chunk.toString("utf8"));
  else if (type === 0x004e4942) bin = chunk;
  off += 8 + len;
}
const accessor = (i) => {
  const a = json.accessors[i], v = json.bufferViews[a.bufferView];
  const comps = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[a.type];
  const start = (v.byteOffset ?? 0) + (a.byteOffset ?? 0);
  const stride = v.byteStride ?? 0;
  const T = { 5126: Float32Array, 5125: Uint32Array, 5123: Uint16Array, 5121: Uint8Array }[a.componentType];
  const out = new Float64Array(a.count * comps);
  const dv = new DataView(bin.buffer, bin.byteOffset);
  const size = T.BYTES_PER_ELEMENT;
  for (let k = 0; k < a.count; k++) for (let c = 0; c < comps; c++) {
    const p = start + (stride ? k * stride : k * comps * size) + c * size;
    out[k * comps + c] = T === Float32Array ? dv.getFloat32(p, true) : T === Uint32Array ? dv.getUint32(p, true) : T === Uint16Array ? dv.getUint16(p, true) : dv.getUint8(p);
  }
  return out;
};
const mul = (a, b) => { const o = new Array(16).fill(0); for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k]; return o; };
const trs = (n) => {
  if (n.matrix) return n.matrix;
  const [tx, ty, tz] = n.translation ?? [0, 0, 0], [qx, qy, qz, qw] = n.rotation ?? [0, 0, 0, 1], [sx, sy, sz] = n.scale ?? [1, 1, 1];
  return [
    (1 - 2 * (qy * qy + qz * qz)) * sx, 2 * (qx * qy + qz * qw) * sx, 2 * (qx * qz - qy * qw) * sx, 0,
    2 * (qx * qy - qz * qw) * sy, (1 - 2 * (qx * qx + qz * qz)) * sy, 2 * (qy * qz + qx * qw) * sy, 0,
    2 * (qx * qz + qy * qw) * sz, 2 * (qy * qz - qx * qw) * sz, (1 - 2 * (qx * qx + qy * qy)) * sz, 0,
    tx, ty, tz, 1,
  ];
};
let P = [], I = [], UV = [];
let hasUV = true;
const visit = (ni, parent) => {
  const n = json.nodes[ni], m = mul(parent, trs(n));
  if (n.mesh !== undefined) for (const prim of json.meshes[n.mesh].primitives) {
    const pos = accessor(prim.attributes.POSITION);
    const base = P.length / 3;
    for (let k = 0; k < pos.length; k += 3) {
      const [x, y, z] = [pos[k], pos[k + 1], pos[k + 2]];
      P.push(m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]);
    }
    if (prim.attributes.TEXCOORD_0 !== undefined) { const t = accessor(prim.attributes.TEXCOORD_0); for (const v of t) UV.push(v); }
    else { hasUV = false; for (let k = 0; k < pos.length / 3; k++) UV.push(0, 0); }
    const idx = prim.indices !== undefined ? accessor(prim.indices) : Array.from({ length: pos.length / 3 }, (_, k) => k);
    for (const k of idx) I.push(base + k);
  }
  for (const c of n.children ?? []) visit(c, m);
};
const ident = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
for (const ni of json.scenes[json.scene ?? 0].nodes) visit(ni, ident);
let n = P.length / 3;

// ---- orient: PCA (area-weighted centroids of triangles)
const cen = [0, 0, 0];
for (let k = 0; k < n; k++) for (let c = 0; c < 3; c++) cen[c] += P[k * 3 + c] / n;
const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
for (let k = 0; k < n; k++) { const d = [0, 1, 2].map((c) => P[k * 3 + c] - cen[c]); for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) C[i][j] += d[i] * d[j] / n; }
// Jacobi eigen-decomposition of the 3×3 covariance
const V = [[1, 0, 0], [0, 1, 0], [0, 0, 1]], A = C.map((r) => r.slice());
for (let sweep = 0; sweep < 50; sweep++) for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
  if (Math.abs(A[p][q]) < 1e-12) continue;
  const th = 0.5 * Math.atan2(2 * A[p][q], A[q][q] - A[p][p]), c = Math.cos(th), s = Math.sin(th);
  for (let k = 0; k < 3; k++) { const akp = A[k][p], akq = A[k][q]; A[k][p] = c * akp - s * akq; A[k][q] = s * akp + c * akq; }
  for (let k = 0; k < 3; k++) { const apk = A[p][k], aqk = A[q][k]; A[p][k] = c * apk - s * aqk; A[q][k] = s * apk + c * aqk; }
  for (let k = 0; k < 3; k++) { const vkp = V[k][p], vkq = V[k][q]; V[k][p] = c * vkp - s * vkq; V[k][q] = s * vkp + c * vkq; }
}
const eig = [0, 1, 2].map((i) => ({ val: A[i][i], vec: [V[0][i], V[1][i], V[2][i]] })).sort((a, b) => b.val - a.val);
const ex = eig[0].vec;
const proj = (k, v) => (P[k * 3] - cen[0]) * v[0] + (P[k * 3 + 1] - cen[1]) * v[1] + (P[k * 3 + 2] - cen[2]) * v[2];
let xmax = 0;
for (let k = 0; k < n; k++) xmax = Math.max(xmax, Math.abs(proj(k, ex)));
// "up": the candidate axis along which the ends (|x| > 60%) sit lowest relative to the middle
let best = null;
const forced = opt("--up", null);
for (const [ai, e] of [[1, eig[1]], [2, eig[2]]]) for (const sgn of [1, -1]) {
  const v = e.vec.map((x) => x * sgn);
  let endS = 0, endN = 0, midS = 0, midN = 0;
  for (let k = 0; k < n; k++) { const x = Math.abs(proj(k, ex)) / xmax, h = proj(k, v); if (x > 0.6) { endS += h; endN++; } else if (x < 0.3) { midS += h; midN++; } }
  const score = endS / Math.max(1, endN) - midS / Math.max(1, midN);
  // --up y|-y|z|-z picks the 2nd (y) or 3rd (z) principal axis, with a sign
  const want = forced === null ? null : { ai: forced.endsWith("y") ? 1 : 2, sgn: forced.startsWith("-") ? -1 : 1 };
  if ((want === null && (best === null || score < best.score)) || (want && want.ai === ai && want.sgn === sgn)) best = { score, v, ai };
}
let ey = best.v;
let ez = [ex[1] * ey[2] - ex[2] * ey[1], ex[2] * ey[0] - ex[0] * ey[2], ex[0] * ey[1] - ex[1] * ey[0]];
const flipX = args.includes("--flip-x") ? -1 : 1;
let Q = new Float64Array(n * 3);
if (args.includes("--axes")) { for (let k = 0; k < n * 3; k++) Q[k] = P[k]; best.ai = 0; best.score = 0; }
else for (let k = 0; k < n; k++) { Q[k * 3] = flipX * proj(k, ex); Q[k * 3 + 1] = proj(k, ey); Q[k * 3 + 2] = flipX * proj(k, ez); }

// ---- a receiver: turn it about its length so the handle sits straight above the cups' centres
// (a resting handset's cups hang below the grip, grilles facing the ground)
if (args.includes("--handle-up")) {
  let xm = 0; for (let k = 0; k < n; k++) xm = Math.max(xm, Math.abs(Q[k * 3]));
  const cup = [0, 0], mid = [0, 0]; let nc = 0, nm = 0;
  for (let k = 0; k < n; k++) {
    const ax = Math.abs(Q[k * 3]) / xm;
    if (ax > 0.72) { cup[0] += Q[k * 3 + 1]; cup[1] += Q[k * 3 + 2]; nc++; }
    else if (ax < 0.25) { mid[0] += Q[k * 3 + 1]; mid[1] += Q[k * 3 + 2]; nm++; }
  }
  const dy = mid[0] / nm - cup[0] / nc, dz = mid[1] / nm - cup[1] / nc;
  const phi = Math.atan2(dz, dy); // rotate by -phi about x: (dy, dz) → (|d|, 0)
  const c = Math.cos(-phi), s = Math.sin(-phi);
  for (let k = 0; k < n; k++) {
    const y = Q[k * 3 + 1], z = Q[k * 3 + 2];
    Q[k * 3 + 1] = y * c - z * s; Q[k * 3 + 2] = y * s + z * c;
  }
  console.log(`handle-up: handle was (${dy.toFixed(2)}, ${dz.toFixed(2)}) from the cups in (y, z); turned ${(-phi * 180 / Math.PI).toFixed(1)}° about the length`);
}

// ---- connected components (by shared vertex positions), keep the one that reaches highest
if (opt("--component", null) === "top") {
  const key = (k) => `${Q[k * 3].toFixed(5)},${Q[k * 3 + 1].toFixed(5)},${Q[k * 3 + 2].toFixed(5)}`;
  const weld = new Map(); const id = new Int32Array(n);
  for (let k = 0; k < n; k++) { const kk = key(k); if (!weld.has(kk)) weld.set(kk, k); id[k] = weld.get(kk); }
  const parent = new Int32Array(n).map((_, i) => i);
  const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  for (let t = 0; t < I.length; t += 3) { const a = find(id[I[t]]), b = find(id[I[t + 1]]), c = find(id[I[t + 2]]); parent[b] = a; parent[find(c)] = a; }
  const stats = new Map();
  for (let t = 0; t < I.length; t += 3) {
    const r = find(id[I[t]]);
    const st = stats.get(r) ?? { tris: 0, ymax: -Infinity };
    st.tris++; st.ymax = Math.max(st.ymax, Q[I[t] * 3 + 1], Q[I[t + 1] * 3 + 1], Q[I[t + 2] * 3 + 1]);
    stats.set(r, st);
  }
  const big = [...stats.entries()].filter(([, s]) => s.tris > 200).sort((a, b) => b[1].ymax - a[1].ymax);
  console.log(`components: ${stats.size} (${big.length} with >200 triangles): ` + big.slice(0, 6).map(([, s]) => `${s.tris}tri@y${s.ymax.toFixed(2)}`).join(", "));
  const keepRoot = big[0][0];
  const J = [];
  for (let t = 0; t < I.length; t += 3) if (find(id[I[t]]) === keepRoot) J.push(I[t], I[t + 1], I[t + 2]);
  I = J;
}

// ---- trim (keep triangles whose centroid passes), then compact
const ext = (c) => { let lo = Infinity, hi = -Infinity; for (let k = 0; k < n; k++) { lo = Math.min(lo, Q[k * 3 + c]); hi = Math.max(hi, Q[k * 3 + c]); } return [lo, hi]; };
let [y0, y1] = ext(1);
const keepTri = (a, b, c) => {
  const cy = (Q[a * 3 + 1] + Q[b * 3 + 1] + Q[c * 3 + 1]) / 3;
  if (keepAbove !== null && cy < y0 + (y1 - y0) * Number(keepAbove)) return false;
  return true;
};
const kept = [];
for (let t = 0; t < I.length; t += 3) if (keepTri(I[t], I[t + 1], I[t + 2])) kept.push(I[t], I[t + 1], I[t + 2]);
const remap = new Map(); const NP = []; const NUV = [];
const NI = kept.map((k) => { if (!remap.has(k)) { remap.set(k, NP.length / 3); NP.push(Q[k * 3], Q[k * 3 + 1], Q[k * 3 + 2]); NUV.push(UV[k * 2] ?? 0, UV[k * 2 + 1] ?? 0); } return remap.get(k); });
n = NP.length / 3;
// centre + scale to the target length
const bb = [0, 1, 2].map((c) => { let lo = Infinity, hi = -Infinity; for (let k = 0; k < n; k++) { lo = Math.min(lo, NP[k * 3 + c]); hi = Math.max(hi, NP[k * 3 + c]); } return [lo, hi]; });
const s = targetLength / (bb[0][1] - bb[0][0]);
const mid = bb.map(([lo, hi]) => (lo + hi) / 2);
for (let k = 0; k < n; k++) for (let c = 0; c < 3; c++) NP[k * 3 + c] = (NP[k * 3 + c] - mid[c]) * s;
// smooth normals (area-weighted)
const N = new Float64Array(n * 3);
for (let t = 0; t < NI.length; t += 3) {
  const [a, b, c] = [NI[t], NI[t + 1], NI[t + 2]];
  const u = [0, 1, 2].map((i) => NP[b * 3 + i] - NP[a * 3 + i]), w = [0, 1, 2].map((i) => NP[c * 3 + i] - NP[a * 3 + i]);
  const cr = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
  for (const v of [a, b, c]) for (let i = 0; i < 3; i++) N[v * 3 + i] += cr[i];
}
for (let k = 0; k < n; k++) { const l = Math.hypot(N[k * 3], N[k * 3 + 1], N[k * 3 + 2]) || 1; for (let i = 0; i < 3; i++) N[k * 3 + i] /= l; }

// HLM2 adds UVs when the mesh is textured (the base colour image is written next to it)
const textured = hasUV && json.materials?.[0]?.pbrMetallicRoughness?.baseColorTexture !== undefined;
const outBuf = Buffer.alloc(12 + n * 24 + (textured ? n * 8 : 0) + NI.length * 4);
outBuf.write(textured ? "HLM2" : "HLM1", 0); outBuf.writeUInt32LE(n, 4); outBuf.writeUInt32LE(NI.length, 8);
let o = 12;
for (let k = 0; k < n * 3; k++, o += 4) outBuf.writeFloatLE(NP[k], o);
for (let k = 0; k < n * 3; k++, o += 4) outBuf.writeFloatLE(N[k], o);
if (textured) for (let k = 0; k < n * 2; k++, o += 4) outBuf.writeFloatLE(NUV[k], o);
for (const k of NI) { outBuf.writeUInt32LE(k, o); o += 4; }
writeFileSync(output, outBuf);
if (textured) {
  const tex = json.textures[json.materials[0].pbrMetallicRoughness.baseColorTexture.index];
  const img = json.images[tex.source], bv = json.bufferViews[img.bufferView];
  const ext = img.mimeType === "image/png" ? "png" : "jpg";
  writeFileSync(output.replace(/\.hlm$/, `.${ext}`), bin.subarray(bv.byteOffset ?? 0, (bv.byteOffset ?? 0) + bv.byteLength));
  console.log(`texture: ${img.mimeType} ${bv.byteLength >> 10} KiB`);
}
const size = bb.map(([lo, hi]) => ((hi - lo) * s).toFixed(1));
console.log(`${input.split("/").pop()}: ${n} vertices, ${NI.length / 3} triangles, size ${size.join(" × ")} (up axis ${best.ai}, score ${best.score.toFixed(3)}) → ${output.split("/").pop()}`);
