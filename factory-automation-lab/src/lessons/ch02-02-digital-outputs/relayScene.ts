import type { LessonContext } from '@/types';
import { DoModule, Load, PowerSupply, Relay } from '@/sim/electrical';
import { controlPanel, kv, simTitle, type Scene } from '@/ui';
import { WiringLab } from '@/ui/wiringLab';
import { force, messageLine, sameNet, timers, underBench, wireInSteps } from './kit';

/** Step 3: Q0 drives only the relay coil; the relay contact switches the 1 A load. */
export function relayScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, '中間繼電器 K1', '小電流控制大電流');
  const lab = new WiringLab(host, { width: 560, height: 366, minWidth: 420, multimeter: true });
  lab.add(new PowerSupply('G1'), { x: 8, y: 100, title: 'G1 電源供應器' });
  const dq = lab.add(new DoModule('DQ', { channels: 2 }), { x: 186, y: 6, title: 'PLC 輸出' });
  const k1 = lab.add(new Relay('K1'), { x: 372, y: 88, title: 'K1 中間繼電器' });
  const e1 = lab.add(new Load('E1', { ohms: 24, label: '24 W' }), { x: 226, y: 264, title: 'E1 加熱器', flip: true });
  lab.batch(() => {
    lab.wire('G1.L+', 'DQ.L+', { fixed: true });
    lab.wire('G1.M', 'DQ.M', { fixed: true });
  });
  const box = underBench(lab);
  const values = kv(controlPanel(box, { compact: true }), ['Q0 的電流', 'K1 接點的電流']);
  const msg = messageLine(box, '分成兩個迴路來接。線圈迴路：Q0 → A1、A2 → M。負載迴路：L+ → 11、14 → E1 → M。接好後強制 Q0。');
  const t = timers();

  const works = (): boolean => lab.whatIf(
    () => { dq.resetFaults(); dq.setOutput(0, true); },
    () => k1.energized && e1.active && !dq.anyFault && dq.channelAmps(0) <= dq.maxAmps,
  ) && lab.whatIf(() => { dq.setOutput(0, false); }, () => !k1.energized && !e1.active);

  lab.onSolved = (sol) => {
    values.set('Q0 的電流', `${dq.conducting(0) ? (dq.channelAmps(0) * 1000).toFixed(0) : 0} mA`);
    values.set('K1 接點的電流', `${Math.abs(sol.terminalCurrent('K1.11')).toFixed(2)} A`);
    if (dq.anyFault) {
      msg.say(sameNet(lab, 'DQ.Q0', 'E1.+') || sameNet(lab, 'DQ.Q0', 'E1.-') || sameNet(lab, 'DQ.Q0', 'K1.11')
        ? 'Q0 又過載了：E1 的 1 A 還是從 Q0 來的。負載迴路要從 L+ 直接取電，Q0 只接線圈 A1。改好後點「F」復歸。'
        : 'Q0 短路或過載，模組把它關掉了。檢查 Q0 有沒有直接碰到 M；改好後點「F」復歸。', 'warn');
    } else if (!dq.output(0)) {
      if (e1.active) {
        msg.say(sameNet(lab, 'K1.12', 'E1.+') || sameNet(lab, 'K1.12', 'E1.-')
          ? 'Q0 沒有輸出，E1 卻在動作：你用到的是常閉接點 12。要「有命令才動作」，請用常開接點 14。'
          : 'Q0 沒有輸出，E1 卻在動作：它沒有經過 K1 的接點。', 'warn');
      }
    } else if (!k1.energized) {
      msg.say('Q0 導通了，K1 沒有吸合：線圈兩端 A1、A2 要分別接到 Q0 與 M。', 'warn');
    } else if (!e1.active) {
      msg.say('K1 吸合了（接點移到 14），E1 還沒有電：L+ 接 11，14 接 E1，E1 的另一端接 M。', 'warn');
    } else if (works()) {
      msg.say(`成功：Q0 只出 ${(dq.channelAmps(0) * 1000).toFixed(0)} mA 推線圈，E1 的 1 A 由 K1 的 11–14 接點承擔。K1 的線圈與接點之間只有磁力，沒有電線相連（這裡兩個迴路共用 G1；要完全隔離，負載側就用另一組電源）。`, 'ok');
      ctx.completeTask('wire-relay');
    } else {
      msg.say('E1 動作了，但不是由 K1 的接點控制：關掉 Q0 它應該要停。', 'warn');
    }
  };
  lab.update();

  return {
    destroy() { t.clear(); lab.destroy(); },
    solve(taskId) {
      if (taskId !== 'wire-relay') return;
      t.clear();
      dq.resetFaults();
      dq.setOutput(1, false);
      force(lab, dq, false);
      msg.say('示範：先接線圈迴路（Q0 → A1、A2 → M），再接負載迴路（L+ → 11、14 → E1 → M），然後強制 Q0。');
      const wired = wireInSteps(lab, t, [['DQ.Q0', 'K1.A1'], ['K1.A2', 'G1.M'], ['G1.L+', 'K1.11'], ['K1.14', 'E1.+'], ['E1.-', 'G1.M']]);
      t.later(wired + 500, () => force(lab, dq, true));
    },
  };
}
