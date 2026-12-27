import type { LessonContext } from '@/types';
import { dataTable, el, legend, logConsole, note, simTitle, statusPill, tabs, taskChecker, type LogLevel, type Scene } from '@/ui';
import { NetDiagram } from '@/ui/netDiagram';
import { frameLegend, frameView } from '@/ui/frameView';
import { describeStep, type TraceEvent, type TraceStep } from '@/sim/net';
import { FRAME_TONE_LABELS, type RegisterDoc } from '@/sim/modbus';
import { ADDR, BOTTLE_COUNT_ADDRESS, ModbusPlant, readsBottleCount } from './logic';
import { explainRead, formatDocFormat, readTool, tcpFields, twoLines, type ReadForm } from './readTool';

/** Log level for a trace event: transmissions stand out, bookkeeping stays in the background. */
export function levelOf(e: TraceEvent): LogLevel {
  if (e.kind === 'drop') return 'error';
  if (e.kind === 'send') return 'tx';
  if (e.kind === 'deliver') return 'rx';
  if (e.kind === 'forward' || e.kind === 'flood') return 'info';
  return 'muted';
}

/** Step 1: SCADA1 reads PLC1 directly over Modbus TCP. */
export function tcpScene(host: HTMLElement, ctx: LessonContext): Scene {
  // GW1 is not installed yet in this step: its cable stays unplugged.
  const plant = new ModbusPlant({ gatewayPort: null });
  let disposed = false;
  let achieved = false;

  simTitle(host, 'SCADA1 直接讀 PLC1', 'Modbus TCP · TCP 埠 502');
  const diagram = new NetDiagram(host, { width: 440, height: 204, minScale: 0.7, ariaLabel: '控制網路：SCADA1、PLC1、HMI1 接在 SW1 上' });
  diagram
    .addNode({ id: 'sw1', kind: 'switch', label: 'SW1', x: 220, y: 44, ports: 5 })
    .addNode({ id: 'scada1', kind: 'server', label: 'SCADA1', sublabel: ADDR.scada, x: 70, y: 138, size: 42 })
    .addNode({ id: 'plc1', kind: 'plc', label: 'PLC1', sublabel: ADDR.plc, x: 220, y: 138, size: 42 })
    .addNode({ id: 'hmi1', kind: 'hmi', label: 'HMI1', sublabel: ADDR.hmi, x: 370, y: 138, size: 42 })
    .addLink({ id: 'c-scada', a: 'sw1:1', b: 'scada1' })
    .addLink({ id: 'c-plc', a: 'sw1:2', b: 'plc1' })
    .addLink({ id: 'c-hmi', a: 'sw1:3', b: 'hmi1' });
  diagram.syncFromNetwork(plant.net);
  legend(host, [
    { color: 'var(--warn)', label: 'ARP' },
    { color: 'var(--ok)', label: 'TCP（連線、Modbus 請求與回應）' },
    { color: 'var(--danger)', label: '✕ 被丟棄' },
  ]);

  const tool = readTool(host, {
    title: 'SCADA1：Modbus TCP 用戶端', subtitle: '逾時 1000 ms',
    initial: { ip: '', unitId: 1, fc: 3, address: 0, quantity: 1 },
    onRead: (q) => read(q),
  });
  const resultRow = el('div', { class: 'fa-inline' });
  const pill = statusPill(resultRow, { text: '尚未讀取', tone: 'muted' });
  const valueEl = el('strong', {});
  resultRow.append(valueEl);
  host.append(resultRow);
  const explain = note(host, '填好 IP 位址與位址後按「讀取」。PLC1 的位址表在下方的「PLC1 手冊」分頁。');

  const view = tabs(host, [
    { id: 'manual', label: 'PLC1 手冊' },
    { id: 'frames', label: '訊框' },
    { id: 'log', label: '封包紀錄' },
  ]);
  // ---- manual
  note(view.panels.manual, 'PLC1 內建 Modbus TCP 伺服器：TCP 埠 502；Unit ID 填 255 或 1（其他值不回應）；只開放保持暫存器（FC 03）。');
  dataTable<RegisterDoc>(view.panels.manual, {
    compact: true, rows: plant.linePlc.registers, rowKey: (d) => String(d.address),
    columns: [
      { key: 'reference', label: '參考編號', mono: true },
      { key: 'address', label: '位址', mono: true, align: 'right' },
      { key: 'zh', label: '名稱', render: (d) => twoLines(d.zh, d.name) },
      { key: 'type', label: '格式', render: (d) => (d.note ? twoLines(formatDocFormat(d), d.note) : formatDocFormat(d)) },
    ],
  });
  note(view.panels.manual, '「位址」是協定裡實際傳送的數字，從 0 起算；「參考編號」是手冊的寫法，比位址多 1。');
  // ---- frames
  frameLegend(view.panels.frames, (['mbap', 'addr', 'fc', 'data', 'error'] as const).map((tone) => ({ tone, label: FRAME_TONE_LABELS[tone] })));
  const reqView = frameView(view.panels.frames, { title: '請求：SCADA1 → PLC1', bytes: [], fields: [], emptyText: '（還沒有送出請求）' });
  const resView = frameView(view.panels.frames, { title: '回應', bytes: [], fields: [], emptyText: '（還沒有回應）', hint: '點選欄位看說明。注意：整個訊框裡沒有 CRC。' });
  // ---- log
  const log = logConsole(view.panels.log, { title: '封包紀錄（每一跳一行）', height: 210, maxLines: 300, placeholder: '（讀取之後，這裡逐跳列出封包經過了哪些設備）' });

  // PLC1 keeps counting bottles while the learner works; the badge shows the value inside the PLC.
  const showCounter = (): void => { diagram.setNodeBadge('plc1', { text: `瓶數 ${plant.linePlc.bottleCount}`, tone: 'accent' }); };
  showCounter();
  const ticker = window.setInterval(() => { plant.tick(0.5); showCounter(); }, 500);

  const check = taskChecker(ctx, { 'read-tcp': () => achieved });

  function read(q: ReadForm, speed = 2.2): void {
    const r = plant.read({ ...q, timeoutMs: 1000 });
    const ex = explainRead(r, plant);
    const fields = tcpFields(r, plant);
    tool.panel.setStatus('');
    pill.set(ex.title, ex.tone);
    valueEl.textContent = ex.values.join('、');
    explain.textContent = ex.text;
    reqView.set(r.requestAdu, fields.request, `請求：SCADA1 → ${q.ip}`);
    if (r.responseAdu && fields.response) resView.set(r.responseAdu, fields.response, `回應：${q.ip} → SCADA1`);
    else resView.clear(r.status === 'timeout' ? '（逾時：沒有收到任何回應）' : '（沒有 Modbus 回應）');
    if (view.active === 'manual') view.select('frames');
    if (readsBottleCount(r)) {
      achieved = true;
      const offset = BOTTLE_COUNT_ADDRESS - q.address;
      explain.textContent = `${ex.text}讀到的 BottleCount = ${r.values?.[offset]}，就是讀取當下 PLC1 旁邊標示的瓶數（產線還在跑，會繼續增加）。`;
    }
    check();
    // What follows is a replay of what already happened in a few simulated milliseconds.
    log.log(`SCADA1> 讀取 ${q.ip}，Unit ID ${q.unitId}，FC ${String(q.fc).padStart(2, '0')}，位址 ${q.address}，數量 ${q.quantity}`, { level: 'tx' });
    void diagram.playTrace(r.trace, {
      speed,
      onStep: (step: TraceStep) => {
        if (disposed) return;
        for (const line of describeStep(step, { network: plant.net })) log.log(line.text, { level: levelOf(line.event), t: `${(line.event.tMs - r.t0).toFixed(1)} ms` });
      },
    }).then(() => { if (!disposed) log.log(`結果：${ex.title}`, { level: r.status === 'ok' ? 'ok' : r.status === 'exception' ? 'warn' : 'error' }); });
  }

  return {
    destroy() {
      disposed = true;
      window.clearInterval(ticker);
      diagram.destroy();
    },
    solve(taskId) {
      if (taskId !== 'read-tcp') return;
      // PLC1's address from the plant's address plan, any unit id it accepts, and the 0-based address of reference 40011.
      tool.set({ ip: ADDR.plc, unitId: 255, fc: 3, address: BOTTLE_COUNT_ADDRESS, quantity: 1 });
      log.log(`示範：IP 填 PLC1 的 ${ADDR.plc}；直接連線時 Unit ID 填 255；參考編號 40011 → 位址 ${BOTTLE_COUNT_ADDRESS}`, { level: 'ok' });
      tool.fire();
    },
  };
}
