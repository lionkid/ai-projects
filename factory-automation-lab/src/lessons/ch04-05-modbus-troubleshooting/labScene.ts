/**
 * The troubleshooting bench, one scene per case. Every case builds the same installation
 * (`ModbusLab` in logic.ts), injects one fault into it and shows the statistics of the HMI's
 * last 20 poll rounds. The learner looks at the symptom, tests single requests with the master
 * tool, opens device panels and the line check, repairs, and proves the repair by polling.
 */
import './lab.css';
import type { LessonContext } from '@/types';
import {
  Plot2D, button, configPanel, dataTable, el, kv, led, logConsole, note, numberField, presetChips, selectField, simTitle, statusPill,
  tabs, taskChecker, toggle, type ConfigPanelHandle, type LedHandle, type Scene, type SceneFactory,
} from '@/ui';
import { frameView } from '@/ui/frameView';
import { hex4, hexBytes } from '@/sim/util';
import { describeIssue, formatUartConfig, simulateWaveform, type UartConfig } from '@/sim/serial';
import {
  FUNCTIONS, buildRequest, buildRtuFrame, describeRtuEvent, describeRtuFrame, describeSlaveOutcome, describeStatus,
  type ModbusTable, type RegisterDoc, type RtuEvent,
} from '@/sim/modbus';
import {
  BUS_UART, CABLE_M, FAULTS, ModbusLab, RANDOM_FAULTS, ROUNDS_TO_PASS, TIMEOUT_MS, courseFields, courseWording, formatReading,
  type FaultId, type LabPoll, type NodeId, type PollOutcome, type RoundResult,
} from './logic';

export type CaseId = 'normal' | 'a' | 'b' | 'c' | 'd' | 'e' | 'f';

interface CaseDef { badge: string; fault: FaultId | null; task?: string; report: string }

const CASES: Record<CaseId, CaseDef> = {
  normal: { badge: '正常狀態', fault: null, report: '這是驗收當天的樣子：三台設備都讀得到。先記住「正常」長什麼樣，排錯時才有得比。' },
  a: { badge: '案例一', fault: 'slave-id', task: 'fix-slave-id', report: '報修：昨天有人調過變頻器的參數，今天 HMI 上輸送帶的頻率變成「----」。' },
  b: { badge: '案例二', fault: 'serial-format', task: 'fix-serial-format', report: '報修：電表 PM1 故障換了一台新的，裝上去之後一直讀不到。' },
  c: { badge: '案例三', fault: 'termination', task: 'fix-termination', report: '報修：三台設備的資料都會偶爾跳成「----」，過一下又恢復。' },
  d: { badge: '案例四', fault: 'duplicate-id', task: 'fix-duplicate-id', report: '報修：新裝了第二台溫控器 TC2（規劃站號 4）。TC2 讀不到，連原本正常的 TC1 也開始出錯。' },
  e: { badge: '案例五', fault: 'address', task: 'fix-address', report: '報修：HMI 的點位表重新輸入後，TC1 的溫度顯示「----」，可是它的通訊燈明明在閃。' },
  f: { badge: '隨機故障', fault: null, report: '選做：這次沒有報修單。先輪詢、分症狀，再一層一層往下查。' },
};

/** Rounds the HMI has already polled when the learner arrives (fills the statistics). */
const HISTORY_ROUNDS = 20;
/** Display time of one transaction while polling, ms. */
const STEP_MS = 90;
const BAUDS = [4800, 9600, 19200, 38400, 57600, 115200];
const FORMATS: { value: string; label: string }[] = [
  { value: '8E1', label: '8E1（偶同位）' }, { value: '8O1', label: '8O1（奇同位）' },
  { value: '8N1', label: '8N1（無同位）' }, { value: '8N2', label: '8N2（無同位，2 停止位元）' },
];

type Tone = 'ok' | 'warn' | 'danger' | 'muted' | 'accent';
type Level = 'info' | 'ok' | 'warn' | 'error' | 'tx' | 'rx' | 'muted';

const formatOf = (c: UartConfig): string => `${c.dataBits}${c.parity}${c.stopBits}`;
const statusTone = (o: PollOutcome): Tone => (o.valid ? 'ok' : o.problem === 'comm' ? 'danger' : 'warn');
const statusLevel = (o: PollOutcome): Level => (o.valid ? 'ok' : o.problem === 'comm' ? 'error' : 'warn');

function eventLevel(ev: RtuEvent): Level {
  switch (ev.type) {
    case 'request': return 'tx';
    case 'response': case 'master-rx': return 'rx';
    case 'slave-discard': case 'slave-busy': case 'glitch': return 'warn';
    case 'collision': case 'timeout': return 'error';
    case 'done': return ev.code === 'ok' ? 'ok' : ev.code === 'exception' ? 'warn' : 'error';
    case 'slave-accept': return 'info';
    default: return 'muted';
  }
}

/** A table cell with a small grey monospace second line. */
const twoLines = (main: string, sub: string): HTMLElement => el('div', {}, main, el('div', { class: 'l45-sub' }, sub));

function shuffled<T>(items: T[]): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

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

export function labScene(caseId: CaseId): SceneFactory {
  return (host: HTMLElement, ctx: LessonContext): Scene => {
    const def = CASES[caseId];
    // Case F draws its faults in a random order; the other cases always inject their own.
    const randomOrder = caseId === 'f' ? shuffled(RANDOM_FAULTS) : [];
    let randomIndex = 0;

    let lab!: ModbusLab;
    let selectedNode: NodeId = 'GW1';
    let selectedPoll = 'tc1';
    let manualNode: NodeId = 'TC1';
    let lastRound: RoundResult | null = null;
    let batchTimer = 0;
    let sent = 0;
    /** Rounds that were already in the statistics when the case was loaded. */
    let historyRounds = 0;
    const timers: number[] = [];
    const later = (ms: number, fn: () => void): void => { timers.push(window.setTimeout(fn, ms)); };

    // ------------------------------------------------------------------ static layout
    simTitle(host, 'Line 1 的 Modbus RTU 匯流排', def.badge);
    note(host, def.report);
    const busEl = el('div', { class: 'l45-bus', role: 'group', 'aria-label': 'RS-485 匯流排上的設備' });
    const lastLine = el('div', { class: 'l45-last' });
    const bar = el('div', { class: 'fa-inline l45-bar' });
    host.append(busEl, lastLine, bar);
    const pollBtn = button(bar, { label: `▶ 輪詢 ${ROUNDS_TO_PASS} 輪`, variant: 'primary', small: true, title: '讓主站照輪詢表把每台設備問一遍，連問幾輪', onClick: () => pollBatch(ROUNDS_TO_PASS) });
    const streakPill = statusPill(bar, { text: '', tone: 'muted', title: '設定變更後，連續幾輪「全部讀對」' });
    if (caseId === 'f') {
      button(bar, { label: '🎲 換一個故障', small: true, onClick: () => { randomIndex++; load(randomOrder[randomIndex % randomOrder.length]); } });
      button(bar, { label: '看答案', small: true, variant: 'ghost', onClick: () => reveal() });
    }
    const msg = el('div', { class: 'l45-msg', role: 'status' });
    host.append(msg);
    const setMsg = (text: string, tone: '' | 'ok' | 'warn' | 'accent' = ''): void => { msg.textContent = text; msg.className = `l45-msg ${tone}`.trim(); };

    const statsHost = el('div', { class: 'l45-stats' });
    host.append(statsHost);
    const table = dataTable<LabPoll>(statsHost, {
      compact: true,
      rowKey: (p) => p.id,
      onRowClick: (p) => { selectPoll(p.id); tb.select('tool'); },
      columns: [
        { key: 'name', label: '輪詢項目', render: (p) => twoLines(p.name, `站 ${p.unitId} · FC ${String(p.fc).padStart(2, '0')} · 位址 ${p.address} × ${p.quantity}`) },
        { key: 'ok', label: '成功', align: 'right', render: (p) => { const c = lab.stats(p.id); return el('span', { class: 'l45-num' }, `${c.ok}/${c.polls}`); } },
        { key: 'to', label: '逾時', align: 'right', render: (p) => count(lab.stats(p.id).timeouts, 'bad') },
        { key: 'bad', label: 'CRC／框', align: 'right', title: 'CRC 錯誤與訊框錯誤：有東西回來，但是壞的', render: (p) => { const c = lab.stats(p.id); return count(c.crcErrors + c.frameErrors, 'bad'); } },
        { key: 'ex', label: '例外', align: 'right', title: '例外回應：從站回答了，但拒絕執行', render: (p) => count(lab.stats(p.id).exceptions, 'warn') },
        { key: 'last', label: 'HMI 讀值', title: '最近一次輪詢的結果', render: (p) => lastCell(p) },
      ],
    });
    const count = (n: number, cls: string): HTMLElement => el('span', { class: `l45-num ${n > 0 ? cls : ''}`.trim() }, String(n));

    const tb = tabs(host, [
      { id: 'tool', label: '主站工具', title: '單獨送出一筆請求，看訊框與事件' },
      { id: 'device', label: '設備面板', title: '每台設備自己的通訊設定' },
      { id: 'line', label: '匯流排診斷', title: '終端、偏壓、極性與波形' },
      { id: 'manual', label: '通訊手冊', title: '各設備的暫存器表' },
    ]);

    // ---- master tool
    const tool = tb.panels.tool;
    const pollChips = presetChips(tool, [], { label: '輪詢項目' });
    const req = configPanel(tool, { title: '請求設定', subtitle: '輪詢表裡的這一筆就照這樣發問' });
    const editPoll = (patch: Partial<Pick<LabPoll, 'unitId' | 'fc' | 'address' | 'quantity'>>): void => { lab.setPoll(selectedPoll, patch); afterChange(); };
    const unitF = numberField(req.body, { label: '站號', value: 1, min: 1, max: 247, integer: true, width: '7ch', onChange: (v) => editPoll({ unitId: v }) });
    const fcF = selectField(req.body, {
      label: '功能碼', value: '4',
      options: ([1, 2, 3, 4] as const).map((c) => ({ value: String(c), label: `0${c} ${FUNCTIONS[c].zh.replace('讀取', '讀')}` })),
      onChange: (v) => editPoll({ fc: Number(v) as 1 | 2 | 3 | 4 }),
    });
    const addrF = numberField(req.body, { label: '起始位址', value: 0, min: 0, max: 65535, integer: true, width: '9ch', hint: '協定位址，從 0 起算', onChange: (v) => editPoll({ address: v }) });
    const qtyF = numberField(req.body, { label: '數量', value: 1, min: 1, max: 125, integer: true, width: '7ch', onChange: (v) => editPoll({ quantity: v }) });
    button(req.footer, { label: '送出一次', variant: 'primary', small: true, title: '只送這一筆請求，不列入統計', onClick: () => sendOnce() });
    req.body.classList.add('l45-req');
    fcF.el.classList.add('wide');
    const pill = statusPill(req.footer, { text: '尚未送出', tone: 'muted' });
    const timing = el('span', { class: 'fa-field-hint' });
    req.footer.append(timing);
    const reqView = frameView(tool, { title: '請求：主站 → 從站', bytes: [], fields: [], compact: true, hint: '' });
    const resView = frameView(tool, { title: '回應：從站 → 主站', bytes: [], fields: [], hint: '點選欄位看說明。', emptyText: '（還沒有回應：按「送出一次」）' });
    const releaseFrames = [holdDetailHeight(reqView.el), holdDetailHeight(resView.el)];
    const explain = el('div', { class: 'fa-note l45-explain' });
    tool.append(explain);
    const log = logConsole(tool, { title: '事件時間軸', height: 150, placeholder: '（送出請求或輪詢後，這裡列出匯流排上發生的每一件事）' });

    // ---- device panel (rebuilt for the selected device)
    const deviceHost = el('div');
    tb.panels.device.append(deviceHost);
    note(tb.panels.device, '點上方圖中的設備切換面板。設定一改就生效；改完記得再輪詢驗證。');
    let panel: ConfigPanelHandle | null = null;

    // ---- line check
    const line = tb.panels.line;
    const lineKv = kv(line, ['終端電阻', 'A–B 間的負載電阻', '驅動時的差動電壓', '閒置時的差動電壓']);
    const issuesEl = el('div');
    line.append(issuesEl);
    const probeHost = el('div', { class: 'fa-inline' });
    line.append(probeHost);
    let probe: NodeId = 'VFD1';
    const plot = new Plot2D(line, {
      title: 'GW1 發送時的差動電壓 V(B) − V(A)', xLabel: '時間 (ms)', yLabel: 'V', height: 140, legend: false,
      series: [{ name: 'Vdiff', color: 'var(--series-1)', width: 1.6 }],
    });
    note(line, '紅色虛線是接收器的門檻 ±200 mV；波形的頭尾是沒有人發送的閒置狀態，必須停在 +200 mV 以上。');
    let waveKey = '';

    // ---- manuals
    const manual = tb.panels.manual;
    const manualChips = presetChips(manual, [], { label: '設備' });
    const manualTable = dataTable<RegisterDoc>(manual, {
      compact: true, maxHeight: 240,
      rowKey: (d) => `${d.table}:${d.address}`,
      columns: [
        { key: 'reference', label: '參考編號', render: (d) => twoLines(String(d.reference), `位址 ${d.address}${d.address > 255 ? ` (0x${hex4(d.address)})` : ''}`) },
        { key: 'zh', label: '名稱與格式', render: (d) => twoLines(d.zh, `${d.type}${d.length > 1 ? ` · ${d.length} 個` : ''}${d.scale && d.scale !== 1 ? ` · ×${d.scale}` : ''}${d.unit ? ` ${d.unit}` : ''}`) },
        { key: 'access', label: '存取', align: 'center' },
      ],
    });
    note(manual, '手冊印的是參考編號（30001、40001…，從 1 起算）；請求裡填的是協定位址（從 0 起算）＝編號去掉首位再減 1。');

    const leds = new Map<NodeId, { rx: LedHandle; tx: LedHandle; el: HTMLElement }>();
    const check = taskChecker(ctx, def.task ? { [def.task]: () => lab.solved && lab.faultId === def.fault } : {});

    // ------------------------------------------------------------------ views
    /** What the device shows on its own front panel. */
    function display(id: NodeId): string {
      const p = lab.polls.find((x) => x.nodeId === id);
      if (!p) return '';
      return lab.settings(id).powered ? formatReading(p.tag, lab.truth(p)) : '沒有電';
    }

    function resultText(o: PollOutcome): string {
      const p = lab.poll(o.pollId);
      if (o.valid) return `成功，${formatReading(p.tag, o.reading)}`;
      if (o.problem === 'wrong-device') return `回答的是 ${o.responders.join('、')}，不是 ${p.nodeId}`;
      if (o.problem === 'wrong-value') return `讀到 ${formatReading(p.tag, o.reading)}，但 ${p.nodeId} 面板顯示 ${formatReading(p.tag, o.truth)}`;
      return describeStatus(o.status, o.exceptionCode).title;
    }

    function lastCell(p: LabPoll): HTMLElement {
      const o = lab.stats(p.id).last;
      const cell = el('div', { class: 'l45-cell' });
      if (!o) { cell.append(el('span', { class: 'fa-pill muted' }, '尚未輪詢')); return cell; }
      const short = o.valid ? '正常' : o.problem === 'wrong-device' ? '答錯台' : o.problem === 'wrong-value' ? '讀值不符'
        : o.status === 'exception' ? `例外 ${String(o.exceptionCode ?? 0).padStart(2, '0')}` : o.status === 'timeout' ? '逾時' : o.status === 'crc-error' ? 'CRC 錯誤' : '訊框錯誤';
      cell.append(el('span', { class: `fa-pill ${statusTone(o)}` }, short));
      cell.append(o.valid ? formatReading(p.tag, o.reading)
        : o.problem === 'wrong-value' || o.problem === 'wrong-device' ? `${formatReading(p.tag, o.reading)} ≠ 面板 ${formatReading(p.tag, o.truth)}` : '----');
      return cell;
    }

    function buildBus(): void {
      leds.clear();
      busEl.replaceChildren();
      busEl.style.setProperty('--n', String(lab.nodes.length));
      for (const n of lab.nodes) {
        const ledRow = el('span', { class: 'l45-leds' });
        const rx = led(ledRow, { label: 'RX', color: 'green', title: '收到字元' });
        const tx = led(ledRow, { label: 'TX', color: 'amber', title: '正在發送' });
        const node = el('button', { class: 'l45-node', type: 'button', title: `${n.id}：點一下看它的面板設定`, dataset: { node: n.id }, onClick: () => { selectNode(n.id); tb.select('device'); } },
          el('span', { class: 'l45-node-name' }, n.id), el('span', { class: 'l45-node-zh' }, n.zh), ledRow,
          el('span', { class: 'l45-node-pos' }, `${lab.position(n.id).toFixed(0)} m`));
        busEl.append(node);
        leds.set(n.id, { rx, tx, el: node });
      }
    }

    /** Show one transaction on the device LEDs: who received characters, who transmitted. */
    function showActivity(o: PollOutcome | null): void {
      for (const [id, l] of leds) {
        const view = o?.tx.slaves.find((s) => s.nodeId === id);
        l.rx.set(o ? (id === 'GW1' ? !!o.tx.seenByMaster?.length : !!view?.received.length) : false);
        l.tx.set(o ? (id === 'GW1' ? true : !!view?.response) : false);
      }
      if (o) lastLine.textContent = `最近一筆：問站號 ${lab.poll(o.pollId).unitId}（${lab.poll(o.pollId).name}）→ ${resultText(o)}`;
    }

    function renderPanel(): void {
      const id = selectedNode;
      const n = lab.node(id);
      const s = lab.settings(id);
      deviceHost.replaceChildren();
      panel = configPanel(deviceHost, { title: `${id} ${n.zh}`, compact: true });
      if (n.device) numberField(panel.body, { label: '站號', value: s.unitId ?? 1, min: 1, max: 247, integer: true, width: '7ch', hint: '1–247', onChange: (v) => { lab.setUnitId(id, v); afterChange(); } });
      selectField(panel.body, {
        label: '鮑率', value: String(s.serial.baud), options: BAUDS.map((b) => ({ value: String(b), label: `${b} bit/s` })),
        onChange: (v) => { lab.setSerial(id, { baud: Number(v) }); afterChange(); },
      });
      selectField(panel.body, {
        label: '資料格式', value: formatOf(s.serial), options: FORMATS,
        onChange: (v) => { lab.setSerial(id, { parity: v[1] as UartConfig['parity'], stopBits: Number(v[2]) as 1 | 2 }); afterChange(); },
      });
      const switches = el('div', { class: 'fa-inline' });
      panel.footer.append(switches);
      toggle(switches, { label: '終端電阻 120 Ω', value: s.termination, title: '設備上的終端電阻開關', onChange: (v) => { lab.setTermination(id, v); afterChange(); } });
      toggle(switches, { label: 'A／B 兩線對調', value: s.swapped, title: '把接在 A、B 端子上的兩條線互換', onChange: (v) => { lab.setSwapped(id, v); afterChange(); } });
      if (n.master) toggle(switches, { label: '偏壓電阻', value: s.bias, title: '上拉／下拉電阻：讓閒置的線路停在確定的狀態', onChange: (v) => { lab.setBias(id, v); afterChange(); } });
      else toggle(switches, { label: '電源', value: s.powered, onChange: (v) => { lab.setPowered(id, v); afterChange(); } });
      paintPanelStatus();
    }

    function paintPanelStatus(): void {
      if (!panel) return;
      const n = lab.node(selectedNode);
      const s = lab.settings(selectedNode);
      panel.setTitle(`${selectedNode} ${n.zh}`, n.device ? `${n.device.model} · 面板顯示 ${display(selectedNode)}` : `主站 · 規劃 ${BUS_UART}`);
      panel.setStatus(n.master ? `${formatUartConfig(s.serial)}` : `站號 ${s.unitId} · ${formatUartConfig(s.serial)}`, 'accent');
    }

    function renderLine(): void {
      const a = lab.analysis();
      lineKv.set('終端電阻', `${a.terminationCount} 顆（應為 2 顆，在電纜兩端）`);
      lineKv.set('A–B 間的負載電阻', `${a.loadOhm.toFixed(0)} Ω（正常約 55–60 Ω：兩顆 120 Ω 並聯，再並上偏壓電阻）`);
      lineKv.set('驅動時的差動電壓', `${a.driveVoltage.toFixed(2)} V（至少 1.5 V）`);
      lineKv.set('閒置時的差動電壓', `${(a.idleVoltage * 1000).toFixed(0)} mV（至少 +200 mV）`);
      const nodes = lab.segment.nodes;
      const endsTerminated = nodes[0].termination && nodes[nodes.length - 1].termination;
      issuesEl.replaceChildren(...(a.issues.length
        ? a.issues.map((i) => {
          const d = describeIssue(i);
          let { text, fix } = d;
          // The toolkit text assumes the real ends are open; here they may well be terminated already.
          if (i.code === 'termination-not-at-ends' && i.nodeId && endsTerminated) {
            text = `「${i.nodeId}」在電纜中間（${lab.position(i.nodeId as NodeId).toFixed(0)} m 處），不是端點，卻打開了終端電阻。多出來的 120 Ω 加重驅動器的負載，也在線路中間造成阻抗不連續。`;
            fix = `關掉「${i.nodeId}」的終端電阻開關，只留電纜兩端的兩顆。`;
          }
          // Bias is fitted, but too many terminators pull the idle voltage down: more bias is not the cure.
          if (i.code === 'idle-undefined' && a.terminationCount > 2 && nodes.some((n) => n.bias) && !nodes.some((n) => n.swapped)) {
            fix = '偏壓電阻已經開著，是多出來的終端電阻把閒置電壓拉低了。先關掉中間設備的終端電阻，再看這個數字。';
          }
          return el('div', { class: `l45-issue ${i.severity}` }, el('b', {}, `${i.severity === 'error' ? '✖' : '⚠'} ${d.title}`), text, el('em', {}, `做法：${fix}`));
        })
        : [el('div', { class: 'l45-issue clean' }, `✓ 線路檢查沒有發現問題：${CABLE_M} m 菊鏈，兩端各一顆終端電阻，偏壓在主站。`)]));
      // The scope trace only changes with the wiring or the probe position.
      const key = `${probe}|${JSON.stringify(lab.segment)}`;
      if (key === waveKey) return;
      waveKey = key;
      const w = simulateWaveform(lab.segment, 'GW1', probe, [0, 1, 0, 1, 1, 0, 0, 1, 0, 1], { idleBefore: 3, idleAfter: 4, samplesPerBit: 24 });
      plot.setXY(0, w.t.map((t) => t * 1000), w.v);
      plot.setMarkers([
        { y: w.thresholdV, color: 'var(--danger)', dash: [4, 3], label: '±200 mV' },
        { y: -w.thresholdV, color: 'var(--danger)', dash: [4, 3] },
      ]);
    }

    function renderManual(): void {
      if (!lab.has(manualNode) || !lab.node(manualNode).device) manualNode = 'TC1';
      const slaves = lab.nodes.filter((n) => n.device);
      manualChips.highlight(slaves.findIndex((n) => n.id === manualNode));
      manualTable.setRows(lab.node(manualNode).device!.registers);
    }

    /** The request of the selected poll entry as a frame; old answers no longer apply. */
    function renderRequest(): void {
      const p = lab.poll(selectedPoll);
      unitF.set(p.unitId, { silent: true });
      fcF.set(String(p.fc), { silent: true });
      addrF.set(p.address, { silent: true });
      qtyF.set(p.quantity, { silent: true });
      const bytes = buildRtuFrame(p.unitId, buildRequest({ fc: p.fc, address: p.address, quantity: p.quantity }));
      reqView.set(bytes, courseFields(describeRtuFrame(bytes, 'request', { pointName: pointName(p.unitId) })));
    }

    function clearAnswer(): void {
      pill.set('尚未送出', 'muted');
      timing.textContent = '';
      resView.clear('（還沒有回應：按「送出一次」）');
      explain.replaceChildren();
    }

    const pointName = (unit: number) => (t: ModbusTable, address: number): string | undefined =>
      lab.nodes.find((n) => n.device?.slave.unitId === unit)?.device?.registers.find((d) => d.table === t && address >= d.address && address < d.address + d.length)?.zh;

    function refresh(): void {
      table.setRows([...lab.polls]);
      table.highlight([selectedPoll]);
      streakPill.set(`連續成功 ${Math.min(lab.streak, ROUNDS_TO_PASS)} / ${ROUNDS_TO_PASS} 輪`, lab.solved ? 'ok' : 'muted');
      for (const [id, l] of leds) {
        l.el.classList.toggle('selected', id === selectedNode);
        l.el.classList.toggle('off', !lab.settings(id).powered);
        l.el.setAttribute('aria-pressed', String(id === selectedNode));
      }
      pollChips.highlight(lab.polls.findIndex((p) => p.id === selectedPoll));
      paintPanelStatus();
      renderLine();
    }

    // ------------------------------------------------------------------ actions
    function selectNode(id: NodeId): void {
      selectedNode = id;
      renderPanel();
      refresh();
    }

    function selectPoll(id: string): void {
      selectedPoll = id;
      manualNode = lab.poll(id).nodeId;
      renderRequest();
      clearAnswer();
      renderManual();
      refresh();
    }

    /** The learner changed the installation or the poll list. */
    function afterChange(): void {
      stopBatch();
      lastRound = null;
      renderRequest();
      clearAnswer();
      setMsg(`設定已變更。按「輪詢 ${ROUNDS_TO_PASS} 輪」驗證（統計會重新計算）；一次只改一件事，才知道是哪個改動有效。`);
      refresh();
    }

    function stopBatch(): void {
      window.clearTimeout(batchTimer);
      batchTimer = 0;
      pollBtn.disabled = false;
    }

    function summary(): void {
      const fault = lab.faultId;
      if (lab.solved) {
        setMsg(!fault ? `✓ 連續 ${ROUNDS_TO_PASS} 輪全部讀對，線路檢查也沒有問題：這就是正常的樣子。`
          : `✓ 連續 ${ROUNDS_TO_PASS} 輪全部讀對，故障排除。原因：${FAULTS[fault].cause}`, 'ok');
        return;
      }
      if (!lastRound) return;
      const bad = lastRound.outcomes.filter((o) => !o.valid);
      if (bad.length) setMsg(`還沒好——${bad.map((o) => `${lab.poll(o.pollId).name}：${resultText(o)}`).join('；')}。`, 'warn');
      else if (!lastRound.lineOk) setMsg('這一輪都讀到了，但「匯流排診斷」還有警告：能通不代表裝對了，所以不列入連續成功。', 'warn');
      else setMsg(`最近一輪全部讀對，但連續成功只有 ${lab.streak} 輪；再輪詢一次確認它不是時好時壞。`);
    }

    /** Poll `rounds` complete rounds, one transaction every STEP_MS so the learner can follow the LEDs. */
    function pollBatch(rounds: number): void {
      stopBatch();
      let left = rounds;
      pollBtn.disabled = true;
      setMsg('輪詢中…');
      const step = (): void => {
        const { outcome, round } = lab.pollNext();
        showActivity(outcome);
        const p = lab.poll(outcome.pollId);
        log.log(`輪詢 站 ${p.unitId}（${p.name}）→ ${resultText(outcome)}`, { level: statusLevel(outcome), t: `第 ${lab.rounds - historyRounds + (round ? 0 : 1)} 輪` });
        if (round) {
          left--;
          lastRound = round;
          check();
        }
        refresh();
        if (left > 0) batchTimer = window.setTimeout(step, STEP_MS);
        else { stopBatch(); summary(); }
      };
      step();
    }

    /** Send the selected poll entry's request once and explain everything that happened. */
    function sendOnce(): void {
      stopBatch();
      const p = lab.poll(selectedPoll);
      const o = lab.sendOnce(selectedPoll);
      const tx = o.tx;
      sent++;
      showActivity(o);
      const status = describeStatus(o.status, o.exceptionCode);
      pill.set(o.valid || o.status !== 'ok' ? status.title : resultText(o), statusTone(o));
      timing.textContent = tx.response || tx.seenByMaster ? `${tx.totalMs.toFixed(1)} ms` : `等了 ${TIMEOUT_MS} ms`;
      const bytes = tx.response?.bytes ?? tx.seenByMaster ?? [];
      if (bytes.length) resView.set(bytes, courseFields(describeRtuFrame(bytes, 'response', { requestPdu: tx.request.pdu, pointName: pointName(p.unitId) })));
      else resView.clear('（主站沒有收到任何位元組）');
      explain.replaceChildren(courseWording(status.text), o.status === 'ok' ? ` HMI 把它解讀成「${p.tag.zh} ${formatReading(p.tag, o.reading)}」；${p.nodeId} 的面板顯示 ${display(p.nodeId)}。` : '');
      if (status.hints.length) explain.append(el('ul', {}, status.hints.map((h) => el('li', {}, courseWording(h)))));
      log.log(`── 單筆測試 ${sent}：問站號 ${p.unitId}，FC ${String(p.fc).padStart(2, '0')}，位址 ${p.address} × ${p.quantity} ──`, { level: 'muted' });
      for (const ev of tx.events) log.log(courseWording(describeRtuEvent(ev)), { level: eventLevel(ev), t: `${ev.tMs.toFixed(1)} ms` });
      // What the devices that stayed silent made of the request (their RX LED tells the same story).
      for (const v of tx.slaves) {
        if (v.outcome === 'accepted') continue;
        const garbage = (v.outcome === 'char-error' || v.outcome === 'crc-error' || v.outcome === 'too-short') && v.received.length ? `（它讀到：${hexBytes(v.received)}）` : '';
        log.log(`${v.nodeId}：${courseWording(describeSlaveOutcome(v.outcome))}${garbage}`, { level: v.outcome === 'not-addressed' ? 'muted' : 'warn' });
      }
      refresh();
    }

    /** Case F: tell the cause and the repair without doing it. */
    function reveal(): void {
      const fault = lab.faultId;
      if (!fault) return;
      setMsg(`答案：${FAULTS[fault].cause} 做法：${FAULTS[fault].fix.map((s) => s.text).join(' ')}`, 'accent');
    }

    /** Build the installation of a case from scratch (also used by 看解答 and by 換一個故障). */
    function load(fault: FaultId | null): void {
      stopBatch();
      timers.splice(0).forEach((t) => window.clearTimeout(t));
      lab = new ModbusLab(fault);
      lab.runRounds(HISTORY_ROUNDS);
      lab.streak = 0;
      historyRounds = lab.rounds;
      lastRound = null;
      waveKey = '';
      if (!lab.has(selectedNode)) selectedNode = 'GW1';
      if (!lab.polls.some((p) => p.id === selectedPoll)) selectedPoll = lab.polls[0].id;
      const slaves = lab.nodes.filter((n) => n.device);
      if (!slaves.some((n) => n.id === probe)) probe = 'VFD1';
      probeHost.replaceChildren();
      selectField<string>(probeHost, {
        label: '示波器探棒', value: probe, options: slaves.map((n) => ({ value: n.id, label: `${n.id}（${lab.position(n.id).toFixed(0)} m）` })),
        onChange: (v) => { probe = v as NodeId; renderLine(); },
      });
      pollChips.setPresets(lab.polls.map((p) => ({ label: p.name, apply: () => selectPoll(p.id) })));
      manualChips.setPresets(slaves.map((n) => ({ label: `${n.id} ${n.device!.model}`, apply: () => { manualNode = n.id; renderManual(); } })));
      buildBus();
      showActivity(null);
      lastLine.textContent = `統計表是 HMI 最近 ${HISTORY_ROUNDS} 輪的紀錄。點設備看面板；按「輪詢 ${ROUNDS_TO_PASS} 輪」即時再問一次。`;
      log.clear();
      renderPanel();
      renderRequest();
      clearAnswer();
      renderManual();
      refresh();
      setMsg(caseId === 'f' ? '新的故障已經在線上了。從統計表的症狀開始。' : fault ? '先看統計表：哪幾台有問題？是逾時、壞掉的訊框，還是例外回應？' : `按「輪詢 ${ROUNDS_TO_PASS} 輪」，再逐一看四個分頁。`);
    }

    load(caseId === 'f' ? randomOrder[0] : def.fault);

    return {
      destroy() {
        stopBatch();
        timers.forEach((t) => window.clearTimeout(t));
        releaseFrames.forEach((off) => off());
        plot.destroy();
      },
      solve(taskId) {
        if (taskId !== def.task || !def.fault) return;
        // Start from the faulty installation, then do the repair step by step and prove it by polling.
        load(def.fault);
        const steps = FAULTS[def.fault].fix;
        steps.forEach((s, i) => later(300 + 600 * i, () => {
          if (s.node) { selectedNode = s.node; tb.select('device'); }
          if (s.poll) { selectedPoll = s.poll; tb.select('tool'); }
          s.apply(lab);
          renderPanel();
          renderRequest();
          refresh();
          setMsg(`看解答 ${i + 1}／${steps.length}：${s.text}`, 'accent');
          log.log(`看解答：${s.text}`, { level: 'info' });
        }));
        later(300 + 600 * steps.length, () => {
          // A wiring repair is proven on the line check as well as by polling.
          if (steps.every((st) => st.node) && def.fault === 'termination') tb.select('line');
          pollBatch(ROUNDS_TO_PASS);
        });
      },
    };
  };
}
