/**
 * Scenes "scan" (steps 1–3) and "cpu" (steps 6–7): one push button, one lamp and PLC1 in between.
 *
 * The picture shows the four places a signal lives in — terminal I0.0, the input image, the
 * output image, terminal Q0.0 — and the three phases that carry it from one to the next. The
 * controller is a real `PlcRuntime`; `ScanClock` runs its phases at their instants, so the same
 * model serves the single-step view, the timing diagram and the delay measurement.
 */
import './lesson.css';
import type { LessonContext } from '@/types';
import { PlcRuntime, describePlcFault, ld } from '@/sim/plc';
import type { PlcFault, ScanPhase } from '@/sim/plc';
import {
  button, controlPanel, createLoop, el, led, note, presetChips, readout, renderInline, row, select, simTitle, slider, statusPill, svgEl, taskChecker,
  type Scene,
} from '@/ui';
import { TimingDiagram } from '@/ui/timing';
import { DelayMeter, MEASURE_SCAN_MS, SCAN_PROGRAM, SCAN_TAGS, ScanClock, delayMeasured } from './logic';
import type { DelaySample, PhaseEvent } from './logic';

export type ScanVariant = 'scan' | 'cpu';

/** Watchdog time of the "cpu" scene (a typical default; real controllers let you set it). */
const WATCHDOG_MS = 150;
/** The timing diagram keeps this many scan times in view … */
const WINDOW_SCANS = 14;
/** … starts a capture this many scan times before the change that triggered it … */
const LEAD_SCANS = 3.2;
/** … and stands still once nothing has changed for this many scan times. */
const HOLD_SCANS = 6;
/** Length of the delay strip in scan times (lesson.css places the 1–2 scan band to match). */
const STRIP_SCANS = 2.5;
/** Below this real-time scan duration the three phases cannot be told apart by eye. */
const VISIBLE_SCAN_S = 0.25;

/** Narrower than this, the block diagram has no room for a device on either side. */
const NARROW_PX = 430;

const bitText = (b: boolean): string => (b ? '1' : '0');

export function scanScene(host: HTMLElement, ctx: LessonContext, variant: ScanVariant): Scene {
  const plc = new PlcRuntime({ tags: SCAN_TAGS, scanMs: 20, watchdogMs: variant === 'cpu' ? WATCHDOG_MS : undefined });
  plc.load('main', ld(SCAN_PROGRAM, { tags: plc.tags }));
  const clock = new ScanClock(plc);
  const meter = new DelayMeter();
  const physIn = (): boolean => plc.getInput('Start') === true;
  const physOut = (): boolean => plc.getOutput('Lamp') === true;

  let stepping = false;
  /** Simulated time the continuous mode has been asked to reach (the clock may be slightly ahead). */
  let target = 0;
  let frameWall = performance.now();
  let lastPhase: ScanPhase | null = null;
  let outLevel = false;
  /** The scan being stepped by hand: did its read change the image, has its program run? */
  let manual: { inputAhead: boolean; executed: boolean } | null = null;
  let sawBothMoments = false;
  let shownFault: PlcFault | null = null;

  // ---------------------------------------------------------------- picture
  simTitle(host, variant === 'cpu' ? 'PLC1：RUN、STOP 與看門狗' : 'PLC1：一個訊號走過一輪掃描', 'Start → Lamp');
  const pb = el('button', { class: 'l31-pb', type: 'button', 'aria-pressed': 'false', title: 'S1：點一下代表按住不放，再點一下放開' }, 'S1');
  const pbCap = el('span', { class: 'cap' }, '已放開');
  const lamp = el('span', { class: 'l31-lamp', role: 'img', 'aria-label': 'H1 指示燈' });
  const lampCap = el('span', { class: 'cap' }, '熄滅');
  const bit = (): HTMLSpanElement => el('span', { class: 'l31-bit' }, '0');
  const bIn = bit(), bImg = bit(), bOutImg = bit(), bOut = bit();
  const lagIn = el('span', { class: 'l31-lag' });
  const lagOut = el('span', { class: 'l31-lag' });
  const rung = el('span', { class: 'l31-rung' }, 'Start ─┤ ├──( )─ Lamp');
  const phaseRow = (label: string, extra: HTMLElement): HTMLDivElement => el('div', { class: 'l31-phase' }, el('span', {}, label), extra);
  const ph: Record<ScanPhase, HTMLDivElement> = {
    'read-inputs': phaseRow('↓ ① 讀輸入', el('span', { class: 'sub' }, '掃描開始')),
    execute: phaseRow('↓ ② 執行程式', rung),
    'write-outputs': phaseRow('↓ ③ 寫輸出', el('span', { class: 'sub' }, '掃描結束')),
  };
  const dataRow = (mod: string, cls: string, what: (Node | string)[], value: HTMLElement): HTMLDivElement =>
    el('div', { class: `l31-row ${cls}`.trim() }, el('span', { class: 'mod' }, mod), el('span', { class: 'what' }, ...what), value);
  const rIn = dataRow('輸入模組', '', [el('code', {}, 'I0.0'), '端子（實體輸入）'], bIn);
  const rImg = dataRow('CPU', 'cpu', ['輸入映像', el('code', {}, 'Start'), lagIn], bImg);
  const rOutImg = dataRow('CPU', 'cpu', ['輸出映像', el('code', {}, 'Lamp')], bOutImg);
  const rOut = dataRow('輸出模組', '', [el('code', {}, 'Q0.0'), '端子（實體輸出）', lagOut], bOut);
  const head = el('div', { class: 'l31-plc-head' }, el('b', {}, 'PLC1'));
  const cpuPill = statusPill(head, { text: 'RUN', tone: 'ok' });
  const scanOut = el('span', { class: 'mono' }, '');
  head.append(el('span', { class: 'grow' }), scanOut);
  const foot = el('div', { class: 'l31-plc-foot' });
  led(foot, { label: '電源 24 V', color: 'green', state: true });
  foot.append(el('span', {}, '通訊埠 192.168.10.10'));
  const plcBox = el('div', { class: 'l31-plc' }, head, rIn, ph['read-inputs'], rImg, ph.execute, rOutImg, ph['write-outputs'], rOut, foot);
  const wIn = svgEl('path', { class: 'l31-wire' });
  const wOut = svgEl('path', { class: 'l31-wire' });
  const wires = svgEl('svg', { class: 'l31-wires', 'aria-hidden': 'true' });
  wires.append(wIn, wOut);
  const io = el('div', { class: 'l31-io' },
    el('div', { class: 'l31-side in' }, el('div', { class: 'l31-dev' }, el('b', {}, 'S1 按鈕'), pb, pbCap)),
    plcBox,
    el('div', { class: 'l31-side out' }, el('div', { class: 'l31-dev' }, el('b', {}, 'H1 指示燈'), lamp, lampCap)),
    wires);
  host.appendChild(io);

  /** Route the two field wires: button → terminal I0.0, terminal Q0.0 → lamp. */
  const layout = (): void => {
    // On a phone the two devices move above the PLC, and the wires run down its left and right edge.
    const narrow = io.clientWidth < NARROW_PX;
    io.classList.toggle('narrow', narrow);
    const base = io.getBoundingClientRect();
    if (!base.width) return;
    const box = plcBox.getBoundingClientRect();
    const path = (dev: DOMRect, rowRect: DOMRect, left: boolean): string => {
      const x1 = (left ? dev.right : dev.left) - base.left, y1 = dev.top + dev.height / 2 - base.top;
      const x2 = (left ? box.left : box.right) - base.left, y2 = rowRect.top + rowRect.height / 2 - base.top;
      if (narrow) return `M${(left ? dev.left : dev.right) - base.left} ${y1}H${left ? 4 : base.width - 4}V${y2}H${x2}`;
      return `M${x1} ${y1}H${left ? x2 - 5 : x2 + 5}V${y2}H${x2}`;
    };
    wIn.setAttribute('d', path(pb.getBoundingClientRect(), rIn.getBoundingClientRect(), true));
    wOut.setAttribute('d', path(lamp.getBoundingClientRect(), rOut.getBoundingClientRect(), false));
  };
  // Next frame: `layout` may change the height, which must not happen inside the observer callback.
  const ro = new ResizeObserver(() => requestAnimationFrame(layout));
  ro.observe(io);

  const msg = el('div', { class: 'l31-msg', role: 'status' });
  host.appendChild(msg);
  const say = (md: string, tone: '' | 'ok' | 'warn' | 'danger' = ''): void => {
    msg.className = `l31-msg ${tone}`.trim();
    msg.innerHTML = renderInline(md);
  };

  // ---------------------------------------------------------------- controls
  const panel = controlPanel(host);
  const modeRow = row(panel);
  const modeChips = presetChips(modeRow, [
    { label: '▶ 連續掃描', apply: () => setStepping(false), title: '時間照常流動，PLC 一輪接一輪地掃描' },
    { label: '⏸ 單步', apply: () => setStepping(true), title: '時間暫停：每按一次「單步」只執行一個階段' },
  ], { label: '模式' });
  modeChips.highlight(0);
  const stepBtn = button(modeRow, { label: '單步 ▸', variant: 'primary', title: '執行下一個階段', onClick: () => manualStep() });
  stepBtn.disabled = true;

  const cpuRow = row(panel);
  const cpuChips = presetChips(cpuRow, [
    { label: 'RUN', apply: () => setCpu('RUN'), title: '執行程式' },
    { label: 'STOP', apply: () => setCpu('STOP'), title: '停止執行程式，所有輸出關閉' },
  ], { label: 'CPU 模式開關' });
  cpuChips.highlight(0);
  readout(cpuRow, { label: '看門狗時間', value: `${WATCHDOG_MS} ms`, title: '一輪掃描最久可以花多少時間；超過就判定程式出問題' });

  const scanSlider = slider(panel, {
    label: variant === 'cpu' ? '掃描時間（程式跑一輪多久）' : '掃描週期', min: 10, max: variant === 'cpu' ? 300 : 200, step: 10, value: plc.scanMs, unit: 'ms',
    onInput: (v) => setScan(v),
  });
  const speedSel = select(panel, {
    label: '播放速度', value: '1',
    options: [{ value: '1', label: '即時' }, { value: '0.2', label: '慢動作 1/5' }, { value: '0.05', label: '慢動作 1/20' }],
    onChange: (v) => { loop.speed = Number(v); },
  });

  // ---------------------------------------------------------------- timing diagram and delay read-outs (step 3)
  const timingBox = el('div');
  host.appendChild(timingBox);
  let td: TimingDiagram | null = null;
  /** Start of the capture on screen (s); the diagram's time axis counts from here. */
  let captureBase = 0;
  let lastChange = -Infinity;
  let lastRead = { t: 0, scan: 1 };
  let rLast: ReturnType<typeof readout> | null = null;
  let rMin: ReturnType<typeof readout> | null = null;
  let rMax: ReturnType<typeof readout> | null = null;
  let rCount: ReturnType<typeof readout> | null = null;
  let strip: HTMLDivElement | null = null;

  const snapshot = (): Record<string, boolean> => ({ phys: physIn(), img: plc.tags.bool('Start'), outImg: plc.tags.bool('Lamp'), out: physOut() });
  const capturing = (): boolean => stepping || clock.t - lastChange <= HOLD_SCANS * clock.scanS;
  const windowS = (): number => WINDOW_SCANS * clock.scanS;

  /** Begin a new capture a little before time `t`, with the signals as they are now. */
  function startCapture(t: number): void {
    if (!td) return;
    const T = clock.scanS;
    captureBase = t - LEAD_SCANS * T;
    td.clear();
    td.setSpans([]);
    td.setWindow(windowS());
    td.push(0, { ...snapshot(), scan: null });
    for (let k = 2; k >= 0; k--) {
      const r = lastRead.t - k * T;
      if (r > captureBase && r <= t && lastRead.scan - k >= 1) td.push(r - captureBase, { scan: lastRead.scan - k });
    }
    td.push(t - captureBase, snapshot());
  }
  /** A signal is about to change at time `t`: make sure the diagram is recording. */
  function touch(t: number): void {
    if (td && !capturing()) startCapture(t);
    lastChange = t;
  }
  function record(t: number, scan?: number): void {
    if (!td) return;
    td.push(t - captureBase, scan === undefined ? snapshot() : { ...snapshot(), scan });
  }

  function ensureTiming(): void {
    if (td) return;
    td = new TimingDiagram(timingBox, {
      title: '實體輸入、輸入映像、輸出映像與實體輸出的時序',
      lanes: [
        { id: 'phys', label: '實體輸入', kind: 'digital', color: '--series-1', height: 26 },
        { id: 'img', label: '輸入映像', kind: 'digital', color: '--series-5', height: 26 },
        { id: 'outImg', label: '輸出映像', kind: 'digital', color: '--series-4', height: 26 },
        { id: 'out', label: '實體輸出', kind: 'digital', color: '--ok', height: 26 },
        { id: 'scan', label: '掃描', kind: 'bus', color: '--fg-muted', height: 24, format: (v) => `#${v}` },
      ],
      window: windowS(), timeUnit: 'ms',
    });
    const stats = el('div', { class: 'fa-inline' });
    timingBox.appendChild(stats);
    rLast = readout(stats, { label: '這次延遲', unit: 'ms', minWidth: '4ch' });
    rMin = readout(stats, { label: '最短', unit: 'ms', minWidth: '4ch' });
    rMax = readout(stats, { label: '最長', unit: 'ms', minWidth: '4ch' });
    rCount = readout(stats, { label: '次數', minWidth: '2ch' });
    button(stats, { label: '清除量測', small: true, variant: 'ghost', onClick: () => { meter.clear(); td?.setSpans([]); paintStats(); } });
    strip = el('div', { class: 'l31-strip', role: 'img', 'aria-label': '各次延遲相對於掃描週期的位置' });
    timingBox.appendChild(strip);
    note(timingBox, '下方每個點是一次量測，橫軸是延遲；黃色區間是 1–2 個掃描週期。沒有新的變化時時序圖會自動定格，方便你慢慢讀。');
    startCapture(clock.t);
    lastChange = clock.t;
    paintStats();
  }

  function paintStats(): void {
    if (!strip) return;
    const n = meter.count;
    rLast?.set(n ? Math.round(meter.last!.ms) : '–', 0);
    rMin?.set(n ? Math.round(meter.minMs) : '–', 0);
    rMax?.set(n ? Math.round(meter.maxMs) : '–', 0);
    rCount?.set(n, 0);
    const T = plc.scanMs;
    const at = (ms: number): string => `${Math.min(100, (ms / (STRIP_SCANS * T)) * 100)}%`;
    strip.replaceChildren(
      el('span', { class: 'band' }),
      el('span', { class: 'zero' }, '0'),
      el('span', { class: 'tick', style: { left: at(T) } }, `1 個掃描 ${T} ms`),
      el('span', { class: 'tick', style: { left: at(2 * T) } }, `2 個掃描 ${2 * T} ms`),
      ...meter.samples.map((s, i) => el('i', { class: `dot${i === n - 1 ? ' last' : ''}`, style: { left: at(s.ms) }, title: `${Math.round(s.ms)} ms` })),
    );
  }

  function onSample(s: DelaySample): void {
    td?.setSpans([{ t0: s.t0 - captureBase, t1: s.t1 - captureBase, label: `延遲 ${Math.round(s.ms)} ms`, color: '--warn' }]);
    paintStats();
    if (!stepping) say(`輸入改變之後 **${Math.round(s.ms)} ms**，輸出才跟著改變（${(s.ms / plc.scanMs).toFixed(2)} 個掃描週期）。`);
  }

  // ---------------------------------------------------------------- simulation
  function onPhase(e: PhaseEvent): void {
    lastPhase = e.phase;
    if (e.phase === 'read-inputs') lastRead = { t: e.t, scan: e.scan };
    const out = physOut();
    if (out !== outLevel) {
      outLevel = out;
      lastChange = e.t;
      const s = variant === 'scan' ? meter.outputChanged(e.t, out) : null;
      if (capturing()) record(e.t);
      if (s) onSample(s);
    } else if (capturing()) record(e.t, e.phase === 'read-inputs' ? e.scan : undefined);
    if (variant === 'scan') meter.settle(physIn(), plc.tags.bool('Start'), out);
  }

  /** Simulated time "now": the last frame plus the real time that has passed since. */
  const nowSim = (): number => Math.max(clock.t, target + Math.min(0.05, (performance.now() - frameWall) / 1000) * loop.speed);

  const script: { at: number; run(): void }[] = [];
  function runUntil(to: number): void {
    while (script.length && script[0].at <= to) {
      const s = script.shift()!;
      clock.advanceTo(Math.max(clock.t, s.at), onPhase);
      s.run();
    }
    clock.advanceTo(Math.max(clock.t, to), onPhase);
  }

  /** S1 is pressed or released at simulated time `t`. */
  function setPressed(p: boolean, t: number): void {
    if (p === physIn()) return;
    if (!stepping) clock.advanceTo(Math.max(clock.t, t), onPhase);
    touch(clock.t);
    record(clock.t);
    plc.setInput('Start', p);
    if (variant === 'scan') meter.inputChanged(clock.t, p);
    record(clock.t);
    if (plc.mode !== 'RUN') {
      say(`CPU 在 STOP：端子 \`I0.0\` 變成 ${bitText(p)}，但沒有人去讀它，輸入映像與輸出都不會動。`, 'warn');
    } else if (stepping) {
      const img = plc.tags.bool('Start');
      say(p !== img
        ? `S1 ${p ? '按住了' : '放開了'}：端子 \`I0.0\` 立刻變成 ${bitText(p)}，但輸入映像 \`Start\` 還是 ${bitText(img)}——程式要等下一次「① 讀輸入」才會知道。`
        : `S1 ${p ? '按住了' : '放開了'}：端子 \`I0.0\` 又回到 ${bitText(p)}，和輸入映像一樣。`, p !== img ? 'warn' : '');
    }
    paint();
  }

  function setScan(ms: number): void {
    clock.setScanMs(ms);
    meter.clear();
    if (td) { startCapture(clock.t); lastChange = clock.t; }
    paintStats();
    if (plc.mode === 'RUN' && !stepping) sayRunning();
  }

  function sayRunning(): void {
    const T = plc.scanMs;
    if (variant === 'cpu') {
      say(T > WATCHDOG_MS
        ? `掃描時間 ${T} ms 已經超過看門狗時間 ${WATCHDOG_MS} ms。`
        : `CPU 在 **RUN**：每 ${T} ms 掃描一輪（看門狗時間 ${WATCHDOG_MS} ms）。按住 S1 讓燈亮，再把模式開關切到 STOP 看看。`);
    } else {
      say(clock.scanS / loop.speed < VISIBLE_SCAN_S
        ? `連續掃描中：每 ${T} ms 一輪，三個階段快到分不出先後。按一下 S1 試試。`
        : `連續掃描中：每 ${T} ms 一輪。亮起來的那一列是正在進行的階段。`);
    }
  }

  function setStepping(on: boolean): void {
    modeChips.highlight(on ? 1 : 0);
    stepBtn.disabled = !on;
    if (on === stepping) return;
    stepping = on;
    manual = null;
    if (on) {
      // Finish the scan in progress, so that the first single step is an input read.
      while (plc.mode === 'RUN' && plc.phase !== 'read-inputs') clock.stepPhase(onPhase);
      say('**單步模式**：時間暫停了。先按一下 S1 改變輸入，再按「單步 ▸」，一次只走一個階段。');
    } else {
      target = clock.t;
      lastChange = clock.t;
      sayRunning();
    }
    paint();
  }

  function manualStep(): void {
    if (!stepping || plc.mode !== 'RUN') return;
    const inputAhead = physIn() !== plc.tags.bool('Start');
    const imageAhead = plc.tags.bool('Lamp') !== physOut();
    const wasOut = physOut();
    lastChange = clock.nextAt;
    const e = clock.stepPhase(onPhase);
    if (!e) return;
    if (e.phase === 'read-inputs') {
      manual = { inputAhead, executed: false };
      const v = bitText(plc.tags.bool('Start'));
      say(`**① 讀輸入**：把端子 \`I0.0\` 的狀態（${v}）抄進輸入映像 \`Start\`${inputAhead ? '，映像這才跟上按鈕' : ''}。接下來這一輪，程式看到的 \`Start\` 固定是 ${v}。`);
    } else if (e.phase === 'execute') {
      if (manual) manual.executed = true;
      const img = plc.tags.bool('Lamp');
      say(`**② 執行程式**：用輸入映像算出 \`Lamp\` = ${bitText(img)}，寫進輸出映像。${img !== physOut() ? '端子 `Q0.0` 還沒變——燈還沒有反應。' : '端子 `Q0.0` 本來就是這個值。'}`, img !== physOut() ? 'warn' : '');
    } else {
      if (manual?.executed && manual.inputAhead && imageAhead) sawBothMoments = true;
      manual = null;
      const out = physOut();
      say(`**③ 寫輸出**：把輸出映像 \`Lamp\`（${bitText(out)}）送到端子 \`Q0.0\`${out !== wasOut ? `，燈${out ? '亮了' : '熄了'}` : ''}。這一輪掃描結束，下一輪馬上從 ① 開始。`, out !== wasOut ? 'ok' : '');
    }
    paint();
    check();
  }

  function setCpu(mode: 'RUN' | 'STOP'): void {
    cpuChips.highlight(mode === 'RUN' ? 0 : 1);
    if (mode === plc.mode && !plc.fault) return;
    plc.mode = mode;
    shownFault = null;
    if (mode === 'STOP') {
      say('CPU 切到 **STOP**：程式不再執行，所有實體輸出立刻關閉——這就是輸出的安全狀態。端子 `I0.0` 仍然跟著 S1 變化，只是沒有人去讀它。', 'warn');
    } else {
      target = clock.t;
      say('CPU 回到 **RUN**：先做一次暖啟動（映像區回到初始值），再從第一輪掃描開始。S1 如果還按著，燈會自己再亮起來。', 'ok');
    }
    paint();
  }

  // ---------------------------------------------------------------- painting
  const setBit = (node: HTMLElement, on: boolean): void => {
    const t = bitText(on);
    if (node.textContent !== t) node.textContent = t;
    node.classList.toggle('on', on);
  };
  const setText = (node: HTMLElement, t: string): void => { if (node.textContent !== t) node.textContent = t; };

  function paint(): void {
    const pin = physIn(), img = plc.tags.bool('Start'), oimg = plc.tags.bool('Lamp'), pout = physOut();
    const running = plc.mode === 'RUN';
    const fast = running && !stepping && clock.scanS / loop.speed < VISIBLE_SCAN_S;
    setBit(bIn, pin); setBit(bImg, img); setBit(bOutImg, oimg); setBit(bOut, pout);
    const lagI = running && !fast && pin !== img;
    const lagO = running && !fast && oimg !== pout;
    bImg.classList.toggle('lag', lagI);
    bOut.classList.toggle('lag', lagO);
    setText(lagIn, lagI ? '≠ 端子：還沒讀進來' : '');
    setText(lagOut, lagO ? '≠ 映像：還沒寫出去' : '');
    pb.classList.toggle('on', pin);
    pb.setAttribute('aria-pressed', String(pin));
    setText(pbCap, pin ? '按住中' : '已放開');
    lamp.classList.toggle('on', pout);
    setText(lampCap, pout ? '亮' : '熄滅');
    wIn.classList.toggle('hot', pin);
    wOut.classList.toggle('hot', pout);
    rung.classList.toggle('on', running && plc.lastTrace?.rungs[0] === true);
    for (const name of Object.keys(ph) as ScanPhase[]) {
      ph[name].classList.toggle('busy', fast);
      ph[name].classList.toggle('active', running && !fast && lastPhase === name);
      ph[name].classList.toggle('next', running && stepping && plc.phase === name);
    }
    plcBox.classList.toggle('stopped', !running);
    cpuPill.set(plc.fault ? 'FAULT' : plc.mode, plc.fault ? 'danger' : running ? 'ok' : 'muted');
    setText(scanOut, running ? `掃描 #${plc.scanCount + 1}` : '掃描停止');
    if (stepping) {
      const next = plc.phase === 'read-inputs' ? '① 讀輸入' : plc.phase === 'execute' ? '② 執行程式' : '③ 寫輸出';
      setText(stepBtn, `單步 ▸ ${next}`);
    } else setText(stepBtn, '單步 ▸');
    if (plc.fault && plc.fault !== shownFault) {
      shownFault = plc.fault;
      cpuChips.highlight(1);
      say(`${describePlcFault(plc.fault)} 先把掃描時間調回 ${WATCHDOG_MS} ms 以內，再把模式開關切回 RUN。`, 'danger');
    }
  }

  const check = variant === 'scan'
    ? taskChecker(ctx, {
      'step-scan': () => sawBothMoments,
      'measure-delay': () => delayMeasured(plc.scanMs, meter),
    })
    : () => {};

  const loop = createLoop((dt) => {
    frameWall = performance.now();
    if (!stepping) {
      target += dt;
      runUntil(target);
      if (td && capturing()) record(clock.t);
    }
    paint();
    check();
  });

  pb.addEventListener('click', () => setPressed(!physIn(), stepping ? clock.t : nowSim()));

  // ---------------------------------------------------------------- per-step configuration
  const show = (node: HTMLElement, on: boolean): void => { node.style.display = on ? '' : 'none'; };
  const timers: number[] = [];
  const later = (ms: number, fn: () => void): void => { timers.push(window.setTimeout(fn, ms)); };
  const cancelDemo = (): void => {
    timers.forEach((t) => window.clearTimeout(t));
    timers.length = 0;
    script.length = 0;
    loop.speed = Number(speedSel.value);
  };

  show(cpuRow, variant === 'cpu');
  show(modeRow, false);
  show(speedSel.el, false);
  show(scanSlider.el, variant === 'cpu');
  show(timingBox, false);
  sayRunning();
  paint();
  loop.start();
  requestAnimationFrame(layout);

  return {
    destroy() {
      cancelDemo();
      loop.stop();
      ro.disconnect();
      td?.destroy();
    },
    onStep(i) {
      if (variant === 'cpu') return;
      const stage = Math.min(i, 2);
      show(modeRow, stage >= 1);
      show(scanSlider.el, stage >= 2);
      show(speedSel.el, stage >= 2);
      show(timingBox, stage >= 2);
      if (stage >= 2) ensureTiming();
      else if (speedSel.value !== '1') speedSel.set('1');   // slow motion belongs to step 3
      cancelDemo();
      setStepping(stage === 1);
    },
    solve(taskId) {
      if (variant !== 'scan') return;
      cancelDemo();
      if (taskId === 'step-scan') {
        setStepping(true);
        while (plc.phase !== 'read-inputs') clock.stepPhase(onPhase);   // start from a scan boundary
        manual = null;
        if (physIn() === plc.tags.bool('Start')) setPressed(!physIn(), clock.t);  // something to carry through the scan
        later(900, manualStep);
        later(1800, manualStep);
        later(2700, manualStep);
      } else if (taskId === 'measure-delay') {
        setStepping(false);
        scanSlider.set(MEASURE_SCAN_MS);
        say(`看解答：掃描週期設成 ${MEASURE_SCAN_MS} ms，然後在三個不同的時機改變 S1——其中一次剛好在「① 讀輸入」之後。`);
        loop.speed = 0.4;
        const T = MEASURE_SCAN_MS / 1000;
        const r = clock.nextReadAt + 2 * T;                    // two quiet scans first, so nothing is still on its way
        // 0.5, 0.9 and 0.08 of a scan after an input read: delays of 1.5, 1.1 and 1.92 scan times.
        for (const k of [0.5, 2.9, 4.08]) script.push({ at: r + k * T, run: () => setPressed(!physIn(), clock.t) });
        script.push({
          at: r + 6.5 * T,
          run: () => {
            loop.speed = Number(speedSel.value);
            say(`三次量到 ${meter.samples.map((s) => Math.round(s.ms)).join('、')} ms：最短略多於 1 個掃描週期，最長接近 2 個。差別只在輸入改變時離下一次「① 讀輸入」還有多久。`, 'ok');
          },
        });
      }
    },
  };
}
