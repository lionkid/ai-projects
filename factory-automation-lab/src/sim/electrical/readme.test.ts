/** The examples of README.md, executed: if one of these fails, fix the README too. */
import { describe, it, expect } from 'vitest';
import {
  Circuit, ContactSwitch, DiModule, DoModule, Lamp, Potentiometer, PowerSupply, Sensor3Wire, describeWarnings, wireOhms,
} from './index';
import { VfdTerminals } from './examples/vfdTerminals';

describe('README examples', () => {
  it('what-if with program logic: states (forced outputs included) are restored by get/setState', () => {
    const c = new Circuit();
    c.addDevice(new PowerSupply('g1'));
    const s1 = c.addDevice(new ContactSwitch('s1'));
    const di = c.addDevice(new DiModule('di'));
    const dq = c.addDevice(new DoModule('dq'));
    const h1 = c.addDevice(new Lamp('h1'));
    for (const [a, b] of [['g1.L+', 's1.13'], ['s1.14', 'di.I0'], ['di.COM', 'g1.M'], ['g1.L+', 'dq.L+'], ['g1.M', 'dq.M'], ['dq.Q0', 'h1.X1'], ['h1.X2', 'g1.M']]) c.connect(a, b);
    c.solve();
    // This is what WiringLab.whatIf() does around `mutate` and `read`.
    const saved = c.devices.map((d) => [d, d.getState()] as const);
    s1.actuated = true;
    c.solve();
    dq.setOutput(0, di.channelOn(0)); // the "PLC program"
    c.solve();
    expect(h1.lit).toBe(true);
    for (const [d, state] of saved) d.setState(state);
    c.solve();
    expect(s1.actuated).toBe(false);
    expect(dq.output(0)).toBe(false);
    expect(h1.lit).toBe(false);
  });

  it('quick start: PNP sensor into a sink input', () => {
    const c = new Circuit();
    c.addDevice(new PowerSupply('g1'));
    const b1 = c.addDevice(new Sensor3Wire('b1', { output: 'PNP' }));
    const di = c.addDevice(new DiModule('di', { type: 'sink' }));
    c.connect('g1.L+', 'b1.BN');
    c.connect('g1.M', 'b1.BU');
    c.connect('b1.BK', 'di.I0');
    c.connect('di.COM', 'g1.M');

    b1.detecting = true;
    const sol = c.solve();
    expect(di.channelOn(0)).toBe(true);
    expect(sol.voltage('di.I0')).toBeCloseTo(23.9, 1);
    expect(sol.wireCurrent(c.wiresAt('b1.BK')[0].id) * 1000).toBeCloseTo(5.1, 1); // mA into the input
    expect(sol.converged).toBe(true);
    expect(describeWarnings(sol.warnings)).toEqual([]);
    expect(c.isWired('di.COM', 'b1.BU')).toBe(true); // same net through g1.M
  });

  it('warnings: a short circuit is data first, zh-TW text second', () => {
    const c = new Circuit();
    c.addDevice(new PowerSupply('g1'));
    c.connect('g1.L+', 'g1.M');
    const sol = c.solve();
    expect(sol.hasWarning('short-circuit', 'g1')).toBe(true);
    expect(describeWarnings(sol.warnings, () => 'G1 電源供應器')[0]).toContain('短路');
    c.disconnectAll();
    c.device<PowerSupply>('g1').reset();
    expect(c.solve().warnings).toEqual([]);
  });

  it('cable resistance: lamp at the end of 100 m of 0.5 mm²', () => {
    const c = new Circuit();
    c.addDevice(new PowerSupply('g1', { internalOhms: 0.001 }));
    const h1 = c.addDevice(new Lamp('h1', { watts: 24 })); // 24 Ω
    c.connect('g1.L+', 'h1.X1', { ohms: wireOhms(100, 0.5) }); // 3.5 Ω
    c.connect('h1.X2', 'g1.M', { ohms: wireOhms(100, 0.5) });
    c.solve();
    expect(h1.volts).toBeCloseTo((24 * 24) / 31, 1); // 18.6 V
    expect(h1.lit).toBe(true); // lit means ≥ 70 % of the rated voltage
  });

  it('custom device: inverter control terminals with a run switch and a speed pot', () => {
    const c = new Circuit();
    const u1 = c.addDevice(new VfdTerminals('u1'));
    const s1 = c.addDevice(new ContactSwitch('s1', { style: 'toggle' }));
    const rp = c.addDevice(new Potentiometer('rp1', { ohms: 10_000, position: 0.5 }));
    c.connect('u1.MI1', 's1.13');
    c.connect('s1.14', 'u1.DCM');
    c.connect('u1.10V', 'rp1.2');
    c.connect('rp1.W', 'u1.AVI');
    c.connect('rp1.1', 'u1.ACM');

    let sol = c.solve();
    expect(sol.converged).toBe(true);
    expect(u1.run).toBe('stop');
    expect(sol.voltageBetween('u1.MI1', 'u1.DCM')).toBeCloseTo(24, 1); // open input: pulled up
    // The 100 kΩ input loads the wiper: 10 V · (5k ∥ 100k) / (5k + 10 Ω + 5k ∥ 100k) = 4.87 V, not 5 V.
    expect(u1.refVolts).toBeCloseTo(4.873, 2);
    expect(u1.refHz).toBeCloseTo(29.24, 1);

    s1.actuated = true;
    sol = c.solve();
    expect(u1.run).toBe('fwd');
    expect(sol.voltageBetween('u1.MI1', 'u1.DCM')).toBeCloseTo(0, 1);

    rp.position = 1;
    c.solve();
    expect(u1.refHz).toBeCloseTo(60, 0);

    u1.powered = false;
    c.solve();
    expect(u1.run).toBe('stop');
    expect(u1.refHz).toBe(0);

    // getState / setState round trip (what scenes and whatIf rely on)
    const saved = u1.getState();
    u1.powered = true;
    u1.setState(saved);
    expect(u1.powered).toBe(false);
  });
});
