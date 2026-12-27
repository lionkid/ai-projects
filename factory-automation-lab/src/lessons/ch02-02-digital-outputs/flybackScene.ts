import type { LessonContext } from '@/types';
import { Diode, DoModule, PowerSupply, Relay } from '@/sim/electrical';
import { note, Plot2D, simTitle, split, type Scene } from '@/ui';
import { WiringLab } from '@/ui/wiringLab';
import { coilTurnOff, decayTime, K1_COIL } from './logic';
import { force, messageLine, sameNet, timers, underBench, voltsAcross, wireInSteps } from './kit';

const SERIES = [{ name: '沒有二極體', color: 'var(--danger)', width: 2 }, { name: '有二極體', color: 'var(--ok)', width: 2 }];
/** Plot window (ms); t = 0 is the moment Q0 switches off. */
const T0 = -0.5;
const T1 = 3;

/** Step 4: switch a relay coil off with and without a free-wheeling diode and look at the coil voltage. */
export function flybackScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, 'K1 線圈斷電的瞬間', '電感性負載');
  const lab = new WiringLab(host, { width: 540, height: 296, minWidth: 405, multimeter: true });
  lab.add(new PowerSupply('G1'), { x: 8, y: 78, title: 'G1 電源供應器' });
  const dq = lab.add(new DoModule('DQ', { channels: 1 }), { x: 186, y: 6, title: 'PLC 輸出' });
  const k1 = lab.add(new Relay('K1', { coilOhms: K1_COIL.ohms }), { x: 378, y: 88, title: 'K1 中間繼電器' });
  lab.add(new Diode('V1', { forwardVolts: K1_COIL.diodeVolts }), { x: 206, y: 192, title: 'V1 二極體', side: 'right', flip: true });
  lab.batch(() => {
    lab.wire('G1.L+', 'DQ.L+', { fixed: true });
    lab.wire('G1.M', 'DQ.M', { fixed: true });
    lab.wire('DQ.Q0', 'K1.A1', { fixed: true });
    lab.wire('K1.A2', 'G1.M', { fixed: true });
  });

  const box = underBench(lab);
  const msg = messageLine(box, '線圈已經接好。先不要裝二極體：把 Q0 打開再關掉，看下面的波形。');
  const [left, right] = split(box);
  const vPlot = new Plot2D(left, { title: '線圈電壓 A1–A2', xLabel: '斷電後時間 (ms)', yLabel: 'V', height: 170, series: SERIES, xRange: [T0, T1], yRange: [-400, 130] });
  const iPlot = new Plot2D(right, { title: '線圈電流', xLabel: '斷電後時間 (ms)', yLabel: 'mA', height: 170, series: SERIES, xRange: [T0, T1], yRange: [0, 50] });
  note(box, `每次關掉 Q0 就畫一條。波形用 RL 放電公式計算，假設 L = ${K1_COIL.henry} H、斷電後的等效路徑 ${K1_COIL.offOhms / 1000} kΩ；實際峰值因線圈、配線與輸出電路而異。`);
  const t = timers();

  const diodeRight = (): boolean => sameNet(lab, 'V1.K', 'K1.A1') && sameNet(lab, 'V1.A', 'K1.A2');
  const diodeReversed = (): boolean => sameNet(lab, 'V1.A', 'K1.A1') && sameNet(lab, 'V1.K', 'K1.A2');

  function record(volts: number, withDiode: boolean): void {
    const i0 = volts / K1_COIL.ohms;
    const v: [number, number][] = [[T0, volts], [0, volts]];
    const i: [number, number][] = [[T0, i0 * 1000], [0, i0 * 1000]];
    for (let k = 0; k <= 600; k++) {
      const ms = (k / 600) * T1;
      const s = coilTurnOff(K1_COIL, i0, ms / 1000, withDiode);
      v.push([ms, s.volts]);
      i.push([ms, s.amps * 1000]);
    }
    vPlot.setSeries(withDiode ? 1 : 0, v);
    iPlot.setSeries(withDiode ? 1 : 0, i);
    const quarter = decayTime(K1_COIL, i0, 0.25, withDiode) * 1000;
    if (withDiode) {
      msg.say(`有二極體：線圈電壓停在 −0.7 V，電流在線圈與二極體之間繞圈慢慢消失。代價是降到四分之一要 ${quarter.toFixed(1)} ms，繼電器放開得比較慢。`, 'ok');
      ctx.completeTask('add-flyback');
    } else {
      const peak = coilTurnOff(K1_COIL, i0, 0, false).volts;
      msg.say(`沒有二極體：線圈電壓瞬間衝到約 −${Math.abs(peak).toFixed(0)} V，再加上 24 V 電源，全部壓在 Q0 的電晶體上。請裝上 V1，讓電流有路可走。`, 'warn');
    }
  }

  /** Coil voltage at the last solve with K1 pulled in through Q0 (null: it was not). */
  let live: number | null = null;

  lab.onSolved = () => {
    const before = live;
    live = dq.conducting(0) && k1.energized ? voltsAcross(lab, 'K1.A1', 'K1.A2') : null;
    if (dq.fault(0)) {
      msg.say(diodeReversed()
        ? '二極體裝反了：Q0 一打開，電流就從 A 直接衝過二極體到 M，等於短路，模組立刻關掉輸出。把 V1 的兩條線對調，再點「F」復歸。'
        : 'Q0 短路，模組把它關掉了。檢查 V1 的接線，改好後點「F」復歸。', 'warn');
    } else if (live !== null) {
      if (before === null) {
        msg.say(diodeRight()
          ? 'K1 吸合。二極體陰極 K 在 + 側，平常反向，不導通，也不影響線圈。現在關掉 Q0。'
          : 'K1 吸合，線圈裡儲存了磁能。現在關掉 Q0，看線圈電壓。');
      }
    } else if (before !== null && !dq.output(0)) {
      record(before, diodeRight());
    }
  };
  lab.update();

  return {
    destroy() {
      t.clear();
      vPlot.destroy();
      iPlot.destroy();
      lab.destroy();
    },
    solve(taskId) {
      if (taskId !== 'add-flyback') return;
      t.clear();
      dq.resetFaults();
      lab.clearUserWires();
      force(lab, dq, false);
      // First without the diode for comparison, then with it.
      force(lab, dq, true);
      t.later(400, () => force(lab, dq, false));
      t.later(1300, () => {
        msg.say('示範：陰極 K 接 A1（+ 側），陽極 A 接 A2（0 V 側），再把 Q0 打開、關掉。');
        const wired = wireInSteps(lab, t, [['V1.K', 'K1.A1'], ['V1.A', 'K1.A2']]);
        t.later(wired + 300, () => force(lab, dq, true));
        t.later(wired + 1000, () => force(lab, dq, false));
      });
    },
  };
}
