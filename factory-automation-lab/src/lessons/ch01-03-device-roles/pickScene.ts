import './lesson.css';
import type { LessonContext } from '@/types';
import { button, clear, el, optionCards, simTitle, taskChecker, type Scene } from '@/ui';
import { NetDiagram } from '@/ui/netDiagram';
import { deviceById } from './devices';
import { StreakQuiz, checkNeeds } from './logic';
import { COMMS, CONTROL, type Bank, type SideNode } from './scenarios';

const W = 440;
const H = 176;

/** Steps 2–3: put a device into the gap and see which requirements it meets. */
function pickScene(root: HTMLElement, ctx: LessonContext, bank: Bank): Scene {
  const host = el('div', { class: 'fa-stack' });
  root.appendChild(host);
  simTitle(host, bank.title, bank.badge);
  const fits = (option: string, scenarioId: string): boolean => {
    const s = bank.scenarios.find((x) => x.id === scenarioId)!;
    return checkNeeds(bank.options.find((o) => o.id === option)!.caps, s.needs).ok;
  };
  const quiz = new StreakQuiz(Object.fromEntries(bank.scenarios.map((s) => [s.id, bank.options.find((o) => fits(o.id, s.id))!.id])));
  const scenario = (): Bank['scenarios'][number] => bank.scenarios.find((s) => s.id === quiz.current)!;
  const timers: number[] = [];

  const ask = el('div', { class: 'l13-card l13-ask' });
  const count = el('div', { class: 'l13-count', role: 'status' });
  const text = el('p');
  ask.append(count, text);
  const needs = el('ul', { class: 'l13-needs' });
  const main = el('div', { class: 'l13-main l13-map' });
  host.append(ask, el('div', { class: 'l13-cols' }, main, el('div', { class: 'l13-side' }, el('div', { class: 'l13-card' }, el('h4', {}, '需求檢查'), needs))));
  const diagram = new NetDiagram(main, { width: W, height: H, minScale: 0.7, maxScale: 1.1, ariaLabel: '需求示意圖：中間的空位要放哪一種設備' });

  const cards = optionCards(host, {
    prompt: '空位要放哪一種設備？',
    minWidth: 130,
    options: bank.options.map((o) => ({ id: o.id, title: deviceById(o.id).name, desc: o.desc, kind: deviceById(o.id).kind })),
    onChange: (id) => choose(id),
  });
  const bar = el('div', { class: 'fa-inline' });
  host.appendChild(bar);
  const nextBtn = button(bar, { label: '下一題', variant: 'primary', onClick: () => { quiz.next(); load(); } });

  const check = taskChecker(ctx, { [bank.taskId]: () => quiz.passed });

  const column = (nodes: SideNode[], x: number): void => nodes.forEach((n, i) => {
    const y = nodes.length === 1 ? 76 : nodes.length === 2 ? 40 + i * 84 : 26 + i * 56;
    const many = nodes.length > 2;
    diagram.addNode({ id: n.id, kind: n.kind, label: n.label, sublabel: n.sublabel, x, y, size: many ? 32 : 42, labelSide: many ? (x < W / 2 ? 'left' : 'right') : 'bottom' });
  });

  function paintCount(): void {
    count.textContent = quiz.passed ? '已通過，可以繼續練習' : `連續答對 ${quiz.streak}／${quiz.need} 題（要一次就選對）`;
    nextBtn.disabled = !quiz.answered;
  }

  /** Show the current question with an empty gap. */
  function load(): void {
    const s = scenario();
    text.textContent = s.text;
    diagram.clear();
    column(s.left, s.left.length > 2 ? 92 : 72);
    column(s.right, W - (s.right.length > 2 ? 92 : 72));
    diagram.addNode({ id: 'gap', kind: 'cabinet', label: '？', x: W / 2, y: 76, size: 48 });
    diagram.setNodeStatus('gap', 'off');
    for (const n of [...s.left, ...s.right]) diagram.addLink({ id: `k-${n.id}`, a: n.id, b: 'gap' });
    cards.clearMarks();
    cards.set(null, { silent: true });
    clear(needs);
    for (const n of s.needs) needs.appendChild(el('li', {}, n.label));
    paintCount();
  }

  function choose(id: string): void {
    const s = scenario();
    const option = bank.options.find((o) => o.id === id)!;
    const { ok, results } = checkNeeds(option.caps, s.needs);
    if (!quiz.answered) quiz.submit(id);
    const d = deviceById(id);
    diagram.updateNode('gap', { kind: d.kind, label: d.name });
    diagram.setNodeStatus('gap', ok ? 'ok' : 'error');
    for (const n of [...s.left, ...s.right]) diagram.setLinkState(`k-${n.id}`, ok ? 'active' : 'down');
    [...needs.children].forEach((li, i) => { li.className = results[i] ? 'is-ok' : 'is-bad'; });
    cards.clearMarks();
    cards.mark(id, ok ? 'ok' : 'bad', s.why[option.id]);
    paintCount();
    check();
  }
  load();

  const stop = (): void => { timers.splice(0).forEach((t) => window.clearTimeout(t)); };
  return {
    destroy() { stop(); diagram.destroy(); },
    solve(taskId) {
      if (taskId !== bank.taskId) return;
      stop();
      quiz.reset();
      load();
      for (let i = 0; i < quiz.need; i++) {
        if (i > 0) timers.push(window.setTimeout(() => { quiz.next(); load(); }, i * 1000 - 100));
        timers.push(window.setTimeout(() => cards.set(quiz.answer), i * 1000 + 200));
      }
    },
  };
}

export const controlScene = (host: HTMLElement, ctx: LessonContext): Scene => pickScene(host, ctx, CONTROL);
export const commsScene = (host: HTMLElement, ctx: LessonContext): Scene => pickScene(host, ctx, COMMS);
