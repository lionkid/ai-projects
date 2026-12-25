/**
 * TimingDiagram: a multi-lane signal chart on a canvas (logic-analyser style).
 *
 * Lanes are `digital` (step waveform), `analog` (line) or `bus` (labelled value segments).
 * Feed it live with `push(t, values)` and a rolling `window`, or give complete traces with
 * `setData` and a fixed `range`. Markers are vertical lines, spans are shaded intervals (bit
 * cells, scan cycles, timeouts). All times are in seconds; `timeUnit` only changes the labels.
 *
 * ```ts
 * const td = new TimingDiagram(host, {
 *   lanes: [{ id: 'in', label: '輸入', kind: 'digital' }, { id: 'q', label: '輸出', kind: 'digital', color: '--ok' }],
 *   window: 4,
 * });
 * loop: td.push(t, { in: button, q: plc.getOutput('Motor') === true });
 * ```
 */
import './timing.css';
import { cssVar, el, rafThrottle, themeColor } from './dom';
import { niceTicks } from './plot2d';

export type TimingLaneKind = 'digital' | 'analog' | 'bus';
/** Digital: boolean (or 0 / 1). Analog: number. Bus: number or text. `null` means unknown / idle. */
export type TimingValue = boolean | number | string | null;

export interface TimingLane {
  id: string;
  label: string;
  kind: TimingLaneKind;
  /** CSS colour, or a custom property such as `'--ok'` / `'var(--series-3)'`. Default: the series palette. */
  color?: string;
  /** Analog lanes: value range `[min, max]`. Default: fitted to the visible data. */
  range?: [number, number];
  /** Lane height in CSS px. Default 30 (digital, bus) or 60 (analog). */
  height?: number;
  /** Analog lanes: hold the last value instead of joining samples with straight lines. */
  step?: boolean;
  /** Unit shown after analog values in the cursor read-out. */
  unit?: string;
  /** Text for a value (bus segment labels and the cursor read-out). */
  format?(value: Exclude<TimingValue, null>): string;
}

export interface TimingMarker { t: number; label?: string; color?: string }
/** A shaded interval: inside one lane (`lane` = its id) or across all lanes. */
export interface TimingSpan { lane?: string; t0: number; t1: number; label?: string; color?: string }
export type TimingPoint = readonly [t: number, value: TimingValue];

export interface TimingDiagramOptions {
  lanes: TimingLane[];
  /** Streaming: seconds kept visible; the view follows the latest `push`. */
  window?: number;
  /** Fixed visible time range in seconds. Without `window` and `range` the view fits the data. */
  range?: [number, number];
  /** Unit of the time axis labels (data is always in seconds). Default `'s'`. */
  timeUnit?: 's' | 'ms' | 'µs';
  /** Width of the label column in CSS px. Default: fitted to the labels. */
  labelWidth?: number;
  /** Accessible name of the chart. */
  title?: string;
}

interface LaneState { def: TimingLane; ts: number[]; vs: TimingValue[] }

const UNIT_SCALE = { s: 1, ms: 1e3, 'µs': 1e6 } as const;
const AXIS_H = 24;
const GAP = 6;
const PAD_R = 10;
const TOP_LABELS = 18;
const TOP_PLAIN = 7;
const MAX_POINTS = 20000;

const truthy = (v: TimingValue): boolean => v === true || (typeof v === 'number' && v !== 0) || v === '1';

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') ctx.roundRect(x, y, w, h, r);
  else ctx.rect(x, y, w, h);
}

function withAlpha(ctx: CanvasRenderingContext2D, alpha: number, fn: () => void): void {
  const a = ctx.globalAlpha;
  ctx.globalAlpha = a * alpha;
  fn();
  ctx.globalAlpha = a;
}

/** Index of the last element `<= t`, or -1. */
function lastAtOrBefore(ts: readonly number[], t: number): number {
  let lo = 0;
  let hi = ts.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (ts[mid] <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

function trimNumber(x: number, digits = 3): string {
  if (!Number.isFinite(x)) return String(x);
  if (x === 0) return '0';
  const a = Math.abs(x);
  if (a >= 1e6 || a < 1e-3) return x.toExponential(2);
  return String(Number(x.toPrecision(Math.max(digits, Math.min(6, Math.floor(Math.log10(a)) + 1)))));
}

export class TimingDiagram {
  /** Root element (`div.fa-timing`). */
  readonly el: HTMLDivElement;
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private status: HTMLDivElement;
  private opts: TimingDiagramOptions;
  private lanes: LaneState[];
  private markers: TimingMarker[] = [];
  private spans: TimingSpan[] = [];
  private fixed: [number, number] | null;
  private windowS: number | null;
  private streamT: number | null = null;
  private cursorT: number | null = null;
  private plot = { x0: 0, x1: 1, ta: 0, tb: 1 };
  private ro: ResizeObserver;
  private invalidate: () => void;
  private destroyed = false;
  private onTheme = (): void => this.invalidate();

  constructor(parent: HTMLElement, opts: TimingDiagramOptions) {
    this.opts = { ...opts };
    this.lanes = opts.lanes.map((def) => ({ def, ts: [], vs: [] }));
    this.fixed = opts.range ? [opts.range[0], opts.range[1]] : null;
    this.windowS = opts.window !== undefined && opts.window > 0 ? opts.window : null;
    this.canvas = el('canvas', { class: 'fa-timing-canvas', tabindex: 0, role: 'img', 'aria-label': opts.title ?? `時序圖：${opts.lanes.map((l) => l.label).join('、')}` });
    this.status = el('div', { class: 'fa-timing-status', 'aria-live': 'polite' });
    this.el = el('div', { class: 'fa-timing' }, this.canvas, this.status);
    parent.appendChild(this.el);
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('TimingDiagram: 2D canvas is not available');
    this.ctx = ctx;
    this.invalidate = rafThrottle(() => { if (!this.destroyed) this.draw(); });
    this.ro = new ResizeObserver(() => this.invalidate());
    this.ro.observe(this.el);
    window.addEventListener('fa-theme', this.onTheme);
    const c = this.canvas;
    const move = (ev: PointerEvent): void => {
      const r = c.getBoundingClientRect();
      this.setCursorX(ev.clientX - r.left);
    };
    c.addEventListener('pointermove', move);
    c.addEventListener('pointerdown', move);
    c.addEventListener('pointerleave', () => { if (this.cursorT !== null) { this.cursorT = null; this.invalidate(); } });
    c.addEventListener('keydown', (ev) => this.onKey(ev));
    this.draw();
  }

  // ---------------------------------------------------------------- data

  /**
   * Append one sample per given lane at time `t` (seconds). Lanes that are left out keep their
   * value. A `t` earlier than the previous one starts over (the simulation was reset).
   */
  push(t: number, values: Readonly<Record<string, TimingValue>>): void {
    if (!Number.isFinite(t)) return;
    if (this.streamT !== null && t < this.streamT) this.clear();
    this.streamT = t;
    for (const lane of this.lanes) {
      if (!(lane.def.id in values)) continue;
      const v = values[lane.def.id];
      const n = lane.ts.length;
      if (lane.def.kind !== 'analog' || lane.def.step) {
        if (n && lane.vs[n - 1] === v) continue; // held value: only changes are stored
      } else if (n >= 2 && lane.vs[n - 1] === v && lane.vs[n - 2] === v) {
        lane.ts[n - 1] = t; // a flat stretch needs two points only
        continue;
      }
      if (n && lane.ts[n - 1] === t) { lane.vs[n - 1] = v; continue; }
      lane.ts.push(t);
      lane.vs.push(v);
    }
    this.trim();
    this.invalidate();
  }

  /** Replace the whole trace of one lane. Points are `[t, value]` pairs; each value holds until the next point. */
  setData(id: string, points: readonly TimingPoint[]): void {
    const lane = this.lanes.find((l) => l.def.id === id);
    if (!lane) return;
    const sorted = points.filter((p) => Number.isFinite(p[0])).slice().sort((a, b) => a[0] - b[0]);
    lane.ts = sorted.map((p) => p[0]);
    lane.vs = sorted.map((p) => p[1]);
    this.invalidate();
  }

  /** Vertical lines at given times, with an optional label above the lanes. */
  setMarkers(markers: readonly TimingMarker[]): void {
    this.markers = markers.filter((m) => Number.isFinite(m.t)).map((m) => ({ ...m }));
    this.invalidate();
  }

  /** Shaded intervals. With `lane` the span and its label sit inside that lane; without, across all lanes. */
  setSpans(spans: readonly TimingSpan[]): void {
    this.spans = spans.filter((s) => Number.isFinite(s.t0) && Number.isFinite(s.t1)).map((s) => ({ ...s, t0: Math.min(s.t0, s.t1), t1: Math.max(s.t0, s.t1) }));
    this.invalidate();
  }

  /** Show a fixed time range (seconds). */
  setRange(t0: number, t1: number): void {
    if (!(Number.isFinite(t0) && Number.isFinite(t1)) || t1 <= t0) return;
    this.fixed = [t0, t1];
    this.invalidate();
  }

  /** Follow the latest `push` again, keeping `seconds` visible. */
  setWindow(seconds: number): void {
    if (!(seconds > 0)) return;
    this.fixed = null;
    this.windowS = seconds;
    this.trim();
    this.invalidate();
  }

  /** Remove all samples (markers and spans stay; clear those with `setMarkers([])` / `setSpans([])`). */
  clear(): void {
    for (const lane of this.lanes) { lane.ts = []; lane.vs = []; }
    this.streamT = null;
    this.cursorT = null;
    this.invalidate();
  }

  /** Value of a lane at time `t` (the sample that holds there; analog lanes interpolate), or undefined before its first sample. */
  valueAt(id: string, t: number): TimingValue | undefined {
    const lane = this.lanes.find((l) => l.def.id === id);
    if (!lane) return undefined;
    const i = lastAtOrBefore(lane.ts, t);
    if (i < 0) return undefined;
    const v = lane.vs[i];
    if (lane.def.kind === 'analog' && !lane.def.step && i + 1 < lane.ts.length && typeof v === 'number') {
      const w = lane.vs[i + 1];
      if (typeof w === 'number' && lane.ts[i + 1] > lane.ts[i]) return v + ((w - v) * (t - lane.ts[i])) / (lane.ts[i + 1] - lane.ts[i]);
    }
    return v;
  }

  destroy(): void {
    this.destroyed = true;
    this.ro.disconnect();
    window.removeEventListener('fa-theme', this.onTheme);
    this.el.remove();
  }

  // ---------------------------------------------------------------- internals

  /** Drop samples that have scrolled out of a streaming window (one older sample is kept for the hold). */
  private trim(): void {
    const cut = this.windowS !== null && this.streamT !== null && !this.fixed ? this.streamT - this.windowS * 1.05 : -Infinity;
    for (const lane of this.lanes) {
      let drop = 0;
      if (cut > -Infinity) drop = Math.max(0, lastAtOrBefore(lane.ts, cut));
      if (lane.ts.length - drop > MAX_POINTS) drop = lane.ts.length - MAX_POINTS;
      if (drop > 0 && (drop > 256 || lane.ts.length > MAX_POINTS)) { lane.ts.splice(0, drop); lane.vs.splice(0, drop); }
    }
  }

  private timeRange(): [number, number] {
    if (this.fixed) return this.fixed;
    if (this.windowS !== null) {
      const t = this.streamT ?? 0;
      return t > this.windowS ? [t - this.windowS, t] : [0, this.windowS];
    }
    let a = Infinity;
    let b = -Infinity;
    for (const lane of this.lanes) if (lane.ts.length) { a = Math.min(a, lane.ts[0]); b = Math.max(b, lane.ts[lane.ts.length - 1]); }
    for (const s of this.spans) { a = Math.min(a, s.t0); b = Math.max(b, s.t1); }
    for (const m of this.markers) { a = Math.min(a, m.t); b = Math.max(b, m.t); }
    if (this.streamT !== null) b = Math.max(b, this.streamT);
    if (!(b > a)) return Number.isFinite(a) ? [a, a + 1] : [0, 1];
    return [a, b];
  }

  private setCursorX(x: number): void {
    const { x0, x1, ta, tb } = this.plot;
    const t = x < x0 - 2 || x > x1 + 2 ? null : ta + ((Math.max(x0, Math.min(x1, x)) - x0) / Math.max(1, x1 - x0)) * (tb - ta);
    if (t === this.cursorT) return;
    this.cursorT = t;
    this.invalidate();
  }

  private onKey(ev: KeyboardEvent): void {
    const { ta, tb } = this.plot;
    const step = (tb - ta) / (ev.shiftKey ? 10 : 100);
    let t = this.cursorT ?? (ta + tb) / 2;
    if (ev.key === 'ArrowLeft') t -= step;
    else if (ev.key === 'ArrowRight') t += step;
    else if (ev.key === 'Home') t = ta;
    else if (ev.key === 'End') t = tb;
    else if (ev.key === 'Escape') { this.cursorT = null; this.invalidate(); return; }
    else return;
    ev.preventDefault();
    this.cursorT = Math.max(ta, Math.min(tb, t));
    this.status.textContent = `${this.timeText(this.cursorT, tb - ta)}：${this.lanes.map((l) => `${l.def.label} ${this.valueText(l, this.valueAt(l.def.id, this.cursorT ?? 0))}`).join('，')}`;
    this.invalidate();
  }

  private timeText(t: number, span: number): string {
    const unit = this.opts.timeUnit ?? 's';
    const k = UNIT_SCALE[unit];
    const decimals = Math.max(0, Math.min(6, Math.ceil(-Math.log10(Math.max(1e-12, span * k)) + 2.5)));
    return `${(t * k).toFixed(decimals)} ${unit}`;
  }

  private valueText(lane: LaneState, v: TimingValue | undefined): string {
    if (v === undefined || v === null) return '—';
    if (lane.def.format) return lane.def.format(v);
    if (lane.def.kind === 'digital') return truthy(v) ? '1' : '0';
    if (lane.def.kind === 'bus') return typeof v === 'number' ? `0x${Math.round(v).toString(16).toUpperCase().padStart(2, '0')}` : String(v);
    return typeof v === 'number' ? `${trimNumber(v)}${lane.def.unit ? ` ${lane.def.unit}` : ''}` : String(v);
  }

  private laneHeight(l: TimingLane): number {
    return Math.max(18, l.height ?? (l.kind === 'analog' ? 60 : 30));
  }

  private draw(): void {
    const w = Math.floor(this.el.clientWidth);
    if (w <= 0) return;
    const ctx = this.ctx;
    const font = cssVar('--font', 'sans-serif');
    const mono = cssVar('--mono', 'monospace');
    const fg = cssVar('--fg', '#222');
    const muted = cssVar('--fg-muted', '#777');
    const grid = cssVar('--grid', 'rgba(128,128,128,0.2)');
    const gridStrong = cssVar('--grid-strong', 'rgba(128,128,128,0.4)');
    const bg = cssVar('--bg-elev', '#fff');
    const accent = cssVar('--accent', '#36f');

    const hasTop = this.markers.some((m) => m.label) || this.spans.some((s) => !s.lane && s.label);
    const top = hasTop ? TOP_LABELS : TOP_PLAIN;
    const heights = this.lanes.map((l) => this.laneHeight(l.def));
    const h = top + heights.reduce((s, x) => s + x + GAP, 0) + AXIS_H;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
      this.canvas.style.height = `${h}px`;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.lineJoin = 'round';
    ctx.textBaseline = 'middle';

    // label column
    ctx.font = `12px ${font}`;
    const unit = this.opts.timeUnit ?? 's';
    const wanted = this.opts.labelWidth ?? Math.max(52, ...this.lanes.map((l) => ctx.measureText(l.def.label).width + 18), ctx.measureText(`時間 (${unit})`).width + 18);
    const x0 = Math.round(Math.min(wanted, w * 0.34));
    const x1 = Math.max(x0 + 20, w - PAD_R);
    const [ta, tb] = this.timeRange();
    this.plot = { x0, x1, ta, tb };
    const X = (t: number): number => x0 + ((t - ta) / (tb - ta)) * (x1 - x0);
    const lanesBottom = h - AXIS_H;
    const holdEnd = this.streamT !== null ? Math.min(tb, this.streamT) : tb;

    // time grid and axis
    const k = UNIT_SCALE[unit];
    const ticks = niceTicks(ta * k, tb * k, Math.max(2, Math.floor((x1 - x0) / 84)));
    const stepK = ticks.length > 1 ? ticks[1] - ticks[0] : 1;
    const decimals = Math.max(0, Math.min(6, Math.ceil(-Math.log10(stepK) - 1e-9)));
    ctx.lineWidth = 1;
    ctx.font = `11px ${mono}`;
    ctx.textAlign = 'center';
    for (const tk of ticks) {
      const x = Math.round(X(tk / k)) + 0.5;
      if (x < x0 - 1 || x > x1 + 1) continue;
      ctx.strokeStyle = grid;
      ctx.beginPath(); ctx.moveTo(x, top - 2); ctx.lineTo(x, lanesBottom); ctx.stroke();
      ctx.strokeStyle = gridStrong;
      ctx.beginPath(); ctx.moveTo(x, lanesBottom); ctx.lineTo(x, lanesBottom + 4); ctx.stroke();
      ctx.fillStyle = muted;
      const text = tk.toFixed(decimals);
      const tw = ctx.measureText(text).width;
      ctx.fillText(text === `-${(0).toFixed(decimals)}` ? (0).toFixed(decimals) : text, Math.max(x0 + tw / 2 - 3, Math.min(x, w - tw / 2 - 2)), lanesBottom + 13);
    }
    ctx.strokeStyle = gridStrong;
    ctx.beginPath(); ctx.moveTo(x0, lanesBottom + 0.5); ctx.lineTo(x1, lanesBottom + 0.5); ctx.stroke();
    ctx.font = `11px ${font}`;
    ctx.textAlign = 'right';
    ctx.fillStyle = muted;
    ctx.fillText(`時間 (${unit})`, x0 - 8, lanesBottom + 13);

    // global spans (behind everything)
    const topLabels: { x: number; text: string; color: string }[] = [];
    ctx.save();
    ctx.beginPath(); ctx.rect(x0, 0, x1 - x0, lanesBottom); ctx.clip();
    for (const s of this.spans) {
      if (s.lane || s.t1 < ta || s.t0 > tb) continue;
      const color = themeColor(s.color, accent);
      const a = X(Math.max(ta, s.t0));
      const b = X(Math.min(tb, s.t1));
      ctx.fillStyle = color;
      withAlpha(ctx, 0.1, () => ctx.fillRect(a, top - 2, b - a, lanesBottom - top + 2));
      if (s.label) topLabels.push({ x: (a + b) / 2, text: s.label, color });
    }
    ctx.restore();

    // lanes
    let y = top;
    this.lanes.forEach((lane, index) => {
      const lh = heights[index];
      const color = themeColor(lane.def.color, cssVar(`--series-${(index % 8) + 1}`, accent));
      // label
      ctx.font = `12px ${font}`; ctx.textAlign = 'right'; ctx.fillStyle = fg;
      let label = lane.def.label;
      while (label.length > 1 && ctx.measureText(label).width > x0 - 12) label = `${label.slice(0, -2)}…`;
      ctx.fillText(label, x0 - 8, y + lh / 2);
      // separator
      ctx.strokeStyle = grid; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x0, Math.round(y + lh + GAP / 2) + 0.5); ctx.lineTo(x1, Math.round(y + lh + GAP / 2) + 0.5); ctx.stroke();
      ctx.save();
      ctx.beginPath(); ctx.rect(x0, y - 1, x1 - x0, lh + 2); ctx.clip();
      // lane spans
      let n = 0;
      for (const s of this.spans) {
        if (s.lane !== lane.def.id) continue;
        n++;
        if (s.t1 < ta || s.t0 > tb) continue;
        const sc = themeColor(s.color, color);
        const a = X(s.t0);
        const b = X(s.t1);
        ctx.fillStyle = sc;
        withAlpha(ctx, n % 2 ? 0.13 : 0.05, () => ctx.fillRect(a, y, b - a, lh));
        ctx.strokeStyle = sc; ctx.lineWidth = 1;
        withAlpha(ctx, 0.45, () => { ctx.beginPath(); ctx.moveTo(Math.round(a) + 0.5, y); ctx.lineTo(Math.round(a) + 0.5, y + lh); ctx.moveTo(Math.round(b) + 0.5, y); ctx.lineTo(Math.round(b) + 0.5, y + lh); ctx.stroke(); });
        if (s.label) {
          ctx.font = `10.5px ${font}`; ctx.textAlign = 'center'; ctx.fillStyle = muted;
          if (ctx.measureText(s.label).width <= b - a - 2) ctx.fillText(s.label, (a + b) / 2, y + lh / 2 + 0.5);
        }
      }
      if (lane.def.kind === 'digital') this.drawDigital(lane, X, y, lh, ta, holdEnd, color, muted);
      else if (lane.def.kind === 'bus') this.drawBus(lane, X, y, lh, ta, holdEnd, color, muted, fg, mono);
      else this.drawAnalog(lane, X, y, lh, ta, tb, holdEnd, color);
      ctx.restore();
      if (lane.def.kind === 'analog') {
        const [lo, hi] = this.analogRange(lane, ta, tb);
        ctx.font = `9.5px ${mono}`; ctx.textAlign = 'right'; ctx.fillStyle = muted;
        ctx.fillText(trimNumber(hi), x0 - 8, y + 6);
        ctx.fillText(trimNumber(lo), x0 - 8, y + lh - 5);
      }
      y += lh + GAP;
    });

    // markers
    for (const m of this.markers) {
      if (m.t < ta || m.t > tb) continue;
      const color = themeColor(m.color, cssVar('--warn', '#c80'));
      const x = Math.round(X(m.t)) + 0.5;
      ctx.strokeStyle = color; ctx.lineWidth = 1.2;
      ctx.setLineDash([4, 3]);
      ctx.beginPath(); ctx.moveTo(x, top - 2); ctx.lineTo(x, lanesBottom); ctx.stroke();
      ctx.setLineDash([]);
      if (m.label) topLabels.push({ x, text: m.label, color });
    }
    // Labels above the lanes, left to right; one that would run into its neighbour is left out.
    ctx.font = `11px ${font}`; ctx.textAlign = 'center';
    let labelEnd = -Infinity;
    for (const l of topLabels.sort((p, q) => p.x - q.x)) {
      const tw = ctx.measureText(l.text).width;
      const cx = Math.max(x0 + tw / 2, Math.min(x1 - tw / 2, l.x));
      if (cx - tw / 2 < labelEnd + 6) continue;
      ctx.fillStyle = l.color;
      ctx.fillText(l.text, cx, top / 2);
      labelEnd = cx + tw / 2;
    }

    // cursor
    if (this.cursorT !== null && this.cursorT >= ta && this.cursorT <= tb) {
      const t = this.cursorT;
      const x = Math.round(X(t)) + 0.5;
      ctx.strokeStyle = fg; ctx.lineWidth = 1;
      withAlpha(ctx, 0.7, () => { ctx.beginPath(); ctx.moveTo(x, top - 2); ctx.lineTo(x, lanesBottom + 4); ctx.stroke(); });
      const pill = (text: string, cy: number, strong: boolean): void => {
        ctx.font = `11px ${mono}`;
        const tw = ctx.measureText(text).width + 10;
        const left = x + 6 + tw > x1 ? x - 6 - tw : x + 6;
        ctx.fillStyle = strong ? fg : bg;
        withAlpha(ctx, strong ? 1 : 0.92, () => { roundRect(ctx, left, cy - 8, tw, 16, 4); ctx.fill(); });
        if (!strong) { ctx.strokeStyle = gridStrong; ctx.lineWidth = 1; roundRect(ctx, left + 0.5, cy - 7.5, tw - 1, 15, 4); ctx.stroke(); }
        ctx.fillStyle = strong ? bg : fg; ctx.textAlign = 'left';
        ctx.fillText(text, left + 5, cy + 0.5);
      };
      let ly = top;
      this.lanes.forEach((lane, index) => {
        pill(this.valueText(lane, t > holdEnd ? undefined : this.valueAt(lane.def.id, t)), ly + heights[index] / 2, false);
        ly += heights[index] + GAP;
      });
      pill(this.timeText(t, tb - ta), lanesBottom + 13, true);
    }
  }

  private drawDigital(lane: LaneState, X: (t: number) => number, top: number, lh: number, ta: number, tEnd: number, color: string, muted: string): void {
    const ctx = this.ctx;
    const { ts, vs } = lane;
    const yHi = Math.round(top + 5) + 0.5;
    const yLo = Math.round(top + lh - 5) + 0.5;
    const yMid = Math.round(top + lh / 2) + 0.5;
    let i = Math.max(0, lastAtOrBefore(ts, ta));
    let prevY: number | null = null;
    ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = 1.8;
    ctx.beginPath();
    const unknown: [number, number][] = [];
    for (; i < ts.length && ts[i] < tEnd; i++) {
      const a = Math.max(ts[i], ta);
      const b = Math.min(i + 1 < ts.length ? ts[i + 1] : tEnd, tEnd);
      if (b <= a) continue;
      const v = vs[i];
      const xa = X(a);
      const xb = X(b);
      if (v === null) { unknown.push([xa, xb]); prevY = null; continue; }
      const high = truthy(v);
      const yy = high ? yHi : yLo;
      if (prevY === null) ctx.moveTo(xa, yy); else { ctx.lineTo(xa, prevY); ctx.lineTo(xa, yy); }
      ctx.lineTo(xb, yy);
      prevY = yy;
      if (high) withAlpha(ctx, 0.16, () => ctx.fillRect(xa, yHi, xb - xa, yLo - yHi));
    }
    ctx.stroke();
    if (unknown.length) {
      ctx.strokeStyle = muted; ctx.lineWidth = 1.2; ctx.setLineDash([3, 3]);
      ctx.beginPath();
      for (const [a, b] of unknown) { ctx.moveTo(a, yMid); ctx.lineTo(b, yMid); }
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  private drawBus(lane: LaneState, X: (t: number) => number, top: number, lh: number, ta: number, tEnd: number, color: string, muted: string, fg: string, mono: string): void {
    const ctx = this.ctx;
    const { ts, vs } = lane;
    const yT = Math.round(top + 4) + 0.5;
    const yB = Math.round(top + lh - 4) + 0.5;
    const yMid = (yT + yB) / 2;
    ctx.font = `11px ${mono}`; ctx.textAlign = 'center';
    for (let i = Math.max(0, lastAtOrBefore(ts, ta)); i < ts.length && ts[i] < tEnd; i++) {
      const t1 = i + 1 < ts.length ? Math.min(ts[i + 1], tEnd) : tEnd;
      if (t1 <= ts[i]) continue;
      const a = X(ts[i]);
      const b = X(t1);
      const v = vs[i];
      if (v === null) {
        ctx.strokeStyle = muted; ctx.lineWidth = 1.2;
        ctx.beginPath(); ctx.moveTo(a, yMid); ctx.lineTo(b, yMid); ctx.stroke();
        continue;
      }
      const d = Math.min(4, (b - a) / 2);
      ctx.beginPath();
      ctx.moveTo(a, yMid); ctx.lineTo(a + d, yT); ctx.lineTo(b - d, yT); ctx.lineTo(b, yMid); ctx.lineTo(b - d, yB); ctx.lineTo(a + d, yB); ctx.closePath();
      ctx.fillStyle = color;
      withAlpha(ctx, 0.14, () => ctx.fill());
      ctx.strokeStyle = color; ctx.lineWidth = 1.5;
      ctx.stroke();
      const text = this.valueText(lane, v);
      // Label the part of the segment that is visible, so a long value stays readable while scrolling.
      const va = Math.max(a, this.plot.x0);
      const vb = Math.min(b, this.plot.x1);
      if (ctx.measureText(text).width <= vb - va - 8) { ctx.fillStyle = fg; ctx.fillText(text, (va + vb) / 2, yMid + 0.5); }
    }
  }

  private analogRange(lane: LaneState, ta: number, tb: number): [number, number] {
    if (lane.def.range && lane.def.range[1] > lane.def.range[0]) return lane.def.range;
    let lo = Infinity;
    let hi = -Infinity;
    const { ts, vs } = lane;
    for (let i = Math.max(0, lastAtOrBefore(ts, ta)); i < ts.length && ts[i] <= tb; i++) {
      const v = vs[i];
      if (typeof v === 'number' && Number.isFinite(v)) { if (v < lo) lo = v; if (v > hi) hi = v; }
    }
    if (!(hi >= lo)) return [0, 1];
    if (hi === lo) return [lo - 1, hi + 1];
    return [lo, hi];
  }

  private drawAnalog(lane: LaneState, X: (t: number) => number, top: number, lh: number, ta: number, tb: number, tEnd: number, color: string): void {
    const ctx = this.ctx;
    const { ts, vs } = lane;
    const [lo, hi] = this.analogRange(lane, ta, tb);
    const yT = top + 5;
    const yB = top + lh - 5;
    const Y = (v: number): number => yB - ((v - lo) / (hi - lo)) * (yB - yT);
    ctx.strokeStyle = color; ctx.lineWidth = 1.8;
    ctx.beginPath();
    let pen = false;
    let prev = 0;
    for (let i = Math.max(0, lastAtOrBefore(ts, ta)); i < ts.length && ts[i] <= tEnd; i++) {
      const v = vs[i];
      if (typeof v !== 'number' || !Number.isFinite(v)) { pen = false; continue; }
      const x = X(ts[i]);
      const yy = Y(v);
      if (!pen) ctx.moveTo(x, yy);
      else { if (lane.def.step) ctx.lineTo(x, prev); ctx.lineTo(x, yy); }
      pen = true;
      prev = yy;
    }
    // Hold the last sample up to the present time (stepped lanes: up to the right edge of a static chart).
    const last = ts.length - 1;
    if (pen && last >= 0 && ts[last] < tEnd && (lane.def.step || this.streamT !== null)) ctx.lineTo(X(tEnd), prev);
    ctx.stroke();
  }
}
