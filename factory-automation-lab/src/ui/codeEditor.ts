/** Plain-text code editor with a line-number gutter and error markers (used for Structured Text). */
import { el } from './dom';

export interface CodeEditorHandle {
  el: HTMLElement;
  textarea: HTMLTextAreaElement;
  readonly value: string;
  set(v: string, o?: { silent?: boolean }): void;
  /** Mark lines (1-based) as erroneous and list the messages under the editor. */
  setErrors(errors: { line: number; message: string }[]): void;
  /** Highlight one line (1-based), e.g. the statement being executed; null clears it. */
  highlightLine(line: number | null): void;
  /** Highlight several lines (1-based), e.g. every line an ST program executed in the last scan; null clears. */
  highlightLines(lines: Iterable<number> | null): void;
  readOnly: boolean;
}

export function codeEditor(parent: HTMLElement, o: { value: string; rows?: number; onChange?: (v: string) => void; label?: string }): CodeEditorHandle {
  const gutter = el('div', { class: 'fa-code-gutter', 'aria-hidden': 'true' });
  const textarea = el('textarea', { class: 'fa-code-text', spellcheck: 'false', autocomplete: 'off', autocapitalize: 'off', rows: o.rows ?? 12, wrap: 'off', 'aria-label': o.label ?? '程式碼' });
  textarea.value = o.value;
  const errList = el('ul', { class: 'fa-code-errors' });
  const wrap = el('div', { class: 'fa-code' }, el('div', { class: 'fa-code-box' }, gutter, textarea), errList);
  parent.appendChild(wrap);
  let errorLines = new Set<number>();
  let hl = new Set<number>();
  let hlKey = '';
  const paintGutter = () => {
    const n = textarea.value.split('\n').length;
    gutter.replaceChildren(...Array.from({ length: n }, (_, i) => el('div', { class: `${errorLines.has(i + 1) ? 'err' : ''} ${hl.has(i + 1) ? 'hl' : ''}`.trim() }, String(i + 1))));
    gutter.scrollTop = textarea.scrollTop;
  };
  const setHighlight = (lines: Iterable<number> | null): void => {
    const next = new Set(lines ?? []);
    const key = [...next].sort((x, y) => x - y).join(',');
    if (key === hlKey) return;           // called every frame by running programs: repaint only on change
    hl = next; hlKey = key;
    paintGutter();
  };
  paintGutter();
  let timer = 0;
  textarea.addEventListener('input', () => {
    paintGutter();
    clearTimeout(timer);
    timer = window.setTimeout(() => o.onChange?.(textarea.value), 250);
  });
  textarea.addEventListener('scroll', () => { gutter.scrollTop = textarea.scrollTop; });
  textarea.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Tab') return;
    ev.preventDefault();
    const s = textarea.selectionStart, e = textarea.selectionEnd;
    textarea.setRangeText('  ', s, e, 'end');
    textarea.dispatchEvent(new Event('input'));
  });
  return {
    el: wrap, textarea,
    get value() { return textarea.value; },
    set(v, opts) { textarea.value = v; paintGutter(); if (!opts?.silent) o.onChange?.(v); },
    setErrors(errors) {
      errorLines = new Set(errors.map((e) => e.line));
      errList.replaceChildren(...errors.map((e) => el('li', {}, el('b', {}, `第 ${e.line} 行`), ` ${e.message}`)));
      wrap.classList.toggle('has-errors', errors.length > 0);
      paintGutter();
    },
    highlightLine(line) { setHighlight(line === null ? null : [line]); },
    highlightLines(lines) { setHighlight(lines); },
    get readOnly() { return textarea.readOnly; },
    set readOnly(r: boolean) { textarea.readOnly = r; wrap.classList.toggle('readonly', r); },
  };
}
