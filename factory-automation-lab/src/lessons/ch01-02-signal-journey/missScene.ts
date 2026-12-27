import type { LessonContext } from '@/types';
import { button, controlPanel, row, select, simTitle, slider, taskChecker, type Scene } from '@/ui';
import { TimingDiagram, type TimingSpan } from '@/ui/timing';
import { BATCH, Journey, REQUIRED_SPEED, countedAll, pulseMs, surelySeen, type BatchResult, type JourneyConfig } from './logic';
import { bars, counters, journeyView, message } from './view';

/** Step 3: how short may a pulse be before the PLC loses bottles? */
export function missScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, '每一支都數得到嗎？', `產能要求 ≥ ${REQUIRED_SPEED.toFixed(1)} m/s`);
  let mode: 'live' | 'batch' | 'done' = 'live';
  let model = new Journey({ scanMs: 50 });
  let result: BatchResult | null = null;
  let spans: TimingSpan[] = [];
  /** Simulated seconds per real second during a batch: about 3 s whatever the settings. */
  let turbo = 1;

  const view = journeyView(host, (dt) => {
    if (mode === 'live') model.step(dt);
    else if (mode === 'batch') runBatch(dt * turbo);
    paint();
    check();
  });
  view.focus(['di', 'image', 'program']);

  const count = counters(host, ['實際到達 B1', 'PLC 計到', '漏掉']);
  const panel = controlPanel(host, { compact: true });
  const speed = slider(panel, { label: '輸送帶速度', min: 0.2, max: 2, step: 0.1, value: 0.5, unit: 'm/s', onInput: (v) => change({ speed: v }) });
  const scan = slider(panel, { label: 'PLC 掃描週期', min: 5, max: 100, step: 5, value: 50, unit: 'ms', onInput: (v) => change({ scanMs: v }) });
  const filter = select(panel, {
    label: '輸入濾波', value: '3', options: [{ value: '1', label: '1 ms' }, { value: '3', label: '3 ms（典型）' }, { value: '10', label: '10 ms' }],
    onChange: (v) => change({ filterMs: Number(v) }),
  });
  button(row(panel), { label: `▶▶ 跑一批 ${BATCH} 支`, variant: 'primary', onClick: () => startBatch() });

  const compare = bars(host, ['遮光時間', '掃描＋濾波']);
  const say = message(host);
  const chart = new TimingDiagram(host, {
    title: 'B1 訊號、輸入映像與計數值',
    lanes: [
      { id: 'phys', label: '① B1', kind: 'digital', color: '--series-1' },
      { id: 'img', label: '③ 輸入映像', kind: 'digital', color: '--series-4' },
      { id: 'count', label: '⑤ 計數值', kind: 'bus', color: '--ok', format: String },
    ],
    window: 3,
  });

  function use(j: Journey): void {
    model = j;
    spans = [];
    chart.clear();
    chart.setSpans([]);
    chart.push(0, { phys: false, img: false, count: 0 });
    view.attach(j, {
      onSignal(t, lane, v) { if (lane !== 'filt') chart.push(t, { [lane]: v }); },
      onOutcome(o) {
        if (o.seen) return;
        spans = [...spans.filter((s) => s.t1 > o.t1 - 4), { lane: 'phys', t0: o.t0, t1: o.t1, label: '漏', color: '--danger' }];
        chart.setSpans(spans);
      },
    });
  }

  function change(c: Partial<JourneyConfig>): void {
    if (mode === 'live') model.configure(c);
    else { use(new Journey({ ...model.cfg, ...c })); mode = 'live'; }
    result = null;
    explain();
  }

  function startBatch(): void {
    result = null;
    use(new Journey({ ...model.cfg }));
    turbo = (BATCH * 0.39) / model.cfg.speed / 3;
    mode = 'batch';
    say(`正在快轉 ${BATCH} 支瓶子……`);
  }

  function runBatch(dt: number): void {
    let left = dt;
    while (left > 0 && mode === 'batch') {
      if (model.line.counts.spawned >= BATCH) model.line.spawnPaused = true;
      model.step(0.02);
      left -= 0.02;
      if (model.passed < BATCH) continue;
      model.step(0.3); // let the last count reach the register
      mode = 'done';
      result = { cfg: { ...model.cfg }, actual: model.passed, counted: model.count, missed: model.missed };
      explain();
    }
  }

  function explain(): void {
    const c = model.cfg;
    const p = pulseMs(c.speed).toFixed(1), need = c.scanMs + c.filterMs;
    if (!result) {
      if (surelySeen(c)) say(`遮光 ${p} ms > ${need} ms：不論瓶子何時到，都一定讀得到。`, 'ok');
      else say(`遮光 ${p} ms，沒有超過 ${need} ms：不能保證讀得到。`, 'warn');
    } else if (result.missed > 0) {
      say(`${result.actual} 支只計到 ${result.counted} 支，漏了 ${result.missed} 支，PLC 沒有任何錯誤訊息。遮光 ${p} ms，掃描＋濾波要 ${need} ms。`, 'danger');
    } else if (countedAll(result)) {
      say(`${result.actual} 支全部計到，速度也達到產能要求。遮光 ${p} ms > ${need} ms，所以這不是運氣。`, 'ok');
    } else if (!surelySeen(c)) {
      say(`這一批剛好沒漏，但遮光 ${p} ms 沒有超過 ${need} ms，餘裕不足，還不能算過關。`, 'warn');
    } else {
      say(`${result.actual} 支全部計到，但 ${c.speed.toFixed(1)} m/s 達不到產能要求 ${REQUIRED_SPEED.toFixed(1)} m/s。`, 'warn');
    }
  }

  function paint(): void {
    view.paint();
    chart.push(model.time, {});
    count.set(0, String(model.arrived));
    count.set(1, String(model.count));
    count.set(2, String(model.missed), model.missed ? 'bad' : '');
    const c = model.cfg;
    compare.set([
      [{ ms: pulseMs(c.speed), color: surelySeen(c) ? '--ok' : '--danger' }],
      [{ ms: c.scanMs, color: '--series-4' }, { ms: c.filterMs, color: '--series-6' }],
    ], 60);
  }

  const check = taskChecker(ctx, {
    'miss-bottles': () => model.missed >= 3 && model.passed - model.count >= 3,
    'count-all': () => countedAll(result),
  });
  use(model);
  explain();

  return {
    destroy() { view.scene.destroy(); chart.destroy(); },
    solve(taskId) {
      const target = taskId === 'miss-bottles' ? { speed: 2, scanMs: 80 } : { speed: 1.2, scanMs: 20 };
      speed.set(target.speed);
      scan.set(target.scanMs);
      filter.set('3');
      startBatch();
    },
  };
}
