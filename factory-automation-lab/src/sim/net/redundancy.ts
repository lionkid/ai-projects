/**
 * Redundancy: the spanning tree a network converges to, ring redundancy with a ring manager,
 * recovery times of the common protocols and what an interruption does to cyclic I/O.
 *
 * Nothing here exchanges protocol frames. `computeSpanningTree()` calculates the result the
 * switches would agree on; the live helpers (`SpanningTreeProtocol`, `RingRedundancy`) apply it
 * to the switches and re-apply it after every topology change, holding back the ports that take
 * over for the protocol's recovery time.
 */
import type { Mac } from './ipv4';
import type { Endpoint, Link, Network, Timer } from './network';
import { formatEndpoint, parseEndpoint } from './network';
import { Switch } from './switch';
import type { PortState } from './switch';

// ------------------------------------------------------------------------------------------
// Recovery times
// ------------------------------------------------------------------------------------------

export type RedundancyProtocol = 'stp' | 'rstp' | 'mrp' | 'ring-proprietary' | 'dlr' | 'prp' | 'hsr';

export interface RecoveryProfile {
  protocol: RedundancyProtocol;
  /** Short name, e.g. `RSTP`. */
  name: string;
  /** Where it is specified. */
  standard: string;
  /** `any`: meshed networks; `ring`: a single ring; `parallel`: two independent networks side by side. */
  topology: 'any' | 'ring' | 'parallel';
  /** Range of the interruption after a single failure, in ms. */
  minMs: number;
  maxMs: number;
  /** The value the simulation uses unless told otherwise. */
  typicalMs: number;
  /** True when `maxMs` is a limit set by the standard; false when the figures are typical values only. */
  guaranteed: boolean;
  /** Selectable maximum recovery times (MRP). */
  options?: number[];
  /** Where the figures come from (English). */
  note: string;
}

/**
 * How long traffic is interrupted when a link fails. Only the MRP classes and the zero of PRP/HSR
 * are limits from a standard; the other figures are typical values and depend on network size,
 * settings and products.
 */
export const RECOVERY_PROFILES: Record<RedundancyProtocol, RecoveryProfile> = {
  stp: {
    protocol: 'stp', name: 'STP', standard: 'IEEE 802.1D-1998', topology: 'any',
    minMs: 30000, maxMs: 50000, typicalMs: 30000, guaranteed: false,
    note: 'With the default timers a port that takes over spends 15 s listening and 15 s learning (2 × forward delay) = 30 s; when the failure is not on the switch\'s own link, the stored information must first expire (max age 20 s) = 50 s.',
  },
  rstp: {
    protocol: 'rstp', name: 'RSTP', standard: 'IEEE 802.1D-2004 (first published as 802.1w, today part of IEEE 802.1Q)', topology: 'any',
    minMs: 50, maxMs: 6000, typicalMs: 1000, guaranteed: false,
    note: 'Typical values, not guaranteed: neighbours agree by handshake, so a small network recovers well under a second after a link loss; large or meshed networks take up to a few seconds, and a failure that only shows through missing BPDUs is noticed after 3 × hello time = 6 s.',
  },
  mrp: {
    protocol: 'mrp', name: 'MRP', standard: 'IEC 62439-2', topology: 'ring',
    minMs: 10, maxMs: 500, typicalMs: 200, guaranteed: true, options: [500, 200, 30, 10],
    note: 'The maximum recovery time is a parameter of the ring: 500, 200, 30 or 10 ms. 200 ms is the usual setting (for example in PROFINET); a ring may have up to 50 nodes.',
  },
  'ring-proprietary': {
    protocol: 'ring-proprietary', name: 'Vendor ring', standard: 'vendor-specific', topology: 'ring',
    minMs: 20, maxMs: 50, typicalMs: 30, guaranteed: false,
    note: 'Ring protocols of individual switch vendors typically state 20–50 ms; the figure depends on the product and the ring size, and all switches in the ring must speak the same protocol.',
  },
  dlr: {
    protocol: 'dlr', name: 'DLR', standard: 'ODVA EtherNet/IP specification (Device Level Ring)', topology: 'ring',
    minMs: 1, maxMs: 3, typicalMs: 3, guaranteed: false,
    note: 'Typically under 3 ms for a ring of up to 50 beacon-based nodes with the default beacon interval of 400 µs.',
  },
  prp: {
    protocol: 'prp', name: 'PRP', standard: 'IEC 62439-3', topology: 'parallel',
    minMs: 0, maxMs: 0, typicalMs: 0, guaranteed: true,
    note: 'Every frame is sent over two independent networks at the same time and the receiver discards the duplicate, so the failure of one network costs no time at all.',
  },
  hsr: {
    protocol: 'hsr', name: 'HSR', standard: 'IEC 62439-3', topology: 'ring',
    minMs: 0, maxMs: 0, typicalMs: 0, guaranteed: true,
    note: 'Every frame travels both ways round the ring and the receiver discards the duplicate, so a single break costs no time at all.',
  },
};

// ------------------------------------------------------------------------------------------
// Spanning tree
// ------------------------------------------------------------------------------------------

/** Default bridge priority (IEEE 802.1D); valid values are 0…61440 in steps of 4096. */
export const DEFAULT_BRIDGE_PRIORITY = 32768;
/** Default port priority; valid values are 0…240 in steps of 16. */
export const DEFAULT_PORT_PRIORITY = 128;

/**
 * Recommended RSTP port path cost for a link speed (IEEE 802.1D-2004, Table 17-3):
 * 20 000 000 000 / speed in kbit/s, so 10 Mbit/s → 2 000 000, 100 Mbit/s → 200 000, 1 Gbit/s → 20 000.
 * (Classic STP used the short values 100, 19 and 4.)
 */
export function rstpPathCost(speedMbps: number): number {
  if (!(speedMbps > 0)) return 200000000;
  return Math.min(200000000, Math.max(1, Math.round(20000000 / speedMbps)));
}

export function isValidBridgePriority(p: number): boolean {
  return Number.isInteger(p) && p >= 0 && p <= 61440 && p % 4096 === 0;
}

export interface SpanningTreeOptions {
  /** Bridge priority per switch id (default 32768). The lowest priority wins the root election; the MAC address breaks ties. */
  priorities?: Record<string, number>;
  /** Port priority per port, keyed `'sw1:3'` (default 128). */
  portPriorities?: Record<string, number>;
  /** Path cost per port, keyed `'sw1:3'` (default: from the link speed, see `rstpPathCost`). */
  pathCosts?: Record<string, number>;
}

/**
 * - `root`: the port with the cheapest path to the root bridge (forwarding).
 * - `designated`: the port that serves its segment towards the root (forwarding).
 * - `alternate`: another way to the root, kept in reserve (blocking).
 * - `backup`: a second port of the same switch on the same segment (blocking).
 * - `disabled`: no link, or switched off.
 */
export type StpRole = 'root' | 'designated' | 'alternate' | 'backup' | 'disabled';

export interface StpPort {
  port: number;
  role: StpRole;
  state: PortState;
  /** Path cost of this port. */
  cost: number;
  linkId: string | null;
  /** True when no other spanning-tree switch is reachable through the port (an end device or nothing at all). */
  edge: boolean;
}

export interface StpBridge {
  id: string;
  priority: number;
  mac: Mac;
  /** `priority.mac`, e.g. `32768.02:00:00:00:00:05`. The lowest bridge ID becomes root. */
  bridgeId: string;
  isRoot: boolean;
  /** Device id of the root bridge this switch follows. */
  root: string;
  /** Sum of the port costs on the way to the root (0 on the root itself). */
  rootPathCost: number;
  rootPort: number | null;
  ports: StpPort[];
}

export interface SpanningTreeResult {
  /** Device id of the root bridge; `null` when there is no managed switch. */
  root: string | null;
  /** One root per island when the network is split into parts that cannot see each other. */
  roots: string[];
  bridges: Record<string, StpBridge>;
  /** The ports the protocol blocks (alternate and backup ports). */
  blocked: { device: string; port: number; linkId: string }[];
  /** False when the calculation hit its iteration cap (should not happen). */
  converged: boolean;
  iterations: number;
}

interface Vec { rootPrio: number; rootMac: string; root: string; cost: number }
interface Offer { rootPrio: number; rootMac: string; cost: number; brPrio: number; brMac: string; portId: number }

function cmp(a: number | string, b: number | string): number { return a < b ? -1 : a > b ? 1 : 0; }

/** Negative when `a` is the better (lower) priority vector. */
function cmpOffer(a: Offer, b: Offer): number {
  return cmp(a.rootPrio, b.rootPrio) || cmp(a.rootMac, b.rootMac) || cmp(a.cost, b.cost) || cmp(a.brPrio, b.brPrio) || cmp(a.brMac, b.brMac) || cmp(a.portId, b.portId);
}

/**
 * The spanning tree that the managed switches of `network` converge to, as RSTP defines it:
 * the root is the bridge with the lowest priority (then the lowest MAC address); every other
 * bridge picks as root port the port with the lowest root path cost, then the lowest sender
 * bridge ID, then the lowest sender port ID, then its own lowest port ID; on every segment the
 * best bridge is designated and all remaining ports block.
 *
 * Unmanaged switches do not take part: they pass BPDUs on, so everything behind one counts as
 * one shared segment. Call `applySpanningTree()` to put the result into effect.
 *
 * ```ts
 * const tree = computeSpanningTree(net, { priorities: { sw1: 4096 } });
 * tree.root;                 // 'sw1'
 * tree.blocked;              // [{ device: 'sw3', port: 7, linkId: 'ring3' }]
 * tree.bridges.sw2.rootPort; // 7
 * ```
 */
export function computeSpanningTree(network: Network, o: SpanningTreeOptions = {}): SpanningTreeResult {
  const bridges = network.devices.filter((d): d is Switch => d instanceof Switch && d.managed && d.powered);
  const prio = (b: Switch): number => o.priorities?.[b.id] ?? DEFAULT_BRIDGE_PRIORITY;
  for (const b of bridges) {
    if (!isValidBridgePriority(prio(b))) throw new RangeError(`bridge priority of "${b.id}" must be 0…61440 in steps of 4096, got ${prio(b)}`);
  }
  const key = (id: string, port: number): string => `${id}:${port}`;
  const portId = (id: string, port: number): number => (o.portPriorities?.[key(id, port)] ?? DEFAULT_PORT_PRIORITY) * 4096 + port;
  const costOf = (b: Switch, port: number): number => {
    const given = o.pathCosts?.[key(b.id, port)];
    if (given !== undefined) return given;
    const linkId = b.ports[port - 1].linkId;
    return rstpPathCost(linkId ? network.link(linkId)?.speedMbps ?? 100 : 100);
  };
  const byId = new Map(bridges.map((b) => [b.id, b]));

  // Segments: the bridge ports that hear each other's BPDUs (directly or through unmanaged switches).
  const segOf = new Map<string, number>();
  const segs: Endpoint[][] = [];
  for (const b of bridges) {
    for (const p of b.ports) {
      if (!b.linkUp(p.index) || segOf.has(key(b.id, p.index))) continue;
      const members: Endpoint[] = [{ device: b.id, port: p.index }];
      const seen = new Set<string>();
      const todo: Endpoint[] = [{ device: b.id, port: p.index }];
      while (todo.length) {
        const at = todo.pop()!;
        const link = network.linkAt(formatEndpoint(at));
        if (!link || !link.operational || seen.has(link.id)) continue;
        seen.add(link.id);
        const far = link.a.device === at.device && link.a.port === at.port ? link.b : link.a;
        const dev = network.device(far.device);
        if (!(dev instanceof Switch)) continue;
        if (dev.managed) { if (!members.some((m) => m.device === far.device && m.port === far.port)) members.push(far); continue; }
        for (const q of dev.ports) if (q.index !== far.port && dev.linkUp(q.index)) todo.push({ device: dev.id, port: q.index });
      }
      const n = segs.push(members) - 1;
      for (const m of members) segOf.set(key(m.device, m.port), n);
    }
  }

  // Everybody starts out believing to be root; better information spreads one hop per round.
  let vec = new Map<string, Vec>(bridges.map((b) => [b.id, { rootPrio: prio(b), rootMac: b.mac, root: b.id, cost: 0 }]));
  let rootPort = new Map<string, number | null>(bridges.map((b) => [b.id, null]));
  const maxIter = bridges.length + 3;
  let iterations = 0;
  let converged = bridges.length === 0;
  while (!converged && iterations < maxIter) {
    iterations++;
    const nextVec = new Map<string, Vec>();
    const nextPort = new Map<string, number | null>();
    let changed = false;
    for (const b of bridges) {
      let best: (Offer & { root: string; rx: number }) | null = null;
      for (const p of b.ports) {
        const s = segOf.get(key(b.id, p.index));
        if (s === undefined) continue;
        for (const m of segs[s]) {
          if (m.device === b.id) continue;
          const sender = byId.get(m.device)!;
          const v = vec.get(m.device)!;
          const offer = {
            rootPrio: v.rootPrio, rootMac: v.rootMac, root: v.root, cost: v.cost + costOf(b, p.index),
            brPrio: prio(sender), brMac: sender.mac, portId: portId(m.device, m.port), rx: portId(b.id, p.index),
          };
          if (!best || (cmpOffer(offer, best) || cmp(offer.rx, best.rx)) < 0) best = offer;
        }
      }
      const own: Vec = { rootPrio: prio(b), rootMac: b.mac, root: b.id, cost: 0 };
      const useOffer = best !== null && (cmp(best.rootPrio, own.rootPrio) || cmp(best.rootMac, own.rootMac)) < 0;
      const v: Vec = useOffer ? { rootPrio: best!.rootPrio, rootMac: best!.rootMac, root: best!.root, cost: best!.cost } : own;
      const rp = useOffer ? best!.rx % 4096 : null;
      const old = vec.get(b.id)!;
      if (old.root !== v.root || old.cost !== v.cost || rootPort.get(b.id) !== rp) changed = true;
      nextVec.set(b.id, v);
      nextPort.set(b.id, rp);
    }
    vec = nextVec;
    rootPort = nextPort;
    if (!changed) converged = true;
  }

  const result: SpanningTreeResult = { root: null, roots: [], bridges: {}, blocked: [], converged, iterations };
  for (const b of bridges) {
    const v = vec.get(b.id)!;
    const rp = rootPort.get(b.id) ?? null;
    const ports: StpPort[] = b.ports.map((p) => {
      const linkId = p.linkId;
      const s = segOf.get(key(b.id, p.index));
      const cost = costOf(b, p.index);
      if (s === undefined) return { port: p.index, role: 'disabled', state: 'disabled', cost, linkId, edge: false };
      let role: StpRole;
      if (p.index === rp) role = 'root';
      else {
        const mine: Offer = { rootPrio: v.rootPrio, rootMac: v.rootMac, cost: v.cost, brPrio: prio(b), brMac: b.mac, portId: portId(b.id, p.index) };
        role = 'designated';
        let bestOther: Offer | null = null;
        let bestOwner = '';
        for (const m of segs[s]) {
          if (m.device === b.id && m.port === p.index) continue;
          const mb = byId.get(m.device)!;
          const mv = vec.get(m.device)!;
          const other: Offer = { rootPrio: mv.rootPrio, rootMac: mv.rootMac, cost: mv.cost, brPrio: prio(mb), brMac: mb.mac, portId: portId(m.device, m.port) };
          if (!bestOther || cmpOffer(other, bestOther) < 0) { bestOther = other; bestOwner = m.device; }
        }
        if (bestOther && cmpOffer(bestOther, mine) < 0) role = bestOwner === b.id ? 'backup' : 'alternate';
      }
      const state: PortState = role === 'alternate' || role === 'backup' ? 'blocking' : 'forwarding';
      if (state === 'blocking' && linkId) result.blocked.push({ device: b.id, port: p.index, linkId });
      return { port: p.index, role, state, cost, linkId, edge: segs[s].length === 1 };
    });
    result.bridges[b.id] = {
      id: b.id, priority: prio(b), mac: b.mac, bridgeId: `${prio(b)}.${b.mac}`, isRoot: v.root === b.id,
      root: v.root, rootPathCost: v.cost, rootPort: rp, ports,
    };
    if (v.root === b.id) result.roots.push(b.id);
  }
  result.roots.sort((x, y) => cmp(result.bridges[x].priority, result.bridges[y].priority) || cmp(result.bridges[x].mac, result.bridges[y].mac));
  result.root = result.roots[0] ?? null;
  return result;
}

/** Role and state of one port in a computed tree: `stpPort(tree, 'sw3:7')`. */
export function stpPort(tree: SpanningTreeResult, ref: string): StpPort | undefined {
  const { device, port } = parseEndpoint(ref);
  return tree.bridges[device]?.ports[Number(port) - 1];
}

/**
 * Put a computed tree into effect: blocking ports stop forwarding, everything else forwards, and
 * the MAC tables are flushed as after a topology change. This is a one-off: call it again after
 * the topology changes, or use `SpanningTreeProtocol`, which does that by itself.
 */
export function applySpanningTree(network: Network, tree: SpanningTreeResult = computeSpanningTree(network)): SpanningTreeResult {
  for (const b of Object.values(tree.bridges)) {
    const sw = network.device(b.id);
    if (!(sw instanceof Switch) || !sw.managed) continue;
    for (const p of b.ports) sw.setPortState(p.port, p.state === 'blocking' ? 'blocking' : 'forwarding');
    sw.clearMacTable();
  }
  return tree;
}

/** Switch redundancy off: every port of every managed switch forwards. Loops are now live. */
export function clearRedundancy(network: Network): void {
  for (const d of network.devices) {
    if (!(d instanceof Switch) || !d.managed) continue;
    for (const p of d.ports) d.setPortState(p.index, 'forwarding');
  }
}

/**
 * One loop in the active topology, as the list of its link ids, or `null` when there is none.
 * Only switch-to-switch links whose ports both forward are followed. VLANs are not considered:
 * for a per-VLAN answer use `network.probeBroadcast(...).loop`.
 */
export function findForwardingLoop(network: Network): string[] | null {
  const forwards = (e: Endpoint): boolean => {
    const d = network.device(e.device);
    return d instanceof Switch && d.powered && (!d.managed || d.portState(e.port) === 'forwarding');
  };
  const adj = new Map<string, { link: Link; to: string }[]>();
  for (const l of network.links) {
    if (!l.operational || !forwards(l.a) || !forwards(l.b)) continue;
    if (l.a.device === l.b.device) return [l.id];
    for (const [from, to] of [[l.a.device, l.b.device], [l.b.device, l.a.device]]) {
      if (!adj.has(from)) adj.set(from, []);
      adj.get(from)!.push({ link: l, to });
    }
  }
  const seen = new Set<string>();
  for (const start of adj.keys()) {
    if (seen.has(start)) continue;
    // Iterative depth-first search; `path` holds the links from `start` to the current node.
    const stack: { node: string; via: string | null; next: number }[] = [{ node: start, via: null, next: 0 }];
    const onPath = new Map<string, number>([[start, 0]]);
    const path: string[] = [];
    seen.add(start);
    while (stack.length) {
      const top = stack[stack.length - 1];
      const edges = adj.get(top.node) ?? [];
      if (top.next >= edges.length) { stack.pop(); onPath.delete(top.node); path.pop(); continue; }
      const e = edges[top.next++];
      if (e.link.id === top.via) continue;
      const depth = onPath.get(e.to);
      if (depth !== undefined) return [...path.slice(depth), e.link.id];
      if (seen.has(e.to)) continue;
      seen.add(e.to);
      onPath.set(e.to, stack.length);
      path.push(e.link.id);
      stack.push({ node: e.to, via: e.link.id, next: 0 });
    }
  }
  return null;
}

/** Ports that are waiting to start forwarding, shared by the two live helpers below. */
class PendingUnblocks {
  private readonly timers = new Map<string, Timer>();
  constructor(private readonly network: Network) {}

  get size(): number { return this.timers.size; }
  has(key: string): boolean { return this.timers.has(key); }

  hold(key: string, delayMs: number, release: () => void): void {
    if (this.timers.has(key)) return;
    this.timers.set(key, this.network.schedule(delayMs, () => { this.timers.delete(key); release(); }));
  }

  cancel(key: string): void {
    this.timers.get(key)?.cancel();
    this.timers.delete(key);
  }

  cancelAll(): void {
    for (const t of this.timers.values()) t.cancel();
    this.timers.clear();
  }
}

export interface SpanningTreeProtocolOptions extends SpanningTreeOptions {
  /** `rstp` (default) or `stp`; decides the default recovery time. */
  protocol?: 'stp' | 'rstp';
  /** How long a port that takes over waits before it forwards, in ms (default: `RECOVERY_PROFILES[protocol].typicalMs`). */
  recoveryMs?: number;
  /** Called whenever port roles were recalculated or a waiting port started forwarding. */
  onChange?: (tree: SpanningTreeResult) => void;
}

/**
 * Spanning tree that keeps itself up to date. On creation the converged tree is applied at once.
 * After every topology change the tree is recalculated: ports that must block do so immediately
 * (a loop never forms), ports that take over start forwarding `recoveryMs` later and the MAC
 * tables are flushed at that moment. Traffic that needed the failed link is lost in between,
 * which is exactly the interruption a redundancy protocol causes.
 *
 * ```ts
 * const stp = new SpanningTreeProtocol(net, { protocol: 'rstp', priorities: { sw1: 4096 } });
 * net.setLinkUp('ring1', false);      // the blocked port will take over
 * stp.converging;                     // true
 * net.runUntilIdle();                 // … one recovery time later
 * stp.converging;                     // false
 * ```
 */
export class SpanningTreeProtocol {
  protocol: 'stp' | 'rstp';
  recoveryMs: number;
  /** The tree as last calculated. */
  tree: SpanningTreeResult;
  /** Simulated time of the last recalculation that changed a port state. */
  lastChangeMs = 0;
  /** How many times a waiting port has taken over so far. */
  recoveries = 0;
  onChange: ((tree: SpanningTreeResult) => void) | null;

  private readonly opts: SpanningTreeOptions;
  private readonly pending: PendingUnblocks;
  private unsubscribe: (() => void) | null;
  private on = true;

  constructor(readonly network: Network, o: SpanningTreeProtocolOptions = {}) {
    this.protocol = o.protocol ?? 'rstp';
    this.recoveryMs = o.recoveryMs ?? RECOVERY_PROFILES[this.protocol].typicalMs;
    this.opts = { priorities: { ...o.priorities }, portPriorities: { ...o.portPriorities }, pathCosts: { ...o.pathCosts } };
    this.onChange = o.onChange ?? null;
    this.pending = new PendingUnblocks(network);
    this.tree = computeSpanningTree(network, this.opts);
    this.update(true);
    this.unsubscribe = network.onTopologyChange(() => { if (this.on) this.update(false); });
  }

  /** True while at least one port is still waiting to start forwarding. */
  get converging(): boolean { return this.pending.size > 0; }

  get enabled(): boolean { return this.on; }
  /** Switching the protocol off makes every port forward (loops become live); switching it on applies the tree at once. */
  set enabled(on: boolean) {
    if (on === this.on) return;
    this.on = on;
    this.pending.cancelAll();
    if (on) this.update(true);
    else { clearRedundancy(this.network); this.onChange?.(this.tree); }
  }

  /** Bridge priority of a switch as configured here. */
  priority(switchId: string): number {
    return this.opts.priorities?.[switchId] ?? DEFAULT_BRIDGE_PRIORITY;
  }

  /** Change a bridge priority (0…61440 in steps of 4096) and recalculate. */
  setPriority(switchId: string, priority: number): void {
    if (!isValidBridgePriority(priority)) throw new RangeError(`bridge priority must be 0…61440 in steps of 4096, got ${priority}`);
    this.opts.priorities = { ...this.opts.priorities, [switchId]: priority };
    if (this.on) this.update(false);
  }

  /** Recalculate now. With `immediate`, waiting ports forward at once (as if the recovery time had passed). */
  reconverge(immediate = false): SpanningTreeResult {
    if (this.on) this.update(immediate);
    return this.tree;
  }

  /** Stop following topology changes. Port states stay as they are. */
  destroy(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.pending.cancelAll();
  }

  private update(immediate: boolean): void {
    const net = this.network;
    this.tree = computeSpanningTree(net, this.opts);
    let changed = false;
    let released = false;
    for (const b of Object.values(this.tree.bridges)) {
      const sw = net.device(b.id) as Switch;
      for (const p of b.ports) {
        const k = `${b.id}:${p.port}`;
        if (p.state === 'blocking') {
          this.pending.cancel(k);
          // Paths change when a port starts blocking too (a repaired link took over): flush as well.
          if (sw.portState(p.port) !== 'blocking') { sw.setPortState(p.port, 'blocking'); changed = true; released = true; }
        } else if (p.state === 'disabled') {
          // A dead port forwards again as soon as its link returns; whatever must block then is blocked first.
          this.pending.cancel(k);
          sw.setPortState(p.port, 'forwarding');
        } else if (sw.portState(p.port) === 'blocking') {
          changed = true;
          if (immediate || this.recoveryMs <= 0) { this.pending.cancel(k); sw.setPortState(p.port, 'forwarding'); released = true; }
          else this.pending.hold(k, this.recoveryMs, () => this.release(sw, p.port));
        }
      }
    }
    if (released) this.flush();
    if (changed) this.lastChangeMs = net.timeMs;
    this.onChange?.(this.tree);
  }

  private release(sw: Switch, port: number): void {
    if (!this.on) return;
    sw.setPortState(port, 'forwarding');
    this.recoveries++;
    this.flush();
    this.onChange?.(this.tree);
  }

  /** Topology change: every switch forgets where the addresses were. */
  private flush(): void {
    for (const id of Object.keys(this.tree.bridges)) (this.network.device(id) as Switch | undefined)?.clearMacTable();
  }
}

// ------------------------------------------------------------------------------------------
// Ring redundancy
// ------------------------------------------------------------------------------------------

export interface RingMember {
  /** `manager`: the ring manager (MRP: MRM) that blocks one of its ring ports; `client`: every other member (MRC). */
  role: 'manager' | 'client';
  /** The two ring ports. The manager blocks the second one while the ring is closed. */
  ports: [number, number];
}

/** Ring configuration: one entry per switch in the ring, keyed by switch id. */
export type RingMembers = Record<string, RingMember>;

export type RingIssueCode =
  | 'too-few-members' | 'no-manager' | 'multiple-managers'
  | 'unknown-switch' | 'not-managed' | 'invalid-port'
  | 'port-not-connected' | 'port-leaves-ring' | 'not-one-ring';

export interface RingIssue {
  code: RingIssueCode;
  device?: string;
  port?: number;
  /** English explanation. */
  detail: string;
}

export interface RingStatus {
  /** Configuration and cabling form exactly one ring with exactly one manager. */
  valid: boolean;
  issues: RingIssue[];
  /** Every ring link is up: the ring is closed, so one port has to block. */
  closed: boolean;
  /** Switch ids in ring order, starting at the manager (empty when the ring cannot be walked). */
  order: string[];
  /** Ids of the ring links, in the same order. */
  links: string[];
  /** Ring links that are currently down. */
  brokenLinks: string[];
}

/**
 * Check a ring configuration against the cabling: every member needs two ring ports, each
 * cabled to a ring port of another member, all members must form one single ring, and exactly
 * one of them must be the manager. Cables that are merely unplugged (`setLinkUp(id, false)`)
 * still count as cabling.
 */
export function validateRing(network: Network, members: RingMembers): RingIssue[] {
  return ringStatus(network, members).issues;
}

/** Validation result plus the present state of the ring. */
export function ringStatus(network: Network, members: RingMembers): RingStatus {
  const issues: RingIssue[] = [];
  const ids = Object.keys(members);
  if (ids.length < 2) issues.push({ code: 'too-few-members', detail: `a ring needs at least 2 switches, got ${ids.length}` });
  const managers = ids.filter((id) => members[id].role === 'manager');
  if (managers.length === 0) issues.push({ code: 'no-manager', detail: 'no switch is ring manager: nothing blocks a port, so the closed ring is a loop' });
  if (managers.length > 1) issues.push({ code: 'multiple-managers', detail: `${managers.join(', ')} are all ring managers: each blocks a port and part of the ring is cut off` });

  const isRingPort = (e: Endpoint): boolean => !!members[e.device] && members[e.device].ports.includes(e.port);
  let wiringOk = true;
  for (const id of ids) {
    const dev = network.device(id);
    if (!(dev instanceof Switch)) { issues.push({ code: 'unknown-switch', device: id, detail: `"${id}" is not a switch in this network` }); wiringOk = false; continue; }
    if (!dev.managed) { issues.push({ code: 'not-managed', device: id, detail: `${dev.name} is an unmanaged switch and cannot take part in ring redundancy` }); wiringOk = false; continue; }
    const [p1, p2] = members[id].ports;
    const inRange = (p: number): boolean => Number.isInteger(p) && p >= 1 && p <= dev.ports.length;
    if (!inRange(p1) || !inRange(p2) || p1 === p2) {
      issues.push({ code: 'invalid-port', device: id, detail: `${dev.name} needs two different ring ports between 1 and ${dev.ports.length}, got ${p1} and ${p2}` });
      wiringOk = false;
      continue;
    }
    for (const p of [p1, p2]) {
      const far = network.peerOf(`${id}:${p}`);
      if (!far) { issues.push({ code: 'port-not-connected', device: id, port: p, detail: `ring port ${p} of ${dev.name} has no cable` }); wiringOk = false; continue; }
      if (far.device === id || !isRingPort(far)) {
        issues.push({ code: 'port-leaves-ring', device: id, port: p, detail: `ring port ${p} of ${dev.name} is cabled to ${formatEndpoint(far)}, which is not a ring port of another ring member` });
        wiringOk = false;
      }
    }
  }

  const status: RingStatus = { valid: false, issues, closed: false, order: [], links: [], brokenLinks: [] };
  if (!wiringOk || ids.length < 2) return status;

  // Walk round the ring: out of the first ring port, in at the neighbour, out of its other ring port, …
  const start = managers[0] ?? ids[0];
  let at = start;
  let out = members[start].ports[0];
  for (let i = 0; i <= ids.length; i++) {
    const link = network.linkAt(`${at}:${out}`)!;
    const far = network.peerOf(`${at}:${out}`)!;
    status.order.push(at);
    status.links.push(link.id);
    if (!link.operational) status.brokenLinks.push(link.id);
    const next = members[far.device].ports;
    at = far.device;
    out = next[0] === far.port ? next[1] : next[0];
    if (at === start) break;
  }
  if (at !== start || status.order.length !== ids.length) {
    issues.push({ code: 'not-one-ring', detail: `the ring ports form ${at === start ? 'more than one ring' : 'no closed ring'}: walking from ${start} visits ${status.order.length} of ${ids.length} members` });
    status.order = []; status.links = []; status.brokenLinks = [];
    return status;
  }
  status.valid = issues.length === 0;
  status.closed = status.brokenLinks.length === 0;
  return status;
}

export interface RingOptions {
  members: RingMembers;
  /** Decides the default recovery time (default `mrp`: 200 ms). */
  protocol?: 'mrp' | 'ring-proprietary' | 'dlr';
  /** Time the manager needs to open its blocked port after a failure, in ms. */
  recoveryMs?: number;
  /** Called after every re-evaluation and when a waiting port starts forwarding. */
  onChange?: (ring: RingRedundancy) => void;
}

/**
 * Ring redundancy as MRP and the vendor rings do it. While the ring is closed, the manager
 * blocks its second ring port so that the ring is a line for ordinary traffic. When a ring link
 * fails, the manager opens that port `recoveryMs` later and all members flush their MAC tables;
 * when the link returns, the manager blocks again at once.
 *
 * A wrong configuration behaves as it would on real switches: without a manager nothing blocks
 * (a broadcast then circulates for ever), with two managers two ports block and the stretch
 * between them is cut off. `status.issues` says what is wrong.
 *
 * ```ts
 * const ring = new RingRedundancy(net, { members: {
 *   sw1: { role: 'manager', ports: [7, 8] }, sw2: { role: 'client', ports: [7, 8] }, sw3: { role: 'client', ports: [7, 8] },
 * } });
 * ring.blocked;                   // [{ device: 'sw1', port: 8 }]
 * net.setLinkUp('ring2', false);
 * net.runUntilIdle();             // 200 ms later
 * ring.blocked;                   // []
 * ```
 */
export class RingRedundancy {
  readonly protocol: 'mrp' | 'ring-proprietary' | 'dlr';
  recoveryMs: number;
  /** Validation and state as of the last topology change. */
  status: RingStatus;
  /** How many times the manager has opened its port after a failure. */
  recoveries = 0;
  /** Simulated time at which the ring was last found open / at which the manager's port took over. */
  lastFailureMs: number | null = null;
  lastRecoveredMs: number | null = null;
  onChange: ((ring: RingRedundancy) => void) | null;

  private membersCfg: RingMembers;
  private readonly pending: PendingUnblocks;
  private unsubscribe: (() => void) | null;
  private on = true;

  constructor(readonly network: Network, o: RingOptions) {
    this.protocol = o.protocol ?? 'mrp';
    this.recoveryMs = o.recoveryMs ?? RECOVERY_PROFILES[this.protocol].typicalMs;
    this.membersCfg = copyMembers(o.members);
    this.onChange = o.onChange ?? null;
    this.pending = new PendingUnblocks(network);
    this.status = ringStatus(network, this.membersCfg);
    this.update(true);
    this.unsubscribe = network.onTopologyChange(() => { if (this.on) this.update(false); });
  }

  get members(): RingMembers { return copyMembers(this.membersCfg); }

  /** Replace the configuration (roles, ring ports) and apply it at once. */
  setMembers(members: RingMembers): void {
    // Ports that are no longer ring ports must not stay blocked.
    this.pending.cancelAll();
    for (const [id, m] of Object.entries(this.membersCfg)) {
      const sw = this.network.device(id);
      if (sw instanceof Switch && sw.managed) for (const p of m.ports) if (p >= 1 && p <= sw.ports.length) sw.setPortState(p, 'forwarding');
    }
    this.membersCfg = copyMembers(members);
    if (this.on) this.update(true);
  }

  /** True while a manager port is waiting to open after a failure. */
  get recovering(): boolean { return this.pending.size > 0; }

  /** Ring ports that are blocking right now. */
  get blocked(): Endpoint[] {
    const out: Endpoint[] = [];
    for (const [id, m] of Object.entries(this.membersCfg)) {
      const sw = this.network.device(id);
      if (!(sw instanceof Switch)) continue;
      for (const p of m.ports) if (p >= 1 && p <= sw.ports.length && sw.portState(p) === 'blocking') out.push({ device: id, port: p });
    }
    return out;
  }

  get enabled(): boolean { return this.on; }
  /** Switching ring redundancy off opens every ring port: the closed ring becomes a loop. */
  set enabled(on: boolean) {
    if (on === this.on) return;
    this.on = on;
    this.pending.cancelAll();
    if (on) { this.update(true); return; }
    for (const [id, m] of Object.entries(this.membersCfg)) {
      const sw = this.network.device(id);
      if (sw instanceof Switch && sw.managed) for (const p of m.ports) if (p >= 1 && p <= sw.ports.length) sw.setPortState(p, 'forwarding');
    }
    this.onChange?.(this);
  }

  /** Stop following topology changes. Port states stay as they are. */
  destroy(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.pending.cancelAll();
  }

  /** Does a test frame sent out of the manager's first ring port come back on the second one? */
  private seesClosedRing(manager: string): boolean {
    const m = this.membersCfg;
    let at = manager;
    let out = m[manager].ports[0];
    const visited = new Set<string>();
    for (;;) {
      if (visited.has(at)) return false;
      visited.add(at);
      const dev = this.network.device(at);
      if (!(dev instanceof Switch) || out < 1 || out > dev.ports.length) return false;
      const link = this.network.linkAt(`${at}:${out}`);
      if (!link || !link.operational) return false;
      const far = link.a.device === at && link.a.port === out ? link.b : link.a;
      const next = m[far.device];
      if (!next || !next.ports.includes(far.port)) return false;
      if (far.device === manager) return far.port === m[manager].ports[1];
      at = far.device;
      out = next.ports[0] === far.port ? next.ports[1] : next.ports[0];
    }
  }

  private update(immediate: boolean): void {
    const net = this.network;
    const wasClosed = this.status.closed;
    this.status = ringStatus(net, this.membersCfg);
    if (wasClosed && !this.status.closed) this.lastFailureMs = net.timeMs;
    let released = false;
    for (const [id, m] of Object.entries(this.membersCfg)) {
      const sw = net.device(id);
      if (!(sw instanceof Switch) || !sw.managed) continue;
      const [p1, p2] = m.ports;
      if (![p1, p2].every((p) => Number.isInteger(p) && p >= 1 && p <= sw.ports.length) || p1 === p2) continue;
      sw.setPortState(p1, 'forwarding');
      const k = `${id}:${p2}`;
      if (m.role === 'manager' && this.seesClosedRing(id)) {
        this.pending.cancel(k);
        // Closing the ring changes the paths as well, so the members flush here too.
        if (sw.portState(p2) !== 'blocking') { sw.setPortState(p2, 'blocking'); released = true; }
      } else if (sw.portState(p2) === 'blocking') {
        if (immediate || this.recoveryMs <= 0 || m.role !== 'manager') { this.pending.cancel(k); sw.setPortState(p2, 'forwarding'); released = true; }
        else this.pending.hold(k, this.recoveryMs, () => this.release(sw, p2));
      } else if (!sw.linkUp(p2)) {
        // The manager's own second ring port is the one that failed: nothing to open later.
        this.pending.cancel(k);
        sw.setPortState(p2, 'forwarding');
      }
    }
    if (released) this.flush();
    this.onChange?.(this);
  }

  private release(sw: Switch, port: number): void {
    if (!this.on) return;
    sw.setPortState(port, 'forwarding');
    this.recoveries++;
    this.lastRecoveredMs = this.network.timeMs;
    this.flush();
    this.onChange?.(this);
  }

  /** The manager tells every member that the topology changed: all forget their learned addresses. */
  private flush(): void {
    for (const id of Object.keys(this.membersCfg)) {
      const sw = this.network.device(id);
      if (sw instanceof Switch) sw.clearMacTable();
    }
  }
}

function copyMembers(m: RingMembers): RingMembers {
  const out: RingMembers = {};
  for (const [id, v] of Object.entries(m)) out[id] = { role: v.role, ports: [v.ports[0], v.ports[1]] };
  return out;
}

// ------------------------------------------------------------------------------------------
// Failover and cyclic I/O
// ------------------------------------------------------------------------------------------

export interface FailoverOptions {
  /** The link that fails. */
  linkId: string;
  /** Redundancy protocol in use, or `'none'`. */
  protocol: RedundancyProtocol | 'none';
  /** The cyclic I/O relationship that has to survive. */
  cyclic: { periodMs: number; watchdogFactor: number };
  /** Recovery time to assume instead of the protocol's typical value (e.g. an MRP class: 500, 200, 30 or 10). */
  recoveryMs?: number;
}

export interface FailoverResult {
  /** False when no other path exists or no redundancy protocol runs: what used the link stays cut off. */
  recovered: boolean;
  /** True when the link carried no traffic before it failed (one of its ports was blocked): nothing is interrupted. */
  standby: boolean;
  /** Length of the interruption in ms (`Infinity` when not recovered). */
  recoveryMs: number;
  /** Cyclic frames lost in a row, worst case (`Infinity` when not recovered). */
  lostCycles: number;
  /** Watchdog time of the cyclic connection: `periodMs × watchdogFactor`. */
  watchdogMs: number;
  /** True when the consumer declares the connection failed: `lostCycles ≥ watchdogFactor`. */
  watchdogTripped: boolean;
  /** Smallest watchdog factor that rides through the interruption at this period (`Infinity` when not recovered). */
  minWatchdogFactor: number;
}

/**
 * What happens to a cyclic I/O connection when `linkId` fails? A calculation on the present
 * topology (nothing is changed and no time passes):
 *
 * - the link was on standby (blocked): no interruption;
 * - no other path between its two ends, or no redundancy: no recovery;
 * - otherwise traffic stops for the protocol's recovery time. During it `ceil(recoveryMs / periodMs)`
 *   cycles are lost, and the watchdog trips when that reaches the watchdog factor.
 *
 * ```ts
 * simulateFailover(net, { linkId: 'ring2', protocol: 'mrp', cyclic: { periodMs: 8, watchdogFactor: 3 } });
 * // { recovered: true, standby: false, recoveryMs: 200, lostCycles: 25, watchdogMs: 24, watchdogTripped: true, minWatchdogFactor: 26 }
 * ```
 */
export function simulateFailover(network: Network, o: FailoverOptions): FailoverResult {
  const link = network.link(o.linkId);
  if (!link) throw new Error(`unknown link "${o.linkId}"`);
  const { periodMs, watchdogFactor } = o.cyclic;
  if (!(periodMs > 0)) throw new RangeError(`cyclic.periodMs must be positive, got ${periodMs}`);
  if (!Number.isInteger(watchdogFactor) || watchdogFactor < 1) throw new RangeError(`cyclic.watchdogFactor must be a whole number ≥ 1, got ${watchdogFactor}`);
  const watchdogMs = periodMs * watchdogFactor;
  const result = (recoveryMs: number, standby: boolean): FailoverResult => {
    const recovered = Number.isFinite(recoveryMs);
    // The small subtraction keeps float noise such as 0.30000000000000004 / 0.1 from adding a cycle.
    const lostCycles = !recovered ? Infinity : recoveryMs <= 0 ? 0 : Math.ceil(recoveryMs / periodMs - 1e-9);
    return { recovered, standby, recoveryMs, lostCycles, watchdogMs, watchdogTripped: lostCycles >= watchdogFactor, minWatchdogFactor: lostCycles + 1 };
  };

  const blockedEnd = [link.a, link.b].some((e) => {
    const d = network.device(e.device);
    return d instanceof Switch && d.managed && d.portState(e.port) === 'blocking';
  });
  if (!link.operational || blockedEnd) return result(0, true);
  if (o.protocol === 'none' || !hasOtherPath(network, link)) return result(Infinity, false);
  return result(Math.max(0, o.recoveryMs ?? RECOVERY_PROFILES[o.protocol].typicalMs), false);
}

/** Is there a way from one end of `link` to the other that uses only other live links and passes only through switches? */
function hasOtherPath(network: Network, link: Link): boolean {
  const isSwitch = (id: string): boolean => network.device(id) instanceof Switch;
  if (!isSwitch(link.a.device) || !isSwitch(link.b.device)) return false;
  if (link.a.device === link.b.device) return true;
  const seen = new Set<string>([link.a.device]);
  const todo = [link.a.device];
  while (todo.length) {
    const at = todo.pop()!;
    for (const l of network.links) {
      if (l.id === link.id || !l.operational) continue;
      const to = l.a.device === at ? l.b.device : l.b.device === at ? l.a.device : null;
      if (to === null || seen.has(to) || !isSwitch(to)) continue;
      if (to === link.b.device) return true;
      seen.add(to);
      todo.push(to);
    }
  }
  return false;
}
