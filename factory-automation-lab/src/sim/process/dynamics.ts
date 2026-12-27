/**
 * Building blocks for process models: first-order lag, dead time, FOPDT, integrator, rate limiter
 * and a 4–20 mA transmitter with noise.
 *
 * Conventions used by every block in `@/sim/process`:
 *  - all times are in **seconds**, `dt` is the length of the step being simulated;
 *  - `step(u, dt)` holds the input `u` constant over the step (zero-order hold) and returns the
 *    output at the END of the step;
 *  - blocks are exact (not Euler) where a closed form exists, so they are stable for any `dt`.
 */
import { createRng, type Rng } from '@/sim/util';

/** Limit `x` to the range [lo, hi]. */
export function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

/**
 * Linear scaling, the "SCALE" block of every PLC: maps `x` from [inLo, inHi] to [outLo, outHi].
 * `scaleLinear(12, 4, 20, 0, 2)` → 1 (12 mA on a 0–2 m transmitter). Set `clampOutput` to limit
 * the result to the output range.
 */
export function scaleLinear(x: number, inLo: number, inHi: number, outLo: number, outHi: number, clampOutput = false): number {
  const y = outLo + ((x - inLo) / (inHi - inLo)) * (outHi - outLo);
  return clampOutput ? clamp(y, Math.min(outLo, outHi), Math.max(outLo, outHi)) : y;
}

/**
 * First-order lag  τ·dy/dt + y = K·u  (transfer function K / (τs + 1)).
 * A step in `u` moves the output 63.2 % of the way after one time constant τ.
 */
export class FirstOrderLag {
  /** Steady-state gain K (output units per input unit). */
  gain: number;
  /** Time constant τ in seconds; 0 makes the block a pure gain. */
  tau: number;
  /** Current output. */
  y: number;

  constructor(gain = 1, tau = 1, y0 = 0) {
    this.gain = gain;
    this.tau = tau;
    this.y = y0;
  }

  /** Advance by `dt` seconds with the input held at `u`; returns the new output. */
  step(u: number, dt: number): number {
    const target = this.gain * u;
    if (!(this.tau > 0)) this.y = target;
    else if (dt > 0) this.y = target + (this.y - target) * Math.exp(-dt / this.tau);
    return this.y;
  }

  reset(y0 = 0): void { this.y = y0; }
}

/**
 * Pure transport delay  y(t) = u(t − delayS)  (transfer function e^(−θs)): a conveyor between a
 * heater and its sensor, a long pipe, an analyser.
 *
 * Works with any (also varying) `dt`: the input history is kept as time-stamped samples in a ring
 * buffer. With a constant step the block is exactly an n-sample delay, n = delayS / dt; when the
 * delay is not a multiple of `dt` the output changes at the first step that ends at or after the
 * true instant (the input is piecewise constant, so no interpolation is involved).
 */
export class DeadTime {
  /** Delay θ in seconds (may be changed while running; 0 = pass-through). */
  delayS: number;
  // Value of the signal before the retained history begins.
  private initial: number;
  // Time at which the retained history begins.
  private tStart = 0;
  private t = 0;
  // Ring buffer of segments: the input was `val[i]` up to and including the time `end[i]`.
  private end = new Float64Array(64);
  private val = new Float64Array(64);
  private head = 0;
  private count = 0;
  private out: number;

  constructor(delayS: number, initial = 0) {
    this.delayS = Math.max(0, delayS);
    this.initial = initial;
    this.out = initial;
  }

  /** Output of the last step. */
  get output(): number { return this.out; }

  /** Advance by `dt` seconds with the input held at `u`; returns the delayed signal. */
  step(u: number, dt: number): number {
    if (!(dt > 0)) return this.out;
    this.t += dt;
    this.push(this.t, u);
    // Look up u(t − θ), left-continuous. The 1 ns tolerance keeps a delay of exactly n steps at
    // n steps in spite of rounding in the accumulated time.
    const tq = this.t - Math.max(0, this.delayS) - 1e-9;
    // Segments that ended before the query time are no longer needed. The newest of them is kept
    // as the fallback value in case the delay is made longer later on.
    while (this.count > 1 && this.end[this.head] < tq) {
      this.tStart = this.end[this.head];
      this.initial = this.val[this.head];
      this.head = (this.head + 1) % this.end.length;
      this.count--;
    }
    this.out = tq <= this.tStart ? this.initial : this.val[this.head];
    return this.out;
  }

  /** Forget the history; the output is `value` until fresh input has travelled through. */
  reset(value = 0): void {
    this.t = 0; this.tStart = 0; this.head = 0; this.count = 0;
    this.initial = value; this.out = value;
  }

  private push(end: number, value: number): void {
    const cap = this.end.length;
    if (this.count === cap) {
      const nEnd = new Float64Array(cap * 2), nVal = new Float64Array(cap * 2);
      for (let i = 0; i < this.count; i++) { const j = (this.head + i) % cap; nEnd[i] = this.end[j]; nVal[i] = this.val[j]; }
      this.end = nEnd; this.val = nVal; this.head = 0;
    }
    const tail = (this.head + this.count) % this.end.length;
    this.end[tail] = end; this.val[tail] = value;
    this.count++;
  }
}

/** Parameters of a first-order-plus-dead-time process model. */
export interface FopdtParams {
  /** Process gain K: steady-state change of the output per unit change of the input. */
  gain: number;
  /** Time constant τ in seconds. */
  tau: number;
  /** Dead time θ in seconds. */
  deadTime: number;
  /** Output when the input equals `u0` (e.g. ambient temperature). Default 0. */
  y0?: number;
  /** Input at the operating point around which the model is defined. Default 0. */
  u0?: number;
}

/**
 * First-order-plus-dead-time process  G(s) = K·e^(−θs) / (τs + 1), the model behind most tuning
 * rules. In steady state  y = y0 + K·(u − u0).
 *
 * ```ts
 * const oven = new Fopdt({ gain: 2, tau: 30, deadTime: 3, y0: 25 });  // °C per % heater
 * for (let t = 0; t < 120; t += 0.05) pv = oven.step(50, 0.05);         // → approaches 125 °C
 * ```
 */
export class Fopdt {
  gain: number;
  tau: number;
  y0: number;
  u0: number;
  private delay: DeadTime;
  private lag: FirstOrderLag;

  constructor(p: FopdtParams) {
    this.gain = p.gain;
    this.tau = p.tau;
    this.y0 = p.y0 ?? 0;
    this.u0 = p.u0 ?? 0;
    this.delay = new DeadTime(p.deadTime, this.u0);
    this.lag = new FirstOrderLag(1, p.tau, 0);
  }

  get deadTime(): number { return this.delay.delayS; }
  set deadTime(v: number) { this.delay.delayS = Math.max(0, v); }

  /** Current output. */
  get y(): number { return this.y0 + this.gain * this.lag.y; }

  /** Advance by `dt` seconds with the input held at `u`; returns the new output. */
  step(u: number, dt: number): number {
    this.lag.tau = this.tau;
    this.lag.step(this.delay.step(u, dt) - this.u0, dt);
    return this.y;
  }

  /** Put the process in steady state for the input `u` (default: the operating point `u0`). */
  reset(u: number = this.u0): void {
    this.delay.reset(u);
    this.lag.reset(u - this.u0);
  }
}

/**
 * Integrator  dy/dt = K·u  with optional limits: a totaliser, or any process that does not settle
 * by itself (a tank filled by a pump).
 */
export class Integrator {
  gain: number;
  min: number;
  max: number;
  y: number;

  constructor(o: { gain?: number; y0?: number; min?: number; max?: number } = {}) {
    this.gain = o.gain ?? 1;
    this.min = o.min ?? -Infinity;
    this.max = o.max ?? Infinity;
    this.y = clamp(o.y0 ?? 0, this.min, this.max);
  }

  /** Which limit the output is resting on, if any. */
  get saturated(): 'low' | 'high' | null {
    return this.y <= this.min ? 'low' : this.y >= this.max ? 'high' : null;
  }

  step(u: number, dt: number): number {
    if (dt > 0) this.y = clamp(this.y + this.gain * u * dt, this.min, this.max);
    return this.y;
  }

  reset(y0 = 0): void { this.y = clamp(y0, this.min, this.max); }
}

/**
 * Follows a target no faster than a given rate: a valve actuator with a stroke time, a ramp
 * generator, a soft-start.
 *
 * ```ts
 * const valve = new RateLimiter({ risePerS: 1 / 5 });   // 5 s from closed to fully open
 * opening = valve.step(command, dt);
 * ```
 */
export class RateLimiter {
  /** Maximum increase per second (Infinity = unlimited). */
  risePerS: number;
  /** Maximum decrease per second (defaults to `risePerS`). */
  fallPerS: number;
  y: number;

  constructor(o: { risePerS: number; fallPerS?: number; y0?: number }) {
    this.risePerS = o.risePerS;
    this.fallPerS = o.fallPerS ?? o.risePerS;
    this.y = o.y0 ?? 0;
  }

  step(target: number, dt: number): number {
    if (!(dt > 0)) return this.y;
    const d = target - this.y;
    if (d > 0) this.y = Number.isFinite(this.risePerS) ? this.y + Math.min(d, this.risePerS * dt) : target;
    else if (d < 0) this.y = Number.isFinite(this.fallPerS) ? this.y - Math.min(-d, this.fallPerS * dt) : target;
    return this.y;
  }

  reset(y0 = 0): void { this.y = y0; }
}

/** One sample of zero-mean Gaussian noise with standard deviation `sd`. */
export function gaussianNoise(rng: Rng, sd: number): number {
  return sd > 0 ? sd * rng.normal() : 0;
}

/** 4–20 mA signal levels of NAMUR NE 43. */
export const NE43 = {
  /** Lower end of the measuring signal (slightly under-range). */
  satLow: 3.8,
  /** Upper end of the measuring signal (slightly over-range). */
  satHigh: 20.5,
  /** Failure signalled downscale: at or below this current. */
  failLow: 3.6,
  /** Failure signalled upscale: at or above this current. */
  failHigh: 21.0,
} as const;

/** What a receiving analog input can conclude from a loop current (NAMUR NE 43). */
export type LoopSignalClass = 'failure-low' | 'under-range' | 'normal' | 'over-range' | 'failure-high';

/** Classify a 4–20 mA loop current the way a NE 43 compliant input card does. */
export function classifyLoopCurrent(mA: number): LoopSignalClass {
  if (mA <= NE43.failLow) return 'failure-low';
  if (mA >= NE43.failHigh) return 'failure-high';
  if (mA < 4) return 'under-range';
  if (mA > 20) return 'over-range';
  return 'normal';
}

export interface TransmitterOptions {
  /** Engineering value at 4 mA (0 %), the lower range value. */
  min: number;
  /** Engineering value at 20 mA (100 %), the upper range value. */
  max: number;
  /** Standard deviation of the measurement noise in engineering units. Default 0. */
  noiseSd?: number;
  /** Damping (first-order filter) time constant in seconds. Default 0. */
  tau?: number;
  /** Seed of the noise generator. Default 1. */
  seed?: number;
  /** Use an existing generator instead of `seed`. */
  rng?: Rng;
}

/**
 * A measuring transmitter: damps the true value, adds noise and reports it in engineering units,
 * in percent of span and as a 4–20 mA loop current.
 *
 * The current is limited to 3.8–20.5 mA; `fail = 'low'` / `'high'` drives it to the failure
 * levels 3.6 / 21.0 mA (NAMUR NE 43), which a PLC analog input can tell apart from a measurement.
 *
 * ```ts
 * const lt = new Transmitter({ min: 0, max: 2, noiseSd: 0.002, tau: 0.5 });   // 0–2 m level
 * lt.step(tank.level, dt);
 * lt.value;    // m      lt.percent;   // 0–100 %      lt.mA;   // 4–20 mA
 * ```
 */
export class Transmitter {
  min: number;
  max: number;
  noiseSd: number;
  tau: number;
  /** Sensor failure signalled by the transmitter itself (burn-out direction). */
  fail: 'none' | 'low' | 'high' = 'none';
  /** Measured value in engineering units (damped, with noise, not range-limited). */
  value: number;
  private filtered: number;
  private primed = false;
  private rng: Rng;

  constructor(o: TransmitterOptions) {
    this.min = o.min;
    this.max = o.max;
    this.noiseSd = o.noiseSd ?? 0;
    this.tau = o.tau ?? 0;
    this.rng = o.rng ?? createRng(o.seed ?? 1);
    this.filtered = o.min;
    this.value = o.min;
  }

  /** Take a measurement of `trueValue` after `dt` seconds; returns the measured value. */
  step(trueValue: number, dt: number): number {
    if (!this.primed || !(this.tau > 0)) { this.filtered = trueValue; this.primed = true; }
    else if (dt > 0) this.filtered = trueValue + (this.filtered - trueValue) * Math.exp(-dt / this.tau);
    this.value = this.filtered + gaussianNoise(this.rng, this.noiseSd);
    return this.value;
  }

  /** Measured value in percent of span (may leave 0–100 when the value is out of range). */
  get percent(): number { return ((this.value - this.min) / (this.max - this.min)) * 100; }

  /** Loop current in mA. */
  get mA(): number {
    if (this.fail === 'low') return NE43.failLow;
    if (this.fail === 'high') return NE43.failHigh;
    return clamp(4 + 0.16 * this.percent, NE43.satLow, NE43.satHigh);
  }

  /** Engineering value that a receiver scaled like this transmitter computes from a current. */
  fromMilliamps(mA: number): number { return scaleLinear(mA, 4, 20, this.min, this.max); }

  /** Restart the damping filter at `trueValue`. */
  reset(trueValue: number = this.min): void { this.filtered = trueValue; this.value = trueValue; this.primed = true; }
}
