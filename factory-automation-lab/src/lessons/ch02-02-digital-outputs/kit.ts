/** Small helpers shared by the scenes of this lesson. */
import { el } from '@/ui';
import type { DoModule } from '@/sim/electrical';
import type { WiringLab } from '@/ui/wiringLab';

export type Pair = readonly [string, string];

/** Timeouts that a scene cancels as a group: a solve demo must not outlive a reset or the next demo. */
export interface Timers {
  later(ms: number, fn: () => void): void;
  clear(): void;
}

export function timers(): Timers {
  const ids = new Set<number>();
  return {
    later(ms, fn) {
      const id = window.setTimeout(() => { ids.delete(id); fn(); }, ms);
      ids.add(id);
    },
    clear() {
      ids.forEach((id) => window.clearTimeout(id));
      ids.clear();
    },
  };
}

export type Tone = 'info' | 'ok' | 'warn';
export interface MessageLine { say(text: string, tone?: Tone): void }

const TONES: Record<Tone, readonly [string, string]> = {
  info: ['var(--accent)', 'var(--accent-soft)'],
  ok: ['var(--ok)', 'var(--ok-soft)'],
  warn: ['var(--warn)', 'var(--warn-soft)'],
};

/** One block of feedback: what the scene noticed, or what a solve demo just did and why. */
export function messageLine(parent: HTMLElement, text: string): MessageLine {
  const box = el('div', {
    role: 'status', 'aria-live': 'polite',
    style: {
      fontSize: '0.84rem', lineHeight: '1.5', padding: '0.4rem 0.65rem', borderRadius: 'var(--radius-sm)',
      borderLeft: '3px solid', color: 'var(--fg)', minHeight: '3.3em',
    },
  });
  parent.appendChild(box);
  const say = (t: string, tone: Tone = 'info'): void => {
    if (box.textContent !== t) box.textContent = t;
    box.style.borderLeftColor = TONES[tone][0];
    box.style.background = TONES[tone][1];
  };
  say(text);
  return { say };
}

/** A container directly under the bench drawing (above the multimeter), for things that belong to the circuit. */
export function underBench(lab: WiringLab): HTMLDivElement {
  const box = el('div', { class: 'fa-stack' });
  lab.bench.el.after(box);
  return box;
}

/**
 * Replace the learner's wires by `pairs`, one wire at a time so that a demo can be followed.
 * Returns the time the wiring takes (ms).
 */
export function wireInSteps(lab: WiringLab, t: Timers, pairs: readonly Pair[], stepMs = 350): number {
  lab.setTool('wire');
  lab.clearUserWires();
  pairs.forEach(([a, b], i) => t.later(stepMs * (i + 1), () => { if (!lab.findWire(a, b)) lab.wire(a, b); }));
  return stepMs * pairs.length;
}

/** Same net through wires; a terminal is always on its own net. */
export const sameNet = (lab: WiringLab, a: string, b: string): boolean => a === b || lab.isWired(a, b);

/** Volts between two terminals in the last solution, as a voltmeter shows it. */
export const voltsAcross = (lab: WiringLab, a: string, b: string): number => lab.solution.voltageBetween(a, b);

/** Switch output 0 by code (solve demos). */
export function force(lab: WiringLab, dq: DoModule, on: boolean): void {
  dq.setOutput(0, on);
  lab.update();
}
