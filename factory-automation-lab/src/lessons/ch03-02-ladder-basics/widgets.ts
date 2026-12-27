/**
 * Small lesson-local widgets: a panel push button (momentary or latching), an output indicator
 * and a one-line status message. The shared toolkit has toggles and plain buttons, but no
 * button that is "pressed while held", which is what a start/stop circuit needs.
 */
import './lesson.css';
import { el, renderInline } from '@/ui';

export interface PushButton {
  el: HTMLElement;
  readonly pressed: boolean;
  /** Press or release from a script. */
  set(pressed: boolean): void;
  destroy(): void;
}

export interface PushButtonOpts {
  /** Device tag on the button cap, e.g. `S1`. */
  label: string;
  /** Text under the button, e.g. `啟動`. */
  caption: string;
  color?: 'green' | 'red' | 'blue' | 'amber';
  /** One click presses, the next releases — two buttons can then be held with one mouse. */
  latching?: boolean;
  onChange?(pressed: boolean): void;
}

/** A quick click still counts as a press of this many ms, so that it is visible on screen. */
const MIN_HOLD_MS = 180;

export function pushButton(parent: HTMLElement, o: PushButtonOpts): PushButton {
  const cap = el('button', {
    class: `l32-pb ${o.color ?? 'green'}`, type: 'button', 'aria-pressed': 'false',
    title: o.latching ? `${o.label}：點一下按住，再點一下放開` : `${o.label}：按住才算按下`,
  }, o.label);
  const state = el('span', { class: 'l32-pb-state' }, o.latching ? '放開' : '');
  const wrap = el('span', { class: 'l32-pbwrap' }, cap, el('span', { class: 'l32-pb-cap' }, o.caption), state);
  parent.appendChild(wrap);
  let pressed = false;
  let downAt = 0;
  let timer = 0;

  const apply = (p: boolean): void => {
    if (p === pressed) return;
    pressed = p;
    cap.classList.toggle('on', p);
    cap.setAttribute('aria-pressed', String(p));
    if (o.latching) state.textContent = p ? '按住中' : '放開';
    o.onChange?.(p);
  };
  const down = (): void => { window.clearTimeout(timer); downAt = performance.now(); apply(true); };
  const up = (): void => {
    const wait = MIN_HOLD_MS - (performance.now() - downAt);
    window.clearTimeout(timer);
    if (wait > 0) timer = window.setTimeout(() => apply(false), wait); else apply(false);
  };

  if (o.latching) {
    cap.addEventListener('click', () => apply(!pressed));
  } else {
    cap.addEventListener('pointerdown', (e) => { if (e.button === 0) { try { cap.setPointerCapture(e.pointerId); } catch { /* synthetic event */ } down(); } });
    cap.addEventListener('pointerup', up);
    cap.addEventListener('pointercancel', up);
    cap.addEventListener('keydown', (e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); down(); } });
    cap.addEventListener('keyup', (e) => { if (e.key === ' ' || e.key === 'Enter') up(); });
    cap.addEventListener('blur', () => { if (pressed) up(); });
    cap.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  return {
    el: wrap,
    get pressed() { return pressed; },
    set(p) { window.clearTimeout(timer); if (p) downAt = performance.now(); apply(p); },
    destroy() { window.clearTimeout(timer); },
  };
}

export interface Indicator { el: HTMLElement; set(on: boolean, text?: string): void }

/** An output of the PLC as a labelled lamp, e.g. `Q1 接觸器`. */
export function indicator(parent: HTMLElement, label: string, color: 'green' | 'red' | 'amber' | 'blue' = 'green'): Indicator {
  const dot = el('span', { class: `l32-dot ${color}` });
  const txt = el('span', {}, label);
  const box = el('span', { class: 'l32-ind' }, dot, txt);
  parent.appendChild(box);
  return {
    el: box,
    set(on, text) {
      dot.classList.toggle('on', on);
      box.classList.toggle('on', on);
      if (text !== undefined && txt.textContent !== text) txt.textContent = text;
    },
  };
}

export type Tone = '' | 'ok' | 'warn' | 'danger';
export interface Message { el: HTMLElement; say(md: string, tone?: Tone): void }

/** One line of running commentary under the picture (inline markdown). */
export function message(parent: HTMLElement): Message {
  const box = el('div', { class: 'l32-msg', role: 'status' });
  parent.appendChild(box);
  let last = '';
  return {
    el: box,
    say(md, tone = '') {
      const key = `${tone}|${md}`;
      if (key === last) return;
      last = key;
      box.className = `l32-msg ${tone}`.trim();
      box.innerHTML = renderInline(md);
    },
  };
}

/** Timers of a scripted demonstration (看解答) that can be cancelled together. */
export function demoTimers(): { later(ms: number, fn: () => void): void; cancel(): void } {
  const ids: number[] = [];
  return {
    later(ms, fn) { ids.push(window.setTimeout(fn, ms)); },
    cancel() { ids.forEach((t) => window.clearTimeout(t)); ids.length = 0; },
  };
}
