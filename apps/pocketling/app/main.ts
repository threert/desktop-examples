// Ported from Pocketling by Kevin Ngo (https://x.com/kevin_t_ngo), https://github.com/kevintngo/pocketling, MIT.
//
// Pocketling, a desktop pet on ThreeRT.
// A glossy keychain toy lives on the desktop with a little monster on its screen, a Tumblenub, to
// feed, play with and put to bed. Boot: the renderer, the toy's model from the app's resources,
// the creature's screen, then the host's hooks (__desktop_hit / __desktop_input / __desktop_quit).
import { NoColorSpace, Texture } from 'three/webgpu';
import { canvas, desktop, sys } from './desktop';
import { Device, type Port } from './device/device';
import { createPetScreen } from './pet/index';
import { Desk } from './desk';

/** the pet's window, logical points (the desktop target's Spec size) */
const PET = { w: 360, h: 372 };

async function main() {
  const info = desktop.info();
  const scene = info.scene ?? '';
  if (info.recording || scene === 'desk') {
    // a recording is the same every time: a seeded Math.random (the creature's whims)
    let s = 0x9e3779b9;
    Math.random = () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t ^= t + Math.imul(t ^ (t >>> 7), 61 | t); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }
  const dpr = window.devicePixelRatio || 1;
  let desk: Desk | null = null;
  let port: Port;
  let W = window.innerWidth, H = window.innerHeight;
  if (scene === 'desk') {
    // headless, on a simulated desktop (recordings): the window is PET-sized, somewhere on it
    const img = desktop.readBinary('desk-wallpaper.jpg');
    if (!img) throw new Error('desk: desk-wallpaper.jpg is not in the resources');
    const bytes = new Uint8Array(img);
    const bitmap = await createImageBitmap({ type: 'image/jpeg', size: bytes.length, arrayBuffer: () => Promise.resolve(bytes.slice().buffer) } as unknown as Blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    const wall = new Texture(bitmap as unknown as HTMLImageElement);
    wall.flipY = false;
    wall.colorSpace = NoColorSpace;
    wall.needsUpdate = true;
    desk = new Desk(W, H, PET.w, PET.h, dpr, dpr * 2, wall, Math.round(W * 0.56), Math.round(H * 0.3));
    port = desk;
    W = PET.w; H = PET.h;
  } else {
    port = {
      frame: () => desktop.windowFrame?.() ?? null,
      cursor: () => desktop.cursor?.() ?? null,
      move: (x, y) => desktop.setFrame(x, y, W, H),
      focus: () => desktop.focus(),
      setCursor: (n) => desktop.setCursor?.(n),
    };
  }
  // on the desk the pet is drawn at 2x the desk's scale, for the recording's close-ups
  const device = new Device(canvas, port, W, H, desk ? dpr * 2 : dpr);
  device.sound.enabled = !info.headless;
  const buf = desktop.readBinary('pocketling.glb');
  if (!buf) throw new Error('pocketling.glb is not in the resources');
  const { model, mats } = await device.load(buf);
  if (desk) {
    device.renderer.setPixelRatio(dpr);
    device.renderer.setSize(desk.W, desk.H, false);
    device.output = desk.target;
    desk.device = device;
    device.afterRender = () => desk!.render(device.renderer);
  }
  // --full-frames: every frame a full render and no doze, as before the resting-frame work (to measure it)
  const fullFrames = (info.args ?? []).includes('--full-frames');
  device.fullFrames = fullFrames;
  // --doze-after <s>: rest sooner (a take that shows the pet left alone); the default is 20 s
  const args = info.args ?? [], da = args.indexOf('--doze-after');
  const dozeAfter = da >= 0 && Number.isFinite(Number(args[da + 1])) ? Number(args[da + 1]) : undefined;
  const pet = createPetScreen(device.renderer, { fullFrames, dozeAfter });
  device.build(model, mats, pet);

  const g = globalThis as any;
  g.__desktop_hit = (x: number, y: number) => device.pick(x, y) !== null;
  g.__desktop_input = (kind: string, a: number, b: number, c: number, text?: string) => device.input(kind, a, b, c, text);
  g.__desktop_quit = () => pet.save();
  // --stats-json: what the frames were (the host adds its own times)
  g.__desktop_stats = () => JSON.stringify({ ...device.counts, drawn: device.drawn, dozing: pet.dozing, deep: pet.deep, frozen: pet.frozen, fullFrames });
  desktop.setFps(60);
  device.start();
  console.log(`[pocketling] ready: ${W}x${H}@${dpr}${desk ? ' on the desk' : ''}, care ${JSON.stringify({ food: +pet.debug.care.food.toFixed(2), joy: +pet.debug.care.joy.toFixed(2), energy: +pet.debug.care.energy.toFixed(2), hatched: pet.debug.care.hatched })}`);

  // tests and recordings
  g.__pocketling = {
    device, pet, desk, sys,
    get frames() { return device.drawn; },
    wait: (ms: number) => new Promise((r) => setTimeout(r, ms)),
  };
}

(globalThis as any).__pocketling_boot = main().catch((e) => {
  console.error('pocketling boot failed:', e?.stack ?? e);
  sys.exit(1);
});
