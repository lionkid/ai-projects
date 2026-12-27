import './lesson.css';
import type { LessonContext } from '@/types';
import { describePingResult } from '@/sim/net';
import { button, controlPanel, el, led, logConsole, note, row, select, simTitle, statusPill, taskChecker, type Scene } from '@/ui';
import { NetDiagram } from '@/ui/netDiagram';
import { IO_WATCHDOG_FACTOR, RingLab, formatMs } from './logic';
import type { LabEvent, LabProtocol } from './logic';
import { VIEW, drawTopology } from './drawing';

/** Step indices of the course text. */
const STORM = 1;
const PROTECT = 2;
const CUT = 3;
const MONITOR = 5;

const PROTOCOL_ZH: Record<LabProtocol, string> = { none: '沒有備援協定', rstp: 'RSTP', mrp: 'MRP' };
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Steps 2–4, 6 and 7: three switches that can be closed to a ring while PLC1 and RIO1 exchange I/O data. */
export function ringScene(host: HTMLElement, ctx: LessonContext): Scene {
  // `ctx.currentStep` is the step at which the lesson was mounted; `onStep` tells the real one right away.
  let step = 0;
  let destroyed = false;
  let lab = new RingLab({ closed: false });

  /**
   * The simulation has the result of an action at once; the picture catches up a moment later.
   * `finish` completes what is still being shown, so that the next action starts from a true picture.
   */
  let pending: { finish: () => void } | null = null;
  let timer = 0;

  simTitle(host, '三台交換器，可以接成環', '點線拔掉／插上');
  const diagram = new NetDiagram(host, {
    ...VIEW, ariaLabel: '三台交換器的網路圖：點線拔掉或插上',
    onSelectLink: (id) => { diagram.select(null); toggleCable(id); },
    onSelectNode: (id) => { diagram.select(null); if (step >= MONITOR) togglePower(id); },
  });
  drawTopology(diagram, 'ring');

  const panel = controlPanel(host, { compact: true });
  const r1 = row(panel);
  const proto = select<LabProtocol>(r1, {
    label: '備援協定（三台一起設）', value: lab.protocol,
    options: [{ value: 'none', label: '關閉' }, { value: 'mrp', label: 'MRP（環網協定）' }, { value: 'rstp', label: 'RSTP（生成樹）' }],
    onChange: (p) => setProtocol(p),
  });
  button(r1, { label: 'PLC1 ping HMI1', variant: 'primary', title: '先清除 ARP 快取，所以會從一個廣播訊框開始', onClick: () => { void ping(); } });
  const cableC = button(r1, { label: '', onClick: () => toggleCable('C') });
  const r2 = row(panel);
  const netPill = statusPill(r2, { text: '', tone: 'muted' });
  const ioPill = statusPill(r2, { text: '', tone: 'muted' });
  const alarm = el('div', { class: 'l0505-alarm' });
  const alarmLed = led(alarm, { label: 'PLC1 輸入「網路正常」', color: 'green' });
  const alarmText = el('span', {});
  alarm.append(alarmText);
  panel.append(alarm);
  const info = note(host, '');
  const log = logConsole(host, { title: '事件紀錄', height: 170, maxLines: 120, placeholder: '每次操作後，發生的事會依模擬時間列在這裡。' });

  const check = taskChecker(ctx, {
    'cause-storm': () => lab.stormCleared,
    'enable-ring': () => lab.verified,
    'cut-and-recover': () => lab.failoverVerified,
  });

  function sync(): void {
    const s = lab.status();
    diagram.syncFromNetwork(lab.net);
    for (const sw of lab.switches) {
      diagram.setNodeStatus(sw.id, !sw.powered ? 'off' : s.storm ? 'error' : null);
      const role = !sw.powered ? null : lab.protocol === 'mrp' && sw.id === 'sw1' ? '環管理者' : s.root === sw.id ? '根橋' : null;
      diagram.setNodeBadge(sw.id, role ? { text: role, tone: 'accent' } : null);
    }
    proto.set(lab.protocol, { silent: true });
    proto.el.style.display = step >= PROTECT || lab.protocol !== 'none' ? '' : 'none';
    cableC.textContent = lab.net.link('C')?.up ? '拔掉線 C' : '接上線 C';

    const b = s.blocked[0];
    if (s.storm) netPill.set(`廣播風暴！同一個訊框已複製 ${s.stormCopies}+ 份`, 'danger');
    else if (s.loop) netPill.set('接成迴圈，沒有任何埠阻斷', 'warn');
    else if (s.ringClosed && b) netPill.set(`環完整：${b.device.toUpperCase()} 埠 ${b.port} 阻斷`, 'ok');
    else netPill.set(lab.protocol === 'none' ? '線狀：沒有迴圈，也沒有備用路徑' : '環有缺口：沒有備用路徑了', lab.protocol === 'none' ? 'muted' : 'warn');
    const way = s.path?.filter((id) => ['A', 'B', 'C'].includes(id)).join(' → ');
    ioPill.set(s.ioRunning ? `PLC1 ↔ RIO1 的 I/O：正常${way ? `，走線 ${way}` : ''}` : 'PLC1 ↔ RIO1 的 I/O：中斷', s.ioRunning ? 'ok' : 'danger');

    alarm.style.display = step >= MONITOR ? '' : 'none';
    const healthy = lab.faultContactClosed;
    alarmLed.set(healthy);
    alarmText.textContent = healthy ? 'SW1 故障繼電器：接點閉合' : 'SW1 故障繼電器：接點打開 → HMI 顯示警報';
    if (lab.protocol === 'rstp') info.textContent = '根橋由優先權與 MAC 決定，小的優先。三台的優先權都是 32768，所以比 MAC：SW1 的 02:00:00:00:00:01 最小。';
    else if (lab.protocol === 'mrp') info.textContent = 'SW1 設定為環管理者：環完整時，它擋住自己的埠 8。I/O 更新時間 16 ms、看門狗 48 ms。';
    else info.textContent = '線上的小點是 PLC1 與 RIO1 的週期性 I/O 資料：更新時間 16 ms，看門狗 48 ms。';
  }

  function finishPending(): void {
    const p = pending;
    pending = null;
    window.clearTimeout(timer);
    p?.finish();
  }

  function logEvent(e: LabEvent): void {
    const t = `+${formatMs(e.tMs)}`;
    switch (e.type) {
      case 'storm-start': log.log('廣播訊框繞著環不斷複製：廣播風暴開始', { level: 'error', t }); break;
      case 'storm-end': log.log('迴圈打開了，繞圈的訊框消失：風暴停止', { level: 'ok', t }); break;
      case 'io-lost': log.log(`連續 ${IO_WATCHDOG_FACTOR} 個週期沒收到資料，看門狗逾時：I/O 中斷，RIO1 輸出進入安全狀態`, { level: 'error', t }); break;
      case 'io-retry-failed': log.log('PLC1 嘗試重新連線，還是找不到 RIO1', { level: 'warn', t }); break;
      case 'recovered': log.log(`${PROTOCOL_ZH[lab.protocol]} 打開原本阻斷的埠：路徑切換完成`, { level: 'ok', t }); break;
      case 'io-back': log.log('PLC1 重新找到 RIO1，I/O 恢復', { level: 'ok', t }); break;
    }
  }

  /** Show what followed an action: first the outage, a moment later the recovered network. */
  function present(events: LabEvent[], during?: () => void, after?: () => void): void {
    const firstGood = events.findIndex((e) => e.type === 'recovered' || e.type === 'io-back');
    const early = firstGood < 0 ? events : events.slice(0, firstGood);
    const late = firstGood < 0 ? [] : events.slice(firstGood);
    for (const e of early) logEvent(e);
    const finish = (): void => {
      for (const e of late) logEvent(e);
      after?.();
      sync();
      check();
    };
    if (!late.length) { finish(); return; }
    during?.();
    if (early.some((e) => e.type === 'io-lost')) ioPill.set('PLC1 ↔ RIO1 的 I/O：中斷', 'danger');
    pending = { finish };
    timer = window.setTimeout(finishPending, 1300);
  }

  function toggleCable(id: string): void {
    finishPending();
    diagram.clearMarks();
    const link = lab.net.link(id);
    if (!link) return;
    const name = ['A', 'B', 'C'].includes(id) ? `線 ${id}` : ` ${{ P: 'PLC1', R: 'RIO1', H: 'HMI1' }[id] ?? id} 的線`;
    const r = lab.setCable(id, !link.up);
    log.log(`${r.up ? '接上' : '✂ 剪斷'}${name}`, { level: r.up ? 'info' : 'warn' });
    present(r.events, () => {
      diagram.setLinkState(id, r.up ? 'up' : 'down');
      if (!r.up) netPill.set('線斷了，通訊正在恢復…', 'warn');
    }, () => {
      if (r.after.storm) { if (!r.before.storm) return; log.log('風暴還在：迴圈沒有打開。', { level: 'error' }); return; }
      if (r.up && r.after.loop) log.log('現在是一個迴圈。暫時沒事，因為還沒有廣播訊框。按「PLC1 ping HMI1」送一個出去。', { level: 'warn' });
      else if (r.up && r.after.ringClosed) log.log('環完整了，有一個埠維持阻斷：這條路平時不走，當作備用。', { level: 'ok' });
      else if (!r.up && r.standby) log.log('這條線的一端是阻斷的埠，本來就沒有流量：I/O 不受影響，但是備用路徑沒了。', { level: 'muted' });
      else if (!r.up && r.switched) log.log(`I/O 改走線 ${r.after.path!.filter((x) => 'ABC'.includes(x)).join(' → ')}。按 ping 確認其他設備也通。`, { level: 'ok' });
      else if (!r.up && r.onPath && !r.after.ioRunning) log.log('PLC1 與 RIO1 之間沒有其他路可走，要把線接回去才會恢復。', { level: 'error' });
    });
  }

  function togglePower(id: string): void {
    const sw = lab.switches.find((s) => s.id === id);
    if (!sw) return;
    finishPending();
    diagram.clearMarks();
    const on = !sw.powered;
    const events = lab.setPower(id, on);
    log.log(`${sw.name} ${on ? '恢復供電' : '兩路電源都沒了'}`, { level: on ? 'info' : 'warn' });
    present(events, () => diagram.setNodeStatus(id, on ? null : 'off'));
  }

  function setProtocol(p: LabProtocol): void {
    finishPending();
    diagram.clearMarks();
    const events = lab.setProtocol(p);
    log.log(p === 'none' ? '關閉備援協定：每個埠都會轉送' : `啟用 ${PROTOCOL_ZH[p]}`, { level: p === 'none' ? 'warn' : 'info' });
    present(events);
  }

  async function ping(speed = 2.2): Promise<void> {
    finishPending();
    diagram.stop();
    diagram.clearMarks();
    const r = lab.pingTest();
    log.log(`PLC1> ping ${lab.hmi.ip}（從 ARP 廣播開始）`, { level: 'tx' });
    const finish = (): void => {
      diagram.stop();
      const res = r.job.results[0];
      if (res) log.log(describePingResult(res, lab.hmi.ip), { level: r.job.ok ? 'ok' : 'error' });
      if (r.stormStarted) {
        log.log(`一個廣播訊框變成 ${r.status.stormCopies} 份以上（模擬數到這裡就停止計數），真實網路會塞滿整個頻寬`, { level: 'error' });
      }
      for (const e of r.events) logEvent(e);
      if (r.job.ok && r.status.blocked.length) log.log('圖上的 ✕：廣播訊框走到阻斷的埠就被丟掉，所以繞不了一圈。', { level: 'muted' });
      if (r.status.storm) log.log('要讓風暴停下來，得把迴圈打開：拔掉交換器之間的任一條線。', { level: 'warn' });
      sync();
      check();
    };
    const mine = { finish };
    pending = mine;
    await diagram.playTrace(r.trace, { speed: r.status.storm ? 2.5 : speed, maxSteps: r.status.storm ? 14 : 60 });
    if (!destroyed && pending === mine) finishPending();
  }

  /** The cyclic data as dots that travel on the path the simulation reports. */
  async function traffic(): Promise<void> {
    while (!destroyed) {
      const path = pending ? null : lab.status().path;
      const net = lab.net;
      let at: string = lab.plc.id;
      for (const id of path ?? []) {
        if (destroyed || pending || net !== lab.net) break;
        const link = net.link(id);
        if (!link?.operational) break;
        await diagram.animate(id, { from: at, tone: 'data', durationMs: 420 });
        at = link.a.device === at ? link.b.device : link.a.device;
      }
      if (!destroyed) await sleep(500);
    }
  }

  /** Start over from a known state (used by the solutions and by steps that need a finished ring). */
  function prepare(o: { protocol?: LabProtocol; closed?: boolean }): void {
    pending = null;
    window.clearTimeout(timer);
    diagram.stop();
    diagram.clearMarks();
    lab.destroy();
    lab = new RingLab(o);
    sync();
  }

  sync();
  void traffic();

  return {
    destroy() {
      destroyed = true;
      pending = null;
      window.clearTimeout(timer);
      diagram.destroy();
      lab.destroy();
    },
    onStep(i) {
      finishPending();
      step = i;
      if (i >= CUT && lab.protocol === 'none') {
        prepare({ protocol: 'mrp' });
        log.log('這一步從完整的環開始：已啟用 MRP，並接上線 C。', { level: 'info' });
      } else if (i === STORM && lab.protocol !== 'none') {
        prepare({ closed: false });
        log.log('這一步沒有備援協定：已關閉協定，並拔掉線 C。', { level: 'info' });
      }
      sync();
    },
    async solve(taskId) {
      if (taskId === 'cause-storm') {
        prepare({ closed: false });
        toggleCable('C');
        await ping();
        if (destroyed) return;
        await sleep(500);
        if (destroyed) return;
        toggleCable('C');
        finishPending();
        await ping(9);
        log.log('做法：接上線 C 形成迴圈，用 ping 送出一個廣播；看到風暴後拔掉線 C，再 ping 一次確認恢復。', { level: 'info' });
      } else if (taskId === 'enable-ring') {
        prepare({ closed: false });
        setProtocol('mrp');
        toggleCable('C');
        await ping(5);
        log.log('做法：先啟用備援協定，再接上線 C。SW1 擋住埠 8，廣播走不完一圈，所以沒有風暴。', { level: 'info' });
      } else if (taskId === 'cut-and-recover') {
        prepare({ protocol: 'mrp' });
        await sleep(300);
        if (destroyed) return;
        toggleCable('A');
        await sleep(1400);
        if (destroyed) return;
        await ping(6);
        log.log('做法：I/O 走的是線 A，剪斷它。約 200 ms 後 SW1 打開埠 8，資料改走線 C → B。', { level: 'info' });
      }
    },
  };
}
