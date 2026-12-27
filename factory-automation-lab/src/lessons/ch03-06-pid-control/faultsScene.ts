import type { LessonContext } from '@/types';
import type { PidAction } from '@/sim/process';
import { Plot2D, button, controlPanel, dataTable, el, note, row, select, simTitle, slider, split, statusPill, taskChecker, toggle, type Scene } from '@/ui';
import { CUT_AT, CUT_S, CUT_TEST_S, LEVEL_H, LEVEL_TO, LevelLoop, Trace, cutResult, windupSeen, type CutResult } from './logic';
import { Clock, TANK_WORLD, advancePhase, drawLevelLoop, stageHeight, trendLegend } from './stage';

/** Steps 6–7: a level loop with the wrong control action, then a supply failure with and without anti-windup. */
export function faultsScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, 'T1 液位迴路：兩個常見錯誤', 'Kp 4 · Ti 20 s');
  const START = 55;
  const loop = new LevelLoop(START);
  Object.assign(loop.pid, { kp: 4, ti: 20, action: 'direct' as PidAction });
  const phase = { in: 0, out: 0 };
  const results: CutResult[] = [];
  let t = 0, tick = 0, heldS = 0;
  let test: Trace | null = null;
  let previous: [number, number][] = [];
  let step = -1;
  /** The recap step corrected the loop itself; going back to step 6 restores the fault. */
  let corrected = false;

  const [left, right] = split(host);
  const clock = new Clock(left, {
    h: LEVEL_H, speed: 4, height: stageHeight(left), world: TANK_WORLD, step: advance, after: refresh,
    draw: (cv) => drawLevelLoop(cv, loop, phase, diverging()),
  });
  const plot = new Plot2D(right, {
    title: '趨勢圖（%）', xLabel: 't (s)', xWindow: CUT_TEST_S, height: 195, yRange: [0, 105], legend: false,
    series: [
      { name: 'SP', color: '--fg-muted', dash: [5, 4] }, { name: 'PV', color: '--series-6' },
      { name: '輸出', color: '--series-4', width: 1.2 }, { name: '上次 PV', color: '--series-5', width: 1.2 },
    ],
  });
  trendLegend(right);
  clock.controls(host, () => { if (test) void clock.skip(() => !test, 260); });

  const line = el('div', { class: 'fa-inline', style: { marginTop: '6px' } });
  host.appendChild(line);
  const pill = statusPill(line, { text: '', tone: 'muted' });
  const status = note(host, '');

  const panel = controlPanel(host);
  const sAction = select<PidAction>(panel, {
    label: '控制器作用方向', value: 'direct',
    options: [{ value: 'direct', label: '正作用（PV 上升 → 輸出上升）' }, { value: 'reverse', label: '反作用（PV 上升 → 輸出下降）' }],
    onChange: (a) => { loop.pid.action = a; touched(); },
  });
  const sSp = slider(panel, { label: '設定值 SP', min: 20, max: 80, step: 1, value: LEVEL_TO, unit: '%', onInput: (v) => { loop.sp = v; touched(); } });
  const sMan = slider(panel, { label: '手動輸出（V1 開度）', min: 0, max: 100, step: 1, value: Math.round(loop.out), unit: '%', onInput: (v) => { loop.manual = v; touched(); } });
  const r = row(panel);
  const tAuto = toggle(r, { label: '自動（AUTO）', value: true, onChange: (v) => setAuto(v) });
  const tAw = toggle(r, { label: '抗積分飽和', value: true, onChange: (v) => { loop.pid.antiWindup = v ? 'clamp' : 'none'; touched(); } });
  const bCut = button(r, { label: `▶ 停水測試：進水中斷 ${CUT_S} 秒`, variant: 'primary', onClick: startCut });

  const table = dataTable<CutResult>(host, {
    compact: true, caption: '停水測試紀錄（最近 4 次）', empty: '還沒有測試紀錄',
    columns: [
      { key: 'aw', label: '抗積分飽和', render: (c) => (c.antiWindup ? '開' : '關') },
      { key: 'peak', label: '復水後最高液位', align: 'right', render: (c) => `${c.peak.toFixed(0)} %${c.peak > 99.5 ? '（溢流）' : ''}` },
      { key: 'back', label: '復水後多久回到 ±2 %', align: 'right', render: (c) => (Number.isFinite(c.back) ? `${c.back.toFixed(0)} s` : '未穩定') },
    ],
  });

  const check = taskChecker(ctx, {
    'fix-action': () => !corrected && heldS >= 20,
    'compare-windup': () => windupSeen(results),
  });

  function diverging(): boolean { return loop.mode === 'pid' && loop.pid.action === 'direct'; }
  function say(text: string): void { if (status.textContent !== text) status.textContent = text; }

  function setAuto(auto: boolean): void {
    loop.setMode(auto ? 'pid' : 'manual');
    // Bumpless both ways: the manual slider starts from the present valve position.
    sMan.set(Math.round(loop.out), { silent: true });
    touched();
    layout();
  }

  function touched(): void {
    if (test) { loop.supply = 1; test = null; clock.setSkippable(false); }
    message = '';
    heldS = 0;
    clock.paused = false;
  }

  function layout(): void {
    sMan.el.style.display = loop.mode === 'manual' ? '' : 'none';
    // The supply test only makes sense once the loop works.
    bCut.disabled = loop.mode !== 'pid' || loop.pid.action !== 'reverse';
    bCut.title = bCut.disabled ? '先改正作用方向，並切到自動' : '';
  }

  let message = '';
  function startCut(): void {
    touched();
    loop.settleAt(LEVEL_TO);
    loop.sp = LEVEL_TO;
    sSp.set(LEVEL_TO, { silent: true });
    t = 0; tick = 0;
    plot.clear();
    plot.push(0, [LEVEL_TO, loop.pv, loop.out]);
    if (previous.length) plot.setSeries(3, previous);
    plot.setMarkers([{ x: CUT_AT, color: '--warn', label: '停水' }, { x: CUT_AT + CUT_S, color: '--ok', label: '復水' }]);
    test = new Trace();
    test.add(0, loop.level);
    clock.setSkippable(true);
  }

  function finishCut(tr: Trace): void {
    const c = cutResult(tr, loop.pid.antiWindup !== 'none');
    results.push(c);
    table.setRows(results.slice(-4));
    previous = tr.t.map((x, k): [number, number] => [x, tr.y[k]]).filter((_, k) => k % 10 === 0);
    test = null;
    clock.setSkippable(false);
    clock.paused = true;
    message = c.antiWindup
      ? `抗積分飽和開啟：復水後最高只到 ${c.peak.toFixed(0)} %。切換開關再測一次，比較兩條曲線。`
      : `抗積分飽和關閉：停水期間積分一直累加，復水後液位衝到 ${c.peak.toFixed(0)} %。`;
    check();
  }

  function advance(): void {
    if (test) loop.supply = t >= CUT_AT && t < CUT_AT + CUT_S ? 0 : 1;
    loop.step();
    t += LEVEL_H;
    advancePhase(loop, phase, LEVEL_H);
    const good = !test && loop.mode === 'pid' && loop.pid.action === 'reverse' && Math.abs(loop.sp - loop.pv) < 2;
    heldS = good ? heldS + LEVEL_H : 0;
    if (++tick % 5 === 0) plot.push(t, [loop.sp, loop.pv, loop.out]);
    if (test) {
      test.add(t, loop.level);
      if (t >= CUT_TEST_S) finishCut(test);
    }
  }

  function refresh(): void {
    layout();
    const e = loop.pv - loop.sp;
    if (loop.mode === 'manual') {
      pill.set('手動', 'muted');
      say(`輸出固定在 ${loop.out.toFixed(0)} %。切回自動時，控制器會從這個值接手，閥門不會跳動。`);
    } else if (test) {
      pill.set(loop.supply < 1 ? '停水中' : '測試中', loop.supply < 1 ? 'danger' : 'accent');
      say(loop.pid.antiWindup === 'none' ? `積分項目前累積到 ${loop.pid.i.toFixed(0)} %，但閥門最多只能開到 100 %。` : `積分項 ${loop.pid.i.toFixed(0)} %：閥門已經全開時就停止累加。`);
    } else if (diverging()) {
      const flood = loop.tank.overflow, dry = loop.level < 1;
      pill.set(flood ? '溢流' : dry ? '水槽抽乾' : 'PV 正在遠離 SP', 'danger');
      say(e > 0 ? `液位比設定值高 ${e.toFixed(0)} %，進水閥卻開到 ${loop.out.toFixed(0)} %。方向對嗎？`
        : `液位比設定值低 ${(-e).toFixed(0)} %，進水閥卻只開 ${loop.out.toFixed(0)} %。方向對嗎？`);
    } else {
      pill.set(Math.abs(e) < 2 ? '穩定在設定值附近' : 'PV 正在回到 SP', Math.abs(e) < 2 ? 'ok' : 'warn');
      say(message || (step === 6 ? '迴路運作正常。關掉「自動」再打開，看輸出曲線有沒有跳動。' : '') || '迴路會自己修正了。接著可以做停水測試，比較抗積分飽和開與關。');
    }
    check();
  }

  /** Automatic mode with the given action, starting from a steady level. */
  function begin(action: PidAction, level: number): void {
    touched();
    loop.mode = 'pid';
    loop.pid.action = action;
    loop.settleAt(level);
    loop.sp = LEVEL_TO;
    tAuto.set(true, { silent: true });
    sAction.set(action, { silent: true });
    sSp.set(LEVEL_TO, { silent: true });
    t = 0; tick = 0;
    plot.clear();
    plot.setMarkers([]);
    plot.push(-10, [LEVEL_TO, loop.pv, loop.out]);
    plot.push(0, [LEVEL_TO, loop.pv, loop.out]);
    layout();
    refresh();
  }

  begin('direct', START);
  clock.start();

  return {
    destroy() { clock.destroy(); plot.destroy(); },
    onStep(i) {
      if (i === step) return;
      step = i;
      if (i === 6 && loop.pid.action === 'direct') { corrected = true; begin('reverse', LEVEL_TO); }
      else if (i === 5 && corrected) { corrected = false; begin('direct', START); }
    },
    async solve(taskId) {
      if (!tAuto.value) tAuto.set(true);
      if (taskId === 'fix-action') {
        sSp.set(LEVEL_TO);
        if (loop.pid.action === 'reverse') sAction.set('direct');
        // Let the fault show for a moment, then correct it.
        await clock.skip(() => Math.abs(loop.pv - loop.sp) > 25, 60, 2);
        sAction.set('reverse');
        await clock.skip(() => ctx.isTaskDone('fix-action'), 240, 4);
      } else if (taskId === 'compare-windup') {
        sAction.set('reverse');
        for (const on of [true, false]) {
          tAw.set(on);
          startCut();
          await clock.skip(() => !test, 260);
        }
      }
    },
  };
}
