import type { LessonContext } from '@/types';
import { ContactSwitch, DiModule, PowerSupply } from '@/sim/electrical';
import { simTitle, type Scene } from '@/ui';
import { WiringLab } from '@/ui/wiringLab';
import { messageLine, timers, underBench, wireInSteps, type Pair } from './kit';

/** Model answer: out through the button, into the input, and back from COM. */
const ANSWER: Pair[] = [['G1.L+', 'S1.13'], ['S1.14', 'DI.I0'], ['DI.COM', 'G1.M']];

/** Step 1: one pushbutton, one sinking input. Nothing is pre-wired: the missing COM wire is the point. */
export function buttonScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, '按鈕接到數位輸入', 'Sink 型輸入');
  const lab = new WiringLab(host, { width: 470, height: 226, minWidth: 350, multimeter: true });
  lab.add(new PowerSupply('G1'), { x: 12, y: 104, title: 'G1 電源供應器' });
  const s1 = lab.add(new ContactSwitch('S1', { contact: 'NO', style: 'pushbutton' }), { x: 188, y: 14, title: 'S1 啟動' });
  const di = lab.add(new DiModule('DI', { channels: 2, type: 'sink' }), { x: 326, y: 60, title: 'PLC 輸入' });
  const msg = messageLine(underBench(lab), '接好三條線後，在綠色按鈕上按住不放，看 I0 的 LED 和它旁邊的電壓（I0 對 COM）。');
  const t = timers();

  /** The button really controls I0: on when pressed, off when released (asked of the circuit, not of the wire list). */
  const works = (): boolean => lab.whatIf(() => { s1.actuated = true; }, () => di.channelOn(0))
    && lab.whatIf(() => { s1.actuated = false; }, () => !di.channelOn(0));

  lab.onSolved = (sol) => {
    if (!s1.actuated) return; // feedback is given while the button is held; the last message stays afterwards
    if (di.channelOn(0)) {
      if (works()) {
        msg.say('電流走完一圈了：L+ → S1 → I0 → 模組內部 → COM → M，I0 對 COM 約 24 V。放開按鈕，迴路斷開，I0 就熄滅。', 'ok');
        ctx.completeTask('wire-pushbutton');
      } else {
        msg.say('I0 亮了，但放開按鈕它也不會熄：I0 被直接接到 +24 V，按鈕不在這個迴路上。', 'warn');
      }
      return;
    }
    const hot = (ref: string): boolean => !sol.isFloating(ref) && sol.voltage(ref) > 20;
    if (!hot('S1.13') && !hot('S1.14')) msg.say('按住了，但按鈕兩端都沒有 24 V：L+ 還沒有接到 S1。', 'warn');
    else if (!hot('DI.I0')) msg.say('24 V 到了按鈕，卻沒有到 I0：檢查 S1 到 I0 的那條線。', 'warn');
    else msg.say('I0 已經有 24 V，但它對 COM 的電壓是 0 V：COM 還沒有接回 M，電流沒有回程。', 'warn');
  };
  lab.update();

  return {
    destroy() {
      t.clear();
      lab.destroy();
    },
    solve(taskId) {
      if (taskId !== 'wire-pushbutton') return;
      t.clear();
      s1.actuated = false;
      msg.say('示範：L+ 接 S1 的 13，S1 的 14 接 I0，COM 接回 M；然後按住 S1。');
      const wired = wireInSteps(lab, t, ANSWER);
      t.later(wired + 500, () => { s1.actuated = true; lab.update(); });
      t.later(wired + 2300, () => { s1.actuated = false; lab.update(); });
    },
  };
}
