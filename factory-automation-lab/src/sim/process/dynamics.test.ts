import { describe, it, expect } from 'vitest';
import { createRng } from '@/sim/util';
import {
  clamp, scaleLinear, FirstOrderLag, DeadTime, Fopdt, Integrator, RateLimiter, gaussianNoise,
  Transmitter, classifyLoopCurrent, NE43,
} from './dynamics';

/** Run `block.step(u, dt)` for `seconds` and return the last output. */
function run(block: { step(u: number, dt: number): number }, u: number, seconds: number, dt: number): number {
  let y = NaN;
  const n = Math.round(seconds / dt);
  for (let k = 0; k < n; k++) y = block.step(u, dt);
  return y;
}

describe('clamp / scaleLinear', () => {
  it('scales 4–20 mA to engineering units', () => {
    expect(scaleLinear(12, 4, 20, 0, 2)).toBeCloseTo(1, 12);       // mid-scale of a 0–2 m transmitter
    expect(scaleLinear(4, 4, 20, -50, 150)).toBe(-50);
    expect(scaleLinear(20, 4, 20, -50, 150)).toBe(150);
    expect(scaleLinear(22, 4, 20, 0, 100)).toBeCloseTo(112.5, 12);  // not limited by default
    expect(scaleLinear(22, 4, 20, 0, 100, true)).toBe(100);
    expect(scaleLinear(5, 0, 10, 100, 0)).toBe(50);                 // reversed range
    expect(clamp(5, 0, 3)).toBe(3);
    expect(clamp(-1, 0, 3)).toBe(0);
  });
});

describe('FirstOrderLag', () => {
  it('reaches 63.2 % of a step after one time constant, whatever the step size', () => {
    for (const dt of [0.001, 0.05, 0.5, 5]) {
      const lag = new FirstOrderLag(2, 5);
      // K·(1 − e⁻¹) = 2 × 0.6321206 = 1.2642411
      expect(run(lag, 1, 5, dt)).toBeCloseTo(1.2642411, 6);
    }
  });

  it('is 86.5 % / 95.0 % / 98.2 % there after 2τ / 3τ / 4τ', () => {
    const lag = new FirstOrderLag(1, 10);
    expect(run(lag, 1, 20, 0.05)).toBeCloseTo(0.8647, 4);
    expect(run(lag, 1, 10, 0.05)).toBeCloseTo(0.9502, 4);
    expect(run(lag, 1, 10, 0.05)).toBeCloseTo(0.9817, 4);
  });

  it('is a pure gain when tau is 0 and keeps its output for dt = 0', () => {
    const gain = new FirstOrderLag(3, 0);
    expect(gain.step(2, 0.05)).toBe(6);
    const lag = new FirstOrderLag(1, 4, 0.5);
    expect(lag.step(10, 0)).toBe(0.5);
    lag.reset(2);
    expect(lag.y).toBe(2);
  });
});

describe('DeadTime', () => {
  it('delays by exactly n samples when the delay is n steps', () => {
    const d = new DeadTime(0.3, -1);
    const out: number[] = [];
    for (let k = 0; k < 8; k++) out.push(d.step(k + 1, 0.1));
    expect(out).toEqual([-1, -1, -1, 1, 2, 3, 4, 5]);
  });

  it('stays exact over a long run and when the buffer has to grow', () => {
    const d = new DeadTime(5, 0);            // 500 samples at 10 ms: more than the initial buffer
    for (let k = 0; k < 20000; k++) {
      const y = d.step(k, 0.01);
      if (k >= 500) expect(y).toBe(k - 500);
      else expect(y).toBe(0);
    }
  });

  it('passes the signal straight through for a delay of 0', () => {
    const d = new DeadTime(0);
    expect(d.step(7, 0.05)).toBe(7);
    expect(d.step(8, 0.02)).toBe(8);
  });

  it('switches at the first step ending at or after the true instant when dt does not divide the delay', () => {
    // Step applied at t = 0, delay 0.25 s, 0.1 s steps: the true switching instant 0.25 s lies
    // inside the third step, so the output shows the new value from the end of that step (0.3 s).
    const d = new DeadTime(0.25, 0);
    const out: number[] = [];
    for (let k = 0; k < 5; k++) out.push(d.step(1, 0.1));
    expect(out).toEqual([0, 0, 1, 1, 1]);
  });

  it('works with a varying step', () => {
    const d = new DeadTime(1.0, 0);
    const steps = [0.3, 0.05, 0.4, 0.25, 0.1, 0.2, 0.7, 0.01];
    let t = 0;
    const out: number[] = [];
    for (const dt of steps) { t += dt; out.push(d.step(1, dt)); }
    // End times: 0.3 0.35 0.75 1.0 1.1 1.3 2.0 2.01 → the step (applied from t = 0) is seen from t > 1.0 on.
    expect(out).toEqual([0, 0, 0, 0, 1, 1, 1, 1]);
  });

  it('can be reset and can change its delay on the fly', () => {
    const d = new DeadTime(0.2, 0);
    for (let k = 0; k < 10; k++) d.step(5, 0.1);
    expect(d.output).toBe(5);
    d.reset(1);
    expect(d.step(9, 0.1)).toBe(1);
    expect(d.step(9, 0.1)).toBe(1);
    expect(d.step(9, 0.1)).toBe(9);
    d.delayS = 0;
    expect(d.step(4, 0.1)).toBe(4);
  });
});

describe('Fopdt', () => {
  it('follows K·(1 − e^(−(t−θ)/τ)) after the dead time', () => {
    const p = new Fopdt({ gain: 2, tau: 10, deadTime: 2, y0: 20 });
    const dt = 0.1;
    let y = 20;
    for (let k = 1; k <= 120; k++) {
      y = p.step(5, dt);
      const t = k * dt;
      const expected = t <= 2 + 1e-9 ? 20 : 20 + 10 * (1 - Math.exp(-(t - 2) / 10));
      expect(y).toBeCloseTo(expected, 9);
    }
    // At t = θ + τ = 12 s: 20 + 10 × 0.63212 = 26.3212
    expect(y).toBeCloseTo(26.3212, 4);
    expect(p.y).toBe(y);
  });

  it('starts in steady state at the operating point and can be reset to another one', () => {
    const p = new Fopdt({ gain: -3, tau: 4, deadTime: 1, y0: 50, u0: 10 });
    expect(p.step(10, 0.05)).toBeCloseTo(50, 12);
    expect(run(p, 10, 30, 0.05)).toBeCloseTo(50, 9);
    expect(run(p, 12, 60, 0.05)).toBeCloseTo(44, 4);     // 50 + (−3)·(12 − 10)
    p.reset(8);
    expect(p.y).toBeCloseTo(56, 12);
    expect(p.step(8, 0.05)).toBeCloseTo(56, 12);
    p.deadTime = 0;
    expect(p.deadTime).toBe(0);
  });
});

describe('Integrator', () => {
  it('integrates gain·u and stops at its limits', () => {
    const i = new Integrator({ gain: 0.5, max: 2.5 });
    expect(run(i, 2, 2, 0.05)).toBeCloseTo(2, 9);          // 0.5 × 2 × 2 s
    expect(i.saturated).toBeNull();
    expect(run(i, 2, 2, 0.05)).toBe(2.5);
    expect(i.saturated).toBe('high');
    i.reset(-10);
    expect(i.y).toBe(-10);
    const lim = new Integrator({ y0: 5, min: 0, max: 1 });
    expect(lim.y).toBe(1);
    expect(run(lim, -1, 3, 0.1)).toBe(0);
    expect(lim.saturated).toBe('low');
  });
});

describe('RateLimiter', () => {
  it('moves no faster than the stroke time allows', () => {
    const valve = new RateLimiter({ risePerS: 1 / 5 });     // 5 s from closed to open
    expect(run(valve, 1, 2, 0.05)).toBeCloseTo(0.4, 9);
    expect(run(valve, 1, 3, 0.05)).toBeCloseTo(1, 9);
    expect(run(valve, 1, 3, 0.05)).toBe(1);
    expect(run(valve, 0.5, 1, 0.05)).toBeCloseTo(0.8, 9);
    expect(run(valve, 0.5, 10, 0.05)).toBe(0.5);
  });

  it('supports different rise and fall rates and an unlimited direction', () => {
    const r = new RateLimiter({ risePerS: Infinity, fallPerS: 2, y0: 0 });
    expect(r.step(10, 0.1)).toBe(10);
    expect(r.step(0, 0.1)).toBeCloseTo(9.8, 12);
    r.reset(3);
    expect(r.y).toBe(3);
  });
});

describe('Transmitter', () => {
  it('reports engineering units, percent and 4–20 mA', () => {
    const lt = new Transmitter({ min: 0, max: 2 });
    lt.step(1, 0.05);
    expect(lt.value).toBe(1);
    expect(lt.percent).toBe(50);
    expect(lt.mA).toBe(12);
    lt.step(0.5, 0.05);
    expect(lt.mA).toBe(8);
    expect(lt.fromMilliamps(8)).toBeCloseTo(0.5, 12);
  });

  it('limits the signal to 3.8–20.5 mA and signals failure at 3.6 / 21.0 mA (NAMUR NE 43)', () => {
    const lt = new Transmitter({ min: 0, max: 2 });
    lt.step(2.2, 0.05);                       // 110 % → 21.6 mA unrestricted
    expect(lt.percent).toBeCloseTo(110, 9);
    expect(lt.mA).toBe(20.5);
    lt.step(-0.1, 0.05);                      // −5 % → 3.2 mA unrestricted
    expect(lt.mA).toBe(3.8);
    lt.fail = 'low';
    expect(lt.mA).toBe(3.6);
    lt.fail = 'high';
    expect(lt.mA).toBe(21);
    expect(NE43).toEqual({ satLow: 3.8, satHigh: 20.5, failLow: 3.6, failHigh: 21 });
  });

  it('classifies a loop current like an NE 43 input card', () => {
    expect(classifyLoopCurrent(0)).toBe('failure-low');      // broken wire
    expect(classifyLoopCurrent(3.6)).toBe('failure-low');
    expect(classifyLoopCurrent(3.8)).toBe('under-range');
    expect(classifyLoopCurrent(4)).toBe('normal');
    expect(classifyLoopCurrent(12)).toBe('normal');
    expect(classifyLoopCurrent(20)).toBe('normal');
    expect(classifyLoopCurrent(20.5)).toBe('over-range');
    expect(classifyLoopCurrent(21)).toBe('failure-high');
  });

  it('damps with its time constant', () => {
    const tt = new Transmitter({ min: 0, max: 100, tau: 2 });
    tt.step(0, 0.05);                                        // the first sample primes the filter
    let v = 0;
    for (let k = 0; k < 40; k++) v = tt.step(100, 0.05);     // 2 s = one time constant
    expect(v).toBeCloseTo(63.212, 3);
  });

  it('adds reproducible noise with the requested standard deviation', () => {
    const a = new Transmitter({ min: 0, max: 10, noiseSd: 0.05, seed: 7 });
    const b = new Transmitter({ min: 0, max: 10, noiseSd: 0.05, seed: 7 });
    const xs: number[] = [];
    for (let k = 0; k < 4000; k++) { xs.push(a.step(5, 0.05)); expect(b.step(5, 0.05)).toBe(xs[k]); }
    const mean = xs.reduce((s, x) => s + x, 0) / xs.length;
    const sd = Math.sqrt(xs.reduce((s, x) => s + (x - mean) ** 2, 0) / xs.length);
    expect(mean).toBeCloseTo(5, 2);
    expect(sd).toBeGreaterThan(0.045);
    expect(sd).toBeLessThan(0.055);
  });
});

describe('gaussianNoise', () => {
  it('is zero for sd = 0 and scales with sd', () => {
    const rng = createRng(3);
    expect(gaussianNoise(rng, 0)).toBe(0);
    const a = createRng(5), b = createRng(5);
    expect(gaussianNoise(a, 2)).toBeCloseTo(2 * gaussianNoise(b, 1), 12);
  });
});
