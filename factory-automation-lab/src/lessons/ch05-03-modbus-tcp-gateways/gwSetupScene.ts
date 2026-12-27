import type { LessonContext } from '@/types';
import { button, configPanel, el, ipField, logConsole, note, numberField, selectField, simTitle, statusPill, tabs, taskChecker, type Scene } from '@/ui';
import { NetDiagram } from '@/ui/netDiagram';
import { describePingResult } from '@/sim/net';
import type { Parity } from '@/sim/serial';
import { ADDR, BUS_CONFIG, GATEWAY_FACTORY, GW_LINK, MASK, ModbusPlant, STATIONS, type GatewaySettings } from './logic';
import './lesson.css';

type BaudText = '9600' | '19200' | '38400' | '115200';

/** Step 3: install and configure GW1, then prove both of its sides. */
export function gwSetupScene(host: HTMLElement, ctx: LessonContext): Scene {
  const plant = new ModbusPlant({ gateway: { ...GATEWAY_FACTORY }, gatewayPort: null });
  const timers: number[] = [];
  let disposed = false;
  // Both proofs must hold for the settings that are active now: every change clears them.
  let pingOk = false;
  let scanOk = false;

  simTitle(host, '安裝閘道器 GW1', '出廠狀態，網路線還沒插');
  const diagram = new NetDiagram(host, { width: 440, height: 290, minScale: 0.7, ariaLabel: 'SW1 接 SCADA1 與 PLC1；GW1 後方的 RS-485 匯流排接 TC1、PM1、VFD1' });
  diagram
    .addNode({ id: 'sw1', kind: 'switch', label: 'SW1', x: 210, y: 36, ports: 5 })
    .addNode({ id: 'scada1', kind: 'server', label: 'SCADA1', sublabel: ADDR.scada, x: 66, y: 116, size: 38 })
    .addNode({ id: 'plc1', kind: 'plc', label: 'PLC1', sublabel: ADDR.plc, x: 190, y: 116, size: 38 })
    .addNode({ id: 'gw1', kind: 'gateway', label: 'GW1', sublabel: plant.settings.ip, x: 306, y: 122, size: 38, labelSide: 'right' })
    .addNode({ id: 'tc1', kind: 'controller', label: 'TC1', sublabel: '站號 1', x: 306, y: 226, size: 38 })
    .addNode({ id: 'pm1', kind: 'meter', label: 'PM1', sublabel: '站號 2', x: 190, y: 226, size: 38 })
    .addNode({ id: 'vfd1', kind: 'drive', label: 'VFD1', sublabel: '站號 3', x: 66, y: 226, size: 38 })
    .addLink({ id: 'c-scada', a: 'sw1:1', b: 'scada1' })
    .addLink({ id: 'c-plc', a: 'sw1:2', b: 'plc1' })
    .addLink({ id: 'bus-1', a: 'gw1', b: 'tc1', kind: 'serial', label: 'RS-485' })
    .addLink({ id: 'bus-2', a: 'tc1', b: 'pm1', kind: 'serial' })
    .addLink({ id: 'bus-3', a: 'pm1', b: 'vfd1', kind: 'serial' });
  diagram.syncFromNetwork(plant.net);

  const actions = el('div', { class: 'l0503-actions' });
  host.append(actions);
  const cable = button(actions, { label: '', small: true, onClick: () => { if (plant.gatewayPort === null) plug(); else unplug(); } });
  button(actions, { label: `SCADA1：ping ${ADDR.gw}`, small: true, variant: 'primary', onClick: () => doPing() });
  button(actions, { label: 'GW1：串列測試', small: true, variant: 'primary', title: '閘道器依序詢問站號 1、2、3', onClick: () => doScan() });
  const checks = el('div', { class: 'fa-inline' });
  const netPill = statusPill(checks, { text: '', tone: 'muted' });
  const busPill = statusPill(checks, { text: '', tone: 'muted' });
  host.append(checks);

  const panel = configPanel(host, { title: 'GW1 設定頁', subtitle: '工程筆電直接連上 GW1', compact: true });
  const pages = tabs(panel.body, [{ id: 'net', label: '網路' }, { id: 'serial', label: '串列埠' }, { id: 'modbus', label: 'Modbus' }]);
  pages.el.style.gridColumn = '1 / -1';
  const grid = (id: 'net' | 'serial' | 'modbus'): HTMLElement => {
    const g = el('div', { class: 'l0503-fields' });
    pages.panels[id].append(g);
    return g;
  };
  const dirty = (): void => panel.setStatus('有變更尚未套用', 'warn');
  const s0 = plant.settings;
  const netPage = grid('net');
  const f = {
    ip: ipField(netPage, { label: 'IP 位址', value: s0.ip, width: '16ch', onChange: dirty }),
    mask: ipField(netPage, { label: '子網路遮罩', value: s0.mask, width: '16ch', onChange: dirty }),
    gateway: ipField(netPage, { label: '預設閘道', value: s0.gateway, width: '16ch', allowEmpty: true, placeholder: '（可留空）', hint: '只有跨網段才需要', onChange: dirty }),
    baud: null as unknown as ReturnType<typeof selectField<BaudText>>,
    parity: null as unknown as ReturnType<typeof selectField<Parity>>,
    stop: null as unknown as ReturnType<typeof selectField<'1' | '2'>>,
    first: null as unknown as ReturnType<typeof numberField>,
    last: null as unknown as ReturnType<typeof numberField>,
    timeout: null as unknown as ReturnType<typeof numberField>,
    retries: null as unknown as ReturnType<typeof numberField>,
  };
  const serialPage = grid('serial');
  f.baud = selectField<BaudText>(serialPage, { label: '鮑率', value: String(s0.baud) as BaudText, options: (['9600', '19200', '38400', '115200'] as const).map((v) => ({ value: v, label: `${v} bit/s` })), onChange: dirty });
  f.parity = selectField<Parity>(serialPage, { label: '同位元', value: s0.parity, options: [{ value: 'N', label: 'N 無' }, { value: 'E', label: 'E 偶同位' }, { value: 'O', label: 'O 奇同位' }], onChange: dirty });
  f.stop = selectField<'1' | '2'>(serialPage, { label: '停止位元', value: String(s0.stopBits) as '1' | '2', options: [{ value: '1', label: '1' }, { value: '2', label: '2' }], onChange: dirty });
  note(pages.panels.serial, '資料位元固定為 8。匯流排上的 TC1、PM1、VFD1 都設為 19200 8E1。');
  const modbusPage = grid('modbus');
  f.first = numberField(modbusPage, { label: 'Unit ID 從', value: s0.unitFirst, min: 1, max: 247, integer: true, width: '7ch', onChange: dirty });
  f.last = numberField(modbusPage, { label: '到', value: s0.unitLast, min: 1, max: 247, integer: true, width: '7ch', onChange: dirty });
  f.timeout = numberField(modbusPage, { label: '從站逾時', value: s0.timeoutMs, min: 50, max: 10000, integer: true, unit: 'ms', width: '12ch', onChange: dirty });
  f.retries = numberField(modbusPage, { label: '重試次數', value: s0.retries, min: 0, max: 5, integer: true, width: '6ch', onChange: dirty });
  note(pages.panels.modbus, '範圍內的 Unit ID 會轉送到 RS-485。這一步維持預設即可，逾時留到第 5 步再調。');
  button(panel.footer, { label: '套用', variant: 'primary', small: true, onClick: () => apply() });

  const log = logConsole(host, { title: '測試紀錄', height: 130, maxLines: 120, placeholder: '（按「ping」或「串列測試」，結果會列在這裡）' });

  const check = taskChecker(ctx, {
    'configure-gateway': () => pingOk && scanOk && plant.gw.ip === ADDR.gw && plant.gw.mask === MASK,
  });

  function changed(): void {
    pingOk = false;
    scanOk = false;
    for (const st of STATIONS) diagram.setNodeStatus(st.id, null);
    paint();
  }

  function paint(): void {
    const port = plant.gatewayPort;
    cable.textContent = port === null ? '插上網路線（SW1 埠 4）' : '拔掉 GW1 的網路線';
    diagram.updateNode('gw1', { sublabel: plant.settings.ip });
    netPill.set(pingOk ? '乙太網路側：通' : '乙太網路側：未驗證', pingOk ? 'ok' : 'muted');
    busPill.set(scanOk ? '串列側：3 台都有回應' : '串列側：未驗證', scanOk ? 'ok' : 'muted');
  }

  function plug(): void {
    if (!plant.plugGateway(4)) return;
    diagram.addLink({ id: GW_LINK, a: 'sw1:4', b: 'gw1' });
    diagram.syncFromNetwork(plant.net);
    log.log('GW1 的網路線插上 SW1 埠 4，連線燈亮', { level: 'info' });
    changed();
  }

  function unplug(): void {
    diagram.stop();
    plant.unplugGateway();
    diagram.removeLink(GW_LINK);
    diagram.syncFromNetwork(plant.net);
    log.log('GW1 的網路線已拔掉', { level: 'info' });
    changed();
  }

  function apply(): boolean {
    const fields = [f.ip, f.mask, f.gateway, f.first, f.last, f.timeout, f.retries];
    if (fields.some((x) => !x.valid)) { panel.setStatus('有欄位格式不正確，未套用', 'danger'); return false; }
    if (f.first.value > f.last.value) { f.last.setError('不可小於起始值'); panel.setStatus('站號範圍不正確，未套用', 'danger'); return false; }
    const next: GatewaySettings = {
      ip: f.ip.value, mask: f.mask.value, gateway: f.gateway.value, baud: Number(f.baud.value), parity: f.parity.value, stopBits: f.stop.value === '2' ? 2 : 1,
      unitFirst: f.first.value, unitLast: f.last.value, timeoutMs: f.timeout.value, retries: f.retries.value,
    };
    const issues = plant.applyGateway(next);
    changed();
    if (issues.some((i) => i.code.startsWith('invalid'))) {
      panel.setStatus('網路設定不合法，維持原位址', 'danger');
      log.log('GW1 拒絕了這組 IP／遮罩／閘道，仍使用原來的網路設定', { level: 'error' });
      return false;
    }
    panel.setStatus('已套用', 'ok');
    log.log(`GW1 已套用：${plant.gw.ip}、遮罩 ${plant.gw.mask}、串列埠 ${next.baud} 8${next.parity}${next.stopBits}`, { level: 'info' });
    return true;
  }

  function doPing(): void {
    diagram.stop();
    const p = plant.ping(ADDR.gw);
    pingOk = p.ok;
    log.log(`SCADA1> ping ${ADDR.gw}`, { level: 'tx' });
    log.log(describePingResult(p.result, ADDR.gw), { level: p.ok ? 'ok' : 'error' });
    if (!p.ok) {
      log.log(plant.gatewayPort === null ? '線索：GW1 還沒有接到交換器上。' : `線索：GW1 目前的位址是 ${plant.gw.ip}。`, { level: 'warn' });
    }
    paint();
    if (!p.ok) netPill.set('乙太網路側：不通', 'danger');
    check();
    void diagram.playTrace(p.trace, { speed: 2.2 }).then(() => { if (!disposed) diagram.clearMarks(); });
  }

  function doScan(): void {
    const probes = plant.scanSerial();
    scanOk = probes.every((p) => p.alive);
    const s = plant.settings;
    log.log(`GW1> 串列測試，${s.baud} 8${s.parity}${s.stopBits}`, { level: 'tx' });
    for (const p of probes) {
      const name = STATIONS.find((st) => st.id === p.station)?.name ?? '';
      log.log(`站號 ${p.unitId}（${name}）：${p.status === 'ok' ? '有回應' : p.alive ? '有回應（例外也算：它聽得懂）' : '沒有回應'}`, { level: p.alive ? 'ok' : 'error' });
      diagram.setNodeStatus(p.station, p.alive ? 'ok' : 'error');
    }
    if (probes.every((p) => !p.alive)) log.log('線索：三台同時沉默，通常不是設備壞了，而是串列參數不一致。', { level: 'warn' });
    paint();
    if (!scanOk) busPill.set('串列側：沒有回應', 'danger');
    check();
  }
  paint();

  return {
    destroy() {
      disposed = true;
      timers.forEach((t) => window.clearTimeout(t));
      diagram.destroy();
    },
    solve(taskId) {
      if (taskId !== 'configure-gateway') return;
      timers.splice(0).forEach((t) => window.clearTimeout(t));
      if (plant.gatewayPort === null) plug();
      const acts: (() => void)[] = [
        () => { pages.select('net'); f.ip.set(ADDR.gw); f.mask.set(MASK); f.gateway.set(ADDR.router); },
        () => {
          pages.select('serial');
          f.baud.set(String(BUS_CONFIG.baud) as BaudText);
          f.parity.set(BUS_CONFIG.parity);
          f.stop.set('1');
        },
        () => {
          f.first.set(GATEWAY_FACTORY.unitFirst); f.last.set(GATEWAY_FACTORY.unitLast);
          f.timeout.set(GATEWAY_FACTORY.timeoutMs); f.retries.set(GATEWAY_FACTORY.retries);
          log.log('示範：乙太網路側用控制網段的位址，串列側和匯流排一樣用 19200 8E1', { level: 'ok' });
          apply();
        },
        () => doPing(),
        () => doScan(),
      ];
      acts.forEach((fn, i) => timers.push(window.setTimeout(fn, 500 * (i + 1))));
    },
  };
}
