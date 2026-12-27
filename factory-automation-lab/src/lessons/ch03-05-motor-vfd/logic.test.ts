import { describe, expect, it } from 'vitest';
import { AoModule, Circuit, DoModule, PowerSupply } from '@/sim/electrical';
import { constantTorqueLoad, DolStarter, Vfd } from '@/sim/process';
import { CW, decodeCommand, encodeStatus, hex4, StopMonitor, SW, syncRpm, VfdIo } from './logic';

const load = () => constantTorqueLoad(0.6, 0.03);

function stopTest(decelS: number, brake = false) {
  const vfd = new Vfd({ load: load(), params: { controlSource: 'terminal', referenceSource: 'keypad', accelS: 3, decelS, brakingResistor: brake } });
  const mon = new StopMonitor();
  const run = (on: boolean, secs: number) => {
    for (let t = 0; t < secs; t += 0.02) { const p = vfd.state.outputHz; mon.step(on, p, vfd.step({ runFwd: on, keypadRef: 60 }, 0.02), 0.02); }
  };
  run(true, 5); run(false, 16);
  return { mon, vfd };
}

describe('lesson numbers', () => {
  it('synchronous speed', () => { expect(syncRpm(60)).toBe(1800); expect(syncRpm(45)).toBe(1350); });
  it('DOL start draws about 6.5 x rated, the drive less than rated', () => {
    const dol = new DolStarter({ load: load() });
    let peak = 0, up = 0;
    for (let t = 0; t < 3; t += 0.01) { dol.step({ run: true }, 0.01); peak = Math.max(peak, dol.amps); if (!up && dol.status === 'running') up = t; }
    expect(peak / 3.4).toBeGreaterThan(6.2); expect(peak / 3.4).toBeLessThan(6.8);
    expect(up).toBeGreaterThan(0.2); expect(up).toBeLessThan(1.5);
    const vfd = new Vfd({ load: load(), params: { controlSource: 'terminal', referenceSource: 'keypad', accelS: 4 } });
    let p2 = 0;
    for (let t = 0; t < 6; t += 0.01) p2 = Math.max(p2, vfd.step({ runFwd: true, keypadRef: 60 }, 0.01).amps);
    expect(p2).toBeLessThan(3.4); expect(vfd.state.status).toBe('running');
  });
  it('stop tests', () => {
    expect(stopTest(10).mon.last).toMatchObject({ ok: true });
    expect(stopTest(10).mon.last!.seconds).toBeGreaterThan(6.2);
    const five = stopTest(5).mon.last!;
    expect(five.ok).toBe(true); expect(five.seconds).toBeLessThan(6);
    expect(stopTest(0.5).mon.last).toMatchObject({ ok: false, fault: 'OV' });
    expect(stopTest(2).mon.last).toMatchObject({ ok: false, fault: 'OV' });
    expect(stopTest(2, true).mon.last).toMatchObject({ ok: true });
    expect(stopTest(0.5, true).mon.last).toMatchObject({ ok: false, fault: 'OV' });
  });
});

describe('VfdIo on the bench', () => {
  function bench(wires: [string, string][]) {
    const c = new Circuit();
    const dq = new DoModule('DQ', { channels: 2 }), aq = new AoModule('AQ'), u = new VfdIo('VFD1');
    for (const d of [new PowerSupply('G1'), dq, aq, u]) c.addDevice(d);
    for (const [a, b] of [['G1.L+', 'DQ.L+'], ['G1.M', 'DQ.M'], ...wires]) c.connect(a, b);
    return { u, set(q: boolean, v: number) { dq.setOutput(0, q); aq.setVolts(0, v); c.solve(); } };
  }
  const good: [string, string][] = [['DQ.Q0', 'VFD1.FWD'], ['G1.M', 'VFD1.COM'], ['AQ.AO0+', 'VFD1.AI1'], ['AQ.AO0-', 'VFD1.ACM']];
  it('reads Q0 and AO0 when all four wires are there', () => {
    const b = bench(good);
    b.set(true, 7.5); expect(b.u.fwd).toBe(true); expect(b.u.volts).toBeCloseTo(7.5, 2);
    b.set(false, 2); expect(b.u.fwd).toBe(false); expect(b.u.volts).toBeCloseTo(2, 2);
  });
  it('needs both commons', () => {
    const a = bench(good.filter((w) => w[1] !== 'VFD1.COM')); a.set(true, 7.5); expect(a.u.fwd).toBe(false);
    const b = bench(good.filter((w) => w[1] !== 'VFD1.ACM')); b.set(true, 7.5); expect(b.u.volts).toBeLessThan(0.5);
  });
});

describe('register map', () => {
  it('drives the inverter over the fieldbus', () => {
    const vfd = new Vfd({ load: load(), params: { controlSource: 'fieldbus', referenceSource: 'fieldbus', accelS: 3 } });
    for (let t = 0; t < 5; t += 0.02) vfd.step(decodeCommand(CW.run | CW.reverse, 4500), 0.02);
    const r = encodeStatus(vfd.state);
    expect(r.output).toBe(4500);
    expect(r.status).toBe(SW.running | SW.reverse | SW.atSpeed);
    expect(hex4(4500)).toBe('0x1194');
  });
});
