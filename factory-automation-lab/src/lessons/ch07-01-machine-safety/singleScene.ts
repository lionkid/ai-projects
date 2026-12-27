import type { LessonContext } from '@/types';
import { DoModule, EStop, PowerSupply } from '@/sim/electrical';
import { button, controlPanel, row, simTitle, statusPill, type Scene } from '@/ui';
import { WiringLab } from '@/ui/wiringLab';
import { contactorVisual, estopVisual, labMinWidth, messageLine, motorVisual, plcVisual, timers } from './kit';
import { compactContactor, MotorFeed } from './safetyCircuit';

/** Steps 1–2: one E-stop contact, one contactor. Fixed wiring; the learner operates it and breaks it. */
export function singleScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, '單通道：一個接點、一個接觸器', '會失效的做法');
  const lab = new WiringLab(host, { width: 620, height: 330, minWidth: labMinWidth(host, 530), editable: false, hint: false });
  lab.add(new PowerSupply('G1'), { x: 214, y: 8, title: 'G1 電源供應器', side: 'left' });
  const plc = lab.add(new DoModule('PLC1', { channels: 1 }), { x: 60, y: 8, title: 'PLC1 輸出', subtitle: '一般 PLC', visual: plcVisual });
  const s0 = lab.add(new EStop('S0'), { x: 8, y: 156, title: 'S0 急停', subtitle: '只用一個接點', visual: estopVisual });
  const q1 = lab.add(compactContactor('Q1'), { x: 376, y: 110, title: 'Q1', subtitle: '接觸器', visual: contactorVisual });
  const m1 = lab.add(new MotorFeed('M1'), { x: 520, y: 110, title: 'M1 馬達', subtitle: '', visual: motorVisual });
  lab.batch(() => {
    for (const [a, b] of [['G1.L+', 'PLC1.L+'], ['G1.M', 'PLC1.M'], ['PLC1.Q0', 'S0.11'], ['S0.12', 'Q1.A1'], ['G1.M', 'Q1.A2'], ['M1.L1', 'Q1.1'], ['Q1.2', 'M1.U']]) {
      lab.wire(a, b, { fixed: true });
    }
  });

  const panel = controlPanel(host);
  const ops = row(panel);
  button(ops, { label: 'S1 啟動', small: true, variant: 'primary', onClick: () => operate(start) });
  button(ops, { label: 'S2 停止', small: true, onClick: () => operate(() => setRun(false)) });
  const pressBtn = button(ops, { label: '按下急停 S0', small: true, onClick: () => operate(() => { s0.pressed = !s0.pressed; lab.update(); }) });
  const coilPill = statusPill(ops, { text: '' });
  const motorPill = statusPill(ops, { text: '' });
  const faults = row(panel);
  const weldBtn = button(faults, { label: '', small: true, onClick: () => operate(toggleWeld) });
  const say = messageLine(host);
  const t = timers();
  let run = false;
  let demo = false;
  /** The E-stop stopped the motor at least once while everything was healthy. */
  let normalSeen = false;

  function operate(fn: () => void): void { t.clear(); demo = false; fn(); }
  function setRun(on: boolean): void { run = on; plc.setOutput(0, on); lab.update(); }
  function start(): void {
    if (s0.pressed) { say('急停還按著，線圈回路是斷的，按啟動沒有反應。先把急停拉起來。', 'warn'); return; }
    setRun(true);
  }
  function toggleWeld(): void {
    if (!q1.welded && !m1.running) { say('主接點要在通電時才會熔接在一起。先按 S1 讓馬達運轉，再注入故障。', 'warn'); return; }
    q1.welded = !q1.welded;
    lab.update();
  }

  lab.onChange = () => { t.clear(); demo = false; };
  lab.onSolved = () => {
    // The demo program drops its run command as soon as the coil is dead: releasing S0 never restarts.
    if (run && !q1.energized) { setRun(false); return; }
    pressBtn.textContent = s0.pressed ? '拉起急停 S0' : '按下急停 S0';
    weldBtn.textContent = q1.welded ? '更換 Q1（排除故障）' : '⚡ 注入故障：Q1 熔接';
    coilPill.set(q1.energized ? 'Q1 線圈：有電' : 'Q1 線圈：沒電', q1.energized ? 'ok' : 'muted');
    motorPill.set(m1.running ? 'M1：運轉中' : 'M1：停止', m1.running ? (q1.energized ? 'ok' : 'danger') : 'muted');

    const failed = s0.pressed && !q1.energized && m1.running;
    if (failed) ctx.completeTask('find-single-fault');
    if (s0.pressed && !m1.running && !q1.welded) normalSeen = true;
    if (demo) return;
    if (failed) say('急停按下了，線圈也斷電了，馬達卻還在轉：Q1 的主接點黏在一起，拉不開。唯一的接觸器失效，急停就失效了。', 'warn');
    else if (q1.welded && !q1.energized) say('線圈沒電，馬達還在轉。停止鈕也停不下它，因為停止靠的是同一個接觸器。', 'warn');
    else if (q1.welded) say('Q1 的主接點已經熔接。看看 M1：一切正常，沒有任何跡象。現在按下急停試試。', 'warn');
    else if (s0.pressed) say('急停打開線圈回路，Q1 釋放，馬達停止。沒有故障時，這個回路是有效的。', 'ok');
    else if (m1.running) say(normalSeen ? '馬達運轉中。現在可以注入故障，再按一次急停。' : '馬達運轉中。按下急停 S0，看看線圈和馬達。');
    else say('按 S1 啟動馬達，再按下急停 S0（圖上的紅色按鈕，或下方的按鈕）。');
  };
  lab.update();

  return {
    destroy() { t.clear(); lab.destroy(); },
    solve(taskId) {
      if (taskId !== 'find-single-fault') return;
      t.clear();
      demo = true;
      s0.pressed = false;
      q1.welded = false;
      setRun(false);
      say('示範：先啟動馬達，讓 Q1 的主接點在運轉中熔接，再按下急停。');
      t.later(500, start);
      t.later(1300, toggleWeld);
      t.later(2300, () => { demo = false; s0.pressed = true; lab.update(); });
    },
  };
}
