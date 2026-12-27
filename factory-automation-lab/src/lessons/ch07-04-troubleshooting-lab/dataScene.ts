/** Case 6: communication is fine, but the voltage tag combines its two registers in the wrong order. */
import type { LessonContext } from '@/types';
import type { WordOrder } from '@/sim/modbus';
import { configPanel, dataTable, el, numberField, selectField, statusPill, tabs, taskChecker, type FieldHandle, type Scene } from '@/ui';
import { CommPlant, POLLS_TO_PASS, ScadaScreen, decodeTag, showNumber, truthOf, type NumType, type ScadaTag } from './logic';
import { Demo, checkLog, logCard, message, workOrder } from './parts';

const ORDERS: { value: WordOrder; label: string }[] = [
  { value: 'ABCD', label: 'ABCD（高位字組在前）' }, { value: 'CDAB', label: 'CDAB（低位字組在前）' },
  { value: 'BADC', label: 'BADC（位元組對調）' }, { value: 'DCBA', label: 'DCBA（全部顛倒）' },
];
const hex = (v: number) => v.toString(16).toUpperCase().padStart(4, '0');

export function dataScene(host: HTMLElement, ctx: LessonContext): Scene {
  workOrder(host, 'SCADA1：電壓是天文數字', '案例六', '電壓一下是 10 的負三十幾次方，一下又大到看不懂，是不是電表壞了？', '昨天重新匯入過電表的點位表。通訊沒有任何錯誤。');
  const demo = new Demo();
  let plant!: CommPlant, scada!: ScadaScreen;
  let sel = 0, known = false;

  const cards = el('div', { class: 'l74-cards', role: 'group', 'aria-label': 'SCADA1 的電表畫面' });
  host.append(cards);
  const bar = el('div', { class: 'fa-inline l74-bar' });
  host.append(bar);
  const streak = statusPill(bar, { text: '' });
  const msg = message(host);
  const card = logCard(host);
  const tb = tabs(host, [{ id: 'raw', label: '原始暫存器' }, { id: 'tag', label: '標籤設定' }, { id: 'panel', label: '電表面板' }]);

  // ---- raw registers of the selected tag, read in every order
  const rawLine = el('div', { class: 'l74-mono' });
  tb.panels.raw.append(rawLine);
  const rawTable = dataTable<{ value: WordOrder; label: string }>(tb.panels.raw, {
    compact: true,
    columns: [
      { key: 'label', label: '組合方式' },
      { key: 'hex', label: '四個位元組', mono: true, render: (o) => { const r = raw(); return r ? bytes(r, o.value) : '—'; } },
      { key: 'v', label: '當成 float32', align: 'right', mono: true, render: (o) => { const r = raw(); return r ? showNumber(decodeTag(r, { type: 'float32', order: o.value, scale: 1 }), 2) : '—'; } },
    ],
  });
  tb.panels.raw.append(el('div', { class: 'l74-help' }, '同樣兩個暫存器，四種組合方式得到四個數字。哪一個和電表面板一致？'));
  const tag = (): ScadaTag => scada.tags[sel];
  const raw = (): number[] | null => { const r = scada.readings.get(tag().id)?.raw; return r && r.length === 2 ? r : null; };
  const bytes = (r: number[], o: WordOrder): string => {
    const [a, b] = r.map(hex), s = (w: string) => w.slice(2) + w.slice(0, 2);
    return (o === 'ABCD' ? [a, b] : o === 'CDAB' ? [b, a] : o === 'BADC' ? [s(a), s(b)] : [s(b), s(a)]).join(' ');
  };

  // ---- tag configuration
  const form = configPanel(tb.panels.tag, { title: '標籤', compact: true });
  const edit = (patch: Partial<ScadaTag>): void => {
    demo.cancel();
    Object.assign(tag(), patch);
    scada.changed(); known = false; card.hide();
    const t = tag();
    log.add(`${t.name}：位址 ${t.address}、${t.type}、${t.order}、×${t.scale}`);
    if (t.scale !== 1) msg.set('比例是用來換算單位的。暫存器裡已經是工程單位的浮點數，比例應該是 1；用它去湊，下一秒又不對了。', 'warn');
    else msg.set(`標籤變更了。要連續 ${POLLS_TO_PASS} 輪，三個值都和電表面板一致。`);
  };
  const addrF = numberField(form.body, { label: '起始位址', value: 0, min: 0, max: 11, integer: true, width: '7ch', onChange: (v) => edit({ address: v }) });
  const typeF: FieldHandle<NumType> = selectField<NumType>(form.body, { label: '資料型別', value: 'float32', options: (['float32', 'uint32', 'int16', 'uint16'] as const).map((v) => ({ value: v, label: v })), onChange: (v) => edit({ type: v }) });
  const orderF: FieldHandle<WordOrder> = selectField<WordOrder>(form.body, { label: '字組順序', value: 'ABCD', options: ORDERS, onChange: (v) => edit({ order: v }) });
  const scaleF = numberField(form.body, { label: '比例', value: 1, width: '8ch', onChange: (v) => edit({ scale: v }) });
  tb.panels.tag.append(el('div', { class: 'l74-help' }, '點上方的數值卡切換標籤。電流和功率是正常的，可以拿來對照。'));

  // ---- the meter itself
  const meterTable = dataTable<ScadaTag>(tb.panels.panel, {
    compact: true,
    columns: [
      { key: 'zh', label: 'PM1 面板' },
      { key: 't', label: '電表自己顯示', align: 'right', mono: true, render: (t) => `${truthOf(plant, t.id).toFixed(t.digits)} ${t.unit}` },
      { key: 's', label: 'SCADA1 顯示', align: 'right', mono: true, render: (t) => show(t) },
    ],
  });
  const log = checkLog(host);
  const check = taskChecker(ctx, { 'fix-data': () => scada.solved });

  const show = (t: ScadaTag): string => { const r = scada.readings.get(t.id); return r && r.value !== null ? `${showNumber(r.value, t.digits)} ${t.unit}` : '???'; };
  function select(i: number): void {
    sel = i;
    const t = tag();
    form.setTitle(`${t.name}`, `PM1 ${t.zh}`);
    addrF.set(t.address, { silent: true }); typeF.set(t.type, { silent: true }); orderF.set(t.order, { silent: true }); scaleF.set(t.scale, { silent: true });
    paint();
  }
  // The cards are kept (not rebuilt) so that keyboard focus survives the poll.
  let tiles: { el: HTMLElement; b: HTMLElement }[] = [];
  function buildCards(): void {
    tiles = scada.tags.map((t, i) => { const b = el('b'); return { b, el: el('button', { type: 'button', class: 'l74-card', 'data-tag': t.id, onClick: () => select(i) }, el('small', {}, `PM1 ${t.zh}`), b) }; });
    cards.replaceChildren(...tiles.map((x) => x.el));
  }
  function paint(): void {
    tiles.forEach((x, i) => {
      x.b.textContent = show(scada.tags[i]);
      x.el.classList.toggle('sel', i === sel);
      x.el.setAttribute('aria-pressed', String(i === sel));
    });
    streak.set(`與面板一致 ${Math.min(scada.streak, POLLS_TO_PASS)} / ${POLLS_TO_PASS} 輪`, scada.solved ? 'ok' : 'muted');
    const r = scada.readings.get(tag().id)?.raw;
    rawLine.textContent = r ? `${tag().name}：位址 ${tag().address} 起 ${r.length} 個暫存器 = ${r.map(hex).join('、')}` : `${tag().name}：讀取失敗`;
    rawTable.setRows(ORDERS); meterTable.setRows([...scada.tags]);
  }
  function poll(): void {
    scada.poll();
    paint();
    check();
    if (scada.solved && !known) {
      known = true;
      msg.set(`✓ 連續 ${POLLS_TO_PASS} 輪，三個值都和電表面板一致，電壓約 220 V。`, 'ok');
      log.add(`連續 ${POLLS_TO_PASS} 輪與面板一致`, 'ok');
      card.show(6);
    }
  }
  function load(): void {
    plant = new CommPlant();
    scada = new ScadaScreen(plant, ['V', 'A', 'kW'], { V: { order: 'ABCD' } });
    scada.poll();
    known = false; card.hide();
    buildCards(); select(0);
  }
  load();
  msg.set('通訊正常、電流和功率也正常，只有電壓離譜。先問：電表送出來的資料錯了，還是 SCADA1 看錯了？');
  const timer = window.setInterval(poll, 1000);

  return {
    destroy() { demo.cancel(); window.clearInterval(timer); },
    async solve() {
      demo.cancel(); load();
      const say = (t: string) => { msg.set(`看解答：${t}`, 'accent'); log.add(`看解答：${t}`); };
      tb.select('panel');
      say('電表面板顯示約 220 V：電表沒壞，是 SCADA1 解讀錯了。');
      await demo.wait(900);
      tb.select('raw');
      say('同樣兩個暫存器，用 CDAB 組合就是 220 V 左右。');
      await demo.wait(900);
      tb.select('tag');
      orderF.set('CDAB', { silent: true });
      scada.tags[0].order = 'CDAB'; scada.changed();
      say('把電壓標籤的字組順序由 ABCD 改成 CDAB，和電流、功率一樣。');
      for (let i = 0; i < POLLS_TO_PASS; i++) { await demo.wait(180); poll(); }
    },
  };
}
