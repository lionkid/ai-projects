import { describe, expect, it } from 'vitest';
import { Circuit, DiModule, Diode, DoModule, Load, PowerSupply, Relay } from '@/sim/electrical';
import { coilTurnOff, decayTime, feedbackState, JammableContactor, K1_COIL, loadAmps } from './logic';

const I0 = 24 / K1_COIL.ohms;

function bench() {
  const c = new Circuit();
  const g1 = c.addDevice(new PowerSupply('G1'));
  const dq = c.addDevice(new DoModule('DQ', { channels: 2 }));
  c.connect('G1.L+', 'DQ.L+');
  c.connect('G1.M', 'DQ.M');
  return { c, g1, dq };
}

describe('coil turn-off', () => {
  it('without a diode the spike is i0 · offOhms, opposite to the supply', () => {
    const s = coilTurnOff(K1_COIL, I0, 0, false);
    expect(s.amps).toBeCloseTo(I0, 9);
    expect(s.volts).toBeCloseTo(-369.2, 1);
  });

  it('with a diode the voltage is clamped and the current reaches zero', () => {
    expect(coilTurnOff(K1_COIL, I0, 0, true)).toEqual({ amps: expect.closeTo(I0, 9), volts: -0.7 });
    expect(coilTurnOff(K1_COIL, I0, 5e-3, true)).toEqual({ amps: 0, volts: 0 });
  });

  it('both solutions satisfy v = R·i + L·di/dt', () => {
    const h = 1e-8;
    for (const withDiode of [false, true]) {
      for (const t of [2e-5, 1e-4, 1e-3]) {
        const a = coilTurnOff(K1_COIL, I0, t - h, withDiode).amps;
        const b = coilTurnOff(K1_COIL, I0, t + h, withDiode).amps;
        const s = coilTurnOff(K1_COIL, I0, t, withDiode);
        expect(K1_COIL.ohms * s.amps + (K1_COIL.henry * (b - a)) / (2 * h)).toBeCloseTo(s.volts, 2);
      }
    }
  });

  it('the diode delays the decay of the current', () => {
    const off = decayTime(K1_COIL, I0, 0.25, false);
    const on = decayTime(K1_COIL, I0, 0.25, true);
    expect(coilTurnOff(K1_COIL, I0, off, false).amps).toBeCloseTo(I0 / 4, 9);
    expect(coilTurnOff(K1_COIL, I0, on, true).amps).toBeCloseTo(I0 / 4, 9);
    expect(on / off).toBeGreaterThan(10);
  });
});

describe('circuits used in the lesson', () => {
  it('a 24 W load overloads an output, a relay carries it', () => {
    expect(loadAmps(24, 24)).toBe(1);
    const { c, dq } = bench();
    const e1 = c.addDevice(new Load('E1', { ohms: 24 }));
    const k1 = c.addDevice(new Relay('K1'));
    const w = c.connect('DQ.Q0', 'E1.+');
    c.connect('E1.-', 'G1.M');
    dq.setOutput(0, true);
    c.solve();
    expect(dq.fault(0)).toBe(true);
    c.disconnect(w.id);
    dq.resetFaults();
    c.connect('DQ.Q0', 'K1.A1');
    c.connect('K1.A2', 'G1.M');
    c.connect('G1.L+', 'K1.11');
    c.connect('K1.14', 'E1.+');
    c.solve();
    expect(k1.energized && e1.active && !dq.anyFault).toBe(true);
    expect(dq.channelAmps(0) * 1000).toBeCloseTo(36.7, 0);
  });

  it('a reversed diode trips the output, the supply stays up', () => {
    for (const reversed of [false, true]) {
      const { c, g1, dq } = bench();
      const k1 = c.addDevice(new Relay('K1'));
      c.addDevice(new Diode('V1'));
      c.connect('DQ.Q0', 'K1.A1');
      c.connect('K1.A2', 'G1.M');
      c.connect(reversed ? 'V1.A' : 'V1.K', 'K1.A1');
      c.connect(reversed ? 'V1.K' : 'V1.A', 'K1.A2');
      dq.setOutput(0, true);
      c.solve();
      expect(dq.fault(0)).toBe(reversed);
      expect(k1.energized).toBe(!reversed);
      expect(g1.tripped).toBe(false);
    }
  });

  it('a jammed contactor gives a command without feedback, a welded one the opposite', () => {
    const { c, dq } = bench();
    const q1 = c.addDevice(new JammableContactor('Q1'));
    const di = c.addDevice(new DiModule('DI', { channels: 1 }));
    for (const [a, b] of [['DQ.Q0', 'Q1.A1'], ['Q1.A2', 'G1.M'], ['G1.L+', 'Q1.13'], ['Q1.14', 'DI.I0'], ['DI.COM', 'G1.M']]) c.connect(a, b);
    const state = (on: boolean) => { dq.setOutput(0, on); c.solve(); return feedbackState(on, di.channelOn(0)); };
    expect(state(false)).toBe('stopped');
    expect(state(true)).toBe('running');
    q1.jammed = true;
    expect(state(true)).toBe('no-feedback');
    expect(q1.energized).toBe(true);
    q1.jammed = false;
    q1.welded = true;
    expect(state(false)).toBe('still-closed');
  });
});
