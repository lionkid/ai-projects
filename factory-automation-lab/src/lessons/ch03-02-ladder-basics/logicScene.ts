/**
 * Scene "logic" (steps 1–2).
 *  Board A: one bit seen through a normally-open and a normally-closed contact (read-only).
 *  Board B: the learner completes a series rung (AND) and a parallel rung (OR) and tries them out.
 * Both boards run a real `PlcRuntime`; the scene shows the one that belongs to the step.
 */
import type { LessonContext } from '@/types';
import { PlcRuntime, ld, replaceElement } from '@/sim/plc';
import type { LadderProgram } from '@/sim/plc';
import { createLoop, el, simTitle, taskChecker, type Scene } from '@/ui';
import { LadderView } from '@/ui/ladder';
import { CONTACT_PROGRAM, CONTACT_TAGS, GATE_SLOTS, GATE_TAGS, GATE_TEMPLATE, checkAnd, checkOr } from './logic';
import type { BehaviourCheck } from './logic';
import { demoTimers, indicator, message, pushButton } from './widgets';
import type { PushButton } from './widgets';

export function logicScene(host: HTMLElement, ctx: LessonContext): Scene {
  // ---------------------------------------------------------------- board A: NO and NC contacts
  const boardA = el('div');
  host.appendChild(boardA);
  simTitle(boardA, '同一個位元，兩種接點', '常開／常閉');
  const plcA = new PlcRuntime({ tags: CONTACT_TAGS, scanMs: 10 });
  const progA = ld(CONTACT_PROGRAM, { tags: plcA.tags });
  plcA.load('main', progA);
  plcA.scan();
  const panelA = el('div', { class: 'l32-panel' });
  boardA.appendChild(panelA);
  const s1 = pushButton(panelA, { label: 'S1', caption: '按鈕', latching: true, onChange: (p) => plcA.setInput('Start', p) });
  panelA.appendChild(el('span', { class: 'grow' }));
  const outsA = el('span', { class: 'l32-outs' });
  panelA.appendChild(outsA);
  const h1 = indicator(outsA, 'H1 綠燈', 'green');
  const h3 = indicator(outsA, 'H3 黃燈', 'amber');
  const viewA = new LadderView(boardA, {
    program: progA, tags: plcA.tags, trace: plcA.lastTrace, editable: false, label: '常開與常閉接點',
    onToggleTag: (tag) => { if (tag === 'Start') s1.set(!s1.pressed); },
  });
  const rows = [0, 1].map((bit) => el('tr', {},
    el('td', { class: 'mono' }, `Start = ${bit}`),
    el('td', {}, bit ? '導通' : '不導通'),
    el('td', {}, bit ? '不導通' : '導通')));
  boardA.appendChild(el('table', { class: 'l32-truth' },
    el('tr', {}, el('th', {}, '位元'), el('th', {}, '常開接點 ┤ ├'), el('th', {}, '常閉接點 ┤/├')), ...rows));
  const msgA = message(boardA);

  // ---------------------------------------------------------------- board B: AND and OR
  const boardB = el('div');
  host.appendChild(boardB);
  simTitle(boardB, '串聯是 AND，並聯是 OR', '填空');
  const plcB = new PlcRuntime({ tags: GATE_TAGS, scanMs: 10 });
  let progB: LadderProgram = ld(GATE_TEMPLATE, { tags: plcB.tags });
  plcB.load('main', progB);
  plcB.scan();
  let andOk: BehaviourCheck = checkAnd(progB), orOk: BehaviourCheck = checkOr(progB);

  const panelB = el('div', { class: 'l32-panel' });
  boardB.appendChild(panelB);
  const group = (title: string): HTMLDivElement => {
    const g = el('div', { class: 'l32-group' }, el('span', { class: 'ttl' }, title));
    panelB.appendChild(g);
    return g;
  };
  const gPress = group('沖床');
  const gCall = group('呼叫');
  const btn: Record<string, PushButton> = {
    LeftBtn: pushButton(gPress, { label: '左', caption: '左手按鈕', color: 'blue', latching: true, onChange: (p) => plcB.setInput('LeftBtn', p) }),
    RightBtn: pushButton(gPress, { label: '右', caption: '右手按鈕', color: 'blue', latching: true, onChange: (p) => plcB.setInput('RightBtn', p) }),
    CallA: pushButton(gCall, { label: 'A', caption: '呼叫鈕 A', color: 'amber', latching: true, onChange: (p) => plcB.setInput('CallA', p) }),
    CallB: pushButton(gCall, { label: 'B', caption: '呼叫鈕 B', color: 'amber', latching: true, onChange: (p) => plcB.setInput('CallB', p) }),
  };
  const press = indicator(gPress, '沖壓缸', 'green');
  const callLamp = indicator(gCall, '呼叫燈', 'amber');
  const viewB = new LadderView(boardB, {
    program: progB, tags: plcB.tags, trace: plcB.lastTrace, editable: 'slots', label: 'AND 與 OR 的練習',
    tagChoices: { contacts: ['LeftBtn', 'RightBtn', 'CallA', 'CallB'] },
    onToggleTag: (tag) => { const b = btn[tag]; if (b) b.set(!b.pressed); },
    onEdit: (p) => useB(p, false),
  });
  const vAnd = el('div', { class: 'l32-verdict' });
  const vOr = el('div', { class: 'l32-verdict' });
  boardB.appendChild(el('div', { class: 'l32-verdicts' }, vAnd, vOr));

  function useB(p: LadderProgram, redraw: boolean): void {
    progB = p;
    plcB.load('main', p);
    if (redraw) viewB.setProgram(p);
    andOk = checkAnd(p);
    orOk = checkOr(p);
    paint();
  }
  const setSlot = (id: string, tag: string): void => useB(replaceElement(progB, id, { t: 'contact', tag, mode: 'NO', slot: true }), true);

  const verdict = (node: HTMLElement, name: string, c: BehaviourCheck, next: string): void => {
    const empty = c.reason.startsWith('還有空格');
    node.className = `l32-verdict ${c.ok ? 'ok' : empty ? '' : 'bad'}`.trim();
    const text = c.ok ? `${name}：✓ 邏輯正確。${next}` : empty ? `${name}：${c.reason}點一下空格選 Tag。` : `${name}：✗ ${c.reason}`;
    if (node.textContent !== text) node.textContent = text;
  };

  function paint(): void {
    // board A
    const start = plcA.getInput('Start') === true;
    viewA.setTrace(plcA.lastTrace);
    h1.set(plcA.getOutput('RunLamp') === true);
    h3.set(plcA.getOutput('IdleLamp') === true);
    rows[0].classList.toggle('now', !start);
    rows[1].classList.toggle('now', start);
    msgA.say(start
      ? 'S1 按著，`Start` 是 **1**：常開接點導通，綠燈亮；常閉接點斷開，黃燈熄。'
      : 'S1 放開，`Start` 是 **0**：常開接點不導通；常閉接點反而導通，所以黃燈亮。點一下 S1。');
    // board B
    viewB.setTrace(plcB.lastTrace);
    press.set(plcB.getOutput('Press') === true);
    callLamp.set(plcB.getOutput('CallLamp') === true);
    verdict(vAnd, '第 1 階（雙手啟動）', andOk, '把左、右兩顆按鈕都按住，沖壓缸才會動作。');
    verdict(vOr, '第 2 階（呼叫燈）', orOk, '只按住其中一顆呼叫鈕，燈就會亮。');
  }

  const check = taskChecker(ctx, {
    'build-and': () => andOk.ok && plcB.getOutput('Press') === true,
    'build-or': () => orOk.ok && plcB.getOutput('CallLamp') === true && btn.CallA.pressed !== btn.CallB.pressed,
  });

  const loop = createLoop((dt) => {
    plcA.advance(dt * 1000);
    plcB.advance(dt * 1000);
    paint();
    check();
  });
  const demo = demoTimers();
  paint();
  loop.start();

  return {
    destroy() {
      demo.cancel();
      loop.stop();
      viewA.destroy();
      viewB.destroy();
      s1.destroy();
      Object.values(btn).forEach((b) => b.destroy());
    },
    onStep(i) {
      demo.cancel();
      boardA.style.display = i === 0 ? '' : 'none';
      boardB.style.display = i === 0 ? 'none' : '';
      (i === 0 ? viewA : viewB).refresh();
    },
    solve(taskId) {
      demo.cancel();
      if (taskId === 'build-and') {
        btn.LeftBtn.set(false);
        btn.RightBtn.set(false);
        setSlot(GATE_SLOTS.and[0], 'LeftBtn');
        demo.later(600, () => setSlot(GATE_SLOTS.and[1], 'RightBtn'));
        demo.later(1200, () => btn.LeftBtn.set(true));
        demo.later(1800, () => btn.RightBtn.set(true));
      } else if (taskId === 'build-or') {
        btn.CallA.set(false);
        btn.CallB.set(false);
        setSlot(GATE_SLOTS.or[0], 'CallA');
        demo.later(600, () => setSlot(GATE_SLOTS.or[1], 'CallB'));
        demo.later(1200, () => btn.CallA.set(true));
      }
    },
  };
}
