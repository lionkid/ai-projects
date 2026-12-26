/**
 * Gallery demo: a small Modbus master tool on a simulated RS-485 bus, built around `frameView`.
 *
 * It doubles as the reference example for lesson authors:
 *
 *   form → ModbusRequest → buildRequest() ──► RtuBus.transact()            (RTU master on the wire)
 *                                        └──► ModbusTcpClient.transact()   (same PDU via ModbusGateway)
 *   bytes → describeRtuFrame() / describeTcpFrame() → frameView
 *   tx.events → describeRtuEvent() → logConsole,   tx.status → describeStatus()
 *
 * Three device models sit on a 100 m daisy chain; the fault toggles change the installation
 * (not the result!), so every symptom comes out of the simulation: a slave at the wrong baud
 * rate stays silent (timeout), two slaves with the same address talk at once (CRC / frame
 * error), and a missing terminator only hurts when the bit time gets as short as the echo.
 */
import type { DevDemo } from '@/app/devGallery';
import {
  el, simTitle, configPanel, numberField, selectField, textField, toggle, button, note, logConsole, statusPill, dataTable, presetChips,
} from '@/ui';
import { frameView, frameLegend, type FrameViewTone } from '@/ui/frameView';
import { createRng, hex4, hexBytes } from '@/sim/util';
import { analyzeSegment, daisyChain, describeIssue, formatUartConfig, type Rs485Segment, type UartConfig } from '@/sim/serial';
import {
  FRAME_TONE_LABELS, FUNCTIONS, FUNCTION_CODES, ModbusGateway, ModbusTcpClient, PowerMeter, RemoteIo, RtuBus, TemperatureController,
  VariableFrequencyDrive, buildRequest, buildRtuFrame, buildTcpFrame, decodeByDoc, describeGatewayEvent, describeRtuEvent,
  describeRtuFrame, describeSlaveOutcome, describeStatus, describeTcpFrame, validateRequest,
  type FunctionCode, type GatewayEvent, type ModbusRequest, type ModbusResponse, type ModbusTable, type RegisterDoc, type RtuEvent,
  type RtuTransaction, type SimDevice, type TcpTransaction, type TransactionStatus,
} from '@/sim/modbus';

type Level = 'info' | 'ok' | 'warn' | 'error' | 'tx' | 'rx' | 'muted';
type Tone = 'ok' | 'warn' | 'danger' | 'muted' | 'accent';

const CABLE_M = 100;
/** Response timeout of the RTU master, ms (a common default of master tools). */
const MASTER_TIMEOUT_MS = 1000;
/** Serial-side timeout of the gateway: it must expire before the TCP client gives up. */
const GATEWAY_TIMEOUT_MS = 500;
const TCP_TIMEOUT_MS = 2000;

const READ_FC: Record<ModbusTable, 1 | 2 | 3 | 4> = { coils: 1, discreteInputs: 2, holdingRegisters: 3, inputRegisters: 4 };

const statusTone = (s: TransactionStatus): Tone => (s === 'ok' ? 'ok' : s === 'exception' ? 'warn' : s === 'broadcast' ? 'accent' : 'danger');
const statusLevel = (s: string): Level => (s === 'ok' || s === 'broadcast' ? 'ok' : s === 'exception' ? 'warn' : 'error');

function rtuLevel(ev: RtuEvent): Level {
  switch (ev.type) {
    case 'request': return 'tx';
    case 'response': case 'master-rx': return 'rx';
    case 'slave-discard': case 'slave-busy': case 'glitch': return 'warn';
    case 'collision': case 'timeout': return 'error';
    case 'done': return statusLevel(ev.code ?? '');
    case 'slave-accept': return 'info';
    default: return 'muted';
  }
}

function gatewayLevel(ev: GatewayEvent): Level {
  switch (ev.type) {
    case 'tcp-request': case 'serial-request': return 'tx';
    case 'tcp-response': return 'rx';
    case 'serial-result': return statusLevel(ev.code ?? '');
    case 'retry': return 'warn';
    case 'discard': case 'no-route': case 'target-failed': return 'error';
    case 'route': return 'info';
    default: return 'muted';
  }
}

/** A value read from a device, formatted the way its manual would print it. */
function formatDocValue(doc: RegisterDoc, v: number | string | boolean): string {
  if (typeof v === 'boolean') return v ? 'ON' : 'OFF';
  if (typeof v === 'string') return `"${v}"`;
  if (doc.type === 'bitfield') return `0x${hex4(v)}`;
  const decimals = doc.scale && doc.scale < 1 ? Math.round(-Math.log10(doc.scale)) : String(doc.type).startsWith('float') ? 2 : 0;
  return `${v.toFixed(decimals)}${doc.unit ? ` ${doc.unit}` : ''}`;
}

/** Decode a read response with the register map of the device: which documented points lie completely inside the block? */
function interpret(device: SimDevice, req: ModbusRequest, res: ModbusResponse): string[] {
  if (res.kind !== 'bits' && res.kind !== 'registers') return [];
  const table = FUNCTIONS[req.fc].table;
  const raw = res.values.map((v) => (typeof v === 'boolean' ? (v ? 1 : 0) : v));
  const out: string[] = [];
  for (const doc of device.registers) {
    const offset = doc.address - req.address;
    if (doc.table !== table || offset < 0 || offset + doc.length > raw.length) continue;
    out.push(`${doc.zh} = ${formatDocValue(doc, decodeByDoc(doc, raw.slice(offset, offset + doc.length)))}`);
  }
  return out;
}

const demo: DevDemo = {
  title: 'Modbus 訊框與主站工具',
  mount(host) {
    // ------------------------------------------------------------------ devices and bus
    const tc = new TemperatureController({ unitId: 1 });
    const pm = new PowerMeter({ unitId: 2 });
    const vfd = new VariableFrequencyDrive({ unitId: 3 });
    /** A newly installed module that still has its factory address 1: the classic duplicate. */
    const rio = new RemoteIo({ unitId: 1 });
    const fault = { wrongBaud: false, duplicate: false, noTermination: false };
    let baud = 19200;
    let segment!: Rs485Segment;
    let bus!: RtuBus;
    let gateway!: ModbusGateway;
    let client!: ModbusTcpClient;
    let nextTransactionId = 1;
    let sent = 0;

    const attached = (): { node: string; device: SimDevice }[] => [
      { node: 'S1', device: tc }, { node: 'S2', device: pm }, { node: 'S3', device: vfd },
      ...(fault.duplicate ? [{ node: 'S4', device: rio }] : []),
    ];
    const deviceFor = (unit: number): SimDevice | undefined => [tc, pm, vfd].find((d) => d.slave.unitId === unit);

    function buildBus(): void {
      const config: UartConfig = { baud, dataBits: 8, parity: 'E', stopBits: 1 };
      segment = daisyChain(['master', ...attached().map((a) => a.node)], { lengthM: CABLE_M, baud });
      if (fault.noTermination) segment = { ...segment, nodes: segment.nodes.map((n) => ({ ...n, termination: false })) };
      bus = new RtuBus({ config, segment, rng: createRng(11) });
      for (const a of attached()) {
        // The power meter was configured for another baud rate than the rest of the bus.
        const wrong = a.device === pm && fault.wrongBaud;
        bus.attach(a.device.slave, { nodeId: a.node, config: wrong ? { ...config, baud: baud === 9600 ? 19200 : 9600 } : config });
      }
      // The gateway serves unit ids 1–10 on its serial port; anything else has no route (exception 0A).
      gateway = new ModbusGateway({ ports: { 'RS-485': bus }, routes: [{ unitIds: [1, 10], port: 'RS-485' }], timeoutMs: GATEWAY_TIMEOUT_MS, retries: 0 });
      client = new ModbusTcpClient(gateway, { latencyMs: 1, firstTransactionId: nextTransactionId });
    }

    // ------------------------------------------------------------------ bus settings
    simTitle(host, 'Modbus 主站測試工具', 'frameView.ts');
    const busPanel = configPanel(host, { title: 'RS-485 匯流排', subtitle: `${CABLE_M} m 菊鏈，主站在一端` });
    selectField(busPanel.body, {
      label: '鮑率（8E1）', value: '19200',
      options: ['9600', '19200', '115200', '921600'].map((v) => ({ value: v, label: `${v} bit/s` })),
      onChange: (v) => { baud = Number(v); rebuild(); },
    });
    const faults = el('div', { class: 'fa-inline' });
    busPanel.body.append(faults);
    toggle(faults, { label: '2 號站鮑率設錯', value: false, title: '電力錶的鮑率和其他設備不同', onChange: (v) => { fault.wrongBaud = v; rebuild(); } });
    toggle(faults, { label: '新裝的模組也是位址 1', value: false, title: '遠端 I/O 模組還留在出廠位址 1，和溫度控制器重複', onChange: (v) => { fault.duplicate = v; rebuild(); } });
    toggle(faults, { label: '拿掉終端電阻', value: false, title: '兩端的 120 Ω 終端電阻都沒有接', onChange: (v) => { fault.noTermination = v; rebuild(); } });
    const lineCheck = note(host, '');

    // ------------------------------------------------------------------ request form
    const reqPanel = configPanel(host, { title: '請求', subtitle: '主站要問誰、問什麼' });
    const unitField = numberField(reqPanel.body, { label: '從站位址', value: 1, min: 0, max: 247, integer: true, width: '7ch', hint: '1–247；0 = 廣播', onChange: () => requestChanged() });
    const fcField = selectField(reqPanel.body, {
      label: '功能碼', value: '4',
      options: FUNCTION_CODES.map((c) => ({ value: String(c), label: `${String(c).padStart(2, '0')} ${FUNCTIONS[c].zh}` })),
      onChange: () => { syncFields(); requestChanged(); },
    });
    const addrField = numberField(reqPanel.body, { label: '起始位址', value: 0, min: 0, max: 65535, integer: true, width: '9ch', hint: '從 0 起算', onChange: () => requestChanged() });
    const qtyField = numberField(reqPanel.body, { label: '數量', value: 3, min: 1, max: 2000, integer: true, width: '8ch', onChange: () => requestChanged() });
    const valField = textField(reqPanel.body, {
      label: '寫入值', value: '100', mono: true, width: '14ch', hint: '多個值用逗號分隔；線圈寫 1 / 0',
      validate: (v) => { const r = parseForm(v); return 'error' in r ? r.error : null; },
      onInput: () => requestChanged(), onChange: () => requestChanged(),
    });
    const sendBtn = button(reqPanel.footer, { label: '送出請求', variant: 'primary', small: true, onClick: () => send() });
    const problemNote = el('span', { class: 'fa-field-hint' });
    reqPanel.footer.append(problemNote);

    function parseNumber(token: string): number | null {
      const t = token.toLowerCase();
      if (/^-?\d+$/.test(t)) return Number(t);
      if (/^0x[0-9a-f]{1,4}$/.test(t)) return parseInt(t.slice(2), 16);
      return null;
    }

    /** The form as a request; `text` overrides the value field while it is being validated. */
    function parseForm(text = valField.value): { req: ModbusRequest } | { error: string } {
      const fc = Number(fcField.value) as FunctionCode;
      const address = addrField.value;
      if (fc <= 4) return { req: { fc: fc as 1 | 2 | 3 | 4, address, quantity: qtyField.value } };
      const tokens = text.split(/[\s,]+/).filter(Boolean);
      if (!tokens.length) return { error: '請輸入要寫入的值' };
      if (fc === 5 || fc === 15) {
        const bits: boolean[] = [];
        for (const t of tokens) {
          if (/^(1|on)$/i.test(t)) bits.push(true);
          else if (/^(0|off)$/i.test(t)) bits.push(false);
          else return { error: '線圈只能寫 1（ON）或 0（OFF）' };
        }
        if (fc === 15) return { req: { fc: 15, address, values: bits } };
        return bits.length === 1 ? { req: { fc: 5, address, value: bits[0] } } : { error: 'FC 05 一次只寫一個線圈' };
      }
      const words: number[] = [];
      for (const t of tokens) {
        const n = parseNumber(t);
        if (n === null || n < -32768 || n > 65535) return { error: '請輸入 −32768…65535 的整數，或 0x 開頭的十六進位' };
        words.push(n & 0xffff);
      }
      if (fc === 16) return { req: { fc: 16, address, values: words } };
      return words.length === 1 ? { req: { fc: 6, address, value: words[0] } } : { error: 'FC 06 一次只寫一個暫存器' };
    }

    /** Reads need a quantity, writes need values. */
    function syncFields(): void {
      const fc = Number(fcField.value);
      qtyField.el.style.display = fc <= 4 ? '' : 'none';
      valField.el.style.display = fc <= 4 ? 'none' : '';
      if (fc > 4 && 'error' in parseForm()) valField.set(fc === 5 ? '1' : fc === 15 ? '1,0,1,1' : fc === 16 ? '100, 200' : '100', { silent: true });
      else valField.set(valField.value, { silent: true }); // re-validate for the new function code
    }

    function setForm(unit: number, fc: FunctionCode, address: number, quantityOrValues: number | string): void {
      unitField.set(unit, { silent: true });
      fcField.set(String(fc), { silent: true });
      addrField.set(address, { silent: true });
      if (typeof quantityOrValues === 'number') qtyField.set(quantityOrValues, { silent: true });
      else valField.set(quantityOrValues, { silent: true });
      syncFields();
      requestChanged();
    }

    presetChips(host, [
      { label: '讀溫度控制器', title: '站 1：FC 04，位址 0 起 3 個輸入暫存器（PV、MV、狀態字）', apply: () => setForm(1, 4, 0, 3) },
      { label: '讀電力錶電壓', title: '站 2：FC 04，位址 0 起 2 個暫存器 = 一個 float32', apply: () => setForm(2, 4, 0, 2) },
      { label: '設定溫度 80 °C', title: '站 1：FC 06，把 800 寫入保持暫存器 0（單位 0.1 °C）', apply: () => setForm(1, 6, 0, '800') },
      { label: '啟動變頻器 30 Hz', title: '站 3：FC 16，控制字 = 1（RUN）、頻率命令 = 3000（0.01 Hz）', apply: () => setForm(3, 16, 0x2000, '1, 3000') },
      { label: '讀變頻器狀態', title: '站 3：FC 03，位址 0x2100 起 4 個暫存器', apply: () => setForm(3, 3, 0x2100, 4) },
      { label: '不存在的位址', title: '站 1 沒有保持暫存器 50 → 例外碼 02', apply: () => setForm(1, 3, 50, 2) },
      { label: '不支援的功能碼', title: '電力錶沒有線圈 → 例外碼 01', apply: () => setForm(2, 1, 0, 8) },
      { label: '沒有這個站', title: '位址 9 沒有設備：直連會逾時，經閘道器會收到例外碼 0B', apply: () => setForm(9, 3, 0, 1) },
    ], { label: '範例' });

    // ------------------------------------------------------------------ RTU frames and result
    const tones: FrameViewTone[] = ['addr', 'fc', 'data', 'crc', 'mbap', 'error'];
    frameLegend(host, tones.map((tone) => ({ tone, label: FRAME_TONE_LABELS[tone as keyof typeof FRAME_TONE_LABELS] })));
    const reqView = frameView(host, { title: '請求（RTU）：主站 → 從站', bytes: [], fields: [] });
    const resultRow = el('div', { class: 'fa-inline' });
    host.append(resultRow);
    const pill = statusPill(resultRow, { text: '尚未送出', tone: 'muted' });
    const timing = el('span', { class: 'fa-field-hint' });
    resultRow.append(timing);
    const resView = frameView(host, { title: '回應（RTU）：從站 → 主站', bytes: [], fields: [], hint: '點選欄位看說明。' });
    const explain = el('div', { class: 'fa-note' });
    host.append(explain);
    /** A table cell with a small grey monospace second line (keeps the tables narrow enough for a phone). */
    const twoLines = (main: string, sub: string, nowrap = false): HTMLElement =>
      el('div', {}, main, el('div', { style: { fontFamily: 'var(--mono)', fontSize: '0.72rem', color: 'var(--fg-muted)', whiteSpace: nowrap ? 'nowrap' : 'normal' } }, sub));
    const slaveTable = dataTable<{ node: string; unit: number; model: string; cfg: string; outcome: string; received: string }>(host, {
      caption: '每一台從站對這個請求的看法',
      compact: true,
      rowKey: (r) => r.node,
      columns: [
        { key: 'node', label: '從站', render: (r) => twoLines(`${r.node} · ${r.model}`, `位址 ${r.unit} · ${r.cfg}`, true) },
        { key: 'outcome', label: '它收到什麼、怎麼處理', render: (r) => twoLines(r.outcome, r.received) },
      ],
    });
    const log = logConsole(host, { title: 'RS-485 事件時間軸', height: 170, placeholder: '（送出請求後，這裡列出匯流排上發生的每一件事；時間從請求的第一個位元起算）' });

    // ------------------------------------------------------------------ the same request as Modbus TCP
    simTitle(host, '同一個請求改走 Modbus TCP', 'tcp.ts · gateway.ts');
    note(host, `PC（Modbus TCP 用戶端，埠 502）→ 閘道器 → 同一條 RS-485。PDU 完全相同；前面換成 MBAP 標頭，後面不需要 CRC。閘道器只把單元識別碼 1–10 轉到序列埠，序列側逾時 ${GATEWAY_TIMEOUT_MS} ms。匯流排上一次只能有一個主站，所以「送出請求」會先由上面的 RTU 主站直接送一次，再由閘道器代送一次。`);
    const tcpReqView = frameView(host, { title: '請求（Modbus TCP）：用戶端 → 閘道器', bytes: [], fields: [] });
    const tcpRow = el('div', { class: 'fa-inline' });
    host.append(tcpRow);
    const tcpPill = statusPill(tcpRow, { text: '尚未送出', tone: 'muted' });
    const tcpTiming = el('span', { class: 'fa-field-hint' });
    tcpRow.append(tcpTiming);
    const tcpResView = frameView(host, { title: '回應（Modbus TCP）：閘道器 → 用戶端', bytes: [], fields: [], hint: '點選欄位看說明。' });
    const gwLog = logConsole(host, { title: '閘道器事件', height: 120, placeholder: '（時間從閘道器收到 TCP 請求起算）' });

    // ------------------------------------------------------------------ register map of the addressed device
    const mapTitle = simTitle(host, '設備暫存器表');
    const mapTable = dataTable<RegisterDoc>(host, {
      compact: true, maxHeight: 210, empty: '這個位址上沒有設備。',
      rowKey: (d) => `${d.table}:${d.address}`,
      onRowClick: (d) => setForm(unitField.value, READ_FC[d.table], d.address, d.length),
      columns: [
        { key: 'reference', label: '參考編號', render: (d) => twoLines(String(d.reference), `位址 ${d.address}${d.address > 255 ? ` (0x${hex4(d.address)})` : ''}`, true) },
        { key: 'zh', label: '名稱與格式', render: (d) => twoLines(d.zh, `${d.type}${d.length > 1 ? ` · ${d.length} 個暫存器` : ''}${d.scale && d.scale !== 1 ? ` · ×${d.scale}` : ''}${d.unit ? ` ${d.unit}` : ''}`) },
        { key: 'access', label: '存取', align: 'center' },
      ],
    });
    note(host, '點一列就把它填進請求表單（用讀取的功能碼）。每按一次「送出請求」，設備的製程時間前進 1 秒。');

    // ------------------------------------------------------------------ behaviour
    const pointName = (unit: number) => (table: ModbusTable, address: number): string | undefined =>
      deviceFor(unit)?.registers.find((d) => d.table === table && address >= d.address && address < d.address + d.length)?.zh;

    function showSlaves(tx?: RtuTransaction): void {
      slaveTable.setRows(attached().map((a) => {
        const att = bus.attachments.find((x) => x.nodeId === a.node);
        const view = tx?.slaves.find((s) => s.nodeId === a.node);
        return {
          node: a.node, unit: a.device.slave.unitId, model: a.device.model,
          cfg: att ? formatUartConfig(att.config) : '–',
          received: view ? (view.received.length ? hexBytes(view.received) : '（沒有收到任何字元）') : '',
          outcome: view ? describeSlaveOutcome(view.outcome) : '–',
        };
      }));
      slaveTable.highlight(tx ? tx.slaves.filter((s) => s.outcome === 'accepted').map((s) => s.nodeId) : []);
    }

    function showMap(): void {
      const device = deviceFor(unitField.value);
      mapTitle.textContent = device ? `設備暫存器表：站 ${device.slave.unitId} ${device.zh}（${device.model}）` : '設備暫存器表';
      mapTable.setRows(device ? device.registers : []);
    }

    function showLineCheck(): void {
      const issues = analyzeSegment(segment).issues;
      const parts = issues.map((i) => { const d = describeIssue(i); return `${i.severity === 'error' ? '✖' : '⚠'} ${d.title}：${d.text}`; });
      if (fault.noTermination && baud <= 115200) parts.push(`在 ${baud} bit/s、${CABLE_M} m 上，反射在位元取樣前早已衰減，所以通訊通常照樣正常——這正是這個安裝錯誤常被忽略的原因。把鮑率調到 921600 再試。`);
      lineCheck.textContent = parts.length ? `線路檢查　${parts.join('　')}` : '線路檢查　兩端各有一顆終端電阻、主站提供偏壓：沒有發現問題。';
    }

    /** The request changed: show its frames and forget the old answers. */
    function requestChanged(): void {
      const parsed = parseForm();
      const ok = 'req' in parsed && unitField.valid && addrField.valid && (Number(fcField.value) > 4 || qtyField.valid);
      sendBtn.disabled = !ok;
      showMap();
      if (!('req' in parsed)) { problemNote.textContent = ''; return; }
      const unit = unitField.value;
      const pdu = buildRequest(parsed.req);
      const rtu = buildRtuFrame(unit, pdu);
      const tcp = buildTcpFrame(nextTransactionId, unit, pdu);
      const context = { pointName: pointName(unit) };
      reqView.set(rtu, describeRtuFrame(rtu, 'request', context));
      tcpReqView.set(tcp, describeTcpFrame(tcp, 'request', context));
      const problem = validateRequest(parsed.req);
      problemNote.textContent = problem
        ? `⚠ ${problem.field === 'quantity' ? '數量超出這個功能碼的上限' : problem.field === 'address' ? '位址範圍超出 0–65535' : '寫入值不合規範'}：照樣可以送出，設備應回例外碼 0${problem.exception}。`
        : unit === 0 && Number(fcField.value) <= 4 ? '⚠ 廣播（位址 0）只對寫入有意義：沒有任何從站會回應。' : '';
      pill.set('尚未送出', 'muted');
      tcpPill.set('尚未送出', 'muted');
      timing.textContent = '';
      tcpTiming.textContent = '';
      explain.replaceChildren();
      resView.clear('（還沒有回應：按「送出請求」）');
      tcpResView.clear('（還沒有回應）');
      showSlaves();
    }

    function showRtu(tx: RtuTransaction, req: ModbusRequest): void {
      const context = { requestPdu: tx.request.pdu, pointName: pointName(tx.unitId) };
      const status = describeStatus(tx.status, tx.exceptionCode);
      pill.set(status.title, statusTone(tx.status));
      const ms = (v: number | undefined): string => (v === undefined ? '–' : `${v.toFixed(2)} ms`);
      timing.textContent = `請求 ${ms(tx.requestMs)} · 從站反應 ${ms(tx.turnaroundMs)} · 回應 ${ms(tx.responseMs)} · 合計 ${ms(tx.totalMs)}`;
      // What the master's UART actually read: a valid response, a damaged one, or nothing.
      const bytes = tx.response?.bytes ?? tx.seenByMaster ?? [];
      if (bytes.length) resView.set(bytes, describeRtuFrame(bytes, 'response', context));
      else resView.clear(tx.status === 'broadcast' ? '（廣播：從站照做，但都不回應）' : '（主站沒有收到任何位元組）');
      const device = deviceFor(tx.unitId);
      const values = tx.status === 'ok' && device && tx.response?.parsed ? interpret(device, req, tx.response.parsed) : [];
      explain.replaceChildren(status.text, values.length ? ` 解讀：${values.join('、')}。` : '');
      if (status.hints.length) explain.append(el('ul', { style: { margin: '0.25rem 0 0', paddingLeft: '1.3rem' } }, status.hints.map((h) => el('li', {}, h))));
      showSlaves(tx);
      log.log(`── 第 ${sent} 筆：站 ${tx.unitId}，${FUNCTIONS[req.fc].zh} ──`, { level: 'muted' });
      for (const ev of tx.events) log.log(describeRtuEvent(ev), { level: rtuLevel(ev), t: `${ev.tMs.toFixed(2)} ms` });
    }

    function showTcp(tx: TcpTransaction): void {
      const result = gateway.last;
      const context = { requestPdu: tx.request.pdu, pointName: pointName(tx.unitId) };
      tcpReqView.set(tx.request.bytes, describeTcpFrame(tx.request.bytes, 'request', context));
      if (tx.response) tcpResView.set(tx.response.bytes, describeTcpFrame(tx.response.bytes, 'response', context));
      else tcpResView.clear('（用戶端沒有收到回應）');
      if (result?.status === 'broadcast') tcpPill.set('廣播：閘道器轉送後不回應', 'accent');
      else tcpPill.set(describeStatus(tx.status, tx.exceptionCode).title, statusTone(tx.status));
      tcpTiming.textContent = `交易識別碼 ${tx.transactionId} · ${tx.response ? `${tx.totalMs.toFixed(1)} ms` : `等了 ${tx.totalMs.toFixed(0)} ms`}${result?.exceptionSource === 'gateway' ? ' · 這個例外是閘道器產生的' : ''}`;
      gwLog.log(`── 第 ${sent} 筆：交易識別碼 ${tx.transactionId} ──`, { level: 'muted' });
      for (const ev of result?.events ?? []) gwLog.log(describeGatewayEvent(ev), { level: gatewayLevel(ev), t: `${ev.tMs.toFixed(2)} ms` });
    }

    function send(): void {
      const parsed = parseForm();
      if (!('req' in parsed) || sendBtn.disabled) return;
      sent += 1;
      for (const d of [tc, pm, vfd, rio]) d.tick(1);
      const unit = unitField.value;
      const pdu = buildRequest(parsed.req);
      // 1) The RTU master talks to the bus directly.
      showRtu(bus.transact(unit, pdu, { timeoutMs: MASTER_TIMEOUT_MS }), parsed.req);
      // 2) Then the same PDU arrives from a TCP client and the gateway becomes the bus master.
      const tcp = client.transact(unit, pdu, { timeoutMs: TCP_TIMEOUT_MS, atMs: bus.nowMs + 20 });
      nextTransactionId = (tcp.transactionId + 1) & 0xffff;
      showTcp(tcp);
    }

    /** The installation changed: new bus, same devices. */
    function rebuild(): void {
      buildBus();
      busPanel.setStatus(`${formatUartConfig(bus.config)} · ${bus.attachments.length} 台從站`, 'accent');
      showLineCheck();
      requestChanged();
    }

    syncFields();
    rebuild();
    return () => { host.replaceChildren(); };
  },
};

export default demo;
