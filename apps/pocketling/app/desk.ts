// Ported from Pocketling by Kevin Ngo (https://x.com/kevin_t_ngo), https://github.com/kevintngo/pocketling, MIT.
//
// A desk for recordings.
// Videos are rendered headless on the host's virtual clock (--record), so there is no real desktop
// to film, and filming anyone's screen is out of the question. `--scene desk` puts the pet on a
// simulated one instead: a stock wallpaper (a file the recording tool puts next to the resources),
// the pet's window drawn where it is, and a pointer. The director script moves the pointer and
// presses buttons through `desk.pointer()`; the desk forwards that to the pet in window coordinates,
// as the host would (moves over transparent pixels as "near", the mouse held by a press), and plays
// the window server for the pet's own window drags (`Port`).
import { NodeMaterial, QuadMesh, RenderTarget, Texture, Vector4, type WebGPURenderer } from 'three/webgpu';
import { screenCoordinate, texture, uniform, vec2, vec4 } from 'three/tsl';
import { wgsl } from './device/tsl';
import type { Device, Port } from './device/device';

const deskFn = wgsl(/* wgsl */ `
fn pkf_desk(frag: vec2f, wall: vec3f, pet: vec4f, win: vec4f, cur0: vec4f, zoom: f32) -> vec4f {
  var cur = cur0;
  cur.z = cur0.z * zoom;
  // the pet's window over the wallpaper (premultiplied, in display values, as the compositor does)
  let inWin = all(frag >= win.xy) && all(frag < win.xy + win.zw);
  var c = wall;
  if (inWin) { c = pet.rgb + wall * (1.0 - pet.a); }
  // the pointer: an arrow, white with a dark rim (cur.w > 0.5: pressed, a soft ring under it)
  let s = cur.z;
  let p = (frag - cur.xy) / s;
  if (cur.w > 0.5) {
    let r = length(frag - cur.xy);
    let ring = smoothstep(16.0 * s, 13.0 * s, r) * 0.28;
    c = mix(c, vec3f(1.0), ring);
  }
  let d = pk_arrow(p) * s;
  let rim = smoothstep(1.2, 0.2, d + 1.4 * s);
  let body = smoothstep(0.6, -0.4, d + 0.2);
  let shadow = smoothstep(4.0 * s, 0.0, pk_arrow((frag - cur.xy - vec2f(1.0, 2.5) * s) / s) * s) * 0.22;
  c = c * (1.0 - shadow);
  c = mix(c, vec3f(0.05), rim);
  c = mix(c, vec3f(0.98), body * (1.0 - rim) );
  return vec4f(c, 1.0);
}`, [wgsl(/* wgsl */ `
fn pk_arrow(p: vec2f) -> f32 {
  // a plain arrow pointer, tip at the origin: (0,0) (0,16.5) (4,12.8) (6.6,18.6) (9,17.6) (6.4,11.8) (11.6,11.8)
  var v = array<vec2f, 7>(vec2f(0.0, 0.0), vec2f(0.0, 16.5), vec2f(4.0, 12.8), vec2f(6.6, 18.6), vec2f(9.0, 17.6), vec2f(6.4, 11.8), vec2f(11.6, 11.8));
  var d = dot(p - v[0], p - v[0]);
  var s = 1.0;
  var j = 6;
  for (var i = 0; i < 7; i++) {
    let e = v[j] - v[i];
    let w = p - v[i];
    let b = w - e * clamp(dot(w, e) / dot(e, e), 0.0, 1.0);
    d = min(d, dot(b, b));
    let c = vec3<bool>(p.y >= v[i].y, p.y < v[j].y, e.x * w.y > e.y * w.x);
    if (all(c) || all(!c)) { s = -s; }
    j = i;
  }
  return s * sqrt(d);
}`)]);

export class Desk implements Port {
  readonly win = new Vector4();
  readonly ptr = new Vector4(-100, -100, 1, 0);
  /** the virtual camera: x, y = the desk point in the middle of the picture, z = zoom */
  readonly view = new Vector4();
  private held = 0;
  private overWindow = false;
  readonly target: RenderTarget;
  private readonly quad: QuadMesh;
  device!: Device;
  focused = false;
  cursorName = 'default';

  constructor(readonly W: number, readonly H: number, petW: number, petH: number, dpr: number, petDpr: number, wallpaper: Texture, x: number, y: number) {
    this.win.set(x, y, petW, petH);
    this.view.set(W / 2, H / 2, 1, 0);
    this.target = new RenderTarget(Math.round(petW * petDpr), Math.round(petH * petDpr), { depthBuffer: false });
    const winU = uniform(this.win), ptrU = uniform(this.ptr), viewU = uniform(this.view);
    // the virtual camera: the desk point at the middle of the picture, and the zoom
    const deskPt = screenCoordinate.div(dpr).sub(vec2(W / 2, H / 2)).div(viewU.z).add(viewU.xy);
    const petUV = deskPt.sub(winU.xy).div(winU.zw);
    // the pointer is drawn in picture space (scaled by the zoom), the rest in desk space
    const curScreen = vec4(ptrU.xy.sub(viewU.xy).mul(viewU.z).add(vec2(W / 2, H / 2)), ptrU.z, ptrU.w);
    const winScreen = vec4(winU.xy.sub(viewU.xy).mul(viewU.z).add(vec2(W / 2, H / 2)), winU.zw.mul(viewU.z));
    const m = new NodeMaterial();
    m.fragmentNode = deskFn({
      frag: screenCoordinate.div(dpr), wall: texture(wallpaper, deskPt.div(vec2(W, H))).rgb,
      pet: texture(this.target.texture, petUV.clamp(0, 1)), win: winScreen, cur0: curScreen, zoom: viewU.z,
    });
    m.depthTest = m.depthWrite = false;
    this.quad = new QuadMesh(m);
  }

  render(renderer: WebGPURenderer) {
    renderer.setRenderTarget(null);
    this.quad.render(renderer);
  }

  // ---- Port: the window server, for the pet
  frame() { return [this.win.x, this.win.y, this.win.z, this.win.w]; }
  cursor() { return [this.ptr.x, this.ptr.y]; }
  move(x: number, y: number) { this.win.x = x; this.win.y = y; }
  focus() { this.focused = true; }
  setCursor(name: string) { this.cursorName = name; }

  /** the director's camera */
  setView(x: number, y: number, zoom: number) {
    this.view.set(x, y, zoom, 0);
    this.device.deskDirty = true;
    this.device.wake();
  }

  // ---- the director's hand
  /** kind: move | down | up | wheel; x, y in desk points */
  pointer(kind: 'move' | 'down' | 'up' | 'wheel', x: number, y: number, button = 0, dx = 0, dy = 0) {
    this.ptr.x = x; this.ptr.y = y;
    const d = this.device;
    const lx = x - this.win.x, ly = y - this.win.y;
    const inside = lx >= 0 && ly >= 0 && lx < this.win.z && ly < this.win.w;
    if (kind === 'down') {
      if (inside && d.pick(lx, ly)) { this.held++; this.ptr.w = 1; d.input('down', lx, ly, button); }
    } else if (kind === 'up') {
      this.ptr.w = 0;
      if (this.held) { this.held = 0; d.input('up', lx, ly, button); }
    } else if (kind === 'wheel') {
      if (inside) d.input('wheel', dx, dy, 0);
    } else if (this.held) {
      d.input('move', lx, ly, 0);
    } else if (inside) {
      this.overWindow = true;
      d.input(d.pick(lx, ly) ? 'move' : 'near', lx, ly, 0);
    } else if (this.overWindow) {
      this.overWindow = false;
      d.input('leave', 0, 0, 0);
    }
    d.deskDirty = true;
    d.wake();
  }
}
