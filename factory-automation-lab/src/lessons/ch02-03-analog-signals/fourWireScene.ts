import type { LessonContext } from '@/types';
import { AiModule, PowerSupply, Transmitter4Wire } from '@/sim/electrical';
import { controlPanel, fmt, simTitle, slider, type Scene } from '@/ui';
import { WiringLab } from '@/ui/wiringLab';
import { currentForPv } from './logic';
import { BENCH, flowTransmitterPlacement, messageLine, sceneBox, timerBag } from './parts';

/** Supply first, then the signal pair: the output goes straight to the input, with no 24 V in the signal loop. */
const ANSWER: [string, string][] = [
  ['G1.L+', 'FT1.L+'],
  ['G1.M', 'FT1.M'],
  ['FT1.OUT+', 'AI.AI0+'],
  ['FT1.OUT-', 'AI.AI0-'],
];

/** Steps 6–7: a separately powered flow meter with an active current output on channel AI1. */
export function fourWireScene(host: HTMLElement, ctx: LessonContext): Scene {
  const box = sceneBox(host);
  simTitle(box, '四線式流量計 FT1', '主動輸出');
  const panel = controlPanel(box, { compact: true });
  const lab = new WiringLab(box, { ...BENCH, legend: false });
  const ft = lab.add(new Transmitter4Wire('FT1', { lo: 0, hi: 50, unit: 'L/min', pv: 25 }), flowTransmitterPlacement(10, 8));
  // The channel is shown as AI1 (AI0 belongs to LT1 on the real module).
  const ai = lab.add(new AiModule('AI', { channels: 1 }), {
    x: 300, y: 12, title: 'PLC 類比輸入', subtitle: 'AI1・4–20 mA・250 Ω', labels: { 'AI0+': 'AI1+', 'AI0-': 'AI1−' },
  });
  const g1 = lab.add(new PowerSupply('G1'), { x: 316, y: 170, title: 'G1 電源供應器', side: 'left' });
  const flow = slider(panel, {
    label: 'FT1 流量', min: ft.lo, max: ft.hi, step: 1, value: ft.pv, unit: 'L/min', format: (v) => fmt(v, 0),
    onInput: (v) => { ft.pv = v; lab.update(); },
  });
  const UNWIRED = 'FT1 有四個端子：L+、M 是它自己的電源，OUT+、OUT− 主動送出 4–20 mA。';
  const say = messageLine(box, UNWIRED);
  const timers = timerBag();

  // "wire-4wire": right current at two flow rates, with the meter powered and its output loop closed.
  const works = (): boolean => [10, 50].every((pv) => lab.whatIf(
    () => { ft.pv = pv; },
    () => ft.powered && !ft.openLoop && Math.abs(ai.milliamps(0) - currentForPv(pv, ft.lo, ft.hi)) < 0.05,
  ));
  /** What the bench shows right now, and where to look when the reading is wrong. */
  const describe = (): string => {
    const mA = ai.milliamps(0);
    if (lab.wires().length === 0) return UNWIRED;
    if (g1.tripped) return 'G1 跳脫了：24 V 被短路，或被接到 FT1 的輸出上。先拆掉那條線，再點一下 G1 重置。';
    if (works()) return `讀值正確：流量 ${fmt(ft.pv, 0)} L/min → ${fmt(mA, 2)} mA。訊號迴路的電由 FT1 自己提供。`;
    if (Math.abs(mA) > 24) return `AI1 流過 ${fmt(Math.abs(mA), 0)} mA：24 V 被接進訊號迴路了。OUT+、OUT− 只接 AI1，不要再串電源。`;
    if (!ft.powered) return 'FT1 還沒有電：先把它的 L+、M 接到 G1 的 L+、M。';
    if (mA < -1) return `AI1 讀到 ${fmt(mA, 2)} mA：訊號線接反了，OUT+ 要接 AI1+，OUT− 接 AI1−。`;
    if (ft.openLoop) return 'FT1 有電了，但輸出開路：OUT+ → AI1+、AI1− → OUT− 要接成一圈，電流才流得動。';
    return 'AI1 讀到的不是 FT1 送出的電流：檢查 OUT+ 是否接 AI1+、OUT− 是否接 AI1−，中間不要有別的線。';
  };
  /** A demonstration writes its own message; the running commentary pauses until it is finished. */
  let demo = false;
  lab.onSolved = () => {
    if (!demo) say(describe());
    if (!ctx.isTaskDone('wire-4wire') && works()) ctx.completeTask('wire-4wire');
  };
  lab.onChange = (kind) => { if (kind === 'device') flow.set(ft.pv, { silent: true }); };
  lab.update();

  return {
    destroy() {
      timers.clear();
      lab.destroy();
    },
    solve(taskId) {
      if (taskId !== 'wire-4wire') return;
      timers.clear();
      demo = true;
      lab.setTool('wire');
      lab.clearUserWires();
      g1.reset();
      flow.set(25);
      ANSWER.forEach(([a, b], i) => timers.later(350 * (i + 1), () => lab.wire(a, b)));
      timers.later(350 * ANSWER.length + 50, () => { demo = false; });
      say('示範：先接 FT1 自己的電源（L+、M），再把 OUT+ → AI1+、OUT− → AI1− 接成訊號迴路。訊號迴路裡沒有 24 V：25 L/min 時是 12 mA。');
    },
  };
}
