import type { LessonContext } from '@/types';
import type { FopdtFit } from '@/sim/process';
import { Plot2D, button, dataTable, el, note, numberField, readout, simTitle, split, taskChecker, type Marker, type Scene } from '@/ui';
import { drawHeater, drawTag, drawTank } from '@/ui/processGraphics';
import {
  STEP_AT, STEP_FROM, STEP_TEST_S, STEP_TO, TEMP_H, TEMP_TEST_S, TEMP_TO, TempLoop, Trace, identify, tempOk, tempResult,
  type TempResult,
} from './logic';
import { Clock } from './stage';

/** Step 5: identify the heater with an output step, then tune the temperature loop TC1. */
export function tuneScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, '溫控器 TC1：階躍測試與參數設定', '時間已縮短');
  const loop = new TempLoop();
  const results: TempResult[] = [];
  let fit: FopdtFit | null = null;
  let test: { kind: 'step' | 'setpoint'; trace: Trace } | null = null;
  let t = 0, tick = 0;

  const [left, right] = split(host);
  const clock = new Clock(left, {
    h: TEMP_H, speed: 16, height: 190, world: { xmin: 0, xmax: 100, ymin: 0, ymax: 50 }, step: advance, after: refresh,
    draw: (cv) => {
      const auto = loop.pid.mode === 'auto', out = loop.pid.output;
      cv.polyline([[42, 34], [95, 34], [95, 12], [36, 12]], { color: '--fg-muted', width: 1.2, dash: [4, 3] });
      drawTank(cv, { x: 8, y: 4, w: 34, h: 34, level: 0.8, label: '加熱水箱' });
      drawHeater(cv, { x: 14, y: 11, w: 22, duty: out / 100 });
      drawTag(cv, { x: 74, y: 35, label: '溫度 PV', text: `${loop.pv.toFixed(1)} °C` });
      drawTag(cv, { x: 74, y: 13, label: auto ? 'TC1 自動' : 'TC1 手動', text: `輸出 ${out.toFixed(0)} %`, tone: 'accent' });
    },
  });
  const plot = new Plot2D(right, {
    title: '溫度（°C，虛線為 SP）', height: 150, legend: false, xRange: [0, STEP_TEST_S], yRange: [46, 68],
    series: [{ name: 'SP', color: '--fg-muted', dash: [5, 4] }, { name: 'PV', color: '--series-6' }],
  });
  const outPlot = new Plot2D(right, {
    title: '加熱輸出（%）', xLabel: 't (s)', height: 110, xRange: [0, STEP_TEST_S], yRange: [0, 100],
    series: [{ name: '輸出', color: '--series-4' }],
  });
  clock.controls(host, () => { if (test) void clock.skip(() => !test, 400, 10); });
  const status = note(host, '溫度穩定在 49 °C，手動輸出 30 %。先按「① 階躍測試」。');

  const actions = el('div', { class: 'fa-inline' });
  host.appendChild(actions);
  button(actions, { label: `① 階躍測試：輸出 ${STEP_FROM} → ${STEP_TO} %`, variant: 'primary', onClick: startStepTest });
  const model = el('div', { class: 'fa-inline' });
  host.appendChild(model);
  const rK = readout(model, { label: '增益 K', unit: ' °C/%', minWidth: '4ch' });
  const rTau = readout(model, { label: '時間常數 τ', unit: ' s', minWidth: '4ch' });
  const rTheta = readout(model, { label: '延遲 θ', unit: ' s', minWidth: '4ch' });

  const form = el('div', { class: 'fa-inline', style: { alignItems: 'flex-end' } });
  host.appendChild(form);
  const width = '6em';
  const fKp = numberField(form, { label: 'Kp（%/°C）', value: loop.pid.kp, min: 0, max: 50, width, onChange: () => apply() });
  const fTi = numberField(form, { label: 'Ti（s，0 = 關閉）', value: loop.pid.ti, min: 0, max: 999, width, onChange: () => apply() });
  const fTd = numberField(form, { label: 'Td（s，0 = 關閉）', value: loop.pid.td, min: 0, max: 100, width, onChange: () => apply() });
  button(form, { label: '② 設定值測試：50 → 60 °C', variant: 'primary', onClick: startSetpointTest });

  const table = dataTable<TempResult>(host, {
    compact: true, caption: '設定值測試紀錄（最近 4 次）', empty: '還沒有測試紀錄',
    columns: [
      { key: 'kp', label: 'Kp', align: 'right' }, { key: 'ti', label: 'Ti (s)', align: 'right' }, { key: 'td', label: 'Td (s)', align: 'right' },
      { key: 'os', label: '超越量', align: 'right', render: (r) => `${r.overshoot.toFixed(0)} %` },
      { key: 'ts', label: '進入 ±2 %', align: 'right', render: (r) => (Number.isFinite(r.settling) ? `${r.settling.toFixed(0)} s` : `超過 ${TEMP_TEST_S} s`) },
      { key: 'ok', label: '結果', render: (r) => (tempOk(r) ? '✓ 合格' : '✗ 不合格') },
    ],
  });

  const check = taskChecker(ctx, { 'tune-loop': () => fit !== null && results.some(tempOk) });
  const say = (text: string): void => { status.textContent = text; };

  function apply(): void {
    if (![fKp, fTi, fTd].every((f) => f.valid)) return;
    Object.assign(loop.pid, { kp: Number(fKp.value), ti: Number(fTi.value), td: Number(fTd.value) });
    if (test?.kind === 'setpoint') { stop(); say('測試途中改了參數，這次不列入紀錄。請再按一次「② 設定值測試」。'); }
  }

  function stop(): void {
    test = null;
    clock.setSkippable(false);
    clock.paused = true;
  }

  function begin(kind: 'step' | 'setpoint', seconds: number): void {
    test = { kind, trace: new Trace() };
    t = 0; tick = 0;
    test.trace.add(0, loop.pv);
    for (const p of [plot, outPlot]) { p.clear(); p.setMarkers([]); p.setRanges([0, seconds]); }
    clock.setSkippable(true);
    clock.paused = false;
  }

  function startStepTest(): void {
    loop.settleAtOutput(STEP_FROM);
    begin('step', STEP_TEST_S);
    say(`手動模式：t = ${STEP_AT} s 時把輸出從 ${STEP_FROM} % 改成 ${STEP_TO} %，等溫度重新穩定。`);
  }

  function startSetpointTest(): void {
    if (![fKp, fTi, fTd].every((f) => f.valid)) { say('參數欄位有錯，請先修正。'); return; }
    apply();
    loop.startSetpointStep();
    begin('setpoint', TEMP_TEST_S);
    plot.setMarkers([{ y: TEMP_TO + 1, color: '--warn', label: '超越量 10 %' }]);
    say('自動模式：t = 0 把設定值從 50 °C 改成 60 °C。');
  }

  function finish(kind: 'step' | 'setpoint', trace: Trace): void {
    stop();
    if (kind === 'step') {
      fit = identify(trace);
      if (!fit) return;
      rK.set(fit.gain.toFixed(2)); rTau.set(fit.tau.toFixed(0)); rTheta.set(fit.deadTime.toFixed(0));
      const at = STEP_AT + fit.deadTime;
      const marks: Marker[] = [
        { x: STEP_AT, color: '--fg-muted' }, { x: at, color: '--warn', label: 'θ' },
        { x: at + fit.tau, color: '--accent', label: 'θ + τ（63 %）' },
      ];
      plot.setMarkers(marks);
      say(`溫度上升 ${(fit.gain * 10).toFixed(1)} °C，除以輸出變化 10 % 就是 K。把三個數字代入公式，填進 Kp、Ti，再按②。`);
    } else {
      const r = tempResult(trace, loop.pid);
      results.push(r);
      table.setRows(results.slice(-4));
      const time = Number.isFinite(r.settling) ? `${r.settling.toFixed(0)} 秒後穩定在 ±2 % 內` : `${TEMP_TEST_S} 秒內沒有穩定下來`;
      const next = tempOk(r) ? (fit ? '合格。' : '這組參數合格，但還沒有做①階躍測試，請補做。')
        : r.overshoot >= 10 ? '太激進：降低 Kp，或加長 Ti。' : '太慢：可以提高 Kp。';
      say(`超越量 ${r.overshoot.toFixed(0)} %，${time}。${next}`);
    }
    check();
  }

  function advance(): void {
    if (test?.kind === 'step' && t >= STEP_AT) loop.pid.manualOutput = STEP_TO;
    loop.step();
    t += TEMP_H;
    if (!test) return;
    test.trace.add(t, loop.pv);
    if (++tick % 5 === 0) {
      plot.push(t, [test.kind === 'setpoint' ? loop.sp : NaN, loop.pv]);
      outPlot.push(t, [loop.pid.output]);
    }
    if (t >= (test.kind === 'step' ? STEP_TEST_S : TEMP_TEST_S)) finish(test.kind, test.trace);
  }

  function refresh(): void { /* the canvas and the plots repaint themselves */ }
  clock.paused = true;
  clock.start();

  return {
    destroy() { clock.destroy(); plot.destroy(); outPlot.destroy(); },
    async solve(taskId) {
      if (taskId !== 'tune-loop') return;
      startStepTest();
      await clock.skip(() => !test, 400, 16);
      if (!fit) return;
      // Lambda tuning with λ = θ, rounded the way a person would type it.
      fKp.set(Math.round((fit.tau / (fit.gain * 2 * fit.deadTime)) * 10) / 10);
      fTi.set(Math.round(fit.tau));
      fTd.set(0);
      startSetpointTest();
      await clock.skip(() => !test, 200, 6);
      say(`${status.textContent} 用的是 λ = θ：Kp = τ/(K·2θ)、Ti = τ。`);
    },
  };
}
