import type { LessonContext } from '@/types';
import { describeVfdFault, Vfd } from '@/sim/process';
import { button, controlPanel, logConsole, Plot2D, row, simTitle, slider, taskChecker, toggle, type Scene } from '@/ui';
import { StopMonitor } from './logic';
import { beltView, conveyorLoad, driveStatus, FastForward, messageBox } from './parts';

/** The line asks for a stop from 60 Hz within this time (plus one display digit of tolerance). */
export const STOP_LIMIT_S = 6;
const START = { accel: 3, decel: 10 };

/** Step 5: ramps, DC bus voltage and trips on a high-inertia load. */
export function tripScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, '加減速測試：高慣量輸送帶', '60 Hz');
  const vfd = new Vfd({ load: conveyorLoad(), params: { controlSource: 'terminal', referenceSource: 'keypad', accelS: START.accel, decelS: START.decel } });
  const monitor = new StopMonitor();
  let run = false, reset = false, t = 0, frame = 0, logged = 0, judged = 0;
  let ovSeen = ctx.isTaskDone('cause-ov');
  let hint = '';

  const view = beltView(host, vfd, (dt) => { advance(dt); if (++frame % 6 === 0) refresh(); });
  const status = driveStatus(host, vfd);
  const msg = messageBox(host);
  const panel = controlPanel(host);
  const r = row(panel);
  button(r, { label: 'RUN ▶', variant: 'primary', onClick: () => { run = true; hint = ''; } });
  button(r, { label: 'STOP ■', onClick: () => { run = false; } });
  button(r, { label: 'RESET', onClick: () => { reset = true; run = false; } });
  button(r, { label: '快轉 5 秒', variant: 'ghost', title: '馬達滑行很久時，讓時間走快一點', onClick: () => { const end = t + 5; void ff.run(() => t >= end); } });
  const sDec = slider(panel, { label: 'P13 減速時間', min: 0.5, max: 15, step: 0.5, value: START.decel, unit: 's', onInput: (v) => { vfd.setParam('P13', v); } });
  const sAcc = slider(panel, { label: 'P12 加速時間', min: 0.3, max: 10, step: 0.1, value: START.accel, unit: 's', onInput: (v) => { vfd.setParam('P12', v); } });
  const tBr = toggle(row(panel), {
    label: 'P41 煞車電阻已安裝', title: '只能在停止時變更',
    onChange: (v) => {
      if (vfd.setParam('P41', v ? 1 : 0).ok) { hint = ''; markers(); }
      else { tBr.set(!v, { silent: true }); hint = 'P41 只能在停止時變更：先按 STOP，等輸出頻率降到 0。'; }
    },
  });

  const vPlot = new Plot2D(host, { title: '直流母線電壓（V）', series: [{ name: 'Vdc', color: '--series-5' }], xWindow: 20, height: 130, yRange: [270, 450] });
  const fPlot = new Plot2D(host, { title: '頻率（Hz）', series: [{ name: '變頻器輸出', color: '--series-1' }, { name: '馬達實際轉速換算', color: '--series-2', dash: [5, 3] }], xWindow: 20, height: 130, yRange: [0, 80], legend: true });
  const iPlot = new Plot2D(host, { title: '輸出電流（A）', xLabel: 't (s)', series: [{ name: 'I', color: '--series-4' }], xWindow: 20, height: 130, yRange: [0, 8] });
  iPlot.setMarkers([{ y: 6.8, label: 'OC 跳脫 6.8 A', color: '--danger' }]);
  const log = logConsole(host, { title: '測試紀錄', height: 96, placeholder: '每次啟動、停車與跳脫的結果會記在這裡。' });

  function markers(): void {
    vPlot.setMarkers([
      { y: 410, label: 'OV 跳脫 410 V', color: '--danger' },
      ...(vfd.params.brakingResistor ? [{ y: 380, label: '煞車電阻動作 380 V', color: '--warn' }] : []),
    ]);
  }
  markers();

  const check = taskChecker(ctx, {
    'cause-ov': () => monitor.results.some((x) => x.fault === 'OV'),
    'fix-ov': () => ovSeen && !!monitor.last?.ok && monitor.last.seconds <= STOP_LIMIT_S + 0.1,
  });

  function advance(dt: number): void {
    const before = vfd.state.outputHz;
    const s = vfd.step({ runFwd: run, keypadRef: 60, reset }, dt);
    reset = false;
    t += dt;
    view.step(dt);
    monitor.step(run, before, s, dt);
    if (s.fault) run = false;                                   // the PLC drops the run command on a fault

    while (logged < vfd.faultLog.length) {
      const f = vfd.faultLog[logged++];
      fPlot.push(t, [Math.abs(f.outputHz)]); iPlot.push(t, [f.amps]); vPlot.push(t, [f.dcBusVolts]);
      if (!monitor.results[judged]) log.log(`跳脫 ${f.fault}：電流 ${f.amps.toFixed(1)} A，母線 ${f.dcBusVolts.toFixed(0)} V`, { level: 'error' });
    }
    while (judged < monitor.results.length) {
      const x = monitor.results[judged++];
      const set = `P13 = ${vfd.params.decelS} s${vfd.params.brakingResistor ? '、有煞車電阻' : ''}`;
      if (x.fault) log.log(`${set}：停車 ${x.seconds.toFixed(2)} s 後跳 ${x.fault}`, { level: 'error' });
      else log.log(`${set}：${x.seconds.toFixed(1)} s 停下，母線最高 ${x.peakBus.toFixed(0)} V`, { level: x.seconds <= STOP_LIMIT_S + 0.1 ? 'ok' : 'warn' });
      check();                                                  // 'fix-ov' needs an OV that came earlier
      if (x.fault === 'OV') ovSeen = true;
    }
    fPlot.push(t, [Math.abs(s.outputHz), Math.abs(s.motorRpm) / 30]); iPlot.push(t, [s.amps]); vPlot.push(t, [s.dcBusVolts]);
  }

  function refresh(): void {
    status();
    const s = vfd.state, last = monitor.last;
    if (s.fault) {
      const d = describeVfdFault(s.fault);
      const restart = s.fault === 'OC' && Math.abs(s.motorRpm) > 200 && Math.abs(s.outputHz) < 5;
      msg.set(`${d.code} ${d.name}：${d.meaning}輸出已切斷，馬達自由滑行（${Math.abs(s.motorRpm).toFixed(0)} rpm）。${restart ? '對還在滑行的馬達從 0 Hz 啟動也會過電流。' : ''}等它停下，按 RESET，再重新 RUN。`, 'danger');
    } else if (hint) msg.set(hint, 'warn');
    else if (!run && s.status === 'ready' && Math.abs(s.motorRpm) > 30) msg.set(`已重置，但馬達還在滑行（${Math.abs(s.motorRpm).toFixed(0)} rpm）。等它停下再 RUN，可以用「快轉 5 秒」。`, 'warn');
    else if (s.status === 'accelerating') msg.set('加速中：馬達要出力拉動負載的慣量，看電流曲線。');
    else if (s.status === 'running') msg.set('已到 60 Hz。按 STOP，看直流母線電壓怎麼變。');
    else if (s.status === 'decelerating') msg.set('減速中：負載的動能經由馬達回到變頻器。');
    else if (last?.ok) msg.set(last.seconds <= STOP_LIMIT_S + 0.1 ? `${last.seconds.toFixed(1)} 秒停下，沒有跳脫。` : `${last.seconds.toFixed(1)} 秒停下，沒有跳脫，但產線要求 ${STOP_LIMIT_S} 秒以內。`, last.seconds <= STOP_LIMIT_S + 0.1 ? 'ok' : 'warn');
    else msg.set('按 RUN，等到 60 Hz 後按 STOP，先看 10 秒減速的樣子。');
  }
  refresh();

  const ff = new FastForward(advance);
  let gone = false;
  /** One complete test: standstill → 60 Hz → stop, with the given settings. */
  async function test(decel: number): Promise<void> {
    run = false;
    if (vfd.state.fault) reset = true;
    advance(0.02);
    await ff.run(() => vfd.state.status === 'ready' && Math.abs(vfd.state.motorRpm) < 1);
    if (gone) return;
    hint = '';
    tBr.set(false, { silent: true }); vfd.setParam('P41', 0); markers();
    sAcc.set(START.accel); sDec.set(decel);
    run = true;
    await ff.run(() => vfd.state.status === 'running');
    if (gone) return;
    const n = monitor.results.length;
    run = false;
    await ff.run(() => monitor.results.length > n);
  }
  return {
    destroy() { gone = true; ff.stop(); view.destroy(); vPlot.destroy(); fPlot.destroy(); iPlot.destroy(); },
    async solve(taskId) {
      if (taskId === 'cause-ov') {
        await test(0.5);
        if (!gone) log.log('示範：減速 0.5 s，動能來不及散掉，母線電壓衝過 410 V。');
      } else {
        if (!ovSeen) await test(0.5);
        if (gone) return;
        await test(5);
        if (!gone) log.log('示範：把 P13 拉長到 5 s，回生功率變小，母線電壓留在 410 V 以下。');
      }
    },
  };
}
