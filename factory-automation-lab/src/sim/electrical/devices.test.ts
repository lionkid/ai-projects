import { describe, it, expect } from 'vitest';
import {
  Circuit, wireOhms,
  PowerSupply, Fuse, CircuitBreaker, ContactSwitch, EStop, Sensor3Wire, Sensor2Wire, Lamp, Relay, Contactor,
  SolenoidValve, Load, DiModule, DoModule, AiModule, AoModule, Transmitter2Wire, Transmitter4Wire,
  Resistor, Diode, Potentiometer, TerminalBlock, describeWarning, describeWarnings, isFaultWarning,
} from './index';

/** A circuit with one 24 V / 5 A supply `psu`. */
function rig(opts?: ConstructorParameters<typeof PowerSupply>[1]) {
  const c = new Circuit();
  const psu = c.addDevice(new PowerSupply('psu', opts));
  return { c, psu };
}
const codes = (c: Circuit) => c.solve().warnings.map((w) => w.code);

describe('3-wire sensor into a digital input', () => {
  /** PNP sensor b1 on I0 of a sink-type module, fully wired; returns the wire ids by name. */
  function pnpSink() {
    const { c, psu } = rig();
    const b1 = c.addDevice(new Sensor3Wire('b1', { output: 'PNP', logic: 'NO' }));
    const di = c.addDevice(new DiModule('di', { channels: 4, type: 'sink' }));
    const w = {
      bn: c.connect('psu.L+', 'b1.BN').id,
      bu: c.connect('psu.M', 'b1.BU').id,
      bk: c.connect('b1.BK', 'di.I0').id,
      com: c.connect('di.COM', 'psu.M').id,
    };
    return { c, psu, b1, di, w };
  }

  it('PNP + sink input: on only while detecting', () => {
    const { c, b1, di } = pnpSink();
    let sol = c.solve();
    expect(b1.powered).toBe(true);
    expect(b1.outputOn).toBe(false);
    expect(di.channelOn(0)).toBe(false);
    // Off: 1 MΩ leakage into 4.7 kΩ → 24 · 4.7k / 1004.7k = 0.11 V
    expect(di.channelVolts(0)).toBeCloseTo(0.112, 3);

    b1.detecting = true;
    sol = c.solve();
    expect(b1.outputOn).toBe(true);
    expect(di.channelOn(0)).toBe(true);
    // On: 10 Ω output resistance in series with 4.7 kΩ → 24 · 4700 / 4710 = 23.95 V, 5.1 mA
    expect(di.channelVolts(0)).toBeCloseTo(23.95, 2);
    expect(di.channelMilliamps(0)).toBeCloseTo(5.096, 2);
    expect(b1.outputAmps * 1000).toBeCloseTo(5.096, 2);
    expect(sol.voltage('b1.BK')).toBeCloseTo(23.95, 2);
    expect(di.image).toEqual([true, false, false, false]);
    expect(sol.warnings).toEqual([]);
  });

  it('every one of the four wires is needed', () => {
    for (const missing of ['bn', 'bu', 'bk', 'com'] as const) {
      const { c, b1, di, w } = pnpSink();
      b1.detecting = true;
      c.disconnect(w[missing]);
      const sol = c.solve();
      expect(di.channelOn(0), `without the ${missing} wire`).toBe(false);
      if (missing === 'bn' || missing === 'bu') expect(b1.powered).toBe(false);
      if (missing === 'bu') {
        // The classic symptom: with 0 V missing, the blue wire floats up to +24 V through the sensor.
        expect(sol.voltage('b1.BU')).toBeCloseTo(24, 1);
      }
      if (missing === 'com') {
        // No return path: the input and the whole COM terminal sit at +24 V and no current flows.
        expect(sol.voltage('di.COM')).toBeCloseTo(24, 1);
        expect(di.channelMilliamps(0)).toBeCloseTo(0, 3);
      }
      if (missing === 'bk') expect(sol.isFloating('di.I0')).toBe(false); // pulled to 0 V by the input itself
    }
  });

  it('PNP into an input whose common is wired to +24 V stays off', () => {
    for (const type of ['source', 'sink'] as const) {
      const { c } = rig();
      const b1 = c.addDevice(new Sensor3Wire('b1', { output: 'PNP' }));
      const di = c.addDevice(new DiModule('di', { type }));
      c.connect('psu.L+', 'b1.BN');
      c.connect('psu.M', 'b1.BU');
      c.connect('b1.BK', 'di.I0');
      c.connect('di.COM', 'psu.L+');
      for (const detecting of [false, true]) {
        b1.detecting = detecting;
        c.solve();
        expect(di.channelOn(0), `${type}, detecting=${detecting}`).toBe(false);
        expect(Math.abs(di.channelVolts(0))).toBeLessThan(0.2);
      }
    }
  });

  it('NPN + source input (common to +24 V): on while detecting, current flows OUT of the input', () => {
    const { c } = rig();
    const b1 = c.addDevice(new Sensor3Wire('b1', { output: 'NPN' }));
    const di = c.addDevice(new DiModule('di', { type: 'source' }));
    c.connect('psu.L+', 'b1.BN');
    c.connect('psu.M', 'b1.BU');
    c.connect('b1.BK', 'di.I0');
    c.connect('di.COM', 'psu.L+');
    c.solve();
    expect(di.channelOn(0)).toBe(false);
    b1.detecting = true;
    const sol = c.solve();
    expect(di.channelOn(0)).toBe(true);
    expect(sol.voltage('di.I0')).toBeCloseTo(0.051, 2);      // pulled down to 0 V through the sensor
    expect(di.channelVolts(0)).toBeCloseTo(-23.95, 2);
    expect(di.channelMilliamps(0)).toBeCloseTo(-5.096, 2);
  });

  it('NPN into a sink input (common to 0 V) never turns on', () => {
    const { c } = rig();
    const b1 = c.addDevice(new Sensor3Wire('b1', { output: 'NPN' }));
    const di = c.addDevice(new DiModule('di', { type: 'sink' }));
    c.connect('psu.L+', 'b1.BN');
    c.connect('psu.M', 'b1.BU');
    c.connect('b1.BK', 'di.I0');
    c.connect('di.COM', 'psu.M');
    for (const detecting of [false, true]) {
      b1.detecting = detecting;
      c.solve();
      expect(di.channelOn(0)).toBe(false);
    }
  });

  it('NC logic, stuck faults and reverse polarity', () => {
    const { c } = rig();
    const b1 = c.addDevice(new Sensor3Wire('b1', { output: 'PNP', logic: 'NC' }));
    const bn = c.connect('psu.L+', 'b1.BN');
    const bu = c.connect('psu.M', 'b1.BU');
    c.solve();
    expect(b1.outputOn).toBe(true);            // NC: on while nothing is detected
    b1.detecting = true;
    c.solve();
    expect(b1.outputOn).toBe(false);
    b1.fault = 'stuck-on';
    c.solve();
    expect(b1.outputOn).toBe(true);
    b1.fault = null;

    c.disconnect(bn.id);
    c.disconnect(bu.id);
    c.connect('psu.M', 'b1.BN');
    c.connect('psu.L+', 'b1.BU');
    b1.detecting = false;
    const sol = c.solve();
    expect(b1.reversed).toBe(true);
    expect(b1.powered).toBe(false);
    expect(b1.outputOn).toBe(false);
    expect(Math.abs(sol.terminalCurrent('b1.BN'))).toBeLessThan(1e-4);   // protected: only leakage flows
    expect(sol.warnings).toEqual([]);
  });

  it('a shorted sensor output on a small supply: the sensor protects itself before the supply gives up', () => {
    const { c, psu } = rig({ maxAmps: 2 });         // 24 V / 10 Ω = 2.4 A would overload the supply too
    const b1 = c.addDevice(new Sensor3Wire('b1', { detecting: true }));
    c.connect('psu.L+', 'b1.BN');
    c.connect('psu.M', 'b1.BU');
    c.connect('b1.BK', 'psu.M');
    const sol = c.solve();
    expect(sol.converged).toBe(true);
    expect(b1.overload).toBe(true);
    expect(psu.tripped).toBe(false);
    expect(psu.outputVolts).toBeCloseTo(24, 1);
  });

  it('output overload: protection switches the output off and recovers by itself', () => {
    const { c, psu } = rig();
    const b1 = c.addDevice(new Sensor3Wire('b1', { detecting: true }));
    c.connect('psu.L+', 'b1.BN');
    c.connect('psu.M', 'b1.BU');
    const short = c.connect('b1.BK', 'psu.M');     // 24 V / 10 Ω = 2.4 A through a 200 mA output
    let sol = c.solve();
    expect(b1.overload).toBe(true);
    expect(b1.outputOn).toBe(false);
    expect(psu.tripped).toBe(false);
    expect(sol.warnings.map((w) => w.code)).toEqual(['sensor-overload']);
    expect(c.solve().hasWarning('sensor-overload', 'b1')).toBe(true);    // still shorted: still flagged
    c.disconnect(short.id);
    sol = c.solve();
    expect(b1.overload).toBe(false);
    expect(b1.outputOn).toBe(true);
    expect(sol.warnings).toEqual([]);
  });
});

describe('2-wire sensor', () => {
  function loop(inputOhms: number) {
    const { c } = rig();
    const b = c.addDevice(new Sensor2Wire('b2'));
    const di = c.addDevice(new DiModule('di', { inputOhms }));
    c.connect('psu.L+', 'b2.BN');
    c.connect('b2.BU', 'di.I0');
    c.connect('di.COM', 'psu.M');
    return { c, b, di };
  }

  it('standard 4.7 kΩ input: leakage is ignored, on-state leaves 3.5 V at the sensor', () => {
    const { c, b, di } = loop(4700);
    c.solve();
    // Off: 40 kΩ leakage path → 24 · 4.7 / 44.7 = 2.52 V at the input, 0.54 mA
    expect(di.channelVolts(0)).toBeCloseTo(2.52, 2);
    expect(b.amps * 1000).toBeCloseTo(0.537, 2);
    expect(di.channelOn(0)).toBe(false);
    b.detecting = true;
    const sol = c.solve();
    // On: (24 − 3.5) / (4700 + 20) = 4.34 mA → 20.4 V at the input
    expect(b.amps * 1000).toBeCloseTo(4.343, 2);
    expect(di.channelVolts(0)).toBeCloseTo(20.41, 2);
    expect(sol.voltageBetween('b2.BN', 'b2.BU')).toBeCloseTo(3.587, 2);
    expect(di.channelOn(0)).toBe(true);
    expect(b.outputOn).toBe(true);
    expect(b.belowHoldingCurrent).toBe(false);
  });

  it('high-impedance input: the leakage current alone reads as "on"', () => {
    const { c, b, di } = loop(100e3);
    c.solve();
    expect(b.outputOn).toBe(false);
    expect(di.channelVolts(0)).toBeCloseTo((24 * 100) / 140, 1);   // 17.1 V ≥ 15 V
    expect(di.channelOn(0)).toBe(true);
  });

  it('flags a load that is too light to keep the sensor working', () => {
    const { c, b } = loop(10e3);
    b.detecting = true;
    c.solve();
    expect(b.amps * 1000).toBeCloseTo(20.5 / 10.02, 2);            // 2.05 mA < 3 mA
    expect(b.belowHoldingCurrent).toBe(true);
  });
});

describe('power supply, fuses and breakers', () => {
  it('a short between L+ and M trips the supply; reset() restores it once the short is gone', () => {
    const { c, psu } = rig();
    c.addDevice(new Lamp('h1'));
    c.connect('psu.L+', 'h1.X1');
    c.connect('h1.X2', 'psu.M');
    c.solve();
    expect(c.device<Lamp>('h1').lit).toBe(true);
    const short = c.connect('psu.L+', 'psu.M');
    let sol = c.solve();
    expect(psu.tripped).toBe(true);
    expect(psu.tripCause).toBe('short-circuit');
    expect(sol.warnings.map((w) => w.code)).toEqual(['short-circuit', 'psu-overload']);
    expect(sol.voltage('psu.L+')).toBeCloseTo(0, 6);
    expect(psu.amps).toBe(0);
    expect(c.device<Lamp>('h1').lit).toBe(false);
    expect(sol.iterations).toBe(3);                // constant voltage → current limit → shut down
    psu.reset();
    expect(c.solve().hasWarning('psu-overload')).toBe(true);   // the short is still there
    c.disconnect(short.id);
    psu.reset();
    sol = c.solve();
    expect(sol.warnings).toEqual([]);
    expect(psu.tripped).toBe(false);
    expect(psu.outputVolts).toBeCloseTo(24, 1);
  });

  it('too much load trips with cause "overload"; onOverload "limit" sags instead', () => {
    const { c, psu } = rig();
    c.addDevice(new Resistor('r', 4));              // 6 A wanted from a 5 A supply
    c.connect('psu.L+', 'r.1');
    c.connect('r.2', 'psu.M');
    c.solve();
    expect(psu.tripped).toBe(true);
    expect(psu.tripCause).toBe('overload');
    expect(codes(c)).toEqual(['psu-overload']);

    psu.reset();
    psu.onOverload = 'limit';
    const sol = c.solve();
    expect(psu.tripped).toBe(false);
    expect(psu.limiting).toBe(true);
    expect(psu.amps).toBeCloseTo(5.25, 6);          // 1.05 × 5 A
    expect(psu.outputVolts).toBeCloseTo(5.25 * 4.02, 3);   // 21.1 V across 4 Ω plus two wires
    expect(sol.warnings.map((w) => w.code)).toEqual(['psu-current-limit']);
    c.device<Resistor>('r').ohms = 6;               // 4 A: back to constant voltage
    c.solve();
    expect(psu.limiting).toBe(false);
    expect(psu.outputVolts).toBeCloseTo(24 - 4 * 0.05, 1);
  });

  it('switching the supply off removes the voltage', () => {
    const { c, psu } = rig();
    c.addDevice(new Lamp('h1'));
    c.connect('psu.L+', 'h1.X1');
    c.connect('h1.X2', 'psu.M');
    psu.on = false;
    const sol = c.solve();
    expect(sol.voltage('psu.L+')).toBeCloseTo(0, 6);
    expect(c.device<Lamp>('h1').lit).toBe(false);
    expect(sol.warnings).toEqual([]);
  });

  it('a fuse the supply can blow clears the fault and the supply keeps running', () => {
    const { c, psu } = rig();
    const f = c.addDevice(new Fuse('f1', { ratedAmps: 2 }));
    c.addDevice(new Lamp('h1'));
    c.connect('psu.L+', 'h1.X1');                   // a second branch that must stay alive
    c.connect('h1.X2', 'psu.M');
    c.connect('psu.L+', 'f1.1');
    c.connect('f1.2', 'psu.M');                     // dead short behind the fuse
    const sol = c.solve();
    expect(f.blown).toBe(true);
    expect(psu.tripped).toBe(false);
    expect(sol.warnings.map((w) => w.code)).toEqual(['fuse-blown']);
    expect(c.device<Lamp>('h1').lit).toBe(true);
    f.replace();
    c.solve();
    expect(f.blown).toBe(true);                     // the short is still there
  });

  it('a fuse that needs more than the supply can deliver does not blow: the supply shuts down', () => {
    const { c, psu } = rig();                       // limits at 5.25 A
    const f = c.addDevice(new Fuse('f1', { ratedAmps: 4 }));   // blows above 6 A
    c.connect('psu.L+', 'f1.1');
    c.connect('f1.2', 'psu.M');
    c.solve();
    expect(f.blown).toBe(false);
    expect(psu.tripped).toBe(true);
  });

  it('selectivity: the most overloaded protective device opens first', () => {
    const { c, psu } = rig({ maxAmps: 10 });
    const main = c.addDevice(new Fuse('main', { ratedAmps: 6 }));
    const f1 = c.addDevice(new Fuse('f1', { ratedAmps: 2 }));
    const f2 = c.addDevice(new Fuse('f2', { ratedAmps: 2 }));
    c.addDevice(new Lamp('h2'));
    c.connect('psu.L+', 'main.1');
    c.connect('main.2', 'f1.1');
    c.connect('main.2', 'f2.1');
    c.connect('f2.2', 'h2.X1');
    c.connect('h2.X2', 'psu.M');
    c.connect('f1.2', 'psu.M');                     // short in branch 1
    c.solve();
    expect([main.blown, f1.blown, f2.blown]).toEqual([false, true, false]);
    expect(psu.tripped).toBe(false);
    expect(c.device<Lamp>('h2').lit).toBe(true);
    expect(f2.amps).toBeCloseTo(0.1, 2);
    f1.blow();
    expect(f1.amps).toBe(0);
  });

  it('circuit breaker: trips above 1.45 × rated, manual lever, reset', () => {
    const { c } = rig();
    const q = c.addDevice(new CircuitBreaker('q1', { ratedAmps: 2 }));
    const r = c.addDevice(new Resistor('r', 12));   // 2 A
    c.connect('psu.L+', 'q1.1');
    c.connect('q1.2', 'r.1');
    c.connect('r.2', 'psu.M');
    c.solve();
    expect(q.tripped).toBe(false);
    expect(q.amps).toBeCloseTo(24 / 12.1, 2);
    q.open = true;
    c.solve();
    expect(q.closed).toBe(false);
    expect(r.amps).toBeCloseTo(0, 6);
    q.reset();
    r.ohms = 8;                                     // 3 A > 2.9 A
    expect(codes(c)).toEqual(['breaker-tripped']);
    expect(q.tripped).toBe(true);
    r.ohms = 12;
    q.reset();
    c.solve();
    expect(q.closed).toBe(true);
    q.trip();
    expect(q.tripped).toBe(true);
  });
});

describe('contacts', () => {
  it('ContactSwitch: NO uses 13-14, NC uses 11-12', () => {
    const no = new ContactSwitch('s1');
    const nc = new ContactSwitch('s2', { contact: 'NC', style: 'toggle' });
    expect(no.terminals).toEqual(['13', '14']);
    expect(nc.terminals).toEqual(['11', '12']);
    expect([no.closed, nc.closed]).toEqual([false, true]);
    no.actuated = true;
    nc.actuated = true;
    expect([no.closed, nc.closed]).toEqual([true, false]);
    nc.fault = 'stuck-closed';
    expect(nc.closed).toBe(true);
    expect(new ContactSwitch('s3', { terminals: ['1', '2'] }).terminals).toEqual(['1', '2']);
    expect(no.getState()).toEqual({ actuated: true, fault: null });
  });

  it('E-stop opens both channels; a stuck contact leaves one closed', () => {
    const { c } = rig();
    const es = c.addDevice(new EStop('es'));
    const h1 = c.addDevice(new Lamp('h1'));
    const h2 = c.addDevice(new Lamp('h2'));
    c.connect('psu.L+', 'es.11');
    c.connect('psu.L+', 'es.21');
    c.connect('es.12', 'h1.X1');
    c.connect('es.22', 'h2.X1');
    c.connect('h1.X2', 'psu.M');
    c.connect('h2.X2', 'psu.M');
    c.solve();
    expect([h1.lit, h2.lit]).toEqual([true, true]);
    es.pressed = true;
    c.solve();
    expect([h1.lit, h2.lit]).toEqual([false, false]);
    es.stuckCh1 = true;
    c.solve();
    expect([h1.lit, h2.lit]).toEqual([true, false]);
    expect([es.ch1Closed, es.ch2Closed]).toEqual([true, false]);
  });
});

describe('loads', () => {
  it('lamp: 2.4 W at 24 V is 240 Ω; half the voltage is a quarter of the brightness', () => {
    const { c } = rig();
    const h = c.addDevice(new Lamp('h1'));
    const r = c.addDevice(new Resistor('r', 0.001));
    c.connect('psu.L+', 'r.1');
    c.connect('r.2', 'h1.X1');
    c.connect('h1.X2', 'psu.M');
    c.solve();
    expect(h.ohms).toBeCloseTo(240, 9);
    expect(h.lit).toBe(true);
    expect(h.brightness).toBeGreaterThan(0.99);
    r.ohms = 240;
    c.solve();
    expect(h.volts).toBeCloseTo(12, 2);
    expect(h.brightness).toBeCloseTo(0.25, 2);
    expect(h.lit).toBe(false);                      // below 70 % of 24 V
    r.ohms = 0.001;
    h.burnedOut = true;
    const sol = c.solve();
    expect(h.lit).toBe(false);
    expect(sol.terminalCurrent('h1.X1')).toBeCloseTo(0, 6);
  });

  it('relay: picks up at 75 % and holds down to 25 % of the coil voltage', () => {
    const { c, psu } = rig();
    const k = c.addDevice(new Relay('k1'));
    c.connect('psu.L+', 'k1.A1');
    c.connect('k1.A2', 'psu.M');
    const at = (volts: number) => { psu.volts = volts; c.solve(); return k.energized; };
    expect(at(17.9)).toBe(false);
    expect(at(18.1)).toBe(true);                    // ≥ 18 V
    expect(at(10)).toBe(true);
    expect(at(6.1)).toBe(true);
    expect(at(5.9)).toBe(false);                    // ≤ 6 V
    expect(at(10)).toBe(false);
    expect(at(17.9)).toBe(false);
    k.coilOpen = true;
    expect(at(24)).toBe(false);
  });

  it('relay changeover contact, welded contact, two poles', () => {
    const { c } = rig();
    const s = c.addDevice(new ContactSwitch('s1', { style: 'toggle' }));
    const k = c.addDevice(new Relay('k1', { poles: 2 }));
    const hNo = c.addDevice(new Lamp('hno'));
    const hNc = c.addDevice(new Lamp('hnc'));
    expect(k.terminals).toEqual(['A1', 'A2', '11', '12', '14', '21', '22', '24']);
    c.connect('psu.L+', 's1.13');
    c.connect('s1.14', 'k1.A1');
    c.connect('k1.A2', 'psu.M');
    c.connect('psu.L+', 'k1.11');
    c.connect('k1.14', 'hno.X1');
    c.connect('psu.L+', 'k1.21');
    c.connect('k1.22', 'hnc.X1');
    c.connect('hno.X2', 'psu.M');
    c.connect('hnc.X2', 'psu.M');
    c.solve();
    expect([k.energized, hNo.lit, hNc.lit]).toEqual([false, false, true]);
    s.actuated = true;
    const sol = c.solve();
    expect([k.energized, hNo.lit, hNc.lit]).toEqual([true, true, false]);
    expect(sol.terminalCurrent('k1.A1') * 1000).toBeCloseTo((24 / 650) * 1000, 0);   // ≈ 37 mA coil current
    s.actuated = false;
    k.welded = true;
    c.solve();
    expect(k.energized).toBe(false);
    expect(k.contactsOperated).toBe(true);
    expect([hNo.lit, hNc.lit]).toEqual([true, false]);
  });

  it('contactor: main poles, auxiliaries and the mirror contact with a welded pole', () => {
    const { c } = rig();
    const s = c.addDevice(new ContactSwitch('s1', { style: 'toggle' }));
    const q = c.addDevice(new Contactor('q1'));
    const m = c.addDevice(new Load('m1', { ohms: 12, label: '馬達' }));
    const run = c.addDevice(new Lamp('run'));
    const mirror = c.addDevice(new Lamp('mirror'));
    c.connect('psu.L+', 's1.13');
    c.connect('s1.14', 'q1.A1');
    c.connect('q1.A2', 'psu.M');
    c.connect('psu.L+', 'q1.1');
    c.connect('q1.2', 'm1.+');
    c.connect('m1.-', 'psu.M');
    c.connect('psu.L+', 'q1.13');
    c.connect('q1.14', 'run.X1');
    c.connect('run.X2', 'psu.M');
    c.connect('psu.L+', 'q1.21');
    c.connect('q1.22', 'mirror.X1');
    c.connect('mirror.X2', 'psu.M');
    c.solve();
    expect([q.energized, m.active, run.lit, mirror.lit]).toEqual([false, false, false, true]);
    s.actuated = true;
    c.solve();
    expect([q.energized, m.active, run.lit, mirror.lit]).toEqual([true, true, true, false]);
    expect(m.amps).toBeCloseTo(24 / 12.2, 1);
    s.actuated = false;
    q.welded = true;
    c.solve();
    // Coil off, but the welded pole keeps the motor running and the mirror contact stays open.
    expect([q.energized, q.mainsClosed, m.active, mirror.lit]).toEqual([false, true, true, false]);
  });

  it('solenoid valve pulls in at 19 V and releases at 5 V', () => {
    const { c, psu } = rig();
    const y = c.addDevice(new SolenoidValve('y1'));
    c.connect('psu.L+', 'y1.1');
    c.connect('y1.2', 'psu.M');
    expect(y.ohms).toBeCloseTo(115.2, 9);           // 5 W at 24 V
    const at = (volts: number) => { psu.volts = volts; c.solve(); return y.energized; };
    expect(at(18.9)).toBe(false);
    expect(at(19.1)).toBe(true);
    expect(at(6)).toBe(true);
    expect(at(4.9)).toBe(false);
    y.coilOpen = true;
    expect(at(24)).toBe(false);
  });

  it('generic load: active above minVolts, optionally polarised', () => {
    const { c } = rig();
    const m = c.addDevice(new Load('m1', { ohms: 24, minVolts: 19, polarized: true }));
    const a = c.connect('psu.L+', 'm1.+');
    const b = c.connect('m1.-', 'psu.M');
    c.solve();
    expect(m.active).toBe(true);
    expect(m.amps).toBeCloseTo(1, 2);
    expect(m.label).toBe('m1');
    c.disconnect(a.id);
    c.disconnect(b.id);
    c.connect('psu.L+', 'm1.-');
    c.connect('m1.+', 'psu.M');
    c.solve();
    expect(m.volts).toBeCloseTo(-24, 0);
    expect(m.active).toBe(false);
    m.polarized = false;
    expect(m.active).toBe(true);
  });

  it('generic load: can be switched off without rewiring', () => {
    const { c, psu } = rig();
    const m = c.addDevice(new Load('m1', { ohms: 48 }));
    c.connect('psu.L+', 'm1.+');
    c.connect('m1.-', 'psu.M');
    c.solve();
    expect(m.amps).toBeCloseTo(0.5, 2);
    m.enabled = false;
    c.solve();
    expect(m.active).toBe(false);
    expect(m.amps).toBeCloseTo(0, 4);
    expect(psu.amps).toBeCloseTo(0, 4);
    expect(m.volts).toBeCloseTo(24, 2); // the voltage is still there, only the consumer is off
    expect(() => new Load('bad', {})).toThrow(/ohms or amps/);
  });

  it('constant-current load reproduces the textbook cable drop ΔV = 2·L·I·ρ/A', () => {
    const { c } = rig();
    const m = c.addDevice(new Load('m1', { amps: 2 }));
    // 60 m of 0.75 mm² copper each way: 0.0175 · 60 / 0.75 = 1.4 Ω per conductor.
    c.connect('psu.L+', 'm1.+', { ohms: wireOhms(60, 0.75) });
    c.connect('m1.-', 'psu.M', { ohms: wireOhms(60, 0.75) });
    const sol = c.solve();
    expect(sol.converged).toBe(true);
    expect(m.amps).toBe(2);
    // 2 · 1.4 Ω · 2 A = 5.6 V lost in the cable, whatever the supply's own regulation does.
    expect(sol.voltageBetween('psu.L+', 'psu.M') - m.volts).toBeCloseTo(5.6, 6);
    expect(m.volts).toBeCloseTo(24 - 0.05 * 2 - 5.6, 6); // 18.3 V: below the 19 V the load needs
    expect(m.active).toBe(false);
    expect(m.starved).toBe(false);
    // 2.5 mm² instead: 2 · 0.42 Ω · 2 A = 1.68 V.
    for (const w of c.wires) c.setWireOhms(w.id, wireOhms(60, 2.5));
    c.solve();
    expect(m.volts).toBeCloseTo(24 - 0.1 - 1.68, 6);
    expect(m.active).toBe(true);
    m.enabled = false;
    c.solve();
    expect(m.amps).toBeCloseTo(0, 4);
    expect(m.active).toBe(false);
  });

  it('constant-current load: starved by too much cable, nothing with reversed polarity', () => {
    const { c } = rig();
    const m = c.addDevice(new Load('m1', { amps: 2 }));
    const a = c.connect('psu.L+', 'm1.+', { ohms: 6 });
    const b = c.connect('m1.-', 'psu.M', { ohms: 6 });
    let sol = c.solve();
    // 2 A would need 24 V in the cable alone; what flows is (24 − 1) / (12 + 0.05 + 0.05).
    expect(sol.converged).toBe(true);
    expect(m.starved).toBe(true);
    expect(m.amps).toBeCloseTo(23 / 12.1, 6);
    expect(m.volts).toBeCloseTo(1 + (23 / 12.1) * 0.05, 6);
    expect(m.active).toBe(false);
    c.setWireOhms(a.id, 0.5);
    c.setWireOhms(b.id, 0.5);
    c.solve();
    expect(m.starved).toBe(false);
    expect(m.amps).toBe(2);
    expect(m.volts).toBeCloseTo(24 - 0.1 - 2, 6);
    c.disconnect(a.id);
    c.disconnect(b.id);
    c.connect('psu.L+', 'm1.-');
    c.connect('m1.+', 'psu.M');
    sol = c.solve();
    expect(sol.converged).toBe(true);
    expect(Math.abs(m.amps)).toBeLessThan(1e-4);
    expect(m.active).toBe(false);
  });
});

describe('digital I/O modules', () => {
  it('digital input thresholds follow IEC 61131-2 Type 1 (15 V on, 5 V off, hysteresis between)', () => {
    const { c, psu } = rig();
    const di = c.addDevice(new DiModule('di', { channels: 2 }));
    c.connect('psu.L+', 'di.I0');
    c.connect('di.COM', 'psu.M');
    const at = (volts: number) => { psu.volts = volts; c.solve(); return di.channelOn(0); };
    expect(at(14.9)).toBe(false);
    expect(at(15.1)).toBe(true);
    expect(di.channelMilliamps(0)).toBeCloseTo(15.1 / 4.7, 2);   // 3.2 mA ≥ 2 mA
    expect(at(10)).toBe(true);
    expect(at(5.1)).toBe(true);
    expect(at(4.9)).toBe(false);
    expect(at(10)).toBe(false);
    expect(di.channelOn(1)).toBe(false);
    expect(() => di.channelOn(2)).toThrow(/no channel 2/);
    expect(di.terminals).toEqual(['I0', 'I1', 'COM']);
  });

  it('a bidirectional input accepts either polarity', () => {
    const { c } = rig();
    const di = c.addDevice(new DiModule('di', { type: 'bidirectional' }));
    c.connect('psu.M', 'di.I0');
    c.connect('di.COM', 'psu.L+');
    c.solve();
    expect(di.channelOn(0)).toBe(true);
    expect(di.channelVolts(0)).toBeCloseTo(-24, 1);
  });

  it('sourcing transistor output drives a lamp, but only while the module is supplied', () => {
    const { c } = rig();
    const dq = c.addDevice(new DoModule('dq'));
    const h = c.addDevice(new Lamp('h1'));
    expect(dq.terminals).toEqual(['L+', 'M', 'Q0', 'Q1', 'Q2', 'Q3']);
    const supply = c.connect('psu.L+', 'dq.L+');
    c.connect('psu.M', 'dq.M');
    c.connect('dq.Q0', 'h1.X1');
    c.connect('h1.X2', 'psu.M');
    c.solve();
    expect(dq.powered).toBe(true);
    expect(h.lit).toBe(false);
    dq.setOutput(0, true);
    c.solve();
    expect(h.lit).toBe(true);
    expect(dq.conducting(0)).toBe(true);
    expect(dq.channelAmps(0)).toBeCloseTo(24 / 240.3, 3);       // ≈ 0.1 A
    c.disconnect(supply.id);
    c.solve();
    expect(dq.powered).toBe(false);
    expect(dq.output(0)).toBe(true);                             // still commanded …
    expect(dq.conducting(0)).toBe(false);                        // … but nothing can switch
    expect(h.lit).toBe(false);
  });

  it('output overload switches the channel off and latches until resetFaults()', () => {
    const { c, psu } = rig();
    const dq = c.addDevice(new DoModule('dq'));
    const h = c.addDevice(new Lamp('h1'));
    c.addDevice(new Resistor('heater', 10));                     // 2.4 A on a 0.5 A channel
    c.connect('psu.L+', 'dq.L+');
    c.connect('psu.M', 'dq.M');
    c.connect('dq.Q0', 'h1.X1');
    c.connect('h1.X2', 'psu.M');
    const load = c.connect('dq.Q1', 'heater.1');
    c.connect('heater.2', 'psu.M');
    dq.setOutput(0, true);
    dq.setOutput(1, true);
    let sol = c.solve();
    expect(dq.fault(1)).toBe(true);
    expect(dq.fault(0)).toBe(false);
    expect(dq.anyFault).toBe(true);
    expect(dq.channelAmps(1)).toBeLessThan(1e-4);
    expect(h.lit).toBe(true);                                    // the other channel is unaffected
    expect(psu.tripped).toBe(false);
    expect(sol.warnings).toEqual([expect.objectContaining({ code: 'do-overload', deviceId: 'dq', channel: 1 })]);
    dq.resetFaults();
    c.solve();
    expect(dq.fault(1)).toBe(true);                              // the overload is still connected
    c.disconnect(load.id);
    dq.reset();
    sol = c.solve();
    expect(dq.anyFault).toBe(false);
    expect(sol.warnings).toEqual([]);
  });

  it('a shorted output is caught by the channel protection before the supply shuts down', () => {
    const { c, psu } = rig();
    const dq = c.addDevice(new DoModule('dq'));
    c.connect('psu.L+', 'dq.L+');
    c.connect('psu.M', 'dq.M');
    c.connect('dq.Q0', 'psu.M');
    dq.setOutput(0, true);
    const sol = c.solve();
    expect(dq.fault(0)).toBe(true);
    expect(psu.tripped).toBe(false);
    expect(sol.voltage('dq.L+')).toBeCloseTo(24, 1);
  });

  it('the channel protection also latches when the short pulls the module supply down', () => {
    const { c, psu } = rig();
    const dq = c.addDevice(new DoModule('dq'));
    c.connect('psu.L+', 'dq.L+', { ohms: 0.1 });               // a long, thin feed to the module
    c.connect('psu.M', 'dq.M');
    c.connect('dq.Q0', 'psu.M');
    dq.setOutput(0, true);
    const sol = c.solve();
    expect(sol.converged).toBe(true);
    expect(dq.fault(0)).toBe(true);
    expect(dq.powered).toBe(true);
    expect(psu.tripped).toBe(false);
  });

  it('a supply that is too small behind an under-voltage lock-out shuts down instead of hunting', () => {
    const { c, psu } = rig();                                    // 5 A supply
    const dq = c.addDevice(new DoModule('dq', { maxAmps: 8 }));  // channel would allow the load
    c.addDevice(new Resistor('heater', 3));                      // 8 A at 24 V
    c.connect('psu.L+', 'dq.L+');
    c.connect('psu.M', 'dq.M');
    c.connect('dq.Q0', 'heater.1');
    c.connect('heater.2', 'psu.M');
    dq.setOutput(0, true);
    // In current limit the voltage falls to 16.9 V, the module drops out, the voltage recovers,
    // the module switches on again … a real supply ends up hiccupping.
    const sol = c.solve();
    expect(sol.converged).toBe(true);
    expect(psu.tripped).toBe(true);
    expect(psu.tripCause).toBe('overload');
    expect(dq.fault(0)).toBe(false);
    expect(sol.warnings.map((w) => w.code)).toEqual(['psu-overload']);
  });

  it('sinking transistor output: the load sits between +24 V and Qx', () => {
    const { c } = rig();
    const dq = c.addDevice(new DoModule('dq', { type: 'transistor-sink' }));
    const h = c.addDevice(new Lamp('h1'));
    c.connect('psu.L+', 'dq.L+');
    c.connect('psu.M', 'dq.M');
    c.connect('psu.L+', 'h1.X1');
    c.connect('h1.X2', 'dq.Q0');
    c.solve();
    expect(h.lit).toBe(false);
    dq.setOutput(0, true);
    const sol = c.solve();
    expect(h.lit).toBe(true);
    expect(sol.voltage('dq.Q0')).toBeCloseTo(0.02, 2);           // pulled down to M through 0.2 Ω
  });

  it('relay output: dry contact, no protection of its own', () => {
    const { c, psu } = rig();
    const dq = c.addDevice(new DoModule('dq', { type: 'relay', channels: 2 }));
    const r = c.addDevice(new Resistor('r', 240));
    expect(dq.terminals).toEqual(['C0', 'Q0', 'C1', 'Q1']);
    expect(dq.maxAmps).toBe(2);
    c.connect('psu.L+', 'dq.C0');
    c.connect('dq.Q0', 'r.1');
    c.connect('r.2', 'psu.M');
    c.solve();
    expect(r.amps).toBeCloseTo(0, 6);
    dq.setOutput(0, true);
    c.solve();
    expect(r.amps).toBeCloseTo(0.1, 3);
    expect(dq.powered).toBe(true);
    r.ohms = 8;                                                  // 3 A through a 2 A contact
    const sol = c.solve();
    expect(sol.warnings).toEqual([expect.objectContaining({ code: 'contact-overload', channel: 0 })]);
    expect(dq.fault(0)).toBe(false);
    expect(psu.tripped).toBe(false);
    expect(dq.channelAmps(0)).toBeCloseTo(24 / 8.1, 1);
  });
});

describe('4–20 mA loops', () => {
  /** 0–100 % transmitter in series with the supply and AI0 (250 Ω). */
  function loop(extraOhms = 0) {
    const { c, psu } = rig();
    const tx = c.addDevice(new Transmitter2Wire('tt', { lo: 0, hi: 100, pv: 50 }));
    const ai = c.addDevice(new AiModule('ai'));
    c.connect('psu.L+', 'tt.+');
    let signal;
    if (extraOhms) {
      c.addDevice(new Resistor('rx', extraOhms));
      c.connect('tt.-', 'rx.1');
      signal = c.connect('rx.2', 'ai.AI0+');
    } else {
      signal = c.connect('tt.-', 'ai.AI0+');
    }
    c.connect('ai.AI0-', 'psu.M');
    return { c, psu, tx, ai, signal };
  }

  it('mid-scale is 12 mA; 4 and 20 mA give 1 V and 5 V across 250 Ω', () => {
    const { c, tx, ai } = loop();
    let sol = c.solve();
    expect(ai.milliamps(0)).toBeCloseTo(12, 4);
    expect(tx.milliamps).toBeCloseTo(12, 6);
    expect(ai.volts(0)).toBeCloseTo(3, 4);
    expect(ai.raw(0)).toBe(13824);
    expect(ai.scaled(0, 0, 100)).toBeCloseTo(50, 3);
    expect(tx.terminalVolts).toBeCloseTo(24 - 3, 1);
    expect(tx.starved).toBe(false);
    expect(sol.wireCurrent(c.wires[0].id) * 1000).toBeCloseTo(12, 4);

    tx.pv = 0;
    sol = c.solve();
    expect(ai.milliamps(0)).toBeCloseTo(4, 4);
    expect(sol.voltageBetween('ai.AI0+', 'ai.AI0-')).toBeCloseTo(1, 4);
    expect(ai.raw(0)).toBe(0);

    tx.pv = 100;
    sol = c.solve();
    expect(ai.milliamps(0)).toBeCloseTo(20, 4);
    expect(sol.voltageBetween('ai.AI0+', 'ai.AI0-')).toBeCloseTo(5, 4);
    expect(ai.raw(0)).toBe(27648);
    expect(ai.wireBreak(0)).toBe(false);
    expect(ai.overRange(0)).toBe(false);
  });

  it('NAMUR NE 43: 3.8–20.5 mA measuring range, 3.6 / 21.0 mA failure signals', () => {
    const { c, tx, ai } = loop();
    const mA = (pv: number) => { tx.pv = pv; c.solve(); return ai.milliamps(0); };
    expect(mA(-10)).toBeCloseTo(3.8, 4);            // clamped, still "measuring"
    expect(ai.wireBreak(0)).toBe(false);
    expect(ai.raw(0)).toBe(-346);                   // (3.8 − 4) / 16 · 27648
    expect(mA(110)).toBeCloseTo(20.5, 4);
    expect(ai.overRange(0)).toBe(false);
    tx.fault = 'low';
    expect(mA(50)).toBeCloseTo(3.6, 4);
    expect(ai.wireBreak(0)).toBe(true);
    tx.fault = 'high';
    expect(mA(50)).toBeCloseTo(21, 4);
    expect(ai.overRange(0)).toBe(true);
    expect(tx.targetMilliamps).toBe(21);
  });

  it('too much loop resistance: the transmitter is starved and the current saturates', () => {
    const { c, tx, ai } = loop(500);                // 750 Ω in the loop
    c.solve();
    expect(ai.milliamps(0)).toBeCloseTo(12, 4);     // 12 mA needs 9 V for the loop, 15 V remain: fine
    expect(tx.starved).toBe(false);
    tx.pv = 100;                                    // 20 mA would need 15 V, leaving 9 V < 10 V
    c.solve();
    expect(tx.starved).toBe(true);
    // (24 − 10) V / (250 + 500 + 1 internal + 0.05 supply + 0.04 wires) Ω = 18.64 mA
    expect(ai.milliamps(0)).toBeCloseTo(18.64, 2);
    expect(tx.milliamps).toBeCloseTo(18.64, 2);
    expect(tx.terminalVolts).toBeCloseTo(10.02, 2);
    tx.pv = 50;
    c.solve();
    expect(tx.starved).toBe(false);
    expect(ai.milliamps(0)).toBeCloseTo(12, 4);
  });

  it('a broken wire gives ≈ 0 mA and a wire-break diagnosis', () => {
    const { c, tx, ai, signal } = loop();
    c.disconnect(signal.id);
    c.solve();
    expect(ai.milliamps(0)).toBeCloseTo(0, 4);
    expect(tx.milliamps).toBeCloseTo(0, 4);
    expect(ai.wireBreak(0)).toBe(true);
    expect(ai.raw(0)).toBe(-6912);                  // 0 mA on a 4–20 mA scale
    const again = c.connect('tt.-', 'ai.AI0+');
    c.setWireBroken(again.id, true);                // looks connected, is open
    c.solve();
    expect(ai.wireBreak(0)).toBe(true);
    c.setWireBroken(again.id, false);
    c.solve();
    expect(ai.milliamps(0)).toBeCloseTo(12, 4);
  });

  it('reverse polarity and too little supply voltage give ≈ 0 mA', () => {
    const { c, psu } = rig();
    const tx = c.addDevice(new Transmitter2Wire('tt', { pv: 50 }));
    const ai = c.addDevice(new AiModule('ai'));
    c.connect('psu.L+', 'tt.-');                    // swapped
    c.connect('tt.+', 'ai.AI0+');
    c.connect('ai.AI0-', 'psu.M');
    c.solve();
    expect(Math.abs(ai.milliamps(0))).toBeLessThan(0.05);
    expect(tx.powered).toBe(false);
    expect(ai.wireBreak(0)).toBe(true);

    const ok = loop();
    ok.psu.volts = 9;                               // below the 10 V the transmitter needs
    ok.c.solve();
    expect(ok.ai.milliamps(0)).toBeLessThan(0.05);
    expect(ok.tx.powered).toBe(false);
    expect(psu.tripped).toBe(false);
  });

  it('24 V straight across a current input is flagged as destructive', () => {
    const { c } = rig();
    const ai = c.addDevice(new AiModule('ai'));
    c.connect('psu.L+', 'ai.AI1+');
    c.connect('ai.AI1-', 'psu.M');
    const sol = c.solve();
    expect(ai.milliamps(1)).toBeCloseTo(96, 0);     // 24 V / 250 Ω
    expect(ai.overRange(1)).toBe(true);
    expect(sol.warnings).toEqual([expect.objectContaining({ code: 'ai-overcurrent', deviceId: 'ai', channel: 1 })]);
  });

  it('4-wire transmitter: active output, needs its own supply', () => {
    const { c, psu } = rig();
    const tx = c.addDevice(new Transmitter4Wire('ft', { lo: 0, hi: 10, unit: 'm³/h', pv: 5 }));
    const ai = c.addDevice(new AiModule('ai'));
    c.connect('psu.L+', 'ft.L+');
    c.connect('psu.M', 'ft.M');
    c.connect('ft.OUT+', 'ai.AI0+');
    const ret = c.connect('ai.AI0-', 'ft.OUT-');
    c.solve();
    expect(tx.powered).toBe(true);
    expect(ai.milliamps(0)).toBeCloseTo(12, 4);
    expect(tx.milliamps).toBeCloseTo(12, 6);
    expect(tx.openLoop).toBe(false);
    // Non-isolated output: the return may equally go to the common 0 V.
    c.disconnect(ret.id);
    c.connect('ai.AI0-', 'psu.M');
    c.solve();
    expect(ai.milliamps(0)).toBeCloseTo(12, 4);
    psu.volts = 17;                                 // a running transmitter rides through a dip …
    c.solve();
    expect(tx.powered).toBe(true);
    psu.volts = 15;                                 // … but not below 16 V
    c.solve();
    expect(tx.powered).toBe(false);
    expect(ai.wireBreak(0)).toBe(true);
    expect(tx.milliamps).toBe(0);
  });

  it('4-wire transmitter: isolated output and open loop', () => {
    const { c } = rig();
    const tx = c.addDevice(new Transmitter4Wire('ft', { pv: 100, isolated: true }));
    const ai = c.addDevice(new AiModule('ai'));
    c.connect('psu.L+', 'ft.L+');
    c.connect('psu.M', 'ft.M');
    c.solve();
    expect(tx.openLoop).toBe(true);
    expect(tx.milliamps).toBeCloseTo(0, 3);
    c.connect('ft.OUT+', 'ai.AI0+');
    c.connect('ai.AI0-', 'ft.OUT-');
    const sol = c.solve();
    expect(tx.openLoop).toBe(false);
    expect(ai.milliamps(0)).toBeCloseTo(20, 4);
    expect(sol.isFloating('ai.AI0+')).toBe(false);  // driven by the transmitter's output
  });
});

describe('analog output module', () => {
  it('0–10 V output into a voltage input', () => {
    const { c } = rig();
    const ao = c.addDevice(new AoModule('ao'));
    const ai = c.addDevice(new AiModule('ai', { mode: 'voltage' }));
    c.connect('ao.AO0+', 'ai.AI0+');
    c.connect('ao.AO0-', 'ai.AI0-');
    ao.setVolts(0, 5);
    c.solve();
    expect(ai.volts(0)).toBeCloseTo(5, 3);
    expect(ai.raw(0)).toBe(13824);
    expect(ao.setpoint(0)).toBe(5);
    expect(ao.milliamps(0)).toBeCloseTo(0.05, 3);   // 5 V into 100 kΩ
    ao.setVolts(0, 12);                             // clamped to 10 V
    c.solve();
    expect(ai.volts(0)).toBeCloseTo(10, 3);
    expect(ai.raw(0)).toBe(27648);
    expect(ai.overRange(0)).toBe(false);
    expect(ai.wireBreak(0)).toBe(false);            // only defined for current inputs
    expect(() => ao.setMilliamps(0, 4)).toThrow(/voltage output module/);
  });

  it('voltage output is current-limited when the load is too heavy', () => {
    const { c } = rig();
    const ao = c.addDevice(new AoModule('ao'));
    const r = c.addDevice(new Resistor('r', 100));
    c.connect('ao.AO0+', 'r.1');
    c.connect('r.2', 'ao.AO0-');
    ao.setVolts(0, 10);                             // would be 100 mA
    let sol = c.solve();
    expect(ao.overload(0)).toBe(true);
    expect(ao.milliamps(0)).toBeCloseTo(25, 6);
    expect(ao.volts(0)).toBeCloseTo(0.025 * 100.02, 3);
    expect(sol.warnings.map((w) => w.code)).toEqual(['ao-overload']);
    r.ohms = 1000;
    sol = c.solve();
    expect(ao.overload(0)).toBe(false);
    expect(ao.volts(0)).toBeCloseTo(10, 2);
    expect(sol.warnings).toEqual([]);
  });

  it('current output: regulates into ≤ 600 Ω, saturates above, flags an open loop', () => {
    const { c } = rig();
    const ao = c.addDevice(new AoModule('ao', { mode: 'current', channels: 2 }));
    const r = c.addDevice(new Resistor('r', 250));
    expect(ao.terminals).toEqual(['AO0+', 'AO0-', 'AO1+', 'AO1-']);
    c.connect('ao.AO0+', 'r.1');
    c.connect('r.2', 'ao.AO0-');
    ao.setMilliamps(0, 12);
    ao.setMilliamps(1, 12);                         // channel 1 has nothing connected
    c.solve();
    expect(r.amps * 1000).toBeCloseTo(12, 4);
    expect(ao.volts(0)).toBeCloseTo(0.012 * 250.02, 3);
    expect(ao.openLoop(0)).toBe(false);
    expect(ao.openLoop(1)).toBe(true);
    expect(ao.milliamps(1)).toBeCloseTo(0, 3);
    r.ohms = 1000;
    ao.setMilliamps(0, 20);                         // would need 20 V, compliance is 12 V
    c.solve();
    expect(ao.openLoop(0)).toBe(true);
    expect(r.amps * 1000).toBeCloseTo(12000 / 1001.02, 2);   // 11.99 mA
    expect(ao.milliamps(0)).toBeCloseTo(11.99, 1);
    ao.setMilliamps(0, 0);
    c.solve();
    expect(ao.openLoop(0)).toBe(false);
    expect(r.amps).toBeCloseTo(0, 6);
  });
});

describe('passive parts', () => {
  it('diode: 0.7 V forward, blocks in reverse', () => {
    const { c } = rig();
    const d = c.addDevice(new Diode('d1'));
    const r = c.addDevice(new Resistor('r', 1000));
    const a = c.connect('psu.L+', 'd1.A');
    const k = c.connect('d1.K', 'r.1');
    c.connect('r.2', 'psu.M');
    c.solve();
    expect(d.conducting).toBe(true);
    expect(r.volts).toBeCloseTo(23.3, 2);
    expect(d.amps * 1000).toBeCloseTo(23.3, 1);
    c.disconnect(a.id);
    c.disconnect(k.id);
    c.connect('psu.L+', 'd1.K');
    c.connect('d1.A', 'r.1');
    c.solve();
    expect(d.conducting).toBe(false);
    expect(r.volts).toBeCloseTo(0, 6);
    expect(d.amps).toBe(0);
  });

  it('a free-wheeling diode fitted the wrong way round shorts the output', () => {
    const build = (reversed: boolean) => {
      const { c, psu } = rig();
      const dq = c.addDevice(new DoModule('dq'));
      const k = c.addDevice(new Relay('k1'));
      c.addDevice(new Diode('v1'));
      c.connect('psu.L+', 'dq.L+');
      c.connect('psu.M', 'dq.M');
      c.connect('dq.Q0', 'k1.A1');
      c.connect('k1.A2', 'psu.M');
      c.connect(reversed ? 'v1.A' : 'v1.K', 'k1.A1');   // correct: cathode on the + side of the coil
      c.connect(reversed ? 'v1.K' : 'v1.A', 'k1.A2');
      dq.setOutput(0, true);
      const sol = c.solve();
      return { sol, psu, dq, k };
    };
    const good = build(false);
    expect(good.k.energized).toBe(true);
    expect(good.sol.warnings).toEqual([]);
    const bad = build(true);
    expect(bad.dq.fault(0)).toBe(true);
    expect(bad.k.energized).toBe(false);
    expect(bad.psu.tripped).toBe(false);
  });

  it('potentiometer as a voltage divider', () => {
    const { c } = rig();
    const p = c.addDevice(new Potentiometer('p1', { ohms: 10000, position: 0.25 }));
    c.connect('psu.L+', 'p1.1');
    c.connect('p1.2', 'psu.M');
    expect(c.solve().voltage('p1.W')).toBeCloseTo(18, 2);    // 25 % of the way from terminal 1 (24 V) to 2 (0 V)
    p.position = 2;                                          // clamped to 1 → wiper at terminal 2
    expect(p.position).toBe(1);
    expect(c.solve().voltage('p1.W')).toBeCloseTo(0, 2);
  });

  it('terminal block distributes a potential and is transparent to isWired()', () => {
    const { c } = rig();
    const x = c.addDevice(new TerminalBlock('x24', { ways: 4 }));
    const h = c.addDevice(new Lamp('h1'));
    expect(x.terminals).toEqual(['1', '2', '3', '4']);
    c.connect('psu.L+', 'x24.1');
    c.connect('x24.3', 'h1.X1');
    c.connect('h1.X2', 'psu.M');
    const sol = c.solve();
    expect(h.lit).toBe(true);
    expect(c.isWired('h1.X1', 'psu.L+')).toBe(true);
    expect(c.isWired('h1.X1', 'x24.4')).toBe(true);
    expect(sol.netOf('h1.X1').terminals).toEqual(['psu.L+', 'x24.1', 'x24.2', 'x24.3', 'x24.4', 'h1.X1']);
    expect(sol.voltage('x24.4')).toBeCloseTo(24, 1);
    expect(sol.isFloating('x24.4')).toBe(false);
  });
});

describe('long cables', () => {
  it('voltage drop decides whether a valve still pulls in', () => {
    const { c } = rig();
    const y = c.addDevice(new SolenoidValve('y1'));          // 115.2 Ω
    const out = c.connect('psu.L+', 'y1.1', { ohms: wireOhms(100, 0.25) });   // 7 Ω each way
    const back = c.connect('y1.2', 'psu.M', { ohms: wireOhms(100, 0.25) });
    c.solve();
    // 24 · 115.2 / (115.2 + 14 + 0.05) = 21.4 V: fine
    expect(y.volts).toBeCloseTo(21.39, 1);
    expect(y.energized).toBe(true);
    c.setWireOhms(out.id, wireOhms(300, 0.25));              // 21 Ω each way
    c.setWireOhms(back.id, wireOhms(300, 0.25));
    c.solve();
    // 24 · 115.2 / (115.2 + 42 + 0.05) = 17.6 V: holds (it was in) but would not pull in again
    expect(y.volts).toBeCloseTo(17.58, 1);
    expect(y.energized).toBe(true);
    c.setWireBroken(out.id, true);
    c.solve();
    c.setWireBroken(out.id, false);
    c.solve();
    expect(y.energized).toBe(false);
  });
});

describe('state snapshots', () => {
  it('getState / setState round-trip latched and user state', () => {
    const { c, psu } = rig();
    const dq = c.addDevice(new DoModule('dq'));
    const tx = c.addDevice(new Transmitter2Wire('tt', { pv: 30 }));
    c.connect('psu.L+', 'dq.L+');
    c.connect('psu.M', 'dq.M');
    dq.setOutput(2, true);
    c.solve();
    const saved = { psu: psu.getState(), dq: dq.getState(), tx: tx.getState() };
    expect(saved.psu).toEqual({ volts: 24, on: true, mode: 'cv', _tripped: false, _cause: null });
    expect(saved.dq).toMatchObject({ cmd: [false, false, true, false], _powered: true });

    const short = c.connect('psu.L+', 'psu.M');
    dq.setOutput(0, true);
    tx.pv = 99;
    tx.fault = 'high';
    c.solve();
    expect(psu.tripped).toBe(true);
    c.disconnect(short.id);
    psu.setState(saved.psu);
    dq.setState(saved.dq);
    tx.setState(saved.tx);
    c.solve();
    expect(psu.tripped).toBe(false);
    expect([dq.output(0), dq.output(2)]).toEqual([false, true]);
    expect([tx.pv, tx.fault]).toEqual([30, null]);
    (saved.dq.cmd as boolean[])[3] = true;                   // snapshots are copies
    expect(dq.output(3)).toBe(false);
  });
});

describe('zh-TW descriptions', () => {
  it('describes warnings for learners and merges short circuit with its consequence', () => {
    const { c } = rig();
    c.connect('psu.L+', 'psu.M');
    const sol = c.solve();
    const texts = describeWarnings(sol.warnings, (id) => (id === 'psu' ? '電源供應器 G1' : id));
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain('短路');
    expect(texts[0]).toContain('電源供應器 G1');
    expect(describeWarning({ code: 'do-overload', deviceId: 'dq', channel: 2, detail: '' })).toContain('Q2');
    expect(describeWarning({ code: 'my-own-code', deviceId: 'x', detail: 'custom detail' })).toBe('x：custom detail');
    expect(isFaultWarning(sol.warnings[0])).toBe(true);
    expect(isFaultWarning({ code: 'psu-current-limit', detail: '' })).toBe(false);
  });
});
