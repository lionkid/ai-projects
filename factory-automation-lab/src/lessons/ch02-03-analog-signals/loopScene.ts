import type { LessonContext } from '@/types';
import { AiModule, PowerSupply } from '@/sim/electrical';
import { controlPanel, simTitle, type Scene } from '@/ui';
import { WiringLab } from '@/ui/wiringLab';
import { currentForPv } from './logic';
import { AI_LABELS, BENCH, LOOP_ANSWER, levelSlider, levelTransmitterPlacement, messageLine, newLevelTransmitter, sceneBox, timerBag } from './parts';

/** Steps 1–2: the unwired 2-wire loop (supply, level transmitter on its tank, analog input) and the multimeter. */
export function loopScene(host: HTMLElement, ctx: LessonContext): Scene {
  const box = sceneBox(host);
  simTitle(box, 'LT1 的 4–20 mA 迴路', '兩線式');
  const panel = controlPanel(box, { compact: true });
  const lab = new WiringLab(box, { ...BENCH, multimeter: true });
  const lt = lab.add(newLevelTransmitter(1), levelTransmitterPlacement(10, 8));
  lab.add(new PowerSupply('G1'), { x: 10, y: 170, title: 'G1 電源供應器' });
  const ai = lab.add(new AiModule('AI', { channels: 1 }), { x: 300, y: 76, title: 'PLC 類比輸入', labels: AI_LABELS });
  const level = levelSlider(panel, lab, lt);
  const say = messageLine(box, '還沒接線時迴路是斷的：不管液位多少，AI0 都讀到 0 mA。');
  const timers = timerBag();

  // "wire-loop": the loop must carry the right current at two different levels, so a wiring
  // that only happens to show a plausible number (or a reversed transmitter) does not count.
  const loopWorks = (): boolean => [0.5, 2].every((pv) => lab.whatIf(
    () => { lt.pv = pv; },
    () => !lt.starved && Math.abs(ai.milliamps(0) - currentForPv(pv, lt.lo, lt.hi)) < 0.05,
  ));
  lab.onSolved = () => {
    if (!ctx.isTaskDone('wire-loop') && loopWorks()) ctx.completeTask('wire-loop');
  };
  // "measure-shunt": probes across the input of a working loop; the reading is I × 250 Ω.
  lab.onMeasure = (r) => {
    if (r.mode !== 'volts' || r.value === null) return;
    const onShunt = [r.a, r.b].sort().join() === 'AI.AI0+,AI.AI0-';
    const mA = ai.milliamps(0);
    if (onShunt && mA > 3.8 && mA < 20.6 && Math.abs(Math.abs(r.value) - (mA * ai.shuntOhms) / 1000) < 0.05) ctx.completeTask('measure-shunt');
  };
  lab.onChange = (kind) => { if (kind === 'device') level.set(lt.pv, { silent: true }); };
  lab.update();

  return {
    destroy() {
      timers.clear();
      lab.destroy();
    },
    solve(taskId) {
      timers.clear();
      if (taskId === 'wire-loop') {
        // One lead at a time, so the ring can be seen closing.
        lab.setTool('wire');
        lab.clearUserWires();
        level.set(1);
        LOOP_ANSWER.forEach(([a, b], i) => timers.later(400 * (i + 1), () => lab.wire(a, b)));
        say('示範：G1 L+ → LT1 +，LT1 − → AI0+，AI0− → G1 M。三樣東西串成一圈，電流只有一條路：液位 1.0 m 時是 12 mA。');
      } else if (taskId === 'measure-shunt') {
        if (!loopWorks()) lab.setUserWires(LOOP_ANSWER);
        level.set(1);
        lab.setTool('volts');
        lab.measureVolts('AI.AI0+', 'AI.AI0-');
        say('示範：紅棒 AI0+、黑棒 AI0−。12 mA 流過模組內的 250 Ω，兩端就是 12 mA × 250 Ω = 3 V。');
      }
    },
  };
}
