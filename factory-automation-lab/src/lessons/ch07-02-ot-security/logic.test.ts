import { describe, expect, it } from 'vitest';
import { buildRequest, buildTcpFrame } from '@/sim/modbus';
import {
  FACTORY, HARDENED, IP, applySettings, audit, buildFlat, buildHarden, buildPlant, buildRemote, draftProblem, findOpening, parsePort,
  passwordProblem, runPolicyTests, runRemoteTests, send, shadowedBy, toRule, zoneMates,
} from './logic';
import type { Plan, RemoteConfig, RuleDraft, SwitchSettings } from './logic';

const rule = (action: 'allow' | 'deny', src: string, dst: string, proto: RuleDraft['proto'] = 'any', port = ''): RuleDraft => ({ action, src, dst, proto, port });
const SCADA_PLC = rule('allow', IP.scada1, IP.plc1, 'tcp', '502');
const MES_SCADA = rule('allow', IP.mes1, IP.scada1, 'tcp', '4840');

function policy(rules: RuleDraft[], defaultPolicy: 'allow' | 'deny' = 'deny'): boolean[] {
  const lab = buildPlant();
  lab.r1.setFirewall({ defaultPolicy, rules: rules.map(toRule) });
  return runPolicyTests(lab).map((t) => t.pass);
}

describe('flat network', () => {
  it('PLC1 obeys a coil write from any device on the network', () => {
    const lab = buildFlat();
    const off = buildTcpFrame(1, 1, buildRequest({ fc: 5, address: 0, value: false }));
    expect(send(lab.net, lab.hosts.pc1, IP.plc1, 502, off).job.status).toBe('ok');
    expect(lab.plc.store.getBit('coils', 0)).toBe(false);
    expect(lab.lastConveyorWrite).toEqual({ src: IP.pcFlat, on: false });
  });
  it('does not credit the PC when the belt was already stopped by SCADA1', () => {
    const lab = buildFlat();
    const off = buildTcpFrame(1, 1, buildRequest({ fc: 5, address: 0, value: false }));
    send(lab.net, lab.hosts.scada1, IP.plc1, 502, off);
    send(lab.net, lab.hosts.pc1, IP.plc1, 502, off);
    expect(lab.lastConveyorWrite?.src).toBe(IP.scadaFlat);
  });
});

it('zone mates share a zone; unplaced devices have none', () => {
  expect(zoneMates({ pc: 'ent', erp: 'ent', plc: 'ctl', hmi: null }, 'pc')).toEqual(['erp']);
  expect(zoneMates({ pc: null, erp: null }, 'pc')).toEqual([]);
});

describe('firewall policy', () => {
  it('the allow-list passes all four tests, in either order', () => {
    expect(policy([SCADA_PLC, MES_SCADA])).toEqual([true, true, true, true]);
    expect(policy([MES_SCADA, SCADA_PLC])).toEqual([true, true, true, true]);
  });
  it('allow any only looks fine', () => expect(policy([rule('allow', 'any', 'any')])).toEqual([true, true, false, false]));
  it('an empty list blocks production too', () => expect(policy([])).toEqual([false, false, true, true]));
  it('a deny-list leaves the rest open', () => {
    expect(policy([rule('deny', '10.20.0.0/24', IP.plc1), rule('allow', 'any', 'any')])).toEqual([true, true, true, false]);
    expect(policy([rule('deny', '10.20.0.0/24', IP.plc1)], 'allow')).toEqual([true, true, true, false]);
  });
  it('rules wider than the list fail the last test', () => {
    expect(policy([rule('allow', IP.scada1, IP.plc1), MES_SCADA])).toEqual([true, true, true, false]);
    expect(policy([rule('allow', IP.scada1, IP.plc1, 'tcp', '502-503'), MES_SCADA])[3]).toBe(false);
    expect(policy([SCADA_PLC, rule('allow', '10.20.0.0/24', IP.scada1, 'tcp', '4840')])[3]).toBe(false);
    expect(policy([SCADA_PLC, MES_SCADA, rule('allow', IP.plc1, IP.scada1, 'icmp')])[3]).toBe(false);
  });
  it('a deny after a matching allow comes too late', () => {
    expect(policy([rule('allow', '10.20.0.0/24', IP.plc1), rule('deny', IP.pc1, IP.plc1), SCADA_PLC, MES_SCADA])[2]).toBe(false);
  });
  it('finds an opening on an unusual port', () => {
    const lab = buildPlant();
    lab.r1.setFirewall({ defaultPolicy: 'deny', rules: [toRule(rule('allow', IP.pc1, IP.plc1, 'tcp', '5000-5010'))] });
    expect(findOpening(lab.r1, IP.pc1, IP.plc1)).toEqual({ proto: 'tcp', port: 5000 });
    expect(findOpening(lab.r1, IP.mes1, IP.plc1)).toBeNull();
    lab.r1.setFirewall({ defaultPolicy: 'allow', rules: [toRule(rule('deny', 'any', 'any', 'tcp', '1-600'))] });
    expect(findOpening(lab.r1, IP.pc1, IP.plc1)).toEqual({ proto: 'tcp', port: 601 });
  });
  it('parses ports and reports drafts that cannot be loaded', () => {
    expect([parsePort(''), parsePort('502'), parsePort('10-20'), parsePort('0'), parsePort('x'), parsePort('20-10')]).toEqual([undefined, 502, [10, 20], null, null, null]);
    expect(draftProblem(SCADA_PLC)).toBeNull();
    expect(draftProblem(rule('allow', 'any', 'any', 'any', '502'))).toMatch('TCP');
    expect(draftProblem(rule('allow', 'any', 'any', 'icmp', '502'))).toMatch('ICMP');
  });
  it('detects rules that can never match', () => {
    const rules = [rule('allow', '10.20.0.0/24', IP.plc1), rule('deny', IP.pc1, IP.plc1, 'tcp', '502'), SCADA_PLC].map(toRule);
    expect([0, 1, 2].map((i) => shadowedBy(rules, i))).toEqual([-1, 0, -1]);
  });
});

describe('remote maintenance', () => {
  const run = (cfg: RemoteConfig): string[] => runRemoteTests(buildRemote(), cfg).filter((t) => !t.pass).map((t) => t.id);
  const best: RemoteConfig = { plan: 'jump', account: 'named', window: 'limited', log: true };
  it('only jump host + personal account + time window + log passes everything', () => {
    const passing: RemoteConfig[] = [];
    for (const plan of ['forward', 'vpn', 'jump'] as Plan[]) for (const account of ['shared', 'named'] as const) {
      for (const window of ['always', 'limited'] as const) for (const log of [false, true]) {
        const cfg = { plan, account, window, log };
        if (!run(cfg).length) passing.push(cfg);
      }
    }
    expect(passing).toEqual([best]);
  });
  it('each shortcut fails for its own reason', () => {
    expect(run({ ...best, plan: 'forward' })).toEqual(['stranger', 'former', 'offhours', 'record']);
    expect(run({ ...best, plan: 'vpn' })).toEqual(['scope']);
    expect(run({ ...best, account: 'shared' })).toEqual(['former', 'record']);
    expect(run({ ...best, window: 'always' })).toEqual(['offhours']);
    expect(run({ ...best, log: false })).toEqual(['record']);
  });
});

describe('hardening', () => {
  const check = (s: SwitchSettings): ReturnType<typeof audit> => { const lab = buildHarden(); applySettings(lab, s); return audit(lab, s); };
  it('the factory settings fail all six checks, the hardened ones none', () => {
    expect(check({ ...FACTORY })).toMatchObject({ fixed: 0, productionOk: true, adminOk: false, ok: false });
    expect(check({ ...HARDENED })).toMatchObject({ fixed: 6, productionOk: true, adminOk: true, ok: true });
  });
  it('five of six are enough, but not at the price of production or access', () => {
    expect(check({ ...HARDENED, log: false }).ok).toBe(true);
    expect(check({ ...HARDENED, log: false, http: true })).toMatchObject({ fixed: 4, ok: false });
    expect(check({ ...HARDENED, ports: Array<boolean>(8).fill(false) })).toMatchObject({ productionOk: false, ok: false });
    expect(check({ ...HARDENED, ssh: false, https: false })).toMatchObject({ fixed: 6, adminOk: false, ok: false });
  });
  it('judges passwords', () => {
    expect(passwordProblem('admin')).not.toBeNull();
    expect(passwordProblem('Admin-2026-Line1')).not.toBeNull();
    expect(passwordProblem('short-pw')).toMatch('8');
    expect(passwordProblem('aaaaaaaaaaaaaaaa')).not.toBeNull();
    expect(passwordProblem(HARDENED.password)).toBeNull();
  });
});
