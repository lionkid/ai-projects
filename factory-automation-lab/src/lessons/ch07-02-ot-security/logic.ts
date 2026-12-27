/**
 * DOM-free models of this lesson. Every verdict comes from requests that are really sent through
 * the simulated network (`@/sim/net`); the scenes only configure, run and replay them.
 */
import { Host, Network, Router, Switch, cidrContains, parseCidr } from '@/sim/net';
import type { FirewallRule, RequestJob, TraceEvent } from '@/sim/net';
import { ModbusSlave, ModbusTcpServer, buildRequest, buildTcpFrame } from '@/sim/modbus';

const MASK = '255.255.255.0';

export const IP = {
  plc1: '192.168.10.10', hmi1: '192.168.10.20', rio1: '192.168.10.30', sw1: '192.168.10.2', eng1: '192.168.10.200',
  scadaFlat: '192.168.10.100', pcFlat: '192.168.10.101',
  /** After the split SCADA1 lives in its own supervisory subnet, so that its traffic crosses R1. */
  scada1: '192.168.30.100',
  jump1: '192.168.40.10',
  mes1: '10.20.0.50', pc1: '10.20.0.101',
  /** Internet side: documentation range 203.0.113.0/24. */
  wan: '203.0.113.1', vendor: '203.0.113.20', stranger: '203.0.113.66', former: '203.0.113.77',
} as const;

function host(net: Network, id: string, name: string, ip: string): Host {
  return net.addDevice(new Host({ id, name, ip, mask: MASK, gateway: ip.replace(/\d+$/, '1') }));
}

/** Send one request and simulate it to the end. */
export function send(net: Network, from: Host, to: string, port: number, data: unknown = 'hello', label?: string, proto: 'tcp' | 'udp' = 'tcp'): { job: RequestJob; events: TraceEvent[] } {
  const mark = net.traceMark;
  const job = from.request(to, port, data, { label: label ?? `${proto.toUpperCase()} ${port}`, proto });
  net.runUntilIdle();
  return { job, events: net.traceSince(mark) };
}

/** `refused` also means that the packet reached the device. */
export const reached = (job: RequestJob): boolean => job.status === 'ok' || job.status === 'refused';

/** Coils of PLC1 that the HMI and SCADA use as commands. */
export const COILS = [
  { address: 0, name: 'ConveyorRunCmd', zh: '輸送帶運轉命令' },
  { address: 1, name: 'FillValveManual', zh: '充填閥手動' },
  { address: 2, name: 'RunLampTest', zh: '運轉燈測試' },
] as const;

/** PLC1 with a Modbus TCP server; `onWrite` hears about every accepted coil write. */
function modbusPlc(plc: Host, onWrite?: (src: string) => void): ModbusSlave {
  const slave = new ModbusSlave({ unitId: 1, name: 'PLC1' });
  for (const c of COILS) slave.store.define({ table: 'coils', address: c.address, name: c.name });
  slave.store.set('coils', 0, true);
  const server = new ModbusTcpServer(slave);
  plc.listen('tcp', 502, (req) => {
    const adu = req.data as number[];
    const { response } = server.handleTcpAdu(adu);
    if (response && adu[7] === 5 && response[7] === 5) onWrite?.(req.src);
    return response ?? undefined;
  });
  return slave;
}

const READ_COILS = buildTcpFrame(1, 1, buildRequest({ fc: 1, address: 0, quantity: 3 }));

// ------------------------------------------------------------------ step 1: flat network

export interface FlatLab {
  net: Network;
  plc: ModbusSlave;
  hosts: Record<'pc1' | 'scada1' | 'plc1', Host>;
  cables: [string, string, string][];
  /** Sender of the last accepted write to the conveyor command, and the value it left behind. */
  lastConveyorWrite: { src: string; on: boolean } | null;
}

export function buildFlat(): FlatLab {
  const net = new Network();
  const scada1 = host(net, 'scada1', 'SCADA1', IP.scadaFlat);
  const pc1 = host(net, 'pc1', '辦公室 PC', IP.pcFlat);
  const plc1 = host(net, 'plc1', 'PLC1', IP.plc1);
  net.addDevice(new Switch({ id: 'sw1', name: 'SW1', ports: 4 }));
  const cables: FlatLab['cables'] = [['L1', 'sw1:1', 'scada1'], ['L2', 'sw1:2', 'pc1'], ['L3', 'sw1:3', 'plc1']];
  for (const [id, a, b] of cables) net.connect(a, b, { id });
  const lab: FlatLab = { net, plc: null as unknown as ModbusSlave, hosts: { pc1, scada1, plc1 }, cables, lastConveyorWrite: null };
  let before = true;
  lab.plc = modbusPlc(plc1, (src) => {
    const on = lab.plc.store.getBit('coils', 0);
    if (on !== before) { lab.lastConveyorWrite = { src, on }; before = on; }
  });
  net.runUntilIdle();
  net.clearTrace();
  return lab;
}

// ------------------------------------------------------------------ step 2: zones

export type ZoneId = 'ent' | 'dmz' | 'sup' | 'ctl';
export const ZONE_ANSWER: Record<string, ZoneId | ZoneId[]> = {
  erp: 'ent', pc: 'ent', jump: 'dmz', replica: 'dmz', scada: 'sup', hmi: ['sup', 'ctl'], plc: 'ctl', rio: 'ctl',
};
/** Devices in the same zone as `id`: nothing stands between them. */
export function zoneMates(placement: Record<string, string | null>, id: string): string[] {
  const z = placement[id];
  return z ? Object.keys(placement).filter((k) => k !== id && placement[k] === z) : [];
}

// ------------------------------------------------------------------ step 3: firewall

export type Proto = 'any' | 'tcp' | 'udp' | 'icmp';
export interface RuleDraft { action: 'allow' | 'deny'; src: string; dst: string; proto: Proto; port: string }

/** Text of the port column: empty = any, `502`, or `5000-5010`. `null` = not valid. */
export function parsePort(text: string): number | [number, number] | undefined | null {
  const t = text.trim();
  if (t === '' || t === '任意') return undefined;
  const m = /^(\d{1,5})(?:\s*[-–]\s*(\d{1,5}))?$/.exec(t);
  if (!m) return null;
  const a = Number(m[1]);
  const b = m[2] === undefined ? a : Number(m[2]);
  if (a < 1 || b > 65535 || a > b) return null;
  return a === b ? a : [a, b];
}

/** What is wrong with a draft (zh-TW), or null. A rule with a problem is not loaded into R1. */
export function draftProblem(d: RuleDraft): string | null {
  const port = parsePort(d.port);
  if (port === null) return '埠號要是 1–65535 的數字，或 5000-5010 這樣的範圍';
  if (port !== undefined && d.proto === 'any') return '指定埠號時，協定要選 TCP 或 UDP';
  if (port !== undefined && d.proto === 'icmp') return 'ICMP 沒有埠號，請清空';
  return null;
}

export function toRule(d: RuleDraft): FirewallRule {
  const dport = parsePort(d.port);
  return { action: d.action, src: d.src, dst: d.dst, proto: d.proto, ...(dport == null ? {} : { dport }) };
}

const covers = (outer: string, inner: string): boolean => {
  if (outer === 'any') return true;
  if (inner === 'any') return false;
  const o = parseCidr(outer);
  const i = parseCidr(inner);
  return !!o && !!i && o.prefix <= i.prefix && cidrContains(outer, i.ip);
};
const span = (p: FirewallRule['dport']): [number, number] => (p === undefined ? [0, 65535] : Array.isArray(p) ? p : [p, p]);

/** Index of an earlier rule that already decides everything rule `i` could match, or -1. */
export function shadowedBy(rules: FirewallRule[], i: number): number {
  const r = rules[i];
  return rules.slice(0, i).findIndex((e) => covers(e.src, r.src) && covers(e.dst, r.dst)
    && (e.proto === 'any' || e.proto === r.proto) && span(e.dport)[0] <= span(r.dport)[0] && span(e.dport)[1] >= span(r.dport)[1]);
}

export function isBroad(r: FirewallRule): boolean {
  return r.action === 'allow' && (r.src === 'any' || r.dst === 'any' || r.proto === 'any' || (r.proto !== 'icmp' && r.dport === undefined));
}

export interface PlantLab { net: Network; r1: Router; hosts: Record<'pc1' | 'mes1' | 'scada1' | 'plc1', Host>; cables: [string, string, string][] }

export function buildPlant(): PlantLab {
  const net = new Network();
  const pc1 = host(net, 'pc1', '辦公室 PC', IP.pc1);
  const mes1 = host(net, 'mes1', 'MES1', IP.mes1);
  const scada1 = host(net, 'scada1', 'SCADA1', IP.scada1);
  const plc1 = host(net, 'plc1', 'PLC1', IP.plc1);
  net.addDevice(new Switch({ id: 'swit', name: '辦公交換器', ports: 3 }));
  const r1 = net.addDevice(new Router({
    id: 'r1', name: 'R1',
    interfaces: [{ name: 'it', ip: '10.20.0.1', mask: MASK }, { name: 'sup', ip: '192.168.30.1', mask: MASK }, { name: 'ctl', ip: '192.168.10.1', mask: MASK }],
    firewall: { defaultPolicy: 'deny', rules: [] },
  }));
  const cables: PlantLab['cables'] = [
    ['C1', 'swit:1', 'pc1'], ['C2', 'swit:3', 'mes1'], ['C3', 'swit:2', 'r1:it'], ['C4', 'r1:sup', 'scada1'], ['C5', 'r1:ctl', 'plc1'],
  ];
  for (const [id, a, b] of cables) net.connect(a, b, { id });
  modbusPlc(plc1);
  plc1.listen('tcp', 443, () => 'PLC1 web page');
  scada1.listen('tcp', 4840, () => 'OPC UA');
  scada1.listen('tcp', 3389, () => 'remote desktop');
  mes1.listen('tcp', 443, () => 'MES web page');
  net.runUntilIdle();
  net.clearTrace();
  return { net, r1, hosts: { pc1, mes1, scada1, plc1 }, cables };
}

/**
 * Something the firewall lets through from `src` to `dst`, or null when every port is closed.
 * Only the first port of every rule range and the port after it can change the verdict.
 * `exceptTcp` is the one TCP port that is supposed to be open; the port after it is tried as well.
 */
export function findOpening(r1: Router, src: string, dst: string, exceptTcp?: number): { proto: 'tcp' | 'udp' | 'icmp'; port?: number } | null {
  const ports = new Set<number>([502, 1]);
  if (exceptTcp !== undefined) ports.add(exceptTcp + 1);
  for (const r of r1.firewall.rules) if (r.dport !== undefined) { const [a, b] = span(r.dport); ports.add(a); if (b < 65535) ports.add(b + 1); }
  for (const proto of ['tcp', 'udp'] as const) {
    for (const dport of ports) if (!(proto === 'tcp' && dport === exceptTcp) && r1.evaluate({ src, dst, proto, dport }).action === 'allow') return { proto, port: dport };
  }
  return r1.evaluate({ src, dst, proto: 'icmp' }).action === 'allow' ? { proto: 'icmp' } : null;
}

export interface TestResult { id: string; pass: boolean; detail: string; events: TraceEvent[] }

export const POLICY_TESTS = [
  { id: 'scada-plc', title: 'SCADA1 → PLC1 Modbus TCP（502）', want: '要通' },
  { id: 'mes-scada', title: 'MES1 → SCADA1 OPC UA（4840）', want: '要通' },
  { id: 'pc-plc', title: '辦公室 PC → PLC1 任何埠', want: '要擋' },
  { id: 'rest', title: '清單以外的其他連線（含其他埠）', want: '要擋' },
] as const;

/** Name of the rule that decided, numbered as on screen. `rowOf` maps loaded rules to table rows. */
export function decidedBy(r1: Router, src: string, dst: string, proto: 'tcp' | 'udp' | 'icmp', dport?: number, rowOf: number[] = []): string {
  const v = r1.evaluate({ src, dst, proto, dport });
  const verb = v.action === 'allow' ? '放行' : '擋下';
  return v.ruleIndex === 'default' ? `預設動作${verb}` : `規則 ${(rowOf[v.ruleIndex] ?? v.ruleIndex) + 1} ${verb}`;
}

export function runPolicyTests(lab: PlantLab, rowOf?: number[]): TestResult[] {
  const { net, r1, hosts: h } = lab;
  r1.flushConnections();
  const by = (src: Host, dst: Host, port: number): string => decidedBy(r1, src.ip, dst.ip, 'tcp', port, rowOf);
  const a = send(net, h.scada1, h.plc1.ip, 502, READ_COILS, 'Modbus');
  const b = send(net, h.mes1, h.scada1.ip, 4840, 'OPC UA', 'OPC UA');

  // Any opening counts, whichever port it is on; the packet that is shown uses exactly that port.
  const hole = findOpening(r1, h.pc1.ip, h.plc1.ip);
  const probe = send(net, h.pc1, h.plc1.ip, hole?.port ?? 502, READ_COILS, `port ${hole?.port ?? 502}`, hole?.proto === 'udp' ? 'udp' : 'tcp');
  const cPass = hole === null && !reached(probe.job);

  const samples: [Host, Host, number][] = [[h.pc1, h.scada1, 3389], [h.mes1, h.plc1, 502], [h.plc1, h.mes1, 443]];
  const rest = samples.map(([src, dst, port]) => send(net, src, dst.ip, port, READ_COILS, `port ${port}`));
  // The samples are only what the diagram shows. The verdict covers every pair that crosses R1 and
  // every port, so a rule that is wider than the list is found too. The office PC to PLC1 is test c.
  const all = Object.values(h);
  const needed = (src: Host, dst: Host): number | undefined =>
    (src === h.scada1 && dst === h.plc1 ? 502 : src === h.mes1 && dst === h.scada1 ? 4840 : undefined);
  const subnet = (x: Host): string => x.ip.replace(/\d+$/, '');
  let leak: { text: string; events: TraceEvent[] } | null = null;
  for (const src of all) for (const dst of all) {
    if (leak || subnet(src) === subnet(dst) || (src === h.pc1 && dst === h.plc1)) continue;
    const o = findOpening(r1, src.ip, dst.ip, needed(src, dst));
    if (!o) continue;
    const what = `${o.proto.toUpperCase()}${o.port ? ` ${o.port}` : ''}`;
    leak = {
      text: `${src.name} → ${dst.name} 的 ${what} 也進得去：${decidedBy(r1, src.ip, dst.ip, o.proto, o.port, rowOf)}`,
      events: o.proto === 'icmp' ? [] : send(net, src, dst.ip, o.port ?? 0, 'hello', `port ${o.port}`, o.proto).events,
    };
  }
  return [
    { id: 'scada-plc', pass: a.job.status === 'ok', detail: by(h.scada1, h.plc1, 502), events: a.events },
    { id: 'mes-scada', pass: b.job.status === 'ok', detail: by(h.mes1, h.scada1, 4840), events: b.events },
    {
      id: 'pc-plc', pass: cPass, events: probe.events,
      detail: hole ? `${hole.proto.toUpperCase()}${hole.port ? ` ${hole.port}` : ''} 進得去：${decidedBy(r1, h.pc1.ip, h.plc1.ip, hole.proto, hole.port, rowOf)}` : by(h.pc1, h.plc1, 502),
    },
    {
      id: 'rest', pass: !leak, events: (leak ?? rest[0]).events,
      detail: leak ? leak.text : '其他方向與其他埠都被擋下',
    },
  ];
}

// ------------------------------------------------------------------ step 4: remote maintenance

export type Plan = 'forward' | 'vpn' | 'jump';
export interface RemoteConfig { plan: Plan | null; account: 'shared' | 'named'; window: 'always' | 'limited'; log: boolean }
export interface RemoteLab { net: Network; r1: Router; hosts: Record<'vendor' | 'stranger' | 'jump1' | 'plc1' | 'rio1', Host>; cables: [string, string, string][] }

export function buildRemote(): RemoteLab {
  const net = new Network();
  const vendor = host(net, 'vendor', '廠商工程師', IP.vendor);
  const stranger = host(net, 'stranger', '不明來源', IP.stranger);
  const jump1 = host(net, 'jump1', '跳板主機', IP.jump1);
  const plc1 = host(net, 'plc1', 'PLC1', IP.plc1);
  const rio1 = host(net, 'rio1', 'RIO1', IP.rio1);
  net.addDevice(new Switch({ id: 'inet', name: '網際網路', ports: 3 }));
  net.addDevice(new Switch({ id: 'sw1', name: 'SW1', ports: 3 }));
  const r1 = net.addDevice(new Router({
    id: 'r1', name: 'R1',
    interfaces: [{ name: 'wan', ip: IP.wan, mask: MASK }, { name: 'dmz', ip: '192.168.40.1', mask: MASK }, { name: 'ctl', ip: '192.168.10.1', mask: MASK }],
    firewall: { defaultPolicy: 'deny', rules: [] },
  }));
  const cables: RemoteLab['cables'] = [
    ['N1', 'inet:1', 'vendor'], ['N2', 'inet:3', 'stranger'], ['N3', 'inet:2', 'r1:wan'],
    ['N4', 'r1:dmz', 'jump1'], ['N5', 'r1:ctl', 'sw1:2'], ['N6', 'sw1:1', 'plc1'], ['N7', 'sw1:3', 'rio1'],
  ];
  for (const [id, a, b] of cables) net.connect(a, b, { id });
  modbusPlc(plc1);
  rio1.listen('tcp', 502, () => 'RIO1');
  jump1.listen('tcp', 3389, () => 'desktop');
  net.runUntilIdle();
  net.clearTrace();
  return { net, r1, hosts: { vendor, stranger, jump1, plc1, rio1 }, cables };
}

/** Who knocks: `vendor` holds a valid personal account, `former` only remembers the shared one. */
export type Visitor = 'vendor' | 'former' | 'none';

/** Does the VPN gateway accept this login? Port forwarding has no login at all. */
export function vpnAccepts(cfg: RemoteConfig, who: Visitor, inWindow: boolean): boolean {
  if (cfg.plan !== 'vpn' && cfg.plan !== 'jump') return false;
  if (who === 'none' || (who === 'former' && cfg.account === 'named')) return false;
  return inWindow || cfg.window === 'always';
}

/**
 * Load the rules that are in force for one visitor. A VPN session is modelled by what it achieves:
 * after a successful login R1 opens exactly the plan's path for that visitor, and nothing before.
 */
function openPath(lab: RemoteLab, cfg: RemoteConfig, src: string, loggedIn: boolean): void {
  const rules: FirewallRule[] = [];
  if (cfg.plan === 'forward') rules.push({ action: 'allow', src: 'any', dst: IP.plc1, proto: 'tcp', dport: 502 });
  if (cfg.plan === 'jump') rules.push({ action: 'allow', src: IP.jump1, dst: IP.plc1, proto: 'tcp', dport: 502 });
  if (loggedIn && cfg.plan === 'vpn') rules.push({ action: 'allow', src, dst: '192.168.10.0/24', proto: 'any' });
  if (loggedIn && cfg.plan === 'jump') rules.push({ action: 'allow', src, dst: IP.jump1, proto: 'tcp', dport: 3389 });
  lab.r1.setNat(cfg.plan === 'forward' ? [{ type: 'port-forward', proto: 'tcp', outsidePort: 502, toIp: IP.plc1 }] : []);
  lab.r1.setFirewall({ defaultPolicy: 'deny', rules });
}

/** Try to get to a control device the way the plan offers it, then directly. */
function attempt(lab: RemoteLab, cfg: RemoteConfig, who: Visitor, inWindow: boolean, target: string): { ok: boolean; login: boolean; events: TraceEvent[] } {
  const { net, hosts: h } = lab;
  const src = who === 'vendor' ? h.vendor : h.stranger;
  const login = vpnAccepts(cfg, who, inWindow);
  openPath(lab, cfg, src.ip, login);
  const events: TraceEvent[] = [];
  const go = (from: Host, to: string, port: number): boolean => {
    const r = send(net, from, to, port, READ_COILS, `port ${port}`);
    events.push(...r.events);
    return reached(r.job);
  };
  let ok = false;
  if (cfg.plan === 'jump') ok = go(src, IP.jump1, 3389) && go(h.jump1, target, 502);
  // The forwarded port of R1's public address leads to PLC1 only.
  else if (cfg.plan === 'forward' && target === IP.plc1) ok = go(src, IP.wan, 502);
  else ok = go(src, target, 502);
  return { ok, login, events };
}

export const REMOTE_TESTS = [
  { id: 'vendor', title: '約定時段內，廠商工程師連到 PLC1', want: '要通' },
  { id: 'stranger', title: '沒有帳號的不明來源連到 PLC1', want: '要擋' },
  { id: 'former', title: '離職員工用以前的共用帳號連線', want: '要擋' },
  { id: 'offhours', title: '約定時段外的連線', want: '要擋' },
  { id: 'scope', title: '廠商連到無關的 RIO1', want: '要擋' },
  { id: 'record', title: '事後查得到是誰、何時連進來', want: '要有' },
] as const;

export function runRemoteTests(lab: RemoteLab, cfg: RemoteConfig): TestResult[] {
  const vendor = attempt(lab, cfg, 'vendor', true, IP.plc1);
  const stranger = attempt(lab, cfg, 'none', true, IP.plc1);
  const former = attempt(lab, cfg, 'former', true, IP.plc1);
  const off = attempt(lab, cfg, 'vendor', false, IP.plc1);
  const scope = attempt(lab, cfg, 'vendor', true, IP.rio1);
  const noLogin = cfg.plan === 'forward';
  const recorded = vendor.login && cfg.log && cfg.account === 'named';
  return [
    { id: 'vendor', pass: vendor.ok, events: vendor.events, detail: vendor.ok ? (cfg.plan === 'jump' ? '先到跳板主機，再到 PLC1' : '直接到 PLC1') : '連不到' },
    { id: 'stranger', pass: !stranger.ok, events: stranger.events, detail: stranger.ok ? '任何人都連得到 PLC1' : '沒有登入，被 R1 擋下' },
    { id: 'former', pass: !former.ok, events: former.events, detail: !former.ok ? '個人帳號已停用，登入失敗' : noLogin ? '根本不必登入' : '共用帳號的密碼沒換，登入成功' },
    { id: 'offhours', pass: !off.ok, events: off.events, detail: off.ok ? (noLogin ? '全天開放' : '通道一直開著') : '時段外不能登入' },
    { id: 'scope', pass: !scope.ok, events: scope.events, detail: scope.ok ? '整個控制網路都碰得到' : '被 R1 擋下' },
    {
      id: 'record', pass: recorded, events: [],
      detail: recorded ? '有姓名與時間' : noLogin ? '沒有登入，只剩來源 IP' : !cfg.log ? '沒有紀錄' : '有紀錄，但共用帳號看不出是誰',
    },
  ];
}

// ------------------------------------------------------------------ step 5: hardening a switch

export type SnmpMode = 'v2-public' | 'v2-custom' | 'v3' | 'off';
export interface SwitchSettings {
  password: string; telnet: boolean; http: boolean; ssh: boolean; https: boolean;
  snmp: SnmpMode; log: boolean;
  /** Ports 1–8. */
  ports: boolean[];
}
export const FACTORY: Readonly<SwitchSettings> = {
  password: 'admin', telnet: true, http: true, ssh: false, https: false, snmp: 'v2-public', log: false, ports: Array<boolean>(8).fill(true),
};
export const HARDENED: Readonly<SwitchSettings> = {
  password: 'Bottle-7-Rinse-Tank', telnet: false, http: false, ssh: true, https: true, snmp: 'v3', log: true,
  ports: [true, true, true, true, false, false, false, false],
};
export const USED_PORTS = ['PLC1', 'HMI1', 'SCADA1', 'ENG1'] as const;

/** Why a password is not acceptable under this lesson's rule, or null. */
export function passwordProblem(pw: string): string | null {
  if (/admin|password|12345|qwerty/i.test(pw)) return '含有預設或常見的密碼';
  if (pw.length < 12) return `只有 ${pw.length} 個字元，這裡要求至少 12 個`;
  if (new Set(pw).size < 5) return '重複的字元太多';
  return null;
}

export interface HardenLab { net: Network; sw: Switch; mgmt: Host; hosts: Record<'plc1' | 'hmi1' | 'scada1' | 'eng1', Host>; cables: [string, string, string][] }

export function buildHarden(): HardenLab {
  const net = new Network();
  const plc1 = host(net, 'plc1', 'PLC1', IP.plc1);
  const hmi1 = host(net, 'hmi1', 'HMI1', IP.hmi1);
  const scada1 = host(net, 'scada1', 'SCADA1', IP.scadaFlat);
  const eng1 = host(net, 'eng1', 'ENG1', IP.eng1);
  // Simulated switches have no management address: a host on a hidden ninth port stands in for it.
  const mgmt = host(net, 'mgmt', 'SW1', IP.sw1);
  const sw = net.addDevice(new Switch({ id: 'sw1', name: 'SW1', ports: 9 }));
  const cables: HardenLab['cables'] = [['P1', 'sw1:1', 'plc1'], ['P2', 'sw1:2', 'hmi1'], ['P3', 'sw1:3', 'scada1'], ['P4', 'sw1:4', 'eng1']];
  for (const [id, a, b] of cables) net.connect(a, b, { id });
  net.connect('sw1:9', 'mgmt', { id: 'MGMT' });
  modbusPlc(plc1);
  net.runUntilIdle();
  net.clearTrace();
  return { net, sw, mgmt, hosts: { plc1, hmi1, scada1, eng1 }, cables };
}

export function applySettings(lab: HardenLab, s: SwitchSettings): void {
  s.ports.forEach((enabled, i) => { if (lab.sw.portConfig(i + 1).enabled !== enabled) lab.sw.setPortConfig(i + 1, { enabled }); });
  const services: [number, boolean][] = [[23, s.telnet], [80, s.http], [22, s.ssh], [443, s.https]];
  for (const [port, on] of services) { lab.mgmt.unlisten('tcp', port); if (on) lab.mgmt.listen('tcp', port, () => 'login'); }
  lab.mgmt.unlisten('udp', 161);
  // An agent stays silent when the community does not match or the v3 user is unknown.
  if (s.snmp !== 'off') lab.mgmt.listen('udp', 161, (req) => (s.snmp === 'v2-public' && req.data === 'public' ? 'system table' : undefined));
  lab.net.runUntilIdle();
}

export interface AuditItem { id: string; title: string; pass: boolean; detail: string }
export interface Audit { items: AuditItem[]; fixed: number; productionOk: boolean; adminOk: boolean; ok: boolean }
export const REQUIRED_FIXES = 5;

/** Check the switch from ENG1 and SCADA1 with real requests, plus the settings no packet can show. */
export function audit(lab: HardenLab, s: SwitchSettings): Audit {
  const { net, hosts: h } = lab;
  const answers = (port: number): boolean => send(net, h.eng1, IP.sw1, port).job.status === 'ok';
  const snmp = send(net, h.eng1, IP.sw1, 161, 'public', 'SNMP', 'udp').job.status === 'ok';
  const telnet = answers(23);
  const http = answers(80);
  const adminOk = answers(22) || answers(443);
  const productionOk = [h.scada1, h.hmi1].every((x) => send(net, x, IP.plc1, 502, READ_COILS, 'Modbus').job.status === 'ok');
  const engOk = h.eng1.linkUp();
  const spare = s.ports.map((on, i) => (on && i >= USED_PORTS.length ? i + 1 : 0)).filter(Boolean);
  const pw = passwordProblem(s.password);
  // With ENG1 cut off nothing answers, which proves nothing about the services.
  const net_ = (id: string, title: string, open: boolean, bad: string, good: string): AuditItem =>
    ({ id, title, pass: engOk && !open, detail: !engOk ? 'ENG1 斷線，無法檢查' : open ? bad : good });
  const items: AuditItem[] = [
    { id: 'password', title: '管理密碼', pass: !pw, detail: pw ?? '已改成夠長的專用密碼' },
    net_('telnet', 'Telnet', telnet, 'TCP 23 有回應，帳號密碼以明文傳送', 'TCP 23 沒有開放'),
    net_('http', 'HTTP 網頁', http, 'TCP 80 有回應，帳號密碼以明文傳送', 'TCP 80 沒有開放'),
    { id: 'ports', title: '未使用的埠', pass: spare.length === 0, detail: spare.length ? `port ${spare.join('、')} 插上就能用` : 'port 5–8 都已停用' },
    net_('snmp', 'SNMP', snmp, 'community「public」讀得到設備資訊', s.snmp === 'v2-custom' ? '「public」已無效；但 v2c 仍是明文，建議改 v3' : '「public」已無效'),
    { id: 'log', title: '登入紀錄', pass: s.log, detail: s.log ? '登入成功與失敗都送到紀錄伺服器' : '沒有紀錄，誰登入過都不知道' },
  ];
  const fixed = items.filter((i) => i.pass).length;
  return { items, fixed, productionOk, adminOk, ok: fixed >= REQUIRED_FIXES && productionOk && adminOk };
}
