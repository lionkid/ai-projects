/**
 * Steps 1–2: one timer in a start/stop circuit.
 *   'ton': S1 must be held for PT before the conveyor starts (the learner sets PT).
 *   'tof': a cooling fan that has to keep running for 5 s after the motor stopped (the learner
 *          chooses the timer type and PT).
 * Tasks are judged twice: the program must pass a behavioural scenario on a fresh controller,
 * and the learner must have shown the behaviour on the live machine.
 */
import { createLoop, el, readout, select, simTitle, slider, taskChecker } from '@/ui';
import type { Scene, SceneFactory } from '@/ui';
import { LadderView } from '@/ui/ladder';
import { TimingDiagram } from '@/ui/timing';
import { PlcRuntime, formatTimeLiteral } from '@/sim/plc';
import type { LadderProgram, TimerFb } from '@/sim/plc';
import {
  FAN_OVERRUN_MS, HOLD_TARGET_MS, SCAN_MS, TIMER_TAGS, fanProgram, holdStartProgram, judgeFan, judgeHoldStart,
} from './logic';
import type { Verdict } from './logic';
import { deviceTile, ensureStyle, messageLine, opsRow, paramBox, pushButton } from './widgets';

type Variant = 'ton' | 'tof';

interface ScriptStep { atMs: number; run(): void }

export function timersScene(variant: Variant): SceneFactory {
  return (host, ctx): Scene => {
    ensureStyle();
    const isTon = variant === 'ton';
    simTitle(host, isTon ? '防誤觸啟動：S1 要按住才算數' : '冷卻風扇：馬達停了還要再轉一下', `掃描週期 ${SCAN_MS} ms`);

    const plc = new PlcRuntime({ tags: TIMER_TAGS, scanMs: SCAN_MS });
    let ptS = isTon ? 1 : 2;
    let fb: TimerFb = 'TON';
    let program: LadderProgram = isTon ? holdStartProgram(ptS * 1000) : fanProgram(fb, ptS * 1000);
    let verdict: Verdict = isTon ? judgeHoldStart(program) : judgeFan(program);
    plc.load('main', program);

    // ---- machine and operator panel
    const devs = el('div', { class: 'l33-devs' });
    host.appendChild(devs);
    const motor = deviceTile(devs, 'M1 輸送帶');
    const fan = isTon ? null : deviceTile(devs, 'M2 冷卻風扇');

    const ops = opsRow(host);
    const s1 = pushButton(ops, { label: isTon ? 'S1 啟動（按住）' : 'S1 啟動', color: 'green', title: '按住滑鼠或空白鍵' });
    const s2 = pushButton(ops, { label: 'S2 停止', color: 'red' });
    const held = isTon ? readout(ops, { label: 'S1 已按住', unit: 's', minWidth: '3.2em' }) : null;
    const since = isTon ? null : readout(ops, { label: '馬達停止後風扇又轉了', unit: 's', minWidth: '3.2em' });
    held?.set('0.00');
    since?.set('–');

    // ---- program parameters (timers cannot be edited in the diagram itself)
    const params = paramBox(host, isTon ? '計時器 T1 的參數（改了立刻下載到 PLC）' : '計時器 T2 的參數（改了立刻下載到 PLC）');
    const typeSel = isTon ? null : select<TimerFb>(params, {
      label: 'T2 的型式',
      options: [
        { value: 'TON', label: 'TON 接通延遲' },
        { value: 'TOF', label: 'TOF 斷開延遲' },
        { value: 'TP', label: 'TP 脈波' },
      ],
      value: fb,
      onChange: (v) => { fb = v; download(); },
    });
    const ptSlider = slider(params, {
      label: isTon ? 'T1 的 PT' : 'T2 的 PT', min: isTon ? 0.5 : 1, max: 10, step: 0.5, value: ptS,
      format: (v) => formatTimeLiteral(v * 1000),
      onInput: (v) => { ptS = v; download(); },
    });

    const view = new LadderView(host, { program, tags: plc.tags, editable: false });

    const chartHost = el('div');
    host.appendChild(chartHost);
    let chart: TimingDiagram | null = null;
    function buildChart(): void {
      chart?.destroy();
      chart = new TimingDiagram(chartHost, {
        window: 12,
        title: '時序圖',
        lanes: isTon
          ? [
            { id: 'in', label: 'S1', kind: 'digital' },
            { id: 'et', label: 'T1.ET', kind: 'analog', range: [0, ptS], height: 46, unit: 's' },
            { id: 'q', label: 'T1.Q', kind: 'digital' },
            { id: 'm', label: 'M1', kind: 'digital', color: '--ok' },
          ]
          : [
            { id: 'm', label: 'M1', kind: 'digital', color: '--ok' },
            { id: 'et', label: 'T2.ET', kind: 'analog', range: [0, ptS], height: 46, unit: 's' },
            { id: 'q', label: 'M2 風扇', kind: 'digital' },
          ],
      });
    }
    buildChart();
    const msg = messageLine(host, isTon
      ? '按住 S1，看 T1.ET 怎麼往上數；中途放開會怎樣？'
      : '按 S1 啟動，再按 S2 停止，注意風扇什麼時候轉、什麼時候停。');

    function download(): void {
      program = isTon ? holdStartProgram(ptS * 1000) : fanProgram(fb, ptS * 1000);
      verdict = isTon ? judgeHoldStart(program) : judgeFan(program);
      plc.load('main', program);
      view.setProgram(program);
      buildChart();
      stopAtMs = null;
      sinceText = '–';
      msg.set(`已下載：${isTon ? 'T1 的 ' : `T2 = ${fb}，`}PT = ${formatTimeLiteral(ptS * 1000)}。${isTon ? '按住 S1 試試。' : '啟動後再停止，看風扇。'}`);
    }

    // ---- live evidence for the tasks
    let liveOk = false;
    let holdMs = 0;                       // how long S1 has been TRUE without a break (PLC time)
    let startWas = false, motorWas = false, fanWas = false;
    let stopAtMs: number | null = null;   // PLC time at which the motor stopped with the fan still on
    let sinceText = '–';
    let script: ScriptStep[] = [];
    let acc = 0;

    const check = taskChecker(ctx, isTon ? { 'set-ton': () => liveOk } : { 'use-tof': () => liveOk });

    function afterScan(startIn: boolean): void {
      const m = plc.getOutput('ConveyorRun') === true;
      const f = plc.getOutput('Fan') === true;
      const now = plc.timeMs;
      if (isTon) {
        if (!startIn && startWas && !m) {
          msg.set(`按住 ${(holdMs / 1000).toFixed(2)} s 就放開：T1.ET 立刻歸零，Q 沒有成立，輸送帶不會啟動。`);
        }
        holdMs = startIn ? holdMs + SCAN_MS : 0;
        if (m && !motorWas) {
          const s = (holdMs / 1000).toFixed(2);
          if (holdMs >= HOLD_TARGET_MS - 100 && verdict.ok) {
            liveOk = true;
            msg.set(`按住 ${s} s 後輸送帶才啟動，放開也保持運轉。防誤觸完成。`, 'ok');
          } else if (ptS * 1000 < HOLD_TARGET_MS) msg.set(`只按住 ${s} s 輸送帶就啟動了：要求是 3 s，PT 太短。`, 'warn');
          else msg.set(`按住 ${s} s 才啟動：要求是 3 s，PT 太長。`, 'warn');
        }
      } else {
        if (!m && motorWas) {
          stopAtMs = f ? now : null;
          if (!f) { sinceText = '0.0'; msg.set('馬達一停，風扇也跟著停了：沒有延後。', 'warn'); }
        }
        if (m && !motorWas) {
          stopAtMs = null;
          sinceText = '–';
          if (!f) msg.set(`馬達啟動了，風扇卻還沒轉${fb === 'TON' ? '：TON 要等 PT 之後 Q 才成立' : ''}。`, 'warn');
        }
        if (motorWas && m && fanWas && !f) msg.set('馬達還在運轉，風扇卻停了：TP 只輸出一段固定長度的脈波。', 'warn');
        if (stopAtMs !== null) sinceText = ((now - stopAtMs) / 1000).toFixed(1);
        if (!f && fanWas && stopAtMs !== null) {
          const ran = now - stopAtMs;
          const s = (ran / 1000).toFixed(2);
          if (Math.abs(ran - FAN_OVERRUN_MS) <= 200 && verdict.ok) {
            liveOk = true;
            msg.set(`馬達停止後風扇又轉了 ${s} s 才停。完成。`, 'ok');
          } else if (fb === 'TP') msg.set(`馬達停止後風扇只多轉了 ${s} s：TP 的脈波從啟動那一刻算起，和馬達何時停止無關。`, 'warn');
          else if (ptS * 1000 !== FAN_OVERRUN_MS) msg.set(`馬達停止後風扇又轉了 ${s} s：要求是 5 s，PT 太${ptS * 1000 < FAN_OVERRUN_MS ? '短' : '長'}。`, 'warn');
          else msg.set(`馬達停止後風扇又轉了 ${s} s。${verdict.reason}`, 'warn');
          stopAtMs = null;
        }
      }
      startWas = startIn; motorWas = m; fanWas = f;
    }

    const loop = createLoop((dt) => {
      // Run whole scans so that the edge bookkeeping sees every one of them.
      acc += dt * 1000;
      let n = Math.min(60, Math.floor(acc / SCAN_MS));
      acc -= n * SCAN_MS;
      if (acc > SCAN_MS) acc = 0;
      while (n-- > 0) {
        while (script.length && plc.timeMs >= script[0].atMs) script.shift()!.run();
        const startIn = s1.pressed;
        plc.setInput('Start', startIn);
        plc.setInput('StopPB', !s2.pressed);
        plc.scan();
        afterScan(startIn);
      }
      const t = plc.timeMs / 1000;
      const inst = isTon ? 'T1' : 'T2';
      chart?.push(t, isTon
        ? { in: plc.getInput('Start') === true, et: plc.tags.num(`${inst}.ET`) / 1000, q: plc.tags.bool(`${inst}.Q`), m: motorWas }
        : { m: motorWas, et: plc.tags.num(`${inst}.ET`) / 1000, q: fanWas });
      view.setTrace(plc.lastTrace);
      motor.set(motorWas);
      fan?.set(fanWas);
      held?.set((holdMs / 1000).toFixed(2));
      since?.set(sinceText);
      check();
    });
    loop.start();

    /** Queue scripted operator actions, `afterMs` of PLC time from now on. */
    function plan(steps: [afterMs: number, run: () => void][]): void {
      const t0 = plc.timeMs;
      script = steps.map(([afterMs, run]) => ({ atMs: t0 + afterMs, run }));
    }

    return {
      destroy() {
        loop.stop();
        s1.destroy(); s2.destroy();
        view.destroy();
        chart?.destroy();
      },
      solve(taskId) {
        if (taskId === 'set-ton' && isTon) {
          ptSlider.set(HOLD_TARGET_MS / 1000);
          loop.speed = 2.5;
          plan([
            [0, () => s2.script(true)],
            [150, () => s2.script(false)],
            [300, () => s1.script(true)],
            [300 + HOLD_TARGET_MS + 250, () => s1.script(false)],
            [300 + HOLD_TARGET_MS + 600, () => { loop.speed = 1; }],
          ]);
        } else if (taskId === 'use-tof' && !isTon) {
          typeSel?.set('TOF');
          ptSlider.set(FAN_OVERRUN_MS / 1000);
          loop.speed = 3;
          plan([
            [0, () => s2.script(true)],
            [150, () => s2.script(false)],
            [300, () => s1.script(true)],
            [600, () => s1.script(false)],
            [1600, () => s2.script(true)],
            [1900, () => s2.script(false)],
            [1900 + FAN_OVERRUN_MS + 400, () => { loop.speed = 1; }],
          ]);
        }
      },
    };
  };
}
