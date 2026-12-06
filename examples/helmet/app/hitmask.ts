// Which window pixels a set of meshes covers, for click-through: their triangles rasterized into
// a grid of `cell`-px cells. Built lazily on the first query after a change (≈1 ms for the
// helmet's 15k triangles), then every query is one array lookup — a ray against the mesh would
// cost a full triangle sweep per mouse move. Renderer-neutral: positions, indices, matrices.

export interface HitMesh {
  positions: ArrayLike<number>;
  indices: ArrayLike<number> | null;
  /** world matrix, column-major */
  matrix: ArrayLike<number>;
}

export class HitMask {
  /** set when anything moved: the next query rebuilds */
  dirty = true;
  private readonly cols: number;
  private readonly rows: number;
  private readonly grid: Uint8Array;
  private readonly m = new Float64Array(16);

  constructor(private readonly meshes: () => HitMesh[], private readonly viewProjection: () => ArrayLike<number>, private readonly w: number, private readonly h: number, private readonly cell = 3) {
    this.cols = Math.ceil(w / cell);
    this.rows = Math.ceil(h / cell);
    this.grid = new Uint8Array(this.cols * this.rows);
  }

  hit(x: number, y: number): boolean {
    if (this.dirty) this.build();
    const cx = Math.floor(x / this.cell), cy = Math.floor(y / this.cell);
    return cx >= 0 && cy >= 0 && cx < this.cols && cy < this.rows && this.grid[cy * this.cols + cx] === 1;
  }

  private build() {
    const { cols, rows, grid, m } = this;
    grid.fill(0);
    const vp = this.viewProjection();
    const sx = this.w / this.cell / 2, sy = this.h / this.cell / 2;
    for (const mesh of this.meshes()) {
      const w = mesh.matrix;
      for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) m[c * 4 + r] = vp[r] * w[c * 4] + vp[4 + r] * w[c * 4 + 1] + vp[8 + r] * w[c * 4 + 2] + vp[12 + r] * w[c * 4 + 3];
      const pos = mesh.positions, n = pos.length / 3;
      const px = new Float32Array(n), py = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
        const iw = 1 / (m[3] * x + m[7] * y + m[11] * z + m[15]);
        px[i] = ((m[0] * x + m[4] * y + m[8] * z + m[12]) * iw + 1) * sx;
        py[i] = (1 - (m[1] * x + m[5] * y + m[9] * z + m[13]) * iw) * sy;
        const cx = px[i] | 0, cy = py[i] | 0; // the vertex's own cell: sub-cell triangles count
        if (cx >= 0 && cy >= 0 && cx < cols && cy < rows) grid[cy * cols + cx] = 1;
      }
      const idx = mesh.indices;
      const tris = idx ? idx.length / 3 : n / 3;
      for (let t = 0; t < tris; t++) {
        const a = idx ? idx[t * 3] : t * 3, b = idx ? idx[t * 3 + 1] : t * 3 + 1, c = idx ? idx[t * 3 + 2] : t * 3 + 2;
        const ax = px[a], ay = py[a], bx = px[b], by = py[b], cx = px[c], cy = py[c];
        const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))), x1 = Math.min(cols - 1, Math.floor(Math.max(ax, bx, cx)));
        const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy))), y1 = Math.min(rows - 1, Math.floor(Math.max(ay, by, cy)));
        if (x0 > x1 || y0 > y1) continue;
        const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
        if (area === 0) continue;
        const s = area > 0 ? 1 : -1; // either winding: back faces cover pixels too
        for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
          const qx = x + 0.5, qy = y + 0.5;
          if (s * ((bx - ax) * (qy - ay) - (by - ay) * (qx - ax)) < 0) continue;
          if (s * ((cx - bx) * (qy - by) - (cy - by) * (qx - bx)) < 0) continue;
          if (s * ((ax - cx) * (qy - cy) - (ay - cy) * (qx - cx)) < 0) continue;
          grid[y * cols + x] = 1;
        }
      }
    }
    this.dirty = false;
  }
}
