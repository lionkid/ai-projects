import type { LessonContext } from '@/types';
import { controlPanel, el, meter, note, simTitle, slider, toggle, type Scene } from '@/ui';
import { SHIFT_CONFIG, finishedShift, pct, restate, thousands } from './logic';

/** Step 5: the bottles stay the same, only the definitions change. */
export function definitionScene(host: HTMLElement, _ctx: LessonContext): Scene {
  const d = finishedShift(SHIFT_CONFIG);
  simTitle(host, '改定義，不改產線', '步驟 2 的同一個班次');
  const fact = el('div', { class: 'l64-tiles' },
    el('div', { class: 'l64-tile' }, el('span', {}, '良品（不會變）'), el('b', {}, `${thousands(d.input.goodCount)} 支`)));
  const now = el('b', {});
  fact.appendChild(el('div', { class: 'l64-tile total' }, el('span', {}, '報表上的 OEE'), now));
  host.appendChild(fact);

  const panel = controlPanel(host);
  const ideal = slider(panel, { label: '理想週期', min: 0.8, max: 1.3, step: 0.01, value: 1, unit: '秒／支', onInput: () => paint() });
  const planned = toggle(panel, { label: '把換線算成計畫性停機', onChange: () => paint() });

  const bars = el('div', { class: 'fa-stack' });
  host.appendChild(bars);
  const mk = (label: string): ReturnType<typeof meter> => meter(bars, { label, max: 130, unit: '%', digits: 1 });
  const mA = mk('稼動率');
  const mP = mk('產能效率');
  const mQ = mk('良率');
  const mO = mk('OEE');
  const verdict = el('div', { class: 'l64-status', role: 'status' });
  host.appendChild(verdict);
  note(host, `Line 1 的設計值是 1.00 秒／支。這一班運轉中的實際週期約 ${(1 / (SHIFT_CONFIG.speedFactor ?? 1)).toFixed(2)} 秒／支。`);

  function paint(): void {
    const r = restate(d, ideal.value, planned.value);
    mA.set(r.availability * 100);
    mP.set(r.performance * 100);
    mQ.set(r.quality * 100);
    mO.set(r.oee * 100);
    now.textContent = pct(r.oee);
    const diff = (r.oee - d.result.oee) * 100;
    const over = r.issues.some((i) => i.code === 'performance-above-100');
    verdict.className = `l64-status ${over ? 'bad' : ''}`.trim();
    verdict.textContent = over
      ? '產能效率超過 100 %：機器不可能比「理想」還快，代表理想週期設得太寬鬆。'
      : Math.abs(diff) < 0.05
        ? '這是照設計值計算的結果。拉動理想週期，看數字怎麼「變好」。'
        : `OEE ${diff > 0 ? '上升' : '下降'} ${Math.abs(diff).toFixed(1)} 個百分點，但一支瓶子都沒有多做，也沒有少做。`;
  }
  paint();
  return { destroy() { /* nothing running */ } };
}
