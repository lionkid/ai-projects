/** Lesson-local drawing helpers shared by the UART scenes. */
import { clear, el } from '@/ui';
import type { TimingDiagram, TimingPoint, TimingSpan } from '@/ui/timing';
import type { UartBitCell } from '@/sim/serial';
import { shortLabel } from './logic';

/** Label column of every timing diagram in this lesson, so HTML rows can line up with the plot. */
export const LABEL_W = 62;
/** Idle time drawn before and after a character, in bit times. */
export const IDLE_BITS = 1.5;

const KIND_COLOR: Record<UartBitCell['kind'], string> = { start: '--warn', data: '--accent', parity: '--series-5', stop: '--ok' };

export interface CharDrawOptions {
  /** Lane that gets the waveform. */
  lane: string;
  /** Write 起 / D0…D7 / P / 停 into the bit cells. */
  labels?: boolean;
  /** Bus lane that gets one box with the level per bit cell. */
  valueLane?: string;
  /** Cells drawn in the danger colour (hit by noise). */
  marked?: ReadonlySet<number>;
}

/** Points and spans of one character for a TimingDiagram (the caller sets them on the diagram). */
export function charTrace(cells: readonly UartBitCell[], o: CharDrawOptions): { points: TimingPoint[]; values: TimingPoint[]; spans: TimingSpan[]; from: number; to: number } {
  const T = cells[0].t1 - cells[0].t0;
  const end = cells[cells.length - 1].t1;
  const from = cells[0].t0 - IDLE_BITS * T;
  const to = end + IDLE_BITS * T;
  const points: TimingPoint[] = [[from, true], ...cells.map((c): TimingPoint => [c.t0, c.level === 1]), [end, true]];
  const values: TimingPoint[] = [[from, null], ...cells.map((c): TimingPoint => [c.t0, String(c.level)]), [end, null]];
  const spans: TimingSpan[] = cells.map((c, i) => ({
    lane: o.lane, t0: c.t0, t1: c.t1,
    label: o.labels ? shortLabel(c) : undefined,
    color: o.marked?.has(i) ? '--danger' : KIND_COLOR[c.kind],
  }));
  return { points, values, spans, from, to };
}

/** Draw one character into a diagram that shows nothing else. */
export function showChar(d: TimingDiagram, cells: readonly UartBitCell[], o: CharDrawOptions): void {
  const tr = charTrace(cells, o);
  d.setData(o.lane, tr.points);
  if (o.valueLane) d.setData(o.valueLane, tr.values);
  d.setSpans(tr.spans);
  d.setRange(tr.from, tr.to);
}

export interface StripCell {
  text: string;
  tone?: 'start' | 'data' | 'parity' | 'stop';
  /** With a handler the cell is a button. */
  onClick?: () => void;
  hit?: boolean;
  title?: string;
}

/**
 * A row of boxes that lines up with the bit cells of the TimingDiagram above it (same label
 * column, same idle time left and right).
 */
export function bitStrip(parent: HTMLElement): { el: HTMLElement; set(cells: readonly StripCell[]): void } {
  const row = el('div', { class: 'ch0401-strip' });
  // The diagram has a 1 px border; its plot ends 10 px before the right edge.
  row.style.marginLeft = `${LABEL_W + 1}px`;
  row.style.marginRight = '11px';
  parent.appendChild(row);
  return {
    el: row,
    set(cells) {
      clear(row);
      row.style.gridTemplateColumns = `${IDLE_BITS}fr repeat(${cells.length}, minmax(0, 1fr)) ${IDLE_BITS}fr`;
      row.appendChild(el('span', { class: 'idle' }));
      cells.forEach((c, i) => {
        const cls = `cell ${c.tone ?? 'data'}${c.hit ? ' hit' : ''}`;
        const node = c.onClick
          ? el('button', { type: 'button', class: cls, title: c.title, dataset: { cell: String(i) }, onClick: c.onClick }, c.text)
          : el('span', { class: cls, title: c.title }, c.text);
        if (c.onClick) node.setAttribute('aria-pressed', c.hit ? 'true' : 'false');
        row.appendChild(node);
      });
      row.appendChild(el('span', { class: 'idle' }));
    },
  };
}

/** A small titled block inside a scene. */
export function panel(parent: HTMLElement, title: string): HTMLDivElement {
  const box = el('div', { class: 'ch0401-panel' }, el('div', { class: 'ch0401-heading' }, title));
  parent.appendChild(box);
  return box;
}
