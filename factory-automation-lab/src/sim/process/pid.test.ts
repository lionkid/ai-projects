import { describe, it, expect } from 'vitest';
import { Fopdt } from './dynamics';
import {
  Pid, OnOff, fitFopdt, tuneZieglerNichols, tuneZieglerNicholsUltimate, tuneCohenCoon, tuneImc, stepMetrics,
} from './pid';

const DT = 0.05;

/** Closed loop of `pid` around `plant` for `seconds`; returns the final PV. */
function closeLoop(pid: Pid, plant: Fopdt, sp: number, seconds: number, onStep?: (t: number, pv: number, out: number) => void): number {
  let pv = plant.y;
  const n = Math.round(seconds / DT);
  for (let k = 0; k < n; k++) {
    const out = pid.update(sp, pv, DT);
    pv = plant.step(out, DT);
    onStep?.((k + 1) * DT, pv, out);
  }
  return pv;
}

describe('Pid: form and terms', () => {
  it('uses the ISA standard form: after one integral time the I part equals the P part', () => {
    const pid = new Pid({ kp: 2, ti: 4, outMin: -1000, outMax: 1000 });
    let out = 0;
    for (let k = 0; k < 80; k++) out = pid.update(1, 0, DT);   // constant error 1 for 4 s = Ti
    expect(pid.p).toBe(2);                                      // Kp·e
    expect(pid.i).toBeCloseTo(2, 9);                            // Kp·e·t/Ti = 2·1·4/4
    expect(out).toBeCloseTo(4, 9);
  });

  it('reverse action raises the output when the PV is below the setpoint; direct action lowers it', () => {
    const heat = new Pid({ kp: 2, bias: 50, action: 'reverse' });
    const cool = new Pid({ kp: 2, bias: 50, action: 'direct' });
    expect(heat.update(50, 40, DT)).toBe(70);     // e = SP − PV = +10
    expect(heat.error).toBe(10);
    expect(cool.update(50, 40, DT)).toBe(30);     // e = PV − SP = −10
    expect(cool.error).toBe(-10);
  });

  it('direct action is what a process with negative gain needs', () => {
    // Cooling: more output → lower temperature. y = 80 − 0.5·u
    const good = new Pid({ kp: 2, ti: 8, action: 'direct' });
    expect(closeLoop(good, new Fopdt({ gain: -0.5, tau: 5, deadTime: 0.5, y0: 80 }), 60, 200)).toBeCloseTo(60, 3);
    const wrong = new Pid({ kp: 2, ti: 8, action: 'reverse' });
    const pv = closeLoop(wrong, new Fopdt({ gain: -0.5, tau: 5, deadTime: 0.5, y0: 80 }), 60, 200);
    expect(pv).toBeCloseTo(80, 3);                // the output ran to 0 % and stays there
    expect(wrong.saturated).toBe('low');
  });

  it('derivative acts on the measurement: no kick on a setpoint step, −Kp·Td·dPV/dt on a ramp', () => {
    const pid = new Pid({ kp: 2, td: 3, outMin: -1000, outMax: 1000 });
    pid.update(0, 10, DT);
    pid.update(50, 10, DT);                       // setpoint step, PV unchanged
    expect(pid.d).toBe(0);
    let pv = 10;
    for (let k = 0; k < 400; k++) { pv += 1 * DT; pid.update(50, pv, DT); }   // PV rising 1 unit/s
    expect(pid.d).toBeCloseTo(-6, 6);             // −Kp·Td·1
    pid.td = 0;
    pid.update(50, pv, DT);
    expect(pid.d).toBe(0);
  });

  it('limits the output and reports which limit it sits on', () => {
    const pid = new Pid({ kp: 10 });
    expect(pid.update(100, 0, DT)).toBe(100);
    expect(pid.saturated).toBe('high');
    expect(pid.update(0, 100, DT)).toBe(0);
    expect(pid.saturated).toBe('low');
    expect(pid.update(55, 50, DT)).toBe(50);
    expect(pid.saturated).toBeNull();
  });

  it('treats ti = 0 and ti = Infinity as "no integral action"', () => {
    for (const ti of [0, Infinity]) {
      const pid = new Pid({ kp: 1, ti });
      expect(pid.integralEnabled).toBe(false);
      for (let k = 0; k < 100; k++) pid.update(10, 0, DT);
      expect(pid.i).toBe(0);
      expect(pid.output).toBe(10);
    }
  });
});

describe('Pid: closed loop on a self-regulating process', () => {
  // Process K = 2, τ = 5 s, θ = 0.5 s; loop gain K·Kp = 4.
  const plant = () => new Fopdt({ gain: 2, tau: 5, deadTime: 0.5 });

  it('P-only leaves the offset SP / (1 + K·Kp)', () => {
    const pid = new Pid({ kp: 2, outMin: -1000, outMax: 1000 });
    const pv = closeLoop(pid, plant(), 10, 100);
    expect(pv).toBeCloseTo(8, 6);                 // 10 · 4/(1 + 4)
    expect(pid.error).toBeCloseTo(2, 6);          // 10 / (1 + 4)
    expect(pid.output).toBeCloseTo(4, 6);         // u = y / K
  });

  it('a bias ("manual reset") of the right size removes the offset at one operating point', () => {
    const pid = new Pid({ kp: 2, bias: 5, outMin: -1000, outMax: 1000 });   // 5 = SP / K
    expect(closeLoop(pid, plant(), 10, 100)).toBeCloseTo(10, 6);
  });

  it('PI removes the offset', () => {
    const pid = new Pid({ kp: 2, ti: 5, outMin: -1000, outMax: 1000 });
    const pv = closeLoop(pid, plant(), 10, 200);
    expect(pv).toBeCloseTo(10, 6);
    expect(pid.i).toBeCloseTo(5, 5);              // the integral holds the whole output: u = SP / K
    expect(pid.p).toBeCloseTo(0, 5);
  });
});

describe('Pid: anti-windup', () => {
  // The plant can reach 100 at most (K = 1, output 0…100) but the setpoint asks for 150 for 60 s.
  function windupRun(antiWindup: 'none' | 'clamp' | 'back-calculation') {
    const pid = new Pid({ kp: 2, ti: 2, antiWindup });
    const plant = new Fopdt({ gain: 1, tau: 5, deadTime: 0 });
    closeLoop(pid, plant, 150, 60);
    const integralAtEnd = pid.i;
    let stuck = 0;                                // time the output stays at 100 % after the setpoint drops
    let released = false;
    closeLoop(pid, plant, 50, 120, (_t, _pv, out) => { if (!released) { if (out >= 100) stuck += DT; else released = true; } });
    return { integralAtEnd, stuck, pv: plant.y };
  }

  it('without anti-windup the integral runs away and the output hangs at the limit', () => {
    const r = windupRun('none');
    expect(r.integralAtEnd).toBeGreaterThan(2500);     // ≈ Kp·e/Ti = 50 per second for a minute
    expect(r.stuck).toBeGreaterThan(50);               // it takes about as long to unwind
  });

  it('clamping freezes the integral, so the output leaves the limit at once', () => {
    const r = windupRun('clamp');
    expect(r.integralAtEnd).toBeLessThan(100);
    expect(r.stuck).toBeLessThan(0.2);
    expect(r.pv).toBeCloseTo(50, 3);
  });

  it('back-calculation bleeds the integral off as well', () => {
    const r = windupRun('back-calculation');
    expect(r.integralAtEnd).toBeLessThan(100);
    expect(r.stuck).toBeLessThan(0.2);
    expect(r.pv).toBeCloseTo(50, 3);
  });
});

describe('Pid: manual / auto', () => {
  it('holds the manual output and returns to auto without a bump', () => {
    const pid = new Pid({ kp: 3, ti: 10, mode: 'manual', manualOutput: 37 });
    const plant = new Fopdt({ gain: 1, tau: 5, deadTime: 0 });
    plant.reset(37);                                    // steady at PV = 37
    for (let k = 0; k < 20; k++) expect(pid.update(42, plant.step(37, DT), DT)).toBe(37);
    pid.mode = 'auto';
    const first = pid.update(42, plant.y, DT);
    expect(first).toBe(37);                             // no jump although the error is 5
    const second = pid.update(42, plant.y, DT);
    expect(second - first).toBeCloseTo(3 * 5 * DT / 10, 9);   // only the integral starts to move: Kp·e·dt/Ti
    expect(closeLoop(pid, plant, 42, 200)).toBeCloseTo(42, 4);
  });

  it('takes over the present output when switched to manual', () => {
    const pid = new Pid({ kp: 1, ti: 5 });
    for (let k = 0; k < 40; k++) pid.update(60, 50, DT);
    const out = pid.output;
    pid.mode = 'manual';
    expect(pid.manualOutput).toBe(out);
    expect(pid.update(60, 50, DT)).toBe(out);
    pid.manualOutput = 20;
    expect(pid.update(60, 50, DT)).toBe(20);
    expect(pid.mode).toBe('manual');
  });

  it('a controller without integral action cannot be bumpless', () => {
    const pid = new Pid({ kp: 2, mode: 'manual', manualOutput: 80 });
    pid.update(50, 50, DT);
    pid.mode = 'auto';
    expect(pid.update(50, 40, DT)).toBe(20);            // bias 0 + Kp·e
  });

  it('reset clears the memory', () => {
    const pid = new Pid({ kp: 1, ti: 1, td: 1 });
    for (let k = 0; k < 50; k++) pid.update(10, k * 0.1, DT);
    pid.reset();
    expect([pid.p, pid.i, pid.d]).toEqual([0, 0, 0]);
    expect(pid.output).toBe(0);
  });
});

describe('OnOff', () => {
  it('heats with a switching band centred on the setpoint', () => {
    const c = new OnOff({ hysteresis: 4 });
    expect(c.update(100, 99)).toBe(false);     // inside the band: keeps its state (off)
    expect(c.update(100, 98)).toBe(true);      // SP − 2
    expect(c.update(100, 101)).toBe(true);     // still inside the band
    expect(c.update(100, 102)).toBe(false);    // SP + 2
    expect(c.update(100, 99)).toBe(false);
  });

  it('cools with direct action', () => {
    const c = new OnOff({ hysteresis: 2, action: 'direct' });
    expect(c.update(5, 5.5)).toBe(false);
    expect(c.update(5, 6)).toBe(true);
    expect(c.update(5, 4.5)).toBe(true);
    expect(c.update(5, 4)).toBe(false);
  });
});

describe('fitFopdt', () => {
  function stepTest(p: { gain: number; tau: number; deadTime: number; y0?: number }, du: number, seconds: number) {
    const plant = new Fopdt(p);
    const t = [0], y = [plant.y];
    for (let k = 1; k <= seconds / DT; k++) { t.push(k * DT); y.push(plant.step(du, DT)); }
    return { t, y };
  }

  it('recovers gain, time constant and dead time from a step test', () => {
    const { t, y } = stepTest({ gain: 1.8, tau: 12, deadTime: 3 }, 10, 120);
    const fit = fitFopdt(t, y, 10)!;
    expect(fit.gain).toBeCloseTo(1.8, 2);
    expect(fit.tau).toBeGreaterThan(11.9);
    expect(fit.tau).toBeLessThan(12.1);
    expect(fit.deadTime).toBeGreaterThan(2.9);
    expect(fit.deadTime).toBeLessThan(3.1);
    // The two characteristic points: θ + 0.333·τ and θ + τ
    expect(fit.t283).toBeCloseTo(3 + 12 * -Math.log(1 - 0.283), 2);
    expect(fit.t632).toBeCloseTo(3 + 12 * -Math.log(1 - 0.632), 2);
  });

  it('handles an offset, a negative gain and a downward step', () => {
    const { t, y } = stepTest({ gain: -0.4, tau: 30, deadTime: 5, y0: 75 }, 25, 300);
    const fit = fitFopdt(t, y, 25)!;
    expect(fit.gain).toBeCloseTo(-0.4, 3);
    expect(fit.y0).toBe(75);
    expect(fit.yFinal).toBeCloseTo(65, 2);
    expect(Math.abs(fit.tau - 30)).toBeLessThan(0.3);
    expect(Math.abs(fit.deadTime - 5)).toBeLessThan(0.3);
  });

  it('honours an explicit step time', () => {
    const plant = new Fopdt({ gain: 2, tau: 8, deadTime: 1 });
    const t: number[] = [], y: number[] = [];
    for (let k = 0; k <= 2000; k++) { t.push(k * DT); y.push(plant.step(k * DT >= 10 ? 5 : 0, DT)); }
    const fit = fitFopdt(t, y, 5, { stepTime: 10 })!;
    expect(fit.gain).toBeCloseTo(2, 2);
    expect(Math.abs(fit.tau - 8)).toBeLessThan(0.1);
    expect(Math.abs(fit.deadTime - 1)).toBeLessThan(0.1);
  });

  it('returns null when there is nothing to fit', () => {
    expect(fitFopdt([0, 1, 2, 3], [5, 5, 5, 5], 10)).toBeNull();
    expect(fitFopdt([0, 1], [0, 1], 10)).toBeNull();
    expect(fitFopdt([0, 1, 2], [0, 1, 2], 0)).toBeNull();
  });
});

describe('tuning rules', () => {
  const model = { gain: 2, tau: 10, deadTime: 2 };     // τ/(K·θ) = 2.5, r = θ/τ = 0.2

  it('Ziegler–Nichols open loop', () => {
    expect(tuneZieglerNichols(model, 'P')).toEqual({ kp: 2.5, ti: Infinity, td: 0, action: 'reverse' });
    const pi = tuneZieglerNichols(model, 'PI');
    expect(pi.kp).toBeCloseTo(2.25, 12);               // 0.9 × 2.5
    expect(pi.ti).toBeCloseTo(6.6667, 4);              // θ / 0.3
    expect(pi.td).toBe(0);
    const pid = tuneZieglerNichols(model);
    expect(pid.kp).toBeCloseTo(3, 12);                 // 1.2 × 2.5
    expect(pid.ti).toBe(4);                            // 2θ
    expect(pid.td).toBe(1);                            // θ/2
  });

  it('Ziegler–Nichols closed loop (ultimate gain 8, period 5 s)', () => {
    expect(tuneZieglerNicholsUltimate(8, 5, 'P')).toEqual({ kp: 4, ti: Infinity, td: 0 });
    const pi = tuneZieglerNicholsUltimate(8, 5, 'PI');
    expect(pi.kp).toBeCloseTo(3.6, 12);
    expect(pi.ti).toBeCloseTo(4.1667, 4);
    const pid = tuneZieglerNicholsUltimate(8, 5);
    expect(pid.kp).toBeCloseTo(4.8, 12);
    expect(pid.ti).toBe(2.5);
    expect(pid.td).toBe(0.625);
  });

  it('Cohen–Coon', () => {
    expect(tuneCohenCoon(model, 'P').kp).toBeCloseTo(2.6667, 4);     // 2.5·(1 + 0.2/3)
    const pi = tuneCohenCoon(model, 'PI');
    expect(pi.kp).toBeCloseTo(2.2917, 4);              // 2.5·(0.9 + 0.2/12)
    expect(pi.ti).toBeCloseTo(4.7077, 4);              // 2·(30 + 0.6)/(9 + 4)
    const pid = tuneCohenCoon(model);
    expect(pid.kp).toBeCloseTo(3.4583, 4);             // 2.5·(4/3 + 0.05)
    expect(pid.ti).toBeCloseTo(4.5479, 4);             // 2·(32 + 1.2)/(13 + 1.6)
    expect(pid.td).toBeCloseTo(0.7018, 4);             // 2·4/(11 + 0.4)
  });

  it('IMC / lambda tuning with λ = 4 s', () => {
    const pi = tuneImc(model, 4);
    expect(pi.kp).toBeCloseTo(0.8333, 4);              // 10 / (2·(4 + 2))
    expect(pi.ti).toBe(10);
    expect(pi.td).toBe(0);
    const pid = tuneImc(model, 4, 'PID');
    expect(pid.kp).toBeCloseTo(1.1, 12);               // 11 / (2·5)
    expect(pid.ti).toBe(11);
    expect(pid.td).toBeCloseTo(0.9091, 4);             // 20 / 22
  });

  it('returns a positive gain and direct action for a process with negative gain', () => {
    const t = tuneZieglerNichols({ gain: -2, tau: 10, deadTime: 2 }, 'PI');
    expect(t.kp).toBeCloseTo(2.25, 12);
    expect(t.action).toBe('direct');
    expect(tuneCohenCoon({ gain: -2, tau: 10, deadTime: 2 }).action).toBe('direct');
    expect(tuneImc({ gain: -2, tau: 10, deadTime: 2 }, 4).action).toBe('direct');
  });

  it('every rule gives a stable loop on its own model, IMC the calmest', () => {
    const overshoot = (tuning: { kp: number; ti: number; td: number }) => {
      const pid = new Pid({ ...tuning, outMin: -1000, outMax: 1000 });
      const plant = new Fopdt(model);
      const t: number[] = [0], y: number[] = [0];
      closeLoop(pid, plant, 10, 150, (time, pv) => { t.push(time); y.push(pv); });
      const m = stepMetrics(t, y, 10);
      expect(Math.abs(m.steadyStateError)).toBeLessThan(0.01);
      return m.overshootPct;
    };
    const zn = overshoot(tuneZieglerNichols(model, 'PI'));
    const cc = overshoot(tuneCohenCoon(model, 'PI'));
    const imc = overshoot(tuneImc(model, 4, 'PI'));
    expect(zn).toBeGreaterThan(10);
    expect(cc).toBeGreaterThan(10);
    expect(imc).toBeLessThan(5);
  });
});

describe('stepMetrics', () => {
  it('first-order response: no overshoot, rise time τ·ln 9, settling time τ·ln 50', () => {
    const tau = 2;
    const t: number[] = [], y: number[] = [];
    for (let k = 0; k <= 2000; k++) { t.push(k * 0.01); y.push(1 - Math.exp(-k * 0.01 / tau)); }
    const m = stepMetrics(t, y, 1);
    expect(m.overshootPct).toBe(0);
    expect(m.riseTime).toBeCloseTo(tau * Math.log(9), 3);          // 4.394 s
    expect(m.settlingTime).toBeCloseTo(tau * Math.log(50), 1);     // 7.82 s
    expect(m.steadyStateError).toBeCloseTo(0, 3);
    expect(m.iae).toBeCloseTo(tau * (1 - Math.exp(-10)), 3);       // ∫e^(−t/τ) dt = 2.000
  });

  it('under-damped second-order response (ζ = 0.5, ωn = 2 rad/s)', () => {
    const z = 0.5, wn = 2, wd = wn * Math.sqrt(1 - z * z);
    const t: number[] = [], y: number[] = [];
    for (let k = 0; k <= 4000; k++) {
      const tt = k * 0.005;
      t.push(tt);
      y.push(1 - Math.exp(-z * wn * tt) * (Math.cos(wd * tt) + (z / Math.sqrt(1 - z * z)) * Math.sin(wd * tt)));
    }
    const m = stepMetrics(t, y, 1);
    expect(m.overshootPct).toBeCloseTo(16.303, 2);      // 100·exp(−πζ/√(1−ζ²))
    expect(m.peakTime).toBeCloseTo(Math.PI / wd, 2);    // 1.814 s
    expect(m.peak).toBeCloseTo(1.16303, 4);
    expect(m.riseTime).toBeCloseTo(0.8188, 3);            // 10 % at 0.2441 s, 90 % at 1.0629 s
    expect(m.settlingTime).toBeCloseTo(4.0382, 2);        // last time outside ±2 %
    expect(m.steadyStateError).toBeCloseTo(0, 4);
  });

  it('reports the steady-state error of a P-only loop and handles a downward step', () => {
    const t: number[] = [], y: number[] = [];
    for (let k = 0; k <= 1000; k++) { t.push(k * 0.02); y.push(50 - 16 * (1 - Math.exp(-k * 0.02))); }
    const m = stepMetrics(t, y, 30);                    // asked for 50 → 30, got 50 → 34
    expect(m.yFinal).toBeCloseTo(34, 3);
    expect(m.steadyStateError).toBeCloseTo(-4, 3);
    expect(m.overshootPct).toBe(0);
    expect(m.peak).toBeCloseTo(34, 3);
    expect(Number.isNaN(m.riseTime)).toBe(true);        // 90 % of the step (32) is never reached
  });

  it('gives NaN when the response has not settled or there are too few samples', () => {
    const t: number[] = [], y: number[] = [];
    for (let k = 0; k <= 100; k++) { t.push(k * 0.1); y.push(Math.sin(k * 0.3)); }
    expect(Number.isNaN(stepMetrics(t, y, 1).settlingTime)).toBe(true);
    expect(Number.isNaN(stepMetrics([0], [0], 1).overshootPct)).toBe(true);
  });
});
