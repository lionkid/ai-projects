/** Status indicators: LEDs, pills and bar meters. */
import { el, fmt } from './dom';

export type LedColor = 'green' | 'red' | 'amber' | 'blue';
export type LedState = boolean | 'blink' | 'fast';

export interface LedHandle { el: HTMLElement; set(state: LedState): void; setColor(c: LedColor): void; setLabel(text: string): void; readonly state: LedState }

/** A labelled LED. `blink` ≈ 1 Hz, `fast` ≈ 4 Hz (activity). */
export function led(parent: HTMLElement, o: { label?: string; color?: LedColor; state?: LedState; title?: string } = {}): LedHandle {
  let state: LedState = o.state ?? false;
  let color: LedColor = o.color ?? 'green';
  const lamp = el('span', { class: 'fa-led-lamp' });
  const labelEl = el('span', { class: 'fa-led-label' }, o.label ?? '');
  const wrap = el('span', { class: 'fa-led', title: o.title }, lamp, o.label != null ? labelEl : null);
  parent.appendChild(wrap);
  const paint = () => { lamp.className = `fa-led-lamp ${color} ${state === true ? 'on' : state === 'blink' ? 'on blink' : state === 'fast' ? 'on fast' : ''}`.trim(); };
  paint();
  return {
    el: wrap,
    set(s) { if (s !== state) { state = s; paint(); } },
    setColor(c) { if (c !== color) { color = c; paint(); } },
    setLabel(t) { labelEl.textContent = t; },
    get state() { return state; },
  };
}

export type Tone = 'ok' | 'warn' | 'danger' | 'muted' | 'accent';
export interface PillHandle { el: HTMLElement; set(text: string, tone?: Tone): void }

/** Small rounded status label, e.g. `RUN`, `離線`, `逾時`. */
export function statusPill(parent: HTMLElement, o: { text: string; tone?: Tone; title?: string }): PillHandle {
  const pill = el('span', { class: `fa-pill ${o.tone ?? 'muted'}`, title: o.title }, o.text);
  parent.appendChild(pill);
  return { el: pill, set(text, tone = 'muted') { if (pill.textContent !== text) pill.textContent = text; const c = `fa-pill ${tone}`; if (pill.className !== c) pill.className = c; } };
}

export interface MeterHandle { el: HTMLElement; set(v: number): void; setRange(min: number, max: number): void }

/**
 * Horizontal bar meter with optional warning/danger thresholds (values above `warn`/`danger`
 * recolour the bar; pass `invert: true` when low values are the bad ones).
 */
export function meter(parent: HTMLElement, o: { label: string; min?: number; max: number; unit?: string; digits?: number; warn?: number; danger?: number; invert?: boolean; value?: number }): MeterHandle {
  let min = o.min ?? 0, max = o.max;
  const fill = el('span', { class: 'fa-meter-fill' });
  const val = el('span', { class: 'fa-meter-value' }, '–');
  const wrap = el('div', { class: 'fa-meter' }, el('span', { class: 'fa-meter-label' }, o.label), el('span', { class: 'fa-meter-track' }, fill), val);
  parent.appendChild(wrap);
  const unit = o.unit ? ` ${o.unit}` : '';
  const set = (v: number) => {
    const f = Math.max(0, Math.min(1, (v - min) / (max - min || 1)));
    fill.style.width = `${f * 100}%`;
    const bad = (t: number | undefined) => t != null && (o.invert ? v <= t : v >= t);
    fill.className = `fa-meter-fill ${bad(o.danger) ? 'danger' : bad(o.warn) ? 'warn' : ''}`.trim();
    const t = fmt(v, o.digits ?? 1) + unit;
    if (val.textContent !== t) val.textContent = t;
  };
  if (o.value != null) set(o.value);
  return { el: wrap, set, setRange(a, b) { min = a; max = b; } };
}
