/** Presentation helpers shared by the scenes: replaying traces and the table of test results. */
import type { TraceEvent } from '@/sim/net';
import { el } from '@/ui';
import type { NetDiagram } from '@/ui/netDiagram';
import type { TestResult } from './logic';
import './lesson.css';

export interface Player {
  /** Replay some events; resolves to false when a newer playback or `cancel` took over. */
  play(id: number, events: TraceEvent[], speed: number): Promise<boolean>;
  /** Begin a new playback; everything started earlier becomes stale. */
  begin(): number;
  /** End the running animation; the rest of this playback completes at once. */
  skip(): void;
  cancel(): void;
}

export function player(diagram: NetDiagram): Player {
  let current = 0;
  let skipping = false;
  return {
    begin() { diagram.stop(); diagram.clearMarks(); skipping = false; return ++current; },
    async play(id, events, speed) {
      if (id !== current) return false;
      if (skipping) return true;
      diagram.clearMarks();
      // ARP was the subject of chapter 5; here it would only distract.
      await diagram.playTrace(events, { speed, filter: (e) => e.frame?.type !== 'arp' && e.kind !== 'ignore' && e.kind !== 'learn' });
      return id === current;
    },
    skip() { skipping = true; diagram.stop(); },
    cancel() { current++; diagram.stop(); diagram.clearMarks(); },
  };
}

export interface TestTable {
  /** Forget all results; `text` tells the learner why. */
  reset(text: string): void;
  busy(id: string): void;
  show(r: TestResult): void;
  summary(text: string, tone: 'ok' | 'bad' | 'info'): void;
}

export function testTable(parent: HTMLElement, tests: readonly { id: string; title: string; want: string }[]): TestTable {
  const cells = new Map<string, { row: HTMLElement; mark: HTMLElement; detail: HTMLElement }>();
  const list = el('ol', { class: 'l0702-tests' });
  for (const t of tests) {
    const mark = el('span', { class: 'mark' }, '–');
    const detail = el('span', { class: 'detail' });
    const row = el('li', { 'data-test': t.id }, mark, el('span', { class: 'title' }, t.title, t.want ? el('span', { class: 'want' }, t.want) : null), detail);
    cells.set(t.id, { row, mark, detail });
    list.appendChild(row);
  }
  const sum = el('div', { class: 'l0702-sum info', role: 'status' });
  parent.append(list, sum);
  const paint = (id: string, cls: string, mark: string, detail: string): void => {
    const c = cells.get(id);
    if (!c) return;
    c.row.className = cls;
    c.mark.textContent = mark;
    c.detail.textContent = detail;
  };
  const summary: TestTable['summary'] = (text, tone) => { sum.textContent = text; sum.className = `l0702-sum ${tone}`; };
  return {
    reset(text) { for (const id of cells.keys()) paint(id, '', '–', ''); summary(text, 'info'); },
    busy(id) { paint(id, 'busy', '…', '測試中'); },
    show(r) { paint(r.id, r.pass ? 'ok' : 'bad', r.pass ? '✓' : '✕', r.detail); },
    summary,
  };
}

/**
 * Replay the results one by one, then report. The results exist before the first frame moves, so
 * skipping changes nothing but the waiting time. Returns false when superseded.
 */
export async function replayTests(p: Player, table: TestTable, results: TestResult[], speed: number): Promise<boolean> {
  const id = p.begin();
  table.reset('測試中…');
  for (const r of results) {
    table.busy(r.id);
    if (!(await p.play(id, r.events, speed))) return false;
    table.show(r);
  }
  return true;
}
