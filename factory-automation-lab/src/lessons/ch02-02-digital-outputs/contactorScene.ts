import type { LessonContext } from '@/types';
import { DiModule, DoModule, PowerSupply } from '@/sim/electrical';
import { controlPanel, row, select, simTitle, statusPill, type Scene } from '@/ui';
import { WiringLab } from '@/ui/wiringLab';
import { feedbackState, JammableContactor, type FeedbackState } from './logic';
import { force, messageLine, sameNet, timers, underBench, wireInSteps, type Pair } from './kit';

type Fault = 'none' | 'jammed' | 'welded';
const ANSWER: Pair[] = [['G1.L+', 'Q1.13'], ['Q1.14', 'DI.I0']];
const PLC: Record<FeedbackState, readonly [string, 'ok' | 'muted' | 'danger']> = {
  stopped: ['程式判斷：停止', 'muted'],
  running: ['程式判斷：運轉中', 'ok'],
  'no-feedback': ['程式判斷：有命令、沒回授', 'danger'],
  'still-closed': ['程式判斷：沒命令、有回授', 'danger'],
};

/** Steps 5–7: Q0 drives contactor Q1; its auxiliary contact 13–14 reports back to I0. */
export function contactorScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, '接觸器 Q1 與回授', '命令不等於結果');
  const lab = new WiringLab(host, { width: 556, height: 306, minWidth: 417, multimeter: true });
  lab.add(new PowerSupply('G1'), { x: 26, y: 192, title: 'G1 電源供應器' });
  const dq = lab.add(new DoModule('DQ', { channels: 1 }), { x: 22, y: 8, title: 'PLC 輸出' });
  const q1 = lab.add(new JammableContactor('Q1'), { x: 214, y: 24, title: 'Q1 主接觸器' });
  const di = lab.add(new DiModule('DI', { channels: 1, type: 'sink' }), { x: 414, y: 180, title: 'PLC 輸入' });
  lab.batch(() => {
    lab.wire('G1.L+', 'DQ.L+', { fixed: true });
    lab.wire('G1.M', 'DQ.M', { fixed: true });
    lab.wire('DQ.Q0', 'Q1.A1', { fixed: true });
    lab.wire('Q1.A2', 'DI.COM', { fixed: true });
    lab.wire('DI.COM', 'G1.M', { fixed: true });
  });

  const box = underBench(lab);
  const strip = row(controlPanel(box));
  const motor = statusPill(strip, { text: 'M1 主回路：斷開', tone: 'muted', title: '接觸器的三個主接點 1–2、3–4、5–6' });
  const plc = statusPill(strip, { text: PLC.stopped[0], tone: 'muted', title: '比較命令 Q0 與回授 I0' });
  const faultSel = select<Fault>(strip, {
    label: '注入故障',
    options: [
      { value: 'none', label: '正常' },
      { value: 'jammed', label: '卡住接觸器（吸不下去）' },
      { value: 'welded', label: '主接點熔接（放不開）' },
    ],
    value: 'none',
    onChange: (v) => setFault(v),
  });
  const msg = messageLine(box, '線圈已經接好，強制 Q0 就會吸合。把常開輔助接點 13–14 接回來：L+ → 13，14 → I0。');
  const t = timers();

  function setFault(f: Fault): void {
    q1.jammed = f === 'jammed';
    q1.welded = f === 'welded';
    lab.update();
  }

  const mainPoleUsed = (): boolean => ['1', '2', '3', '4', '5', '6'].some((p) => sameNet(lab, `Q1.${p}`, 'DI.I0') || sameNet(lab, `Q1.${p}`, 'G1.L+'));
  /** I0 follows the contacts, not the command: on when pulled in, off when released, off when jammed. */
  const feedbackWorks = (): boolean => {
    const reads = (on: boolean, jammed: boolean): boolean => lab.whatIf(
      () => { dq.resetFaults(); dq.setOutput(0, on); q1.welded = false; q1.jammed = jammed; },
      () => di.channelOn(0),
    );
    return !mainPoleUsed() && reads(true, false) && !reads(false, false) && !reads(true, true);
  };

  lab.onSolved = () => {
    const cmd = dq.output(0);
    const fb = di.channelOn(0);
    const state = feedbackState(cmd, fb);
    motor.set(q1.mainsClosed ? 'M1 主回路：接通' : 'M1 主回路：斷開', q1.mainsClosed ? 'ok' : 'muted');
    plc.set(PLC[state][0], PLC[state][1]);
    if (dq.anyFault) {
      msg.say('Q0 短路，模組把它關掉了。檢查剛接上的線，改好後點「F」復歸。', 'warn');
      return;
    }
    const wired = feedbackWorks();
    if (!wired) {
      if (mainPoleUsed()) msg.say('你用到了主接點 1–6。那是給馬達三相主回路用的，不可以混接 24 V 控制訊號；回授請用輔助接點 13–14。', 'warn');
      else if (fb && cmd && sameNet(lab, 'DQ.Q0', 'DI.I0')) msg.say('I0 亮了，但它是直接接到 Q0 的：這只是把命令讀回來，接觸器有沒有吸合完全看不出來。', 'warn');
      else if (fb && !cmd) msg.say('沒有命令，I0 卻亮著：訊號沒有經過常開接點 13–14。21–22 是常閉接點，動作剛好相反。', 'warn');
      else if (cmd && q1.mainsClosed && !fb) msg.say('Q1 吸合了，PLC 卻不知道：I0 沒有訊號。讓 L+ 經過 13–14 接到 I0。', 'warn');
      return;
    }
    if (state === 'running') {
      msg.say(q1.welded
        ? 'Q0 ON、I0 ON，看起來一切正常，但主接點已經熔接在一起了。關掉 Q0，看它放不放得開。'
        : '命令 Q0 ON，回授 I0 也 ON：接觸器真的吸合了。再從選單「卡住接觸器」試試。', q1.welded ? 'info' : 'ok');
      ctx.completeTask('wire-feedback');
    } else if (state === 'no-feedback' && q1.jammed) {
      msg.say('Q0 ON、線圈也有電，但鐵心卡住，主接點沒有閉合，馬達不會轉。只有回授 I0 能讓程式發現這件事並發出警報。', 'ok');
      ctx.completeTask('spot-no-feedback');
    } else if (state === 'still-closed') {
      msg.say('Q0 已經 OFF，I0 還亮著：主接點熔接，馬達停不下來。程式要報警並禁止再啟動；注意鏡像接點 21–22 也保持打開。', 'warn');
    } else if (q1.jammed) {
      msg.say('接觸器已經卡住，但現在沒有命令，看起來一切正常。強制 Q0，故障才會現形。');
    } else if (q1.welded) {
      msg.say('主接點已經熔接。先看 Q0 ON 時一切正常，再把 Q0 關掉。');
    } else {
      msg.say('回授接好了：Q0 OFF、I0 OFF。強制 Q0，看兩邊是否一起變。');
    }
  };
  lab.update();

  return {
    destroy() { t.clear(); lab.destroy(); },
    solve(taskId) {
      if (taskId !== 'wire-feedback' && taskId !== 'spot-no-feedback') return;
      t.clear();
      dq.resetFaults();
      faultSel.set('none');
      setFault('none');
      force(lab, dq, false);
      msg.say('示範：L+ 接輔助接點 13，14 接 I0，然後強制 Q0。');
      const wired = wireInSteps(lab, t, ANSWER);
      if (taskId === 'wire-feedback') {
        t.later(wired + 500, () => force(lab, dq, true));
      } else {
        t.later(wired + 500, () => { faultSel.set('jammed'); setFault('jammed'); });
        t.later(wired + 1300, () => force(lab, dq, true));
      }
    },
  };
}
