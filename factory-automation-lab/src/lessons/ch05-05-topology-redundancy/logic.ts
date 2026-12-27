/**
 * DOM-free models for the lesson on topologies and redundancy. Everything here drives the real
 * network simulation (`@/sim/net`): cables are cut with `setLinkUp`, reachability is decided by
 * pings, storms by the simulator's own detection and failover by a running cyclic I/O
 * connection. The scenes only draw what these models report.
 */
import {
  BROADCAST_MAC, CyclicConnection, Host, Network, RECOVERY_PROFILES, RingRedundancy, SpanningTreeProtocol, Switch,
  clearRedundancy, findForwardingLoop, isMovement, simulateFailover,
} from '@/sim/net';
import type { FailoverResult, PingJob, RecoveryProfile, RingMembers, TraceEvent } from '@/sim/net';

export const MASK = '255.255.255.0';

export type HostId = 'plc1' | 'rio1' | 'hmi1';

/** The three stations of the demo line; addresses as planned in the curriculum. */
export const HOST_DEFS: { id: HostId; name: string; ip: string }[] = [
  { id: 'plc1', name: 'PLC1', ip: '192.168.10.10' },
  { id: 'rio1', name: 'RIO1', ip: '192.168.10.30' },
  { id: 'hmi1', name: 'HMI1', ip: '192.168.10.20' },
];

export type TopologyKind = 'star' | 'line' | 'ring';

export interface CableDef {
  id: string;
  a: string;
  b: string;
  /** True for a cable between two switches. */
  trunk: boolean;
}

/** One switch per station: each device hangs on port 1 of its own switch. */
const DROPS: CableDef[] = [
  { id: 'P', a: 'sw1:1', b: 'plc1', trunk: false },
  { id: 'R', a: 'sw2:1', b: 'rio1', trunk: false },
  { id: 'H', a: 'sw3:1', b: 'hmi1', trunk: false },
];
const TRUNK_A: CableDef = { id: 'A', a: 'sw1:7', b: 'sw2:7', trunk: true };
const TRUNK_B: CableDef = { id: 'B', a: 'sw2:8', b: 'sw3:7', trunk: true };
const TRUNK_C: CableDef = { id: 'C', a: 'sw3:8', b: 'sw1:8', trunk: true };

/** The cabling of the three topologies. The ring is the line plus cable C. */
export const CABLES: Record<TopologyKind, CableDef[]> = {
  star: [
    { id: 'P', a: 'sw1:1', b: 'plc1', trunk: false },
    { id: 'R', a: 'sw1:2', b: 'rio1', trunk: false },
    { id: 'H', a: 'sw1:3', b: 'hmi1', trunk: false },
  ],
  line: [...DROPS, TRUNK_A, TRUNK_B],
  ring: [...DROPS, TRUNK_A, TRUNK_B, TRUNK_C],
};

/** Ids of the cables between switches, in ring order. */
export const TRUNK_IDS = ['A', 'B', 'C'] as const;

/** Ring configuration: SW1 is the manager and blocks its second ring port (8, cable C) while the ring is closed. */
export const RING_MEMBERS: RingMembers = {
  sw1: { role: 'manager', ports: [7, 8] },
  sw2: { role: 'client', ports: [7, 8] },
  sw3: { role: 'client', ports: [7, 8] },
};

/** Simulated time that passes after every action: enough for RSTP (1 s) plus the controller's reconnect (1 s). */
export const SETTLE_MS = 2500;

/** I/O timing used throughout the lesson: update time 16 ms × factor 3 = 48 ms watchdog. */
export const IO_PERIOD_MS = 16;
export const IO_WATCHDOG_FACTOR = 3;

function addSwitches(net: Network, ids: string[]): Switch[] {
  return ids.map((id) => net.addDevice(new Switch({ id, name: id.toUpperCase(), ports: 8 })));
}

function addHosts(net: Network, ids: HostId[]): Host[] {
  return HOST_DEFS.filter((h) => ids.includes(h.id)).map((h) => net.addDevice(new Host({ id: h.id, name: h.name, ip: h.ip, mask: MASK })));
}

// ------------------------------------------------------------------------------------------
// Step 1: three topologies, cut a cable, see who is cut off
// ------------------------------------------------------------------------------------------

export interface Plant {
  kind: TopologyKind;
  net: Network;
  switches: Switch[];
  hosts: Host[];
  cables: CableDef[];
  /** Ring redundancy (MRP, SW1 is the manager); only the ring topology has one. */
  ring: RingRedundancy | null;
}

/** Build one of the three topologies with the same three devices. Switches come first so that SW1 has the lowest MAC address. */
export function buildPlant(kind: TopologyKind): Plant {
  const net = new Network();
  const switches = addSwitches(net, kind === 'star' ? ['sw1'] : ['sw1', 'sw2', 'sw3']);
  const hosts = addHosts(net, ['plc1', 'rio1', 'hmi1']);
  for (const c of CABLES[kind]) net.connect(c.a, c.b, { id: c.id });
  const ring = kind === 'ring' ? new RingRedundancy(net, { protocol: 'mrp', members: RING_MEMBERS }) : null;
  net.runUntilIdle();
  net.clearTrace();
  return { kind, net, switches, hosts, cables: CABLES[kind], ring };
}

export interface PairResult { a: HostId; b: HostId; ok: boolean }

export interface Reachability {
  pairs: PairResult[];
  /** Devices that still reach each other, in the order of `HOST_DEFS`. */
  groups: HostId[][];
  allOk: boolean;
}

/** Groups of devices that can still talk to each other, from the ping results. */
export function groupsOf(ids: HostId[], pairs: PairResult[]): HostId[][] {
  const parent = new Map<HostId, HostId>(ids.map((id) => [id, id]));
  const find = (x: HostId): HostId => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    return r;
  };
  for (const p of pairs) if (p.ok) parent.set(find(p.a), find(p.b));
  const groups = new Map<HostId, HostId[]>();
  for (const id of ids) {
    const r = find(id);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r)!.push(id);
  }
  return [...groups.values()];
}

/**
 * Who reaches whom right now: lets a redundancy protocol finish its switch-over, then pings
 * every pair of devices once.
 */
export function probeReachability(plant: Plant): Reachability {
  plant.net.runFor(SETTLE_MS);
  const pairs: PairResult[] = [];
  const hosts = plant.hosts;
  for (let i = 0; i < hosts.length; i++) {
    for (let j = i + 1; j < hosts.length; j++) {
      const job = hosts[i].ping(hosts[j].ip, { count: 1 });
      plant.net.runUntilIdle();
      pairs.push({ a: hosts[i].id as HostId, b: hosts[j].id as HostId, ok: job.ok });
    }
  }
  return { pairs, groups: groupsOf(hosts.map((h) => h.id as HostId), pairs), allOk: pairs.every((p) => p.ok) };
}

/** Cables that are cut and switches that are off. */
export function damageOf(plant: Plant): { cut: CableDef[]; off: Switch[] } {
  return {
    cut: plant.cables.filter((c) => plant.net.link(c.id)?.up === false),
    off: plant.switches.filter((s) => !s.powered),
  };
}

/**
 * Does the present state show what this topology is known for? Star: a cut cable costs (only)
 * the device on it. Line: a cut between two switches splits the network. Ring: a cut between two
 * switches costs nothing, because the traffic takes the other way round.
 */
export function showsCharacteristic(plant: Plant, reach: Reachability): boolean {
  const { cut, off } = damageOf(plant);
  if (off.length || cut.length !== 1) return false;
  if (plant.kind === 'star') return reach.groups.length === 2;
  if (!cut[0].trunk) return false;
  return plant.kind === 'line' ? reach.groups.length === 2 : reach.allOk;
}

// ------------------------------------------------------------------------------------------
// Steps 2–4 and 6: three switches that can be closed to a ring, with cyclic I/O running
// ------------------------------------------------------------------------------------------

/**
 * The cables the frames from one host to another travel on right now, read from the switches'
 * MAC address tables (`null` while a switch on the way would still have to flood).
 */
export function tracePath(net: Network, from: Host, to: Host): string[] | null {
  const dstMac = to.iface().mac;
  const first = net.linkAt(from.id);
  let at = net.peerOf(from.id);
  if (!first || !at || !first.operational) return null;
  const path = [first.id];
  for (let hop = 0; hop < 16; hop++) {
    const dev = net.device(at.device);
    if (dev === to) return path;
    if (!(dev instanceof Switch) || !dev.powered) return null;
    const out = dev.lookup(dstMac);
    if (out === null || dev.portState(out) !== 'forwarding') return null;
    const link = net.linkAt(`${dev.id}:${out}`);
    const far = net.peerOf(`${dev.id}:${out}`);
    if (!link || !far || !link.operational) return null;
    path.push(link.id);
    at = far;
  }
  return null;
}

export type LabProtocol = 'none' | 'rstp' | 'mrp';

export type LabEventType =
  /** The controller's watchdog expired: the I/O connection is down. */
  | 'io-lost'
  /** The controller found the device again. */
  | 'io-back'
  /** A reconnect attempt failed. */
  | 'io-retry-failed'
  /** The redundancy protocol opened the port that was blocked. */
  | 'recovered'
  | 'storm-start'
  | 'storm-end';

export interface LabEvent {
  /** Milliseconds after the action that caused it. */
  tMs: number;
  type: LabEventType;
}

export interface BlockedPort { device: string; port: number; linkId: string }

export interface LabStatus {
  protocol: LabProtocol;
  storm: boolean;
  /** Copies of the storming frame when the simulator stopped counting. */
  stormCopies: number;
  /** A loop among forwarding ports exists right now. */
  loop: boolean;
  /** All three cables between the switches are plugged in and their switches are on. */
  ringClosed: boolean;
  blocked: BlockedPort[];
  ioRunning: boolean;
  /** Cables the cyclic data PLC1 → RIO1 travels on (`null` while the connection is down). */
  path: string[] | null;
  /** RSTP only: the root bridge. */
  root: string | null;
}

export interface CableReport {
  id: string;
  up: boolean;
  /** The cable carried the cyclic I/O data before the action. */
  onPath: boolean;
  /** One end of the cable was blocked: it was the standby path. */
  standby: boolean;
  /** For a cut: what `simulateFailover` predicts for the I/O connection. */
  forecast: FailoverResult | null;
  events: LabEvent[];
  before: LabStatus;
  after: LabStatus;
  /** The cable in use was cut and the I/O data now takes the other way round the ring. */
  switched: boolean;
}

export interface PingReport {
  job: PingJob;
  /** Foreground trace of the test (ARP and ICMP), for playback. */
  trace: TraceEvent[];
  /** Simulated time at which the test started. */
  t0: number;
  /** How many times the ARP broadcast was put on a cable. */
  broadcastCopies: number;
  /** The test set off a broadcast storm. */
  stormStarted: boolean;
  events: LabEvent[];
  status: LabStatus;
}

export class RingLab {
  readonly net = new Network();
  readonly switches: Switch[];
  readonly plc: Host;
  readonly rio: Host;
  readonly hmi: Host;
  /** PLC1 ↔ RIO1, update time 16 ms, watchdog factor 3. */
  readonly io: CyclicConnection;
  protocol: LabProtocol = 'none';

  /** A broadcast storm has been observed. */
  stormSeen = false;
  /** The last ping test passed on a closed ring with exactly one blocked port; any change clears it. */
  verified = false;
  /** The cable in use is cut and the I/O data found the other way round; the next change clears it. */
  failoverSeen = false;
  /** After a storm, with the loop opened again by pulling a cable, a ping test passed. */
  stormCleared = false;
  /** A ping test passed while the I/O data runs on the path that took over. */
  failoverVerified = false;

  private stp: SpanningTreeProtocol | null = null;
  private mrp: RingRedundancy | null = null;
  private recoveriesSeen = 0;
  private recoveredAt: number[] = [];

  /** `closed: false` leaves cable C unplugged (three switches in a line). */
  constructor(o: { protocol?: LabProtocol; closed?: boolean } = {}) {
    this.switches = addSwitches(this.net, ['sw1', 'sw2', 'sw3']);
    [this.plc, this.rio, this.hmi] = addHosts(this.net, ['plc1', 'rio1', 'hmi1']);
    for (const c of CABLES.ring) this.net.connect(c.a, c.b, { id: c.id });
    if (o.closed === false) this.net.setLinkUp('C', false);
    this.setProtocol(o.protocol ?? 'none');
    this.io = new CyclicConnection(this.net, {
      controller: this.plc, device: this.rio, periodMs: IO_PERIOD_MS, watchdogFactor: IO_WATCHDOG_FACTOR,
      expected: { name: 'rio1', modules: ['DI8', 'DO8'] },
    });
    this.io.start();
    this.net.runUntilIdle();
    this.net.runFor(200);
    this.net.clearTrace();
  }

  /** Switch the redundancy protocol. `none` makes every port forward: a closed ring is then a loop. */
  setProtocol(p: LabProtocol): LabEvent[] {
    return this.observe(() => {
      this.stp?.destroy();
      this.mrp?.destroy();
      this.stp = null;
      this.mrp = null;
      this.recoveriesSeen = 0;
      clearRedundancy(this.net);
      this.protocol = p;
      const onChange = (): void => this.noteRecovery();
      if (p === 'rstp') this.stp = new SpanningTreeProtocol(this.net, { protocol: 'rstp', onChange });
      if (p === 'mrp') this.mrp = new RingRedundancy(this.net, { protocol: 'mrp', members: RING_MEMBERS, onChange });
      this.verified = false;
      this.failoverSeen = false;
    }, this.io ? SETTLE_MS : 0);
  }

  /** Recovery time the active protocol is modelled with, in ms. */
  get recoveryMs(): number {
    return this.stp?.recoveryMs ?? this.mrp?.recoveryMs ?? 0;
  }

  /** Bridge priority and MAC address of every switch as the spanning tree sees them (RSTP only). */
  bridges(): { id: string; priority: number; mac: string; isRoot: boolean }[] {
    if (!this.stp) return [];
    return Object.values(this.stp.tree.bridges).map((b) => ({ id: b.id, priority: b.priority, mac: b.mac, isRoot: b.isRoot }));
  }

  status(): LabStatus {
    const blocked: BlockedPort[] = [];
    for (const sw of this.switches) {
      if (!sw.powered) continue;
      for (const p of sw.ports) if (p.linkId && sw.portState(p.index) === 'blocking') blocked.push({ device: sw.id, port: p.index, linkId: p.linkId });
    }
    const ioRunning = this.io?.state === 'running';
    return {
      protocol: this.protocol,
      storm: this.net.stats.storm,
      stormCopies: this.net.stats.stormCopies,
      loop: findForwardingLoop(this.net) !== null,
      ringClosed: TRUNK_IDS.every((id) => this.net.link(id)?.operational === true),
      blocked,
      ioRunning,
      path: ioRunning ? tracePath(this.net, this.plc, this.rio) : null,
      root: this.stp?.tree.root ?? null,
    };
  }

  /** Plug a cable in or pull it out, then let the network settle. */
  setCable(id: string, up: boolean): CableReport {
    const link = this.net.link(id);
    if (!link) throw new Error(`unknown cable "${id}"`);
    const before = this.status();
    const onPath = before.path?.includes(id) ?? false;
    const standby = before.blocked.some((b) => b.linkId === id);
    const forecast = up || !link.up ? null : simulateFailover(this.net, {
      linkId: id, protocol: this.protocol, cyclic: { periodMs: this.io.periodMs, watchdogFactor: this.io.watchdogFactor },
    });
    const events = this.observe(() => this.net.setLinkUp(id, up), SETTLE_MS);
    const after = this.status();
    this.verified = false;
    const switched = !up && onPath && TRUNK_IDS.some((t) => t === id) && events.some((e) => e.type === 'recovered')
      && after.ioRunning && after.path !== null && !after.path.includes(id);
    this.failoverSeen = switched;
    return { id, up, onPath, standby, forecast, events, before, after, switched };
  }

  /** Switch a switch on or off (both power inputs gone), then let the network settle. */
  setPower(switchId: string, on: boolean): LabEvent[] {
    const sw = this.switches.find((s) => s.id === switchId);
    if (!sw) throw new Error(`unknown switch "${switchId}"`);
    this.verified = false;
    this.failoverSeen = false;
    return this.observe(() => { sw.powered = on; }, SETTLE_MS);
  }

  /**
   * The test tool: PLC1 pings HMI1 with an empty ARP cache, so the test starts with an ARP
   * broadcast. On a loop without a blocked port that broadcast never stops.
   */
  pingTest(): PingReport {
    this.plc.clearArp();
    const mark = this.net.traceMark;
    const t0 = this.net.timeMs;
    const storms0 = this.net.stats.stormsDetected;
    let job!: PingJob;
    const events = this.observe(() => {
      job = this.plc.ping(this.hmi.ip, { count: 1 });
      this.net.runUntilIdle();
    }, SETTLE_MS);
    const trace = this.net.traceSince(mark);
    const status = this.status();
    this.verified = job.ok && this.protocol !== 'none' && status.ringClosed && status.blocked.length === 1 && !status.storm && !status.loop;
    if (job.ok && this.stormSeen && this.protocol === 'none' && !status.storm && !status.loop && status.ioRunning) this.stormCleared = true;
    if (job.ok && this.failoverSeen && status.ioRunning) this.failoverVerified = true;
    return {
      job, trace, t0, events, status,
      broadcastCopies: trace.filter((e) => isMovement(e) && e.frame?.type === 'arp' && e.frame.dst === BROADCAST_MAC).length,
      stormStarted: this.net.stats.stormsDetected > storms0,
    };
  }

  /**
   * The fault relay of SW1, wired to a PLC input. It is closed while everything is in order and
   * opens when the ring is open or SW1 has no power, so a broken wire raises the alarm as well.
   */
  get faultContactClosed(): boolean {
    return this.protocol !== 'none' && this.switches[0].powered && this.status().ringClosed;
  }

  destroy(): void {
    this.io.destroy();
    this.stp?.destroy();
    this.mrp?.destroy();
  }

  private noteRecovery(): void {
    const n = (this.stp?.recoveries ?? 0) + (this.mrp?.recoveries ?? 0);
    if (n > this.recoveriesSeen) {
      this.recoveriesSeen = n;
      this.recoveredAt.push(this.net.timeMs);
    }
  }

  /** Do something to the network, let `ms` of simulated time pass and report what happened meanwhile. */
  private observe(action: () => void, ms: number): LabEvent[] {
    const t0 = this.net.timeMs;
    const h0 = this.io?.history.length ?? 0;
    const r0 = this.recoveredAt.length;
    const storms0 = this.net.stats.stormsDetected;
    const storm0 = this.net.stats.storm;
    action();
    if (ms > 0) this.net.runFor(ms);
    const events: LabEvent[] = [];
    if (this.net.stats.stormsDetected > storms0) events.push({ tMs: 0, type: 'storm-start' });
    if (storm0 && !this.net.stats.storm) events.push({ tMs: 0, type: 'storm-end' });
    for (const t of this.recoveredAt.slice(r0)) events.push({ tMs: t - t0, type: 'recovered' });
    for (const h of this.io?.history.slice(h0) ?? []) {
      if (h.state === 'running') events.push({ tMs: h.tMs - t0, type: 'io-back' });
      else if (h.state === 'failed') events.push({ tMs: h.tMs - t0, type: h.failure === 'watchdog' ? 'io-lost' : 'io-retry-failed' });
    }
    if (this.net.stats.storm) this.stormSeen = true;
    return events.sort((a, b) => a.tMs - b.tMs);
  }
}

// ------------------------------------------------------------------------------------------
// Step 5: recovery time against the watchdog
// ------------------------------------------------------------------------------------------

export type TestProtocol = 'stp' | 'rstp' | 'mrp' | 'ring-proprietary' | 'prp-hsr';

export interface ProtocolChoice {
  id: TestProtocol;
  /** The figures of the protocol as documented in the simulation library. */
  profile: RecoveryProfile;
  /** Recovery times that can be chosen for the test, in ms. */
  options: number[];
  /** The option selected by default. */
  defaultMs: number;
}

const P = RECOVERY_PROFILES;

/** The redundancy solutions of the cut test; every figure comes from `RECOVERY_PROFILES`. */
export const TEST_PROTOCOLS: ProtocolChoice[] = [
  { id: 'stp', profile: P.stp, options: [P.stp.minMs, P.stp.maxMs], defaultMs: P.stp.typicalMs },
  { id: 'rstp', profile: P.rstp, options: [P.rstp.typicalMs], defaultMs: P.rstp.typicalMs },
  { id: 'mrp', profile: P.mrp, options: P.mrp.options ?? [P.mrp.typicalMs], defaultMs: P.mrp.typicalMs },
  { id: 'ring-proprietary', profile: P['ring-proprietary'], options: [P['ring-proprietary'].minMs, P['ring-proprietary'].typicalMs, P['ring-proprietary'].maxMs], defaultMs: P['ring-proprietary'].typicalMs },
  // PRP and HSR have the same figure (no switch-over at all); HSR is the one that runs on a ring.
  { id: 'prp-hsr', profile: P.hsr, options: [P.hsr.typicalMs], defaultMs: P.hsr.typicalMs },
];

export function protocolChoice(id: TestProtocol): ProtocolChoice {
  return TEST_PROTOCOLS.find((p) => p.id === id)!;
}

export interface CutTestInput {
  protocol: TestProtocol;
  /** Recovery time the protocol is run with, ms. */
  recoveryMs: number;
  /** I/O update time, ms. */
  periodMs: number;
  watchdogFactor: number;
}

export interface CutTestResult {
  input: CutTestInput;
  /** `periodMs × watchdogFactor`. */
  watchdogMs: number;
  /** Measured: ms from the cut until the standby port forwards. */
  recoveredAtMs: number | null;
  /** Measured: the connection was declared failed (by the controller, or by the device going to its safe state). */
  tripped: boolean;
  /** Measured: ms from the cut until the controller's watchdog expired. */
  trippedAtMs: number | null;
  /** Measured: ms from the cut until the controller had the connection running again. */
  reconnectedAtMs: number | null;
  /** Measured: cycles in a row that went missing (at most the watchdog factor: then the connection is down). */
  lostCycles: number;
  /** The device put its outputs into the safe state. */
  deviceSafe: boolean;
  /** Worst case from `simulateFailover`: the cut happens just before a frame is due. */
  worstCase: FailoverResult;
  /** The I/O connection rides through the failure, in this run and in the worst case. */
  survives: boolean;
}

/**
 * Cut the cable in use on a ring of three switches while PLC1 and RIO1 exchange cyclic data, and
 * report what the connection went through. A fresh network is built for every test, so the same
 * input always gives the same result.
 *
 * PRP and HSR send every frame on two paths at once; the simulation has no such frames, so they
 * are run as ring redundancy with a recovery time of zero, which gives the same result for the
 * I/O connection: nothing is lost.
 */
export function runCutTest(input: CutTestInput): CutTestResult {
  const { protocol, recoveryMs, periodMs, watchdogFactor } = input;
  const net = new Network();
  const [sw1, , sw3] = addSwitches(net, ['sw1', 'sw2', 'sw3']);
  const [plc, rio] = addHosts(net, ['plc1', 'rio1']);
  for (const c of CABLES.ring) if (c.id !== 'H') net.connect(c.a, c.b, { id: c.id });

  const helper = protocol === 'stp' || protocol === 'rstp'
    ? new SpanningTreeProtocol(net, { protocol, recoveryMs })
    : new RingRedundancy(net, { protocol: protocol === 'ring-proprietary' ? 'ring-proprietary' : 'mrp', members: RING_MEMBERS, recoveryMs });
  const io = new CyclicConnection(net, { controller: plc, device: rio, periodMs, watchdogFactor, expected: { name: 'rio1', modules: ['DI8', 'DO8'] } });
  let deviceSafe = false;
  io.onChange = (c) => { if (c.deviceState === 'safe') deviceSafe = true; };
  io.start();
  net.runUntilIdle();
  net.runFor(10 * periodMs + 5);

  // The standby port: SW1 port 8 with a ring manager, the alternate port of SW3 with spanning tree.
  const standby = [{ sw: sw1, port: 8 }, { sw: sw3, port: 7 }].find((s) => s.sw.portState(s.port) === 'blocking') ?? null;
  const worstCase = simulateFailover(net, {
    linkId: 'A', protocol: protocol === 'prp-hsr' ? 'hsr' : protocol, cyclic: { periodMs, watchdogFactor }, recoveryMs,
  });

  const t0 = net.timeMs;
  const h0 = io.history.length;
  const lost0 = { ...io.stats.lost };
  let recoveredAtMs: number | null = null;
  const watch = (): void => {
    if (recoveredAtMs === null && standby && standby.sw.portState(standby.port) === 'forwarding') recoveredAtMs = net.timeMs - t0;
  };
  helper.onChange = watch;
  net.setLinkUp('A', false);
  watch();
  net.runFor(recoveryMs + SETTLE_MS);

  const after = io.history.slice(h0);
  const trip = after.find((h) => h.state === 'failed' && h.failure === 'watchdog');
  const back = trip ? after.find((h) => h.state === 'running' && h.tMs >= trip.tMs) : undefined;
  const tripped = trip !== undefined || deviceSafe;
  const lostCycles = Math.max(io.stats.lost.controller - lost0.controller, io.stats.lost.device - lost0.device);
  io.destroy();
  helper.destroy();
  return {
    input,
    watchdogMs: periodMs * watchdogFactor,
    recoveredAtMs,
    tripped,
    trippedAtMs: trip ? trip.tMs - t0 : null,
    reconnectedAtMs: back ? back.tMs - t0 : null,
    lostCycles,
    deviceSafe,
    worstCase,
    survives: !tripped && !worstCase.watchdogTripped,
  };
}

/** One finished cut test together with what the learner expected. */
export interface JudgedTest { input: CutTestInput; expectedToSurvive: boolean; survives: boolean }

/**
 * The goal of step 5: with the lesson's I/O timing (16 ms × 3), one solution that trips the
 * watchdog and one that rides through, both predicted correctly.
 */
export function protocolsUnderstood(tests: JudgedTest[]): boolean {
  const right = tests.filter((t) => t.input.periodMs === IO_PERIOD_MS && t.input.watchdogFactor === IO_WATCHDOG_FACTOR && t.expectedToSurvive === t.survives);
  return right.some((t) => t.survives) && right.some((t) => !t.survives);
}

export type CycleState = 'ok' | 'lost' | 'trip' | 'down';

/** The first `n` I/O cycles after the cut, worst case: received, lost, the one that trips the watchdog, or connection down. */
export function cycleStrip(r: CutTestResult, n: number): CycleState[] {
  const { lostCycles } = r.worstCase;
  const factor = r.input.watchdogFactor;
  return Array.from({ length: n }, (_, i): CycleState => {
    if (i >= lostCycles && lostCycles < factor) return 'ok';
    if (i < factor - 1) return 'lost';
    return i === factor - 1 ? 'trip' : 'down';
  });
}

/** Position (0…1) of a duration on the logarithmic axis from 1 ms to 100 s. */
export function logPosition(ms: number): number {
  return ms <= 1 ? 0 : Math.min(1, Math.log10(ms) / 5);
}

/** `48 ms`, `1 s`, `30 s`. */
export function formatMs(ms: number): string {
  return ms >= 1000 ? `${Math.round(ms / 100) / 10} s` : `${Math.round(ms)} ms`;
}
