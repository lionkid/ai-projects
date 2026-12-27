import { describe, expect, it } from 'vitest';
import {
  MASK24, PLAN, PingLedger, andNetwork, buildFaults, buildLan, buildRouted, conflictPeer, duplicateFixed, frameFields, frameKind,
  gatewayWorks, hadArpExchange, maskFixed, onPlan, planWarning, plcReachedOnPlan, privateBlock, restoreHosts, returnPathWorks, runPing, staleArpHint, subnetInfo,
} from './logic';

describe('lan: PLC1 on its factory address', () => {
  it('the factory address is in another subnet: no route, and nothing leaves ENG1', () => {
    const lab = buildLan();
    const run = runPing(lab, 'eng1', PLAN.plcFactory);
    expect(run.result.status).toBe('no-route');
    expect(run.events.some((e) => e.kind === 'send')).toBe(false);
    expect(plcReachedOnPlan(lab, run)).toBe(false);
  });

  it('the planned address is not in use yet: ARP stays unanswered', () => {
    const lab = buildLan();
    const run = runPing(lab, 'eng1', PLAN.plc1);
    expect(run.result.status).toBe('unreachable');
    expect(run.arpRequest).toBe(true);
    expect(run.arpReply).toBe(false);
    expect(hadArpExchange(run)).toBe(false);
  });

  it('set-plc-ip: planned address and mask, verified by a ping that PLC1 answers', () => {
    const lab = buildLan();
    lab.host('plc1').configure({ ip: PLAN.plc1, mask: MASK24 });
    lab.net.runUntilIdle();
    const run = runPing(lab, 'eng1', PLAN.plc1);
    expect(run.ok).toBe(true);
    expect(run.responder).toBe('plc1');
    expect(plcReachedOnPlan(lab, run)).toBe(true);
    expect(planWarning(lab, run)).toBeNull();
    // A ping to another device proves nothing about PLC1.
    expect(plcReachedOnPlan(lab, runPing(lab, 'eng1', PLAN.hmi1))).toBe(false);
  });

  it('set-plc-ip: a /16 mask answers the ping but is not the plan', () => {
    const lab = buildLan();
    lab.host('plc1').configure({ ip: PLAN.plc1, mask: '255.255.0.0' });
    lab.net.runUntilIdle();
    const run = runPing(lab, 'eng1', PLAN.plc1);
    expect(run.ok).toBe(true);
    expect(onPlan(lab.host('plc1'))).toBe(false);
    expect(plcReachedOnPlan(lab, run)).toBe(false);
    expect(planWarning(lab, run)).toContain('/16');
  });

  it('set-plc-ip: HMI1 answering on the planned address does not count', () => {
    const lab = buildLan();
    lab.host('hmi1').configure({ ip: PLAN.plc1 });
    lab.net.runUntilIdle();
    const run = runPing(lab, 'eng1', PLAN.plc1);
    expect(run.ok).toBe(true);
    expect(run.responder).toBe('hmi1');
    expect(plcReachedOnPlan(lab, run)).toBe(false);
  });

  it('watch-arp: the first ping asks by ARP, the second uses the cache, a cleared cache asks again', () => {
    const lab = buildLan();
    const first = runPing(lab, 'eng1', PLAN.hmi1);
    expect(hadArpExchange(first)).toBe(true);
    expect(first.events.filter((e) => e.kind === 'send').map((e) => frameKind(e.frame))).toEqual(['arp-request', 'arp-reply', 'echo-request', 'echo-reply']);
    const second = runPing(lab, 'eng1', PLAN.hmi1);
    expect(second.ok).toBe(true);
    expect(hadArpExchange(second)).toBe(false);
    for (const h of lab.hosts) h.clearArp();
    expect(hadArpExchange(runPing(lab, 'eng1', PLAN.hmi1))).toBe(true);
  });

  it('frame fields: the ARP request is a broadcast, the reply is addressed to the asker', () => {
    const lab = buildLan();
    const run = runPing(lab, 'eng1', PLAN.hmi1);
    const sends = run.events.filter((e) => e.kind === 'send');
    const request = frameFields(lab, sends[0].frame!);
    expect(request[0]).toMatchObject({ label: '目的 MAC', value: 'FF:FF:FF:FF:FF:FF' });
    expect(request[1].value).toBe('02:00:00:00:00:01（ENG1）');
    expect(request[3].value).toContain(`誰是 ${PLAN.hmi1}`);
    const reply = frameFields(lab, sends[1].frame!);
    expect(reply[0].value).toBe('02:00:00:00:00:01（ENG1）');
    expect(reply[1].value).toBe('02:00:00:00:00:03（HMI1）');
    const echo = frameFields(lab, sends[2].frame!);
    expect(echo.find((f) => f.label === '目的 IP')).toEqual({ label: '目的 IP', value: PLAN.hmi1 });
    expect(echo.find((f) => f.label === 'TTL')?.value).toBe('64');
  });
});

describe('faults: duplicate address and wrong mask', () => {
  it('starts with PLC1 and HMI2 on the same address, both aware of it', () => {
    const lab = buildFaults();
    expect(conflictPeer(lab, lab.host('plc1'))?.id).toBe('hmi2');
    expect(conflictPeer(lab, lab.host('hmi2'))?.id).toBe('plc1');
    expect(lab.host('plc1').ipConflict).not.toBeNull();
    expect(lab.host('hmi2').ipConflict).not.toBeNull();
    expect(conflictPeer(lab, lab.host('eng1'))).toBeNull();
  });

  it('the same address is answered by PLC1 once and by HMI2 the next time', () => {
    const lab = buildFaults();
    const a = runPing(lab, 'eng1', PLAN.plc1);
    const b = runPing(lab, 'eng1', PLAN.plc1);
    expect([a.ok, b.ok]).toEqual([true, true]);
    expect([a.responder, b.responder]).toEqual(['plc1', 'hmi2']);
    expect(planWarning(lab, b)).toContain('PLC1 和 HMI2');
  });

  it('fix-duplicate-ip: HMI2 gets its own address and ENG1 reaches both devices', () => {
    const lab = buildFaults();
    const ledger = new PingLedger();
    ledger.record(runPing(lab, 'eng1', PLAN.plc1));
    ledger.record(runPing(lab, 'eng1', PLAN.plc1));
    expect(duplicateFixed(lab, ledger)).toBe(false);

    lab.host('hmi2').configure({ ip: PLAN.hmi2 });
    lab.net.runUntilIdle();
    ledger.settingsChanged();
    expect(conflictPeer(lab, lab.host('plc1'))).toBeNull();
    expect(duplicateFixed(lab, ledger)).toBe(false); // not verified yet: the pings above were made before the change

    // ENG1 still has HMI2's MAC address cached for .10: the echo goes to HMI2, which no longer answers for it.
    const stale = runPing(lab, 'eng1', PLAN.plc1);
    expect(stale.result.status).toBe('timeout');
    expect(staleArpHint(lab, stale)).toContain('HMI2');
    for (const h of lab.hosts) h.clearArp();
    const toPlc = runPing(lab, 'eng1', PLAN.plc1);
    ledger.record(toPlc);
    expect(toPlc.responder).toBe('plc1');
    expect(staleArpHint(lab, toPlc)).toBeNull();
    expect(duplicateFixed(lab, ledger)).toBe(false); // HMI2 not verified yet
    ledger.record(runPing(lab, 'eng1', PLAN.hmi2));
    expect(duplicateFixed(lab, ledger)).toBe(true);
  });

  it('fix-duplicate-ip: moving PLC1 away from its planned address is not the repair', () => {
    const lab = buildFaults();
    const ledger = new PingLedger();
    lab.host('plc1').configure({ ip: '192.168.10.11' });
    lab.net.runUntilIdle();
    ledger.settingsChanged();
    ledger.record(runPing(lab, 'eng1', '192.168.10.11'));
    ledger.record(runPing(lab, 'eng1', PLAN.plc1));
    expect(ledger.has('eng1', 'plc1')).toBe(true);
    expect(ledger.has('eng1', 'hmi2')).toBe(true);
    expect(duplicateFixed(lab, ledger)).toBe(false);
  });

  it('a /25 mask on RIO1: ENG1 times out, RIO1 has no route back, PLC1 in the lower half is fine', () => {
    const lab = buildFaults();
    const fromEng = runPing(lab, 'eng1', PLAN.rio1);
    expect(fromEng.result.status).toBe('timeout');
    expect(fromEng.events.some((e) => e.kind === 'drop' && e.device === 'rio1' && e.reason === 'no-route')).toBe(true);
    expect(runPing(lab, 'rio1', PLAN.eng1).result.status).toBe('no-route');
    expect(runPing(lab, 'plc1', PLAN.rio1).ok).toBe(true);
  });

  it('fix-mask: the /24 mask plus a ping from ENG1; a /16 mask answers but is not accepted', () => {
    const lab = buildFaults();
    const ledger = new PingLedger();
    lab.host('rio1').configure({ mask: '255.255.0.0' });
    lab.net.runUntilIdle();
    ledger.settingsChanged();
    const wide = runPing(lab, 'eng1', PLAN.rio1);
    ledger.record(wide);
    expect(wide.ok).toBe(true);
    expect(maskFixed(lab, ledger)).toBe(false);
    expect(planWarning(lab, wide)).toContain('/16');

    lab.host('rio1').configure({ mask: MASK24 });
    lab.net.runUntilIdle();
    ledger.settingsChanged();
    expect(maskFixed(lab, ledger)).toBe(false);
    ledger.record(runPing(lab, 'eng1', PLAN.rio1));
    expect(maskFixed(lab, ledger)).toBe(true);
  });

  it('restoreHosts puts a device back to its starting settings', () => {
    const lab = buildFaults();
    lab.host('eng1').configure({ ip: '192.168.10.99', mask: '255.255.0.0' });
    restoreHosts(lab, ['eng1']);
    expect(lab.host('eng1').ip).toBe(PLAN.eng1);
    expect(lab.host('eng1').mask).toBe(MASK24);
  });
});

describe('routed: the default gateway', () => {
  it('three different failures: no route, host unreachable, timeout', () => {
    const lab = buildRouted();
    // No gateway: fails at once, no frame leaves SCADA1.
    const noGw = runPing(lab, 'scada1', PLAN.mes1);
    expect(noGw.result.status).toBe('no-route');
    expect(noGw.events.some((e) => e.kind === 'send')).toBe(false);
    // Same subnet, nobody there: ARP is not answered.
    expect(runPing(lab, 'scada1', '192.168.10.99').result.status).toBe('unreachable');
    // A gateway address without a router behind it: ARP for the gateway is not answered either.
    lab.host('scada1').configure({ gateway: '192.168.10.254' });
    lab.net.runUntilIdle();
    expect(runPing(lab, 'scada1', PLAN.mes1).result.status).toBe('unreachable');
    // The request arrives, but PLC1 has no gateway for the way back.
    const back = runPing(lab, 'mes1', PLAN.plc1);
    expect(back.result.status).toBe('timeout');
    expect(back.events.some((e) => e.kind === 'drop' && e.device === 'plc1' && e.reason === 'no-route')).toBe(true);
  });

  it('set-gateway: SCADA1 reaches MES1 through R1 (one hop: TTL 63)', () => {
    const lab = buildRouted();
    lab.host('scada1').configure({ gateway: PLAN.gateway });
    lab.net.runUntilIdle();
    const run = runPing(lab, 'scada1', PLAN.mes1);
    expect(run.ok).toBe(true);
    expect(run.result.ttl).toBe(63);
    expect(gatewayWorks(run)).toBe(true);
    expect(returnPathWorks(run)).toBe(false);
    // The frame carries MES1's IP address but the router's MAC address.
    const echo = run.events.find((e) => e.kind === 'send' && frameKind(e.frame) === 'echo-request')!;
    const dstIp = frameFields(lab, echo.frame!).find((f) => f.label === '目的 IP')!;
    expect(dstIp.value).toBe(PLAN.mes1);
    expect(dstIp.note).toContain('R1 的 ot 介面');
    // A ping to the gateway itself is not the task.
    expect(gatewayWorks(runPing(lab, 'scada1', PLAN.gateway))).toBe(false);
  });

  it('fix-return-path: MES1 reaches PLC1 only once PLC1 has the gateway', () => {
    const lab = buildRouted();
    expect(returnPathWorks(runPing(lab, 'mes1', PLAN.plc1))).toBe(false);
    lab.host('plc1').configure({ gateway: PLAN.gateway });
    lab.net.runUntilIdle();
    const run = runPing(lab, 'mes1', PLAN.plc1);
    expect(returnPathWorks(run)).toBe(true);
    expect(gatewayWorks(run)).toBe(false);
  });
});

describe('addresses', () => {
  it('IP AND mask gives the network address', () => {
    const a = andNetwork(PLAN.eng1, MASK24)!;
    expect(a.network).toBe('192.168.10.0');
    expect(a.ipBits).toBe('11000000.10101000.00001010.11001000');
    expect(a.maskBits).toBe('11111111.11111111.11111111.00000000');
    expect(a.networkBits).toBe('11000000.10101000.00001010.00000000');
    expect(andNetwork(PLAN.plcFactory, MASK24)!.network).toBe('192.168.0.0');
    const narrow = andNetwork(PLAN.rio1, '255.255.255.128')!;
    expect([narrow.prefix, narrow.first, narrow.last]).toEqual([25, '192.168.10.1', '192.168.10.126']);
    expect(andNetwork('192.168.10', MASK24)).toBeNull();
    expect(andNetwork(PLAN.eng1, '255.0.255.0')).toBeNull();
  });

  it('a /24 has 254 usable addresses', () => {
    const s = subnetInfo('192.168.10.37', 24)!;
    expect(s).toMatchObject({ mask: MASK24, network: '192.168.10.0', broadcast: '192.168.10.255', first: '192.168.10.1', last: '192.168.10.254', count: 254 });
    expect(subnetInfo('192.168.10.37', 25)!.count).toBe(126);
    expect(subnetInfo('10.20.0.50', 16)!.count).toBe(65534);
    expect(subnetInfo('192.168.10.300', 24)).toBeNull();
  });

  it('private ranges are 10/8, 172.16/12 and 192.168/16', () => {
    expect(privateBlock('10.20.0.50')).toBe('10.0.0.0/8');
    expect(privateBlock('172.16.0.1')).toBe('172.16.0.0/12');
    expect(privateBlock('172.31.255.254')).toBe('172.16.0.0/12');
    expect(privateBlock('172.32.0.1')).toBeNull();
    expect(privateBlock('192.168.10.10')).toBe('192.168.0.0/16');
    expect(privateBlock('192.169.0.1')).toBeNull();
    expect(privateBlock('203.0.113.5')).toBeNull();
  });

  it('checks a candidate address against the address table', () => {
    expect(subnetInfo(PLAN.plc1, 24)!.verdict).toEqual({ status: 'used', owner: 'PLC1' });
    expect(subnetInfo('192.168.10.22', 24)!.verdict).toEqual({ status: 'free' });
    expect(subnetInfo('192.168.10.0', 24)!.verdict).toEqual({ status: 'network' });
    expect(subnetInfo('192.168.10.255', 24)!.verdict).toEqual({ status: 'broadcast' });
    // A narrower mask has its own network and broadcast addresses.
    expect(subnetInfo('192.168.10.127', 24)!.verdict).toEqual({ status: 'free' });
    expect(subnetInfo('192.168.10.127', 25)!.verdict).toEqual({ status: 'broadcast' });
    expect(subnetInfo('192.168.10.128', 25)!.verdict).toEqual({ status: 'network' });
    expect(subnetInfo('192.168.20.51', 24)!.verdict).toEqual({ status: 'outside' });
  });
});
