/**
 * The Modbus TCP client form used by several scenes of this lesson (IP address, unit id, function
 * code, address, quantity → one read), plus the wording that explains a result to the learner.
 */
import { button, configPanel, el, ipField, numberField, selectField, type ConfigPanelHandle, type FieldHandle, type Tone } from '@/ui';
import { describeException, describeTcpFrame, type FrameField, type RegisterDoc } from '@/sim/modbus';
import { hex2 } from '@/sim/util';
import './lesson.css';
import { decodePoints, partialPoints, type ModbusPlant, type ReadQuery, type ReadResult } from './logic';

export type ReadForm = Pick<ReadQuery, 'ip' | 'unitId' | 'fc' | 'address' | 'quantity'>;

export interface ReadToolHandle {
  panel: ConfigPanelHandle;
  /** The form as a query, or `null` while a field is invalid (the fields then show why). */
  query(): ReadForm | null;
  /** Fill in fields from code (preset rows, 「看解答」). */
  set(patch: Partial<ReadForm>): void;
  /** Press 「讀取」. */
  fire(): void;
  /** The text of the IP field as it stands, valid or not. */
  readonly ip: string;
}

/** Build the client form. `onRead` is called with a valid query when the learner presses 「讀取」. */
export function readTool(parent: HTMLElement, o: { title: string; subtitle?: string; initial: ReadForm; onRead(q: ReadForm): void }): ReadToolHandle {
  const panel = configPanel(parent, { title: o.title, subtitle: o.subtitle, compact: true });
  panel.body.classList.add('l0503-tool');
  const ip = ipField(panel.body, { label: '目標 IP 位址', value: o.initial.ip, width: '16ch', placeholder: '192.168.10.x' });
  const unit = numberField(panel.body, { label: 'Unit ID', value: o.initial.unitId, min: 0, max: 255, integer: true, width: '7ch' });
  const fc = selectField(panel.body, {
    label: '功能碼', value: String(o.initial.fc) as '3' | '4',
    options: [{ value: '3', label: '03 保持暫存器' }, { value: '4', label: '04 輸入暫存器' }],
  });
  const address = numberField(panel.body, { label: '起始位址', value: o.initial.address, min: 0, max: 65535, integer: true, width: '9ch', hint: '從 0 起算' });
  const quantity = numberField(panel.body, { label: '數量', value: o.initial.quantity, min: 1, max: 125, integer: true, width: '7ch' });
  const numbers: FieldHandle<number>[] = [unit, address, quantity];

  const query = (): ReadForm | null => {
    let ok = true;
    if (!ip.valid) { ip.setError(ip.value === '' ? '請填入要連線的 IP 位址' : '格式應為 a.b.c.d，每段 0–255'); ok = false; }
    if (numbers.some((f) => !f.valid)) ok = false;   // the field already shows its own message
    if (!ok) { panel.setStatus('請先修正紅色欄位', 'danger'); return null; }
    return { ip: ip.value, unitId: unit.value, fc: Number(fc.value) as 3 | 4, address: address.value, quantity: quantity.value };
  };
  const fire = (): void => { const q = query(); if (q) o.onRead(q); };
  button(panel.footer, { label: '讀取', variant: 'primary', small: true, onClick: fire });
  return {
    panel, query, fire,
    set(patch) {
      if (patch.ip !== undefined) ip.set(patch.ip, { silent: true });
      if (patch.unitId !== undefined) unit.set(patch.unitId, { silent: true });
      if (patch.fc !== undefined) fc.set(String(patch.fc) as '3' | '4', { silent: true });
      if (patch.address !== undefined) address.set(patch.address, { silent: true });
      if (patch.quantity !== undefined) quantity.set(patch.quantity, { silent: true });
    },
    get ip() { return ip.value; },
  };
}

export interface ReadExplanation {
  /** Short text for a status pill. */
  title: string;
  tone: Tone;
  /** One or two sentences: what SCADA1 observed and where the problem sits. */
  text: string;
  /** Decoded values of an `ok` read, one per documented point. */
  values: string[];
}

const ms = (v: number): string => (v >= 100 ? `${Math.round(v)} ms` : `${v.toFixed(1)} ms`);

/** Explain a read the way a commissioning engineer would reason about it. */
export function explainRead(r: ReadResult, plant: ModbusPlant): ReadExplanation {
  const q = r.query;
  const docs = plant.docsFor(r.target, r.station);
  switch (r.status) {
    case 'ok': {
      const values = decodePoints(docs, q.fc, q.address, r.values ?? []).map((p) => p.text);
      const partial = partialPoints(docs, q.fc, q.address, q.quantity);
      const raw = (r.values ?? []).map((v) => `0x${v.toString(16).toUpperCase().padStart(4, '0')}`).join(' ');
      let text = `回應在 ${ms(r.waitedMs)} 後回來，暫存器內容：${raw}。`;
      if (partial.length) text += `注意：「${partial[0].zh}」佔 ${partial[0].length} 個暫存器，這次只讀到其中一部分，無法換算成數值。`;
      else if (!values.length) text += '這個位址範圍在設備的位址表裡沒有對應的名稱。';
      return { title: '成功', tone: 'ok', text, values };
    }
    case 'exception': {
      const code = r.exceptionCode ?? 0;
      const d = describeException(code);
      const who = r.gateway?.exceptionSource === 'gateway' ? '這個例外是閘道器 GW1 自己產生的。'
        : r.target === 'gateway' ? '這個例外來自 RS-485 上的從站，閘道器原封不動轉交。' : '';
      return { title: `例外 ${hex2(code)}（${d.zh}）`, tone: 'warn', text: `等了 ${ms(r.waitedMs)}。${who}${d.hint}`, values: [] };
    }
    case 'refused':
      return { title: '連線被拒絕', tone: 'danger', text: `${q.ip} 有設備在，但它沒有開 TCP 埠 502：這不是一台 Modbus TCP 伺服器。檢查 IP 位址填的是不是你要找的那一台。`, values: [] };
    case 'no-route':
      return { title: '沒有路由', tone: 'danger', text: `${q.ip} 不在 SCADA1 的網段（192.168.10.0/24），而 SCADA1 沒有通往那裡的閘道。`, values: [] };
    case 'unreachable':
      return { title: '找不到主機', tone: 'danger', text: `網路上沒有設備回應 ${q.ip}。檢查 IP 位址、網路線與設備電源。`, values: [] };
    case 'bad-response':
      return { title: '回應不符', tone: 'danger', text: '收到了位元組，但它不是這個請求的回應（交易識別碼或格式對不上）。', values: [] };
    case 'timeout':
      if (r.target === 'plc') {
        return { title: '逾時', tone: 'danger', text: `TCP 連線建立了、請求也送到 PLC1，但它不回應 Unit ID ${q.unitId}：這台設備只接受 255 或 1。等了 ${ms(r.waitedMs)}。`, values: [] };
      }
      if (r.target === 'gateway') {
        return { title: '逾時', tone: 'danger', text: `請求已經到了 GW1，但 SCADA1 等了 ${ms(r.waitedMs)} 還沒有回應就放棄了。閘道器此時還在 RS-485 上等從站。`, values: [] };
      }
      if (r.stage === 'arp') {
        return { title: '逾時：找不到主機', tone: 'danger', text: `網路上沒有設備回應 ${q.ip}（ARP 沒有人回答）。檢查 IP 位址、網路線與設備電源。`, values: [] };
      }
      return { title: '逾時', tone: 'danger', text: `等了 ${ms(r.waitedMs)}，沒有收到任何回應。`, values: [] };
  }
}

/** Name of the documented point a register belongs to (for the notes in `frameView`). */
export function pointNamer(docs: RegisterDoc[]): (table: RegisterDoc['table'], address: number) => string | undefined {
  return (table, address) => docs.find((d) => d.table === table && address >= d.address && address < d.address + d.length)?.zh;
}

/** `frameView` fields of the TCP request and response of a read. */
export function tcpFields(r: ReadResult, plant: ModbusPlant): { request: FrameField[]; response: FrameField[] | null } {
  const pointName = pointNamer(plant.docsFor(r.target, r.station));
  return {
    request: describeTcpFrame(r.requestAdu, 'request', { pointName }),
    response: r.responseAdu ? describeTcpFrame(r.responseAdu, 'response', { requestPdu: r.requestPdu, pointName }) : null,
  };
}

/** A compact "data sheet" row: where a point lives and how to read it. */
export function formatDocFormat(d: RegisterDoc): string {
  const parts: string[] = [d.type];
  if (d.length > 1) parts.push(`${d.length} 個暫存器`);
  if (d.wordOrder && d.length > 1) parts.push(d.wordOrder);
  if (d.scale && d.scale !== 1) parts.push(`× ${d.scale}`);
  if (d.unit) parts.push(d.unit);
  return parts.join(' · ');
}

/** Two-line table cell: main text and a grey monospace second line. */
export function twoLines(main: string, sub: string): HTMLElement {
  return el('div', {}, main, el('div', { style: { fontFamily: 'var(--mono)', fontSize: '0.72rem', color: 'var(--fg-muted)' } }, sub));
}
