import type { LessonContext } from '@/types';
import { button, configPanel, el, logConsole, note, selectField, simTitle, taskChecker, textField, type Scene } from '@/ui';
import { NetDiagram } from '@/ui/netDiagram';
import { CommissionBench, MODULE_TYPES, PROJECT_NAME, REAL_MODULES, RIO_IP, stationNameError } from './logic';
import './lesson.css';

const MODULE_ZH: Record<string, string> = { DI16: '16 點數位輸入', DO8: '8 點數位輸出' };
const SLOTS = 3;

/** Step 3: bring a factory-new RIO1 into the project of PLC1. */
export function commissionScene(host: HTMLElement, ctx: LessonContext): Scene {
  const bench = new CommissionBench();
  let imported = false;

  simTitle(host, '把 RIO1 加入 PLC1 的組態', '組態與比對');
  const diagram = new NetDiagram(host, { width: 440, height: 190, minScale: 0.7, ariaLabel: 'PLC1 與 RIO1 經由 SW1 相連', onSelectNode: () => diagram.select(null), onSelectLink: () => diagram.select(null) });
  diagram
    .addNode({ id: 'sw1', kind: 'switch', label: 'SW1', x: 220, y: 60, ports: 4 })
    .addNode({ id: 'plc1', kind: 'plc', label: 'PLC1', sublabel: '192.168.10.10', x: 58, y: 118, size: 48 })
    .addNode({ id: 'rio1', kind: 'io', label: 'RIO1', sublabel: '尚無 IP', x: 382, y: 118, size: 48 })
    .addLink({ id: 'L1', a: 'sw1:1', b: 'plc1' })
    .addLink({ id: 'L2', a: 'sw1:4', b: 'rio1' });

  // ---------------------------------------------------------------- the real device
  const device = configPanel(host, { title: '現場的 RIO1（實體）', subtitle: '線上', compact: true });
  device.body.append(el('div', { class: 'l0504-rack' },
    el('div', {}, '通訊頭', el('small', {}, 'RIO1')),
    ...REAL_MODULES.map((m, i) => el('div', {}, m, el('small', {}, `插槽 ${i + 1}：${MODULE_ZH[m]}`)))));
  const nameNow = el('code', {}, '（空白）');
  device.body.append(el('div', { class: 'l0504-msg' }, '設備裡目前的名稱：', nameNow));
  const nameField = textField(device.body, {
    label: '新的設備名稱', value: '', placeholder: '輸入名稱', mono: true, width: '16ch', validate: stationNameError, maxLength: 60,
  });
  button(device.footer, { label: '寫入設備名稱', onClick: () => assign(nameField.value) });

  // ---------------------------------------------------------------- the project
  const project = configPanel(host, { title: 'PLC1 專案（離線）', subtitle: '工程軟體', compact: true });
  const info = el('div', { class: 'l0504-msg' }, '組態中的設備名稱：', el('code', {}, PROJECT_NAME), `，預定 IP：${RIO_IP}`);
  project.body.append(info);
  const initial = ['DI8', 'DO8', ''];
  const slots = Array.from({ length: SLOTS }, (_, i) => selectField(project.body, {
    label: `插槽 ${i + 1}`, value: initial[i],
    options: [{ value: '', label: '（空）' }, ...MODULE_TYPES.map((m) => ({ value: m as string, label: m }))],
    onChange: () => project.setStatus('尚未下載', 'warn'),
  }));
  const importBtn = button(project.footer, { label: '匯入描述檔（GSD）', onClick: () => importGsd() });
  const downloadBtn = button(project.footer, { label: '下載到 PLC1', variant: 'primary', onClick: () => download() });
  project.setStatus('尚未下載', 'warn');

  const log = logConsole(host, { title: 'PLC1 的診斷訊息', height: 150, placeholder: '先匯入描述檔，再把專案下載到 PLC1' });
  note(host, '這裡用 PROFINET 的流程示範。其他協定的步驟相近，差別在描述檔的格式與識別設備的方式。');

  const check = taskChecker(ctx, {
    'assign-device-name': () => bench.nameFound,
    'match-modules': () => bench.running,
  });

  function importGsd(): void {
    if (imported) return;
    imported = true;
    log.log('已匯入 RIO1 的描述檔：工程軟體現在認得它的模組型號', { level: 'info' });
    paint();
  }

  function download(): void {
    bench.download(slots.map((s) => s.value));
    project.setStatus('已下載', 'ok');
    log.log('專案已下載，PLC1 開始尋找設備並比對', { level: 'tx' });
    diagnose();
  }

  function assign(name: string): void {
    const err = name === '' ? '請先輸入名稱' : stationNameError(name);
    nameField.setError(err);
    if (err) return;
    bench.assignName(name);
    log.log(`已把設備名稱「${name}」寫入實體設備`, { level: 'tx' });
    if (bench.downloaded) diagnose();
    else { log.log('PLC1 還沒有專案，不會去找設備：請下載', { level: 'muted' }); paint(); }
  }

  function diagnose(): void {
    if (bench.running) {
      log.log('名稱與模組都相符，開始週期性交換 I/O 資料', { level: 'ok' });
    } else if (bench.nameFound) {
      log.log(`找到「${PROJECT_NAME}」，指派 IP ${RIO_IP}；但是模組不符，不交換 I/O 資料：`, { level: 'warn' });
      for (const d of bench.diff) log.log(`插槽 ${d.slot}：組態是 ${d.expected || '（空）'}，實體是 ${d.actual || '（空）'}`, { level: 'error' });
    } else {
      log.log(`網路上沒有設備叫「${PROJECT_NAME}」（實體設備的名稱是${bench.io.actual.name ? `「${bench.io.actual.name}」` : '空白'}）`, { level: 'error' });
    }
    paint();
    check();
  }

  function paint(): void {
    for (const s of slots) s.disabled = !imported;
    importBtn.disabled = imported;
    importBtn.textContent = imported ? '✓ 描述檔已匯入' : '匯入描述檔（GSD）';
    downloadBtn.disabled = !imported;
    const name = bench.io.actual.name;
    nameNow.textContent = name || '（空白）';
    device.setStatus(bench.running ? '資料交換中' : bench.nameFound ? '模組不符' : '未連線', bench.running ? 'ok' : bench.nameFound ? 'warn' : 'danger');
    diagram.updateNode('rio1', { sublabel: bench.rio.ip || '尚無 IP' });
    diagram.setNodeStatus('rio1', bench.running ? 'ok' : bench.nameFound ? 'warn' : 'error');
    diagram.setNodeStatus('plc1', bench.running ? 'ok' : bench.downloaded ? 'error' : null);
    diagram.setLinkState('L1', bench.running ? 'active' : 'up');
    diagram.setLinkState('L2', bench.running ? 'active' : 'up');
  }
  paint();

  return {
    destroy() {
      bench.io.destroy();
      diagram.destroy();
    },
    solve(taskId) {
      importGsd();
      if (taskId === 'match-modules') {
        slots.forEach((s, i) => s.set(REAL_MODULES[i] ?? '', { silent: true }));
        log.log('解答：照實體的順序選 DI16、DO8，再下載', { level: 'info' });
      }
      download();
      if (bench.io.actual.name !== PROJECT_NAME) {
        nameField.set(PROJECT_NAME, { silent: true });
        assign(PROJECT_NAME);
      }
    },
  };
}
