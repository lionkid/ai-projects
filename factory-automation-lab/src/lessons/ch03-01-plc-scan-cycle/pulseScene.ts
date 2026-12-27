/**
 * Scene "pulse" (step 4): bottles pass photo-eye B1 on the infeed belt and the PLC counts them.
 *
 * `PulseLine` places every edge of B1 and every input read at its exact instant, so a bottle is
 * lost exactly when its pulse fits between two reads. The learner changes the two things that
 * decide this — line speed (pulse width) and scan time — and reads the result off the counters.
 */
import './lesson.css';
import type { LessonContext } from '@/types';
import { button, controlPanel, el, renderInline, row, simTitle, slider, taskChecker, type Scene } from '@/ui';
import { ProcessScene, drawConveyor } from '@/ui/processGraphics';
import { TimingDiagram } from '@/ui/timing';
import { BELT_M, BOTTLE_M, FAST_SPEED, MISS_GOAL, PulseLine, STREAK_GOAL, allCaught, pulseAlwaysSeen } from './logic';
import type { PulseHooks } from './logic';

/** Seconds of signal history on screen. */
const WINDOW_S = 1.2;

export function pulseScene(host: HTMLElement, ctx: LessonContext): Scene {
  let model = new PulseLine();
  /** Bottles that have passed B1: item id → did the PLC see the pulse? */
  const verdict = new Map<number, boolean>();
  let missSpans: { t0: number; t1: number }[] = [];
  let paused = false;
  let turbo = 1;
  let frame = 0;
  /** The "that was luck" remark has been made for the present streak. */
  let lucky = false;
  /** While a solution is being shown: restore normal speed once this holds. */
  let demoUntil: (() => boolean) | null = null;

  simTitle(host, '入口光電 B1：每一瓶都數得到嗎？', 'B1 → 計數器');

  // The belt is drawn in metres, margins in pixels (see the process demo): fits 360 px and 600 px panes.
  const BELT_W = 0.2, SPAN = BELT_M + 0.45 * BELT_W;
  const LEFT = 12, RIGHT = 26, BELOW = 44;
  const pxPerM = Math.max(40, ((host.clientWidth || 560) - LEFT - RIGHT) / SPAN);
  const above = 0.34 * pxPerM + 26;
  const scene = new ProcessScene(host, {
    height: Math.round(above + BELOW),
    world: { xmin: -LEFT / pxPerM, xmax: SPAN + RIGHT / pxPerM, ymin: -BELOW / pxPerM, ymax: above / pxPerM },
    onFrame(dt) {
      if (!paused) advance(dt * turbo);
      if (++frame % 4 === 0) paint();
    },
    draw(cv) {
      drawConveyor(cv, {
        x: 0, y: 0, length: BELT_M, width: BELT_W, beltPhase: model.line.travel, running: !paused,
        sensors: model.line.sensors,
        // Past B1 a bottle shows what happened to it: green = counted, red = the PLC never saw it.
        items: model.line.items.map((it) => {
          const seen = verdict.get(it.id);
          return seen === undefined ? it : { ...it, color: seen ? '--ok' : '--danger' };
        }),
        kindColors: { bottle: '--series-1' },
      });
    },
  });

  const counts = el('div', { class: 'l31-counts' });
  host.appendChild(counts);
  const counter = (label: string): { box: HTMLDivElement; set(v: string): void } => {
    const v = el('span', { class: 'v' }, '0');
    const box = el('div', { class: 'l31-count' }, el('span', { class: 'k' }, label), v);
    counts.appendChild(box);
    return { box, set: (t) => { if (v.textContent !== t) v.textContent = t; } };
  };
  const cPassed = counter('實際通過 B1');
  const cCounted = counter('PLC 計到（C1.CV）');
  const cMissed = counter('漏數');
  const cStreak = counter(`連續計到（≥ ${FAST_SPEED} m/s）`);

  const msg = el('div', { class: 'l31-msg', role: 'status' });
  host.appendChild(msg);
  const say = (md: string, tone: '' | 'ok' | 'warn' | 'danger' = ''): void => {
    msg.className = `l31-msg ${tone}`.trim();
    msg.innerHTML = renderInline(md);
  };

  const panel = controlPanel(host);
  const speedSlider = slider(panel, {
    label: '輸送帶速度', min: 0.4, max: 2, step: 0.1, value: model.speed, unit: 'm/s', format: (v) => v.toFixed(1),
    onInput: (v) => { model.speed = v; explain(); },
  });
  const scanSlider = slider(panel, {
    label: '掃描週期', min: 5, max: 100, step: 5, value: model.scanMs, unit: 'ms',
    onInput: (v) => { model.scanMs = v; explain(); },
  });
  const btnRow = row(panel);
  const pauseBtn = button(btnRow, { label: '⏸ 暫停', small: true, title: '暫停畫面，慢慢看時序圖', onClick: () => setPaused(!paused) });
  button(btnRow, { label: '計數歸零', small: true, variant: 'ghost', onClick: () => restart() });

  host.appendChild(el('div', { class: 'fa-note' }, '時序圖：「讀輸入」那一列每一格是一輪掃描；脈波如果整個落在同一格裡，輸入映像就不會有任何變化。'));
  const td = new TimingDiagram(host, {
    title: 'B1 的脈波與 PLC 讀輸入的時機',
    lanes: [
      { id: 'b1', label: 'B1 實體輸入', kind: 'digital', color: '--series-1', height: 28 },
      { id: 'scan', label: '讀輸入', kind: 'bus', color: '--fg-muted', height: 20, format: () => '' },
      { id: 'img', label: '輸入映像', kind: 'digital', color: '--series-5', height: 28 },
      { id: 'cv', label: '計數值', kind: 'bus', color: '--ok', height: 24, format: (v) => String(v) },
    ],
    window: WINDOW_S, timeUnit: 'ms',
  });
  td.push(0, { b1: false, img: false, cv: 0, scan: 0 });

  const hooks: PulseHooks = {
    onPhase(e) {
      if (e.phase === 'read-inputs') td.push(e.t, { img: model.plc.tags.bool('BottleAtInlet'), scan: e.scan });
      else if (e.phase === 'execute') td.push(e.t, { cv: model.counted });
    },
    onEdge(t, blocked) { td.push(t, { b1: blocked }); },
    onOutcome(o) {
      verdict.set(o.itemId, o.seen);
      if (!o.seen) missSpans.push({ t0: o.t0, t1: o.t1 });
    },
  };

  function advance(dt: number): void {
    if (!(dt > 0)) return;
    model.step(dt, hooks);
    const t = model.time;
    td.push(t, {});
    if (missSpans.length && missSpans[0].t1 < t - WINDOW_S - 0.5) missSpans = missSpans.filter((s) => s.t1 >= t - WINDOW_S - 0.5);
    td.setSpans(missSpans.map((s) => ({ lane: 'b1', t0: s.t0, t1: s.t1, label: '漏', color: '--danger' })));
    if (verdict.size > 64) {                                   // forget bottles that have left the belt
      const live = new Set(model.line.items.map((it) => it.id));
      for (const id of verdict.keys()) if (!live.has(id)) verdict.delete(id);
    }
    check();
    if (demoUntil?.()) { demoUntil = null; turbo = 1; }
  }

  const fmtMs = (ms: number): string => (ms >= 99.95 ? ms.toFixed(0) : ms.toFixed(1));

  /** Say what the present combination of pulse width and scan time means. */
  function explain(): void {
    const pulse = model.pulseMs, scan = model.scanMs;
    const head = `瓶身寬 ${BOTTLE_M * 1000} mm ÷ ${model.speed.toFixed(1)} m/s ＝ 脈波 **${fmtMs(pulse)} ms**，掃描週期 **${scan} ms**。`;
    if (pulseAlwaysSeen(pulse, scan)) {
      say(`${head}脈波不比掃描週期短：不論瓶子何時到，一定有一次「讀輸入」落在脈波裡，**不會漏數**。`, 'ok');
    } else {
      const share = Math.round((1 - pulse / scan) * 100);
      say(`${head}脈波比掃描週期短：瓶子剛好在兩次「讀輸入」之間通過時，PLC 完全不知道它來過——平均約 **${share} %** 會漏數。`, 'warn');
    }
  }

  function paint(): void {
    cPassed.set(String(model.passed));
    cCounted.set(String(model.counted));
    cMissed.set(String(model.missed));
    cMissed.box.classList.toggle('bad', model.missed > 0);
    cStreak.set(`${Math.min(model.fastStreak, STREAK_GOAL)} / ${STREAK_GOAL}`);
    cStreak.box.classList.toggle('good', model.fastStreak >= STREAK_GOAL);
    if (model.fastStreak >= STREAK_GOAL && !pulseAlwaysSeen(model.pulseMs, model.scanMs) && !lucky) {
      lucky = true;
      say(`連續 ${STREAK_GOAL} 瓶都數到了，但這次是**運氣好**：脈波 ${fmtMs(model.pulseMs)} ms 仍然比掃描週期 ${model.scanMs} ms 短，瓶子遲早會落在兩次讀輸入之間。把掃描週期調到不超過脈波寬度才算數。`, 'warn');
    }
    if (model.fastStreak < STREAK_GOAL) lucky = false;
  }

  function setPaused(p: boolean): void {
    paused = p;
    pauseBtn.textContent = p ? '▶ 繼續' : '⏸ 暫停';
  }

  /** Empty belt, counters at zero; speed and scan time stay as the sliders show them. */
  function restart(): void {
    const speed = model.speed, scanMs = model.scanMs;
    model = new PulseLine({ speed, scanMs });
    verdict.clear();
    missSpans = [];
    td.clear();
    td.setSpans([]);
    td.push(0, { b1: false, img: false, cv: 0, scan: 0 });
    explain();
    paint();
  }

  const check = taskChecker(ctx, {
    'miss-a-pulse': () => model.missed >= MISS_GOAL,
    'catch-all': () => allCaught(model),
  });

  explain();
  paint();

  return {
    destroy() {
      scene.destroy();
      td.destroy();
    },
    solve(taskId) {
      setPaused(false);
      if (taskId === 'miss-a-pulse') {
        // 1.0 m/s gives 50 ms pulses; a 100 ms scan sees only about every second one.
        speedSlider.set(1);
        scanSlider.set(100);
        turbo = 3;
        demoUntil = () => model.missed >= MISS_GOAL;
      } else if (taskId === 'catch-all') {
        // 1.6 m/s gives 31 ms pulses; a 20 ms scan always has a read inside each of them.
        speedSlider.set(Math.max(1.6, FAST_SPEED));
        scanSlider.set(20);
        turbo = 4;
        demoUntil = () => model.fastStreak >= STREAK_GOAL;
      }
    },
  };
}
