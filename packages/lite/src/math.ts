// The little matrix math the renderer needs. The normal matrix follows three.js's
// Matrix3.getNormalMatrix (setFromMatrix4 → invert → transpose) operation for operation, so the
// two produce the same float32 values. Column-major, like WGSL and three.

/** Inverse transpose of the upper-left 3×3 of a column-major 4×4 (three's getNormalMatrix). */
export function normalMatrix(m: ArrayLike<number>, out: Float64Array = new Float64Array(9)): Float64Array {
  // setFromMatrix4
  const n11 = m[0], n21 = m[1], n31 = m[2];
  const n12 = m[4], n22 = m[5], n32 = m[6];
  const n13 = m[8], n23 = m[9], n33 = m[10];
  // invert (three's Matrix3.invert)
  const t11 = n33 * n22 - n32 * n23, t12 = n32 * n13 - n33 * n12, t13 = n23 * n12 - n22 * n13;
  const det = n11 * t11 + n21 * t12 + n31 * t13;
  if (det === 0) { out.fill(0); return out; }
  const detInv = 1 / det;
  const e = [
    t11 * detInv,
    (n31 * n23 - n33 * n21) * detInv,
    (n32 * n21 - n31 * n22) * detInv,
    t12 * detInv,
    (n33 * n11 - n31 * n13) * detInv,
    (n31 * n12 - n32 * n11) * detInv,
    t13 * detInv,
    (n21 * n13 - n23 * n11) * detInv,
    (n22 * n11 - n21 * n12) * detInv,
  ];
  // transpose
  out[0] = e[0]; out[1] = e[3]; out[2] = e[6];
  out[3] = e[1]; out[4] = e[4]; out[5] = e[7];
  out[6] = e[2]; out[7] = e[5]; out[8] = e[8];
  return out;
}

/** a × b, column-major 4×4. */
export function multiply(a: ArrayLike<number>, b: ArrayLike<number>, out: Float64Array = new Float64Array(16)): Float64Array {
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  }
  return out;
}

/** The z of a world point after projection × view (perspective divide included), for sorting. */
export function projectedZ(projView: ArrayLike<number>, x: number, y: number, z: number): number {
  const w = 1 / (projView[3] * x + projView[7] * y + projView[11] * z + projView[15]);
  return (projView[2] * x + projView[6] * y + projView[10] * z + projView[14]) * w;
}
