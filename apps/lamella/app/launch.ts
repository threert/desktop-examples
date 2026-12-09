// `--scene launch`: the 35 s take for the launch film (take T1). Deterministic: a fixed seed, the
// simulation stepped on a fixed clock, the pointer a function of time. Windowed, the desktop shows
// through the window until the film forms and after it bursts; headless (`--record`) the page
// draws the desktop picture itself.
//
//   0.0– 1.5   the desktop
//   1.5– 3.7   the film forms: a disc of film grows from the middle, the lights go down
//   3.7– 9.5   it drains: thick colour bands slide down, black film opens at the top
//   9.5–13.0   the pointer drags an S through it
//  13.0–18.5   eddies settle, thin film rises from the bottom in plumes
//  18.5–22.0   the pointer stirs a loop: a vortex
//  22.0–28.5   the film thins to gold and black, the light warms
//  28.5–29.2   the pointer comes to rest and clicks: the film bursts from there
//  29.2–35.0   the desktop; the app quits
import type { SimParams } from "./sim.ts";

export const LAUNCH = {
  seed: 7,
  form: 1.5,
  formDur: 2.2,
  burst: 29.2,
  end: 35.0,
  origin: [0.5, 0.52] as [number, number],
};

type Keys = [number, number][];
const smooth = (k: number) => k * k * (3 - 2 * k);
/** piecewise smooth between keyframes [time, value] */
export function track(t: number, keys: Keys): number {
  if (t <= keys[0][0]) return keys[0][1];
  for (let i = 1; i < keys.length; i++) {
    const [t1, v1] = keys[i];
    if (t <= t1) {
      const [t0, v0] = keys[i - 1];
      return v0 + (v1 - v0) * smooth((t - t0) / Math.max(1e-6, t1 - t0));
    }
  }
  return keys[keys.length - 1][1];
}

/** the film's and the studio's parameters over the take */
export function launchParams(t: number): { sim: Partial<SimParams>; keyI: number; fillI: number; stripI: number; exposure: number; backDim: number } {
  return {
    sim: {
      // the colour bands come back up mid-take, then the film thins to gold and black
      bottom: track(t, [[0, 0.42], [10, 0.48], [15, 0.68], [21, 0.62], [27, 0.46]]),
      gamma: track(t, [[0, 2.4], [16, 2.3], [28, 2.9]]),
      regen: track(t, [[0, 0.5], [10, 0.6], [14, 0.66], [24, 0.62], [28, 0.5]]),
      buoyancy: track(t, [[0, 38], [14, 42], [28, 40]]),
    },
    keyI: track(t, [[0, 0.5], [22, 0.52], [27.5, 0.6]]),
    fillI: track(t, [[0, 0.09], [27, 0.07]]),
    stripI: track(t, [[0, 0.9], [27, 1.0]]),
    exposure: track(t, [[0, 1.0], [24, 1.0], [28, 1.06]]),
    backDim: track(t, [[0, 0.014], [28, 0.012]]),
  };
}

export interface PointerAt { x: number; y: number; alpha: number; down: boolean }

const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
const ease = (k: number) => (k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2);

/** the drawn pointer at time t, in uv (0..1 of the screen); null when off */
export function launchPointer(t: number): PointerAt | null {
  // stir 1: in from the lower right, an S through the middle, out to the left
  if (t >= 9.0 && t < 13.6) {
    const k = Math.min(1, Math.max(0, (t - 9.5) / 3.5));
    const e = ease(k);
    const x = lerp(0.86, 0.16, e);
    const y = 0.56 + 0.17 * Math.sin(e * Math.PI * 2.0 + 0.3) * (1 - 0.3 * e);
    const alpha = Math.min(1, (t - 9.0) / 0.4) * Math.min(1, (13.6 - t) / 0.45);
    return { x, y, alpha, down: false };
  }
  // stir 2: a loop and a half in the lower right
  if (t >= 18.0 && t < 22.6) {
    const k = Math.min(1, Math.max(0, (t - 18.5) / 3.4));
    const a = -Math.PI * 0.5 + ease(k) * Math.PI * 3.1;
    const r = 0.11 + 0.03 * Math.sin(k * 7);
    const x = 0.66 + r * Math.cos(a) * 0.72;
    const y = 0.64 + r * Math.sin(a);
    const alpha = Math.min(1, (t - 18.0) / 0.4) * Math.min(1, (22.6 - t) / 0.45);
    return { x, y, alpha, down: false };
  }
  // the click: the pointer drifts in, settles, clicks
  if (t >= 27.8 && t < LAUNCH.burst + 0.5) {
    const k = Math.min(1, Math.max(0, (t - 27.9) / 1.0));
    const e = ease(k);
    const x = lerp(0.70, 0.58, e);
    const y = lerp(0.74, 0.44, e);
    const alpha = Math.min(1, (t - 27.8) / 0.3) * Math.min(1, (LAUNCH.burst + 0.5 - t) / 0.3);
    return { x, y, alpha, down: t >= LAUNCH.burst - 0.1 && t < LAUNCH.burst + 0.05 };
  }
  return null;
}
