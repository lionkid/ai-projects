/** DOM-free models of this lesson: the question streak, the capability check and the link check. */

export interface AnswerResult { ok: boolean; firstTry: boolean }

/**
 * A rotating set of questions that is passed by answering `need` in a row at the first attempt.
 * A wrong answer resets the streak; the learner can keep trying the same question, but it no
 * longer counts and comes back later. Trying out all the options therefore never passes.
 */
export class StreakQuiz {
  private queue: string[] = [];
  private missed = false;
  private done = false;
  streak = 0;
  passed = false;

  constructor(private readonly answers: Readonly<Record<string, string>>, readonly need = 3) { this.reset(); }

  get current(): string { return this.queue[0]; }
  get answer(): string { return this.answers[this.current]; }
  /** The current question has been answered correctly; `next()` moves on. */
  get answered(): boolean { return this.done; }

  submit(option: string): AnswerResult {
    if (this.done) return { ok: option === this.answer, firstTry: false };
    if (option !== this.answer) {
      this.missed = true;
      this.streak = 0;
      return { ok: false, firstTry: false };
    }
    this.done = true;
    if (!this.missed) this.streak++;
    if (this.streak >= this.need) this.passed = true;
    return { ok: true, firstTry: !this.missed };
  }

  next(): void {
    if (!this.done) return;
    this.queue.push(this.queue.shift()!);
    this.missed = false;
    this.done = false;
  }

  reset(): void {
    this.queue = Object.keys(this.answers);
    this.missed = false;
    this.done = false;
    this.streak = 0;
    this.passed = false;
  }
}

export interface Need { cap: string; label: string }

/** Check a device's capabilities against the needs of a scenario, in order. */
export function checkNeeds(caps: readonly string[], needs: readonly Need[]): { ok: boolean; results: boolean[] } {
  const results = needs.map((n) => caps.includes(n.cap));
  return { ok: results.every(Boolean), results };
}

/** Ways to carry a signal between two devices that both ends have in common. */
export function commonMethods<M extends string>(a: readonly M[], b: readonly M[]): M[] {
  return a.filter((m) => b.includes(m));
}
