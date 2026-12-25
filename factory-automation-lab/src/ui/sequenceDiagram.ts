/**
 * Sequence diagram: lifelines with message arrows appended downwards, for any request/response
 * exchange (MQTT packets, OPC UA service calls, Modbus polls, ARP/ping, PROFINET start-up…).
 *
 *   const seq = new SequenceDiagram(host, {
 *     actors: [{ id: 'plc', label: 'PLC', kind: 'plc' }, { id: 'broker', label: 'Broker', kind: 'broker' }],
 *     onSelect: (m) => showDetails(m.data),
 *   });
 *   seq.add({ from: 'plc', to: 'broker', label: 'PUBLISH q1 #1', tone: 'request', time: '0.120 s', data: packet });
 *   seq.add({ from: 'broker', to: 'plc', label: 'PUBACK #1', tone: 'response', dashed: true });
 *   seq.note('Broker 把訊息存成 retained', { over: 'broker' });
 *
 * Built from HTML/CSS (no canvas), so labels wrap on a phone and follow the theme.
 */
import './sequenceDiagram.css';
import { el } from './dom';
import { deviceIcon, type DeviceKind } from './icons';
import type { Tone } from './indicators';

export interface SeqActor {
  id: string;
  /** Text under the icon (zh-TW or a device name). */
  label: string;
  /** Icon from `icons.ts`. */
  kind?: DeviceKind;
}

/**
 * Colour of a message: `request` blue, `response` green, `error` red, `note` grey (internal or
 * informative), `lost` red and ending in ✕ halfway (it never arrived).
 */
export type SeqTone = 'request' | 'response' | 'error' | 'note' | 'lost';

export interface SeqMessage {
  /** Actor id of the sender. */
  from: string;
  /** Actor id of the receiver; the same as `from` draws a self-loop (local processing). */
  to: string;
  /** Main text above the arrow, e.g. `PUBLISH q1 #7` or `Read Holding Registers`. At most two lines are shown. */
  label: string;
  /** Second, smaller line (one line, truncated), e.g. the frame bytes or a status code. */
  detail?: string;
  tone?: SeqTone;
  /** Dashed line, conventionally used for responses. */
  dashed?: boolean;
  /** Preformatted time stamp shown in the left margin, e.g. `1.250 s`. */
  time?: string;
  /** Anything the caller wants back in `onSelect` (the frame, the packet object…). */
  data?: unknown;
}

export interface SequenceDiagramOptions {
  actors: SeqActor[];
  /** Height in px after which the rows scroll (the actor header stays visible). Default 340. */
  maxHeight?: number;
  /** Makes message rows clickable / keyboard-selectable. Called with the message and its row id. */
  onSelect?: (message: SeqMessage, id: number) => void;
  /** Oldest rows are removed beyond this number. Default 400. */
  maxRows?: number;
  /** Placeholder while there are no rows. */
  emptyText?: string;
  /** Accessible name of the diagram. Default `訊息時序圖`. */
  ariaLabel?: string;
}

interface Row {
  id: number;
  kind: 'msg' | 'note' | 'divider';
  el: HTMLDivElement;
  msg?: SeqMessage;
  text?: string;
  over?: string[];
  tone?: Tone;
}

const pct = (x: number): string => `${Math.round(x * 100000) / 1000}%`;

export class SequenceDiagram {
  readonly el: HTMLDivElement;
  private readonly scroller: HTMLDivElement;
  private readonly inner: HTMLDivElement;
  private readonly actorsEl: HTMLDivElement;
  private readonly rowsEl: HTMLDivElement;
  private readonly emptyEl: HTMLDivElement;
  private readonly opts: SequenceDiagramOptions;
  private actors: SeqActor[];
  private rows: Row[] = [];
  private nextId = 1;
  private selectedId: number | null = null;
  private tabRow: Row | null = null;
  private atBottom = true;
  private raf = 0;
  private destroyed = false;

  constructor(parent: HTMLElement, opts: SequenceDiagramOptions) {
    this.opts = opts;
    this.actors = opts.actors.map((a) => ({ ...a }));
    this.actorsEl = el('div', { class: 'fa-seq-actors' });
    this.emptyEl = el('div', { class: 'fa-seq-empty' }, opts.emptyText ?? '（尚無訊息）');
    this.rowsEl = el('div', { class: 'fa-seq-rows' }, this.emptyEl);
    this.inner = el('div', { class: 'fa-seq-inner' }, el('div', { class: 'fa-seq-head' }, el('span', { class: 'fa-seq-corner' }), this.actorsEl), this.rowsEl);
    this.scroller = el('div', { class: 'fa-seq-scroll', style: { maxHeight: `${opts.maxHeight ?? 340}px` } }, this.inner);
    this.el = el('div', { class: `fa-seq${opts.onSelect ? ' selectable' : ''}`, role: 'group', 'aria-label': opts.ariaLabel ?? '訊息時序圖' }, this.scroller);
    parent.appendChild(this.el);
    this.renderActors();
    // Track "is the view at the bottom" from scroll events so that add() never has to read layout.
    this.scroller.addEventListener('scroll', () => {
      this.atBottom = this.scroller.scrollTop + this.scroller.clientHeight >= this.scroller.scrollHeight - 12;
    }, { passive: true });
    if (opts.onSelect) {
      this.rowsEl.addEventListener('click', (ev) => {
        const row = this.rowOf(ev.target);
        if (row) this.pick(row);
      });
      this.rowsEl.addEventListener('keydown', (ev) => this.onKey(ev));
    }
  }

  /** Number of rows (messages, notes and dividers) currently shown. */
  get length(): number { return this.rows.length; }
  /** Row id of the selected message, or null. */
  get selected(): number | null { return this.selectedId; }

  /** Append a message arrow. Returns the row id (for `update`, `select`). */
  add(msg: SeqMessage): number {
    if (this.destroyed) return -1;
    this.ensureActor(msg.from);
    this.ensureActor(msg.to);
    const row: Row = { id: this.nextId++, kind: 'msg', el: el('div', { class: 'fa-seq-row fa-seq-msg' }), msg: { ...msg } };
    row.el.dataset.row = String(row.id);
    this.renderMessage(row);
    if (msg.time != null) this.el.classList.add('has-time');
    this.append(row);
    if (this.opts.onSelect && this.selectedId === null) this.setTabRow(row);
    return row.id;
  }

  /**
   * Append a note box. `over` names the actor (or the two actors) it belongs to; without it the
   * note spans the whole width.
   */
  note(text: string, o: { over?: string | string[]; tone?: Tone } = {}): number {
    if (this.destroyed) return -1;
    const over = o.over == null ? undefined : Array.isArray(o.over) ? o.over.slice() : [o.over];
    for (const id of over ?? []) this.ensureActor(id);
    const row: Row = { id: this.nextId++, kind: 'note', el: el('div', { class: 'fa-seq-row fa-seq-note' }), text, over, tone: o.tone };
    this.renderNote(row);
    this.append(row);
    return row.id;
  }

  /** Append a horizontal separator with a caption, e.g. `重新連線` or `第 2 次輪詢`. */
  divider(text: string): number {
    if (this.destroyed) return -1;
    const row: Row = { id: this.nextId++, kind: 'divider', el: el('div', { class: 'fa-seq-row fa-seq-divider' }, el('span', {}, text)), text };
    this.append(row);
    return row.id;
  }

  /** Change a message after it was added (e.g. mark it `lost` when a time-out expires). */
  update(id: number, patch: Partial<SeqMessage>): void {
    const row = this.rows.find((r) => r.id === id);
    if (!row || row.kind !== 'msg' || !row.msg) return;
    Object.assign(row.msg, patch);
    if (patch.from != null) this.ensureActor(patch.from);
    if (patch.to != null) this.ensureActor(patch.to);
    if (patch.time != null) this.el.classList.add('has-time');
    this.renderMessage(row);
  }

  /** Highlight a message row (null clears). Does not call `onSelect`. */
  select(id: number | null): void {
    if (id === this.selectedId) return;
    const prev = this.rows.find((r) => r.id === this.selectedId);
    if (prev) { prev.el.classList.remove('selected'); prev.el.removeAttribute('aria-pressed'); }
    const row = id == null ? undefined : this.rows.find((r) => r.id === id && r.kind === 'msg');
    this.selectedId = row ? row.id : null;
    if (row) {
      row.el.classList.add('selected');
      if (this.opts.onSelect) { row.el.setAttribute('aria-pressed', 'true'); this.setTabRow(row); }
    }
  }

  /** Replace the actors. Existing rows are re-laid out; rows that refer to a removed actor are dropped. */
  setActors(actors: SeqActor[]): void {
    this.actors = actors.map((a) => ({ ...a }));
    const known = new Set(this.actors.map((a) => a.id));
    for (const row of this.rows.slice()) {
      const refs = row.kind === 'msg' ? [row.msg!.from, row.msg!.to] : row.over ?? [];
      if (refs.some((id) => !known.has(id))) this.removeRow(row);
    }
    this.renderActors();
    this.relayout();
  }

  /** Remove every row. */
  clear(): void {
    this.rows = [];
    this.selectedId = null;
    this.tabRow = null;
    this.rowsEl.replaceChildren(this.emptyEl);
    this.el.classList.remove('has-time');
    this.atBottom = true;
  }

  /** Scroll to the newest row (also happens automatically while the view is at the bottom). */
  scrollToEnd(): void {
    this.atBottom = true;
    this.requestScroll();
  }

  destroy(): void {
    this.destroyed = true;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.rows = [];
    this.tabRow = null;
    this.el.remove();
  }

  // ------------------------------------------------------------------ internals

  private index(id: string): number { return this.actors.findIndex((a) => a.id === id); }

  /** An unknown actor id gets its own lane instead of breaking the lesson. */
  private ensureActor(id: string): void {
    if (this.index(id) >= 0) return;
    this.actors.push({ id, label: id });
    this.renderActors();
    this.relayout();
  }

  private renderActors(): void {
    const n = Math.max(1, this.actors.length);
    this.el.style.setProperty('--fa-seq-n', String(n));
    this.actorsEl.replaceChildren(...this.actors.map((a) => el('div', { class: 'fa-seq-actor', title: a.label },
      a.kind ? deviceIcon(a.kind, 26) : null, el('span', {}, a.label))));
    // Lifelines: one dashed 1 px column per actor, painted as backgrounds of the rows container.
    this.rowsEl.style.background = this.actors.map((_, k) =>
      `linear-gradient(to bottom, var(--grid-strong) 50%, transparent 50%) calc(var(--fa-seq-g) + (100% - var(--fa-seq-g)) * ${(k + 0.5) / n}) 0 / 1px 8px repeat-y`).join(', ');
  }

  private relayout(): void {
    for (const row of this.rows) {
      if (row.kind === 'msg') this.renderMessage(row);
      else if (row.kind === 'note') this.renderNote(row);
    }
  }

  private renderMessage(row: Row): void {
    const m = row.msg!;
    const n = Math.max(1, this.actors.length);
    const i = Math.max(0, this.index(m.from));
    const j = Math.max(0, this.index(m.to));
    const self = i === j;
    const rtl = j < i;
    const lost = m.tone === 'lost';
    const lo = Math.min(i, j);
    const span = Math.abs(i - j);
    const node = row.el;
    node.className = `fa-seq-row fa-seq-msg tone-${m.tone ?? 'plain'}${rtl ? ' rtl' : ''}${m.dashed ? ' dashed' : ''}${lost ? ' lost' : ''}${self ? ' self' : ''}${row.id === this.selectedId ? ' selected' : ''}`;
    const fromLabel = this.actors[i]?.label ?? m.from;
    const toLabel = this.actors[j]?.label ?? m.to;
    const spoken = self ? `${fromLabel}：${m.label}` : `${fromLabel} → ${toLabel}：${m.label}${lost ? '（遺失）' : ''}`;
    node.title = m.detail ? `${spoken}\n${m.detail}` : spoken;
    if (this.opts.onSelect) {
      node.setAttribute('role', 'button');
      node.setAttribute('aria-label', node.title);
      if (!node.hasAttribute('tabindex')) node.tabIndex = -1;
    }
    // Label: centred on the arrow while there is room, sliding inwards instead of leaving the box.
    const mid = self ? (i + 0.5) / n : (lo + 0.5 + span / 2) / n;
    const label = el('div', { class: 'fa-seq-labelrow', style: { gridTemplateColumns: `minmax(0, ${mid}fr) auto minmax(0, ${1 - mid}fr)` } },
      el('span', { class: 'fa-seq-label' }, el('span', { class: 'fa-seq-text' }, m.label), m.detail ? el('span', { class: 'fa-seq-detail' }, m.detail) : null));
    let arrow: HTMLElement;
    if (self) {
      arrow = el('div', { class: 'fa-seq-loop', style: { marginLeft: pct((i + 0.5) / n) } });
    } else {
      const start = (lo + 0.5) / n;
      const width = span / n;
      // A lost message stops halfway, starting at the sender's lifeline.
      const left = lost && rtl ? start + width / 2 : start;
      arrow = el('div', { class: 'fa-seq-arrow', style: { marginLeft: pct(left), width: pct(lost ? width / 2 : width) } });
    }
    node.replaceChildren(el('span', { class: 'fa-seq-time' }, m.time ?? ''), el('div', { class: 'fa-seq-lane' }, label, arrow));
  }

  private renderNote(row: Row): void {
    const n = Math.max(1, this.actors.length);
    let style: Record<string, string> = { gridTemplateColumns: 'minmax(0, 1fr)' };
    let col = '1';
    if (row.over?.length) {
      const idx = row.over.map((id) => Math.max(0, this.index(id)));
      const lo = Math.min(...idx);
      const hi = Math.max(...idx);
      const mid = (lo + hi + 1) / 2 / n;
      // At least as wide as the lanes it covers, wider when the text needs it, never outside the box.
      style = { gridTemplateColumns: `minmax(0, ${mid}fr) minmax(${pct((hi - lo + 1) / n * 0.92)}, auto) minmax(0, ${1 - mid}fr)` };
      col = '2';
    }
    row.el.className = `fa-seq-row fa-seq-note tone-${row.tone ?? 'muted'}`;
    row.el.replaceChildren(el('span', { class: 'fa-seq-time' }), el('div', { class: 'fa-seq-lane fa-seq-notegrid', style },
      el('div', { class: 'fa-seq-notebox', style: { gridColumn: col } }, row.text ?? '')));
  }

  private append(row: Row): void {
    if (!this.rows.length) this.rowsEl.replaceChildren();
    row.el.classList.add('fa-seq-in');
    this.rows.push(row);
    this.rowsEl.appendChild(row.el);
    const max = this.opts.maxRows ?? 400;
    while (this.rows.length > max) this.removeRow(this.rows[0]);
    this.requestScroll();
  }

  private removeRow(row: Row): void {
    const k = this.rows.indexOf(row);
    if (k < 0) return;
    this.rows.splice(k, 1);
    row.el.remove();
    if (this.selectedId === row.id) this.selectedId = null;
    if (this.tabRow === row) this.tabRow = null;
    if (!this.rows.length) this.rowsEl.replaceChildren(this.emptyEl);
  }

  private requestScroll(): void {
    if (!this.atBottom || this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      if (!this.destroyed) this.scroller.scrollTop = this.scroller.scrollHeight;
    });
  }

  private rowOf(target: EventTarget | null): Row | undefined {
    const node = target instanceof Element ? target.closest<HTMLElement>('.fa-seq-msg') : null;
    const id = node ? Number(node.dataset.row) : NaN;
    return Number.isNaN(id) ? undefined : this.rows.find((r) => r.id === id);
  }

  private pick(row: Row): void {
    this.select(row.id);
    if (row.msg) this.opts.onSelect?.(row.msg, row.id);
  }

  /** Roving tab stop: one message row is reachable with Tab, the arrow keys move between rows. */
  private setTabRow(row: Row): void {
    if (this.tabRow === row) return;
    if (this.tabRow) this.tabRow.el.tabIndex = -1;
    this.tabRow = row;
    row.el.tabIndex = 0;
  }

  private onKey(ev: KeyboardEvent): void {
    const row = this.rowOf(ev.target);
    if (!row) return;
    if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); this.pick(row); return; }
    if (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp' && ev.key !== 'Home' && ev.key !== 'End') return;
    const msgs = this.rows.filter((r) => r.kind === 'msg');
    const k = msgs.indexOf(row);
    const next = ev.key === 'Home' ? msgs[0] : ev.key === 'End' ? msgs[msgs.length - 1] : msgs[k + (ev.key === 'ArrowDown' ? 1 : -1)];
    if (!next) return;
    ev.preventDefault();
    this.setTabRow(next);
    next.el.focus();
  }
}
