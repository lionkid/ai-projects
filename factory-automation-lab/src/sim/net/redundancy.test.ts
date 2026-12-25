import { describe, it, expect } from 'vitest';
import {
  Network, Host, Switch, RECOVERY_PROFILES, rstpPathCost, isValidBridgePriority, computeSpanningTree, applySpanningTree, clearRedundancy,
  stpPort, findForwardingLoop, SpanningTreeProtocol, RingRedundancy, validateRing, ringStatus, simulateFailover, CyclicConnection,
} from './index';
import type { RingMembers } from './index';

/**
 * Three switches in a ring, one device on port 1 of each:
 *
 *   plc1 – sw1:7 ──ring1── 8:sw2 – rio1
 *          sw1:8 ──ring3── 7:sw3 – hmi1,   sw2:7 ──ring2── 8:sw3
 *
 * Bridge MAC addresses ascend with the switch number, so sw1 is root by default.
 */
function ring(o: { speed3?: number } = {}) {
  const net = new Network();
  const sw1 = net.addDevice(new Switch({ id: 'sw1', ports: 8 }));
  const sw2 = net.addDevice(new Switch({ id: 'sw2', ports: 8 }));
  const sw3 = net.addDevice(new Switch({ id: 'sw3', ports: 8 }));
  const plc = net.addDevice(new Host({ id: 'plc1', ip: '192.168.10.10', mask: '255.255.255.0' }));
  const rio = net.addDevice(new Host({ id: 'rio1', ip: '192.168.10.30', mask: '255.255.255.0' }));
  const hmi = net.addDevice(new Host({ id: 'hmi1', ip: '192.168.10.20', mask: '255.255.255.0' }));
  net.connect('sw1:1', 'plc1');
  net.connect('sw2:1', 'rio1');
  net.connect('sw3:1', 'hmi1');
  net.connect('sw1:7', 'sw2:8', { id: 'ring1' });
  net.connect('sw2:7', 'sw3:8', { id: 'ring2' });
  net.connect('sw3:7', 'sw1:8', { id: 'ring3', speedMbps: o.speed3 ?? 100 });
  return { net, sw1, sw2, sw3, plc, rio, hmi };
}

const MEMBERS: RingMembers = {
  sw1: { role: 'manager', ports: [7, 8] },
  sw2: { role: 'client', ports: [7, 8] },
  sw3: { role: 'client', ports: [7, 8] },
};

const roles = (tree: ReturnType<typeof computeSpanningTree>, id: string) =>
  Object.fromEntries(tree.bridges[id].ports.filter((p) => p.role !== 'disabled').map((p) => [p.port, p.role]));

describe('recovery times', () => {
  it('lists the figures of the common protocols', () => {
    expect(RECOVERY_PROFILES.stp).toMatchObject({ minMs: 30000, maxMs: 50000, typicalMs: 30000, guaranteed: false, topology: 'any' });
    expect(RECOVERY_PROFILES.rstp.minMs).toBeLessThan(1000);
    expect(RECOVERY_PROFILES.rstp.maxMs).toBeGreaterThanOrEqual(1000);
    expect(RECOVERY_PROFILES.rstp.maxMs).toBeLessThan(RECOVERY_PROFILES.stp.minMs);
    expect(RECOVERY_PROFILES.mrp).toMatchObject({ options: [500, 200, 30, 10], typicalMs: 200, maxMs: 500, guaranteed: true, topology: 'ring', standard: 'IEC 62439-2' });
    expect(RECOVERY_PROFILES['ring-proprietary']).toMatchObject({ minMs: 20, maxMs: 50, guaranteed: false });
    expect(RECOVERY_PROFILES.prp).toMatchObject({ minMs: 0, maxMs: 0, typicalMs: 0, standard: 'IEC 62439-3' });
    expect(RECOVERY_PROFILES.hsr).toMatchObject({ typicalMs: 0, topology: 'ring' });
    for (const p of Object.values(RECOVERY_PROFILES)) {
      expect(p.minMs).toBeLessThanOrEqual(p.typicalMs);
      expect(p.typicalMs).toBeLessThanOrEqual(p.maxMs);
      expect(p.note.length).toBeGreaterThan(20);
    }
  });

  it('gives the RSTP path costs of IEEE 802.1D-2004', () => {
    expect(rstpPathCost(10)).toBe(2000000);
    expect(rstpPathCost(100)).toBe(200000);
    expect(rstpPathCost(1000)).toBe(20000);
    expect(rstpPathCost(10000)).toBe(2000);
    expect(rstpPathCost(0)).toBe(200000000);
  });

  it('knows valid bridge priorities', () => {
    expect([0, 4096, 32768, 61440].every(isValidBridgePriority)).toBe(true);
    expect([-4096, 100, 32769, 65536, 4096.5].some(isValidBridgePriority)).toBe(false);
  });
});

describe('computeSpanningTree', () => {
  it('ring with default priorities: lowest MAC is root, the far link is cut', () => {
    const { net, sw1 } = ring();
    const tree = computeSpanningTree(net);
    expect(tree.root).toBe('sw1');
    expect(tree.roots).toEqual(['sw1']);
    expect(tree.converged).toBe(true);
    expect(tree.bridges.sw1).toMatchObject({ isRoot: true, rootPathCost: 0, rootPort: null, priority: 32768, bridgeId: `32768.${sw1.mac}` });
    // Both other switches reach the root directly over a 100 Mbit/s link.
    expect(tree.bridges.sw2).toMatchObject({ isRoot: false, root: 'sw1', rootPathCost: 200000, rootPort: 8 });
    expect(tree.bridges.sw3).toMatchObject({ root: 'sw1', rootPathCost: 200000, rootPort: 7 });
    expect(roles(tree, 'sw1')).toEqual({ 1: 'designated', 7: 'designated', 8: 'designated' });
    expect(roles(tree, 'sw2')).toEqual({ 1: 'designated', 7: 'designated', 8: 'root' });
    // On ring2 both ends are equally far from the root: the lower bridge ID (sw2) is designated.
    expect(roles(tree, 'sw3')).toEqual({ 1: 'designated', 7: 'root', 8: 'alternate' });
    expect(tree.blocked).toEqual([{ device: 'sw3', port: 8, linkId: 'ring2' }]);
    expect(stpPort(tree, 'sw3:8')).toEqual({ port: 8, role: 'alternate', state: 'blocking', cost: 200000, linkId: 'ring2', edge: false });
    expect(stpPort(tree, 'sw3:1')).toMatchObject({ role: 'designated', state: 'forwarding', edge: true });
    expect(stpPort(tree, 'sw3:2')).toMatchObject({ role: 'disabled', state: 'disabled', linkId: null });
    expect(stpPort(tree, 'nope:1')).toBeUndefined();
  });

  it('ring with a chosen root: the lowest priority wins, whatever the MAC address', () => {
    const { net } = ring();
    const tree = computeSpanningTree(net, { priorities: { sw2: 4096 } });
    expect(tree.root).toBe('sw2');
    expect(tree.bridges.sw2).toMatchObject({ isRoot: true, priority: 4096 });
    expect(tree.bridges.sw1).toMatchObject({ rootPort: 7, rootPathCost: 200000 });
    expect(tree.bridges.sw3).toMatchObject({ rootPort: 8, rootPathCost: 200000 });
    // ring3 joins sw1 and sw3, both one hop from the root: sw1 has the lower bridge ID.
    expect(tree.blocked).toEqual([{ device: 'sw3', port: 7, linkId: 'ring3' }]);
    expect(roles(tree, 'sw1')).toEqual({ 1: 'designated', 7: 'root', 8: 'designated' });
  });

  it('triangle with one slow link: two fast hops beat one slow hop', () => {
    // ring3 (sw3 – sw1) is 10 Mbit/s: cost 2 000 000 direct, 200 000 + 200 000 through sw2.
    const { net } = ring({ speed3: 10 });
    const tree = computeSpanningTree(net);
    expect(tree.root).toBe('sw1');
    expect(tree.bridges.sw3).toMatchObject({ rootPort: 8, rootPathCost: 400000 });
    expect(stpPort(tree, 'sw3:7')).toMatchObject({ role: 'alternate', cost: 2000000 });
    expect(tree.blocked).toEqual([{ device: 'sw3', port: 7, linkId: 'ring3' }]);
  });

  it('breaks ties between parallel links by the sender\'s port ID', () => {
    const net = new Network();
    net.addDevice(new Switch({ id: 'sw1', ports: 4 }));
    net.addDevice(new Switch({ id: 'sw2', ports: 4 }));
    net.connect('sw1:1', 'sw2:2', { id: 'A' });
    net.connect('sw1:2', 'sw2:1', { id: 'B' });
    // Same cost, same sender: the copy sent from sw1's port 1 wins, so sw2 uses port 2 as root port.
    const tree = computeSpanningTree(net);
    expect(tree.bridges.sw2.rootPort).toBe(2);
    expect(tree.blocked).toEqual([{ device: 'sw2', port: 1, linkId: 'B' }]);
    // A lower port priority on sw1's port 2 turns it round.
    const tuned = computeSpanningTree(net, { portPriorities: { 'sw1:2': 64 } });
    expect(tuned.bridges.sw2.rootPort).toBe(1);
    expect(tuned.blocked).toEqual([{ device: 'sw2', port: 2, linkId: 'A' }]);
    // And an explicit path cost beats both.
    const costly = computeSpanningTree(net, { pathCosts: { 'sw2:2': 400000 } });
    expect(costly.bridges.sw2).toMatchObject({ rootPort: 1, rootPathCost: 200000 });
    // 1 Gbit/s links cost 20 000.
    const fast = new Network();
    fast.addDevice(new Switch({ id: 'x' }));
    fast.addDevice(new Switch({ id: 'y' }));
    fast.connect('x:1', 'y:1', { speedMbps: 1000 });
    expect(computeSpanningTree(fast).bridges.y.rootPathCost).toBe(20000);
  });

  it('blocks the second port of a cable that loops back into the same switch', () => {
    const net = new Network();
    net.addDevice(new Switch({ id: 'sw', ports: 4 }));
    net.connect('sw:3', 'sw:4');
    const tree = computeSpanningTree(net);
    expect(roles(tree, 'sw')).toEqual({ 3: 'designated', 4: 'backup' });
    expect(tree.blocked).toEqual([{ device: 'sw', port: 4, linkId: 'L1' }]);
  });

  it('treats an unmanaged switch as part of the cable', () => {
    // sw1 and sw2 are joined directly and, a second time, through an unmanaged switch.
    const net = new Network();
    net.addDevice(new Switch({ id: 'sw1', ports: 4 }));
    net.addDevice(new Switch({ id: 'sw2', ports: 4 }));
    net.addDevice(new Switch({ id: 'mini', ports: 5, managed: false }));
    net.connect('sw1:1', 'mini:1');
    net.connect('sw2:1', 'mini:2');
    net.connect('sw1:2', 'sw2:2', { id: 'direct' });
    const tree = computeSpanningTree(net);
    expect(Object.keys(tree.bridges)).toEqual(['sw1', 'sw2']);
    expect(tree.bridges.sw2.rootPort).toBe(1);
    expect(tree.blocked).toEqual([{ device: 'sw2', port: 2, linkId: 'direct' }]);
    expect(findForwardingLoop(net)).not.toBeNull();
    applySpanningTree(net, tree);
    expect(findForwardingLoop(net)).toBeNull();
    expect(net.probeBroadcast('sw1').loop).toBe(false);
  });

  it('handles islands, switched-off bridges and an empty network', () => {
    const { net, sw2 } = ring();
    net.setLinkUp('ring1', false);
    net.setLinkUp('ring2', false);
    const split = computeSpanningTree(net);
    expect(split.roots).toEqual(['sw1', 'sw2']);
    expect(split.root).toBe('sw1');
    expect(split.bridges.sw2.isRoot).toBe(true);
    expect(split.blocked).toEqual([]);
    sw2.powered = false;
    expect(Object.keys(computeSpanningTree(net).bridges)).toEqual(['sw1', 'sw3']);
    expect(computeSpanningTree(new Network())).toEqual({ root: null, roots: [], bridges: {}, blocked: [], converged: true, iterations: 0 });
  });

  it('rejects an invalid priority', () => {
    const { net } = ring();
    expect(() => computeSpanningTree(net, { priorities: { sw1: 1000 } })).toThrow(RangeError);
  });

  it('converges on a longer chain of switches', () => {
    const net = new Network();
    const n = 12;
    for (let i = 1; i <= n; i++) net.addDevice(new Switch({ id: `s${i}`, ports: 4 }));
    for (let i = 1; i <= n; i++) net.connect(`s${i}:1`, `s${(i % n) + 1}:2`, { id: `r${i}` });
    const tree = computeSpanningTree(net, { priorities: { s7: 0 } });
    expect(tree.converged).toBe(true);
    expect(tree.root).toBe('s7');
    // In a ring of 12 the switch opposite the root (s1) is 6 hops away on either side.
    expect(tree.bridges.s1.rootPathCost).toBe(6 * 200000);
    expect(tree.blocked).toHaveLength(1);
  });
});

describe('applying a spanning tree', () => {
  it('opens the loop: broadcasts no longer circulate and traffic takes the remaining path', () => {
    const { net, sw3, plc, hmi } = ring();
    expect(findForwardingLoop(net)).toEqual(['ring1', 'ring2', 'ring3']);
    expect(net.probeBroadcast('plc1').loop).toBe(true);
    const tree = applySpanningTree(net);
    expect(sw3.portState(8)).toBe('blocking');
    expect(sw3.portState(7)).toBe('forwarding');
    expect(sw3.portState(2)).toBe('disabled');
    expect(findForwardingLoop(net)).toBeNull();
    expect(net.probeBroadcast('plc1')).toMatchObject({ loop: false, reached: ['hmi1', 'rio1'] });
    expect(tree.blocked).toHaveLength(1);
    const job = plc.ping(hmi.ip, { count: 1 });
    net.runUntilIdle();
    expect(job.results[0].status).toBe('reply');
    expect(net.stats.storm).toBe(false);
    // The copy of the broadcast that came round the long way died at the blocked port.
    expect(net.trace.find((e) => e.reason === 'port-blocked')).toMatchObject({ device: 'sw3', port: 8, kind: 'drop' });
  });

  it('switching redundancy off brings the loop back, and with the first broadcast the storm', () => {
    const { net, plc, hmi } = ring();
    applySpanningTree(net);
    clearRedundancy(net);
    expect(findForwardingLoop(net)).toHaveLength(3);
    const job = plc.ping(hmi.ip, { count: 1 });
    net.runUntilIdle();
    expect(net.stats.storm).toBe(true);
    expect(job.results[0].status).toBe('unreachable');
    // Applying the tree again ends it.
    applySpanningTree(net);
    expect(net.stats.storm).toBe(false);
  });
});

describe('SpanningTreeProtocol (live)', () => {
  it('reroutes after a link failure, one recovery time later', () => {
    const { net, sw3, plc, rio } = ring();
    const changes: number[] = [];
    const stp = new SpanningTreeProtocol(net, { onChange: (t) => changes.push(t.blocked.length) });
    expect(stp).toMatchObject({ protocol: 'rstp', recoveryMs: 1000, converging: false, enabled: true });
    expect(stp.tree.blocked).toEqual([{ device: 'sw3', port: 8, linkId: 'ring2' }]);
    expect(sw3.portState(8)).toBe('blocking');
    plc.ping(rio.ip, { count: 1 });
    net.runUntilIdle();

    // ring1 carries the traffic between plc1 and rio1. Cut it and ping right away.
    const t0 = net.timeMs;
    net.setLinkUp('ring1', false);
    expect(stp.converging).toBe(true);
    expect(stp.tree.blocked).toEqual([]);
    expect(sw3.portState(8)).toBe('blocking');
    const job = plc.ping(rio.ip, { count: 3, intervalMs: 600, timeoutMs: 500 });
    net.runUntilIdle();
    // Echoes at +0 and +600 ms are lost, the one at +1200 ms gets through.
    expect(job.results.map((r) => r.status)).toEqual(['timeout', 'timeout', 'reply']);
    expect(stp.converging).toBe(false);
    expect(stp.recoveries).toBe(1);
    expect(stp.lastChangeMs).toBe(t0);
    expect(sw3.portState(8)).toBe('forwarding');

    // Repair: the spare port blocks again at once and nothing is lost.
    net.setLinkUp('ring1', true);
    expect(sw3.portState(8)).toBe('blocking');
    expect(stp.converging).toBe(false);
    const after = plc.ping(rio.ip, { count: 2, intervalMs: 10 });
    net.runUntilIdle();
    expect(after.received).toBe(2);
    expect(net.stats.storm).toBe(false);
    expect(changes.length).toBeGreaterThanOrEqual(4);
  });

  it('classic STP takes 30 s for the same failure', () => {
    const { net, plc, rio } = ring();
    const stp = new SpanningTreeProtocol(net, { protocol: 'stp' });
    expect(stp.recoveryMs).toBe(30000);
    net.setLinkUp('ring1', false);
    const early = plc.ping(rio.ip, { count: 1 });
    net.run(29000);
    expect(early.results[0].status).not.toBe('reply');
    expect(stp.converging).toBe(true);
    net.run(30000);
    expect(stp.converging).toBe(false);
    const late = plc.ping(rio.ip, { count: 1 });
    net.runUntilIdle();
    expect(late.results[0].status).toBe('reply');
  });

  it('follows priority changes, can be switched off and on, and can be destroyed', () => {
    const { net, sw3 } = ring();
    const stp = new SpanningTreeProtocol(net, { recoveryMs: 0 });
    expect(stp.priority('sw2')).toBe(32768);
    stp.setPriority('sw2', 4096);
    expect(stp.priority('sw2')).toBe(4096);
    expect(stp.tree.root).toBe('sw2');
    expect(stp.tree.blocked).toEqual([{ device: 'sw3', port: 7, linkId: 'ring3' }]);
    expect([sw3.portState(7), sw3.portState(8)]).toEqual(['blocking', 'forwarding']);
    expect(() => stp.setPriority('sw2', 5)).toThrow(RangeError);

    stp.enabled = false;
    expect(net.probeBroadcast('plc1').loop).toBe(true);
    stp.enabled = true;
    expect(net.probeBroadcast('plc1').loop).toBe(false);
    expect(stp.reconverge(true).root).toBe('sw2');

    stp.destroy();
    net.setLinkUp('ring1', false);
    // Nobody recalculates any more: the blocked port stays blocked.
    expect(sw3.portState(7)).toBe('blocking');
  });
});

describe('ring redundancy', () => {
  it('validates configuration against the cabling', () => {
    const { net } = ring();
    expect(validateRing(net, MEMBERS)).toEqual([]);
    expect(ringStatus(net, MEMBERS)).toEqual({ valid: true, issues: [], closed: true, order: ['sw1', 'sw2', 'sw3'], links: ['ring1', 'ring2', 'ring3'], brokenLinks: [] });
    const codes = (m: RingMembers) => validateRing(net, m).map((i) => i.code);
    expect(codes({ ...MEMBERS, sw1: { role: 'client', ports: [7, 8] } })).toEqual(['no-manager']);
    expect(codes({ ...MEMBERS, sw3: { role: 'manager', ports: [7, 8] } })).toEqual(['multiple-managers']);
    expect(codes({ sw1: MEMBERS.sw1 })).toContain('too-few-members');
    expect(codes({ ...MEMBERS, sw9: { role: 'client', ports: [1, 2] } })).toContain('unknown-switch');
    expect(codes({ ...MEMBERS, plc1: { role: 'client', ports: [1, 2] } })).toContain('unknown-switch');
    expect(codes({ ...MEMBERS, sw2: { role: 'client', ports: [7, 7] } })).toContain('invalid-port');
    expect(codes({ ...MEMBERS, sw2: { role: 'client', ports: [7, 9] } })).toContain('invalid-port');
    // Port 6 of sw2 has no cable; its neighbour's ring port now leads to a port that is not a ring port.
    const wrongPort = validateRing(net, { ...MEMBERS, sw2: { role: 'client', ports: [7, 6] } });
    expect(wrongPort.map((i) => [i.code, i.device, i.port])).toEqual([
      ['port-leaves-ring', 'sw1', 7], ['port-not-connected', 'sw2', 6],
    ]);
    // Ring port cabled to an end device.
    expect(validateRing(net, { ...MEMBERS, sw2: { role: 'client', ports: [7, 1] } }).map((i) => [i.code, i.device, i.port])).toEqual([
      ['port-leaves-ring', 'sw1', 7], ['port-leaves-ring', 'sw2', 1],
    ]);
    // An unplugged ring cable is still cabling; the ring is merely open.
    net.setLinkUp('ring2', false);
    expect(ringStatus(net, MEMBERS)).toMatchObject({ valid: true, closed: false, brokenLinks: ['ring2'] });
    net.disconnect('ring2');
    expect(codes(MEMBERS)).toEqual(['port-not-connected', 'port-not-connected']);
  });

  it('rejects unmanaged members and cabling that forms two rings', () => {
    const net = new Network();
    for (const id of ['a', 'b', 'c', 'd']) net.addDevice(new Switch({ id, ports: 4 }));
    net.addDevice(new Switch({ id: 'u', ports: 4, managed: false }));
    net.connect('a:1', 'b:1');
    net.connect('a:2', 'b:2');
    net.connect('c:1', 'd:1');
    net.connect('c:2', 'd:2');
    const m: RingMembers = { a: { role: 'manager', ports: [1, 2] }, b: { role: 'client', ports: [1, 2] }, c: { role: 'client', ports: [1, 2] }, d: { role: 'client', ports: [1, 2] } };
    expect(validateRing(net, m).map((i) => i.code)).toEqual(['not-one-ring']);
    expect(ringStatus(net, m)).toMatchObject({ valid: false, order: [] });
    expect(validateRing(net, { ...m, u: { role: 'client', ports: [1, 2] } }).map((i) => i.code)).toContain('not-managed');
  });

  it('the manager blocks its second ring port while the ring is closed', () => {
    const { net, sw1, plc, hmi } = ring();
    const r = new RingRedundancy(net, { members: MEMBERS });
    expect(r).toMatchObject({ protocol: 'mrp', recoveryMs: 200, recovering: false, recoveries: 0, enabled: true });
    expect(r.status).toMatchObject({ valid: true, closed: true });
    expect(r.blocked).toEqual([{ device: 'sw1', port: 8 }]);
    expect(sw1.portState(8)).toBe('blocking');
    expect(findForwardingLoop(net)).toBeNull();
    const job = plc.ping(hmi.ip, { count: 1 });
    net.runUntilIdle();
    expect(job.results[0].status).toBe('reply');
    expect(net.stats.storm).toBe(false);
    expect(r.members).toEqual(MEMBERS);
  });

  it('opens that port when a ring link fails and blocks it again after the repair', () => {
    const { net, sw1, plc, rio } = ring();
    const seen: boolean[] = [];
    const r = new RingRedundancy(net, { members: MEMBERS, onChange: (x) => seen.push(x.status.closed) });
    plc.ping(rio.ip, { count: 1 });
    net.runUntilIdle();
    const t0 = net.timeMs;

    net.setLinkUp('ring1', false);
    expect(r.status).toMatchObject({ closed: false, brokenLinks: ['ring1'] });
    expect(r.recovering).toBe(true);
    expect(r.lastFailureMs).toBe(t0);
    expect(sw1.portState(8)).toBe('blocking');
    // During the 200 ms the detour is not open yet.
    const during = plc.ping(rio.ip, { count: 1, timeoutMs: 100 });
    net.run(t0 + 150);
    expect(during.results[0].status).toBe('timeout');
    expect(r.recovering).toBe(true);
    net.run(t0 + 200);
    expect(r.recovering).toBe(false);
    expect(r.recoveries).toBe(1);
    expect(r.lastRecoveredMs).toBe(t0 + 200);
    expect(r.blocked).toEqual([]);
    expect(sw1.portState(8)).toBe('forwarding');
    const after = plc.ping(rio.ip, { count: 1 });
    net.runUntilIdle();
    expect(after.results[0].status).toBe('reply');

    net.setLinkUp('ring1', true);
    expect(r.status.closed).toBe(true);
    expect(r.blocked).toEqual([{ device: 'sw1', port: 8 }]);
    const repaired = plc.ping(rio.ip, { count: 2, intervalMs: 5 });
    net.runUntilIdle();
    expect(repaired.received).toBe(2);
    expect(net.stats.storm).toBe(false);
    expect(seen).toContain(false);
    expect(seen[seen.length - 1]).toBe(true);
  });

  it('a failure of the standby link itself interrupts nothing', () => {
    const { net, plc, rio, hmi } = ring();
    const r = new RingRedundancy(net, { members: MEMBERS });
    // ring3 ends at the manager's blocked port.
    net.setLinkUp('ring3', false);
    expect(r.recovering).toBe(false);
    const a = plc.ping(rio.ip, { count: 1 });
    const b = plc.ping(hmi.ip, { count: 1 });
    net.runUntilIdle();
    expect([a.results[0].status, b.results[0].status]).toEqual(['reply', 'reply']);
    net.setLinkUp('ring3', true);
    expect(r.blocked).toEqual([{ device: 'sw1', port: 8 }]);
    expect(net.probeBroadcast('plc1').loop).toBe(false);
  });

  it('uses the recovery time of the chosen protocol or an explicit one', () => {
    const { net } = ring();
    expect(new RingRedundancy(net, { members: MEMBERS, protocol: 'ring-proprietary' }).recoveryMs).toBe(30);
    expect(new RingRedundancy(net, { members: MEMBERS, recoveryMs: 10 }).recoveryMs).toBe(10);
  });

  it('without a manager the ring is a loop; with two managers a stretch is cut off', () => {
    const { net, plc, hmi, rio } = ring();
    const r = new RingRedundancy(net, { members: { ...MEMBERS, sw1: { role: 'client', ports: [7, 8] } } });
    expect(r.status.issues.map((i) => i.code)).toEqual(['no-manager']);
    expect(r.blocked).toEqual([]);
    expect(net.probeBroadcast('plc1').loop).toBe(true);

    r.setMembers({ ...MEMBERS, sw3: { role: 'manager', ports: [7, 8] } });
    expect(r.status.issues.map((i) => i.code)).toEqual(['multiple-managers']);
    expect(r.blocked).toEqual([{ device: 'sw1', port: 8 }, { device: 'sw3', port: 8 }]);
    // sw3 hangs between the two blocked ports (ring3 at sw1, ring2 at sw3).
    const toHmi = plc.ping(hmi.ip, { count: 1 });
    const toRio = plc.ping(rio.ip, { count: 1 });
    net.runUntilIdle();
    expect([toHmi.results[0].status, toRio.results[0].status]).toEqual(['unreachable', 'reply']);

    r.setMembers(MEMBERS);
    expect(r.blocked).toEqual([{ device: 'sw1', port: 8 }]);
    r.enabled = false;
    expect(r.blocked).toEqual([]);
    expect(net.probeBroadcast('plc1').loop).toBe(true);
    r.enabled = true;
    expect(net.probeBroadcast('plc1').loop).toBe(false);
    r.destroy();
    net.setLinkUp('ring1', false);
    net.runUntilIdle();
    expect(r.blocked).toEqual([{ device: 'sw1', port: 8 }]);
  });
});

describe('simulateFailover', () => {
  const cyclic = { periodMs: 8, watchdogFactor: 3 };

  it('active link with a ring protocol: recovery time, lost cycles, watchdog', () => {
    const { net } = ring();
    new RingRedundancy(net, { members: MEMBERS });
    // 200 ms / 8 ms = 25 cycles lost; the 24 ms watchdog trips.
    expect(simulateFailover(net, { linkId: 'ring1', protocol: 'mrp', cyclic })).toEqual({
      recovered: true, standby: false, recoveryMs: 200, lostCycles: 25, watchdogMs: 24, watchdogTripped: true, minWatchdogFactor: 26,
    });
    expect(simulateFailover(net, { linkId: 'ring1', protocol: 'mrp', cyclic: { periodMs: 8, watchdogFactor: 26 } }).watchdogTripped).toBe(false);
    expect(simulateFailover(net, { linkId: 'ring1', protocol: 'rstp', cyclic })).toMatchObject({ recoveryMs: 1000, lostCycles: 125, watchdogTripped: true });
    expect(simulateFailover(net, { linkId: 'ring1', protocol: 'stp', cyclic })).toMatchObject({ recoveryMs: 30000, lostCycles: 3750 });
    expect(simulateFailover(net, { linkId: 'ring1', protocol: 'ring-proprietary', cyclic })).toMatchObject({ recoveryMs: 30, lostCycles: 4, watchdogTripped: true });
    // Seamless redundancy loses nothing.
    for (const protocol of ['prp', 'hsr'] as const) {
      expect(simulateFailover(net, { linkId: 'ring1', protocol, cyclic })).toMatchObject({ recoveryMs: 0, lostCycles: 0, watchdogTripped: false, minWatchdogFactor: 1 });
    }
  });

  it('MRP classes: a faster ring or a longer watchdog rides through', () => {
    const { net } = ring();
    new RingRedundancy(net, { members: MEMBERS });
    const at = (recoveryMs: number, periodMs: number, watchdogFactor: number) =>
      simulateFailover(net, { linkId: 'ring1', protocol: 'mrp', recoveryMs, cyclic: { periodMs, watchdogFactor } });
    // 10 ms ring, 4 ms cycle: ceil(2.5) = 3 cycles lost.
    expect(at(10, 4, 3)).toMatchObject({ lostCycles: 3, watchdogTripped: true, minWatchdogFactor: 4 });
    expect(at(10, 4, 4)).toMatchObject({ lostCycles: 3, watchdogTripped: false, watchdogMs: 16 });
    expect(at(30, 16, 3)).toMatchObject({ lostCycles: 2, watchdogTripped: false });
    expect(at(200, 128, 3)).toMatchObject({ lostCycles: 2, watchdogTripped: false, watchdogMs: 384 });
    expect(at(500, 128, 3)).toMatchObject({ lostCycles: 4, watchdogTripped: true });
    // Float noise must not add a cycle: 0.3 / 0.1 is 2.9999999999999996 in binary.
    expect(at(0.3, 0.1, 5).lostCycles).toBe(3);
  });

  it('standby link, single path, no protocol', () => {
    const { net } = ring();
    new RingRedundancy(net, { members: MEMBERS });
    // ring3 ends at the blocked port: it carries nothing.
    expect(simulateFailover(net, { linkId: 'ring3', protocol: 'mrp', cyclic })).toMatchObject({ recovered: true, standby: true, recoveryMs: 0, lostCycles: 0, watchdogTripped: false });
    // The access link of a device has no alternative.
    expect(simulateFailover(net, { linkId: 'L1', protocol: 'mrp', cyclic })).toEqual({
      recovered: false, standby: false, recoveryMs: Infinity, lostCycles: Infinity, watchdogMs: 24, watchdogTripped: true, minWatchdogFactor: Infinity,
    });
    expect(simulateFailover(net, { linkId: 'ring1', protocol: 'none', cyclic })).toMatchObject({ recovered: false, watchdogTripped: true });
    // With the ring already open, the remaining links are single points of failure.
    net.setLinkUp('ring2', false);
    net.runUntilIdle();
    expect(simulateFailover(net, { linkId: 'ring1', protocol: 'mrp', cyclic }).recovered).toBe(false);
    expect(() => simulateFailover(net, { linkId: 'nope', protocol: 'mrp', cyclic })).toThrow(/unknown link/);
    expect(() => simulateFailover(net, { linkId: 'ring1', protocol: 'mrp', cyclic: { periodMs: 0, watchdogFactor: 3 } })).toThrow(RangeError);
    expect(() => simulateFailover(net, { linkId: 'ring1', protocol: 'mrp', cyclic: { periodMs: 8, watchdogFactor: 0 } })).toThrow(RangeError);
  });

  it('agrees with the live simulation of ring and cyclic I/O', () => {
    const run = (watchdogFactor: number) => {
      const { net, plc, rio } = ring();
      new RingRedundancy(net, { members: MEMBERS });
      const io = new CyclicConnection(net, { controller: plc, device: rio, periodMs: 8, watchdogFactor, expected: { name: 'rio1', modules: [] } });
      io.start();
      net.runUntilIdle();
      net.runFor(500);
      const predicted = simulateFailover(net, { linkId: 'ring1', protocol: 'mrp', cyclic: { periodMs: 8, watchdogFactor } });
      net.setLinkUp('ring1', false);
      net.runFor(600);
      return { io, predicted };
    };
    const short = run(3);
    expect(short.predicted.watchdogTripped).toBe(true);
    expect(short.io.stats.watchdogTrips).toBe(1);
    const long = run(30);
    expect(long.predicted.watchdogTripped).toBe(false);
    expect(long.io.stats.watchdogTrips).toBe(0);
    expect(long.io.state).toBe('running');
    // About 200 ms / 8 ms cycles went missing on each side.
    expect(long.io.stats.lost.controller).toBeGreaterThanOrEqual(24);
    expect(long.io.stats.lost.controller).toBeLessThanOrEqual(26);
  });
});
