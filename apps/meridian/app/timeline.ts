// The time scrubber along the bottom: a histogram of photos over the years, mapped so busy years
// get more room (a blend of calendar time and photo count), a playhead with the date, a play
// button and a Trips button.
import * as THREE from "three/webgpu";
import { monthYear, dayMonthYear, t as tr } from "./i18n.ts";
import { COLORS, Sprite2D, font, glass, rrect, textWidth } from "./ui.ts";

const LIN = 0.3;

export class TimeMap {
  private xs: Float64Array;
  constructor(public first: number, public last: number, times: ArrayLike<number>) {
    const N = 1024;
    this.xs = new Float64Array(N + 1);
    const n = times.length;
    let j = 0;
    for (let i = 0; i <= N; i++) {
      const t = first + ((last - first) * i) / N;
      while (j < n && times[j] <= t) j++;
      this.xs[i] = LIN * (i / N) + (1 - LIN) * (n ? j / n : i / N);
    }
    const x0 = this.xs[0], x1 = this.xs[N];
    for (let i = 0; i <= N; i++) this.xs[i] = (this.xs[i] - x0) / Math.max(1e-9, x1 - x0);
  }
  x(t: number) {
    const N = this.xs.length - 1;
    const f = ((t - this.first) / Math.max(1, this.last - this.first)) * N;
    if (f <= 0) return 0;
    if (f >= N) return 1;
    const i = Math.floor(f);
    return this.xs[i] + (this.xs[i + 1] - this.xs[i]) * (f - i);
  }
  t(x: number) {
    const xs = this.xs, N = xs.length - 1;
    if (x <= 0) return this.first;
    if (x >= 1) return this.last;
    let lo = 0, hi = N;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (xs[m] <= x) lo = m; else hi = m; }
    const k = (x - xs[lo]) / Math.max(1e-12, xs[hi] - xs[lo]);
    return this.first + ((this.last - this.first) * (lo + k)) / N;
  }
}

export class Timeline {
  group = new THREE.Group();
  bar: Sprite2D;
  head: Sprite2D;
  play: Sprite2D;
  trips: Sprite2D;
  x0 = 0;
  x1 = 1;
  y = 0;
  W = 1;
  H = 1;
  playing = false;
  private lastLabel = "";
  private hoverPlay = false;
  private hoverTrips = false;
  tripCount = 0;

  constructor(public map: TimeMap, private times: ArrayLike<number>) {
    this.bar = new Sprite2D(100, 46, undefined, 95);
    this.head = new Sprite2D(180, 70, undefined, 97);
    this.play = new Sprite2D(40, 40, undefined, 96);
    this.trips = new Sprite2D(120, 34, undefined, 96);
    this.group.add(this.bar.mesh, this.head.mesh, this.play.mesh, this.trips.mesh);
  }

  layout(W: number, H: number) {
    this.W = W; this.H = H;
    const tw = Math.ceil(textWidth(tr("trips"), font(13, 600)) + (this.tripCount ? textWidth(String(this.tripCount), font(11, 500)) + 8 : 0)) + 52;
    this.x0 = 78; this.x1 = W - tw - 46;
    this.y = H - 62;
    this.bar.resize(this.x1 - this.x0, 46);
    this.bar.at(this.x0, this.y - 8);
    this.bar.redraw((g, w, h) => this.drawBar(g, w, h));
    this.play.at(24, this.y - 5);
    this.drawPlay();
    this.trips.resize(tw, 34);
    this.trips.at(W - tw - 22, this.y);
    this.drawTrips();
  }

  private drawBar(g: OffscreenCanvasRenderingContext2D, w: number, h: number) {
    const { map } = this;
    // photos per column of 3 px
    const cols = Math.max(1, Math.floor(w / 3));
    const counts = new Float32Array(cols);
    for (let i = 0; i < this.times.length; i++) {
      const c = Math.min(cols - 1, Math.floor(map.x(this.times[i]) * cols));
      counts[c]++;
    }
    let max = 1;
    for (const c of counts) max = Math.max(max, c);
    const base = 26;
    g.fillStyle = "rgba(244,239,230,0.10)";
    g.fillRect(0, base, w, 1);
    for (let c = 0; c < cols; c++) {
      if (!counts[c]) continue;
      const v = Math.sqrt(counts[c] / max);
      const bh = Math.max(1.5, v * 22);
      g.fillStyle = `rgba(255,197,110,${0.25 + 0.5 * v})`;
      g.fillRect(c * 3, base - bh, 2, bh);
    }
    // years
    g.font = font(10.5, 500);
    g.textBaseline = "top";
    const y0 = new Date(map.first).getFullYear(), y1 = new Date(map.last).getFullYear();
    let lastX = -100;
    for (let y = y0; y <= y1 + 1; y++) {
      const t = new Date(y, 0, 1).getTime();
      if (t < map.first || t > map.last) continue;
      const x = map.x(t) * w;
      g.fillStyle = "rgba(244,239,230,0.22)";
      g.fillRect(Math.round(x), base - 3, 1, 8);
      const label = String(y);
      const lw = textWidth(label, font(10.5, 500));
      if (x - lastX < lw + 10) continue;
      g.fillStyle = COLORS.faint;
      g.fillText(label, x + 3, base + 6);
      lastX = x;
    }
  }

  drawPlay() {
    this.play.redraw((g) => {
      g.beginPath();
      g.arc(20, 20, 17, 0, Math.PI * 2);
      g.fillStyle = this.hoverPlay ? "rgba(255,197,110,0.22)" : "rgba(10,14,24,0.55)";
      g.fill();
      g.strokeStyle = "rgba(255,197,110,0.55)";
      g.lineWidth = 1;
      g.stroke();
      g.fillStyle = COLORS.gold;
      if (this.playing) { g.fillRect(14, 13, 4, 14); g.fillRect(22, 13, 4, 14); }
      else { g.beginPath(); g.moveTo(16, 12); g.lineTo(28, 20); g.lineTo(16, 28); g.closePath(); g.fill(); }
    });
  }

  drawTrips() {
    this.trips.redraw((g, w, h) => {
      glass(g, 0.5, 0.5, w - 1, h - 1, h / 2, this.hoverTrips ? 0.75 : 0.55);
      if (this.hoverTrips) { rrect(g, 0.5, 0.5, w - 1, h - 1, h / 2); g.strokeStyle = "rgba(255,197,110,0.6)"; g.stroke(); }
      // a small arc icon
      g.strokeStyle = COLORS.gold;
      g.lineWidth = 1.6;
      g.beginPath();
      g.moveTo(14, 22);
      g.quadraticCurveTo(21, 6, 28, 22);
      g.stroke();
      g.fillStyle = COLORS.gold;
      g.beginPath(); g.arc(14, 22, 2.4, 0, 7); g.fill();
      g.beginPath(); g.arc(28, 22, 2.4, 0, 7); g.fill();
      g.font = font(13, 600);
      g.textBaseline = "middle";
      g.fillStyle = COLORS.ivory;
      g.fillText(tr("trips"), 36, h / 2 + 0.5);
      if (this.tripCount) {
        const tw = g.measureText(tr("trips")).width;
        g.font = font(11, 500);
        g.fillStyle = COLORS.goldDim;
        g.fillText(String(this.tripCount), 36 + tw + 6, h / 2 + 1);
      }
    });
  }

  /** move the playhead to time `ms` (redraws the date only when it changes) */
  setTime(ms: number, atEnd: boolean, coarse = false) {
    const x = this.x0 + this.map.x(ms) * (this.x1 - this.x0);
    this.head.at(x - 90, this.y - 52);
    // while playing the day would change every frame: show the month
    const label = atEnd ? "" : coarse ? monthYear(ms) : dayMonthYear(ms);
    if (label !== this.lastLabel) {
      this.lastLabel = label;
      this.head.redraw((g, w) => {
        g.fillStyle = "rgba(255,230,190,0.9)";
        g.fillRect(w / 2 - 0.75, 34, 1.5, 28);
        g.beginPath(); g.arc(w / 2, 46 + 4, 3.2, 0, 7); g.fillStyle = "#fff4e0"; g.fill();
        if (!label) return;
        g.font = font(12, 600);
        const tw = g.measureText(label).width;
        glass(g, w / 2 - tw / 2 - 10, 6, tw + 20, 24, 12, 0.7);
        g.fillStyle = COLORS.ivory;
        g.textBaseline = "middle";
        g.fillText(label, w / 2 - tw / 2, 18.5);
      });
    }
  }

  /** time for a screen x */
  timeAt(x: number) { return this.map.t((x - this.x0) / (this.x1 - this.x0)); }
  overBar(x: number, y: number) { return x >= this.x0 - 6 && x <= this.x1 + 6 && y >= this.y - 30 && y <= this.y + 40; }
  overPlay(x: number, y: number) { return Math.hypot(x - 44, y - (this.y + 15)) < 22; }
  overTrips(x: number, y: number) { return this.trips.contains(x, y); }

  hover(x: number, y: number): boolean {
    const p = this.overPlay(x, y), t = this.overTrips(x, y);
    let changed = false;
    if (p !== this.hoverPlay) { this.hoverPlay = p; this.drawPlay(); changed = true; }
    if (t !== this.hoverTrips) { this.hoverTrips = t; this.drawTrips(); changed = true; }
    return changed;
  }
  setPlaying(on: boolean) { if (on !== this.playing) { this.playing = on; this.drawPlay(); } }
  set opacity(v: number) { for (const s of [this.bar, this.head, this.play, this.trips]) s.target = v; }
  step(dt: number) { let b = false; for (const s of [this.bar, this.head, this.play, this.trips]) b = s.step(dt, 0.15) || b; return b; }
}
