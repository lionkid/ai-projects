/**
 * Router with an optional stateful firewall and NAT: the box between the machine network and
 * the rest of the plant.
 */
import type { HostConfigIssue, Mac } from './ipv4';
import { broadcastOf, cidrContains, formatIp, maskToPrefix, networkOf, parseCidr, parseIp, sameSubnet, validateHostConfig } from './ipv4';
import { IpNode } from './host';
import type { IpInterface } from './host';
import type { Frame, IcmpUnreachableCode, IpProto, Ipv4Packet } from './network';

export interface RouterInterfaceConfig {
  /** Interface name, also usable as the port in `connect('r1:lan', …)`. */
  name: string;
  ip: string;
  mask: string;
  mac?: Mac;
}

export interface StaticRoute {
  /** Destination block, e.g. `10.20.0.0/24`, or `0.0.0.0/0` for the default route. */
  dst: string;
  /** Address of the next router; it must be in a directly connected subnet. */
  via: string;
}

export interface RouteEntry {
  dst: string;
  /** Next-hop address, or '' for a directly connected network. */
  via: string;
  /** Outgoing interface name ('' when the next hop cannot be reached). */
  iface: string;
  kind: 'connected' | 'static';
  /** False when the interface is down or the next hop is not on a connected subnet. */
  usable: boolean;
}

export type FirewallAction = 'allow' | 'deny';

export interface FirewallRule {
  action: FirewallAction;
  /** Source block (`192.168.10.0/24`), a single address, or `'any'`. */
  src: string;
  /** Destination block, a single address, or `'any'`. */
  dst: string;
  proto: 'any' | 'icmp' | 'tcp' | 'udp';
  /** Destination port or inclusive range; only TCP and UDP packets can match a rule that has one. */
  dport?: number | [number, number];
  comment?: string;
}

export interface FirewallRuleState extends FirewallRule {
  /** New connections this rule decided since the counters were last reset. */
  hits: number;
}

/** The part of a packet that firewall rules look at. */
export interface PacketLike {
  src: string;
  dst: string;
  proto: IpProto;
  dport?: number;
}

export interface FirewallVerdict {
  action: FirewallAction;
  /** Index of the deciding rule in the list, or `'default'` when no rule matched. */
  ruleIndex: number | 'default';
  /** The deciding rule (absent for the default policy). */
  rule?: FirewallRule;
}

export interface FirewallLogEntry {
  tMs: number;
  src: string;
  dst: string;
  proto: IpProto;
  sport?: number;
  dport?: number;
  /** The rule that denied the packet, or `'default'` for the default policy. */
  ruleIndex: number | 'default';
  /** Interface the packet came in on and the one it would have left from. */
  inIf: string;
  outIf: string;
}

export type NatRule =
  /**
   * 1:1 NAT. `inside` and `outside` are single addresses or blocks of the same size: the inside
   * address appears on the outside as the corresponding outside address, in both directions.
   * The router answers ARP for the outside addresses.
   */
  | { type: 'static'; inside: string; outside: string; comment?: string }
  /** Port forwarding: traffic to the router's own address (or `outsideIp`) on `outsidePort` goes to `toIp:toPort`. */
  | { type: 'port-forward'; proto: 'tcp' | 'udp'; outsidePort: number; toIp: string; toPort?: number; outsideIp?: string; comment?: string }
  /** Source NAT: everything leaving through `outIf` appears to come from the router's address on that interface. */
  | { type: 'masquerade'; outIf: string; comment?: string };

export interface RouterOptions {
  id: string;
  name?: string;
  interfaces: RouterInterfaceConfig[];
  routes?: StaticRoute[];
  firewall?: { defaultPolicy?: FirewallAction; rules?: FirewallRule[] };
  nat?: NatRule[];
}

/** A tracked connection as shown by `router.connections()`. */
export interface ConnectionEntry {
  proto: IpProto;
  /** As the first packet arrived. For ICMP echo the "ports" are the echo identifier. */
  src: string; sport: number; dst: string; dport: number;
  /** As it was forwarded (differs from the above when NAT applies). */
  natSrc: string; natSport: number; natDst: string; natDport: number;
  /** Seconds since the last packet. */
  idleS: number;
}

interface Addr { ip: string; port: number }
interface Conn { proto: IpProto; a: Addr; b: Addr; ta: Addr; tb: Addr; lastMs: number }

const key = (proto: IpProto, s: Addr, d: Addr): string => `${proto}|${s.ip}:${s.port}>${d.ip}:${d.port}`;

/** Why a rule is not acceptable (English), or `null` when it is fine. */
export function checkFirewallRule(rule: FirewallRule): string | null {
  for (const side of ['src', 'dst'] as const) {
    if (rule[side] !== 'any' && !parseCidr(rule[side])) return `${side} "${rule[side]}" is neither 'any' nor an address or CIDR block`;
  }
  if (rule.dport !== undefined) {
    const [from, to] = Array.isArray(rule.dport) ? rule.dport : [rule.dport, rule.dport];
    const ok = (n: number): boolean => Number.isInteger(n) && n >= 1 && n <= 65535;
    if (!ok(from) || !ok(to) || from > to) return `dport ${JSON.stringify(rule.dport)} is not a port (1…65535) or an ascending range`;
    if (rule.proto === 'icmp') return 'ICMP has no ports: remove dport or change proto';
  }
  return null;
}

/** True when the rule applies to the packet. */
export function ruleMatches(rule: FirewallRule, p: PacketLike): boolean {
  if (rule.proto !== 'any' && rule.proto !== p.proto) return false;
  if (rule.src !== 'any' && !cidrContains(rule.src, p.src)) return false;
  if (rule.dst !== 'any' && !cidrContains(rule.dst, p.dst)) return false;
  if (rule.dport !== undefined) {
    if (p.proto === 'icmp' || p.dport === undefined) return false;
    const [from, to] = Array.isArray(rule.dport) ? rule.dport : [rule.dport, rule.dport];
    if (p.dport < from || p.dport > to) return false;
  }
  return true;
}

/** First-match evaluation of an ordered rule list; the default policy decides when nothing matches. */
export function evaluateRules(rules: readonly FirewallRule[], defaultPolicy: FirewallAction, p: PacketLike): FirewallVerdict {
  for (let i = 0; i < rules.length; i++) if (ruleMatches(rules[i], p)) return { action: rules[i].action, ruleIndex: i, rule: rules[i] };
  return { action: defaultPolicy, ruleIndex: 'default' };
}

/** Map an address from one block to the block of the same size it corresponds to. */
function mapAddress(ip: string, from: string, to: string): string {
  const f = parseCidr(from)!;
  const t = parseCidr(to)!;
  return formatIp((parseIp(t.network)! + (parseIp(ip)! - parseIp(f.network)!)) >>> 0);
}

/**
 * ```ts
 * const r1 = net.addDevice(new Router({ id: 'r1', interfaces: [
 *   { name: 'ot', ip: '192.168.10.1', mask: '255.255.255.0' },
 *   { name: 'it', ip: '10.20.0.1', mask: '255.255.255.0' },
 * ] }));
 * net.connect('sw1:8', 'r1:ot');
 * r1.setFirewall({ defaultPolicy: 'deny', rules: [
 *   { action: 'allow', src: '10.20.0.50', dst: '192.168.10.10', proto: 'tcp', dport: 502, comment: 'MES reads the PLC' },
 * ] });
 * r1.evaluate({ src: '10.20.0.101', dst: '192.168.10.10', proto: 'tcp', dport: 502 });   // { action: 'deny', ruleIndex: 'default' }
 * ```
 */
export class Router extends IpNode {
  readonly type = 'router' as const;
  /** Ordered rule list for forwarded traffic. Change it with `setFirewall()`, `addRule()`, `removeRule()`. */
  readonly firewall: { defaultPolicy: FirewallAction; rules: FirewallRuleState[]; defaultHits: number; log: FirewallLogEntry[] } =
    { defaultPolicy: 'allow', rules: [], defaultHits: 0, log: [] };
  /**
   * Idle time after which a tracked connection is forgotten, in ms. Real firewalls use different
   * values per protocol and state (seconds for UDP, hours for established TCP); one value keeps
   * the model simple.
   */
  connTimeoutMs = 60000;

  private staticRoutes: StaticRoute[] = [];
  private natList: NatRule[] = [];
  private readonly fwd = new Map<string, Conn>();
  private readonly rev = new Map<string, Conn>();
  private readonly xlat = new Map<string, Conn>();
  private nextNatPort = 20000;

  constructor(o: RouterOptions) {
    super(o.id, o.name);
    if (!o.interfaces.length) throw new Error(`router "${o.id}" needs at least one interface`);
    for (const c of o.interfaces) this.addInterface(c);
    if (o.routes) this.setRoutes(o.routes);
    if (o.firewall) this.setFirewall(o.firewall);
    if (o.nat) this.setNat(o.nat);
  }

  // ---------------------------------------------------------------- configuration

  /** Change the address of an interface. Malformed values are rejected (see `Host.configure`). */
  configure(iface: number | string, cfg: { ip?: string; mask?: string }): HostConfigIssue[] {
    const ifc = this.iface(iface);
    const ip = (cfg.ip ?? ifc.ip).trim();
    const mask = (cfg.mask ?? ifc.mask).trim();
    const issues = validateHostConfig(ip, mask);
    if (issues.some((i) => i.code === 'invalid-ip' || i.code === 'invalid-mask')) return issues;
    if (ip !== ifc.ip || mask !== ifc.mask) {
      ifc.ip = ip; ifc.mask = mask;
      this.clearArp();
      this.ipConflict = null;
      if (this.network && this.powered && this.linkUp(ifc.port)) this.announce(ifc.port);
    }
    return issues;
  }

  setRoutes(routes: StaticRoute[]): void {
    for (const r of routes) this.checkRoute(r);
    this.staticRoutes = routes.map((r) => ({ ...r }));
  }

  /** Add a static route; a route to the same destination is replaced. */
  addRoute(route: StaticRoute): void {
    this.checkRoute(route);
    const dst = this.normalDst(route.dst);
    this.staticRoutes = this.staticRoutes.filter((r) => this.normalDst(r.dst) !== dst);
    this.staticRoutes.push({ ...route });
  }

  removeRoute(dst: string): void {
    const d = this.normalDst(dst);
    this.staticRoutes = this.staticRoutes.filter((r) => this.normalDst(r.dst) !== d);
  }

  private normalDst(dst: string): string {
    const c = parseCidr(dst);
    return c ? `${c.network}/${c.prefix}` : dst;
  }

  private checkRoute(r: StaticRoute): void {
    if (!parseCidr(r.dst)) throw new Error(`route: "${r.dst}" is not a CIDR block`);
    if (parseIp(r.via) === null) throw new Error(`route: next hop "${r.via}" is not an IPv4 address`);
  }

  /** The routing table: connected networks first, then static routes. */
  routes(): RouteEntry[] {
    const out: RouteEntry[] = [];
    for (const ifc of this.interfaces) {
      if (!ifc.configured) continue;
      out.push({ dst: `${networkOf(ifc.ip, ifc.mask)}/${maskToPrefix(ifc.mask)}`, via: '', iface: ifc.name, kind: 'connected', usable: this.linkUp(ifc.port) });
    }
    for (const r of this.staticRoutes) {
      const ifc = this.interfaceFor(r.via);
      out.push({ dst: this.normalDst(r.dst), via: r.via, iface: ifc?.name ?? '', kind: 'static', usable: !!ifc });
    }
    return out;
  }

  /** Replace the firewall configuration. Hit counters and the drop log start from zero. */
  setFirewall(fw: { defaultPolicy?: FirewallAction; rules?: FirewallRule[] }): void {
    for (const r of fw.rules ?? []) { const bad = checkFirewallRule(r); if (bad) throw new Error(`firewall rule: ${bad}`); }
    if (fw.defaultPolicy) this.firewall.defaultPolicy = fw.defaultPolicy;
    if (fw.rules) this.firewall.rules = fw.rules.map((r) => ({ ...r, hits: 0 }));
    this.resetHits();
    this.firewall.log.length = 0;
    this.flushConnections();
  }

  /** Insert a rule at `index` (default: at the end). Order matters: the first matching rule decides. */
  addRule(rule: FirewallRule, index = this.firewall.rules.length): void {
    const bad = checkFirewallRule(rule);
    if (bad) throw new Error(`firewall rule: ${bad}`);
    this.firewall.rules.splice(Math.max(0, Math.min(index, this.firewall.rules.length)), 0, { ...rule, hits: 0 });
    this.flushConnections();
  }

  removeRule(index: number): void {
    if (index >= 0 && index < this.firewall.rules.length) this.firewall.rules.splice(index, 1);
    this.flushConnections();
  }

  /**
   * Which rule would decide a packet? Nothing is sent and no counter moves, so a rule-table UI
   * can use it for "test this connection" buttons. Addresses are taken as the firewall sees
   * them: the original source and the destination after destination NAT.
   */
  evaluate(p: PacketLike): FirewallVerdict {
    return evaluateRules(this.firewall.rules, this.firewall.defaultPolicy, p);
  }

  /** Set all hit counters (rules and default policy) back to zero. */
  resetHits(): void {
    for (const r of this.firewall.rules) r.hits = 0;
    this.firewall.defaultHits = 0;
  }

  /** Empty the log of denied packets. */
  clearFirewallLog(): void {
    this.firewall.log.length = 0;
  }

  /** Replace the NAT rules. */
  setNat(rules: NatRule[]): void {
    for (const r of rules) {
      if (r.type === 'static') {
        const i = parseCidr(r.inside), o = parseCidr(r.outside);
        if (!i || !o) throw new Error(`NAT: "${r.inside}" / "${r.outside}" must be addresses or CIDR blocks`);
        if (i.prefix !== o.prefix) throw new Error(`NAT: inside ${r.inside} and outside ${r.outside} must be the same size`);
      } else if (r.type === 'port-forward') {
        if (parseIp(r.toIp) === null) throw new Error(`NAT: "${r.toIp}" is not an IPv4 address`);
        if (r.outsideIp !== undefined && parseIp(r.outsideIp) === null) throw new Error(`NAT: "${r.outsideIp}" is not an IPv4 address`);
      } else if (!this.ports.some((p) => p.name === r.outIf)) {
        throw new Error(`NAT: router "${this.id}" has no interface "${r.outIf}"`);
      }
    }
    this.natList = rules.map((r) => ({ ...r }));
    this.flushConnections();
  }

  get nat(): NatRule[] { return this.natList.map((r) => ({ ...r })); }

  /** Tracked connections (stateful firewall and NAT table). */
  connections(): ConnectionEntry[] {
    const now = this.network?.timeMs ?? 0;
    const out: ConnectionEntry[] = [];
    for (const c of this.fwd.values()) {
      if (now - c.lastMs > this.connTimeoutMs) continue;
      out.push({ proto: c.proto, src: c.a.ip, sport: c.a.port, dst: c.b.ip, dport: c.b.port, natSrc: c.ta.ip, natSport: c.ta.port, natDst: c.tb.ip, natDport: c.tb.port, idleS: Math.round((now - c.lastMs) * 1000) / 1e6 });
    }
    return out;
  }

  /** Forget all tracked connections (also happens whenever rules change). */
  flushConnections(): void {
    this.fwd.clear(); this.rev.clear(); this.xlat.clear();
  }

  // ---------------------------------------------------------------- routing

  private interfaceFor(neighbour: string): IpInterface | undefined {
    return this.interfaces.find((i) => i.configured && this.linkUp(i.port) && sameSubnet(i.ip, neighbour, i.mask));
  }

  /** Longest-prefix match. `null` = no route. */
  lookupRoute(dst: string): { iface: string; nextHop: string } | null {
    const r = this.routeFor(dst);
    return r ? { iface: r.ifc.name, nextHop: r.nextHop } : null;
  }

  private routeFor(dst: string): { ifc: IpInterface; nextHop: string } | null {
    let best: { ifc: IpInterface; nextHop: string } | null = null;
    let bestPrefix = -1;
    for (const ifc of this.interfaces) {
      // A connected route disappears while the interface has no link.
      if (!ifc.configured || !this.linkUp(ifc.port) || !sameSubnet(ifc.ip, dst, ifc.mask)) continue;
      const prefix = maskToPrefix(ifc.mask)!;
      if (prefix > bestPrefix) { best = { ifc, nextHop: dst }; bestPrefix = prefix; }
    }
    for (const r of this.staticRoutes) {
      const c = parseCidr(r.dst)!;
      if (c.prefix <= bestPrefix || !cidrContains(r.dst, dst)) continue;
      const ifc = this.interfaceFor(r.via);
      if (!ifc) continue;
      best = { ifc, nextHop: r.via };
      bestPrefix = c.prefix;
    }
    return best;
  }

  private isLocal(ip: string): boolean {
    return this.interfaces.some((i) => i.configured && i.ip === ip);
  }

  protected override answersArpFor(ifc: IpInterface, ip: string): boolean {
    if (ifc.ip === ip) return true;
    // Proxy ARP for the addresses that NAT presents on this side.
    for (const r of this.natList) {
      if (r.type === 'port-forward' && r.outsideIp === ip) return true;
      if (r.type === 'static' && cidrContains(r.outside, ip) && !sameSubnet(ifc.ip, parseCidr(r.inside)!.network, ifc.mask)) return true;
    }
    return false;
  }

  // ---------------------------------------------------------------- forwarding

  protected handleIp(ifc: IpInterface, frame: Frame & { type: 'ipv4' }, wave: number): void {
    const net = this.network!;
    const arrived = frame.payload;
    if (!ifc.configured) { this.discard('ignore', ifc.port, frame, wave, 'no-ip', `${this.name} has no address on ${ifc.name}`); return; }
    if (arrived.dst === '255.255.255.255' || arrived.dst === broadcastOf(ifc.ip, ifc.mask)) {
      this.discard('ignore', ifc.port, frame, wave, 'not-for-me', `${this.name} does not forward broadcasts: they stay in their subnet`);
      return;
    }
    const now = net.timeMs;
    let p = arrived;
    let tracked = false;

    // 1. Packets of a connection the router already knows: translate as before, no new rule check.
    const hit = this.findConn(p);
    if (hit) {
      tracked = true;
      hit.conn.lastMs = now;
      p = hit.dir === 'fwd' ? rewrite(p, hit.conn.ta, hit.conn.tb) : rewrite(p, hit.conn.b, hit.conn.a);
    } else if (p.proto === 'icmp' && p.original && (p.kind === 'dest-unreachable' || p.kind === 'time-exceeded')) {
      // An ICMP error about a tracked connection is related traffic.
      const o = p.original;
      const s: Addr = { ip: o.src, port: o.proto === 'icmp' ? o.icmpId ?? 0 : o.sport ?? 0 };
      const d: Addr = { ip: o.dst, port: o.proto === 'icmp' ? o.icmpId ?? 0 : o.dport ?? 0 };
      const c = this.live(this.xlat, key(o.proto, s, d));
      if (c) {
        tracked = true;
        const original = o.proto === 'icmp'
          ? { ...o, src: c.a.ip, dst: c.b.ip, icmpId: c.a.port }
          : { ...o, src: c.a.ip, dst: c.b.ip, sport: c.a.port, dport: c.b.port };
        p = { ...p, dst: c.a.ip, original };
      }
    } else {
      p = this.dnat(p);
    }
    if (p.dst !== arrived.dst || p.dport !== arrived.dport) {
      net.record({ kind: 'nat', device: this.id, port: ifc.port, frame, wave, summary: `${this.name} NAT: destination ${endpointText(arrived.dst, arrived.dport)} → ${endpointText(p.dst, p.dport)}`, info: { field: 'dst', from: endpointText(arrived.dst, arrived.dport), to: endpointText(p.dst, p.dport) } });
    }

    // 2. For the router itself?
    if (this.isLocal(p.dst)) { this.deliverLocal(ifc, frame, p, wave); return; }

    // 3. TTL
    if (p.ttl <= 1) {
      this.discard('drop', ifc.port, frame, wave, 'ttl-expired', `${this.name} discards the packet: its TTL ran out`);
      this.icmpError(ifc, arrived, 'time-exceeded');
      return;
    }

    // 4. Route
    const r = this.routeFor(p.dst);
    if (!r) {
      this.discard('drop', ifc.port, frame, wave, 'no-route', `${this.name} has no route to ${p.dst}`, { cause: 'no-route', dst: p.dst });
      this.icmpError(ifc, arrived, 'dest-unreachable', 'net-unreachable');
      return;
    }

    // 5. Firewall and source NAT, for the first packet of a connection only.
    if (!tracked) {
      const verdict = this.evaluate(p);
      if (verdict.ruleIndex === 'default') this.firewall.defaultHits++;
      else this.firewall.rules[verdict.ruleIndex].hits++;
      if (verdict.action === 'deny') {
        this.firewall.log.push({ tMs: now, src: p.src, dst: p.dst, proto: p.proto, sport: p.sport, dport: p.dport, ruleIndex: verdict.ruleIndex, inIf: ifc.name, outIf: r.ifc.name });
        if (this.firewall.log.length > 200) this.firewall.log.shift();
        const by = verdict.ruleIndex === 'default' ? 'the default policy' : `rule ${verdict.ruleIndex + 1}${verdict.rule?.comment ? ` (${verdict.rule.comment})` : ''}`;
        this.discard('drop', ifc.port, frame, wave, 'acl-deny', `${this.name} firewall: ${p.proto.toUpperCase()} ${endpointText(p.src, p.sport)} → ${endpointText(p.dst, p.dport)} denied by ${by}`,
          { rule: verdict.ruleIndex === 'default' ? 'default' : verdict.ruleIndex + 1, comment: verdict.rule?.comment });
        return;
      }
      const before = p;
      p = this.snat(p, r.ifc);
      if (p !== before) {
        net.record({ kind: 'nat', device: this.id, port: ifc.port, frame, wave, summary: `${this.name} NAT: source ${endpointText(before.src, before.sport)} → ${endpointText(p.src, p.sport)}`, info: { field: 'src', from: endpointText(before.src, before.sport), to: endpointText(p.src, p.sport) } });
      }
      this.track(arrived, p, now);
    } else if (p.src !== arrived.src || p.sport !== arrived.sport) {
      net.record({ kind: 'nat', device: this.id, port: ifc.port, frame, wave, summary: `${this.name} NAT: source ${endpointText(arrived.src, arrived.sport)} → ${endpointText(p.src, p.sport)}`, info: { field: 'src', from: endpointText(arrived.src, arrived.sport), to: endpointText(p.src, p.sport) } });
    }

    // 6. Forward with a decremented TTL. The frame id stays, so a trace follows the packet end to end.
    this.sendVia(r.ifc, r.nextHop, { ...p, ttl: p.ttl - 1 }, { frameId: frame.id, wave, kind: 'forward', bytes: frame.bytes });
  }

  private deliverLocal(ifc: IpInterface, frame: Frame, p: Ipv4Packet, wave: number): void {
    this.network!.record({ kind: 'deliver', device: this.id, port: ifc.port, frame, wave });
    if (p.proto === 'icmp') {
      if (p.kind === 'echo-request') this.sendFromSelf({ src: p.dst, dst: p.src, ttl: this.ttl, proto: 'icmp', kind: 'echo-reply', icmpId: p.icmpId, icmpSeq: p.icmpSeq, data: p.data });
      return;
    }
    // The router offers no services of its own in this model.
    if (p.proto === 'tcp') {
      if (p.kind !== 'rst') this.sendFromSelf({ src: p.dst, dst: p.src, ttl: this.ttl, proto: 'tcp', kind: 'rst', sport: p.dport, dport: p.sport });
      return;
    }
    this.sendFromSelf({ src: p.dst, dst: p.src, ttl: this.ttl, proto: 'icmp', kind: 'dest-unreachable', code: 'port-unreachable', original: { src: p.src, dst: p.dst, proto: p.proto, sport: p.sport, dport: p.dport } });
  }

  private sendFromSelf(packet: Ipv4Packet): void {
    const r = this.routeFor(packet.dst);
    if (!r) {
      const ifc = this.interfaces[0];
      const frame: Frame = { id: this.network!.newFrameId(), src: ifc.mac, dst: '00:00:00:00:00:00', type: 'ipv4', bytes: 74, payload: packet };
      this.discard('drop', ifc.port, frame, 0, 'no-route', `${this.name} has no route back to ${packet.dst}`, { cause: 'no-route', dst: packet.dst });
      return;
    }
    this.sendVia(r.ifc, r.nextHop, packet);
  }

  private icmpError(ifc: IpInterface, offending: Ipv4Packet, kind: 'dest-unreachable' | 'time-exceeded', code?: IcmpUnreachableCode): void {
    // Never answer an ICMP error (or anything but an echo request) with another error.
    if (offending.proto === 'icmp' && offending.kind !== 'echo-request') return;
    this.sendFromSelf({
      src: ifc.ip, dst: offending.src, ttl: this.ttl, proto: 'icmp', kind, code,
      original: { src: offending.src, dst: offending.dst, proto: offending.proto, sport: offending.sport, dport: offending.dport, icmpId: offending.icmpId, icmpSeq: offending.icmpSeq },
    });
  }

  // ---------------------------------------------------------------- connection tracking and NAT

  private live(map: Map<string, Conn>, k: string): Conn | undefined {
    const c = map.get(k);
    if (!c) return undefined;
    if ((this.network?.timeMs ?? 0) - c.lastMs > this.connTimeoutMs) { this.forget(c); return undefined; }
    return c;
  }

  private forget(c: Conn): void {
    this.fwd.delete(key(c.proto, c.a, c.b));
    this.rev.delete(key(c.proto, c.tb, c.ta));
    this.xlat.delete(key(c.proto, c.ta, c.tb));
  }

  private findConn(p: Ipv4Packet): { conn: Conn; dir: 'fwd' | 'rev' } | null {
    const t = tupleOf(p);
    if (!t) return null;
    // An echo reply can only answer a tracked request; an echo request can only start or repeat one.
    if (!(p.proto === 'icmp' && p.kind === 'echo-reply')) {
      const f = this.live(this.fwd, key(p.proto, t.s, t.d));
      if (f) return { conn: f, dir: 'fwd' };
    }
    if (p.proto === 'icmp' && p.kind === 'echo-request') return null;
    const b = this.live(this.rev, key(p.proto, t.s, t.d));
    return b ? { conn: b, dir: 'rev' } : null;
  }

  private track(arrived: Ipv4Packet, forwarded: Ipv4Packet, now: number): void {
    const t = tupleOf(arrived);
    const u = tupleOf(forwarded);
    if (!t || !u || (arrived.proto === 'icmp' && arrived.kind !== 'echo-request')) return;
    const c: Conn = { proto: arrived.proto, a: t.s, b: t.d, ta: u.s, tb: u.d, lastMs: now };
    this.fwd.set(key(c.proto, c.a, c.b), c);
    this.rev.set(key(c.proto, c.tb, c.ta), c);
    this.xlat.set(key(c.proto, c.ta, c.tb), c);
  }

  /** Destination NAT for the first packet of a connection. */
  private dnat(p: Ipv4Packet): Ipv4Packet {
    for (const r of this.natList) {
      if (r.type === 'port-forward') {
        if (p.proto !== r.proto || p.dport !== r.outsidePort) continue;
        if (r.outsideIp !== undefined ? p.dst !== r.outsideIp : !this.isLocal(p.dst)) continue;
        return { ...p, dst: r.toIp, dport: r.toPort ?? r.outsidePort };
      }
      if (r.type === 'static' && cidrContains(r.outside, p.dst) && !cidrContains(r.inside, p.src)) {
        return { ...p, dst: mapAddress(p.dst, r.outside, r.inside) };
      }
    }
    return p;
  }

  /** Source NAT for the first packet of a connection. */
  private snat(p: Ipv4Packet, out: IpInterface): Ipv4Packet {
    for (const r of this.natList) {
      if (r.type === 'static' && cidrContains(r.inside, p.src) && !cidrContains(r.inside, p.dst)) {
        return { ...p, src: mapAddress(p.src, r.inside, r.outside) };
      }
      if (r.type === 'masquerade' && r.outIf === out.name && p.src !== out.ip) {
        const t = tupleOf(p);
        if (!t) continue;
        // Keep the source port when it is free on the outside, otherwise pick the next spare one.
        let port = t.s.port;
        while (this.rev.has(key(p.proto, p.proto === 'icmp' ? { ip: t.d.ip, port } : t.d, { ip: out.ip, port }))) port = this.nextNatPort++;
        if (p.proto === 'icmp') return { ...p, src: out.ip, icmpId: port };
        return { ...p, src: out.ip, sport: port };
      }
    }
    return p;
  }
}

/** Flow endpoints of a packet: ports for TCP/UDP, the echo identifier on both sides for ICMP echo. */
function tupleOf(p: Ipv4Packet): { s: Addr; d: Addr } | null {
  if (p.proto === 'icmp') {
    if (p.kind !== 'echo-request' && p.kind !== 'echo-reply') return null;
    return { s: { ip: p.src, port: p.icmpId ?? 0 }, d: { ip: p.dst, port: p.icmpId ?? 0 } };
  }
  return { s: { ip: p.src, port: p.sport ?? 0 }, d: { ip: p.dst, port: p.dport ?? 0 } };
}

/** Copy of the packet with new endpoints; the same object when nothing changes. */
function rewrite(p: Ipv4Packet, s: Addr, d: Addr): Ipv4Packet {
  if (p.proto === 'icmp') {
    if (p.src === s.ip && p.dst === d.ip && (p.icmpId ?? 0) === s.port) return p;
    return { ...p, src: s.ip, dst: d.ip, icmpId: s.port };
  }
  if (p.src === s.ip && p.dst === d.ip && (p.sport ?? 0) === s.port && (p.dport ?? 0) === d.port) return p;
  return { ...p, src: s.ip, dst: d.ip, sport: s.port, dport: d.port };
}

function endpointText(ip: string, port?: number): string {
  return port === undefined ? ip : `${ip}:${port}`;
}
