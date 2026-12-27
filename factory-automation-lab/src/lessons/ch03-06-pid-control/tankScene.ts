import type { LessonContext } from '@/types';
import {
  Plot2D, button, controlPanel, dataTable, el, note, readout, row, select, simTitle, slider, split, taskChecker, toggle, type Scene,
} from '@/ui';
import {
  LEVEL_FROM, LEVEL_H, LEVEL_TO, LevelLoop, OUTLET_HIGH, OUTLET_NORMAL, SwitchMeter, Trace, levelResult, levelTestDone,
  offsetRemoved, offsetSeen, onOffOk, type LevelMode, type LevelResult,
} from './logic';
import { Clock, TANK_WORLD, advancePhase, dec, drawLevelLoop, stageHeight, trendLegend } from './stage';

/** Steps 1–4: buffer tank T1 under manual, ON-OFF and PID control. */
export function tankScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, '緩衝水槽 T1 液位控制', '0–2.0 m = 0–100 %');
  const loop = new LevelLoop(LEVEL_FROM);
  const meter = new SwitchMeter();
  const phase = { in: 0, out: 0 };
  const results: LevelResult[] = [];
  const outs: number[] = [];                  // controller output of the last 10 s
  let step = -1, t = 0, tick = 0;
  let test: Trace | null = null;
  let previous: [number, number][] = [];

  const [left, right] = split(host);
  const clock = new Clock(left, {
    h: LEVEL_H, speed: 4, height: stageHeight(left), world: TANK_WORLD,
    step: advance, after: refresh, draw: (cv) => drawLevelLoop(cv, loop, phase),
  });
  const plot = new Plot2D(right, {
    title: '趨勢圖（%）', xLabel: 't (s)', xWindow: 150, height: 195, yRange: [0, 105], legend: false,
    series: [
      { name: 'SP', color: '--fg-muted', dash: [5, 4] }, { name: 'PV', color: '--series-6' },
      { name: '輸出', color: '--series-4', width: 1.2 }, { name: '上次 PV', color: '--series-5', width: 1.2 },
    ],
  });
  trendLegend(right);
  clock.controls(host, () => { if (test) void clock.skip(() => !test, 260); });

  const status = note(host, '');
  const reads = el('div', { class: 'fa-inline' });
  host.appendChild(reads);
  const rError = readout(reads, { label: '誤差 SP − PV', unit: ' %', minWidth: '5ch' });
  const rSwitch = readout(reads, { label: '過去 60 秒切換', unit: ' 次', minWidth: '3ch' });
  const rSwing = readout(reads, { label: '液位擺幅', unit: ' %', minWidth: '5ch' });
  const rJitter = readout(reads, { label: '輸出抖動（10 秒內最高 − 最低）', unit: ' %', minWidth: '5ch' });

  const panel = controlPanel(host);
  const sMode = select<LevelMode>(panel, {
    label: '控制方式', value: 'manual',
    options: [{ value: 'manual', label: '手動（開迴路）' }, { value: 'onoff', label: 'ON-OFF' }],
    onChange: (m) => { loop.setMode(m); meter.reset(); touched(); layout(); },
  });
  const sSp = slider(panel, { label: '設定值 SP', min: 20, max: 80, step: 1, value: loop.sp, unit: '%', onInput: (v) => { loop.sp = v; meter.reset(); touched(); } });
  const sMan = slider(panel, { label: '手動輸出（V1 開度）', min: 0, max: 100, step: 1, value: Math.round(loop.manual), unit: '%', onInput: (v) => { loop.manual = v; touched(); } });
  const sHyst = slider(panel, { label: '遲滯（ON 與 OFF 點的間距）', min: 1, max: 40, step: 1, value: 2, unit: '%', onInput: (v) => { loop.onoff.hysteresis = v; meter.reset(); touched(); } });
  const sKp = slider(panel, { label: '比例增益 Kp', min: 0.5, max: 20, step: 0.5, value: loop.pid.kp, onInput: (v) => { loop.pid.kp = v; touched(); } });
  const sTi = slider(panel, { label: '積分時間 Ti', min: 0, max: 60, step: 1, value: 0, format: (v) => (v > 0 ? `${v} s` : '關閉'), onInput: (v) => { setTi(v); touched(); } });
  const sTd = slider(panel, { label: '微分時間 Td', min: 0, max: 5, step: 0.5, value: 0, format: (v) => (v > 0 ? `${v} s` : '關閉'), onInput: (v) => { loop.pid.td = v; touched(); } });
  const buttons = row(panel);
  const bTest = button(buttons, { label: `▶ 設定值測試 ${LEVEL_FROM} → ${LEVEL_TO} %`, variant: 'primary', onClick: startTest });
  const bDist = button(buttons, { label: '擾動：出水閥開大', onClick: () => setDisturbance(loop.outlet === OUTLET_NORMAL) });
  const tNoise = toggle(buttons, { label: '液位量測有雜訊', value: false, onChange: (v) => { loop.noise = v; touched(); } });

  const table = dataTable<LevelResult>(host, {
    compact: true, caption: '設定值測試紀錄（最近 4 次）', empty: '還沒有測試紀錄',
    columns: [
      { key: 'kp', label: 'Kp', align: 'right' },
      { key: 'ti', label: 'Ti (s)', align: 'right', render: (r) => (r.ti > 0 ? r.ti : '關閉') },
      { key: 'td', label: 'Td (s)', align: 'right', render: (r) => (r.td > 0 ? r.td : '關閉') },
      { key: 'os', label: '超越量', align: 'right', render: (r) => `${r.overshoot.toFixed(0)} %` },
      { key: 'e', label: '穩態誤差', align: 'right', render: (r) => (r.settled ? `${dec(r.offset)} %` : '未穩定') },
    ],
  });

  const check = taskChecker(ctx, {
    'try-onoff': () => loop.mode === 'onoff' && meter.full && onOffOk({ perMinute: meter.count, swing: meter.swing }),
    'see-offset': () => offsetSeen(results),
    'remove-offset': () => results.some(offsetRemoved),
  });

  function say(text: string): void { if (status.textContent !== text) status.textContent = text; }

  /** Switching the I term off parks its value in the bias, so that the valve does not jump. */
  function setTi(v: number): void {
    if (!(v > 0) && loop.pid.integralEnabled) loop.pid.bias += loop.pid.i;
    loop.pid.ti = v;
  }

  /** Any manual change ends a running test (its record would be meaningless) and resumes the clock. */
  function touched(): void {
    if (test) { test = null; clock.setSkippable(false); say('測試途中改了設定，這次不列入紀錄。請再按一次「設定值測試」。'); }
    clock.paused = false;
  }

  function setDisturbance(on: boolean): void {
    loop.setOutlet(on ? OUTLET_HIGH : OUTLET_NORMAL);
    bDist.textContent = on ? '恢復出水閥' : '擾動：出水閥開大';
    meter.reset();
    touched();
  }

  function restart(level: number): void {
    test = null;
    clock.setSkippable(false);
    loop.settleAt(level);
    outs.length = 0;
    t = 0; tick = 0;
    plot.clear();
    plot.push(-10, [loop.sp, loop.pv, loop.out]);
    plot.push(0, [loop.sp, loop.pv, loop.out]);
  }

  function startTest(): void {
    setDisturbance(false);
    loop.sp = LEVEL_FROM;
    restart(LEVEL_FROM);
    loop.sp = LEVEL_TO;
    sSp.set(LEVEL_TO, { silent: true });
    if (previous.length) plot.setSeries(3, previous);
    test = new Trace();
    test.add(0, loop.level);
    clock.setSkippable(true);
    clock.paused = false;
    say(`測試中：液位先穩定在 ${LEVEL_FROM} %，在 t = 0 把設定值改成 ${LEVEL_TO} %。`);
  }

  function finishTest(tr: Trace): void {
    const r = levelResult(tr, loop.pid);
    results.push(r);
    table.setRows(results.slice(-4));
    previous = tr.t.map((x, k): [number, number] => [x, tr.y[k]]).filter((_, k) => k % 10 === 0);
    test = null;
    clock.setSkippable(false);
    clock.paused = true;
    const head = `測試結束：超越量 ${r.overshoot.toFixed(0)} %，`;
    if (!r.settled) say(`${head}液位還在振盪。試著降低 Kp 或加長 Ti。`);
    else if (!(r.ti > 0)) say(`${head}液位停在 ${(LEVEL_TO - r.offset).toFixed(1)} %，離設定值還差 ${r.offset.toFixed(1)} %，而且不會再靠近。`);
    else if (r.overshoot >= 20) say(`${head}誤差已消除，但衝過頭太多。Ti 太短，或 Kp 太小。`);
    else say(`${head}穩態誤差 ${Math.abs(r.offset).toFixed(1)} %。`);
    check();
  }

  function advance(): void {
    loop.step();
    t += LEVEL_H;
    advancePhase(loop, phase, LEVEL_H);
    if (loop.mode === 'onoff') meter.add(t, loop.out > 0, loop.pv);
    outs.push(loop.out);
    if (outs.length > 10 / LEVEL_H) outs.shift();
    if (++tick % 5 === 0) plot.push(t, [loop.sp, loop.pv, loop.out]);
    if (test) {
      test.add(t, loop.level);
      if (levelTestDone(test, loop.pid.ti)) finishTest(test);
    }
  }

  function refresh(): void {
    rError.set(dec(loop.sp - loop.pv));
    rSwitch.set(String(meter.count));
    rSwing.set(meter.swing.toFixed(1));
    rJitter.set(outs.length ? (Math.max(...outs) - Math.min(...outs)).toFixed(1) : '0.0');
    if (loop.mode === 'onoff') {
      const r = { perMinute: meter.count, swing: meter.swing };
      if (!meter.full) say(`ON-OFF 計時中：從第一次切換起算 ${Math.floor(meter.elapsed)}／60 秒。改動設定會重新計時。`);
      else if (onOffOk(r)) say(`閥門每分鐘切換 ${r.perMinute} 次，液位擺幅 ${r.swing.toFixed(0)} %：切換頻率與擺幅都可以接受。`);
      else if (r.perMinute >= 6) say(`閥門每分鐘切換 ${r.perMinute} 次，太頻繁，閥門很快就會磨損。`);
      else say(`切換次數夠少，但液位擺幅 ${r.swing.toFixed(0)} % 太大。`);
    } else if (step === 0) say('手動：閥門固定在你給的開度。按「擾動」看看，沒有人會去修正它。');
    check();
  }

  /** Show only the controls that the present step talks about. */
  function layout(): void {
    const show = (e: HTMLElement, on: boolean): void => { e.style.display = on ? '' : 'none'; };
    const pidStep = step >= 1;
    show(sMode.el, !pidStep);
    show(sSp.el, step === 0 ? loop.mode !== 'manual' : step === 3);
    show(sMan.el, loop.mode === 'manual' && !pidStep);
    show(sHyst.el, loop.mode === 'onoff');
    show(sKp.el, pidStep);
    show(sTi.el, step >= 2);
    show(sTd.el, step >= 3);
    show(bTest, pidStep);
    show(bDist, step === 0 || step === 3);
    show(tNoise.el, step >= 3);
    show(table.el, pidStep);
    show(rSwitch.el, loop.mode === 'onoff');
    show(rSwing.el, loop.mode === 'onoff');
    show(rJitter.el, step === 3);
  }

  clock.start();

  return {
    destroy() { clock.destroy(); plot.destroy(); },

    onStep(i) {
      if (i === step) return;
      step = i;
      if (i === 0) {
        loop.setMode('manual');
        sMode.set('manual', { silent: true });
        setDisturbance(false);
        loop.sp = sSp.value;
        restart(LEVEL_FROM);
        sMan.set(Math.round(loop.manual), { silent: true });
        clock.paused = false;
      } else {
        loop.setMode('pid');
        if (i <= 2) { loop.pid.td = 0; sTd.set(0, { silent: true }); tNoise.set(false, { silent: true }); loop.noise = false; }
        if (i === 1) { loop.pid.ti = 0; sTi.set(0, { silent: true }); }
        if (i === 3 && !(loop.pid.ti > 0)) {
          Object.assign(loop.pid, { kp: 4, ti: 30 });
          sKp.set(4, { silent: true }); sTi.set(30, { silent: true });
        }
        setDisturbance(false);
        const level = i === 3 ? LEVEL_TO : LEVEL_FROM;
        loop.sp = level;
        restart(level);
        // Steps 2 and 3 wait at the starting point; step 4 runs so that the noise shows at once.
        clock.paused = i !== 3;
        say(i === 3 ? '迴路正以 PI 控制穩定在 50 %。打開「液位量測有雜訊」，再加入 Td，看輸出那條線。'
          : `液位穩定在 ${LEVEL_FROM} %。設定好參數後按「設定值測試」。`);
      }
      layout();
      refresh();
    },

    async solve(taskId) {
      if (taskId === 'try-onoff') {
        loop.setMode('onoff');
        sMode.set('onoff', { silent: true });
        sSp.set(50);
        sHyst.set(16);
        setDisturbance(false);
        layout();
        await clock.skip(() => ctx.isTaskDone('try-onoff'), 240, 5);
      } else if (taskId === 'see-offset') {
        for (const kp of [2, 6]) {
          setTi(0); sTi.set(0, { silent: true });
          loop.pid.td = 0; sTd.set(0, { silent: true });
          sKp.set(kp);
          startTest();
          await clock.skip(() => !test, 260);
        }
        say(`${status.textContent} Kp 變成 3 倍，誤差縮小了，但沒有消失。`);
      } else if (taskId === 'remove-offset') {
        sKp.set(4);
        sTi.set(30);
        loop.pid.td = 0; sTd.set(0, { silent: true });
        startTest();
        await clock.skip(() => !test, 260);
        say(`${status.textContent} 積分項把 P 留下的誤差慢慢補滿了。`);
      }
    },
  };
}
