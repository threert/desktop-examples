// Ported from Pocketling by Kevin Ngo (https://x.com/kevin_t_ngo), https://github.com/kevintngo/pocketling, MIT.
export interface ButtonDims { id: 'a' | 'b' | 'c'; x: number; y: number; r: number; zs: number }

export interface Dims {
  A: number; B: number; N: number; HE: number; CROWN: number; RE: number;
  EAR_ANG: number; EAR_FROM: number; EAR_TO: number; EAR_W: number; EAR_H: number; EAR_RE: number; EAR_K: number;
  HOLE_R: number; HOLE: { x: number; y: number; z: number };
  BX: number; BY: number; BW: number; BR: number; BZT: number;
  WW: number; WR: number; LENS_T: number; LCD_Z: number; LCD_ACTIVE: number;
  BTNS: ButtonDims[]; BTN_PROUD: number; TRAVEL: number;
}

const { abs, min, max, hypot, pow, sqrt, cos, sin, PI } = Math;

export function makeProxy(d: Dims) {
  const ea = (d.EAR_ANG * PI) / 180, ux = cos(ea), uy = sin(ea);
  let s = 0;
  const seDist = (x: number, y: number) => {
    const ax = abs(x) / d.A + 1e-6, ay = abs(y) / d.B + 1e-6;
    const px = pow(ax, d.N), py = pow(ay, d.N);
    s = pow(px + py, 1 / d.N);
    const k = 1 / pow(s, d.N - 1);
    const gx = ((px / ax) * k) / d.A, gy = ((py / ay) * k) / d.B;
    return (s - 1) / sqrt(gx * gx + gy * gy);
  };
  const slab = (d2: number, z: number, h: number, r: number) => {
    const qx = d2 + r, qz = abs(z) - h + r;
    return min(max(qx, qz), 0) + hypot(max(qx, 0), max(qz, 0)) - r;
  };
  const smin = (a: number, b: number, k: number) => {
    const h = max(k - abs(a - b), 0) / k;
    return min(a, b) - h * h * k * 0.25;
  };
  const roundRect = (x: number, y: number, hw: number, r: number) => {
    const qx = abs(x) - hw + r, qy = abs(y) - hw + r;
    return min(max(qx, qy), 0) + hypot(max(qx, 0), max(qy, 0)) - r;
  };
  return function sdf(x: number, y: number, z: number): number {
    const d2 = seDist(x, y);
    const H = d.HE + d.CROWN * (1 - s * s);
    let dist = slab(d2, z, H, d.RE);
    const lx = x * ux + y * uy;
    if (lx > 1.1) {
      const ly = -x * uy + y * ux;
      const t = min(max(lx, d.EAR_FROM), d.EAR_TO);
      dist = smin(dist, slab(hypot(lx - t, ly) - d.EAR_W, z, d.EAR_H, d.EAR_RE), d.EAR_K);
      const dh = hypot(x - d.HOLE.x, y - d.HOLE.y) - d.HOLE_R;
      dist = max(dist, -dh);
    }
    if (z > 0.5) {
      const bz = max(roundRect(x - d.BX, y - d.BY, d.BW / 2, d.BR), z - d.BZT);
      dist = min(dist, bz);
      for (const b of d.BTNS) {
        const rho = hypot(x - b.x, y - b.y);
        dist = min(dist, max(rho - b.r, z - (b.zs + d.BTN_PROUD)));
      }
    }
    return dist;
  };
}
