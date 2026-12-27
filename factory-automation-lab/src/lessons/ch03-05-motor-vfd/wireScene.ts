import type { LessonContext } from '@/types';
import { AoModule, DoModule, PowerSupply } from '@/sim/electrical';
import { controlPanel, row, simTitle, slider, taskChecker, toggle, type Scene } from '@/ui';
import { WiringLab } from '@/ui/wiringLab';
import { VfdIo } from './logic';
import { messageBox } from './parts';

const ANSWER: [string, string][] = [
  ['DQ.Q0', 'VFD1.FWD'],
  ['G1.M', 'VFD1.COM'],
  ['AQ.AO0+', 'VFD1.AI1'],
  ['AQ.AO0-', 'VFD1.ACM'],
];

/** Step 2: PLC outputs to the drive's control terminals. */
export function wireScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, 'PLC 輸出 → 變頻器控制端子', 'VFD1');
  const lab = new WiringLab(host, { width: 484, height: 420, minWidth: 330, multimeter: true });
  // Two columns, so that the drive's terminals are visible without scrolling on a phone.
  lab.add(new PowerSupply('G1'), { x: 8, y: 8, title: 'G1 電源供應器', side: 'bottom' });
  const dq = lab.add(new DoModule('DQ', { channels: 2 }), { x: 104, y: 196, title: 'PLC1 數位輸出', interactive: false });
  const aq = lab.add(new AoModule('AQ', { channels: 1, mode: 'voltage' }), { x: 92, y: 312, title: 'PLC1 類比輸出', interactive: false });
  const u = lab.add(new VfdIo('VFD1'), {
    x: 308, y: 24, w: 168, h: 330, title: 'VFD1 變頻器', subtitle: '控制端子',
    terminals: { left: ['FWD', 'REV', 'RST', 'COM', '10V', 'AI1', 'ACM'], right: ['TA', 'TC'] },
    render(c, d) {
      const v = d as VfdIo, y = c.top + 150;
      c.rect(56, y, 76, 78, 'd-lcd', 4);
      c.text(94, y + 40, v.fwd === v.rev ? 'STOP' : v.fwd ? 'FWD' : 'REV', 'd-lcd-t', 'middle');
      c.text(94, y + 62, `${v.volts.toFixed(2)} V`, 'd-lcd-t', 'middle');
      c.text(94, y + 18, 'I/O 監視', 'd-lcd-t', 'middle');
    },
  });
  lab.batch(() => {
    lab.wire('G1.L+', 'DQ.L+', { fixed: true });
    lab.wire('G1.M', 'DQ.M', { fixed: true });
  });

  const panel = controlPanel(host);
  const tQ = toggle(row(panel), { label: 'PLC 程式輸出 Q0（正轉）', onChange: () => apply() });
  const sV = slider(panel, { label: 'PLC 類比輸出 AO0', min: 0, max: 10, step: 0.1, value: 5, unit: 'V', onInput: () => apply() });
  const msg = messageBox(host);

  function apply(): void { dq.setOutput(0, tQ.value); aq.setVolts(0, sV.value); lab.update(); }

  // The wiring is right when both signals arrive and follow the PLC, whatever route they take.
  const sees = (q: boolean, v: number) => lab.whatIf(
    () => { dq.setOutput(0, q); aq.setVolts(0, v); },
    () => u.fwd === q && !u.rev && !u.rst && Math.abs(u.volts - v) < 0.1,
  );
  let works = false;
  const check = taskChecker(ctx, { 'wire-vfd': () => works });
  lab.onSolved = () => {
    works = sees(true, 7.5) && sees(false, 2);
    if (works) msg.set('兩個訊號都到了：FWD 跟著 Q0 動作，AI1 跟著 AO0 變化。切換上面的開關與滑桿，看看變頻器的 I/O 監視。', 'ok');
    else if (u.rev && tQ.value) msg.set('Q0 送到了 REV：馬達會反轉。', 'warn');
    else if (u.rst && tQ.value) msg.set('Q0 送到了 RST：這是故障重置，不是運轉指令。', 'warn');
    else if (tQ.value && !u.fwd) msg.set(`Q0 已經 ON，但變頻器的 FWD 對 COM 只有 ${Math.abs(u.fwdVolts).toFixed(1)} V。電流要能從 Q0 流進 FWD，再從 COM 回到 0 V。`, 'warn');
    else if (u.fwd && Math.abs(u.volts - sV.value) > 0.1) msg.set(`運轉指令到了。但 AO0 輸出 ${sV.value.toFixed(1)} V，AI1 只看到 ${u.volts.toFixed(2)} V。電壓訊號也需要兩條線。`, 'warn');
    else if (!tQ.value && u.fwd) msg.set('Q0 是 OFF，FWD 卻有訊號：馬達會停不下來。', 'danger');
    else msg.set('接好線之後，打開 Q0、拉動 AO0，看變頻器有沒有收到。');
    check();
  };
  apply();

  const timers: number[] = [];
  return {
    destroy() { timers.forEach((t) => window.clearTimeout(t)); lab.destroy(); },
    solve() {
      timers.splice(0).forEach((t) => window.clearTimeout(t));
      lab.setTool('wire');
      lab.clearUserWires();
      tQ.set(true, { silent: true }); sV.set(7.5, { silent: true }); apply();
      ANSWER.forEach(([a, b], i) => timers.push(window.setTimeout(() => lab.wire(a, b), 350 * (i + 1))));
    },
  };
}
