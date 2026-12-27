/**
 * NetDiagram — an SVG network diagram for lessons about Ethernet, IP and fieldbus topologies:
 * devices with icons and port boxes, cables with link states, zones, and frames that travel
 * along the cables. It draws what the lesson tells it; the behaviour comes from the network
 * simulation in `@/sim/net`, whose trace it can play back (`playTrace`).
 *
 * ```ts
 * import { NetDiagram } from '@/ui/netDiagram';
 *
 * const d = new NetDiagram(host, { width: 640, height: 300, onSelectNode: (id) => showConfig(id) });
 * d.addZone({ id: 'ot', label: '控制網路 192.168.10.0/24', x: 10, y: 10, w: 620, h: 280, tone: 'accent' });
 * d.addNode({ id: 'sw1', kind: 'switch', label: 'SW1', x: 320, y: 90, ports: 8 });
 * d.addNode({ id: 'plc1', kind: 'plc', label: 'PLC1', sublabel: '192.168.10.10', x: 200, y: 220 });
 * d.addLink({ id: 'L2', a: 'sw1:2', b: 'plc1' });          // same ids as in the simulation
 * d.setLinkState('L2', 'down');
 * await d.playTrace(net.traceSince(mark), { onEvent: (e) => log.log(describeTrace(e)) });
 * ```
 *
 * Coordinates are viewBox units (`width` × `height`); `x`/`y` of a node is the centre of its
 * icon or chassis. A node with `ports` and three or more of them (or a switch, router, firewall,
 * gateway…) is drawn as a chassis with numbered port boxes; other nodes as an icon with its
 * label. Links to `'node:port'` plug into that port box, links to `'node'` end at the icon.
 *
 * Not re-exported from `@/ui` yet: import it by path.
 */
import './netDiagram.css';
import { el, svgEl } from './dom';
import { deviceIconGroup } from './icons';
import type { DeviceKind } from './icons';
import { REASON_ZH, shortFrameLabel, traceSteps } from '@/sim/net';
import type { Network, Switch, TraceEvent, TraceStep } from '@/sim/net';

export type NetTone = 'ok' | 'warn' | 'danger' | 'muted' | 'accent' | 'data';
export type NetNodeStatus = 'ok' | 'warn' | 'error' | 'off';
export type NetLinkKind = 'ethernet' | 'serial' | 'fiber' | 'wireless';
export type NetLinkState = 'up' | 'down' | 'blocked' | 'active';

export interface NetNodeSpec {
  /** Use the id of the device in the simulation, so that traces can be played back. No `:` allowed. */
  id: string;
  kind: DeviceKind;
  label: string;
  /** Second line in a monospace face, typically the IP address. */
  sublabel?: string;
  /** Centre of the icon (or chassis) in viewBox units. */
  x: number;
  y: number;
  /** Port boxes: a count (`8` → ports "1"…"8") or their names (`['1', '2', '7', '8']`, `['lan', 'wan']`). */
  ports?: number | string[];
  /** Icon size in viewBox units (default 48; a chassis always uses a small icon). */
  size?: number;
  /** Default: `chassis` for three or more ports and for switch-like kinds with ports, otherwise `icon`. */
  layout?: 'icon' | 'chassis';
  /**
   * Icon layout only: where the port boxes sit. Default `top`, which suits a device drawn below
   * its switch; choose `bottom` when its cables arrive from below.
   */
  portSide?: 'top' | 'bottom';
  /** Icon layout only: where the label goes (default: below the icon, or opposite the port boxes). */
  labelSide?: 'top' | 'bottom' | 'left' | 'right';
}

export interface NetLinkSpec {
  /** Use the link id of the simulation (`net.connect(a, b, { id })`). */
  id: string;
  /** `'sw1:3'` (port 3 of sw1) or `'plc1'` (the device itself; its first port if it has port boxes). */
  a: string;
  b: string;
  /** Default `ethernet`. */
  kind?: NetLinkKind;
  label?: string;
  /** Chassis ports only: force the side on which the cable leaves the chassis (default: towards the other end). */
  aSide?: 'top' | 'bottom';
  bSide?: 'top' | 'bottom';
  /**
   * Extra distance (viewBox units) the cable keeps from the chassis before it turns towards the
   * other end. Cables that run side by side along a row of chassis get their own lane
   * automatically (short cables closest to the chassis); set this only to choose the lane yourself.
   */
  lane?: number;
}

export interface NetZoneSpec {
  id: string;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Default `muted`. */
  tone?: NetTone;
}

export interface NetDiagramOptions {
  /** Size of the drawing area in viewBox units. Text is sized for about 1 unit = 1 CSS pixel. */
  width: number;
  height: number;
  /** A node was clicked (or activated with Enter / Space). The diagram highlights it by itself. */
  onSelectNode?: (id: string) => void;
  onSelectLink?: (id: string) => void;
  /**
   * Cabling mode: free port boxes become buttons. The learner clicks one port, then another
   * (or a device without port boxes); `onConnect` receives the two endpoints (`'sw1:3'`, `'plc1'`).
   * The diagram does not add the link itself: the lesson decides whether the cable is accepted.
   */
  connectable?: boolean;
  onConnect?: (a: string, b: string) => void;
  /** The drawing never gets smaller than `minScale` × its natural size; the container scrolls instead (default 0.7, so a 440-unit drawing still fits a 390 px phone). */
  minScale?: number;
  /** …and never larger than `maxScale` × (default 1.3). */
  maxScale?: number;
  /** Accessible name of the diagram (default 「網路圖」). */
  ariaLabel?: string;
}

export interface NetAnimateOptions {
  /** The end the frame starts from: a node id, an endpoint (`'sw1:3'`), or `'a'` / `'b'`. */
  from: string;
  /** A few characters shown above the moving dot. */
  label?: string;
  /** Default `accent`. */
  tone?: NetTone;
  /** Default 550 ms. */
  durationMs?: number;
}

export interface NetPlayOptions {
  /** 2 = twice as fast (default 1). */
  speed?: number;
  /** Only events for which this returns true are played and reported. */
  filter?: (e: TraceEvent) => boolean;
  /** Called for every event at the moment the animation reaches it. */
  onEvent?: (e: TraceEvent) => void;
  /** Called when a step (see `traceSteps`) begins: the place to write log lines with `describeStep(step)`. */
  onStep?: (step: TraceStep) => void;
  /** Text on the moving frame (default: `shortFrameLabel(e.frame)`); return `null` for none. */
  label?: (e: TraceEvent) => string | null | undefined;
  /** Colour of the moving frame (default by frame type: ARP `warn`, ICMP `accent`, TCP/UDP `ok`, real-time `data`). */
  tone?: (e: TraceEvent) => NetTone | undefined;
  /** Duration of one hop at speed 1 in ms (default 550). */
  hopMs?: number;
  /** After this many animated hops the rest is reported without animation (default 120): protects against storms. */
  maxSteps?: number;
}

export type NetSelection = { type: 'node' | 'link'; id: string };

interface Pt { x: number; y: number }
interface Box { x: number; y: number; w: number; h: number }
interface PortRec { name: string; cx: number; cy: number; w: number; g: SVGGElement; link: string | null }
interface NodeRec {
  spec: NetNodeSpec;
  g: SVGGElement;
  deco: SVGGElement;
  layout: 'icon' | 'chassis';
  box: Box;
  ports: PortRec[];
  status: NetNodeStatus | null;
  badge: { text: string; tone: NetTone } | null;
}
interface EndRec { node: NodeRec; port: PortRec | null; p0: Pt; p1: Pt | null }
interface LinkRec {
  spec: NetLinkSpec & { kind: NetLinkKind };
  g: SVGGElement;
  state: NetLinkState;
  blockedAt: 'a' | 'b' | null;
  /** Lane chosen by `relane()` when the spec does not give one. */
  autoLane: number;
  a: EndRec;
  b: EndRec;
  pts: Pt[];
}
interface Packet {
  g: SVGGElement; lab: SVGGElement | null; pts: Pt[]; cum: number[]; t0: number; dur: number; resolve: () => void;
  /** Label pill: width, centre x and top y in viewBox units, last transform, hidden because another label is in the way. */
  labW: number; lx: number; ly: number; labT: string; hidden: boolean;
}
interface Waiter { id: number; done: () => void }

const CHASSIS_H = 42;
const CHASSIS_ICON = 28;
const PORT_H = 20;
const PORT_MIN_W = 22;
const PORT_GAP = 6;
const STUB = 12;
/** A cable between two ports of the same chassis keeps a little more distance. */
const SELF_LANE = 10;
/** Distance between two cables that run side by side, without and with a label on the inner one. */
const LANE_GAP = 10;
const LANE_GAP_LABEL = 26;
const CHASSIS_KINDS: ReadonlySet<DeviceKind> = new Set<DeviceKind>(['switch', 'router', 'firewall', 'gateway', 'serial-server', 'ap']);
const STATE_ZH: Record<NetLinkState, string> = { up: '連線正常', down: '斷線', blocked: '已封鎖 (blocking)', active: '傳輸中' };
const KIND_ZH: Record<NetLinkKind, string> = { ethernet: 'Ethernet', serial: '串列線', fiber: '光纖', wireless: '無線' };

const r1 = (v: number): number => Math.round(v * 10) / 10;

/** Rough width of a string in viewBox units; good enough to size pills and chassis without measuring the DOM. */
function textWidth(s: string, size: number, o: { bold?: boolean; mono?: boolean } = {}): number {
  let w = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0) ?? 0;
    if (c >= 0x2e80) w += 1;
    else if (o.mono) w += 0.61;
    else if (ch === ' ') w += 0.3;
    else if ('ilI.,:;|!\'()[]'.includes(ch)) w += 0.32;
    else if ('mwMW@'.includes(ch)) w += 0.88;
    else if (c >= 0x41 && c <= 0x5a) w += 0.69;
    else w += o.bold ? 0.6 : 0.56;
  }
  return w * size;
}

function portNames(p: number | string[] | undefined): string[] {
  if (p === undefined) return [];
  if (typeof p === 'number') return Array.from({ length: Math.max(0, Math.floor(p)) }, (_, i) => String(i + 1));
  return p.map(String);
}

function parseRef(ref: string): { node: string; port: string | null } {
  const i = ref.indexOf(':');
  return i < 0 ? { node: ref, port: null } : { node: ref.slice(0, i), port: ref.slice(i + 1) };
}

function pathD(pts: Pt[]): string {
  return pts.map((p, i) => `${i ? 'L' : 'M'}${r1(p.x)} ${r1(p.y)}`).join(' ');
}

/** The point `dist` away from `a` on the way to `b` (clamped to the segment). */
function along(a: Pt, b: Pt, dist: number): Pt {
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  if (len < 1e-6) return { x: a.x, y: a.y };
  const t = Math.max(0, Math.min(1, dist / len));
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

/** The point `dist` along a polyline from its start, but never past the middle of the polyline. */
function walk(pts: Pt[], dist: number): Pt {
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  let left = Math.min(dist, total / 2);
  for (let i = 1; i < pts.length; i++) {
    const seg = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    if (left <= seg) return along(pts[i - 1], pts[i], left);
    left -= seg;
  }
  return pts[pts.length - 1];
}

/** Where the line from the centre of `box` towards `to` leaves the box. */
function leaveBox(box: Box, to: Pt): Pt {
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  const dx = to.x - cx;
  const dy = to.y - cy;
  if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) return { x: cx, y: cy };
  const k = Math.min(Math.abs(dx) > 1e-6 ? box.w / 2 / Math.abs(dx) : Infinity, Math.abs(dy) > 1e-6 ? box.h / 2 / Math.abs(dy) : Infinity);
  return k >= 1 ? { x: cx, y: cy } : { x: cx + dx * k, y: cy + dy * k };
}

function svgText(cls: string, x: number, y: number, text: string, anchor?: 'start' | 'middle' | 'end'): SVGTextElement {
  const t = svgEl('text', { class: cls, x: r1(x), y: r1(y) });
  if (anchor) t.setAttribute('text-anchor', anchor);
  t.textContent = text;
  return t;
}

function defaultTone(e: TraceEvent): NetTone {
  if (e.kind === 'mirror' || !e.frame) return 'muted';
  if (e.frame.type === 'arp') return 'warn';
  if (e.frame.type === 'ipv4') return e.frame.payload.proto === 'icmp' ? 'accent' : 'ok';
  return e.frame.type === 'rt' ? 'data' : 'muted';
}

export class NetDiagram {
  /** The scrolling container that was added to `parent`. */
  readonly el: HTMLDivElement;
  readonly svg: SVGSVGElement;
  private readonly opts: NetDiagramOptions;
  private readonly gZones = svgEl('g', { class: 'fa-netdiag__zones' });
  private readonly gNodes = svgEl('g', { class: 'fa-netdiag__nodes' });
  private readonly gLinks = svgEl('g', { class: 'fa-netdiag__links' });
  /** Status dots and badges: above the cables so that a cable never crosses out a badge. */
  private readonly gDeco = svgEl('g', { class: 'fa-netdiag__decos' });
  private readonly gMarks = svgEl('g', { class: 'fa-netdiag__marks' });
  private readonly gPackets = svgEl('g', { class: 'fa-netdiag__packets' });
  private readonly nodes = new Map<string, NodeRec>();
  private readonly links = new Map<string, LinkRec>();
  private readonly zones = new Map<string, SVGGElement>();
  private readonly packets = new Set<Packet>();
  private readonly waiters = new Set<Waiter>();
  private drops: { x: number; y: number; g: SVGGElement }[] = [];
  private selection: NetSelection | null = null;
  private pending: string | null = null;
  private rubber: SVGLineElement | null = null;
  private raf = 0;
  private vbWidth = 0;
  private generation = 0;
  private destroyed = false;

  constructor(parent: HTMLElement, opts: NetDiagramOptions) {
    this.opts = opts;
    this.svg = svgEl('svg', { class: 'fa-netdiag fa-surface', role: 'group', 'aria-label': opts.ariaLabel ?? '網路圖' });
    if (opts.connectable) this.svg.classList.add('is-connectable');
    this.svg.append(this.gZones, this.gNodes, this.gLinks, this.gDeco, this.gMarks, this.gPackets);
    this.el = el('div', { class: 'fa-netdiag-box' }, this.svg);
    this.resize(opts.width, opts.height);
    parent.appendChild(this.el);
    this.svg.addEventListener('click', this.onClick);
    this.svg.addEventListener('keydown', this.onKey);
    this.svg.addEventListener('pointermove', this.onMove);
  }

  // ------------------------------------------------------------------ nodes

  addNode(spec: NetNodeSpec): this {
    if (this.nodes.has(spec.id)) throw new Error(`NetDiagram: node "${spec.id}" already exists`);
    if (spec.id.includes(':')) throw new Error(`NetDiagram: node id "${spec.id}" must not contain ":"`);
    const g = svgEl('g');
    const n: NodeRec = { spec: { ...spec }, g, deco: svgEl('g'), layout: 'icon', box: { x: 0, y: 0, w: 0, h: 0 }, ports: [], status: null, badge: null };
    this.nodes.set(spec.id, n);
    this.gNodes.appendChild(g);
    this.gDeco.appendChild(n.deco);
    this.drawNode(n);
    this.refreshPorts();
    return this;
  }

  /** Change label, sublabel, position, kind or ports of a node; its links follow. */
  updateNode(id: string, patch: Partial<Omit<NetNodeSpec, 'id'>>): void {
    const n = this.nodes.get(id);
    if (!n) return this.unknown('node', id);
    n.spec = { ...n.spec, ...patch, id };
    this.drawNode(n);
    this.relane();
    for (const l of this.links.values()) if (l.a.node === n || l.b.node === n) this.drawLink(l);
    this.refreshPorts();
  }

  /** A small pill at the corner of the node (`ROOT`, `IP 衝突`, `VLAN 10`…); `null` removes it. */
  setNodeBadge(id: string, badge: { text: string; tone?: NetTone } | null): void {
    const n = this.nodes.get(id);
    if (!n) return this.unknown('node', id);
    n.badge = badge ? { text: badge.text, tone: badge.tone ?? 'accent' } : null;
    this.decorate(n);
  }

  /** A status dot at the corner of the node; `off` also dims the device. `null` removes the dot. */
  setNodeStatus(id: string, status: NetNodeStatus | null): void {
    const n = this.nodes.get(id);
    if (!n) return this.unknown('node', id);
    n.status = status;
    this.decorate(n);
  }

  /** Remove a node together with the links plugged into it. */
  removeNode(id: string): void {
    const n = this.nodes.get(id);
    if (!n) return;
    for (const l of [...this.links.values()]) if (l.a.node === n || l.b.node === n) this.removeLink(l.spec.id);
    if (this.pending !== null && parseRef(this.pending).node === id) this.setPending(null);
    if (this.selection?.type === 'node' && this.selection.id === id) this.selection = null;
    n.g.remove();
    n.deco.remove();
    this.nodes.delete(id);
  }

  hasNode(id: string): boolean { return this.nodes.has(id); }
  get nodeIds(): string[] { return [...this.nodes.keys()]; }

  // ------------------------------------------------------------------ links

  addLink(spec: NetLinkSpec): this {
    if (this.links.has(spec.id)) throw new Error(`NetDiagram: link "${spec.id}" already exists`);
    for (const ref of [spec.a, spec.b]) {
      if (!this.nodes.has(parseRef(ref).node)) throw new Error(`NetDiagram: link "${spec.id}" refers to the unknown node "${parseRef(ref).node}"`);
    }
    const full = { ...spec, kind: spec.kind ?? 'ethernet' };
    const l: LinkRec = { spec: full, g: svgEl('g'), state: 'up', blockedAt: null, autoLane: 0, ...this.resolveEnds(full, full.lane ?? 0) };
    this.links.set(spec.id, l);
    this.gLinks.appendChild(l.g);
    this.relane();
    this.drawLink(l);
    this.refreshPorts();
    return this;
  }

  /**
   * `up`: plain cable. `active`: highlighted with moving dashes (traffic). `down`: dashed with a
   * break mark (unplugged or broken). `blocked`: dashed with a ⊘ at the end named by `blockedAt`
   * (`'a'`, `'b'`, an endpoint such as `'sw3:8'`, or a node id; default: in the middle).
   */
  setLinkState(id: string, state: NetLinkState, o: { blockedAt?: string } = {}): void {
    const l = this.links.get(id);
    if (!l) return this.unknown('link', id);
    l.state = state;
    l.blockedAt = state === 'blocked' && o.blockedAt !== undefined ? this.whichEnd(l, o.blockedAt) : null;
    this.drawLink(l);
    this.refreshPorts();
  }

  setLinkLabel(id: string, label: string | null): void {
    const l = this.links.get(id);
    if (!l) return this.unknown('link', id);
    l.spec.label = label ?? undefined;
    this.relane();
    this.drawLink(l);
  }

  removeLink(id: string): void {
    const l = this.links.get(id);
    if (!l) return;
    if (this.selection?.type === 'link' && this.selection.id === id) this.selection = null;
    l.g.remove();
    this.links.delete(id);
    this.relane();
    this.refreshPorts();
  }

  hasLink(id: string): boolean { return this.links.has(id); }
  get linkIds(): string[] { return [...this.links.keys()]; }
  linkState(id: string): NetLinkState | null { return this.links.get(id)?.state ?? null; }
  /** The two endpoints of a link as they were given to `addLink`. */
  linkEnds(id: string): { a: string; b: string } | null {
    const l = this.links.get(id);
    return l ? { a: l.spec.a, b: l.spec.b } : null;
  }

  // ------------------------------------------------------------------ zones

  /** A labelled, tinted rectangle behind the devices: a subnet, a VLAN, a cabinet, a security zone. */
  addZone(spec: NetZoneSpec): this {
    this.removeZone(spec.id);
    const g = svgEl('g', { class: `fa-netdiag__zone is-${spec.tone ?? 'muted'}` });
    g.append(
      svgEl('rect', { x: spec.x, y: spec.y, width: Math.max(0, spec.w), height: Math.max(0, spec.h), rx: 10 }),
      svgText('fa-netdiag__zonelabel', spec.x + 10, spec.y + 17, spec.label),
    );
    this.zones.set(spec.id, g);
    this.gZones.appendChild(g);
    return this;
  }

  removeZone(id: string): void {
    this.zones.get(id)?.remove();
    this.zones.delete(id);
  }

  /** Remove everything (nodes, links, zones, marks) and stop running animations. */
  clear(): void {
    this.stop();
    this.clearMarks();
    this.setPending(null);
    this.selection = null;
    for (const g of [this.gZones, this.gNodes, this.gLinks, this.gDeco]) g.replaceChildren();
    this.nodes.clear();
    this.links.clear();
    this.zones.clear();
  }

  /** Change the size of the drawing area (viewBox units). */
  resize(width: number, height: number): void {
    this.vbWidth = width;
    this.svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    this.svg.style.minWidth = `${Math.round(width * (this.opts.minScale ?? 0.7))}px`;
    this.svg.style.maxWidth = `${Math.round(width * (this.opts.maxScale ?? 1.3))}px`;
  }

  // ------------------------------------------------------------------ selection and cabling

  /** Highlight a node or link without calling the callbacks; `null` clears the highlight. */
  select(id: string | null, type?: 'node' | 'link'): void {
    if (id === null) return this.setSelection(null);
    const t = type ?? (this.nodes.has(id) ? 'node' : 'link');
    if (t === 'node' ? !this.nodes.has(id) : !this.links.has(id)) return this.unknown(t, id);
    this.setSelection({ type: t, id });
  }

  get selected(): NetSelection | null { return this.selection ? { ...this.selection } : null; }

  /** Cabling mode: the endpoint the learner picked first and that waits for its partner. */
  get pendingEndpoint(): string | null { return this.pending; }
  cancelConnect(): void { this.setPending(null); }

  // ------------------------------------------------------------------ animation

  /** Move one frame along a link. Resolves when it has arrived (at once with reduced motion). */
  animate(linkId: string, o: NetAnimateOptions): Promise<void> {
    const l = this.links.get(linkId);
    if (!l) { this.unknown('link', linkId); return Promise.resolve(); }
    if (this.instant()) return Promise.resolve();
    const pts = this.whichEnd(l, o.from) === 'b' ? [...l.pts].reverse() : l.pts.slice();
    return this.launch(pts, o.label, o.tone ?? 'accent', o.durationMs ?? 550);
  }

  /**
   * Play a trace of the network simulation: frames of the same hop move together (a flood fans
   * out), a dropped frame leaves a ✕ at the device that dropped it, an accepted frame makes its
   * receiver flash. Resolves when the playback is over or was stopped. Starting a new playback
   * stops the previous one. Events for devices or links that are not in the diagram are still
   * reported to `onEvent`.
   */
  async playTrace(events: readonly TraceEvent[], o: NetPlayOptions = {}): Promise<void> {
    this.stop();
    this.clearMarks();
    const run = this.generation;
    const list = o.filter ? events.filter(o.filter) : events;
    let budget = o.maxSteps ?? 120;
    for (const step of traceSteps(list)) {
      if (run !== this.generation || this.destroyed) return;
      const animated = budget > 0;
      if (step.moving && animated) budget--;
      await this.runStep(step, o, animated);
    }
  }

  /** Play one step of `traceSteps(events)`: for lessons with their own 「下一步」 button. */
  async playStep(step: TraceStep, o: NetPlayOptions = {}): Promise<void> {
    await this.runStep(step, o, true);
  }

  /** Abort running animations; their promises resolve. Drop marks stay until `clearMarks()` or the next playback. */
  stop(): void {
    this.generation++;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    for (const p of this.packets) { p.g.remove(); p.resolve(); }
    this.packets.clear();
    for (const w of this.waiters) { clearTimeout(w.id); w.done(); }
    this.waiters.clear();
    for (const g of [...this.gMarks.querySelectorAll('.fa-netdiag__pulse')]) g.remove();
  }

  /** Remove the ✕ marks that a playback left behind. */
  clearMarks(): void {
    for (const d of this.drops) d.g.remove();
    this.drops = [];
  }

  /**
   * Copy link and power state from the simulation: links that are not operational become
   * `down`, links with a blocking switch port `blocked` (marked at that end), the others `up`;
   * devices without power get the status `off`. Links and devices are matched by id.
   */
  syncFromNetwork(network: Network): void {
    for (const sim of network.links) {
      const l = this.links.get(sim.id);
      if (!l) continue;
      let state: NetLinkState = l.state === 'active' ? 'active' : 'up';
      let blockedAt: 'a' | 'b' | null = null;
      if (!sim.operational) state = 'down';
      else {
        const blocking = [sim.a, sim.b].filter((ep) => {
          const dev = network.device(ep.device);
          return dev?.type === 'switch' && (dev as Switch).portState(ep.port) === 'blocking';
        });
        if (blocking.length) {
          state = 'blocked';
          blockedAt = blocking.length === 1 ? this.endOf(l, blocking[0].device, blocking[0].port) : null;
        }
      }
      if (state !== l.state || blockedAt !== l.blockedAt) {
        l.state = state;
        l.blockedAt = blockedAt;
        this.drawLink(l);
      }
    }
    for (const [id, n] of this.nodes) {
      const dev = network.device(id);
      if (!dev) continue;
      if (!dev.powered && n.status !== 'off') { n.status = 'off'; this.decorate(n); }
      else if (dev.powered && n.status === 'off') { n.status = null; this.decorate(n); }
    }
    this.refreshPorts();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.stop();
    this.destroyed = true;
    this.svg.removeEventListener('click', this.onClick);
    this.svg.removeEventListener('keydown', this.onKey);
    this.svg.removeEventListener('pointermove', this.onMove);
    this.el.remove();
    this.nodes.clear();
    this.links.clear();
    this.zones.clear();
    this.drops = [];
  }

  // ================================================================== drawing: nodes

  private unknown(what: string, id: string): void {
    if (this.destroyed) return;
    // The "[falab]" prefix makes the smoke test fail, so that typos in lessons are noticed.
    console.warn(`[falab] NetDiagram: unknown ${what} "${id}"`);
  }

  private drawNode(n: NodeRec): void {
    const s = n.spec;
    const names = portNames(s.ports);
    n.layout = s.layout ?? (names.length >= 3 || (names.length > 0 && CHASSIS_KINDS.has(s.kind)) ? 'chassis' : 'icon');
    n.ports = [];
    const g = n.g;
    g.replaceChildren();
    const widths = names.map((nm) => Math.max(PORT_MIN_W, textWidth(nm, 11, { mono: true }) + 9));
    const portsW = widths.reduce((a, b) => a + b, 0) + PORT_GAP * Math.max(0, names.length - 1);
    const ring = svgEl('rect', { class: 'fa-netdiag__ring', rx: 10 });
    const hit = svgEl('rect', { class: 'fa-netdiag__hit' });
    g.append(ring, hit);
    let hitBox: Box;

    if (n.layout === 'chassis') {
      const textW = Math.max(textWidth(s.label, 13.5, { bold: true }), s.sublabel ? textWidth(s.sublabel, 11.5, { mono: true }) : 0, 20);
      const w = 8 + CHASSIS_ICON + 6 + textW + (names.length ? 12 + portsW : 0) + 9;
      const x0 = s.x - w / 2;
      const y0 = s.y - CHASSIS_H / 2;
      n.box = { x: x0, y: y0, w, h: CHASSIS_H };
      hitBox = { x: x0 - 2, y: y0 - 2, w: w + 4, h: CHASSIS_H + 4 };
      g.append(
        svgEl('rect', { class: 'fa-netdiag__body', x: r1(x0), y: r1(y0), width: r1(w), height: CHASSIS_H, rx: 7 }),
        deviceIconGroup(s.kind, x0 + 8, s.y - CHASSIS_ICON / 2, CHASSIS_ICON),
        svgText('fa-netdiag__label', x0 + 8 + CHASSIS_ICON + 6, s.sublabel ? s.y - 3 : s.y + 5, s.label),
      );
      if (s.sublabel) g.append(svgText('fa-netdiag__sublabel', x0 + 8 + CHASSIS_ICON + 6, s.y + 12, s.sublabel));
      let px = x0 + w - 9 - portsW;
      names.forEach((name, i) => {
        this.drawPort(n, name, px + widths[i] / 2, s.y, widths[i], { x: px - PORT_GAP / 2, y: y0, w: widths[i] + PORT_GAP, h: CHASSIS_H });
        px += widths[i] + PORT_GAP;
      });
    } else {
      const size = s.size ?? 48;
      const half = size / 2;
      n.box = { x: s.x - half - 4, y: s.y - half - 4, w: size + 8, h: size + 8 };
      g.append(deviceIconGroup(s.kind, s.x - half, s.y - half, size));
      const portSide = s.portSide ?? 'top';
      const sgn = portSide === 'top' ? -1 : 1;
      const portCy = s.y + sgn * (half + 6 + PORT_H / 2);
      let px = s.x - portsW / 2;
      names.forEach((name, i) => {
        this.drawPort(n, name, px + widths[i] / 2, portCy, widths[i], { x: px - PORT_GAP / 2, y: portCy - 15, w: widths[i] + PORT_GAP, h: 30 });
        px += widths[i] + PORT_GAP;
      });
      // Label block.
      const side = s.labelSide ?? (names.length ? (portSide === 'bottom' ? 'top' : 'bottom') : 'bottom');
      const lw = Math.max(textWidth(s.label, 13.5, { bold: true }), s.sublabel ? textWidth(s.sublabel, 11.5, { mono: true }) : 0);
      const portPad = names.length && side === portSide ? PORT_H + 8 : 0;
      let lx = s.x;
      let ly: number;
      let anchor: 'start' | 'middle' | 'end' = 'middle';
      if (side === 'bottom') ly = s.y + half + 19 + portPad;
      else if (side === 'top') ly = s.y - half - 10 - portPad - (s.sublabel ? 15 : 0);
      else {
        anchor = side === 'left' ? 'end' : 'start';
        lx = s.x + (side === 'left' ? -1 : 1) * (half + 9);
        ly = s.sublabel ? s.y - 2 : s.y + 5;
      }
      g.append(svgText('fa-netdiag__label', lx, ly, s.label, anchor));
      if (s.sublabel) g.append(svgText('fa-netdiag__sublabel', lx, ly + 15, s.sublabel, anchor));
      // Hit area: icon, port boxes and label together.
      const lx0 = anchor === 'middle' ? lx - lw / 2 : anchor === 'end' ? lx - lw : lx;
      const ly0 = ly - 13;
      const ly1 = ly + (s.sublabel ? 19 : 5);
      let x0 = Math.min(n.box.x, lx0 - 3);
      let x1 = Math.max(n.box.x + n.box.w, lx0 + lw + 3);
      let y0 = Math.min(n.box.y, ly0);
      let y1 = Math.max(n.box.y + n.box.h, ly1);
      if (names.length) {
        x0 = Math.min(x0, s.x - portsW / 2 - 3);
        x1 = Math.max(x1, s.x + portsW / 2 + 3);
        y0 = Math.min(y0, portCy - 15);
        y1 = Math.max(y1, portCy + 15);
      }
      hitBox = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    }

    const pad = n.layout === 'chassis' ? 4 : 1;
    for (const [k, v] of Object.entries({ x: n.box.x - pad, y: n.box.y - pad, width: n.box.w + 2 * pad, height: n.box.h + 2 * pad })) ring.setAttribute(k, String(r1(v)));
    for (const [k, v] of Object.entries({ x: hitBox.x, y: hitBox.y, width: hitBox.w, height: hitBox.h })) hit.setAttribute(k, String(r1(v)));
    g.setAttribute('data-node', s.id);
    g.setAttribute('tabindex', '0');
    g.setAttribute('role', 'button');
    g.setAttribute('aria-label', s.sublabel ? `${s.label}，${s.sublabel}` : s.label);
    this.decorate(n);
  }

  private drawPort(n: NodeRec, name: string, cx: number, cy: number, w: number, hit: Box): void {
    const g = svgEl('g', { class: 'fa-netdiag__port', 'data-port': name });
    g.append(
      svgEl('rect', { class: 'fa-netdiag__porthit', x: r1(hit.x), y: r1(hit.y), width: r1(hit.w), height: r1(hit.h) }),
      svgEl('rect', { class: 'fa-netdiag__portbox', x: r1(cx - w / 2), y: r1(cy - PORT_H / 2), width: r1(w), height: PORT_H, rx: 3 }),
      svgEl('rect', { class: 'fa-netdiag__led', x: r1(cx - 5), y: r1(cy - PORT_H / 2 + 2.5), width: 10, height: 3, rx: 1.5 }),
      svgText('fa-netdiag__portnum', cx, cy + 7.5, name, 'middle'),
    );
    n.g.appendChild(g);
    n.ports.push({ name, cx, cy, w, g, link: null });
  }

  /** Status dot, badge and the state classes of the node group. */
  private decorate(n: NodeRec): void {
    const cls = ['fa-netdiag__node', `is-${n.layout}`];
    if (n.status === 'off') cls.push('is-off');
    if (this.selection?.type === 'node' && this.selection.id === n.spec.id) cls.push('is-selected');
    if (this.pending === n.spec.id) cls.push('is-pending');
    n.g.setAttribute('class', cls.join(' '));
    n.g.setAttribute('aria-pressed', cls.includes('is-selected') ? 'true' : 'false');
    n.deco.replaceChildren();
    const chassis = n.layout === 'chassis';
    const half = (n.spec.size ?? 48) / 2;
    if (n.status) {
      const cx = chassis ? n.box.x + 1 : n.spec.x - half + 2;
      const cy = chassis ? n.box.y + 1 : n.spec.y - half + 2;
      n.deco.appendChild(svgEl('circle', { class: `fa-netdiag__status is-st-${n.status}`, cx: r1(cx), cy: r1(cy), r: 5.5 }));
    }
    if (n.badge) {
      const w = textWidth(n.badge.text, 11, { bold: true }) + 13;
      const x = chassis ? n.box.x + 12 : n.spec.x + half - 9;
      // A label at the right of the icon starts where the badge ends: keep the badge clear of it.
      const y = chassis ? n.box.y - 4 : n.spec.y - half - (n.spec.labelSide === 'right' ? 6 : 1);
      const b = svgEl('g', { class: `fa-netdiag__badge is-${n.badge.tone}` });
      b.append(
        svgEl('rect', { x: r1(x), y: r1(y - 8.5), width: r1(w), height: 17, rx: 8.5 }),
        svgText('fa-netdiag__badgetext', x + w / 2, y + 4, n.badge.text, 'middle'),
      );
      n.deco.appendChild(b);
    }
  }

  /** Link LEDs of all port boxes, and which ports are free (cabling mode). */
  private refreshPorts(): void {
    for (const n of this.nodes.values()) for (const p of n.ports) p.link = null;
    for (const l of this.links.values()) for (const e of [l.a, l.b]) if (e.port) e.port.link = l.spec.id;
    for (const n of this.nodes.values()) {
      for (const p of n.ports) {
        const l = p.link !== null ? this.links.get(p.link) : undefined;
        const cls = ['fa-netdiag__port'];
        if (l) {
          const mine = l.a.port === p ? 'a' : 'b';
          if (l.state === 'up' || l.state === 'active') cls.push('is-on');
          if (l.state === 'active') cls.push('is-blink');
          if (l.state === 'blocked') cls.push(l.blockedAt === null || l.blockedAt === mine ? 'is-blocked' : 'is-on');
        } else cls.push('is-free');
        if (this.pending === `${n.spec.id}:${p.name}`) cls.push('is-pending');
        p.g.setAttribute('class', cls.join(' '));
        if (this.opts.connectable && !l) {
          p.g.setAttribute('tabindex', '0');
          p.g.setAttribute('role', 'button');
          p.g.setAttribute('aria-label', `${n.spec.label} port ${p.name}（未接線）`);
        } else {
          for (const a of ['tabindex', 'role', 'aria-label']) p.g.removeAttribute(a);
        }
      }
    }
  }

  // ================================================================== drawing: links

  private endTarget(ref: string): { node: NodeRec; port: PortRec | null } {
    const { node: id, port: name } = parseRef(ref);
    const node = this.nodes.get(id)!;
    const port = name !== null ? node.ports.find((p) => p.name === name) ?? null : node.ports[0] ?? null;
    return { node, port };
  }

  private resolveEnds(spec: NetLinkSpec, lane: number): { a: EndRec; b: EndRec; pts: Pt[] } {
    const A = this.endTarget(spec.a);
    const B = this.endTarget(spec.b);
    const centre = (t: { node: NodeRec; port: PortRec | null }): Pt =>
      t.port ? { x: t.port.cx, y: t.port.cy } : { x: t.node.box.x + t.node.box.w / 2, y: t.node.box.y + t.node.box.h / 2 };
    const self = A.node === B.node;
    const plug = (t: { node: NodeRec; port: PortRec | null }, other: Pt, force?: 'top' | 'bottom'): { p0: Pt; p1: Pt } | null => {
      if (!t.port) return null;
      const n = t.node;
      const side = n.layout === 'icon' ? n.spec.portSide ?? 'top' : force ?? (other.y > n.spec.y + 1 ? 'bottom' : 'top');
      const sgn = side === 'top' ? -1 : 1;
      const p0 = { x: t.port.cx, y: t.port.cy + (sgn * PORT_H) / 2 };
      const edge = n.layout === 'chassis' ? (side === 'top' ? n.box.y : n.box.y + n.box.h) : p0.y;
      return { p0, p1: { x: t.port.cx, y: edge + sgn * (STUB + (self ? SELF_LANE : 0) + Math.max(0, lane)) } };
    };
    const pa = plug(A, centre(B), spec.aSide);
    const pb = plug(B, centre(A), spec.bSide);
    const a: EndRec = { node: A.node, port: A.port, p0: pa ? pa.p0 : leaveBox(A.node.box, pb ? pb.p1 : centre(B)), p1: pa ? pa.p1 : null };
    const b: EndRec = { node: B.node, port: B.port, p0: pb ? pb.p0 : leaveBox(B.node.box, pa ? pa.p1 : centre(A)), p1: pb ? pb.p1 : null };
    const pts = [a.p0, a.p1, b.p1, b.p0].filter((p): p is Pt => p !== null);
    return { a, b, pts };
  }

  /**
   * Cables between chassis in one row leave on the same side and run parallel to the row. Give
   * those whose runs would lie on top of each other their own lane: short cables stay close to
   * the chassis so that a longer one passes outside them without crossing.
   */
  private relane(): void {
    interface Run { l: LinkRec; x0: number; x1: number; pos: number; gap: number; fixed: boolean; base: number }
    const groups = new Map<string, Run[]>();
    const changed: LinkRec[] = [];
    for (const l of this.links.values()) {
      const g = this.resolveEnds(l.spec, 0);
      const run = g.a.p1 !== null && g.b.p1 !== null && Math.abs(g.a.p1.y - g.b.p1.y) < 0.5;
      if (!run || !g.a.p1 || !g.b.p1) {
        if (l.autoLane !== 0) { l.autoLane = 0; changed.push(l); }
        continue;
      }
      const base = l.a.node === l.b.node ? SELF_LANE : 0;
      const up = g.a.p1.y < g.a.p0.y;
      const key = `${up ? 'u' : 'd'}${Math.round(g.a.p1.y - (up ? -base : base))}`;
      const fixed = l.spec.lane !== undefined;
      const r: Run = { l, x0: Math.min(g.a.p1.x, g.b.p1.x), x1: Math.max(g.a.p1.x, g.b.p1.x), pos: base + Math.max(0, l.spec.lane ?? 0), gap: l.spec.label ? LANE_GAP_LABEL : LANE_GAP, fixed, base };
      const list = groups.get(key);
      if (list) list.push(r); else groups.set(key, [r]);
    }
    for (const runs of groups.values()) {
      const placed = runs.filter((r) => r.fixed);
      const auto = runs.filter((r) => !r.fixed).sort((p, q) => (p.x1 - p.x0) - (q.x1 - q.x0));
      for (const r of auto) {
        const near = placed.filter((q) => q.x0 < r.x1 + 6 && r.x0 < q.x1 + 6);
        const free = (pos: number): boolean => near.every((q) => pos >= q.pos + q.gap || pos + r.gap <= q.pos);
        const candidates = [r.base, ...near.map((q) => q.pos + q.gap)].filter((c) => c >= r.base).sort((x, y) => x - y);
        r.pos = candidates.find(free) ?? r.base;
        placed.push(r);
        if (r.l.autoLane !== r.pos - r.base) { r.l.autoLane = r.pos - r.base; changed.push(r.l); }
      }
    }
    for (const l of changed) this.drawLink(l);
  }

  private endName(e: EndRec): string {
    return e.port ? `${e.node.spec.label} port ${e.port.name}` : e.node.spec.label;
  }

  private drawLink(l: LinkRec): void {
    Object.assign(l, this.resolveEnds(l.spec, l.spec.lane ?? l.autoLane));
    const g = l.g;
    g.replaceChildren();
    const d = pathD(l.pts);
    const m0 = l.a.p1 ?? l.a.p0;
    const m1 = l.b.p1 ?? l.b.p0;
    const len = Math.hypot(m1.x - m0.x, m1.y - m0.y);
    g.append(
      svgEl('path', { class: 'fa-netdiag__linkhit', d: len > 16 ? pathD([m0, m1]) : d }),
      svgEl('path', { class: 'fa-netdiag__linkhalo', d }),
      svgEl('path', { class: 'fa-netdiag__linkline', d }),
    );
    if (l.spec.kind === 'fiber') g.append(svgEl('path', { class: 'fa-netdiag__linkcore', d }));
    g.append(svgEl('path', { class: 'fa-netdiag__linkflow', d }));
    const mid = { x: (m0.x + m1.x) / 2, y: (m0.y + m1.y) / 2 };
    const angle = (Math.atan2(m1.y - m0.y, m1.x - m0.x) * 180) / Math.PI;
    if (l.state === 'down') {
      const mk = svgEl('g', { class: 'fa-netdiag__break', transform: `translate(${r1(mid.x)} ${r1(mid.y)}) rotate(${r1(angle)})` });
      mk.append(
        svgEl('rect', { x: -7, y: -6, width: 14, height: 12 }),
        svgEl('line', { x1: -7, y1: 7, x2: -2, y2: -7 }),
        svgEl('line', { x1: 2, y1: 7, x2: 7, y2: -7 }),
      );
      g.append(mk);
    }
    if (l.state === 'blocked') {
      // Close to the blocked port: on the stub that leaves the port box, clear of the chassis.
      const near = (pts: Pt[], end: EndRec): Pt => walk(pts, end.port ? PORT_H / 2 + STUB : 16);
      const at = l.blockedAt === 'a' ? near(l.pts, l.a) : l.blockedAt === 'b' ? near([...l.pts].reverse(), l.b) : mid;
      const mk = svgEl('g', { class: 'fa-netdiag__block', transform: `translate(${r1(at.x)} ${r1(at.y)})` });
      mk.append(svgEl('circle', { r: 8.5 }), svgEl('line', { x1: -5.8, y1: 5.8, x2: 5.8, y2: -5.8 }));
      g.append(mk);
    }
    if (l.spec.label) {
      // Offset the label to the upper side of the cable; below it for a cable that runs underneath a row of chassis.
      let nx = len > 1e-6 ? -(m1.y - m0.y) / len : 0;
      let ny = len > 1e-6 ? (m1.x - m0.x) / len : -1;
      if (ny > 0 || (ny === 0 && nx > 0)) { nx = -nx; ny = -ny; }
      const under = l.a.p1 !== null && l.b.p1 !== null && l.a.p1.y > l.a.p0.y && l.b.p1.y > l.b.p0.y && Math.abs(m1.y - m0.y) < 0.5;
      if (under) { nx = 0; ny = 1; }
      // The break mark and a ⊘ in the middle of the cable sit where the label would be: move it further out.
      const marked = l.state === 'down' || (l.state === 'blocked' && l.blockedAt === null);
      const off = (marked ? 16 : 10) + (under ? 4 : 0);
      g.append(svgText('fa-netdiag__linklabel', mid.x + nx * off, mid.y + ny * off + 4, l.spec.label, 'middle'));
    }
    const name = `${KIND_ZH[l.spec.kind]} ${this.endName(l.a)} ↔ ${this.endName(l.b)}：${STATE_ZH[l.state]}`;
    const title = svgEl('title');
    title.textContent = name;
    g.append(title);
    const cls = ['fa-netdiag__link', `is-${l.spec.kind}`, `is-${l.state}`];
    if (this.selection?.type === 'link' && this.selection.id === l.spec.id) cls.push('is-selected');
    g.setAttribute('class', cls.join(' '));
    g.setAttribute('data-link', l.spec.id);
    g.setAttribute('tabindex', '0');
    g.setAttribute('role', 'button');
    g.setAttribute('aria-label', name);
    g.setAttribute('aria-pressed', cls.includes('is-selected') ? 'true' : 'false');
  }

  /** Which end of a link a reference means: `'a'`/`'b'`, an endpoint string, or a node id. */
  private whichEnd(l: LinkRec, ref: string): 'a' | 'b' | null {
    if (ref === 'a' || ref === 'b') return ref;
    if (ref === l.spec.a && ref !== l.spec.b) return 'a';
    if (ref === l.spec.b && ref !== l.spec.a) return 'b';
    const { node, port } = parseRef(ref);
    return this.endOf(l, node, port ?? undefined);
  }

  /** The end of a link that sits at a device (and, for a cable from a device to itself, at that port). */
  private endOf(l: LinkRec, device: string, port?: number | string): 'a' | 'b' | null {
    const atA = l.a.node.spec.id === device;
    const atB = l.b.node.spec.id === device;
    if (atA && !atB) return 'a';
    if (atB && !atA) return 'b';
    if (!atA || port === undefined) return null;
    const matches = (e: EndRec): boolean =>
      !!e.port && (e.port.name === String(port) || (typeof port === 'number' && e.node.ports[port - 1] === e.port));
    return matches(l.a) ? 'a' : matches(l.b) ? 'b' : null;
  }

  // ================================================================== interaction

  private setSelection(sel: NetSelection | null): void {
    const prev = this.selection;
    this.selection = sel;
    for (const s of [prev, sel]) {
      if (!s) continue;
      if (s.type === 'node') { const n = this.nodes.get(s.id); if (n) this.decorate(n); }
      else {
        const l = this.links.get(s.id);
        if (l) {
          const on = sel?.type === 'link' && sel.id === s.id;
          l.g.classList.toggle('is-selected', on);
          l.g.setAttribute('aria-pressed', on ? 'true' : 'false');
        }
      }
    }
  }

  private setPending(ref: string | null): void {
    const prev = this.pending;
    if (prev === ref) return;
    this.pending = ref;
    this.rubber?.remove();
    this.rubber = null;
    if (ref !== null) {
      const t = this.endTarget(ref);
      const p = t.port ? { x: t.port.cx, y: t.port.cy } : { x: t.node.spec.x, y: t.node.spec.y };
      this.rubber = svgEl('line', { class: 'fa-netdiag__rubber', x1: r1(p.x), y1: r1(p.y), x2: r1(p.x), y2: r1(p.y) });
      this.gMarks.appendChild(this.rubber);
    }
    this.refreshPorts();
  }

  private activate(target: EventTarget | null): boolean {
    const t = target as Element | null;
    if (!t || typeof t.closest !== 'function') return false;
    const nodeEl = t.closest('[data-node]');
    if (nodeEl) {
      this.activateNode(nodeEl.getAttribute('data-node') ?? '', t.closest('[data-port]')?.getAttribute('data-port') ?? null);
      return true;
    }
    const linkEl = t.closest('[data-link]');
    if (!linkEl) return false;
    const id = linkEl.getAttribute('data-link') ?? '';
    if (!this.links.has(id)) return false;
    this.setSelection({ type: 'link', id });
    this.opts.onSelectLink?.(id);
    return true;
  }

  private activateNode(id: string, portName: string | null): void {
    const n = this.nodes.get(id);
    if (!n) return;
    if (this.opts.connectable) {
      const port = portName !== null ? n.ports.find((p) => p.name === portName) ?? null : null;
      if (port && port.link === null) {
        // A free port: pick up a cable, put it back, or plug it in.
        const ref = `${id}:${port.name}`;
        const first = this.pending;
        if (first === null) this.setPending(ref);
        else {
          this.setPending(null);
          if (first !== ref) this.opts.onConnect?.(first, ref);
        }
        return;
      }
      if (this.pending !== null && n.ports.length === 0 && parseRef(this.pending).node !== id) {
        const first = this.pending;
        this.setPending(null);
        this.opts.onConnect?.(first, id);
        return;
      }
    }
    this.setSelection({ type: 'node', id });
    this.opts.onSelectNode?.(id);
  }

  private onClick = (ev: MouseEvent): void => { this.activate(ev.target); };

  private onKey = (ev: KeyboardEvent): void => {
    if (ev.key === 'Escape' && this.pending !== null) { this.setPending(null); return; }
    if (ev.key !== 'Enter' && ev.key !== ' ') return;
    if (this.activate(ev.target)) ev.preventDefault();
  };

  private onMove = (ev: PointerEvent): void => {
    if (!this.rubber) return;
    const ctm = this.svg.getScreenCTM();
    if (!ctm) return;
    const p = new DOMPoint(ev.clientX, ev.clientY).matrixTransform(ctm.inverse());
    this.rubber.setAttribute('x2', String(r1(p.x)));
    this.rubber.setAttribute('y2', String(r1(p.y)));
  };

  // ================================================================== animation internals

  /** True when animations should complete at once: reduced motion, hidden page, detached or destroyed diagram. */
  private instant(): boolean {
    if (this.destroyed || !this.svg.isConnected || document.hidden) return true;
    return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  private launch(pts: Pt[], label: string | null | undefined, tone: NetTone, durationMs: number): Promise<void> {
    return new Promise((resolve) => {
      const cum = [0];
      for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
      const g = svgEl('g', { class: `fa-netdiag__pkt is-${tone}` });
      let lab: SVGGElement | null = null;
      let labW = 0;
      if (label) {
        const w = textWidth(label, 11.5, { bold: true }) + 13;
        labW = w;
        lab = svgEl('g');
        lab.append(
          svgEl('rect', { class: 'fa-netdiag__pktpill', x: r1(-w / 2), y: -28, width: r1(w), height: 17, rx: 8.5 }),
          svgText('fa-netdiag__pkttext', 0, -15.5, label, 'middle'),
        );
        g.appendChild(lab);
      }
      g.appendChild(svgEl('circle', { class: 'fa-netdiag__pktdot', r: 6.5 }));
      const p: Packet = { g, lab, pts, cum, t0: performance.now(), dur: Math.max(60, durationMs), resolve, labW, lx: 0, ly: 0, labT: '', hidden: false };
      this.packets.add(p);
      this.place(p, 0);
      this.declutter();
      this.gPackets.appendChild(g);
      if (!this.raf) this.raf = requestAnimationFrame(this.frame);
    });
  }

  private place(p: Packet, u: number): void {
    const total = p.cum[p.cum.length - 1];
    const d = u * total;
    let i = 1;
    while (i < p.cum.length - 1 && p.cum[i] < d) i++;
    const seg = p.cum[i] - p.cum[i - 1];
    const t = seg > 1e-6 ? (d - p.cum[i - 1]) / seg : 0;
    const a = p.pts[i - 1];
    const b = p.pts[i] ?? a;
    const x = a.x + (b.x - a.x) * t;
    const y = a.y + (b.y - a.y) * t;
    p.g.setAttribute('transform', `translate(${r1(x)} ${r1(y)})`);
    if (!p.lab) return;
    // Keep the label inside the drawing: below the dot close to the top edge, shifted sideways at the left and right edges.
    const dy = y < 32 ? 43 : 0;
    const half = p.labW / 2 + 2;
    const dx = this.vbWidth > 2 * half ? Math.max(half, Math.min(this.vbWidth - half, x)) - x : 0;
    p.lx = x + dx;
    p.ly = y - 28 + dy;
    const shift = `translate(${r1(dx)} ${dy})`;
    if (shift !== p.labT) {
      p.labT = shift;
      p.lab.setAttribute('transform', shift);
    }
  }

  /**
   * Copies of a flooded frame leave neighbouring ports at the same moment: show a label only where
   * it does not cover the label of an earlier frame. Labels come back as the copies fan out.
   */
  private declutter(): void {
    const shown: Box[] = [];
    for (const p of this.packets) {
      if (!p.lab) continue;
      const box: Box = { x: p.lx - p.labW / 2 - 1, y: p.ly - 1, w: p.labW + 2, h: 19 };
      const hide = shown.some((q) => box.x < q.x + q.w && q.x < box.x + box.w && box.y < q.y + q.h && q.y < box.y + box.h);
      if (hide !== p.hidden) {
        p.hidden = hide;
        p.lab.style.display = hide ? 'none' : '';
      }
      if (!hide) shown.push(box);
    }
  }

  private frame = (now: number): void => {
    this.raf = 0;
    for (const p of [...this.packets]) {
      const t = Math.max(0, Math.min(1, (now - p.t0) / p.dur));
      this.place(p, t < 0.5 ? 2 * t * t : 1 - (2 - 2 * t) ** 2 / 2);
      if (t >= 1) {
        this.packets.delete(p);
        p.g.remove();
        p.resolve();
      }
    }
    this.declutter();
    if (this.packets.size && !this.destroyed) this.raf = requestAnimationFrame(this.frame);
  };

  private wait(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const w: Waiter = { id: 0, done: resolve };
      w.id = window.setTimeout(() => { this.waiters.delete(w); resolve(); }, ms);
      this.waiters.add(w);
    });
  }

  private async runStep(step: TraceStep, o: NetPlayOptions, animated: boolean): Promise<void> {
    const speed = o.speed !== undefined && o.speed > 0 ? o.speed : 1;
    const still = !animated || this.instant();
    o.onStep?.(step);
    if (step.moving) {
      const jobs: Promise<void>[] = [];
      for (const e of step.events) {
        o.onEvent?.(e);
        if (still) continue;
        const l = this.linkFor(e);
        if (!l) continue;
        const custom = o.label?.(e);
        const label = custom !== undefined ? custom : e.frame ? shortFrameLabel(e.frame) : null;
        const pts = this.endOf(l, e.device, e.port) === 'b' ? [...l.pts].reverse() : l.pts.slice();
        jobs.push(this.launch(pts, label, o.tone?.(e) ?? defaultTone(e), (o.hopMs ?? 550) / speed));
      }
      if (jobs.length) await Promise.all(jobs);
      return;
    }
    let marked = false;
    for (const e of step.events) {
      o.onEvent?.(e);
      if (e.kind === 'drop') {
        const pt = this.eventPoint(e);
        if (pt) { this.addDrop(pt, e.reason ? `丟棄：${REASON_ZH[e.reason] ?? e.reason}` : '丟棄'); marked = true; }
      } else if (e.kind === 'deliver' && !still) {
        const n = this.nodes.get(e.device);
        if (n) { this.pulse(n); marked = true; }
      }
    }
    if (marked && !still) await this.wait(220 / speed);
  }

  /** The diagram link a movement event travels on: by link id, else by the port it leaves from. */
  private linkFor(e: TraceEvent): LinkRec | null {
    const byId = e.linkId !== undefined ? this.links.get(e.linkId) : undefined;
    if (byId && (byId.a.node.spec.id === e.device || byId.b.node.spec.id === e.device)) return byId;
    const n = this.nodes.get(e.device);
    if (!n || e.port === undefined) return null;
    const port = n.ports.find((p) => p.name === String(e.port)) ?? n.ports[e.port - 1];
    return port?.link ? this.links.get(port.link) ?? null : null;
  }

  /** Where to put a mark for something that happened at a device (at the cable it concerns, if known). */
  private eventPoint(e: TraceEvent): Pt | null {
    const n = this.nodes.get(e.device);
    if (!n) return null;
    let end: EndRec | null = null;
    const byId = e.linkId !== undefined ? this.links.get(e.linkId) : undefined;
    if (byId) {
      const which = this.endOf(byId, e.device, e.port);
      end = which === 'a' ? byId.a : which === 'b' ? byId.b : null;
    }
    if (!end && e.port !== undefined && n.ports.length) {
      const port = n.ports.find((p) => p.name === String(e.port)) ?? n.ports[e.port - 1];
      const l = port?.link ? this.links.get(port.link) : undefined;
      if (l && port) end = l.a.port === port ? l.a : l.b;
      else if (port) return { x: port.cx, y: port.cy - PORT_H / 2 - 12 };
    }
    if (!end && n.ports.length === 0) {
      const mine = [...this.links.values()].filter((l) => l.a.node === n || l.b.node === n);
      if (mine.length === 1) end = mine[0].a.node === n ? mine[0].a : mine[0].b;
    }
    if (!end) return { x: n.box.x + n.box.w - 3, y: n.box.y + 3 };
    if (end.p1) return end.p1;
    const l = [...this.links.values()].find((x) => x.a === end || x.b === end);
    const next = l ? (l.a === end ? l.pts[1] : l.pts[l.pts.length - 2]) : undefined;
    return next ? along(end.p0, next, 10) : end.p0;
  }

  private addDrop(pt: Pt, title: string): void {
    if (this.drops.some((d) => Math.hypot(d.x - pt.x, d.y - pt.y) < 4)) return;
    const g = svgEl('g', { transform: `translate(${r1(pt.x)} ${r1(pt.y)})` });
    const inner = svgEl('g', { class: 'fa-netdiag__drop' });
    const t = svgEl('title');
    t.textContent = title;
    inner.append(svgEl('circle', { r: 8.5 }), svgEl('path', { d: 'M-4 -4L4 4M4 -4L-4 4' }), t);
    g.appendChild(inner);
    this.gMarks.appendChild(g);
    this.drops.push({ x: pt.x, y: pt.y, g });
    if (this.drops.length > 24) this.drops.shift()?.g.remove();
  }

  private pulse(n: NodeRec): void {
    const ring = svgEl('rect', { class: 'fa-netdiag__pulse', x: r1(n.box.x - 3), y: r1(n.box.y - 3), width: r1(n.box.w + 6), height: r1(n.box.h + 6), rx: 10 });
    this.gMarks.appendChild(ring);
    void this.wait(650).then(() => ring.remove());
  }
}
