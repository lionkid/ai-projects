import './lesson.css';
import type { LessonContext } from '@/types';
import { button, clear, deviceIcon, el, simTitle, taskChecker, type Scene } from '@/ui';
import { DEVICES, GROUPS, TICKETS, deviceById } from './devices';
import { StreakQuiz } from './logic';

const NEED_SEEN = 8;

/** Step 1: a wall of device cards, and order slips that ask for one of them. */
export function catalogScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, '設備型錄', '12 種常見設備');
  const seen = new Set<string>();
  let open: string | null = null;
  const quiz = new StreakQuiz(Object.fromEntries(Object.entries(TICKETS).map(([id, t]) => [id, t.answer])));
  let feedback: { text: string; ok: boolean } | null = null;
  const timers: number[] = [];

  const wall = el('div', { class: 'l13-main' });
  const detail = el('div', { class: 'l13-card' });
  const ask = el('div', { class: 'l13-card l13-ask' });
  host.appendChild(el('div', { class: 'l13-cols' }, wall, el('div', { class: 'l13-side' }, ask, detail)));

  const tiles = new Map<string, HTMLButtonElement>();
  for (const g of GROUPS) {
    const grid = el('div', { class: 'l13-wall' });
    for (const d of DEVICES.filter((x) => x.group === g.id)) {
      const t = el('button', { class: 'l13-tile', type: 'button', dataset: { device: d.id }, onClick: () => show(d.id) }, deviceIcon(d.kind, 38), d.name);
      tiles.set(d.id, t);
      grid.appendChild(t);
    }
    wall.append(el('div', { class: 'l13-group' }, g.label), grid);
  }

  const check = taskChecker(ctx, { 'browse-catalog': () => seen.size >= NEED_SEEN && quiz.passed });

  function show(id: string): void {
    open = id;
    seen.add(id);
    if (feedback && !feedback.ok) feedback = null;
    paint();
    check();
  }

  function submit(): void {
    if (!open || quiz.answered) return;
    const d = deviceById(open);
    const r = quiz.submit(open);
    feedback = r.ok
      ? { ok: true, text: `沒錯，就是${d.name}。${r.firstTry ? '' : '這張試了不只一次，不列入連續紀錄。'}` }
      : { ok: false, text: `不是${d.name}：${d.does}` };
    paint();
    check();
  }

  function next(): void {
    quiz.next();
    feedback = null;
    paint();
  }

  function paint(): void {
    for (const [id, t] of tiles) {
      t.classList.toggle('is-open', id === open);
      t.classList.toggle('is-seen', seen.has(id));
      t.setAttribute('aria-pressed', String(id === open));
    }
    clear(detail);
    detail.classList.toggle('is-empty', !open);
    if (open) {
      const d = deviceById(open);
      detail.append(el('h4', {}, d.name), el('dl', {},
        el('dt', {}, '做什麼'), el('dd', {}, d.does),
        el('dt', {}, '接口'), el('dd', {}, d.ports),
        el('dt', {}, '要設定'), el('dd', {}, d.setup),
        el('dt', {}, '常見錯誤'), el('dd', {}, d.mistake)));
    } else {
      detail.append(el('p', {}, '點一張設備卡片，看它做什麼、有哪些接口、要設定什麼。'));
    }
    clear(ask);
    ask.append(
      el('div', { class: 'l13-count' }, `看過 ${seen.size} 種（至少 ${NEED_SEEN}）· 連續認出 ${Math.min(quiz.streak, quiz.need)}／${quiz.need} 張`),
      el('p', {}, el('b', {}, '需求單：'), TICKETS[quiz.current].text));
    const line = el('div', { class: 'fa-inline' });
    if (quiz.answered) button(line, { label: '下一張需求單', variant: 'primary', onClick: next });
    else if (open) button(line, { label: `就是「${deviceById(open).name}」`, variant: 'primary', onClick: submit });
    else line.append(el('span', {}, '先點開你認為符合的設備。'));
    ask.append(line);
    if (feedback) ask.append(el('p', { class: feedback.ok ? 'l13-ok' : 'l13-bad', role: 'status' }, feedback.text));
  }
  paint();

  const stop = (): void => { timers.splice(0).forEach((t) => window.clearTimeout(t)); };
  return {
    destroy: stop,
    solve(taskId) {
      if (taskId !== 'browse-catalog') return;
      stop();
      seen.clear();
      quiz.reset();
      feedback = null;
      let at = 0;
      const later = (ms: number, fn: () => void): void => { at += ms; timers.push(window.setTimeout(fn, at)); };
      for (const d of DEVICES.slice(0, NEED_SEEN)) later(110, () => show(d.id));
      for (let i = 0; i < quiz.need; i++) {
        if (i > 0) later(350, next);
        later(150, () => show(quiz.answer));
        later(200, submit);
      }
    },
  };
}
