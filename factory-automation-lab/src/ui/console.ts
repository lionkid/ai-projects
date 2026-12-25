/** Scrolling event log: communication traces, diagnostics, ping output. */
import { el } from './dom';

export type LogLevel = 'info' | 'ok' | 'warn' | 'error' | 'tx' | 'rx' | 'muted';

export interface LogConsoleHandle {
  el: HTMLElement;
  /** Append a line. `t` is a preformatted time stamp such as `12.340 s` or `0042 ms`. */
  log(text: string, o?: { level?: LogLevel; t?: string }): void;
  clear(): void;
  /** Number of lines currently shown. */
  readonly length: number;
}

export function logConsole(parent: HTMLElement, o: { title?: string; height?: number; maxLines?: number; placeholder?: string } = {}): LogConsoleHandle {
  const max = o.maxLines ?? 200;
  const list = el('div', { class: 'fa-log-lines', style: { height: `${o.height ?? 150}px` } });
  const empty = el('div', { class: 'fa-log-empty' }, o.placeholder ?? '（尚無紀錄）');
  list.appendChild(empty);
  const clearBtn = el('button', { class: 'btn small ghost', type: 'button', title: '清除紀錄' }, '清除');
  const wrap = el('div', { class: 'fa-log' }, el('div', { class: 'fa-log-head' }, el('span', {}, o.title ?? '紀錄'), clearBtn), list);
  parent.appendChild(wrap);
  let count = 0;
  const clear = () => { list.replaceChildren(empty); count = 0; };
  clearBtn.addEventListener('click', clear);
  return {
    el: wrap,
    log(text, opts) {
      if (!count) list.replaceChildren();
      const stick = list.scrollTop + list.clientHeight >= list.scrollHeight - 4;
      list.appendChild(el('div', { class: `fa-log-line ${opts?.level ?? 'info'}` },
        opts?.t ? el('span', { class: 'fa-log-t' }, opts.t) : null, el('span', { class: 'fa-log-msg' }, text)));
      count++;
      while (count > max && list.firstChild) { list.removeChild(list.firstChild); count--; }
      if (stick) list.scrollTop = list.scrollHeight;
    },
    clear,
    get length() { return count; },
  };
}
