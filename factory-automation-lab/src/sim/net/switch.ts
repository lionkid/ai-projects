/**
 * Layer-2 switch: MAC learning, flooding, IEEE 802.1Q VLANs (access and trunk ports), port
 * mirroring, per-port counters and a redundancy state per port.
 */
import type { Mac } from './ipv4';
import { isMulticastMac } from './ipv4';
import { NetDevice } from './network';
import type { BridgeView, Frame, TraceInfo, TraceReason } from './network';

export type PortMode = 'access' | 'trunk';

/**
 * Redundancy state of a port. `blocking` is what RSTP officially calls "discarding": the link is
 * up but the port neither forwards nor learns. `disabled` means no link or administratively off.
 */
export type PortState = 'forwarding' | 'blocking' | 'disabled';

export interface SwitchPortConfig {
  /** Administrative state: a disabled port takes its link down. */
  enabled: boolean;
  mode: PortMode;
  /** Access mode: the VLAN that untagged frames on this port belong to (port VLAN ID). */
  pvid: number;
  /** Trunk mode: the VLANs the trunk carries. */
  allowed: number[] | 'all';
  /** Trunk mode: the VLAN whose frames travel untagged on the trunk. */
  native: number;
}

export interface MacEntry {
  mac: Mac;
  port: number;
  vlan: number;
  /** Seconds since a frame from this address was last seen. */
  ageS: number;
}

export interface PortCounters {
  /** Frames received. */
  rx: number;
  /** Frames sent. */
  tx: number;
  /** Frames discarded on this port (blocked, wrong VLAN, storm…). */
  drops: number;
}

export interface MirrorConfig {
  /** Port(s) whose traffic is copied. */
  source: number | number[];
  /** Port the copies leave from: plug the analyser in here. It carries no other traffic. */
  destination: number;
  /** Copy frames received on the source (`rx`), sent from it (`tx`) or both (default). */
  direction?: 'rx' | 'tx' | 'both';
}

export interface SwitchOptions {
  id: string;
  name?: string;
  /** Number of ports (default 8). */
  ports?: number;
  /** A managed switch can be configured (VLANs, mirroring, redundancy); an unmanaged one cannot. Default true. */
  managed?: boolean;
  /** Bridge MAC address; by default the network assigns the next example address. */
  mac?: Mac;
  /** MAC table ageing time in ms. Default 300 000 (the IEEE 802.1D default of 300 s). */
  agingMs?: number;
}

/** Internal VLAN that an unmanaged switch files every frame under: it does not look at tags. */
const FLAT = 1;

function checkVlan(v: number, what: string): void {
  if (!Number.isInteger(v) || v < 1 || v > 4094) throw new RangeError(`${what}: VLAN ID must be 1…4094, got ${v}`);
}

/**
 * ```ts
 * const sw = net.addDevice(new Switch({ id: 'sw1', ports: 8 }));
 * sw.setPortConfig(3, { mode: 'access', pvid: 10 });
 * sw.setPortConfig(8, { mode: 'trunk', allowed: [10, 20], native: 1 });
 * sw.macTable();   // [{ mac: '02:00:00:00:00:03', port: 3, vlan: 10, ageS: 0.012 }]
 * ```
 */
export class Switch extends NetDevice {
  readonly type = 'switch' as const;
  readonly managed: boolean;
  agingMs: number;
  /** How often an address moved to another port: a climbing number means a loop or a duplicated MAC. */
  macMoves = 0;
  /** Called for link-local control frames (BPDU, LLDP), which a switch consumes and never forwards. */
  onControlFrame: ((port: number, frame: Frame) => void) | null = null;

  private readonly cfg: SwitchPortConfig[] = [];
  private readonly states: ('forwarding' | 'blocking')[] = [];
  private readonly cnt: PortCounters[] = [];
  private readonly fdb = new Map<string, { vlan: number; mac: Mac; port: number; tMs: number }>();
  private mirrorCfg: (Required<Omit<MirrorConfig, 'source'>> & { sources: number[] }) | null = null;

  constructor(o: SwitchOptions) {
    super(o.id, o.name);
    this.managed = o.managed ?? true;
    this.agingMs = o.agingMs ?? 300000;
    const n = Math.max(1, Math.floor(o.ports ?? 8));
    for (let i = 0; i < n; i++) {
      this.addPort(undefined, o.mac ?? '');
      this.cfg.push({ enabled: true, mode: 'access', pvid: 1, allowed: 'all', native: 1 });
      this.states.push('forwarding');
      this.cnt.push({ rx: 0, tx: 0, drops: 0 });
    }
  }

  /** Bridge MAC address. */
  get mac(): Mac { return this.ports[0].mac; }

  // ---------------------------------------------------------------- configuration

  /** Current configuration of a port (a copy). */
  portConfig(port: number): SwitchPortConfig {
    const c = this.cfg[this.portIndex(port) - 1];
    return { ...c, allowed: c.allowed === 'all' ? 'all' : [...c.allowed] };
  }

  /**
   * Change a port's configuration; fields that are left out keep their value:
   * `setPortConfig(3, { mode: 'access', pvid: 10 })`,
   * `setPortConfig(8, { mode: 'trunk', allowed: [10, 20], native: 1 })`, `setPortConfig(5, { enabled: false })`.
   * Addresses learned on the port are forgotten. Throws on an unmanaged switch, which has nothing
   * to configure, and for VLAN IDs outside 1…4094.
   */
  setPortConfig(port: number, patch: Partial<SwitchPortConfig>): void {
    this.requireManaged('configure a port');
    const i = this.portIndex(port) - 1;
    const c = this.cfg[i];
    if (patch.pvid !== undefined) checkVlan(patch.pvid, 'pvid');
    if (patch.native !== undefined) checkVlan(patch.native, 'native');
    if (patch.allowed !== undefined && patch.allowed !== 'all') for (const v of patch.allowed) checkVlan(v, 'allowed');
    const wasEnabled = c.enabled;
    if (patch.enabled !== undefined) c.enabled = patch.enabled;
    if (patch.mode !== undefined) c.mode = patch.mode;
    if (patch.pvid !== undefined) c.pvid = patch.pvid;
    if (patch.native !== undefined) c.native = patch.native;
    if (patch.allowed !== undefined) c.allowed = patch.allowed === 'all' ? 'all' : [...new Set(patch.allowed)].sort((a, b) => a - b);
    this.clearMacTable(i + 1);
    if (c.enabled !== wasEnabled) this.network?.topologyChanged();
    else this.network?.forwardingChanged();
  }

  /** VLAN IDs configured on at least one port, ascending. */
  vlans(): number[] {
    const set = new Set<number>();
    for (const c of this.cfg) {
      if (c.mode === 'access') set.add(c.pvid);
      else { set.add(c.native); if (c.allowed !== 'all') for (const v of c.allowed) set.add(v); }
    }
    return [...set].sort((a, b) => a - b);
  }

  /** Ports that carry `vlan`, with how frames of that VLAN leave each one. */
  vlanMembers(vlan: number): { port: number; tagged: boolean }[] {
    const out: { port: number; tagged: boolean }[] = [];
    this.cfg.forEach((_, i) => { if (this.carries(i + 1, vlan)) out.push({ port: i + 1, tagged: this.egressTag(i + 1, vlan) !== undefined }); });
    return out;
  }

  override portEnabled(port: number): boolean { return this.cfg[port - 1]?.enabled ?? false; }

  /**
   * Redundancy state of a port: `disabled` without an operational link, otherwise what the
   * redundancy protocol decided.
   */
  portState(port: number): PortState {
    const p = this.portIndex(port);
    if (!this.cfg[p - 1].enabled || !this.linkUp(p)) return 'disabled';
    return this.states[p - 1];
  }

  /**
   * Set by the redundancy module (`applySpanningTree`, `RingRedundancy`). A blocking port drops
   * everything except link-local control frames. `disabled` is stored as blocking.
   */
  setPortState(port: number, state: PortState): void {
    this.requireManaged('set a port state');
    const p = this.portIndex(port);
    const next = state === 'forwarding' ? 'forwarding' : 'blocking';
    if (this.states[p - 1] === next) return;
    this.states[p - 1] = next;
    if (next === 'blocking') this.clearMacTable(p);
    this.network?.forwardingChanged();
  }

  /** Port mirroring (SPAN). `null` switches it off. */
  setMirror(m: MirrorConfig | null): void {
    this.requireManaged('mirror a port');
    if (!m) { this.mirrorCfg = null; this.network?.forwardingChanged(); return; }
    const destination = this.portIndex(m.destination);
    const sources = (Array.isArray(m.source) ? m.source : [m.source]).map((s) => this.portIndex(s));
    if (sources.includes(destination)) throw new Error(`mirror: port ${destination} cannot be both source and destination`);
    this.mirrorCfg = { destination, sources, direction: m.direction ?? 'both' };
    this.clearMacTable(destination);
    this.network?.forwardingChanged();
  }

  get mirror(): MirrorConfig | null {
    const m = this.mirrorCfg;
    return m ? { source: [...m.sources], destination: m.destination, direction: m.direction } : null;
  }

  // ---------------------------------------------------------------- tables and counters

  /**
   * The MAC address table (forwarding database), aged entries left out, sorted by VLAN, port and
   * address. Pass a VLAN ID to list only that VLAN.
   */
  macTable(vlan?: number): MacEntry[] {
    const now = this.network?.timeMs ?? 0;
    const out: MacEntry[] = [];
    for (const e of this.fdb.values()) {
      if (now - e.tMs > this.agingMs || (vlan !== undefined && e.vlan !== vlan)) continue;
      out.push({ mac: e.mac, port: e.port, vlan: e.vlan, ageS: Math.round((now - e.tMs) * 1000) / 1e6 });
    }
    return out.sort((a, b) => a.vlan - b.vlan || a.port - b.port || (a.mac < b.mac ? -1 : 1));
  }

  /** Port on which `mac` was learned in `vlan`, or `null`. */
  lookup(mac: Mac, vlan = 1): number | null {
    const key = `${this.managed ? vlan : FLAT}|${mac}`;
    const e = this.fdb.get(key);
    if (!e) return null;
    if ((this.network?.timeMs ?? 0) - e.tMs > this.agingMs) { this.fdb.delete(key); return null; }
    return e.port;
  }

  /** Forget learned addresses: all of them, or those on one port. */
  clearMacTable(port?: number): void {
    if (port === undefined) { this.fdb.clear(); return; }
    for (const [k, e] of this.fdb) if (e.port === port) this.fdb.delete(k);
  }

  counters(port: number): PortCounters {
    return { ...this.cnt[this.portIndex(port) - 1] };
  }

  resetCounters(): void {
    for (const c of this.cnt) { c.rx = 0; c.tx = 0; c.drops = 0; }
    this.macMoves = 0;
  }

  // ---------------------------------------------------------------- VLAN rules

  private carries(port: number, vlan: number): boolean {
    if (!this.managed) return true;
    const c = this.cfg[port - 1];
    if (c.mode === 'access') return c.pvid === vlan;
    return c.allowed === 'all' || c.allowed.includes(vlan);
  }

  /** VLAN of a frame entering `port` with `tag`; a string explains why it is refused. */
  private classify(port: number, tag: number | undefined): number | string {
    if (!this.managed) return FLAT;
    const c = this.cfg[port - 1];
    if (c.mode === 'access') {
      if (tag === undefined) return c.pvid;
      return `port ${port} of ${this.name} is an access port (VLAN ${c.pvid}) and discards a frame tagged with VLAN ${tag}`;
    }
    const vlan = tag ?? c.native;
    if (this.carries(port, vlan)) return vlan;
    return tag === undefined
      ? `untagged frame on trunk port ${port} of ${this.name}, but its native VLAN ${c.native} is not in the allowed list`
      : `VLAN ${tag} is not allowed on trunk port ${port} of ${this.name}`;
  }

  /** Tag a frame of `vlan` carries when it leaves `port` (`undefined` = untagged). */
  private egressTag(port: number, vlan: number): number | undefined {
    const c = this.cfg[port - 1];
    if (c.mode === 'access') return undefined;
    return vlan === c.native ? undefined : vlan;
  }

  private ingressOpen(port: number): boolean {
    return this.cfg[port - 1].enabled && this.states[port - 1] === 'forwarding' && this.mirrorCfg?.destination !== port;
  }

  private egressOpen(port: number, vlan: number): boolean {
    return this.ingressOpen(port) && this.carries(port, vlan);
  }

  override bridgeView(): BridgeView {
    // An unmanaged switch passes tags through untouched, so here the "vlan" is simply the tag (0 = none).
    if (!this.managed) {
      return {
        classify: (_port, tag) => tag ?? 0,
        floodTargets: (vlan, except) => this.ports.filter((p) => p.index !== except).map((p) => ({ port: p.index, tag: vlan === 0 ? undefined : vlan })),
      };
    }
    return {
      classify: (port, tag) => {
        if (!this.ingressOpen(port)) return null;
        const v = this.classify(port, tag);
        return typeof v === 'number' ? v : null;
      },
      floodTargets: (vlan, except) => this.ports
        .filter((p) => p.index !== except && this.egressOpen(p.index, vlan))
        .map((p) => ({ port: p.index, tag: this.egressTag(p.index, vlan) })),
    };
  }

  // ---------------------------------------------------------------- forwarding

  receive(port: number, frame: Frame, wave: number): void {
    const net = this.network;
    if (!net || !this.powered) return;
    this.cnt[port - 1].rx++;
    net.record({ kind: 'receive', device: this.id, port, linkId: this.ports[port - 1].linkId ?? undefined, frame, wave });

    const m = this.mirrorCfg;
    if (m && m.direction !== 'tx' && m.sources.includes(port)) this.mirrorOut(frame, wave);
    if (this.congested) { this.drop(port, frame, wave, 'storm', `${this.name} is saturated by a broadcast storm and loses the frame`); return; }
    if (m && m.destination === port) { this.drop(port, frame, wave, 'mirror-port', `port ${port} of ${this.name} is a mirror destination and accepts no traffic`); return; }
    if (frame.type === 'bpdu' || frame.type === 'lldp') {
      // Link-local protocols talk to the neighbouring bridge only.
      net.record({ kind: 'deliver', device: this.id, port, frame, wave });
      this.onControlFrame?.(port, frame);
      return;
    }
    if (this.states[port - 1] === 'blocking') { this.drop(port, frame, wave, 'port-blocked', `port ${port} of ${this.name} is blocked by the redundancy protocol`); return; }

    const v = this.classify(port, frame.vlan);
    if (typeof v === 'string') {
      const c = this.cfg[port - 1];
      this.drop(port, frame, wave, 'vlan-mismatch', v, undefined, { mode: c.mode, pvid: c.pvid, native: c.native, tag: frame.vlan });
      return;
    }
    const vlan = v;

    if (!isMulticastMac(frame.src)) this.learn(vlan, frame.src, port, frame, wave);

    if (!isMulticastMac(frame.dst)) {
      const out = this.lookup(frame.dst, vlan);
      if (out !== null) {
        if (out === port) {
          net.record({ kind: 'ignore', device: this.id, port, frame, wave, reason: 'same-port', vlan, summary: `${this.name} filters the frame: ${frame.dst} lives on the port it came in on` });
          return;
        }
        if (!this.egressOpen(out, vlan)) { this.drop(port, frame, wave, 'port-blocked', `${this.name}: port ${out} towards ${frame.dst} is not forwarding`, vlan, { egressPort: out }); return; }
        this.sendOut(out, frame, vlan, wave, 'forward');
        return;
      }
    }
    // Broadcast, multicast or a destination not learned yet: every other port of the VLAN gets a copy.
    const targets = this.ports.map((p) => p.index).filter((q) => q !== port && this.egressOpen(q, vlan) && this.linkUp(q));
    if (!targets.length) {
      this.drop(port, frame, wave, 'no-egress', this.managed
        ? `${this.name} has no other active port in VLAN ${vlan}: the frame goes nowhere`
        : `${this.name} has no other active port: the frame goes nowhere`, vlan);
      return;
    }
    for (const q of targets) this.sendOut(q, frame, vlan, wave, 'flood');
  }

  private sendOut(port: number, frame: Frame, vlan: number, wave: number, kind: 'forward' | 'flood'): void {
    const net = this.network!;
    const out = this.managed ? retag(frame, this.egressTag(port, vlan)) : frame;
    if (!net.transmit(this, port, out, { wave, kind, vlan })) { this.cnt[port - 1].drops++; return; }
    this.cnt[port - 1].tx++;
    const m = this.mirrorCfg;
    if (m && m.direction !== 'rx' && m.sources.includes(port)) this.mirrorOut(out, wave);
  }

  private mirrorOut(frame: Frame, wave: number): void {
    const m = this.mirrorCfg!;
    if (!this.cfg[m.destination - 1].enabled || !this.linkUp(m.destination)) return;
    if (this.network!.transmit(this, m.destination, frame, { wave, kind: 'mirror' })) this.cnt[m.destination - 1].tx++;
  }

  private learn(vlan: number, mac: Mac, port: number, frame: Frame, wave: number): void {
    const net = this.network!;
    const key = `${vlan}|${mac}`;
    const now = net.timeMs;
    const e = this.fdb.get(key);
    const where = this.managed ? ` (VLAN ${vlan})` : '';
    if (e && now - e.tMs <= this.agingMs) {
      e.tMs = now;
      if (e.port === port) return;
      this.macMoves++;
      net.record({ kind: 'learn', device: this.id, port, frame, wave, vlan, summary: `${this.name}: ${mac} moved from port ${e.port} to port ${port}${where}`, info: { mac, movedFrom: e.port } });
      e.port = port;
      return;
    }
    this.fdb.set(key, { vlan, mac, port, tMs: now });
    net.record({ kind: 'learn', device: this.id, port, frame, wave, vlan, summary: `${this.name} learns ${mac} on port ${port}${where}`, info: { mac } });
  }

  private drop(port: number, frame: Frame, wave: number, reason: TraceReason, summary: string, vlan?: number, info?: TraceInfo): void {
    this.cnt[port - 1].drops++;
    this.network?.record({ kind: 'drop', device: this.id, port, frame, wave, reason, summary, vlan, info });
  }

  override linkChanged(port: number, up: boolean): void {
    if (!up) this.clearMacTable(port);
  }

  protected override powerChanged(on: boolean): void {
    if (!on) this.fdb.clear();
  }

  private requireManaged(what: string): void {
    if (!this.managed) throw new Error(`switch "${this.id}" is unmanaged: it offers no way to ${what}`);
  }
}

/** Copy of `frame` with the given 802.1Q tag (4 bytes longer when tagged). */
function retag(frame: Frame, tag: number | undefined): Frame {
  if (frame.vlan === tag) return frame;
  const bytes = frame.bytes + (tag === undefined ? -4 : frame.vlan === undefined ? 4 : 0);
  const { vlan: _old, ...rest } = frame;
  return (tag === undefined ? { ...rest, bytes } : { ...rest, bytes, vlan: tag }) as Frame;
}
