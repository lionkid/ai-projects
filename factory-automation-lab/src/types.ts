/**
 * Core contracts shared by the app shell, the UI toolkit and every lesson.
 *
 * A lesson lives in its own directory under `src/lessons/<id>/` and consists of:
 *   - `meta.ts`  : exports `meta: LessonMeta` (light, loaded eagerly for navigation)
 *   - `index.ts` : default-exports a `Lesson` (heavy, loaded lazily when opened)
 * The registry discovers lessons automatically via `import.meta.glob`, so adding a
 * lesson never requires editing a shared file.
 */

export type ThemeName = 'light' | 'dark';

/** How a lesson is mostly spent: reading a concept, doing wiring/configuration, or hunting faults. */
export type LessonKind = 'concept' | 'hands-on' | 'lab';

export interface LessonMeta {
  /** Must equal the directory name, e.g. `ch04-03-modbus-rtu`. */
  id: string;
  /** Chapter number this lesson belongs to (0..7). */
  chapter: number;
  /** 1-based ordering inside the chapter. */
  order: number;
  /** Title shown in navigation (zh-TW; keep key English terms). */
  title: string;
  /**
   * Standards and search keywords for further study, e.g. `IEC 61131-3` or
   * `Modbus Application Protocol V1.1b3`. Shown as a badge on the lesson page.
   */
  refs: string;
  /** One or two sentences describing what the learner will be able to do. */
  summary: string;
  /** Rough time budget in minutes. */
  estMinutes?: number;
  /** Free-form tags such as 'RS-485', 'PLC'. */
  tags?: string[];
  kind?: LessonKind;
}

export interface QuizQuestion {
  /** Markdown + LaTeX ($...$ inline, $$...$$ display). */
  question: string;
  /** Markdown; 2–5 options. */
  options: string[];
  /** Index into `options`. */
  answer: number;
  /** Markdown shown after the learner answers. */
  explanation: string;
}

/**
 * A hands-on goal that the simulation verifies. The lesson calls `ctx.completeTask(id)` when
 * the learner reaches the goal; the reading pane then ticks it off and remembers it.
 */
export interface StepTask {
  /** Unique within the lesson, kebab-case, e.g. `wire-pnp-sensor`. */
  id: string;
  /** Inline markdown describing the observable goal, e.g. `讓 **I0.0** 在金屬靠近時亮起`. */
  text: string;
  /** Optional extra nudge revealed on demand (markdown). */
  hint?: string;
}

export interface LessonStep {
  /** Short step title, e.g. `PNP 感測器配 Sink 輸入`. */
  title: string;
  /** Markdown + LaTeX. `[[term]]` links a glossary entry. */
  md: string;
  /**
   * Optional one-line instruction displayed above the simulation while this step
   * is active, e.g. `點一下感測器前的金屬塊，觀察 I0.0 的 LED`.
   */
  simHint?: string;
  /** Hands-on goals for this step, verified by the simulation. */
  tasks?: StepTask[];
}

export interface LessonContext {
  /** Current theme at mount time. */
  theme: ThemeName;
  /** Subscribe to theme changes; returns an unsubscribe function. */
  onThemeChange(cb: (theme: ThemeName) => void): () => void;
  /** Index of the step the learner is currently reading (0-based). Always the step shown now, also after mount. */
  readonly currentStep: number;
  /** Mark a task as achieved. Idempotent and cheap: call it whenever the goal condition holds. */
  completeTask(id: string): void;
  /** Whether the task has already been achieved (persisted per browser). */
  isTaskDone(id: string): boolean;
}

export interface LessonHandle {
  /** Tear down timers, animation loops, observers, listeners. */
  destroy(): void;
  /** Called whenever the learner navigates to a different step (0-based). */
  onStep?(index: number): void;
  /**
   * Perform the solution of a task programmatically, starting from whatever state the
   * simulation is in (typically: restore that step's scene, then apply the answer). It must
   * end with the task's goal condition true so the normal detection path calls
   * `ctx.completeTask(id)`. Used by the 「看解答」 button and by the smoke test, which checks
   * that every declared task can be solved this way.
   */
  solveTask?(id: string): void | Promise<void>;
}

export interface Lesson {
  meta: LessonMeta;
  /** Step-by-step narrative shown in the reading pane (4–7 steps recommended). */
  steps: LessonStep[];
  /** Self-check questions shown after the steps. */
  quiz?: QuizQuestion[];
  /**
   * Build the interactive simulation inside `host` (an empty block element that
   * fills the simulation pane). Must be synchronous and idempotent per call.
   */
  mount(host: HTMLElement, ctx: LessonContext): LessonHandle;
}

/** Chapter descriptor used by the course map and sidebar. */
export interface ChapterInfo {
  number: number;
  /** zh-TW chapter title. */
  title: string;
  /** English chapter title. */
  titleEn: string;
  /** One-sentence description. */
  blurb: string;
  /** ISA-95 / pyramid level this chapter mostly lives on, shown as a small label. */
  level?: string;
}

/** Glossary entry: `[[key]]` in lesson markdown shows this definition in a popover. */
export interface GlossaryEntry {
  /** Lookup key, usually the abbreviation, e.g. `PLC`. Case-insensitive. */
  key: string;
  /** English expansion, e.g. `Programmable Logic Controller`. */
  en?: string;
  /** zh-TW name, e.g. `可程式邏輯控制器`. */
  zh: string;
  /** One or two plain sentences (zh-TW). */
  def: string;
  cat: GlossaryCategory;
  /** Other spellings that should resolve to this entry. */
  aliases?: string[];
}

export type GlossaryCategory = 'architecture' | 'field' | 'control' | 'serial' | 'network' | 'data' | 'safety' | 'security';
