import { describe, it, expect } from 'vitest';
import { Network, Host, Switch, isMovement, parseEndpoint, formatEndpoint, describeFrame, BROADCAST_MAC } from './index';
import type { TraceEvent } from './index';

/** ENG1, PLC1 and HMI1 on ports 1–3 of SW1 (links L1–L3). MACs: eng …01, plc …02, hmi …03, switch …04. */
function lan() {
  const net = new Network();
  const eng = net.addDevice(new Host({ id: 'eng1', ip: '192.168.10.200', mask: '255.255.255.0' }));
  const plc = net.addDevice(new Host({ id: 'plc1', ip: '192.168.10.10', mask: '255.255.255.0' }));
  const hmi = net.addDevice(new Host({ id: 'hmi1', ip: '192.168.10.20', mask: '255.255.255.0' }));
  const sw = net.addDevice(new Switch({ id: 'sw1', ports: 8 }));
  net.connect('sw1:1', 'eng1');
  net.connect('sw1:2', 'plc1');
  net.connect('sw1:3', 'hmi1');
  net.clearTrace();
  return { net, eng, plc, hmi, sw };
}

const moves = (t: TraceEvent[]) => t.filter(isMovement).map((e) => `${e.kind} ${e.device}:${e.port} ${e.summary.split(':')[0].split(' 1')[0]}`);

describe('building a network', () => {
  it('assigns example MAC addresses in order and resolves endpoints', () => {
    const { net, eng, plc, sw } = lan();
    expect(eng.mac).toBe('02:00:00:00:00:01');
    expect(plc.mac).toBe('02:00:00:00:00:02');
    expect(sw.mac).toBe('02:00:00:00:00:04');
    expect(sw.ports.every((p) => p.mac === sw.mac)).toBe(true);
    expect(net.endpoint('sw1:3')).toEqual({ device: 'sw1', port: 3 });
    expect(net.endpoint('plc1')).toEqual({ device: 'plc1', port: 1 });
    expect(parseEndpoint('r1:lan')).toEqual({ device: 'r1', port: 'lan' });
    expect(formatEndpoint({ device: 'sw1', port: 3 })).toBe('sw1:3');
    expect(net.peerOf('plc1')).toEqual({ device: 'sw1', port: 2 });
    expect(net.linkAt('sw1:2')?.id).toBe('L2');
    expect(net.linkAt('sw1:8')).toBeUndefined();
    expect(net.links.map((l) => l.id)).toEqual(['L1', 'L2', 'L3']);
    expect(net.link('L1')).toMatchObject({ kind: 'copper', latencyMs: 0.1, speedMbps: 100, up: true, operational: true });
  });

  it('refuses impossible cabling with a helpful error', () => {
    const { net } = lan();
    expect(() => net.connect('sw1:1', 'sw1:4')).toThrow(/already connected by link "L1"/);
    expect(() => net.connect('sw1:4', 'nobody')).toThrow(/unknown device "nobody"/);
    expect(() => net.connect('sw1:9', 'sw1:4')).toThrow(/no port "9"/);
    expect(() => net.connect('sw1:4', 'sw1:4')).toThrow(/to itself/);
    expect(() => net.connect('sw1:4', 'sw1:5', { id: 'L1' })).toThrow(/already exists/);
    expect(() => net.addDevice(new Host({ id: 'plc1' }))).toThrow(/already exists/);
    expect(() => new Host({ id: 'a:b' })).toThrow(/invalid device id/);
    expect(() => net.setLinkUp('nope', false)).toThrow(/unknown link/);
  });

  it('keeps a fixed MAC address when one is given', () => {
    const net = new Network();
    const a = net.addDevice(new Host({ id: 'a', mac: '02:00:00:00:AA:01' }));
    const b = net.addDevice(new Host({ id: 'b' }));
    expect(a.mac).toBe('02:00:00:00:AA:01');
    expect(b.mac).toBe('02:00:00:00:00:01');
  });
});

describe('ping inside one subnet', () => {
  it('resolves the MAC address by ARP, then exchanges echo request and reply', () => {
    const { net, eng, plc } = lan();
    const job = eng.ping('192.168.10.10', { count: 1 });
    expect(job.done).toBe(false);
    const run = net.runUntilIdle();
    expect(run).toMatchObject({ idle: true, aborted: false });
    expect(job.done).toBe(true);
    // 8 hops of 0.1 ms: ARP request, ARP reply, echo request, echo reply, each across two links.
    expect(job.results).toEqual([{ seq: 1, status: 'reply', rttMs: 0.8, ttl: 64, hops: 0, from: '192.168.10.10' }]);
    expect(net.timeMs).toBe(0.8);

    expect(net.trace.filter((e) => e.kind === 'send').map((e) => e.summary)).toEqual([
      'ARP request: who has 192.168.10.10? tell 192.168.10.200',
      'ARP reply: 192.168.10.10 is at 02:00:00:00:00:02',
      'ICMP echo request 192.168.10.200 → 192.168.10.10 (seq 1, ttl 64)',
      'ICMP echo reply 192.168.10.10 → 192.168.10.200 (seq 1, ttl 64)',
    ]);
    expect(moves(net.trace)).toEqual([
      'send eng1:1 ARP request',
      'flood sw1:2 ARP request',
      'flood sw1:3 ARP request',
      'send plc1:1 ARP reply',
      'forward sw1:1 ARP reply',
      'send eng1:1 ICMP echo request',
      'forward sw1:2 ICMP echo request',
      'send plc1:1 ICMP echo reply',
      'forward sw1:1 ICMP echo reply',
    ]);
    const arpRequest = net.trace.find((e) => e.kind === 'send')!;
    expect(arpRequest.frame).toMatchObject({ type: 'arp', src: eng.mac, dst: BROADCAST_MAC });
    // The bystander hears the broadcast and stays silent.
    expect(net.trace.find((e) => e.device === 'hmi1' && e.kind === 'ignore')).toMatchObject({ reason: 'not-for-me' });
    expect(net.trace.some((e) => e.device === 'plc1' && e.kind === 'deliver' && e.frame?.type === 'arp')).toBe(true);
    expect(plc.arpLookup('192.168.10.200')).toBe(eng.mac);
  });

  it('numbers waves by hop and keeps one frame id per message', () => {
    const { net, eng } = lan();
    eng.ping('192.168.10.10', { count: 1 });
    net.runUntilIdle();
    const request = net.trace.filter((e) => e.frame?.type === 'arp' && e.frame.payload.op === 'request');
    expect(new Set(request.map((e) => e.frameId)).size).toBe(1);
    expect(request.filter(isMovement).map((e) => [e.kind, e.wave])).toEqual([['send', 0], ['flood', 1], ['flood', 1]]);
    expect(request.filter((e) => e.kind === 'receive').map((e) => [e.device, e.wave])).toEqual([['sw1', 1], ['plc1', 2], ['hmi1', 2]]);
    const seqs = net.trace.map((e) => e.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
  });

  it('uses the ARP cache for the following echoes and reports statistics', () => {
    const { net, eng } = lan();
    const seen: number[] = [];
    let finished = 0;
    const job = eng.ping('192.168.10.10', { onResult: (r) => seen.push(r.seq), onDone: () => finished++ });
    net.runUntilIdle();
    expect(job.results.map((r) => [r.seq, r.status, r.rttMs])).toEqual([[1, 'reply', 0.8], [2, 'reply', 0.4], [3, 'reply', 0.4], [4, 'reply', 0.4]]);
    expect(seen).toEqual([1, 2, 3, 4]);
    expect(finished).toBe(1);
    expect(job).toMatchObject({ sent: 4, received: 4, lossPercent: 0, avgRttMs: 0.5, ok: true, count: 4 });
    // Echoes go out one second apart (default interval).
    expect(net.timeMs).toBe(3000.4);
    expect(net.trace.filter((e) => e.kind === 'send' && e.frame?.type === 'arp')).toHaveLength(2);
  });

  it('answers a ping to its own address without touching the wire', () => {
    const { net, eng } = lan();
    const job = eng.ping('192.168.10.200', { count: 1 });
    expect(job.results).toEqual([{ seq: 1, status: 'reply', rttMs: 0, ttl: 64, hops: 0, from: '192.168.10.200' }]);
    expect(net.stats.framesSent).toBe(0);
  });

  it('rejects a target that is not an address', () => {
    const { eng } = lan();
    expect(() => eng.ping('plc1')).toThrow(TypeError);
    expect(() => eng.request('192.168.10', 502, null)).toThrow(TypeError);
  });

  it('can be cancelled', () => {
    const { net, eng } = lan();
    const job = eng.ping('192.168.10.10', { count: 4 });
    net.run(500);
    job.cancel();
    expect(job.done).toBe(true);
    expect(job.results).toHaveLength(1);
    expect(net.runUntilIdle().events).toBe(0);
  });
});

describe('ARP cache', () => {
  it('lists entries with their age and forgets them after the timeout', () => {
    const { net, eng } = lan();
    eng.ping('192.168.10.10', { count: 1 });
    net.runUntilIdle();
    // Learned at 0.4 ms, read at 0.8 ms.
    expect(eng.arpTable()).toEqual([{ ip: '192.168.10.10', mac: '02:00:00:00:00:02', ageS: 0.0004, port: 1, static: false }]);
    net.run(30000.4);
    expect(eng.arpTable()[0].ageS).toBe(30);
    net.run(60001);
    expect(eng.arpTable()).toEqual([]);
    expect(eng.arpLookup('192.168.10.10')).toBeNull();
  });

  it('can be cleared, and static entries stay', () => {
    const { net, eng, plc, hmi } = lan();
    eng.setStaticArp('192.168.10.20', hmi.mac);
    eng.ping('192.168.10.10', { count: 1 });
    net.runUntilIdle();
    expect(eng.arpTable().map((e) => [e.ip, e.static])).toEqual([['192.168.10.10', false], ['192.168.10.20', true]]);
    eng.clearArp();
    expect(eng.arpTable().map((e) => e.ip)).toEqual(['192.168.10.20']);
    // A static entry needs no ARP exchange.
    const mark = net.traceMark;
    eng.ping('192.168.10.20', { count: 1 });
    net.runUntilIdle();
    const arpRequests = net.traceSince(mark).filter((e) => e.kind === 'send' && e.frame?.type === 'arp' && e.frame.payload.op === 'request');
    // Only HMI1 has to ask (for the way back).
    expect(arpRequests.map((e) => e.device)).toEqual(['hmi1']);
    expect(plc.arpTable().map((e) => e.ip)).toEqual(['192.168.10.200']);
  });
});

describe('addressing mistakes', () => {
  it('no gateway: a target in another subnet fails at once with no-route', () => {
    const { net, eng } = lan();
    const job = eng.ping('10.20.0.50', { count: 2 });
    net.runUntilIdle();
    expect(job.results.map((r) => r.status)).toEqual(['no-route', 'no-route']);
    expect(net.stats.framesSent).toBe(0);
    expect(eng.routeTo('10.20.0.50')).toBeNull();
    expect(eng.routeTo('192.168.10.10')).toEqual({ port: 1, nextHop: '192.168.10.10', direct: true });
    expect(net.trace.find((e) => e.kind === 'drop')).toMatchObject({ device: 'eng1', reason: 'no-route', info: { cause: 'no-gateway', dst: '10.20.0.50' } });
  });

  it('a gateway outside the own subnet is reported and cannot be used', () => {
    const { net, eng } = lan();
    const issues = eng.configure({ gateway: '10.20.0.1' });
    expect(issues.map((i) => i.code)).toEqual(['gateway-outside-subnet']);
    expect(eng.gateway).toBe('10.20.0.1');
    expect(eng.configIssues().map((i) => i.code)).toEqual(['gateway-outside-subnet']);
    const job = eng.ping('10.20.0.50', { count: 1 });
    net.runUntilIdle();
    expect(job.results[0].status).toBe('no-route');
    expect(net.trace.find((e) => e.kind === 'drop')?.info).toMatchObject({ cause: 'gateway-unusable' });
  });

  it('wrong mask on one side: the request arrives but the answer cannot be sent', () => {
    // A believes in a /16 and treats B as a neighbour; B has the correct /24 and no gateway.
    const net = new Network();
    const a = net.addDevice(new Host({ id: 'a', ip: '192.168.10.200', mask: '255.255.0.0' }));
    const b = net.addDevice(new Host({ id: 'b', ip: '192.168.20.10', mask: '255.255.255.0' }));
    net.addDevice(new Switch({ id: 'sw', ports: 4 }));
    net.connect('sw:1', 'a');
    net.connect('sw:2', 'b');
    const ab = a.ping('192.168.20.10', { count: 1 });
    net.runUntilIdle();
    expect(ab.results[0].status).toBe('timeout');
    expect(net.trace.some((e) => e.device === 'b' && e.kind === 'deliver' && e.summary.startsWith('ICMP echo request'))).toBe(true);
    expect(net.trace.find((e) => e.device === 'b' && e.kind === 'drop')).toMatchObject({ reason: 'no-route' });
    const ba = b.ping('192.168.10.200', { count: 1 });
    net.runUntilIdle();
    expect(ba.results[0].status).toBe('no-route');
  });

  it('mask too narrow on one side: that side cannot even start', () => {
    const { net, eng, plc } = lan();
    // /25 puts .200 into 192.168.10.128/25, so .10 now looks remote to ENG1.
    expect(eng.configure({ mask: '255.255.255.128' })).toEqual([]);
    net.runUntilIdle();
    const out = eng.ping('192.168.10.10', { count: 1 });
    const back = plc.ping('192.168.10.200', { count: 1 });
    net.runUntilIdle();
    expect(out.results[0].status).toBe('no-route');
    expect(back.results[0].status).toBe('timeout');
  });

  it('nobody has the address: destination host unreachable after the ARP wait', () => {
    const { net, eng } = lan();
    const job = eng.ping('192.168.10.99', { count: 1 });
    net.runUntilIdle();
    expect(job.results).toEqual([{ seq: 1, status: 'unreachable', code: 'host-unreachable', from: '192.168.10.200' }]);
    expect(net.timeMs).toBe(1000);
    expect(job).toMatchObject({ received: 0, lossPercent: 100, avgRttMs: null, ok: false });
    expect(net.trace.find((e) => e.reason === 'arp-timeout')).toMatchObject({ kind: 'drop', device: 'eng1', info: { nextHop: '192.168.10.99' } });
  });

  it('rejects malformed settings and applies well-formed mistakes', () => {
    const { eng } = lan();
    expect(eng.configure({ ip: '192.168.10.999' }).map((i) => i.code)).toEqual(['invalid-ip']);
    expect(eng.ip).toBe('192.168.10.200');
    expect(eng.configure({ mask: '255.0.255.0' }).map((i) => i.code)).toEqual(['invalid-mask']);
    expect(eng.mask).toBe('255.255.255.0');
    expect(eng.configure({ ip: '192.168.10.255' }).map((i) => i.code)).toEqual(['ip-is-broadcast-address']);
    expect(eng.ip).toBe('192.168.10.255');
    expect(eng.configure({ ip: '' })).toEqual([]);
    expect(eng.ip).toBe('');
    expect(eng.iface().configured).toBe(false);
  });

  it('a host without an address neither answers ARP nor pings', () => {
    const { net, eng, plc } = lan();
    plc.configure({ ip: '' });
    const job = eng.ping('192.168.10.10', { count: 1 });
    net.runUntilIdle();
    expect(job.results[0].status).toBe('unreachable');
    expect(net.trace.find((e) => e.device === 'plc1' && e.kind === 'ignore')).toMatchObject({ reason: 'no-ip' });
    const own = plc.ping('192.168.10.200', { count: 1 });
    net.runUntilIdle();
    expect(own.results[0].status).toBe('no-route');
  });
});

describe('duplicate IP address', () => {
  it('is noticed by both owners as soon as the second one announces itself', () => {
    const { net, plc, hmi } = lan();
    expect(plc.ipConflict).toBeNull();
    hmi.configure({ ip: '192.168.10.10' });
    net.runUntilIdle();
    expect(plc.ipConflict).toMatchObject({ ip: '192.168.10.10', mac: hmi.mac });
    // PLC1 defends its address with an announcement of its own, which is how HMI1 finds out.
    expect(hmi.ipConflict).toMatchObject({ ip: '192.168.10.10', mac: plc.mac });
    // HMI1 announces, PLC1 notices and defends, HMI1 notices and defends once as well, PLC1 notices again.
    const conflicts = net.trace.filter((e) => e.kind === 'ip-conflict');
    expect(conflicts.map((e) => e.device)).toEqual(['plc1', 'hmi1', 'plc1']);
    expect(net.trace.filter((e) => e.kind === 'send').map((e) => e.summary)).toEqual([
      'ARP announcement: 192.168.10.10 is at 02:00:00:00:00:03',
      'ARP announcement: 192.168.10.10 is at 02:00:00:00:00:02',
      'ARP announcement: 192.168.10.10 is at 02:00:00:00:00:03',
    ]);
    expect(conflicts[0].info).toEqual({ ip: '192.168.10.10', mac: hmi.mac });
  });

  it('makes other devices\' ARP caches flip between the two MAC addresses', () => {
    const { net, eng, plc, hmi } = lan();
    hmi.configure({ ip: '192.168.10.10' });
    net.runUntilIdle();
    net.clearTrace();
    const job = eng.ping('192.168.10.10', { count: 1 });
    net.runUntilIdle();
    // Both owners answer the ARP request; the later answer overwrites the earlier one.
    const updates = net.trace.filter((e) => e.kind === 'arp-update' && e.device === 'eng1');
    expect(updates.map((e) => e.info)).toEqual([
      { ip: '192.168.10.10', mac: plc.mac },
      { ip: '192.168.10.10', mac: hmi.mac, oldMac: plc.mac },
    ]);
    expect(eng.arpLookup('192.168.10.10')).toBe(hmi.mac);
    expect(job.results[0].status).toBe('reply');
  });

  it('is cleared when the address is changed again; silent hosts are not flagged', () => {
    const { net, plc, hmi } = lan();
    const quiet = net.addDevice(new Host({ id: 'quiet', ip: '192.168.10.77', mask: '255.255.255.0', gratuitousArp: false }));
    net.connect('sw1:4', 'quiet');
    quiet.configure({ ip: '192.168.10.10' });
    net.runUntilIdle();
    expect(plc.ipConflict).toBeNull();
    quiet.announce();
    net.runUntilIdle();
    expect(plc.ipConflict).not.toBeNull();
    hmi.configure({ ip: '192.168.10.10' });
    net.runUntilIdle();
    hmi.configure({ ip: '192.168.10.20' });
    expect(hmi.ipConflict).toBeNull();
  });
});

describe('fault injection', () => {
  it('an unplugged cable makes sends fail and shows in linkUp()', () => {
    const { net, eng, sw } = lan();
    expect(eng.linkUp()).toBe(true);
    expect(eng.linkUp(1)).toBe(true);
    net.setLinkUp('L1', false);
    expect(eng.linkUp(1)).toBe(false);
    expect(sw.linkUp(1)).toBe(false);
    expect(sw.portState(1)).toBe('disabled');
    expect(net.link('L1')).toMatchObject({ up: false, operational: false });
    expect(net.trace.find((e) => e.kind === 'link')).toMatchObject({ linkId: 'L1', info: { state: 'down', a: 'sw1:1', b: 'eng1:1' } });
    const job = eng.ping('192.168.10.10', { count: 1 });
    net.runUntilIdle();
    expect(job.results[0].status).toBe('unreachable');
    expect(net.trace.find((e) => e.kind === 'drop')).toMatchObject({ device: 'eng1', reason: 'link-down', linkId: 'L1' });
    net.setLinkUp('L1', true);
    expect(eng.linkUp(1)).toBe(true);
    const again = eng.ping('192.168.10.10', { count: 1 });
    net.runUntilIdle();
    expect(again.results[0].status).toBe('reply');
  });

  it('a removed cable leaves the port empty', () => {
    const { net, eng } = lan();
    net.disconnect('L1');
    expect(net.link('L1')).toBeUndefined();
    expect(eng.ports[0].linkId).toBeNull();
    expect(eng.linkUp(1)).toBe(false);
    const job = eng.ping('192.168.10.10', { count: 1 });
    net.runUntilIdle();
    expect(job.results[0].status).toBe('unreachable');
    expect(net.trace.find((e) => e.kind === 'drop')).toMatchObject({ reason: 'no-link' });
    // The port can be used again.
    net.connect('sw1:5', 'eng1');
    const again = eng.ping('192.168.10.10', { count: 1 });
    net.runUntilIdle();
    expect(again.results[0].status).toBe('reply');
  });

  it('a frame is lost when its cable is pulled while it is in transit', () => {
    const { net, eng } = lan();
    eng.ping('192.168.10.10', { count: 1 });
    net.run(0.05);
    net.setLinkUp('L1', false);
    net.run(0.2);
    expect(net.trace.find((e) => e.kind === 'drop')).toMatchObject({ device: 'sw1', reason: 'link-down', info: { inTransit: true } });
  });

  it('a device without power drops everything and takes its link down', () => {
    const { net, eng, plc, sw } = lan();
    eng.ping('192.168.10.10', { count: 1 });
    net.runUntilIdle();
    plc.powered = false;
    expect(plc.powered).toBe(false);
    expect(plc.linkUp(1)).toBe(false);
    expect(sw.linkUp(2)).toBe(false);
    expect(net.link('L2')).toMatchObject({ up: true, operational: false });
    expect(plc.arpTable()).toEqual([]);
    // ENG1 still has the MAC address cached: the echo leaves, the switch cannot deliver it.
    net.clearTrace();
    const cached = eng.ping('192.168.10.10', { count: 1 });
    net.runUntilIdle();
    expect(cached.results[0].status).toBe('timeout');
    expect(net.trace.some((e) => e.device === 'plc1')).toBe(false);
    // Without the cache entry nobody answers the ARP request.
    eng.clearArp();
    const fresh = eng.ping('192.168.10.10', { count: 1 });
    net.runUntilIdle();
    expect(fresh.results[0].status).toBe('unreachable');
    // The dead device cannot send either.
    const sent = net.stats.framesSent;
    const fromDead = plc.ping('192.168.10.200', { count: 1, timeoutMs: 300 });
    const req = plc.request('192.168.10.200', 502, null, { timeoutMs: 300 });
    net.runUntilIdle();
    expect(fromDead.results[0].status).toBe('timeout');
    expect(req.status).toBe('timeout');
    expect(net.stats.framesSent).toBe(sent);
    plc.powered = true;
    const back = eng.ping('192.168.10.10', { count: 1 });
    net.runUntilIdle();
    expect(back.results[0].status).toBe('reply');
  });
});

describe('request / response services', () => {
  it('carries an opaque payload both ways and names it in the trace', () => {
    const { net, eng, plc } = lan();
    const adu = [0x00, 0x01, 0x00, 0x00, 0x00, 0x06, 0x01, 0x03, 0x00, 0x00, 0x00, 0x02];
    const answer = [0x00, 0x01, 0x00, 0x00, 0x00, 0x07, 0x01, 0x03, 0x04, 0x00, 0x2a, 0x00, 0x07];
    let got: unknown;
    plc.listen('tcp', 502, (req) => {
      got = req;
      return answer;
    });
    expect(plc.listening).toEqual(['tcp:502']);
    const job = eng.request('192.168.10.10', 502, adu, { label: 'Modbus FC03' });
    expect(job.status).toBe('pending');
    expect(job.done).toBe(false);
    net.runUntilIdle();
    // ARP (0.4 ms) + SYN, SYN-ACK, request, response (0.2 ms each).
    expect(job).toMatchObject({ status: 'ok', rttMs: 1.2, target: '192.168.10.10', port: 502, proto: 'tcp' });
    expect(job.response).toBe(answer);
    expect(got).toMatchObject({ proto: 'tcp', src: '192.168.10.200', sport: 49152, dst: '192.168.10.10', dport: 502, label: 'Modbus FC03', tMs: 1 });
    expect((got as { data: unknown }).data).toBe(adu);
    expect(net.trace.filter((e) => e.kind === 'send' && e.frame?.type === 'ipv4').map((e) => e.summary)).toEqual([
      'TCP SYN 192.168.10.200:49152 → 192.168.10.10:502',
      'TCP SYN-ACK 192.168.10.10:502 → 192.168.10.200:49152',
      'TCP 192.168.10.200:49152 → 192.168.10.10:502 Modbus FC03',
      'TCP 192.168.10.10:502 → 192.168.10.200:49152 Modbus FC03',
    ]);
    // Every request uses the next ephemeral port.
    const second = eng.request('192.168.10.10', 502, adu);
    net.runUntilIdle();
    expect(second).toMatchObject({ status: 'ok', rttMs: 0.8 });
    expect(net.trace.some((e) => e.summary === 'TCP data 192.168.10.200:49153 → 192.168.10.10:502')).toBe(true);
  });

  it('lets a service answer later and name its response', () => {
    const { net, eng, plc } = lan();
    plc.listen('tcp', 502, (req) => {
      // A gateway that first has to ask a device on its serial line.
      net.schedule(25, () => { req.reply('late', 'Modbus response'); req.reply('ignored'); });
      return undefined;
    });
    const done: string[] = [];
    const job = eng.request('192.168.10.10', 502, 'q', { label: 'Modbus FC03', onDone: (j) => done.push(j.status) });
    net.runUntilIdle();
    expect(job).toMatchObject({ status: 'ok', response: 'late', rttMs: 26.2 });
    expect(done).toEqual(['ok']);
    expect(net.trace.some((e) => e.summary === 'TCP 192.168.10.10:502 → 192.168.10.200:49152 Modbus response')).toBe(true);
  });

  it('tells refused (host there, port closed) from timeout (nobody there or no answer)', () => {
    const { net, eng, plc } = lan();
    plc.listen('tcp', 502, () => 'ok');
    plc.listen('tcp', 1502, () => undefined);
    const closed = eng.request('192.168.10.10', 503, null);
    const absent = eng.request('192.168.10.99', 502, null);
    const silent = eng.request('192.168.10.10', 1502, null);
    net.runUntilIdle();
    expect(closed).toMatchObject({ status: 'refused' });
    expect(closed.detail).toMatch(/nothing listens on tcp port 503/);
    expect(absent).toMatchObject({ status: 'timeout', stage: 'arp' });
    expect(silent).toMatchObject({ status: 'timeout', stage: 'response' });
    expect(net.trace.some((e) => e.summary === 'TCP RST 192.168.10.10:503 → 192.168.10.200:49152')).toBe(true);
    plc.unlisten('tcp', 502);
    const gone = eng.request('192.168.10.10', 502, null);
    net.runUntilIdle();
    expect(gone.status).toBe('refused');
  });

  it('supports UDP: one datagram each way, port unreachable when closed', () => {
    const { net, eng, plc } = lan();
    plc.listen('udp', 2222, (req) => ({ echo: req.data }));
    const ok = eng.request('192.168.10.10', 2222, 'hello', { proto: 'udp', label: 'I/O request' });
    const closed = eng.request('192.168.10.10', 2223, 'hello', { proto: 'udp' });
    net.runUntilIdle();
    expect(ok).toMatchObject({ status: 'ok', response: { echo: 'hello' }, rttMs: 0.8 });
    expect(closed.status).toBe('refused');
    expect(net.trace.some((e) => e.summary === 'UDP 192.168.10.200:49152 → 192.168.10.10:2222 I/O request')).toBe(true);
    expect(net.trace.some((e) => e.summary.startsWith('ICMP destination unreachable (port-unreachable)'))).toBe(true);
  });

  it('fails at once without a route and talks to itself without the wire', () => {
    const { net, eng } = lan();
    const far = eng.request('10.20.0.50', 502, null);
    expect(far.status).toBe('no-route');
    eng.listen('tcp', 80, () => 'self');
    const self = eng.request('192.168.10.200', 80, null);
    const selfClosed = eng.request('192.168.10.200', 81, null);
    expect(self).toMatchObject({ status: 'ok', response: 'self', rttMs: 0 });
    expect(selfClosed.status).toBe('refused');
    expect(net.stats.framesSent).toBe(0);
  });
});

describe('packet capture on a host', () => {
  it('records every frame that reaches the host, also those for somebody else', () => {
    const { net, eng, plc, hmi } = lan();
    hmi.startCapture();
    expect(hmi.capture.enabled).toBe(true);
    // Unknown destination: the switch floods the first echo request, so HMI1 sees it.
    eng.setStaticArp('192.168.10.10', plc.mac);
    eng.ping('192.168.10.10', { count: 1 });
    net.runUntilIdle();
    const rows = hmi.capture.frames;
    expect(rows.map((r) => r.summary)).toEqual([
      'ICMP echo request 192.168.10.200 → 192.168.10.10 (seq 1, ttl 64)',
      'ARP request: who has 192.168.10.200? tell 192.168.10.10',
    ]);
    expect(rows[0]).toMatchObject({ tMs: 0.2, port: 1, src: eng.mac, dst: plc.mac, type: 'ipv4', bytes: 74 });
    expect(rows[0].vlan).toBeUndefined();
    expect(rows[0].frame.payload).toMatchObject({ proto: 'icmp', kind: 'echo-request' });
    hmi.stopCapture();
    eng.ping('192.168.10.20', { count: 1 });
    net.runUntilIdle();
    expect(hmi.capture.frames).toHaveLength(2);
    hmi.startCapture({ clear: true });
    expect(hmi.capture.frames).toHaveLength(0);
    hmi.capture.limit = 3;
    eng.ping('192.168.10.20', { count: 4 });
    net.runUntilIdle();
    expect(hmi.capture.frames).toHaveLength(3);
    hmi.clearCapture();
    expect(hmi.capture.frames).toHaveLength(0);
  });
});

describe('time, timers and the trace', () => {
  it('run() advances to a time, runUntilIdle() to the end of the work', () => {
    const { net, eng } = lan();
    expect(net.idle).toBe(true);
    const job = eng.ping('192.168.10.10', { count: 1 });
    expect(net.idle).toBe(false);
    const part = net.run(0.25);
    // By 0.25 ms the ARP request has reached the switch (0.1) and both other hosts (0.2).
    expect(part).toEqual({ events: 3, idle: false, aborted: false });
    expect(net.timeMs).toBe(0.25);
    expect(job.done).toBe(false);
    net.runFor(1);
    expect(job.done).toBe(true);
    expect(net.timeMs).toBe(1.25);
    expect(net.idle).toBe(true);
    expect(net.runUntilIdle()).toEqual({ events: 0, idle: true, aborted: false });
  });

  it('stops at the event cap instead of hanging', () => {
    const { net, eng } = lan();
    eng.ping('192.168.10.10', { count: 4 });
    expect(net.runUntilIdle(3)).toEqual({ events: 3, idle: false, aborted: true });
    expect(net.run(5000, 2)).toMatchObject({ events: 2, aborted: true });
    expect(net.runUntilIdle().aborted).toBe(false);
  });

  it('schedules and cancels timers; background timers do not keep the network busy', () => {
    const net = new Network();
    const fired: string[] = [];
    net.schedule(5, () => fired.push('a'));
    const b = net.schedule(3, () => fired.push('b'));
    net.schedule(4, () => fired.push('bg'), { background: true });
    net.schedule(50, () => fired.push('late-bg'), { background: true });
    expect(b.pending).toBe(true);
    b.cancel();
    expect(b.pending).toBe(false);
    net.runUntilIdle();
    expect(fired).toEqual(['bg', 'a']);
    expect(net.timeMs).toBe(5);
    expect(net.idle).toBe(true);
    net.run(100);
    expect(fired).toEqual(['bg', 'a', 'late-bg']);
  });

  it('marks and slices the trace, and reports each event to onTrace', () => {
    const { net, eng } = lan();
    const live: number[] = [];
    net.onTrace = (e) => live.push(e.seq);
    eng.ping('192.168.10.10', { count: 1 });
    net.runUntilIdle();
    const mark = net.traceMark;
    expect(net.traceSince(mark)).toEqual([]);
    eng.ping('192.168.10.10', { count: 1 });
    net.runUntilIdle();
    const second = net.traceSince(mark);
    expect(second[0].seq).toBe(mark);
    expect(second.filter(isMovement).map((e) => e.kind)).toEqual(['send', 'forward', 'send', 'forward']);
    expect(live).toEqual(net.trace.map((e) => e.seq));
    net.clearTrace();
    expect(net.trace).toHaveLength(0);
    expect(net.traceMark).toBe(mark + second.length);
  });

  it('caps the trace length and counts what it discarded', () => {
    const net = new Network({ maxTrace: 40 });
    const a = net.addDevice(new Host({ id: 'a', ip: '192.168.10.1', mask: '255.255.255.0' }));
    net.addDevice(new Host({ id: 'b', ip: '192.168.10.2', mask: '255.255.255.0' }));
    net.connect('a', 'b');
    a.ping('192.168.10.2', { count: 20, intervalMs: 1 });
    net.runUntilIdle();
    expect(net.trace.length).toBeLessThanOrEqual(40);
    expect(net.stats.traceTrimmed).toBeGreaterThan(0);
    expect(net.trace[net.trace.length - 1].seq).toBe(net.traceMark - 1);
  });

  it('counts frames in the statistics', () => {
    const { net, eng } = lan();
    eng.ping('192.168.10.10', { count: 1 });
    net.runUntilIdle();
    // 4 frames originated; 9 transmissions (the ARP request is flooded to 2 ports); 4 deliveries.
    expect(net.stats).toMatchObject({ framesSent: 4, transmissions: 9, framesDelivered: 4, framesDropped: 0, storm: false, stormsDetected: 0 });
  });

  it('describes frames in one English line', () => {
    expect(describeFrame({ type: 'arp', dst: BROADCAST_MAC, payload: { op: 'request', senderMac: '02:00:00:00:00:01', senderIp: '192.168.10.5', targetIp: '192.168.10.5' } }))
      .toBe('ARP announcement: 192.168.10.5 is at 02:00:00:00:00:01');
    expect(describeFrame({ type: 'ipv4', dst: '', payload: { src: '192.168.10.1', dst: '192.168.10.200', ttl: 64, proto: 'icmp', kind: 'time-exceeded' } }))
      .toBe('ICMP time exceeded 192.168.10.1 → 192.168.10.200');
    expect(describeFrame({ type: 'rt', dst: '', payload: { kind: 'data', label: 'cyclic data' } })).toBe('RT cyclic data');
    expect(describeFrame({ type: 'bpdu', dst: '', payload: {} })).toBe('BPDU (spanning tree)');
  });
});

describe('two hosts on one cable, hosts with several interfaces', () => {
  it('works without a switch', () => {
    const net = new Network();
    const a = net.addDevice(new Host({ id: 'a', ip: '192.168.10.1', mask: '255.255.255.0' }));
    net.addDevice(new Host({ id: 'b', ip: '192.168.10.2', mask: '255.255.255.0' }));
    net.connect('a', 'b', { latencyMs: 1 });
    const job = a.ping('192.168.10.2', { count: 1 });
    net.runUntilIdle();
    expect(job.results[0]).toMatchObject({ status: 'reply', rttMs: 4 });
    expect(net.probeBroadcast('a')).toEqual({ reached: ['b'], switches: [], loop: false, copies: 1 });
  });

  it('a dual-homed host uses the interface in the right subnet and does not route between them', () => {
    const net = new Network();
    const gw = net.addDevice(new Host({ id: 'gw1', role: 'gateway', interfaces: [
      { name: 'x1', ip: '192.168.10.40', mask: '255.255.255.0' },
      { name: 'x2', ip: '192.168.20.40', mask: '255.255.255.0' },
    ] }));
    const a = net.addDevice(new Host({ id: 'a', ip: '192.168.10.5', mask: '255.255.255.0', gateway: '192.168.10.40' }));
    const b = net.addDevice(new Host({ id: 'b', ip: '192.168.20.5', mask: '255.255.255.0' }));
    net.connect('gw1:x1', 'a');
    net.connect('gw1:x2', 'b');
    expect(gw.role).toBe('gateway');
    expect(gw.routeTo('192.168.20.5')).toMatchObject({ port: 2, direct: true });
    expect(gw.iface('x2').ip).toBe('192.168.20.40');
    expect(gw.linkUp('x2')).toBe(true);
    const direct = gw.ping('192.168.20.5', { count: 1 });
    const through = a.ping('192.168.20.5', { count: 1 });
    net.runUntilIdle();
    expect(direct.results[0].status).toBe('reply');
    // A host is not a router: the packet for B is delivered to GW1 by MAC address and ignored there.
    expect(through.results[0].status).toBe('timeout');
    expect(net.trace.find((e) => e.device === 'gw1' && e.reason === 'not-my-ip')).toBeDefined();
  });
});
