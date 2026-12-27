import type { LessonContext } from '@/types';
import {
  button, clear, configPanel, createLoop, el, led, logConsole, note, readout, selectField, simTitle, statusPill, taskChecker, toggle, type Scene,
} from '@/ui';
import { NetDiagram } from '@/ui/netDiagram';
import { TimingDiagram } from '@/ui/timing';
import { CYCLIC_FAILURE_ZH } from '@/sim/net';
import { FACTORS, IoBench, REQUIREMENT, UPDATE_TIMES, loadPct, testTiming, type TimingTest } from './logic';
import './lesson.css';

/** Real seconds one I/O cycle takes on screen, whatever the update time is. */
const CYCLE_S = 0.6;
/** Cycles visible in the timing diagram. */
const VISIBLE_CYCLES = 12;

const wait = (ms: number): Promise<void> => new Promise((r) => { window.setTimeout(r, ms); });
const f1 = (x: number): string => String(Math.round(x * 10) / 10);

/** Step 1: watch the cyclic exchange. */
export const watchScene = (host: HTMLElement, ctx: LessonContext): Scene => cyclicScene(host, ctx, false);
/** Steps 4–5: choose update time and watchdog factor, then pull the cable. */
export const tuneScene = (host: HTMLElement, ctx: LessonContext): Scene => cyclicScene(host, ctx, true);

function cyclicScene(host: HTMLElement, ctx: LessonContext, tuning: boolean): Scene {
  let disposed = false;
  let boost = 1;
  let lastTest: TimingTest | null = null;
  const bench = new IoBench(tuning ? 64 : 8, 3);
  const { io, net } = bench;
  bench.run(4 * io.periodMs);
  let t0 = net.timeMs;

  simTitle(host, 'PLC1 ⇄ RIO1：每個週期都更新', '慢動作');
  const diagram = new NetDiagram(host, { width: 440, height: 190, minScale: 0.7, ariaLabel: 'PLC1 與 RIO1 經由 SW1 相連', onSelectLink: () => diagram.select(null) });
  diagram
    .addNode({ id: 'sw1', kind: 'switch', label: 'SW1', x: 220, y: 60, ports: 4 })
    .addNode({ id: 'plc1', kind: 'plc', label: 'PLC1', sublabel: '192.168.10.10', x: 58, y: 118, size: 48 })
    .addNode({ id: 'rio1', kind: 'io', label: 'RIO1', sublabel: '192.168.10.30', x: 382, y: 118, size: 48 })
    .addLink({ id: 'L1', a: 'sw1:1', b: 'plc1' })
    .addLink({ id: 'L2', a: 'sw1:4', b: 'rio1' });

  const controls = el('div', { class: 'l0504-io' });
  host.appendChild(controls);
  const y1Toggle = toggle(controls, { label: 'PLC1 程式要 Y1 開', value: true, onChange: (v) => { bench.y1Command = v; } });
  toggle(controls, { label: 'B2 有瓶子', value: false, onChange: (v) => { bench.b2 = v; } });
  const plugBtn = tuning ? button(controls, { label: '', variant: 'primary', onClick: () => plug(!bench.plugged) }) : null;

  const state = el('div', { class: 'l0504-io' });
  host.appendChild(state);
  const pill = statusPill(state, { text: '' });
  const y1Led = led(state, { label: 'RIO1 的輸出 Y1', color: 'green' });
  const b2Led = led(state, { label: 'PLC1 看到的 B2', color: 'amber' });
  const missedOut = readout(state, { label: 'RIO1 連續漏收', minWidth: '3ch' });
  const reactionOut = tuning ? readout(state, { label: '拔線到 Y1 歸零', unit: 'ms', minWidth: '5ch' }) : null;

  const timing = new TimingDiagram(host, {
    title: '週期性 I/O 時序',
    lanes: [
      { id: 'out', label: 'RIO1 收到', kind: 'digital', color: '--series-1' },
      { id: 'in', label: 'PLC1 收到', kind: 'digital', color: '--series-2' },
      { id: 'miss', label: '連續漏收', kind: 'bus', color: '--warn', format: (v) => String(v) },
      { id: 'y1', label: '輸出 Y1', kind: 'digital', color: '--ok' },
    ],
    window: (VISIBLE_CYCLES * io.periodMs) / 1000,
    timeUnit: 'ms',
  });
  const scaleNote = note(host, '');

  // ---------------------------------------------------------------- settings (steps 4–5)
  let showTest: (on: boolean) => void = () => {};
  let applySettings: (period: number, factor: number) => void = () => {};
  if (tuning) {
    const panel = configPanel(host, { title: 'PLC1 專案：RIO1 的即時設定', compact: true });
    const period = selectField(panel.body, {
      label: '更新時間', value: String(io.periodMs), options: UPDATE_TIMES.map((v) => ({ value: String(v), label: `${v} ms` })), onChange: () => preview(),
    });
    const factor = selectField(panel.body, {
      label: '看門狗倍數', value: String(io.watchdogFactor), options: FACTORS.map((v) => ({ value: String(v), label: `${v} 個週期` })), onChange: () => preview(),
    });
    const calc = el('div', { class: 'l0504-msg' });
    const report = el('ul', { class: 'l0504-report', 'aria-live': 'polite' });
    panel.body.append(calc, report);
    button(panel.footer, { label: '套用並做斷線測試', variant: 'primary', onClick: () => applySettings(Number(period.value), Number(factor.value)) });

    const preview = (): void => {
      const p = Number(period.value);
      const f = Number(factor.value);
      calc.textContent = `看門狗時間 = ${p} ms × ${f} = ${p * f} ms；${REQUIREMENT.devices} 台設備的網路負載約 ${f1(loadPct(p))} %（以 100 Mbit/s、最短訊框、單一方向估算）`;
      const applied = p === io.periodMs && f === io.watchdogFactor;
      panel.setStatus(applied ? '已套用' : '尚未套用', applied ? 'ok' : 'warn');
    };
    const showReport = (): void => {
      clear(report);
      const t = lastTest;
      if (!t) { report.append(el('li', { class: 'hint' }, '按「套用並做斷線測試」，看設定能不能通過三項需求。')); return; }
      const line = (ok: boolean, text: string): void => { report.append(el('li', { class: ok ? 'ok' : 'bad' }, text)); };
      line(t.reactionOk, `斷線後 ${f1(t.reactionMs)} ms 輸出歸零（需求 ${REQUIREMENT.maxReactionMs} ms 內）`);
      line(t.loadOk, `網路負載 ${f1(t.loadPct)} %（上限 ${REQUIREMENT.maxLoadPct} %）`);
      line(t.survives, t.survives ? `連續漏 ${REQUIREMENT.toleratedLosses} 個訊框，連線仍然維持` : `連續漏 ${REQUIREMENT.toleratedLosses} 個訊框就誤判斷線`);
      if (!t.reactionOk && t.periodMs * t.factor <= REQUIREMENT.maxReactionMs) {
        report.append(el('li', { class: 'hint' }, `公式算出 ${t.periodMs * t.factor} ms，但線剛好在收到訊框後才斷時，實測會多約半個週期。需要留餘裕。`));
      }
    };
    applySettings = (p, f) => {
      period.set(String(p), { silent: true });
      factor.set(String(f), { silent: true });
      bench.apply(p, f);
      lastTest = testTiming(p, f);
      restartView();
      log.log(`套用：更新時間 ${p} ms、看門狗 ${f} 個週期；斷線測試${lastTest.ok ? '三項都通過' : '沒有全部通過'}`, { level: lastTest.ok ? 'ok' : 'warn' });
      preview();
      showReport();
      check();
    };
    showTest = (on) => { report.style.display = on ? '' : 'none'; };
    preview();
    showReport();
  }

  const log = logConsole(host, { title: '事件紀錄', height: tuning ? 130 : 90, placeholder: '連線狀態改變時會記在這裡' });

  const check = taskChecker(ctx, tuning ? {
    'set-update-time': () => lastTest !== null && lastTest.ok,
    'observe-watchdog': () => bench.observed,
  } : {});

  // ---------------------------------------------------------------- live view
  let pulseOut = -1;
  let pulseIn = -1;
  let seen = { ...io.stats.sent };
  let got = { ...io.stats.received };
  let lastState = io.state;
  let lastDevice = io.deviceState;

  function restartView(): void {
    t0 = net.timeMs;
    pulseOut = pulseIn = -1;
    timing.clear();
    timing.setWindow((VISIBLE_CYCLES * io.periodMs) / 1000);
    lastState = io.state;
    lastDevice = io.deviceState;
    paint();
  }

  const stamp = (): string => `${f1(net.timeMs - t0)} ms`;

  function plug(on: boolean): void {
    bench.setPlugged(on);
    log.log(on ? '接回 RIO1 的網路線' : '拔掉 RIO1 的網路線', { level: on ? 'info' : 'warn', t: stamp() });
    paint();
  }

  /** One frame along both cables, or up to the switch when the second one is unplugged. */
  async function fly(from: 'plc1' | 'rio1'): Promise<void> {
    const opts = { durationMs: (CYCLE_S * 380) / boost, tone: from === 'plc1' ? 'accent' as const : 'ok' as const };
    const first = from === 'plc1' ? 'L1' : 'L2';
    const second = from === 'plc1' ? 'L2' : 'L1';
    await diagram.animate(first, { from, ...opts });
    if (!disposed && net.link(second)?.up) await diagram.animate(second, { from: 'sw1', ...opts });
  }

  function slice(): void {
    const { sent, received } = io.stats;
    if (sent.controller > seen.controller) void fly('plc1');
    if (sent.device > seen.device) void fly('rio1');
    const now = net.timeMs;
    if (received.device > got.device) pulseOut = now + io.periodMs * 0.2;
    if (received.controller > got.controller) pulseIn = now + io.periodMs * 0.2;
    seen = { ...sent };
    got = { ...received };
    if (io.deviceState !== lastDevice) {
      lastDevice = io.deviceState;
      if (io.deviceState === 'safe') {
        const after = bench.reactionMs === null ? '' : `（拔線後 ${f1(bench.reactionMs)} ms）`;
        log.log(`RIO1：連續 ${io.watchdogFactor} 個週期沒收到資料，看門狗到期，輸出改用替代值 0${after}`, { level: 'error', t: stamp() });
      }
    }
    if (io.state !== lastState) {
      lastState = io.state;
      if (io.state === 'running') log.log('PLC1 重新找到 RIO1，連線自動恢復，Y1 照程式輸出', { level: 'ok', t: stamp() });
      else if (io.state === 'failed' && io.failure) log.log(`PLC1：I/O 故障，${CYCLIC_FAILURE_ZH[io.failure]}`, { level: 'error', t: stamp() });
    }
    timing.push((now - t0) / 1000, {
      out: now < pulseOut, in: now < pulseIn, miss: io.missed.device > 0 ? io.missed.device : io.deviceState === 'safe' ? '故障' : null, y1: bench.y1,
    });
  }

  function paint(): void {
    diagram.syncFromNetwork(net);
    const ok = io.state === 'running' && io.deviceState === 'running';
    diagram.setNodeStatus('plc1', ok ? 'ok' : 'error');
    diagram.setNodeStatus('rio1', ok ? 'ok' : 'error');
    pill.set(ok ? (bench.plugged ? '資料交換中' : '看門狗倒數中') : 'I/O 連線中斷', ok ? (bench.plugged ? 'ok' : 'warn') : 'danger');
    y1Led.set(bench.y1);
    b2Led.set(bench.b2InPlc === true);
    missedOut.set(io.deviceState === 'safe' ? '故障' : String(io.missed.device));
    reactionOut?.set(bench.reactionMs === null ? '–' : f1(bench.reactionMs));
    if (plugBtn) plugBtn.textContent = bench.plugged ? '拔掉 RIO1 的網路線' : '接回 RIO1 的網路線';
    const slow = (CYCLE_S * 1000) / io.periodMs;
    scaleNote.textContent = `更新時間 ${io.periodMs} ms、看門狗 ${io.watchdogFactor} 個週期。畫面${slow >= 1.5 ? `放慢約 ${Math.round(slow)} 倍` : '接近實際速度'}；為了不讓你久等，模擬縮短了重新連線的間隔。`;
  }

  const loop = createLoop((dt) => {
    bench.run((dt * boost * io.periodMs) / CYCLE_S, slice);
    paint();
    check();
  });
  paint();
  loop.start();

  /** Wait (in real time, bounded) until the running simulation reaches a condition. */
  async function until(cond: () => boolean, maxMs = 4000): Promise<void> {
    for (let t = 0; t < maxMs && !disposed && !cond(); t += 40) await wait(40);
  }

  return {
    destroy() {
      disposed = true;
      loop.stop();
      io.destroy();
      timing.destroy();
      diagram.destroy();
    },
    onStep(i) { showTest(i === 3); },
    async solve(taskId) {
      if (taskId === 'set-update-time') {
        if (!bench.plugged) plug(true);
        applySettings(16, 3);
        log.log('解答：16 ms 讓 40 台的負載低於 5 %；3 個週期容得下漏 2 個，實測也低於 100 ms', { level: 'info' });
      } else if (taskId === 'observe-watchdog') {
        if (!bench.plugged) plug(true);
        applySettings(16, 3);
        y1Toggle.set(true);
        boost = 2.5;
        await until(() => bench.y1);
        if (disposed) return;
        plug(false);
        await until(() => io.deviceState === 'safe');
        await wait(400);
        if (disposed) return;
        plug(true);
        await until(() => bench.observed);
        boost = 1;
      }
    },
  };
}
