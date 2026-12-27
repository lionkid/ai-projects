/**
 * Scene "interlock" (step 5): conveyor M1 with a forward and a reverse contactor.
 * The learner adds one contact to each rung; `checkInterlock` then tries 500 random button
 * combinations on a fresh controller and reports the first one that closes both contactors.
 */
import type { LessonContext } from '@/types';
import { PlcRuntime, ld, replaceElement } from '@/sim/plc';
import type { LadderProgram } from '@/sim/plc';
import { el, simTitle, taskChecker, type Scene } from '@/ui';
import { LadderView } from '@/ui/ladder';
import { beltView } from './beltView';
import { RANDOM_PRESSES, REV_SLOTS, REV_TAGS, REV_TEMPLATE, checkInterlock, hasEmptySlot } from './logic';
import { demoTimers, indicator, message, pushButton } from './widgets';

export function interlockScene(host: HTMLElement, ctx: LessonContext): Scene {
  const plc = new PlcRuntime({ tags: REV_TAGS, scanMs: 10 });
  let program: LadderProgram = ld(REV_TEMPLATE, { tags: plc.tags });
  plc.load('main', program);
  let result = checkInterlock(program);
  let fwd = false, rev = false, frame = 0;

  simTitle(host, '輸送帶 M1：正轉與反轉', 'Q1・Q2 互鎖');
  const belt = beltView(host, {
    onFrame: tick,
    state: () => (fwd && rev ? { velocity: 0, tag: '⚡ 相間短路', tone: 'danger', fault: true }
      : fwd ? { velocity: 0.5, tag: '正轉 →', tone: 'ok' }
        : rev ? { velocity: -0.5, tag: '← 反轉', tone: 'ok' } : { velocity: 0, tag: '停止' }),
  });
  const panel = el('div', { class: 'l32-panel' });
  host.appendChild(panel);
  const s1 = pushButton(panel, { label: 'S1', caption: '正轉', color: 'green' });
  const s3 = pushButton(panel, { label: 'S3', caption: '反轉', color: 'blue' });
  const s2 = pushButton(panel, { label: 'S2', caption: '停止', color: 'red' });
  panel.appendChild(el('span', { class: 'grow' }));
  const outs = el('span', { class: 'l32-outs' });
  panel.appendChild(outs);
  const q1 = indicator(outs, 'Q1 正轉', 'green');
  const q2 = indicator(outs, 'Q2 反轉', 'blue');

  const view = new LadderView(host, {
    program, tags: plc.tags, trace: plc.lastTrace, editable: 'slots', label: '正反轉程式',
    tagChoices: { contacts: ['Fwd', 'Rev', 'Stop', 'FwdRun', 'RevRun'] },
    onEdit: (p) => use(p, false),
  });
  const verdict = el('div', { class: 'l32-verdict' });
  host.appendChild(el('div', { class: 'l32-verdicts' }, verdict));
  const msg = message(host);

  function use(p: LadderProgram, redraw: boolean): void {
    program = p;
    plc.load('main', p);
    if (redraw) view.setProgram(p);
    result = checkInterlock(p);
    paint();
  }

  function tick(dt: number): void {
    plc.setInput('Fwd', s1.pressed);
    plc.setInput('Rev', s3.pressed);
    plc.setInput('Stop', !s2.pressed);                           // S2 is wired normally closed
    plc.advance(dt * 1000);
    fwd = plc.getOutput('FwdRun') === true;
    rev = plc.getOutput('RevRun') === true;
    view.setTrace(plc.lastTrace);
    if (++frame % 3 === 0) paint();
    check();
  }

  function paint(): void {
    q1.set(fwd);
    q2.set(rev);
    const empty = program.rungs.some((r) => hasEmptySlot(r.in));
    verdict.className = `l32-verdict ${result.ok ? 'ok' : empty ? '' : 'bad'}`.trim();
    verdict.textContent = result.ok
      ? `自動測試：✓ ${RANDOM_PRESSES} 組隨機按鈕組合，Q1 與 Q2 沒有任何一次同時吸合。`
      : empty ? '自動測試：兩個空格都填好之後才會開始。' : `自動測試：✗ ${result.reason}`;
    if (fwd && rev) {
      msg.say('**Q1 與 Q2 同時吸合！** 正轉與反轉的接觸器一起接通，等於把電源的兩相直接短路。按 S2 停止，再檢查空格裡填的條件。', 'danger');
    } else if (empty) {
      msg.say('空格不導通，所以現在按什麼都不會動。每一階都要串上「對方沒有在運轉」這個條件：點空格，選 Tag，再把型式改成常閉。');
    } else if (result.ok) {
      msg.say(fwd || rev
        ? `${fwd ? '正轉' : '反轉'}中。現在按${fwd ? '反轉' : '正轉'}鈕試試：對方的常閉接點是斷開的，另一個接觸器吸不上去。`
        : '互鎖完成。先按 S1 正轉，再按 S3：反轉那一階被 `FwdRun` 的常閉接點擋住。要換方向，得先按 S2 停止。', 'ok');
    } else {
      msg.say('空格都填了，但還不是互鎖。試試先按 S1 再按 S3，看看 Q1 與 Q2 怎麼變化。', 'warn');
    }
  }

  const check = taskChecker(ctx, { 'build-interlock': () => result.ok });
  const demo = demoTimers();
  paint();

  return {
    destroy() {
      demo.cancel();
      belt.destroy();
      view.destroy();
      [s1, s2, s3].forEach((b) => b.destroy());
    },
    solve(taskId) {
      if (taskId !== 'build-interlock') return;
      demo.cancel();
      [s1, s2, s3].forEach((b) => b.set(false));
      use(replaceElement(program, REV_SLOTS[0], { t: 'contact', tag: 'RevRun', mode: 'NC', slot: true }), true);
      demo.later(700, () => use(replaceElement(program, REV_SLOTS[1], { t: 'contact', tag: 'FwdRun', mode: 'NC', slot: true }), true));
      demo.later(1500, () => s1.set(true));              // forward …
      demo.later(1900, () => s1.set(false));
      demo.later(2700, () => s3.set(true));              // … and the reverse button is now ignored
      demo.later(3300, () => s3.set(false));
    },
  };
}
