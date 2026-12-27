import type { LessonContext } from '@/types';
import { applyScale, buildRequest, buildRtuFrame, describeRtuFrame, describeStatus } from '@/sim/modbus';
import {
  button, configPanel, createLoop, dataTable, el, selectField, simTitle, statusPill, taskChecker, textField, type Scene,
} from '@/ui';
import { frameView, type FrameViewField } from '@/ui/frameView';
import { INT_POINTS, courseWording, createPlant, formatNumber, parseAddress, readRegisters, type IntPoint } from './logic';
import './lesson.css';

const UNIT = 2;
const FREQ = INT_POINTS.find((p) => p.zh === '頻率')!;
const VOLT = INT_POINTS.find((p) => p.zh === '電壓')!;

/** Step 1: read PM1 by protocol address while its manual lists reference numbers. */
export function offsetScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, '讀取電表 PM1', 'ENG1 · 站號 2');
  const { pm, bus, tick } = createPlant();

  const panel = el('div', { class: 'l0404-panel' });
  host.appendChild(panel);
  const vEl = el('span', { class: 'num' }, '–');
  const fEl = el('span', { class: 'num' }, '–');
  panel.append(el('span', { class: 'dev' }, 'PM1 面板顯示'), el('span', {}, '電壓 ', vEl), el('span', {}, '頻率 ', fEl));
  const paintPanel = (): void => {
    vEl.textContent = `${pm.voltageV.toFixed(1)} V`;
    fEl.textContent = `${pm.frequencyHz.toFixed(1)} Hz`;
  };

  host.appendChild(el('div', { class: 'l0404-cap' }, 'PM1 通訊手冊（節錄）：保持暫存器，uint16'));
  const manual = dataTable<IntPoint>(host, {
    compact: true, rowKey: (p) => p.reference, rows: INT_POINTS,
    columns: [
      { key: 'ref', label: '參考編號', mono: true, render: (p) => p.reference },
      { key: 'zh', label: '名稱' },
      { key: 'scale', label: '比例', mono: true, render: (p) => `× ${p.scale}` },
      { key: 'unit', label: '單位', render: (p) => p.unit || '—' },
    ],
  });

  const form = configPanel(host, { title: '請求設定（一次讀 1 個暫存器）', compact: true });
  const pointF = selectField(form.body, {
    label: '想讀的點', value: FREQ.reference, onChange: () => onEdit(),
    options: [FREQ, VOLT].map((p) => ({ value: p.reference, label: `${p.zh}（${p.reference}）` })),
  });
  const fcF = selectField<'3' | '4'>(form.body, {
    label: '功能碼', value: '3', onChange: () => onEdit(),
    options: [{ value: '3', label: '03 讀保持暫存器' }, { value: '4', label: '04 讀輸入暫存器' }],
  });
  const addrF = textField(form.body, {
    label: '協定位址（0 起算）', value: '15', mono: true, width: '10ch', onInput: () => onEdit(),
    validate: (v) => (parseAddress(v) === null ? '請輸入 0–65535，也可以寫 0x…' : null),
  });
  const sendBtn = button(form.footer, { label: '送出請求', variant: 'primary', onClick: () => send() });

  const resultRow = el('div', { class: 'l0404-result' });
  host.appendChild(resultRow);
  const pill = statusPill(resultRow, { text: '尚未送出' });
  const big = el('span', { class: 'l0404-big' }, '');
  resultRow.appendChild(big);
  const explain = el('p', { class: 'l0404-explain' });
  host.appendChild(explain);
  const goals = el('div', { class: 'l0404-result' });
  host.appendChild(goals);
  const freqPill = statusPill(goals, { text: '頻率：尚未讀對' });
  const voltPill = statusPill(goals, { text: '電壓：尚未讀對' });

  const reqView = frameView(host, { title: '請求', bytes: [], fields: [], compact: true });
  const rspView = frameView(host, { title: '回應', bytes: [], fields: [], compact: true, emptyText: '（尚未送出請求）' });

  const good = { freq: false, volt: false };
  const check = taskChecker(ctx, { 'fix-off-by-one': () => good.freq && good.volt });
  const timers: number[] = [];
  const later = (ms: number, fn: () => void): void => { timers.push(window.setTimeout(fn, ms)); };
  const clearTimers = (): void => { timers.forEach((t) => window.clearTimeout(t)); timers.length = 0; };
  const fields = (f: FrameViewField[]): FrameViewField[] => f.map((x) => ({ ...x, label: courseWording(x.label), note: courseWording(x.note) }));

  function onEdit(): void {
    const address = parseAddress(addrF.input.value);
    sendBtn.disabled = address === null;
    manual.highlight([]);
    pill.set('尚未送出', 'muted');
    big.textContent = '';
    explain.textContent = '填好協定位址後送出，看看讀回來的值合不合理。';
    rspView.clear('（請求已經修改，按「送出請求」）');
    if (address === null) { reqView.clear('（請先修正位址）'); return; }
    const frame = buildRtuFrame(UNIT, buildRequest({ fc: fcF.value === '3' ? 3 : 4, address, quantity: 1 }));
    reqView.set(frame, fields(describeRtuFrame(frame, 'request')));
  }

  function send(): void {
    const address = parseAddress(addrF.input.value);
    if (address === null) return;
    const fc = fcF.value === '3' ? 3 : 4;
    const want = pointF.value === FREQ.reference ? FREQ : VOLT;
    const { tx, values } = readRegisters(bus, UNIT, fc, address, 1);
    pill.set(courseWording(describeStatus(tx.status, tx.exceptionCode).title), tx.status === 'ok' ? 'ok' : 'warn');
    if (tx.response) {
      rspView.set(tx.response.bytes, fields(describeRtuFrame(tx.response.bytes, 'response', { requestPdu: tx.request.pdu })));
    }
    if (!values) {
      big.textContent = '';
      manual.highlight([]);
      explain.textContent = address > 9999
        ? `例外碼 02：PM1 沒有協定位址 ${address}。參考編號不能直接當成位址填進來。`
        : `例外碼 02：這張表沒有協定位址 ${address}。檢查功能碼對應的表，以及位址的換算。`;
      return;
    }
    const raw = values[0];
    big.textContent = `${raw} × ${want.scale} = ${formatNumber(applyScale(raw, want.scale), want.digits)} ${want.unit}`;
    // Which line of the manual was really read: this is what the wire never tells.
    const hit = fc === 3 ? INT_POINTS.find((p) => p.address === address) : undefined;
    manual.highlight(hit ? [hit.reference] : []);
    if (hit === want) {
      explain.textContent = `讀到的正是手冊上標示的那一列（${hit.reference} ${hit.zh}），和面板一致。`;
      if (want === FREQ) good.freq = true; else good.volt = true;
      paintGoals();
      check();
    } else {
      explain.textContent = `你把它當成「${want.zh}」，但從站給的其實是「${hit?.zh ?? '別的資料'}」${hit ? `（手冊標示的那一列，${hit.reference}）` : ''}。通訊完全正常，沒有任何錯誤訊息。`;
    }
  }

  function paintGoals(): void {
    freqPill.set(good.freq ? '頻率 ✓' : '頻率：尚未讀對', good.freq ? 'ok' : 'muted');
    voltPill.set(good.volt ? '電壓 ✓' : '電壓：尚未讀對', good.volt ? 'ok' : 'muted');
  }

  let acc = 0;
  const loop = createLoop((dt) => {
    acc += dt;
    if (acc >= 1) { tick(acc); acc = 0; paintPanel(); }
  });
  paintPanel();
  onEdit();
  loop.start();

  return {
    destroy() { loop.stop(); clearTimers(); },
    solve() {
      clearTimers();
      good.freq = good.volt = false;
      paintGoals();
      const fill = (p: IntPoint): void => {
        pointF.set(p.reference, { silent: true });
        fcF.set('3', { silent: true });
        addrF.set(String(p.address), { silent: true });
        onEdit();
        explain.textContent = `${p.reference} 是保持暫存器的第 ${p.address + 1} 個，位址從 0 起算，所以填 ${p.address + 1} − 1 = ${p.address}。`;
      };
      fill(VOLT);
      later(800, send);
      later(1700, () => fill(FREQ));
      later(2500, send);
    },
  };
}
