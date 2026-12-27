/** Lesson page: step-by-step reading pane with verified tasks + simulation pane + quiz. */
import type { Lesson, LessonContext, LessonHandle, QuizQuestion, StepTask, ThemeName } from '@/types';
import { el, clear } from '@/ui/dom';
import { mdElement, renderInline, renderMarkdown } from '@/ui/markdown';
import { chapterInfo } from '@/content/chapters';
import { type LessonEntry, nextLesson, prevLesson } from './registry';
import { progress } from './progress';
import { getTheme, onThemeChange } from './theme';
import { lessonHref } from './router';

export interface LessonPage { destroy(): void }

const KIND_LABEL: Record<string, string> = { concept: '觀念', 'hands-on': '動手做', lab: '排錯實驗' };

export async function renderLesson(outlet: HTMLElement, entry: LessonEntry, token: { cancelled: boolean }): Promise<LessonPage | null> {
  outlet.replaceChildren(el('div', { class: 'loading' }, '載入課程中…'));
  let lesson: Lesson;
  try {
    lesson = await entry.load();
  } catch (e) {
    outlet.replaceChildren(el('div', { class: 'notfound' }, el('h2', {}, '課程載入失敗'), el('pre', {}, String(e))));
    return null;
  }
  if (token.cancelled) return null;
  progress.setLastVisited(entry.dir);
  const { meta } = lesson;
  const lessonId = entry.dir;
  const ch = chapterInfo(meta.chapter);
  const steps = lesson.steps;
  let stepIndex = Math.min(progress.getStep(lessonId), Math.max(0, steps.length - 1));

  const allTasks: StepTask[] = steps.flatMap((s) => s.tasks ?? []);
  const taskIds = allTasks.map((t) => t.id);
  const taskStep = new Map<string, number>();
  steps.forEach((s, i) => (s.tasks ?? []).forEach((t) => {
    if (taskStep.has(t.id)) console.warn(`[falab] lesson "${lessonId}": duplicate task id "${t.id}"`);
    taskStep.set(t.id, i);
  }));

  // ---- header
  const taskBadge = el('span', { class: 'badge', title: '已完成的動手做任務' });
  const head = el('div', { class: 'lesson-head' },
    el('div', { class: 'eyebrow' },
      el('span', { class: 'badge' }, `Ch ${meta.chapter} · ${ch.title}`),
      meta.kind ? el('span', { class: `badge kind-${meta.kind}` }, KIND_LABEL[meta.kind] ?? meta.kind) : null,
      meta.estMinutes ? el('span', { class: 'badge' }, `約 ${meta.estMinutes} 分鐘`) : null,
      allTasks.length ? taskBadge : null,
      ...(meta.tags ?? []).map((t) => el('span', { class: 'badge accent' }, t))),
    el('h1', {}, meta.title),
    el('p', { class: 'summary' }, meta.summary),
    meta.refs ? el('p', { class: 'refs' }, el('span', { class: 'refs-label' }, '延伸閱讀關鍵字'), meta.refs) : null);

  // ---- stepper
  const bar = el('div', { class: 'stepper-bar' });
  const stepTitle = el('h2');
  const stepBody = el('div');
  const taskBox = el('div', { class: 'task-box' });
  const prevBtn = el('button', { class: 'btn', type: 'button' }, '← 上一步');
  const nextBtn = el('button', { class: 'btn primary', type: 'button' }, '下一步 →');
  const stepper = el('div', { class: 'card stepper' }, bar, stepTitle, stepBody, taskBox,
    el('div', { class: 'stepper-nav' }, prevBtn, el('span', { class: 'kbd-hint' }, '鍵盤 ← → 可切換步驟'), nextBtn));

  // ---- sim pane
  const hint = el('div', { class: 'sim-hint' });
  const toast = el('div', { class: 'sim-toast', role: 'status', 'aria-live': 'polite' });
  const resetSimBtn = el('button', { class: 'btn small ghost sim-reset', type: 'button', title: '把模擬恢復到這一步的初始狀態（不會清除已完成的任務）' }, '⟲ 重置模擬');
  let host = el('div', { class: 'sim-host' });
  const simCard = el('div', { class: 'card sim-card' }, el('div', { class: 'sim-bar' }, hint, resetSimBtn), toast, host);
  const simPane = el('div', { class: 'sim-pane' }, simCard);

  // ---- quiz
  let quizDone = !lesson.quiz?.length || !!progress.getQuiz(lessonId);
  const quizEl = lesson.quiz?.length ? renderQuiz(lessonId, lesson.quiz, () => { quizDone = true; maybeAutoComplete(); }) : null;

  // ---- footer
  const prev = prevLesson(lessonId);
  const next = nextLesson(lessonId);
  const doneBox = el('input', { type: 'checkbox' });
  doneBox.checked = progress.isCompleted(lessonId);
  doneBox.addEventListener('change', () => progress.setCompleted(lessonId, doneBox.checked));
  const redoBtn = allTasks.length
    ? el('button', { class: 'btn small ghost', type: 'button', title: '清除本課的任務紀錄並重置模擬' }, '重做本課任務')
    : null;
  const foot = el('div', { class: 'lesson-foot' },
    prev ? el('a', { class: 'btn', href: lessonHref(prev.dir) }, `← ${prev.meta.title}`) : el('a', { class: 'btn', href: '#/' }, '← 課程地圖'),
    el('span', { class: 'spacer' }),
    redoBtn,
    el('label', { class: 'complete-toggle' }, doneBox, '標記為完成'),
    el('span', { class: 'spacer' }),
    next ? el('a', { class: 'btn primary', href: lessonHref(next.dir) }, `${next.meta.title} →`) : el('a', { class: 'btn primary', href: '#/' }, '回到課程地圖'));

  const page = el('div', { class: 'lesson-page', dataset: { lesson: lessonId } }, head,
    el('div', { class: 'lesson-grid' }, el('div', { class: 'reading-pane' }, stepper, quizEl, foot), simPane));
  outlet.replaceChildren(page);

  // ---- tasks
  function paintTaskBadge(): void {
    const n = progress.tasksDone(lessonId, taskIds);
    taskBadge.textContent = `任務 ${n} / ${taskIds.length}`;
    taskBadge.classList.toggle('ok', n === taskIds.length);
  }
  function maybeAutoComplete(): void {
    if (!allTasks.length && !lesson.quiz?.length) return;
    if (quizDone && progress.tasksDone(lessonId, taskIds) === taskIds.length && !progress.isCompleted(lessonId)) {
      progress.setCompleted(lessonId, true);
      doneBox.checked = true;
    }
  }
  let toastTimer = 0;
  function showToast(text: string): void {
    toast.innerHTML = `<span class="tick">✓</span> ${renderInline(text)}`;
    toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toast.classList.remove('show'), 3200);
  }
  function completeTask(id: string): void {
    const si = taskStep.get(id);
    if (si === undefined) { console.warn(`[falab] lesson "${lessonId}": completeTask("${id}") is not declared in any step`); return; }
    if (!progress.completeTask(lessonId, id)) return;
    const t = allTasks.find((x) => x.id === id)!;
    showToast(`任務完成：${t.text}`);
    paintTaskBadge();
    paintDots();
    if (si === stepIndex) paintTasks();
    maybeAutoComplete();
  }
  function paintTasks(): void {
    const tasks = steps[stepIndex].tasks ?? [];
    clear(taskBox);
    if (!tasks.length) { taskBox.style.display = 'none'; return; }
    taskBox.style.display = '';
    taskBox.appendChild(el('div', { class: 'task-head' }, '動手做', el('span', { class: 'muted' }, '　在右側模擬中完成，系統會自動檢查')));
    for (const t of tasks) {
      const done = progress.isTaskDone(lessonId, t.id);
      const hintEl = t.hint ? el('div', { class: 'task-hint md', style: { display: 'none' }, html: renderMarkdown(t.hint) }) : null;
      const hintBtn = hintEl ? el('button', { class: 'btn small ghost', type: 'button', onClick: () => { hintEl.style.display = hintEl.style.display === 'none' ? '' : 'none'; } }, '提示') : null;
      const solveBtn = handle?.solveTask
        ? el('button', { class: 'btn small ghost task-solve', type: 'button', title: '讓模擬示範這個任務的做法', onClick: () => solve(t.id) }, '看解答')
        : null;
      taskBox.appendChild(el('div', { class: `task-item ${done ? 'done' : ''}`, dataset: { task: t.id } },
        el('span', { class: 'task-check', 'aria-hidden': 'true' }, done ? '✓' : ''),
        el('div', { class: 'task-main' }, el('span', { class: 'task-text', html: renderInline(t.text) }), hintEl),
        el('span', { class: 'task-actions' }, hintBtn, solveBtn)));
    }
  }
  async function solve(id: string): Promise<void> {
    try { await handle?.solveTask?.(id); } catch (e) { console.error(e); }
  }

  // ---- mount simulation
  let handle: LessonHandle | null = null;
  const themeSubs = new Set<() => void>();
  function mountSim(): void {
    try {
      const ctx: LessonContext = {
        theme: getTheme(),
        onThemeChange: (cb: (t: ThemeName) => void) => { const u = onThemeChange(cb); themeSubs.add(u); return () => { themeSubs.delete(u); u(); }; },
        // Live value: a scene that is rebuilt later (theme change, reset) must see the step shown now.
        get currentStep() { return stepIndex; },
        completeTask,
        isTaskDone: (id: string) => progress.isTaskDone(lessonId, id),
      };
      handle = lesson.mount(host, ctx);
    } catch (e) {
      console.error(e);
      host.classList.add('error');
      host.textContent = `模擬初始化失敗：${e instanceof Error ? e.stack ?? e.message : String(e)}`;
    }
  }
  function unmountSim(): void {
    for (const u of themeSubs) u();
    themeSubs.clear();
    try { handle?.destroy(); } catch (e) { console.error(e); }
    handle = null;
  }
  function remountSim(): void {
    unmountSim();
    const fresh = el('div', { class: 'sim-host' });
    host.replaceWith(fresh);
    host = fresh;
    mountSim();
    try { handle?.onStep?.(stepIndex); } catch (e) { console.error(e); }
    paintTasks();
  }
  mountSim();
  resetSimBtn.addEventListener('click', remountSim);
  redoBtn?.addEventListener('click', () => { progress.resetTasks(lessonId); paintTaskBadge(); paintDots(); remountSim(); });

  function paintDots(): void {
    clear(bar);
    steps.forEach((s, k) => {
      const ids = (s.tasks ?? []).map((t) => t.id);
      const tasksDone = ids.length > 0 && progress.tasksDone(lessonId, ids) === ids.length;
      const dot = el('button', {
        class: `dot ${k < stepIndex ? 'done' : ''} ${k === stepIndex ? 'current' : ''} ${ids.length ? 'has-tasks' : ''} ${tasksDone ? 'tasks-done' : ''}`,
        type: 'button', title: s.title, onClick: () => showStep(k),
      });
      bar.appendChild(dot);
    });
    bar.appendChild(el('span', { class: 'count' }, `步驟 ${stepIndex + 1} / ${steps.length}`));
  }

  function showStep(i: number, opts: { scroll?: boolean } = {}): void {
    stepIndex = Math.max(0, Math.min(steps.length - 1, i));
    progress.setStep(lessonId, stepIndex);
    paintDots();
    const s = steps[stepIndex];
    stepTitle.textContent = s.title;
    stepBody.replaceChildren(mdElement(s.md));
    hint.innerHTML = s.simHint ? renderInline(s.simHint) : '';
    prevBtn.disabled = stepIndex === 0;
    nextBtn.textContent = stepIndex === steps.length - 1 ? (quizEl ? '前往自我檢測 ↓' : '完成 ✓') : '下一步 →';
    try { handle?.onStep?.(stepIndex); } catch (e) { console.error(e); }
    paintTasks();
    if (opts.scroll) stepper.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  prevBtn.addEventListener('click', () => showStep(stepIndex - 1, { scroll: true }));
  nextBtn.addEventListener('click', () => {
    if (stepIndex === steps.length - 1) {
      if (quizEl) quizEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
      else { progress.setCompleted(lessonId, true); doneBox.checked = true; }
    } else showStep(stepIndex + 1, { scroll: true });
  });
  const onKey = (ev: KeyboardEvent) => {
    if (ev.altKey || ev.ctrlKey || ev.metaKey) return;
    const t = ev.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA' || t.isContentEditable || t.closest?.('.sim-host'))) return;
    if (ev.key === 'ArrowRight') { showStep(stepIndex + 1); ev.preventDefault(); }
    else if (ev.key === 'ArrowLeft') { showStep(stepIndex - 1); ev.preventDefault(); }
  };
  window.addEventListener('keydown', onKey);
  paintTaskBadge();
  showStep(stepIndex);
  page.dataset.lessonReady = lessonId;

  return {
    destroy() {
      window.removeEventListener('keydown', onKey);
      clearTimeout(toastTimer);
      unmountSim();
    },
  };
}

function renderQuiz(lessonId: string, questions: QuizQuestion[], onAllAnswered: () => void): HTMLElement {
  const answered: (boolean | null)[] = questions.map(() => null);
  const score = el('div', { class: 'quiz-score' });
  const update = () => {
    const done = answered.filter((a) => a !== null).length;
    const correct = answered.filter((a) => a === true).length;
    score.textContent = done ? `目前：${correct} / ${questions.length} 題正確${done < questions.length ? `（已作答 ${done} 題）` : ''}` : '';
    if (done === questions.length) { progress.recordQuiz(lessonId, correct, questions.length); onAllAnswered(); }
  };
  const letters = 'ABCDE';
  const qs = questions.map((q, qi) => {
    const explain = el('div', { class: 'quiz-explain', style: { display: 'none' } });
    const opts = el('div', { class: 'quiz-opts' });
    const buttons: HTMLButtonElement[] = q.options.map((o, oi) => {
      const b = el('button', { class: 'quiz-opt', type: 'button' }, el('span', { class: 'letter' }, letters[oi]), el('span', { html: renderInline(o) }));
      b.addEventListener('click', () => {
        if (answered[qi] !== null) return;
        const ok = oi === q.answer;
        answered[qi] = ok;
        buttons.forEach((bb, k) => { bb.disabled = true; if (k === q.answer) bb.classList.add('correct'); else if (k === oi) bb.classList.add('wrong'); });
        explain.style.display = '';
        explain.className = `quiz-explain md ${ok ? 'ok' : 'bad'}`;
        explain.innerHTML = `<b>${ok ? '答對了！' : `不對，正確答案是 ${letters[q.answer]}。`}</b> ${renderMarkdown(q.explanation)}`;
        update();
      });
      return b;
    });
    buttons.forEach((b) => opts.appendChild(b));
    return el('div', { class: 'quiz-q' },
      el('div', { class: 'md' }, el('span', { class: 'qnum' }, `Q${qi + 1}.`), el('span', { html: renderInline(q.question) })),
      opts, explain);
  });
  const reset = el('button', { class: 'btn small ghost', type: 'button', onClick: () => { wrap.replaceWith(renderQuiz(lessonId, questions, onAllAnswered)); } }, '重新作答');
  const wrap = el('section', { class: 'card quiz' }, el('h2', {}, '自我檢測'), ...qs, score, el('div', { style: { marginTop: '0.6rem' } }, reset));
  return wrap;
}
