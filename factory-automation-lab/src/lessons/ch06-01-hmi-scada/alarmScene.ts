import type { LessonContext } from '@/types';
import { Plot2D, button, configPanel, createLoop, dataTable, el, simTitle, slider, taskChecker, type Scene } from '@/ui';
import {
  CLEAR_EARLY_S, CLEAR_WITHIN_S, RAISE_WITHIN_S, evaluateAlarm, judgeAlarm, recordHighLevelEvent,
  type AlarmEvent, type AlarmSettings,
} from './logic';

/** Replay speed: the 150 s record passes in about three seconds. */
const REPLAY_SPEED = 50;
const LANE_LOW = 1.49, LANE_HIGH = 1.51;

/** Step 4: one recorded high-level event replayed through the alarm settings of the learner. */
export function alarmScene(host: HTMLElement, ctx: LessonContext): Scene {
  const sc = recordHighLevelEvent();
  const end = sc.measured[sc.measured.length - 1].t;
  /** Settings the replay uses; the sliders only take effect when they are applied. */
  let applied: AlarmSettings = { limit: sc.limit, deadband: 0, onDelayS: 0, offDelayS: 0 };
  let events: AlarmEvent[] = evaluateAlarm(sc.measured, applied);
  let now = end;
  let learnerRun = false;

  simTitle(host, 'LT1 高液位警報：同一段紀錄反覆重播', '一次高液位事件');
  const plot = new Plot2D(host, {
    xLabel: 't (s)', yLabel: 'm', height: 230, xRange: [0, end], yRange: [1.47, 1.68], maxPoints: 6000,
    series: [
      { name: 'LT1 量測值', color: '--series-6', width: 1.3 },
      { name: '平均液位', color: '--fg-muted', dash: [5, 4], width: 1.3 },
      { name: '警報狀態（高 = 發報中）', color: '--danger', width: 2 },
    ],
  });
  plot.setSeries(1, sc.truth.map((p) => ({ x: p.t, y: p.v })));

  const panel = configPanel(host, { title: 'T1 液位高警報', subtitle: '設定值 1.60 m', compact: true });
  const edited = (): void => panel.setStatus('設定未套用', 'warn');
  const sDead = slider(panel.body, { label: '死區（遲滯）', min: 0, max: 0.2, step: 0.01, value: 0, unit: 'm', onInput: edited });
  const sOn = slider(panel.body, { label: '觸發延遲 on-delay', min: 0, max: 10, step: 0.5, value: 0, unit: 's', onInput: edited });
  const sOff = slider(panel.body, { label: '恢復延遲 off-delay', min: 0, max: 20, step: 1, value: 0, unit: 's', onInput: edited });
  button(panel.footer, { label: '套用並重播', variant: 'primary', onClick: () => apply() });
  panel.footer.appendChild(el('span', { class: 'fa-note' }, '操作員處置：確認 V1 是否關到位，關不了就關手動閥。'));

  const criteria = el('div', { class: 'hs-criteria', role: 'status' });
  host.appendChild(criteria);
  const table = dataTable<AlarmEvent>(host, {
    caption: '警報清單', compact: true, maxHeight: 170, empty: '（沒有警報）',
    columns: [
      { key: 'n', label: '#', render: (_r, i) => i + 1 },
      { key: 'raisedAt', label: '觸發', mono: true, align: 'right', render: (r) => `${r.raisedAt.toFixed(1)} s` },
      { key: 'clearedAt', label: '恢復', mono: true, align: 'right', render: (r) => (r.clearedAt === null || r.clearedAt > now ? '發報中' : `${r.clearedAt.toFixed(1)} s`) },
      { key: 'msg', label: '訊息', render: () => 'T1 液位高（≥ 1.60 m）' },
    ],
  });

  const loop = createLoop((dt) => {
    now = Math.min(end, now + dt * REPLAY_SPEED);
    paint();
    if (now >= end) { loop.stop(); check(); }
  });

  function apply(): void {
    applied = { limit: sc.limit, deadband: sDead.value, onDelayS: sOn.value, offDelayS: sOff.value };
    events = evaluateAlarm(sc.measured, applied);
    learnerRun = true;
    now = 0;
    panel.setStatus('已套用', 'ok');
    loop.start();
  }

  function criterion(ok: boolean, text: string): HTMLElement {
    return el('div', {}, el('span', { class: ok ? 'hs-match' : 'hs-differ' }, ok ? '✓' : '✕'), el('span', {}, text));
  }

  let shownRows = '';
  function paint(): void {
    const upto = sc.measured.filter((p) => p.t <= now + 1e-9);
    plot.setSeries(0, upto.map((p) => ({ x: p.t, y: p.v })));
    // Alarm state as a digital lane at the bottom of the plot.
    const lane: { x: number; y: number }[] = [{ x: 0, y: LANE_LOW }];
    for (const e of events) {
      if (e.raisedAt > now) break;
      const off = e.clearedAt !== null && e.clearedAt <= now ? e.clearedAt : null;
      lane.push({ x: e.raisedAt, y: LANE_LOW }, { x: e.raisedAt, y: LANE_HIGH }, { x: off ?? now, y: LANE_HIGH });
      if (off !== null) lane.push({ x: off, y: LANE_LOW });
    }
    if (lane[lane.length - 1].y === LANE_LOW) lane.push({ x: now, y: LANE_LOW });
    plot.setSeries(2, lane);
    plot.setMarkers([
      { y: sc.limit, color: '--danger', dash: [6, 4], label: '設定值 1.60' },
      ...(applied.deadband > 0 ? [{ y: sc.limit - applied.deadband, color: '--warn', dash: [2, 4], label: `恢復 ${(sc.limit - applied.deadband).toFixed(2)}` }] : []),
    ]);

    const visible = events.filter((e) => e.raisedAt <= now);
    const key = `${visible.length}/${visible.filter((e) => e.clearedAt !== null && e.clearedAt <= now).length}/${applied.deadband},${applied.onDelayS},${applied.offDelayS}`;
    if (key !== shownRows) { shownRows = key; table.setRows(visible); }

    if (now < end) { criteria.replaceChildren(el('span', {}, `重播中…… ${now.toFixed(0)} / ${end.toFixed(0)} s，警報 ${visible.length} 筆`)); return; }
    const v = judgeAlarm(sc, events);
    const raise = v.raiseDelayS === null ? '整段都沒有發報'
      : v.raiseDelayS < 0 ? `平均液位超過前 ${(-v.raiseDelayS).toFixed(1)} s 就發報（浪頭先碰到設定值）` : `真正超過後 ${v.raiseDelayS.toFixed(1)} s 發報`;
    const clearText = v.count === 0 ? '沒有警報可恢復' : v.clearDelayS === null ? '液位降回來了，警報到紀錄結束仍未恢復'
      : v.clearDelayS < 0 ? `平均液位回到設定值前 ${(-v.clearDelayS).toFixed(1)} s 就恢復` : `平均液位回到設定值後 ${v.clearDelayS.toFixed(1)} s 恢復`;
    criteria.replaceChildren(
      criterion(v.single, `同一次事件只產生 1 筆警報：目前 ${v.count} 筆`),
      criterion(v.timely, `${RAISE_WITHIN_S} s 內要發報：${raise}`),
      criterion(v.clears, `事件結束後 ${CLEAR_WITHIN_S} s 內恢復，也不提早超過 ${CLEAR_EARLY_S} s：${clearText}`));
  }

  const check = taskChecker(ctx, { 'tame-alarm': () => learnerRun && now >= end && judgeAlarm(sc, events).ok });
  paint();

  return {
    destroy() { loop.stop(); plot.destroy(); },
    solve(taskId) {
      if (taskId !== 'tame-alarm') return;
      sDead.set(0.06); sOn.set(1); sOff.set(0);
      apply();
      // Say why these values work, next to the controls.
      panel.setTitle('T1 液位高警報', '設定值 1.60 m｜示範：死區 0.06 m 大過波浪，延遲 1 s 濾掉浪頭');
    },
  };
}
