/**
 * Discrete-event Ethernet simulation: devices, cables, frames and the trace of every hop.
 *
 * The `Network` owns simulated time. Nothing happens until a lesson calls `run()` or
 * `runUntilIdle()`; devices put frames on links with `transmit()` and the network delivers them
 * to the far end after the link latency. Every hop is appended to `trace`, which is what lessons
 * animate and inspect.
 */
import { EventQueue } from '@/sim/util';
import type { Mac } from './ipv4';
import { isBroadcastMac, makeMac } from './ipv4';

// ------------------------------------------------------------------------------------------
// Frames
// ------------------------------------------------------------------------------------------

export type FrameType = 'arp' | 'ipv4' | 'rt' | 'bpdu' | 'lldp';

/** ARP packet (RFC 826). A gratuitous ARP / announcement is a request whose sender and target IP are equal. */
export interface ArpPayload {
  op: 'request' | 'reply';
  senderMac: Mac;
  senderIp: string;
  /** Absent in a request: that is the question being asked. */
  targetMac?: Mac;
  targetIp: string;
}

export type IpProto = 'icmp' | 'udp' | 'tcp';

export type IpKind =
  | 'echo-request' | 'echo-reply' | 'dest-unreachable' | 'time-exceeded' // ICMP
  | 'syn' | 'syn-ack' | 'rst' | 'data'; // TCP segments; UDP datagrams use 'data'

export type IcmpUnreachableCode = 'net-unreachable' | 'host-unreachable' | 'port-unreachable';

/** IPv4 packet with just enough transport information to tell flows apart. */
export interface Ipv4Packet {
  src: string;
  dst: string;
  ttl: number;
  proto: IpProto;
  sport?: number;
  dport?: number;
  kind: IpKind;
  /** Opaque application payload, carried unchanged (a Modbus ADU as a byte array, an object, a string…). */
  data?: unknown;
  /** Short name of the application message for traces and packet labels, e.g. `Modbus FC03`. */
  label?: string;
  /** ICMP echo identifier and sequence number. */
  icmpId?: number;
  icmpSeq?: number;
  /** For `dest-unreachable`: why. */
  code?: IcmpUnreachableCode;
  /** For ICMP errors: the header of the packet that could not be delivered. */
  original?: { src: string; dst: string; proto: IpProto; sport?: number; dport?: number; icmpId?: number; icmpSeq?: number };
}

/**
 * Payload of a layer-2 real-time frame (the abstraction behind PROFINET RT, see `cyclic.ts`).
 * A string `label` is used as the frame's name in traces and packet captures.
 */
export interface RtPayload {
  kind: string;
  [key: string]: unknown;
}

interface FrameBase {
  /**
   * Identifies one message from its origin to its destination. Copies made by flooding and the
   * re-encapsulated frame a router sends on keep the same id, so `trace.filter(e => e.frameId === id)`
   * is the whole journey.
   */
  id: number;
  /** Source and destination MAC address. */
  src: Mac;
  dst: Mac;
  /** IEEE 802.1Q VLAN ID when the frame is tagged on this hop; `undefined` = untagged. */
  vlan?: number;
  /** Size on the wire in bytes (64…1518 for untagged Ethernet); informational. */
  bytes: number;
  /**
   * Periodic background traffic (cyclic I/O). Such frames are not written to the trace unless
   * `network.traceBackground` is set, and they do not keep `runUntilIdle()` busy.
   */
  background?: boolean;
}

export type Frame =
  | (FrameBase & { type: 'arp'; payload: ArpPayload })
  | (FrameBase & { type: 'ipv4'; payload: Ipv4Packet })
  | (FrameBase & { type: 'rt'; payload: RtPayload })
  | (FrameBase & { type: 'bpdu' | 'lldp'; payload: Record<string, unknown> });

/**
 * One-line English description of a frame, e.g. `ARP request: who has 192.168.10.10? tell 192.168.10.200`
 * or `TCP 192.168.10.100:49152 → 192.168.10.10:502 Modbus FC03` (the last part is the packet's `label`).
 */
export function describeFrame(frame: Pick<Frame, 'type' | 'payload' | 'dst'>): string {
  if (frame.type === 'arp') {
    const a = frame.payload as ArpPayload;
    if (a.op === 'reply') return `ARP reply: ${a.senderIp} is at ${a.senderMac}`;
    if (a.senderIp === a.targetIp) return `ARP announcement: ${a.senderIp} is at ${a.senderMac}`;
    return `ARP request: who has ${a.targetIp}? tell ${a.senderIp}`;
  }
  if (frame.type === 'ipv4') {
    const p = frame.payload as Ipv4Packet;
    if (p.proto === 'icmp') {
      if (p.kind === 'echo-request' || p.kind === 'echo-reply') return `ICMP ${p.kind.replace('-', ' ')} ${p.src} → ${p.dst} (seq ${p.icmpSeq ?? 0}, ttl ${p.ttl})`;
      if (p.kind === 'time-exceeded') return `ICMP time exceeded ${p.src} → ${p.dst}`;
      return `ICMP destination unreachable (${p.code ?? 'host-unreachable'}) ${p.src} → ${p.dst}`;
    }
    const flow = `${p.src}:${p.sport ?? 0} → ${p.dst}:${p.dport ?? 0}`;
    if (p.kind === 'data') return p.label ? `${p.proto.toUpperCase()} ${flow} ${p.label}` : `${p.proto.toUpperCase()} data ${flow}`;
    return `TCP ${p.kind === 'syn' ? 'SYN' : p.kind === 'syn-ack' ? 'SYN-ACK' : 'RST'} ${flow}`;
  }
  if (frame.type === 'rt') {
    const r = frame.payload as RtPayload;
    return `RT ${typeof r.label === 'string' ? r.label : r.kind}`;
  }
  return frame.type === 'bpdu' ? 'BPDU (spanning tree)' : 'LLDP (neighbour discovery)';
}

// ------------------------------------------------------------------------------------------
// Trace
// ------------------------------------------------------------------------------------------

export type TraceKind =
  /** The origin puts a new frame on a link. */
  | 'send'
  /** A frame arrives at a device port. */
  | 'receive'
  /** A switch or router sends the frame on towards a known destination. */
  | 'forward'
  /** A switch sends a copy out of every eligible port (broadcast, multicast or unknown unicast). */
  | 'flood'
  /** A switch copies the frame to its mirror (monitor) port. */
  | 'mirror'
  /** The frame is discarded because something is wrong; see `reason`. */
  | 'drop'
  /** The frame is discarded as part of normal operation (not addressed to this device); see `reason`. */
  | 'ignore'
  /** A switch learns or moves a MAC table entry. */
  | 'learn'
  /** The frame reached a device that accepts it and passes it up the stack. */
  | 'deliver'
  /** A host or router adds or changes an ARP cache entry. */
  | 'arp-update'
  /** A host notices another MAC address using its IP address. */
  | 'ip-conflict'
  /** A router rewrites an address (NAT). */
  | 'nat'
  /** A link changed operational state (not tied to a frame). */
  | 'link'
  /** The simulator detected a broadcast storm (not tied to a device port). */
  | 'storm';

export type TraceReason =
  // physical
  | 'no-link' | 'link-down' | 'powered-off'
  // switching
  | 'port-blocked' | 'vlan-mismatch' | 'no-egress' | 'same-port' | 'mirror-port' | 'storm'
  // addressing
  | 'not-my-mac' | 'not-for-me' | 'not-my-ip' | 'no-ip'
  // routing and filtering
  | 'ttl-expired' | 'no-route' | 'acl-deny' | 'arp-timeout'
  // transport
  | 'no-listener' | 'unexpected';

/** Structured details of a trace event, so that describers and task checks need not parse `summary`. */
export type TraceInfo = Record<string, string | number | boolean | undefined>;

export interface TraceEvent {
  /** Monotonic sequence number (never reused, survives trimming of old events). */
  seq: number;
  /** Simulated time in milliseconds. */
  tMs: number;
  kind: TraceKind;
  /** Device id where the event happened ('' for network-level events). */
  device: string;
  /** 1-based port number on that device. */
  port?: number;
  /** For `send` / `forward` / `flood` / `mirror`: the link the frame travels on next. For `receive`: the link it came in on. */
  linkId?: string;
  /** 0 for events that are not about a frame. */
  frameId: number;
  /** The frame as it looks on this hop (VLAN tag and MAC addresses can differ between hops). */
  frame?: Frame;
  /** Short English description. Use `describeTrace()` for learner-facing zh-TW text. */
  summary: string;
  reason?: TraceReason;
  /**
   * Hop depth from the frame's origin: the origin sends at wave 0, the first device receives and
   * forwards at wave 1, and so on. A UI animates all movement events of one frame and wave together.
   */
  wave: number;
  /** VLAN the switch placed the frame in (switch events only). */
  vlan?: number;
  /**
   * Details for some kinds: `learn` { mac, movedFrom? }, `arp-update` { ip, mac, oldMac? },
   * `ip-conflict` { ip, mac }, `nat` { field, from, to }, `link` { state, a, b },
   * `storm` { state, copies? }, and for drops whatever explains the reason (`nextHop`, `dst`,
   * `rule`, `comment`, `cause`, `egressPort`, `inTransit`).
   */
  info?: TraceInfo;
}

/** Kinds that move a frame along `linkId` (as opposed to things that happen inside a device). */
export const MOVEMENT_KINDS: readonly TraceKind[] = ['send', 'forward', 'flood', 'mirror'];

/** True for trace events that put a frame on a link: these are the ones to animate. */
export function isMovement(e: TraceEvent): boolean {
  return e.linkId !== undefined && MOVEMENT_KINDS.includes(e.kind);
}

// ------------------------------------------------------------------------------------------
// Devices and links
// ------------------------------------------------------------------------------------------

export type LinkKind = 'copper' | 'fiber' | 'wireless';

/**
 * One-way delay per link kind in milliseconds. Illustrative values chosen so that a ping across
 * a switch shows a sub-millisecond round trip; real figures depend on cable length and devices.
 */
export const DEFAULT_LATENCY_MS: Record<LinkKind, number> = { copper: 0.1, fiber: 0.1, wireless: 2 };

export interface Endpoint {
  /** Device id. */
  device: string;
  /** 1-based port number. */
  port: number;
}

export interface Link {
  readonly id: string;
  readonly a: Endpoint;
  readonly b: Endpoint;
  readonly kind: LinkKind;
  /** One-way delay in milliseconds. */
  latencyMs: number;
  /** Nominal speed; only used for spanning-tree path costs. */
  speedMbps: number;
  /** Whether the cable is plugged in. Change it with `network.setLinkUp()`. */
  up: boolean;
  /**
   * True when frames can actually pass: the cable is plugged in, both devices are powered and
   * both ports are enabled. Maintained by the network.
   */
  operational: boolean;
}

export interface ConnectOptions {
  /** Link id; defaults to `L1`, `L2`, … */
  id?: string;
  kind?: LinkKind;
  latencyMs?: number;
  /** 10, 100 (default) or 1000. */
  speedMbps?: number;
}

export interface NetPort {
  /** 1-based port number. */
  readonly index: number;
  /** Port name: the number as text for switches and hosts, the interface name for routers. */
  name: string;
  /** MAC address of the port (hosts, routers) or of the bridge (all ports of a switch share it). */
  mac: Mac;
  /** Id of the link plugged into this port, or `null`. */
  linkId: string | null;
}

/** What a bridge exposes so that the network can follow a flood without sending frames. */
export interface BridgeView {
  /** VLAN a frame entering on `port` with this tag is placed in, or `null` when it would be dropped. */
  classify(port: number, tag: number | undefined): number | null;
  /** Ports (with the tag used on each) that a flood in `vlan` goes out of. `exceptPort` 0 = none. */
  floodTargets(vlan: number, exceptPort: number): { port: number; tag: number | undefined }[];
}

/** Base class of everything that has Ethernet ports. */
export abstract class NetDevice {
  readonly id: string;
  /** Display name for traces and UIs; defaults to the id. */
  name: string;
  abstract readonly type: 'host' | 'switch' | 'router';
  readonly ports: NetPort[] = [];
  /** The network this device was added to. */
  network: Network | null = null;
  /**
   * True while a broadcast storm saturates this device (set and cleared by the network). Switches
   * drop all traffic while congested.
   */
  congested = false;
  private poweredOn = true;

  constructor(id: string, name?: string) {
    if (!id || id.includes(':')) throw new Error(`invalid device id "${id}" (must be non-empty and must not contain ":")`);
    this.id = id;
    this.name = name ?? id;
  }

  /** A device without power neither sends nor answers, and its links go down. */
  get powered(): boolean { return this.poweredOn; }
  set powered(on: boolean) {
    if (on === this.poweredOn) return;
    this.poweredOn = on;
    this.powerChanged(on);
    this.network?.topologyChanged();
  }

  /** Handle a frame that arrived on `port`. `wave` is the hop depth (see `TraceEvent.wave`). */
  abstract receive(port: number, frame: Frame, wave: number): void;

  /** Whether the port is administratively enabled. */
  portEnabled(_port: number): boolean { return true; }

  /** Called by the network when the link on `port` starts or stops being operational. */
  linkChanged(_port: number, _up: boolean): void { /* default: nothing */ }

  /** Called when the device is switched on or off (before links are re-evaluated). */
  protected powerChanged(_on: boolean): void { /* default: nothing */ }

  /** Bridging rules, for devices that forward frames at layer 2. */
  bridgeView(): BridgeView | null { return null; }

  /** Resolve a port number or name (`3`, `'3'`, `'lan'`) to a 1-based port number. */
  portIndex(ref: number | string): number {
    const asNum = typeof ref === 'number' ? ref : /^\d+$/.test(ref) ? Number(ref) : NaN;
    if (Number.isInteger(asNum) && asNum >= 1 && asNum <= this.ports.length) return asNum;
    const byName = this.ports.find((p) => p.name === String(ref));
    if (byName) return byName.index;
    throw new Error(`device "${this.id}" has no port "${ref}" (it has ${this.ports.length} port(s): ${this.ports.map((p) => p.name).join(', ')})`);
  }

  /**
   * Link state of a port (1-based number or name, default the first): true when a cable is
   * plugged in and frames can pass, i.e. the link LED would be lit (see `Link.operational`).
   */
  linkUp(port: number | string = 1): boolean {
    const p = typeof port === 'number' ? this.ports[port - 1] : this.ports.find((q) => q.name === port);
    return !!p?.linkId && !!this.network?.link(p.linkId)?.operational;
  }

  protected addPort(name?: string, mac: Mac = ''): NetPort {
    const index = this.ports.length + 1;
    const port: NetPort = { index, name: name ?? String(index), mac, linkId: null };
    this.ports.push(port);
    return port;
  }
}

// ------------------------------------------------------------------------------------------
// Network
// ------------------------------------------------------------------------------------------

export interface NetworkOptions {
  /**
   * Number of copies of one frame after which the simulator declares a broadcast storm.
   * Default: `max(200, 10 × number of links)`; a loop-free network never produces more copies of
   * a frame than it has links.
   */
  stormThreshold?: number;
  /** Maximum number of trace events kept; the oldest are discarded first. Default 20 000. */
  maxTrace?: number;
}

export interface NetworkStats {
  /** Frames originated by hosts and routers. */
  framesSent: number;
  /** Transmissions onto links, counting every flooded or forwarded copy. */
  transmissions: number;
  /** Frames accepted by their destination. */
  framesDelivered: number;
  /** Frames discarded with a `drop` trace event. */
  framesDropped: number;
  /** Simulation events processed. */
  events: number;
  /** True while a broadcast storm is circulating (clears itself once the loop is broken). */
  storm: boolean;
  /** Copies of the storming frame that had been generated when the simulator stopped it. */
  stormCopies: number;
  /** How many storms have been detected so far. */
  stormsDetected: number;
  /** Trace events discarded because of `maxTrace`. */
  traceTrimmed: number;
}

export interface RunResult {
  /** Events processed by this call. */
  events: number;
  /** True when no foreground work is left (nothing in flight, no job waiting for a timeout). */
  idle: boolean;
  /** True when the call stopped at its event cap before finishing. */
  aborted: boolean;
}

/** Handle of a scheduled callback. */
export interface Timer {
  cancel(): void;
  readonly pending: boolean;
}

interface SimEvent {
  fn: () => void;
  background: boolean;
  done: boolean;
}

/** What `probeBroadcast()` found. */
export interface BroadcastProbe {
  /** Ids of the hosts and routers a broadcast would reach (the sender itself excluded), sorted. */
  reached: string[];
  /** Ids of the switches it passes through, sorted. */
  switches: string[];
  /** True when the copies never stop: the broadcast would circulate (a storm). */
  loop: boolean;
  /** Number of copies put on links (capped at the storm threshold when `loop` is true). */
  copies: number;
}

/** Split `'sw1:3'` into a device id and a port reference. `'plc'` means port 1. */
export function parseEndpoint(ref: string): { device: string; port: string } {
  const i = ref.indexOf(':');
  return i < 0 ? { device: ref, port: '1' } : { device: ref.slice(0, i), port: ref.slice(i + 1) };
}

/** `{ device: 'sw1', port: 3 }` → `'sw1:3'`. */
export function formatEndpoint(e: Endpoint): string {
  return `${e.device}:${e.port}`;
}

export class Network {
  /** Simulated time in milliseconds. */
  timeMs = 0;
  /** Every hop of every frame, oldest first. */
  readonly trace: TraceEvent[] = [];
  readonly stats: NetworkStats = {
    framesSent: 0, transmissions: 0, framesDelivered: 0, framesDropped: 0, events: 0,
    storm: false, stormCopies: 0, stormsDetected: 0, traceTrimmed: 0,
  };
  /** Also record frames flagged `background` (cyclic I/O). Off by default: they would swamp the trace. */
  traceBackground = false;
  /** Called for every recorded trace event, e.g. to update a live log. */
  onTrace: ((e: TraceEvent) => void) | null = null;

  private readonly opts: NetworkOptions;
  private readonly queue = new EventQueue<SimEvent>();
  private readonly devs = new Map<string, NetDevice>();
  private readonly lnks = new Map<string, Link>();
  private readonly listeners = new Set<() => void>();
  private foreground = 0;
  private nextFrame = 1;
  private nextSeq = 1;
  private nextMac = 1;
  private nextLink = 1;
  /** Flooded copies per frame id, plus where it was last flooded (for storm detection). */
  private readonly copies = new Map<number, { n: number; devices: Set<string>; at: string; vlan: number }>();
  private readonly dead = new Set<number>();
  private stormAt: { device: string; vlan: number } | null = null;
  private notifying = false;
  private notifyAgain = false;

  constructor(opts: NetworkOptions = {}) {
    this.opts = opts;
  }

  // ---------------------------------------------------------------- devices and links

  /** Add a device. Ports without a MAC address get the next free example address (`02:00:00:00:00:01`, …). */
  addDevice<T extends NetDevice>(dev: T): T {
    if (this.devs.has(dev.id)) throw new Error(`a device with id "${dev.id}" already exists`);
    if (dev.network && dev.network !== this) throw new Error(`device "${dev.id}" already belongs to another network`);
    dev.network = this;
    this.devs.set(dev.id, dev);
    this.assignMacs(dev);
    return dev;
  }

  /** Give every port of `dev` that has no MAC yet a fresh one. Devices call this after adding ports. */
  assignMacs(dev: NetDevice): void {
    const used = new Set<string>();
    for (const d of this.devs.values()) for (const p of d.ports) if (p.mac) used.add(p.mac);
    if (dev.type === 'switch') {
      // A switch has one bridge MAC that all its ports share.
      const mac = dev.ports.find((p) => p.mac)?.mac ?? this.freeMac(used);
      for (const p of dev.ports) if (!p.mac) p.mac = mac;
      return;
    }
    for (const p of dev.ports) {
      if (p.mac) continue;
      p.mac = this.freeMac(used);
      used.add(p.mac);
    }
  }

  private freeMac(used: Set<string>): Mac {
    for (;;) {
      const mac = makeMac(this.nextMac++);
      if (!used.has(mac)) return mac;
    }
  }

  /** Remove a device together with the cables plugged into it. */
  removeDevice(id: string): void {
    const dev = this.devs.get(id);
    if (!dev) return;
    for (const p of dev.ports) if (p.linkId) this.unplug(p.linkId);
    this.devs.delete(id);
    dev.network = null;
    this.topologyChanged();
  }

  /** Look up a device by id (`undefined` when there is none). */
  device<T extends NetDevice = NetDevice>(id: string): T | undefined {
    return this.devs.get(id) as T | undefined;
  }

  get devices(): NetDevice[] { return [...this.devs.values()]; }
  get links(): Link[] { return [...this.lnks.values()]; }

  link(id: string): Link | undefined { return this.lnks.get(id); }

  /** Resolve `'sw1:3'`, `'r1:lan'` or `'plc'` (= port 1). Throws for an unknown device or port. */
  endpoint(ref: string): Endpoint {
    const { device, port } = parseEndpoint(ref);
    const dev = this.devs.get(device);
    if (!dev) throw new Error(`unknown device "${device}" in endpoint "${ref}"`);
    return { device, port: dev.portIndex(port) };
  }

  /** The link plugged into an endpoint, or `undefined` when the port is free. */
  linkAt(ref: string): Link | undefined {
    const e = this.endpoint(ref);
    const id = this.devs.get(e.device)!.ports[e.port - 1].linkId;
    return id ? this.lnks.get(id) : undefined;
  }

  /** The endpoint at the other end of the cable plugged into `ref`, or `undefined`. */
  peerOf(ref: string): Endpoint | undefined {
    const e = this.endpoint(ref);
    const l = this.linkAt(ref);
    if (!l) return undefined;
    return l.a.device === e.device && l.a.port === e.port ? l.b : l.a;
  }

  /**
   * Plug a cable between two ports: `connect('sw1:3', 'plc:1')`. Throws when a port is unknown or
   * already in use (check with `linkAt()` first when the learner chooses the ports).
   */
  connect(a: string, b: string, o: ConnectOptions = {}): Link {
    const ea = this.endpoint(a);
    const eb = this.endpoint(b);
    if (ea.device === eb.device && ea.port === eb.port) throw new Error(`cannot connect port "${a}" to itself`);
    for (const [ref, e] of [[a, ea], [b, eb]] as const) {
      const used = this.devs.get(e.device)!.ports[e.port - 1].linkId;
      if (used) throw new Error(`port "${ref}" is already connected by link "${used}"`);
    }
    let id = o.id;
    if (id === undefined) { do { id = `L${this.nextLink++}`; } while (this.lnks.has(id)); }
    if (this.lnks.has(id)) throw new Error(`a link with id "${id}" already exists`);
    const kind = o.kind ?? 'copper';
    const link: Link = {
      id, a: ea, b: eb, kind,
      latencyMs: Math.max(0, o.latencyMs ?? DEFAULT_LATENCY_MS[kind]),
      speedMbps: o.speedMbps ?? 100,
      up: true, operational: false,
    };
    this.lnks.set(id, link);
    this.devs.get(ea.device)!.ports[ea.port - 1].linkId = id;
    this.devs.get(eb.device)!.ports[eb.port - 1].linkId = id;
    this.topologyChanged();
    return link;
  }

  /** Remove a cable entirely. Frames in flight on it are lost. */
  disconnect(linkId: string): void {
    if (!this.lnks.has(linkId)) return;
    this.unplug(linkId);
    this.topologyChanged();
  }

  private unplug(linkId: string): void {
    const l = this.lnks.get(linkId);
    if (!l) return;
    const wasUp = l.operational;
    l.operational = false;
    l.up = false;
    this.lnks.delete(linkId);
    for (const e of [l.a, l.b]) {
      const dev = this.devs.get(e.device);
      if (!dev) continue;
      dev.ports[e.port - 1].linkId = null;
      if (wasUp) dev.linkChanged(e.port, false);
    }
    if (wasUp) this.note('link', `link ${linkId} removed`, { state: 'removed', a: formatEndpoint(l.a), b: formatEndpoint(l.b) }, linkId);
  }

  /** Unplug (`false`) or replug (`true`) a cable while keeping it in the topology. */
  setLinkUp(linkId: string, up: boolean): void {
    const l = this.lnks.get(linkId);
    if (!l) throw new Error(`unknown link "${linkId}"`);
    if (l.up === up) return;
    l.up = up;
    this.topologyChanged();
  }

  /** Subscribe to physical topology changes (cables, power, port enable). Returns an unsubscribe function. */
  onTopologyChange(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => { this.listeners.delete(cb); };
  }

  /**
   * Re-evaluate every link and notify devices and subscribers. Devices call this when something
   * physical changes (power, port enable); lessons normally never need to.
   */
  topologyChanged(): void {
    if (this.notifying) { this.notifyAgain = true; return; }
    this.notifying = true;
    try {
      for (let pass = 0; pass < 16; pass++) {
        this.notifyAgain = false;
        this.refreshLinks();
        this.retestStorm();
        for (const cb of [...this.listeners]) cb();
        if (!this.notifyAgain) break;
      }
    } finally {
      this.notifying = false;
    }
  }

  /** Called when forwarding rules change without a physical change (port state, VLAN membership). */
  forwardingChanged(): void {
    this.retestStorm();
  }

  private refreshLinks(): void {
    for (const l of this.lnks.values()) {
      const da = this.devs.get(l.a.device);
      const db = this.devs.get(l.b.device);
      const oper = l.up && !!da && !!db && da.powered && db.powered && da.portEnabled(l.a.port) && db.portEnabled(l.b.port);
      if (oper === l.operational) continue;
      l.operational = oper;
      this.note('link', `link ${l.id} ${oper ? 'up' : 'down'} (${formatEndpoint(l.a)} – ${formatEndpoint(l.b)})`, { state: oper ? 'up' : 'down', a: formatEndpoint(l.a), b: formatEndpoint(l.b) }, l.id);
      da?.linkChanged(l.a.port, oper);
      db?.linkChanged(l.b.port, oper);
    }
  }

  // ---------------------------------------------------------------- time

  /** Schedule `fn` to run `delayMs` from now. Background timers do not keep `runUntilIdle()` busy. */
  schedule(delayMs: number, fn: () => void, o: { background?: boolean } = {}): Timer {
    const ev: SimEvent = { fn, background: !!o.background, done: false };
    if (!ev.background) this.foreground++;
    // Times are kept on a 1 µs grid so that sums of link latencies stay free of float noise.
    this.queue.push(Math.round((this.timeMs + Math.max(0, delayMs)) * 1000) / 1000, ev);
    const net = this;
    return {
      cancel() { if (!ev.done) { ev.done = true; if (!ev.background) net.foreground--; } },
      get pending() { return !ev.done; },
    };
  }

  /** True when nothing is in flight and no job is waiting (periodic background traffic aside). */
  get idle(): boolean { return this.foreground === 0; }

  /**
   * Advance simulated time to `untilMs`, processing everything due on the way. Use this to drive
   * the network from an animation loop: `net.run(net.timeMs + dtMs)`.
   */
  run(untilMs: number, maxEvents = 200000): RunResult {
    let n = 0;
    while (this.queue.nextTime <= untilMs) {
      if (n >= maxEvents) return { events: n, idle: this.idle, aborted: true };
      this.step();
      n++;
    }
    if (untilMs > this.timeMs) this.timeMs = untilMs;
    return { events: n, idle: this.idle, aborted: false };
  }

  /** `run(timeMs + durationMs)`. */
  runFor(durationMs: number, maxEvents?: number): RunResult {
    return this.run(this.timeMs + durationMs, maxEvents);
  }

  /**
   * Process events until no foreground work is left: every frame has arrived and every ping or
   * request has its answer or its timeout. Time jumps ahead as far as needed (a ping that times
   * out advances the clock by its timeout).
   */
  runUntilIdle(maxEvents = 100000): RunResult {
    let n = 0;
    while (this.foreground > 0 && this.queue.size > 0) {
      if (n >= maxEvents) return { events: n, idle: false, aborted: true };
      this.step();
      n++;
    }
    return { events: n, idle: true, aborted: false };
  }

  private step(): void {
    const s = this.queue.pop()!;
    if (s.time > this.timeMs) this.timeMs = s.time;
    const ev = s.item;
    if (ev.done) return;
    ev.done = true;
    if (!ev.background) this.foreground--;
    this.stats.events++;
    ev.fn();
  }

  // ---------------------------------------------------------------- frames

  /** Next free frame id. */
  newFrameId(): number { return this.nextFrame++; }

  /**
   * Put a frame on the link plugged into `port` of `dev`. Returns `true` when it left on a live
   * link. Called by devices; lessons use `host.ping()`, `host.request()` or `host.sendFrame()`.
   */
  transmit(dev: NetDevice, port: number, frame: Frame, o: { wave: number; kind: 'send' | 'forward' | 'flood' | 'mirror'; vlan?: number }): boolean {
    const linkId = dev.ports[port - 1]?.linkId ?? null;
    const link = linkId ? this.lnks.get(linkId) : undefined;
    if (o.kind === 'send') this.stats.framesSent++;
    if (!dev.powered) {
      this.record({ kind: 'drop', device: dev.id, port, frame, wave: o.wave, reason: 'powered-off', summary: `${dev.name} is powered off` });
      return false;
    }
    if (!link) {
      this.record({ kind: 'drop', device: dev.id, port, frame, wave: o.wave, reason: 'no-link', summary: `no cable in port ${dev.ports[port - 1]?.name ?? port} of ${dev.name}` });
      return false;
    }
    if (!link.operational) {
      this.record({ kind: 'drop', device: dev.id, port, linkId: link.id, frame, wave: o.wave, reason: 'link-down', summary: `link ${link.id} is down` });
      return false;
    }
    if (this.dead.has(frame.id)) return false;

    // Storm accounting. Only flooding can multiply a frame, and a loop-free network cannot flood
    // one frame more often than it has links.
    if (o.kind === 'flood') {
      let c = this.copies.get(frame.id);
      if (!c) {
        c = { n: 0, devices: new Set(), at: dev.id, vlan: o.vlan ?? 0 };
        this.copies.set(frame.id, c);
        if (this.copies.size > 4096) {
          let drop = 2048;
          for (const k of this.copies.keys()) { if (drop-- <= 0) break; this.copies.delete(k); }
        }
      }
      c.n++;
      c.devices.add(dev.id);
      c.at = dev.id;
      c.vlan = o.vlan ?? 0;
      if (c.n > this.stormLimit()) {
        this.startStorm(frame, c);
        return false;
      }
    }

    this.stats.transmissions++;
    this.record({ kind: o.kind, device: dev.id, port, linkId: link.id, frame, wave: o.wave, vlan: o.vlan });
    const far = link.a.device === dev.id && link.a.port === port ? link.b : link.a;
    this.schedule(link.latencyMs, () => this.arrive(link, far, frame, o.wave + 1), { background: !!frame.background });
    return true;
  }

  private arrive(link: Link, at: Endpoint, frame: Frame, wave: number): void {
    if (this.dead.has(frame.id)) return;
    const dev = this.devs.get(at.device);
    if (!dev) return;
    if (!this.lnks.has(link.id) || !link.operational) {
      // The cable was pulled (or a device lost power) while the frame was on the wire.
      this.record({ kind: 'drop', device: at.device, port: at.port, linkId: link.id, frame, wave, reason: 'link-down', summary: `lost on link ${link.id}: it went down while the frame was in transit`, info: { inTransit: true } });
      return;
    }
    dev.receive(at.port, frame, wave);
  }

  /** Append a trace event (devices call this; `summary` defaults to a description of the frame). */
  record(e: { kind: TraceKind; device: string; port?: number; linkId?: string; frame?: Frame; wave?: number; reason?: TraceReason; summary?: string; vlan?: number; info?: TraceInfo }): void {
    if (e.kind === 'drop') this.stats.framesDropped++;
    else if (e.kind === 'deliver') this.stats.framesDelivered++;
    if (e.frame?.background && !this.traceBackground) return;
    const ev: TraceEvent = {
      seq: this.nextSeq++, tMs: this.timeMs, kind: e.kind, device: e.device, frameId: e.frame?.id ?? 0,
      summary: e.summary ?? (e.frame ? describeFrame(e.frame) : e.kind), wave: e.wave ?? 0,
    };
    if (e.port !== undefined) ev.port = e.port;
    if (e.linkId !== undefined) ev.linkId = e.linkId;
    if (e.frame) ev.frame = e.frame;
    if (e.reason) ev.reason = e.reason;
    if (e.vlan !== undefined) ev.vlan = e.vlan;
    if (e.info) ev.info = e.info;
    this.trace.push(ev);
    const max = this.opts.maxTrace ?? 20000;
    if (this.trace.length > max) {
      const cut = Math.max(1, Math.floor(max / 4));
      this.trace.splice(0, cut);
      this.stats.traceTrimmed += cut;
    }
    this.onTrace?.(ev);
  }

  private note(kind: 'link' | 'storm', summary: string, info: TraceInfo, linkId?: string): void {
    this.record({ kind, device: '', linkId, summary, info });
  }

  /** Forget the recorded trace (sequence numbers keep counting). */
  clearTrace(): void { this.trace.length = 0; }

  /** Sequence number the next trace event will get: remember it, act, then `traceSince(mark)`. */
  get traceMark(): number { return this.nextSeq; }

  /** Trace events recorded at or after a mark taken with `traceMark`. */
  traceSince(mark: number): TraceEvent[] {
    // The trace is ordered by seq, so a binary search finds the first event to return.
    let lo = 0, hi = this.trace.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (this.trace[mid].seq < mark) lo = mid + 1; else hi = mid; }
    return this.trace.slice(lo);
  }

  // ---------------------------------------------------------------- storms and broadcast domains

  private stormLimit(): number {
    return this.opts.stormThreshold ?? Math.max(200, 10 * this.lnks.size);
  }

  private startStorm(frame: Frame, c: { n: number; devices: Set<string>; at: string; vlan: number }): void {
    this.dead.add(frame.id);
    if (this.dead.size > 256) this.dead.delete(this.dead.values().next().value as number);
    this.copies.delete(frame.id);
    this.stats.storm = true;
    this.stats.stormCopies = c.n;
    this.stats.stormsDetected++;
    this.stormAt = { device: c.at, vlan: c.vlan };
    for (const id of c.devices) { const d = this.devs.get(id); if (d) d.congested = true; }
    this.record({
      kind: 'storm', device: c.at, frame, reason: 'storm', info: { state: 'start', copies: c.n },
      summary: `broadcast storm: frame #${frame.id} (${isBroadcastMac(frame.dst) ? 'broadcast' : 'flooded'}) was copied ${c.n} times and is still circulating: there is a loop with no blocked port`,
    });
  }

  /** After a change: is the storming frame still able to circulate? If not, the storm is over. */
  private retestStorm(): void {
    if (!this.stats.storm || !this.stormAt) return;
    const probe = this.probeFrom(this.stormAt.device, this.stormAt.vlan);
    if (probe.loop) return;
    this.stats.storm = false;
    this.stormAt = null;
    for (const d of this.devs.values()) d.congested = false;
    this.note('storm', 'broadcast storm ended: the loop was broken', { state: 'end' });
  }

  /**
   * Follow a broadcast from a host (or flooded by a switch) through the current forwarding rules
   * without sending anything: which hosts would hear it, and would it circulate forever? This is
   * the broadcast domain of the sender and a loop check in one.
   *
   * ```ts
   * net.probeBroadcast('eng1').reached   // ['hmi1', 'plc1', 'r1', 'rio1']
   * net.probeBroadcast('sw1', { vlan: 10 }).loop
   * ```
   */
  probeBroadcast(from: string, o: { vlan?: number } = {}): BroadcastProbe {
    const dev = this.devs.get(parseEndpoint(from).device);
    if (!dev) throw new Error(`unknown device "${from}"`);
    if (dev.bridgeView()) return this.probeFrom(dev.id, o.vlan ?? 1);
    const ports = from.includes(':') ? [this.endpoint(from).port] : dev.ports.map((p) => p.index);
    return this.probe(ports.map((port) => ({ device: dev.id, port, tag: undefined as number | undefined })), dev.id);
  }

  private probeFrom(switchId: string, vlan: number): BroadcastProbe {
    const dev = this.devs.get(switchId);
    const view = dev?.powered ? dev.bridgeView() : null;
    if (!dev || !view) return { reached: [], switches: [], loop: false, copies: 0 };
    return this.probe(view.floodTargets(vlan, 0).map((t) => ({ device: dev.id, port: t.port, tag: t.tag })), '', [dev.id]);
  }

  /** Breadth-first walk of flood copies; `out` are transmissions waiting to cross their link. */
  private probe(out: { device: string; port: number; tag: number | undefined }[], origin: string, viaSwitches: string[] = []): BroadcastProbe {
    const limit = this.stormLimit();
    const reached = new Set<string>();
    const switches = new Set<string>(viaSwitches);
    let copies = 0;
    let loop = false;
    for (let i = 0; i < out.length; i++) {
      const t = out[i];
      const linkId = this.devs.get(t.device)?.ports[t.port - 1]?.linkId;
      const link = linkId ? this.lnks.get(linkId) : undefined;
      if (!link || !link.operational) continue;
      if (++copies > limit) { loop = true; break; }
      const far = link.a.device === t.device && link.a.port === t.port ? link.b : link.a;
      const dev = this.devs.get(far.device);
      if (!dev) continue;
      const view = dev.bridgeView();
      if (!view) { if (dev.id !== origin) reached.add(dev.id); continue; }
      switches.add(dev.id);
      const vlan = view.classify(far.port, t.tag);
      if (vlan === null) continue;
      for (const n of view.floodTargets(vlan, far.port)) out.push({ device: dev.id, port: n.port, tag: n.tag });
    }
    return { reached: [...reached].sort(), switches: [...switches].sort(), loop, copies: Math.min(copies, limit) };
  }
}
