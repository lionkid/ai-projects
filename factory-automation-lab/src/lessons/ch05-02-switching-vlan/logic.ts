/** Networks, connectivity tests and frame decoding of this lesson. No DOM: covered by logic.test.ts. */
import { Host, Network, Switch, parseMac } from '@/sim/net';
import type { CapturedFrame, Ipv4Packet, TraceEvent } from '@/sim/net';
import type { FrameViewField } from '@/ui/frameView';

const MASK = '255.255.255.0';

export interface Cable { id: string; a: string; b: string }
export interface Lab { net: Network; hosts: Record<string, Host>; switches: Record<string, Switch>; cables: Cable[] }

/** Build hosts, switches and cables; host cables get the id of the host. */
function build(switches: string[], hosts: [id: string, ip: string, port: string][], uplinks: Cable[] = []): Lab {
  const net = new Network();
  const lab: Lab = { net, hosts: {}, switches: {}, cables: [] };
  for (const [id, ip] of hosts) lab.hosts[id] = net.addDevice(new Host({ id, name: id.toUpperCase(), ip, mask: MASK }));
  for (const id of switches) lab.switches[id] = net.addDevice(new Switch({ id, name: id.toUpperCase(), ports: 8 }));
  lab.cables = [...hosts.map(([id, , port]) => ({ id: `C-${id}`, a: port, b: id })), ...uplinks];
  for (const c of lab.cables) net.connect(c.a, c.b, { id: c.id });
  net.runUntilIdle();
  return lab;
}

export function clearArp(lab: Lab): void { for (const h of Object.values(lab.hosts)) h.clearArp(); }

// ------------------------------------------------------------------ learning and flooding

/** Four control devices on SW1. Everybody has already talked, so ARP caches and MAC table are full. */
export function learnLab(): Lab {
  const lab = build(['sw1'], [
    ['plc1', '192.168.10.10', 'sw1:1'], ['hmi1', '192.168.10.20', 'sw1:2'],
    ['scada1', '192.168.10.100', 'sw1:3'], ['eng1', '192.168.10.200', 'sw1:4'],
  ]);
  const all = Object.values(lab.hosts);
  for (const a of all) for (const b of all) if (a !== b) { a.ping(b.ip, { count: 1 }); lab.net.runUntilIdle(); }
  lab.net.clearTrace();
  return lab;
}

/** The ports through which `switchId` sent out the first frame of a trace. */
export function firstFrameExits(events: TraceEvent[], switchId: string): number[] {
  const first = events.find((e) => e.kind === 'send');
  if (!first) return [];
  return events
    .filter((e) => e.device === switchId && e.frameId === first.frameId && (e.kind === 'flood' || e.kind === 'forward'))
    .map((e) => e.port ?? 0).sort((a, b) => a - b);
}

/** Progress of the task: a correctly predicted flood on an empty table, then a correctly predicted single exit. */
export class LearningProgress {
  flooded = false;
  directed = false;
  record(run: { tableWasEmpty: boolean; ok: boolean; exits: number; predicted: number | null }): void {
    if (!run.ok || run.predicted !== run.exits) return;
    if (run.tableWasEmpty && run.exits > 1) this.flooded = true;
    else if (this.flooded && run.exits === 1) this.directed = true;
  }
}

// ------------------------------------------------------------------ VLAN on one switch

/** SW1 as delivered (every port in VLAN 1); control devices and cameras are deliberately interleaved. */
export function vlanLab(): Lab {
  return build(['sw1'], [
    ['plc1', '192.168.10.10', 'sw1:1'], ['cam1', '192.168.10.51', 'sw1:2'],
    ['hmi1', '192.168.10.20', 'sw1:3'], ['cam2', '192.168.10.52', 'sw1:4'],
  ]);
}

/** Two switches with finished device ports; the ports of the uplink are still plain access ports. */
export function trunkLab(): Lab {
  const lab = build(['sw1', 'sw2'], [
    ['plc1', '192.168.10.10', 'sw1:1'], ['cam1', '192.168.20.51', 'sw1:2'],
    ['rio1', '192.168.10.30', 'sw2:1'], ['cam2', '192.168.20.52', 'sw2:2'],
  ], [{ id: 'UPLINK', a: 'sw1:8', b: 'sw2:8' }]);
  for (const sw of Object.values(lab.switches)) {
    sw.setPortConfig(1, { mode: 'access', pvid: 10 });
    sw.setPortConfig(2, { mode: 'access', pvid: 20 });
  }
  return lab;
}

/** One connectivity test: a ping, or a broadcast that must not reach the listed hosts. */
export type LinkTest =
  | { key: string; label: string; kind: 'ping'; from: string; to: string; want: boolean }
  | { key: string; label: string; kind: 'broadcast'; from: string; notTo: string[] };

export interface TestOutcome { key: string; pass: boolean; text: string; events: TraceEvent[]; t0: number }

export const VLAN_TESTS: LinkTest[] = [
  { key: 'ctrl', label: 'PLC1 → HMI1', kind: 'ping', from: 'plc1', to: 'hmi1', want: true },
  { key: 'cams', label: 'CAM1 → CAM2', kind: 'ping', from: 'cam1', to: 'cam2', want: true },
  { key: 'cross', label: 'CAM1 → PLC1', kind: 'ping', from: 'cam1', to: 'plc1', want: false },
];

export const TRUNK_TESTS: LinkTest[] = [
  { key: 'ctrl', label: 'PLC1 → RIO1', kind: 'ping', from: 'plc1', to: 'rio1', want: true },
  { key: 'cams', label: 'CAM1 → CAM2', kind: 'ping', from: 'cam1', to: 'cam2', want: true },
  { key: 'cross', label: 'CAM1 的廣播', kind: 'broadcast', from: 'cam1', notTo: ['plc1', 'rio1'] },
];

/** What a test is supposed to show, for the table. */
export function wanted(t: LinkTest): string { return t.kind === 'ping' ? (t.want ? '要通' : '不可通') : '要隔離'; }

/** Really send the traffic of one test (with empty ARP caches) and judge the result. */
export function runTest(lab: Lab, t: LinkTest): TestOutcome {
  const { net, hosts } = lab;
  clearArp(lab);
  net.runUntilIdle();
  const mark = net.traceMark;
  const t0 = net.timeMs;
  if (t.kind === 'ping') {
    const job = hosts[t.from].ping(hosts[t.to].ip, { count: 1 });
    net.runUntilIdle();
    return { key: t.key, pass: job.ok === t.want, text: job.ok ? '通' : '不通', events: net.traceSince(mark), t0 };
  }
  hosts[t.from].announce();
  net.runUntilIdle();
  const events = net.traceSince(mark);
  const got = t.notTo.filter((id) => events.some((e) => e.device === id && (e.kind === 'deliver' || e.kind === 'receive')));
  return { key: t.key, pass: got.length === 0, text: got.length ? `傳到 ${got.map((g) => g.toUpperCase()).join('、')}` : '沒傳到 PLC1、RIO1', events, t0 };
}

/** `10, 20` or `10,20-22` → sorted VLAN ids; null when a part is malformed or outside 1–4094. */
export function parseVlanList(text: string): number[] | null {
  const out = new Set<number>();
  const parts = text.split(/[,，、\s]+/).filter(Boolean);
  if (!parts.length) return null;
  for (const p of parts) {
    const m = /^(\d{1,4})(?:[-–](\d{1,4}))?$/.exec(p);
    if (!m) return null;
    const lo = Number(m[1]);
    const hi = m[2] ? Number(m[2]) : lo;
    if (lo < 1 || hi > 4094 || lo > hi) return null;
    for (let v = lo; v <= hi; v++) out.add(v);
  }
  return [...out].sort((a, b) => a - b);
}

const ETHERTYPE: Record<string, [number, string]> = { arp: [0x0806, 'ARP'], ipv4: [0x0800, 'IPv4'] };

/** The Ethernet header of a frame as bytes, with the 802.1Q tag when the frame carries one. */
export function headerBytes(f: { src: string; dst: string; type: string; vlan?: number }): { bytes: number[]; fields: FrameViewField[] } {
  const mac = (m: string): number[] => (parseMac(m) ?? m).split(':').map((x) => parseInt(x, 16));
  const [type, typeName] = ETHERTYPE[f.type] ?? [0x0800, f.type];
  const bytes = [...mac(f.dst), ...mac(f.src)];
  const fields: FrameViewField[] = [
    { key: 'dst', label: '目的 MAC', start: 0, length: 6, valueText: f.dst, note: '交換器用它查 MAC 表，決定從哪個埠送出。', tone: 'addr', numeric: false },
    { key: 'src', label: '來源 MAC', start: 6, length: 6, valueText: f.src, note: '交換器用它學習「誰在哪個埠」。', tone: 'data', numeric: false },
  ];
  if (f.vlan !== undefined) {
    bytes.push(0x81, 0x00, f.vlan >> 8, f.vlan & 0xff);
    fields.push(
      { key: 'tpid', label: 'TPID', start: 12, length: 2, valueText: '0x8100', note: '802.1Q 標籤的前 2 個位元組：固定值，表示「後面是 VLAN 標籤」。', tone: 'fc', numeric: false },
      { key: 'tci', label: 'TCI', start: 14, length: 2, valueText: `VLAN ${f.vlan}`, note: '標籤的後 2 個位元組：3 位元優先權、1 位元 DEI、12 位元 VLAN ID。', tone: 'crc' },
    );
  }
  const at = bytes.length;
  bytes.push(type >> 8, type & 0xff);
  fields.push({ key: 'type', label: '類型', start: at, length: 2, valueText: typeName, note: 'EtherType：後面裝的是什麼內容。', tone: 'mbap', numeric: false });
  return { bytes, fields };
}

// ------------------------------------------------------------------ port mirroring

/** SCADA1 polls PLC1 over Modbus TCP; the laptop ENG1 captures on port 7. */
export function mirrorLab(): Lab {
  const lab = build(['sw1'], [
    ['plc1', '192.168.10.10', 'sw1:2'], ['hmi1', '192.168.10.20', 'sw1:4'],
    ['scada1', '192.168.10.100', 'sw1:5'], ['eng1', '192.168.10.200', 'sw1:7'],
  ]);
  lab.hosts.plc1.listen('tcp', 502, (req) => {
    // Response to "read 2 holding registers": MBAP (transaction id echoed), FC 03, 4 data bytes.
    const q = req.data as number[];
    req.reply([q[0], q[1], 0, 0, 0, 7, 1, 3, 4, 0x04, 0xd2, 0x00, 0x07], 'Modbus 回應');
    return undefined;
  });
  lab.hosts.eng1.startCapture();
  return lab;
}

/** One poll SCADA1 → PLC1 with empty ARP caches (so there is always one broadcast to compare with). */
export function poll(lab: Lab, transaction: number): { ok: boolean; events: TraceEvent[]; t0: number } {
  const { net, hosts } = lab;
  clearArp(lab);
  hosts.eng1.clearCapture();
  const mark = net.traceMark;
  const t0 = net.timeMs;
  const adu = [transaction >> 8, transaction & 0xff, 0, 0, 0, 6, 1, 3, 0, 0, 0, 2];
  const job = hosts.scada1.request(hosts.plc1.ip, 502, adu, { label: 'Modbus 請求', timeoutMs: 1000 });
  net.runUntilIdle();
  return { ok: job.status === 'ok', events: net.traceSince(mark), t0 };
}

/** Which halves of the Modbus TCP conversation a capture contains (handshake frames carry no data). */
export function modbusSeen(frames: CapturedFrame[]): { request: boolean; response: boolean } {
  const packets = frames.filter((f) => f.type === 'ipv4').map((f) => f.frame.payload as Ipv4Packet)
    .filter((p) => p.proto === 'tcp' && p.data !== undefined);
  return { request: packets.some((p) => p.dport === 502), response: packets.some((p) => p.sport === 502) };
}
