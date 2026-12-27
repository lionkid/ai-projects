/** Learner progress persisted in localStorage. */
interface ProgressState {
  completed: Record<string, true>;
  step: Record<string, number>;
  quiz: Record<string, { correct: number; total: number }>;
  /** lesson id → task id → true */
  tasks: Record<string, Record<string, true>>;
  lastVisited?: string;
}

const KEY = 'falab.progress.v1';
const listeners = new Set<() => void>();
let state: ProgressState = load();

function empty(): ProgressState { return { completed: {}, step: {}, quiz: {}, tasks: {} }; }

function load(): ProgressState {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<ProgressState>;
      return { completed: p.completed ?? {}, step: p.step ?? {}, quiz: p.quiz ?? {}, tasks: p.tasks ?? {}, lastVisited: p.lastVisited };
    }
  } catch { /* ignore */ }
  return empty();
}

function save(): void {
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* ignore */ }
  for (const cb of listeners) cb();
}

export const progress = {
  isCompleted(id: string): boolean { return !!state.completed[id]; },
  setCompleted(id: string, v: boolean): void { if (v) state.completed[id] = true; else delete state.completed[id]; save(); },
  getStep(id: string): number { return state.step[id] ?? 0; },
  setStep(id: string, i: number): void { if (state.step[id] === i) return; state.step[id] = i; save(); },
  recordQuiz(id: string, correct: number, total: number): void { state.quiz[id] = { correct, total }; save(); },
  getQuiz(id: string): { correct: number; total: number } | undefined { return state.quiz[id]; },
  isTaskDone(lessonId: string, taskId: string): boolean { return !!state.tasks[lessonId]?.[taskId]; },
  /** Returns true when the task was newly completed. */
  completeTask(lessonId: string, taskId: string): boolean {
    const t = (state.tasks[lessonId] ??= {});
    if (t[taskId]) return false;
    t[taskId] = true; save();
    return true;
  },
  tasksDone(lessonId: string, taskIds: string[]): number { const t = state.tasks[lessonId]; return t ? taskIds.filter((i) => t[i]).length : 0; },
  resetTasks(lessonId: string): void { delete state.tasks[lessonId]; save(); },
  setLastVisited(id: string): void { if (state.lastVisited === id) return; state.lastVisited = id; save(); },
  get lastVisited(): string | undefined { return state.lastVisited; },
  completedCount(ids: string[]): number { return ids.filter((i) => state.completed[i]).length; },
  reset(): void { state = empty(); save(); },
  /** A plain-JSON copy of everything, for handing over to a reloaded page. */
  snapshot(): unknown { return JSON.parse(JSON.stringify(state)) as unknown; },
  /**
   * Take over a copy made by `snapshot()`. It only fills gaps, so what this browser has stored
   * always wins; it matters where storage is unavailable and a reload would otherwise start empty.
   */
  adopt(copy: unknown): void {
    if (!copy || typeof copy !== 'object') return;
    const c = copy as Partial<ProgressState>;
    const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
    if (isMap(c.completed)) for (const id of Object.keys(c.completed)) if (c.completed[id] === true) state.completed[id] = true;
    if (isMap(c.step)) for (const [id, i] of Object.entries(c.step)) if (Number.isInteger(i) && i >= 0 && !(id in state.step)) state.step[id] = i;
    if (isMap(c.quiz)) for (const [id, q] of Object.entries(c.quiz)) {
      if (!(id in state.quiz) && isMap(q) && Number.isFinite(q.correct) && Number.isFinite(q.total)) state.quiz[id] = { correct: Number(q.correct), total: Number(q.total) };
    }
    if (isMap(c.tasks)) for (const [id, t] of Object.entries(c.tasks)) {
      if (!isMap(t)) continue;
      const mine = (state.tasks[id] ??= {});
      for (const task of Object.keys(t)) if (t[task] === true) mine[task] = true;
    }
    if (!state.lastVisited && typeof c.lastVisited === 'string') state.lastVisited = c.lastVisited;
    save();
  },
  subscribe(cb: () => void): () => void { listeners.add(cb); return () => { listeners.delete(cb); }; },
};
