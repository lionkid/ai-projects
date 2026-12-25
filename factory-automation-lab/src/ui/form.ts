/** Device-configuration style form fields (text, number, IP address, select) with validation. */
import { el } from './dom';

export interface FieldHandle<T> {
  el: HTMLElement;
  input: HTMLInputElement | HTMLSelectElement;
  readonly value: T;
  /** Set the value; fires onChange unless `silent`. */
  set(v: T, o?: { silent?: boolean }): void;
  /** Show (or clear with null) an error message under the field. */
  setError(msg: string | null): void;
  /** True when the current text passes validation. */
  readonly valid: boolean;
  disabled: boolean;
}

interface BaseOpts {
  label: string;
  /** Small grey text under the field. */
  hint?: string;
  title?: string;
  /** CSS width of the input, e.g. '9ch'. */
  width?: string;
}

function shell(parent: HTMLElement, o: BaseOpts, input: HTMLElement): { wrap: HTMLElement; err: HTMLElement } {
  const err = el('span', { class: 'fa-field-error' });
  const wrap = el('label', { class: 'fa-field', title: o.title },
    el('span', { class: 'fa-field-label' }, o.label), input,
    o.hint ? el('span', { class: 'fa-field-hint' }, o.hint) : null, err);
  if (o.width) (input as HTMLElement).style.width = o.width;
  parent.appendChild(wrap);
  return { wrap, err };
}

export interface TextFieldOpts extends BaseOpts {
  value: string;
  placeholder?: string;
  /** Use the monospace font (addresses, hex, tag names). */
  mono?: boolean;
  /** Return an error message, or null when the text is acceptable. */
  validate?: (v: string) => string | null;
  /** Fired when the learner commits a valid value (blur or Enter). */
  onChange?: (v: string) => void;
  /** Fired on every keystroke, valid or not. */
  onInput?: (v: string) => void;
  maxLength?: number;
}

export function textField(parent: HTMLElement, o: TextFieldOpts): FieldHandle<string> {
  const input = el('input', { type: 'text', value: o.value, placeholder: o.placeholder, spellcheck: 'false', autocomplete: 'off', maxlength: o.maxLength, class: o.mono ? 'mono' : '' });
  const { wrap, err } = shell(parent, o, input);
  let committed = o.value;
  const check = (): string | null => (o.validate ? o.validate(input.value.trim()) : null);
  const paint = (msg: string | null) => { err.textContent = msg ?? ''; wrap.classList.toggle('invalid', !!msg); };
  const commit = () => {
    const msg = check(); paint(msg);
    const v = input.value.trim();
    if (!msg && v !== committed) { committed = v; o.onChange?.(v); }
  };
  input.addEventListener('input', () => { paint(check()); o.onInput?.(input.value); });
  input.addEventListener('change', commit);
  input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { commit(); input.blur(); } });
  return {
    el: wrap, input,
    get value() { return input.value.trim(); },
    set(v, opts) { input.value = v; committed = v; paint(check()); if (!opts?.silent) o.onChange?.(v); },
    setError: paint,
    get valid() { return check() === null; },
    get disabled() { return input.disabled; },
    set disabled(d: boolean) { input.disabled = d; },
  };
}

export interface NumberFieldOpts extends BaseOpts {
  value: number;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  /** Require an integer. */
  integer?: boolean;
  onChange?: (v: number) => void;
}

export function numberField(parent: HTMLElement, o: NumberFieldOpts): FieldHandle<number> {
  const input = el('input', { type: 'number', value: o.value, min: o.min, max: o.max, step: o.step ?? (o.integer ? 1 : 'any'), class: 'mono' });
  const box = o.unit ? el('span', { class: 'fa-field-unitbox' }, input, el('span', { class: 'fa-field-unit' }, o.unit)) : input;
  const { wrap, err } = shell(parent, o, box);
  if (o.width) input.style.width = o.width;
  let committed = o.value;
  const check = (): string | null => {
    if (input.value.trim() === '') return '請輸入數值';
    const v = Number(input.value);
    if (!Number.isFinite(v)) return '不是有效的數值';
    if (o.integer && !Number.isInteger(v)) return '必須是整數';
    if (o.min != null && v < o.min) return `不可小於 ${o.min}`;
    if (o.max != null && v > o.max) return `不可大於 ${o.max}`;
    return null;
  };
  const paint = (msg: string | null) => { err.textContent = msg ?? ''; wrap.classList.toggle('invalid', !!msg); };
  const commit = () => {
    const msg = check(); paint(msg);
    const v = Number(input.value);
    if (!msg && v !== committed) { committed = v; o.onChange?.(v); }
  };
  input.addEventListener('input', () => paint(check()));
  input.addEventListener('change', commit);
  input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { commit(); input.blur(); } });
  return {
    el: wrap, input,
    get value() { return Number(input.value); },
    set(v, opts) { input.value = String(v); committed = v; paint(check()); if (!opts?.silent) o.onChange?.(v); },
    setError: paint,
    get valid() { return check() === null; },
    get disabled() { return input.disabled; },
    set disabled(d: boolean) { input.disabled = d; },
  };
}

/** Dotted-quad check used by `ipField`; exported for lessons that validate other text boxes. */
export function isDottedQuad(v: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(v.trim());
  return !!m && m.slice(1).every((p) => Number(p) <= 255 && (p === '0' || !p.startsWith('0')));
}

/** Text field that only accepts an IPv4 dotted quad such as `192.168.1.10`. */
export function ipField(parent: HTMLElement, o: Omit<TextFieldOpts, 'validate' | 'mono'> & { allowEmpty?: boolean }): FieldHandle<string> {
  return textField(parent, {
    width: '15ch', placeholder: '0.0.0.0', maxLength: 15, ...o, mono: true,
    validate: (v) => (v === '' && o.allowEmpty ? null : isDottedQuad(v) ? null : '格式應為 a.b.c.d，每段 0–255'),
  });
}

export interface SelectFieldOpts<T extends string> extends BaseOpts {
  options: { value: T; label: string }[];
  value: T;
  onChange?: (v: T) => void;
}

export function selectField<T extends string>(parent: HTMLElement, o: SelectFieldOpts<T>): FieldHandle<T> {
  const sel = el('select');
  for (const op of o.options) sel.appendChild(el('option', { value: op.value }, op.label));
  sel.value = o.value;
  const { wrap, err } = shell(parent, o, sel);
  sel.addEventListener('change', () => o.onChange?.(sel.value as T));
  return {
    el: wrap, input: sel,
    get value() { return sel.value as T; },
    set(v, opts) { sel.value = v; if (!opts?.silent) o.onChange?.(v); },
    setError(msg) { err.textContent = msg ?? ''; wrap.classList.toggle('invalid', !!msg); },
    get valid() { return true; },
    get disabled() { return sel.disabled; },
    set disabled(d: boolean) { sel.disabled = d; },
  };
}

export interface ConfigPanelHandle {
  el: HTMLElement;
  /** Grid that holds the fields. */
  body: HTMLDivElement;
  /** Row under the fields for buttons and status text. */
  footer: HTMLDivElement;
  setTitle(title: string, subtitle?: string): void;
  /** Coloured status line in the header, e.g. `已連線` / `設定未套用`. */
  setStatus(text: string, tone?: 'ok' | 'warn' | 'danger' | 'muted' | 'accent'): void;
}

/** A framed "device settings" card, like the web page or front panel of a device. */
export function configPanel(parent: HTMLElement, o: { title: string; subtitle?: string; compact?: boolean }): ConfigPanelHandle {
  const titleEl = el('span', { class: 'fa-config-title' }, o.title);
  const subEl = el('span', { class: 'fa-config-sub' }, o.subtitle ?? '');
  const status = el('span', { class: 'fa-pill muted', style: { display: 'none' } });
  const body = el('div', { class: `fa-config-body${o.compact ? ' compact' : ''}` });
  const footer = el('div', { class: 'fa-config-footer' });
  const wrap = el('section', { class: 'fa-config' }, el('header', {}, titleEl, subEl, el('span', { class: 'spacer' }), status), body, footer);
  parent.appendChild(wrap);
  return {
    el: wrap, body, footer,
    setTitle(t, s) { titleEl.textContent = t; subEl.textContent = s ?? ''; },
    setStatus(text, tone = 'muted') { status.style.display = text ? '' : 'none'; status.textContent = text; status.className = `fa-pill ${tone}`; },
  };
}
