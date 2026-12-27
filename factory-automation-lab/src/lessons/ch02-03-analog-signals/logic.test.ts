import { describe, expect, it } from 'vitest';
import { AiModule, Circuit, PowerSupply, Resistor, Transmitter2Wire, wireOhms } from '@/sim/electrical';
import {
  cableLoopOhms, currentForPv, loopCurrent, maxLoopOhms, ne43State, pvForCurrent, rawForCurrent, scaleRaw, transmitterVolts,
} from './logic';

describe('4–20 mA scaling', () => {
  it('maps the range of LT1 (0–2.0 m) to 4–20 mA', () => {
    expect(currentForPv(0, 0, 2)).toBe(4);
    expect(currentForPv(1, 0, 2)).toBe(12);       // 50 % ↔ 12 mA
    expect(currentForPv(0.5, 0, 2)).toBe(8);
    expect(currentForPv(2, 0, 2)).toBe(20);
    expect(pvForCurrent(12, 0, 2)).toBe(1);
    expect(pvForCurrent(16, 0, 50)).toBe(37.5);
  });

  it('converts current to the raw value and back to engineering units', () => {
    expect(rawForCurrent(4)).toBe(0);
    expect(rawForCurrent(12)).toBe(13824);
    expect(rawForCurrent(20)).toBe(27648);
    expect(rawForCurrent(0)).toBe(-6912);          // broken wire: negative raw value
    expect(scaleRaw(13824, 0, 2)).toBe(1);
    expect(scaleRaw(13824, 0, 100)).toBe(50);      // unscaled default shows per cent
    expect(scaleRaw(-6912, 0, 2)).toBe(-0.5);      // broken wire shows a negative level
  });

  it('classifies currents by NAMUR NE 43', () => {
    expect(ne43State(0)).toBe('fault-low');
    expect(ne43State(3.6)).toBe('fault-low');
    expect(ne43State(3.7)).toBe('undefined-low');
    expect(ne43State(3.8)).toBe('under-range');
    expect(ne43State(4)).toBe('normal');
    expect(ne43State(20)).toBe('normal');
    expect(ne43State(20.5)).toBe('over-range');
    expect(ne43State(20.8)).toBe('undefined-high');
    expect(ne43State(21)).toBe('fault-high');
  });
});

describe('loop voltage budget', () => {
  it('reproduces the worked example: 24 V, 12 V lift-off, 22 mA → about 545 Ω', () => {
    expect(maxLoopOhms(24, 12, 22)).toBeCloseTo(545.45, 2);
    expect(maxLoopOhms(24, 12, 20)).toBeCloseTo(600, 6);
  });

  it('counts the cable twice (out and back)', () => {
    expect(cableLoopOhms(1000, 0.25)).toBeCloseTo(140, 6);
    expect(cableLoopOhms(300, 0.5)).toBeCloseTo(21, 6);
    expect(cableLoopOhms(100, 1)).toBeCloseTo(2 * wireOhms(100, 1), 9);
  });

  it('tells how much voltage is left for the transmitter', () => {
    expect(transmitterVolts(24, 640, 20)).toBeCloseTo(11.2, 6);   // below 12 V: starved
    expect(transmitterVolts(24, 535, 20)).toBeCloseTo(13.3, 6);
    expect(loopCurrent(20, 24, 12, 640)).toBeCloseTo(18.75, 6);
    expect(loopCurrent(20, 24, 12, 535)).toBe(20);
    expect(loopCurrent(12, 24, 12, 640)).toBe(12);                // mid-range still fine
  });

  it('agrees with the circuit solver used on the bench', () => {
    const run = (areaMm2: number): number => {
      const c = new Circuit();
      c.addDevice(new PowerSupply('G1'));
      c.addDevice(new Transmitter2Wire('LT1', { lo: 0, hi: 2, pv: 2, minVolts: 12 }));
      c.addDevice(new Resistor('LI1', 250));
      const ai = c.addDevice(new AiModule('AI', { channels: 1 }));
      const r = wireOhms(1000, areaMm2);
      c.connect('G1.L+', 'LT1.+', { ohms: r });
      c.connect('LT1.-', 'LI1.1', { ohms: r });
      c.connect('LI1.2', 'AI.AI0+');
      c.connect('AI.AI0-', 'G1.M');
      c.solve();
      return ai.milliamps(0);
    };
    // 250 + 250 + 140 Ω: the loop stalls below 20 mA; with 1.0 mm² (35 Ω) it reaches 20 mA.
    expect(run(0.25)).toBeCloseTo(loopCurrent(20, 24, 12, 500 + cableLoopOhms(1000, 0.25)), 1);
    expect(run(0.25)).toBeLessThan(19);
    expect(run(1)).toBeCloseTo(20, 3);
  });
});
