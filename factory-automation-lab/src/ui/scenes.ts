/**
 * Scene host: the standard way for a lesson to show a different simulation per step.
 *
 * A lesson declares which scene each step uses; consecutive steps may share a scene (the
 * learner keeps their wiring / settings while reading on). Moving to a step with another scene
 * destroys the old one and builds the new one from its initial state. The 「重置模擬」 button
 * remounts the lesson, which rebuilds the scene of the current step.
 *
 *   mount(host, ctx) {
 *     return sceneHost(host, ctx, {
 *       steps: ['intro', 'bench', 'bench', 'faults', 'recap'],   // one key per lesson step
 *       scenes: { intro: introScene, bench: benchScene, faults: faultScene, recap: recapScene },
 *     });
 *   }
 */
import type { LessonContext, LessonHandle } from '@/types';
import { clear, el } from './dom';

export interface Scene {
  /** Stop loops and timers, remove global listeners. The host removes the scene's DOM. */
  destroy(): void;
  /**
   * Demonstrate the solution of a task that belongs to a step shown by this scene. It must end
   * with the goal condition true so that the normal detection path calls `ctx.completeTask`.
   */
  solve?(taskId: string): void | Promise<void>;
  /** Called on creation and whenever the learner moves between steps that share this scene. */
  onStep?(stepIndex: number): void;
}

export type SceneFactory = (host: HTMLElement, ctx: LessonContext) => Scene;

export interface ScenePlan {
  /** Scene key for each lesson step; steps beyond the end reuse the last key. */
  steps: string[];
  scenes: Record<string, SceneFactory>;
}

export function sceneHost(host: HTMLElement, ctx: LessonContext, plan: ScenePlan): LessonHandle {
  const frame = el('div', { class: 'fa-scene' });
  host.appendChild(frame);
  let key: string | null = null;
  let scene: Scene | null = null;

  function show(index: number): void {
    const k = plan.steps[Math.max(0, Math.min(index, plan.steps.length - 1))];
    if (k !== key) {
      try { scene?.destroy(); } catch (e) { console.error(e); }
      scene = null;
      clear(frame);
      key = k;
      frame.dataset.scene = k;
      const factory = plan.scenes[k];
      if (!factory) { console.warn(`[falab] scene "${k}" is not defined`); return; }
      scene = factory(frame, ctx);
    }
    scene?.onStep?.(index);
  }

  show(ctx.currentStep);
  return {
    destroy() {
      try { scene?.destroy(); } catch (e) { console.error(e); }
      scene = null;
      clear(host);
    },
    onStep: show,
    solveTask(id) { return scene?.solve?.(id); },
  };
}

/**
 * Task detection helper. Give it one predicate per task id and call the returned function after
 * every state change (or once per simulation tick): tasks whose predicate holds are completed.
 *
 *   const check = taskChecker(ctx, { 'wire-pnp': () => di.channelOn(0) && sensor.detecting });
 *   lab.onSolved = check;
 */
export function taskChecker(ctx: LessonContext, rules: Record<string, () => boolean>): () => void {
  return () => {
    for (const id of Object.keys(rules)) {
      if (ctx.isTaskDone(id)) continue;
      let ok = false;
      try { ok = rules[id](); } catch (e) { console.error(e); }
      if (ok) ctx.completeTask(id);
    }
  };
}

/** A scene with nothing interactive: used for steps whose simulation pane only shows a note. */
export function staticScene(build: (host: HTMLElement, ctx: LessonContext) => void | (() => void)): SceneFactory {
  return (host, ctx) => {
    const dispose = build(host, ctx);
    return { destroy() { if (typeof dispose === 'function') dispose(); } };
  };
}
