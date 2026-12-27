/**
 * Gallery demo: NetDiagram driven by the network simulation (`@/sim/net`).
 *
 * View 1 — a star network: IP settings of the selected device, Ping from ENG1 with the real
 * trace played back as an animation and logged hop by hop, cables that can be unplugged.
 * View 2 — three switches in a ring: the blocked port, the broadcast storm when redundancy is
 * switched off, and what a cut ring cable does to a cyclic I/O connection.
 * View 3 — cabling mode (`connectable`), the four link kinds, and a task check with `probeBroadcast`.
 */
import type { DevDemo } from '@/app/devGallery';
import { button, clear, configPanel, controlPanel, el, ipField, legend, logConsole, note, row, select, simTitle, split, statusPill, toggle } from '@/ui';
import type { LogLevel } from '@/ui';
import { NetDiagram } from '@/ui/netDiagram';
import {
  CYCLIC_FAILURE_ZH, CyclicConnection, Host, Network, RingRedundancy, Router, Switch,
  describeHostConfigIssue, describePingResult, describeStep, describeTrace, findForwardingLoop, maskToPrefix, simulateFailover,
} from '@/sim/net';
import type { TraceEvent, TraceStep } from '@/sim/net';

const MASK = '255.255.255.0';
/** Wide enough for 15 characters plus the padding of the input (the default of `ipField` clips `192.168.10.200`). */
const IP_WIDTH = '18ch';

/** Log level for a trace event: transmissions stand out, bookkeeping stays in the background. */
function levelOf(e: TraceEvent): LogLevel {
  if (e.kind === 'drop' || e.kind === 'storm' || e.kind === 'ip-conflict') return 'error';
  if (e.kind === 'send') return 'tx';
  if (e.kind === 'deliver') return 'rx';
  if (e.kind === 'forward' || e.kind === 'flood' || e.kind === 'mirror') return 'info';
  return 'muted';
}

// ============================================================================ view 1: star

function starView(host: HTMLElement): () => void {
  let disposed = false;
  const net = new Network();
  const addHost = (id: string, ip: string, gateway: string): Host => net.addDevice(new Host({ id, name: id.toUpperCase(), ip, mask: MASK, gateway }));
  const eng = addHost('eng1', '192.168.10.200', '192.168.10.1');
  const hosts = [eng, addHost('plc1', '192.168.10.10', '192.168.10.1'), addHost('hmi1', '192.168.10.20', '192.168.10.1'), addHost('rio1', '192.168.10.30', '192.168.10.1'), addHost('mes1', '10.20.0.50', '10.20.0.1')];
  const sw = net.addDevice(new Switch({ id: 'sw1', name: 'SW1', ports: 8 }));
  const r1 = net.addDevice(new Router({ id: 'r1', name: 'R1', interfaces: [{ name: 'ot', ip: '192.168.10.1', mask: MASK }, { name: 'it', ip: '10.20.0.1', mask: MASK }] }));
  const cables: [id: string, a: string, b: string][] = [
    ['L1', 'sw1:1', 'eng1'], ['L2', 'sw1:2', 'plc1'], ['L3', 'sw1:3', 'hmi1'], ['L4', 'sw1:4', 'rio1'], ['UP', 'sw1:8', 'r1:ot'], ['IT', 'r1:it', 'mes1'],
  ];
  for (const [id, a, b] of cables) net.connect(a, b, { id });
  net.runUntilIdle();
  net.clearTrace();

  simTitle(host, '星狀網路：設定位址、Ping、拔線', 'NetDiagram');
  const diagram = new NetDiagram(host, {
    width: 640, height: 330, ariaLabel: '星狀網路圖',
    onSelectNode: (id) => showNode(id),
    onSelectLink: (id) => toggleCable(id),
  });
  diagram
    .addZone({ id: 'ot', label: '控制網路 192.168.10.0/24', x: 8, y: 8, w: 430, h: 314, tone: 'accent' })
    .addZone({ id: 'it', label: '辦公室網路 10.20.0.0/24', x: 446, y: 8, w: 186, h: 314, tone: 'data' })
    .addNode({ id: 'r1', kind: 'router', label: 'R1', sublabel: 'router', x: 398.5, y: 62, ports: ['ot', 'it'] })
    .addNode({ id: 'sw1', kind: 'switch', label: 'SW1', x: 215, y: 160, ports: 8 })
    .addNode({ id: 'eng1', kind: 'laptop', label: 'ENG1', sublabel: eng.ip, x: 66, y: 258, size: 44 })
    .addNode({ id: 'plc1', kind: 'plc', label: 'PLC1', x: 170, y: 258, size: 44 })
    .addNode({ id: 'hmi1', kind: 'hmi', label: 'HMI1', x: 274, y: 258, size: 44 })
    .addNode({ id: 'rio1', kind: 'io', label: 'RIO1', x: 378, y: 258, size: 44 })
    .addNode({ id: 'mes1', kind: 'server', label: 'MES1', x: 548, y: 152 });
  for (const [id, a, b] of cables) diagram.addLink({ id, a, b });
  legend(host, [
    { color: 'var(--warn)', label: 'ARP' },
    { color: 'var(--accent)', label: 'ICMP (Ping)' },
    { color: 'var(--danger)', label: '✕ 訊框在這裡被丟棄' },
    { color: 'var(--led-green)', label: 'port 的 link 燈' },
  ]);

  const panel = controlPanel(host, { compact: true });
  const r = row(panel);
  const target = select(r, {
    label: 'Ping 目標', value: 'plc1',
    options: [
      { value: 'plc1', label: 'PLC1' }, { value: 'hmi1', label: 'HMI1' }, { value: 'rio1', label: 'RIO1（遠端 I/O）' },
      { value: 'r1', label: 'R1（預設閘道）' }, { value: 'mes1', label: 'MES1（辦公室網路）' }, { value: '192.168.10.99', label: '192.168.10.99（沒有這台裝置）' },
    ],
  });
  const speed = select(r, { label: '動畫速度', value: '1', options: [{ value: '0.5', label: '慢' }, { value: '1', label: '正常' }, { value: '2.5', label: '快' }] });
  button(r, { label: '從 ENG1 Ping', variant: 'primary', onClick: () => { void ping(); } });
  button(r, {
    label: '清空 ARP 與 MAC 表', title: '下一次 Ping 會重新看到 ARP 廣播與交換器的泛洪 (flood)',
    onClick: () => {
      for (const h of hosts) h.clearArp();
      r1.clearArp();
      sw.clearMacTable();
      log.log('已清空所有裝置的 ARP 快取與 SW1 的 MAC 位址表', { level: 'muted' });
      if (current === 'sw1') showNode('sw1');
    },
  });
  const pill = statusPill(r, { text: '尚未 Ping', tone: 'muted' });

  const [left, right] = split(host);
  const cfg = configPanel(left, { title: 'ENG1', subtitle: '工程筆電' });
  const log = logConsole(right, { title: '封包紀錄（每一跳一行）', height: 236, maxLines: 400 });
  note(host, '點一下裝置可以看它的設定並修改 IP；點一下網路線可以把它拔掉或接回去。試試看：把 ENG1 的預設閘道清空再 Ping MES1、把 HMI1 的 IP 改成和 PLC1 一樣、拔掉 PLC1 的線。');

  const ROLE: Record<string, string> = { eng1: '工程筆電', plc1: 'PLC', hmi1: '人機介面', rio1: '遠端 I/O', mes1: 'MES 伺服器', sw1: 'managed switch', r1: 'router／防火牆' };
  let current = 'eng1';
  let runId = 0;
  let finishedRun = 0;

  /** The trace being played (and its ✕ marks) no longer matches the network once cabling or settings change. */
  function abortPlayback(): void {
    diagram.clearMarks();
    if (runId === finishedRun) return;
    finishedRun = ++runId;
    diagram.stop();
    pill.set('已中止', 'muted');
    log.log('（動畫中止：網路已經改變）', { level: 'muted' });
  }

  function refresh(): void {
    diagram.syncFromNetwork(net);
    for (const h of hosts) {
      diagram.updateNode(h.id, { sublabel: h.ip || '（未設定 IP）' });
      diagram.setNodeBadge(h.id, h.ipConflict ? { text: 'IP 衝突', tone: 'danger' } : null);
      diagram.setNodeStatus(h.id, h.ipConflict ? 'error' : h.configIssues().length ? 'warn' : null);
    }
  }

  function lines(parent: HTMLElement, rows: string[]): void {
    parent.appendChild(el('div', { class: 'fa-note', style: { fontFamily: 'var(--mono)', whiteSpace: 'pre-wrap', gridColumn: '1 / -1' } }, rows.join('\n')));
  }

  function showNode(id: string): void {
    current = id;
    diagram.select(id);
    const dev = net.device(id);
    clear(cfg.body);
    clear(cfg.footer);
    cfg.setStatus('');
    cfg.setTitle(dev?.name ?? id, ROLE[id] ?? '');
    if (dev instanceof Host) {
      const fields = {
        ip: ipField(cfg.body, { label: 'IP 位址', value: dev.ip, allowEmpty: true, width: IP_WIDTH }),
        mask: ipField(cfg.body, { label: '子網路遮罩', value: dev.mask, width: IP_WIDTH }),
        gateway: ipField(cfg.body, { label: '預設閘道', value: dev.gateway, allowEmpty: true, width: IP_WIDTH, hint: '留空 = 只能和同一個子網路的裝置通訊' }),
      };
      const showIssues = (): number => {
        const issues = dev.configIssues();
        for (const f of Object.values(fields)) f.setError(null);
        for (const i of issues) fields[i.field].setError(describeHostConfigIssue(i));
        if (dev.ipConflict) fields.ip.setError(`IP 位址衝突：${dev.ipConflict.mac} 也在使用 ${dev.ipConflict.ip}`);
        return issues.length + (dev.ipConflict ? 1 : 0);
      };
      const apply = (): void => {
        if (!fields.ip.valid || !fields.mask.valid || !fields.gateway.valid) { cfg.setStatus('請先修正紅色欄位', 'danger'); return; }
        abortPlayback();
        const rejected = dev.configure({ ip: fields.ip.value, mask: fields.mask.value, gateway: fields.gateway.value }).filter((i) => i.code.startsWith('invalid'));
        net.runUntilIdle();
        refresh();
        const problems = showIssues();
        for (const i of rejected) fields[i.field].setError(describeHostConfigIssue(i));
        if (rejected.length) cfg.setStatus('設定未套用', 'danger');
        else cfg.setStatus(problems ? '已套用，但設定有問題' : '已套用', problems ? 'warn' : 'ok');
        const prefix = maskToPrefix(dev.mask);
        log.log(`${dev.name} 的設定：IP ${dev.ip || '（無）'}${prefix !== null ? `/${prefix}` : ''}，預設閘道 ${dev.gateway || '（無）'}`, { level: rejected.length ? 'warn' : 'muted' });
      };
      button(cfg.footer, { label: '套用', variant: 'primary', small: true, onClick: apply });
      if (showIssues()) cfg.setStatus('設定有問題', 'warn');
    } else if (dev instanceof Switch) {
      const table = dev.macTable();
      lines(cfg.body, table.length ? ['MAC 位址表', ...table.map((e) => `${e.mac}  →  port ${e.port}`)] : ['MAC 位址表是空的：', '還沒有任何訊框經過這台交換器。']);
      button(cfg.footer, { label: '重新整理', small: true, onClick: () => showNode(id) });
    } else if (dev instanceof Router) {
      lines(cfg.body, ['介面', ...dev.interfaces.map((i) => `${i.name}  ${i.ip}/${maskToPrefix(i.mask) ?? '?'}`), '', '路由表', ...dev.routes().map((x) => `${x.dst}  →  ${x.via || `直接連接 (${x.iface})`}`)]);
    }
  }

  function toggleCable(id: string): void {
    const link = net.link(id);
    if (!link) return;
    const wasUp = link.up;
    const mark = net.traceMark;
    abortPlayback();
    net.setLinkUp(id, !wasUp);
    for (const e of net.traceSince(mark)) if (e.kind === 'link') log.log(describeTrace(e, { network: net }), { level: wasUp ? 'warn' : 'ok' });
    diagram.select(current);
    refresh();
  }

  function targetIp(v: string): string {
    const dev = net.device(v);
    if (dev instanceof Host) return dev.ip;
    if (dev instanceof Router) return dev.iface('ot').ip;
    return v;
  }

  async function ping(): Promise<void> {
    const ip = targetIp(target.value);
    if (!ip) { log.log('目標裝置還沒有設定 IP 位址', { level: 'error' }); return; }
    const run = ++runId;
    const mark = net.traceMark;
    const t0 = net.timeMs;
    const job = eng.ping(ip, { count: 1 });
    net.runUntilIdle();
    log.log(`ENG1> ping ${ip}`, { level: 'tx' });
    pill.set('傳送中…', 'accent');
    await diagram.playTrace(net.traceSince(mark), {
      speed: Number(speed.value),
      onStep: (step: TraceStep) => {
        for (const line of describeStep(step, { network: net })) log.log(line.text, { level: levelOf(line.event), t: `${(line.event.tMs - t0).toFixed(1)} ms` });
      },
    });
    if (disposed || run !== runId) return;
    finishedRun = run;
    const result = job.results[0];
    const ok = result?.status === 'reply';
    if (result) log.log(describePingResult(result, ip), { level: ok ? 'ok' : 'error' });
    pill.set(ok ? 'Ping 成功' : 'Ping 失敗', ok ? 'ok' : 'danger');
    refresh();
    if (current === 'sw1') showNode('sw1');
  }

  refresh();
  showNode('eng1');
  return () => {
    disposed = true;
    diagram.destroy();
  };
}

// ============================================================================ view 2: ring

function ringView(host: HTMLElement): () => void {
  let disposed = false;
  const net = new Network();
  for (const id of ['sw1', 'sw2', 'sw3']) net.addDevice(new Switch({ id, name: id.toUpperCase(), ports: 8 }));
  const plc = net.addDevice(new Host({ id: 'plc1', name: 'PLC1', ip: '192.168.10.10', mask: MASK }));
  const rio = net.addDevice(new Host({ id: 'rio1', name: 'RIO1', ip: '192.168.10.30', mask: MASK }));
  const hmi = net.addDevice(new Host({ id: 'hmi1', name: 'HMI1', ip: '192.168.10.20', mask: MASK }));
  const cables: [id: string, a: string, b: string][] = [
    ['A1', 'sw1:1', 'plc1'], ['A2', 'sw2:1', 'rio1'], ['A3', 'sw3:1', 'hmi1'],
    ['ring1', 'sw1:8', 'sw2:7'], ['ring2', 'sw2:8', 'sw3:7'], ['ring3', 'sw3:8', 'sw1:7'],
  ];
  for (const [id, a, b] of cables) net.connect(a, b, { id });
  // SW1 is the ring manager: while the ring is closed it blocks its second ring port (port 7).
  const ring = new RingRedundancy(net, {
    protocol: 'mrp',
    members: { sw1: { role: 'manager', ports: [8, 7] }, sw2: { role: 'client', ports: [7, 8] }, sw3: { role: 'client', ports: [7, 8] } },
  });
  const io = new CyclicConnection(net, { controller: plc, device: rio, periodMs: 8, watchdogFactor: 3, expected: { name: 'rio1', modules: ['DI8', 'DO8'] } });
  io.start();
  net.runUntilIdle();
  net.runFor(200);
  net.clearTrace();

  simTitle(host, '環狀備援：封鎖的 port、廣播風暴、斷線後的復原', 'NetDiagram');
  const diagram = new NetDiagram(host, { width: 640, height: 300, ariaLabel: '環狀網路圖', onSelectLink: (id) => toggleCable(id) });
  diagram
    .addZone({ id: 'ot', label: '控制網路 192.168.10.0/24（三台交換器接成一個環）', x: 8, y: 8, w: 624, h: 284, tone: 'accent' })
    .addNode({ id: 'sw1', kind: 'switch', label: 'SW1', x: 110, y: 140, ports: ['1', '7', '8'] })
    .addNode({ id: 'sw2', kind: 'switch', label: 'SW2', x: 320, y: 140, ports: ['1', '7', '8'] })
    .addNode({ id: 'sw3', kind: 'switch', label: 'SW3', x: 530, y: 140, ports: ['1', '7', '8'] })
    .addNode({ id: 'plc1', kind: 'plc', label: 'PLC1', sublabel: plc.ip, x: 118.5, y: 228, size: 44 })
    .addNode({ id: 'rio1', kind: 'io', label: 'RIO1', sublabel: rio.ip, x: 328.5, y: 228, size: 44 })
    .addNode({ id: 'hmi1', kind: 'hmi', label: 'HMI1', sublabel: hmi.ip, x: 538.5, y: 228, size: 44 });
  // ring3 closes the ring behind the other two cables: the diagram gives it a lane of its own.
  for (const [id, a, b] of cables) diagram.addLink({ id, a, b, label: id.startsWith('ring') ? id : undefined });

  const panel = controlPanel(host, { compact: true });
  const r = row(panel);
  toggle(r, { label: '環狀備援 MRP（SW1 是 ring manager）', value: true, onChange: (v) => setRedundancy(v) });
  select(r, {
    label: 'I/O watchdog', value: '3',
    options: [{ value: '3', label: '3 個週期（24 ms）' }, { value: '32', label: '32 個週期（256 ms）' }],
    onChange: (v) => { io.watchdogFactor = Number(v); },
  });
  button(r, { label: 'PLC1 送出廣播 (ARP)', variant: 'primary', onClick: () => { void broadcast(); } });
  const cutBtn = button(r, { label: '切斷 ring1', onClick: () => toggleCable('ring1') });
  const r2 = row(panel);
  const ringPill = statusPill(r2, { text: '', tone: 'muted' });
  const ioPill = statusPill(r2, { text: '', tone: 'muted' });
  const log = logConsole(host, { title: '事件紀錄', height: 190, maxLines: 300 });
  note(host, 'PLC1 與 RIO1 之間有一條每 8 ms 交換一次資料的 cyclic I/O 連線。點環上的任何一條線可以把它切斷或接回；關掉備援後再送一次廣播，就會看到廣播風暴。');

  let runId = 0;
  let finishedRun = 0;

  function abortPlayback(): void {
    diagram.clearMarks();
    if (runId === finishedRun) return;
    finishedRun = ++runId;
    diagram.stop();
    log.log('（動畫中止：網路已經改變）', { level: 'muted' });
  }

  function sync(): void {
    diagram.syncFromNetwork(net);
    const storm = net.stats.storm;
    for (const id of ['sw1', 'sw2', 'sw3']) diagram.setNodeStatus(id, storm ? 'error' : null);
    diagram.setNodeBadge('sw1', ring.enabled ? { text: 'ring manager', tone: 'accent' } : null);
    if (storm) ringPill.set('廣播風暴！交換器被塞滿', 'danger');
    else if (!ring.enabled) ringPill.set(findForwardingLoop(net) ? '沒有備援協定：環 = 迴圈 (loop)' : '沒有備援協定（環已斷開，暫時沒有迴圈）', 'warn');
    else if (ring.status.closed) ringPill.set('環閉合：SW1 的 port 7 封鎖，當作備用路徑', 'ok');
    else ringPill.set('環斷開：所有 ring port 都在轉送，沒有備用路徑了', 'warn');
    ioPill.set(io.state === 'running' ? 'I/O 連線：資料交換中' : 'I/O 連線：中斷', io.state === 'running' ? 'ok' : 'danger');
    cutBtn.textContent = net.link('ring1')?.up ? '切斷 ring1' : '接回 ring1';
  }

  /** Let simulated time pass and report what happened to the I/O connection and the ring meanwhile. */
  function settle(ms: number, t0: number, h0: number, rec0: number, lost0: number): void {
    net.runFor(ms);
    const items: { t: number; text: string; level: LogLevel }[] = [];
    for (const h of io.history.slice(h0)) {
      if (h.state === 'running') items.push({ t: h.tMs - t0, text: 'PLC1 重新找到 RIO1，I/O 連線恢復', level: 'ok' });
      else if (h.state === 'failed' && h.failure === 'watchdog') {
        items.push({ t: h.tMs - t0, text: `PLC1 的 watchdog 逾時：連續 ${io.watchdogFactor} 個週期沒有收到 RIO1 的資料 → I/O 連線中斷，RIO1 的輸出進入安全狀態`, level: 'error' });
      } else if (h.state === 'failed' && h.failure) items.push({ t: h.tMs - t0, text: `PLC1 嘗試重新連線失敗：${CYCLIC_FAILURE_ZH[h.failure]}`, level: 'warn' });
    }
    if (ring.recoveries > rec0 && ring.lastRecoveredMs !== null) {
      items.push({ t: ring.lastRecoveredMs - t0, text: 'SW1（ring manager）發現環斷了，打開原本封鎖的 port 7：流量改走另一邊', level: 'ok' });
    }
    items.sort((a, b) => a.t - b.t);
    for (const it of items) log.log(it.text, { level: it.level, t: `+${Math.round(it.t)} ms` });
    const lost = io.stats.lost.controller - lost0;
    if (!items.some((it) => it.level === 'error') && io.state === 'running' && lost > 0) {
      log.log(`I/O 連線撐過去了：只遺失 ${lost} 個週期，還在 watchdog 容許的 ${io.watchdogFactor} 個以內`, { level: 'ok' });
    }
  }

  function setRedundancy(on: boolean): void {
    abortPlayback();
    const snapshot = [net.timeMs, io.history.length, ring.recoveries, io.stats.lost.controller] as const;
    ring.enabled = on;
    log.log(on ? '啟用 MRP：SW1 封鎖 port 7，環上不再有迴圈' : '停用備援協定：三台交換器之間現在是一個迴圈 (loop)。目前還沒事——等第一個廣播訊框出現…', { level: on ? 'ok' : 'warn' });
    settle(1500, ...snapshot);
    sync();
  }

  function toggleCable(id: string): void {
    const link = net.link(id);
    if (!link) return;
    abortPlayback();
    diagram.select(null);
    const snapshot = [net.timeMs, io.history.length, ring.recoveries, io.stats.lost.controller] as const;
    if (link.up) {
      const f = simulateFailover(net, { linkId: id, protocol: ring.enabled ? 'mrp' : 'none', cyclic: { periodMs: io.periodMs, watchdogFactor: io.watchdogFactor } });
      net.setLinkUp(id, false);
      log.log(`✂ 切斷 ${id}`, { level: 'warn' });
      if (f.standby) log.log('這條線接在被封鎖的 port 上，本來就沒有流量：通訊不受影響，但備用路徑沒了', { level: 'muted' });
      else if (!f.recovered) log.log('這條線沒有備用路徑：線不接回去，通訊就不會恢復', { level: 'error' });
      else log.log(`預估：MRP 約 ${f.recoveryMs} ms 後切換完成，期間遺失約 ${f.lostCycles} 個週期；watchdog 時間 ${f.watchdogMs} ms → ${f.watchdogTripped ? '會逾時' : '撐得過'}`, { level: 'info' });
    } else {
      net.setLinkUp(id, true);
      log.log(`接回 ${id}${ring.enabled && id.startsWith('ring') ? '：環重新閉合，SW1 再次封鎖 port 7' : ''}`, { level: 'ok' });
    }
    settle(2500, ...snapshot);
    sync();
  }

  async function broadcast(): Promise<void> {
    const run = ++runId;
    plc.clearArp();
    const mark = net.traceMark;
    const t0 = net.timeMs;
    const job = plc.ping(hmi.ip, { count: 1 });
    net.runUntilIdle();
    const storm = net.stats.storm;
    log.log(`PLC1> ping ${hmi.ip}（ARP 快取是空的，所以先送出 ARP 廣播）`, { level: 'tx' });
    let shown = 0;
    let hidden = 0;
    await diagram.playTrace(net.traceSince(mark), {
      speed: storm ? 2.2 : 1.3,
      maxSteps: storm ? 16 : 120,
      onStep: (step: TraceStep) => {
        for (const line of describeStep(step, { network: net })) {
          if (line.event.kind !== 'storm' && shown >= 16) { hidden++; continue; }
          shown++;
          log.log(line.text, { level: levelOf(line.event), t: `${(line.event.tMs - t0).toFixed(1)} ms` });
        }
      },
    });
    if (disposed || run !== runId) return;
    finishedRun = run;
    if (hidden) log.log(`…（省略 ${hidden} 行${storm ? '：同一個訊框不斷被複製、繞圈' : ''}）`, { level: 'muted' });
    const result = job.results[0];
    if (result) log.log(describePingResult(result, hmi.ip), { level: result.status === 'reply' ? 'ok' : 'error' });
    sync();
  }

  sync();
  return () => {
    disposed = true;
    diagram.destroy();
    io.destroy();
    ring.destroy();
  };
}

// ============================================================================ view 3: cabling

function cablingView(host: HTMLElement): () => void {
  const net = new Network();
  net.addDevice(new Switch({ id: 'sw2', name: 'SW2', ports: 5 }));
  net.addDevice(new Switch({ id: 'sw3', name: 'SW3', ports: 4 }));
  net.addDevice(new Switch({ id: 'ap1', name: 'AP1', ports: 2, managed: false }));
  const targets: [id: string, ip: string][] = [['plc', '192.168.10.10'], ['hmi', '192.168.10.20'], ['cam', '192.168.10.40']];
  for (const [id, ip] of [...targets, ['gw', '192.168.10.60'], ['tab', '192.168.10.70']]) net.addDevice(new Host({ id, name: id.toUpperCase(), ip, mask: MASK }));
  // The cables that are already there; the serial line GW1–DRV1 is not Ethernet and is only drawn.
  net.connect('sw2:5', 'sw3:1', { id: 'F1', kind: 'fiber' });
  net.connect('sw3:2', 'gw', { id: 'E1' });
  net.connect('sw3:3', 'ap1:1', { id: 'E2' });
  net.connect('ap1:2', 'tab', { id: 'W1', kind: 'wireless' });

  simTitle(host, '接線模式：先點交換器上一個空的 port，再點要接上的裝置', 'connectable');
  const diagram = new NetDiagram(host, {
    width: 640, height: 250, ariaLabel: '接線練習', connectable: true,
    onConnect: (a, b) => plug(a, b),
    onSelectLink: (id) => unplug(id),
  });
  diagram
    .addNode({ id: 'sw2', kind: 'switch', label: 'SW2', x: 215, y: 70, ports: 5 })
    .addNode({ id: 'sw3', kind: 'switch', label: 'SW3', x: 505, y: 70, ports: 4 })
    .addNode({ id: 'plc', kind: 'plc', label: 'PLC1', x: 60, y: 186, size: 44 })
    .addNode({ id: 'hmi', kind: 'hmi', label: 'HMI1', x: 150, y: 186, size: 44 })
    .addNode({ id: 'cam', kind: 'camera', label: 'CAM1', x: 240, y: 186, size: 44 })
    .addNode({ id: 'drv', kind: 'drive', label: 'DRV1', x: 345, y: 186, size: 44 })
    .addNode({ id: 'gw', kind: 'serial-server', label: 'GW1', x: 440, y: 186, size: 44 })
    .addNode({ id: 'ap1', kind: 'ap', label: 'AP1', x: 532, y: 186, size: 44 })
    .addNode({ id: 'tab', kind: 'tablet', label: 'TAB1', x: 608, y: 186, size: 44 })
    .addLink({ id: 'F1', a: 'sw2:5', b: 'sw3:1', kind: 'fiber', label: '光纖' })
    .addLink({ id: 'E1', a: 'sw3:2', b: 'gw' })
    .addLink({ id: 'E2', a: 'sw3:3', b: 'ap1' })
    .addLink({ id: 'W1', a: 'ap1', b: 'tab', kind: 'wireless' })
    .addLink({ id: 'S1', a: 'gw', b: 'drv', kind: 'serial' });
  legend(host, [
    { color: 'var(--fg-muted)', label: 'Ethernet 銅線' },
    { color: 'var(--wire-mid)', label: '光纖' },
    { color: 'var(--wire-data)', label: '序列線 (RS-485)' },
    { color: 'var(--fg-muted)', label: '⋯ 無線' },
  ]);
  const panel = controlPanel(host, { compact: true });
  const r = row(panel);
  button(r, { label: '全部拔掉重來', onClick: () => { for (const id of [...mine]) unplug(id); } });
  const pill = statusPill(r, { text: '', tone: 'muted' });
  const log = logConsole(host, { title: '接線紀錄', height: 110, maxLines: 100 });
  note(host, '目標：讓 PLC1、HMI1、CAM1 都能和平板 TAB1 互通。點一條自己接的線可以把它拔掉；鍵盤操作：Tab 移到 port 或裝置，Enter 選取，Esc 取消。試試把 SW2 和 SW3 的空 port 再接一條線。');

  /** Cables added by the learner (the pre-installed ones cannot be removed). */
  const mine = new Set<string>();
  let serial = 0;
  const label = (ref: string): string => {
    const e = net.endpoint(ref);
    const dev = net.device(e.device);
    return dev instanceof Switch ? `${dev.name} port ${e.port}` : dev?.name ?? ref;
  };

  const diagramLabel = (ref: string): string => ({ drv: 'DRV1' } as Record<string, string>)[ref.split(':')[0]] ?? ref;

  function check(): void {
    // A task condition without sending anything: which devices would a broadcast from TAB1 reach?
    const probe = net.probeBroadcast('tab');
    let n = 0;
    for (const [id] of targets) {
      const ok = probe.reached.includes(id);
      if (ok) n++;
      diagram.setNodeStatus(id, ok ? 'ok' : null);
    }
    for (const id of ['sw2', 'sw3']) diagram.setNodeStatus(id, probe.loop ? 'error' : null);
    if (probe.loop) pill.set('形成迴圈 (loop)！沒有備援協定時會造成廣播風暴', 'danger');
    else pill.set(`${n} / ${targets.length} 台裝置接上網路`, n === targets.length ? 'ok' : 'muted');
  }

  function plug(a: string, b: string): void {
    const stranger = [a, b].find((ref) => !net.device(ref.split(':')[0]));
    if (stranger) {
      // DRV1 is drawn but is not part of the Ethernet simulation.
      log.log(`${diagramLabel(stranger)} 只有序列埠，沒有 Ethernet 網路孔`, { level: 'warn' });
      return;
    }
    if (net.linkAt(a) || net.linkAt(b)) {
      log.log(`${label(net.linkAt(a) ? a : b)} 已經接了一條線：一個網路孔只能插一條線`, { level: 'warn' });
      return;
    }
    const id = `C${++serial}`;
    net.connect(a, b, { id });
    diagram.addLink({ id, a, b });
    mine.add(id);
    log.log(`接線：${label(a)} ↔ ${label(b)}`, { level: 'ok' });
    check();
  }

  function unplug(id: string): void {
    diagram.select(null);
    if (!mine.has(id)) { log.log('這條線是原本就裝好的，這個練習不能拔', { level: 'muted' }); return; }
    const l = net.link(id);
    if (l) log.log(`拔線：${label(`${l.a.device}:${l.a.port}`)} ↔ ${label(`${l.b.device}:${l.b.port}`)}`, { level: 'warn' });
    net.disconnect(id);
    diagram.removeLink(id);
    mine.delete(id);
    check();
  }

  check();
  return () => diagram.destroy();
}

const demo: DevDemo = {
  title: '網路圖 NetDiagram × 網路模擬 (sim/net)',
  mount(host) {
    const a = starView(host);
    const b = ringView(host);
    const c = cablingView(host);
    return () => { a(); b(); c(); };
  },
};

export default demo;
