import { describe, it, expect } from 'vitest';
import { Network, Host, Switch, Router, ruleMatches, evaluateRules, checkFirewallRule, isMovement } from './index';
import type { FirewallRule } from './index';

/**
 * Control network 192.168.10.0/24 (ENG1 .200, PLC1 .10 on SW1) – R1 (.1 / 10.20.0.1) –
 * office network 10.20.0.0/24 (MES1 .50, PC .101 on SW2).
 */
function plant(o: { mesGateway?: string } = {}) {
  const net = new Network();
  const eng = net.addDevice(new Host({ id: 'eng1', ip: '192.168.10.200', mask: '255.255.255.0', gateway: '192.168.10.1' }));
  const plc = net.addDevice(new Host({ id: 'plc1', ip: '192.168.10.10', mask: '255.255.255.0', gateway: '192.168.10.1' }));
  const mes = net.addDevice(new Host({ id: 'mes1', ip: '10.20.0.50', mask: '255.255.255.0', gateway: o.mesGateway ?? '10.20.0.1' }));
  const pc = net.addDevice(new Host({ id: 'pc', ip: '10.20.0.101', mask: '255.255.255.0', gateway: '10.20.0.1' }));
  net.addDevice(new Switch({ id: 'sw1', ports: 8 }));
  net.addDevice(new Switch({ id: 'sw2', ports: 8 }));
  const r1 = net.addDevice(new Router({ id: 'r1', interfaces: [
    { name: 'ot', ip: '192.168.10.1', mask: '255.255.255.0' },
    { name: 'it', ip: '10.20.0.1', mask: '255.255.255.0' },
  ] }));
  net.connect('sw1:1', 'eng1');
  net.connect('sw1:2', 'plc1');
  net.connect('sw1:8', 'r1:ot', { id: 'UP-OT' });
  net.connect('sw2:8', 'r1:it', { id: 'UP-IT' });
  net.connect('sw2:1', 'mes1');
  net.connect('sw2:2', 'pc');
  plc.listen('tcp', 502, (req) => ({ served: req.src }));
  net.clearTrace();
  return { net, eng, plc, mes, pc, r1 };
}

const ping1 = (net: Network, from: Host, to: string, o: { ttl?: number } = {}) => {
  const job = from.ping(to, { count: 1, ...o });
  net.runUntilIdle();
  return job.results[0];
};
const req = (net: Network, from: Host, to: string, port: number, o: { proto?: 'tcp' | 'udp' } = {}) => {
  const job = from.request(to, port, 'q', o);
  net.runUntilIdle();
  return job;
};

describe('routing between two subnets', () => {
  it('pings through the router: next hop is the gateway, TTL drops by one', () => {
    const { net, eng, mes, r1 } = plant();
    const r = ping1(net, eng, '10.20.0.50');
    expect(r).toMatchObject({ status: 'reply', ttl: 63, hops: 1, from: '10.20.0.50' });
    // ENG1 asked for the gateway's MAC address, never for MES1's.
    expect(eng.arpTable().map((e) => e.ip)).toEqual(['192.168.10.1']);
    expect(eng.routeTo('10.20.0.50')).toEqual({ port: 1, nextHop: '192.168.10.1', direct: false });
    // One frame id from end to end; the router rewrites the MAC addresses and decrements the TTL.
    const echo = net.trace.filter((e) => e.frame?.type === 'ipv4' && e.frame.payload.kind === 'echo-request');
    expect(new Set(echo.map((e) => e.frameId)).size).toBe(1);
    expect(echo.filter(isMovement).map((e) => `${e.kind} ${e.device} w${e.wave} ttl${(e.frame!.payload as { ttl: number }).ttl}`)).toEqual([
      'send eng1 w0 ttl64', 'forward sw1 w1 ttl64', 'forward r1 w2 ttl63', 'forward sw2 w3 ttl63',
    ]);
    const hopOt = echo.find((e) => e.device === 'eng1' && e.kind === 'send')!.frame!;
    const hopIt = echo.find((e) => e.device === 'r1' && e.kind === 'forward')!.frame!;
    expect([hopOt.src, hopOt.dst]).toEqual([eng.mac, r1.iface('ot').mac]);
    expect([hopIt.src, hopIt.dst]).toEqual([r1.iface('it').mac, mes.mac]);
    expect(r1.arpTable().map((e) => [e.ip, e.port])).toEqual([['10.20.0.50', 2], ['192.168.10.200', 1]]);
  });

  it('lists its routes and answers pings to its own addresses', () => {
    const { net, eng, r1 } = plant();
    expect(r1.routes()).toEqual([
      { dst: '192.168.10.0/24', via: '', iface: 'ot', kind: 'connected', usable: true },
      { dst: '10.20.0.0/24', via: '', iface: 'it', kind: 'connected', usable: true },
    ]);
    expect(r1.lookupRoute('10.20.0.77')).toEqual({ iface: 'it', nextHop: '10.20.0.77' });
    expect(r1.lookupRoute('172.16.0.1')).toBeNull();
    expect(ping1(net, eng, '192.168.10.1')).toMatchObject({ status: 'reply', ttl: 64, hops: 0 });
    // The far-side address belongs to the router as well.
    expect(ping1(net, eng, '10.20.0.1')).toMatchObject({ status: 'reply', ttl: 64, from: '10.20.0.1' });
  });

  it('the target needs a way back: no gateway on the far host means timeout', () => {
    const { net, eng } = plant({ mesGateway: '' });
    expect(ping1(net, eng, '10.20.0.50').status).toBe('timeout');
    expect(net.trace.some((e) => e.device === 'mes1' && e.kind === 'deliver' && e.summary.startsWith('ICMP echo request'))).toBe(true);
    expect(net.trace.find((e) => e.device === 'mes1' && e.kind === 'drop')).toMatchObject({ reason: 'no-route', info: { cause: 'no-gateway' } });
  });

  it('a wrong gateway address on the host shows as unreachable from the host itself', () => {
    const { net, eng } = plant();
    expect(eng.configure({ gateway: '192.168.10.254' })).toEqual([]);
    expect(ping1(net, eng, '10.20.0.50')).toMatchObject({ status: 'unreachable', from: '192.168.10.200' });
    // Devices in the own subnet are not affected by the gateway setting.
    expect(ping1(net, eng, '192.168.10.10').status).toBe('reply');
  });

  it('reports a missing route and an absent host differently', () => {
    const { net, eng } = plant();
    expect(ping1(net, eng, '172.16.0.5')).toMatchObject({ status: 'unreachable', code: 'net-unreachable', from: '192.168.10.1' });
    expect(net.trace.find((e) => e.device === 'r1' && e.kind === 'drop')).toMatchObject({ reason: 'no-route', info: { dst: '172.16.0.5' } });
    // The subnet exists but nobody has the address: the router's ARP stays unanswered and it drops silently.
    net.clearTrace();
    expect(ping1(net, eng, '10.20.0.99').status).toBe('timeout');
    expect(net.trace.find((e) => e.device === 'r1' && e.kind === 'drop')).toMatchObject({ reason: 'arp-timeout', info: { nextHop: '10.20.0.99' } });
    const tcp = req(net, eng, '10.20.0.99', 502);
    expect(tcp).toMatchObject({ status: 'timeout', stage: 'connect' });
    const noNet = req(net, eng, '172.16.0.5', 502);
    expect(noNet.status).toBe('unreachable');
  });

  it('discards a packet whose TTL runs out and tells the sender', () => {
    const { net, eng } = plant();
    expect(ping1(net, eng, '10.20.0.50', { ttl: 1 })).toEqual({ seq: 1, status: 'ttl-exceeded', from: '192.168.10.1' });
    expect(net.trace.find((e) => e.reason === 'ttl-expired')).toMatchObject({ device: 'r1', kind: 'drop' });
    expect(ping1(net, eng, '10.20.0.50', { ttl: 2 }).status).toBe('reply');
  });

  it('loses the connected route while the interface has no link', () => {
    const { net, eng, r1 } = plant();
    net.setLinkUp('UP-IT', false);
    expect(r1.linkUp('it')).toBe(false);
    expect(r1.routes()[1]).toMatchObject({ iface: 'it', usable: false });
    expect(ping1(net, eng, '10.20.0.50')).toMatchObject({ status: 'unreachable', code: 'net-unreachable' });
    net.setLinkUp('UP-IT', true);
    expect(ping1(net, eng, '10.20.0.50').status).toBe('reply');
  });

  it('does not forward broadcasts and ignores layer-2 real-time frames', () => {
    const { net, eng, mes } = plant();
    expect(net.probeBroadcast('eng1').reached).toEqual(['plc1', 'r1']);
    mes.startCapture();
    eng.announce();
    eng.sendFrame('01:0E:CF:00:00:00', 'rt', { kind: 'identify', name: 'x' });
    net.runUntilIdle();
    expect(mes.capture.frames).toEqual([]);
    expect(net.trace.filter((e) => e.device === 'r1' && e.kind === 'ignore').map((e) => e.reason)).toEqual(['not-for-me', 'not-for-me']);
  });

  it('can be re-addressed; hosts must follow with their gateway setting', () => {
    const { net, eng, r1 } = plant();
    expect(r1.configure('ot', { ip: '192.168.10.999' }).map((i) => i.code)).toEqual(['invalid-ip']);
    expect(r1.configure('ot', { ip: '192.168.10.254' })).toEqual([]);
    net.runUntilIdle();
    expect(r1.iface('ot').ip).toBe('192.168.10.254');
    expect(ping1(net, eng, '10.20.0.50').status).toBe('unreachable');
    eng.configure({ gateway: '192.168.10.254' });
    expect(ping1(net, eng, '10.20.0.50').status).toBe('reply');
  });
});

describe('static routes', () => {
  /** A (192.168.10.5) – R1 – 10.0.0.0/30 – R2 – C (192.168.30.5). */
  function chain(o: { backRoute?: boolean } = {}) {
    const net = new Network();
    const a = net.addDevice(new Host({ id: 'a', ip: '192.168.10.5', mask: '255.255.255.0', gateway: '192.168.10.1' }));
    const c = net.addDevice(new Host({ id: 'c', ip: '192.168.30.5', mask: '255.255.255.0', gateway: '192.168.30.1' }));
    const r1 = net.addDevice(new Router({ id: 'r1', interfaces: [
      { name: 'lan', ip: '192.168.10.1', mask: '255.255.255.0' }, { name: 'wan', ip: '10.0.0.1', mask: '255.255.255.252' },
    ], routes: [{ dst: '192.168.30.0/24', via: '10.0.0.2' }] }));
    const r2 = net.addDevice(new Router({ id: 'r2', interfaces: [
      { name: 'wan', ip: '10.0.0.2', mask: '255.255.255.252' }, { name: 'lan', ip: '192.168.30.1', mask: '255.255.255.0' },
    ], routes: o.backRoute === false ? [] : [{ dst: '192.168.10.0/24', via: '10.0.0.1' }] }));
    net.connect('a', 'r1:lan');
    net.connect('r1:wan', 'r2:wan');
    net.connect('r2:lan', 'c');
    net.clearTrace();
    return { net, a, c, r1, r2 };
  }

  it('reach a network behind a second router', () => {
    const { net, a, r1 } = chain();
    expect(ping1(net, a, '192.168.30.5')).toMatchObject({ status: 'reply', ttl: 62, hops: 2 });
    expect(r1.routes()).toEqual([
      { dst: '192.168.10.0/24', via: '', iface: 'lan', kind: 'connected', usable: true },
      { dst: '10.0.0.0/30', via: '', iface: 'wan', kind: 'connected', usable: true },
      { dst: '192.168.30.0/24', via: '10.0.0.2', iface: 'wan', kind: 'static', usable: true },
    ]);
    expect(r1.lookupRoute('192.168.30.77')).toEqual({ iface: 'wan', nextHop: '10.0.0.2' });
  });

  it('need a route back as well', () => {
    const { net, a } = chain({ backRoute: false });
    expect(ping1(net, a, '192.168.30.5').status).toBe('timeout');
    expect(net.trace.find((e) => e.device === 'r2' && e.kind === 'drop')).toMatchObject({ reason: 'no-route', info: { dst: '192.168.10.5' } });
  });

  it('prefer the longest matching prefix and can be replaced or removed', () => {
    const { net, a, r1 } = chain();
    r1.addRoute({ dst: '0.0.0.0/0', via: '192.168.10.99' });
    expect(r1.lookupRoute('8.8.8.8')).toEqual({ iface: 'lan', nextHop: '192.168.10.99' });
    // The /24 still wins over the default route for its own range.
    expect(r1.lookupRoute('192.168.30.5')).toEqual({ iface: 'wan', nextHop: '10.0.0.2' });
    expect(ping1(net, a, '192.168.30.5').status).toBe('reply');
    r1.addRoute({ dst: '192.168.30.0/24', via: '192.168.10.99' });
    expect(r1.routes().filter((r) => r.kind === 'static')).toHaveLength(2);
    expect(r1.lookupRoute('192.168.30.5')?.nextHop).toBe('192.168.10.99');
    r1.removeRoute('192.168.30.0/24');
    r1.removeRoute('0.0.0.0/0');
    expect(ping1(net, a, '192.168.30.5')).toMatchObject({ status: 'unreachable', code: 'net-unreachable', from: '192.168.10.1' });
    // A next hop that is on no connected subnet makes the route unusable.
    r1.setRoutes([{ dst: '192.168.30.0/24', via: '172.16.0.1' }]);
    expect(r1.routes()[2]).toMatchObject({ usable: false, iface: '' });
    expect(() => r1.addRoute({ dst: 'banana', via: '10.0.0.2' })).toThrow(/not a CIDR block/);
    expect(() => r1.addRoute({ dst: '10.9.0.0/16', via: 'gw' })).toThrow(/not an IPv4 address/);
  });

  it('a routing loop ends when the TTL is used up', () => {
    const { net, a, r1, r2 } = chain();
    r1.setRoutes([{ dst: '0.0.0.0/0', via: '10.0.0.2' }]);
    r2.setRoutes([{ dst: '0.0.0.0/0', via: '10.0.0.1' }]);
    const r = ping1(net, a, '172.16.9.9');
    expect(r.status).toBe('ttl-exceeded');
    expect(net.stats.storm).toBe(false);
    // 64 hops, bouncing between the two routers.
    expect(net.trace.filter((e) => e.kind === 'forward' && e.summary.startsWith('ICMP echo request'))).toHaveLength(63);
  });
});

describe('firewall', () => {
  const rules: FirewallRule[] = [
    { action: 'allow', src: '10.20.0.50', dst: '192.168.10.10', proto: 'tcp', dport: 502, comment: 'MES reads the PLC' },
    { action: 'allow', src: '192.168.10.0/24', dst: 'any', proto: 'icmp' },
  ];

  it('lets everything through by default', () => {
    const { net, pc, r1 } = plant();
    expect(r1.firewall).toMatchObject({ defaultPolicy: 'allow', rules: [], defaultHits: 0 });
    expect(req(net, pc, '192.168.10.10', 502).status).toBe('ok');
    expect(r1.firewall.defaultHits).toBe(1);
  });

  it('applies the first matching rule to new connections and lets their answers back in', () => {
    const { net, eng, mes, pc, r1 } = plant();
    r1.setFirewall({ defaultPolicy: 'deny', rules });

    // Allowed by rule 1. Four packets cross the firewall (SYN, SYN-ACK, request, response): one hit.
    const ok = req(net, mes, '192.168.10.10', 502);
    expect(ok).toMatchObject({ status: 'ok', response: { served: '10.20.0.50' } });
    expect(r1.firewall.rules.map((r) => r.hits)).toEqual([1, 0]);
    expect(r1.firewall.defaultHits).toBe(0);
    expect(r1.connections()).toMatchObject([{ proto: 'tcp', src: '10.20.0.50', sport: 49152, dst: '192.168.10.10', dport: 502, natSrc: '10.20.0.50', natDst: '192.168.10.10' }]);

    // Another office PC is not in the rule: silently dropped, so the client times out.
    net.clearTrace();
    const denied = req(net, pc, '192.168.10.10', 502);
    expect(denied).toMatchObject({ status: 'timeout', stage: 'connect' });
    expect(r1.firewall.defaultHits).toBe(1);
    expect(net.trace.find((e) => e.reason === 'acl-deny')).toMatchObject({ kind: 'drop', device: 'r1', port: 2, info: { rule: 'default' } });
    expect(r1.firewall.log).toHaveLength(1);
    expect(r1.firewall.log[0]).toMatchObject({ src: '10.20.0.101', dst: '192.168.10.10', proto: 'tcp', sport: 49152, dport: 502, ruleIndex: 'default', inIf: 'it', outIf: 'ot' });
    expect(r1.firewall.log[0].tMs).toBeGreaterThan(0);

    // Right source, wrong port.
    expect(req(net, mes, '192.168.10.10', 80).status).toBe('timeout');
    expect(r1.firewall.defaultHits).toBe(2);

    // ICMP is allowed from the control network only; the echo replies come back statefully.
    const out = eng.ping('10.20.0.50', { count: 4 });
    net.runUntilIdle();
    expect(out.received).toBe(4);
    expect(r1.firewall.rules[1].hits).toBe(1);
    expect(ping1(net, mes, '192.168.10.10').status).toBe('timeout');
    expect(r1.firewall.defaultHits).toBe(3);
  });

  it('tests a packet against the rules without sending anything', () => {
    const { net, r1 } = plant();
    r1.setFirewall({ defaultPolicy: 'deny', rules });
    const sent = net.stats.framesSent;
    expect(r1.evaluate({ src: '10.20.0.50', dst: '192.168.10.10', proto: 'tcp', dport: 502 })).toEqual({ action: 'allow', ruleIndex: 0, rule: r1.firewall.rules[0] });
    expect(r1.evaluate({ src: '10.20.0.101', dst: '192.168.10.10', proto: 'tcp', dport: 502 })).toEqual({ action: 'deny', ruleIndex: 'default' });
    expect(r1.evaluate({ src: '192.168.10.200', dst: '10.20.0.50', proto: 'icmp' })).toMatchObject({ action: 'allow', ruleIndex: 1 });
    expect(r1.evaluate({ src: '192.168.10.200', dst: '10.20.0.50', proto: 'udp', dport: 53 })).toMatchObject({ action: 'deny', ruleIndex: 'default' });
    expect(r1.firewall.rules.map((r) => r.hits)).toEqual([0, 0]);
    expect(r1.firewall.defaultHits).toBe(0);
    expect(net.stats.framesSent).toBe(sent);
    expect(net.trace).toHaveLength(0);
  });

  it('resets its hit counters and drop log', () => {
    const { net, mes, pc, r1 } = plant();
    r1.setFirewall({ defaultPolicy: 'deny', rules });
    req(net, mes, '192.168.10.10', 502);
    req(net, pc, '192.168.10.10', 502);
    expect([r1.firewall.rules[0].hits, r1.firewall.defaultHits, r1.firewall.log.length]).toEqual([1, 1, 1]);
    r1.resetHits();
    expect([r1.firewall.rules[0].hits, r1.firewall.defaultHits, r1.firewall.log.length]).toEqual([0, 0, 1]);
    r1.clearFirewallLog();
    expect(r1.firewall.log).toEqual([]);
  });

  it('order matters: the first match decides', () => {
    const { net, mes, r1 } = plant();
    r1.setFirewall({ defaultPolicy: 'allow', rules: [
      { action: 'deny', src: '10.20.0.0/24', dst: '192.168.10.0/24', proto: 'any', comment: 'office may not reach the machines' },
      { action: 'allow', src: '10.20.0.50', dst: '192.168.10.10', proto: 'tcp', dport: 502 },
    ] });
    net.clearTrace();
    expect(req(net, mes, '192.168.10.10', 502).status).toBe('timeout');
    expect(net.trace.find((e) => e.reason === 'acl-deny')?.info).toEqual({ rule: 1, comment: 'office may not reach the machines' });
    expect(r1.firewall.log[0].ruleIndex).toBe(0);
    // Put the specific allow rule in front of the general deny rule.
    r1.removeRule(1);
    r1.addRule({ action: 'allow', src: '10.20.0.50', dst: '192.168.10.10', proto: 'tcp', dport: 502 }, 0);
    expect(r1.firewall.rules.map((r) => r.action)).toEqual(['allow', 'deny']);
    expect(req(net, mes, '192.168.10.10', 502).status).toBe('ok');
    // The new rule decided one connection; the deny rule keeps its hit from before.
    expect(r1.firewall.rules.map((r) => r.hits)).toEqual([1, 1]);
  });

  it('matches port ranges and protocols', () => {
    const rule: FirewallRule = { action: 'allow', src: 'any', dst: '192.168.10.0/24', proto: 'tcp', dport: [500, 510] };
    expect(ruleMatches(rule, { src: '1.2.3.4', dst: '192.168.10.10', proto: 'tcp', dport: 502 })).toBe(true);
    expect(ruleMatches(rule, { src: '1.2.3.4', dst: '192.168.10.10', proto: 'tcp', dport: 500 })).toBe(true);
    expect(ruleMatches(rule, { src: '1.2.3.4', dst: '192.168.10.10', proto: 'tcp', dport: 511 })).toBe(false);
    expect(ruleMatches(rule, { src: '1.2.3.4', dst: '192.168.10.10', proto: 'udp', dport: 502 })).toBe(false);
    expect(ruleMatches(rule, { src: '1.2.3.4', dst: '192.168.11.10', proto: 'tcp', dport: 502 })).toBe(false);
    const anyPort: FirewallRule = { action: 'deny', src: '10.20.0.0/24', dst: 'any', proto: 'any', dport: 80 };
    expect(ruleMatches(anyPort, { src: '10.20.0.7', dst: '8.8.8.8', proto: 'udp', dport: 80 })).toBe(true);
    // A rule with a port never matches ICMP.
    expect(ruleMatches(anyPort, { src: '10.20.0.7', dst: '8.8.8.8', proto: 'icmp' })).toBe(false);
    expect(evaluateRules([rule, anyPort], 'deny', { src: '10.20.0.7', dst: '192.168.10.10', proto: 'tcp', dport: 505 })).toEqual({ action: 'allow', ruleIndex: 0, rule });
    expect(evaluateRules([], 'allow', { src: '10.20.0.7', dst: '192.168.10.10', proto: 'tcp', dport: 505 })).toEqual({ action: 'allow', ruleIndex: 'default' });
  });

  it('rejects rules that make no sense', () => {
    const { r1 } = plant();
    expect(checkFirewallRule({ action: 'allow', src: 'any', dst: 'any', proto: 'any' })).toBeNull();
    expect(checkFirewallRule({ action: 'allow', src: 'banana', dst: 'any', proto: 'any' })).toMatch(/src "banana"/);
    expect(checkFirewallRule({ action: 'allow', src: 'any', dst: 'any', proto: 'icmp', dport: 80 })).toMatch(/ICMP has no ports/);
    expect(checkFirewallRule({ action: 'allow', src: 'any', dst: 'any', proto: 'tcp', dport: [510, 500] })).toMatch(/ascending range/);
    expect(checkFirewallRule({ action: 'allow', src: 'any', dst: 'any', proto: 'tcp', dport: 70000 })).toMatch(/not a port/);
    expect(() => r1.addRule({ action: 'deny', src: '10.20.0.0/33', dst: 'any', proto: 'any' })).toThrow(/firewall rule/);
    expect(() => r1.setFirewall({ rules: [{ action: 'deny', src: 'any', dst: 'x', proto: 'any' }] })).toThrow(/firewall rule/);
    expect(r1.firewall.rules).toEqual([]);
  });

  it('filters forwarded traffic only: the router itself still answers', () => {
    const { net, pc, r1 } = plant();
    r1.setFirewall({ defaultPolicy: 'deny', rules: [] });
    expect(ping1(net, pc, '10.20.0.1').status).toBe('reply');
    expect(req(net, pc, '10.20.0.1', 80).status).toBe('refused');
    expect(req(net, pc, '10.20.0.1', 161, { proto: 'udp' }).status).toBe('refused');
    expect(r1.firewall.defaultHits).toBe(0);
  });

  it('forgets idle connections, and all of them when the rules change', () => {
    const { net, mes, r1 } = plant();
    r1.setFirewall({ defaultPolicy: 'deny', rules });
    req(net, mes, '192.168.10.10', 502);
    expect(r1.connections()).toHaveLength(1);
    expect(r1.connections()[0].idleS).toBeLessThan(0.001);
    net.runFor(30000);
    expect(r1.connections()[0].idleS).toBeCloseTo(30, 1);
    net.runFor(31000);
    expect(r1.connections()).toEqual([]);
    req(net, mes, '192.168.10.10', 502);
    expect(r1.connections()).toHaveLength(1);
    r1.addRule({ action: 'deny', src: 'any', dst: 'any', proto: 'udp' });
    expect(r1.connections()).toEqual([]);
  });
});

describe('NAT', () => {
  it('1:1 NAT lets two machines with identical addresses live on one plant network', () => {
    const net = new Network();
    const scada = net.addDevice(new Host({ id: 'scada1', ip: '10.20.0.100', mask: '255.255.255.0' }));
    net.addDevice(new Switch({ id: 'plant', ports: 8 }));
    net.connect('plant:1', 'scada1');
    const machine = (n: number) => {
      const plc = net.addDevice(new Host({ id: `plc${n}`, ip: '192.168.0.10', mask: '255.255.255.0', gateway: '192.168.0.1' }));
      const nat = net.addDevice(new Router({ id: `nat${n}`, interfaces: [
        { name: 'inside', ip: '192.168.0.1', mask: '255.255.255.0' }, { name: 'outside', ip: `10.20.0.${n}0`, mask: '255.255.255.0' },
      ], nat: [{ type: 'static', inside: '192.168.0.10', outside: `10.20.0.${n}1` }] }));
      net.connect(`nat${n}:inside`, `plc${n}`);
      net.connect(`plant:${n + 1}`, `nat${n}:outside`);
      plc.listen('tcp', 502, (r) => ({ machine: n, client: r.src, to: r.dst }));
      return { plc, nat };
    };
    const m1 = machine(1);
    const m2 = machine(2);
    net.clearTrace();

    const a = scada.request('10.20.0.11', 502, 'read');
    const b = scada.request('10.20.0.21', 502, 'read');
    net.runUntilIdle();
    // Each PLC sees the real client address and its own inside address.
    expect(a).toMatchObject({ status: 'ok', response: { machine: 1, client: '10.20.0.100', to: '192.168.0.10' } });
    expect(b).toMatchObject({ status: 'ok', response: { machine: 2, client: '10.20.0.100', to: '192.168.0.10' } });
    // The router answers ARP for the outside address (proxy ARP).
    expect(scada.arpLookup('10.20.0.11')).toBe(m1.nat.iface('outside').mac);
    expect(scada.arpLookup('10.20.0.21')).toBe(m2.nat.iface('outside').mac);
    expect(net.trace.filter((e) => e.kind === 'nat' && e.device === 'nat1').map((e) => e.info)).toEqual([
      { field: 'dst', from: '10.20.0.11:502', to: '192.168.0.10:502' },
      { field: 'src', from: '192.168.0.10:502', to: '10.20.0.11:502' },
      { field: 'dst', from: '10.20.0.11:502', to: '192.168.0.10:502' },
      { field: 'src', from: '192.168.0.10:502', to: '10.20.0.11:502' },
    ]);
    expect(m1.nat.connections()).toMatchObject([{ src: '10.20.0.100', dst: '10.20.0.11', natSrc: '10.20.0.100', natDst: '192.168.0.10', natDport: 502 }]);
    expect(m1.nat.nat).toEqual([{ type: 'static', inside: '192.168.0.10', outside: '10.20.0.11' }]);

    // Connections started inside leave with the outside address.
    net.clearTrace();
    const out = m1.plc.ping('10.20.0.100', { count: 1 });
    net.runUntilIdle();
    expect(out.results[0]).toMatchObject({ status: 'reply', from: '10.20.0.100' });
    const atScada = net.trace.find((e) => e.device === 'scada1' && e.kind === 'deliver' && e.frame?.type === 'ipv4');
    expect(atScada?.frame?.payload).toMatchObject({ src: '10.20.0.11', dst: '10.20.0.100' });
    expect(ping1(net, scada, '10.20.0.21').status).toBe('reply');
  });

  it('1:1 NAT maps whole blocks address by address', () => {
    const net = new Network();
    const out = net.addDevice(new Host({ id: 'out', ip: '10.20.0.100', mask: '255.255.255.0' }));
    const in7 = net.addDevice(new Host({ id: 'in7', ip: '192.168.0.7', mask: '255.255.255.0', gateway: '192.168.0.1' }));
    const nat = net.addDevice(new Router({ id: 'nat', interfaces: [
      { name: 'inside', ip: '192.168.0.1', mask: '255.255.255.0' }, { name: 'outside', ip: '10.20.0.1', mask: '255.255.255.0' },
    ] }));
    net.connect('nat:inside', 'in7');
    net.connect('nat:outside', 'out');
    nat.setNat([{ type: 'static', inside: '192.168.0.0/28', outside: '10.20.0.16/28' }]);
    in7.listen('udp', 2222, () => 'pong');
    // .7 inside appears as .16 + 7 = .23 outside.
    expect(req(net, out, '10.20.0.23', 2222, { proto: 'udp' })).toMatchObject({ status: 'ok', response: 'pong' });
    expect(() => nat.setNat([{ type: 'static', inside: '192.168.0.0/28', outside: '10.20.0.16/29' }])).toThrow(/same size/);
    expect(() => nat.setNat([{ type: 'static', inside: 'x', outside: '10.20.0.16' }])).toThrow(/NAT/);
  });

  /** Machine network 192.168.10.0/24 behind R (lan .1, wan 10.20.0.1); the office PC has NO gateway. */
  function behindNat() {
    const net = new Network();
    const pc = net.addDevice(new Host({ id: 'pc', ip: '10.20.0.101', mask: '255.255.255.0' }));
    const plc = net.addDevice(new Host({ id: 'plc1', ip: '192.168.10.10', mask: '255.255.255.0', gateway: '192.168.10.1' }));
    const hmi = net.addDevice(new Host({ id: 'hmi1', ip: '192.168.10.20', mask: '255.255.255.0', gateway: '192.168.10.1' }));
    net.addDevice(new Switch({ id: 'sw', ports: 4 }));
    const r = net.addDevice(new Router({ id: 'r', interfaces: [
      { name: 'lan', ip: '192.168.10.1', mask: '255.255.255.0' }, { name: 'wan', ip: '10.20.0.1', mask: '255.255.255.0' },
    ] }));
    net.connect('sw:1', 'plc1');
    net.connect('sw:2', 'hmi1');
    net.connect('sw:4', 'r:lan');
    net.connect('r:wan', 'pc');
    plc.listen('tcp', 502, (q) => ({ client: q.src, port: q.dport }));
    pc.listen('tcp', 80, (q) => ({ client: q.src, sport: q.sport }));
    return { net, pc, plc, hmi, r };
  }

  it('port forwarding publishes one service on the router\'s own address', () => {
    const { net, pc, r } = behindNat();
    r.setNat([
      { type: 'port-forward', proto: 'tcp', outsidePort: 502, toIp: '192.168.10.10' },
      { type: 'port-forward', proto: 'tcp', outsidePort: 8502, toIp: '192.168.10.10', toPort: 502 },
    ]);
    expect(req(net, pc, '10.20.0.1', 502)).toMatchObject({ status: 'ok', response: { client: '10.20.0.101', port: 502 } });
    expect(req(net, pc, '10.20.0.1', 8502)).toMatchObject({ status: 'ok', response: { port: 502 } });
    // Anything else on the router's address is not forwarded.
    expect(req(net, pc, '10.20.0.1', 80).status).toBe('refused');
    // The inside addresses themselves stay out of reach: the PC has no route to them.
    expect(req(net, pc, '192.168.10.10', 502).status).toBe('no-route');
    expect(r.connections().map((c) => [c.dst, c.dport, c.natDst, c.natDport])).toEqual([
      ['10.20.0.1', 502, '192.168.10.10', 502], ['10.20.0.1', 8502, '192.168.10.10', 502],
    ]);
  });

  it('port forwarding is still subject to the firewall (matched on the translated destination)', () => {
    const { net, pc, r } = behindNat();
    r.setNat([{ type: 'port-forward', proto: 'tcp', outsidePort: 502, toIp: '192.168.10.10' }]);
    r.setFirewall({ defaultPolicy: 'deny', rules: [] });
    expect(req(net, pc, '10.20.0.1', 502).status).toBe('timeout');
    r.setFirewall({ rules: [{ action: 'allow', src: '10.20.0.101', dst: '192.168.10.10', proto: 'tcp', dport: 502 }] });
    expect(req(net, pc, '10.20.0.1', 502).status).toBe('ok');
    expect(r.firewall.rules[0].hits).toBe(1);
  });

  it('masquerading hides the inside network behind the router\'s outside address', () => {
    const { net, pc, plc, hmi, r } = behindNat();
    // Without NAT the PC cannot answer: it has no route to 192.168.10.0/24.
    expect(req(net, hmi, '10.20.0.101', 80).status).toBe('timeout');
    r.setNat([{ type: 'masquerade', outIf: 'wan' }]);
    expect(req(net, hmi, '10.20.0.101', 80)).toMatchObject({ status: 'ok', response: { client: '10.20.0.1' } });
    expect(ping1(net, plc, '10.20.0.101').status).toBe('reply');
    expect(pc.arpTable().map((e) => e.ip)).toEqual(['10.20.0.1']);
    expect(() => r.setNat([{ type: 'masquerade', outIf: 'dmz' }])).toThrow(/no interface "dmz"/);
  });

  it('masquerading keeps two inside clients apart even when they pick the same source port', () => {
    const { net, plc, hmi, r } = behindNat();
    r.setNat([{ type: 'masquerade', outIf: 'wan' }]);
    // Both hosts start with ephemeral port 49152.
    const a = plc.request('10.20.0.101', 80, 'a');
    const b = hmi.request('10.20.0.101', 80, 'b');
    net.runUntilIdle();
    expect(a).toMatchObject({ status: 'ok', response: { client: '10.20.0.1', sport: 49152 } });
    expect(b).toMatchObject({ status: 'ok', response: { client: '10.20.0.1', sport: 20000 } });
    expect(r.connections().map((c) => [c.src, c.sport, c.natSrc, c.natSport])).toEqual([
      ['192.168.10.10', 49152, '10.20.0.1', 49152], ['192.168.10.20', 49152, '10.20.0.1', 20000],
    ]);
  });
});
