/**
 * Frame view: the bytes of a protocol frame as hex cells, grouped and coloured by field, with a
 * label and the decoded value under each group and an explanation line for the field under the
 * pointer / keyboard focus / finger.
 *
 *   import { frameView } from '@/ui/frameView';
 *   import { describeRtuFrame } from '@/sim/modbus';
 *
 *   const bytes = [0x11, 0x03, 0x00, 0x6b, 0x00, 0x03, 0x76, 0x87];
 *   const view = frameView(host, { title: '請求', bytes, fields: describeRtuFrame(bytes, 'request') });
 *   view.set(newBytes, describeRtuFrame(newBytes, 'response', { requestPdu }));   // show another frame
 *   view.highlight('crc');                                                        // point at a field from outside
 *
 * The widget knows nothing about Modbus: any protocol can supply `fields` (key, label, start,
 * length, valueText, note, tone). Tones map to fixed colours — address blue, function code
 * purple, data green, CRC amber, header cyan, error red — so every lesson reads the same way.
 * Bytes not covered by a field are shown in grey. The detail line adds the raw view of the field:
 * its byte offsets, and for fields of one or two bytes the decimal value (high byte first; not for
 * checksums or fields marked `numeric: false`) and the bits.
 *
 * Keyboard: Tab enters the frame, ← → (Home / End) move between fields, Enter or Space selects.
 */
import './frameView.css';
import { el } from './dom';

/** Colour group of a field. `plain` is used for bytes nobody described. */
export type FrameViewTone = 'addr' | 'fc' | 'data' | 'crc' | 'mbap' | 'error' | 'plain';

/** One described field of a frame. `FrameField` of `@/sim/modbus` has exactly this shape. */
export interface FrameViewField {
  /** Stable id within the frame. */
  key: string;
  /** Short label shown under the bytes (zh-TW). */
  label: string;
  /** Index of the first byte. */
  start: number;
  /** Number of bytes. */
  length: number;
  /** Decoded value as text, shown under the label. */
  valueText: string;
  /** Explanation shown in the detail line (zh-TW). */
  note: string;
  tone: FrameViewTone;
  /** Set false for bytes that are not a quantity (checksum, padding): the detail line then omits the decimal value. */
  numeric?: boolean;
}

export interface FrameViewOptions {
  /** Heading above the bytes, e.g. `請求（主站 → 從站）`. */
  title?: string;
  bytes: ArrayLike<number>;
  fields: FrameViewField[];
  /** Show the byte offset (0, 1, 2 …) above every cell. Default false. */
  showIndex?: boolean;
  /** Smaller cells and no value line under the labels: for side-by-side comparisons. Default false. */
  compact?: boolean;
  /** Called when the learner selects a field (click, tap, Enter, Space); `null` when the selection is cleared. */
  onSelect?(field: FrameViewField | null): void;
  /** Shown instead of the cells while there are no bytes. Default `（沒有資料）`. */
  emptyText?: string;
  /** Text of the detail line while no field is active. Default: how to explore the frame. Pass `''` to leave it blank. */
  hint?: string;
}

export interface FrameViewHandle {
  el: HTMLElement;
  /** Show another frame. The selection is kept when a field with the same key exists. */
  set(bytes: ArrayLike<number>, fields: FrameViewField[], title?: string): void;
  /** Select a field from outside (no `onSelect` call); `null` clears the selection. */
  highlight(key: string | null): void;
  /** Remove all bytes and show the empty text; pass a text to replace it (e.g. `（逾時：沒有收到任何位元組）`). */
  clear(emptyText?: string): void;
}

/** CSS colour of each tone, for legends and for drawings that should match the frame view. */
export const FRAME_TONE_COLORS: Record<FrameViewTone, string> = {
  addr: 'var(--series-1)',
  fc: 'var(--series-5)',
  data: 'var(--series-3)',
  crc: 'var(--series-4)',
  mbap: 'var(--series-6)',
  error: 'var(--danger)',
  plain: 'var(--series-8)',
};

const hex2 = (b: number): string => (b & 0xff).toString(16).toUpperCase().padStart(2, '0');
const TONES = new Set<string>(Object.keys(FRAME_TONE_COLORS));

/** A small colour legend that matches the frame view: `frameLegend(host, [{ tone: 'addr', label: '位址' }, …])`. */
export function frameLegend(parent: HTMLElement, items: { tone: FrameViewTone; label: string }[]): HTMLElement {
  const root = el('div', { class: 'fa-frame-legend' });
  for (const it of items) {
    root.append(el('span', { class: `fa-frame-legend-item tone-${it.tone}` }, el('i', {}), it.label));
  }
  parent.append(root);
  return root;
}

export function frameView(parent: HTMLElement, opts: FrameViewOptions): FrameViewHandle {
  const root = el('div', { class: `fa-frame${opts.compact ? ' compact' : ''}` });
  const titleEl = el('div', { class: 'fa-frame-title' });
  const row = el('div', { class: 'fa-frame-row', role: 'group' });
  const detail = el('div', { class: 'fa-frame-detail', 'aria-live': 'polite' });
  root.append(titleEl, row, detail);
  parent.append(root);

  let bytes: number[] = [];
  let groups: { field: FrameViewField; node: HTMLElement }[] = [];
  let selectedKey: string | null = null;
  let previewKey: string | null = null;
  let tabKey: string | null = null; // the one group that is in the Tab order (roving tabindex)
  let emptyText = opts.emptyText ?? '（沒有資料）';
  const hint = opts.hint ?? '把游標移到欄位上，或點選、用 Tab 與 ← → 鍵移動，查看每個欄位的說明。';

  /** Fields in byte order, clipped to the frame, with grey filler groups for undescribed bytes. */
  const layout = (fields: FrameViewField[]): FrameViewField[] => {
    const sorted = fields
      .filter((f) => f.length > 0 && f.start >= 0 && f.start < bytes.length)
      .map((f) => ({ ...f, length: Math.min(f.length, bytes.length - f.start), tone: (TONES.has(f.tone) ? f.tone : 'plain') as FrameViewTone }))
      .sort((a, b) => a.start - b.start);
    const out: FrameViewField[] = [];
    let at = 0;
    const filler = (from: number, to: number) => {
      out.push({ key: `_bytes${from}`, label: '', start: from, length: to - from, valueText: '', note: '這些位元組沒有對應的欄位說明。', tone: 'plain' });
    };
    for (const f of sorted) {
      if (f.start < at) continue; // overlapping description: keep the first
      if (f.start > at) filler(at, f.start);
      out.push(f);
      at = f.start + f.length;
    }
    if (at < bytes.length) filler(at, bytes.length);
    return out;
  };

  const fieldBytes = (f: FrameViewField): number[] => bytes.slice(f.start, f.start + f.length);

  let detailMinHeight = 0;
  // Keep the tallest explanation's height: a box that grows and shrinks under the pointer makes the
  // fields below it jump away (very noticeable on narrow screens).
  const holdDetailHeight = (): void => {
    const h = detail.offsetHeight;
    if (h > detailMinHeight) { detailMinHeight = h; detail.style.minHeight = `${h}px`; }
  };
  const showDetail = (): void => { paintDetail(); holdDetailHeight(); };
  const paintDetail = (): void => {
    const g = groups.find((x) => x.field.key === (previewKey ?? selectedKey));
    detail.replaceChildren();
    if (!g) {
      detail.classList.add('hint');
      detail.textContent = groups.length ? hint : '';
      return;
    }
    detail.classList.remove('hint');
    const f = g.field;
    const b = fieldBytes(f);
    const head = el('div', { class: `fa-frame-detail-head tone-${f.tone}` });
    head.append(el('span', { class: 'fa-frame-detail-label' }, f.label || '未說明的位元組'));
    head.append(el('code', {}, b.map(hex2).join(' ')));
    const facts: string[] = [`位元組 ${f.start}${f.length > 1 ? `–${f.start + f.length - 1}` : ''}`];
    // One or two bytes are shown as a number (high byte first) and bit by bit. A checksum is not a quantity
    // (`numeric: false`), and for longer fields the byte / word order is the protocol's business.
    if (b.length <= 2 && f.numeric !== false && f.tone !== 'crc') facts.push(`十進位 ${b.reduce((acc, x) => acc * 256 + x, 0)}`);
    if (b.length <= 2) facts.push(`二進位 ${b.map((x) => x.toString(2).padStart(8, '0').replace(/(\d{4})(\d{4})/, '$1 $2')).join(' ')}`);
    head.append(el('span', { class: 'fa-frame-detail-facts' }, facts.join(' · ')));
    detail.append(head);
    if (f.valueText) detail.append(el('div', { class: 'fa-frame-detail-value' }, `→ ${f.valueText}`));
    if (f.note) detail.append(el('div', { class: 'fa-frame-detail-note' }, f.note));
  };

  const refreshState = (): void => {
    if (!groups.some((g) => g.field.key === tabKey)) tabKey = groups[0]?.field.key ?? null;
    for (const g of groups) {
      const selected = g.field.key === selectedKey;
      g.node.classList.toggle('selected', selected);
      g.node.classList.toggle('active', g.field.key === (previewKey ?? selectedKey));
      g.node.setAttribute('aria-pressed', selected ? 'true' : 'false');
      g.node.tabIndex = g.field.key === tabKey ? 0 : -1;
    }
    showDetail();
  };

  const select = (key: string | null, notify: boolean): void => {
    selectedKey = key !== null && groups.some((g) => g.field.key === key) ? key : null;
    if (selectedKey) tabKey = selectedKey;
    refreshState();
    if (notify) opts.onSelect?.(groups.find((g) => g.field.key === selectedKey)?.field ?? null);
  };

  const focusGroup = (index: number): void => {
    const g = groups[Math.max(0, Math.min(groups.length - 1, index))];
    if (!g) return;
    tabKey = g.field.key;
    refreshState();
    g.node.focus();
  };

  const render = (fields: FrameViewField[], title?: string): void => {
    if (title !== undefined) opts = { ...opts, title };
    titleEl.textContent = opts.title ?? '';
    titleEl.hidden = !opts.title;
    row.setAttribute('aria-label', opts.title ?? '訊框');
    row.replaceChildren();
    groups = [];
    previewKey = null;
    if (!bytes.length) {
      row.append(el('div', { class: 'fa-frame-empty' }, emptyText));
      selectedKey = null;
      refreshState();
      return;
    }
    layout(fields).forEach((f, index) => {
      const cells = el('div', { class: 'fa-frame-cells' });
      fieldBytes(f).forEach((b, i) => {
        const cell = el('span', { class: 'fa-frame-cell' });
        if (opts.showIndex) cell.append(el('small', { class: 'fa-frame-idx' }, String(f.start + i)));
        cell.append(hex2(b));
        cells.append(cell);
      });
      const node = el('div', {
        class: `fa-frame-group tone-${f.tone}`, role: 'button', 'data-key': f.key,
        'aria-label': `${f.label || '位元組'}：${fieldBytes(f).map(hex2).join(' ')}${f.valueText ? `，${f.valueText}` : ''}`,
      }, cells);
      node.append(el('div', { class: 'fa-frame-label' }, f.label || '\u00a0'));
      if (!opts.compact) node.append(el('div', { class: 'fa-frame-value', title: f.valueText }, f.valueText || '\u00a0'));
      node.addEventListener('pointerenter', (ev) => { if (ev.pointerType !== 'touch') { previewKey = f.key; refreshState(); } });
      node.addEventListener('pointerleave', () => { if (previewKey === f.key) { previewKey = null; refreshState(); } });
      node.addEventListener('focus', () => { previewKey = f.key; tabKey = f.key; refreshState(); });
      node.addEventListener('blur', () => { if (previewKey === f.key) { previewKey = null; refreshState(); } });
      node.addEventListener('click', () => select(selectedKey === f.key ? null : f.key, true));
      node.addEventListener('keydown', (ev) => {
        switch (ev.key) {
          case 'Enter': case ' ': ev.preventDefault(); select(selectedKey === f.key ? null : f.key, true); break;
          case 'ArrowRight': case 'ArrowDown': ev.preventDefault(); focusGroup(index + 1); break;
          case 'ArrowLeft': case 'ArrowUp': ev.preventDefault(); focusGroup(index - 1); break;
          case 'Home': ev.preventDefault(); focusGroup(0); break;
          case 'End': ev.preventDefault(); focusGroup(groups.length - 1); break;
          case 'Escape': if (selectedKey) { ev.preventDefault(); select(null, true); } break;
        }
      });
      groups.push({ field: f, node });
      row.append(node);
    });
    if (selectedKey && !groups.some((g) => g.field.key === selectedKey)) selectedKey = null;
    refreshState();
  };

  const set = (newBytes: ArrayLike<number>, fields: FrameViewField[], title?: string): void => {
    bytes = Array.from(newBytes, (b) => b & 0xff);
    render(fields, title);
  };
  set(opts.bytes, opts.fields);

  return {
    el: root,
    set,
    highlight: (key) => select(key, false),
    clear: (text) => { if (text !== undefined) emptyText = text; set([], []); },
  };
}
