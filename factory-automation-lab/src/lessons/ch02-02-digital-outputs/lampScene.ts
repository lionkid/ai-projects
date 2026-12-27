import type { LessonContext } from '@/types';
import { DoModule, Lamp, Load, PowerSupply } from '@/sim/electrical';
import { simTitle, type Scene } from '@/ui';
import { WiringLab } from '@/ui/wiringLab';
import { loadAmps } from './logic';
import { force, messageLine, sameNet, timers, underBench, voltsAcross, wireInSteps } from './kit';

/** Step 1: a source output and a lamp. The module's own supply is part of the learner's wiring. */
export function lampScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, '用輸出點 Q0 點亮運轉燈', '電晶體輸出');
  const lab = new WiringLab(host, { width: 440, height: 250, minWidth: 350, multimeter: true });
  lab.add(new PowerSupply('G1'), { x: 12, y: 40, title: 'G1 電源供應器' });
  const dq = lab.add(new DoModule('DQ', { channels: 2 }), { x: 236, y: 12, title: 'PLC 輸出' });
  const h1 = lab.add(new Lamp('H1'), { x: 262, y: 150, title: 'H1 運轉燈', color: 'green', flip: true });
  const msg = messageLine(underBench(lab), '接好線後，點模組上 Q0 旁邊的小開關，就能強制輸出 ON／OFF。左邊的 LED 表示模組有電。');
  const t = timers();

  const works = (): boolean => lab.whatIf(() => { dq.resetFaults(); dq.setOutput(0, true); }, () => h1.lit)
    && lab.whatIf(() => { dq.setOutput(0, false); }, () => !h1.lit);

  lab.onSolved = () => {
    if (dq.fault(0)) {
      msg.say('Q0 短路或過載，模組把它關掉了（LED 閃紅燈）。Q0 不可以直接接到 M：中間一定要有負載。改好線後，點模組上的「F」復歸。', 'warn');
    } else if (!dq.output(0)) {
      if (h1.lit) msg.say('Q0 沒有輸出，燈卻亮著：H1 不是由 Q0 控制的。', 'warn');
    } else if (!dq.powered) {
      msg.say('命令已經下了，Q0 卻送不出電：輸出模組的 L+／M 沒有 24 V。輸出點只是開關，電要從模組的 L+ 端子進來。', 'warn');
    } else if (!h1.lit) {
      msg.say(sameNet(lab, 'DQ.Q0', 'H1.X1') || sameNet(lab, 'DQ.Q0', 'H1.X2')
        ? 'Q0 已經送出 24 V，燈卻不亮：電流沒有回程。燈的另一端要接回 M（0 V）。'
        : 'Q0 已經導通（LED 亮），但還沒有接到燈。', 'warn');
    } else if (works()) {
      msg.say(`H1 亮了：L+ → 模組 L+ → Q0 → H1 → M，電流 ${(dq.channelAmps(0) * 1000).toFixed(0)} mA。`, 'ok');
      ctx.completeTask('wire-lamp');
    } else {
      msg.say('燈亮了，但關掉 Q0 它也不會熄：H1 的電不是從 Q0 來的。', 'warn');
    }
  };
  lab.update();

  return {
    destroy() { t.clear(); lab.destroy(); },
    solve(taskId) {
      if (taskId !== 'wire-lamp') return;
      t.clear();
      dq.resetFaults();
      force(lab, dq, false);
      msg.say('示範：先給模組電（L+、M），再接 Q0 → H1 → M，最後強制 Q0。');
      const wired = wireInSteps(lab, t, [['G1.L+', 'DQ.L+'], ['G1.M', 'DQ.M'], ['DQ.Q0', 'H1.X1'], ['H1.X2', 'G1.M']]);
      t.later(wired + 500, () => force(lab, dq, true));
    },
  };
}

/** Step 2: a 1 A load straight on a 0.5 A output; the lamp on Q1 shows that a small load is fine. */
export function overloadScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, '把 24 W 的負載直接接到輸出', '每點額定 0.5 A');
  const lab = new WiringLab(host, { width: 440, height: 338, minWidth: 350, multimeter: true });
  lab.add(new PowerSupply('G1'), { x: 12, y: 90, title: 'G1 電源供應器' });
  const dq = lab.add(new DoModule('DQ', { channels: 2 }), { x: 236, y: 12, title: 'PLC 輸出' });
  lab.add(new Load('E1', { ohms: 24, label: '24 W' }), { x: 254, y: 138, title: 'E1 加熱器', flip: true });
  const h1 = lab.add(new Lamp('H1'), { x: 262, y: 244, title: 'H1 運轉燈', color: 'green', flip: true });
  lab.batch(() => {
    lab.wire('G1.L+', 'DQ.L+', { fixed: true });
    lab.wire('G1.M', 'DQ.M', { fixed: true });
    lab.wire('DQ.Q1', 'H1.X1', { fixed: true });
    lab.wire('H1.X2', 'G1.M', { fixed: true });
  });
  const msg = messageLine(underBench(lab), 'H1（2.4 W）已經接在 Q1，先強制 Q1 看看。再把 E1（24 V、24 W）接到 Q0。動手前先算：E1 要多少電流？');
  const t = timers();

  /** E1 sits between output `ch` and 0 V, either way round. */
  const e1On = (ch: number): boolean => (['+', '-'] as const).some((p) => sameNet(lab, `DQ.Q${ch}`, `E1.${p}`)
    && sameNet(lab, `E1.${p === '+' ? '-' : '+'}`, 'G1.M'));
  const shorted = (ch: number): boolean => sameNet(lab, `DQ.Q${ch}`, 'G1.M');

  lab.onSolved = () => {
    const bad = [0, 1].find((ch) => dq.fault(ch));
    if (bad !== undefined) {
      if (e1On(bad) && !shorted(bad)) {
        msg.say(`Q${bad} 過載：E1 需要 ${loadAmps(24, 24).toFixed(1)} A，是額定 0.5 A 的兩倍，模組在負載動作之前就把輸出關掉了。點「F」只能復歸，負載不換，下次還是會跳。`, 'ok');
        ctx.completeTask('see-overload');
      } else {
        msg.say(`Q${bad} 被保護電路關掉了，但不是因為 E1：檢查 Q${bad} 是不是直接碰到 M（短路）。改好後點「F」復歸。`, 'warn');
      }
    } else if (dq.output(0) && voltsAcross(lab, 'E1.+', 'E1.-') === 0) {
      msg.say('Q0 導通了，但 E1 沒有電流：一端接 Q0，另一端接 M。', 'warn');
    } else if (dq.output(1) && h1.lit) {
      msg.say(`Q1 推 H1 沒問題：${(dq.channelAmps(1) * 1000).toFixed(0)} mA，遠低於 0.5 A。換成 E1 呢？`);
    }
  };
  lab.update();

  return {
    destroy() { t.clear(); lab.destroy(); },
    solve(taskId) {
      if (taskId !== 'see-overload') return;
      t.clear();
      dq.resetFaults();
      dq.setOutput(1, true);
      force(lab, dq, false);
      msg.say('示範：Q1 先點亮 H1 當對照；再把 E1 接到 Q0 與 M，強制 Q0。');
      const wired = wireInSteps(lab, t, [['DQ.Q0', 'E1.+'], ['E1.-', 'G1.M']]);
      t.later(wired + 600, () => force(lab, dq, true));
    },
  };
}
