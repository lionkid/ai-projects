/** Step 1: find a hidden break in the signal path with as few checks as possible. Last step: the six work logs. */
import type { LessonContext } from '@/types';
import { button, dataTable, el, presetChips, simTitle, type Scene } from '@/ui';
import { HalfSplit, LOGS, PATH } from './logic';
import { fillLog, message } from './parts';

export function methodScene(host: HTMLElement, _ctx: LessonContext): Scene {
  simTitle(host, '推桿不動：訊號斷在哪裡？', '練習對半切');
  const list = el('div', { class: 'l74-path', role: 'group', 'aria-label': '訊號路徑上的檢查點' });
  host.append(list);
  const msg = message(host);
  const bar = el('div', { class: 'fa-inline' });
  host.append(bar);

  let last = 6, h = new HalfSplit(last);
  button(bar, { label: '🎲 換一個斷點', small: true, onClick: () => { let k = last; while (k === last) k = 1 + Math.floor(Math.random() * (PATH.length - 1)); last = k; h = new HalfSplit(k); paint(); } });
  button(bar, { label: '同一個斷點重來', small: true, variant: 'ghost', onClick: () => { h = new HalfSplit(last); paint(); } });

  function paint(): void {
    list.replaceChildren(...PATH.map((p, i) => {
      const end = i === 0 || i === PATH.length - 1;
      const seen = end ? i === 0 : h.seen.get(i);
      const state = i <= h.lo ? 'good' : i >= h.hi ? 'bad' : 'open';
      const result = end || seen !== undefined ? (seen ? `✓ ${p.good}` : `✗ ${p.bad}`) : state === 'open' ? '？ 點這裡檢查' : state === 'good' ? '（前段正常）' : '（後段不用查）';
      return el('button', { type: 'button', class: `l74-pt ${state}`, disabled: end, 'data-pt': String(i), onClick: () => { h.check(i); paint(); } },
        el('span', { class: 'dot' }), el('span', { class: 'nm' }, p.name, el('small', {}, `${p.layer}｜${p.tool}`)), el('span', { class: 'rs' }, result));
    }));
    if (h.found) msg.set(`找到了：訊號斷在「${PATH[h.lo].name}」與「${PATH[h.hi].name}」之間，檢查了 ${h.checks} 次。${h.checks <= 3 ? '從中間切，8 段只要查 3 次。' : '從中間切的話，8 段只要查 3 次。'}`, 'ok');
    else if (!h.checks) msg.set('頭是好的，尾是壞的，斷點在中間 8 段的某一段。點一個檢查點看結果，用最少次數找到它。');
    else msg.set(`已檢查 ${h.checks} 次，還剩 ${h.hi - h.lo} 段可疑（白底的部分）。`);
  }
  paint();

  host.append(el('div', { class: 'l74-cap' }, '資料往上走的那一段，也用同樣的方法查'));
  dataTable<string[]>(host, {
    compact: true,
    rows: [['設備 → 匯流排 → 閘道器', '通訊', '閘道器診斷、匯流排監看'], ['網路 → SCADA 伺服器', '通訊', 'ping、交換器的埠狀態'], ['暫存器 → 畫面數字', '資料', '原始值對照設備面板']],
    columns: [{ key: 'a', label: '路段', render: (r) => r[0] }, { key: 'b', label: '層', render: (r) => r[1] }, { key: 'c', label: '用什麼看', render: (r) => r[2] }],
  });
  return { destroy() { /* nothing is running */ } };
}

export function reviewScene(host: HTMLElement, _ctx: LessonContext): Scene {
  simTitle(host, '六張工作日誌', '回顧');
  const box = el('div', { class: 'l74-log' });
  const chips = presetChips(host, LOGS.map((l, i) => ({ label: `${i + 1} ${l.title}`, apply: () => show(i) })), { label: '案例' });
  const layers = el('div', { class: 'l74-layers' });
  host.append(layers, box);
  const msg = message(host);
  function show(i: number): void {
    chips.highlight(i);
    layers.replaceChildren(...['現場', '電氣', '控制', '通訊', '資料'].map((n) => el('span', { class: n === LOGS[i].layer ? 'on' : '' }, n)));
    fillLog(box, i + 1);
  }
  show(0);
  msg.set('遮住「原因」那一列，只看現象與量測結果：你能不能自己說出故障在哪一層？');
  return { destroy() { /* nothing is running */ } };
}
