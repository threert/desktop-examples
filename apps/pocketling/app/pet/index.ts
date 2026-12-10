// Ported from Pocketling by Kevin Ngo (https://x.com/kevin_t_ngo), https://github.com/kevintngo/pocketling, MIT.
import type { ButtonId, PetScreen, TouchPhase } from '../contract';
import type { WebGPURenderer } from 'three/webgpu';
import { PetView, allFinite } from './view';
import { Brain, FPS } from './brain';
import { Care, GREET_AFTER_H, MAX_AWAY_H } from './care';
import { CELLS } from './world';

const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
const fin = (x: number, or = 0) => (Number.isFinite(x) ? x : or);

/** The screen, plus what the desktop tells it in place of the page's visibility events. */
export interface DesktopPetScreen extends PetScreen {
  /** the window was hidden (occluded, the screen locked) or shown again */
  visibility(visible: boolean): void;
  /** the page stood still for `ms` (the Mac slept): time away, counted as upstream counts a hidden page */
  away(ms: number): void;
  /** save now (quitting) */
  save(): void;
  /** tests: the care stats and the creature's state */
  readonly debug: { care: Care; brain: Brain; view: PetView };
  /** someone touched the pet (a click, a key, the pointer over it): full frame rate again */
  attention(): void;
  /** nobody has touched it for a while: its picture follows it at fewer frames (see nextFrameMs) */
  readonly dozing: boolean;
  /** ...for longer still: fewer frames yet */
  readonly deep: boolean;
  /** asleep with the light off and nobody about: no frames at all until the next touch */
  readonly frozen: boolean;
  /** when the next frame of the creature is due (ms from now; Infinity: none) */
  nextFrameMs(): number;
}

/** Desktop port: a pet that costs next to nothing when nobody is looking. Seconds without a touch
 *  before it dozes; then its brain still runs every one of its 12 frames a second, in real time (it
 *  may decide to walk, blink, look about), but the screen is only redrawn on the frames that matter:
 *  every 6th while it only breathes, every 2nd while it moves or its eyes travel, each of a blink's 3
 *  frames, and the host is only woken for those. */
export const DOZE_AFTER_S = 20;
/** ...and after two minutes it dozes deeper: breathing and the eyes every 36th frame, a fidget every
 *  4th, a blink as its closed eye and then the open one (any touch: all 12 again) */
export const DEEP_AFTER_S = 120;
export interface PetOptions {
  fullFrames?: boolean;
  /** seconds alone before the doze (the deep one comes at 6x): --doze-after, for takes and tests */
  dozeAfter?: number;
}

export const createPetScreen = (renderer: WebGPURenderer, opts: PetOptions = {}): DesktopPetScreen => {
  const care = new Care();
  care.load();
  const brain = new Brain(care);
  const view = new PetView();

  let animT = 0;
  let sinceStep = 1;
  let kick = true;
  let dirty = false;
  let spin = 0;
  let saveT = 0;

  if (!care.fresh && care.awayHours > GREET_AFTER_H && care.lights) brain.greet();

  // doze and freeze (desktop port, see DOZE_AFTER_S)
  const clock = () => performance.now() / 1000;
  let lastTouch = clock();
  let frozenAt = 0;
  const dozeAfter = opts.dozeAfter ?? DOZE_AFTER_S, deepAfter = opts.dozeAfter !== undefined ? opts.dozeAfter * 6 : DEEP_AFTER_S;
  const dozing = () => !opts.fullFrames && clock() - lastTouch > dozeAfter;
  const deep = () => !opts.fullFrames && clock() - lastTouch > deepAfter;
  /** the frozen time counts as upstream counts time away (the care changes, the brain did not run) */
  const catchUp = () => {
    if (!frozenAt) return;
    const now = Date.now();
    if (!brain.egg) care.advance(clamp(fin((now - frozenAt) / 3.6e6), 0, MAX_AWAY_H));
    frozenAt = now;
  };
  const thaw = () => {
    if (!frozenAt) return;
    catchUp();
    frozenAt = 0;
    animT = brain.frame / FPS;
    dirty = true;
  };

  const save = () => { catchUp(); care.save(); };
  let hiddenAt = 0;
  const onVisibility = (visible: boolean) => {
    if (!visible) { save(); hiddenAt = Date.now(); return; }
    if (hiddenAt) {
      const hours = clamp(fin((Date.now() - hiddenAt) / 3.6e6), 0, MAX_AWAY_H);
      if (!brain.egg) care.advance(hours);
      if (hours > GREET_AFTER_H && care.lights && !brain.egg) brain.greet();
      hiddenAt = 0;
      if (frozenAt) frozenAt = Date.now(); // counted just now
    }
    view.invalidate();
    dirty = true;
  };
  let fillPending = false;

  const drawNow = (): boolean => {
    if (fillPending) { fillPending = false; view.fill(renderer, !care.lights); }
    if (!allFinite(brain.pose) || !allFinite(brain.props)) { brain.recover(); brain.step(); }
    if (!view.setPose(brain.pose, brain.props, !care.lights)) {
      if (view.drawn) return false;
      view.fill(renderer, !care.lights);
      return true;
    }
    view.draw(renderer);
    return true;
  };

  const nudge = () => { kick = true; };

  view.fill(renderer, !care.lights);
  brain.step();
  drawNow();
  animT = brain.frame / FPS;

  const screen: DesktopPetScreen = {
    visibility: onVisibility,
    away(ms: number) {
      const hours = clamp(fin(ms / 3.6e6), 0, MAX_AWAY_H);
      if (!brain.egg) care.advance(hours);
      if (hours > GREET_AFTER_H && care.lights && !brain.egg) brain.greet();
      view.invalidate();
      dirty = true;
    },
    save,
    debug: { care, brain, view },
    attention() { lastTouch = clock(); thaw(); },
    get dozing() { return dozing(); },
    get deep() { return deep(); },
    get frozen() { return frozenAt !== 0; },
    nextFrameMs() {
      if (frozenAt) return Infinity;
      const b = brain, perFrame = 1000 / FPS;
      if (!dozing()) return perFrame;
      const pr = b.props, dp = deep();
      let n: number;
      if (pr.bubblePop > 0 || pr.burst.age >= 0 || pr.hearts.some((h) => h.on)) n = 1;
      // a blink: its three frames; deep, its closed eye then the open one (two pictures)
      else if (b.blinkF >= 0) n = dp ? (b.blinkF === 2 ? 2 : b.blinkF === 1 ? 1 : 3 - b.blinkF) : 1;
      // the blink's last picture is half open: the open one right after it, not a stride later
      else if (!dp && b.pose.eyeOpen < 0.95 && b.pose.eyeMode === 0) n = 1;
      else {
        const acting = !!b.act || !!b.egg;
        const eyes = !dp && Math.abs(b.gx - b.gtx) + Math.abs(b.gy - b.gty) > 0.03;
        const stride = dp ? (acting ? 4 : 36) : (acting || eyes ? 2 : 6);
        // wake on the frame a fidget begins and on a blink's (deep: its closed eye, the frame after)
        n = Math.min(stride, b.nextBlink - b.frame + (dp ? 1 : 0), acting ? stride : b.nextIdle, dp ? stride : b.nextLook - b.frame);
      }
      n = Math.max(1, n);
      // on the brain's own clock: the frame `n` ahead
      return Math.max(1, ((b.frame + n) / FPS - animT) * 1000 + 1);
    },
    texture: view.target.texture,
    cells: CELLS,
    get backlight() { return care.lights ? 1 : 0.46; },

    update(dt: number): boolean {
      if (frozenAt) return false;
      // (a deep doze's tick covers up to 3 s of the creature's frames)
      dt = clamp(fin(dt), 0, 3.5);
      if (!brain.egg) care.advance(dt / 3600);
      saveT += dt;
      if (saveT > 10) { saveT = 0; save(); }
      const s = Math.abs(spin);
      brain.dizzyMeter = Math.max(0, brain.dizzyMeter + (s > 5 ? (s - 5) * 0.12 * dt : -0.5 * dt));
      if (brain.dizzyMeter > 1) { brain.dizzyMeter = 0; if (brain.act?.name !== 'dizzy') { brain.dizzy(); kick = true; } }

      animT += dt;
      if (!Number.isFinite(animT) || !Number.isFinite(brain.frame)) { brain.recover(); animT = brain.frame / FPS; }
      sinceStep += dt;
      let target = Math.floor(animT * FPS + 1e-6);
      if (kick && target <= brain.frame && sinceStep >= 0.5 / FPS) { target = brain.frame + 1; animT = target / FPS; }
      kick = false;
      if (target <= brain.frame && !dirty) return false;
      dirty = false;
      let n = 0;
      const dz = dozing();
      // dozing, a tick covers up to 36 frames: every one of them runs (none is skipped)
      while (brain.frame < target && n < (dz ? 40 : 3)) { brain.step(); n++; }
      brain.frame = Math.max(brain.frame, target);
      sinceStep = 0;
      const drew = drawNow();
      // asleep with the light off, settled, between two sleep bubbles: hold this picture
      if (dz && !care.lights && brain.mood === 'asleep' && !brain.act && brain.props.bubble === 0) { frozenAt = Date.now(); care.save(); }
      return drew;
    },

    button(id: ButtonId, down: boolean) {
      if (!down) return;
      if (id === 'a') brain.feed();
      else if (id === 'b') brain.play();
      else brain.lights();
      nudge();
    },

    touch(phase: TouchPhase, u: number, v: number) {
      if (!Number.isFinite(u) || !Number.isFinite(v)) return;
      brain.touch(phase, clamp(u, 0, 1), clamp(v, 0, 1));
      if (phase !== 'move') nudge();
    },

    motion(roll: number, pitch: number, sp: number) {
      brain.tiltRoll = clamp(-fin(roll) * 0.45, -0.3, 0.3);
      brain.tiltPitch = clamp(fin(pitch) * 0.25, -0.18, 0.18);
      spin = clamp(fin(sp), -100, 100);
    },

    dispose() {
      save();
      view.dispose();
    },
  };
  return screen;
};
