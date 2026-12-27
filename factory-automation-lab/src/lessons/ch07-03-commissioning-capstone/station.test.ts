import { describe, expect, it } from 'vitest';
import { ld } from '@/sim/plc';
import {
  COUNT_TOPIC, REF_WIRES, Station, bottleOk, refProgram, startProgram, verifyProgram, verifyWiring, type Pair, type Stage,
} from './station';

const at = (stage: Stage): Station => { const s = new Station(); s.enter(stage); return s; };
const without = (i: number): Pair[] => REF_WIRES.filter((_, k) => k !== i);

describe('stage 1: wiring', () => {
  it('accepts the reference and daisy-chained equivalents', () => {
    expect(verifyWiring(REF_WIRES)).toBe(true);
    expect(verifyWiring([['G1.L+', 'B3.BN'], ['DI.COM', 'B3.BU'], ['B3.BK', 'DI.I0'], ['DQ.Q0', 'Y2.2'], ['Y2.1', 'B3.BU']])).toBe(true);
  });
  it('rejects every missing wire and typical mistakes', () => {
    expect(verifyWiring([])).toBe(false);
    for (let i = 0; i < REF_WIRES.length; i++) expect(verifyWiring(without(i)), `without ${REF_WIRES[i]}`).toBe(false);
    expect(verifyWiring([['G1.M', 'B3.BN'], ['G1.L+', 'B3.BU'], ...REF_WIRES.slice(2)])).toBe(false);   // reversed supply
    expect(verifyWiring([...without(3), ['G1.L+', 'Y2.1']])).toBe(false);                                // valve always on
    expect(verifyWiring([...without(2), ['B3.BK', 'DI.I1']])).toBe(false);                               // wrong input
  });
});

describe('stage 3: program', () => {
  it('judges programs by behaviour', () => {
    expect(verifyProgram(refProgram())).toBe(true);
    expect(verifyProgram(startProgram())).toBe(false);
  });
  it('sorts every third bottle on the real line, also after 30 bottles', () => {
    const s = at(3);
    s.setProgram(refProgram());
    s.keypadRun = true;
    s.run(110);
    expect(s.sortStreak).toBeGreaterThanOrEqual(30);
    expect(s.countOk).toBe(true);
    expect(s.bottles.filter((b) => b.fate).every(bottleOk)).toBe(true);
  });
  it('a level contact counts every scan, an unreset counter pushes once', () => {
    const s = at(3);
    const text = (c: string, r: string) => ld(`${c} => ADD InspectCount 1 InspectCount\nBottleAtCheck => CTU C3 3\nC3.Q => TP T1 400ms\nT1.Q => RejectValve\n${r} => R C3`);
    s.setProgram(text('BottleAtCheck', 'T1.Q')); s.keypadRun = true; s.run(30);
    expect(s.count).toBeGreaterThan(s.bottles.length * 5);
    s.setProgram(text('P(BottleAtCheck)', '?')); s.keypadRun = true; s.run(60);
    expect(s.bottles.filter((b) => b.fate === 'pushed').map((b) => b.n)).toEqual([3]);
  });
  it('depends on the wiring', () => {
    const s = at(4);
    s.setWires([]);
    s.applyReference(4); s.pressStart(); s.run(30);
    expect(s.bottles.length).toBeGreaterThan(5);
    expect(s.count).toBe(0);
  });
});

describe('stage 4: drive', () => {
  it('factory settings are silent, station 1 collides with TC1, wrong register is an exception', () => {
    const s = at(4);
    s.run(2);
    expect(s.poll.status).toBe('timeout');
    s.setComm({ baud: 19200, format: '8E1' }); s.setMaster({ unit: 1 }); s.run(2);
    expect(['crc-error', 'frame-error']).toContain(s.poll.status);
    s.setComm({ station: 3 }); s.setMaster({ unit: 3 }); s.run(2);
    expect(s.poll.streak).toBeGreaterThanOrEqual(5);
    expect(s.ctrlWrite).toMatchObject({ status: 'exception', exception: 2 });
  });
  it('only runs at 40 Hz with sources on fieldbus and the scaled reference', () => {
    const s = at(4);
    s.setComm({ station: 3, baud: 19200, format: '8E1' });
    s.setMaster({ ctrlAddr: 0x2000, refAddr: 0x2001, refRaw: 4000 });
    s.pressStart(); s.run(8);
    expect(s.vfd.state.outputHz).toBe(0);
    s.setDriveSource(true); s.setMaster({ refRaw: 40 }); s.run(8);
    expect(s.vfd.state.outputHz).toBeCloseTo(0.4, 1);
    s.setMaster({ refRaw: 4000 }); s.run(8);
    expect(s.atSpeedS).toBeGreaterThan(3);
    expect(s.speedHz).toBeCloseTo(40, 1);
    s.pressStop(); s.run(8);
    expect(s.vfd.state.outputHz).toBe(0);
  });
});

describe('stages 5 and 6: data path', () => {
  it('SCADA follows the count only with the right address and register', () => {
    const s = at(5);
    s.pressStart(); s.run(12);
    expect(s.scada.good).toBe(false);
    s.setPlcNet({ ip: '192.168.10.10' }); s.setScada({ ip: '192.168.10.10' }); s.run(8);
    expect(s.scada).toMatchObject({ good: true, value: 1 });
    expect(s.scadaMatches.length).toBeLessThan(3);
    s.setScada({ address: 9 }); s.run(1);
    expect(s.scada.good).toBe(false);
    s.setScada({ address: 10 }); s.run(8);
    expect(s.scadaMatches.length).toBeGreaterThanOrEqual(3);
    expect(s.scada.value).toBe(s.count);
  });
  it('a PLC at an unplanned address is readable by SCADA but not accepted, because EDGE1 cannot find it', () => {
    const s = at(5);
    s.pressStart();
    s.setPlcNet({ ip: '192.168.10.50' }); s.setScada({ ip: '192.168.10.50', address: 10 }); s.run(12);
    expect(s.scada.good).toBe(true);
    expect(s.plcAtPlannedIp).toBe(false);
    expect(s.stageOk(5)).toBe(false);
    s.setPlcNet({ ip: '192.168.10.10' }); s.setScada({ ip: '192.168.10.10' });
    expect(s.stageOk(5)).toBe(true);
  });
  it('names the network symptom that matches the cause', () => {
    const s = at(5);
    s.run(1);
    expect(s.scada.text).toContain('無法到達');       // other subnet, R1 has no route
    s.setScada({ ip: '192.168.10.10' }); s.run(1);
    expect(s.scada.text).toContain('找不到主機');     // own subnet, nobody has the address yet
  });
  it('the dashboard needs the right tag, topic and format', () => {
    const s = at(6);
    s.pressStart(); s.setPublish({ topic: COUNT_TOPIC }); s.run(15);
    expect(s.dashMatches.length).toBeLessThan(3);
    s.setPublish({ tag: 'InspectCount', format: 'raw' }); s.run(6);
    expect(s.dash.good).toBe(false);
    s.setPublish({ format: 'json' }); s.run(8);
    expect(s.dashMatches.length).toBeGreaterThanOrEqual(3);
  });
});

describe('stage 7: acceptance', () => {
  const run = (s: Station) => { s.startAcceptance(); for (let k = 0; k < 120 && s.acceptance.running; k++) s.run(1); return s.acceptance.result!; };
  it('passes with everything in place', () => {
    expect(run(at(7))).toMatchObject({ pass: true, bottles: 30, pushed: 10, plc: 30, plcReject: 10, scada: 30, dash: 30 });
  });
  it.each([['b3', '剔除'], ['rs485', '沒有動'], ['scada', 'SCADA1'], ['wan', '儀表板']] as const)('fault %s fails with its own reason', (k, text) => {
    const s = at(7);
    s.setFault(k, true);
    const r = run(s);
    expect(r.pass).toBe(false);
    expect(r.reason).toContain(text);
    s.clearFaults();
    expect(run(s).pass).toBe(true);
  });
});

describe('progress between stages', () => {
  it('fills in missing stages, keeps the learner\'s own work, hands automatic stages back', () => {
    const s = new Station();
    expect(s.enter(7)).toEqual([1, 3, 4, 5, 6]);
    s.enter(4);
    expect(s.stageOk(4)).toBe(false);
    s.applyReference(4);
    expect(s.enter(5)).toEqual([]);
    expect(s.enter(4)).toEqual([]);
    expect(s.stageOk(4)).toBe(true);
  });
});
