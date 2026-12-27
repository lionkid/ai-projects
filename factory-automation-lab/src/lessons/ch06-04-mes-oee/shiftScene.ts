import type { LessonContext } from '@/types';
import { button, dataTable, el, note, simTitle, taskChecker, type Scene } from '@/ui';
import { OEE_FIELDS, SHIFT_CONFIG, finishedShift, judge, minutes, readPercent, thousands, type OeeField } from './logic';
import { shiftStrip, stripLegend } from './strip';

const FIELD_TEXT: Record<OeeField, { label: string; example: string }> = {
  availability: { label: '稼動率 A', example: '運轉時間 ÷ 計畫生產時間' },
  performance: { label: '產能效率 P', example: '理想週期 × 總產量 ÷ 運轉時間' },
  quality: { label: '良率 Q', example: '良品 ÷ 總產量' },
  oee: { label: 'OEE', example: 'A × P × Q' },
};

/** Step 2: read one finished shift and work out the three factors. */
export function shiftScene(host: HTMLElement, ctx: LessonContext): Scene {
  const d = finishedShift(SHIFT_CONFIG);
  simTitle(host, 'Line 1 的一個班次', '8 小時');
  const strip = shiftStrip(host, { rows: 2, label: '班次時間軸', onPick: (text) => { picked.textContent = text; } });
  strip.draw(d.line);
  stripLegend(host);
  const picked = note(host, '點時間軸的任何一段，看它是什麼、多久。短暫停機只有十幾秒，畫得比實際寬。');

  const cols = el('div', { class: 'l64-two' });
  host.appendChild(cols);
  const c = d.line.counters;
  const row = (item: string, value: string, unit: string): { item: string; value: string; unit: string } => ({ item, value, unit });
  dataTable(cols, {
    compact: true, caption: '班次紀錄',
    columns: [{ key: 'item', label: '項目' }, { key: 'value', label: '數值', align: 'right', mono: true }, { key: 'unit', label: '單位' }],
    rows: [
      row('班次時間', minutes(d.line.config.shiftLengthS), '分'),
      row('計畫休息', minutes(d.durationsS.idle), '分'),
      row(`故障（${c.breakdowns} 次）`, minutes(d.durationsS.breakdown), '分'),
      row(`換線（${c.changeovers} 次）`, minutes(d.durationsS.changeover), '分'),
      row(`短暫停機（${c.microStops} 次）`, minutes(d.durationsS['micro-stop']), '分'),
      row('理想週期', d.input.idealCycleTimeS.toFixed(1), '秒／支'),
      row('總產量', thousands(d.input.totalCount), '支'),
      row('良品', thousands(d.input.goodCount), '支'),
    ],
  });

  const form = el('form', { class: 'l64-form', onSubmit: (e: Event) => { e.preventDefault(); grade(); } });
  cols.appendChild(form);
  const fields = new Map(OEE_FIELDS.map((f) => {
    const input = el('input', { type: 'text', class: 'mono', autocomplete: 'off', spellcheck: 'false', 'data-field': f, 'aria-label': FIELD_TEXT[f].label });
    const value = el('span', { class: 'l64-value' });
    const verdict = el('div', { class: 'l64-verdict' }, FIELD_TEXT[f].example);
    form.appendChild(el('label', {}, el('span', { class: 'l64-entryhead' }, el('b', {}, FIELD_TEXT[f].label), value), input, verdict));
    input.addEventListener('input', () => {
      preview(f);
      passed = false;
      verdict.className = 'l64-verdict';
      verdict.textContent = FIELD_TEXT[f].example;
    });
    return [f, { input, value, verdict }] as const;
  }));
  const actions = el('div', { class: 'fa-inline' });
  form.appendChild(actions);
  button(actions, { label: '核對', variant: 'primary', onClick: () => grade() });
  note(form, '欄位可以直接打算式，例如 (480-60)/480。填 0.881 或 88.1 都可以，誤差 1 個百分點內算對。');

  let passed = false;
  const check = taskChecker(ctx, { 'compute-oee': () => passed });

  function preview(f: OeeField): void {
    const { input, value } = fields.get(f)!;
    const v = readPercent(input.value);
    value.textContent = v === null ? '' : `= ${v.toFixed(1)} %`;
  }

  function grade(): void {
    passed = true;
    for (const f of OEE_FIELDS) {
      const { input, verdict } = fields.get(f)!;
      const r = judge(f, readPercent(input.value), d);
      verdict.textContent = `${r.ok ? '✓' : '✗'} ${r.text}`;
      verdict.className = `l64-verdict ${r.ok ? 'ok' : 'bad'}`;
      if (!r.ok) passed = false;
    }
    check();
  }

  return {
    destroy() { /* nothing running */ },
    solve(taskId) {
      if (taskId !== 'compute-oee') return;
      const planned = minutes(d.input.plannedProductionTimeS);
      const run = `(${Number(planned)}-${minutes(d.durationsS.breakdown)}-${minutes(d.durationsS.changeover)})`;
      const a = `${run}/${Number(planned)}`;
      const p = `${d.input.idealCycleTimeS}*${d.input.totalCount}/60/${run}`;
      const q = `${d.input.goodCount}/${d.input.totalCount}`;
      const r = d.result;
      const o = `${r.availability.toFixed(3)}*${r.performance.toFixed(3)}*${r.quality.toFixed(3)}`;
      const answers: Record<OeeField, string> = { availability: a, performance: p, quality: q, oee: o };
      for (const f of OEE_FIELDS) { fields.get(f)!.input.value = answers[f]; preview(f); }
      grade();
    },
  };
}
