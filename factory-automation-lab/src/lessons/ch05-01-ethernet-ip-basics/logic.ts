/**
 * Lesson ch05-01: the small networks of the lesson, the ping runner and the task rules.
 *
 * Everything here is DOM-free (it only uses the network simulation), so the scenes stay thin
 * and the rules that decide whether a task is done are covered by `logic.test.ts`.
 */
import {
  Host, Network, Router, Switch, broadcastOf, hostRange, isBroadcastMac, maskToPrefix, networkOf, parseIp, prefixToMask,
} from '@/sim/net';
import type { Frame, PingResult, TraceEvent } from '@/sim/net';

export const MASK24 = '255.255.255.0';

/** Address plan of the demo plant (docs/curriculum/README.md). */
export const PLAN = {
  network: '192.168.10.0',
  prefix: 24,
  gateway: '192.168.10.1',
  plc1: '192.168.10.10',
  hmi1: '192.168.10.20',
  hmi2: '192.168.10.21',
  rio1: '192.168.10.30',
  scada1: '192.168.10.100',
  eng1: '192.168.10.200',
  officeGateway: '10.20.0.1',
  mes1: '10.20.0.50',
  /** Address PLC1 leaves the factory with: deliberately outside the plan. */
  plcFactory: '192.168.0.1',
} as const;

export interface HostSettings { ip: string; mask: string; gateway: string }

/** One of the lesson's networks: the simulation plus what the scenes need to draw and restore it. */
export interface Lab {
  net: Network;
  hosts: Host[];
  sw: Switch;
  router: Router | null;
  /** Cables as [link id, end a, end b]; the diagram uses the same ids. */
  cables: [id: string, a: string, b: string][];
  /** The settings every host starts with. */
  initial: Record<string, HostSettings>;
  host(id: string): Host;
}

type HostSpec = [id: string, ip: string, mask: string, gateway?: string];

function build(hosts: HostSpec[], cables: Lab['cables'], withRouter = false): Lab {
  const net = new Network();
  const list = hosts.map(([id, ip, mask, gateway]) => net.addDevice(new Host({ id, name: id.toUpperCase(), ip, mask, gateway: gateway ?? '' })));
  const sw = net.addDevice(new Switch({ id: 'sw1', name: 'SW1', ports: 5 }));
  const router = withRouter
    ? net.addDevice(new Router({ id: 'r1', name: 'R1', interfaces: [
      { name: 'ot', ip: PLAN.gateway, mask: MASK24 }, { name: 'it', ip: PLAN.officeGateway, mask: MASK24 },
    ] }))
    : null;
  for (const [id, a, b] of cables) net.connect(a, b, { id });
  const initial: Lab['initial'] = {};
  for (const h of list) initial[h.id] = { ip: h.ip, mask: h.mask, gateway: h.gateway };
  const lab: Lab = {
    net, hosts: list, sw, router, cables, initial,
    host(id) {
      const h = list.find((x) => x.id === id);
      if (!h) throw new Error(`no host "${id}" in this lab`);
      return h;
    },
  };
  net.runUntilIdle();
  net.clearTrace();
  return lab;
}

/** Steps 1–3: ENG1, PLC1 (still on its factory address) and HMI1 on one switch. */
export function buildLan(): Lab {
  return build(
    [['eng1', PLAN.eng1, MASK24], ['plc1', PLAN.plcFactory, MASK24], ['hmi1', PLAN.hmi1, MASK24]],
    [['L1', 'sw1:1', 'eng1'], ['L2', 'sw1:2', 'plc1'], ['L3', 'sw1:3', 'hmi1']],
  );
}

/** Step 4: HMI2 was given PLC1's address, and RIO1 a /25 mask that cuts ENG1 off. */
export function buildFaults(): Lab {
  const lab = build(
    [['eng1', PLAN.eng1, MASK24], ['plc1', PLAN.plc1, MASK24], ['hmi2', PLAN.plc1, MASK24], ['rio1', PLAN.rio1, '255.255.255.128']],
    [['L1', 'sw1:1', 'eng1'], ['L2', 'sw1:2', 'plc1'], ['L3', 'sw1:3', 'hmi2'], ['L4', 'sw1:4', 'rio1']],
  );
  // A device announces its address when it joins the network: that is how both notice the conflict.
  lab.host('hmi2').announce();
  lab.net.runUntilIdle();
  lab.net.clearTrace();
  return lab;
}

/** Step 5: the control network behind router R1, MES1 in the office network. Nobody has a gateway yet. */
export function buildRouted(): Lab {
  return build(
    [['scada1', PLAN.scada1, MASK24], ['plc1', PLAN.plc1, MASK24], ['mes1', PLAN.mes1, MASK24, PLAN.officeGateway]],
    [['L1', 'sw1:1', 'scada1'], ['L2', 'sw1:2', 'plc1'], ['UP', 'sw1:5', 'r1:ot'], ['IT', 'r1:it', 'mes1']],
    true,
  );
}

/** Put hosts back to the settings they started with (used by 「看解答」 for devices that are not the subject). */
export function restoreHosts(lab: Lab, ids: string[]): void {
  for (const id of ids) lab.host(id).configure(lab.initial[id]);
  lab.net.runUntilIdle();
}

// ------------------------------------------------------------------------------------------
// Ping
// ------------------------------------------------------------------------------------------

export type FrameKind = 'arp-request' | 'arp-reply' | 'arp-announce' | 'echo-request' | 'echo-reply' | 'other';

export function frameKind(frame: Frame | undefined): FrameKind {
  if (!frame) return 'other';
  if (frame.type === 'arp') {
    const a = frame.payload;
    return a.op === 'reply' ? 'arp-reply' : a.senderIp === a.targetIp ? 'arp-announce' : 'arp-request';
  }
  if (frame.type === 'ipv4' && frame.payload.proto === 'icmp') {
    if (frame.payload.kind === 'echo-request') return 'echo-request';
    if (frame.payload.kind === 'echo-reply') return 'echo-reply';
  }
  return 'other';
}

export interface PingRun {
  /** Device id of the host that pinged. */
  source: string;
  /** Target IP address. */
  target: string;
  result: PingResult;
  ok: boolean;
  /** Everything the ping caused, in order. */
  events: TraceEvent[];
  /** Simulated time at which the ping started. */
  t0: number;
  /** Device that really sent the echo reply; with a duplicate address that is not always the one you meant. */
  responder: string | null;
  /** The source had to ask for the MAC address first (ARP request sent) … */
  arpRequest: boolean;
  /** … and got an answer (ARP reply delivered to the source). */
  arpReply: boolean;
}

/** One ping (a single echo) from a host of the lab; the simulation has finished it when this returns. */
export function runPing(lab: Lab, sourceId: string, target: string): PingRun {
  const { net } = lab;
  const mark = net.traceMark;
  const t0 = net.timeMs;
  const job = lab.host(sourceId).ping(target, { count: 1 });
  net.runUntilIdle();
  const events = net.traceSince(mark);
  const sent = (kind: FrameKind, device?: string): TraceEvent | undefined =>
    events.find((e) => e.kind === 'send' && frameKind(e.frame) === kind && (device === undefined || e.device === device));
  return {
    source: sourceId, target, result: job.results[0], ok: job.ok, events, t0,
    responder: sent('echo-reply')?.device ?? null,
    arpRequest: !!sent('arp-request', sourceId),
    arpReply: events.some((e) => e.kind === 'deliver' && e.device === sourceId && frameKind(e.frame) === 'arp-reply'),
  };
}

// ------------------------------------------------------------------------------------------
// Addresses
// ------------------------------------------------------------------------------------------

/** The device follows the plan of the control network: an address in 192.168.10.0/24, with the /24 mask. */
export function onPlan(h: Host): boolean {
  return maskToPrefix(h.mask) === PLAN.prefix && networkOf(h.ip, h.mask) === PLAN.network && h.configIssues().every((i) => i.field === 'gateway');
}

/** Another host of the lab that uses the same IP address right now, or null. */
export function conflictPeer(lab: Lab, h: Host): Host | null {
  if (!h.ip) return null;
  return lab.hosts.find((o) => o !== h && o.ip === h.ip) ?? null;
}

/** Name of the device that owns a MAC address (hosts and router interfaces). */
export function ownerOfMac(lab: Lab, mac: string): string | null {
  const h = lab.hosts.find((x) => x.mac === mac);
  if (h) return h.name;
  const ifc = lab.router?.interfaces.find((i) => i.mac === mac);
  return ifc && lab.router ? `${lab.router.name} 的 ${ifc.name} 介面` : null;
}

/** Names of the devices that use an IP address right now (two names = a duplicate). */
export function ownersOfIp(lab: Lab, ip: string): string[] {
  const names = lab.hosts.filter((h) => h.ip === ip).map((h) => h.name);
  if (lab.router?.interfaces.some((i) => i.ip === ip)) names.push(lab.router.name);
  return names;
}

function bits(n: number): string {
  return [24, 16, 8, 0].map((s) => ((n >>> s) & 0xff).toString(2).padStart(8, '0')).join('.');
}

export interface AndResult {
  network: string;
  prefix: number;
  first: string;
  last: string;
  ipBits: string;
  maskBits: string;
  networkBits: string;
}

/** IP AND mask, in decimal and in bits; null while either text is not valid. */
export function andNetwork(ip: string, mask: string): AndResult | null {
  const a = parseIp(ip);
  const m = parseIp(mask);
  const range = hostRange(ip, mask);
  if (a === null || m === null || !range) return null;
  return {
    network: range.network, prefix: range.prefix, first: range.first, last: range.last,
    ipBits: bits(a), maskBits: bits(m), networkBits: bits((a & m) >>> 0),
  };
}

// ------------------------------------------------------------------------------------------
// What a frame looks like inside (the expandable rows of the packet log)
// ------------------------------------------------------------------------------------------

export interface FrameField { label: string; value: string; note?: string }

/** The header fields of a frame, worded for the learner. */
export function frameFields(lab: Lab, frame: Frame): FrameField[] {
  const mac = (m: string): string => {
    const who = ownerOfMac(lab, m);
    return who ? `${m}（${who}）` : m;
  };
  const out: FrameField[] = [];
  out.push(isBroadcastMac(frame.dst)
    ? { label: '目的 MAC', value: frame.dst, note: '廣播位址：交換器會送到每一個埠，區域網路裡每一台都收得到' }
    : { label: '目的 MAC', value: mac(frame.dst), note: '單播：只給這一台' });
  out.push({ label: '來源 MAC', value: mac(frame.src) });
  if (frame.type === 'arp') {
    const a = frame.payload;
    out.push({ label: '類型', value: 'ARP（EtherType 0x0806）' });
    if (a.op === 'reply') {
      out.push({ label: 'ARP 內容', value: `回應 (reply)：${a.senderIp} 的 MAC 是 ${a.senderMac}`, note: '提問的一方會把這組對應記進 ARP 快取' });
    } else if (a.senderIp === a.targetIp) {
      out.push({ label: 'ARP 內容', value: `宣告 (gratuitous ARP)：${a.senderIp} 在 ${a.senderMac}`, note: '設備剛上線或改了位址時主動告訴大家，也藉此發現位址重複' });
    } else {
      out.push({ label: 'ARP 內容', value: `請求 (request)：誰是 ${a.targetIp}？`, note: `提問的是 ${a.senderIp}（${a.senderMac}）；對方的 MAC 還不知道，所以只能用廣播問` });
    }
  } else if (frame.type === 'ipv4') {
    const p = frame.payload;
    out.push({ label: '類型', value: 'IPv4（EtherType 0x0800）' });
    out.push({ label: '來源 IP', value: p.src });
    const viaGateway = !isBroadcastMac(frame.dst) && !ownersOfIp(lab, p.dst).some((n) => ownerOfMac(lab, frame.dst)?.startsWith(n));
    out.push(viaGateway
      ? { label: '目的 IP', value: p.dst, note: `目的 IP 是最終的對象，目的 MAC 卻是 ${ownerOfMac(lab, frame.dst) ?? '下一站'}：訊框先交給下一站，由它轉送` }
      : { label: '目的 IP', value: p.dst });
    out.push({ label: 'TTL', value: String(p.ttl), note: '每經過一台路由器減 1' });
    const kind = frameKind(frame);
    out.push({ label: '內容', value: kind === 'echo-request' ? `ICMP echo request（ping 的請求），seq ${p.icmpSeq ?? 0}` : kind === 'echo-reply' ? `ICMP echo reply（ping 的回應），seq ${p.icmpSeq ?? 0}` : `${p.proto.toUpperCase()} ${p.kind}` });
  }
  return out;
}

// ------------------------------------------------------------------------------------------
// Task rules
// ------------------------------------------------------------------------------------------

/** `set-plc-ip`: ENG1 pinged the planned address and PLC1 itself, set up as planned, answered. */
export function plcReachedOnPlan(lab: Lab, run: PingRun): boolean {
  const plc = lab.host('plc1');
  return run.ok && run.source === 'eng1' && run.target === PLAN.plc1 && run.responder === 'plc1'
    && plc.ip === PLAN.plc1 && onPlan(plc) && !conflictPeer(lab, plc);
}

/** `watch-arp`: a successful ping that had to resolve the MAC address first. */
export function hadArpExchange(run: PingRun): boolean {
  return run.ok && run.arpRequest && run.arpReply;
}

/**
 * Which pings have succeeded since the settings last changed. A repair only counts once the
 * learner has verified it with the tool, and a later change makes the earlier proof worthless.
 */
export class PingLedger {
  private epoch = 0;
  private readonly seen = new Map<string, number>();
  /** Call after every change of an IP setting or cable. */
  settingsChanged(): void { this.epoch++; }
  record(run: PingRun): void {
    if (run.ok && run.responder) this.seen.set(`${run.source}>${run.responder}`, this.epoch);
  }
  /** `source` got an echo reply that `responder` itself sent, under the present settings. */
  has(source: string, responder: string): boolean {
    return this.seen.get(`${source}>${responder}`) === this.epoch;
  }
}

/** `fix-duplicate-ip`: no address is used twice, PLC1 kept its planned address, and ENG1 has reached both devices. */
export function duplicateFixed(lab: Lab, ledger: PingLedger): boolean {
  const plc = lab.host('plc1');
  const hmi = lab.host('hmi2');
  return lab.hosts.every((h) => !conflictPeer(lab, h)) && plc.ip === PLAN.plc1 && onPlan(plc) && onPlan(hmi)
    && ledger.has('eng1', 'plc1') && ledger.has('eng1', 'hmi2');
}

/** `fix-mask`: RIO1 sees the whole control network as its own subnet again and ENG1 has reached it. */
export function maskFixed(lab: Lab, ledger: PingLedger): boolean {
  const rio = lab.host('rio1');
  return onPlan(rio) && !conflictPeer(lab, rio) && ledger.has('eng1', 'rio1');
}

/** `set-gateway`: SCADA1 reached MES1 in the office network. */
export function gatewayWorks(run: PingRun): boolean {
  return run.ok && run.source === 'scada1' && run.responder === 'mes1';
}

/** `fix-return-path`: MES1 reached PLC1, so PLC1's answer found its way back through the router. */
export function returnPathWorks(run: PingRun): boolean {
  return run.ok && run.source === 'mes1' && run.responder === 'plc1';
}

/** Why a ping that got an answer still does not satisfy the plan (shown as a warning), or null. */
export function planWarning(lab: Lab, run: PingRun): string | null {
  if (!run.ok || !run.responder) return null;
  const dev = lab.hosts.find((h) => h.id === run.responder);
  if (!dev || dev.id === 'mes1') return null;
  const meant = lab.hosts.filter((h) => h.ip === run.target);
  if (meant.length > 1) {
    return `注意：${meant.map((h) => h.name).join(' 和 ')} 都自認是 ${run.target}。這一次回答的是 ${dev.name}，下一次可能換另一台。`;
  }
  const prefix = maskToPrefix(dev.mask);
  if (prefix !== null && prefix !== PLAN.prefix && networkOf(dev.ip, PLAN.prefix) === PLAN.network) {
    return `通了，但 ${dev.name} 的遮罩是 /${prefix}，不是規劃的 /${PLAN.prefix}（${MASK24}）：它對「哪些位址算同一個網段」的看法和別人不一樣，遲早會出問題。`;
  }
  return null;
}

/**
 * A ping timed out because the frame went to a device that no longer owns the address: the
 * sender's ARP cache still holds the old MAC address. Returns the explanation, or null.
 */
export function staleArpHint(lab: Lab, run: PingRun): string | null {
  if (run.ok) return null;
  const wrong = run.events.find((e) => e.kind === 'ignore' && e.reason === 'not-my-ip' && frameKind(e.frame) === 'echo-request');
  const dev = wrong && lab.hosts.find((h) => h.id === wrong.device);
  if (!wrong?.frame || !dev) return null;
  const src = lab.host(run.source);
  return `${src.name} 的 ARP 快取還記著「${run.target} → ${wrong.frame.dst}」，那是 ${dev.name} 的 MAC，可是 ${dev.name} 已經不用這個位址了。按「清除 ARP 快取」讓 ${src.name} 重新問一次。`;
}

// ------------------------------------------------------------------------------------------
// Address planning (steps 6–7)
// ------------------------------------------------------------------------------------------

export interface PlanEntry { name: string; role: string; ip: string }

/** The address table of the control network. */
export const ADDRESS_TABLE: PlanEntry[] = [
  { name: 'R1', role: '路由器（預設閘道）', ip: PLAN.gateway },
  { name: 'SW1', role: '交換器的管理位址', ip: '192.168.10.2' },
  { name: 'PLC1', role: '產線 PLC', ip: PLAN.plc1 },
  { name: 'HMI1', role: '操作面板', ip: PLAN.hmi1 },
  { name: 'HMI2', role: '操作面板（新增）', ip: PLAN.hmi2 },
  { name: 'RIO1', role: '遠端 I/O 站', ip: PLAN.rio1 },
  { name: 'GW1', role: 'Modbus 閘道器', ip: '192.168.10.40' },
  { name: 'SCADA1', role: 'SCADA 伺服器', ip: PLAN.scada1 },
  { name: 'ENG1', role: '工程筆電', ip: PLAN.eng1 },
];

const PRIVATE_BLOCKS: [cidr: string, base: string, prefix: number][] = [
  ['10.0.0.0/8', '10.0.0.0', 8], ['172.16.0.0/12', '172.16.0.0', 12], ['192.168.0.0/16', '192.168.0.0', 16],
];

/** The RFC 1918 block an address belongs to (`'192.168.0.0/16'`), or null for a public or special address. */
export function privateBlock(ip: string): string | null {
  for (const [cidr, base, prefix] of PRIVATE_BLOCKS) if (networkOf(ip, prefix) === base) return cidr;
  return null;
}

export type PlanVerdict =
  | { status: 'invalid' }
  | { status: 'network' | 'broadcast' | 'outside' | 'free' }
  | { status: 'used'; owner: string };

export interface SubnetInfo {
  mask: string;
  prefix: number;
  network: string;
  broadcast: string;
  first: string;
  last: string;
  /** Usable host addresses. */
  count: number;
  privateBlock: string | null;
  /** May a new device in the control network use this address? */
  verdict: PlanVerdict;
}

/** Everything the subnet calculator shows for an address and a prefix length. */
export function subnetInfo(ip: string, prefix: number): SubnetInfo | null {
  const range = hostRange(ip, prefix);
  const mask = prefixToMask(prefix);
  if (!range || mask === null) return null;
  let verdict: PlanVerdict;
  if (networkOf(ip, PLAN.prefix) !== PLAN.network) verdict = { status: 'outside' };
  else if (ip === PLAN.network || ip === range.network) verdict = { status: 'network' };
  else if (ip === broadcastOf(PLAN.network, PLAN.prefix) || ip === range.broadcast) verdict = { status: 'broadcast' };
  else {
    const owner = ADDRESS_TABLE.find((e) => e.ip === ip);
    verdict = owner ? { status: 'used', owner: owner.name } : { status: 'free' };
  }
  return {
    mask, prefix, network: range.network, broadcast: range.broadcast, first: range.first, last: range.last,
    count: range.count, privateBlock: privateBlock(ip), verdict,
  };
}
