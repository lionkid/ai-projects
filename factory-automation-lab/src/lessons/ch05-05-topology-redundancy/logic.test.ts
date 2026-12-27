import { describe, expect, it } from 'vitest';
import {
  RingLab, buildPlant, cycleStrip, formatMs, logPosition, probeReachability, protocolsUnderstood, runCutTest, showsCharacteristic,
} from './logic';
import type { TestProtocol } from './logic';

const test = (protocol: TestProtocol, recoveryMs: number, periodMs = 16, watchdogFactor = 3) => runCutTest({ protocol, recoveryMs, periodMs, watchdogFactor });

describe('topologies', () => {
  const cut = (kind: 'star' | 'line' | 'ring', ...ids: string[]) => {
    const plant = buildPlant(kind);
    for (const id of ids) plant.net.setLinkUp(id, false);
    const reach = probeReachability(plant);
    return { groups: reach.groups, shown: showsCharacteristic(plant, reach) };
  };
  it('shows who is cut off by one broken cable', () => {
    expect(cut('star', 'R')).toEqual({ groups: [['plc1', 'hmi1'], ['rio1']], shown: true });
    expect(cut('line', 'A')).toEqual({ groups: [['plc1'], ['rio1', 'hmi1']], shown: true });
    expect(cut('ring', 'A')).toEqual({ groups: [['plc1', 'rio1', 'hmi1']], shown: true });
  });
  it('does not count an undamaged network, a device cable or a double fault', () => {
    expect(cut('star').shown).toBe(false);
    expect(cut('line', 'P').shown).toBe(false);
    expect(cut('ring', 'P').shown).toBe(false);
    expect(cut('ring', 'A', 'B').shown).toBe(false);
  });
  it('a dead centre takes the whole star down', () => {
    const plant = buildPlant('star');
    plant.switches[0].powered = false;
    expect(probeReachability(plant).groups).toHaveLength(3);
  });
});

describe('RingLab', () => {
  it('a loop is quiet until the first broadcast, then storms and kills the I/O', () => {
    const lab = new RingLab({ closed: false });
    expect(lab.setCable('C', true).after).toMatchObject({ loop: true, storm: false, ioRunning: true });
    const p = lab.pingTest();
    expect(p.job.ok).toBe(false);
    expect(p.status).toMatchObject({ storm: true, ioRunning: false });
    expect(p.status.stormCopies).toBeGreaterThan(100);
    expect(lab.stormCleared).toBe(false);
    expect(lab.setCable('C', false).after).toMatchObject({ storm: false, ioRunning: true });
    expect(lab.stormCleared).toBe(false);
    expect(lab.pingTest().job.ok).toBe(true);
    expect(lab.stormCleared).toBe(true);
  });
  it('a ping without a storm before it does not count as recovery', () => {
    const lab = new RingLab({ closed: false });
    lab.pingTest();
    expect(lab.stormCleared).toBe(false);
    expect(lab.verified).toBe(false);
  });
  it.each(['mrp', 'rstp'] as const)('%s: one blocked port, no storm; the cut path is replaced', (protocol) => {
    const lab = new RingLab({ protocol });
    expect(lab.status().blocked).toHaveLength(1);
    expect(lab.pingTest().job.ok).toBe(true);
    expect(lab.verified).toBe(true);
    expect(lab.failoverVerified).toBe(false);
    const r = lab.setCable('A', false);
    expect(r.switched).toBe(true);
    expect(r.after.path).toEqual(['P', 'C', 'B', 'R']);
    expect(r.events.map((e) => e.type)).toEqual(['io-lost', 'recovered', 'io-back']);
    expect(r.events[1].tMs).toBeCloseTo(protocol === 'mrp' ? 200 : 1000, 0);
    lab.pingTest();
    expect(lab.failoverVerified).toBe(true);
  });
  it('cutting the standby cable is silent for the I/O, but opens the fault contact', () => {
    const lab = new RingLab({ protocol: 'mrp' });
    expect(lab.faultContactClosed).toBe(true);
    const r = lab.setCable('C', false);
    expect(r).toMatchObject({ standby: true, switched: false, events: [] });
    lab.pingTest();
    expect(lab.failoverVerified).toBe(false);
    expect(lab.faultContactClosed).toBe(false);
  });
  it('the lowest MAC address wins the root election', () => {
    const lab = new RingLab({ protocol: 'rstp' });
    expect(lab.status().root).toBe('sw1');
    const macs = lab.bridges().map((b) => b.mac).sort();
    expect(lab.bridges().find((b) => b.isRoot)?.mac).toBe(macs[0]);
  });
});

describe('recovery against the watchdog (16 ms × 3 = 48 ms)', () => {
  it.each<[TestProtocol, number, boolean]>([
    ['stp', 30000, false], ['rstp', 1000, false], ['mrp', 500, false], ['mrp', 200, false], ['mrp', 30, true], ['mrp', 10, true],
    ['ring-proprietary', 20, true], ['ring-proprietary', 30, true], ['ring-proprietary', 50, false], ['prp-hsr', 0, true],
  ])('%s with %i ms: survives = %s', (p, ms, survives) => {
    const r = test(p, ms);
    expect(r.watchdogMs).toBe(48);
    expect(r.survives).toBe(survives);
    expect(r.recoveredAtMs).toBeCloseTo(ms, 0);
  });
  it('a relaxed watchdog lets a slower protocol pass', () => {
    expect(test('mrp', 200, 64, 6).survives).toBe(true);
  });
  it('the figures of the quiz: 8 ms × 6', () => {
    expect(test('mrp', 30, 8, 6)).toMatchObject({ survives: true, worstCase: { lostCycles: 4 } });
    expect(test('ring-proprietary', 50, 8, 6)).toMatchObject({ survives: false, worstCase: { lostCycles: 7 } });
  });
  it('the task needs one failure and one survivor, both predicted, at the given timing', () => {
    const j = (protocol: TestProtocol, recoveryMs: number, expectedToSurvive: boolean, periodMs = 16) => {
      const r = test(protocol, recoveryMs, periodMs);
      return { input: r.input, survives: r.survives, expectedToSurvive };
    };
    expect(protocolsUnderstood([j('mrp', 200, false), j('mrp', 30, true)])).toBe(true);
    expect(protocolsUnderstood([j('mrp', 200, true), j('mrp', 30, true)])).toBe(false);
    expect(protocolsUnderstood([j('mrp', 30, true)])).toBe(false);
    expect(protocolsUnderstood([j('mrp', 200, false), j('mrp', 30, true, 32)])).toBe(false);
  });
  it('draws the cycles after the cut', () => {
    expect(cycleStrip(test('mrp', 30), 5)).toEqual(['lost', 'lost', 'ok', 'ok', 'ok']);
    expect(cycleStrip(test('mrp', 200), 5)).toEqual(['lost', 'lost', 'trip', 'down', 'down']);
    expect(cycleStrip(test('prp-hsr', 0), 2)).toEqual(['ok', 'ok']);
  });
  it('formats and places times', () => {
    expect([formatMs(48), formatMs(1052.6), formatMs(30000)]).toEqual(['48 ms', '1.1 s', '30 s']);
    expect(logPosition(0)).toBe(0);
    expect(logPosition(1000)).toBeCloseTo(0.6);
    expect(logPosition(1e6)).toBe(1);
  });
});
