import { describe, it, expect } from 'vitest';
import { Fopdt } from './dynamics';
import { HeatedZone } from './thermal';

const DT = 0.05;
function run(zone: HeatedZone, duty: number, seconds: number): number {
  let pv = zone.measured;
  for (let k = 0; k < Math.round(seconds / DT); k++) pv = zone.step(duty, DT);
  return pv;
}

describe('HeatedZone', () => {
  it('settles at ambient + gain × duty', () => {
    const zone = new HeatedZone({ gain: 250, tau: 40, deadTime: 3, ambient: 25 });
    expect(zone.steadyState(0.4)).toBe(125);
    expect(run(zone, 0.4, 600)).toBeCloseTo(125, 3);
    expect(run(zone, 0, 600)).toBeCloseTo(25, 3);
  });

  it('is a FOPDT process: nothing during the dead time, 63.2 % of the rise one time constant later', () => {
    const zone = new HeatedZone({ gain: 250, tau: 40, deadTime: 3, ambient: 25 });
    expect(run(zone, 1, 3)).toBe(25);
    expect(run(zone, 1, 40)).toBeCloseTo(25 + 250 * 0.63212, 2);      // 183.03 °C at t = 43 s
    // … and identical to the generic block built from toFopdt()
    const a = new HeatedZone({ gain: 180, tau: 25, deadTime: 2 });
    const b = new Fopdt(a.toFopdt());
    for (let k = 0; k < 2000; k++) expect(a.step(0.6, DT)).toBeCloseTo(b.step(0.6, DT), 9);
  });

  it('an open door doubles the losses: half the rise, half the time constant', () => {
    const zone = new HeatedZone({ gain: 250, tau: 40, deadTime: 0, ambient: 25, doorLossFactor: 2 });
    run(zone, 0.4, 600);
    zone.doorOpen = true;
    expect(zone.steadyState(0.4)).toBe(75);
    // 63.2 % of the way from 125 to 75 after 20 s
    expect(run(zone, 0.4, 20)).toBeCloseTo(125 - 50 * 0.63212, 2);
    expect(run(zone, 0.4, 600)).toBeCloseTo(75, 3);
  });

  it('a constant load lowers the temperature by loadK', () => {
    const zone = new HeatedZone({ gain: 250, tau: 40, deadTime: 0 });
    zone.loadK = 30;
    expect(run(zone, 0.4, 600)).toBeCloseTo(95, 3);
  });

  it('cold product pulls the temperature down for a while', () => {
    const zone = new HeatedZone({ gain: 250, tau: 40, deadTime: 0 });
    run(zone, 0.4, 600);
    zone.addProduct(40, 20);
    expect(zone.productLoadK).toBe(40);
    let min = Infinity;
    for (let k = 0; k < 200 / DT; k++) min = Math.min(min, zone.step(0.4, DT));
    // Analytic minimum of  τ·dT/dt = −(T − 125) − 40·e^(−t/20):  −40 × 0.25 K at t = 40·ln 2 = 27.7 s
    expect(min).toBeCloseTo(115, 1);
    expect(run(zone, 0.4, 600)).toBeCloseTo(125, 2);
    expect(zone.productLoadK).toBe(0);
  });

  it('the sensor lags and its noise is reproducible', () => {
    const zone = new HeatedZone({ gain: 100, tau: 0, deadTime: 0, ambient: 0, sensorTau: 5 });
    run(zone, 1, 5);
    expect(zone.temperature).toBe(100);
    expect(zone.measured).toBeCloseTo(63.212, 2);
    const a = new HeatedZone({ noiseSd: 0.5, seed: 9 }), b = new HeatedZone({ noiseSd: 0.5, seed: 9 });
    for (let k = 0; k < 100; k++) expect(a.step(0.5, DT)).toBe(b.step(0.5, DT));
    expect(a.measured).not.toBe(a.temperature);
  });

  it('limits the duty to 0…1', () => {
    const zone = new HeatedZone({ gain: 100, tau: 1, deadTime: 0, ambient: 20 });
    expect(run(zone, 5, 60)).toBeCloseTo(120, 6);
    expect(zone.duty).toBe(1);
    expect(run(zone, -3, 60)).toBeCloseTo(20, 6);
    zone.deadTime = 2;
    expect(zone.deadTime).toBe(2);
  });
});
