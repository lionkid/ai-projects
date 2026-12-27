/**
 * LadderView: SVG rendering of a ladder program with live power flow and optional editing.
 *
 * Reading the picture: thick green lines carry power in the present scan; a blue fill inside a
 * contact or coil means its tag is TRUE right now. The two are independent on purpose: an NC
 * contact whose tag is TRUE is filled but does not pass power.
 *
 * ```ts
 * const view = new LadderView(host, { program, tags: plc.tags, onToggleTag: (t) => flip(t) });
 * // after every scan (or once per animation frame):
 * view.setTrace(plc.lastTrace);
 * ```
 */
import './ladder.css';
import { el, svgEl } from './dom';
import {
  addRung, deleteElement, emptyContact, evalCompare, findElementId, formatDuration, formatElapsed, getElement, insertParallel, insertSeries,
  ladderUsage, removeRung, replaceElement,
} from '@/sim/plc';
import type {
  CoilMode, CompareOp, ContactMode, LadderProgram, LadderTrace, LdCoil, LdCompare, LdContact, LdCounter, LdInput, LdOutput, LdTimer, Operand,
  TagTable,
} from '@/sim/plc';

export type LadderEditMode = false | 'slots' | 'full';

export interface LadderViewOptions {
  program: LadderProgram;
  /** Tag table for live values (tag state, ET / CV read-outs) and for comments and addresses. */
  tags?: TagTable;
  /** Power-flow trace of the latest scan. Without it everything is drawn unpowered. */
  trace?: LadderTrace | null;
  /** A contact was clicked (or its 「切換」 button in the popover). Typically flips a simulated input. */
  onToggleTag?(tag: string): void;
  /**
   * `false`: read-only. `'slots'`: elements with `slot: true` open a popover to choose tag and
   * type. `'full'`: every element can be changed, inserted and deleted, rungs added and removed.
   */
  editable?: LadderEditMode;
  /**
   * Tags offered in the popover. One list for contacts and coils, or one list each. Default:
   * every BOOL tag of `tags` for contacts and the non-input BOOL tags for coils. `<inst>.Q` of
   * the program's timers and counters is always offered for contacts.
   */
  tagChoices?: string[] | { contacts?: string[]; coils?: string[] };
  /** The learner changed the program. The view already shows the new program. */
  onEdit?(program: LadderProgram): void;
  /** Rung comments above the rungs and tag comments under the elements. Default true. */
  showComments?: boolean;
  /** Show the tag address (e.g. `%I0.0`) under each element instead of its comment. Default false. */
  showAddresses?: boolean;
  /** Accessible name of the diagram. Default 「階梯圖」. */
  label?: string;
}

// ---------------------------------------------------------------- geometry (CSS px)

const GUTTER = 34; // rung numbers, left of the left rail
const GUTTER_COMPACT = 28;
const LEAD = 8; // short wire between the left rail and the first element
const RAIL_PAD = 12; // space right of the right rail
const WIRE_Y = 32; // wire position inside a row
const ROW_H = 50;
const SUB_H = 12; // extra row height when sub-labels are shown
const FB_ROW_H = 80;
const MIN_CELL = 64;
const MIN_CELL_COMPACT = 56;
const MAX_CELL = 150;
const MAX_SUB = 100; // a long tag comment is cut off rather than widening the rung
const PAR_PAD = 12;
const RUNG_GAP = 12;
const COMMENT_H = 20;
const FB_W = 122;
const FB_W_COMPACT = 108;
const MIN_OUT_GAP = 14;
const NAME_PX = 12.5;
const SUB_PX = 11;
const BOX_PX = 11.5;

const CONTACT_LABEL: Record<ContactMode, string> = { NO: '常開 NO', NC: '常閉 NC', P: '上升緣 P', N: '下降緣 N' };
const CONTACT_GLYPH: Record<ContactMode, string> = { NO: '┤ ├', NC: '┤/├', P: '┤P├', N: '┤N├' };
const COIL_LABEL: Record<CoilMode, string> = { normal: '一般', negated: '反相', set: '設定 S', reset: '重置 R' };
const COIL_GLYPH: Record<CoilMode, string> = { normal: '( )', negated: '(/)', set: '(S)', reset: '(R)' };
const COMPARE_SYMBOL: Record<CompareOp, string> = { EQ: '=', NE: '≠', GT: '>', GE: '≥', LT: '<', LE: '≤' };
const MATH_SYMBOL = { ADD: '+', SUB: '−', MUL: '×', DIV: '÷' } as const;
const FB_LABEL: Record<string, string> = { TON: 'TON 通電延遲', TOF: 'TOF 斷電延遲', TP: 'TP 脈波', CTU: 'CTU 上數', CTD: 'CTD 下數' };

/** Approximate rendered width: CJK and other wide glyphs count as one em, the rest as 0.61 em (monospace). */
function textWidth(text: string, px: number): number {
  let w = 0;
  for (const ch of text) w += ch.charCodeAt(0) > 0x2e7f ? px : px * 0.61;
  return w;
}

function fit(text: string, maxWidth: number, px: number): string {
  if (textWidth(text, px) <= maxWidth) return text;
  let out = '';
  let w = px * 0.61; // the ellipsis
  for (const ch of text) {
    w += ch.charCodeAt(0) > 0x2e7f ? px : px * 0.61;
    if (w > maxWidth) break;
    out += ch;
  }
  return `${out}…`;
}

const operandText = (op: Operand): string => (typeof op === 'number' ? String(op) : op);
const compareText = (c: LdCompare): string => `${operandText(c.a)} ${COMPARE_SYMBOL[c.op]} ${operandText(c.b)}`;

function outputBoxText(o: LdOutput): string {
  if (o.t === 'move') return `MOV ${operandText(o.src)} → ${o.dst}`;
  if (o.t === 'math') return `${operandText(o.a)} ${MATH_SYMBOL[o.op]} ${operandText(o.b)} → ${o.dst}`;
  return '';
}

type Leaf = LdContact | LdCompare | { t: 'wire' } | { t: 'open' };
interface LNode { id: string; w: number; h: number; leaf?: Leaf; kind?: 'series' | 'parallel'; children?: LNode[] }
interface OutNode { id: string; el: LdOutput; w: number; h: number }

type PowerSrc =
  | { k: 'in'; id: string } | { k: 'out'; id: string } | { k: 'any'; ids: string[] }
  | { k: 'rung'; i: number } | { k: 'rail' };
interface WireRec { node: SVGElement; src: PowerSrc; on: boolean }
interface ElemRec {
  id: string;
  el: LdInput | LdOutput;
  g: SVGGElement;
  /** Applies the live state; returns nothing. */
  update(powered: boolean): void;
}

export class LadderView {
  /** Root element (`div.fa-ladder`). */
  readonly el: HTMLDivElement;
  private scroll: HTMLDivElement;
  private canvas: HTMLDivElement;
  private foot: HTMLDivElement;
  private svg: SVGSVGElement;
  private opts: LadderViewOptions;
  private prog: LadderProgram;
  private trace: LadderTrace | null;
  private wires: WireRec[] = [];
  private elems: ElemRec[] = [];
  private rungBands: SVGRectElement[] = [];
  private hlRung: number | null = null;
  private ro: ResizeObserver;
  private lastWidth = 0;
  private resizeQueued = false;
  private destroyed = false;
  private pop: { el: HTMLDivElement; id: string } | null = null;
  private committing = false;
  /** Narrow container: tag comments do not widen cells, slimmer gutter and function-block boxes. */
  private compact = false;
  private get maxSub(): number { return this.compact ? 0 : MAX_SUB; }
  private get gutter(): number { return this.compact ? GUTTER_COMPACT : GUTTER; }
  private get minCell(): number { return this.compact ? MIN_CELL_COMPACT : MIN_CELL; }
  private closing = 0;
  private onDocDown = (ev: Event): void => {
    if (!this.pop) return;
    const t = ev.target as Node | null;
    if (t && (this.pop.el.contains(t) || this.elementNode(this.pop.id)?.contains(t))) return;
    this.closePopover();
  };

  constructor(parent: HTMLElement, opts: LadderViewOptions) {
    this.opts = { ...opts };
    this.prog = opts.program;
    this.trace = opts.trace ?? null;
    this.svg = svgEl('svg', { class: 'fa-ladder-svg fa-surface', role: 'group' });
    this.canvas = el('div', { class: 'fa-ladder-canvas' }, this.svg);
    this.scroll = el('div', { class: 'fa-ladder-scroll' }, this.canvas);
    this.foot = el('div', { class: 'fa-ladder-foot' });
    this.el = el('div', { class: 'fa-ladder fa-surface' }, this.scroll, this.foot);
    parent.appendChild(this.el);
    this.scroll.addEventListener('scroll', () => { this.placePopover(); this.updateScrollHint(); }, { passive: true });
    this.ro = new ResizeObserver(() => {
      if (this.resizeQueued) return;
      this.resizeQueued = true;
      requestAnimationFrame(() => {
        this.resizeQueued = false;
        if (this.destroyed) return;
        const w = this.scroll.clientWidth;
        if (w > 0 && Math.abs(w - this.lastWidth) >= 1) this.render();
      });
    });
    this.ro.observe(this.scroll);
    this.render();
  }

  /** The program on display (after edits: the edited one). */
  get program(): LadderProgram { return this.prog; }

  /** Show another program. Closes an open popover and clears the trace. */
  setProgram(program: LadderProgram): void {
    if (program === this.prog) return;
    this.prog = program;
    this.trace = null;
    this.closePopover();
    this.render();
  }

  /** Give the view the trace of the latest scan and repaint the live state. */
  setTrace(trace: LadderTrace | null | undefined): void {
    this.trace = trace ?? null;
    this.refresh();
  }

  /** Change the editing mode (e.g. lock the diagram once a task is solved). */
  setEditable(mode: LadderEditMode): void {
    if (mode === (this.opts.editable ?? false)) return;
    this.opts.editable = mode;
    this.closePopover();
    this.render();
  }

  /** Change display options after construction (comments, addresses, tag choices, toggle handler). */
  setOptions(opts: Partial<Pick<LadderViewOptions, 'showComments' | 'showAddresses' | 'tagChoices' | 'onToggleTag' | 'tags'>>): void {
    Object.assign(this.opts, opts);
    this.closePopover();
    this.render();
  }

  /** Mark one rung (e.g. the rung being explained or executed); null removes the mark. */
  highlightRung(i: number | null): void {
    this.hlRung = i;
    this.rungBands.forEach((r, k) => r.classList.toggle('hl', k === i));
  }

  /** Repaint power flow, tag states and timer / counter values from the trace and the tag table. */
  refresh(): void {
    const tr = this.trace;
    for (const w of this.wires) {
      const on = tr ? this.power(w.src, tr) : false;
      if (on !== w.on) { w.on = on; w.node.classList.toggle('on', on); }
    }
    for (const e of this.elems) {
      let powered = false;
      if (tr) powered = e.id.includes('.out.') ? tr.outputs[e.id] === true : tr.inputs[e.id]?.out === true;
      e.update(powered);
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.closePopover();
    this.ro.disconnect();
    this.el.remove();
  }

  /** Edge shades that tell the learner the diagram continues beyond the visible part. */
  private updateScrollHint(): void {
    const max = this.scroll.scrollWidth - this.scroll.clientWidth;
    const left = this.scroll.scrollLeft;
    this.el.classList.toggle('more-left', max > 1 && left > 1);
    this.el.classList.toggle('more-right', max > 1 && left < max - 1);
  }

  // ---------------------------------------------------------------- live state

  private power(src: PowerSrc, tr: LadderTrace): boolean {
    switch (src.k) {
      case 'rail': return true;
      case 'rung': return tr.rungs[src.i] === true;
      case 'in': return tr.inputs[src.id]?.in === true;
      case 'out': return tr.inputs[src.id]?.out === true;
      case 'any': return src.ids.some((id) => tr.inputs[id]?.out === true);
    }
  }

  private tagTrue(tag: string): boolean {
    const t = this.opts.tags;
    return !!t && tag !== '' && t.has(tag) && t.bool(tag);
  }

  private tagNum(tag: string): number {
    const t = this.opts.tags;
    return t && t.has(tag) ? t.num(tag) : 0;
  }

  // ---------------------------------------------------------------- layout

  private get mode(): LadderEditMode { return this.opts.editable ?? false; }

  private subLabel(tag: string): string {
    const def = tag === '' ? undefined : this.opts.tags?.def(tag);
    if (!def) return '';
    if (this.opts.showAddresses && def.address) return def.address;
    if (this.opts.showComments !== false && def.comment) return def.comment;
    return '';
  }

  private measureInput(node: LdInput, id: string, rowH: number): LNode {
    if (node.t === 'series' && node.items.length > 0) {
      const children = node.items.map((c, k) => this.measureInput(c, `${id}.${k}`, rowH));
      return { id, kind: 'series', children, w: children.reduce((s, c) => s + c.w, 0), h: Math.max(...children.map((c) => c.h)) };
    }
    if (node.t === 'parallel' && node.branches.length > 0) {
      const children = node.branches.map((c, k) => this.measureInput(c, `${id}.${k}`, rowH));
      return { id, kind: 'parallel', children, w: Math.max(...children.map((c) => c.w)) + 2 * PAR_PAD, h: children.reduce((s, c) => s + c.h, 0) };
    }
    if (node.t === 'contact') {
      const w = Math.max(this.minCell, Math.min(MAX_CELL, textWidth(node.tag, NAME_PX) + 14), Math.min(this.maxSub, textWidth(this.subLabel(node.tag), SUB_PX) + 8));
      return { id, leaf: node, w, h: rowH };
    }
    if (node.t === 'compare') return { id, leaf: node, w: Math.max(this.minCell, Math.min(220, textWidth(compareText(node), BOX_PX) + 30)), h: rowH };
    if (node.t === 'parallel') return { id, leaf: { t: 'open' }, w: this.minCell, h: rowH }; // no branch at all: never conducts
    return { id, leaf: { t: 'wire' }, w: this.minCell, h: rowH };
  }

  private measureOutput(o: LdOutput, id: string, rowH: number): OutNode {
    if (o.t === 'timer' || o.t === 'counter') return { id, el: o, w: this.compact ? FB_W_COMPACT : FB_W, h: FB_ROW_H };
    if (o.t === 'move' || o.t === 'math') return { id, el: o, w: Math.max(this.minCell + 20, Math.min(240, textWidth(outputBoxText(o), BOX_PX) + 32)), h: rowH };
    const name = o.t === 'coil' ? o.tag : o.inst;
    const sub = o.t === 'coil' ? this.subLabel(o.tag) : '';
    return { id, el: o, w: Math.max(this.minCell, Math.min(MAX_CELL, textWidth(name, NAME_PX) + 14), Math.min(this.maxSub, textWidth(sub, SUB_PX) + 8)), h: rowH };
  }

  private hasSubLabels(): boolean {
    const usage = ladderUsage(this.prog);
    return [...usage.reads, ...usage.writes].some((t) => this.subLabel(t) !== '');
  }

  // ---------------------------------------------------------------- render

  private render(): void {
    this.wires = [];
    this.elems = [];
    this.rungBands = [];
    const svg = this.svg;
    svg.replaceChildren();
    for (const b of Array.from(this.canvas.querySelectorAll('.fa-ladder-rungbtn'))) b.remove();
    svg.setAttribute('aria-label', this.opts.label ?? '階梯圖');
    this.el.classList.toggle('editable', this.mode !== false);

    const rowH = ROW_H + (this.hasSubLabels() ? SUB_H : 0);
    const showComments = this.opts.showComments !== false;
    const measure = (compact: boolean) => {
      this.compact = compact;
      const list = this.prog.rungs.map((rung, i) => ({
        rung,
        input: this.measureInput(rung.in, `r${i}.in`, rowH),
        outs: rung.out.map((o, k) => this.measureOutput(o, `r${i}.out.${k}`, rowH)),
      }));
      const outW = Math.max(this.minCell, ...list.flatMap((r) => r.outs.map((o) => o.w)));
      const inputW = Math.max(this.minCell, ...list.map((r) => r.input.w));
      return { list, outW, natural: this.gutter + LEAD + inputW + MIN_OUT_GAP + outW + RAIL_PAD };
    };
    const avail = this.scroll.clientWidth;
    this.lastWidth = avail;
    let m = measure(false);
    // Narrow container: tag comments no longer widen the cells (they are cut to the cell width)
    // and the gutter and block boxes get slimmer, which lets a typical rung fit a phone screen
    // before horizontal scrolling is needed.
    if (avail > 0 && m.natural > avail) m = measure(true);
    const { list: rungs, outW: outColW, natural } = m;
    const gutter = this.gutter;
    const W = Math.max(natural, avail);
    const xRail = W - RAIL_PAD;
    const xOut = xRail - outColW;

    const gBands = svgEl('g');
    const gWires = svgEl('g');
    const gElems = svgEl('g');
    svg.append(gBands, gWires, gElems);
    const wire = (x1: number, y1: number, x2: number, y2: number, src: PowerSrc): void => {
      if (x1 === x2 && y1 === y2) return;
      const node = svgEl('line', { x1, y1, x2, y2, class: 'fa-ld-wire' });
      gWires.appendChild(node);
      this.wires.push({ node, src, on: false });
    };
    const dot = (x: number, y: number, src: PowerSrc): void => {
      const node = svgEl('circle', { cx: x, cy: y, r: 2.6, class: 'fa-ld-dot' });
      gWires.appendChild(node);
      this.wires.push({ node, src, on: false });
    };

    const drawInput = (n: LNode, x: number, y: number): void => {
      if (n.kind === 'series') {
        let cx = x;
        for (const c of n.children!) { drawInput(c, cx, y); cx += c.w; }
        return;
      }
      if (n.kind === 'parallel') {
        const x1 = x + n.w;
        const ys: number[] = [];
        let cy = y;
        n.children!.forEach((c) => {
          const wy = cy + WIRE_Y;
          ys.push(wy);
          wire(x, wy, x + PAR_PAD, wy, { k: 'in', id: n.id });
          drawInput(c, x + PAR_PAD, cy);
          wire(x + PAR_PAD + c.w, wy, x1, wy, { k: 'out', id: c.id });
          cy += c.h;
        });
        for (let k = 0; k + 1 < ys.length; k++) {
          wire(x, ys[k], x, ys[k + 1], { k: 'in', id: n.id });
          wire(x1, ys[k], x1, ys[k + 1], { k: 'any', ids: n.children!.slice(k + 1).map((c) => c.id) });
        }
        dot(x, ys[0], { k: 'in', id: n.id });
        dot(x1, ys[0], { k: 'out', id: n.id });
        for (let k = 1; k + 1 < ys.length; k++) {
          dot(x, ys[k], { k: 'in', id: n.id });
          dot(x1, ys[k], { k: 'any', ids: n.children!.slice(k).map((c) => c.id) });
        }
        return;
      }
      this.drawLeaf(n, x, y, rowH, gElems, wire);
    };

    let y = 6;
    const railTop = y;
    rungs.forEach((r, i) => {
      const comment = showComments && r.rung.comment ? r.rung.comment.replace(/\s*\n\s*/g, ' ／ ') : '';
      const bodyTop = y + (comment ? COMMENT_H : 4);
      const bodyH = Math.max(r.input.h, r.outs.reduce((s, o) => s + o.h, 0), rowH);
      const band = svgEl('rect', { x: 1, y: y - 3, width: W - 2, height: bodyTop - y + bodyH + 6, rx: 6, class: 'fa-ld-band' });
      if (i === this.hlRung) band.classList.add('hl');
      gBands.appendChild(band);
      this.rungBands.push(band);
      if (comment) {
        const t = svgEl('text', { x: gutter + LEAD, y: y + 13, class: 'fa-ld-comment' });
        t.textContent = fit(comment, W - gutter - LEAD - 12, SUB_PX + 1);
        if (t.textContent !== comment) t.appendChild(Object.assign(svgEl('title'), { textContent: comment }));
        gElems.appendChild(t);
      }
      const wy = bodyTop + WIRE_Y;
      const num = svgEl('text', { x: gutter - 7, y: wy + 4, class: 'fa-ld-num', 'text-anchor': 'end' });
      num.textContent = String(i + 1);
      gElems.appendChild(num);
      wire(gutter, wy, gutter + LEAD, wy, { k: 'rail' });
      drawInput(r.input, gutter + LEAD, bodyTop);
      wire(gutter + LEAD + r.input.w, wy, xOut, wy, { k: 'rung', i });
      let oy = bodyTop;
      const oys: number[] = [];
      r.outs.forEach((o) => {
        oys.push(oy + WIRE_Y);
        this.drawOutput(o, xOut, oy, outColW, i, gElems, wire);
        oy += o.h;
      });
      for (let k = 0; k + 1 < oys.length; k++) wire(xOut, oys[k], xOut, oys[k + 1], { k: 'rung', i });
      if (oys.length > 1) { dot(xOut, oys[0], { k: 'rung', i }); for (let k = 1; k + 1 < oys.length; k++) dot(xOut, oys[k], { k: 'rung', i }); }
      if (this.mode === 'full') {
        const del = el('button', {
          class: 'fa-ladder-rungbtn', type: 'button', title: `刪除第 ${i + 1} 階`, 'aria-label': `刪除第 ${i + 1} 階`,
          style: { left: this.compact ? '1px' : '3px', top: `${wy + 9}px` },
          onClick: () => this.commit(removeRung(this.prog, i)),
        }, '✕');
        this.canvas.appendChild(del);
      }
      y = bodyTop + bodyH + RUNG_GAP;
    });
    const railBottom = Math.max(railTop + 24, y - RUNG_GAP + 2);
    const H = railBottom + 6;
    if (rungs.length) {
      const left = svgEl('line', { x1: gutter, y1: railTop, x2: gutter, y2: railBottom, class: 'fa-ld-rail' });
      const right = svgEl('line', { x1: xRail, y1: railTop, x2: xRail, y2: railBottom, class: 'fa-ld-rail' });
      gWires.prepend(left, right);
      this.wires.push({ node: left, src: { k: 'rail' }, on: false });
    } else {
      const t = svgEl('text', { x: 12, y: 22, class: 'fa-ld-comment' });
      t.textContent = '（還沒有任何階梯）';
      gElems.appendChild(t);
    }
    svg.setAttribute('width', String(W));
    svg.setAttribute('height', String(H));
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    this.canvas.style.width = `${W}px`;

    this.foot.replaceChildren();
    if (this.mode === 'full') {
      this.foot.appendChild(el('button', { class: 'btn small', type: 'button', onClick: () => this.addRung() }, '＋ 新增階梯'));
    }
    this.foot.style.display = this.mode === 'full' ? '' : 'none';
    this.refresh();
    this.updateScrollHint();
    if (this.pop) { if (this.elementNode(this.pop.id)) this.placePopover(); else this.closePopover(); }
  }

  private makeElement(id: string, elem: LdInput | LdOutput, x: number, y: number, w: number, h: number, label: string, parent: SVGGElement): { g: SVGGElement; interactive: boolean } {
    const mode = this.mode;
    const isSlot = (elem.t === 'contact' || elem.t === 'coil') && (elem.slot === true || elem.tag === '');
    const editable = mode === 'full' || (mode === 'slots' && isSlot);
    const togglable = elem.t === 'contact' && elem.tag !== '' && !!this.opts.onToggleTag;
    const interactive = editable || togglable;
    const g = svgEl('g', { class: `fa-ld-el fa-ld-${elem.t}`, 'data-id': id });
    if (editable) g.classList.add('editable');
    if (mode === 'slots' && isSlot) g.classList.add('slot');
    g.appendChild(svgEl('rect', { x: x + 1, y: y + 1, width: w - 2, height: h - 2, rx: 5, class: 'fa-ld-hit' }));
    if (interactive) {
      g.classList.add('interactive');
      g.setAttribute('tabindex', '0');
      g.setAttribute('role', 'button');
      g.setAttribute('aria-label', label);
      const activate = (): void => {
        if (editable) this.openPopover(id, true);
        else if (elem.t === 'contact') this.opts.onToggleTag?.(elem.tag);
      };
      g.addEventListener('click', activate);
      g.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); activate(); }
      });
    } else {
      g.setAttribute('aria-label', label);
    }
    parent.appendChild(g);
    return { g, interactive };
  }

  private nameText(g: SVGGElement, text: string, cx: number, y: number, w: number, full?: string): SVGTextElement {
    const t = svgEl('text', { x: cx, y: y + 14, class: 'fa-ld-name', 'text-anchor': 'middle' });
    t.textContent = fit(text, w - 4, NAME_PX);
    const tip = full ?? (t.textContent !== text ? text : '');
    if (tip) t.appendChild(Object.assign(svgEl('title'), { textContent: tip }));
    g.appendChild(t);
    return t;
  }

  private subText(g: SVGGElement, tag: string, cx: number, y: number, w: number): void {
    const sub = this.subLabel(tag);
    if (!sub) return;
    const t = svgEl('text', { x: cx, y: y + WIRE_Y + 25, class: 'fa-ld-sub', 'text-anchor': 'middle' });
    t.textContent = fit(sub, w - 4, SUB_PX);
    if (t.textContent !== sub) t.appendChild(Object.assign(svgEl('title'), { textContent: sub }));
    g.appendChild(t);
  }

  private tooltip(tag: string): string {
    const def = tag === '' ? undefined : this.opts.tags?.def(tag);
    if (!def) return '';
    return [def.name, def.address, def.comment].filter(Boolean).join(' · ');
  }

  private drawLeaf(n: LNode, x: number, y: number, rowH: number, parent: SVGGElement, wire: (x1: number, y1: number, x2: number, y2: number, src: PowerSrc) => void): void {
    const leaf = n.leaf!;
    const wy = y + WIRE_Y;
    const cx = x + n.w / 2;
    if (leaf.t === 'wire') {
      wire(x, wy, x + n.w, wy, { k: 'in', id: n.id });
      // In full editing mode the bare wire is a target too, so a condition can be put in.
      if (this.mode === 'full' && getElement(this.prog, n.id)?.t === 'wire') this.makeElement(n.id, { t: 'wire' }, x, y, n.w, rowH, '導線，可以加入接點', parent);
      return;
    }
    if (leaf.t === 'open') {
      wire(x, wy, cx - 8, wy, { k: 'in', id: n.id });
      wire(cx + 8, wy, x + n.w, wy, { k: 'out', id: n.id });
      return;
    }
    if (leaf.t === 'compare') {
      const text = compareText(leaf);
      const bw = Math.min(n.w - 12, textWidth(text, BOX_PX) + 18);
      const { g } = this.makeElement(n.id, leaf, x, y, n.w, rowH, `比較 ${text}`, parent);
      wire(x, wy, cx - bw / 2, wy, { k: 'in', id: n.id });
      wire(cx + bw / 2, wy, x + n.w, wy, { k: 'out', id: n.id });
      const state = svgEl('rect', { x: cx - bw / 2, y: wy - 12, width: bw, height: 24, rx: 3, class: 'fa-ld-state' });
      const box = svgEl('rect', { x: cx - bw / 2, y: wy - 12, width: bw, height: 24, rx: 3, class: 'fa-ld-sym' });
      const t = svgEl('text', { x: cx, y: wy + 4, class: 'fa-ld-boxtext', 'text-anchor': 'middle' });
      t.textContent = fit(text, bw - 6, BOX_PX);
      g.append(state, box, t);
      let last = '';
      this.elems.push({ id: n.id, el: leaf, g, update: (powered) => {
        const holds = this.opts.tags ? evalCompare(leaf, this.opts.tags) : false;
        const key = `${powered}${holds}`;
        if (key === last) return;
        last = key;
        box.classList.toggle('on', powered);
        state.classList.toggle('true', holds);
      } });
      return;
    }
    // contact
    const c = leaf;
    const empty = c.tag === '';
    const label = empty ? '空的接點，請選擇標籤' : `接點 ${c.tag}，${CONTACT_LABEL[c.mode]}`;
    const { g } = this.makeElement(n.id, c, x, y, n.w, rowH, label, parent);
    wire(x, wy, cx - 7, wy, { k: 'in', id: n.id });
    wire(cx + 7, wy, x + n.w, wy, { k: 'out', id: n.id });
    if (empty) {
      const box = svgEl('rect', { x: cx - 15, y: wy - 13, width: 30, height: 26, rx: 4, class: 'fa-ld-empty' });
      const q = svgEl('text', { x: cx, y: wy + 5, class: 'fa-ld-q', 'text-anchor': 'middle' });
      q.textContent = '?';
      g.append(box, q);
      this.elems.push({ id: n.id, el: c, g, update: () => {} });
      return;
    }
    const outline = svgEl('rect', { x: cx - 17, y: wy - 15, width: 34, height: 30, rx: 5, class: 'fa-ld-slotbox' });
    const state = svgEl('rect', { x: cx - 7, y: wy - 11, width: 14, height: 22, class: 'fa-ld-state' });
    const bars = svgEl('path', { d: `M${cx - 7} ${wy - 11}V${wy + 11}M${cx + 7} ${wy - 11}V${wy + 11}`, class: 'fa-ld-sym' });
    g.append(outline, state, bars);
    const parts: SVGElement[] = [bars];
    if (c.mode === 'NC') {
      const slash = svgEl('path', { d: `M${cx - 5} ${wy + 9}L${cx + 5} ${wy - 9}`, class: 'fa-ld-sym' });
      g.appendChild(slash);
      parts.push(slash);
    } else if (c.mode === 'P' || c.mode === 'N') {
      const letter = svgEl('text', { x: cx, y: wy + 4, class: 'fa-ld-letter', 'text-anchor': 'middle' });
      letter.textContent = c.mode;
      g.appendChild(letter);
      parts.push(letter);
    }
    const name = this.nameText(g, c.tag, cx, y, n.w, this.tooltip(c.tag));
    this.subText(g, c.tag, cx, y, n.w);
    const known = !this.opts.tags || this.opts.tags.has(c.tag);
    if (!known) name.classList.add('unknown');
    let last = '';
    this.elems.push({ id: n.id, el: c, g, update: (powered) => {
      const isTrue = this.tagTrue(c.tag);
      const key = `${powered}${isTrue}`;
      if (key === last) return;
      last = key;
      for (const p of parts) p.classList.toggle('on', powered);
      state.classList.toggle('true', isTrue);
      name.classList.toggle('true', isTrue);
    } });
  }

  private drawOutput(o: OutNode, xCol: number, y: number, colW: number, rung: number, parent: SVGGElement, wire: (x1: number, y1: number, x2: number, y2: number, src: PowerSrc) => void): void {
    const src: PowerSrc = { k: 'rung', i: rung };
    const wy = y + WIRE_Y;
    const x = xCol + colW - o.w; // symbols sit next to the right rail
    const cx = x + o.w / 2;
    const xEnd = xCol + colW;
    const e = o.el;
    if (e.t === 'timer' || e.t === 'counter') {
      const timer = e.t === 'timer';
      const label = `${e.fb} ${e.inst}，${timer ? `PT ${formatDuration((e as LdTimer).ptMs)}` : `PV ${(e as LdCounter).pv}`}`;
      const { g } = this.makeElement(o.id, e, x, y, o.w, o.h, label, parent);
      const bx = x + 10;
      const bw = o.w - 20;
      const by = wy - 13;
      const bh = 53;
      wire(xCol, wy, bx, wy, src);
      wire(bx + bw, wy, xEnd, wy, src);
      const box = svgEl('rect', { x: bx, y: by, width: bw, height: bh, rx: 4, class: 'fa-ld-sym fa-ld-fbbox' });
      const title = svgEl('text', { x: bx + 7, y: wy + 4, class: 'fa-ld-fbtitle' });
      title.textContent = e.fb;
      const qLabel = svgEl('text', { x: bx + bw - 19, y: wy + 4, class: 'fa-ld-boxtext', 'text-anchor': 'end' });
      qLabel.textContent = 'Q';
      const lamp = svgEl('circle', { cx: bx + bw - 10, cy: wy, r: 4.5, class: 'fa-ld-lamp' });
      const l1 = svgEl('text', { x: bx + 7, y: wy + 20, class: 'fa-ld-boxtext' });
      l1.textContent = timer ? `PT ${formatDuration((e as LdTimer).ptMs)}` : `PV ${(e as LdCounter).pv}`;
      const l2 = svgEl('text', { x: bx + 7, y: wy + 33, class: 'fa-ld-boxtext' });
      const track = svgEl('rect', { x: bx + 1, y: by + bh - 4, width: bw - 2, height: 3, class: 'fa-ld-track' });
      const bar = svgEl('rect', { x: bx + 1, y: by + bh - 4, width: 0, height: 3, class: 'fa-ld-bar' });
      g.append(box, title, qLabel, lamp, l1, l2, track, bar);
      this.nameText(g, e.inst, cx, y, o.w);
      let last = '';
      this.elems.push({ id: o.id, el: e, g, update: (powered) => {
        const q = this.tagTrue(`${e.inst}.Q`);
        let text: string;
        let frac: number;
        if (timer) {
          const et = this.tagNum(`${e.inst}.ET`);
          const pt = (e as LdTimer).ptMs;
          text = `ET ${formatElapsed(et)}`;
          frac = pt > 0 ? et / pt : q ? 1 : 0;
        } else {
          const cv = this.tagNum(`${e.inst}.CV`);
          const pv = (e as LdCounter).pv;
          text = `CV ${cv}`;
          frac = pv > 0 ? cv / pv : 0;
        }
        const key = `${powered}${q}${text}`;
        if (key === last) return;
        last = key;
        box.classList.toggle('on', powered);
        lamp.classList.toggle('true', q);
        l2.textContent = text;
        bar.setAttribute('width', String(Math.max(0, Math.min(1, frac)) * (bw - 2)));
      } });
      return;
    }
    if (e.t === 'move' || e.t === 'math') {
      const text = outputBoxText(e);
      const { g } = this.makeElement(o.id, e, x, y, o.w, o.h, text, parent);
      const bw = Math.min(o.w - 12, textWidth(text, BOX_PX) + 20);
      wire(xCol, wy, cx - bw / 2, wy, src);
      wire(cx + bw / 2, wy, xEnd, wy, src);
      const box = svgEl('rect', { x: cx - bw / 2, y: wy - 12, width: bw, height: 24, rx: 3, class: 'fa-ld-sym' });
      const t = svgEl('text', { x: cx, y: wy + 4, class: 'fa-ld-boxtext', 'text-anchor': 'middle' });
      t.textContent = fit(text, bw - 6, BOX_PX);
      g.append(box, t);
      let last: boolean | null = null;
      this.elems.push({ id: o.id, el: e, g, update: (powered) => { if (powered !== last) { last = powered; box.classList.toggle('on', powered); } } });
      return;
    }
    // coil or instance reset
    const tag = e.t === 'coil' ? e.tag : e.inst;
    const empty = tag === '';
    const letter = e.t === 'reset' ? 'R' : e.mode === 'negated' ? '/' : e.mode === 'set' ? 'S' : e.mode === 'reset' ? 'R' : '';
    const label = e.t === 'reset' ? `重置 ${e.inst}` : empty ? '空的線圈，請選擇標籤' : `線圈 ${e.tag}，${COIL_LABEL[e.mode]}`;
    const { g } = this.makeElement(o.id, e, x, y, o.w, o.h, label, parent);
    wire(xCol, wy, cx - 9.5, wy, src);
    wire(cx + 9.5, wy, xEnd, wy, src);
    if (empty) {
      const box = svgEl('rect', { x: cx - 15, y: wy - 13, width: 30, height: 26, rx: 13, class: 'fa-ld-empty' });
      const q = svgEl('text', { x: cx, y: wy + 5, class: 'fa-ld-q', 'text-anchor': 'middle' });
      q.textContent = '?';
      g.append(box, q);
      this.elems.push({ id: o.id, el: e, g, update: () => {} });
      return;
    }
    const outline = svgEl('rect', { x: cx - 17, y: wy - 15, width: 34, height: 30, rx: 5, class: 'fa-ld-slotbox' });
    const state = svgEl('ellipse', { cx, cy: wy, rx: 9, ry: 11, class: 'fa-ld-state' });
    const arcs = svgEl('path', {
      d: `M${cx - 6} ${wy - 11}Q${cx - 13} ${wy} ${cx - 6} ${wy + 11}M${cx + 6} ${wy - 11}Q${cx + 13} ${wy} ${cx + 6} ${wy + 11}`,
      class: 'fa-ld-sym',
    });
    g.append(outline, state, arcs);
    const parts: SVGElement[] = [arcs];
    if (letter) {
      const t = svgEl('text', { x: cx, y: wy + 4, class: 'fa-ld-letter', 'text-anchor': 'middle' });
      t.textContent = letter;
      g.appendChild(t);
      parts.push(t);
    }
    const name = this.nameText(g, tag, cx, y, o.w, e.t === 'coil' ? this.tooltip(tag) : undefined);
    if (e.t === 'coil') {
      this.subText(g, tag, cx, y, o.w);
      if (this.opts.tags && !this.opts.tags.has(tag)) name.classList.add('unknown');
    }
    let last = '';
    this.elems.push({ id: o.id, el: e, g, update: (powered) => {
      const isTrue = e.t === 'coil' && this.tagTrue(tag);
      const key = `${powered}${isTrue}`;
      if (key === last) return;
      last = key;
      for (const p of parts) p.classList.toggle('on', powered);
      state.classList.toggle('true', isTrue);
      name.classList.toggle('true', isTrue);
    } });
  }

  // ---------------------------------------------------------------- editing

  private elementNode(id: string): SVGGElement | null {
    return this.svg.querySelector<SVGGElement>(`[data-id="${id}"]`);
  }

  /**
   * Apply an edit: show it, tell the owner, and (unless the edit came from a popover that is
   * closing) open the popover of `focus` so the learner can go on with the new element.
   */
  private commit(next: LadderProgram, focus?: LdInput | LdOutput | string): void {
    if (this.committing || next === this.prog) return;
    this.committing = true;
    try {
      const reopen = this.closing === 0;
      this.removePopover();
      this.prog = next;
      this.trace = null;
      this.render();
      this.opts.onEdit?.(next);
      const id = typeof focus === 'string' ? focus : focus ? findElementId(next, focus) : undefined;
      if (reopen && id && this.prog === next && getElement(next, id)) this.openPopover(id, true);
    } finally {
      this.committing = false;
    }
  }

  private addRung(): void {
    const next = addRung(this.prog);
    this.commit(next, `r${next.rungs.length - 1}.in`);
  }

  private choices(kind: 'contact' | 'coil'): string[] {
    const given = this.opts.tagChoices;
    const list = Array.isArray(given) ? given : kind === 'contact' ? given?.contacts : given?.coils;
    const out: string[] = [];
    const seen = new Set<string>();
    const add = (t: string): void => { if (!seen.has(t.toUpperCase())) { seen.add(t.toUpperCase()); out.push(t); } };
    if (list) list.forEach(add);
    else if (this.opts.tags) {
      for (const d of this.opts.tags.defs()) {
        if (d.type !== 'BOOL' || d.name.includes('.')) continue;
        if (kind === 'coil' && d.kind === 'input') continue;
        add(d.name);
      }
    }
    if (kind === 'contact') for (const inst of ladderUsage(this.prog).instances) add(`${inst.inst}.Q`);
    return out;
  }

  private freeInstance(prefix: string): string {
    const used = new Set(ladderUsage(this.prog).instances.map((i) => i.inst.toUpperCase()));
    for (let n = 1; ; n++) if (!used.has(`${prefix}${n}`)) return `${prefix}${n}`;
  }

  /**
   * Take the popover out of the document. Removing a focused number field makes the browser
   * fire its pending `change` event, so the state is cleared first and `closing` tells
   * `commit` that this edit must not open a new popover.
   */
  private removePopover(): string | undefined {
    const p = this.pop;
    if (!p) return undefined;
    this.pop = null;
    document.removeEventListener('pointerdown', this.onDocDown, true);
    this.closing++;
    try { p.el.remove(); } finally { this.closing--; }
    this.el.style.minHeight = '';
    this.elementNode(p.id)?.classList.remove('selected');
    return p.id;
  }

  private closePopover(refocus = false): void {
    const id = this.removePopover();
    if (refocus && id) this.elementNode(id)?.focus();
  }

  /** Put the popover under its element, inside the widget; the widget grows if it has to. */
  private placePopover(): void {
    const p = this.pop;
    const node = p ? this.elementNode(p.id) : null;
    if (!p || !node) return;
    node.classList.add('selected');
    const root = this.el.getBoundingClientRect();
    const box = node.getBoundingClientRect();
    const pw = p.el.offsetWidth;
    const left = Math.max(4, Math.min(root.width - pw - 4, box.left - root.left + box.width / 2 - pw / 2));
    const top = box.bottom - root.top + 4;
    p.el.style.left = `${left}px`;
    p.el.style.top = `${top}px`;
    this.el.style.minHeight = '';
    const need = top + p.el.offsetHeight + 6;
    if (need > this.el.getBoundingClientRect().height) this.el.style.minHeight = `${need}px`;
  }

  private openPopover(id: string, focus: boolean): void {
    this.removePopover();
    const elem = getElement(this.prog, id);
    const node = this.elementNode(id);
    if (!elem || !node || elem.t === 'series' || elem.t === 'parallel') return;
    const full = this.mode === 'full';
    const isInput = id.includes('.in');
    const pop = el('div', { class: 'fa-ld-pop', role: 'dialog' });
    const section = (label: string, ...children: (Node | null)[]): HTMLDivElement => {
      const s = el('div', { class: 'fa-ld-pop-sec' }, el('span', { class: 'fa-ld-pop-label' }, label), el('div', { class: 'fa-ld-pop-row' }, ...children));
      pop.appendChild(s);
      return s;
    };
    const choice = (text: string, active: boolean, onClick: () => void, title?: string): HTMLButtonElement =>
      el('button', { class: `fa-ld-chip${active ? ' active' : ''}`, type: 'button', title, 'aria-pressed': String(active), onClick }, text);
    const replace = (next: LdInput | LdOutput): void => this.commit(replaceElement(this.prog, id, next), next);
    /** In full mode the `?` placeholder is only a stage of editing: once it has a tag it is an ordinary element. */
    const withTag = <T extends LdContact | LdCoil>(e: T, tag: string): T => {
      const next = { ...e, tag };
      if (full) delete next.slot;
      return next;
    };

    let title = '';
    if (elem.t === 'wire') {
      title = '導線';
      pop.appendChild(el('div', { class: 'fa-ld-pop-note' }, '這一階沒有條件，輸出永遠通電。'));
      section('結構', el('button', { class: 'btn small', type: 'button', onClick: () => { const c = emptyContact(); this.commit(replaceElement(this.prog, id, c), c); } }, '＋ 加入接點'));
    } else if (elem.t === 'contact') {
      title = '接點';
      const tags = this.choices('contact');
      section('標籤', ...(tags.length
        ? tags.map((t) => choice(t, t.toUpperCase() === elem.tag.toUpperCase(), () => replace(withTag(elem, t)), this.tooltip(t)))
        : [el('span', { class: 'fa-ld-pop-note' }, '（沒有可選的標籤）')]));
      section('類型', ...(['NO', 'NC', 'P', 'N'] as ContactMode[]).map((m) =>
        choice(`${CONTACT_GLYPH[m]} ${CONTACT_LABEL[m]}`, elem.mode === m, () => replace({ ...elem, mode: m }))));
      if (elem.tag !== '' && this.opts.onToggleTag) {
        const state = this.tagTrue(elem.tag);
        section('現在的值', el('span', { class: `fa-ld-pop-value${state ? ' true' : ''}` }, state ? 'TRUE' : 'FALSE'),
          el('button', { class: 'btn small', type: 'button', onClick: () => { this.opts.onToggleTag?.(elem.tag); this.closePopover(true); } }, '切換'));
      }
    } else if (elem.t === 'coil') {
      title = '線圈';
      const tags = this.choices('coil');
      section('標籤', ...(tags.length
        ? tags.map((t) => choice(t, t.toUpperCase() === elem.tag.toUpperCase(), () => replace(withTag(elem, t)), this.tooltip(t)))
        : [el('span', { class: 'fa-ld-pop-note' }, '（沒有可選的標籤）')]));
      section('類型', ...(['normal', 'negated', 'set', 'reset'] as CoilMode[]).map((m) =>
        choice(`${COIL_GLYPH[m]} ${COIL_LABEL[m]}`, elem.mode === m, () => replace({ ...elem, mode: m }))));
    } else if (elem.t === 'compare') {
      title = '比較';
      section('運算', ...(Object.keys(COMPARE_SYMBOL) as CompareOp[]).map((op) => choice(COMPARE_SYMBOL[op], elem.op === op, () => replace({ ...elem, op }))));
      if (typeof elem.b === 'number') {
        const input = el('input', { type: 'number', class: 'fa-ld-pop-input', value: elem.b, step: 'any', 'aria-label': '比較值' });
        input.addEventListener('change', () => { const v = Number(input.value); if (input.value.trim() !== '' && Number.isFinite(v)) replace({ ...elem, b: v }); });
        section('比較值', el('span', { class: 'mono' }, `${operandText(elem.a)} ${COMPARE_SYMBOL[elem.op]}`), input);
      }
    } else if (elem.t === 'timer') {
      title = `計時器 ${elem.inst}`;
      const input = el('input', { type: 'number', class: 'fa-ld-pop-input', value: elem.ptMs / 1000, min: 0, step: 0.1, 'aria-label': 'PT 秒數' });
      input.addEventListener('change', () => { const v = Number(input.value); if (input.value.trim() !== '' && Number.isFinite(v) && v >= 0) replace({ ...elem, ptMs: Math.round(v * 1000) }); });
      section('設定時間 PT', input, el('span', {}, '秒'));
    } else if (elem.t === 'counter') {
      title = `計數器 ${elem.inst}`;
      const input = el('input', { type: 'number', class: 'fa-ld-pop-input', value: elem.pv, min: 0, max: 32767, step: 1, 'aria-label': 'PV 設定值' });
      input.addEventListener('change', () => { const v = Number(input.value); if (Number.isInteger(v) && v >= 0 && v <= 32767) replace({ ...elem, pv: v }); });
      section('設定值 PV', input, el('span', {}, '次'));
    } else if (elem.t === 'reset') {
      title = `重置 ${elem.inst}`;
      const insts = ladderUsage(this.prog).instances.map((i) => i.inst);
      section('對象', ...insts.map((n) => choice(n, n.toUpperCase() === elem.inst.toUpperCase(), () => replace({ ...elem, inst: n }))));
    } else {
      title = elem.t === 'move' ? '搬移 MOV' : '運算';
      pop.appendChild(el('div', { class: 'fa-ld-pop-note' }, outputBoxText(elem)));
    }

    if (full && !isInput && (elem.t === 'coil' || elem.t === 'timer' || elem.t === 'counter')) {
      const kinds: { value: string; label: string }[] = [{ value: 'coil', label: '線圈' }, ...['TON', 'TOF', 'TP', 'CTU', 'CTD'].map((k) => ({ value: k, label: FB_LABEL[k] }))];
      const current = elem.t === 'coil' ? 'coil' : elem.fb;
      const sel = el('select', { class: 'fa-ld-pop-input', 'aria-label': '輸出種類' }, kinds.map((k) => el('option', { value: k.value }, k.label)));
      sel.value = current;
      sel.addEventListener('change', () => {
        const v = sel.value;
        if (v === current) return;
        let next: LdOutput;
        if (v === 'coil') next = { t: 'coil', tag: '', mode: 'normal', slot: true };
        else if (v === 'CTU' || v === 'CTD') next = { t: 'counter', fb: v, inst: elem.t === 'counter' ? elem.inst : this.freeInstance('C'), pv: elem.t === 'counter' ? elem.pv : 3 };
        else next = { t: 'timer', fb: v as LdTimer['fb'], inst: elem.t === 'timer' ? elem.inst : this.freeInstance('T'), ptMs: elem.t === 'timer' ? elem.ptMs : 1000 };
        replace(next);
      });
      section('輸出種類', sel);
    }
    if (full && elem.t !== 'wire') {
      const actions: HTMLButtonElement[] = [];
      if (isInput) {
        actions.push(el('button', { class: 'btn small', type: 'button', title: '在右邊串聯一個接點 (AND)', onClick: () => { const c = emptyContact(); this.commit(insertSeries(this.prog, id, c), c); } }, '＋ 串聯'));
        actions.push(el('button', { class: 'btn small', type: 'button', title: '在下方並聯一個接點 (OR)', onClick: () => { const c = emptyContact(); this.commit(insertParallel(this.prog, id, c), c); } }, '＋ 並聯'));
      }
      const ref = /^r(\d+)\.out\./.exec(id);
      const onlyOutput = !!ref && this.prog.rungs[Number(ref[1])].out.length <= 1;
      const del = el('button', { class: 'btn small fa-ld-danger', type: 'button', title: onlyOutput ? '每一階至少要有一個輸出' : '刪除這個元件', onClick: () => this.commit(deleteElement(this.prog, id)) }, '刪除');
      del.disabled = onlyOutput;
      actions.push(del);
      section('結構', ...actions);
    }
    const close = el('button', { class: 'fa-ld-pop-close', type: 'button', 'aria-label': '關閉', title: '關閉 (Esc)', onClick: () => this.closePopover(true) }, '×');
    pop.prepend(el('div', { class: 'fa-ld-pop-head' }, el('b', {}, title), elem.t === 'contact' || elem.t === 'coil' ? el('span', { class: 'mono' }, elem.tag || '（未指定）') : null, close));
    pop.setAttribute('aria-label', `編輯${title}`);
    pop.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') { ev.stopPropagation(); this.closePopover(true); } });

    this.el.appendChild(pop);
    this.pop = { el: pop, id };
    this.placePopover();
    // The popover of a rung near the bottom can open below the visible area: bring it into view.
    // (Optional call: jsdom, used by the unit tests, has no scrollIntoView.)
    pop.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    document.addEventListener('pointerdown', this.onDocDown, true);
    if (focus) {
      const first = pop.querySelector<HTMLElement>('.fa-ld-chip.active') ?? pop.querySelector<HTMLElement>('.fa-ld-pop-sec button, .fa-ld-pop-sec input, .fa-ld-pop-sec select') ?? close;
      first.focus({ preventScroll: true });
    }
  }
}
