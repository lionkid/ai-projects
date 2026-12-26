/**
 * WiringBench: an SVG "workbench" of devices with terminals that the learner connects with
 * wires by clicking one terminal and then another. It is a view/editor only and knows nothing
 * about electricity: `WiringLab` (wiringLab.ts) couples it to the circuit solver, and lessons
 * that only need connectivity (an RS-485 daisy chain) use it directly.
 *
 * Coordinates are viewBox units. The drawing scales with its container and scrolls
 * horizontally when the container is narrower than `minWidth`.
 *
 *   const bench = new WiringBench(host, { width: 640, height: 260, onChange: () => check() });
 *   bench.addDevice({ id: 'gw', title: 'GW1 閘道器', x: 20, y: 30, w: 120, h: 110,
 *     terminals: [{ id: 'A', x: 120, y: 40, side: 'right' }, { id: 'B', x: 120, y: 68, side: 'right' }] });
 *   bench.addWire('gw.A', 'vfd.A', { fixed: true });
 *   bench.isWired('gw.B', 'pm1.B');          // connectivity through any number of wires
 */
import './wiring.css';
import { el, svgEl } from './dom';

/** Edge of a device a terminal sits on; wires leave the terminal in this direction. */
export type TerminalSide = 'left' | 'right' | 'top' | 'bottom';
/** Colour family of a wire or terminal (`--wire-hot`, `--wire-0v`, …); `'none'` is neutral. */
export type WireTone = 'hot' | '0v' | 'mid' | 'float' | 'pe' | 'data' | 'none';
/**
 * What a click does. `'wire'`: connect terminals / select wires. `'probe'`: place the two
 * voltmeter probes on terminals. `'clamp'`: pick a wire (current measurement).
 */
export type BenchMode = 'wire' | 'probe' | 'clamp';

export interface BenchTerminal {
  /** Terminal name; the full reference is `'deviceId.terminalId'`. */
  id: string;
  /** Text shown next to the terminal (default: the id). */
  label?: string;
  /** Position relative to the device's top-left corner. */
  x: number;
  y: number;
  side: TerminalSide;
  /** Free-form marker copied to `data-role` (a CSS / test hook). */
  role?: string;
  /** Label position relative to the terminal; by default it is placed inside the device. */
  lx?: number;
  ly?: number;
  anchor?: 'start' | 'middle' | 'end';
}

/** A clickable or pressable part of a device drawing, registered with `bench.hotspot()`. */
export interface BenchHotspot {
  /** Unique within the device and stable between renders (keyboard focus follows it). */
  key: string;
  /** Accessible name, zh-TW, e.g. `'按鈕 S1'`. */
  label: string;
  /** Pointer or key goes down / up: for things that are held (a pushbutton). */
  onPress?(): void;
  onRelease?(): void;
  /** A complete click or key press. */
  onClick?(): void;
}

export interface BenchDevice {
  id: string;
  /** Shown in the device header; also used in hints and accessible names. */
  title: string;
  subtitle?: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** CSS hook: the device group gets the class `kind-<kind>`. */
  kind?: string;
  terminals: BenchTerminal[];
  /** Draw the artwork into `g` (device-local coordinates). Called again by `bench.refresh()`. */
  render?(g: SVGGElement, bench: WiringBench): void;
  /** Whole-device interaction, for simple devices; use `bench.hotspot()` for parts of a drawing. */
  onPress?(): void;
  onRelease?(): void;
  onClick?(): void;
  /** Do not draw the standard body and header: `render` draws everything. */
  bare?: boolean;
  /** Put the title at the bottom edge instead of the top (for devices with terminals on top). */
  titleBottom?: boolean;
}

export interface BenchWire {
  readonly id: string;
  /** `'deviceId.terminalId'` */
  readonly a: string;
  readonly b: string;
  /** Pre-installed wire: drawn thinner, the learner cannot remove it. */
  readonly fixed: boolean;
  /** Fixed insulation colour (any CSS colour); overrides the tone colour. */
  readonly color?: string;
}

export interface BenchWireSpec { a: string; b: string; id?: string; fixed?: boolean; color?: string }

export interface WireChange { type: 'add' | 'remove'; wire: BenchWire }

export interface WireStyle {
  tone?: WireTone;
  /**
   * Moving dots and an arrow: the sign is the direction (positive = from the wire's `a` end to
   * its `b` end), the magnitude 1–3 the speed; 0 switches it off.
   */
  flow?: number;
  /** Small text at the middle of the wire, e.g. `'12.0 mA'`; empty string removes it. */
  label?: string;
  /** Draw a break mark in the middle of the wire. */
  broken?: boolean;
}

export interface TerminalStyle {
  tone?: WireTone;
  /** Small value tag outside the terminal, e.g. `'24.0 V'`; empty string removes it. */
  label?: string;
  /** Pulsing ring that draws attention to the terminal. */
  highlight?: boolean;
}

export interface BenchProbes { red: string | null; black: string | null }

export interface WiringBenchOptions {
  /** Size of the drawing in viewBox units. */
  width: number;
  height: number;
  /** May the learner add and remove wires? Default true. */
  editable?: boolean;
  /** CSS px below which the bench scrolls horizontally instead of shrinking (default 0.86 × width). */
  minWidth?: number;
  /** Show the line of contextual help under the bench (default true). */
  hint?: boolean;
  /** Accessible name of the drawing (default 「接線工作台」). */
  label?: string;
  /** The learner added or removed a wire. Programmatic changes do not fire it. */
  onChange?(wires: BenchWire[], change: WireChange): void;
  /** Probe mode: both probes are placed (`a` = red / +, `b` = black / −). */
  onProbe?(a: string, b: string): void;
  /** Probe mode: any change of the probes made by the learner, including the first probe. */
  onProbeChange?(probes: BenchProbes): void;
  /** Clamp mode: the learner picked a wire. */
  onPickWire?(wireId: string): void;
  /** Veto a connection: return `true` or a zh-TW reason that is shown to the learner. */
  canConnect?(a: string, b: string): true | string;
}

// ---------------------------------------------------------------------------------------------

type SvgAttrs = Record<string, string | number>;

function node<K extends keyof SVGElementTagNameMap>(tag: K, attrs?: SvgAttrs, text?: string): SVGElementTagNameMap[K] {
  const n = svgEl(tag, attrs);
  if (text !== undefined) n.textContent = text;
  return n;
}

const DIRS: Record<TerminalSide, readonly [number, number]> = { left: [-1, 0], right: [1, 0], top: [0, -1], bottom: [0, 1] };
const TONES: readonly WireTone[] = ['hot', '0v', 'mid', 'float', 'pe', 'data', 'none'];
const r1 = (x: number): number => Math.round(x * 10) / 10;

interface Curve { d: string; mx: number; my: number; angle: number }

/** Cubic from (ax, ay) leaving towards `sa` to (bx, by) arriving from `sb` (or freely when null). */
function curve(ax: number, ay: number, sa: TerminalSide, bx: number, by: number, sb: TerminalSide | null): Curve {
  const dist = Math.hypot(bx - ax, by - ay);
  const k = Math.min(130, Math.max(26, dist * 0.42));
  const c1x = ax + DIRS[sa][0] * k, c1y = ay + DIRS[sa][1] * k;
  const c2x = sb ? bx + DIRS[sb][0] * k : bx, c2y = sb ? by + DIRS[sb][1] * k : by;
  // Point and tangent at t = 0.5.
  const mx = (ax + 3 * c1x + 3 * c2x + bx) / 8, my = (ay + 3 * c1y + 3 * c2y + by) / 8;
  const angle = (Math.atan2(by + c2y - c1y - ay, bx + c2x - c1x - ax) * 180) / Math.PI;
  return { d: `M${r1(ax)},${r1(ay)} C${r1(c1x)},${r1(c1y)} ${r1(c2x)},${r1(c2y)} ${r1(bx)},${r1(by)}`, mx, my, angle };
}

interface DeviceRec {
  spec: BenchDevice;
  g: SVGGElement;
  art: SVGGElement;
  titleEl: SVGTextElement | null;
  subEl: SVGTextElement | null;
  hot: Map<string, BenchHotspot>;
  refs: string[];
}

interface TermRec {
  ref: string;
  dev: DeviceRec;
  spec: BenchTerminal;
  x: number;
  y: number;
  g: SVGGElement;
  tagEl: SVGTextElement | null;
  tone: WireTone;
  name: string;
}

interface WireRec {
  wire: BenchWire;
  g: SVGGElement;
  paths: SVGPathElement[];
  core: SVGPathElement;
  arrow: SVGPathElement;
  mark: SVGGElement;
  labelEl: SVGTextElement;
  titleEl: SVGTitleElement;
  style: Required<WireStyle>;
  geo: Curve;
}

let benchSeq = 0;

export class WiringBench {
  /** Root element (scroll container + hint line). */
  readonly el: HTMLDivElement;
  readonly svg: SVGSVGElement;
  readonly width: number;
  readonly height: number;

  private readonly opts: WiringBenchOptions;
  private readonly ac = new AbortController();
  private readonly gDevices: SVGGElement;
  private readonly gWires: SVGGElement;
  private readonly gTerms: SVGGElement;
  private readonly rubber: SVGPathElement;
  private readonly removeCtl: SVGGElement;
  private readonly probeEls: { red: SVGGElement; black: SVGGElement };
  private readonly clampEl: SVGGElement;
  private readonly hintEl: HTMLDivElement | null;
  private readonly devs = new Map<string, DeviceRec>();
  private readonly terms = new Map<string, TermRec>();
  private readonly wireRecs = new Map<string, WireRec>();
  private wireSeq = 0;
  private _mode: BenchMode = 'wire';
  private _editable: boolean;
  private armed: string | null = null;
  private selected: string | null = null;
  private probeState: BenchProbes = { red: null, black: null };
  private clamped: string | null = null;
  private notice: { text: string; tone: 'info' | 'warn' } | null = null;
  private customHint: string | null = null;
  private rendering: DeviceRec | null = null;
  private refreshing = false;
  private pressed: { rec: DeviceRec; key: string; pointerId: number; viaKey: boolean } | null = null;

  constructor(parent: HTMLElement, opts: WiringBenchOptions) {
    this.opts = opts;
    this.width = opts.width;
    this.height = opts.height;
    this._editable = opts.editable ?? true;
    const signal = this.ac.signal;
    const uid = `fa-bench-${++benchSeq}`;

    this.svg = node('svg', {
      class: 'fa-bench fa-surface mode-wire', viewBox: `0 0 ${opts.width} ${opts.height}`,
      role: 'group', 'aria-label': opts.label ?? '接線工作台',
    });
    this.svg.style.minWidth = `${Math.round(opts.minWidth ?? opts.width * 0.86)}px`;
    this.svg.style.maxWidth = `${Math.round(opts.width * 1.25)}px`;
    this.svg.classList.toggle('editable', this._editable);

    const defs = node('defs');
    const pattern = node('pattern', { id: `${uid}-dots`, width: 20, height: 20, patternUnits: 'userSpaceOnUse' });
    pattern.appendChild(node('circle', { class: 'fa-bench-dot', cx: 10, cy: 10, r: 0.9 }));
    defs.appendChild(pattern);
    const bg = node('rect', { class: 'fa-bench-bg', x: 0, y: 0, width: opts.width, height: opts.height });
    const dots = node('rect', { x: 0, y: 0, width: opts.width, height: opts.height, fill: `url(#${uid}-dots)`, 'pointer-events': 'none' });
    this.gDevices = node('g', { class: 'fa-bench-devices' });
    this.gWires = node('g', { class: 'fa-bench-wires' });
    this.gTerms = node('g', { class: 'fa-bench-terms' });
    const overlay = node('g', { class: 'fa-bench-overlay' });

    this.rubber = node('path', { class: 'fa-bench-rubber' });
    this.clampEl = node('g', { class: 'fa-bench-clamp' });
    this.clampEl.append(node('circle', { r: 10 }), node('path', { d: 'M0,10 V22' }));
    this.probeEls = { red: this.makeProbe('red'), black: this.makeProbe('black') };
    this.removeCtl = node('g', { class: 'fa-bench-remove', tabindex: 0, role: 'button', 'aria-label': '移除這條導線' });
    this.removeCtl.append(node('rect', { x: -33, y: -13, width: 66, height: 26, rx: 13 }), node('text', { x: 0, y: 0.5 }, '✕ 移除'));
    overlay.append(this.rubber, this.clampEl, this.probeEls.black, this.probeEls.red, this.removeCtl);
    for (const e of [this.rubber, this.clampEl, this.probeEls.red, this.probeEls.black, this.removeCtl]) e.style.display = 'none';

    this.svg.append(defs, bg, dots, this.gDevices, this.gWires, this.gTerms, overlay);
    this.hintEl = opts.hint === false ? null : el('div', { class: 'fa-bench-hint', role: 'status', 'aria-live': 'polite' });
    this.el = el('div', { class: 'fa-bench-box' }, el('div', { class: 'fa-bench-wrap' }, this.svg as unknown as Node), this.hintEl);
    parent.appendChild(this.el);

    // Anything that is not a terminal, wire, control or hotspot counts as "empty": cancel.
    this.svg.addEventListener('click', (ev) => {
      const t = ev.target as Element;
      if (t.closest('.fa-bench-term, .fa-bench-wire, .fa-bench-remove, .fa-bench-hot')) return;
      this.cancel();
    }, { signal });
    this.svg.addEventListener('pointermove', (ev) => {
      if (this.armed === null) return;
      const p = this.toLocal(ev.clientX, ev.clientY);
      const a = this.terms.get(this.armed);
      if (a && p) this.showRubber(curve(a.x, a.y, a.spec.side, p.x, p.y, null).d);
    }, { signal });
    this.svg.addEventListener('pointerleave', () => { this.rubber.style.display = 'none'; }, { signal });
    this.el.addEventListener('keydown', (ev) => this.onKey(ev), { signal });
    const remove = (ev: Event): void => { ev.stopPropagation(); this.removeSelected(); };
    this.removeCtl.addEventListener('click', remove, { signal });
    this.removeCtl.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); remove(ev); }
    }, { signal });
    this.paintHint();
  }

  // ---- devices

  addDevice(spec: BenchDevice): void {
    if (this.devs.has(spec.id)) throw new Error(`WiringBench: duplicate device id "${spec.id}"`);
    const signal = this.ac.signal;
    const g = node('g', { class: `fa-bench-dev${spec.kind ? ` kind-${spec.kind}` : ''}`, transform: `translate(${spec.x},${spec.y})`, 'data-id': spec.id });
    let titleEl: SVGTextElement | null = null;
    let subEl: SVGTextElement | null = null;
    if (!spec.bare) {
      g.appendChild(node('rect', { class: 'body', x: 0, y: 0, width: spec.w, height: spec.h, rx: 8 }));
      const ty = spec.titleBottom ? spec.h - (spec.subtitle ? 21 : 7.5) : 16.5;
      titleEl = node('text', { class: 'title', x: 9, y: ty }, spec.title);
      subEl = node('text', { class: 'sub', x: 9, y: ty + 14.5 }, spec.subtitle ?? '');
      g.append(titleEl, subEl);
    }
    const art = node('g', { class: 'fa-bench-art' });
    g.appendChild(art);
    const rec: DeviceRec = { spec, g, art, titleEl, subEl, hot: new Map(), refs: [] };
    if (spec.onPress || spec.onRelease || spec.onClick) {
      rec.hot.set('', { key: '', label: spec.title, onPress: spec.onPress, onRelease: spec.onRelease, onClick: spec.onClick });
      this.markHot(g, rec.hot.get('')!);
    }
    this.devs.set(spec.id, rec);
    this.gDevices.appendChild(g);

    for (const t of spec.terminals) {
      const ref = `${spec.id}.${t.id}`;
      if (this.terms.has(ref)) throw new Error(`WiringBench: duplicate terminal "${ref}"`);
      const label = t.label ?? t.id;
      const name = `${spec.title} ${label}`.trim();
      const tg = node('g', {
        class: `fa-bench-term side-${t.side} tone-none`, transform: `translate(${spec.x + t.x},${spec.y + t.y})`,
        tabindex: 0, role: 'button', 'aria-label': `端子 ${name}`, 'data-ref': ref,
      });
      if (t.role) tg.setAttribute('data-role', t.role);
      const inside: Record<TerminalSide, [number, number, 'start' | 'middle' | 'end']> = {
        left: [11, 0.5, 'start'], right: [-11, 0.5, 'end'], top: [0, 19, 'middle'], bottom: [0, -17, 'middle'],
      };
      const [dx, dy, anchor] = inside[t.side];
      tg.append(
        node('circle', { class: 'halo', r: 11.5 }),
        node('circle', { class: 'hit', r: 14 }),
        node('circle', { class: 'ring', r: 6.5 }),
        node('path', { class: 'slot', d: 'M-3,3 L3,-3' }),
        node('text', { class: 'lbl', x: t.lx ?? dx, y: t.ly ?? dy, 'text-anchor': t.anchor ?? anchor }, label),
      );
      tg.addEventListener('click', (ev) => { ev.stopPropagation(); this.onTerminal(ref); }, { signal });
      tg.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); this.onTerminal(ref); }
      }, { signal });
      tg.addEventListener('focus', () => {
        // Keyboard users get the preview towards the focused terminal.
        const a = this.armed !== null ? this.terms.get(this.armed) : undefined;
        const b = this.terms.get(ref);
        if (a && b && a !== b && tg.matches(':focus-visible')) this.showRubber(curve(a.x, a.y, a.spec.side, b.x, b.y, b.spec.side).d);
      }, { signal });
      this.gTerms.appendChild(tg);
      this.terms.set(ref, { ref, dev: rec, spec: t, x: spec.x + t.x, y: spec.y + t.y, g: tg, tagEl: null, tone: 'none', name });
      rec.refs.push(ref);
    }

    g.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0 || this.pressed) return;
      const hot = this.hotAt(rec, ev.target);
      if (!hot || (!hot.onPress && !hot.onRelease)) return;
      ev.preventDefault();
      try { g.setPointerCapture(ev.pointerId); } catch { /* synthetic event without an active pointer */ }
      this.pressed = { rec, key: hot.key, pointerId: ev.pointerId, viaKey: false };
      hot.onPress?.();
    }, { signal });
    const pointerEnd = (ev: PointerEvent, completed: boolean): void => {
      const p = this.pressed;
      if (!p || p.rec !== rec || p.viaKey || p.pointerId !== ev.pointerId) return;
      this.pressed = null;
      const hot = rec.hot.get(p.key);
      hot?.onRelease?.();
      if (completed) hot?.onClick?.();
    };
    g.addEventListener('pointerup', (ev) => pointerEnd(ev, true), { signal });
    g.addEventListener('pointercancel', (ev) => pointerEnd(ev, false), { signal });
    g.addEventListener('click', (ev) => {
      const hot = this.hotAt(rec, ev.target);
      // Press-type hotspots get their click from pointerup (the art may be re-rendered meanwhile).
      if (hot && !hot.onPress && !hot.onRelease) hot.onClick?.();
    }, { signal });
    g.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Enter' && ev.key !== ' ') return;
      const hot = this.hotAt(rec, ev.target);
      if (!hot) return;
      ev.preventDefault();
      if (ev.repeat || this.pressed) return;
      this.pressed = { rec, key: hot.key, pointerId: -1, viaKey: true };
      hot.onPress?.();
    }, { signal });
    const keyEnd = (completed: boolean): void => {
      const p = this.pressed;
      if (!p || p.rec !== rec || !p.viaKey) return;
      this.pressed = null;
      const hot = rec.hot.get(p.key);
      hot?.onRelease?.();
      if (completed) hot?.onClick?.();
    };
    g.addEventListener('keyup', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') keyEnd(true); }, { signal });
    g.addEventListener('focusout', () => { if (!this.refreshing) keyEnd(false); }, { signal });

    this.renderDevice(rec);
  }

  /** Remove a device together with its wires. */
  removeDevice(id: string): boolean {
    const rec = this.devs.get(id);
    if (!rec) return false;
    if (this.pressed?.rec === rec) this.pressed = null;
    for (const w of this.wires) if (rec.refs.includes(w.a) || rec.refs.includes(w.b)) this.removeWire(w.id);
    for (const ref of rec.refs) {
      if (this.armed === ref) this.disarm();
      if (this.probeState.red === ref || this.probeState.black === ref) this.setProbes(null, null);
      this.terms.get(ref)?.g.remove();
      this.terms.delete(ref);
    }
    rec.g.remove();
    this.devs.delete(id);
    this.paintHint();
    return true;
  }

  hasDevice(id: string): boolean { return this.devs.has(id); }

  hasTerminal(ref: string): boolean { return this.terms.has(ref); }

  /** Change the header texts of a device. */
  setDeviceText(id: string, text: { title?: string; subtitle?: string }): void {
    const rec = this.devs.get(id);
    if (!rec) return;
    if (text.title !== undefined && rec.titleEl && rec.titleEl.textContent !== text.title) rec.titleEl.textContent = text.title;
    if (text.subtitle !== undefined && rec.subEl && rec.subEl.textContent !== text.subtitle) rec.subEl.textContent = text.subtitle;
  }

  /** Run `render()` again for one device (or all of them) after its state changed. */
  refresh(id?: string): void {
    if (id === undefined) { for (const rec of this.devs.values()) this.renderDevice(rec); return; }
    const rec = this.devs.get(id);
    if (rec) this.renderDevice(rec);
  }

  /**
   * Make a part of the drawing clickable / pressable and keyboard-operable. Only valid inside a
   * device's `render()`; the registration lasts until the next render of that device.
   */
  hotspot(target: SVGElement, h: BenchHotspot): void {
    const rec = this.rendering;
    if (!rec) throw new Error('WiringBench.hotspot() may only be called inside a device render()');
    if (!h.key) throw new Error('WiringBench.hotspot(): key must not be empty');
    rec.hot.set(h.key, h);
    this.markHot(target, h);
  }

  /** Position of a terminal in viewBox units. */
  terminalPosition(ref: string): { x: number; y: number } | null {
    const t = this.terms.get(ref);
    return t ? { x: t.x, y: t.y } : null;
  }

  /** Display name of a terminal: device title + terminal label. */
  terminalName(ref: string): string { return this.terms.get(ref)?.name ?? ref; }

  private markHot(target: SVGElement, h: BenchHotspot): void {
    target.setAttribute('data-hot', h.key);
    target.setAttribute('tabindex', '0');
    target.setAttribute('role', 'button');
    target.setAttribute('aria-label', h.label);
    target.classList.add('fa-bench-hot');
    target.classList.toggle('press', !!(h.onPress || h.onRelease));
  }

  private hotAt(rec: DeviceRec, target: EventTarget | null): BenchHotspot | null {
    const e = target instanceof Element ? target.closest('[data-hot]') : null;
    if (!e || !rec.g.contains(e)) return null;
    return rec.hot.get(e.getAttribute('data-hot') ?? '') ?? null;
  }

  private renderDevice(rec: DeviceRec): void {
    if (!rec.spec.render) return;
    // Keep keyboard focus on the same hotspot across the re-render.
    const active = document.activeElement;
    const focusKey = active instanceof Element && rec.art.contains(active) ? active.getAttribute('data-hot') : null;
    this.refreshing = true;
    try {
      rec.art.replaceChildren();
      for (const key of [...rec.hot.keys()]) if (key !== '') rec.hot.delete(key);
      this.rendering = rec;
      rec.spec.render(rec.art, this);
    } finally {
      this.rendering = null;
      if (focusKey) {
        const next = [...rec.art.querySelectorAll<SVGElement>('[data-hot]')].find((e) => e.getAttribute('data-hot') === focusKey);
        next?.focus({ preventScroll: true });
      }
      this.refreshing = false;
    }
  }

  // ---- wires

  /** All wires, in the order they were added. */
  get wires(): BenchWire[] { return [...this.wireRecs.values()].map((r) => r.wire); }

  /** Add a wire from code (does not fire `onChange`). */
  addWire(a: string, b: string, o: { id?: string; fixed?: boolean; color?: string } = {}): BenchWire {
    const ta = this.terms.get(a), tb = this.terms.get(b);
    if (!ta || !tb) throw new Error(`WiringBench: unknown terminal "${ta ? b : a}"`);
    if (a === b) throw new Error(`WiringBench: cannot wire "${a}" to itself`);
    let id = o.id;
    if (id === undefined) { do { id = `u${++this.wireSeq}`; } while (this.wireRecs.has(id)); }
    else if (this.wireRecs.has(id)) throw new Error(`WiringBench: duplicate wire id "${id}"`);
    const wire: BenchWire = { id, a, b, fixed: !!o.fixed, color: o.color };
    const signal = this.ac.signal;

    const g = node('g', { class: `fa-bench-wire ${wire.fixed ? 'fixed' : 'user'} tone-none`, 'data-id': id });
    const titleEl = node('title', undefined, `導線：${ta.name} ↔ ${tb.name}`);
    const hit = node('path', { class: 'hit' });
    const casing = node('path', { class: 'casing' });
    const core = node('path', { class: 'core' });
    const flow = node('path', { class: 'flow' });
    const arrow = node('path', { class: 'arrow', d: 'M-5.5,-5 L5.5,0 L-5.5,5 Z' });
    const mark = node('g', { class: 'break' });
    mark.append(node('rect', { x: -4, y: -5, width: 8, height: 10 }), node('path', { d: 'M-7,7 L-2,-7 M2,7 L7,-7' }));
    const labelEl = node('text', { class: 'wlabel' });
    if (wire.color) core.style.stroke = wire.color;
    arrow.style.display = mark.style.display = labelEl.style.display = 'none';
    g.append(titleEl, hit, casing, core, flow, arrow, mark, labelEl);
    g.addEventListener('click', (ev) => { ev.stopPropagation(); this.onWire(id); }, { signal });
    g.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); this.onWire(id); }
    }, { signal });

    // Pre-installed wires stay underneath the learner's wires.
    const firstUser = wire.fixed ? this.gWires.querySelector('.fa-bench-wire.user') : null;
    this.gWires.insertBefore(g, firstUser);
    const rec: WireRec = {
      wire, g, paths: [hit, casing, core, flow], core, arrow, mark, labelEl, titleEl,
      style: { tone: 'none', flow: 0, label: '', broken: false }, geo: curve(ta.x, ta.y, ta.spec.side, tb.x, tb.y, tb.spec.side),
    };
    this.wireRecs.set(id, rec);
    this.layoutWire(rec);
    this.syncWireFocus(rec);
    this.syncWired();
    return wire;
  }

  /** Remove a wire from code (does not fire `onChange`). */
  removeWire(id: string): boolean {
    const rec = this.wireRecs.get(id);
    if (!rec) return false;
    rec.g.remove();
    this.wireRecs.delete(id);
    if (this.selected === id) this.select(null);
    if (this.clamped === id) this.setClamp(null);
    this.syncWired();
    return true;
  }

  /** Replace ALL wires (fixed ones included) by the given list. */
  setWires(list: readonly BenchWireSpec[]): void {
    this.clearWires({ includeFixed: true });
    for (const w of list) this.addWire(w.a, w.b, w);
  }

  /** Remove the learner's wires, or every wire with `includeFixed`. */
  clearWires(o: { includeFixed?: boolean } = {}): void {
    for (const w of this.wires) if (o.includeFixed || !w.fixed) this.removeWire(w.id);
  }

  wire(id: string): BenchWire | undefined { return this.wireRecs.get(id)?.wire; }

  /** The wire that directly joins two terminals (in either direction). */
  findWire(a: string, b: string): BenchWire | undefined {
    for (const r of this.wireRecs.values()) {
      const w = r.wire;
      if ((w.a === a && w.b === b) || (w.a === b && w.b === a)) return w;
    }
    return undefined;
  }

  /** Wires attached to a terminal. */
  wiresAt(ref: string): BenchWire[] { return this.wires.filter((w) => w.a === ref || w.b === ref); }

  /** All terminals joined to `ref` through any number of wires, `ref` included. */
  netOf(ref: string): string[] {
    const seen = new Set<string>([ref]);
    const queue = [ref];
    const all = this.wires;
    while (queue.length) {
      const t = queue.pop()!;
      for (const w of all) {
        const other = w.a === t ? w.b : w.b === t ? w.a : null;
        if (other !== null && !seen.has(other)) { seen.add(other); queue.push(other); }
      }
    }
    return [...seen];
  }

  /** Connectivity through wires only (daisy chains count; nothing passes through a device). */
  isWired(a: string, b: string): boolean { return this.netOf(a).includes(b); }

  private layoutWire(rec: WireRec): void {
    const { geo } = rec;
    for (const p of rec.paths) p.setAttribute('d', geo.d);
    const at = `translate(${r1(geo.mx)},${r1(geo.my)})`;
    rec.mark.setAttribute('transform', `${at} rotate(${r1(geo.angle)})`);
    this.paintWire(rec);
  }

  private paintWire(rec: WireRec): void {
    const { style, geo, g } = rec;
    for (const t of TONES) g.classList.toggle(`tone-${t}`, t === style.tone);
    const level = style.broken ? 0 : Math.min(3, Math.round(Math.abs(style.flow)));
    g.classList.toggle('flowing', level > 0);
    g.classList.toggle('flow-rev', style.flow < 0);
    for (let i = 1; i <= 3; i++) g.classList.toggle(`flow-${i}`, level === i);
    rec.arrow.style.display = level > 0 ? '' : 'none';
    rec.arrow.setAttribute('transform', `translate(${r1(geo.mx)},${r1(geo.my)}) rotate(${r1(geo.angle + (style.flow < 0 ? 180 : 0))})`);
    rec.mark.style.display = style.broken ? '' : 'none';
    rec.labelEl.style.display = style.label ? '' : 'none';
    if (rec.labelEl.textContent !== style.label) rec.labelEl.textContent = style.label;
    // Keep the label clear of the arrow / break mark: above a flat wire, beside a steep one.
    // …and inside the bench: next to the right or top edge it moves to the other side.
    const steep = Math.abs(Math.sin((geo.angle * Math.PI) / 180)) > 0.7;
    const len = style.label.length * 7.5;
    let x = geo.mx, y = geo.my - 14;
    let anchor = 'middle';
    if (steep) {
      const left = geo.mx + 15 + len > this.width - 3;
      x = geo.mx + (left ? -15 : 15);
      y = geo.my + 4;
      anchor = left ? 'end' : 'start';
    } else {
      x = Math.min(Math.max(geo.mx, len / 2 + 3), this.width - len / 2 - 3);
      if (y < 13) y = geo.my + 23;
    }
    rec.labelEl.setAttribute('x', String(r1(x)));
    rec.labelEl.setAttribute('y', String(r1(y)));
    rec.labelEl.setAttribute('text-anchor', anchor);
  }

  private syncWireFocus(rec: WireRec): void {
    const focusable = this._editable && !rec.wire.fixed;
    if (focusable) {
      rec.g.setAttribute('tabindex', '0');
      rec.g.setAttribute('role', 'button');
      rec.g.setAttribute('aria-label', `${rec.titleEl.textContent ?? '導線'}（按 Enter 選取，Delete 移除）`);
    } else {
      rec.g.removeAttribute('tabindex');
      rec.g.removeAttribute('role');
      rec.g.removeAttribute('aria-label');
    }
  }

  /** Mark terminals that have at least one wire. */
  private syncWired(): void {
    const used = new Set<string>();
    for (const r of this.wireRecs.values()) { used.add(r.wire.a); used.add(r.wire.b); }
    for (const t of this.terms.values()) t.g.classList.toggle('wired', used.has(t.ref));
  }

  // ---- styling

  setWireStyle(id: string, style: WireStyle): void {
    const rec = this.wireRecs.get(id);
    if (!rec) return;
    const s = rec.style;
    const next = { tone: style.tone ?? s.tone, flow: style.flow ?? s.flow, label: style.label ?? s.label, broken: style.broken ?? s.broken };
    if (next.tone === s.tone && next.flow === s.flow && next.label === s.label && next.broken === s.broken) return;
    rec.style = next;
    this.paintWire(rec);
  }

  setTerminalStyle(ref: string, style: TerminalStyle): void {
    const t = this.terms.get(ref);
    if (!t) return;
    if (style.tone !== undefined && style.tone !== t.tone) {
      t.g.classList.remove(`tone-${t.tone}`);
      t.g.classList.add(`tone-${style.tone}`);
      t.tone = style.tone;
    }
    if (style.highlight !== undefined) t.g.classList.toggle('hl', style.highlight);
    if (style.label !== undefined) {
      if (!style.label) { t.tagEl?.remove(); t.tagEl = null; }
      else {
        if (!t.tagEl) {
          const outside: Record<TerminalSide, [number, number, string]> = {
            left: [-9, -9, 'end'], right: [9, -9, 'start'], top: [9, -8, 'start'], bottom: [9, 17, 'start'],
          };
          const [x, y, anchor] = outside[t.spec.side];
          t.tagEl = node('text', { class: 'tag', x, y, 'text-anchor': anchor });
          t.g.appendChild(t.tagEl);
        }
        if (t.tagEl.textContent !== style.label) t.tagEl.textContent = style.label;
      }
    }
  }

  /** Switch the attention ring of terminals (`'dev.T'`) and devices (`'dev'`) on or off. */
  highlight(refs: string | readonly string[], on = true): void {
    for (const ref of typeof refs === 'string' ? [refs] : refs) {
      this.terms.get(ref)?.g.classList.toggle('hl', on);
      this.devs.get(ref)?.g.classList.toggle('hl', on);
    }
  }

  clearHighlights(): void {
    for (const t of this.terms.values()) t.g.classList.remove('hl');
    for (const d of this.devs.values()) d.g.classList.remove('hl');
  }

  // ---- modes

  get mode(): BenchMode { return this._mode; }

  setMode(mode: BenchMode): void {
    if (mode === this._mode) return;
    this.cancel();
    this.svg.classList.remove(`mode-${this._mode}`);
    this._mode = mode;
    this.svg.classList.add(`mode-${mode}`);
    this.paintHint();
  }

  get editable(): boolean { return this._editable; }

  setEditable(editable: boolean): void {
    if (editable === this._editable) return;
    this._editable = editable;
    this.svg.classList.toggle('editable', editable);
    this.cancel();
    for (const rec of this.wireRecs.values()) this.syncWireFocus(rec);
    this.paintHint();
  }

  /** Probe positions (`red` = +). */
  get probes(): BenchProbes { return { ...this.probeState }; }

  /** Place or remove the probe markers from code (fires no callback). */
  setProbes(red: string | null, black: string | null): void {
    this.probeState = { red: red !== null && this.terms.has(red) ? red : null, black: black !== null && this.terms.has(black) ? black : null };
    this.paintProbes();
    this.paintHint();
  }

  /** Wire marked by the clamp meter. */
  get clamp(): string | null { return this.clamped; }

  /** Mark a wire as the one being measured (fires no callback); null removes the mark. */
  setClamp(wireId: string | null): void {
    this.clamped = wireId !== null && this.wireRecs.has(wireId) ? wireId : null;
    const rec = this.clamped !== null ? this.wireRecs.get(this.clamped) : undefined;
    for (const r of this.wireRecs.values()) r.g.classList.toggle('clamped', r === rec);
    this.clampEl.style.display = rec ? '' : 'none';
    if (rec) this.clampEl.setAttribute('transform', `translate(${r1(rec.geo.mx)},${r1(rec.geo.my)})`);
    this.paintHint();
  }

  /** Select a wire (shows the remove control) or clear the selection with null. */
  select(wireId: string | null): void {
    const rec = wireId !== null ? this.wireRecs.get(wireId) : undefined;
    this.selected = rec ? rec.wire.id : null;
    for (const r of this.wireRecs.values()) r.g.classList.toggle('selected', r === rec);
    this.removeCtl.style.display = rec ? '' : 'none';
    if (rec) {
      const x = Math.min(this.width - 36, Math.max(36, rec.geo.mx));
      const y = Math.min(this.height - 16, Math.max(16, rec.geo.my - 22));
      this.removeCtl.setAttribute('transform', `translate(${r1(x)},${r1(y)})`);
    }
    this.paintHint();
  }

  /** Abandon a half-made wire and clear the selection. */
  cancel(): void {
    this.notice = null;
    this.disarm();
    this.select(null);
  }

  /**
   * Replace the contextual help by your own text (for example a line explaining what a solve
   * demonstration just did); `null` returns to the built-in hints.
   */
  setHint(text: string | null): void {
    this.customHint = text;
    this.paintHint();
  }

  /** Show a one-off message in the hint line; it disappears with the next interaction. */
  say(text: string, tone: 'info' | 'warn' = 'info'): void {
    this.notice = { text, tone };
    this.paintHint();
  }

  destroy(): void {
    this.ac.abort();
    this.pressed = null;
    this.el.remove();
  }

  // ---- interaction

  private onTerminal(ref: string): void {
    this.notice = null;
    if (this._mode === 'probe') { this.placeProbe(ref); return; }
    if (this._mode === 'clamp') { this.say('量電流要點「導線」，不是端子。', 'warn'); return; }
    if (!this._editable) { this.say('這一步的接線不能更改。', 'warn'); return; }
    this.select(null);
    if (this.armed === null) { this.arm(ref); return; }
    const a = this.armed;
    this.disarm();
    if (a === ref) return;
    if (this.findWire(a, ref)) { this.say('這兩個端子之間已經有一條線了。', 'warn'); return; }
    const verdict = this.opts.canConnect?.(a, ref) ?? true;
    if (verdict !== true) { this.say(verdict, 'warn'); return; }
    const wire = this.addWire(a, ref);
    this.paintHint();
    this.opts.onChange?.(this.wires, { type: 'add', wire });
  }

  private onWire(id: string): void {
    const rec = this.wireRecs.get(id);
    if (!rec) return;
    this.notice = null;
    if (this._mode === 'clamp') {
      this.setClamp(id);
      this.opts.onPickWire?.(id);
      return;
    }
    if (this._mode === 'probe') { this.say('量電壓要點「端子」：先放紅棒，再放黑棒。', 'warn'); return; }
    this.disarm();
    if (!this._editable) { this.say('這一步的接線不能更改。', 'warn'); return; }
    if (rec.wire.fixed) { this.select(null); this.say('這條是預先接好的固定配線，不能移除。', 'warn'); return; }
    this.select(this.selected === id ? null : id);
  }

  private onKey(ev: KeyboardEvent): void {
    if (ev.key === 'Escape') {
      if (this.armed !== null || this.selected !== null) { ev.preventDefault(); this.cancel(); this.paintHint(); }
      return;
    }
    if (ev.key !== 'Delete' && ev.key !== 'Backspace') return;
    if (this._mode !== 'wire' || !this._editable) return;
    const focused = document.activeElement instanceof Element ? document.activeElement.closest('.fa-bench-wire.user') : null;
    const id = this.selected ?? (focused && this.gWires.contains(focused) ? focused.getAttribute('data-id') : null);
    if (id === null) return;
    ev.preventDefault();
    this.select(id);
    this.removeSelected();
  }

  private removeSelected(): void {
    const rec = this.selected !== null ? this.wireRecs.get(this.selected) : undefined;
    if (!rec || rec.wire.fixed || !this._editable) return;
    const wire = rec.wire;
    this.removeWire(wire.id);
    this.paintHint();
    this.opts.onChange?.(this.wires, { type: 'remove', wire });
  }

  private arm(ref: string): void {
    this.armed = ref;
    this.terms.get(ref)?.g.classList.add('armed');
    this.paintHint();
  }

  private disarm(): void {
    if (this.armed !== null) this.terms.get(this.armed)?.g.classList.remove('armed');
    this.armed = null;
    this.rubber.style.display = 'none';
  }

  private showRubber(d: string): void {
    this.rubber.setAttribute('d', d);
    this.rubber.style.display = '';
  }

  private placeProbe(ref: string): void {
    const p = this.probeState;
    if (p.red === null || p.black !== null) this.probeState = { red: ref, black: null };
    else if (p.red === ref) this.probeState = { red: null, black: null };
    else this.probeState = { red: p.red, black: ref };
    this.paintProbes();
    this.paintHint();
    const now = this.probeState;
    this.opts.onProbeChange?.({ ...now });
    if (now.red !== null && now.black !== null) this.opts.onProbe?.(now.red, now.black);
  }

  private makeProbe(color: 'red' | 'black'): SVGGElement {
    const g = node('g', { class: `fa-bench-probe ${color}` });
    g.append(node('path', { class: 'outline' }), node('path', { class: 'tip' }), node('path', { class: 'handle' }), node('text', { 'text-anchor': 'middle' }, color === 'red' ? '＋' : '－'));
    return g;
  }

  /**
   * Probes point away from the device body (outward from the terminal's side) and lean to one
   * side, so they cover neither the terminal label (inside the body) nor the wire that leaves
   * straight out. Two probes on neighbouring terminals lean apart; near an edge of the bench a
   * probe leans back into view. Default lean: red up / left, black down / right.
   */
  private paintProbes(): void {
    const LEAN = (38 * Math.PI) / 180, TIP = 16, END = 37, SIGN = 48, NEAR = 64, EDGE = 44;
    const { red, black } = this.probeState;
    for (const color of ['red', 'black'] as const) {
      const ref = this.probeState[color];
      const t = ref !== null ? this.terms.get(ref) : undefined;
      const g = this.probeEls[color];
      g.style.display = t ? '' : 'none';
      if (!t) continue;
      const otherRef = color === 'red' ? black : red;
      const other = otherRef !== null && otherRef !== ref ? this.terms.get(otherRef) : undefined;
      const [ox, oy] = DIRS[t.spec.side];
      const vertical = ox !== 0; // left/right terminal: the probe leans up or down
      const pos = vertical ? t.y : t.x, size = vertical ? this.height : this.width;
      let lean = color === 'red' ? -1 : 1;
      const otherPos = other ? (vertical ? other.y : other.x) : pos;
      if (other && Math.hypot(other.x - t.x, other.y - t.y) < NEAR && otherPos !== pos) lean = pos < otherPos ? -1 : 1;
      else if (pos < EDGE) lean = 1;
      else if (pos > size - EDGE) lean = -1;
      const c = Math.cos(LEAN), k = Math.sin(LEAN) * lean;
      const dx = vertical ? ox * c : k, dy = vertical ? k : oy * c;
      const at = (d: number): string => `${r1(dx * d)},${r1(dy * d)}`;
      g.setAttribute('transform', `translate(${r1(t.x)},${r1(t.y)})`);
      const [outline, tip, handle] = Array.from(g.querySelectorAll('path'));
      outline.setAttribute('d', `M0,0 L${at(END)}`);
      tip.setAttribute('d', `M0,0 L${at(TIP)}`);
      handle.setAttribute('d', `M${at(TIP)} L${at(END)}`);
      const text = g.querySelector('text')!;
      text.setAttribute('x', String(r1(dx * SIGN)));
      text.setAttribute('y', String(r1(dy * SIGN + 4.5)));
    }
    for (const t of this.terms.values()) {
      t.g.classList.toggle('probe-red', t.ref === red);
      t.g.classList.toggle('probe-black', t.ref === black);
    }
  }

  private toLocal(clientX: number, clientY: number): { x: number; y: number } | null {
    const m = this.svg.getScreenCTM();
    if (!m) return null;
    const p = new DOMPoint(clientX, clientY).matrixTransform(m.inverse());
    return { x: p.x, y: p.y };
  }

  private paintHint(): void {
    if (!this.hintEl) return;
    let text: string;
    let tone: 'info' | 'warn' = 'info';
    const name = (ref: string | null): string => (ref !== null ? this.terminalName(ref) : '');
    if (this.notice) { text = this.notice.text; tone = this.notice.tone; }
    else if (this.customHint !== null) text = this.customHint;
    else if (this._mode === 'probe') {
      const { red, black } = this.probeState;
      text = red === null ? '量電壓：先點一個端子放紅棒（＋），再點另一個端子放黑棒（－）。'
        : black === null ? `紅棒在「${name(red)}」。再點一個端子放黑棒（－）。`
          : `正在量「${name(red)}」對「${name(black)}」的電壓。再點端子可以重新放探棒。`;
    } else if (this._mode === 'clamp') {
      const w = this.clamped !== null ? this.wireRecs.get(this.clamped)?.wire : undefined;
      text = w ? `正在量這條導線的電流（${name(w.a)} ↔ ${name(w.b)}）。點別條導線可以換位置。` : '量電流：點一條導線，量流過它的電流。';
    } else if (!this._editable) text = '這一步的接線已固定：可以操作元件、用電表量測，但不能改線。';
    else if (this.armed !== null) text = `已選「${name(this.armed)}」→ 再點要接過去的端子。（按 Esc 或點空白處取消）`;
    else if (this.selected !== null) {
      const w = this.wireRecs.get(this.selected)?.wire;
      text = w ? `已選取導線「${name(w.a)} ↔ ${name(w.b)}」：按「✕ 移除」或 Delete 鍵拆掉它。` : '';
    } else text = '接線：點一個端子，再點另一個端子。點一下導線可以移除它。';
    if (this.hintEl.textContent !== text) this.hintEl.textContent = text;
    this.hintEl.classList.toggle('warn', tone === 'warn');
  }
}
