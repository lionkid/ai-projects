import type { LessonContext } from '@/types';
import { FC, buildRequest, buildTcpFrame, describeTcpFrame } from '@/sim/modbus';
import { describeRequest } from '@/sim/net';
import { button, controlPanel, createLoop, logConsole, row, select, simTitle, statusPill, svgEl, taskChecker, type Scene } from '@/ui';
import { frameView } from '@/ui/frameView';
import { NetDiagram } from '@/ui/netDiagram';
import { COILS, IP, buildFlat, send } from './logic';
import { player } from './lab';

const SPEED = 0.3; // m/s
const PITCH = 70;  // drawing units between bottles

/** Step 1: office PC, SCADA1 and PLC1 share one network; PLC1 obeys whoever writes its coils. */
export function flatScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, '扁平網路：大家都在 192.168.10.0/24', 'Modbus TCP');
  const lab = buildFlat();
  let destroyed = false;

  const diagram = new NetDiagram(host, { width: 440, height: 208, ariaLabel: '扁平網路：辦公室 PC、SCADA1 與 PLC1 接在同一台交換器' });
  diagram.addZone({ id: 'z', label: '同一個網段，中間沒有任何管制', x: 4, y: 4, w: 432, h: 200, tone: 'warn' })
    .addNode({ id: 'sw1', kind: 'switch', label: 'SW1', x: 220, y: 60, ports: 4 })
    .addNode({ id: 'scada1', kind: 'server', label: 'SCADA1', sublabel: IP.scadaFlat, x: 75, y: 136, size: 44 })
    .addNode({ id: 'pc1', kind: 'pc', label: '辦公室 PC', sublabel: IP.pcFlat, x: 220, y: 136, size: 44 })
    .addNode({ id: 'plc1', kind: 'plc', label: 'PLC1', sublabel: IP.plc1, x: 365, y: 136, size: 44 });
  for (const [id, a, b] of lab.cables) diagram.addLink({ id, a, b });
  const replay = player(diagram);

  // ---- conveyor: follows coil 0 of PLC1 with a short ramp
  let speed = SPEED;
  let offset = 0;
  const svg = svgEl('svg', { class: 'l0702-belt', viewBox: '0 0 440 74', role: 'img', 'aria-label': '輸送帶' });
  const bottles = Array.from({ length: 7 }, () => svgEl('rect', { class: 'bottle', y: 24, width: 14, height: 24, rx: 4 }));
  const rollers = Array.from({ length: 9 }, (_, i) => svgEl('circle', { class: 'roller', cx: 28 + i * 48, cy: 55, r: 4 }));
  const label = svgEl('text', { x: 10, y: 15 });
  svg.append(svgEl('rect', { class: 'belt', x: 8, y: 48, width: 424, height: 14, rx: 7 }), ...rollers, ...bottles, label);
  host.appendChild(svg);

  const paintBelt = (): void => {
    bottles.forEach((b, i) => {
      const x = (i * PITCH + offset) % (PITCH * bottles.length);
      b.setAttribute('x', String(x - 14));
      b.setAttribute('visibility', x > 24 && x < 430 ? 'visible' : 'hidden');
    });
    const stopped = speed === 0;
    label.textContent = stopped ? '輸送帶：停止（產線停擺）' : `輸送帶：${speed.toFixed(2)} m/s`;
    label.setAttribute('class', stopped ? 'stopped' : '');
  };
  const check = taskChecker(ctx, {
    'see-open-modbus': () => speed === 0 && lab.lastConveyorWrite?.src === IP.pcFlat && !lab.lastConveyorWrite.on,
  });
  const loop = createLoop((dt) => {
    const target = lab.plc.store.getBit('coils', 0) ? SPEED : 0;
    const before = speed;
    speed = target > speed ? Math.min(target, speed + 0.4 * dt) : Math.max(target, speed - 0.4 * dt);
    offset += speed * dt * 160;
    paintBelt();
    if (before !== speed) check();
  });
  paintBelt();
  loop.start();

  // ---- Modbus tool
  const panel = controlPanel(host, { compact: true });
  const from = select(panel, { label: '從哪一台送出', value: 'scada1', options: [{ value: 'scada1', label: 'SCADA1' }, { value: 'pc1', label: '辦公室 PC' }] });
  const op = select(panel, {
    label: '動作', value: 'read', options: [{ value: 'read', label: '讀取線圈（FC01）' }, { value: 'on', label: '寫入線圈 ON（FC05）' }, { value: 'off', label: '寫入線圈 OFF（FC05）' }],
    onChange: () => preview(),
  });
  const coil = select(panel, { label: 'PLC1 的線圈', value: '2', options: COILS.map((c) => ({ value: String(c.address), label: `${c.address}　${c.zh}` })), onChange: () => preview() });
  const r = row(panel);
  button(r, { label: '送出', variant: 'primary', onClick: () => { void transmit(); } });
  const pill = statusPill(r, { text: '尚未送出', tone: 'muted' });

  let tid = 1;
  const request = (): number[] => buildTcpFrame(tid, 1, buildRequest(op.value === 'read'
    ? { fc: FC.READ_COILS, address: Number(coil.value), quantity: 1 }
    : { fc: FC.WRITE_SINGLE_COIL, address: Number(coil.value), value: op.value === 'on' }));
  const view = frameView(host, { title: 'PLC1 收到的請求', bytes: request(), fields: describeTcpFrame(request(), 'request'), compact: true, hint: '找找看：哪一欄說明「我是誰、我有沒有權限」？' });
  function preview(): void { const b = request(); view.set(b, describeTcpFrame(b, 'request')); }
  const log = logConsole(host, { title: '通訊紀錄', height: 118, placeholder: '送出請求之後，PLC1 的反應會記在這裡。' });

  async function transmit(speedUp = 2): Promise<void> {
    const src = lab.hosts[from.value as 'pc1' | 'scada1'];
    const c = COILS[Number(coil.value)];
    const kind = op.value;
    preview();
    tid++;
    const { job, events } = send(lab.net, src, IP.plc1, 502, request(), kind === 'read' ? 'FC01 讀取' : 'FC05 寫入');
    pill.set(`${src.name} 送出中…`, 'accent');
    // The coil has changed in the simulation already, so the belt reacts while the frame is replayed.
    const id = replay.begin();
    if (!(await replay.play(id, events, speedUp)) || destroyed) return;
    if (job.status !== 'ok') { pill.set('沒有回應', 'danger'); log.log(describeRequest(job), { level: 'error' }); return; }
    const value = lab.plc.store.getBit('coils', c.address) ? 'ON' : 'OFF';
    pill.set('PLC1 已接受', 'ok');
    log.log(`PLC1 ← ${src.ip}（${src.name}）：${kind === 'read' ? `讀取 ${c.name} = ${value}` : `寫入 ${c.name} = ${value}，接受`}`, { level: kind === 'read' ? 'info' : 'ok' });
    if (kind !== 'read' && src === lab.hosts.pc1) log.log('PLC1 沒有問對方是誰。能連到 port 502，就能下命令。', { level: 'warn' });
  }

  return {
    destroy() { destroyed = true; loop.stop(); replay.cancel(); diagram.destroy(); },
    async solve(taskId) {
      if (taskId !== 'see-open-modbus') return;
      if (!lab.plc.store.getBit('coils', 0)) {
        // Somebody has stopped the belt already: start it again so that the effect can be seen.
        lab.plc.store.set('coils', 0, true);
        from.set('scada1', { silent: true }); op.set('on', { silent: true }); coil.set('0', { silent: true });
        await transmit(6);
        if (destroyed) return;
        speed = SPEED;
      }
      from.set('pc1', { silent: true });
      op.set('off', { silent: true });
      coil.set('0', { silent: true });
      await transmit(4);
      if (!destroyed) log.log('做法：從辦公室 PC 對線圈 0（ConveyorRunCmd）寫入 OFF。整筆請求沒有任何身分欄位。', { level: 'muted' });
    },
  };
}
