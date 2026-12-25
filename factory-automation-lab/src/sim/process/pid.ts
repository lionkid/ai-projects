/**
 * PID and on/off controllers, open-loop tuning rules and step-response metrics.
 *
 * The PID uses the ISA "standard" (ideal, non-interacting) form
 *
 *   u = bias + Kp · ( e + (1/Ti) · ∫e dt + Td · de/dt )
 *
 * with Kp as a pure gain, Ti (integral / reset time) and Td (derivative / rate time) in seconds.
 * Many drives and some PLC blocks use the parallel form (Kp, Ki, Kd) instead:
 * Ki = Kp / Ti and Kd = Kp · Td.
 */
import { clamp, type FopdtParams } from './dynamics';

/**
 * `'reverse'`: the output falls when the PV rises (error = SP − PV) — heating, filling a tank
 * through its inlet valve. `'direct'`: the output rises when the PV rises (error = PV − SP) —
 * cooling, holding a level with the outlet valve.
 */
export type PidAction = 'reverse' | 'direct';

/**
 * What to do with the integral while the output is at a limit:
 * `'none'` keeps integrating (wind-up), `'clamp'` stops integrating while the error pushes
 * further into the limit (conditional integration), `'back-calculation'` bleeds the integral
 * off with the tracking time constant `tt`.
 */
export type AntiWindup = 'none' | 'clamp' | 'back-calculation';

export type PidMode = 'auto' | 'manual';

export interface PidOptions {
  /** Proportional gain Kp (output units per PV unit). Default 1. */
  kp?: number;
  /** Integral time Ti in s; 0 or Infinity switches the I term off. Default 0. */
  ti?: number;
  /** Derivative time Td in s; 0 switches the D term off. Default 0. */
  td?: number;
  /** Output limits. Default 0…100 (percent controller output). */
  outMin?: number;
  outMax?: number;
  /** Default 'reverse'. */
  action?: PidAction;
  /** Default 'clamp'. */
  antiWindup?: AntiWindup;
  /** Derivative filter: the D term is low-pass filtered with Tf = Td / N. Default N = 10. */
  derivativeFilterN?: number;
  /** Tracking time constant for back-calculation in s. Default: Ti (PI) or √(Ti·Td) (PID). */
  tt?: number;
  /** Constant added to the output ("manual reset"), useful for P-only control. Default 0. */
  bias?: number;
  /** Default 'auto'. */
  mode?: PidMode;
  /** Output used in manual mode. Default: `outMin`. */
  manualOutput?: number;
}

/**
 * ```ts
 * const pid = new Pid({ kp: 4, ti: 20, td: 0, outMin: 0, outMax: 100 });
 * const out = pid.update(setpoint, tank.transmitter.percent, dt);   // 0…100 %
 * tank.setInlet('V1', out / 100);
 * plot.push(t, [pid.p, pid.i, pid.d]);                               // the three terms
 * ```
 *
 * The derivative acts on the measurement, not on the error, so a setpoint step causes no
 * derivative kick. Switching `mode` is bumpless in both directions (to manual: the output is
 * held; to auto: the integral is preloaded so the output continues from the manual value —
 * a controller without integral action cannot do this and jumps to `bias + Kp·e`).
 */
export class Pid {
  kp: number;
  ti: number;
  td: number;
  outMin: number;
  outMax: number;
  action: PidAction;
  antiWindup: AntiWindup;
  derivativeFilterN: number;
  tt: number | undefined;
  bias: number;
  /** Output used while in manual mode. */
  manualOutput: number;
  /** Proportional contribution to the last output (output units). */
  p = 0;
  /** Integral contribution to the last output (output units). */
  i = 0;
  /** Derivative contribution to the last output (output units). */
  d = 0;
  /** Last output, limited to outMin…outMax. */
  output: number;
  /** Error used in the last update (sign follows `action`). */
  error = 0;
  /** Which limit the last output hit, if any. */
  saturated: 'low' | 'high' | null = null;
  private _mode: PidMode;
  private lastM: number | undefined;
  private preload = false;

  constructor(o: PidOptions = {}) {
    this.kp = o.kp ?? 1;
    this.ti = o.ti ?? 0;
    this.td = o.td ?? 0;
    this.outMin = o.outMin ?? 0;
    this.outMax = o.outMax ?? 100;
    this.action = o.action ?? 'reverse';
    this.antiWindup = o.antiWindup ?? 'clamp';
    this.derivativeFilterN = o.derivativeFilterN ?? 10;
    this.tt = o.tt;
    this.bias = o.bias ?? 0;
    this._mode = o.mode ?? 'auto';
    this.manualOutput = o.manualOutput ?? this.outMin;
    this.output = clamp(this._mode === 'manual' ? this.manualOutput : this.bias, this.outMin, this.outMax);
  }

  get mode(): PidMode { return this._mode; }
  set mode(m: PidMode) {
    if (m === this._mode) return;
    if (m === 'manual') this.manualOutput = this.output;   // hold the present output
    else this.preload = true;                             // continue from it when back in auto
    this._mode = m;
  }

  /** True when the integral term is switched on. */
  get integralEnabled(): boolean { return this.ti > 0 && Number.isFinite(this.ti); }

  /** Clear the integral and derivative memory (the output restarts from `bias + Kp·e`). */
  reset(): void {
    this.p = 0; this.i = 0; this.d = 0; this.error = 0;
    this.lastM = undefined; this.preload = false; this.saturated = null;
    this.output = clamp(this._mode === 'manual' ? this.manualOutput : this.bias, this.outMin, this.outMax);
  }

  /**
   * Compute the controller output for setpoint `sp` and process value `pv`, `dt` seconds after
   * the previous call. Call it at a fixed rate (the "PID sample time"), typically 0.01–1 s.
   */
  update(sp: number, pv: number, dt: number): number {
    const e = this.action === 'reverse' ? sp - pv : pv - sp;
    // The derivative works on the measurement; its sign is chosen so that it equals de/dt
    // whenever the setpoint is constant.
    const m = this.action === 'reverse' ? -pv : pv;
    const iOn = this.integralEnabled;
    this.error = e;
    this.p = this.kp * e;

    if (this._mode === 'manual') {
      this.output = clamp(this.manualOutput, this.outMin, this.outMax);
      this.d = 0;
      this.i = iOn ? this.output - this.bias - this.p : 0;   // integral tracks the manual output
      this.lastM = m;
      this.saturated = null;
      return this.output;
    }

    if (this.preload) {
      // First auto cycle after manual: the output must not jump.
      this.preload = false;
      this.d = 0;
      this.lastM = m;
      if (iOn) {
        this.i = this.output - this.bias - this.p;
        this.saturated = null;
        return this.output;
      }
    }

    if (this.td > 0 && dt > 0 && this.lastM !== undefined) {
      const tf = this.td / Math.max(1e-6, this.derivativeFilterN);
      this.d = (tf * this.d + this.kp * this.td * (m - this.lastM)) / (tf + dt);
    } else if (!(this.td > 0)) this.d = 0;
    this.lastM = m;

    let i = iOn ? this.i + (dt > 0 ? (this.kp * e * dt) / this.ti : 0) : 0;
    const v = this.bias + this.p + i + this.d;          // unlimited output
    const u = clamp(v, this.outMin, this.outMax);
    if (iOn && v !== u && dt > 0) {
      if (this.antiWindup === 'clamp') {
        // Freeze the integral while the error drives the output further into the limit.
        const deeper = (v > this.outMax && this.kp * e > 0) || (v < this.outMin && this.kp * e < 0);
        if (deeper) i = this.i;
      } else if (this.antiWindup === 'back-calculation') {
        const tt = this.tt ?? (this.td > 0 ? Math.sqrt(this.ti * this.td) : this.ti);
        i += (u - v) * Math.min(1, dt / Math.max(1e-9, tt));
      }
    }
    this.i = i;
    this.saturated = v > this.outMax ? 'high' : v < this.outMin ? 'low' : null;
    this.output = u;
    return u;
  }
}

export interface OnOffOptions {
  /** Width of the switching band in PV units, centred on the setpoint. Default 1. */
  hysteresis?: number;
  /** `'reverse'` (default): on when the PV is low (heating). `'direct'`: on when the PV is high (cooling). */
  action?: PidAction;
  /** Initial output. Default false. */
  initial?: boolean;
}

/**
 * Two-position controller with a switching differential: a thermostat, a pump between two level
 * switches. Reverse action: on below SP − hysteresis/2, off above SP + hysteresis/2.
 * (Many panel controllers place the whole band on one side of the setpoint instead; shift the
 * setpoint by half the hysteresis to mimic them.)
 */
export class OnOff {
  hysteresis: number;
  action: PidAction;
  output: boolean;

  constructor(o: OnOffOptions = {}) {
    this.hysteresis = o.hysteresis ?? 1;
    this.action = o.action ?? 'reverse';
    this.output = o.initial ?? false;
  }

  update(sp: number, pv: number): boolean {
    const half = Math.abs(this.hysteresis) / 2;
    const low = pv <= sp - half, high = pv >= sp + half;
    if (this.action === 'reverse') { if (low) this.output = true; else if (high) this.output = false; }
    else if (high) this.output = true;
    else if (low) this.output = false;
    return this.output;
  }
}

// ------------------------------------------------------------------ identification

export interface FopdtFit extends Required<FopdtParams> {
  /** Time after the step at which 28.3 % of the change was reached, s. */
  t283: number;
  /** Time after the step at which 63.2 % of the change was reached, s. */
  t632: number;
  /** Final value the fit assumed. */
  yFinal: number;
}

/**
 * Fit a first-order-plus-dead-time model to an open-loop step test with the two-point method:
 * find the times t₁ and t₂ at which the response has covered 28.3 % and 63.2 % of its total
 * change, then  τ = 1.5·(t₂ − t₁),  θ = t₂ − τ,  K = Δy / Δu.
 *
 * @param t        sample times in s, ascending; the step is applied at `opts.stepTime` (default `t[0]`)
 * @param y        process value at those times
 * @param stepSize change of the controller output Δu that caused the response
 * @returns the model, or `null` when the data show no response to fit
 */
export function fitFopdt(
  t: ArrayLike<number>, y: ArrayLike<number>, stepSize: number,
  opts: { stepTime?: number; y0?: number; yFinal?: number } = {},
): FopdtFit | null {
  const n = Math.min(t.length, y.length);
  if (n < 3 || !stepSize) return null;
  const t0 = opts.stepTime ?? t[0];
  const y0 = opts.y0 ?? y[0];
  let yFinal = opts.yFinal;
  if (yFinal === undefined) {
    const tail = Math.max(1, Math.floor(n * 0.05));
    let s = 0;
    for (let k = n - tail; k < n; k++) s += y[k];
    yFinal = s / tail;
  }
  const dy = yFinal - y0;
  if (!(Math.abs(dy) > 1e-12)) return null;
  const cross = (fraction: number): number => {
    const target = y0 + fraction * dy;
    const sign = Math.sign(dy);
    for (let k = 0; k < n; k++) {
      if (t[k] < t0) continue;
      if ((y[k] - target) * sign >= 0) {
        if (k === 0 || t[k - 1] < t0) return t[k] - t0;
        const a = (target - y[k - 1]) / (y[k] - y[k - 1]);
        return t[k - 1] + a * (t[k] - t[k - 1]) - t0;
      }
    }
    return NaN;
  };
  const t283 = cross(0.283), t632 = cross(0.632);
  if (!Number.isFinite(t283) || !Number.isFinite(t632) || !(t632 > t283)) return null;
  const tau = 1.5 * (t632 - t283);
  const deadTime = Math.max(0, t632 - tau);
  return { gain: dy / stepSize, tau, deadTime, y0, u0: 0, t283, t632, yFinal };
}

// ------------------------------------------------------------------ tuning rules

export type ControllerType = 'P' | 'PI' | 'PID';

/** Settings for `Pid` in the ISA standard form. */
export interface PidTuning {
  kp: number;
  /** Integral time in s; Infinity for a controller without I term. */
  ti: number;
  /** Derivative time in s; 0 for a controller without D term. */
  td: number;
  /** Controller action that goes with the sign of the process gain. */
  action: PidAction;
}

type Model = Pick<FopdtParams, 'gain' | 'tau' | 'deadTime'>;

function actionFor(gain: number): PidAction { return gain >= 0 ? 'reverse' : 'direct'; }

/**
 * Ziegler–Nichols open-loop ("reaction curve") rules for a FOPDT model, aiming at quarter-
 * amplitude damping — lively, with roughly 25–50 % overshoot on a setpoint step:
 *
 * | type | Kp            | Ti   | Td    |
 * |------|---------------|------|-------|
 * | P    | τ / (K·θ)     | –    | –     |
 * | PI   | 0.9·τ / (K·θ) | θ/0.3| –     |
 * | PID  | 1.2·τ / (K·θ) | 2·θ  | 0.5·θ |
 *
 * Needs a dead time > 0 (the gain is infinite otherwise).
 */
export function tuneZieglerNichols(m: Model, type: ControllerType = 'PID'): PidTuning {
  const a = m.tau / (Math.abs(m.gain) * m.deadTime);
  const action = actionFor(m.gain);
  if (type === 'P') return { kp: a, ti: Infinity, td: 0, action };
  if (type === 'PI') return { kp: 0.9 * a, ti: m.deadTime / 0.3, td: 0, action };
  return { kp: 1.2 * a, ti: 2 * m.deadTime, td: 0.5 * m.deadTime, action };
}

/**
 * Ziegler–Nichols closed-loop ("ultimate gain") rules: raise Kp of a P-only loop until it
 * oscillates steadily; that gain is `ku`, the period of the oscillation `pu` (s).
 * P: 0.5·Ku — PI: 0.45·Ku, Pu/1.2 — PID: 0.6·Ku, Pu/2, Pu/8.
 */
export function tuneZieglerNicholsUltimate(ku: number, pu: number, type: ControllerType = 'PID'): Omit<PidTuning, 'action'> {
  if (type === 'P') return { kp: 0.5 * ku, ti: Infinity, td: 0 };
  if (type === 'PI') return { kp: 0.45 * ku, ti: pu / 1.2, td: 0 };
  return { kp: 0.6 * ku, ti: pu / 2, td: pu / 8 };
}

/**
 * Cohen–Coon rules for a FOPDT model (r = θ/τ); like Ziegler–Nichols they aim at quarter-
 * amplitude damping but cope better with a long dead time:
 *
 * | type | Kp                     | Ti                    | Td            |
 * |------|------------------------|-----------------------|---------------|
 * | P    | τ/(K·θ) · (1 + r/3)    | –                     | –             |
 * | PI   | τ/(K·θ) · (0.9 + r/12) | θ·(30 + 3r)/(9 + 20r) | –             |
 * | PID  | τ/(K·θ) · (4/3 + r/4)  | θ·(32 + 6r)/(13 + 8r) | θ·4/(11 + 2r) |
 */
export function tuneCohenCoon(m: Model, type: ControllerType = 'PID'): PidTuning {
  const r = m.deadTime / m.tau;
  const a = m.tau / (Math.abs(m.gain) * m.deadTime);
  const action = actionFor(m.gain);
  if (type === 'P') return { kp: a * (1 + r / 3), ti: Infinity, td: 0, action };
  if (type === 'PI') return { kp: a * (0.9 + r / 12), ti: (m.deadTime * (30 + 3 * r)) / (9 + 20 * r), td: 0, action };
  return { kp: a * (4 / 3 + r / 4), ti: (m.deadTime * (32 + 6 * r)) / (13 + 8 * r), td: (m.deadTime * 4) / (11 + 2 * r), action };
}

/**
 * IMC (lambda) tuning for a FOPDT model. `lambda` is the desired closed-loop time constant in s:
 * large = calm and robust, small = fast. Rules of thumb: λ ≈ τ gives a calm loop with hardly any
 * overshoot; λ ≈ θ is about as tight as the model allows (Skogestad's SIMC choice) — do not go
 * below θ.
 *
 * PI:  Kp = τ / (K·(λ + θ)),  Ti = τ
 * PID: Kp = (τ + θ/2) / (K·(λ + θ/2)),  Ti = τ + θ/2,  Td = τ·θ / (2τ + θ)
 */
export function tuneImc(m: Model, lambda: number, type: 'PI' | 'PID' = 'PI'): PidTuning {
  const k = Math.abs(m.gain), th = m.deadTime;
  const action = actionFor(m.gain);
  if (type === 'PI') return { kp: m.tau / (k * (lambda + th)), ti: m.tau, td: 0, action };
  return { kp: (m.tau + th / 2) / (k * (lambda + th / 2)), ti: m.tau + th / 2, td: (m.tau * th) / (2 * m.tau + th), action };
}

// ------------------------------------------------------------------ response metrics

export interface StepMetrics {
  /** Peak excursion beyond the setpoint in percent of the step size (0 when there is none). */
  overshootPct: number;
  /** Time from 10 % to 90 % of the step, s (NaN when 90 % is never reached). */
  riseTime: number;
  /** Time after which the response stays within the band around its final value, s (NaN when it does not settle within the record). */
  settlingTime: number;
  /** Setpoint minus final value. */
  steadyStateError: number;
  /** Integral of the absolute error ∫|sp − y| dt over the record. */
  iae: number;
  /** Extreme value in the direction of the step and when it occurred (s after the start). */
  peak: number;
  peakTime: number;
  /** Mean of the last 5 % of the record. */
  yFinal: number;
}

/**
 * Characterise the response to a setpoint step from `opts.y0` (default `y[0]`) to `sp`.
 * Times are measured from `t[0]`. The settling band is ±`bandPct` % (default 2 %) of the step
 * size around the final value.
 */
export function stepMetrics(
  t: ArrayLike<number>, y: ArrayLike<number>, sp: number,
  opts: { y0?: number; bandPct?: number } = {},
): StepMetrics {
  const n = Math.min(t.length, y.length);
  const nan: StepMetrics = { overshootPct: NaN, riseTime: NaN, settlingTime: NaN, steadyStateError: NaN, iae: NaN, peak: NaN, peakTime: NaN, yFinal: NaN };
  if (n < 2) return nan;
  const y0 = opts.y0 ?? y[0];
  const step = sp - y0;
  const size = Math.abs(step);
  const sign = step >= 0 ? 1 : -1;
  const tail = Math.max(1, Math.floor(n * 0.05));
  let yFinal = 0;
  for (let k = n - tail; k < n; k++) yFinal += y[k];
  yFinal /= tail;

  let peak = y[0], peakTime = 0, iae = 0;
  for (let k = 0; k < n; k++) {
    if ((y[k] - peak) * sign > 0) { peak = y[k]; peakTime = t[k] - t[0]; }
    if (k > 0) iae += 0.5 * (Math.abs(sp - y[k]) + Math.abs(sp - y[k - 1])) * (t[k] - t[k - 1]);
  }
  const cross = (fraction: number): number => {
    const target = y0 + fraction * step;
    for (let k = 0; k < n; k++) {
      if ((y[k] - target) * sign >= 0) {
        if (k === 0) return 0;
        const a = (target - y[k - 1]) / (y[k] - y[k - 1]);
        return t[k - 1] + a * (t[k] - t[k - 1]) - t[0];
      }
    }
    return NaN;
  };
  const t10 = cross(0.1), t90 = cross(0.9);
  const band = ((opts.bandPct ?? 2) / 100) * size;
  let settlingTime = NaN;
  if (size > 0) {
    let last = -1;                       // last sample outside the band
    for (let k = 0; k < n; k++) if (Math.abs(y[k] - yFinal) > band) last = k;
    if (last < 0) settlingTime = 0;
    else if (last < n - 1 - tail) {
      // Interpolate the instant the response re-enters the band for good.
      const a = Math.abs(y[last] - yFinal), b = Math.abs(y[last + 1] - yFinal);
      const f = a > b ? (a - band) / (a - b) : 1;
      settlingTime = t[last] + f * (t[last + 1] - t[last]) - t[0];
    }
  }
  return {
    overshootPct: size > 0 ? Math.max(0, ((peak - sp) * sign) / size) * 100 : 0,
    riseTime: t90 - t10,
    settlingTime,
    steadyStateError: sp - yFinal,
    iae, peak, peakTime, yFinal,
  };
}
