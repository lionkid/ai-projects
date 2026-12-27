import type { LessonContext } from '@/types';
import { button, controlPanel, dataTable, row, select, simTitle, taskChecker, type Scene } from '@/ui';
import { TimingDiagram, type TimingMarker } from '@/ui/timing';
import { Journey, comparedBoth, type PollRun, type Source } from './logic';
import { counters, journeyView, message } from './view';

const RUN_S = 30;
const WINDOW_S = 8;
const SOURCE_LABEL: Record<Source, string> = { bit: 'B1 狀態 bit', count: 'BottleCount' };

/** Step 4: SCADA counts bottles itself from the sensor bit, or reads the PLC's result. */
export function pollScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, 'SCADA 該讀哪一個值？', '輪詢');
  let source: Source = 'bit';
  let mode: 'live' | 'run' | 'done' = 'live';
  let turbo = 1;
  let model = new Journey();
  let runs: PollRun[] = [];
  let markers: TimingMarker[] = [];
  let queue: Source[] = [];

  const got = (): number => (source === 'bit' ? model.bitCount : model.scadaCount);
  const view = journeyView(host, (dt) => {
    if (mode === 'live') model.step(dt);
    else if (mode === 'run') advanceRun(dt * turbo);
    chart.push(model.time, {});
    paint();
    check();
  });

  const count = counters(host, ['實際到達 B1', 'SCADA 顯示的產量', '經過時間']);
  const panel = controlPanel(host, { compact: true });
  const src = select<Source>(panel, {
    label: 'SCADA 產量的來源', value: 'bit',
    options: [{ value: 'bit', label: 'B1 狀態 bit' }, { value: 'count', label: 'PLC 的 BottleCount' }],
    onChange: (v) => { source = v; focus(); live(); },
  });
  const poll = select(panel, {
    label: '輪詢週期', value: '1',
    options: ['0.2', '0.5', '1', '2'].map((v) => ({ value: v, label: `${v} s` })),
    onChange: () => live(),
  });
  button(row(panel), { label: `▶▶ 跑 ${RUN_S} 秒`, variant: 'primary', onClick: () => { queue = []; start(12); } });

  const say = message(host);
  const table = dataTable<PollRun>(host, {
    compact: true, empty: '還沒有紀錄：兩種來源各跑一次來比較',
    columns: [
      { key: 'source', label: '來源', render: (r) => SOURCE_LABEL[r.source] },
      { key: 'pollS', label: '輪詢', align: 'right', render: (r) => `${r.pollS} s` },
      { key: 'actual', label: '實際', align: 'right', mono: true },
      { key: 'got', label: 'SCADA', align: 'right', mono: true },
      { key: 'err', label: '誤差', align: 'right', mono: true, render: (r) => (r.got === r.actual ? '0' : `${r.got > r.actual ? '+' : '−'}${Math.abs(r.got - r.actual)}`) },
    ],
  });
  const chart = new TimingDiagram(host, {
    title: '感測器狀態與 SCADA 輪詢時刻',
    lanes: [
      { id: 'img', label: 'PLC 裡的 bit', kind: 'digital', color: '--series-4' },
      { id: 'bit', label: 'SCADA 讀到', kind: 'digital', color: '--series-5' },
      { id: 'count', label: 'BottleCount', kind: 'bus', color: '--ok', format: String },
    ],
    window: WINDOW_S,
  });

  function use(j: Journey): void {
    model = j;
    markers = [];
    chart.clear();
    chart.setMarkers([]);
    chart.push(0, { img: false, bit: false, count: 0 });
    view.attach(j, {
      onSignal(t, lane, v) { if (lane === 'img' || lane === 'count') chart.push(t, { [lane]: v }); },
      onPoll(t, bit) {
        chart.push(t, { bit });
        markers = [...markers.filter((m) => m.t > t - WINDOW_S - 1), { t, color: '--fg-muted' }];
        chart.setMarkers(markers);
      },
    });
  }
  const fresh = (): Journey => new Journey({ pollS: Number(poll.value) });

  function live(): void {
    queue = [];
    use(fresh());
    mode = 'live';
    say(source === 'bit'
      ? '現在 SCADA 每次輪詢只看 B1 當下是 0 還是 1，由 0 變 1 就加一。圖上的直線是輪詢時刻。'
      : '現在 SCADA 直接讀 PLC 已經數好的 BottleCount。');
  }

  function start(rate: number): void {
    use(fresh());
    turbo = rate;
    mode = 'run';
    say(`快轉 ${RUN_S} 秒……`);
  }

  function advanceRun(dt: number): void {
    for (let left = dt; left > 0 && mode === 'run'; left -= 0.05) {
      model.step(0.05);
      // After 30 s the belt stops, and SCADA gets one more poll so that it can catch up.
      if (model.time >= RUN_S - 1e-6) model.line.speed = 0;
      if (model.time < RUN_S + model.cfg.pollS + 0.1) continue;
      mode = 'done';
      const r: PollRun = { source, pollS: model.cfg.pollS, actual: model.arrived, got: got() };
      runs = [...runs, r].slice(-6);
      table.setRows(runs);
      const lost = r.actual - r.got;
      if (lost === 0) say(`實際 ${r.actual} 支，SCADA 也是 ${r.got} 支。${source === 'count' ? '讀到的是累計結果，晚一點讀也不會少。' : '這次輪詢夠密，每次遮光都被碰到，但通訊量也大得多。'}`, 'ok');
      else say(`實際 ${r.actual} 支，SCADA 只有 ${r.got} 支：其餘 ${lost} 次遮光都發生在兩次輪詢之間。`, 'danger');
      const next = queue.shift();
      if (next) { src.set(next, { silent: true }); source = next; focus(); start(turbo); }
    }
  }

  function paint(): void {
    view.paint(String(got()));
    count.set(0, String(model.arrived));
    count.set(1, String(got()), mode === 'done' ? (got() === model.arrived ? 'good' : 'bad') : '');
    count.set(2, `${Math.min(model.time, mode === 'live' ? Infinity : RUN_S).toFixed(0)} s`);
  }
  const focus = (): void => view.focus(source === 'bit' ? ['image', 'scada'] : ['register', 'scada']);

  const check = taskChecker(ctx, { 'poll-vs-event': () => comparedBoth(runs) });
  focus();
  live();

  return {
    destroy() { view.scene.destroy(); chart.destroy(); },
    solve() {
      // The sensor bit first, then the register, 30 s each.
      runs = [];
      table.setRows(runs);
      poll.set('1', { silent: true });
      src.set('bit', { silent: true });
      source = 'bit';
      focus();
      queue = ['count'];
      start(24);
    },
  };
}
