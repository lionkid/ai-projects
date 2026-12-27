/**
 * Scene "sr" (steps 6–7): the same conveyor with a Set rung and a Reset rung. Which of the two
 * comes last decides what happens while both buttons are pressed; the learner swaps the rungs.
 */
import type { LessonContext } from '@/types';
import { PlcRuntime, ld, moveRung } from '@/sim/plc';
import type { LadderProgram } from '@/sim/plc';
import { button, controlPanel, el, row, simTitle, taskChecker, type Scene } from '@/ui';
import { LadderView } from '@/ui/ladder';
import { beltView } from './beltView';
import { MOTOR_TAGS, SR_START_WINS, checkStopPriority } from './logic';
import { demoTimers, indicator, message, pushButton } from './widgets';

/** The conveyor must have run this long before both buttons go down, s … */
const RUN_FIRST_S = 0.3;
/** … and stay off this long while both are held, s. */
const BOTH_OFF_S = 0.5;
const BOTH_HOLD_MS = 1500;

export function srScene(host: HTMLElement, ctx: LessonContext): Scene {
  const plc = new PlcRuntime({ tags: MOTOR_TAGS, scanMs: 10 });
  let program: LadderProgram = ld(SR_START_WINS, { tags: plc.tags });
  plc.load('main', program);
  let verdict = checkStopPriority(program);
  let running = false, frame = 0;
  let runS = 0, bothOffS = 0, wasBoth = false, armed = false, sawStopWins = false;

  simTitle(host, 'Set／Reset：寫在後面的優先', '(S)・(R) 線圈');
  const belt = beltView(host, { onFrame: tick, state: () => (running ? { velocity: 0.5, tag: '運轉中', tone: 'ok' } : { velocity: 0, tag: '停止' }) });
  const panel = el('div', { class: 'l32-panel' });
  host.appendChild(panel);
  const s1 = pushButton(panel, { label: 'S1', caption: '啟動', color: 'green' });
  const s2 = pushButton(panel, { label: 'S2', caption: '停止', color: 'red' });
  panel.appendChild(el('span', { class: 'grow' }));
  const outs = el('span', { class: 'l32-outs' });
  panel.appendChild(outs);
  const q1 = indicator(outs, 'Q1 接觸器', 'green');

  const hold = demoTimers();
  const pressBoth = (): void => {
    hold.cancel();
    s1.set(true);
    s2.set(true);
    hold.later(BOTH_HOLD_MS, () => { s1.set(false); s2.set(false); });
  };
  const ctl = controlPanel(host);
  const r = row(ctl);
  button(r, { label: '✋ 同時按住 S1＋S2', title: '兩顆按鈕一起按住 1.5 秒（滑鼠一次只能按一顆）', onClick: pressBoth });
  button(r, { label: '⇅ 對調兩階', variant: 'primary', title: '交換兩階的執行順序', onClick: () => swap() });

  const view = new LadderView(host, { program, tags: plc.tags, trace: plc.lastTrace, editable: false, label: 'Set／Reset 程式' });
  const verdictLine = el('div', { class: 'l32-verdict' });
  host.appendChild(el('div', { class: 'l32-verdicts' }, verdictLine));
  const msg = message(host);

  function swap(): void {
    program = moveRung(program, 0, 1);
    plc.load('main', program);
    view.setProgram(program);
    verdict = checkStopPriority(program);
    armed = false; sawStopWins = false; bothOffS = 0;
    paint();
  }

  function tick(dt: number): void {
    plc.setInput('Start', s1.pressed);
    plc.setInput('Stop', !s2.pressed);                           // S2 is wired normally closed
    plc.advance(dt * 1000);
    running = plc.getOutput('ConveyorRun') === true;
    const both = s1.pressed && s2.pressed;
    if (both && !wasBoth) armed = runS >= RUN_FIRST_S;            // it was running when both went down
    if (both) {
      bothOffS = running ? 0 : bothOffS + dt;
      if (armed && bothOffS >= BOTH_OFF_S) sawStopWins = true;
    } else bothOffS = 0;
    wasBoth = both;
    runS = running ? runS + dt : 0;
    view.setTrace(plc.lastTrace);
    if (++frame % 3 === 0) paint();
    check();
  }

  function paint(): void {
    q1.set(running);
    const last = program.rungs[program.rungs.length - 1].out.some((o) => o.t === 'coil' && o.mode === 'reset') ? 'R' : 'S';
    verdictLine.className = `l32-verdict ${verdict.ok ? 'ok' : 'bad'}`;
    verdictLine.textContent = verdict.ok ? '檢查：✓ 兩顆同時按著時停止優先。' : `檢查：✗ ${verdict.reason}`;
    if (s1.pressed && s2.pressed) {
      if (running) msg.say('S1、S2 同時按著，輸送帶**照樣運轉**：第 1 階把 `ConveyorRun` 復歸成 0，第 2 階又把它設定成 1。寫在後面的贏，停止鈕等於失效。', 'danger');
      else msg.say('S1、S2 同時按著，輸送帶**停止**：`(S)` 先執行，`(R)` 後執行，最後寫進去的是 0。停止優先。', 'ok');
    } else if (last === 'S') {
      msg.say('現在 `(S)` 在最後一階。先按 S1 啟動輸送帶，再按「✋ 同時按住 S1＋S2」，看看停止鈕還有沒有用。');
    } else {
      msg.say('現在 `(R)` 在最後一階。先按 S1 啟動輸送帶，再按「✋ 同時按住 S1＋S2」驗證停止優先。', 'ok');
    }
  }

  const check = taskChecker(ctx, { 'sr-priority': () => sawStopWins && verdict.ok });
  const demo = demoTimers();
  paint();

  return {
    destroy() {
      demo.cancel();
      hold.cancel();
      belt.destroy();
      view.destroy();
      s1.destroy();
      s2.destroy();
    },
    solve(taskId) {
      if (taskId !== 'sr-priority') return;
      demo.cancel();
      hold.cancel();
      s1.set(false);
      s2.set(false);
      if (!verdict.ok) swap();
      demo.later(600, () => s1.set(true));
      demo.later(1000, () => s1.set(false));
      demo.later(1800, pressBoth);                        // running, then both: the Reset rung has the last word
    },
  };
}
