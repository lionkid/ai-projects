/**
 * WiringLab: a `WiringBench` coupled to the DC circuit solver of `@/sim/electrical`, with
 * standard drawings for its device library, live voltage colouring, a status banner (zh-TW)
 * and a multimeter.
 *
 *   const lab = new WiringLab(host, { width: 760, height: 420, multimeter: true });
 *   const psu = lab.add(new PowerSupply('g1'), { x: 20, y: 20, title: 'G1 電源供應器' });
 *   const b1 = lab.add(new Sensor3Wire('b1', { output: 'PNP' }), { x: 20, y: 160, title: 'B1 近接開關' });
 *   const di = lab.add(new DiModule('di'), { x: 420, y: 60, title: 'DI 模組' });
 *   lab.wire('g1.L+', 'b1.BN', { fixed: true });          // returns the wire id
 *   lab.onSolved = () => { if (di.channelOn(0) && b1.detecting) ctx.completeTask('wire-pnp'); };
 *
 * Every call that changes the circuit (`add`, `wire`, `unwire`, `setWireBroken`, …) solves
 * and repaints immediately; after changing a device from your own code (`b1.detecting = true`)
 * call `lab.update()`. See `src/sim/electrical/README.md` for the full guide.
 */
import { el, fmt, svgEl } from './dom';
import { button, legend } from './controls';
import { WiringBench, type BenchHotspot, type BenchTerminal, type TerminalSide, type WireTone } from './wiring';
import {
  Circuit, describeWarnings, isFaultWarning, type Device, type DeviceState, type Solution, type Wire,
  type PowerSupply, type Fuse, type CircuitBreaker, type ContactSwitch, type EStop, type Sensor3Wire, type Sensor2Wire,
  type Lamp, type Relay, type Contactor, type SolenoidValve, type Load, type DiModule, type DoModule, type AiModule,
  type AoModule, type Transmitter2Wire, type Transmitter4Wire, type Resistor, type Diode, type Potentiometer,
  type TerminalBlock,
} from '@/sim/electrical';

// ---------------------------------------------------------------------------------------------
// Public types

/** What the multimeter is measuring right now. */
export interface MeterReading {
  mode: 'volts' | 'amps' | 'off';
  /** Voltage: terminal under the red (+) probe. */
  a?: string;
  /** Voltage: terminal under the black (−) probe. */
  b?: string;
  /** Current: the wire inside the clamp. */
  wireId?: string;
  /**
   * Volts (`a` relative to `b`) or amps (signed: positive when flowing from the wire's `a` end
   * to its `b` end); null while the selection is incomplete.
   */
  value: number | null;
}

export interface LabWire {
  id: string;
  a: string;
  b: string;
  /** Pre-installed: the learner cannot remove it. */
  fixed: boolean;
  /** Electrically open although it is drawn (injected fault). */
  broken: boolean;
  ohms: number;
}

/** What the LEARNER changed: wiring, a device (pressed, toggled, reset…) or the multimeter. */
export type LabChangeKind = 'wire' | 'device' | 'meter';

/** What a click on the bench does: wiring, placing voltmeter probes, picking a wire for the clamp meter. */
export type LabTool = 'wire' | 'volts' | 'amps';

export interface LabWireSpec { a: string; b: string; id?: string; fixed?: boolean; ohms?: number; broken?: boolean; showBreak?: boolean; color?: string }

/** Wiring + device states, as returned by `snapshot()`. Plain data (JSON-safe). */
export interface LabScene {
  wires: LabWireSpec[];
  devices: Record<string, DeviceState>;
}

export type LampColor = 'green' | 'red' | 'amber' | 'blue' | 'white';

export interface LabPlacement {
  /** Top-left corner on the bench (viewBox units). */
  x: number;
  y: number;
  /** Name shown in the device header and used in messages, e.g. `'B1 近接開關'` (default: the id). */
  title?: string;
  /** Second header line; standard drawings supply a sensible one (`'PNP・常開 NO'`). `''` hides it. */
  subtitle?: string;
  /**
   * Where the terminals go. Devices with all terminals on one edge accept `'left'` / `'right'`
   * (the supply also `'bottom'`, terminal blocks `'bottom'` or `'top'`); two-terminal parts accept `'inline'`
   * (default: one terminal on each side), `'left'`, `'right'` or `'bottom'`.
   */
  side?: TerminalSide | 'inline';
  /**
   * Mirror the drawing left ↔ right (sensors, relay, transistor output module, 4-wire
   * transmitter); two-terminal parts swap their terminals (lamp: X1 on the right).
   */
  flip?: boolean;
  /** May the learner operate the device (press, toggle, force outputs, step values)? Default true. */
  interactive?: boolean;
  /** Lamp / pushbutton colour. */
  color?: LampColor;
  /** Replace terminal labels, e.g. `{ I0: 'I0.0', I1: 'I0.1' }`. */
  labels?: Record<string, string>;
  /** Caption of a sensor's target (default 「金屬塊」). */
  targetLabel?: string;
  /** Power supply: draw a mains switch the learner can operate. */
  switchable?: boolean;
  /** Generic box (unknown `kind`): which terminals go on which edge, in order. */
  terminals?: Partial<Record<TerminalSide, readonly string[]>>;
  /** Minimum size of the generic box. */
  w?: number;
  h?: number;
  /** Extra artwork drawn after the standard drawing (or as the only art of a generic box). */
  render?(c: LabDraw, device: Device): void;
  /** Replace the drawing completely. */
  visual?: LabVisual;
}

/** A complete custom drawing for `LabPlacement.visual`. */
export interface LabVisual {
  w: number;
  h: number;
  /** One entry per terminal of the device; positions are relative to the device's top-left corner. */
  terminals: BenchTerminal[];
  /** Skip the standard body rectangle and header; `render` draws everything. */
  bare?: boolean;
  /** Draw the artwork from the present device state. Called after every solve. */
  render?(c: LabDraw, device: Device): void;
}

export interface WiringLabOptions {
  /** Bench size in viewBox units (default 760 × 420). */
  width?: number;
  height?: number;
  /** Show the multimeter panel (default false). `measureVolts()` & co. work either way. */
  multimeter?: boolean;
  /** May the learner add and remove wires (default true)? See `setEditable()`. */
  editable?: boolean;
  /** Show the wire-colour legend (default true). */
  legend?: boolean;
  /** Show the status / warning banner above the bench (default true). */
  status?: boolean;
  /** Show the contextual help line under the bench (default true). */
  hint?: boolean;
  /**
   * Colour wires and terminals by voltage and animate current (default true). Switch it off
   * for troubleshooting labs where the learner has to find things with the multimeter.
   */
  showVoltages?: boolean;
  /** Draw a break mark on wires broken with `setWireBroken()` (default false: a hidden fault). */
  showBreak?: boolean;
  /** Voltage from which a net counts as "hot" (default 20). */
  hotVolts?: number;
  /** CSS px below which the bench scrolls horizontally (default 0.86 × width). */
  minWidth?: number;
  /**
   * Resistance of the learner's wires: those drawn by hand and non-fixed ones created from code
   * without an explicit `ohms` (default: the solver's 0.01 Ω).
   */
  wireOhms?(a: string, b: string): number | undefined;
  /** Veto a connection the learner tries to make: return `true` or a zh-TW reason. */
  canConnect?(a: string, b: string): true | string;
  /** After every solve (any cause). The place for task checks. */
  onSolved?(sol: Solution): void;
  /** A new probe pair / wire was selected, or the live reading changed. */
  onMeasure?(reading: MeterReading): void;
  /** The learner changed something (not fired for changes made from code). */
  onChange?(kind: LabChangeKind): void;
}

// ---------------------------------------------------------------------------------------------
// Drawing helper

type Attrs = Record<string, string | number>;
interface Hot { el: SVGElement; h: BenchHotspot }

interface DrawEnv {
  w: number;
  h: number;
  top: number;
  title: string;
  interactive: boolean;
  aids: boolean;
  sol: Solution | null;
  opts: LabPlacement;
  info: Record<string, number | boolean | string>;
  hots: Hot[];
  after(): void;
}

/**
 * Small SVG toolbox handed to device drawings. Coordinates are relative to the device's
 * top-left corner; `top` is the first free y under the header. CSS classes: `d-line`,
 * `d-thin`, `d-dash`, `d-box`, `d-plate`, `d-on`, `d-bad`, `d-metal` for shapes and `d-t`,
 * `d-s` (small, muted), `d-m` (mono), `d-b` (big mono), `d-warn`, `d-ok` for text.
 */
export class LabDraw {
  constructor(readonly g: SVGGElement, private readonly env: DrawEnv) {}

  get w(): number { return this.env.w; }
  get h(): number { return this.env.h; }
  /** First free y under the device header. */
  get top(): number { return this.env.top; }
  get title(): string { return this.env.title; }
  /** False when the lesson placed the device with `interactive: false`: `hot()` then does nothing. */
  get interactive(): boolean { return this.env.interactive; }
  /** False when voltage aids are hidden (`showVoltages: false`): do not print live voltages. */
  get aids(): boolean { return this.env.aids; }
  /** The latest solution (null before the first solve). */
  get sol(): Solution | null { return this.env.sol; }
  get opts(): LabPlacement { return this.env.opts; }
  /** Layout values computed by the drawing's `shape()`. */
  get info(): Record<string, number | boolean | string> { return this.env.info; }

  el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Attrs, text?: string): SVGElementTagNameMap[K] {
    const n = svgEl(tag, attrs);
    if (text !== undefined) n.textContent = text;
    this.g.appendChild(n);
    return n;
  }
  line(x1: number, y1: number, x2: number, y2: number, cls = 'd-line'): SVGLineElement { return this.el('line', { x1, y1, x2, y2, class: cls }); }
  path(d: string, cls = 'd-line'): SVGPathElement { return this.el('path', { d, class: cls }); }
  rect(x: number, y: number, w: number, h: number, cls = 'd-box', rx = 3): SVGRectElement { return this.el('rect', { x, y, width: w, height: h, rx, class: cls }); }
  circle(cx: number, cy: number, r: number, cls = 'd-box'): SVGCircleElement { return this.el('circle', { cx, cy, r, class: cls }); }
  text(x: number, y: number, s: string, cls = 'd-t', anchor: 'start' | 'middle' | 'end' = 'start'): SVGTextElement {
    return this.el('text', { x, y, class: cls, 'text-anchor': anchor }, s);
  }
  /** Indicator LED. */
  led(cx: number, cy: number, color: LampColor, on: boolean, o: { r?: number; blink?: boolean } = {}): SVGCircleElement {
    return this.circle(cx, cy, o.r ?? 4.6, `d-led ${color}${on ? ' on' : ''}${on && o.blink ? ' blink' : ''}`);
  }
  /**
   * Make `target` clickable / pressable. The handlers change the device; the lab then solves,
   * repaints and reports `onChange('device')`. Read device state inside the handlers, not
   * before (a drawing that does not change is not re-rendered).
   */
  hot(target: SVGElement, h: BenchHotspot): void {
    if (!this.env.interactive) return;
    const after = this.env.after;
    const wrap = (fn?: () => void): (() => void) | undefined => (fn ? () => { fn(); after(); } : undefined);
    this.env.hots.push({ el: target, h: { key: h.key, label: h.label, onPress: wrap(h.onPress), onRelease: wrap(h.onRelease), onClick: wrap(h.onClick) } });
  }
  /** Invisible rectangular hotspot (make it at least 28 units in both directions). */
  zone(x: number, y: number, w: number, h: number, hot: BenchHotspot): SVGRectElement {
    const r = this.rect(x, y, w, h, 'd-zone', 4);
    this.hot(r, hot);
    return r;
  }
  /** Small push-button with a caption, e.g. `−` / `+`. */
  button(x: number, y: number, w: number, h: number, caption: string, hot: BenchHotspot): void {
    if (!this.env.interactive) return;
    const g = this.el('g', {});
    g.appendChild(svgEl('rect', { x, y, width: w, height: h, rx: 4, class: 'd-btn' }));
    const t = svgEl('text', { x: x + w / 2, y: y + h / 2 + 4.5, class: 'd-t', 'text-anchor': 'middle' });
    t.textContent = caption;
    g.appendChild(t);
    // A transparent pad makes the target at least 24 units high.
    g.appendChild(svgEl('rect', { x: x - 2, y: y - (24 - h) / 2, width: w + 4, height: Math.max(h, 24), class: 'd-zone' }));
    this.hot(g, hot);
  }
  /** A toolbox whose shapes are mirrored left ↔ right when `flip` is true (do not draw text into it). */
  mirror(flip: boolean): LabDraw {
    if (!flip) return this;
    return new LabDraw(this.el('g', { transform: `translate(${this.env.w},0) scale(-1,1)` }), this.env);
  }
}

// ---------------------------------------------------------------------------------------------
// Standard drawings

interface Place { top: number; side: TerminalSide | 'inline' | undefined; flip: boolean; opts: LabPlacement }
interface Shape { w: number; h: number; terminals: BenchTerminal[]; bare?: boolean; titleBottom?: boolean; info?: Record<string, number | boolean | string> }
interface Visual { shape(d: Device, p: Place): Shape; subtitle?(d: Device): string; draw(c: LabDraw, d: Device): void }

function visual<T extends Device>(v: { shape(d: T, p: Place): Shape; subtitle?(d: T): string; draw(c: LabDraw, d: T): void }): Visual {
  return v as unknown as Visual;
}

/** Terminal pitch: keeps the 28-unit hit circles of neighbours apart. */
const P = 28;
const LEAD = { BN: '#8b5a2b', BK: '#20252d', BU: '#2563eb' } as const;
const LAMP: Record<LampColor, string> = {
  green: 'var(--led-green)', red: 'var(--led-red)', amber: 'var(--led-amber)', blue: 'var(--led-blue)', white: '#fff8dc',
};

const T = (id: string, x: number, y: number, side: TerminalSide, extra: Partial<BenchTerminal> = {}): BenchTerminal => ({ id, x, y, side, ...extra });
const trim = (x: number): string => String(Math.round(x * 100) / 100);
const ohmsText = (r: number): string => (r >= 1e6 ? `${trim(r / 1e6)} MΩ` : r >= 1000 ? `${trim(r / 1000)} kΩ` : `${trim(r)} Ω`);
/** Compact current: `12.0 mA`, `480 mA`, `2.35 A`. */
function ampsText(a: number): string {
  const x = Math.abs(a);
  return x < 0.09995 ? `${fmt(a * 1000, 1)} mA` : x < 0.9995 ? `${fmt(a * 1000, 0)} mA` : `${fmt(a, 2)} A`;
}

/** Terminals in a row along one edge. */
function edge(ids: readonly string[], side: TerminalSide, w: number, h: number, start: number, pitch = P, extra: Partial<BenchTerminal> = {}): BenchTerminal[] {
  return ids.map((id, i) => {
    const o = start + i * pitch;
    return side === 'left' ? T(id, 0, o, side, extra) : side === 'right' ? T(id, w, o, side, extra) : side === 'top' ? T(id, o, 0, side, extra) : T(id, o, h, side, extra);
  });
}

/** Label placement for a terminal with a line running into it: above the line, not on it. */
const ABOVE_L = { lx: 9, ly: -10, anchor: 'start' } as const;
const ABOVE_R = { lx: -9, ly: -10, anchor: 'end' } as const;

/**
 * Shape of a two-terminal part: `'inline'` puts one terminal on each side with the symbol on
 * the line between them; otherwise both terminals share an edge and the symbol stands alone.
 * `info`: symbol centre (cx, cy) and the x range (x1..x2) its connecting line may use.
 */
function twoTerminal(a0: string, b0: string, p: Place, baseW: number, bodyH: number, cyOff: number): Shape {
  const [a, b] = p.flip ? [b0, a0] : [a0, b0];
  const side = p.side ?? 'inline';
  const cy = p.top + cyOff;
  let w = baseW, h = p.top + bodyH, cx = baseW / 2;
  let terminals: BenchTerminal[];
  if (side === 'left' || side === 'right') {
    w = baseW + 24;
    cx = side === 'left' ? w / 2 + 14 : w / 2 - 14;
    h = Math.max(h, cy + 32);
    terminals = edge([a, b], side, w, h, cy - 14);
  } else if (side === 'bottom' || side === 'top') {
    h += 24;
    terminals = [T(a, w / 2 - 18, h, 'bottom'), T(b, w / 2 + 18, h, 'bottom')];
  } else {
    terminals = [T(a, 0, cy, 'left', ABOVE_L), T(b, w, cy, 'right', ABOVE_R)];
  }
  const inline = side === 'inline';
  return { w, h, terminals, info: { cx, cy, x1: inline ? 7 : cx - 30, x2: inline ? w - 7 : cx + 30 } };
}

const sym = (c: LabDraw): { cx: number; cy: number; x1: number; x2: number } => c.info as unknown as { cx: number; cy: number; x1: number; x2: number };

/** Contact symbol on the line y between x1 and x2; a closed contact is drawn in the accent colour. */
function contact(c: LabDraw, x1: number, x2: number, y: number, closed: boolean, heavy = false): void {
  const cx = (x1 + x2) / 2;
  const style = heavy ? 'stroke-width:2.8' : '';
  const seg = (xa: number, ya: number, xb: number, yb: number, cls: string): void => { const l = c.line(xa, ya, xb, yb, cls); if (style) l.setAttribute('style', style); };
  seg(x1, y, cx - 12, y, 'd-line');
  seg(cx + 12, y, x2, y, 'd-line');
  if (closed) seg(cx - 12, y, cx + 12, y, 'd-line d-accent');
  else seg(cx - 12, y, cx + 9, y - 11, 'd-line');
  c.circle(cx - 12, y, 2.3, 'd-fill-fg');
  c.circle(cx + 12, y, 2.3, 'd-fill-fg');
}

/** Barrel-type sensor with its target and coloured leads (shared by 2- and 3-wire sensors). */
function drawSensor(c: LabDraw, s: { detecting: boolean; on: boolean; fault: boolean }, ya: number, leads: readonly (readonly [keyof typeof LEAD, number])[], toggle: () => void): void {
  const flip = c.info.flip === true;
  const m = c.mirror(flip);
  const caption = c.opts.targetLabel ?? '金屬塊';
  m.rect(s.detecting ? 29 : 8, ya - 22, 14, 44, 'd-metal', 2);
  if (s.detecting) m.path(`M46.5,${ya - 9} q-4,9 0,18 M51,${ya - 5} q-2.5,5 0,10`, 'd-thin d-accent');
  m.rect(55, ya - 15, 7, 30, 'd-metal', 1);
  m.rect(62, ya - 17, 56, 34, 'd-box', 5);
  for (const x of [72, 80, 88, 96]) m.line(x, ya - 17, x, ya + 17, 'd-thin');
  for (const [name, y] of leads) {
    const d = `M118,${ya} C150,${ya} 138,${y} 162,${y} L${c.w - 8},${y}`;
    m.path(d, 'd-lead casing');
    m.path(d, 'd-lead core').style.stroke = LEAD[name];
  }
  m.led(108, ya, s.fault ? 'red' : 'amber', s.on || s.fault, { blink: s.fault });
  c.text(flip ? c.w - 25 : 25, ya + 39, caption, 'd-s', 'middle');
  m.zone(2, ya - 30, 50, 62, { key: 'target', label: `${c.title}：把${caption}移近或移開`, onClick: toggle });
}

const VISUALS: Record<string, Visual> = {
  psu: visual<PowerSupply>({
    shape(_d, p) {
      if (p.side === 'bottom') {
        const w = 140, h = p.top + 90;
        return { w, h, terminals: [T('L+', w / 2 - 22, h, 'bottom'), T('M', w / 2 + 22, h, 'bottom')], info: { x: 10 } };
      }
      const side = p.side === 'left' ? 'left' : 'right';
      const w = 144, h = p.top + 68;
      return { w, h, terminals: edge(['L+', 'M'], side, w, h, p.top + 19), info: { x: side === 'left' ? 46 : 10 } };
    },
    subtitle: (d) => `${trim(d.volts)} V DC・${trim(d.maxAmps)} A`,
    draw(c, d) {
      const x = c.info.x as number, y = c.top;
      c.rect(x, y + 1, 88, 40, 'd-lcd', 4);
      c.text(x + 81, y + 16.5, `${fmt(d.outputVolts, 1)} V`, 'd-lcd-t', 'end');
      c.text(x + 81, y + 34, ampsText(d.amps), 'd-lcd-t', 'end');
      const sy = y + 54;
      if (d.tripped) {
        c.led(x + 6, sy, 'red', true, { blink: true });
        c.text(x + 15, sy + 4, '過載！點此重置', 'd-s d-warn');
        c.zone(0, 0, c.w, c.h, { key: 'reset', label: `${c.title}：重置過載保護`, onClick: () => d.reset() });
        return;
      }
      c.led(x + 6, sy, d.limiting ? 'amber' : 'green', d.on);
      c.text(x + 15, sy + 4, !d.on ? '電源關閉' : d.limiting ? '限流中' : 'DC OK', d.on && !d.limiting ? 'd-s d-ok' : 'd-s');
      if (c.opts.switchable) {
        const g = c.el('g', {});
        g.appendChild(svgEl('rect', { x: x + 58, y: sy - 9, width: 30, height: 18, rx: 4, class: d.on ? 'd-btn d-on' : 'd-btn' }));
        const t = svgEl('text', { x: x + 73, y: sy + 4.5, class: 'd-t', 'text-anchor': 'middle' });
        t.textContent = d.on ? 'ON' : 'OFF';
        g.appendChild(t);
        g.appendChild(svgEl('rect', { x: x + 54, y: sy - 13, width: 38, height: 26, class: 'd-zone' }));
        c.hot(g, { key: 'mains', label: `${c.title}：電源開關`, onClick: () => { d.on = !d.on; } });
      }
    },
  }),

  sensor3: visual<Sensor3Wire>({
    shape(_d, p) {
      const w = 190, h = p.top + 92;
      const left = p.flip || p.side === 'left';
      return { w, h, terminals: edge(['BN', 'BK', 'BU'], left ? 'left' : 'right', w, h, p.top + 18, P, left ? ABOVE_L : ABOVE_R), info: { flip: left } };
    },
    subtitle: (d) => `${d.output}・${d.logic === 'NO' ? '常開 NO' : '常閉 NC'}`,
    draw(c, d) {
      drawSensor(c, { detecting: d.detecting, on: d.outputOn, fault: d.overload }, c.top + 46,
        [['BN', c.top + 18], ['BK', c.top + 46], ['BU', c.top + 74]], () => { d.detecting = !d.detecting; });
    },
  }),

  sensor2: visual<Sensor2Wire>({
    shape(_d, p) {
      const w = 190, h = p.top + 80;
      const left = p.flip || p.side === 'left';
      return { w, h, terminals: edge(['BN', 'BU'], left ? 'left' : 'right', w, h, p.top + 20, P, left ? ABOVE_L : ABOVE_R), info: { flip: left } };
    },
    subtitle: (d) => `兩線式・${d.logic === 'NO' ? '常開 NO' : '常閉 NC'}`,
    draw(c, d) {
      drawSensor(c, { detecting: d.detecting, on: d.outputOn, fault: false }, c.top + 34, [['BN', c.top + 20], ['BU', c.top + 48]], () => { d.detecting = !d.detecting; });
    },
  }),

  switch: visual<ContactSwitch>({
    shape: (d, p) => twoTerminal(d.terminals[0], d.terminals[1], p, 98, 64, 42),
    subtitle: (d) => `${d.contact}・${d.style === 'pushbutton' ? '按鈕' : d.style === 'toggle' ? '選擇開關' : '極限開關'}`,
    draw(c, d) {
      const { cx, cy, x1, x2 } = sym(c);
      const y = c.top;
      contact(c, x1, x2, cy, d.closed);
      if (d.style === 'pushbutton') {
        const dy = d.actuated ? 5 : 0;
        c.line(cx, y + 14 + dy, cx, cy - (d.closed ? 2 : 7), 'd-dash');
        c.rect(cx - 16, y + 2 + dy, 32, 12, 'd-cap', 4).style.fill = LAMP[c.opts.color ?? (d.contact === 'NO' ? 'green' : 'red')];
        c.zone(cx - 26, y - 4, 52, cy - y + 12, {
          key: 'act', label: `${c.title}：按住`, onPress: () => { d.actuated = true; }, onRelease: () => { d.actuated = false; },
        });
        return;
      }
      if (d.style === 'toggle') {
        c.circle(cx, y + 15, 4, 'd-knob');
        c.line(cx, y + 15, cx + (d.actuated ? 11 : -11), y + 3, 'd-line').setAttribute('style', 'stroke-width:4.5');
        c.text(cx - 20, y + 9, '0', 'd-s', 'middle');
        c.text(cx + 20, y + 9, '1', 'd-s', 'middle');
        c.line(cx, y + 19, cx, cy - (d.closed ? 2 : 7), 'd-dash');
      } else {
        const dy = d.actuated ? 6 : 0;
        c.rect(cx + 10, y - 1 + dy, 16, 9, 'd-metal', 2);
        c.circle(cx, y + 13 + dy, 5.5, 'd-knob');
        c.line(cx, y + 19 + dy, cx, cy - (d.closed ? 2 : 7), 'd-line');
      }
      c.zone(cx - 26, y - 4, 52, cy - y + 12, { key: 'act', label: `${c.title}：切換`, onClick: () => { d.actuated = !d.actuated; } });
    },
  }),

  estop: visual<EStop>({
    shape(_d, p) {
      const w = 128, h = p.top + 110, y1 = p.top + 64, y2 = y1 + P;
      return { w, h, terminals: [T('11', 0, y1, 'left', ABOVE_L), T('12', w, y1, 'right', ABOVE_R), T('21', 0, y2, 'left', ABOVE_L), T('22', w, y2, 'right', ABOVE_R)] };
    },
    subtitle: () => '急停・雙通道 NC',
    draw(c, d) {
      const cx = c.w / 2, y = c.top + 21;
      c.circle(cx, y, 20, 'd-cap').style.fill = '#facc15';
      c.circle(cx, y, d.pressed ? 11 : 14, 'd-cap').style.fill = d.pressed ? '#991b1b' : '#dc2626';
      if (d.pressed) c.text(cx + 25, y + 4, '已按下', 'd-s d-warn');
      contact(c, 7, c.w - 7, c.top + 64, d.ch1Closed);
      contact(c, 7, c.w - 7, c.top + 64 + P, d.ch2Closed);
      c.line(cx, y + 20, cx, c.top + 64 + P - 8, 'd-dash');
      c.zone(cx - 24, y - 24, 48, 48, { key: 'act', label: `${c.title}：按下或拉起急停`, onClick: () => { d.pressed = !d.pressed; } });
    },
  }),

  lamp: visual<Lamp>({
    shape: (_d, p) => twoTerminal('X1', 'X2', p, 94, 62, 36),
    draw(c, d) {
      const { cx, cy, x1, x2 } = sym(c);
      const color = LAMP[c.opts.color ?? 'green'];
      c.line(x1, cy, cx - 15, cy);
      c.line(cx + 15, cy, x2, cy);
      if (d.lit) c.circle(cx, cy, 21, 'd-glow').style.fill = color;
      c.circle(cx, cy, 15, 'd-led');
      const b = Math.round(Math.min(1, d.brightness * 1.1) * 100) / 100;
      if (b > 0.02) { const on = c.circle(cx, cy, 15, 'd-cap'); on.style.fill = color; on.style.opacity = String(b); }
      c.path(`M${cx - 10.6},${cy - 10.6} L${cx + 10.6},${cy + 10.6} M${cx - 10.6},${cy + 10.6} L${cx + 10.6},${cy - 10.6}`, 'd-thin');
    },
  }),

  fuse: visual<Fuse>({
    shape: (_d, p) => twoTerminal('1', '2', p, 94, 58, 30),
    subtitle: (d) => `保險絲 ${trim(d.ratedAmps)} A`,
    draw(c, d) {
      const { cx, cy, x1, x2 } = sym(c);
      c.line(x1, cy, cx - 20, cy);
      c.line(cx + 20, cy, x2, cy);
      c.rect(cx - 20, cy - 8, 40, 16, d.blown ? 'd-plate d-bad' : 'd-plate', 4);
      if (!d.blown) { c.line(cx - 20, cy, cx + 20, cy, 'd-thin'); return; }
      c.path(`M${cx - 20},${cy} H${cx - 6} M${cx + 6},${cy} H${cx + 20} M${cx - 4},${cy - 4} L${cx + 4},${cy + 4} M${cx - 4},${cy + 4} L${cx + 4},${cy - 4}`, 'd-thin d-danger');
      c.text(cx, cy + 23, '熔斷！點此更換', 'd-s d-warn', 'middle');
      c.zone(cx - 34, cy - 18, 68, 48, { key: 'replace', label: `${c.title}：更換保險絲`, onClick: () => d.replace() });
    },
  }),

  breaker: visual<CircuitBreaker>({
    shape: (_d, p) => twoTerminal('1', '2', p, 94, 70, 34),
    subtitle: (d) => `斷路器 ${trim(d.ratedAmps)} A`,
    draw(c, d) {
      const { cx, cy, x1, x2 } = sym(c);
      c.line(x1, cy, cx - 15, cy);
      c.line(cx + 15, cy, x2, cy);
      c.rect(cx - 15, cy - 20, 30, 40, d.tripped ? 'd-plate d-bad' : 'd-plate', 4);
      c.rect(cx - 5, d.closed ? cy - 16 : d.tripped ? cy - 6 : cy + 4, 10, 12, d.tripped ? 'd-fill-danger' : d.closed ? 'd-fill-accent' : 'd-metal', 2);
      c.text(cx, cy + 33, d.tripped ? '跳脫！點此復歸' : d.closed ? 'ON' : 'OFF', d.tripped ? 'd-s d-warn' : 'd-s', 'middle');
      c.zone(cx - 26, cy - 24, 52, 60, { key: 'lever', label: `${c.title}：扳動斷路器`, onClick: () => { if (d.closed) d.open = true; else d.reset(); } });
    },
  }),

  resistor: visual<Resistor>({
    shape: (_d, p) => twoTerminal('1', '2', p, 94, 56, 28),
    draw(c, d) {
      const { cx, cy, x1, x2 } = sym(c);
      c.line(x1, cy, cx - 19, cy);
      c.line(cx + 19, cy, x2, cy);
      c.rect(cx - 19, cy - 7, 38, 14, 'd-plate', 2);
      c.text(cx, cy + 23, ohmsText(d.ohms), 'd-m', 'middle');
    },
  }),

  diode: visual<Diode>({
    shape: (_d, p) => twoTerminal('A', 'K', p, 94, 52, 30),
    draw(c, d) {
      const { cx, cy, x1, x2 } = sym(c);
      c.line(x1, cy, cx - 9, cy);
      c.line(cx + 8, cy, x2, cy);
      c.path(`M${cx - 9},${cy - 10} L${cx + 8},${cy} L${cx - 9},${cy + 10} Z`, d.conducting ? 'd-line d-fill-accent' : 'd-line');
      c.line(cx + 8, cy - 10, cx + 8, cy + 10).setAttribute('style', 'stroke-width:2.6');
    },
  }),

  valve: visual<SolenoidValve>({
    shape: (_d, p) => twoTerminal('1', '2', p, 104, 70, 34),
    subtitle: (d) => `電磁閥 ${trim(d.watts)} W`,
    draw(c, d) {
      const { cx, cy } = sym(c);
      const on = d.energized;
      c.rect(cx - 30, cy - 10, 24, 20, on ? 'd-plate d-on' : 'd-plate', 2);
      c.line(cx - 30, cy + 10, cx - 6, cy - 10, 'd-thin');
      c.rect(cx - 6 + (on ? 7 : 0), cy - 4, 20, 8, 'd-metal', 2);
      c.path(`M${cx + 24},${cy - 7} L${cx + 34},${cy} L${cx + 24},${cy + 7} Z`, on ? 'd-line d-accent d-fill-accent' : 'd-thin');
      c.text(cx, cy + 27, on ? '動作（通氣）' : '釋放', on ? 'd-s d-ok' : 'd-s', 'middle');
    },
  }),

  load: visual<Load>({
    shape: (_d, p) => twoTerminal('+', '-', p, 110, 70, 34),
    draw(c, d) {
      const { cx, cy } = sym(c);
      c.rect(cx - 34, cy - 14, 68, 28, d.active ? 'd-box d-on' : 'd-box', 6);
      c.text(cx, cy + 4.5, d.label.length > 7 ? `${d.label.slice(0, 6)}…` : d.label, 'd-t', 'middle');
      c.text(cx, cy + 29, d.enabled ? ampsText(Math.abs(d.amps)) : '已關閉', 'd-m', 'middle');
    },
  }),

  relay: visual<Relay>({
    shape(d, p) {
      const w = 144, h = p.top + 122 + 56 * (d.poles - 1);
      const lx = p.flip ? w : 0, rx = p.flip ? 0 : w;
      const ls: TerminalSide = p.flip ? 'right' : 'left', rs: TerminalSide = p.flip ? 'left' : 'right';
      const t = [T('A1', lx, p.top + 18, ls), T('A2', lx, p.top + 46, ls)];
      for (let k = 0; k < d.poles; k++) {
        const yc = p.top + 90 + 56 * k;
        t.push(T(`${k + 1}1`, lx, yc, ls, p.flip ? ABOVE_R : ABOVE_L), T(`${k + 1}4`, rx, yc - 14, rs), T(`${k + 1}2`, rx, yc + 14, rs));
      }
      return { w, h, terminals: t, info: { flip: p.flip } };
    },
    subtitle: (d) => `繼電器 ${trim(d.coilVolts)} V DC`,
    draw(c, d) {
      const m = c.mirror(c.info.flip === true);
      const y0 = c.top + 18, up = d.contactsOperated;
      m.rect(58, y0 - 9, 28, P + 18, d.energized ? 'd-plate d-on' : 'd-plate', 3);
      m.line(58, y0 + P + 9, 86, y0 - 9, 'd-thin');
      m.line(72, y0 + P + 9, 72, c.top + 90 + 56 * (d.poles - 1) - 4, 'd-dash');
      for (let k = 0; k < d.poles; k++) {
        const yc = c.top + 90 + 56 * k;
        m.line(7, yc, 60, yc);
        m.line(60, yc, 98, up ? yc - 12 : yc + 12, 'd-line d-accent');
        m.line(98, yc - 14, 110, yc - 14);
        m.line(98, yc + 14, 110, yc + 14);
        m.circle(60, yc, 2.3, 'd-fill-fg');
        m.circle(98, yc - 14, 2.3, 'd-fill-fg');
        m.circle(98, yc + 14, 2.3, 'd-fill-fg');
      }
    },
  }),

  contactor: visual<Contactor>({
    shape(_d, p) {
      const w = 156, h = p.top + 36 + P * 5;
      const left = ['A1', '1', '3', '5', '13', '21'], right = ['A2', '2', '4', '6', '14', '22'];
      return { w, h, terminals: [...edge(left, 'left', w, h, p.top + 18, P, ABOVE_L), ...edge(right, 'right', w, h, p.top + 18, P, ABOVE_R)] };
    },
    subtitle: (d) => `接觸器 ${trim(d.coilVolts)} V DC`,
    draw(c, d) {
      const cx = c.w / 2, y0 = c.top + 18, closed = d.mainsClosed;
      c.line(7, y0, cx - 16, y0);
      c.line(cx + 16, y0, c.w - 7, y0);
      c.rect(cx - 16, y0 - 9, 32, 18, d.energized ? 'd-plate d-on' : 'd-plate', 3);
      c.line(cx - 16, y0 + 9, cx + 16, y0 - 9, 'd-thin');
      c.line(cx, y0 + 9, cx, y0 + P * 5 - 6, 'd-dash');
      for (let i = 1; i <= 3; i++) contact(c, 7, c.w - 7, y0 + P * i, closed, true);
      contact(c, 7, c.w - 7, y0 + P * 4, closed);
      contact(c, 7, c.w - 7, y0 + P * 5, !closed);
    },
  }),

  di: visual<DiModule>({
    shape(d, p) {
      const side = p.side === 'right' ? 'right' : 'left';
      const w = 132, h = p.top + 36 + P * d.channels;
      return { w, h, terminals: edge(d.terminals, side, w, h, p.top + 18), info: { right: side === 'right' } };
    },
    subtitle: (d) => `DI ×${d.channels}・${d.type === 'sink' ? 'Sink 型' : d.type === 'source' ? 'Source 型' : '雙向型'}`,
    draw(c, d) {
      const right = c.info.right === true;
      const lx = right ? c.w - 58 : 58, tx = right ? c.w - 68 : 68, anchor = right ? 'end' : 'start';
      for (let i = 0; i < d.channels; i++) {
        const y = c.top + 18 + P * i;
        c.led(lx, y, 'green', d.channelOn(i));
        if (c.aids) c.text(tx, y + 4.5, `${fmt(d.channelVolts(i), 1)} V`, 'd-m', anchor);
      }
      c.text(lx - (right ? -5 : 5), c.top + 22.5 + P * d.channels, '公共端', 'd-s', anchor);
    },
  }),

  do: visual<DoModule>({
    shape(d, p) {
      const w = 148;
      if (d.type === 'relay') {
        const h = p.top + 36 + P * (d.channels - 1);
        const ch = Array.from({ length: d.channels }, (_, i) => i);
        return { w, h, terminals: [...edge(ch.map((i) => `C${i}`), 'left', w, h, p.top + 18, P, ABOVE_L), ...edge(ch.map((i) => `Q${i}`), 'right', w, h, p.top + 18, P, ABOVE_R)] };
      }
      const h = p.top + 36 + P * (Math.max(d.channels, 2) - 1);
      const power: TerminalSide = p.flip ? 'right' : 'left', out: TerminalSide = p.flip ? 'left' : 'right';
      const q = Array.from({ length: d.channels }, (_, i) => `Q${i}`);
      return { w, h, terminals: [...edge(['L+', 'M'], power, w, h, p.top + 18), ...edge(q, out, w, h, p.top + 18)], info: { flip: p.flip } };
    },
    subtitle: (d) => `DO ×${d.channels}・${d.type === 'relay' ? '繼電器' : d.type === 'transistor-source' ? '電晶體 Source' : '電晶體 Sink'}`,
    draw(c, d) {
      const y0 = c.top + 18;
      if (d.type === 'relay') {
        for (let i = 0; i < d.channels; i++) {
          const y = y0 + P * i;
          contact(c, 7, c.w - 7, y, d.output(i));
          c.zone(c.w / 2 - 24, y - 13, 48, 26, { key: `q${i}`, label: `${c.title} Q${i}：強制輸出`, onClick: () => d.setOutput(i, !d.output(i)) });
        }
        return;
      }
      const m = c.mirror(c.info.flip === true);
      m.led(40, y0, 'green', d.powered, { r: 3.6 });
      for (let i = 0; i < d.channels; i++) {
        const y = y0 + P * i;
        m.led(104, y, d.fault(i) ? 'red' : 'green', d.fault(i) || d.conducting(i), { blink: d.fault(i) });
        if (!c.interactive) continue;
        const g = m.el('g', {});
        g.appendChild(svgEl('rect', { x: 54, y: y - 8, width: 32, height: 16, rx: 8, class: d.output(i) ? 'd-btn d-on' : 'd-btn' }));
        g.appendChild(svgEl('circle', { cx: d.output(i) ? 78 : 62, cy: y, r: 5.5, class: d.output(i) ? 'd-fill-accent' : 'd-metal' }));
        g.appendChild(svgEl('rect', { x: 50, y: y - 13, width: 40, height: 26, class: 'd-zone' }));
        c.hot(g, { key: `q${i}`, label: `${c.title} Q${i}：強制輸出`, onClick: () => d.setOutput(i, !d.output(i)) });
      }
      if (d.anyFault) {
        const fx = c.info.flip === true ? c.w - 40 : 40;
        c.text(fx, y0 + P + 4.5, 'F', 'd-t d-warn', 'middle');
        c.zone(fx - 14, y0 + P - 13, 28, 26, { key: 'reset', label: `${c.title}：重置輸出故障`, onClick: () => d.resetFaults() });
      }
    },
  }),

  ai: visual<AiModule>({
    shape(d, p) {
      const side = p.side === 'right' ? 'right' : 'left';
      const w = 160, h = p.top + 8 + 2 * P * d.channels;
      return { w, h, terminals: edge(d.terminals, side, w, h, p.top + 18), info: { right: side === 'right' } };
    },
    subtitle: (d) => `AI ×${d.channels}・${d.mode === 'current' ? `4–20 mA・${trim(d.shuntOhms)} Ω` : '0–10 V'}`,
    draw(c, d) {
      const x = c.info.right === true ? 10 : 54;
      for (let i = 0; i < d.channels; i++) {
        const yc = c.top + 32 + 2 * P * i;
        c.text(x, yc - 2, d.mode === 'current' ? `${fmt(d.milliamps(i), 2)} mA` : `${fmt(d.volts(i), 2)} V`, 'd-b');
        const bad = d.wireBreak(i) ? '≤ 3.6 mA：斷線或故障' : d.overRange(i) ? '超出範圍' : '';
        c.text(x, yc + 15, bad || `原始值 ${d.raw(i)}`, bad ? 'd-s d-warn' : 'd-s');
      }
    },
  }),

  ao: visual<AoModule>({
    shape(d, p) {
      const side = p.side === 'left' ? 'left' : 'right';
      const w = 160, h = p.top + 8 + 2 * P * d.channels;
      return { w, h, terminals: edge(d.terminals, side, w, h, p.top + 18), info: { left: side === 'left' } };
    },
    subtitle: (d) => `AO ×${d.channels}・${d.mode === 'voltage' ? '0–10 V' : '0–20 mA'}`,
    draw(c, d) {
      const x = c.info.left === true ? 54 : 10;
      const volt = d.mode === 'voltage';
      for (let i = 0; i < d.channels; i++) {
        const yc = c.top + 32 + 2 * P * i;
        c.text(x, yc - 2, volt ? `${fmt(d.volts(i), 2)} V` : `${fmt(d.milliamps(i), 2)} mA`, 'd-b');
        const bad = d.overload(i) ? '過載' : d.openLoop(i) ? '迴路開路' : '';
        const step = volt ? 1 : 2;
        const set = (v: number): void => { if (volt) d.setVolts(i, v); else d.setMilliamps(i, v); };
        if (c.interactive) {
          c.button(x, yc + 4, 20, 18, '−', { key: `dn${i}`, label: `${c.title} AO${i}：調低`, onClick: () => set(d.setpoint(i) - step) });
          c.button(x + 24, yc + 4, 20, 18, '+', { key: `up${i}`, label: `${c.title} AO${i}：調高`, onClick: () => set(d.setpoint(i) + step) });
        }
        c.text(c.interactive ? x + 50 : x, yc + 17, bad || `設定 ${trim(d.setpoint(i))}`, bad ? 'd-s d-warn' : 'd-s');
      }
    },
  }),

  tx2: visual<Transmitter2Wire>({
    shape(_d, p) {
      const side = p.side === 'left' ? 'left' : 'right';
      const w = 160, h = p.top + 66;
      return { w, h, terminals: edge(['+', '-'], side, w, h, p.top + 19).map((t) => (t.id === '-' ? { ...t, label: '−' } : t)), info: { x: side === 'left' ? 30 : 10 } };
    },
    subtitle: () => '兩線式傳送器 4–20 mA',
    draw(c, d) {
      const x = c.info.x as number, y = c.top;
      drawTransmitter(c, d, x, y, d.milliamps, !d.powered ? '未通電' : d.starved ? '迴路電壓不足' : '');
    },
  }),

  tx4: visual<Transmitter4Wire>({
    shape(_d, p) {
      const w = 196, h = p.top + 66;
      const ps: TerminalSide = p.flip ? 'right' : 'left', os: TerminalSide = p.flip ? 'left' : 'right';
      const out = edge(['OUT+', 'OUT-'], os, w, h, p.top + 19).map((t) => (t.id === 'OUT-' ? { ...t, label: 'OUT−' } : t));
      return { w, h, terminals: [...edge(['L+', 'M'], ps, w, h, p.top + 19), ...out], info: { x: p.flip ? 52 : 36 } };
    },
    subtitle: () => '四線式傳送器 4–20 mA',
    draw(c, d) {
      drawTransmitter(c, d, c.info.x as number, c.top, d.milliamps, !d.powered ? '未供電' : d.openLoop ? '輸出開路' : '');
    },
  }),

  pot: visual<Potentiometer>({
    shape(_d, p) {
      const w = 140, h = p.top + 66;
      return { w, h, terminals: [T('1', 0, p.top + 19, 'left'), T('2', 0, p.top + 47, 'left'), T('W', w, p.top + 33, 'right')] };
    },
    subtitle: (d) => `可變電阻 ${ohmsText(d.ohms)}`,
    draw(c, d) {
      const y = c.top + 9, len = 48, yw = y + d.position * len;
      c.rect(34, y, 12, len, 'd-plate', 2);
      c.path(`M${c.w - 30},${c.top + 33} H64 V${yw} H50`, 'd-line');
      c.path(`M56,${yw - 4} L48,${yw} L56,${yw + 4} Z`, 'd-line d-fill-fg');
      c.text(74, c.top + 16, `${Math.round(d.position * 100)} %`, 'd-m');
      c.button(72, c.top + 40, 20, 18, '−', { key: 'dn', label: `${c.title}：往端子 1 移動`, onClick: () => { d.position = Math.round((d.position - 0.1) * 10) / 10; } });
      c.button(96, c.top + 40, 20, 18, '+', { key: 'up', label: `${c.title}：往端子 2 移動`, onClick: () => { d.position = Math.round((d.position + 0.1) * 10) / 10; } });
    },
  }),

  'terminal-block': visual<TerminalBlock>({
    shape(d, p) {
      if (p.side === 'left' || p.side === 'right') {
        const w = 76, h = p.top + 36 + P * (d.ways - 1);
        return { w, h, terminals: edge(d.terminals, p.side, w, h, p.top + 18), info: { vertical: true, x: p.side === 'left' ? 46 : w - 46, y: 0 } };
      }
      const w = 26 + 30 * d.ways, h = p.top + 34;
      // 'top': terminals on the upper edge (a 0 V rail under the devices it serves), title below.
      if (p.side === 'top') return { w: Math.max(w, 110), h, terminals: edge(d.terminals, 'top', w, h, 28, 30), titleBottom: true, info: { vertical: false, x: 0, y: 31 } };
      return { w: Math.max(w, 110), h, terminals: edge(d.terminals, 'bottom', w, h, 28, 30), info: { vertical: false, x: 0, y: h - 31 } };
    },
    draw(c, d) {
      // The jumper bar that joins all ways.
      if (c.info.vertical === true) c.line(c.info.x as number, c.top + 18, c.info.x as number, c.top + 18 + P * (d.ways - 1), 'd-line d-accent').setAttribute('style', 'stroke-width:4');
      else c.line(28, c.info.y as number, 28 + 30 * (d.ways - 1), c.info.y as number, 'd-line d-accent').setAttribute('style', 'stroke-width:4');
    },
  }),
};

function drawTransmitter(c: LabDraw, d: Transmitter2Wire | Transmitter4Wire, x: number, y: number, milliamps: number, problem: string): void {
  c.text(x, y + 19, `${fmt(d.pv, 1)} ${d.unit}`, 'd-b');
  c.text(x, y + 37, `${fmt(milliamps, 2)} mA`, 'd-m');
  const status = problem || (d.fault ? '故障訊號' : '');
  if (status) c.text(x, y + 55, status, 'd-s d-warn');
  const step = (d.hi - d.lo) / 10;
  const set = (v: number): void => { d.pv = Math.min(d.hi, Math.max(d.lo, Math.round(v * 1000) / 1000)); };
  c.button(x + 70, y + 24, 20, 18, '−', { key: 'dn', label: `${c.title}：調低量測值`, onClick: () => set(d.pv - step) });
  c.button(x + 94, y + 24, 20, 18, '+', { key: 'up', label: `${c.title}：調高量測值`, onClick: () => set(d.pv + step) });
}

/** Plain box for devices without a standard drawing: terminals in rows on the left and right. */
const GENERIC: Visual = {
  shape(d, p) {
    const t = p.opts.terminals;
    const half = Math.ceil(d.terminals.length / 2);
    const left = t ? t.left ?? [] : d.terminals.slice(0, half);
    const right = t ? t.right ?? [] : d.terminals.slice(half);
    const top = t?.top ?? [], bottom = t?.bottom ?? [];
    const rows = Math.max(left.length, right.length, 1);
    const cols = Math.max(top.length, bottom.length);
    const w = Math.max(p.opts.w ?? 140, 40 + 30 * cols);
    const h = Math.max(p.opts.h ?? 0, p.top + 36 + P * (rows - 1) + (bottom.length ? 22 : 0));
    const start = (n: number): number => (w - 30 * (n - 1)) / 2;
    return {
      w, h,
      terminals: [
        ...edge(left, 'left', w, h, p.top + 18), ...edge(right, 'right', w, h, p.top + 18),
        ...edge(top, 'top', w, h, start(top.length), 30), ...edge(bottom, 'bottom', w, h, start(bottom.length), 30),
      ],
    };
  },
  draw() { /* the lesson's `render` adds the art */ },
};

// ---------------------------------------------------------------------------------------------
// WiringLab

interface Rec {
  device: Device;
  opts: LabPlacement;
  title: string;
  visual: Visual;
  shape: Shape;
  top: number;
  html: string | null;
  pending: { nodes: Node[]; hots: Hot[] } | null;
}

interface MeterUi {
  buttons: Record<LabTool, HTMLButtonElement>;
  modeEl: HTMLElement;
  valueEl: HTMLElement;
  unitEl: HTMLElement;
  infoEl: HTMLElement;
  infoKey: string;
}

type MeterSel = { mode: 'off' } | { mode: 'volts'; a?: string; b?: string } | { mode: 'amps'; wireId?: string };

export class WiringLab {
  /** Root element. */
  readonly el: HTMLDivElement;
  /** The circuit model; device state may be changed directly, followed by `update()`. */
  readonly circuit = new Circuit();
  /** The underlying bench (for `highlight()`, `setHint()`, `terminalName()` …). */
  readonly bench: WiringBench;
  /** After every solve, whatever caused it. Assign after building the scene. */
  onSolved?: (sol: Solution) => void;
  onMeasure?: (reading: MeterReading) => void;
  onChange?: (kind: LabChangeKind) => void;

  private readonly opts: WiringLabOptions;
  private readonly recs = new Map<string, Rec>();
  private readonly breakShown = new Map<string, boolean>();
  private readonly statusEl: HTMLElement | null;
  private statusKey = '';
  private meterUi: MeterUi | null = null;
  private sel: MeterSel = { mode: 'off' };
  private lastReading: MeterReading = { mode: 'off', value: null };
  private _tool: LabTool = 'wire';
  private showVoltages: boolean;
  private sol: Solution | null = null;
  private batching = 0;
  private dirty = false;
  private updating = false;
  private again = false;
  private destroyed = false;

  constructor(parent: HTMLElement, opts: WiringLabOptions = {}) {
    this.opts = opts;
    this.onSolved = opts.onSolved;
    this.onMeasure = opts.onMeasure;
    this.onChange = opts.onChange;
    this.showVoltages = opts.showVoltages ?? true;
    this.el = el('div', { class: 'fa-wlab' });
    this.statusEl = opts.status === false ? null : el('div', { class: 'fa-wlab-status', role: 'status', 'aria-live': 'polite' });
    if (this.statusEl) this.el.appendChild(this.statusEl);
    parent.appendChild(this.el);

    this.bench = new WiringBench(this.el, {
      width: opts.width ?? 760,
      height: opts.height ?? 420,
      editable: opts.editable ?? true,
      minWidth: opts.minWidth,
      hint: opts.hint,
      canConnect: opts.canConnect,
      onChange: (_wires, change) => {
        if (change.type === 'add') {
          // Re-create the wire through the normal path so bench and circuit share one id.
          this.bench.removeWire(change.wire.id);
          this.batch(() => { this.wire(change.wire.a, change.wire.b); });
        } else {
          this.circuit.disconnect(change.wire.id);
          this.forgetWire(change.wire.id);
          this.update();
        }
        this.onChange?.('wire');
      },
      onProbeChange: (p) => {
        this.sel = { mode: 'volts', a: p.red ?? undefined, b: p.black ?? undefined };
        this.update();
        this.onChange?.('meter');
      },
      onPickWire: (id) => {
        this.sel = { mode: 'amps', wireId: id };
        this.update();
        this.onChange?.('meter');
      },
    });

    if (opts.multimeter || opts.legend !== false) {
      const foot = el('div', { class: 'fa-wlab-foot' });
      this.el.appendChild(foot);
      if (opts.multimeter) this.buildMeter(foot);
      if (this.meterOnly) this.pickUpMeter();
      if (opts.legend !== false) {
        const lg = legend(foot, [
          { color: 'var(--wire-hot)', label: `≥ ${trim(opts.hotVolts ?? 20)} V（+24 V）` },
          { color: 'var(--wire-0v)', label: '0 V（M）' },
          { color: 'var(--wire-mid)', label: '介於兩者之間' },
          { color: 'var(--wire-float)', label: '浮接（沒有接到電位）' },
        ]);
        lg.appendChild(el('span', {}, el('span', { class: 'fa-wlab-flowkey' }), '亮點移動＝電流方向'));
      }
    }
    this.update();
  }

  // ---- devices

  /** Put a device on the bench and into the circuit; returns the device. */
  add<T extends Device>(device: T, place: LabPlacement): T {
    this.circuit.addDevice(device);
    const title = place.title ?? device.id;
    const std = VISUALS[device.kind] ?? GENERIC;
    let visual = std;
    if (place.visual) {
      const v = place.visual;
      visual = { shape: () => ({ w: v.w, h: v.h, terminals: v.terminals, bare: v.bare }), draw: (c, d) => v.render?.(c, d) };
    }
    const subtitle = place.subtitle ?? visual.subtitle?.(device) ?? '';
    const bare = place.visual?.bare === true;
    const top = bare ? 0 : subtitle ? 38 : 24;
    const shape = visual.shape(device, { top, side: place.side, flip: !!place.flip, opts: place });
    const missing = device.terminals.filter((t) => !shape.terminals.some((s) => s.id === t));
    if (missing.length) {
      this.circuit.removeDevice(device.id);
      throw new Error(`WiringLab: the drawing of "${device.id}" has no terminal for ${missing.join(', ')}`);
    }
    const terminals = shape.terminals.map((t) => (place.labels?.[t.id] !== undefined ? { ...t, label: place.labels[t.id] } : t));
    const rec: Rec = { device, opts: place, title, visual, shape, top, html: null, pending: null };
    this.recs.set(device.id, rec);
    this.bench.addDevice({
      id: device.id, title, subtitle, x: place.x, y: place.y, w: shape.w, h: shape.h, kind: device.kind, terminals, bare: shape.bare, titleBottom: shape.titleBottom,
      render: (g, bench) => {
        const p = rec.pending;
        if (!p) return;
        rec.pending = null;
        g.append(...p.nodes);
        for (const { el: target, h } of p.hots) bench.hotspot(target, h);
      },
    });
    this.changed();
    return device;
  }

  /** Remove a device and its wires. */
  remove(deviceId: string): boolean {
    if (!this.recs.has(deviceId)) return false;
    for (const w of this.circuit.wires) if (w.a.startsWith(`${deviceId}.`) || w.b.startsWith(`${deviceId}.`)) this.forgetWire(w.id);
    const prefix = `${deviceId}.`;
    if (this.sel.mode === 'volts' && (this.sel.a?.startsWith(prefix) || this.sel.b?.startsWith(prefix))) this.sel = { mode: 'volts' };
    this.recs.delete(deviceId);
    this.bench.removeDevice(deviceId);
    this.circuit.removeDevice(deviceId);
    this.changed();
    return true;
  }

  /** Look a device up by id (throws when it does not exist). */
  device<T extends Device = Device>(id: string): T { return this.circuit.device<T>(id); }

  // ---- wires

  /**
   * Connect two terminals; returns the wire id. `fixed` wires cannot be removed by the learner
   * (but `unwire()` works on them at any time).
   */
  wire(a: string, b: string, o: Omit<LabWireSpec, 'a' | 'b'> = {}): string {
    // Wires that stand for the learner's own (answer wiring, restored scenes) get the same resistance as drawn ones.
    const ohms = o.ohms ?? (o.fixed ? undefined : this.opts.wireOhms?.(a, b));
    const w = this.circuit.connect(a, b, { id: o.id, ohms, broken: o.broken, tag: o.fixed ? 'fixed' : 'user' });
    try {
      this.bench.addWire(a, b, { id: w.id, fixed: !!o.fixed, color: o.color });
    } catch (e) {
      this.circuit.disconnect(w.id);
      throw e;
    }
    if (o.showBreak !== undefined) this.breakShown.set(w.id, o.showBreak);
    this.changed();
    return w.id;
  }

  /** Remove a wire by id (fixed or not). */
  unwire(wireId: string): boolean {
    if (!this.circuit.disconnect(wireId)) return false;
    this.bench.removeWire(wireId);
    this.forgetWire(wireId);
    this.changed();
    return true;
  }

  /** Every wire on the bench. */
  wires(): LabWire[] { return this.circuit.wires.map(toLabWire); }

  /** The wire that directly joins two terminals (either direction), if any. */
  findWire(a: string, b: string): LabWire | undefined {
    const w = this.circuit.wires.find((x) => (x.a === a && x.b === b) || (x.a === b && x.b === a));
    return w ? toLabWire(w) : undefined;
  }

  /**
   * Are the two terminals on the same wire-connected net? Daisy chains and bridged terminal
   * blocks count; a switch, fuse or any other device in between does not. Broken wires still
   * count (this is what the wiring looks like).
   */
  isWired(a: string, b: string): boolean {
    return this.circuit.hasTerminal(a) && this.circuit.hasTerminal(b) && this.circuit.isWired(a, b);
  }

  /**
   * Inject or repair an open-circuit fault: the wire stays on the bench but carries no
   * current. It looks intact unless `showBreak` is true (default: the lab's `showBreak` option).
   */
  setWireBroken(wireId: string, broken: boolean, o: { showBreak?: boolean } = {}): boolean {
    if (!this.circuit.setWireBroken(wireId, broken)) return false;
    if (o.showBreak !== undefined) this.breakShown.set(wireId, o.showBreak);
    this.changed();
    return true;
  }

  /** Change a wire's resistance, e.g. `wireOhms(lengthM, areaMm2)` from a slider. */
  setWireOhms(wireId: string, ohms: number): boolean {
    if (!this.circuit.setWireOhms(wireId, ohms)) return false;
    this.changed();
    return true;
  }

  /** Replace the learner's (non-fixed) wires by the given connections; returns the new wire ids. */
  setUserWires(pairs: readonly (readonly [string, string] | LabWireSpec)[]): string[] {
    const ids: string[] = [];
    this.batch(() => {
      this.clearUserWires();
      for (const p of pairs) {
        const spec: LabWireSpec = 'a' in p ? p : { a: p[0], b: p[1] };
        ids.push(this.wire(spec.a, spec.b, { ...spec, fixed: false }));
      }
    });
    return ids;
  }

  /** The learner's (non-fixed) wires as terminal pairs. */
  userWires(): [string, string][] {
    return this.circuit.wires.filter((w) => w.tag !== 'fixed').map((w) => [w.a, w.b]);
  }

  /** Remove every non-fixed wire. */
  clearUserWires(): void {
    this.batch(() => { for (const w of this.circuit.wires) if (w.tag !== 'fixed') this.unwire(w.id); });
  }

  private forgetWire(id: string): void {
    this.breakShown.delete(id);
    if (this.sel.mode === 'amps' && this.sel.wireId === id) {
      this.sel = { mode: 'amps' };
      this.bench.setClamp(null);
    }
  }

  // ---- editing and tools

  get editable(): boolean { return this.bench.editable; }

  /**
   * Allow or forbid changing wires (devices and the multimeter stay usable).
   * A locked bench with a multimeter panel hides the wiring tool and starts on the voltage range.
   */
  setEditable(editable: boolean): void {
    this.bench.setEditable(editable);
    if (this.meterOnly && this._tool === 'wire') this.pickUpMeter();
    this.changed();
  }

  /** A locked bench with a multimeter panel: the only thing a click can do is measure. */
  private get meterOnly(): boolean { return this.meterUi !== null && !this.bench.editable; }

  /** Select the voltage range with no probes placed (no repaint; the caller updates). */
  private pickUpMeter(): void {
    this._tool = 'volts';
    this.sel = { mode: 'volts' };
    this.bench.setProbes(null, null);
    this.bench.setClamp(null);
    this.bench.setMode('probe');
  }

  /** Switch voltage colouring and current animation on or off. */
  setShowVoltages(show: boolean): void {
    if (show === this.showVoltages) return;
    this.showVoltages = show;
    this.changed();
  }

  get tool(): LabTool { return this._tool; }

  /** Choose what a click on the bench does (the multimeter panel calls this). */
  setTool(tool: LabTool): void {
    this._tool = tool;
    if (tool === 'volts' && this.sel.mode !== 'volts') { this.sel = { mode: 'volts' }; this.bench.setClamp(null); }
    if (tool === 'amps' && this.sel.mode !== 'amps') { this.sel = { mode: 'amps' }; this.bench.setProbes(null, null); }
    this.bench.setMode(tool === 'wire' ? 'wire' : tool === 'volts' ? 'probe' : 'clamp');
    this.changed();
  }

  // ---- multimeter

  /** The present multimeter state and reading. */
  get meter(): MeterReading { return { ...this.lastReading }; }

  /** Put the probes on two terminals (red on `a`); returns the reading in volts. */
  measureVolts(a: string, b: string): number | null {
    if (!this.circuit.hasTerminal(a) || !this.circuit.hasTerminal(b) || a === b) throw new Error(`WiringLab.measureVolts: need two different existing terminals (got "${a}", "${b}")`);
    this.sel = { mode: 'volts', a, b };
    this.bench.setClamp(null);
    this.bench.setProbes(a, b);
    this.changed();
    return this.lastReading.value;
  }

  /** Clamp the meter around a wire; returns the current in amps (signed a → b). */
  measureAmps(wireId: string): number | null {
    if (!this.circuit.wire(wireId)) throw new Error(`WiringLab.measureAmps: unknown wire "${wireId}"`);
    this.sel = { mode: 'amps', wireId };
    this.bench.setProbes(null, null);
    this.bench.setClamp(wireId);
    this.changed();
    return this.lastReading.value;
  }

  /** Remove probes and clamp, switch the meter off and return to the wiring tool. */
  clearMeter(): void {
    if (this.meterOnly) {
      this.pickUpMeter();
      this.changed();
      return;
    }
    this.sel = { mode: 'off' };
    this.bench.setProbes(null, null);
    this.bench.setClamp(null);
    this._tool = 'wire';
    this.bench.setMode('wire');
    this.changed();
  }

  // ---- solving

  /** The latest solution. */
  get solution(): Solution { return this.sol ?? this.update(); }

  /**
   * Solve and repaint now. Call it after changing device state from your own code. Inside
   * `batch()` the work is postponed to the end of the batch.
   */
  update(): Solution {
    if (this.destroyed) return this.sol!;
    if (this.batching > 0) { this.dirty = true; return this.sol ?? (this.sol = this.circuit.solve()); }
    if (this.updating) { this.again = true; return this.sol!; }
    this.updating = true;
    try {
      // A handler may change devices and ask for another update: repeat, but never endlessly.
      for (let round = 0; round < 6; round++) {
        this.again = false;
        const s = this.sel;
        const sol = this.circuit.solve({ meter: s.mode === 'volts' && s.a !== undefined && s.b !== undefined ? { a: s.a, b: s.b } : null });
        this.sol = sol;
        this.repaint(sol);
        this.reportMeter(sol);
        this.onSolved?.(sol);
        if (!this.again) break;
      }
    } finally {
      this.updating = false;
    }
    return this.sol!;
  }

  /** Make several changes with a single solve + repaint at the end. */
  batch(fn: () => void): void {
    this.batching++;
    try { fn(); } finally {
      this.batching--;
      if (this.batching === 0 && this.dirty) { this.dirty = false; this.update(); }
    }
  }

  /**
   * Answer "what would happen if…" without disturbing the bench: device states are saved,
   * `mutate` changes them, the circuit is solved, `read` extracts the answer, and everything
   * is put back. Do not change the wiring inside `mutate`.
   *
   *   const works = lab.whatIf(() => { b1.detecting = true; }, () => di.channelOn(0))
   *              && lab.whatIf(() => { b1.detecting = false; }, () => !di.channelOn(0));
   */
  whatIf<R>(mutate: () => void, read: (sol: Solution) => R): R {
    const saved = this.circuit.devices.map((d) => [d, d.getState()] as const);
    try {
      mutate();
      return read(this.circuit.solve());
    } finally {
      for (const [d, state] of saved) d.setState(state);
      const s = this.sel;
      this.sol = this.circuit.solve({ meter: s.mode === 'volts' && s.a !== undefined && s.b !== undefined ? { a: s.a, b: s.b } : null });
    }
  }

  // ---- scenes

  /** Wiring and device states as plain data. */
  snapshot(): LabScene {
    const devices: Record<string, DeviceState> = {};
    for (const d of this.circuit.devices) devices[d.id] = d.getState();
    return {
      wires: this.circuit.wires.map((w) => ({ id: w.id, a: w.a, b: w.b, fixed: w.tag === 'fixed', ohms: w.ohms, broken: w.broken, showBreak: this.breakShown.get(w.id) })),
      devices,
    };
  }

  /** Go back to a snapshot: all wires are replaced, device states restored (devices themselves are not added or removed). */
  restore(scene: LabScene): void {
    this.batch(() => {
      for (const w of this.circuit.wires) this.unwire(w.id);
      for (const w of scene.wires) {
        if (this.circuit.hasTerminal(w.a) && this.circuit.hasTerminal(w.b)) this.wire(w.a, w.b, w);
      }
      for (const d of this.circuit.devices) {
        const state = scene.devices[d.id];
        if (state) d.setState(state);
      }
      this.update();
    });
  }

  destroy(): void {
    this.destroyed = true;
    this.bench.destroy();
    this.el.remove();
  }

  // ---- internals

  /** A change made from code: solve now, or at the end of the batch. */
  private changed(): void {
    if (this.batching > 0) this.dirty = true;
    else this.update();
  }

  private tone(volts: number, floating: boolean): WireTone {
    if (!this.showVoltages) return 'none';
    if (floating) return 'float';
    if (volts >= (this.opts.hotVolts ?? 20)) return 'hot';
    return Math.abs(volts) < 1 ? '0v' : 'mid';
  }

  private repaint(sol: Solution): void {
    const bench = this.bench;
    for (const w of this.circuit.wires) {
      const fa = sol.isFloating(w.a), fb = sol.isFloating(w.b);
      const va = sol.localVoltage(w.a), vb = sol.localVoltage(w.b);
      // A wire with one dead end (broken, or very high resistance) takes the colour of the live end.
      const volts = fa ? vb : fb || w.broken ? va : (va + vb) / 2;
      const amps = sol.wireCurrent(w.id);
      const mag = Math.abs(amps);
      const level = !this.showVoltages || mag < 0.0005 ? 0 : mag < 0.02 ? 1 : mag < 0.5 ? 2 : 3;
      const clamped = this.sel.mode === 'amps' && this.sel.wireId === w.id;
      bench.setWireStyle(w.id, {
        tone: this.tone(volts, fa && fb),
        flow: amps < 0 ? -level : level,
        broken: w.broken && (this.breakShown.get(w.id) ?? this.opts.showBreak ?? false),
        label: clamped ? ampsText(mag) : '',
      });
    }
    for (const ref of this.circuit.terminals) bench.setTerminalStyle(ref, { tone: this.tone(sol.localVoltage(ref), sol.isFloating(ref)) });
    for (const rec of this.recs.values()) this.paintDevice(rec, sol);
    this.paintStatus(sol);
  }

  private paintDevice(rec: Rec, sol: Solution): void {
    const scratch = svgEl('g');
    const hots: Hot[] = [];
    const draw = new LabDraw(scratch, {
      w: rec.shape.w, h: rec.shape.h, top: rec.top, title: rec.title, interactive: rec.opts.interactive !== false,
      aids: this.showVoltages, sol, opts: rec.opts, info: rec.shape.info ?? {}, hots,
      after: () => { this.update(); this.onChange?.('device'); },
    });
    rec.visual.draw(draw, rec.device);
    rec.opts.render?.(draw, rec.device);
    if (rec.opts.subtitle === undefined && rec.visual.subtitle) this.bench.setDeviceText(rec.device.id, { subtitle: rec.visual.subtitle(rec.device) });
    // Only touch the live DOM when the drawing really changed (keeps focus, hover and animations).
    const html = scratch.innerHTML;
    if (html === rec.html) return;
    rec.html = html;
    rec.pending = { nodes: [...scratch.childNodes], hots };
    this.bench.refresh(rec.device.id);
  }

  private paintStatus(sol: Solution): void {
    if (!this.statusEl) return;
    const name = (id: string): string => this.recs.get(id)?.title ?? id;
    const lines = describeWarnings(sol.warnings, name);
    let tone = '';
    if (lines.length) tone = sol.warnings.some(isFaultWarning) ? 'danger' : 'warn';
    else {
      const psu = this.circuit.devices.find((d) => d.kind === 'psu') as PowerSupply | undefined;
      if (psu) lines.push(psu.on ? `${name(psu.id)}：輸出 ${fmt(psu.outputVolts, 1)} V，供應 ${ampsText(psu.amps)}（額定 ${trim(psu.maxAmps)} A）。` : `${name(psu.id)}：電源關閉。`);
    }
    const key = `${tone}|${lines.join('|')}`;
    if (key === this.statusKey) return;
    this.statusKey = key;
    this.statusEl.className = `fa-wlab-status${tone ? ` ${tone}` : ''}`;
    if (lines.length <= 1) this.statusEl.replaceChildren(lines[0] ?? '');
    else this.statusEl.replaceChildren(el('ul', {}, lines.map((t) => el('li', {}, t))));
  }

  private reportMeter(sol: Solution): void {
    const s = this.sel;
    let r: MeterReading;
    if (s.mode === 'volts') r = { mode: 'volts', a: s.a, b: s.b, value: s.a !== undefined && s.b !== undefined ? sol.voltageBetween(s.a, s.b) : null };
    else if (s.mode === 'amps') r = { mode: 'amps', wireId: s.wireId, value: s.wireId !== undefined ? sol.wireCurrent(s.wireId) : null };
    else r = { mode: 'off', value: null };
    const p = this.lastReading;
    const sameValue = r.value === p.value || (r.value !== null && p.value !== null && Math.abs(r.value - p.value) < 1e-9);
    const same = r.mode === p.mode && r.a === p.a && r.b === p.b && r.wireId === p.wireId && sameValue;
    this.lastReading = r;
    this.paintMeter(r);
    if (!same) this.onMeasure?.({ ...r });
  }

  private buildMeter(parent: HTMLElement): void {
    const tools = el('div', { class: 'fa-wlab-tools', role: 'group', 'aria-label': '工具' }, el('span', { class: 'lbl' }, '工具'));
    const pick = (tool: LabTool): void => { this.setTool(tool); this.onChange?.('meter'); };
    const buttons: Record<LabTool, HTMLButtonElement> = {
      wire: button(tools, { label: '✎ 接線', small: true, title: '點端子接線、點導線移除', onClick: () => pick('wire') }),
      volts: button(tools, { label: 'V⎓ 量電壓', small: true, title: '直流電壓檔：點兩個端子放紅、黑探棒', onClick: () => pick('volts') }),
      amps: button(tools, { label: 'A⎓ 量電流', small: true, title: '直流電流（鉤表）：點一條導線', onClick: () => pick('amps') }),
    };
    button(tools, { label: '移開電表', small: true, variant: 'ghost', title: '拿掉探棒並回到接線', onClick: () => { this.clearMeter(); this.onChange?.('meter'); } });
    const modeEl = el('span', { class: 'mode' });
    const valueEl = el('span', { class: 'value' });
    const unitEl = el('span', { class: 'unit' });
    const infoEl = el('div', { class: 'fa-wlab-meterinfo' });
    parent.appendChild(el('div', { class: 'fa-wlab-meter' }, tools,
      el('div', { class: 'fa-wlab-meterinfo', style: { gridColumn: 'auto' } }, '電表'),
      el('div', { class: 'fa-wlab-lcd', role: 'status', 'aria-label': '電表讀值' }, modeEl, valueEl, unitEl), infoEl));
    this.meterUi = { buttons, modeEl, valueEl, unitEl, infoEl, infoKey: '\u0000' };
  }

  private paintMeter(r: MeterReading): void {
    const ui = this.meterUi;
    if (!ui) return;
    for (const t of ['wire', 'volts', 'amps'] as const) {
      const pressed = String(this._tool === t);
      if (ui.buttons[t].getAttribute('aria-pressed') !== pressed) ui.buttons[t].setAttribute('aria-pressed', pressed);
    }
    const locked = !this.bench.editable;
    if (ui.buttons.wire.hidden !== locked) ui.buttons.wire.hidden = locked;
    let mode = 'OFF', value = '– – –', unit = '';
    const info: (Node | string)[] = [];
    const name = (ref: string): string => this.bench.terminalName(ref);
    if (r.mode === 'volts') {
      mode = 'V ⎓';
      unit = 'V';
      if (r.value !== null) value = fmt(r.value, Math.abs(r.value) < 99.995 ? 2 : 1);
      if (r.a === undefined) info.push('還沒放探棒：選「量電壓」後點兩個端子。');
      else info.push(el('b', { class: 'red' }, '紅 ＋'), ` ${name(r.a)}　`, el('b', { class: 'black' }, '黑 －'), ` ${r.b !== undefined ? name(r.b) : '（再點一個端子）'}`);
    } else if (r.mode === 'amps') {
      mode = 'A ⎓';
      unit = 'mA';
      const w = r.wireId !== undefined ? this.circuit.wire(r.wireId) : undefined;
      if (r.value !== null && w) {
        const x = Math.abs(r.value);
        if (x < 0.9995) value = fmt(x * 1000, x < 0.09995 ? 2 : 1);
        else { value = fmt(x, 3); unit = 'A'; }
        info.push(x < 5e-7 ? `導線 ${name(w.a)} ↔ ${name(w.b)}：沒有電流。` : `電流方向：${name(r.value > 0 ? w.a : w.b)} → ${name(r.value > 0 ? w.b : w.a)}`);
      } else info.push('還沒選導線：選「量電流」後點一條導線。');
    } else info.push('電表未使用。量電壓是排錯的第一步。');
    if (ui.modeEl.textContent !== mode) ui.modeEl.textContent = mode;
    if (ui.valueEl.textContent !== value) ui.valueEl.textContent = value;
    if (ui.unitEl.textContent !== unit) ui.unitEl.textContent = unit;
    const key = info.map((n) => (typeof n === 'string' ? n : n.textContent)).join('');
    if (key !== ui.infoKey) { ui.infoKey = key; ui.infoEl.replaceChildren(...info); }
  }
}

function toLabWire(w: Wire): LabWire {
  return { id: w.id, a: w.a, b: w.b, fixed: w.tag === 'fixed', broken: w.broken, ohms: w.ohms };
}
