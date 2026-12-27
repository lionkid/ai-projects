import type { LessonContext } from '@/types';
import { button, controlPanel, dataTable, el, logConsole, note, row, select, simTitle, split, statusPill, taskChecker, type Scene } from '@/ui';
import { NetDiagram } from '@/ui/netDiagram';
import { describePingResult } from '@/sim/net';
import { LearningProgress, firstFrameExits, learnLab } from './logic';
import { FAST, Player } from './player';

const IDS = ['plc1', 'hmi1', 'scada1', 'eng1'];
const KINDS = { plc1: 'plc', hmi1: 'hmi', scada1: 'server', eng1: 'laptop' } as const;

/** Steps 1–2: one switch, its MAC table, pings with a prediction, and a broadcast. */
export function learnScene(host: HTMLElement, ctx: LessonContext): Scene {
  const lab = learnLab();
  const { net, hosts } = lab;
  const sw = lab.switches.sw1;

  simTitle(host, 'SW1 怎麼決定訊框往哪裡送？', '控制網路');
  const diagram = new NetDiagram(host, { width: 452, height: 210, minScale: 0.7, ariaLabel: '四台設備接在 SW1 上' });
  diagram.addNode({ id: 'sw1', kind: 'switch', label: 'SW1', x: 226, y: 52, ports: 8 });
  IDS.forEach((id, i) => diagram.addNode({ id, kind: KINDS[id as keyof typeof KINDS], label: hosts[id].name, sublabel: hosts[id].ip, x: 52 + i * 106, y: 146, size: 44 }));
  for (const c of lab.cables) diagram.addLink(c);
  diagram.syncFromNetwork(net);

  const panel = controlPanel(host, { compact: true });
  const r1 = row(panel);
  const options = IDS.map((id) => ({ value: id, label: hosts[id].name }));
  const from = select(r1, { label: '從', value: 'eng1', options });
  const to = select(r1, { label: 'Ping', value: 'plc1', options });
  const guess = select(r1, {
    label: '預測：第一個訊框會從 SW1 的', value: '',
    options: [{ value: '', label: '（先選一個）' }, { value: '1', label: '1 個埠送出' }, { value: '2', label: '2 個埠送出' }, { value: '3', label: '3 個埠送出' }],
  });
  const r2 = row(panel);
  button(r2, { label: '送出 Ping', variant: 'primary', onClick: () => { void ping(1.2); } });
  button(r2, { label: '清空 SW1 的 MAC 表', onClick: () => clearTable() });
  const pill = statusPill(r2, { text: '尚未 Ping', tone: 'muted' });

  const bcPanel = controlPanel(host, { compact: true });
  const r3 = row(bcPanel);
  button(r3, { label: '用「從」那台送出一個廣播', variant: 'primary', onClick: () => { void broadcast(); } });
  const bcPill = statusPill(r3, { text: '尚未送出廣播', tone: 'muted' });

  const [left, right] = split(host);
  left.appendChild(el('div', { class: 'fa-note' }, 'SW1 的 MAC 位址表'));
  const table = dataTable<{ mac: string; port: number }>(left, {
    compact: true, rowKey: (e) => e.mac, empty: '（空的：還沒有學到任何設備）',
    columns: [
      { key: 'port', label: '埠', mono: true, align: 'right', width: '3em' },
      { key: 'mac', label: 'MAC 位址', mono: true },
      { key: 'dev', label: '設備', render: (e) => IDS.map((id) => hosts[id]).find((h) => h.iface().mac === e.mac)?.name ?? '？' },
    ],
  });
  const log = logConsole(right, { title: '每一跳的紀錄', height: 170 });
  note(host, '各設備的 ARP 快取保持不變，所以 Ping 直接從 ICMP 訊框開始。清空的只有交換器自己的表。');

  const player = new Player(lab, diagram, log);
  const progress = new LearningProgress();
  const check = taskChecker(ctx, { 'watch-learning': () => progress.flooded && progress.directed });

  function refresh(): void {
    const before = new Set(table.rows.map((x) => x.mac));
    const rows = sw.macTable().sort((a, b) => a.port - b.port);
    table.setRows(rows);
    table.highlight(rows.filter((x) => !before.has(x.mac)).map((x) => x.mac));
  }

  function clearTable(): void {
    player.abort();
    sw.clearMacTable();
    refresh();
    pill.set('MAC 表已清空', 'muted');
    log.log('已清空 SW1 的 MAC 表：它忘記誰在哪個埠了', { level: 'warn' });
  }

  async function ping(speed: number): Promise<void> {
    const a = hosts[from.value];
    const b = hosts[to.value];
    if (a === b) { pill.set('來源和目的是同一台', 'warn'); return; }
    const run = player.begin();
    const predicted = guess.value ? Number(guess.value) : null;
    const tableWasEmpty = sw.macTable().length === 0;
    const mark = net.traceMark;
    const t0 = net.timeMs;
    const job = a.ping(b.ip, { count: 1 });
    net.runUntilIdle();
    const events = net.traceSince(mark);
    const exits = firstFrameExits(events, 'sw1');
    log.log(`${a.name}> ping ${b.ip}`, { level: 'tx' });
    pill.set('傳送中…', 'accent');
    if (!(await player.play(run, events, t0, { speed }))) { refresh(); return; }
    refresh();
    log.log(describePingResult(job.results[0], b.ip), { level: job.ok ? 'ok' : 'error' });
    const fact = exits.length > 1 ? `泛洪：第一個訊框從 port ${exits.join('、')} 送出` : `第一個訊框只從 port ${exits[0]} 送出`;
    if (predicted === null) pill.set(`${fact}（這次沒有預測）`, 'muted');
    else pill.set(`${fact}，預測${predicted === exits.length ? '正確' : '錯誤'}`, predicted === exits.length ? 'ok' : 'danger');
    guess.set('', { silent: true });
    progress.record({ tableWasEmpty, ok: job.ok, exits: exits.length, predicted });
    check();
  }

  async function broadcast(): Promise<void> {
    const a = hosts[from.value];
    const run = player.begin();
    const mark = net.traceMark;
    const t0 = net.timeMs;
    a.announce();
    net.runUntilIdle();
    const events = net.traceSince(mark);
    bcPill.set('傳送中…', 'accent');
    log.log(`${a.name} 送出廣播，目的 MAC = FF:FF:FF:FF:FF:FF`, { level: 'tx' });
    const finished = await player.play(run, events, t0);
    refresh();
    if (!finished) return;
    const reached = IDS.filter((id) => id !== a.id && events.some((e) => e.device === id && (e.kind === 'receive' || e.kind === 'deliver')));
    bcPill.set(`到達 ${reached.length} 台：${reached.map((id) => hosts[id].name).join('、')}`, 'warn');
  }

  refresh();
  table.highlight([]);
  return {
    destroy() { player.abort(); diagram.destroy(); },
    onStep(i) { bcPanel.style.display = i === 0 ? 'none' : ''; },
    async solve(taskId) {
      if (taskId !== 'watch-learning') return;
      from.set('eng1');
      to.set('plc1');
      clearTable();
      guess.set('3');
      await ping(FAST);
      log.log('表是空的 → 泛洪。但 SW1 已經從來源 MAC 學到 ENG1 與 PLC1，再 Ping 一次就只走一個埠。', { level: 'ok' });
      guess.set('1');
      await ping(FAST);
    },
  };
}
