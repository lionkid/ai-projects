import { describe, it, expect } from 'vitest';
import { Cylinder } from './pneumatic';

const DT = 0.05;

describe('Cylinder', () => {
  it('extends in extendS, retracts in retractS and reports its end switches', () => {
    const cyl = new Cylinder({ extendS: 0.5, retractS: 1 });
    expect(cyl.retracted).toBe(true);
    expect(cyl.extended).toBe(false);
    for (let k = 0; k < 5; k++) cyl.step(true, DT);        // 0.25 s
    expect(cyl.position).toBeCloseTo(0.5, 9);
    expect(cyl.retracted).toBe(false);                     // in between: neither switch is on
    expect(cyl.extended).toBe(false);
    expect(cyl.moving).toBe(true);
    for (let k = 0; k < 5; k++) cyl.step(true, DT);        // 0.5 s
    expect(cyl.position).toBe(1);
    expect(cyl.extended).toBe(true);
    cyl.step(true, DT);
    expect(cyl.moving).toBe(false);
    for (let k = 0; k < 10; k++) cyl.step(false, DT);      // spring return: 0.5 s of a 1 s stroke
    expect(cyl.position).toBeCloseTo(0.5, 9);
    for (let k = 0; k < 10; k++) cyl.step(false, DT);
    expect(cyl.position).toBe(0);
    expect(cyl.retracted).toBe(true);
  });

  it('reaches the end stop at the same time whatever the step size', () => {
    for (const dt of [0.001, 0.016, 0.05]) {
      const cyl = new Cylinder({ extendS: 0.4 });
      let t = 0;
      while (!cyl.extended && t < 2) { cyl.step(true, dt); t += dt; }
      // The reed switch responds over the last 2 % of the stroke: 0.98 × 0.4 s = 0.392 s
      expect(t).toBeGreaterThanOrEqual(0.392 - 1e-9);
      expect(t).toBeLessThan(0.392 + dt + 1e-9);
    }
  });

  it('tells how long it still needs', () => {
    const cyl = new Cylinder({ extendS: 0.4, retractS: 0.8, position: 0.25 });
    cyl.command(true);
    expect(cyl.timeToEnd()).toBeCloseTo(0.3, 12);          // 75 % of 0.4 s
    cyl.command(false);
    expect(cyl.timeToEnd()).toBeCloseTo(0.2, 12);          // 25 % of 0.8 s
    cyl.advance(0.2);
    expect(cyl.position).toBe(0);
    expect(cyl.timeToEnd()).toBe(0);
  });

  it('a stuck cylinder never reaches its end switch', () => {
    const cyl = new Cylinder({ extendS: 0.5 });
    for (let k = 0; k < 4; k++) cyl.step(true, DT);
    cyl.stuck = true;
    for (let k = 0; k < 100; k++) cyl.step(true, DT);
    expect(cyl.position).toBeCloseTo(0.4, 9);
    expect(cyl.extended).toBe(false);
    expect(cyl.timeToEnd()).toBe(Infinity);
    cyl.stuck = false;
    for (let k = 0; k < 6; k++) cyl.step(true, DT);
    expect(cyl.extended).toBe(true);
  });

  it('a double-solenoid valve remembers the last pulse', () => {
    const cyl = new Cylinder({ extendS: 0.5, valve: 'double' });
    cyl.step({ extend: true }, DT);                        // one-scan pulse
    for (let k = 0; k < 20; k++) cyl.step({}, DT);         // both coils off: keeps extending
    expect(cyl.extended).toBe(true);
    expect(cyl.extending).toBe(true);
    cyl.step({ extend: true, retract: true }, DT);         // both coils on: the spool stays where it is
    expect(cyl.extending).toBe(true);
    cyl.step({ retract: true }, DT);
    for (let k = 0; k < 20; k++) cyl.step({}, DT);
    expect(cyl.retracted).toBe(true);
  });

  it('a single-solenoid valve returns as soon as the signal drops', () => {
    const cyl = new Cylinder({ extendS: 0.5 });
    cyl.step({ extend: true }, 0.25);
    expect(cyl.position).toBeCloseTo(0.5, 12);
    cyl.step({}, 0.25);
    expect(cyl.position).toBe(0);
    cyl.step({ extend: true, retract: true }, 0.25);       // contradictory command: stays home
    expect(cyl.position).toBe(0);
  });
});
