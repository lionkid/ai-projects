/** DOM-free models of this lesson: the level loop, the temperature loop and the way tests are judged. */
import { HeatedZone, OnOff, Pid, Tank, fitFopdt, stepMetrics, type FopdtFit } from '@/sim/process';

/** Controller cycle and plant step of the level loop, s. */
export const LEVEL_H = 0.05;
/** Controller cycle of the temperature loop, s. */
export const TEMP_H = 0.1;

export type LevelMode = 'manual' | 'onoff' | 'pid';

export const OUTLET_NORMAL = 0.5;
export const OUTLET_HIGH = 0.8;
/** Transmitter noise when the learner switches it on: 0.3 % of span (one standard deviation). */
const NOISE_SD_M = 0.006;

/** Buffer tank T1 (2.0 m), inlet valve V1 driven by the controller, outlet flow as the disturbance. */
export class LevelLoop {
  tank!: Tank;
  readonly pid = new Pid({ kp: 2, ti: 0, td: 0, outMin: 0, outMax: 100, mode: 'manual' });
  readonly onoff = new OnOff({ hysteresis: 2 });
  mode: LevelMode = 'manual';
  sp = 50;
  /** Output used in manual mode, %. */
  manual = 0;
  /** Controller output, % valve opening. */
  out = 0;
  /** Water supply upstream of V1: 1 = normal, 0 = shut off. */
  supply = 1;
  outlet = OUTLET_NORMAL;
  noise = false;

  constructor(level = 30) { this.settleAt(level); }

  /** Measured level, % of span (0–2.0 m). */
  get pv(): number { return this.tank.transmitter.percent; }
  /** True level, %. */
  get level(): number { return this.tank.fill * 100; }

  /** Valve opening that holds a level with the present outlet, %. */
  holding(level: number): number { return Math.min(100, 100 * this.outlet * Math.sqrt(level / 100)); }

  setOutlet(opening: number): void { this.outlet = opening; this.tank.setOutlet(opening); }

  /**
   * Put the tank and the controller in steady state at the given level; the mode is kept. The
   * controller bias becomes the opening that holds this level, so a P-only loop starts without a bump.
   */
  settleAt(level: number): void {
    const u = this.holding(level);
    this.tank = new Tank({
      area: 0.25, height: 2, level: level / 50,
      inlets: [{ id: 'V1', maxFlow: 0.016, opening: u / 100, strokeS: 1.5 }],
      outlet: { mode: 'gravity', maxFlow: 0.016, opening: this.outlet },
      transmitter: { min: 0, max: 2, tau: 0.5, noiseSd: 0, seed: 7 },
    });
    this.supply = 1;
    this.manual = this.out = u;
    const p = this.pid;
    p.mode = 'manual';
    p.manualOutput = u;
    p.bias = u;
    p.reset();
    p.update(level, level, LEVEL_H);
    if (this.mode === 'pid') { p.mode = 'auto'; p.update(level, level, LEVEL_H); }
  }

  /** Change the operating mode without a bump of the valve. */
  setMode(mode: LevelMode): void {
    if (mode === this.mode) return;
    if (mode === 'manual') this.manual = this.out;
    if (mode === 'pid') {
      this.pid.mode = 'manual';
      this.pid.manualOutput = this.out;
      this.pid.update(this.sp, this.pv, LEVEL_H);
      this.pid.mode = 'auto';
    } else this.pid.mode = 'manual';
    this.mode = mode;
  }

  step(): void {
    this.tank.transmitter.noiseSd = this.noise ? NOISE_SD_M : 0;
    if (this.mode === 'manual') this.out = this.manual;
    else if (this.mode === 'onoff') this.out = this.onoff.update(this.sp, this.pv) ? 100 : 0;
    else this.out = this.pid.update(this.sp, this.pv, LEVEL_H);
    this.tank.setInlet('V1', (this.out / 100) * this.supply);
    this.tank.step(LEVEL_H);
  }
}

/** Counts valve switching over the last 60 s of steady ON-OFF cycling and the swing of the level. */
export class SwitchMeter {
  static readonly WINDOW = 60;
  private started = NaN;
  private last: boolean | null = null;
  private switches: number[] = [];
  private samples: [number, number][] = [];

  reset(): void { this.started = NaN; this.last = null; this.switches = []; this.samples = []; }

  /** Timing starts at the first switch after a reset, so the initial filling does not count. */
  add(t: number, on: boolean, pv: number): void {
    if (this.last !== null && on !== this.last) {
      if (Number.isNaN(this.started)) this.started = t;
      this.switches.push(t);
    }
    this.last = on;
    const from = t - SwitchMeter.WINDOW;
    if (!Number.isNaN(this.started)) this.samples.push([t, pv]);
    while (this.samples.length && this.samples[0][0] < from) this.samples.shift();
    while (this.switches.length && this.switches[0] <= from) this.switches.shift();
    this.elapsed = Number.isNaN(this.started) ? 0 : Math.min(SwitchMeter.WINDOW, t - this.started);
  }

  /** Seconds of the window that are filled. */
  elapsed = 0;
  get full(): boolean { return !Number.isNaN(this.started) && this.elapsed >= SwitchMeter.WINDOW - 0.01; }
  get count(): number { return this.switches.length; }
  get swing(): number {
    if (!this.samples.length) return 0;
    let lo = Infinity, hi = -Infinity;
    for (const [, y] of this.samples) { lo = Math.min(lo, y); hi = Math.max(hi, y); }
    return hi - lo;
  }
}

export interface OnOffResult { perMinute: number; swing: number }
export const onOffOk = (r: OnOffResult): boolean => r.perMinute >= 1 && r.perMinute < 6 && r.swing <= 25;

/** Record of one closed-loop response. */
export class Trace {
  readonly t: number[] = [];
  readonly y: number[] = [];
  add(t: number, y: number): void { this.t.push(t); this.y.push(y); }
  get time(): number { return this.t.length ? this.t[this.t.length - 1] : 0; }
  /** Peak-to-peak value over the last `s` seconds. */
  range(s: number): number {
    let lo = Infinity, hi = -Infinity;
    for (let k = this.t.length - 1; k >= 0 && this.t[k] >= this.time - s; k--) { lo = Math.min(lo, this.y[k]); hi = Math.max(hi, this.y[k]); }
    return hi - lo;
  }
  /** Time after which the record stays within ±band of `sp`; NaN when it never does (or only at the very end). */
  settledAt(sp: number, band: number): number {
    let last = -1;
    for (let k = 0; k < this.t.length; k++) if (Math.abs(this.y[k] - sp) > band) last = k;
    if (last + 1 >= this.t.length || this.time - this.t[last + 1] < 10) return NaN;
    return last < 0 ? 0 : this.t[last + 1];
  }
}

export const LEVEL_FROM = 30, LEVEL_TO = 50;

export interface LevelResult {
  kp: number; ti: number; td: number;
  overshoot: number;
  /** SP − final PV, %. */
  offset: number;
  settled: boolean;
}

/** True when a level test can stop: quiet for 30 s and, with an I term, at the setpoint. */
export function levelTestDone(tr: Trace, ti: number): boolean {
  if (tr.time >= 240) return true;
  if (tr.time < 45 || tr.range(30) > 0.3) return false;
  return !(ti > 0) || Math.abs(LEVEL_TO - tr.y[tr.y.length - 1]) < 0.4;
}

export function levelResult(tr: Trace, p: { kp: number; ti: number; td: number }): LevelResult {
  const m = stepMetrics(tr.t, tr.y, LEVEL_TO, { y0: LEVEL_FROM });
  return { kp: p.kp, ti: p.ti, td: p.td, overshoot: Math.max(0, m.overshootPct), offset: m.steadyStateError, settled: tr.range(30) < 1 };
}

/** Two settled P-only tests whose gains differ by at least a factor of two, both with an offset left. */
export function offsetSeen(rows: LevelResult[]): boolean {
  const p = rows.filter((r) => !(r.ti > 0) && r.settled && Math.abs(r.offset) >= 0.5);
  return p.some((a) => p.some((b) => b.kp >= 2 * a.kp - 1e-9 && b.offset < a.offset));
}
export const offsetRemoved = (r: LevelResult): boolean => r.ti > 0 && r.settled && Math.abs(r.offset) < 1 && r.overshoot < 20;

// ------------------------------------------------------------------ temperature loop

export const TEMP_FROM = 50, TEMP_TO = 60;
export const STEP_FROM = 30, STEP_TO = 40;
/** Moment of the output step within the step test, s. */
export const STEP_AT = 20;
export const STEP_TEST_S = 380;
export const TEMP_TEST_S = 180;

/** Heater of the buffer water under TC1, scaled so that a test takes minutes instead of hours. */
export class TempLoop {
  zone!: HeatedZone;
  readonly pid = new Pid({ kp: 8, ti: 15, td: 0, outMin: 0, outMax: 100, mode: 'manual' });
  sp = TEMP_FROM;
  constructor() { this.settleAtOutput(STEP_FROM); }
  get pv(): number { return this.zone.measured; }

  /** Manual mode, steady at the given heater output (%). */
  settleAtOutput(u: number): void {
    this.zone = new HeatedZone({ gain: 80, tau: 60, deadTime: 10, ambient: 25, temperature: 25 + 0.8 * u });
    for (let k = 0; k < 1600; k++) this.zone.step(u / 100, 0.5);
    this.pid.mode = 'manual';
    this.pid.manualOutput = u;
    this.pid.reset();
    this.sp = this.pv;
    this.pid.update(this.pv, this.pv, TEMP_H);
  }

  /** Steady at 50 °C in auto, then the setpoint is stepped to 60 °C. */
  startSetpointStep(): void {
    this.settleAtOutput((100 * (TEMP_FROM - 25)) / 80);
    this.pid.mode = 'auto';
    this.pid.update(TEMP_FROM, this.pv, TEMP_H);
    this.sp = TEMP_TO;
  }

  step(): void { this.zone.step(this.pid.update(this.sp, this.pv, TEMP_H) / 100, TEMP_H); }
}

export function identify(tr: Trace): FopdtFit | null { return fitFopdt(tr.t, tr.y, STEP_TO - STEP_FROM, { stepTime: STEP_AT }); }

export interface TempResult { kp: number; ti: number; td: number; overshoot: number; settling: number }
export function tempResult(tr: Trace, p: { kp: number; ti: number; td: number }): TempResult {
  const m = stepMetrics(tr.t, tr.y, TEMP_TO, { y0: TEMP_FROM });
  return { kp: p.kp, ti: p.ti, td: p.td, overshoot: Math.max(0, m.overshootPct), settling: tr.settledAt(TEMP_TO, 0.02 * (TEMP_TO - TEMP_FROM)) };
}
export const tempOk = (r: TempResult): boolean => r.overshoot < 10 && r.settling <= 90;

// ------------------------------------------------------------------ supply failure (wind-up)

export const CUT_AT = 5, CUT_S = 60, CUT_TEST_S = 240;
export interface CutResult { antiWindup: boolean; peak: number; back: number }
export function cutResult(tr: Trace, antiWindup: boolean): CutResult {
  const end = CUT_AT + CUT_S;
  let peak = 0;
  tr.t.forEach((t, k) => { if (t > end) peak = Math.max(peak, tr.y[k]); });
  return { antiWindup, peak, back: tr.settledAt(LEVEL_TO, 2) - end };
}
/** One test with and one without anti-windup, and the difference is plain to see. */
export function windupSeen(rows: CutResult[]): boolean {
  return rows.some((a) => a.antiWindup && rows.some((b) => !b.antiWindup && b.peak - a.peak > 10));
}
