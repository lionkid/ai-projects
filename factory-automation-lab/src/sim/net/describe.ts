/**
 * Learner-facing wording (zh-TW, English technical terms kept) for what the simulation reports.
 * The simulation itself only produces data, codes and short English summaries; everything a
 * lesson shows to the learner should come from here (or be written by the lesson).
 */
import type { HostConfigIssue } from './ipv4';
import { isBroadcastMac, isMulticastMac } from './ipv4';
import type { ArpPayload, Frame, Ipv4Packet, Network, RtPayload, TraceEvent, TraceReason } from './network';
import type { PingJob, PingResult, RequestJob } from './host';
import type { FirewallVerdict } from './router';
import type { PortState } from './switch';
import type { RingIssue, StpRole } from './redundancy';
import type { CyclicConnection, CyclicFailure } from './cyclic';
import type { TraceStep } from './playback';

type AnyFrame = Pick<Frame, 'type' | 'payload'>;

const UNREACHABLE_ZH: Record<string, string> = {
  'net-unreachable': '找不到通往目的網路的路徑',
  'host-unreachable': '目的主機沒有回應',
  'port-unreachable': '目的主機上沒有程式在接聽這個 port',
};

/** 3 significant-looking decimals without trailing zeros: 0.8, 1.25, 200. */
function num(x: number): string {
  return String(Math.round(x * 1000) / 1000);
}

/** One-line zh-TW description of a frame: `ARP 請求：誰是 192.168.10.10？請回覆 192.168.10.200`. */
export function describeFrameZh(frame: AnyFrame): string {
  if (frame.type === 'arp') {
    const a = frame.payload as ArpPayload;
    if (a.op === 'reply') return `ARP 回應：${a.senderIp} 的 MAC 位址是 ${a.senderMac}`;
    if (a.senderIp === a.targetIp) return `ARP 宣告 (gratuitous ARP)：${a.senderIp} 的 MAC 位址是 ${a.senderMac}`;
    return `ARP 請求：誰是 ${a.targetIp}？請回覆 ${a.senderIp}`;
  }
  if (frame.type === 'ipv4') {
    const p = frame.payload as Ipv4Packet;
    if (p.proto === 'icmp') {
      if (p.kind === 'echo-request') return `ICMP echo request（Ping 請求）${p.src} → ${p.dst}，seq ${p.icmpSeq ?? 0}，TTL ${p.ttl}`;
      if (p.kind === 'echo-reply') return `ICMP echo reply（Ping 回應）${p.src} → ${p.dst}，seq ${p.icmpSeq ?? 0}，TTL ${p.ttl}`;
      if (p.kind === 'time-exceeded') return `ICMP time exceeded（TTL 用完了）${p.src} → ${p.dst}`;
      return `ICMP destination unreachable（${UNREACHABLE_ZH[p.code ?? 'host-unreachable']}）${p.src} → ${p.dst}`;
    }
    const flow = `${p.src}:${p.sport ?? 0} → ${p.dst}:${p.dport ?? 0}`;
    const proto = p.proto.toUpperCase();
    if (p.kind === 'syn') return `TCP SYN（要求建立連線）${flow}`;
    if (p.kind === 'syn-ack') return `TCP SYN-ACK（同意建立連線）${flow}`;
    if (p.kind === 'rst') return `TCP RST（拒絕連線）${flow}`;
    return p.label ? `${proto} ${flow} ${p.label}` : `${proto} 資料 ${flow}`;
  }
  if (frame.type === 'rt') {
    const r = frame.payload as RtPayload;
    if (r.kind === 'identify') return `即時訊框：尋找名稱為「${String(r.name)}」的裝置 (identify)`;
    if (r.kind === 'identify-response') return `即時訊框：裝置「${String(r.name)}」回應 (identify response)`;
    if (r.kind === 'connect') return `即時訊框：要求建立週期性連線 (connect)，專案中設定了 ${Array.isArray(r.modules) ? r.modules.length : 0} 個模組`;
    if (r.kind === 'connect-response') return r.ok === true ? '即時訊框：接受連線 (connect ok)' : '即時訊框：拒絕連線——實際模組與專案設定不符';
    if (r.kind === 'data') return '即時訊框：週期性 I/O 資料 (cyclic data)';
    return `即時訊框 (RT)：${typeof r.label === 'string' ? r.label : r.kind}`;
  }
  return frame.type === 'bpdu' ? 'BPDU（spanning tree 的控制訊框）' : 'LLDP（鄰居探索）';
}

/** A few characters for the moving packet in a diagram: `ARP 請求`, `Ping`, `SYN`, `Modbus FC03`, `I/O`. */
export function shortFrameLabel(frame: AnyFrame): string {
  if (frame.type === 'arp') {
    const a = frame.payload as ArpPayload;
    return a.op === 'reply' ? 'ARP 回應' : a.senderIp === a.targetIp ? 'ARP 宣告' : 'ARP 請求';
  }
  if (frame.type === 'ipv4') {
    const p = frame.payload as Ipv4Packet;
    if (p.proto === 'icmp') return p.kind === 'echo-request' ? 'Ping' : p.kind === 'echo-reply' ? 'Ping 回應' : 'ICMP 錯誤';
    if (p.kind === 'syn') return 'SYN';
    if (p.kind === 'syn-ack') return 'SYN-ACK';
    if (p.kind === 'rst') return 'RST';
    return p.label ?? p.proto.toUpperCase();
  }
  if (frame.type === 'rt') {
    const r = frame.payload as RtPayload;
    return r.kind === 'data' ? 'I/O' : r.kind === 'identify' ? 'Identify' : r.kind === 'identify-response' ? 'Identify 回應' : r.kind === 'connect' ? 'Connect' : r.kind === 'connect-response' ? (r.ok === true ? 'Connect OK' : 'Connect ✕') : 'RT';
  }
  return frame.type.toUpperCase();
}

export interface DescribeOptions {
  /** Used to show device display names and router interface names instead of ids and port numbers. */
  network?: Network;
}

/** Short zh-TW name of a drop / ignore reason, for legends and table cells. */
export const REASON_ZH: Record<TraceReason, string> = {
  'no-link': '沒有接線',
  'link-down': '連線中斷',
  'powered-off': '沒有通電',
  'port-blocked': 'port 被封鎖 (blocking)',
  'vlan-mismatch': 'VLAN 不符',
  'no-egress': '沒有可送出的 port',
  'same-port': '目的地在同一個 port',
  'mirror-port': '鏡射目的埠不收流量',
  storm: '廣播風暴',
  'not-my-mac': '目的 MAC 不是自己',
  'not-for-me': '與自己無關',
  'not-my-ip': '目的 IP 不是自己',
  'no-ip': '尚未設定 IP',
  'ttl-expired': 'TTL 用完',
  'no-route': '沒有路由',
  'acl-deny': '被防火牆拒絕',
  'arp-timeout': 'ARP 沒有回應',
  'no-listener': '沒有程式接聽',
  unexpected: '非預期的封包',
};

/**
 * One zh-TW sentence for a trace event, suitable for a `logConsole` line:
 *
 * ```ts
 * for (const e of net.trace) log.log(describeTrace(e, { network: net }), { t: `${e.tMs.toFixed(1)} ms` });
 * ```
 */
export function describeTrace(e: TraceEvent, o: DescribeOptions = {}): string {
  return traceText(e, o);
}

/** `floodPorts`: text that replaces the single port in a flood sentence (` port 2、3、8`). */
function traceText(e: TraceEvent, o: DescribeOptions, floodPorts?: string): string {
  const dev = o.network?.device(e.device);
  const name = dev?.name ?? e.device;
  const isRouter = dev ? dev.type === 'router' : e.kind === 'forward' && e.vlan === undefined;
  const isHost = dev?.type === 'host';
  // ' port 3' for numbered ports, '介面 ot' for named router interfaces (leading space only before Latin text).
  const portName = (n: number | undefined): string => {
    if (n === undefined) return '';
    const pn = dev?.ports[n - 1]?.name;
    return isRouter && pn && !/^\d+$/.test(pn) ? `介面 ${pn}` : ` port ${n}`;
  };
  // A host with a single port needs no port number in the sentence.
  const at = e.port !== undefined && !(isHost && (dev?.ports.length ?? 2) === 1) ? ` 的${portName(e.port)}` : '';
  const frame = e.frame ? describeFrameZh(e.frame) : '';
  const info = e.info ?? {};
  const vlanText = e.vlan !== undefined && (!dev || dev.type === 'switch') && isManagedVlan(o.network, e) ? `（VLAN ${e.vlan}）` : '';

  switch (e.kind) {
    case 'send': return `${name} 送出　${frame}`;
    case 'receive': return `${name}${at} 收到　${frame}`;
    case 'forward':
      return isRouter
        ? `${name} 查路由表，從${portName(e.port)} 轉送（TTL 減 1）　${frame}`
        : `${name} 查 MAC 位址表，從${portName(e.port)} 轉送${vlanText}　${frame}`;
    case 'flood': {
      const dst = e.frame?.dst ?? '';
      const why = isBroadcastMac(dst) ? '這是廣播訊框' : isMulticastMac(dst) ? '這是群播訊框' : `MAC 位址表裡沒有 ${dst}`;
      return `${name}：${why}，從${floodPorts ?? portName(e.port)} 泛洪 (flood) 出去${vlanText}　${frame}`;
    }
    case 'mirror': return `${name} 把訊框複製一份到鏡射埠${portName(e.port)} (port mirroring)　${frame}`;
    case 'learn':
      return info.movedFrom !== undefined
        ? `${name} 的 MAC 位址表：${String(info.mac)} 從 port ${String(info.movedFrom)} 移到${portName(e.port)}${vlanText}`
        : `${name} 學到 ${String(info.mac ?? e.frame?.src ?? '')} 在${portName(e.port)}${vlanText}`;
    case 'deliver': return `${name} 接收並處理　${frame}`;
    case 'arp-update':
      return info.oldMac !== undefined
        ? `${name} 的 ARP 快取：${String(info.ip)} 從 ${String(info.oldMac)} 改成 ${String(info.mac)}`
        : `${name} 把 ${String(info.ip)} → ${String(info.mac)} 記進 ARP 快取`;
    case 'ip-conflict': return `${name} 偵測到 IP 位址衝突：${String(info.ip)} 也被 ${String(info.mac)} 使用`;
    case 'nat': return `${name} 做 NAT：${info.field === 'src' ? '來源' : '目的'}位址 ${String(info.from)} → ${String(info.to)}`;
    case 'link': {
      const ends = info.a !== undefined ? `（${String(info.a)} – ${String(info.b)}）` : '';
      if (info.state === 'up') return `連線 ${e.linkId ?? ''} 接通 (link up)${ends}`;
      if (info.state === 'removed') return `連線 ${e.linkId ?? ''} 被拔除${ends}`;
      return `連線 ${e.linkId ?? ''} 中斷 (link down)${ends}`;
    }
    case 'storm':
      return info.state === 'end'
        ? '廣播風暴結束：迴圈已經被打斷'
        : `廣播風暴 (broadcast storm)！同一個訊框已經被複製 ${String(info.copies ?? '很多')} 次還在繞圈——網路上有迴圈 (loop)，而且沒有任何 port 被封鎖`;
    case 'drop':
    case 'ignore':
      return describeDiscard(e, name, at, portName, o);
  }
}

export interface StepLine {
  /** One zh-TW sentence. */
  text: string;
  /** The event the sentence is about (the first one, when several were merged): use its `kind` to pick a log level. */
  event: TraceEvent;
}

/**
 * The log lines for one step of `traceSteps()`: like `describeTrace()` per event, but shorter.
 * The copies a switch floods out of several ports become one sentence
 * (`SW1：這是廣播訊框，從 port 2、3、8 泛洪 (flood) 出去`), and `receive` events are left out
 * because the sentence about the transmission already says where the frame went
 * (`verbose: true` keeps them).
 *
 * ```ts
 * await diagram.playTrace(events, {
 *   onStep: (step) => { for (const line of describeStep(step, { network: net })) log.log(line.text); },
 * });
 * ```
 */
export function describeStep(step: TraceStep, o: DescribeOptions & { verbose?: boolean } = {}): StepLine[] {
  const floods = new Map<string, TraceEvent[]>();
  for (const e of step.events) {
    if (e.kind !== 'flood') continue;
    const group = floods.get(e.device);
    if (group) group.push(e);
    else floods.set(e.device, [e]);
  }
  const lines: StepLine[] = [];
  for (const e of step.events) {
    if (e.kind === 'receive' && !o.verbose) continue;
    const group = e.kind === 'flood' ? floods.get(e.device) : undefined;
    if (group && group.length > 1) {
      if (group[0] !== e) continue;
      lines.push({ text: traceText(e, o, ` port ${group.map((x) => x.port).join('、')}`), event: e });
    } else lines.push({ text: traceText(e, o), event: e });
  }
  return lines;
}

function isManagedVlan(network: Network | undefined, e: TraceEvent): boolean {
  const d = network?.device(e.device) as { managed?: boolean } | undefined;
  return d ? d.managed !== false : true;
}

function describeDiscard(e: TraceEvent, name: string, at: string, portName: (n: number | undefined) => string, o: DescribeOptions): string {
  const info = e.info ?? {};
  const f = e.frame;
  const ip = f?.type === 'ipv4' ? f.payload : null;
  const arp = f?.type === 'arp' ? f.payload : null;
  switch (e.reason) {
    case 'no-link': return `${name}${at} 沒有接網路線，訊框送不出去`;
    case 'link-down':
      return info.inTransit === true
        ? `訊框在連線 ${e.linkId ?? ''} 上遺失：傳送途中連線中斷了`
        : `${name}${at} 的連線 ${e.linkId ?? ''} 沒有接通，訊框送不出去`;
    case 'powered-off': return `${name} 沒有通電，什麼都送不出去`;
    case 'port-blocked':
      return info.egressPort !== undefined
        ? `${name} 丟棄訊框：通往目的地的 port ${String(info.egressPort)} 目前不轉送`
        : `${name} 的${portName(e.port)} 被備援協定封鎖 (blocking)，收到的訊框直接丟棄`;
    case 'vlan-mismatch':
      if (info.mode === 'access') return `${name} 的${portName(e.port)} 是 access port（VLAN ${String(info.pvid)}），卻收到帶 VLAN ${String(info.tag)} 標籤 (tag) 的訊框，丟棄`;
      if (info.mode === 'trunk') {
        return info.tag !== undefined
          ? `${name} 的 trunk port ${e.port ?? ''} 不允許 VLAN ${String(info.tag)} 通過，丟棄`
          : `${name} 的 trunk port ${e.port ?? ''} 收到沒有標籤的訊框，但 native VLAN ${String(info.native)} 不在允許清單內，丟棄`;
      }
      return `${name} 收到帶 VLAN ${f?.vlan ?? ''} 標籤 (tag) 的訊框，無法處理而丟棄（它是不是被接到 trunk port 了？）`;
    case 'no-egress': return `${name} ${e.vlan !== undefined && isManagedVlan(o.network, e) ? `在 VLAN ${e.vlan} 裡` : ''}沒有其他可用的 port，訊框無處可送`.replace('  ', ' ');
    case 'mirror-port': return `${name} 的${portName(e.port)} 是鏡射目的埠，不接收任何流量`;
    case 'storm': return `${name} 被廣播風暴塞滿，這個訊框遺失了`;
    case 'ttl-expired': return `${name} 丟棄封包：TTL 已經減到 0`;
    case 'no-route':
      if (info.cause === 'no-ip') return `${name} 還沒有設定 IP 位址，無法傳送`;
      if (info.cause === 'gateway-unusable') return `${name} 的預設閘道 ${String(info.gateway)} 不在自己的子網路內，等於沒有閘道——往 ${String(info.dst)} 的封包送不出去`;
      if (info.cause === 'no-gateway') return `${name} 發現 ${String(info.dst)} 不在自己的子網路，又沒有設定預設閘道 (default gateway)，不知道該把封包交給誰`;
      return `${name} 的路由表裡沒有通往 ${String(info.dst ?? ip?.dst ?? '')} 的路徑`;
    case 'acl-deny':
      return info.rule === 'default'
        ? `${name} 防火牆：沒有任何規則放行，依預設政策 (default deny) 丟棄`
        : `${name} 防火牆：被第 ${String(info.rule)} 條規則拒絕 (deny)${info.comment ? `（${String(info.comment)}）` : ''}`;
    case 'arp-timeout': return `${name} 用 ARP 找 ${String(info.nextHop ?? '')}，但沒有人回應，封包送不出去`;
    case 'not-my-mac': return `${name} 收到目的 MAC 不是自己的訊框（給 ${f?.dst ?? ''}），忽略`;
    case 'not-my-ip': return `${name} 的 IP 不是 ${ip?.dst ?? ''}，忽略這個封包`;
    case 'no-ip': return `${name} 在這個 port 上還沒有 IP 位址，忽略`;
    case 'same-port': return `${name} 發現目的 MAC 就在訊框進來的同一個 port 上，不需要轉送`;
    case 'not-for-me':
      if (arp) return arp.op === 'request' && arp.senderIp === arp.targetIp ? `${name} 看到 ${arp.senderIp} 的 ARP 宣告` : `${name} 不是 ${arp.targetIp}，不回應`;
      if (ip) return `${name} 不轉送廣播封包：廣播只在自己的子網路內有效`;
      if (f?.type === 'rt') return `${name} 用不到這個即時訊框，忽略`;
      return `${name} 忽略這個訊框`;
    default:
      return `${name} ${e.kind === 'drop' ? '丟棄' : '忽略'}訊框${e.reason ? `（${REASON_ZH[e.reason]}）` : ''}`;
  }
}

/** One line of ping output, worded like the `ping` command of a zh-TW operating system. */
export function describePingResult(r: PingResult, target: string): string {
  switch (r.status) {
    case 'reply': return `回覆自 ${r.from ?? target}：時間=${num(r.rttMs ?? 0)} ms TTL=${r.ttl ?? ''}`;
    case 'timeout': return '要求等候逾時 (request timed out)';
    case 'unreachable':
      return r.code === 'net-unreachable'
        ? `回覆自 ${r.from ?? ''}：目的地網路無法連線 (destination net unreachable)`
        : `回覆自 ${r.from ?? ''}：目的地主機無法連線 (destination host unreachable)`;
    case 'no-route': return `傳輸失敗：${target} 不在同一個子網路，而且沒有可用的預設閘道 (no route)`;
    case 'ttl-exceeded': return `回覆自 ${r.from ?? ''}：TTL 在傳輸時到期 (TTL expired in transit)`;
  }
}

/** The statistics line at the end of a ping. */
export function describePingSummary(job: PingJob): string {
  const n = job.results.length;
  const avg = job.avgRttMs;
  return `${job.target} 的 Ping 統計：已傳送 ${n}，已收到 ${job.received}，遺失 ${n - job.received}（${job.lossPercent}%）${avg !== null ? `，平均來回時間 ${num(avg)} ms` : ''}`;
}

/** Outcome of a `request()` in one sentence. */
export function describeRequest(job: RequestJob): string {
  const where = `${job.target}:${job.port}`;
  switch (job.status) {
    case 'pending': return `等待 ${where} 回應中…`;
    case 'ok': return `${where} 已回應（${num(job.rttMs ?? 0)} ms）`;
    case 'refused': return `連線被拒 (connection refused)：${job.target} 有回應，但沒有程式在 ${job.proto.toUpperCase()} port ${job.port} 上接聽`;
    case 'unreachable': return `無法到達 (unreachable)：路由器回報沒有通往 ${job.target} 的路徑`;
    case 'no-route': return `無法傳送 (no route)：${job.target} 不在同一個子網路，而且沒有可用的預設閘道`;
    case 'timeout':
      if (job.stage === 'arp') return `逾時 (timeout)：ARP 請求沒有人回應，連第一站都找不到`;
      if (job.stage === 'response') return `逾時 (timeout)：已經連上 ${where}，但等不到應用層的回應`;
      return `逾時 (timeout)：${where} 沒有回應——裝置不在線上、封包被防火牆丟棄，或是回程封包回不來`;
  }
}

/** What is wrong with an IP setting and what to do about it. */
export function describeHostConfigIssue(issue: HostConfigIssue): string {
  switch (issue.code) {
    case 'invalid-ip': return 'IP 位址格式不正確：應為 a.b.c.d，每段 0–255';
    case 'invalid-mask': return '子網路遮罩不正確：必須是連續的 1 後面接連續的 0，例如 255.255.255.0';
    case 'invalid-gateway': return '預設閘道格式不正確：應為 a.b.c.d，或留空表示沒有閘道';
    case 'ip-reserved': return '這個位址保留給特殊用途（0.x、127.x、224.x 以上），不能設定給裝置';
    case 'ip-is-network-address': return '這個 IP 是子網路的「網路位址」（主機位元全為 0），不能設定給裝置';
    case 'ip-is-broadcast-address': return '這個 IP 是子網路的「廣播位址」（主機位元全為 1），不能設定給裝置';
    case 'gateway-outside-subnet': return '預設閘道必須和裝置在同一個子網路，否則裝置找不到它';
    case 'gateway-equals-ip': return '預設閘道不能是裝置自己的 IP 位址';
  }
}

/** Which rule decided a firewall test (`router.evaluate()`). */
export function describeVerdict(v: FirewallVerdict): string {
  const act = v.action === 'allow' ? '放行 (allow)' : '拒絕 (deny)';
  if (v.ruleIndex === 'default') return `沒有符合的規則，套用預設政策：${act}`;
  return `符合第 ${v.ruleIndex + 1} 條規則：${act}${v.rule?.comment ? `（${v.rule.comment}）` : ''}`;
}

export const PORT_STATE_ZH: Record<PortState, string> = {
  forwarding: '轉送中 (forwarding)',
  blocking: '封鎖 (blocking)',
  disabled: '未連線／停用 (disabled)',
};

export const STP_ROLE_ZH: Record<StpRole, string> = {
  root: 'Root port（通往 root bridge 的最佳路徑）',
  designated: 'Designated port（負責這一段網路）',
  alternate: 'Alternate port（備用路徑，封鎖中）',
  backup: 'Backup port（同一段網路上的第二個 port，封鎖中）',
  disabled: '未連線／停用',
};

export const CYCLIC_FAILURE_ZH: Record<CyclicFailure, string> = {
  'no-response': '找不到裝置：沒有任何回應（沒開機、沒接線、不在同一個 VLAN，或中間隔了路由器）',
  'name-mismatch': '裝置名稱不符：請求有送到裝置，但它的名稱和專案裡設定的不一樣',
  'module-mismatch': '模組配置不符：裝置上實際安裝的模組和專案裡設定的不一樣',
  watchdog: '看門狗逾時 (watchdog)：連續數個週期沒有收到資料',
};

/** State of a cyclic I/O connection in one sentence. */
export function describeCyclic(conn: CyclicConnection): string {
  if (conn.state === 'stopped') return '尚未啟動';
  if (conn.state === 'connecting') return `正在尋找裝置「${conn.expected.name}」…`;
  if (conn.state === 'running') return `資料交換中：每 ${num(conn.periodMs)} ms 一個週期，看門狗時間 ${num(conn.watchdogMs)} ms`;
  if (conn.failure === 'name-mismatch') return `裝置名稱不符：專案要找「${conn.expected.name}」，但裝置的名稱是「${conn.actual.name}」`;
  if (conn.failure === 'module-mismatch') {
    const slots = conn.moduleDiff.map((d) => `插槽 ${d.slot}：專案設定 ${d.expected ?? '（空）'}，實際是 ${d.actual ?? '（空）'}`).join('；');
    return `模組配置不符——${slots}`;
  }
  if (conn.failure === 'watchdog') return `看門狗逾時 (watchdog)：連續 ${conn.watchdogFactor} 個週期（${num(conn.watchdogMs)} ms）沒有收到資料，連線中斷`;
  return CYCLIC_FAILURE_ZH['no-response'];
}

/** What is wrong with a ring configuration. */
export function describeRingIssue(issue: RingIssue, o: DescribeOptions = {}): string {
  const name = issue.device ? o.network?.device(issue.device)?.name ?? issue.device : '';
  switch (issue.code) {
    case 'too-few-members': return '環狀網路至少需要 2 台交換器';
    case 'no-manager': return '環裡沒有 ring manager：沒有人負責封鎖 port，環一接通就是迴圈 (loop)';
    case 'multiple-managers': return '環裡有不只一台 ring manager：每台都會封鎖一個 port，中間那一段會被隔開';
    case 'unknown-switch': return `找不到交換器 ${name}`;
    case 'not-managed': return `${name} 是 unmanaged switch，不支援環狀備援`;
    case 'invalid-port': return `${name} 需要指定兩個不同的 ring port`;
    case 'port-not-connected': return `${name} 的 ring port ${issue.port ?? ''} 沒有接線`;
    case 'port-leaves-ring': return `${name} 的 ring port ${issue.port ?? ''} 沒有接到另一台環成員的 ring port`;
    case 'not-one-ring': return '這些 ring port 沒有串成「一個」完整的環';
  }
}
