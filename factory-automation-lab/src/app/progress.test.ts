import { beforeEach, describe, expect, it } from 'vitest';
import { progress } from './progress';

describe('progress hand-over', () => {
  beforeEach(() => progress.reset());

  it('a snapshot is plain JSON and restores a fresh page', () => {
    progress.completeTask('ch01-01-x', 'find-level');
    progress.setStep('ch01-01-x', 3);
    progress.setCompleted('ch00-01-y', true);
    progress.recordQuiz('ch01-01-x', 3, 4);
    const copy = JSON.parse(JSON.stringify(progress.snapshot())) as unknown;
    progress.reset();
    expect(progress.isTaskDone('ch01-01-x', 'find-level')).toBe(false);
    progress.adopt(copy);
    expect(progress.isTaskDone('ch01-01-x', 'find-level')).toBe(true);
    expect(progress.getStep('ch01-01-x')).toBe(3);
    expect(progress.isCompleted('ch00-01-y')).toBe(true);
    expect(progress.getQuiz('ch01-01-x')).toEqual({ correct: 3, total: 4 });
  });

  it('what is already stored wins over the copy', () => {
    progress.setStep('ch01-01-x', 5);
    progress.recordQuiz('ch01-01-x', 4, 4);
    progress.adopt({ step: { 'ch01-01-x': 1, 'ch02-01-z': 2 }, quiz: { 'ch01-01-x': { correct: 0, total: 4 } }, tasks: { 'ch02-01-z': { wire: true } } });
    expect(progress.getStep('ch01-01-x')).toBe(5);
    expect(progress.getStep('ch02-01-z')).toBe(2);
    expect(progress.getQuiz('ch01-01-x')).toEqual({ correct: 4, total: 4 });
    expect(progress.isTaskDone('ch02-01-z', 'wire')).toBe(true);
  });

  it('ignores anything that is not a progress copy', () => {
    for (const junk of [null, undefined, 7, 'x', [], { step: 'no', tasks: [1], quiz: { a: 1 }, completed: { a: 'yes' } }]) progress.adopt(junk);
    expect(progress.completedCount(['a'])).toBe(0);
    expect(progress.getStep('a')).toBe(0);
    expect(progress.getQuiz('a')).toBeUndefined();
  });
});
