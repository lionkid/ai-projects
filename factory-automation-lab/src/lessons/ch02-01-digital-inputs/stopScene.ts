import type { LessonContext } from '@/types';
import { ContactSwitch, DiModule, PowerSupply } from '@/sim/electrical';
import { button, controlPanel, led, row, simTitle, statusPill, type Scene } from '@/ui';
import { WiringLab } from '@/ui/wiringLab';
import { runLatch } from './logic';
import { messageLine, timers, underBench, wireInSteps, type Pair } from './kit';

const ANSWER: Pair[] = [['G1.L+', 'S2.11'], ['S2.12', 'DI.I1']];

/**
 * Step 5: start (NO) on I0 is pre-wired, the learner wires stop (NC) on I1. A two-line demo
 * program latches the conveyor; a wire cutter shows that a broken stop wire stops the machine.
 */
export function stopScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, '啟動用 NO、停止用 NC', '斷線安全');
  const lab = new WiringLab(host, { width: 488, height: 286, minWidth: 366, multimeter: true });
  lab.add(new PowerSupply('G1'), { x: 12, y: 166, title: 'G1 電源供應器' });
  const s1 = lab.add(new ContactSwitch('S1', { contact: 'NO', style: 'pushbutton' }), { x: 196, y: 4, title: 'S1 啟動' });
  const s2 = lab.add(new ContactSwitch('S2', { contact: 'NC', style: 'pushbutton' }), { x: 196, y: 116, title: 'S2 停止', color: 'red' });
  const di = lab.add(new DiModule('DI', { channels: 2, type: 'sink' }), { x: 344, y: 112, title: 'PLC 輸入' });
  lab.batch(() => {
    lab.wire('G1.L+', 'S1.13', { fixed: true });
    lab.wire('S1.14', 'DI.I0', { fixed: true });
    lab.wire('DI.COM', 'G1.M', { fixed: true });
  });

  const box = underBench(lab);
  const strip = row(controlPanel(box));
  const ledStart = led(strip, { label: 'I0 啟動', color: 'green' });
  const ledStop = led(strip, { label: 'I1 停止迴路正常', color: 'green' });
  const pill = statusPill(strip, { text: '輸送帶 M1：停止', tone: 'muted', title: '示範程式：運轉 :=（I0 或 運轉）且 I1' });
  const cutter = button(strip, { label: '✂ 剪斷 S2 的訊號線', small: true, onClick: () => toggleCut() });
  const msg = messageLine(box, 'S1（啟動）已經接好。把 S2（停止，NC 接點 11–12）接到 I1：一端接 L+，另一端接 I1。接好後 I1 平常就是亮的。');
  const t = timers();

  /** The demo program's output: the conveyor is requested to run. */
  let run = false;
  /** The stop circuit worked at the last solve that had no cut wire. */
  let healthy = false;

  const cutWire = () => lab.wires().find((w) => w.broken);
  const signalWire = () => lab.wires().find((w) => !w.fixed && (w.a === 'DI.I1' || w.b === 'DI.I1'));
  /** S2 really controls I1: on while released, off while pressed. */
  const stopWorks = (): boolean => lab.whatIf(() => { s2.actuated = false; }, () => di.channelOn(1))
    && lab.whatIf(() => { s2.actuated = true; }, () => !di.channelOn(1));

  function toggleCut(): void {
    const cut = cutWire();
    if (cut) { lab.setWireBroken(cut.id, false); return; }
    const w = signalWire();
    if (!w) { msg.say('I1 上還沒有線可以剪：先把 S2 接到 I1。', 'warn'); return; }
    lab.setWireBroken(w.id, true, { showBreak: true });
  }

  lab.onSolved = () => {
    const cut = cutWire() !== undefined;
    const i0 = di.channelOn(0);
    const i1 = di.channelOn(1);
    const next = runLatch(run, i0, i1);
    const stoppedByCut = cut && healthy && run && !next && !s2.actuated;
    const wasRunning = run;
    if (!cut) healthy = stopWorks();
    run = next;

    ledStart.set(i0);
    ledStop.set(i1);
    pill.set(run ? '輸送帶 M1：運轉' : '輸送帶 M1：停止', run ? 'ok' : 'muted');
    cutter.textContent = cut ? '修復斷線' : '✂ 剪斷 S2 的訊號線';

    if (stoppedByCut) {
      msg.say('訊號線一斷，I1 熄滅；程式看到的和「有人按下停止」完全一樣，輸送帶就停了。這就是停止用 NC 的原因：線斷了會自己停，而不是停不下來。', 'ok');
      ctx.completeTask('cut-wire');
    } else if (cut) {
      if (!wasRunning && !s2.actuated && !i0) msg.say('線斷了，I1 熄滅，輸送帶本來就沒在轉。想看出差別：先修復斷線，按 S1 讓輸送帶運轉，再剪一次。');
      else if (i0) msg.say('停止迴路斷線時，按啟動也沒有用：I1 沒有訊號，程式不允許運轉。', 'warn');
    } else if (s2.actuated) {
      if (!i1 && healthy) {
        msg.say('按下 S2：NC 接點打開，I1 熄滅，程式把輸送帶停下來。注意這裡「沒有訊號」才是停止命令。', 'ok');
        ctx.completeTask('wire-nc-stop');
      } else if (i1) {
        msg.say('按下 S2，I1 還亮著：I1 的電不是經過 S2 來的。訊號線要從 L+ 先經過 S2 的 11–12，再到 I1。', 'warn');
      } else {
        msg.say('I1 本來就不亮，所以按 S2 看不出變化。NC 接點平常是導通的：接好之後，不按的時候 I1 就該亮著。', 'warn');
      }
    } else if (i0) {
      msg.say(i1
        ? '按下 S1：輸送帶啟動。放開之後由程式「記住」運轉狀態（自保持），直到 I1 熄滅為止。'
        : '按了啟動也沒有用：I1 沒有訊號，程式把它當成「停止中」。先把 S2 的迴路接好。', i1 ? 'info' : 'warn');
    }
  };
  lab.update();

  const release = (): void => { s1.actuated = false; s2.actuated = false; };

  return {
    destroy() {
      t.clear();
      lab.destroy();
    },
    solve(taskId) {
      if (taskId !== 'wire-nc-stop' && taskId !== 'cut-wire') return;
      t.clear();
      release();
      const wired = wireInSteps(lab, t, ANSWER);
      if (taskId === 'wire-nc-stop') {
        msg.say('示範：L+ 接 S2 的 11，S2 的 12 接 I1；接好後 I1 亮起，再按下 S2。');
        t.later(wired + 600, () => { s2.actuated = true; lab.update(); });
        t.later(wired + 2400, () => { s2.actuated = false; lab.update(); });
      } else {
        msg.say('示範：接好 S2，按 S1 讓輸送帶運轉，然後剪斷 S2 的訊號線。');
        t.later(wired + 500, () => { s1.actuated = true; lab.update(); });
        t.later(wired + 1200, () => { s1.actuated = false; lab.update(); });
        t.later(wired + 2000, () => { if (!cutWire()) toggleCut(); });
      }
    },
  };
}
