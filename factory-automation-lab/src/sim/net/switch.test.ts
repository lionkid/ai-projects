import { describe, it, expect } from 'vitest';
import { Network, Host, Switch, isMovement } from './index';
import type { TraceEvent } from './index';

const host = (net: Network, id: string, last: number) => net.addDevice(new Host({ id, ip: `192.168.10.${last}`, mask: '255.255.255.0' }));

/** Four hosts a–d (192.168.10.1–4, MAC …01–…04) on ports 1–4 of one switch. */
function star(managed = true) {
  const net = new Network();
  const a = host(net, 'a', 1);
  const b = host(net, 'b', 2);
  const c = host(net, 'c', 3);
  const d = host(net, 'd', 4);
  const sw = net.addDevice(new Switch({ id: 'sw', ports: 8, managed }));
  for (const [i, h] of [a, b, c, d].entries()) net.connect(`sw:${i + 1}`, h.id);
  net.clearTrace();
  return { net, a, b, c, d, sw };
}

/** Two switches joined by `s1:8 – s2:8` (link TRUNK); a, c on s1 ports 1, 2; b, d on s2 ports 1, 2. */
function twoSwitches() {
  const net = new Network();
  const a = host(net, 'a', 1);
  const b = host(net, 'b', 2);
  const c = host(net, 'c', 3);
  const d = host(net, 'd', 4);
  const s1 = net.addDevice(new Switch({ id: 's1', ports: 8 }));
  const s2 = net.addDevice(new Switch({ id: 's2', ports: 8 }));
  net.connect('s1:1', 'a');
  net.connect('s1:2', 'c');
  net.connect('s2:1', 'b');
  net.connect('s2:2', 'd');
  net.connect('s1:8', 's2:8', { id: 'TRUNK' });
  return { net, a, b, c, d, s1, s2 };
}

const ping1 = (net: Network, from: Host, to: Host) => {
  const job = from.ping(to.ip, { count: 1 });
  net.runUntilIdle();
  return job.results[0].status;
};
const ports = (t: TraceEvent[], kind: string, device = 'sw') => t.filter((e) => e.kind === kind && e.device === device).map((e) => e.port);

describe('MAC learning', () => {
  it('floods the first frame to an unknown address, then forwards to one port only', () => {
    const { net, a, b, sw } = star();
    // Static ARP entries, so that the very first frame is a unicast to an address the switch has not seen.
    a.setStaticArp(b.ip, b.mac);
    b.setStaticArp(a.ip, a.mac);
    expect(sw.macTable()).toEqual([]);
    expect(ping1(net, a, b)).toBe('reply');

    const request = net.trace.filter((e) => e.summary.startsWith('ICMP echo request'));
    const reply = net.trace.filter((e) => e.summary.startsWith('ICMP echo reply'));
    expect(ports(request, 'flood')).toEqual([2, 3, 4]);
    expect(ports(request, 'forward')).toEqual([]);
    expect(ports(reply, 'flood')).toEqual([]);
    expect(ports(reply, 'forward')).toEqual([1]);
    expect(net.trace.filter((e) => e.kind === 'learn').map((e) => [e.port, e.info?.mac, e.vlan])).toEqual([[1, a.mac, 1], [2, b.mac, 1]]);
    // The bystanders received the flooded copy and ignored it.
    expect(net.trace.filter((e) => e.reason === 'not-my-mac').map((e) => e.device)).toEqual(['c', 'd']);
    // Learned at 0.1 ms and 0.3 ms, read at 0.4 ms.
    expect(sw.macTable()).toEqual([
      { mac: a.mac, port: 1, vlan: 1, ageS: 0.0003 },
      { mac: b.mac, port: 2, vlan: 1, ageS: 0.0001 },
    ]);
    expect(sw.lookup(b.mac)).toBe(2);
    expect(sw.lookup(a.mac, 1)).toBe(1);
    expect(sw.lookup('02:00:00:00:00:99')).toBeNull();
    expect([1, 2, 3, 4].map((p) => sw.counters(p))).toEqual([
      { rx: 1, tx: 1, drops: 0 }, { rx: 1, tx: 1, drops: 0 }, { rx: 0, tx: 1, drops: 0 }, { rx: 0, tx: 1, drops: 0 },
    ]);

    net.clearTrace();
    expect(ping1(net, a, b)).toBe('reply');
    expect(net.trace.filter(isMovement).map((e) => `${e.kind} ${e.device}:${e.port}`)).toEqual(['send a:1', 'forward sw:2', 'send b:1', 'forward sw:1']);
  });

  it('never sends a frame back out of the port it came in on', () => {
    const { net, a } = star();
    a.announce();
    net.runUntilIdle();
    expect(ports(net.trace, 'flood')).toEqual([2, 3, 4]);
    expect(net.trace.filter((e) => e.kind === 'receive' && e.device === 'a')).toHaveLength(0);
  });

  it('ages entries out and can be cleared', () => {
    const { net, a, b, sw } = star();
    ping1(net, a, b);
    expect(sw.macTable().map((e) => e.port)).toEqual([1, 2]);
    net.run(299000);
    expect(sw.macTable()).toHaveLength(2);
    expect(sw.macTable()[0].ageS).toBeCloseTo(299, 1);
    // IEEE 802.1D default ageing time: 300 s.
    net.run(301000);
    expect(sw.macTable()).toEqual([]);
    expect(sw.lookup(a.mac)).toBeNull();
    ping1(net, a, b);
    expect(sw.macTable()).toHaveLength(2);
    sw.clearMacTable(1);
    expect(sw.macTable().map((e) => e.port)).toEqual([2]);
    sw.clearMacTable();
    expect(sw.macTable()).toEqual([]);
    const quick = net.addDevice(new Switch({ id: 'quick', agingMs: 1000 }));
    expect(quick.agingMs).toBe(1000);
  });

  it('forgets the addresses of a port whose link goes down and notices a moved device', () => {
    const { net, a, b, sw } = star();
    ping1(net, a, b);
    net.setLinkUp('L2', false);
    expect(sw.macTable().map((e) => e.port)).toEqual([1]);
    // B is replugged into port 6: its next frame moves the entry.
    net.disconnect('L2');
    net.connect('sw:6', 'b');
    ping1(net, a, b);
    expect(sw.lookup(b.mac)).toBe(6);
    expect(sw.macMoves).toBe(0);
    // The same MAC address appearing on another port while the old entry is alive counts as a move.
    const twin = net.addDevice(new Host({ id: 'twin', ip: '192.168.10.9', mask: '255.255.255.0', mac: a.mac }));
    net.connect('sw:7', 'twin');
    twin.announce();
    net.runUntilIdle();
    expect(sw.lookup(a.mac)).toBe(7);
    expect(sw.macMoves).toBe(1);
    expect(net.trace.filter((e) => e.kind === 'learn').pop()?.info).toEqual({ mac: a.mac, movedFrom: 1 });
    sw.resetCounters();
    expect(sw.macMoves).toBe(0);
    expect(sw.counters(1)).toEqual({ rx: 0, tx: 0, drops: 0 });
  });

  it('filters a frame whose destination lives on the ingress port', () => {
    // Two hosts behind an unmanaged switch that hangs on port 1 of the managed one.
    const net = new Network();
    const a = host(net, 'a', 1);
    const b = host(net, 'b', 2);
    const sw = net.addDevice(new Switch({ id: 'sw', ports: 4 }));
    net.addDevice(new Switch({ id: 'mini', ports: 5, managed: false }));
    net.connect('mini:1', 'a');
    net.connect('mini:2', 'b');
    net.connect('mini:5', 'sw:1');
    b.announce();
    net.runUntilIdle();
    a.setStaticArp(b.ip, b.mac);
    net.clearTrace();
    // "mini" has learned B from the announcement, "sw" too (on port 1): make mini forget, so that it floods.
    net.device<Switch>('mini')!.clearMacTable();
    a.ping(b.ip, { count: 1 });
    net.runUntilIdle();
    expect(net.trace.find((e) => e.device === 'sw' && e.kind === 'ignore')).toMatchObject({ reason: 'same-port', port: 1 });
  });
});

describe('VLANs', () => {
  it('isolates access ports of different VLANs on one switch', () => {
    const { net, a, b, c, d, sw } = star();
    sw.setPortConfig(1, { mode: 'access', pvid: 10 });
    sw.setPortConfig(2, { pvid: 10 });
    sw.setPortConfig(3, { pvid: 20 });
    sw.setPortConfig(4, { pvid: 20 });
    expect(sw.portConfig(1)).toEqual({ enabled: true, mode: 'access', pvid: 10, allowed: 'all', native: 1 });
    expect(sw.vlans()).toEqual([1, 10, 20]);
    expect(sw.vlanMembers(10)).toEqual([{ port: 1, tagged: false }, { port: 2, tagged: false }]);
    expect(ping1(net, a, b)).toBe('reply');
    expect(ping1(net, c, d)).toBe('reply');
    // Same IP subnet, different VLAN: the ARP request never gets there.
    expect(ping1(net, a, c)).toBe('unreachable');
    expect(net.probeBroadcast('a').reached).toEqual(['b']);
    expect(net.probeBroadcast('c').reached).toEqual(['d']);
    expect(net.probeBroadcast('sw', { vlan: 20 }).reached).toEqual(['c', 'd']);
    expect(sw.macTable(10).map((e) => [e.mac, e.port, e.vlan])).toEqual([[a.mac, 1, 10], [b.mac, 2, 10]]);
    expect(sw.macTable(20).map((e) => e.port)).toEqual([3, 4]);
    expect(sw.macTable(1)).toEqual([]);
    expect(sw.lookup(a.mac, 10)).toBe(1);
    expect(sw.lookup(a.mac, 20)).toBeNull();
  });

  it('carries several VLANs over a trunk, tagged on the trunk and untagged at the hosts', () => {
    const { net, a, b, c, d, s1, s2 } = twoSwitches();
    for (const s of [s1, s2]) {
      s.setPortConfig(1, { mode: 'access', pvid: 10 });
      s.setPortConfig(2, { mode: 'access', pvid: 20 });
      s.setPortConfig(8, { mode: 'trunk', allowed: [10, 20], native: 1 });
    }
    expect(s1.vlanMembers(10)).toEqual([{ port: 1, tagged: false }, { port: 8, tagged: true }]);
    net.clearTrace();
    expect(ping1(net, a, b)).toBe('reply');
    const onTrunk = net.trace.filter((e) => e.linkId === 'TRUNK' && isMovement(e));
    expect(onTrunk.length).toBeGreaterThan(0);
    expect(onTrunk.every((e) => e.frame?.vlan === 10)).toBe(true);
    // A tag adds 4 bytes: 64-byte ARP frames become 68, 74-byte echoes 78.
    expect(onTrunk.map((e) => e.frame?.bytes)).toEqual([68, 68, 78, 78]);
    const atHosts = net.trace.filter((e) => e.kind === 'receive' && (e.device === 'a' || e.device === 'b'));
    expect(atHosts.every((e) => e.frame?.vlan === undefined)).toBe(true);
    expect(atHosts.map((e) => e.frame?.bytes)).toEqual([64, 64, 74, 74]);
    expect(ping1(net, c, d)).toBe('reply');
    expect(ping1(net, a, d)).toBe('unreachable');
    expect(net.probeBroadcast('a').reached).toEqual(['b']);
    expect(s2.macTable(10).map((e) => [e.mac, e.port])).toEqual([[b.mac, 1], [a.mac, 8]]);
  });

  it('drops a VLAN that the trunk does not allow', () => {
    const { net, a, b, c, d, s1, s2 } = twoSwitches();
    for (const s of [s1, s2]) {
      s.setPortConfig(1, { pvid: 10 });
      s.setPortConfig(2, { pvid: 20 });
    }
    s1.setPortConfig(8, { mode: 'trunk', allowed: [10, 20] });
    s2.setPortConfig(8, { mode: 'trunk', allowed: [10] });
    net.clearTrace();
    expect(ping1(net, a, b)).toBe('reply');
    expect(ping1(net, c, d)).toBe('unreachable');
    expect(net.trace.find((e) => e.kind === 'drop' && e.device === 's2')).toMatchObject({ port: 8, reason: 'vlan-mismatch', info: { mode: 'trunk', tag: 20 } });
    expect(s2.counters(8).drops).toBe(1);
    // In the other direction S2 does not even send VLAN 20 into the trunk.
    net.clearTrace();
    expect(ping1(net, d, c)).toBe('unreachable');
    expect(net.trace.find((e) => e.kind === 'drop' && e.device === 's2')).toMatchObject({ reason: 'no-egress', vlan: 20 });
  });

  it('sends the native VLAN untagged; a native VLAN mismatch joins two VLANs', () => {
    const { net, a, b, d, s1, s2 } = twoSwitches();
    for (const s of [s1, s2]) {
      s.setPortConfig(1, { pvid: 10 });
      s.setPortConfig(2, { pvid: 20 });
      s.setPortConfig(8, { mode: 'trunk', allowed: [10, 20], native: 10 });
    }
    net.clearTrace();
    expect(ping1(net, a, b)).toBe('reply');
    expect(net.trace.filter((e) => e.linkId === 'TRUNK' && isMovement(e)).every((e) => e.frame?.vlan === undefined)).toBe(true);
    expect(s1.vlanMembers(10)).toEqual([{ port: 1, tagged: false }, { port: 8, tagged: false }]);
    // Now S2 believes the untagged frames belong to VLAN 20: host A (VLAN 10) can talk to host D (VLAN 20).
    s2.setPortConfig(8, { native: 20 });
    expect(ping1(net, a, d)).toBe('reply');
    expect(net.probeBroadcast('a').reached).toEqual(['d']);
  });

  it('an access port discards tagged frames (one end trunk, other end access)', () => {
    const { net, a, b, s1, s2 } = twoSwitches();
    for (const s of [s1, s2]) s.setPortConfig(1, { pvid: 10 });
    s1.setPortConfig(8, { mode: 'trunk', allowed: 'all', native: 1 });
    s2.setPortConfig(8, { mode: 'access', pvid: 10 });
    net.clearTrace();
    expect(ping1(net, a, b)).toBe('unreachable');
    expect(net.trace.find((e) => e.kind === 'drop' && e.device === 's2')).toMatchObject({
      port: 8, reason: 'vlan-mismatch', info: { mode: 'access', pvid: 10, tag: 10 },
    });
  });

  it('a host on a trunk port cannot use the tagged frames', () => {
    const { net, a, b, sw } = star();
    sw.setPortConfig(1, { pvid: 10 });
    sw.setPortConfig(2, { mode: 'trunk', allowed: [10], native: 1 });
    expect(ping1(net, a, b)).toBe('unreachable');
    expect(net.trace.find((e) => e.kind === 'drop' && e.device === 'b')).toMatchObject({ reason: 'vlan-mismatch' });
    expect(net.trace.find((e) => e.kind === 'receive' && e.device === 'b')?.frame?.vlan).toBe(10);
  });

  it('validates the configuration', () => {
    const { sw } = star();
    expect(() => sw.setPortConfig(1, { pvid: 0 })).toThrow(RangeError);
    expect(() => sw.setPortConfig(1, { pvid: 4095 })).toThrow(RangeError);
    expect(() => sw.setPortConfig(1, { allowed: [10, 5000] })).toThrow(RangeError);
    expect(() => sw.setPortConfig(9, { pvid: 10 })).toThrow(/no port "9"/);
    sw.setPortConfig(1, { mode: 'trunk', allowed: [30, 10, 10], native: 4094 });
    expect(sw.portConfig(1)).toEqual({ enabled: true, mode: 'trunk', pvid: 1, allowed: [10, 30], native: 4094 });
    // The returned object is a copy.
    (sw.portConfig(1).allowed as number[]).push(99);
    expect(sw.portConfig(1).allowed).toEqual([10, 30]);
  });

  it('a disabled port takes its link down', () => {
    const { net, a, b, sw } = star();
    sw.setPortConfig(2, { enabled: false });
    expect(sw.portState(2)).toBe('disabled');
    expect(b.linkUp()).toBe(false);
    expect(net.link('L2')?.operational).toBe(false);
    expect(ping1(net, a, b)).toBe('unreachable');
    sw.setPortConfig(2, { enabled: true });
    expect(sw.portState(2)).toBe('forwarding');
    expect(ping1(net, a, b)).toBe('reply');
  });
});

describe('unmanaged switch', () => {
  it('forwards and learns but offers nothing to configure', () => {
    const { net, a, b, sw } = star(false);
    expect(sw.managed).toBe(false);
    expect(ping1(net, a, b)).toBe('reply');
    expect(sw.macTable().map((e) => [e.port, e.vlan])).toEqual([[1, 1], [2, 1]]);
    expect(() => sw.setPortConfig(1, { pvid: 10 })).toThrow(/unmanaged/);
    expect(() => sw.setMirror({ source: 1, destination: 2 })).toThrow(/unmanaged/);
    expect(() => sw.setPortState(1, 'blocking')).toThrow(/unmanaged/);
    expect(sw.portState(1)).toBe('forwarding');
    expect(sw.portState(8)).toBe('disabled');
  });

  it('passes VLAN tags through untouched', () => {
    // s1 – mini – s2 with trunks on both managed switches.
    const net = new Network();
    const a = host(net, 'a', 1);
    const b = host(net, 'b', 2);
    const s1 = net.addDevice(new Switch({ id: 's1', ports: 4 }));
    const s2 = net.addDevice(new Switch({ id: 's2', ports: 4 }));
    net.addDevice(new Switch({ id: 'mini', ports: 5, managed: false }));
    net.connect('s1:1', 'a');
    net.connect('s2:1', 'b');
    net.connect('s1:4', 'mini:1');
    net.connect('mini:2', 's2:4');
    for (const s of [s1, s2]) {
      s.setPortConfig(1, { pvid: 10 });
      s.setPortConfig(4, { mode: 'trunk', allowed: [10] });
    }
    expect(ping1(net, a, b)).toBe('reply');
    expect(net.trace.filter((e) => e.device === 'mini' && isMovement(e)).every((e) => e.frame?.vlan === 10)).toBe(true);
    expect(net.probeBroadcast('a').reached).toEqual(['b']);
  });
});

describe('port mirroring', () => {
  /** ENG1 (port 1) talks Modbus TCP to PLC1 (port 2); the laptop sits on port 8. */
  function mirrored() {
    const net = new Network();
    const eng = net.addDevice(new Host({ id: 'eng1', ip: '192.168.10.200', mask: '255.255.255.0' }));
    const plc = net.addDevice(new Host({ id: 'plc1', ip: '192.168.10.10', mask: '255.255.255.0' }));
    const laptop = net.addDevice(new Host({ id: 'laptop', ip: '192.168.10.250', mask: '255.255.255.0' }));
    const sw = net.addDevice(new Switch({ id: 'sw1', ports: 8 }));
    net.connect('sw1:1', 'eng1');
    net.connect('sw1:2', 'plc1');
    net.connect('sw1:8', 'laptop');
    plc.listen('tcp', 502, () => [1, 3, 2, 0, 42]);
    laptop.startCapture();
    return { net, eng, plc, laptop, sw };
  }

  it('without mirroring the laptop only sees broadcasts', () => {
    const { net, eng, laptop } = mirrored();
    const job = eng.request('192.168.10.10', 502, [1, 3, 0, 0, 0, 1], { label: 'Modbus FC03' });
    net.runUntilIdle();
    expect(job.status).toBe('ok');
    expect(laptop.capture.frames.map((f) => f.summary)).toEqual(['ARP request: who has 192.168.10.10? tell 192.168.10.200']);
  });

  it('copies the traffic of the source port to the destination port', () => {
    const { net, eng, plc, laptop, sw } = mirrored();
    sw.setMirror({ source: 2, destination: 8 });
    expect(sw.mirror).toEqual({ source: [2], destination: 8, direction: 'both' });
    const job = eng.request('192.168.10.10', 502, [1, 3, 0, 0, 0, 1], { label: 'Modbus FC03' });
    net.runUntilIdle();
    expect(job.status).toBe('ok');
    expect(laptop.capture.frames.map((f) => f.summary)).toEqual([
      'ARP request: who has 192.168.10.10? tell 192.168.10.200',
      'ARP reply: 192.168.10.10 is at 02:00:00:00:00:02',
      'TCP SYN 192.168.10.200:49152 → 192.168.10.10:502',
      'TCP SYN-ACK 192.168.10.10:502 → 192.168.10.200:49152',
      'TCP 192.168.10.200:49152 → 192.168.10.10:502 Modbus FC03',
      'TCP 192.168.10.10:502 → 192.168.10.200:49152 Modbus FC03',
    ]);
    const modbus = laptop.capture.frames.filter((f) => f.summary.includes('Modbus'));
    expect(modbus[0]).toMatchObject({ src: eng.mac, dst: plc.mac, type: 'ipv4', port: 1 });
    expect(modbus[0].frame.payload).toMatchObject({ data: [1, 3, 0, 0, 0, 1], dport: 502 });
    expect(modbus[1].frame.payload).toMatchObject({ data: [1, 3, 2, 0, 42], sport: 502 });
    expect(net.trace.filter((e) => e.kind === 'mirror').every((e) => e.device === 'sw1' && e.port === 8)).toBe(true);
    expect(net.trace.filter((e) => e.kind === 'mirror')).toHaveLength(6);
    // The laptop is not the addressee: it captures the copies and otherwise ignores them.
    expect(net.trace.filter((e) => e.device === 'laptop' && e.kind === 'deliver')).toHaveLength(0);
    expect(sw.counters(8).tx).toBe(6);
  });

  it('can mirror one direction only, or several ports', () => {
    const { net, eng, laptop, sw } = mirrored();
    sw.setMirror({ source: 2, destination: 8, direction: 'rx' });
    eng.request('192.168.10.10', 502, null, { label: 'Modbus FC03' });
    net.runUntilIdle();
    // Only what PLC1 sends (received by the switch on port 2).
    expect(laptop.capture.frames.map((f) => f.summary.split(' 192')[0])).toEqual(['ARP reply:', 'TCP SYN-ACK', 'TCP']);
    laptop.clearCapture();
    sw.setMirror({ source: [1, 2], destination: 8, direction: 'tx' });
    eng.request('192.168.10.10', 502, null);
    net.runUntilIdle();
    expect(laptop.capture.frames).toHaveLength(4);
    expect(() => sw.setMirror({ source: [1, 8], destination: 8 })).toThrow(/both source and destination/);
  });

  it('the destination port carries nothing else: the laptop cannot talk through it', () => {
    const { net, laptop, sw } = mirrored();
    sw.setMirror({ source: 2, destination: 8 });
    const job = laptop.ping('192.168.10.10', { count: 1 });
    net.runUntilIdle();
    expect(job.results[0].status).toBe('unreachable');
    expect(net.trace.find((e) => e.kind === 'drop' && e.device === 'sw1')).toMatchObject({ port: 8, reason: 'mirror-port' });
    sw.setMirror(null);
    expect(sw.mirror).toBeNull();
    const again = laptop.ping('192.168.10.10', { count: 1 });
    net.runUntilIdle();
    expect(again.results[0].status).toBe('reply');
  });
});

describe('loops and broadcast storms', () => {
  /** Two switches joined by two cables (T1, T2) and nothing that blocks a port. */
  function loop(opts?: { stormThreshold?: number }) {
    const net = new Network(opts);
    const a = host(net, 'a', 1);
    const b = host(net, 'b', 2);
    const s1 = net.addDevice(new Switch({ id: 's1', ports: 4 }));
    const s2 = net.addDevice(new Switch({ id: 's2', ports: 4 }));
    net.connect('s1:1', 'a');
    net.connect('s2:1', 'b');
    net.connect('s1:3', 's2:3', { id: 'T1' });
    net.connect('s1:4', 's2:4', { id: 'T2' });
    net.clearTrace();
    return { net, a, b, s1, s2 };
  }

  it('a cabled loop is harmless until the first broadcast', () => {
    const { net } = loop();
    expect(net.stats.storm).toBe(false);
    expect(net.probeBroadcast('a')).toEqual({ reached: ['b'], switches: ['s1', 's2'], loop: true, copies: 200 });
  });

  it('detects the storm, stops multiplying the frame and saturates the switches', () => {
    const { net, a, b, s1, s2 } = loop();
    const job = a.ping(b.ip, { count: 2 });
    const run = net.runUntilIdle();
    expect(run.aborted).toBe(false);
    expect(net.stats.storm).toBe(true);
    expect(net.stats.stormsDetected).toBe(1);
    // Default limit: max(200, 10 × 4 links) copies of one frame.
    expect(net.stats.stormCopies).toBe(201);
    expect(net.trace.find((e) => e.kind === 'storm')).toMatchObject({ reason: 'storm', info: { state: 'start', copies: 201 } });
    expect(s1.congested && s2.congested).toBe(true);
    // The same source address keeps arriving on different ports.
    expect(s1.macMoves).toBeGreaterThan(10);
    // Saturated switches lose ordinary traffic: the ping fails.
    expect(job.results.map((r) => r.status)).toEqual(['unreachable', 'unreachable']);
    expect(net.trace.filter((e) => e.kind === 'drop' && e.reason === 'storm').length).toBeGreaterThan(0);
    expect(net.stats.framesDropped).toBeGreaterThan(0);
  });

  it('ends when the loop is broken, and traffic works again', () => {
    const { net, a, b, s1 } = loop();
    a.announce();
    net.runUntilIdle();
    expect(net.stats.storm).toBe(true);
    net.setLinkUp('T2', false);
    expect(net.stats.storm).toBe(false);
    expect(s1.congested).toBe(false);
    expect(net.trace.filter((e) => e.kind === 'storm').map((e) => e.info?.state)).toEqual(['start', 'end']);
    expect(net.probeBroadcast('a').loop).toBe(false);
    expect(ping1(net, a, b)).toBe('reply');
    // Plugging the second cable back in re-creates the loop; the next broadcast storms again.
    net.setLinkUp('T2', true);
    b.announce();
    net.runUntilIdle();
    expect(net.stats.stormsDetected).toBe(2);
  });

  it('blocking one port of the loop is enough', () => {
    const { net, a, b, s2 } = loop();
    a.announce();
    net.runUntilIdle();
    expect(net.stats.storm).toBe(true);
    s2.setPortState(4, 'blocking');
    expect(net.stats.storm).toBe(false);
    expect(s2.portState(4)).toBe('blocking');
    net.clearTrace();
    expect(ping1(net, a, b)).toBe('reply');
    expect(net.trace.find((e) => e.kind === 'drop' && e.device === 's2')).toMatchObject({ port: 4, reason: 'port-blocked' });
    expect(net.stats.storm).toBe(false);
  });

  it('honours a custom threshold and does not cry wolf in a busy loop-free network', () => {
    const { net, a } = loop({ stormThreshold: 50 });
    a.announce();
    net.runUntilIdle();
    expect(net.stats.stormCopies).toBe(51);

    const flat = new Network();
    const sw = flat.addDevice(new Switch({ id: 'sw', ports: 24 }));
    const hosts = Array.from({ length: 24 }, (_, i) => host(flat, `h${i + 1}`, i + 1));
    hosts.forEach((h, i) => flat.connect(`sw:${i + 1}`, h.id));
    for (const h of hosts) h.announce();
    for (const h of hosts.slice(1)) hosts[0].ping(h.ip, { count: 1 });
    flat.runUntilIdle();
    expect(flat.stats.storm).toBe(false);
    expect(sw.macTable()).toHaveLength(24);
  });

  it('a cable from a switch back into itself is a loop too', () => {
    const net = new Network();
    const a = host(net, 'a', 1);
    net.addDevice(new Switch({ id: 'sw', ports: 4 }));
    net.connect('sw:1', 'a');
    net.connect('sw:3', 'sw:4');
    a.announce();
    net.runUntilIdle();
    expect(net.stats.storm).toBe(true);
  });
});
