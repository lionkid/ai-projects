import type { LessonContext } from '@/types';
import { VFD_CONTROL, VFD_FAULT, buildRequest } from '@/sim/modbus';
import { hex4 } from '@/sim/util';
import {
  button, configPanel, createLoop, dataTable, el, selectField, simTitle, taskChecker, type Scene,
} from '@/ui';
import { createPlant, readRegisters, runDrive, statusFacts, type StatusAnswers } from './logic';
import './lesson.css';

const UNIT = 3;
const STATUS_ADDRESS = 0x2100;
const BIT_DOC: { bit: number; zero: string; one: string }[] = [
  { bit: 0, zero: '停止', one: '運轉中' },
  { bit: 1, zero: '正轉', one: '反轉' },
  { bit: 2, zero: '尚未到達命令頻率', one: '已到達命令頻率' },
  { bit: 3, zero: '無故障', one: '故障' },
];
const ASK = { value: '', label: '請選擇' };

/** Step 4: the status word of VFD1, bit by bit. */
export function bitsScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, 'VFD1 的狀態字', '站號 3 · 每 0.5 秒讀取一次');
  const { vfd, bus } = createPlant();
  runDrive(vfd);
  let word = 0;
  let selected = 0;

  const head = el('div', { class: 'l0404-result' });
  host.appendChild(head);
  const wordEl = el('span', { class: 'l0404-big' });
  head.append(el('span', { class: 'lbl' }, '位址 0x2100 ='), wordEl);

  const grid = el('div', { class: 'l0404-bits' });
  host.appendChild(grid);
  const cells = Array.from({ length: 16 }, (_, i) => 15 - i).map((bit) => {
    const val = el('b', {}, '0');
    const cell = el('button', { type: 'button', class: 'l0404-bit', 'data-bit': bit, onClick: () => { selected = bit; paint(); } }, el('small', {}, String(bit)), val);
    grid.appendChild(cell);
    return { bit, val, cell };
  });
  const maskEl = el('p', { class: 'l0404-explain mono' });
  host.appendChild(maskEl);

  host.appendChild(el('div', { class: 'l0404-cap' }, 'VFD1 通訊手冊（節錄）：狀態字，保持暫存器 0x2100，唯讀（這份手冊直接寫 0 起算的十六進位位址）'));
  dataTable(host, {
    compact: true, rows: BIT_DOC,
    columns: [{ key: 'bit', label: '位元', mono: true, render: (r) => `bit ${r.bit}` }, { key: 'zero', label: '0 代表' }, { key: 'one', label: '1 代表' }],
  });

  const form = configPanel(host, { title: '你的判讀：VFD1 現在的狀態', compact: true });
  const runF = selectField(form.body, { label: '運轉', value: '', onChange: () => clearFeedback(), options: [ASK, { value: 'off', label: '停止' }, { value: 'on', label: '運轉中' }] });
  const dirF = selectField(form.body, { label: '方向', value: '', onChange: () => clearFeedback(), options: [ASK, { value: 'reverse', label: '反轉' }, { value: 'forward', label: '正轉' }] });
  const faultF = selectField(form.body, { label: '故障', value: '', onChange: () => clearFeedback(), options: [ASK, { value: 'yes', label: '有故障' }, { value: 'no', label: '無故障' }] });
  button(form.footer, { label: '確認判讀', variant: 'primary', onClick: () => submit() });
  const feedback = el('p', { class: 'l0404-explain', role: 'status' });
  host.appendChild(feedback);

  // Operating the drive over the bus, to watch the bits move.
  const ops = el('div', { class: 'l0404-ops' }, el('span', { class: 'lbl' }, '改變變頻器狀態'));
  host.appendChild(ops);
  const control = (v: number): void => { bus.transact(UNIT, buildRequest({ fc: 6, address: 0x2000, value: v })); poll(); };
  button(ops, { label: '正轉', small: true, onClick: () => control(VFD_CONTROL.RUN) });
  button(ops, { label: '反轉', small: true, onClick: () => control(VFD_CONTROL.RUN | VFD_CONTROL.REVERSE) });
  button(ops, { label: '停止', small: true, onClick: () => control(0) });
  button(ops, { label: '製造過電流故障', small: true, onClick: () => { vfd.trip(VFD_FAULT.OVERCURRENT); poll(); } });
  button(ops, { label: '故障復歸', small: true, onClick: () => control(VFD_CONTROL.FAULT_RESET) });

  let confirmed = false;
  const check = taskChecker(ctx, { 'read-status-bits': () => confirmed });
  const timers: number[] = [];
  const later = (ms: number, fn: () => void): void => { timers.push(window.setTimeout(fn, ms)); };
  const clearTimers = (): void => { timers.forEach((t) => window.clearTimeout(t)); timers.length = 0; };
  const clearFeedback = (): void => { feedback.textContent = ''; };

  function paint(): void {
    wordEl.textContent = `0x${hex4(word)}（十進位 ${word}）`;
    for (const c of cells) {
      const on = ((word >> c.bit) & 1) === 1;
      c.val.textContent = on ? '1' : '0';
      c.cell.className = `l0404-bit${on ? ' on' : ''}${c.bit === selected ? ' sel' : ''}`;
      c.cell.setAttribute('aria-label', `bit ${c.bit} = ${on ? 1 : 0}`);
    }
    maskEl.textContent = `取出 bit ${selected}：(0x${hex4(word)} >> ${selected}) & 1 = ${(word >> selected) & 1}`;
  }
  function poll(): void {
    const { values } = readRegisters(bus, UNIT, 3, STATUS_ADDRESS, 1);
    if (!values || values[0] === word) return;
    // Direction, run or fault changed: an old answer no longer describes the drive.
    if ((values[0] ^ word) & 0x000b) clearFeedback();
    word = values[0];
    paint();
  }

  function submit(): void {
    poll();
    const answer: StatusAnswers = { run: runF.value, dir: dirF.value, fault: faultF.value };
    if (!answer.run || !answer.dir || !answer.fault) { feedback.textContent = '三個欄位都要選。'; return; }
    const facts = statusFacts(word);
    const wrong = [
      answer.run !== facts.run ? '運轉（bit 0）' : '', answer.dir !== facts.dir ? '方向（bit 1）' : '', answer.fault !== facts.fault ? '故障（bit 3）' : '',
    ].filter(Boolean);
    if (wrong.length) { feedback.textContent = `✗ 有 ${wrong.length} 項和狀態字不符。位元編號從最右邊的 bit 0 算起，再對一次手冊。`; return; }
    feedback.textContent = `✓ 三項都對。0x${hex4(word)}：bit 0 = ${word & 1}、bit 1 = ${(word >> 1) & 1}、bit 3 = ${(word >> 3) & 1}。`;
    if (facts.run === 'on' && facts.dir === 'forward' && facts.fault === 'no') confirmed = true;
    else feedback.textContent += ' 任務要判讀的是正常運轉中的狀態：把變頻器恢復成一開始的樣子再試一次。';
    check();
  }

  let acc = 0;
  const loop = createLoop((dt) => {
    vfd.tick(dt);
    acc += dt;
    if (acc >= 0.5) { acc = 0; poll(); }
  });
  poll();
  paint();
  loop.start();

  return {
    destroy() { loop.stop(); clearTimers(); },
    solve() {
      clearTimers();
      confirmed = false;
      control(VFD_CONTROL.FAULT_RESET);
      runDrive(vfd);
      poll();
      for (const f of [runF, dirF, faultF]) f.set('', { silent: true });
      const show = (at: number, bit: number, fn: () => void, text: string): void => later(at, () => { selected = bit; paint(); fn(); feedback.textContent = text; });
      show(300, 0, () => runF.set('on', { silent: true }), 'bit 0 = 1 → 運轉中');
      show(1100, 1, () => dirF.set('forward', { silent: true }), 'bit 1 = 0 → 正轉');
      show(1900, 3, () => faultF.set('no', { silent: true }), 'bit 3 = 0 → 無故障');
      later(2700, submit);
    },
  };
}
