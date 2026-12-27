import type { LessonContext } from '@/types';
import { describeStatus, readDocValue, registerCount, type RegisterDoc, type SimDevice } from '@/sim/modbus';
import {
  configPanel, createLoop, dataTable, el, selectField, simTitle, statusPill, taskChecker, textField, type Scene,
} from '@/ui';
import {
  ORDER_OPTIONS, SCALE_OPTIONS, TYPE_OPTIONS, courseWording, createPlant, decodeWith, diagnose, emptyDraft, formatNumber,
  is32, parseAddress, parseUnit, readRegisters, resolveTag, signednessDiffers, type NumType, type TagDraft,
} from './logic';
import './lesson.css';

/** Consecutive polls that must agree with the device before a tag counts as right. */
const STABLE_POLLS = 2;
/** Step index of the task; later steps start from a finished table. */
const BUILD_STEP = 4;

interface TagRow {
  id: string; name: string; zh: string; unit: string; digits: number;
  device: SimDevice; doc: RegisterDoc; solution: TagDraft;
  draft: TagDraft; streak: number; message: string;
  valueEl: HTMLElement; panelEl: HTMLElement; pill: ReturnType<typeof statusPill>; card: HTMLElement;
}

const ASK = { value: '' as const, label: '請選擇' };
const DIAGNOSIS = {
  match: '和設備面板一致。',
  sign: '面板是負的、讀值卻是正的：檢查有號／無號。',
  scale: '數字對、小數點不對：檢查比例。',
  'type-order': '值很離譜：檢查型別與字組順序；如果都確認過，再看位址。',
  'other-point': '值看起來合理，卻不是這個點：可能讀到別的量，檢查站號、資料表與位址，也確認型別的位元數。',
};

/** Steps 5–7: a SCADA tag table polled over the bus and compared with the device panels. */
export function tagsScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, 'SCADA1 的點位表', '每秒更新');
  const { tc, pm, bus, tick } = createPlant();
  const doc = (d: SimDevice, table: RegisterDoc['table'], address: number): RegisterDoc => d.registers.find((r) => r.table === table && r.address === address)!;

  const grid = el('div', { class: 'l0404-tags' });
  host.appendChild(grid);
  const make = (id: string, name: string, zh: string, unit: string, digits: number, device: SimDevice, address: number, solution: TagDraft): TagRow => {
    const valueEl = el('span', { class: 'l0404-big' }, '—');
    const panelEl = el('span', { class: 'mono' }, '');
    const foot = el('span', {});
    const card = el('button', { type: 'button', class: 'l0404-tag', 'data-tag': id, onClick: () => select(id) },
      el('span', { class: 'mono name' }, name), el('span', { class: 'lbl' }, zh), valueEl, el('span', { class: 'lbl' }, '面板 ', panelEl), foot);
    grid.appendChild(card);
    return {
      id, name, zh, unit, digits, device, doc: doc(device, 'inputRegisters', address), solution, draft: emptyDraft(),
      streak: 0, message: '', valueEl, panelEl, pill: statusPill(foot, { text: '未設定' }), card,
    };
  };
  const rows: TagRow[] = [
    make('voltage', 'PM1_Voltage', 'PM1 電壓', 'V', 1, pm, 0, { unit: '2', fc: '4', address: '0', type: 'float32', order: 'CDAB', scale: '1' }),
    make('energy', 'PM1_Energy', 'PM1 累積電能', 'kWh', 2, pm, 10, { unit: '2', fc: '4', address: '10', type: 'uint32', order: 'CDAB', scale: '0.01' }),
    make('pv', 'TC1_PV', 'TC1 現在溫度', '°C', 1, tc, 0, { unit: '1', fc: '4', address: '0', type: 'int16', order: '', scale: '0.1' }),
  ];
  let current = rows[0];

  const form = configPanel(host, { title: '標籤設定', compact: true });
  const formName = el('span', { class: 'l0404-explain' });
  const edit = (patch: Partial<TagDraft>): void => { Object.assign(current.draft, patch); current.streak = 0; pollRow(current); paintForm(); };
  const addrCheck = (v: string): string | null => (v === '' || parseAddress(v) !== null ? null : '0–65535，或 0x…');
  const unitCheck = (v: string): string | null => (v === '' || parseUnit(v) !== null ? null : '1–247');
  const unitF = textField(form.body, { label: '站號', value: '', mono: true, width: '7ch', validate: unitCheck, onInput: (v) => edit({ unit: v }) });
  const fcF = selectField<TagDraft['fc']>(form.body, {
    label: '資料表', value: '', onChange: (v) => edit({ fc: v }),
    options: [ASK, { value: '3', label: '保持（FC 03）' }, { value: '4', label: '輸入（FC 04）' }],
  });
  const addrF = textField(form.body, { label: '協定位址', value: '', mono: true, width: '9ch', validate: addrCheck, onInput: (v) => edit({ address: v }) });
  const typeF = selectField<TagDraft['type']>(form.body, { label: '資料型別', value: '', options: [ASK, ...TYPE_OPTIONS.map((o) => ({ ...o, label: o.value }))], onChange: (v) => edit({ type: v }) });
  const orderF = selectField<TagDraft['order']>(form.body, { label: '字組順序', value: '', options: [ASK, ...ORDER_OPTIONS.map((o) => ({ ...o, label: o.value }))], onChange: (v) => edit({ order: v }) });
  const scaleF = selectField(form.body, { label: '比例', value: '', options: [ASK, ...SCALE_OPTIONS], onChange: (v) => edit({ scale: v }) });
  form.footer.appendChild(formName);

  host.appendChild(el('div', { class: 'l0404-cap' }, '通訊手冊（節錄）'));
  interface ManualRow { dev: string; ref: string; name: string; format: string }
  const typeText: Partial<Record<string, string>> = { float32: '32 位元浮點數', uint32: '無號 32 位元', int16: '有號 16 位元', uint16: '無號 16 位元' };
  const manualRows = [['TC1', tc] as const, ['PM1', pm] as const].flatMap(([dev, device]) => device.registers
    .filter((r) => (r.table === 'inputRegisters' && r.type !== 'bitfield') || (dev === 'TC1' && r.table === 'holdingRegisters' && r.address === 0))
    .map((r): ManualRow => ({
      dev: `${dev}（站號 ${dev === 'TC1' ? 1 : 2}）`, ref: r.reference, name: r.zh,
      format: `${typeText[r.type] ?? r.type}${r.scale && r.scale !== 1 ? `，單位 ${r.scale} ${r.unit}` : r.unit ? `，${r.unit}` : ''}`,
    })));
  dataTable<ManualRow>(host, {
    compact: true, maxHeight: 230, rows: manualRows,
    columns: [{ key: 'dev', label: '設備' }, { key: 'ref', label: '參考編號', mono: true }, { key: 'name', label: '名稱' }, { key: 'format', label: '格式' }],
  });
  host.appendChild(el('p', { class: 'l0404-explain' }, 'PM1 的 32 位元資料都是低位字組在前（CDAB），也就是第 3 步驗證出來的結果。'));

  /** Opened directly at step 6 or 7: the table is a given example and must not complete the task. */
  let example = ctx.currentStep > BUILD_STEP;
  if (example) for (const r of rows) r.draft = { ...r.solution };
  const check = taskChecker(ctx, { 'build-tag-table': () => !example && rows.every((r) => r.streak >= STABLE_POLLS) });
  const timers: number[] = [];
  const later = (ms: number, fn: () => void): void => { timers.push(window.setTimeout(fn, ms)); };
  const clearTimers = (): void => { timers.forEach((t) => window.clearTimeout(t)); timers.length = 0; };

  /** Poll one tag over the bus and compare it with what the device itself shows at this moment. */
  function pollRow(r: TagRow): void {
    const truth = readDocValue(r.device, r.doc) as number;
    r.panelEl.textContent = `${formatNumber(truth, r.digits)} ${r.unit}`;
    const tag = resolveTag(r.draft);
    if (!tag) {
      r.streak = 0;
      r.valueEl.textContent = '—';
      r.pill.set('未設定', 'muted');
      r.message = r.draft.unit !== '' && parseUnit(r.draft.unit) === null
        ? '站號要在 1–247 之間。' : '把所有欄位填完，SCADA1 就會開始讀取。';
      return;
    }
    const { tx, values } = readRegisters(bus, tag.unit, tag.fc, tag.address, registerCount(tag.type));
    const value = values ? decodeWith(values, tag) : null;
    if (value === null) {
      const st = describeStatus(tx.status, tx.exceptionCode);
      r.streak = 0;
      r.valueEl.textContent = '—';
      r.pill.set(tx.status === 'timeout' ? '逾時' : `例外碼 0${tx.exceptionCode ?? '?'}`, 'danger');
      r.message = tx.status === 'timeout' ? '沒有設備回應：檢查站號。' : `${courseWording(st.title)}：檢查資料表與位址（參考編號要換算成 0 起算的位址）。`;
      return;
    }
    // Half of the last digit on the panel: what the learner sees as equal is equal.
    const verdict = diagnose(value, truth, 0.5 * 10 ** -r.digits);
    if (verdict === 'match' && signednessDiffers(tag.type, r.doc.type)) {
      r.streak = 0;
      r.valueEl.textContent = `${formatNumber(value, r.digits)} ${r.unit}`;
      r.pill.set('只是碰巧一致', 'warn');
      r.message = '現在的值剛好一樣，但有號／無號和手冊不同：遇到負數或很大的值就會讀錯。';
      return;
    }
    r.streak = verdict === 'match' ? r.streak + 1 : 0;
    r.valueEl.textContent = `${formatNumber(value, r.digits)} ${r.unit}`;
    r.pill.set(verdict === 'match' ? '與面板一致' : '與面板不符', verdict === 'match' ? 'ok' : 'warn');
    r.message = DIAGNOSIS[verdict];
  }

  function paintForm(): void {
    orderF.disabled = !!current.draft.type && !is32(current.draft.type as NumType);
    formName.textContent = `${current.name}：${current.message}`;
    for (const r of rows) {
      r.card.classList.toggle('sel', r === current);
      r.card.setAttribute('aria-pressed', String(r === current));
    }
  }
  function loadForm(): void {
    const d = current.draft;
    unitF.set(d.unit, { silent: true });
    fcF.set(d.fc, { silent: true });
    addrF.set(d.address, { silent: true });
    typeF.set(d.type, { silent: true });
    orderF.set(d.order, { silent: true });
    scaleF.set(d.scale, { silent: true });
    paintForm();
  }
  function select(id: string): void { current = rows.find((r) => r.id === id) ?? current; loadForm(); }
  function pollAll(): void { rows.forEach(pollRow); paintForm(); check(); }

  let acc = 0;
  const loop = createLoop((dt) => {
    acc += dt;
    if (acc >= 1) { tick(acc); acc = 0; pollAll(); }
  });
  pollAll();
  loadForm();
  loop.start();

  return {
    destroy() { loop.stop(); clearTimers(); },
    solve() {
      clearTimers();
      example = false;
      for (const r of rows) { r.draft = emptyDraft(); pollRow(r); }
      select('voltage');
      rows.forEach((r, i) => later(400 + i * 800, () => {
        select(r.id);
        r.draft = { ...r.solution };
        pollRow(r);
        loadForm();
        formName.textContent = `${r.name}：${r.doc.reference} → 輸入暫存器位址 ${r.solution.address}，型別與比例照手冊填。`;
      }));
    },
    onStep(i) {
      if (i > BUILD_STEP) {
        // Step 5 was skipped: steps 6 and 7 need a finished table to work with.
        const untouched = !timers.length && rows.every((r) => Object.values(r.draft).every((v) => v === ''));
        if (example || !untouched) return;
        example = true;
        for (const r of rows) r.draft = { ...r.solution };
      } else {
        if (!example) return;
        example = false;
        for (const r of rows) r.draft = emptyDraft();
      }
      pollAll();
      loadForm();
    },
  };
}
