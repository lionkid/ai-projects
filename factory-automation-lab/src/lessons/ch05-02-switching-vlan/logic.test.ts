import { describe, expect, it } from 'vitest';
import {
  LearningProgress, TRUNK_TESTS, VLAN_TESTS, firstFrameExits, headerBytes, learnLab, mirrorLab, modbusSeen,
  parseVlanList, poll, runTest, trunkLab, vlanLab, type Lab, type LinkTest,
} from './logic';

const passes = (lab: Lab, tests: LinkTest[]): boolean[] => tests.map((t) => runTest(lab, t).pass);

describe('learning', () => {
  function ping(lab: Lab, a: string, b: string): number[] {
    const mark = lab.net.traceMark;
    lab.hosts[a].ping(lab.hosts[b].ip, { count: 1 });
    lab.net.runUntilIdle();
    return firstFrameExits(lab.net.traceSince(mark), 'sw1');
  }
  it('starts with a full table, floods after clearing, then uses one port', () => {
    const lab = learnLab();
    expect(lab.switches.sw1.macTable()).toHaveLength(4);
    expect(ping(lab, 'eng1', 'plc1')).toEqual([1]);
    lab.switches.sw1.clearMacTable();
    expect(ping(lab, 'eng1', 'plc1')).toEqual([1, 2, 3]);
    expect(lab.switches.sw1.macTable()).toHaveLength(2);
    expect(ping(lab, 'eng1', 'plc1')).toEqual([1]);
    expect(ping(lab, 'eng1', 'hmi1')).toEqual([1, 2, 3]);
  });
  it('needs both predictions, in order', () => {
    const p = new LearningProgress();
    p.record({ tableWasEmpty: false, ok: true, exits: 1, predicted: 1 });
    expect(p.directed).toBe(false);
    p.record({ tableWasEmpty: true, ok: true, exits: 3, predicted: 1 });
    p.record({ tableWasEmpty: true, ok: true, exits: 3, predicted: null });
    expect(p.flooded).toBe(false);
    p.record({ tableWasEmpty: true, ok: true, exits: 3, predicted: 3 });
    p.record({ tableWasEmpty: false, ok: true, exits: 1, predicted: 1 });
    expect(p.flooded && p.directed).toBe(true);
  });
});

describe('VLAN', () => {
  it('only passes when control and camera ports are separated', () => {
    const lab = vlanLab();
    expect(passes(lab, VLAN_TESTS)).toEqual([true, true, false]);
    const sw = lab.switches.sw1;
    [10, 10, 20, 20].forEach((v, i) => sw.setPortConfig(i + 1, { pvid: v }));
    expect(passes(lab, VLAN_TESTS)).toEqual([false, false, false]);
    [10, 20, 10, 20].forEach((v, i) => sw.setPortConfig(i + 1, { pvid: v }));
    expect(passes(lab, VLAN_TESTS)).toEqual([true, true, true]);
  });
});

describe('trunk', () => {
  const both = (lab: Lab, patch: Parameters<Lab['switches'][string]['setPortConfig']>[1]): void => {
    for (const s of Object.values(lab.switches)) s.setPortConfig(8, patch);
  };
  it('needs both VLANs on both ends', () => {
    const lab = trunkLab();
    expect(passes(lab, TRUNK_TESTS)).toEqual([false, false, true]);
    both(lab, { mode: 'access', pvid: 10 });
    expect(passes(lab, TRUNK_TESTS)).toEqual([true, false, true]);
    both(lab, { mode: 'trunk', allowed: [10], native: 1 });
    expect(passes(lab, TRUNK_TESTS)).toEqual([true, false, true]);
    lab.switches.sw1.setPortConfig(8, { allowed: [10, 20] });
    expect(passes(lab, TRUNK_TESTS)).toEqual([true, false, true]);
    lab.switches.sw2.setPortConfig(8, { allowed: [10, 20] });
    expect(passes(lab, TRUNK_TESTS)).toEqual([true, true, true]);
  });
  it('detects VLANs joined by mismatched access ports', () => {
    const lab = trunkLab();
    lab.switches.sw1.setPortConfig(8, { pvid: 20 });
    lab.switches.sw2.setPortConfig(8, { pvid: 10 });
    expect(passes(lab, TRUNK_TESTS)[2]).toBe(false);
  });
  it('parses VLAN lists', () => {
    expect(parseVlanList('20, 10')).toEqual([10, 20]);
    expect(parseVlanList('10,20-22')).toEqual([10, 20, 21, 22]);
    for (const bad of ['', '0', '4095', 'a', '20-10']) expect(parseVlanList(bad)).toBeNull();
  });
  it('shows the four bytes of the tag', () => {
    const f = { src: '02:00:00:00:00:01', dst: 'FF:FF:FF:FF:FF:FF', type: 'arp' };
    expect(headerBytes(f).bytes).toHaveLength(14);
    expect(headerBytes({ ...f, vlan: 20 }).bytes.slice(12)).toEqual([0x81, 0, 0, 20, 8, 6]);
  });
});

describe('mirroring', () => {
  const seen = (cfg: { source: number; destination: number; direction?: 'rx' | 'tx' | 'both' } | null): { request: boolean; response: boolean } => {
    const lab = mirrorLab();
    lab.switches.sw1.setMirror(cfg);
    expect(poll(lab, 1).ok).toBe(true);
    return modbusSeen(lab.hosts.eng1.capture.frames);
  };
  it('shows the conversation only for the right source, target and direction', () => {
    expect(seen(null)).toEqual({ request: false, response: false });
    expect(seen({ source: 4, destination: 7 })).toEqual({ request: false, response: false });
    expect(seen({ source: 2, destination: 4 })).toEqual({ request: false, response: false });
    expect(seen({ source: 2, destination: 7, direction: 'rx' })).toEqual({ request: false, response: true });
    expect(seen({ source: 2, destination: 7, direction: 'both' })).toEqual({ request: true, response: true });
    expect(seen({ source: 5, destination: 7, direction: 'both' })).toEqual({ request: true, response: true });
  });
  it('captures the ARP broadcast even without mirroring', () => {
    const lab = mirrorLab();
    poll(lab, 1);
    expect(lab.hosts.eng1.capture.frames.map((f) => f.type)).toEqual(['arp']);
  });
});
