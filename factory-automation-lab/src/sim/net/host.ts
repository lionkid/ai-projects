/**
 * IP end devices: PC, PLC, HMI, remote I/O, the Ethernet side of a gateway, a server.
 *
 * `IpNode` holds what hosts and routers share (interfaces, the ARP cache, address resolution);
 * `Host` adds ping, simple request/response services and duplicate-address detection.
 */
import type { Mac, HostConfigIssue } from './ipv4';
import { BROADCAST_MAC, broadcastOf, isMulticastMac, maskToPrefix, parseIp, sameSubnet, validateHostConfig } from './ipv4';
import { NetDevice, describeFrame } from './network';
import type { ArpPayload, Frame, FrameType, IcmpUnreachableCode, IpProto, Ipv4Packet, RtPayload, Timer, TraceInfo, TraceReason } from './network';

/** Initial TTL of packets a node originates. 64 is the usual default of Linux and embedded stacks (Windows uses 128). */
export const DEFAULT_TTL = 64;
/** RFC 5227 DEFEND_INTERVAL: a host defends its address with at most one announcement per 10 s. */
export const ARP_DEFEND_INTERVAL_MS = 10000;
/** Minimum spacing of repeated ARP requests for the same address (typical retransmit time 1 s). */
const ARP_RETRY_MS = 1000;
/** First ephemeral port (IANA dynamic range 49152–65535). */
const EPHEMERAL_BASE = 49152;

const round3 = (x: number): number => Math.round(x * 1000) / 1000;

/** IP settings of one port. The MAC address belongs to the port itself. */
export class IpInterface {
  /** Dotted quad, or '' while the interface has no address. */
  ip = '';
  mask = '255.255.255.0';
  /** Default gateway, or '' for none (hosts only; routers use their routing table). */
  gateway = '';

  constructor(private readonly owner: NetDevice, readonly port: number) {}

  get mac(): Mac { return this.owner.ports[this.port - 1].mac; }
  get name(): string { return this.owner.ports[this.port - 1].name; }
  /** True when address and mask are usable. */
  get configured(): boolean { return parseIp(this.ip) !== null && maskToPrefix(this.mask) !== null; }
}

export interface ArpEntry {
  ip: string;
  mac: Mac;
  /** Seconds since the entry was last confirmed (0 for static entries). */
  ageS: number;
  /** Port the address was learned on. */
  port: number;
  /** Static entries never age and are never overwritten. */
  static: boolean;
}

export interface IpConflict {
  /** The address both devices claim. */
  ip: string;
  /** MAC address of the other claimant. */
  mac: Mac;
  /** When it was (last) noticed. */
  tMs: number;
}

interface PendingArp {
  lastRequestMs: number;
  waiters: { cb: (mac: Mac | null) => void; timer: Timer }[];
}

/** Common base of hosts and routers. */
export abstract class IpNode extends NetDevice {
  readonly interfaces: IpInterface[] = [];
  /**
   * Lifetime of a dynamic ARP entry in ms. Real stacks differ widely (tens of seconds on PCs,
   * hours on some routers); 60 s is a typical order of magnitude, not a standard value.
   */
  arpTimeoutMs = 60000;
  /** How long to wait for an ARP reply before declaring the next hop unreachable (typical 1 s). */
  arpWaitMs = 1000;
  /** TTL of packets this node originates. */
  ttl = DEFAULT_TTL;
  /** Set when another MAC address was seen using one of this node's IP addresses. */
  ipConflict: IpConflict | null = null;

  private readonly arpCache = new Map<string, { mac: Mac; port: number; tMs: number; static: boolean }>();
  private readonly pendingArp = new Map<string, PendingArp>();
  private lastDefendMs = -Infinity;

  /** MAC address of the first interface. */
  get mac(): Mac { return this.ports[0]?.mac ?? ''; }

  protected addInterface(cfg: { name?: string; mac?: Mac; ip?: string; mask?: string; gateway?: string }): IpInterface {
    const port = this.addPort(cfg.name, cfg.mac ?? '');
    const ifc = new IpInterface(this, port.index);
    ifc.ip = cfg.ip ?? '';
    ifc.mask = cfg.mask ?? '255.255.255.0';
    ifc.gateway = cfg.gateway ?? '';
    this.interfaces.push(ifc);
    return ifc;
  }

  /** Interface by 1-based port number or name. */
  iface(ref: number | string = 1): IpInterface {
    return this.interfaces[this.portIndex(ref) - 1];
  }

  // ---------------------------------------------------------------- ARP cache

  /** Current ARP cache (expired entries left out), sorted by IP address. */
  arpTable(): ArpEntry[] {
    const now = this.network?.timeMs ?? 0;
    const out: ArpEntry[] = [];
    for (const [ip, e] of this.arpCache) {
      if (!e.static && now - e.tMs > this.arpTimeoutMs) continue;
      out.push({ ip, mac: e.mac, ageS: e.static ? 0 : Math.round((now - e.tMs) * 1000) / 1e6, port: e.port, static: e.static });
    }
    return out.sort((a, b) => (parseIp(a.ip) ?? 0) - (parseIp(b.ip) ?? 0));
  }

  /** MAC address cached for `ip`, or `null` (unknown or expired). */
  arpLookup(ip: string): Mac | null {
    const e = this.arpCache.get(ip);
    if (!e) return null;
    if (!e.static && (this.network?.timeMs ?? 0) - e.tMs > this.arpTimeoutMs) { this.arpCache.delete(ip); return null; }
    return e.mac;
  }

  /** Forget all dynamic ARP entries (like `arp -d *`). */
  clearArp(): void {
    for (const [ip, e] of this.arpCache) if (!e.static) this.arpCache.delete(ip);
  }

  /** Add a permanent ARP entry (like `arp -s`). */
  setStaticArp(ip: string, mac: Mac, port: number | string = 1): void {
    this.arpCache.set(ip, { mac, port: this.portIndex(port), tMs: 0, static: true });
  }

  // ---------------------------------------------------------------- receive path

  receive(port: number, frame: Frame, wave: number): void {
    const net = this.network;
    if (!net || !this.powered) return;
    const ifc = this.interfaces[port - 1];
    const linkId = this.ports[port - 1].linkId ?? undefined;
    net.record({ kind: 'receive', device: this.id, port, linkId, frame, wave });
    this.captureFrame(port, frame);
    if (frame.vlan !== undefined) {
      this.discard('drop', port, frame, wave, 'vlan-mismatch', `${this.name} expects untagged frames but got one tagged with VLAN ${frame.vlan} (is it plugged into a trunk port?)`);
      return;
    }
    if (frame.dst !== ifc.mac && !isMulticastMac(frame.dst)) {
      this.discard('ignore', port, frame, wave, 'not-my-mac', `${this.name} ignores a frame addressed to ${frame.dst}`);
      return;
    }
    if (frame.type === 'arp') this.handleArp(ifc, frame, wave);
    else if (frame.type === 'ipv4') this.handleIp(ifc, frame, wave);
    else if (frame.type === 'rt') this.handleRt(ifc, frame, wave);
    else this.discard('ignore', port, frame, wave, 'not-for-me', `${this.name} ignores ${frame.type.toUpperCase()} frames`);
  }

  /** Hook for packet capture. */
  protected captureFrame(_port: number, _frame: Frame): void { /* hosts override */ }

  protected abstract handleIp(ifc: IpInterface, frame: Frame & { type: 'ipv4' }, wave: number): void;

  protected handleRt(ifc: IpInterface, frame: Frame & { type: 'rt' }, wave: number): void {
    this.discard('ignore', ifc.port, frame, wave, 'not-for-me', `${this.name} has no use for this real-time frame`);
  }

  protected discard(kind: 'drop' | 'ignore', port: number, frame: Frame, wave: number, reason: TraceReason, summary: string, info?: TraceInfo): void {
    this.network?.record({ kind, device: this.id, port, frame, wave, reason, summary, info });
  }

  /** Whether this node answers ARP requests for `ip` arriving on `ifc`. Routers add proxy ARP. */
  protected answersArpFor(ifc: IpInterface, ip: string): boolean {
    return ifc.ip === ip;
  }

  private handleArp(ifc: IpInterface, frame: Frame & { type: 'arp' }, wave: number): void {
    const net = this.network!;
    const a = frame.payload;
    if (!ifc.configured) {
      this.discard('ignore', ifc.port, frame, wave, 'no-ip', `${this.name} has no IP address on this port`);
      return;
    }
    // Duplicate address detection: somebody else is using our address.
    if (a.senderIp === ifc.ip && a.senderMac !== ifc.mac) {
      this.ipConflict = { ip: ifc.ip, mac: a.senderMac, tMs: net.timeMs };
      net.record({ kind: 'ip-conflict', device: this.id, port: ifc.port, frame, wave, summary: `IP address conflict on ${this.name}: ${ifc.ip} is also used by ${a.senderMac}`, info: { ip: ifc.ip, mac: a.senderMac } });
      // Defend the address with one announcement, at most once per DEFEND_INTERVAL (RFC 5227 2.4).
      if (net.timeMs - this.lastDefendMs >= ARP_DEFEND_INTERVAL_MS) {
        this.lastDefendMs = net.timeMs;
        this.announce(ifc.port);
      }
      return;
    }
    const forMe = this.answersArpFor(ifc, a.targetIp);
    const announcement = a.op === 'request' && a.senderIp === a.targetIp;
    // RFC 826: refresh an existing entry from any ARP packet; create one only when we are the target.
    const known = this.arpCache.has(a.senderIp);
    if (a.op === 'reply') {
      net.record({ kind: 'deliver', device: this.id, port: ifc.port, frame, wave });
      if (known || forMe) this.arpLearn(a.senderIp, a.senderMac, ifc.port, frame, wave);
      return;
    }
    if (!forMe || announcement) {
      if (known) this.arpLearn(a.senderIp, a.senderMac, ifc.port, frame, wave);
      this.discard('ignore', ifc.port, frame, wave, 'not-for-me', announcement
        ? `${this.name} notes the announcement of ${a.senderIp}`
        : `${this.name} is not ${a.targetIp} and stays silent`);
      return;
    }
    net.record({ kind: 'deliver', device: this.id, port: ifc.port, frame, wave });
    this.arpLearn(a.senderIp, a.senderMac, ifc.port, frame, wave);
    const reply: Frame = {
      id: net.newFrameId(), src: ifc.mac, dst: a.senderMac, type: 'arp', bytes: 64, background: frame.background,
      payload: { op: 'reply', senderMac: ifc.mac, senderIp: a.targetIp, targetMac: a.senderMac, targetIp: a.senderIp },
    };
    net.transmit(this, ifc.port, reply, { wave: 0, kind: 'send' });
  }

  private arpLearn(ip: string, mac: Mac, port: number, frame: Frame, wave: number): void {
    const net = this.network!;
    const old = this.arpCache.get(ip);
    if (old?.static) return;
    this.arpCache.set(ip, { mac, port, tMs: net.timeMs, static: false });
    if (!old || old.mac !== mac) {
      net.record({
        kind: 'arp-update', device: this.id, port, frame, wave,
        summary: old ? `ARP cache of ${this.name}: ${ip} changed from ${old.mac} to ${mac}` : `ARP cache of ${this.name}: ${ip} is at ${mac}`,
        info: old ? { ip, mac, oldMac: old.mac } : { ip, mac },
      });
    }
    const p = this.pendingArp.get(ip);
    if (p) {
      this.pendingArp.delete(ip);
      for (const w of p.waiters) w.timer.cancel();
      for (const w of p.waiters) w.cb(mac);
    }
  }

  // ---------------------------------------------------------------- send path

  /**
   * Broadcast a gratuitous ARP ("ARP announcement") for the address of a port. Other devices
   * update their caches; a device that owns the same address notices the conflict and defends.
   */
  announce(port: number | string = 1): void {
    const net = this.network;
    const ifc = this.iface(port);
    if (!net || !this.powered || !ifc.configured) return;
    const payload: ArpPayload = { op: 'request', senderMac: ifc.mac, senderIp: ifc.ip, targetIp: ifc.ip };
    net.transmit(this, ifc.port, { id: net.newFrameId(), src: ifc.mac, dst: BROADCAST_MAC, type: 'arp', bytes: 64, payload }, { wave: 0, kind: 'send' });
  }

  /** Find the MAC address of `ip` on the wire of `ifc`; `cb(null)` when nobody answers within `waitMs`. */
  protected resolve(ifc: IpInterface, ip: string, waitMs: number, cb: (mac: Mac | null) => void, background = false): void {
    const net = this.network!;
    const hit = this.arpLookup(ip);
    if (hit) { cb(hit); return; }
    let p = this.pendingArp.get(ip);
    if (!p) { p = { lastRequestMs: -Infinity, waiters: [] }; this.pendingArp.set(ip, p); }
    const pending = p;
    const waiter = {
      cb,
      timer: net.schedule(waitMs, () => {
        const i = pending.waiters.indexOf(waiter);
        if (i >= 0) pending.waiters.splice(i, 1);
        if (!pending.waiters.length && this.pendingArp.get(ip) === pending) this.pendingArp.delete(ip);
        cb(null);
      }, { background }),
    };
    pending.waiters.push(waiter);
    if (net.timeMs - pending.lastRequestMs >= ARP_RETRY_MS) {
      pending.lastRequestMs = net.timeMs;
      const payload: ArpPayload = { op: 'request', senderMac: ifc.mac, senderIp: ifc.ip, targetIp: ip };
      net.transmit(this, ifc.port, { id: net.newFrameId(), src: ifc.mac, dst: BROADCAST_MAC, type: 'arp', bytes: 64, background: background || undefined, payload }, { wave: 0, kind: 'send' });
    }
  }

  /**
   * Send an IP packet out of `ifc` to the neighbour `nextHop`, resolving its MAC address first.
   * `onSent` runs when the frame was handed to the link, `onArpFail` when the neighbour never answered.
   */
  protected sendVia(ifc: IpInterface, nextHop: string, packet: Ipv4Packet, o: {
    waitMs?: number; frameId?: number; wave?: number; kind?: 'send' | 'forward'; bytes?: number;
    onSent?: () => void; onArpFail?: (frame: Frame) => void;
  } = {}): void {
    const net = this.network!;
    // The id is taken when the frame is built, so ids follow the order in which frames appear.
    const build = (dst: Mac): Frame => ({ id: o.frameId ?? net.newFrameId(), src: ifc.mac, dst, type: 'ipv4', bytes: o.bytes ?? 74, payload: packet });
    const bc = broadcastOf(ifc.ip, ifc.mask);
    if (packet.dst === '255.255.255.255' || packet.dst === bc) {
      net.transmit(this, ifc.port, build(BROADCAST_MAC), { wave: o.wave ?? 0, kind: o.kind ?? 'send' });
      o.onSent?.();
      return;
    }
    this.resolve(ifc, nextHop, o.waitMs ?? this.arpWaitMs, (mac) => {
      if (!mac) {
        const frame = build('00:00:00:00:00:00');
        this.discard('drop', ifc.port, frame, o.wave ?? 0, 'arp-timeout', `${this.name} got no ARP reply for ${nextHop}`, { nextHop });
        o.onArpFail?.(frame);
        return;
      }
      net.transmit(this, ifc.port, build(mac), { wave: o.wave ?? 0, kind: o.kind ?? 'send' });
      o.onSent?.();
    });
  }

  protected override powerChanged(on: boolean): void {
    if (!on) { this.clearArp(); this.ipConflict = null; }
  }
}

// ------------------------------------------------------------------------------------------
// Host
// ------------------------------------------------------------------------------------------

export interface HostInterfaceConfig {
  ip?: string;
  mask?: string;
  gateway?: string;
  /** Fixed MAC address; by default the network assigns the next example address. */
  mac?: Mac;
  name?: string;
}

export interface HostOptions extends HostInterfaceConfig {
  id: string;
  /** Display name (defaults to the id). */
  name?: string;
  /** Free-form role for the lesson's own use: 'pc', 'plc', 'hmi', 'io', 'gateway', 'server'… */
  role?: string;
  /** Devices with several Ethernet interfaces list them here instead of using ip/mask/gateway. */
  interfaces?: HostInterfaceConfig[];
  /**
   * Announce the address with a gratuitous ARP whenever `configure()` changes it (default true),
   * as real stacks do. This is what makes a duplicate address show up immediately.
   */
  gratuitousArp?: boolean;
}

export type PingStatus = 'reply' | 'timeout' | 'unreachable' | 'no-route' | 'ttl-exceeded';

export interface PingResult {
  /** 1-based echo number. */
  seq: number;
  /**
   * - `reply`: the echo came back.
   * - `timeout`: the request left, nothing came back in time (target down or absent behind a
   *   router, firewall drop, or the target cannot route its answer back).
   * - `unreachable`: the next hop did not answer ARP (`from` is this host), or a router reported
   *   that it cannot deliver (`from` is the router).
   * - `no-route`: the target is in another subnet and no usable default gateway is configured.
   * - `ttl-exceeded`: a router discarded the packet because its TTL ran out.
   */
  status: PingStatus;
  /** Round-trip time in ms (replies only). The first echo includes the ARP exchange. */
  rttMs?: number;
  /** TTL of the reply as received. */
  ttl?: number;
  /** Routers between the two hosts (replies only). */
  hops?: number;
  /** Who reported the result: the target for a reply, this host or a router for errors. */
  from?: string;
  code?: IcmpUnreachableCode;
}

export interface PingOptions {
  /** Number of echo requests (default 4). */
  count?: number;
  /** How long to wait for each reply (default 1000 ms). */
  timeoutMs?: number;
  /** Spacing of the requests (default 1000 ms). */
  intervalMs?: number;
  /** TTL of the requests (default: the host's `ttl`, 64). A low value shows where a packet dies. */
  ttl?: number;
  onResult?: (result: PingResult, job: PingJob) => void;
  onDone?: (job: PingJob) => void;
}

/** A running or finished `ping`. `results` fills in as the network runs. */
export class PingJob {
  readonly results: PingResult[] = [];
  done = false;
  /** Echo requests issued so far. */
  sent = 0;
  private cancelFn: (() => void) | null = null;

  constructor(readonly id: number, readonly target: string, readonly count: number, readonly timeoutMs: number) {}

  /** Number of replies. */
  get received(): number { return this.results.filter((r) => r.status === 'reply').length; }
  /** Share of completed echoes without a reply, 0…100. */
  get lossPercent(): number { return this.results.length ? Math.round(100 * (1 - this.received / this.results.length)) : 0; }
  /** Mean round-trip time of the replies in ms, or `null` without any. */
  get avgRttMs(): number | null {
    const ok = this.results.filter((r) => r.status === 'reply');
    return ok.length ? round3(ok.reduce((s, r) => s + (r.rttMs ?? 0), 0) / ok.length) : null;
  }
  /** True when every echo got a reply. */
  get ok(): boolean { return this.done && this.results.length > 0 && this.received === this.results.length; }
  /** Stop the job: echoes not answered yet are abandoned. */
  cancel(): void { this.cancelFn?.(); }
  /** @internal */
  setCancel(fn: () => void): void { this.cancelFn = fn; }
}

export type RequestStatus = 'pending' | 'ok' | 'timeout' | 'refused' | 'unreachable' | 'no-route';

export interface RequestOptions {
  /** Transport (default 'tcp'). */
  proto?: 'tcp' | 'udp';
  /** Overall time allowed for connecting and getting the response (default 1000 ms). */
  timeoutMs?: number;
  /**
   * Short name of the application message, e.g. `Modbus FC03`. It appears in trace summaries,
   * packet captures and (by default) on the packet in a `NetDiagram` animation. The response
   * carries the same label unless the service gives its own.
   */
  label?: string;
  /** Size of the request on the wire in bytes; informational. */
  bytes?: number;
  onDone?: (job: RequestJob) => void;
}

/** A running or finished `request`. */
export class RequestJob {
  /**
   * - `ok`: the service answered; see `response`.
   * - `refused`: the host is there but nothing listens on that port (TCP reset / ICMP port unreachable).
   * - `timeout`: no answer: host absent or silent, a firewall dropped the traffic, or the answer could not get back.
   * - `unreachable`: a router reported that it has no route to the target.
   * - `no-route`: the target is in another subnet and this host has no usable default gateway.
   */
  status: RequestStatus = 'pending';
  response: unknown = undefined;
  /** Time from the call to the response in ms (`ok` only); includes ARP and the TCP handshake. */
  rttMs?: number;
  /** English one-liner explaining a failure. */
  detail?: string;
  /**
   * For `timeout`: how far the request got. `arp`: the next hop never answered ARP; `connect`:
   * the first packet left but nothing came back; `response`: connected, but no application response.
   */
  stage?: 'arp' | 'connect' | 'response';

  constructor(readonly id: number, readonly target: string, readonly port: number, readonly proto: 'tcp' | 'udp') {}

  get done(): boolean { return this.status !== 'pending'; }
}

/** What a service handler receives. */
export interface ServiceRequest {
  proto: 'tcp' | 'udp';
  /** Client address and port. */
  src: string;
  sport: number;
  /** Address and port the request was sent to. */
  dst: string;
  dport: number;
  /** The request payload exactly as the client passed it to `request()`. */
  data: unknown;
  /** The client's label for the request, if any. */
  label?: string;
  /** Simulated time of arrival. */
  tMs: number;
  /**
   * Send the response, now or later: a gateway that first has to ask a device on its serial bus
   * returns `undefined` from the handler and calls `reply()` when the answer is there. `label`
   * names the response in traces (default: the request's label). Only the first call has an effect.
   */
  reply(data: unknown, label?: string): void;
}

/**
 * A service: return the response payload, or return `undefined` and call `req.reply()` (now or
 * later), or never answer at all (the client then times out).
 */
export type ServiceHandler = (req: ServiceRequest) => unknown;

/** One line of a packet capture (what a protocol analyser would list). */
export interface CapturedFrame {
  /** Simulated time of arrival in ms. */
  tMs: number;
  /** Port of the capturing host the frame arrived on. */
  port: number;
  src: Mac;
  dst: Mac;
  /** 802.1Q VLAN ID when the frame arrived tagged. */
  vlan?: number;
  type: FrameType;
  bytes: number;
  /** `describeFrame(frame)`, e.g. `TCP 192.168.10.100:49152 → 192.168.10.10:502 Modbus FC03`. */
  summary: string;
  /** The frame itself, for lessons that decode the payload. */
  frame: Frame;
}

/** Packet capture state of a host; see `Host.startCapture()`. */
export interface PacketCapture {
  /** While true, every frame that reaches the host is recorded, whoever it is addressed to. */
  enabled: boolean;
  /** Captured frames, oldest first (the newest `limit` are kept). */
  frames: CapturedFrame[];
  /** Maximum number of frames kept (default 2000). */
  limit: number;
}

interface EchoState { t0: number; timer: Timer | null }
interface PingState { job: PingJob; ttl: number; echoes: Map<number, EchoState>; timers: Timer[]; onResult?: PingOptions['onResult']; onDone?: PingOptions['onDone'] }
interface RequestState {
  job: RequestJob; sport: number; payload: unknown; label?: string; t0: number; timer: Timer; bytes: number;
  phase: 'resolving' | 'connecting' | 'waiting'; nextHop: string; onDone?: RequestOptions['onDone'];
}

/**
 * An IP end device.
 *
 * ```ts
 * const plc = net.addDevice(new Host({ id: 'plc1', ip: '192.168.10.10', mask: '255.255.255.0', gateway: '192.168.10.1' }));
 * const job = eng.ping('192.168.10.10');
 * net.runUntilIdle();
 * job.results   // [{ seq: 1, status: 'reply', rttMs: 0.8, ttl: 64, hops: 0, from: '192.168.10.10' }, …]
 * ```
 */
export class Host extends IpNode {
  readonly type = 'host' as const;
  role: string;
  /** See `HostOptions.gratuitousArp`. */
  gratuitousArp: boolean;
  /**
   * Packet capture, like a protocol analyser running on this host: while `capture.enabled`, every
   * frame that arrives on any of its ports is listed in `capture.frames`, including frames
   * addressed to somebody else (promiscuous mode). Plug the host into a mirror destination port to
   * watch the traffic between two other devices.
   */
  readonly capture: PacketCapture = { enabled: false, frames: [], limit: 2000 };

  private readonly pings = new Map<number, PingState>();
  private readonly requests = new Map<number, RequestState>();
  private readonly services = new Map<string, ServiceHandler>();
  private readonly frameHandlers = new Set<(frame: Frame & { type: 'rt' }, port: number) => boolean | void>();
  private nextPingId = 1;
  private nextRequestId = 1;
  private nextPort = EPHEMERAL_BASE;

  constructor(o: HostOptions) {
    super(o.id, o.name);
    this.role = o.role ?? 'host';
    this.gratuitousArp = o.gratuitousArp ?? true;
    const list = o.interfaces?.length ? o.interfaces : [{ ip: o.ip, mask: o.mask, gateway: o.gateway, mac: o.mac }];
    for (const c of list) this.addInterface(c);
  }

  /** IP address of the first interface ('' when unset). */
  get ip(): string { return this.interfaces[0].ip; }
  get mask(): string { return this.interfaces[0].mask; }
  get gateway(): string { return this.interfaces[0].gateway; }

  /**
   * Change the IP settings of a port, as the learner would in the device's configuration page.
   * Returns the problems found by `validateHostConfig()`. Settings that are not even well-formed
   * (`invalid-ip`, `invalid-mask`, `invalid-gateway`) are rejected and nothing changes; anything
   * else is applied as given, mistakes included, because that is what a real device does.
   * Pass `ip: ''` to remove the address.
   */
  configure(cfg: { ip?: string; mask?: string; gateway?: string }, port: number | string = 1): HostConfigIssue[] {
    const ifc = this.iface(port);
    const next = { ip: (cfg.ip ?? ifc.ip).trim(), mask: (cfg.mask ?? ifc.mask).trim(), gateway: (cfg.gateway ?? ifc.gateway).trim() };
    if (next.ip === '') {
      ifc.ip = ''; ifc.mask = next.mask; ifc.gateway = next.gateway;
      this.clearArp(); this.ipConflict = null;
      return [];
    }
    const issues = validateHostConfig(next.ip, next.mask, next.gateway);
    if (issues.some((i) => i.code === 'invalid-ip' || i.code === 'invalid-mask' || i.code === 'invalid-gateway')) return issues;
    const addressChanged = next.ip !== ifc.ip || next.mask !== ifc.mask;
    ifc.ip = next.ip; ifc.mask = next.mask; ifc.gateway = next.gateway;
    if (addressChanged) {
      this.clearArp();
      this.ipConflict = null;
      if (this.gratuitousArp && this.network && this.powered && this.linkUp(ifc.port)) this.announce(ifc.port);
    }
    return issues;
  }

  /** Problems with the current IP settings of a port (see `validateHostConfig`). */
  configIssues(port: number | string = 1): HostConfigIssue[] {
    const ifc = this.iface(port);
    return validateHostConfig(ifc.ip, ifc.mask, ifc.gateway);
  }

  // ---------------------------------------------------------------- routing

  /**
   * How this host would send to `dst`: directly (same subnet as one of its interfaces) or via the
   * default gateway. `null` when it has no way: that is the `no-route` result.
   */
  routeTo(dst: string): { port: number; nextHop: string; direct: boolean } | null {
    const r = this.route(dst);
    return r ? { port: r.ifc.port, nextHop: r.nextHop, direct: r.nextHop === dst } : null;
  }

  private route(dst: string): { ifc: IpInterface; nextHop: string } | null {
    if (parseIp(dst) === null) return null;
    for (const ifc of this.interfaces) {
      if (ifc.configured && (sameSubnet(ifc.ip, dst, ifc.mask) || dst === '255.255.255.255')) return { ifc, nextHop: dst };
    }
    for (const ifc of this.interfaces) {
      // A gateway outside the interface's own subnet cannot be reached, so it is no route at all.
      if (ifc.configured && ifc.gateway && ifc.gateway !== ifc.ip && sameSubnet(ifc.ip, ifc.gateway, ifc.mask)) return { ifc, nextHop: ifc.gateway };
    }
    return null;
  }

  private isOwn(ip: string): boolean {
    return (parseIp(ip) ?? 0) >>> 24 === 127 || this.interfaces.some((i) => i.configured && i.ip === ip);
  }

  /** Send a packet this host originates; returns false (after tracing why) when it has no route. */
  private originate(packet: Omit<Ipv4Packet, 'src' | 'ttl'> & { src?: string; ttl?: number }, o: { waitMs?: number; frameId?: number; bytes?: number; onSent?: () => void; onArpFail?: () => void } = {}): boolean {
    const net = this.network!;
    const r = this.route(packet.dst);
    if (!r) {
      const ifc = this.interfaces.find((i) => i.configured) ?? this.interfaces[0];
      const full: Ipv4Packet = { ...packet, src: packet.src ?? ifc.ip, ttl: packet.ttl ?? this.ttl };
      const frame: Frame = { id: o.frameId ?? net.newFrameId(), src: ifc.mac, dst: '00:00:00:00:00:00', type: 'ipv4', bytes: o.bytes ?? 74, payload: full };
      const cause = !ifc.configured ? 'no-ip' : ifc.gateway ? 'gateway-unusable' : 'no-gateway';
      const why = cause === 'no-ip' ? `${this.name} has no IP address`
        : cause === 'gateway-unusable' ? `${this.name} cannot use its gateway ${ifc.gateway}: it is ${ifc.gateway === ifc.ip ? 'its own address' : `outside ${ifc.ip}/${maskToPrefix(ifc.mask)}`}`
          : `${packet.dst} is outside the subnet of ${this.name} and no default gateway is configured`;
      this.discard('drop', ifc.port, frame, 0, 'no-route', why, { cause, dst: packet.dst, gateway: ifc.gateway });
      return false;
    }
    const full: Ipv4Packet = { ...packet, src: packet.src ?? r.ifc.ip, ttl: packet.ttl ?? this.ttl };
    this.sendVia(r.ifc, r.nextHop, full, { waitMs: o.waitMs, frameId: o.frameId, bytes: o.bytes, onSent: o.onSent, onArpFail: o.onArpFail });
    return true;
  }

  // ---------------------------------------------------------------- ping

  /**
   * ICMP echo, like the `ping` command. Returns at once; run the network and read `job.results`.
   * Throws when `dst` is not a dotted quad (validate learner input first).
   */
  ping(dst: string, o: PingOptions = {}): PingJob {
    const net = this.network;
    if (!net) throw new Error(`host "${this.id}" is not part of a network`);
    const target = dst.trim();
    if (parseIp(target) === null) throw new TypeError(`ping: "${dst}" is not an IPv4 address`);
    const count = Math.max(1, Math.floor(o.count ?? 4));
    const timeoutMs = Math.max(0, o.timeoutMs ?? 1000);
    const intervalMs = Math.max(0, o.intervalMs ?? 1000);
    const job = new PingJob(this.nextPingId++, target, count, timeoutMs);
    const st: PingState = { job, ttl: o.ttl ?? this.ttl, echoes: new Map(), timers: [], onResult: o.onResult, onDone: o.onDone };
    this.pings.set(job.id, st);
    job.setCancel(() => {
      if (job.done) return;
      for (const t of st.timers) t.cancel();
      for (const e of st.echoes.values()) e.timer?.cancel();
      st.echoes.clear();
      this.pings.delete(job.id);
      job.done = true;
    });
    for (let seq = 1; seq <= count; seq++) {
      if (seq === 1) this.sendEcho(st, seq);
      else st.timers.push(net.schedule((seq - 1) * intervalMs, () => this.sendEcho(st, seq)));
    }
    return job;
  }

  private sendEcho(st: PingState, seq: number): void {
    const net = this.network;
    const { job } = st;
    if (!net || job.done) return;
    job.sent++;
    const echo: EchoState = { t0: net.timeMs, timer: null };
    st.echoes.set(seq, echo);
    if (!this.powered) {
      echo.timer = net.schedule(job.timeoutMs, () => this.finishEcho(st, seq, { status: 'timeout' }));
      return;
    }
    if (this.isOwn(job.target)) {
      this.finishEcho(st, seq, { status: 'reply', rttMs: 0, ttl: this.ttl, hops: 0, from: job.target });
      return;
    }
    const sent = this.originate(
      { dst: job.target, ttl: st.ttl, proto: 'icmp', kind: 'echo-request', icmpId: job.id, icmpSeq: seq },
      {
        waitMs: Math.min(job.timeoutMs, this.arpWaitMs),
        // The reply timer starts once the request is on the wire, so an unanswered ARP reads as
        // "destination host unreachable" and a lost echo as "request timed out".
        onSent: () => {
          const left = Math.max(0, echo.t0 + job.timeoutMs - net.timeMs);
          echo.timer = net.schedule(left, () => this.finishEcho(st, seq, { status: 'timeout' }));
        },
        onArpFail: () => this.finishEcho(st, seq, { status: 'unreachable', code: 'host-unreachable', from: this.route(job.target)?.ifc.ip ?? this.ip }),
      },
    );
    if (!sent) this.finishEcho(st, seq, { status: 'no-route' });
  }

  private finishEcho(st: PingState, seq: number, r: Omit<PingResult, 'seq'>): void {
    const echo = st.echoes.get(seq);
    if (!echo || st.job.done) return;
    echo.timer?.cancel();
    st.echoes.delete(seq);
    const result: PingResult = { seq, ...r };
    st.job.results.push(result);
    st.onResult?.(result, st.job);
    if (st.job.results.length >= st.job.count) {
      st.job.done = true;
      this.pings.delete(st.job.id);
      st.onDone?.(st.job);
    }
  }

  // ---------------------------------------------------------------- request / response services

  /**
   * Offer a service on a port, e.g. Modbus TCP: `plc.listen('tcp', 502, (req) => handlePdu(req.data))`.
   * A second `listen` on the same port replaces the first.
   */
  listen(proto: 'tcp' | 'udp', port: number, handler: ServiceHandler): void {
    this.services.set(`${proto}:${port}`, handler);
  }

  /** Stop offering a service. */
  unlisten(proto: 'tcp' | 'udp', port: number): void {
    this.services.delete(`${proto}:${port}`);
  }

  /** Ports with a listener, e.g. `['tcp:502', 'tcp:44818']`. */
  get listening(): string[] { return [...this.services.keys()].sort(); }

  /**
   * Send one request and wait for one response (a Modbus TCP transaction, an HTTP GET…). For TCP
   * the trace shows SYN → SYN-ACK → request → response; see the README for what is left out.
   * Throws when `dst` is not a dotted quad.
   */
  request(dst: string, port: number, payload: unknown, o: RequestOptions = {}): RequestJob {
    const net = this.network;
    if (!net) throw new Error(`host "${this.id}" is not part of a network`);
    const target = dst.trim();
    if (parseIp(target) === null) throw new TypeError(`request: "${dst}" is not an IPv4 address`);
    const proto = o.proto ?? 'tcp';
    const job = new RequestJob(this.nextRequestId++, target, port, proto);
    const sport = this.nextPort;
    this.nextPort = this.nextPort >= 65535 ? EPHEMERAL_BASE : this.nextPort + 1;
    const timeoutMs = Math.max(0, o.timeoutMs ?? 1000);
    const st: RequestState = {
      job, sport, payload, label: o.label, t0: net.timeMs, bytes: o.bytes ?? 66, phase: 'resolving', nextHop: target, onDone: o.onDone,
      timer: net.schedule(timeoutMs, () => {
        const why = st.phase === 'resolving' ? `no ARP reply from ${st.nextHop}`
          : st.phase === 'connecting' ? `no answer from ${target}:${port}` : `connected, but no response from ${target}:${port}`;
        job.stage = st.phase === 'resolving' ? 'arp' : st.phase === 'connecting' ? 'connect' : 'response';
        this.finishRequest(st, 'timeout', why);
      }),
    };
    this.requests.set(sport, st);
    if (!this.powered) return job;
    if (this.isOwn(target)) {
      // Talking to ourselves never touches the wire.
      const handler = this.services.get(`${proto}:${port}`);
      if (!handler) { this.finishRequest(st, 'refused', `nothing listens on ${proto} port ${port}`); return job; }
      const req = this.serviceRequest(proto, target, sport, target, port, payload, o.label, (data) => {
        st.job.response = data;
        st.job.rttMs = round3(net.timeMs - st.t0);
        this.finishRequest(st, 'ok');
      });
      const out = handler(req);
      if (out !== undefined) req.reply(out);
      return job;
    }
    st.nextHop = this.route(target)?.nextHop ?? target;
    const first: Omit<Ipv4Packet, 'src' | 'ttl'> = proto === 'tcp'
      ? { dst: target, proto, kind: 'syn', sport, dport: port }
      : { dst: target, proto, kind: 'data', sport, dport: port, data: payload, label: o.label };
    const sent = this.originate(first, {
      waitMs: Math.min(timeoutMs, this.arpWaitMs), bytes: proto === 'tcp' ? 66 : st.bytes,
      onSent: () => { st.phase = 'connecting'; },
    });
    if (!sent) this.finishRequest(st, 'no-route', `${target} is in another subnet and ${this.name} has no usable default gateway`);
    return job;
  }

  private finishRequest(st: RequestState, status: Exclude<RequestStatus, 'pending'>, detail?: string): void {
    if (st.job.done) return;
    st.timer.cancel();
    this.requests.delete(st.sport);
    st.job.status = status;
    if (detail) st.job.detail = detail;
    st.onDone?.(st.job);
  }

  private serviceRequest(proto: 'tcp' | 'udp', src: string, sport: number, dst: string, dport: number, data: unknown, label: string | undefined, send: (data: unknown, label?: string) => void): ServiceRequest {
    let answered = false;
    return {
      proto, src, sport, dst, dport, data, label, tMs: this.network?.timeMs ?? 0,
      reply: (d, l) => { if (answered) return; answered = true; send(d, l ?? label); },
    };
  }

  // ---------------------------------------------------------------- layer-2 access for real-time protocols

  /**
   * Send a raw layer-2 frame (no IP): real-time I/O, discovery protocols. Returns the frame id,
   * or 0 when the host could not send.
   */
  sendFrame(dst: Mac, type: 'rt' | 'bpdu' | 'lldp', payload: RtPayload, o: { port?: number | string; bytes?: number; background?: boolean } = {}): number {
    const net = this.network;
    if (!net || !this.powered) return 0;
    const ifc = this.iface(o.port ?? 1);
    const frame = { id: net.newFrameId(), src: ifc.mac, dst, type, bytes: o.bytes ?? 64, background: o.background || undefined, payload } as Frame;
    return net.transmit(this, ifc.port, frame, { wave: 0, kind: 'send' }) ? frame.id : 0;
  }

  /**
   * Receive layer-2 real-time frames addressed to this host (or to a group address). Return `true`
   * from the handler when the frame was meant for it. Returns an unsubscribe function.
   */
  onFrame(handler: (frame: Frame & { type: 'rt' }, port: number) => boolean | void): () => void {
    this.frameHandlers.add(handler);
    return () => { this.frameHandlers.delete(handler); };
  }

  // ---------------------------------------------------------------- receive path

  /** Start recording every frame that reaches this host. Pass `{ clear: true }` to empty the list first. */
  startCapture(o: { clear?: boolean } = {}): void {
    if (o.clear) this.capture.frames.length = 0;
    this.capture.enabled = true;
  }

  /** Stop recording; the captured frames stay available in `capture.frames`. */
  stopCapture(): void {
    this.capture.enabled = false;
  }

  /** Empty the capture list. */
  clearCapture(): void {
    this.capture.frames.length = 0;
  }

  protected override captureFrame(port: number, frame: Frame): void {
    const c = this.capture;
    if (!c.enabled) return;
    const row: CapturedFrame = { tMs: this.network?.timeMs ?? 0, port, src: frame.src, dst: frame.dst, type: frame.type, bytes: frame.bytes, summary: describeFrame(frame), frame };
    if (frame.vlan !== undefined) row.vlan = frame.vlan;
    c.frames.push(row);
    if (c.frames.length > c.limit) c.frames.splice(0, c.frames.length - c.limit);
  }

  protected override handleRt(ifc: IpInterface, frame: Frame & { type: 'rt' }, wave: number): void {
    let taken = false;
    for (const h of [...this.frameHandlers]) if (h(frame, ifc.port) === true) taken = true;
    if (taken) this.network?.record({ kind: 'deliver', device: this.id, port: ifc.port, frame, wave });
    else super.handleRt(ifc, frame, wave);
  }

  protected handleIp(ifc: IpInterface, frame: Frame & { type: 'ipv4' }, wave: number): void {
    const net = this.network!;
    const p = frame.payload;
    const mine = ifc.configured && (p.dst === ifc.ip || p.dst === '255.255.255.255' || p.dst === broadcastOf(ifc.ip, ifc.mask));
    if (!mine) {
      this.discard('ignore', ifc.port, frame, wave, ifc.configured ? 'not-my-ip' : 'no-ip', `${this.name} is not ${p.dst}`);
      return;
    }
    net.record({ kind: 'deliver', device: this.id, port: ifc.port, frame, wave });
    if (p.proto === 'icmp') this.handleIcmp(ifc, p);
    else this.handleTransport(p, p.proto);
  }

  private handleIcmp(ifc: IpInterface, p: Ipv4Packet): void {
    if (p.kind === 'echo-request') {
      this.originate({ src: ifc.ip, dst: p.src, proto: 'icmp', kind: 'echo-reply', icmpId: p.icmpId, icmpSeq: p.icmpSeq, data: p.data });
      return;
    }
    if (p.kind === 'echo-reply') {
      const st = this.pings.get(p.icmpId ?? -1);
      const echo = st?.echoes.get(p.icmpSeq ?? -1);
      if (st && echo) {
        this.finishEcho(st, p.icmpSeq!, { status: 'reply', rttMs: round3(this.network!.timeMs - echo.t0), ttl: p.ttl, hops: Math.max(0, DEFAULT_TTL - p.ttl), from: p.src });
      }
      return;
    }
    // ICMP errors refer to something this host sent earlier.
    const orig = p.original;
    if (!orig) return;
    if (orig.proto === 'icmp') {
      const st = this.pings.get(orig.icmpId ?? -1);
      if (st && st.echoes.has(orig.icmpSeq ?? -1)) {
        this.finishEcho(st, orig.icmpSeq!, p.kind === 'time-exceeded'
          ? { status: 'ttl-exceeded', from: p.src }
          : { status: 'unreachable', from: p.src, code: p.code ?? 'host-unreachable' });
      }
      return;
    }
    const rq = this.requests.get(orig.sport ?? -1);
    if (!rq || rq.job.target !== orig.dst) return;
    if (p.kind === 'dest-unreachable' && p.code === 'port-unreachable') this.finishRequest(rq, 'refused', `${p.src} reports: nothing listens on ${orig.proto} port ${orig.dport}`);
    else this.finishRequest(rq, 'unreachable', `${p.src} reports: ${p.kind === 'time-exceeded' ? 'TTL exceeded' : p.code ?? 'destination unreachable'}`);
  }

  private handleTransport(p: Ipv4Packet, proto: Exclude<IpProto, 'icmp'>): void {
    const net = this.network!;
    const back = (kind: Ipv4Packet['kind'], data?: unknown, label?: string): void => {
      this.originate({ src: p.dst, dst: p.src, proto, kind, sport: p.dport, dport: p.sport, data, label });
    };
    // A packet for one of our own pending requests?
    const rq = this.requests.get(p.dport ?? -1);
    if (rq && rq.job.proto === proto && rq.job.target === p.src && rq.job.port === p.sport) {
      if (p.kind === 'rst') { this.finishRequest(rq, 'refused', `${p.src} reset the connection: nothing listens on tcp port ${p.sport}`); return; }
      if (p.kind === 'syn-ack') {
        rq.phase = 'waiting';
        // Simplification: the ACK that completes the handshake rides on the request segment.
        this.originate({ dst: p.src, proto, kind: 'data', sport: rq.sport, dport: rq.job.port, data: rq.payload, label: rq.label }, { bytes: rq.bytes });
        return;
      }
      if (p.kind === 'data') {
        rq.job.response = p.data;
        rq.job.rttMs = round3(net.timeMs - rq.t0);
        this.finishRequest(rq, 'ok');
        return;
      }
    }
    const handler = this.services.get(`${proto}:${p.dport}`);
    if (!handler) {
      if (proto === 'tcp') { if (p.kind !== 'rst') back('rst'); }
      else {
        this.originate({ src: p.dst, dst: p.src, proto: 'icmp', kind: 'dest-unreachable', code: 'port-unreachable', original: { src: p.src, dst: p.dst, proto, sport: p.sport, dport: p.dport } });
      }
      return;
    }
    if (p.kind === 'syn') { back('syn-ack'); return; }
    if (p.kind !== 'data') return;
    const req = this.serviceRequest(proto, p.src, p.sport ?? 0, p.dst, p.dport ?? 0, p.data, p.label, (data, label) => back('data', data, label));
    const out = handler(req);
    if (out !== undefined) req.reply(out);
  }
}
