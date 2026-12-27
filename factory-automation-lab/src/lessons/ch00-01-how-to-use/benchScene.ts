import type { LessonContext } from '@/types';
import { ContactSwitch, Lamp, PowerSupply } from '@/sim/electrical';
import { note, simTitle, type Scene } from '@/ui';
import { WiringLab } from '@/ui/wiringLab';

/** The three wires of the model answer: supply → button → lamp → back to the supply. */
const ANSWER: [string, string][] = [
  ['G1.L+', 'S1.13'],
  ['S1.14', 'H1.X1'],
  ['H1.X2', 'G1.M'],
];

/** Steps 1–3: a supply, a pushbutton and a lamp on the wiring bench, plus the multimeter. */
export function benchScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, '接線工作台', '24 V DC');
  // A compact bench (440 units wide) stays readable on a phone without sideways scrolling.
  const lab = new WiringLab(host, { width: 440, height: 216, minWidth: 320, multimeter: true });
  lab.add(new PowerSupply('G1'), { x: 12, y: 92, title: 'G1 電源供應器' });
  const s1 = lab.add(new ContactSwitch('S1', { contact: 'NO', style: 'pushbutton' }), { x: 186, y: 14, title: 'S1 按鈕' });
  const h1 = lab.add(new Lamp('H1'), { x: 326, y: 14, title: 'H1 指示燈', color: 'green', side: 'bottom' });
  note(host, 'S1 是按住才導通的按鈕：在綠色按鈕上按住滑鼠（或手指）不放。');

  const timers: number[] = [];
  const later = (ms: number, fn: () => void): void => { timers.push(window.setTimeout(fn, ms)); };

  // "light-lamp" asks for a lamp that the button controls. A lamp wired straight across the
  // supply is also lit while the button is held, so the same wiring must first have been seen
  // dark with the button released.
  let wiring = '';
  let seenDark = false;
  lab.onSolved = () => {
    const now = JSON.stringify(lab.userWires());
    if (now !== wiring) { wiring = now; seenDark = false; }
    if (!s1.actuated && !h1.lit) seenDark = true;
    if (s1.actuated && h1.lit && seenDark) ctx.completeTask('light-lamp');
  };

  // "measure-24v": both probes on the supply's own terminals, either way round.
  lab.onMeasure = (r) => {
    if (r.mode !== 'volts' || r.value === null) return;
    const onSupply = [r.a, r.b].sort().join() === 'G1.L+,G1.M';
    if (onSupply && Math.abs(r.value) > 23) ctx.completeTask('measure-24v');
  };
  lab.update();

  return {
    destroy() {
      timers.forEach((t) => window.clearTimeout(t));
      lab.destroy();
    },
    solve(taskId) {
      if (taskId === 'light-lamp') {
        // Wire it one lead at a time, then hold the button for a moment.
        lab.setTool('wire');
        lab.clearUserWires();
        ANSWER.forEach(([a, b], i) => later(350 * (i + 1), () => lab.wire(a, b)));
        later(350 * ANSWER.length + 500, () => { s1.actuated = true; lab.update(); });
        later(350 * ANSWER.length + 2300, () => { s1.actuated = false; lab.update(); });
      } else if (taskId === 'measure-24v') {
        lab.setTool('volts');
        lab.measureVolts('G1.L+', 'G1.M');
      }
    },
  };
}
