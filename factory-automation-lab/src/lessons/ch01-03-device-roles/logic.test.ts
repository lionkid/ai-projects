import { describe, expect, it } from 'vitest';
import { StreakQuiz, checkNeeds } from './logic';
import { DEVICES, TICKETS } from './devices';
import { COMMS, CONTROL } from './scenarios';
import { LINKS, METHODS, NODES, diagnose } from './links';

describe('StreakQuiz', () => {
  const make = (): StreakQuiz => new StreakQuiz({ q1: 'a', q2: 'b', q3: 'a', q4: 'c' });

  it('passes after three first-try answers in a row', () => {
    const q = make();
    for (let i = 0; i < 3; i++) { expect(q.passed).toBe(false); q.submit(q.answer); q.next(); }
    expect(q.passed).toBe(true);
  });

  it('never passes when every option is tried in turn', () => {
    const q = make();
    for (let i = 0; i < 40; i++) {
      for (const o of ['x', 'a', 'b', 'c']) q.submit(o);
      q.next();
    }
    expect(q.passed).toBe(false);
  });

  it('does not count the same question twice and does not skip unanswered ones', () => {
    const q = make();
    q.next();
    expect(q.current).toBe('q1');
    q.submit('a'); q.submit('a'); q.submit('a');
    expect(q.streak).toBe(1);
  });
});

describe('selection banks', () => {
  for (const bank of [CONTROL, COMMS]) {
    it(`${bank.taskId}: exactly one option fits each scenario and every option has a reason`, () => {
      const answers = bank.scenarios.map((s) => {
        const fit = bank.options.filter((o) => checkNeeds(o.caps, s.needs).ok);
        expect(fit, s.id).toHaveLength(1);
        for (const o of bank.options) {
          expect(s.why[o.id], `${s.id}/${o.id}`).toBeTruthy();
          expect(s.why[o.id]!.startsWith('對。')).toBe(o === fit[0]);
        }
        return fit[0].id;
      });
      expect(new Set(answers).size).toBe(bank.options.length);
    });
  }
  it('tickets point at catalogued devices', () => {
    for (const t of Object.values(TICKETS)) expect(DEVICES.some((d) => d.id === t.answer)).toBe(true);
  });
});

describe('links', () => {
  it('accepts exactly the intended methods', () => {
    const ok = Object.fromEntries(LINKS.map((l) => [l.id, METHODS.filter((m) => diagnose(l, m.id).ok).map((m) => m.id)]));
    expect(ok).toEqual({
      'l-s1': ['wire'], 'l-lt1': ['ma'], 'l-pm1': ['rtu'], 'l-rio1': ['rt'], 'l-scada': ['mtcp', 'opcua'], 'l-cloud': ['mqtt'],
    });
    for (const l of LINKS) expect(ok[l.id]).toContain(l.model);
  });
  it('uses known nodes', () => {
    for (const l of LINKS) for (const id of [l.a, l.b]) expect(NODES.some((n) => n.id === id)).toBe(true);
  });
});
