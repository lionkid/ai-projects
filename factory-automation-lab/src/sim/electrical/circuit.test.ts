import { describe, it, expect } from 'vitest';
import {
  Circuit, Device, ORDER, hysteresis, solveLinear, wireOhms,
  type Later, type Solution, type Stamper,
  PowerSupply, Resistor, Relay, Sensor3Wire, DiModule, ContactSwitch, Lamp,
} from './index';

/** 24 V supply feeding R1 and R2 in series; returns the pieces. */
function divider(r1 = 1000, r2 = 2000) {
  const c = new Circuit();
  const psu = c.addDevice(new PowerSupply('psu'));
  const a = c.addDevice(new Resistor('r1', r1));
  const b = c.addDevice(new Resistor('r2', r2));
  const w1 = c.connect('psu.L+', 'r1.1');
  const w2 = c.connect('r1.2', 'r2.1');
  const w3 = c.connect('r2.2', 'psu.M');
  return { c, psu, a, b, w1, w2, w3 };
}

describe('helpers', () => {
  it('wireOhms: copper, one conductor, 0.0175 Ω·mm²/m', () => {
    expect(wireOhms(50, 0.5)).toBeCloseTo(1.75, 10);
    expect(wireOhms(100, 1.5)).toBeCloseTo(1.1667, 4);
  });

  it('hysteresis keeps the previous state between the thresholds', () => {
    expect(hysteresis(false, 15, 15, 5)).toBe(true);
    expect(hysteresis(false, 14.9, 15, 5)).toBe(false);
    expect(hysteresis(true, 5.1, 15, 5)).toBe(true);
    expect(hysteresis(true, 5, 15, 5)).toBe(false);
  });

  it('solveLinear uses partial pivoting (zero on the diagonal)', () => {
    // 0x + 2y + 1z = 7;  1x + 1y + 0z = 3;  2x + 0y + 3z = 11  →  x=1, y=2, z=3
    const A = new Float64Array([0, 2, 1, 1, 1, 0, 2, 0, 3]);
    const b = new Float64Array([7, 3, 11]);
    expect(solveLinear(A, b, 3)).toBe(true);
    expect(Array.from(b).map((x) => +x.toFixed(9))).toEqual([1, 2, 3]);
  });
});

describe('Circuit: linear solve', () => {
  it('voltage divider: 24 V over 1 kΩ + 2 kΩ gives 16 V and 8 mA', () => {
    const { c } = divider();
    const sol = c.solve();
    expect(sol.converged).toBe(true);
    expect(sol.iterations).toBe(1);
    expect(sol.warnings).toEqual([]);
    // 24 · 2000 / (3000 + 0.05 internal + 0.03 wires) = 15.9996
    expect(sol.voltage('r1.2')).toBeCloseTo(16, 2);
    expect(sol.voltage('psu.M')).toBe(0);
    expect(sol.voltage('psu.L+')).toBeCloseTo(24, 2);
    expect(sol.voltageBetween('r1.1', 'r1.2')).toBeCloseTo(8, 2);
    expect(sol.voltageBetween('r1.2', 'r1.1')).toBeCloseTo(-8, 2);
  });

  it('wire and terminal currents are signed', () => {
    const { c, psu, a, w1, w3 } = divider();
    const sol = c.solve();
    const i = 24 / 3000.08;
    expect(sol.wireCurrent(w1.id)).toBeCloseTo(i, 7);          // a → b = L+ → r1.1
    expect(sol.wireCurrent(w3.id)).toBeCloseTo(i, 7);          // r2.2 → M
    const back = c.connect('psu.M', 'r2.2');                   // a second return wire, drawn the other way
    const sol2 = c.solve();
    expect(sol2.wireCurrent(back.id)).toBeCloseTo(-i / 2, 6);  // half the current, against a → b
    expect(sol2.wireCurrent(w3.id)).toBeCloseTo(i / 2, 6);
    expect(sol.terminalCurrent('r1.1')).toBeCloseTo(i, 7);     // into the resistor
    expect(sol.terminalCurrent('r1.2')).toBeCloseTo(-i, 7);    // out of the resistor
    expect(sol.terminalCurrent('psu.L+')).toBeCloseTo(-i, 7);  // out of the supply
    expect(sol.terminalCurrent('psu.M')).toBeCloseTo(i, 7);
    expect(psu.amps).toBeCloseTo(i, 6);
    expect(psu.outputVolts).toBeCloseTo(24, 2);
    expect(a.amps).toBeCloseTo(i, 7);
    expect(a.volts).toBeCloseTo(8, 2);
  });

  it('models cable resistance: 2 × 50 m of 0.5 mm² to a 48 Ω load', () => {
    const c = new Circuit();
    c.addDevice(new PowerSupply('psu'));
    c.addDevice(new Resistor('load', 48));
    c.connect('psu.L+', 'load.1', { ohms: wireOhms(50, 0.5) });
    const ret = c.connect('load.2', 'psu.M', { ohms: wireOhms(50, 0.5) });
    let sol = c.solve();
    const i = 24 / (48 + 3.5 + 0.05);                          // 0.4656 A
    expect(sol.voltageBetween('load.1', 'load.2')).toBeCloseTo(i * 48, 4);   // 22.35 V at the load
    expect(sol.voltage('load.2')).toBeCloseTo(i * 1.75, 4);    // the far end of the 0 V wire sits at 0.81 V
    // A thicker cable: 2.5 mm² → 0.35 Ω per conductor.
    expect(c.setWireOhms(ret.id, wireOhms(50, 2.5))).toBe(true);
    sol = c.solve();
    expect(sol.voltage('load.2')).toBeCloseTo((24 / (48 + 1.75 + 0.35 + 0.05)) * 0.35, 4);
    expect(c.setWireOhms('nope', 1)).toBe(false);
    expect(() => c.setWireOhms(ret.id, 0)).toThrow(/positive/);
  });

  it('uses the M terminal of the first supply as reference and lets you override it', () => {
    const { c } = divider();
    expect(c.reference).toBe('psu.M');
    c.reference = 'psu.L+';
    const sol = c.solve();
    expect(sol.voltage('psu.L+')).toBe(0);
    expect(sol.voltage('psu.M')).toBeCloseTo(-24, 2);
    c.reference = null;
    expect(c.reference).toBe('psu.M');
    expect(() => { c.reference = 'psu.X'; }).toThrow(/no terminal "X"/);
  });

  it('two supplies in series add up; in parallel the lower one blocks instead of sinking current', () => {
    const c = new Circuit();
    const g1 = c.addDevice(new PowerSupply('g1'));
    const g2 = c.addDevice(new PowerSupply('g2'));
    c.addDevice(new Resistor('r', 480));
    c.connect('g1.L+', 'g2.M');
    c.connect('g2.L+', 'r.1');
    c.connect('r.2', 'g1.M');
    let sol = c.solve();
    expect(sol.voltage('r.1')).toBeCloseTo(48, 1);
    expect(g1.amps).toBeCloseTo(0.1, 3);

    c.disconnectAll();
    g2.volts = 24.5;
    c.connect('g1.L+', 'g2.L+');
    c.connect('g1.M', 'g2.M');
    c.connect('g2.L+', 'r.1');
    c.connect('r.2', 'g2.M');
    sol = c.solve();
    expect(sol.converged).toBe(true);
    expect(g1.amps).toBe(0);                                   // would be several amps of circulating current otherwise
    expect(g2.amps).toBeCloseTo(24.5 / 480, 3);
    expect(sol.voltage('g1.L+')).toBeCloseTo(24.5, 1);
  });
});

describe('Circuit: wiring bookkeeping', () => {
  it('validates devices, terminals and wires', () => {
    const c = new Circuit();
    c.addDevice(new PowerSupply('psu'));
    expect(() => c.addDevice(new PowerSupply('psu'))).toThrow(/Duplicate device id/);
    expect(() => new Resistor('bad id', 1)).toThrow(/Invalid device id/);
    expect(() => c.connect('psu.L+', 'psu.L+')).toThrow(/to itself/);
    expect(() => c.connect('psu.L+', 'psu.N')).toThrow(/no terminal "N" \(it has L\+, M\)/);
    expect(() => c.connect('nope.1', 'psu.M')).toThrow(/Unknown terminal "nope.1"/);
    c.connect('psu.L+', 'psu.M', { id: 'x', ohms: 1000 });
    expect(() => c.connect('psu.L+', 'psu.M', { id: 'x' })).toThrow(/Duplicate wire id/);
    expect(c.wires.map((w) => w.id)).toEqual(['x']);
    expect(c.wire('x')).toMatchObject({ a: 'psu.L+', b: 'psu.M', ohms: 1000, broken: false });
    expect(c.hasTerminal('psu.L+')).toBe(true);
    expect(c.hasTerminal('psu.Q')).toBe(false);
    expect(c.terminals).toEqual(['psu.L+', 'psu.M']);
    expect(() => c.device('nope')).toThrow(/Unknown device/);
    expect(c.device<PowerSupply>('psu').volts).toBe(24);
  });

  it('isWired follows wires (daisy chains) but not devices', () => {
    const c = new Circuit();
    c.addDevice(new PowerSupply('psu'));
    c.addDevice(new ContactSwitch('s1'));
    c.addDevice(new Lamp('h1'));
    c.addDevice(new Lamp('h2'));
    c.connect('psu.L+', 's1.13');
    c.connect('s1.14', 'h1.X1');
    c.connect('h1.X1', 'h2.X1');            // daisy chain: h2 is fed from h1's terminal
    expect(c.isWired('s1.14', 'h2.X1')).toBe(true);
    expect(c.isWired('h2.X1', 's1.14')).toBe(true);
    expect(c.isWired('h1.X1', 'h1.X1')).toBe(true);
    expect(c.isWired('psu.L+', 'h1.X1')).toBe(false);   // the switch is in between, closed or not
    expect(c.wiredTo('h1.X1').sort()).toEqual(['h1.X1', 'h2.X1', 's1.14']);
    expect(c.wiresAt('h1.X1')).toHaveLength(2);
    expect(() => c.isWired('psu.L+', 'nope.1')).toThrow(/Unknown terminal/);
  });

  it('disconnect, disconnectAll and removeDevice', () => {
    const { c, w1, w2 } = divider();
    expect(c.disconnect(w1.id)).toBe(true);
    expect(c.disconnect(w1.id)).toBe(false);
    expect(c.solve().voltage('r1.2')).toBeCloseTo(0, 6);
    expect(c.removeDevice('r2')).toBe(true);           // also drops its two wires
    expect(c.wires).toEqual([]);
    expect(c.removeDevice('r2')).toBe(false);
    c.connect('psu.L+', 'r1.1', { tag: 'fixed' });
    c.connect('r1.2', 'psu.M', { tag: 'user' });
    c.disconnectAll((w) => w.tag === 'user');
    expect(c.wires.map((w) => w.tag)).toEqual(['fixed']);
    expect(w2.id).toBe('w2');
  });

  it('a broken wire stays in the wiring but carries no current', () => {
    const { c, w2 } = divider();
    expect(c.setWireBroken(w2.id, true)).toBe(true);
    const sol = c.solve();
    expect(c.isWired('r1.2', 'r2.1')).toBe(true);
    expect(sol.wireCurrent(w2.id)).toBe(0);
    expect(sol.voltage('r1.2')).toBeCloseTo(24, 2);    // no current, no drop over r1
    expect(sol.voltage('r2.1')).toBeCloseTo(0, 6);
    expect(sol.netOf('r1.2').terminals).toEqual(['r1.2', 'r2.1']);
    c.setWireBroken(w2.id, false);
    expect(c.solve().voltage('r1.2')).toBeCloseTo(16, 2);
    const w = c.connect('psu.L+', 'psu.M', { broken: true });   // would be a dead short if intact
    expect(c.solve().warnings).toEqual([]);
    expect(w.broken).toBe(true);
  });
});

describe('Circuit: nets and floating detection', () => {
  it('groups terminals into nets and reports their voltage', () => {
    const { c } = divider();
    const sol = c.solve();
    expect(sol.nets.map((n) => n.terminals)).toEqual([['psu.L+', 'r1.1'], ['psu.M', 'r2.2'], ['r1.2', 'r2.1']]);
    const mid = sol.netOf('r2.1');
    expect(mid.id).toBe('net:r1.2');
    expect(mid.volts).toBeCloseTo(16, 2);
    expect(mid.floating).toBe(false);
    expect(sol.netOf('psu.M').volts).toBeCloseTo(0, 3);
    expect(() => sol.netOf('psu.X')).toThrow(/Unknown terminal/);
  });

  it('a net is floating when nothing conductive ties it to the reference or a live source', () => {
    const c = new Circuit();
    c.addDevice(new PowerSupply('psu'));
    c.addDevice(new Resistor('r1', 1000));
    c.addDevice(new Resistor('r2', 1000));
    c.addDevice(new Resistor('big', 1e6));
    c.connect('psu.L+', 'r1.1');
    c.connect('psu.L+', 'big.1');
    let sol = c.solve();
    expect(sol.isFloating('psu.L+')).toBe(false);
    expect(sol.isFloating('r1.2')).toBe(false);        // dangling, but tied to L+ through 1 kΩ: it sits at 24 V
    expect(sol.voltage('r1.2')).toBeCloseTo(24, 2);
    expect(sol.isFloating('big.2')).toBe(true);        // 1 MΩ is leakage, not a connection
    expect(sol.isFloating('r2.1')).toBe(true);         // not connected to anything
    expect(sol.netOf('r2.1')).toMatchObject({ terminals: ['r2.1'], floating: true });
    expect(sol.voltage('r2.1')).toBeCloseTo(0, 6);

    // With the supply switched off only the 0 V side keeps a defined potential.
    c.device<PowerSupply>('psu').on = false;
    sol = c.solve();
    expect(sol.isFloating('psu.M')).toBe(false);
    expect(sol.isFloating('psu.L+')).toBe(true);
    c.connect('r1.2', 'psu.M');                        // now the L+ net is tied to M through r1
    expect(c.solve().isFloating('psu.L+')).toBe(false);
  });

  it('a voltmeter reads a ghost voltage on a floating sensor output and does not un-float it', () => {
    const c = new Circuit();
    c.addDevice(new PowerSupply('psu'));
    c.addDevice(new Sensor3Wire('b1', { output: 'PNP' }));
    c.connect('psu.L+', 'b1.BN');
    c.connect('psu.M', 'b1.BU');
    const sol = c.solve({ meter: { a: 'b1.BK', b: 'psu.M' } });
    // Output off: 1 MΩ leakage to +24 V against the meter's 10 MΩ → 24 · 10/11 = 21.8 V.
    expect(sol.voltageBetween('b1.BK', 'psu.M')).toBeCloseTo(21.82, 1);
    expect(sol.isFloating('b1.BK')).toBe(true);
    // Loaded by a real input the same output reads ≈ 0.1 V.
    c.addDevice(new DiModule('di'));
    c.connect('b1.BK', 'di.I0');
    c.connect('di.COM', 'psu.M');
    const loaded = c.solve({ meter: { a: 'b1.BK', b: 'psu.M' } });
    expect(loaded.voltage('b1.BK')).toBeCloseTo(0.11, 2);
    expect(loaded.isFloating('b1.BK')).toBe(false);
  });
});

describe('Circuit: state iteration', () => {
  it('reports non-convergence instead of looping (relay that interrupts its own coil)', () => {
    const c = new Circuit();
    c.addDevice(new PowerSupply('psu'));
    c.addDevice(new Relay('k1'));
    c.connect('psu.L+', 'k1.11');
    c.connect('k1.12', 'k1.A1');           // coil fed through its own normally-closed contact: a buzzer
    c.connect('k1.A2', 'psu.M');
    const sol = c.solve();
    expect(sol.converged).toBe(false);
    expect(sol.iterations).toBe(c.maxIterations);
    expect(sol.warnings).toHaveLength(1);
    expect(sol.warnings[0]).toMatchObject({ code: 'not-converged', deviceId: 'k1' });
    expect(sol.hasWarning('not-converged')).toBe(true);
    expect(sol.hasWarning('not-converged', 'psu')).toBe(false);
    // The voltages that are returned belong to the state the relay was left in.
    const coil = sol.voltageBetween('k1.A1', 'k1.A2');
    expect(c.device<Relay>('k1').energized ? coil < 1 : coil > 23).toBe(true);
    expect(new Circuit({ maxIterations: 7 }).maxIterations).toBe(7);
  });

  it('keeps device state between solves, so a seal-in circuit latches', () => {
    const c = new Circuit();
    c.addDevice(new PowerSupply('psu'));
    const stop = c.addDevice(new ContactSwitch('stop', { contact: 'NC' }));
    const start = c.addDevice(new ContactSwitch('start', { contact: 'NO' }));
    const k1 = c.addDevice(new Relay('k1'));
    c.connect('psu.L+', 'stop.11');
    c.connect('stop.12', 'start.13');
    c.connect('start.14', 'k1.A1');
    c.connect('k1.A2', 'psu.M');
    c.connect('stop.12', 'k1.11');         // holding contact in parallel with the start button
    c.connect('k1.14', 'k1.A1');
    c.solve();
    expect(k1.energized).toBe(false);
    start.actuated = true;
    expect(c.solve().iterations).toBe(2);  // one pass to see 24 V on the coil, one with the relay picked up
    expect(k1.energized).toBe(true);
    start.actuated = false;
    c.solve();
    expect(k1.energized).toBe(true);       // held by its own contact
    stop.actuated = true;
    c.solve();
    expect(k1.energized).toBe(false);
    stop.actuated = false;
    c.solve();
    expect(k1.energized).toBe(false);      // stays off until start is pressed again
  });

  it('custom devices: internal nodes, immediate and delayed state changes', () => {
    /** A lamp with a series thermal cut-out: opens (delayed) above 0.5 A, and has an internal node. */
    class ProtectedLamp extends Device {
      readonly kind = 'protected-lamp';
      readonly terminals = ['1', '2'];
      open = false;
      lit = false;
      stamp(s: Stamper): void {
        if (!this.open) s.resistor('1', '_mid', 0.1);
        s.resistor('_mid', '2', 24);
      }
      update(sol: Solution, later: Later): boolean {
        const amps = this.v(sol, '_mid', '2') / 24;
        if (!this.open && amps > 0.5) later(ORDER.fuse, () => { this.open = true; });
        return false;
      }
      settle(sol: Solution): void { this.lit = this.v(sol, '_mid', '2') > 17; }
      protected stateKeys(): readonly string[] { return ['open']; }
    }
    const c = new Circuit();
    const psu = c.addDevice(new PowerSupply('psu', { volts: 10 }));
    const lamp = c.addDevice(new ProtectedLamp('h'));
    c.connect('psu.L+', 'h.1');
    c.connect('h.2', 'psu.M');
    let sol = c.solve();
    // loop: 0.05 internal + 0.01 wire + 0.1 cut-out + 24 lamp + 0.01 wire; _mid sits above the lamp and the return wire
    expect(sol.voltage('h._mid')).toBeCloseTo((10 * 24.01) / 24.17, 4);
    expect(sol.has('h._mid')).toBe(true);
    expect(sol.has('h._nope')).toBe(false);
    expect(lamp.lit).toBe(false);
    psu.volts = 24;                        // 1 A: the cut-out opens on the second pass
    sol = c.solve();
    expect(sol.iterations).toBe(2);
    expect(lamp.open).toBe(true);
    expect(lamp.lit).toBe(false);
    expect(lamp.getState()).toEqual({ open: true });
    lamp.setState({ open: false, ignored: 1 });
    expect(lamp.open).toBe(false);
  });

  it('runs the pending action with the lowest order first, one per pass', () => {
    const log: string[] = [];
    class Slow extends Device {
      readonly kind = 'slow';
      readonly terminals = ['1'];
      done = false;
      constructor(id: string, private order: number) { super(id); }
      stamp(): void { /* no electrical behaviour */ }
      update(_sol: Solution, later: Later): boolean {
        if (!this.done) later(this.order, () => { this.done = true; log.push(this.id); });
        return false;
      }
    }
    const c = new Circuit();
    c.addDevice(new Slow('relay', ORDER.mechanical));
    c.addDevice(new Slow('supply', ORDER.supply));
    c.addDevice(new Slow('fuse', ORDER.fuse));
    c.addDevice(new Slow('fuse2', ORDER.fuse));
    const sol = c.solve();
    expect(log).toEqual(['fuse', 'fuse2', 'supply', 'relay']);   // ties keep circuit order
    expect(sol.iterations).toBe(5);
    expect(sol.converged).toBe(true);
  });
  it('localVoltage: an unbonded second supply is measured from its own 0 V', () => {
    const c = new Circuit();
    c.addDevice(new PowerSupply('g1'));
    c.addDevice(new PowerSupply('g2'));
    const h = c.addDevice(new Lamp('h1'));
    c.connect('g2.L+', 'h1.X1');
    c.connect('h1.X2', 'g2.M');
    let sol = c.solve();
    // Electrically complete: the lamp is on its own supply…
    expect(h.lit).toBe(true);
    expect(sol.voltageBetween('g2.L+', 'g2.M')).toBeCloseTo(24, 1);
    expect(sol.isFloating('g2.L+')).toBe(false);
    // …but against g1.M the island has no defined potential (only GMIN holds it somewhere).
    expect(Math.abs(sol.voltage('g2.M'))).toBeGreaterThan(1);
    expect(sol.localVoltage('g2.M')).toBe(0);
    expect(sol.localVoltage('g2.L+')).toBeCloseTo(24, 1);
    expect(sol.localVoltage('h1.X1')).toBeCloseTo(24, 1);
    expect(sol.localVoltage('g1.L+')).toBeCloseTo(24, 6);
    // Bond the two 0 V rails: one island, local and absolute voltages agree.
    c.connect('g1.M', 'g2.M');
    sol = c.solve();
    expect(sol.voltage('g2.L+')).toBeCloseTo(24, 1);
    expect(sol.localVoltage('g2.L+')).toBe(sol.voltage('g2.L+'));
  });
});
