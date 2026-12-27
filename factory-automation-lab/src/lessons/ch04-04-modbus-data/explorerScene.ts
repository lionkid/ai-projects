import type { LessonContext } from '@/types';
import { allInterpretations, registerCount, type WordOrder } from '@/sim/modbus';
import { hex2, hex4 } from '@/sim/util';
import {
  button, configPanel, createLoop, dataTable, el, presetChips, selectField, simTitle, taskChecker, textField, type Scene,
} from '@/ui';
import {
  ORDER_OPTIONS, SCALE_OPTIONS, TYPE_OPTIONS, arrangeBytes, createPlant, decodeWith, diagnose, formatNumber, is32,
  readRegisters, type Decode, type NumType,
} from './logic';
import './lesson.css';

type SourceId = 'freezer' | 'voltage' | 'custom';
interface Row { type: string; order: string; text: string }

const FLOAT_STEP = 2;
const DOC: Record<SourceId, string> = {
  freezer: '手冊：30001 冷凍庫溫度，1 個暫存器，單位 0.1 °C，零下以負數表示（二的補數）。',
  voltage: '手冊：30001 電壓，2 個暫存器，32 位元浮點數，單位 V。字組順序：手冊沒有註明。',
  custom: '自行輸入：改改看這兩個暫存器。預設的 42F6 E979 是 123.456 的 float32（ABCD）。',
};

/** Steps 2–3: the same registers under every type, word order and scale. */
export function explorerScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, '暫存器解讀器', '同樣的位元，不同的意義');
  const { pm, bus, tick } = createPlant();
  const SOURCES: SourceId[] = ['freezer', 'voltage', 'custom'];
  let source: SourceId = ctx.currentStep === FLOAT_STEP ? 'voltage' : 'freezer';
  const custom = [0x42f6, 0xe979];

  const chips = presetChips(host, [
    { label: '冷凍庫溫度計', apply: () => pick('freezer') },
    { label: 'PM1 電壓', apply: () => pick('voltage') },
    { label: '自行輸入', apply: () => pick('custom') },
  ], { label: '資料來源' });
  const docEl = el('p', { class: 'l0404-explain' });
  const panel = el('div', { class: 'l0404-panel' });
  const customBox = el('div', { class: 'l0404-custom' });
  host.append(docEl, panel, customBox);
  const panelName = el('span', { class: 'dev' });
  const panelVal = el('span', { class: 'num' });
  panel.append(panelName, panelVal);
  custom.forEach((v, i) => textField(customBox, {
    label: `第 ${i + 1} 個暫存器（hex）`, value: hex4(v), mono: true, width: '8ch', maxLength: 4,
    validate: (t) => (/^[0-9a-f]{1,4}$/i.test(t) ? null : '1–4 位十六進位'),
    onInput: (t) => { if (/^[0-9a-f]{1,4}$/i.test(t.trim())) { custom[i] = parseInt(t, 16); paint(); } },
  }));

  const bytesEl = el('div', { class: 'l0404-bytes' });
  host.appendChild(bytesEl);

  const form = configPanel(host, { title: '解讀設定', compact: true });
  const typeF = selectField<NumType>(form.body, { label: '資料型別', options: TYPE_OPTIONS, value: 'uint16', onChange: () => edited() });
  const orderF = selectField<WordOrder>(form.body, { label: '字組順序', options: ORDER_OPTIONS, value: 'ABCD', onChange: () => edited() });
  const scaleF = selectField(form.body, { label: '比例', options: SCALE_OPTIONS, value: '1', onChange: () => edited() });
  const resultRow = el('div', { class: 'l0404-result' });
  host.appendChild(resultRow);
  const big = el('span', { class: 'l0404-big' });
  resultRow.append(el('span', { class: 'lbl' }, '解讀結果'), big);
  const verifyBtn = button(resultRow, { label: '和面板比對', variant: 'primary', small: true, onClick: () => verify() });
  const feedback = el('p', { class: 'l0404-explain', role: 'status' });
  host.appendChild(feedback);

  host.appendChild(el('div', { class: 'l0404-cap' }, '所有可能的解讀（尚未乘上比例）'));
  const table = dataTable<Row>(host, {
    compact: true, maxHeight: 210, rowKey: (r) => `${r.type}-${r.order}`,
    columns: [
      { key: 'type', label: '型別', mono: true }, { key: 'order', label: '字組順序', mono: true },
      { key: 'text', label: '值', mono: true, align: 'right' },
    ],
  });

  const good = { freezer: false, voltage: false };
  const check = taskChecker(ctx, { 'decode-negative': () => good.freezer, 'decode-float': () => good.voltage });
  const timers: number[] = [];
  const later = (ms: number, fn: () => void): void => { timers.push(window.setTimeout(fn, ms)); };
  const clearTimers = (): void => { timers.forEach((t) => window.clearTimeout(t)); timers.length = 0; };

  const setting = (): Decode => ({ type: typeF.value, order: orderF.value, scale: Number(scaleF.value) });
  const truth = (): number => (source === 'freezer' ? -5 : pm.voltageV);
  /** Read `n` registers of the current source over the bus (null: the device refused). */
  const read = (n: number): number[] | null =>
    (source === 'custom' ? custom.slice(0, n) : readRegisters(bus, source === 'freezer' ? 4 : 2, 4, 0, n).values);

  function paint(): void {
    const d = setting();
    const all = read(source === 'freezer' ? 1 : 2) ?? [];
    const used = read(registerCount(d.type));
    const wide = is32(d.type);
    orderF.disabled = !wide;
    docEl.textContent = DOC[source];
    panel.style.display = source === 'custom' ? 'none' : '';
    customBox.style.display = source === 'custom' ? '' : 'none';
    verifyBtn.style.display = source === 'custom' ? 'none' : '';
    panelName.textContent = source === 'freezer' ? '冷凍庫溫度計（站號 4）面板顯示' : 'PM1（站號 2）面板顯示';
    panelVal.textContent = source === 'freezer' ? '−5.0 °C' : `${pm.voltageV.toFixed(1)} V`;

    // Registers as received, and how the chosen order puts their bytes together.
    const chip = (byte: number, letter: string): HTMLElement =>
      el('span', { class: `l0404-byte ${letter ? `b${letter}` : ''}` }, el('b', {}, hex2(byte)), letter ? el('small', {}, letter) : null);
    const regBox = (r: number, i: number): HTMLElement => {
      const { received } = arrangeBytes(all, d.order);
      const on = i < registerCount(d.type);
      return el('span', { class: `l0404-reg${on ? '' : ' off'}` }, [0, 1].map((k) =>
        (wide && all.length === 2 ? chip(received[i * 2 + k].byte, received[i * 2 + k].letter) : chip(k ? r & 0xff : r >> 8, ''))));
    };
    bytesEl.replaceChildren(
      el('div', {}, el('span', { class: 'lbl' }, '收到的暫存器'), all.map(regBox)),
      wide && all.length === 2
        ? el('div', {}, el('span', { class: 'lbl' }, '重組成 32 位元'), el('span', { class: 'l0404-reg' }, arrangeBytes(all, d.order).assembled.map((b, i) => chip(b, 'ABCD'[i]))))
        : el('div', {}, el('span', { class: 'lbl' }, '16 個位元'), el('span', { class: 'mono' }, (all[0] ?? 0).toString(2).padStart(16, '0').replace(/(.{4})(?=.)/g, '$1 '))),
    );

    const value = used ? decodeWith(used, d) : null;
    const unit = source === 'freezer' ? ' °C' : source === 'voltage' ? ' V' : '';
    big.textContent = value === null ? '讀取失敗（例外碼 02）' : `${formatNumber(value, source === 'custom' ? 3 : 1)}${unit}`;

    const rows: Row[] = allInterpretations(all).filter((x) => x.type !== 'ascii')
      // Floats first: the most telling rows stay visible without scrolling.
      .sort((a, b) => Number(b.type === 'float32') - Number(a.type === 'float32')).map((x) => ({
      type: x.type, order: x.order ?? '—', text: formatNumber(x.value as number, x.type === 'float32' ? 3 : 0),
    }));
    table.setRows(rows);
    table.highlight([`${d.type}-${wide ? d.order : '—'}`]);
  }

  function edited(): void { feedback.textContent = ''; paint(); }

  function verify(): void {
    if (source === 'custom') return;
    const d = setting();
    const used = read(registerCount(d.type));
    const value = used ? decodeWith(used, d) : null;
    if (value === null) {
      feedback.textContent = '✗ 32 位元的型別要讀 2 個暫存器，但這台設備只有 1 個，所以回了例外碼 02。';
      return;
    }
    const verdict = diagnose(value, truth());
    if (verdict === 'match') {
      good[source] = true;
      feedback.textContent = source === 'freezer'
        ? '✓ 一致。0xFFCE 最高位元是 1，代表負數：65486 − 65536 = −50，再乘 0.1 就是 −5.0 °C。'
        : `✓ 一致。PM1 先送低位字組，所以要用 ${d.order} 組回來。把這個結果記到點位表上。`;
      check();
    } else if (verdict === 'sign') feedback.textContent = '✗ 面板是負的，你得到很大的正數：想想最高位元代表什麼。';
    else if (verdict === 'scale') feedback.textContent = '✗ 數字對了，小數點不對：檢查比例。';
    else {
      feedback.textContent = source === 'freezer'
        ? '✗ 值差很多：先決定有號還是無號，再看比例。'
        : is32(d.type) ? '✗ 值不合理：型別或字組順序不對。換一種順序，看哪一個接近面板。' : '✗ 只用了一個暫存器，等於只看到半個數字：手冊說這是幾位元？';
    }
  }

  function pick(id: SourceId): void {
    source = id;
    chips.highlight(SOURCES.indexOf(id));
    edited();
  }

  let acc = 0;
  const loop = createLoop((dt) => {
    acc += dt;
    if (acc < 1) return;
    tick(acc);
    acc = 0;
    if (source === 'voltage') paint();
  });
  pick(source);
  loop.start();

  return {
    destroy() { loop.stop(); clearTimers(); },
    solve(taskId) {
      clearTimers();
      const negative = taskId === 'decode-negative';
      pick(negative ? 'freezer' : 'voltage');
      typeF.set('uint16', { silent: true });
      orderF.set('ABCD', { silent: true });
      scaleF.set('1');
      if (negative) {
        later(500, () => { typeF.set('int16'); feedback.textContent = '有負數，所以選有號的 int16。'; });
        later(1400, () => { scaleF.set('0.1'); feedback.textContent = '手冊單位是 0.1 °C，比例選 × 0.1。'; });
      } else {
        later(500, () => { typeF.set('float32'); feedback.textContent = '手冊說是 32 位元浮點數，選 float32。用 ABCD 解出來不合理。'; });
        later(1400, () => { orderF.set('CDAB'); feedback.textContent = '換成 CDAB（低位字組在前），值就落在 220 V 附近。'; });
      }
      later(2300, verify);
    },
    onStep(i) { if (source !== 'custom' || i !== FLOAT_STEP) pick(i === FLOAT_STEP ? 'voltage' : 'freezer'); },
  };
}
