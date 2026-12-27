import './lesson.css';
import type { LessonContext } from '@/types';
import { button, clear, controlPanel, dataTable, el, optionCards, row, select, simTitle, taskChecker, type Scene } from '@/ui';
import {
  IO_PERIOD_MS, IO_WATCHDOG_FACTOR, TEST_PROTOCOLS, cycleStrip, formatMs, logPosition, protocolChoice, protocolsUnderstood, runCutTest,
} from './logic';
import type { CutTestResult, CycleState, JudgedTest, TestProtocol } from './logic';

const TEXT: Record<TestProtocol, { title: string; desc: string }> = {
  stp: { title: '傳統 STP', desc: '30–50 s。預設計時器下的典型值' },
  rstp: { title: 'RSTP', desc: '約 1 s。典型值；視拓撲從不到 1 s 到數秒' },
  mrp: { title: 'MRP', desc: '≤ 200 ms。保證上限；規格另有 500／30／10 ms' },
  'ring-proprietary': { title: '廠商專屬環網', desc: '20–50 ms。常見值，因廠而異' },
  'prp-hsr': { title: 'PRP／HSR', desc: '0 ms。同一個訊框兩條路同時送' },
};
const CELL_ZH: Record<CycleState, string> = { ok: '收到', lost: '遺失', trip: '遺失，看門狗逾時', down: 'I/O 已中斷' };
const CELLS = 16;

/** Step 5: recovery time against the I/O watchdog. */
export function recoverScene(host: HTMLElement, ctx: LessonContext): Scene {
  let protocol: TestProtocol = 'stp';
  let recoveryMs = protocolChoice(protocol).defaultMs;
  const tests: (JudgedTest & { n: number; watchdogMs: number })[] = [];
  let count = 0;

  simTitle(host, '斷線測試：復原趕得上看門狗嗎？', 'PLC1 ↔ RIO1');
  const cards = optionCards(host, {
    minWidth: 105, value: protocol, options: TEST_PROTOCOLS.map((p) => ({ id: p.id, ...TEXT[p.id] })),
    onChange: (id) => choose(id as TestProtocol),
  });
  const panel = controlPanel(host, { compact: true });
  const r1 = row(panel);
  const recoverySlot = el('div', {});
  r1.append(recoverySlot);
  const nums = (v: number[], unit: string): { value: string; label: string }[] => v.map((n) => ({ value: String(n), label: `${n}${unit}` }));
  const period = select(r1, { label: 'I/O 更新時間', value: String(IO_PERIOD_MS), options: nums([4, 8, 16, 32, 64], ' ms'), onChange: () => preview() });
  const factor = select(r1, { label: '看門狗倍數', value: String(IO_WATCHDOG_FACTOR), options: nums([3, 6, 12], ''), onChange: () => preview() });
  const r2 = row(panel);
  button(r2, { label: '✂ 剪斷：我猜 I/O 會故障', onClick: () => run(false) });
  button(r2, { label: '✂ 剪斷：我猜 I/O 撐得過', onClick: () => run(true) });

  const view = el('div', { class: 'l0505-result', role: 'status' });
  host.append(view);
  const table = dataTable<(typeof tests)[number]>(host, {
    compact: true, maxHeight: 170, empty: '（還沒測試）', rowKey: (t) => String(t.n),
    columns: [
      { key: 'p', label: '方案', render: (t) => TEXT[t.input.protocol].title },
      { key: 'r', label: '復原', align: 'right', render: (t) => formatMs(t.input.recoveryMs) },
      { key: 'w', label: '看門狗', align: 'right', render: (t) => formatMs(t.watchdogMs) },
      { key: 's', label: 'I/O', render: (t) => (t.survives ? '撐過' : '故障') },
      { key: 'e', label: '你猜', render: (t) => (t.expectedToSurvive === t.survives ? '✓ 對' : '✗ 錯') },
    ],
  });
  const check = taskChecker(ctx, { 'pick-protocol': () => protocolsUnderstood(tests) });

  /** Two bars on one logarithmic time axis. */
  function bars(recovery: number | null, watchdog: number, tone: string): HTMLElement {
    const bar = (label: string, ms: number | null, cls: string): HTMLElement => el('div', { class: 'l0505-bar' },
      el('span', {}, label),
      el('div', { class: 'l0505-track' }, ms === null ? null : el('i', { class: cls, style: { width: `${logPosition(ms) * 100}%` } })),
      el('b', {}, ms === null ? '？' : formatMs(ms)));
    return el('div', { class: 'l0505-bars' },
      bar('復原時間', recovery, tone), bar('看門狗', watchdog, 'dog'),
      el('div', { class: 'l0505-bar l0505-axis' }, el('span', {}, '對數刻度'),
        el('div', { class: 'l0505-track' }, ['1 ms', '10', '100', '1 s', '10', '100 s'].map((t, i) => el('small', { style: { left: `${i * 20}%` } }, t))), el('b', {})));
  }

  function preview(): void {
    clear(view);
    view.append(bars(recoveryMs, Number(period.value) * Number(factor.value), 'plain'),
      el('p', { class: 'l0505-verdict' }, '先比較兩條長度，猜猜看結果，再剪線驗證。'));
  }

  function choose(id: TestProtocol, ms = protocolChoice(id).defaultMs): void {
    protocol = id;
    recoveryMs = ms;
    cards.set(id, { silent: true });
    clear(recoverySlot);
    select(recoverySlot, {
      label: '復原時間', value: String(ms), options: protocolChoice(id).options.map((o) => ({ value: String(o), label: formatMs(o) })),
      onChange: (v) => { recoveryMs = Number(v); preview(); },
    });
    preview();
  }

  function verdict(r: CutTestResult): string {
    const rec = r.input.protocol === 'prp-hsr' ? '另一條路上的同一個訊框照常到達' : `${formatMs(r.input.recoveryMs)} 後路徑才切換`;
    if (r.survives) {
      return `I/O 撐過了。${rec}，最多漏 ${r.worstCase.lostCycles} 個週期，少於看門狗的 ${r.input.watchdogFactor} 個。`;
    }
    const back = r.reconnectedAtMs === null ? '' : `直到剪線後約 ${formatMs(r.reconnectedAtMs)}，I/O 才重新連上。`;
    return `I/O 故障，機台停機。連續漏掉 ${r.input.watchdogFactor} 個週期，看門狗就逾時，但是 ${rec}。${back}`;
  }

  function run(expectedToSurvive: boolean): void {
    const input = { protocol, recoveryMs, periodMs: Number(period.value), watchdogFactor: Number(factor.value) };
    const r = runCutTest(input);
    tests.unshift({ input, expectedToSurvive, survives: r.survives, n: ++count, watchdogMs: r.watchdogMs });
    if (tests.length > 20) tests.pop();
    table.setRows(tests);
    clear(view);
    view.append(
      bars(recoveryMs, r.watchdogMs, r.survives ? 'ok' : 'bad'),
      el('div', { class: 'l0505-cells-title' }, `剪線後的前 ${CELLS} 個 I/O 週期（每格 ${input.periodMs} ms，最壞情況）`),
      el('div', { class: 'l0505-cells' }, cycleStrip(r, CELLS).map((c, i) => el('span', {
        class: c, title: `第 ${i + 1} 個週期：${CELL_ZH[c]}`, style: { animationDelay: `${i * 60}ms` },
      }, { ok: '✓', lost: '✗', trip: '!', down: '–' }[c]))),
      el('div', { class: 'l0505-key' }, '✓ 收到　✗ 遺失　! 看門狗逾時　– I/O 中斷'),
      el('p', { class: `l0505-verdict ${r.survives ? 'ok' : 'bad'}` }, `${expectedToSurvive === r.survives ? '猜對了。' : '和你猜的不同。'}${verdict(r)}`),
    );
    check();
  }

  choose(protocol);

  return {
    destroy() { /* nothing keeps running */ },
    async solve() {
      period.set(String(IO_PERIOD_MS), { silent: true });
      factor.set(String(IO_WATCHDOG_FACTOR), { silent: true });
      choose('mrp', 200);
      run(false);
      await new Promise((r) => setTimeout(r, 1200));
      if (!host.isConnected) return;
      choose('ring-proprietary', 30);
      run(true);
      view.append(el('p', { class: 'l0505-verdict' }, '做法：看門狗是 16 × 3 = 48 ms。200 ms 來不及；30 ms 最多漏 2 個週期，撐得過。'));
    },
  };
}
