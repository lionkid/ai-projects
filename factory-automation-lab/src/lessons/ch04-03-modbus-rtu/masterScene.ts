import type { LessonContext } from '@/types';
import {
  FUNCTIONS, PowerMeter, RtuBus, TABLES, TemperatureController, VariableFrequencyDrive, buildRequest, buildRtuFrame,
  decodeByDoc, describeRtuEvent, describeRtuFrame, describeStatus, toInt16,
  type ModbusTable, type RegisterDoc, type RtuTransaction, type SimDevice,
} from '@/sim/modbus';
import { bin16, createRng, hex4 } from '@/sim/util';
import {
  button, configPanel, createLoop, dataTable, el, led, logConsole, numberField, selectField, simTitle, statusPill, tabs,
  taskChecker, type Scene,
} from '@/ui';
import { frameView, type FrameViewField, type FrameViewHandle } from '@/ui/frameView';
import { BUS_CONFIG, INSPECT_PROMPTS, courseFields, courseWording, formRequest, type FormFc, type RequestForm } from './logic';
import './lesson.css';

/** Index of the step that shows the guided frame tour. */
const INSPECT_STEP = 2;
/** Wrong picks after which the tour starts over, so that it cannot be clicked through blindly. */
const MAX_MISTAKES = 3;
const TIMEOUT_MS = 500;

const FC_OPTIONS: { value: string; label: string }[] = [
  { value: '1', label: '01 讀線圈' },
  { value: '2', label: '02 讀離散輸入' },
  { value: '3', label: '03 讀保持暫存器' },
  { value: '4', label: '04 讀輸入暫存器' },
  { value: '5', label: '05 寫單一線圈' },
  { value: '6', label: '06 寫單一暫存器' },
];

const TYPE_TEXT: Record<string, string> = {
  bit: '1 位元', bitfield: '16 個位元旗標', ascii: 'ASCII 文字', int16: '有號 16 位元', uint16: '無號 16 位元',
  int32: '有號 32 位元', uint32: '無號 32 位元', float32: '32 位元浮點數',
};

interface Shown { tx: RtuTransaction; unit: number; form: RequestForm }

/**
 * Keep the explanation box of a frame view from shrinking again once a long explanation made it
 * taller. With a mouse, a box that grows and shrinks under the pointer makes the page jump back
 * and forth (the narrower the column, the longer the explanations).
 */
function holdDetailHeight(frame: HTMLElement): () => void {
  const detail = frame.querySelector<HTMLElement>('.fa-frame-detail');
  if (!detail || typeof ResizeObserver === 'undefined') return () => undefined;
  detail.style.boxSizing = 'border-box';
  let max = 0;
  const ro = new ResizeObserver(() => {
    // The exact (fractional) height: a rounded one would resize the box again and loop.
    const h = detail.getBoundingClientRect().height;
    if (h > max + 0.5) { max = h; detail.style.minHeight = `${h}px`; }
  });
  ro.observe(detail);
  return () => ro.disconnect();
}

/** Steps 2–5: a master tool on the demo bus. The learner builds requests from TC1's manual. */
export function masterScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, 'Modbus 主站測試工具', 'ENG1 · 19200 8E1');

  // ---- devices on the bus
  const tc = new TemperatureController({ unitId: 1 });
  tc.slave.store.set('coils', 0, false); // stopped until the learner starts it over the bus
  const pm = new PowerMeter({ unitId: 2 });
  const vfd = new VariableFrequencyDrive({ unitId: 3 });
  const byUnit = new Map<number, { key: string; device: SimDevice }>([
    [1, { key: 'TC1', device: tc }], [2, { key: 'PM1', device: pm }], [3, { key: 'VFD1', device: vfd }],
  ]);
  const bus = new RtuBus({ config: { ...BUS_CONFIG }, rng: createRng(5) });
  for (const { key, device } of byUnit.values()) bus.attach(device.slave, { nodeId: key });

  // ---- TC1 front panel: what the device itself shows, independent of the bus
  const panel = el('div', { class: 'l0403-panel' });
  host.appendChild(panel);
  panel.append(el('span', { class: 'dev' }, 'TC1 溫控器（站號 1）'));
  const pvEl = el('span', { class: 'num' }, '–');
  const svEl = el('span', { class: 'num' }, '–');
  panel.append(el('span', {}, el('span', { class: 'lbl' }, 'PV'), pvEl), el('span', {}, el('span', { class: 'lbl' }, 'SV'), svEl));
  const runLed = led(panel, { label: '運轉', color: 'green' });
  const heatLed = led(panel, { label: '加熱', color: 'amber' });
  const paintPanel = (): void => {
    const pv = `${tc.temperatureC.toFixed(1)} °C`;
    if (pvEl.textContent !== pv) pvEl.textContent = pv;
    const sv = `${tc.setpointC.toFixed(1)} °C`;
    if (svEl.textContent !== sv) svEl.textContent = sv;
    runLed.set(tc.running);
    heatLed.set(tc.heating);
  };

  // ---- manual and event log
  const tabset = tabs(host, [{ id: 'manual', label: 'TC1 通訊手冊' }, { id: 'log', label: '事件時間軸' }]);
  const addressText = (d: RegisterDoc): string => (d.length > 1 ? `${d.address}–${d.address + d.length - 1}` : String(d.address));
  const formatText = (d: RegisterDoc): string => {
    const parts = [TABLES[d.table].zh, TYPE_TEXT[d.type] ?? d.type];
    if (d.scale != null && d.scale !== 1) parts.push(`單位 ${d.scale} ${d.unit ?? ''}`.trim());
    else if (d.unit) parts.push(d.unit);
    return parts.join(' · ');
  };
  dataTable<RegisterDoc>(tabset.panels.manual, {
    compact: true, maxHeight: 236,
    rowKey: (d) => `${d.table}-${d.address}`,
    columns: [
      { key: 'ref', label: '參考編號', mono: true, render: (d) => d.reference },
      { key: 'addr', label: '位址', mono: true, render: (d) => addressText(d) },
      { key: 'name', label: '名稱／資料表／格式', render: (d) => el('span', {}, d.zh, el('span', { class: 'l0403-cell-sub' }, formatText(d))) },
      { key: 'access', label: '存取', align: 'center', render: (d) => el('span', { class: 'l0403-nowrap' }, d.access === 'RW' ? '讀寫' : '唯讀') },
    ],
    rows: tc.registers,
  });
  tabset.panels.manual.appendChild(el('p', { class: 'l0403-manual-note' },
    '表格可以往下捲，線圈與離散輸入在後面。請求裡填的是「位址」（從 0 算起）；「參考編號」是手冊常見的另一種寫法，下一課會說明。'));
  const log = logConsole(tabset.panels.log, { title: '最近一次請求的經過', height: 190, placeholder: '送出請求後，這裡會列出匯流排上發生的每一件事。' });

  // ---- request form
  const form = configPanel(host, { title: '請求設定', compact: true });
  const unitF = numberField(form.body, { label: '站號', value: 1, min: 0, max: 247, integer: true });
  const fcF = selectField(form.body, { label: '功能碼', options: FC_OPTIONS, value: '3', onChange: () => onFormChange() });
  const addrF = numberField(form.body, { label: '位址', value: 100, min: 0, max: 65535, integer: true });
  const qtyF = numberField(form.body, { label: '數量', value: 3, min: 1, max: 2000, integer: true });
  const valF = numberField(form.body, { label: '寫入值', value: 0, min: -32768, max: 65535, integer: true });
  const coilF = selectField(form.body, {
    label: '狀態', value: 'on', onChange: () => onFormChange(),
    options: [{ value: 'on', label: 'ON（FF 00）' }, { value: 'off', label: 'OFF（00 00）' }],
  });
  form.body.classList.add('l0403-form');
  // The option texts are longer than one narrow column.
  for (const f of [fcF, coilF]) f.el.classList.add('wide');
  const numberFields = [unitF, addrF, qtyF, valF];
  // Number fields report a change only on commit; the request preview should follow every keystroke.
  for (const f of numberFields) {
    f.input.addEventListener('input', () => onFormChange());
    f.input.addEventListener('change', () => onFormChange());
  }
  const sendBtn = button(form.footer, { label: '送出請求', variant: 'primary', onClick: () => send() });

  // ---- guided tour (step 3 only)
  const guideHead = el('div', { class: 'head' });
  const guideAsk = el('div', {});
  const guideFb = el('div', { class: 'fb' });
  const guideBox = el('div', { class: 'l0403-guide' }, guideHead, guideAsk, guideFb);
  host.appendChild(guideBox);

  // ---- frames and result
  let reqFields: FrameViewField[] = [];
  let rspFields: FrameViewField[] = [];
  let rspSel: string | null = null;
  const reqView = frameView(host, { title: '請求（主站 → 從站）', bytes: [], fields: [] });
  const resultRow = el('div', { class: 'l0403-result' });
  host.appendChild(resultRow);
  const pill = statusPill(resultRow, { text: '尚未送出', tone: 'muted' });
  const timing = el('span', { class: 'mono' }, '');
  resultRow.appendChild(timing);
  const rspView = frameView(host, {
    title: '回應（從站 → 主站）', bytes: [], fields: [], emptyText: '（尚未送出請求）',
    onSelect: (f) => { rspSel = f?.key ?? null; paintExplain(); check(); },
  });
  const releaseFrames = [holdDetailHeight(reqView.el), holdDetailHeight(rspView.el)];
  const explainEl = el('p', { class: 'l0403-explain muted' });
  host.appendChild(explainEl);

  // ---- state
  let shown: Shown | null = null;
  let stepIndex = ctx.currentStep;
  let guideIndex = 0;
  let mistakes = 0;
  let guideDone = false;
  /** Lowest temperature since TC1 was switched to run; null while stopped. */
  let runBase: number | null = null;
  const timers: number[] = [];
  const later = (ms: number, fn: () => void): void => { timers.push(window.setTimeout(fn, ms)); };
  const clearTimers = (): void => { timers.forEach((t) => window.clearTimeout(t)); timers.length = 0; };

  const check = taskChecker(ctx, {
    'read-pv': () => !!shown && shown.tx.status === 'ok' && shown.unit === 1 && shown.form.fc === 4 && shown.form.address === 0 && rspSel === 'reg0',
    'inspect-frame': () => guideDone,
    'write-sv': () => tc.slave.store.get('holdingRegisters', 0) === 450,
    'start-run': () => tc.running && runBase !== null && tc.temperatureC >= runBase + 0.5,
    'trigger-exception': () => !!shown && shown.tx.status === 'exception' && shown.tx.exceptionCode === 2 && shown.unit === 1 && rspSel === 'exceptionCode',
  });

  // ---- form handling
  function readForm(): { unit: number; form: RequestForm } | null {
    const fc = Number(fcF.value) as FormFc;
    if (!unitF.valid || !addrF.valid) return null;
    if (fc <= 4 && !qtyF.valid) return null;
    if (fc === 6 && !valF.valid) return null;
    return { unit: unitF.value, form: { fc, address: addrF.value, quantity: qtyF.value, value: valF.value, coil: coilF.value === 'on' } };
  }

  function paintFormFields(): void {
    const fc = Number(fcF.value);
    qtyF.el.style.display = fc <= 4 ? '' : 'none';
    valF.el.style.display = fc === 6 ? '' : 'none';
    coilF.el.style.display = fc === 5 ? '' : 'none';
  }

  /** The form changed: refresh the request preview; a response on screen no longer belongs to it. */
  function onFormChange(): void {
    paintFormFields();
    const f = readForm();
    sendBtn.disabled = !f;
    if (f) {
      const frame = buildRtuFrame(f.unit, buildRequest(formRequest(f.form)));
      reqFields = courseFields(describeRtuFrame(frame, 'request'));
      reqView.set(frame, reqFields);
    } else {
      reqFields = [];
      reqView.clear('（請先修正上面標紅的欄位）');
    }
    if (shown) {
      shown = null;
      rspSel = null;
      rspFields = [];
      rspView.clear('（請求已經修改，按「送出請求」）');
      pill.set('尚未送出', 'muted');
      timing.textContent = '';
    }
    paintExplain();
  }

  function send(): void {
    const f = readForm();
    if (!f) return;
    const pdu = buildRequest(formRequest(f.form));
    const tx = bus.transact(f.unit, pdu, { timeoutMs: TIMEOUT_MS });
    shown = { tx, unit: f.unit, form: f.form };
    rspSel = null;
    rspView.highlight(null);
    if (tx.response) {
      rspFields = courseFields(describeRtuFrame(tx.response.bytes, 'response', { requestPdu: pdu }));
      rspView.set(tx.response.bytes, rspFields);
    } else {
      rspFields = [];
      rspView.clear(tx.status === 'broadcast' ? '（廣播：沒有任何從站回應）' : `（逾時：等了 ${TIMEOUT_MS} ms，沒有收到任何位元組）`);
    }
    const st = describeStatus(tx.status, tx.exceptionCode);
    pill.set(courseWording(st.title), tx.status === 'ok' ? 'ok' : tx.status === 'exception' ? 'warn' : tx.status === 'broadcast' ? 'accent' : 'danger');
    const wait = tx.totalMs - tx.requestMs - (tx.responseMs ?? 0);
    timing.textContent = tx.response
      ? `請求 ${tx.requestMs.toFixed(1)} + 等待 ${wait.toFixed(1)} + 回應 ${(tx.responseMs ?? 0).toFixed(1)} = ${tx.totalMs.toFixed(1)} ms`
      : `請求 ${tx.requestMs.toFixed(1)} ms，之後沒有回應`;
    log.clear();
    for (const ev of tx.events) {
      const level = ev.type === 'request' ? 'tx' : ev.type === 'response' || ev.type === 'master-rx' ? 'rx' : ev.type === 'timeout' ? 'warn' : 'info';
      log.log(courseWording(describeRtuEvent(ev)), { level, t: `${ev.tMs.toFixed(2)} ms` });
    }
    paintExplain();
    paintPanel();
    check();
  }

  // ---- explanation under the response
  function docAt(unit: number, table: ModbusTable, address: number): RegisterDoc | undefined {
    return byUnit.get(unit)?.device.registers.find((d) => d.table === table && address >= d.address && address < d.address + d.length);
  }

  /** What the manual says about one register value. */
  function interpret(unit: number, table: ModbusTable, address: number, raw: number): string {
    const where = `${TABLES[table].zh}位址 ${address}`;
    const d = docAt(unit, table, address);
    if (!d) return `${where}：手冊上查不到這個位址。`;
    if (d.type === 'ascii') {
      const chars = String.fromCharCode((raw >> 8) & 0xff, raw & 0xff).replace(/[^\x20-\x7e]/g, '·');
      return `${where} 是「${d.zh}」的一部分：0x${hex4(raw)} 是兩個 ASCII 字元「${chars}」。`;
    }
    if (d.length > 1) return `${where} 是「${d.zh}」的一半：這筆資料是 32 位元，要把兩個暫存器合起來看（下一課的主題）。`;
    if (d.type === 'bitfield') return `${where} 是「${d.zh}」：${bin16(raw)}。${d.note ?? ''}`;
    if (d.type === 'bit') return `${where} 是「${d.zh}」：${raw ? 'ON' : 'OFF'}。`;
    const value = decodeByDoc(d, [raw]);
    const count = d.type === 'int16' ? toInt16(raw) : raw;
    if (typeof value !== 'number') return `${where} 是「${d.zh}」。`;
    if (d.scale != null && d.scale !== 1) {
      const digits = Math.max(0, Math.round(-Math.log10(d.scale)));
      return `${where} 是「${d.zh}」，單位 ${d.scale} ${d.unit ?? ''}：${count} × ${d.scale} = ${value.toFixed(digits)} ${d.unit ?? ''}`.trim();
    }
    return `${where} 是「${d.zh}」：${count} ${d.unit ?? ''}`.trim();
  }

  function paintExplain(): void {
    const set = (text: string, muted = false): void => { explainEl.textContent = text; explainEl.className = `l0403-explain${muted ? ' muted' : ''}`; };
    if (!shown) { set('填好請求後按「送出請求」。點訊框上的欄位，可以看每個位元組的意義。', true); return; }
    const { tx, unit, form: f } = shown;
    const name = byUnit.get(unit)?.key ?? `站號 ${unit}`;
    const table = FUNCTIONS[f.fc].table;
    if (tx.status === 'exception') {
      // Say what the manual says about this table instead of repeating the note of the frame field.
      let why = '';
      if (tx.exceptionCode === 2) {
        const defined = (byUnit.get(unit)?.device.registers ?? []).filter((d) => d.table === table).map(addressText);
        why = defined.length ? `對照手冊：這台設備的${TABLES[table].zh}只定義了位址 ${defined.join('、')}。` : `對照手冊：這台設備沒有${TABLES[table].zh}。`;
      } else if (tx.exceptionCode === 1) {
        why = `這台設備不支援功能碼 ${String(f.fc).padStart(2, '0')}。`;
      } else if (tx.exceptionCode === 3) {
        why = '請求裡的數值不被接受：檢查數量有沒有超過上限、寫入值有沒有超出手冊的範圍。';
      }
      set(`${name} 收到了請求，但拒絕執行：通訊本身是正常的。${why}${rspSel === 'exceptionCode' ? '' : ' 點回應裡的例外碼欄位看說明。'}`);
      return;
    }
    if (tx.status !== 'ok') {
      const st = describeStatus(tx.status, tx.exceptionCode);
      set(courseWording(`${st.text}${st.hints[0] ? ` ${st.hints[0]}` : ''}`));
      return;
    }
    const parsed = tx.response?.parsed;
    if (parsed?.kind === 'registers') {
      const m = /^reg(\d+)$/.exec(rspSel ?? '');
      if (m && Number(m[1]) < parsed.values.length) {
        const i = Number(m[1]);
        set(`手冊對照：${interpret(unit, table, f.address + i, parsed.values[i])}`);
      } else {
        set(`${name} 回了 ${parsed.values.length} 個${TABLES[table].zh}。點回應裡的資料欄位，對照手冊看它代表什麼。`);
      }
    } else if (parsed?.kind === 'bits') {
      const items = parsed.values.slice(0, f.quantity).map((on, i) => {
        const d = docAt(unit, table, f.address + i);
        return `位址 ${f.address + i}${d ? `（${d.zh}）` : ''} = ${on ? 'ON' : 'OFF'}`;
      });
      set(`${name} 的${TABLES[table].zh}：${items.slice(0, 4).join('、')}${items.length > 4 ? '……' : ''}`);
    } else if (parsed?.kind === 'write-register') {
      set(`寫入成功：回應和請求一模一樣。${interpret(unit, table, parsed.address, parsed.value)}`);
    } else if (parsed?.kind === 'write-coil') {
      set(`寫入成功：回應和請求一模一樣。${interpret(unit, table, parsed.address, parsed.value ? 1 : 0)}`);
    } else {
      set(`${name} 回應了。`);
    }
  }

  // ---- guided tour
  function paintGuide(): void {
    guideBox.style.display = stepIndex === INSPECT_STEP ? '' : 'none';
    if (guideDone) {
      guideHead.textContent = '欄位導覽：完成 ✓';
      guideAsk.textContent = '五個欄位都找到了。你可以繼續點其他欄位，看看每個位元組的說明。';
      return;
    }
    const p = INSPECT_PROMPTS[guideIndex];
    guideHead.textContent = `欄位導覽 ${guideIndex + 1}／${INSPECT_PROMPTS.length}`;
    guideAsk.textContent = `在「${p.frame === 'request' ? '請求' : '回應'}」訊框上點出：${p.ask}`;
  }
  const feedback = (text: string, tone: 'ok' | 'bad' | '' = ''): void => { guideFb.textContent = text; guideFb.className = `fb ${tone}`.trim(); };

  /** The learner pointed at a field of a frame (mouse, touch or keyboard). */
  function onPick(frame: 'request' | 'response', key: string): void {
    if (stepIndex !== INSPECT_STEP || guideDone) return;
    if (!shown || shown.tx.status !== 'ok' || shown.form.fc > 4) {
      feedback('先送出一個成功的「讀取」請求（功能碼 01–04），等回應出現後再開始。', 'bad');
      return;
    }
    const p = INSPECT_PROMPTS[guideIndex];
    if (frame === p.frame && p.keys.includes(key)) {
      guideIndex++;
      if (guideIndex >= INSPECT_PROMPTS.length) guideDone = true;
      feedback(`✓ ${p.right}`, 'ok');
    } else {
      mistakes++;
      const label = (frame === 'request' ? reqFields : rspFields).find((x) => x.key === key)?.label ?? '這個欄位';
      const wrongFrame = frame !== p.frame ? `這一題要在「${p.frame === 'request' ? '請求' : '回應'}」訊框上找。` : '';
      if (mistakes >= MAX_MISTAKES) {
        mistakes = 0;
        guideIndex = 0;
        feedback(`✗ 這是「${label}」。已經點錯 ${MAX_MISTAKES} 次，導覽從第 1 題重新開始：先讀題目，再點欄位。`, 'bad');
      } else {
        feedback(`✗ 這是「${label}」，不是題目要找的欄位。${wrongFrame}`, 'bad');
      }
    }
    paintGuide();
    check();
  }
  const watchPicks = (view: FrameViewHandle, frame: 'request' | 'response'): void => {
    const pick = (ev: Event): void => {
      const key = (ev.target as Element | null)?.closest?.('.fa-frame-group')?.getAttribute('data-key');
      if (key) onPick(frame, key);
    };
    view.el.addEventListener('click', pick);
    view.el.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') pick(ev); });
  };
  watchPicks(reqView, 'request');
  watchPicks(rspView, 'response');

  // ---- demonstrations for 看解答
  /** Click a frame field the way the learner would. */
  const clickField = (view: FrameViewHandle, key: string): void => {
    view.highlight(null);
    view.el.querySelector<HTMLElement>(`.fa-frame-group[data-key="${key}"]`)?.click();
  };
  const fill = (unit: number, f: Partial<RequestForm> & { fc: FormFc }): void => {
    unitF.set(unit, { silent: true });
    fcF.set(String(f.fc), { silent: true });
    addrF.set(f.address ?? 0, { silent: true });
    if (f.quantity != null) qtyF.set(f.quantity, { silent: true });
    if (f.value != null) valF.set(f.value, { silent: true });
    if (f.coil != null) coilF.set(f.coil ? 'on' : 'off', { silent: true });
    onFormChange();
  };

  function solve(taskId: string): void {
    clearTimers();
    switch (taskId) {
      case 'read-pv':
        fill(1, { fc: 4, address: 0, quantity: 1 });
        later(500, send);
        later(1100, () => clickField(rspView, 'reg0'));
        break;
      case 'inspect-frame':
        guideIndex = 0; mistakes = 0; guideDone = false;
        feedback('');
        paintGuide();
        fill(1, { fc: 4, address: 0, quantity: 1 });
        later(400, send);
        INSPECT_PROMPTS.forEach((p, i) => later(1000 + i * 800, () => clickField(p.frame === 'request' ? reqView : rspView, p.keys[0])));
        break;
      case 'write-sv':
        fill(1, { fc: 6, address: 0, value: 450 });
        later(500, send);
        break;
      case 'start-run': {
        // Start from a stopped, cold controller so that the heating is visible whatever happened before.
        tc.slave.store.set('coils', 0, false);
        tc.temperatureC = tc.ambientC;
        runBase = null;
        let at = 0;
        if (tc.setpointC < tc.ambientC + 5) {
          fill(1, { fc: 6, address: 0, value: 450 });
          later(500, send);
          at = 1100;
        }
        later(at, () => fill(1, { fc: 5, address: 0, coil: true }));
        later(at + 500, send);
        break;
      }
      case 'trigger-exception':
        fill(1, { fc: 3, address: 50, quantity: 1 });
        later(500, send);
        later(1100, () => clickField(rspView, 'exceptionCode'));
        break;
    }
  }

  const loop = createLoop((dt) => {
    tc.tick(dt); pm.tick(dt); vfd.tick(dt);
    if (!tc.running) runBase = null;
    else runBase = runBase === null ? tc.temperatureC : Math.min(runBase, tc.temperatureC);
    paintPanel();
    check();
  });

  onFormChange();
  paintGuide();
  paintPanel();
  loop.start();

  return {
    destroy() { loop.stop(); clearTimers(); releaseFrames.forEach((off) => off()); },
    solve,
    onStep(i) { stepIndex = i; paintGuide(); },
  };
}
