// Cooperative work: long computations are generators that yield after a short step; `Work` runs
// them inside a time budget per frame (or per idle tick), so no frame ever waits long for them.

let stepT = 0;
/** a step should end: it has run this long (ms); cold JIT tiers make iteration counts unreliable */
export const STEP = 0.7;
export const over = () => performance.now() - stepT > STEP;
export const began = () => { stepT = performance.now(); };

/** what a long-running generator is doing (for the step report) */
export let phase = "";
export const at = (p: string) => { phase = p; };

export class Work {
  private tasks: { gen: Generator<void, void, void>; name: string }[] = [];
  /** called when a task is queued: whoever runs the work makes sure it will run (work can arrive
   *  while the page is at rest, with no frame or idle tick coming to pick it up) */
  wake: (() => void) | null = null;
  add(name: string, gen: Generator<void, void, void>) { this.tasks.push({ gen, name }); this.wake?.(); }
  /** ahead of everything queued (what the user is waiting for) */
  addFirst(name: string, gen: Generator<void, void, void>) { this.tasks.unshift({ gen, name }); this.wake?.(); }
  /** drop pending tasks of this name (a newer one replaces them) */
  cancel(name: string) { this.tasks = this.tasks.filter((t) => t.name !== name); }
  get pending() { return this.tasks.length > 0; }
  get names() { return this.tasks.map((t) => t.name); }
  has(name: string) { return this.tasks.some((t) => t.name === name); }
  /** the longest single step per task (ms): steps must stay short, frames wait for them */
  readonly worst: Record<string, number> = {};
  /** run for up to `budget` ms; true while work remains */
  run(budget: number): boolean {
    const t0 = performance.now();
    while (this.tasks.length && performance.now() - t0 < budget) {
      const t = this.tasks[0];
      const ts = performance.now();
      crumb.at = "work:" + t.name; crumb.t = ts;
      began();
      phase = "";
      const done = t.gen.next().done;
      const d = performance.now() - ts;
      const key = t.name + (phase ? ":" + phase : "");
      if (d > (this.worst[key] ?? 0)) this.worst[key] = +d.toFixed(2);
      // the step may have queued or cancelled tasks: remove this one by identity
      if (done) { const k = this.tasks.indexOf(t); if (k >= 0) this.tasks.splice(k, 1); }
    }
    return this.tasks.length > 0;
  }
}

/** run a generator to the end at once (tests, tools) */
export function finish<T>(g: Generator<void, T, void>): T {
  for (;;) { const r = g.next(); if (r.done) return r.value; }
}

/** the last thing the page did (the watchdog names it when the thread was blocked) */
export const crumb = { at: "", t: 0 };
export function mark(what: string) { crumb.at = what; crumb.t = performance.now(); }
