/** Small data tables: register maps, tag lists, MAC/ARP tables, poll lists. */
import { el } from './dom';

export interface Column<T> {
  key: string;
  label: string;
  align?: 'left' | 'right' | 'center';
  /** Monospace cell (addresses, hex, numbers). */
  mono?: boolean;
  width?: string;
  /** Cell content; defaults to `String(row[key])`. */
  render?: (row: T, index: number) => string | number | Node | null;
  title?: string;
}

export interface DataTableHandle<T> {
  el: HTMLElement;
  setRows(rows: T[]): void;
  /** Highlight the rows whose key is listed (pass [] to clear). */
  highlight(keys: string[], cls?: string): void;
  readonly rows: T[];
}

export function dataTable<T>(parent: HTMLElement, o: {
  columns: Column<T>[];
  rows?: T[];
  /** Stable identity used by `highlight` and `onRowClick`. Defaults to the row index. */
  rowKey?: (row: T, index: number) => string;
  onRowClick?: (row: T, index: number) => void;
  /** Max body height in px; the table scrolls inside. */
  maxHeight?: number;
  compact?: boolean;
  caption?: string;
  empty?: string;
}): DataTableHandle<T> {
  let rows: T[] = o.rows ?? [];
  let marks = new Map<string, string>();
  const tbody = el('tbody');
  const table = el('table', { class: `fa-table${o.compact ? ' compact' : ''}${o.onRowClick ? ' clickable' : ''}` },
    o.caption ? el('caption', {}, o.caption) : null,
    el('thead', {}, el('tr', {}, o.columns.map((c) => el('th', { style: { textAlign: c.align ?? 'left', width: c.width ?? '' }, title: c.title }, c.label)))),
    tbody);
  const wrap = el('div', { class: 'fa-table-wrap', style: o.maxHeight ? { maxHeight: `${o.maxHeight}px` } : {} }, table);
  parent.appendChild(wrap);
  const keyOf = (r: T, i: number) => (o.rowKey ? o.rowKey(r, i) : String(i));
  const paint = () => {
    if (!rows.length) { tbody.replaceChildren(el('tr', {}, el('td', { class: 'fa-table-empty', colspan: o.columns.length }, o.empty ?? '（沒有資料）'))); return; }
    tbody.replaceChildren(...rows.map((r, i) => {
      const k = keyOf(r, i);
      const tr = el('tr', { class: marks.get(k) ?? '', dataset: { key: k } }, o.columns.map((c) => {
        const v = c.render ? c.render(r, i) : (r as Record<string, unknown>)[c.key];
        return el('td', { class: c.mono ? 'mono' : '', style: { textAlign: c.align ?? 'left' } }, v instanceof Node ? v : v == null ? '' : String(v));
      }));
      if (o.onRowClick) tr.addEventListener('click', () => o.onRowClick!(r, i));
      return tr;
    }));
  };
  paint();
  return {
    el: wrap,
    setRows(r) { rows = r; paint(); },
    highlight(keys, cls = 'hl') {
      marks = new Map(keys.map((k) => [k, cls]));
      for (const tr of Array.from(tbody.children) as HTMLElement[]) tr.className = marks.get(tr.dataset.key ?? '') ?? '';
    },
    get rows() { return rows; },
  };
}
