import { describe, expect, it } from 'vitest';
import { Circuit, ContactSwitch, DiModule, PowerSupply, Sensor2Wire, Sensor3Wire } from '@/sim/electrical';
import { leakageVolts, runLatch, type1Zone } from './logic';

describe('type1Zone', () => {
  it('follows the IEC 61131-2 Type 1 limits', () => {
    expect(type1Zone(24)).toBe('on');
    expect(type1Zone(15)).toBe('on');
    expect(type1Zone(14.9)).toBe('undefined');
    expect(type1Zone(5.1)).toBe('undefined');
    expect(type1Zone(5)).toBe('off');
    expect(type1Zone(0)).toBe('off');
    expect(type1Zone(-24)).toBe('off');
  });
});

describe('runLatch', () => {
  it('starts, holds, and stops; a broken stop circuit wins over start', () => {
    expect(runLatch(false, false, true)).toBe(false);
    expect(runLatch(false, true, true)).toBe(true);   // start pressed
    expect(runLatch(true, false, true)).toBe(true);   // sealed in
    expect(runLatch(true, false, false)).toBe(false); // stop pressed or wire broken
    expect(runLatch(false, true, false)).toBe(false); // cannot start without the stop circuit
  });
});

describe('leakageVolts', () => {
  it('is the divider of the leakage path and the input', () => {
    expect(leakageVolts(24, 40e3, 4700)).toBeCloseTo(2.52, 2);  // well below 5 V: off
    expect(leakageVolts(24, 40e3, 22e3)).toBeCloseTo(8.52, 2);  // undefined region
    expect(leakageVolts(24, 40e3, 100e3)).toBeCloseTo(17.14, 2); // above 15 V: read as on
  });
});

/** The claims of the lesson text, checked against the circuit solver the scenes use. */
describe('circuits of this lesson', () => {
  function sensorCircuit(output: 'PNP' | 'NPN', comTo: 'G1.L+' | 'G1.M') {
    const c = new Circuit();
    c.addDevice(new PowerSupply('G1'));
    const b = c.addDevice(new Sensor3Wire('B', { output }));
    const di = c.addDevice(new DiModule('DI', { channels: 2, type: 'bidirectional' }));
    c.connect('G1.L+', 'B.BN');
    c.connect('G1.M', 'B.BU');
    c.connect('B.BK', 'DI.I0');
    c.connect('DI.COM', comTo);
    return { c, b, di };
  }

  it('PNP needs COM at 0 V, NPN needs COM at +24 V', () => {
    for (const [output, comTo, expected] of [
      ['PNP', 'G1.M', true], ['PNP', 'G1.L+', false], ['NPN', 'G1.L+', true], ['NPN', 'G1.M', false],
    ] as const) {
      const { c, b, di } = sensorCircuit(output, comTo);
      c.solve();
      expect(di.channelOn(0), `${output}, COM at ${comTo}, idle`).toBe(false);
      b.detecting = true;
      c.solve();
      expect(b.outputOn).toBe(true); // the sensor LED is on in every case
      expect(di.channelOn(0), `${output}, COM at ${comTo}, detecting`).toBe(expected);
    }
  });

  it('a mismatched PNP sensor leaves about 0 V between I0 and COM', () => {
    const { c, b } = sensorCircuit('PNP', 'G1.L+');
    b.detecting = true;
    const wrong = c.solve({ meter: { a: 'DI.I0', b: 'DI.COM' } });
    expect(Math.abs(wrong.voltageBetween('DI.I0', 'DI.COM'))).toBeLessThan(0.5);
    const { c: c2, b: b2 } = sensorCircuit('PNP', 'G1.M');
    b2.detecting = true;
    const right = c2.solve({ meter: { a: 'DI.I0', b: 'DI.COM' } });
    expect(right.voltageBetween('DI.I0', 'DI.COM')).toBeGreaterThan(23);
  });

  it('an NC stop button holds its input on until it is pressed or the wire breaks', () => {
    const c = new Circuit();
    c.addDevice(new PowerSupply('G1'));
    const s2 = c.addDevice(new ContactSwitch('S2', { contact: 'NC' }));
    const di = c.addDevice(new DiModule('DI', { channels: 2 }));
    c.connect('G1.L+', 'S2.11');
    const signal = c.connect('S2.12', 'DI.I1');
    c.connect('DI.COM', 'G1.M');
    c.solve();
    expect(di.channelOn(1)).toBe(true);
    s2.actuated = true;
    c.solve();
    expect(di.channelOn(1)).toBe(false);
    s2.actuated = false;
    c.setWireBroken(signal.id, true);
    c.solve();
    expect(di.channelOn(1)).toBe(false); // same as pressing stop
  });

  it('two-wire sensor: fine on a 4.7 kΩ input, a false ON on a 100 kΩ input', () => {
    for (const [inputOhms, offState] of [[4700, false], [100e3, true]] as const) {
      const c = new Circuit();
      c.addDevice(new PowerSupply('G1'));
      const b = c.addDevice(new Sensor2Wire('B5'));
      const di = c.addDevice(new DiModule('DI', { channels: 1, inputOhms }));
      c.connect('G1.L+', 'B5.BN');
      c.connect('B5.BU', 'DI.I0');
      c.connect('DI.COM', 'G1.M');
      c.solve();
      expect(di.channelVolts(0)).toBeCloseTo(leakageVolts(24, 40e3, inputOhms), 1);
      expect(di.channelOn(0), `${inputOhms} Ω, sensor off`).toBe(offState);
      b.detecting = true;
      c.solve();
      expect(di.channelOn(0), `${inputOhms} Ω, sensor on`).toBe(true);
    }
  });
});
