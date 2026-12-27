import { describe, expect, it } from 'vitest';
import { Circuit, type Device } from '@/sim/electrical';
import {
  CommPlant, DriveCase, FACTORY_UART, FuseEvidence, GuardStation, HalfSplit, InspectionLine, LOOSE_WIRE, OUTPUT_WIRES, PATH, RejectLogic, RunCounter,
  SENSOR_WIRES, ScadaScreen, outputDevices, sensorDevices, showNumber, type Wire,
} from './logic';

function circuit(devices: Record<string, Device>, wires: Wire[]): Circuit {
  const c = new Circuit();
  Object.values(devices).forEach((d) => c.addDevice(d));
  wires.forEach(([a, b, id]) => c.connect(a, b, id ? { id } : {}));
  return c;
}

describe('step 1: half split', () => {
  it('finds every possible break in three checks when halving', () => {
    for (let k = 1; k < PATH.length; k++) {
      const h = new HalfSplit(k);
      while (!h.found) h.check(h.middle);
      expect(h.hi).toBe(k);
      expect(h.checks).toBe(3);
    }
  });
});

describe('case 1: loose 0 V wire', () => {
  it('kills B3 only, and shows 0 V across the sensor but 24 V to the cabinet 0 V', () => {
    const d = sensorDevices();
    const c = circuit(d, SENSOR_WIRES);
    c.setWireBroken(LOOSE_WIRE, true);
    d.b1.detecting = d.b3.detecting = true;
    c.solve();
    expect([d.di.channelOn(0), d.di.channelOn(1)]).toEqual([false, true]);
    expect(Math.abs(c.solve({ meter: { a: 'B3.BN', b: 'B3.BU' } }).voltageBetween('B3.BN', 'B3.BU'))).toBeLessThan(1);
    expect(c.solve({ meter: { a: 'B3.BN', b: 'G1.M' } }).voltageBetween('B3.BN', 'G1.M')).toBeGreaterThan(23);
    c.setWireBroken(LOOSE_WIRE, false);
    c.solve();
    expect(d.di.channelOn(0)).toBe(true);
  });
  it('counts one edge per bottle', () => {
    const line = new InspectionLine(), n = new RunCounter();
    line.feed(3);
    for (let i = 0; i < 1000 && line.busy; i++) { line.step(0.03); n.scan(line.belt.sensor('B3').blocked, line.belt.sensor('B1').blocked); }
    expect([n.b1, n.b3]).toEqual([3, 3]);
  });
});

describe('case 2: blown fuse', () => {
  it('leaves Q0.0 and K1 working while Y2 stays dead; the meter tells the two fuses apart', () => {
    const d = outputDevices();
    const c = circuit(d, OUTPUT_WIRES);
    d.f2.blow();
    d.dq.setOutput(0, true);
    c.solve();
    expect([d.dq.conducting(0), d.k1.energized, d.y2.energized]).toEqual([true, true, false]);
    const ev = new FuseEvidence((a, b) => c.isWired(a, b));
    const measure = (a: string, b: string) => ev.record(a, b, c.solve({ meter: { a, b } }).voltageBetween(a, b));
    expect(ev.verdict('F2')).toBe('unknown');
    measure('F2.2', 'G1.M');
    expect(ev.verdict('F2')).toBe('unknown');                     // one side alone proves nothing
    measure('F2.1', 'G1.M');
    expect(ev.verdict('F2')).toBe('open');
    measure('F1.1', 'Y2.2'); measure('DQ.L+', 'G1.M');            // any point of the same net will do
    expect(ev.verdict('F1')).toBe('good');
    const ev2 = new FuseEvidence((a, b) => c.isWired(a, b));
    ev2.record('F2.1', 'F2.2', c.solve({ meter: { a: 'F2.1', b: 'F2.2' } }).voltageBetween('F2.1', 'F2.2'));
    expect(ev2.verdict('F2')).toBe('open');
    d.f2.replace();
    c.solve();
    expect(d.y2.energized).toBe(true);
    expect(d.f2.blown).toBe(false);
  });
  it('pushes the bad bottles only when the valve follows Q0.0', () => {
    const run = (valveWorks: boolean) => {
      const line = new InspectionLine(), plc = new RejectLogic();
      let pushed = 0, delivered = 0, was = false;
      line.feed(2, 'reject');
      for (let i = 0; i < 1500 && line.busy; i++) {
        const at = line.belt.sensor('B3').blocked;
        if (at && !was) plc.request();
        was = at;
        for (const e of line.step(0.02, plc.step(0.02) && valveWorks)) { if (e.type === 'pushed') pushed++; if (e.type === 'delivered') delivered++; }
      }
      return [pushed, delivered];
    };
    expect(run(true)).toEqual([2, 0]);
    expect(run(false)).toEqual([0, 2]);
  });
});

describe('case 3: interlock', () => {
  const start = (g: GuardStation, s = 4) => {
    g.startPressed = true; g.step(0.2); g.startPressed = false;
    for (let t = 0; t < s; t += 0.05) g.step(0.05);
  };
  it('does not start with the door ajar, and pushing the door does not help while the bottle is there', () => {
    const g = new GuardStation();
    start(g);
    expect(g.running).toBe(false);
    expect(g.removeObstacle()).toBe(false);
    g.pushDoor(); start(g);
    expect(g.running).toBe(false);
  });
  it('runs with a forced input but does not count as repaired', () => {
    const g = new GuardStation();
    g.force(true); start(g);
    expect([g.running, g.solved]).toEqual([true, false]);
  });
  it('is solved by clearing and closing the door', () => {
    const g = new GuardStation();
    g.openDoor(); expect(g.removeObstacle()).toBe(true); g.pushDoor();
    expect(g.solved).toBe(false);
    start(g);
    expect(g.solved).toBe(true);
  });
});

describe('case 4: drive trip', () => {
  const stop = (d: DriveCase) => {
    d.reset(); d.run = true;
    for (let i = 0; i < 1000 && d.vfd.state.status !== 'running'; i++) d.step(0.02);
    const n = d.stops.length;
    d.run = false;
    for (let i = 0; i < 2000 && d.stops.length === n; i++) d.step(0.02);
    for (let i = 0; i < 2000 && Math.abs(d.vfd.state.motorRpm) > 1; i++) d.step(0.02);
    return d.stops[d.stops.length - 1];
  };
  it('arrives tripped with OV in the log and trips again after a mere reset', () => {
    const d = new DriveCase();
    expect(d.vfd.state.fault).toBe('OV');
    expect(d.vfd.faultLog.map((f) => f.fault)).toEqual(['OV', 'OV', 'OV']);
    expect(stop(d).fault).toBe('OV');
  });
  it('needs two good stops with the longer ramp', () => {
    const d = new DriveCase();
    d.setParam('P13', 6);
    expect(stop(d).ok).toBe(true);
    expect(d.solved).toBe(false);
    expect(stop(d).ok).toBe(true);
    expect(d.solved).toBe(true);
  });
  it('coasting avoids the trip but misses the stopping time', () => {
    const d = new DriveCase();
    d.setParam('P14', 1);
    const r = stop(d);
    expect(r.fault).toBeNull();
    expect(r.ok).toBe(false);
  });
});

describe('case 5: communication', () => {
  const polls = (s: ScadaScreen, n: number) => { for (let i = 0; i < n; i++) s.poll(); };
  it('loses PM1 only; the gateway reports 0B and the network is fine', () => {
    const p = new CommPlant(FACTORY_UART), s = new ScadaScreen(p, ['V', 'A', 'kW', 'PV', 'Hz']);
    polls(s, 6);
    expect(s.tags.map((t) => s.readings.get(t.id)!.ok)).toEqual([false, false, false, true, true]);
    expect(s.readings.get('V')!.outcome.exceptionCode).toBe(0x0b);
    expect(s.solved).toBe(false);
    expect(p.ping('192.168.10.40').ok).toBe(true);
    expect(p.ping('192.168.10.77').ok).toBe(false);
  });
  it('is not solved by half the format or by changing the gateway instead', () => {
    const p = new CommPlant(FACTORY_UART), s = new ScadaScreen(p, ['V', 'A', 'kW', 'PV', 'Hz']);
    p.setUart('PM1', { baud: 19200 }); polls(s, 6);
    expect(s.solved).toBe(false);
    p.setUart('PM1', { baud: 9600 }); p.setUart('GW1', { baud: 9600, parity: 'N' }); polls(s, 6);
    expect(s.readings.get('V')!.ok).toBe(true);
    expect(s.readings.get('PV')!.ok).toBe(false);
    expect(s.solved).toBe(false);
    p.setUart('GW1', { baud: 19200, parity: 'E' }); p.setUart('PM1', { baud: 19200, parity: 'E' }); polls(s, 5);
    expect(s.solved).toBe(true);
    expect(p.onPlan).toBe(true);
  });
  it('reads everything with the whole bus moved to the factory format, but that is off plan', () => {
    const p = new CommPlant(FACTORY_UART), s = new ScadaScreen(p, ['V', 'A', 'kW', 'PV', 'Hz']);
    for (const id of ['GW1', 'TC1', 'VFD1'] as const) p.setUart(id, { baud: 9600, parity: 'N' });
    polls(s, 5);
    expect([s.solved, p.onPlan]).toEqual([true, false]);
  });
});

describe('case 6: data', () => {
  it('shows an absurd voltage with ABCD and the panel value with CDAB; a scale factor cannot hide it', () => {
    const p = new CommPlant(), s = new ScadaScreen(p, ['V', 'A', 'kW'], { V: { order: 'ABCD' } });
    for (let i = 0; i < 6; i++) { s.poll(); expect(s.readings.get('V')!.ok).toBe(false); }
    expect(Math.abs(s.readings.get('V')!.value!)).toBeLessThan(1e-3);
    expect([s.readings.get('A')!.ok, s.readings.get('kW')!.ok, s.solved]).toEqual([true, true, false]);
    const v = s.tags[0], r = s.readings.get('V')!;
    v.scale = r.truth / r.value!;
    for (let i = 0; i < 6; i++) s.poll();
    expect(s.solved).toBe(false);
    v.scale = 1; v.order = 'CDAB'; s.changed();
    for (let i = 0; i < 5; i++) s.poll();
    expect(s.solved).toBe(true);
    expect(s.readings.get('V')!.value).toBeCloseTo(220, -1);
    expect(showNumber(2.3e-38, 1)).toBe('2.3e−38');
  });
});
