/** Lesson-local building blocks shared by the scenes of ch02-03 (bench layout, custom drawings, small widgets). */
import { Transmitter2Wire, type Device, type Transmitter4Wire } from '@/sim/electrical';
import { el, fmt, slider, svgEl, type SliderHandle } from '@/ui';
import type { LabDraw, LabPlacement, WiringLab } from '@/ui/wiringLab';
import { RAW_FULL, scaleRaw } from './logic';

/** One compact bench size for every scene: readable on a phone without sideways scrolling. */
export const BENCH = { width: 470, height: 286, minWidth: 340 } as const;
/** LT1's minimum terminal voltage in this lesson (typical transmitters need 10–12 V). */
export const LT_MIN_VOLTS = 12;
/** Typographic minus on the AI terminal label. */
export const AI_LABELS = { 'AI0-': 'AI0−' } as const;

/** The model answer of the 2-wire loop: supply → transmitter → analog input → back to the supply. */
export const LOOP_ANSWER: [string, string][] = [
  ['G1.L+', 'LT1.+'],
  ['LT1.-', 'AI.AI0+'],
  ['AI.AI0-', 'G1.M'],
];

/** Everything of a scene goes into one column that does not grow past a comfortable width. */
export function sceneBox(host: HTMLElement): HTMLDivElement {
  const box = el('div', { class: 'fa-stack', style: { maxWidth: '620px', margin: '0 auto' } });
  host.appendChild(box);
  return box;
}

/** A status line for 1–3 sentences about what a demonstration just did. */
export function messageLine(parent: HTMLElement, text: string): (text: string) => void {
  const p = el('p', { class: 'fa-note', role: 'status', 'aria-live': 'polite' }, text);
  parent.appendChild(p);
  return (t) => { if (p.textContent !== t) p.textContent = t; };
}

/** Timeouts that a scene can cancel together (before the next demonstration, and on destroy). */
export function timerBag(): { later(ms: number, fn: () => void): void; clear(): void } {
  let ids: number[] = [];
  return {
    later(ms, fn) { ids.push(window.setTimeout(fn, ms)); },
    clear() { ids.forEach((t) => window.clearTimeout(t)); ids = []; },
  };
}

export function newLevelTransmitter(pv: number): Transmitter2Wire {
  return new Transmitter2Wire('LT1', { lo: 0, hi: 2, unit: 'm', pv, minVolts: LT_MIN_VOLTS });
}

/** Value, loop current, status and the − / + keys of a transmitter (same content as the standard drawing). */
function drawReadout(c: LabDraw, d: Transmitter2Wire | Transmitter4Wire, x: number, y: number, digits: number, problem: string, step: number): void {
  c.text(x, y + 18, `${fmt(d.pv, digits)} ${d.unit}`, 'd-b');
  c.text(x, y + 36, `${fmt(d.milliamps, 2)} mA`, 'd-m');
  const status = problem || (d.fault ? '故障訊號' : '');
  if (status) c.text(x, y + 53, status, 'd-s d-warn');
  const set = (v: number): void => { d.pv = Math.min(d.hi, Math.max(d.lo, Math.round(v * 1000) / 1000)); };
  c.button(x, y + 60, 20, 18, '−', { key: 'dn', label: `${c.title}：調低量測值`, onClick: () => set(d.pv - step) });
  c.button(x + 24, y + 60, 20, 18, '+', { key: 'up', label: `${c.title}：調高量測值`, onClick: () => set(d.pv + step) });
}

/**
 * LT1 drawn together with the tank it measures. Its terminals are on the right edge with "−"
 * above "+", so that the loop G1 → LT1 → AI → G1 can be wired as a ring without crossing wires.
 */
export function levelTransmitterPlacement(x: number, y: number): LabPlacement {
  return {
    x, y, title: 'LT1 液位傳送器', subtitle: '兩線式 4–20 mA・0–2.0 m',
    visual: {
      w: 184, h: 146,
      terminals: [
        { id: '-', label: '−', x: 184, y: 60, side: 'right' },
        { id: '+', x: 184, y: 116, side: 'right' },
      ],
      render(c: LabDraw, dev: Device) {
        const d = dev as Transmitter2Wire;
        const x0 = 14, y0 = 48, w = 44, h = 86;
        const frac = Math.min(1, Math.max(0, (d.pv - d.lo) / (d.hi - d.lo)));
        c.rect(x0, y0, w, h, 'd-plate', 4);
        const wh = Math.round((h - 4) * frac * 10) / 10;
        if (wh > 0.5) c.rect(x0 + 2, y0 + h - 2 - wh, w - 4, wh, 'd-box', 2).setAttribute('style', 'fill:var(--series-6);fill-opacity:0.6;stroke:none');
        for (const [f, label] of [[0, '0'], [0.5, '1'], [1, '2 m']] as const) {
          const ty = y0 + h - 2 - (h - 4) * f;
          c.line(x0 + w, ty, x0 + w + 5, ty, 'd-thin');
          c.text(x0 + w + 8, ty + 4, label, 'd-s');
        }
        c.text(x0 + w / 2, y0 + 15, 'T1', 'd-s', 'middle');
        // Loop-powered: no current means no power, whatever voltage sits on one terminal.
        drawReadout(c, d, 100, 46, 2, d.milliamps < 0.5 ? '未通電' : d.starved ? '迴路電壓不足' : '', 0.1);
      },
    },
  };
}

/**
 * FT1, a separately powered (4-wire) flow meter: supply terminals on the bottom edge, the
 * active 4–20 mA output on the right edge facing the analog input.
 */
export function flowTransmitterPlacement(x: number, y: number): LabPlacement {
  return {
    x, y, title: 'FT1 流量計', subtitle: '四線式 4–20 mA・0–50 L/min',
    visual: {
      w: 184, h: 132,
      terminals: [
        { id: 'OUT+', x: 184, y: 60, side: 'right' },
        { id: 'OUT-', label: 'OUT−', x: 184, y: 88, side: 'right' },
        { id: 'M', x: 96, y: 132, side: 'bottom' },
        { id: 'L+', x: 140, y: 132, side: 'bottom' },
      ],
      render(c: LabDraw, dev: Device) {
        const d = dev as Transmitter4Wire;
        drawReadout(c, d, 14, 36, 1, !d.powered ? '未供電' : d.openLoop ? '輸出開路' : '', 5);
      },
    },
  };
}

/** The level slider under the bench; the − / + keys on LT1 move the same value. */
export function levelSlider(parent: HTMLElement, lab: WiringLab, lt: Transmitter2Wire): SliderHandle {
  return slider(parent, {
    label: 'T1 水槽液位', min: lt.lo, max: lt.hi, step: 0.05, value: lt.pv, unit: 'm', format: (v) => fmt(v, 2),
    onInput: (v) => { lt.pv = v; lab.update(); },
  });
}

// ---------------------------------------------------------------------------------------------
// Signal strip: one current axis with the NAMUR NE 43 bands, and the raw / engineering values
// that the same position stands for.

export interface SignalStrip { update(mA: number, lo: number, hi: number): void }

export function signalStrip(parent: HTMLElement): SignalStrip {
  const W = 420, X0 = 66, SPAN = 344, MAX = 24;
  const X = (mA: number): number => Math.round((X0 + (Math.min(MAX, Math.max(0, mA)) / MAX) * SPAN) * 10) / 10;
  const svg = svgEl('svg', { viewBox: `0 0 ${W} 102`, role: 'img', 'aria-label': '電流、原始值與工程值的對應，以及 NAMUR NE 43 的範圍' });
  svg.setAttribute('style', 'display:block;width:100%;max-width:560px;height:auto;margin:0 auto;font-family:var(--font)');
  const add = <K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>, style: string, text?: string): SVGElementTagNameMap[K] => {
    const n = svgEl(tag, attrs);
    n.setAttribute('style', style);
    if (text !== undefined) n.textContent = text;
    svg.appendChild(n);
    return n;
  };
  const label = (x: number, y: number, text: string, anchor = 'middle', style = 'fill:var(--fg-muted);font-size:11px'): SVGTextElement =>
    add('text', { x, y, 'text-anchor': anchor }, style, text);
  // NE 43 bands on the current axis.
  const band = (from: number, to: number, fill: string): void => { add('rect', { x: X(from), y: 12, width: X(to) - X(from), height: 18 }, `fill:${fill}`); };
  band(0, 3.6, 'var(--danger-soft)');
  band(3.6, 3.8, 'var(--bg-sunken)');
  band(3.8, 20.5, 'var(--ok-soft)');
  band(20.5, 21, 'var(--bg-sunken)');
  band(21, MAX, 'var(--danger-soft)');
  add('rect', { x: X(0), y: 12, width: SPAN, height: 18, rx: 3 }, 'fill:none;stroke:var(--border)');
  // The cursor lies under every label (drawn first); the labels get a halo so they stay readable on it.
  const cursor = add('line', { x1: 0, y1: 10, x2: 0, y2: 96 }, 'stroke:var(--accent);stroke-width:1.5;opacity:0.75');
  const knob = add('path', { d: 'M -5 1 L 5 1 L 0 10 Z' }, 'fill:var(--accent)');
  const halo = ';paint-order:stroke;stroke:var(--sim-bg);stroke-width:3px;stroke-linejoin:round';
  const bandText = (x: number, text: string, color: string): void => { label(x, 25, text, 'middle', `fill:${color};font-size:11px;font-weight:700${halo}`); };
  bandText((X(0) + X(3.6)) / 2, '故障', 'var(--danger)');
  bandText((X(3.8) + X(20.5)) / 2, '量測範圍 3.8–20.5 mA', 'var(--ok)');
  bandText((X(21) + X(MAX)) / 2, '故障', 'var(--danger)');
  for (const m of [0, 4, 8, 12, 16, 20, 24]) {
    add('line', { x1: X(m), y1: 30, x2: X(m), y2: 35 }, 'stroke:var(--fg-muted);stroke-width:1');
    label(X(m), 46, String(m), 'middle', `fill:var(--fg-muted);font-size:11px${halo}`);
  }
  label(4, 46, '電流 mA', 'start');
  label(4, 68, '原始值', 'start');
  label(4, 90, '工程值', 'start');
  // The 4–20 mA span is what the raw and engineering scales are tied to.
  for (const y of [72, 94]) add('line', { x1: X(4), y1: y, x2: X(20), y2: y }, 'stroke:var(--border);stroke-width:1');
  const mono = `fill:var(--fg);font-size:11.5px;font-family:var(--mono)${halo}`;
  ([[4, 'start'], [12, 'middle'], [20, 'end']] as const).forEach(([m, anchor]) => label(X(m), 68, String(Math.round(((m - 4) / 16) * RAW_FULL)), anchor, mono));
  const eng = ([[4, 'start'], [12, 'middle'], [20, 'end']] as const).map(([m, anchor]) => label(X(m), 90, '', anchor, mono));
  parent.appendChild(el('div', {}, svg as unknown as Node));
  const trim = (v: number): string => String(Math.round(v * 100) / 100);
  return {
    update(mA, lo, hi) {
      const x = String(X(mA));
      cursor.setAttribute('x1', x);
      cursor.setAttribute('x2', x);
      knob.setAttribute('transform', `translate(${x} 0)`);
      [0, RAW_FULL / 2, RAW_FULL].forEach((raw, i) => {
        const t = trim(scaleRaw(raw, lo, hi));
        if (eng[i].textContent !== t) eng[i].textContent = t;
      });
    },
  };
}
