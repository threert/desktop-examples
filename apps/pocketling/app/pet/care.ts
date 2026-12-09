// Ported from Pocketling by Kevin Ngo (https://x.com/kevin_t_ngo), https://github.com/kevintngo/pocketling, MIT.
import { readStore, writeStore } from '../desktop';

export type Mood = 'happy' | 'content' | 'hungry' | 'tired' | 'neglected' | 'asleep';

const RATES = {
  awake: { food: -0.21, joy: -0.17, energy: -0.155 },
  asleep: { food: -0.08, joy: -0.04, energy: +0.5 },
  miseryFactor: 1.6,
};

export const THRESH = {
  hungry: 0.3,
  tired: 0.25,
  neglected: 0.18,
  happy: 0.62,
  full: 0.85,
  exhausted: 0.15,
};

export const GAINS = {
  feed: { food: +0.3, joy: +0.04 },
  play: { joy: +0.24, energy: -0.07, food: -0.03 },
  pet: { joy: +0.06 },
};

export const GREET_AFTER_H = 0.33;
export const MAX_AWAY_H = 48;

// upstream keeps this in localStorage; here it is a key of the app's config file (its data dir)
const KEY = 'pocketling.pet.v1';

interface Saved { food: number; joy: number; energy: number; lights: boolean; t: number; hatched: boolean }

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

export class Care {
  food = 0.75;
  joy = 0.7;
  energy = 0.85;
  lights = true;
  hatched = false;
  awayHours = 0;
  fresh = true;

  advance(hours: number) {
    if (!Number.isFinite(hours) || hours <= 0) return;
    hours = Math.min(hours, MAX_AWAY_H);
    while (hours > 0) {
      const h = Math.min(hours, 0.05);
      hours -= h;
      const r = this.lights ? RATES.awake : RATES.asleep;
      const misery = this.lights && (this.food < 0.12 || this.energy < 0.08) ? RATES.miseryFactor : 1;
      this.food = clamp01(this.food + r.food * h);
      this.joy = clamp01(this.joy + r.joy * h * misery);
      this.energy = clamp01(this.energy + r.energy * h);
    }
  }

  mood(): Mood {
    if (!this.lights) return 'asleep';
    if (this.joy < THRESH.neglected) return 'neglected';
    if (this.food < THRESH.hungry) return 'hungry';
    if (this.energy < THRESH.tired) return 'tired';
    if (this.joy > THRESH.happy) return 'happy';
    return 'content';
  }

  add(d: Partial<Record<'food' | 'joy' | 'energy', number>>) {
    this.food = clamp01(this.food + (d.food ?? 0));
    this.joy = clamp01(this.joy + (d.joy ?? 0));
    this.energy = clamp01(this.energy + (d.energy ?? 0));
  }

  load() {
    const now = Date.now();
    let s: Saved | null = null;
    try { s = readStore<Saved>(KEY); } catch { s = null; }
    if (!s || typeof s.t !== 'number') { this.fresh = true; return; }
    this.fresh = false;
    this.food = clamp01(s.food); this.joy = clamp01(s.joy); this.energy = clamp01(s.energy);
    this.lights = s.lights !== false;
    this.hatched = !!s.hatched;
    this.awayHours = Math.min(MAX_AWAY_H, Math.max(0, (now - s.t) / 3.6e6));
    if (this.hatched) this.advance(this.awayHours);
  }

  save() {
    const s: Saved = { food: this.food, joy: this.joy, energy: this.energy, lights: this.lights, t: Date.now(), hatched: this.hatched };
    try { writeStore(KEY, s); } catch {}
  }
}
