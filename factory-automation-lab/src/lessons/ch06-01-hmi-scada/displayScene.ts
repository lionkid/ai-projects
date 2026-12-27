import type { LessonContext } from '@/types';
import { createRng } from '@/sim/util';
import { clear, el, note, presetChips, row, controlPanel, select, simTitle, toggle, type Scene } from '@/ui';

interface Point { id: string; name: string; unit: string; digits: number; lo: number; hi: number; min: number; max: number; value: number; gradient: string }

const POINTS: Point[] = [
  { id: 'level', name: 'T1 液位', unit: 'm', digits: 2, lo: 0.9, hi: 1.5, min: 0, max: 2, value: 1.24, gradient: '#2563eb, #22d3ee' },
  { id: 'temp', name: 'T1 水溫', unit: '°C', digits: 1, lo: 22, hi: 28, min: 10, max: 40, value: 25.3, gradient: '#dc2626, #f59e0b' },
  { id: 'flow', name: 'P1 流量', unit: 'L/s', digits: 1, lo: 4, hi: 5, min: 0, max: 8, value: 4.5, gradient: '#059669, #84cc16' },
  { id: 'speed', name: '輸送帶速度', unit: 'm/s', digits: 2, lo: 0.25, hi: 0.35, min: 0, max: 0.5, value: 0.3, gradient: '#7c3aed, #ec4899' },
  { id: 'amps', name: 'M1 電流', unit: 'A', digits: 1, lo: 1.8, hi: 2.8, min: 0, max: 5, value: 2.2, gradient: '#ea580c, #facc15' },
  { id: 'air', name: '氣源壓力', unit: 'bar', digits: 1, lo: 5.5, hi: 6.5, min: 0, max: 10, value: 6.0, gradient: '#be185d, #f43f5e' },
];

type Style = 'fancy' | 'plain';

/** Steps 6–7: the same six values as a decorated display and as a high-performance display. */
export function displayScene(host: HTMLElement, _ctx: LessonContext): Scene {
  const rng = createRng(23);
  let style: Style = 'fancy';
  /** Values forced out of their normal range in the chosen situation. */
  let forced: Record<string, number> = { air: 4.6 };
  let wander = POINTS.map(() => 0);

  simTitle(host, '同一份資料，兩種畫面', '哪一個不正常？');
  const panel = controlPanel(host);
  const styleSel = select<Style>(panel, {
    label: '畫面版本', value: style, options: [{ value: 'fancy', label: '花俏版' }, { value: 'plain', label: '高效能版' }],
    onChange: (v) => { style = v; paint(); },
  });
  const r = row(panel);
  toggle(r, { label: '灰階檢視（模擬分不出顏色的人）', onChange: (v) => { wall.classList.toggle('grey', v); } });
  const chips = presetChips(host, [
    { label: '氣壓偏低', apply: () => situation({ air: 4.6 }) },
    { label: '液位偏高', apply: () => situation({ level: 1.72 }) },
    { label: 'P1 跳脫', apply: () => situation({ flow: 0 }) },
    { label: '全部正常', apply: () => situation({}) },
  ], { label: '現場狀況' });
  chips.highlight(0);
  const wall = el('div', { class: 'hs-wall' });
  host.appendChild(wall);
  note(host, '兩個版本讀的是同樣的六個數值。先看花俏版，計算你花幾秒找到異常，再換成高效能版。');

  function situation(f: Record<string, number>): void { forced = f; paint(); }

  function card(p: Point, i: number): HTMLElement {
    const v = forced[p.id] ?? p.value + wander[i] * (p.hi - p.lo);
    const text = v.toFixed(p.digits);
    const state = v > p.hi ? 'high' : v < p.lo ? 'low' : 'ok';
    if (style === 'fancy') {
      // Deliberately bad: colour everywhere, no unit, no range, and the state is only a red or green dot.
      return el('div', { class: 'hs-card', style: { background: `linear-gradient(160deg, ${p.gradient})` } },
        el('div', { class: 'hs-card-name' }, p.name), el('span', { class: 'hs-spin' }, '✺'),
        el('div', { class: 'hs-fancy-value' }, text),
        el('span', { class: 'hs-fancy-lamp', style: { background: state === 'ok' ? '#22c55e' : '#ef4444' } }));
    }
    const pct = (x: number): string => `${Math.max(0, Math.min(1, (x - p.min) / (p.max - p.min))) * 100}%`;
    return el('div', { class: `hs-card${state === 'ok' ? '' : ' bad'}` },
      el('div', { class: 'hs-card-name' }, p.name),
      el('div', { class: 'hs-plain-row' },
        el('div', { class: 'hs-scale' },
          el('div', { class: 'hs-scale-normal', style: { bottom: pct(p.lo), height: `${((p.hi - p.lo) / (p.max - p.min)) * 100}%` } }),
          el('div', { class: 'hs-scale-pointer', style: { bottom: pct(v) } })),
        el('div', {},
          el('div', { class: 'hs-plain-value' }, `${text} ${p.unit}`),
          el('div', { class: 'hs-plain-state' }, state === 'ok' ? `正常 ${p.lo}–${p.hi}` : `${state === 'high' ? '▲ 偏高' : '▼ 偏低'}（正常 ${p.lo}–${p.hi}）`))));
  }

  function paint(): void {
    wall.classList.toggle('fancy', style === 'fancy');
    wall.classList.toggle('plain', style === 'plain');
    clear(wall);
    wall.append(...POINTS.map(card));
  }

  const timer = window.setInterval(() => {
    wander = wander.map((w) => Math.max(-0.2, Math.min(0.2, w + 0.06 * rng.normal())));
    paint();
  }, 2000);
  paint();

  return {
    destroy() { window.clearInterval(timer); },
    // The recap keeps the scene and ends on the version worth copying.
    onStep(i) { if (i >= 6) styleSel.set('plain'); },
  };
}
