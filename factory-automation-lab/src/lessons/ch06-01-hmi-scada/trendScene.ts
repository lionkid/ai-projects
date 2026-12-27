import type { LessonContext } from '@/types';
import { createRng } from '@/sim/util';
import { Plot2D, button, configPanel, el, readout, selectField, simTitle, slider, taskChecker, type Scene } from '@/ui';
import {
  MIN_REDUCTION_PCT, MotorCurrentRecorder, SAMPLE_PERIODS, judgeTrend, testTrend, type CurrentRecord, type TrendTest,
} from './logic';

const ZOOM_S = 12;

/** Step 5: one motor-current record, polled at the chosen period and stored with the chosen deadband. */
export function trendScene(host: HTMLElement, ctx: LessonContext): Scene {
  const recorder = new MotorCurrentRecorder();
  const rng = createRng(17);
  let period = 10;
  let deadband = 0;
  let rec: CurrentRecord = recorder.record(63.4);
  let test: TrendTest | null = null;

  simTitle(host, '輸送帶馬達 M1 的電流：第幾秒卡了一支瓶子？', '180 s 紀錄');
  const seriesSpec = [
    { name: '真實電流', color: '--grid-strong', width: 1.5 },
    { name: 'Historian 還原的趨勢', color: '--accent', width: 2 },
    { name: '讀到的樣本', color: '--series-4', points: true },
  ];
  const overview = new Plot2D(host, { height: 180, yLabel: 'A', xLabel: 't (s)', xRange: [0, recorder.durationS], yRange: [1.5, 5], series: seriesSpec });
  const zoom = new Plot2D(host, { height: 150, title: '放大卡瓶前後', yLabel: 'A', xLabel: 't (s)', yRange: [1.5, 5], series: seriesSpec, legend: false });

  const readouts = el('div', { class: 'fa-inline' });
  host.appendChild(readouts);
  const rSampled = readout(readouts, { label: '讀取點數', minWidth: '4ch' });
  const rStored = readout(readouts, { label: '儲存點數', minWidth: '4ch' });
  const rCut = readout(readouts, { label: '減少', unit: ' %', minWidth: '4ch' });
  const rSeen = readout(readouts, { label: '這次的尖峰', minWidth: '8ch' });

  const panel = configPanel(host, { title: 'M1 電流的趨勢設定', compact: true });
  const changed = (): void => { test = null; paint(); };
  const fPeriod = selectField(panel.body, {
    label: '取樣週期', value: String(period), options: SAMPLE_PERIODS.map((p) => ({ value: String(p), label: `${p} s` })),
    onChange: (v) => { period = Number(v); changed(); },
  });
  const sDead = slider(panel.body, { label: '死區：變化超過才存', min: 0, max: 2.5, step: 0.05, value: 0, unit: 'A', onInput: (v) => { deadband = v; changed(); } });
  slider(panel.body, { label: '卡瓶發生的時刻', min: 20, max: 160, step: 0.1, value: 63.4, unit: 's', onInput: (v) => { rec = recorder.record(v); paint(); } });
  button(panel.footer, { label: '驗證：隨機卡瓶 40 次', variant: 'primary', onClick: () => runTest() });
  const result = el('div', { class: 'hs-criteria', role: 'status' });
  host.appendChild(result);

  function runTest(): void {
    const starts = Array.from({ length: 40 }, () => 20 + 140 * rng.next());
    test = testTrend(recorder, starts, period, deadband);
    paint();
    check();
  }

  function criterion(ok: boolean, text: string): HTMLElement {
    return el('div', {}, el('span', { class: ok ? 'hs-match' : 'hs-differ' }, ok ? '✓' : '✕'), el('span', {}, text));
  }

  function paint(): void {
    const v = judgeTrend(rec, period, deadband);
    const real = rec.t.map((t, i) => ({ x: t, y: rec.amps[i] }));
    // A deadband historian says "unchanged until the next stored point": draw it as steps.
    const held: { x: number; y: number }[] = [];
    v.stored.forEach((p, i) => {
      if (i > 0) held.push({ x: p.t, y: v.stored[i - 1].v });
      held.push({ x: p.t, y: p.v });
    });
    held.push({ x: recorder.durationS, y: v.stored[v.stored.length - 1].v });
    const dots = v.sampled.map((p) => ({ x: p.t, y: p.v }));
    for (const plot of [overview, zoom]) { plot.setSeries(0, real); plot.setSeries(1, held); plot.setSeries(2, dots); }
    zoom.setRanges([rec.jamStart - ZOOM_S / 2, rec.jamStart + ZOOM_S / 2 + 2], [1.5, 5]);

    rSampled.set(String(v.sampled.length));
    rStored.set(String(v.stored.length));
    rCut.set(v.reductionPct.toFixed(0));
    rSeen.set(v.seenStored ? '看得到' : v.seenSampled ? '被死區吃掉' : '沒取樣到');

    if (!test) { result.replaceChildren(el('span', {}, '看得到這一次不代表每次都看得到。設定好之後按「驗證」，讓卡瓶發生在 40 個不同的時刻。')); return; }
    result.replaceChildren(
      criterion(test.caught === test.runs, `尖峰被取樣到：${test.caught} / ${test.runs} 次`),
      criterion(test.kept === test.runs, `儲存後尖峰仍在：${test.kept} / ${test.runs} 次`),
      criterion(test.longest, test.longest ? `${period} s 是不會漏掉的最長週期` : test.caught === test.runs ? `${period} s 抓得到，但還有更長的週期也抓得到，現在多讀了` : `${period} s 太長，尖峰會落在兩次取樣之間`),
      criterion(test.minReductionPct >= MIN_REDUCTION_PCT, `儲存點數至少減少 ${MIN_REDUCTION_PCT} %：最差的一次 ${test.minReductionPct.toFixed(0)} %`));
  }

  const check = taskChecker(ctx, { 'choose-sampling': () => test !== null && test.ok });
  paint();

  let timers: number[] = [];
  return {
    destroy() { timers.forEach((t) => window.clearTimeout(t)); overview.destroy(); zoom.destroy(); },
    solve(taskId) {
      if (taskId !== 'choose-sampling') return;
      timers.forEach((t) => window.clearTimeout(t));
      fPeriod.set('2');
      panel.setTitle('M1 電流的趨勢設定', '示範：週期不超過尖峰寬度，死區介於平時起伏與尖峰高度之間');
      timers = [
        window.setTimeout(() => sDead.set(0.4), 500),
        window.setTimeout(() => runTest(), 1200),
      ];
    },
  };
}
