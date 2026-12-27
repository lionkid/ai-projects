/**
 * Option cards: a small set of selectable cards ("which device fits here?", "which power supply
 * do you order?"). The lesson decides what a choice means and marks cards right or wrong.
 */
import './choices.css';
import { el } from './dom';
import { deviceIcon, type DeviceKind } from './icons';

export interface OptionCard {
  id: string;
  title: string;
  /** One or two short lines (plain text). */
  desc?: string;
  kind?: DeviceKind;
  /** Small label in the corner, e.g. a price or a rating. */
  badge?: string;
}

export interface OptionCardsOpts {
  options: OptionCard[];
  value?: string | null;
  /** Prompt shown above the cards. */
  prompt?: string;
  /** Minimum card width in px (cards wrap). Default 150. */
  minWidth?: number;
  onChange?: (id: string) => void;
}

export interface OptionCardsHandle {
  el: HTMLElement;
  readonly value: string | null;
  set(id: string | null, o?: { silent?: boolean }): void;
  /** Mark a card as right / wrong (or clear the mark) and optionally show a note under the cards. */
  mark(id: string, state: 'ok' | 'bad' | null, note?: string): void;
  clearMarks(): void;
  setNote(text: string, tone?: 'ok' | 'bad' | 'info'): void;
  disabled: boolean;
}

export function optionCards(parent: HTMLElement, o: OptionCardsOpts): OptionCardsHandle {
  let value: string | null = o.value ?? null;
  let disabled = false;
  const marks = new Map<string, 'ok' | 'bad'>();
  const root = el('div', { class: 'fa-choices' });
  if (o.prompt) root.appendChild(el('div', { class: 'fa-choices-prompt' }, o.prompt));
  const grid = el('div', { class: 'fa-choices-grid', role: 'radiogroup', style: { gridTemplateColumns: `repeat(auto-fit, minmax(min(100%, ${o.minWidth ?? 150}px), 1fr))` } });
  const note = el('div', { class: 'fa-choices-note', role: 'status' });
  root.append(grid, note);
  parent.appendChild(root);

  const buttons = new Map<string, HTMLButtonElement>();
  for (const opt of o.options) {
    const b = el('button', {
      class: 'fa-choice', type: 'button', role: 'radio', dataset: { option: opt.id },
      onClick: () => { if (!disabled) set(opt.id); },
    },
      opt.kind ? deviceIcon(opt.kind, 34) : null,
      el('span', { class: 'fa-choice-text' }, el('span', { class: 'fa-choice-title' }, opt.title), opt.desc ? el('span', { class: 'fa-choice-desc' }, opt.desc) : null),
      opt.badge ? el('span', { class: 'fa-choice-badge' }, opt.badge) : null);
    buttons.set(opt.id, b);
    grid.appendChild(b);
  }

  function paint(): void {
    for (const [id, b] of buttons) {
      const m = marks.get(id);
      b.className = `fa-choice ${id === value ? 'selected' : ''} ${m ?? ''}`;
      b.setAttribute('aria-checked', id === value ? 'true' : 'false');
      b.disabled = disabled;
    }
  }

  function set(id: string | null, opts: { silent?: boolean } = {}): void {
    if (id !== null && !buttons.has(id)) return;
    value = id;
    paint();
    if (id !== null && !opts.silent) o.onChange?.(id);
  }

  paint();
  return {
    el: root,
    get value() { return value; },
    set,
    mark(id, state, text) {
      if (state) marks.set(id, state); else marks.delete(id);
      paint();
      if (text !== undefined) { note.textContent = text; note.className = `fa-choices-note ${state ?? 'info'}`; }
    },
    clearMarks() { marks.clear(); note.textContent = ''; paint(); },
    setNote(text, tone = 'info') { note.textContent = text; note.className = `fa-choices-note ${tone}`; },
    get disabled() { return disabled; },
    set disabled(v: boolean) { disabled = v; paint(); },
  };
}
