// Which window pixels the helmet covers, for click-through: its triangles rasterized into a grid
// of `cell`-px cells. Built lazily on the first hit query after the pose changed (≈1 ms for the
// helmet's 15k triangles), then every query is one array lookup — a ray against the mesh would
// cost a full triangle sweep per mouse move.
import * as THREE from "three/webgpu";

export class HitMask {
  /** set when the pose (or the camera) changed: the next query rebuilds */
  dirty = true;
  private readonly cols: number;
  private readonly rows: number;
  private readonly grid: Uint8Array;
  private readonly mvp = new THREE.Matrix4();
  private readonly v = new THREE.Vector3();

  constructor(private readonly root: THREE.Object3D, private readonly camera: THREE.Camera, private readonly w: number, private readonly h: number, private readonly cell = 3) {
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
    const { cols, rows, grid, v, mvp } = this;
    grid.fill(0);
    this.camera.updateMatrixWorld();
    this.root.updateWorldMatrix(true, true);
    const sx = this.w / this.cell / 2, sy = this.h / this.cell / 2;
    this.root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || !o.visible) return;
      const pos = mesh.geometry.getAttribute("position");
      const index = mesh.geometry.getIndex();
      mvp.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse).multiply(o.matrixWorld);
      const px = new Float32Array(pos.count), py = new Float32Array(pos.count);
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i).applyMatrix4(mvp);
        px[i] = (v.x + 1) * sx;
        py[i] = (1 - v.y) * sy;
        // the vertex's own cell: sub-cell triangles still count
        const cx = px[i] | 0, cy = py[i] | 0;
        if (cx >= 0 && cy >= 0 && cx < cols && cy < rows) grid[cy * cols + cx] = 1;
      }
      const tris = index ? index.count / 3 : pos.count / 3;
      for (let t = 0; t < tris; t++) {
        const a = index ? index.getX(t * 3) : t * 3, b = index ? index.getX(t * 3 + 1) : t * 3 + 1, c = index ? index.getX(t * 3 + 2) : t * 3 + 2;
        const ax = px[a], ay = py[a], bx = px[b], by = py[b], cx = px[c], cy = py[c];
        const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))), x1 = Math.min(cols - 1, Math.floor(Math.max(ax, bx, cx)));
        const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy))), y1 = Math.min(rows - 1, Math.floor(Math.max(ay, by, cy)));
        if (x0 > x1 || y0 > y1) continue;
        const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
        if (area === 0) continue;
        const s = area > 0 ? 1 : -1; // either winding (back faces cover pixels too)
        for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
          const qx = x + 0.5, qy = y + 0.5;
          if (s * ((bx - ax) * (qy - ay) - (by - ay) * (qx - ax)) < 0) continue;
          if (s * ((cx - bx) * (qy - by) - (cy - by) * (qx - bx)) < 0) continue;
          if (s * ((ax - cx) * (qy - cy) - (ay - cy) * (qx - cx)) < 0) continue;
          grid[y * cols + x] = 1;
        }
      }
    });
    this.dirty = false;
  }
}
