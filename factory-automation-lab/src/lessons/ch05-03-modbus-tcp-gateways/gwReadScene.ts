import type { LessonContext } from '@/types';
import { dataTable, el, note, readout, simTitle, statusPill, tabs, taskChecker, type Scene } from '@/ui';
import { frameLegend, frameView } from '@/ui/frameView';
import { SequenceDiagram } from '@/ui/sequenceDiagram';
import { FRAME_TONE_LABELS, describeRtuFrame, type RegisterDoc } from '@/sim/modbus';
import { ADDR, ModbusPlant, voltageViaGateway } from './logic';
import { explainRead, formatDocFormat, pointNamer, readTool, tcpFields, twoLines, type ReadForm } from './readTool';
import { drawRead, readActors } from './sequence';

/** SCADA1 is patient here (longer than the gateway's 3 × 1 s): timeouts are the topic of the next step. */
const CLIENT_TIMEOUT_MS = 5000;

/** Step 4: the unit id picks the station behind the gateway. */
export function gwReadScene(host: HTMLElement, ctx: LessonContext): Scene {
  const plant = new ModbusPlant();
  let voltage: number | null = null;

  simTitle(host, '經由閘道器讀 PM1', `GW1 ${ADDR.gw}：Unit ID 1–32 → RS-485`);
  const tool = readTool(host, {
    title: 'SCADA1：Modbus TCP 用戶端', subtitle: `逾時 ${CLIENT_TIMEOUT_MS} ms`,
    // The habits of step 1 (unit id 255, FC 03): behind a gateway they no longer work.
    initial: { ip: ADDR.gw, unitId: 255, fc: 3, address: 0, quantity: 1 },
    onRead: (q) => read(q),
  });
  const line = el('div', { class: 'fa-inline' });
  const pill = statusPill(line, { text: '尚未讀取', tone: 'muted' });
  const valueEl = el('strong', {});
  line.append(valueEl);
  host.append(line);
  const meterFace = readout(line, { label: 'PM1 面板顯示', unit: 'V', minWidth: '7ch' });
  const explain = note(host, 'PM1 是站號 2，電壓的位址與格式在「PM1 手冊」分頁。');

  const view = tabs(host, [{ id: 'manual', label: 'PM1 手冊' }, { id: 'seq', label: '時序' }, { id: 'frames', label: '兩側訊框' }]);
  // ---- manual
  note(view.panels.manual, '電表 PM1：Modbus RTU，站號 2。量測值是輸入暫存器（FC 04），float32 佔兩個暫存器，要一次讀完。');
  dataTable<RegisterDoc>(view.panels.manual, {
    compact: true, maxHeight: 260, rowKey: (d) => `${d.table}-${d.address}`,
    rows: plant.devices.pm1.registers.filter((d) => d.table === 'inputRegisters'),
    columns: [
      { key: 'reference', label: '參考編號', mono: true },
      { key: 'address', label: '位址', mono: true, align: 'right' },
      { key: 'zh', label: '名稱' },
      { key: 'type', label: '格式', render: (d) => twoLines(d.type, formatDocFormat(d).split(' · ').slice(1).join(' · ')) },
    ],
  });
  // ---- sequence
  const seq = new SequenceDiagram(view.panels.seq, { actors: readActors(2), maxHeight: 400, emptyText: '（按「讀取」後，這裡畫出請求經過的每一段）', ariaLabel: 'SCADA1、GW1 與從站之間的訊息' });
  // ---- frames
  frameLegend(view.panels.frames, (['mbap', 'addr', 'fc', 'data', 'crc', 'error'] as const).map((tone) => ({ tone, label: FRAME_TONE_LABELS[tone] })));
  const mk = (title: string) => frameView(view.panels.frames, { title, bytes: [], fields: [], emptyText: '（沒有訊框）' });
  const tcpReq = mk('① TCP 請求：SCADA1 → GW1');
  const rtuReq = mk('② RTU 請求：GW1 → 從站');
  const rtuRes = mk('③ RTU 回應：從站 → GW1');
  const tcpRes = mk('④ TCP 回應：GW1 → SCADA1');

  const showFace = (): void => meterFace.set(plant.meterVoltage.toFixed(1));
  showFace();
  const ticker = window.setInterval(() => { plant.tick(1); showFace(); }, 1000);
  const check = taskChecker(ctx, { 'read-via-gateway': () => voltage !== null });

  function read(q: ReadForm): void {
    const r = plant.read({ ...q, timeoutMs: CLIENT_TIMEOUT_MS });
    const ex = explainRead(r, plant);
    tool.panel.setStatus('');
    pill.set(ex.title, ex.tone);
    valueEl.textContent = ex.values.join('、');
    explain.textContent = ex.text;
    drawRead(seq, r);
    const fields = tcpFields(r, plant);
    tcpReq.set(r.requestAdu, fields.request);
    if (r.responseAdu && fields.response) tcpRes.set(r.responseAdu, fields.response); else tcpRes.clear();
    const pointName = pointNamer(plant.docsFor(r.target, r.station));
    const g = r.gateway;
    if (g?.rtuRequest) rtuReq.set(g.rtuRequest, describeRtuFrame(g.rtuRequest, 'request', { pointName }));
    else rtuReq.clear('（RS-485 上沒有送出任何東西）');
    if (g?.rtuResponse) rtuRes.set(g.rtuResponse, describeRtuFrame(g.rtuResponse, 'response', { requestPdu: r.requestPdu, pointName }));
    else rtuRes.clear('（從站沒有回應）');
    if (view.active === 'manual') view.select('seq');
    const v = voltageViaGateway(r, plant);
    if (v !== null) {
      voltage = v;
      explain.textContent = `${ex.text}換算後是 ${v.toFixed(1)} V，和讀取當下的面板數字一致（電壓會持續小幅變動）。`;
    }
    check();
  }

  return {
    destroy() {
      window.clearInterval(ticker);
      seq.destroy();
    },
    solve(taskId) {
      if (taskId !== 'read-via-gateway') return;
      // Address the gateway, name the station with the unit id, and read both registers of the float32.
      tool.set({ ip: ADDR.gw, unitId: 2, fc: 4, address: 0, quantity: 2 });
      tool.fire();
      view.select('seq');
      explain.textContent = `示範：IP 填閘道器、Unit ID 填 PM1 的站號 2、FC 04 從位址 0 讀 2 個暫存器。${explain.textContent}`;
    },
  };
}
