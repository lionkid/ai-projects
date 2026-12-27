import type { LessonContext } from '@/types';
import { AiModule, PowerSupply } from '@/sim/electrical';
import { configPanel, controlPanel, fmt, kv, numberField, select, simTitle, type Scene } from '@/ui';
import { WiringLab } from '@/ui/wiringLab';
import { RAW_FULL, scaleRaw } from './logic';
import {
  AI_LABELS, BENCH, LOOP_ANSWER, levelSlider, levelTransmitterPlacement, messageLine, newLevelTransmitter, sceneBox, signalStrip, timerBag,
} from './parts';

/** Index of the wire-break step: the scene is shared by step 3 (scaling) and step 4 (NE 43). */
const BREAK_STEP = 3;

/** Steps 3–4: the loop is wired; the PLC scaling parameters and the NE 43 failure levels are the subject. */
export function scaleScene(host: HTMLElement, ctx: LessonContext): Scene {
  const box = sceneBox(host);
  simTitle(box, '從電流到工程值', 'PLC1・AI0');
  const panel = controlPanel(box, { compact: true });
  const lab = new WiringLab(box, { ...BENCH, legend: false });
  const lt = lab.add(newLevelTransmitter(1), levelTransmitterPlacement(10, 8));
  lab.add(new PowerSupply('G1'), { x: 10, y: 170, title: 'G1 電源供應器' });
  const ai = lab.add(new AiModule('AI', { channels: 1 }), { x: 300, y: 76, title: 'PLC 類比輸入', labels: AI_LABELS });
  // Learner wires (not fixed): step 4 asks to pull one of them.
  lab.setUserWires(LOOP_ANSWER);

  const level = levelSlider(panel, lab, lt);
  const diag = select<'ok' | 'low' | 'high'>(panel, {
    label: 'LT1 自我診斷（NE 43）', value: 'ok',
    options: [{ value: 'ok', label: '正常' }, { value: 'low', label: '回報故障：3.6 mA' }, { value: 'high', label: '回報故障：21 mA' }],
    onChange: (v) => { lt.fault = v === 'ok' ? null : v; lab.update(); },
  });

  // The PLC side. A learner who jumps straight to the wire-break step finds a correctly scaled input.
  let lo = 0;
  let hi = ctx.currentStep >= BREAK_STEP ? 2 : 100;
  let touched = false;
  const plc = configPanel(box, { title: 'PLC1・AI0 換算', subtitle: `原始值 0–${RAW_FULL} → LO–HI`, compact: true });
  const loField = numberField(plc.body, { label: '工程下限 LO（4 mA 時）', value: lo, unit: 'm', width: '10ch', onChange: () => apply() });
  const hiField = numberField(plc.body, { label: '工程上限 HI（20 mA 時）', value: hi, unit: 'm', width: '10ch', onChange: () => apply() });
  const view = kv(plc.footer, ['AI0 電流', '原始值', 'PLC 顯示液位', '水槽實際液位']);
  // Below the PLC panel, so that the level, the parameters and the displayed value fit on one screen.
  const strip = signalStrip(box);
  function apply(): void {
    if (!loField.valid || !hiField.valid) return;
    lo = loField.value;
    hi = hiField.value;
    touched = true;
    lab.update();
  }
  // Take a new number as it is typed, without waiting for Enter or blur.
  loField.input.addEventListener('input', apply);
  hiField.input.addEventListener('input', apply);

  const say = messageLine(box, '迴路已經接好。PLC 把原始值換算成工程值，參數要和傳送器的量程一致。');
  const timers = timerBag();

  // "set-scaling": the displayed level must match the real one over the whole range (a single
  // point can agree by accident, e.g. 0 m with any upper limit), and only counts after the
  // learner (or the demonstration) has entered something.
  const scalingOk = (): boolean => [0.2, 1, 1.9].every((pv) => lab.whatIf(
    () => { lt.pv = pv; lt.fault = null; },
    () => Math.abs(scaleRaw(ai.raw(0), lo, hi) - pv) <= 0.01 * (lt.hi - lt.lo),
  ));
  // "detect-wire-break": both situations must have been seen on this bench: a true 0 % (4 mA,
  // no alarm) and an open loop (about 0 mA, flagged). A fault signal of 3.6 mA is not a broken wire.
  let seenLiveZero = false;
  let seenBreak = false;

  lab.onSolved = () => {
    const mA = ai.milliamps(0);
    const raw = ai.raw(0);
    view.set('AI0 電流', `${fmt(mA, 2)} mA`);
    view.set('原始值', String(raw));
    view.set('PLC 顯示液位', `${fmt(scaleRaw(raw, lo, hi), 2)} m`);
    view.set('水槽實際液位', `${fmt(lt.pv, 2)} m`);
    if (ai.wireBreak(0)) plc.setStatus('斷線／故障（≤ 3.6 mA）', 'danger');
    else if (ai.overRange(0)) plc.setStatus('故障（≥ 21 mA）', 'danger');
    else plc.setStatus('訊號正常', 'ok');
    strip.update(mA, lo, hi);

    if (touched && !ctx.isTaskDone('set-scaling') && scalingOk()) ctx.completeTask('set-scaling');
    if (lt.pv <= lt.lo + 1e-6 && Math.abs(mA - 4) < 0.05 && !ai.wireBreak(0)) seenLiveZero = true;
    if (ai.wireBreak(0) && mA < 1) seenBreak = true;
    if (seenLiveZero && seenBreak) ctx.completeTask('detect-wire-break');
  };
  lab.onChange = (kind) => { if (kind === 'device') level.set(lt.pv, { silent: true }); };
  lab.update();

  function restoreLoop(): void {
    lt.fault = null;
    diag.set('ok', { silent: true });
    lab.setUserWires(LOOP_ANSWER);
  }

  return {
    destroy() {
      timers.clear();
      lab.destroy();
    },
    onStep(i) {
      // The self-diagnosis selector belongs to the NE 43 step only.
      const show = i === BREAK_STEP;
      diag.el.style.display = show ? '' : 'none';
      if (!show && lt.fault) { lt.fault = null; diag.set('ok', { silent: true }); }
      // Parameters nobody has entered yet follow the story: still 0–100 in the scaling step,
      // a correctly scaled input in the wire-break step.
      if (!touched && !ctx.isTaskDone('set-scaling')) {
        hi = show ? 2 : 100;
        hiField.set(hi, { silent: true });
      }
      lab.update();
    },
    solve(taskId) {
      timers.clear();
      if (taskId === 'set-scaling') {
        restoreLoop();
        loField.set(0);
        hiField.set(2);
        say('示範：LT1 的量程是 0–2.0 m，所以 LO = 0、HI = 2。原始值 13824（12 mA）就換算成 1.00 m，和水槽一致。');
      } else if (taskId === 'detect-wire-break') {
        restoreLoop();
        level.set(0);
        say('示範 ①：液位 0 m → 4.00 mA，沒有警告。這是真正的 0 %。');
        timers.later(1100, () => {
          const w = lab.findWire('LT1.-', 'AI.AI0+');
          if (w) lab.unwire(w.id);
          say('示範 ②：拔掉 LT1 − → AI0+ 這條線 → 0 mA、原始值為負，AI 模組標示斷線。0 % 和斷線分得出來。');
        });
      }
    },
  };
}
