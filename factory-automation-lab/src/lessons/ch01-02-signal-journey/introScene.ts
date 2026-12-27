import type { LessonContext } from '@/types';
import { button, controlPanel, note, select, simTitle, type Scene } from '@/ui';
import { TimingDiagram, type TimingMarker } from '@/ui/timing';
import { Journey, type Trip } from './logic';
import { journeyView, message } from './view';

/** Steps 1–2: follow single bottles in slow motion; a magnified view of the latest front edge. */
export function introScene(host: HTMLElement, _ctx: LessonContext): Scene {
  simTitle(host, '一支瓶子的訊號走到哪裡了？', 'B1 → 儀表板');
  const model = new Journey();
  model.step(0.8); // the first bottle is about to reach B1
  let slow = 0.25;
  let paused = false;
  let shown: Trip | null = null;
  let reads: number[] = [];

  const view = journeyView(host, (dt) => {
    if (!paused) model.step(dt * slow);
    view.paint();
    // Wait until the magnified window has passed, so that every input read in it is known.
    const x = model.lastCounted;
    if (x && x !== shown && model.time > x.edge + range()) { shown = x; magnify(x); }
  });
  view.attach(model, {
    onScan(t) { reads.push(t); if (reads.length > 200) reads = reads.slice(-100); },
  });

  const panel = controlPanel(host, { compact: true });
  select(panel, {
    label: '播放速度', value: '0.25',
    options: [{ value: '0.05', label: '0.05×（慢動作）' }, { value: '0.25', label: '0.25×' }, { value: '1', label: '1×（實際速度）' }],
    onChange: (v) => { slow = Number(v); },
  });
  select(panel, {
    label: 'PLC 掃描週期', value: '20',
    options: [{ value: '10', label: '10 ms' }, { value: '20', label: '20 ms' }, { value: '50', label: '50 ms' }],
    onChange: (v) => model.configure({ scanMs: Number(v) }),
  });
  const pause = button(panel, {
    label: '⏸ 暫停', onClick: () => { paused = !paused; pause.textContent = paused ? '▶ 繼續' : '⏸ 暫停'; },
  });

  /** Seconds shown after the edge: filter, up to two scans and a little more. */
  const range = (): number => (2 * model.cfg.scanMs + 12) / 1000;
  const zoom = new TimingDiagram(host, {
    title: '最近一支瓶子的前緣放大圖',
    lanes: [
      { id: 'phys', label: '① B1 電壓', kind: 'digital', color: '--series-1' },
      { id: 'filt', label: '② DI 濾波後', kind: 'digital', color: '--series-6' },
      { id: 'img', label: '③ 輸入映像', kind: 'digital', color: '--series-4' },
      { id: 'count', label: '⑤ 計數值', kind: 'bus', color: '--ok', format: String },
    ],
    range: [-0.01, range()], timeUnit: 'ms',
  });
  const say = message(host);
  say('等第一支瓶子遮斷 B1……');
  note(host, '放大圖的 0 ms 是瓶子前緣遮斷 B1 的瞬間；直線是 PLC 每次掃描讀取輸入的時刻。');

  function magnify(x: Trip): void {
    const from = -0.01, to = range();
    const step = (id: string, at: number): void => zoom.setData(id, [[from, false], [at - x.edge, true], [to, true]]);
    zoom.setRange(from, to);
    step('phys', x.edge); step('filt', x.filtered!); step('img', x.image!);
    zoom.setData('count', [[from, x.n! - 1], [x.counted! - x.edge, x.n!], [to, x.n!]]);
    zoom.setMarkers(reads.map((t) => t - x.edge).filter((t) => t > from && t < to).map((t): TimingMarker => ({ t, label: '讀入', color: '--fg-muted' })));
    const ms = (a: number, b: number): string => ((b - a) * 1000).toFixed(1);
    say(`第 ${x.n} 支：濾波 ${ms(x.edge, x.filtered!)} ms → 等下一次讀入 ${ms(x.filtered!, x.image!)} ms → 程式算完、寫入暫存器 ${ms(x.image!, x.counted!)} ms，合計 ${ms(x.edge, x.counted!)} ms。`);
  }

  return {
    destroy() { view.scene.destroy(); zoom.destroy(); },
    onStep(i) { view.focus(i === 0 ? ['sensor', 'di'] : ['image', 'program', 'register']); },
  };
}
