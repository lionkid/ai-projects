import { describe, it, expect } from 'vitest';
import { parseLadder, formatLadder, formatInput, formatRung, ld, suggestName } from './ladderText';
import type { LadderParseError } from './ladderText';
import {
  normalizeInput, normalizeLadder, replaceElement, deleteElement, insertSeries, insertParallel, addOutput, addRung, removeRung, moveRung,
  setRungComment, emptyRung, emptyContact,
} from './ladderEdit';
import type { LadderProgram, LdInput } from './ladder';
import { TagTable } from './tags';

const errorsOf = (text: string, tags?: TagTable): LadderParseError[] => {
  const r = parseLadder(text, { tags });
  return r.ok ? [] : r.errors;
};
const contact = (tag: string, mode: 'NO' | 'NC' | 'P' | 'N' = 'NO'): LdInput => ({ t: 'contact', tag, mode });

describe('parseLadder', () => {
  it('parses the seal-in rung into a series with a parallel group', () => {
    expect(ld('(Start | Motor) & !Stop & !Overload => Motor')).toEqual({
      rungs: [{
        in: { t: 'series', items: [{ t: 'parallel', branches: [contact('Start'), contact('Motor')] }, contact('Stop', 'NC'), contact('Overload', 'NC')] },
        out: [{ t: 'coil', tag: 'Motor', mode: 'normal' }],
      }],
    });
  });

  it('& binds tighter than |, parentheses regroup, word operators work too', () => {
    expect(ld('A & B | C => Y').rungs[0].in).toEqual({ t: 'parallel', branches: [{ t: 'series', items: [contact('A'), contact('B')] }, contact('C')] });
    expect(ld('A & (B | C) => Y').rungs[0].in).toEqual({ t: 'series', items: [contact('A'), { t: 'parallel', branches: [contact('B'), contact('C')] }] });
    expect(ld('A AND NOT B OR C => Y')).toEqual(ld('A & !B | C => Y'));
    expect(ld('((A)) & (B & (C)) => Y').rungs[0].in).toEqual({ t: 'series', items: [contact('A'), contact('B'), contact('C')] }); // flattened
  });

  it('edge contacts: P(X) / ^X / ↑X rising, N(X) / ↓X falling', () => {
    expect(ld('P(Sensor) => Y').rungs[0].in).toEqual(contact('Sensor', 'P'));
    expect(ld('^Sensor => Y').rungs[0].in).toEqual(contact('Sensor', 'P'));
    expect(ld('↑Sensor => Y').rungs[0].in).toEqual(contact('Sensor', 'P'));
    expect(ld('N(Sensor) => Y').rungs[0].in).toEqual(contact('Sensor', 'N'));
    expect(ld('↓Sensor => Y').rungs[0].in).toEqual(contact('Sensor', 'N'));
    expect(ld('P & N => Y').rungs[0].in).toEqual({ t: 'series', items: [contact('P'), contact('N')] }); // plain tags named P and N
  });

  it('every output form', () => {
    const p = ld(`
      A => Motor, !Idle, S Run, R Fault
      A => TON T1 3s, TOF T2 500ms, TP T3 T#1m30s, TON T4 250
      A => CTU C1 5, CTD C2 12
      A => R C1, RES T1, R Run
      A => MOV 0 Count, MOV Speed Shown, ADD Count 1 Count, SUB A -2.5 B, MUL A B C, DIV A B C
    `);
    expect(p.rungs.map((r) => r.out)).toEqual([
      [{ t: 'coil', tag: 'Motor', mode: 'normal' }, { t: 'coil', tag: 'Idle', mode: 'negated' }, { t: 'coil', tag: 'Run', mode: 'set' }, { t: 'coil', tag: 'Fault', mode: 'reset' }],
      [{ t: 'timer', fb: 'TON', inst: 'T1', ptMs: 3000 }, { t: 'timer', fb: 'TOF', inst: 'T2', ptMs: 500 }, { t: 'timer', fb: 'TP', inst: 'T3', ptMs: 90000 }, { t: 'timer', fb: 'TON', inst: 'T4', ptMs: 250 }],
      [{ t: 'counter', fb: 'CTU', inst: 'C1', pv: 5 }, { t: 'counter', fb: 'CTD', inst: 'C2', pv: 12 }],
      [{ t: 'reset', inst: 'C1' }, { t: 'reset', inst: 'T1' }, { t: 'coil', tag: 'Run', mode: 'reset' }],
      [
        { t: 'move', src: 0, dst: 'Count' }, { t: 'move', src: 'Speed', dst: 'Shown' }, { t: 'math', op: 'ADD', a: 'Count', b: 1, dst: 'Count' },
        { t: 'math', op: 'SUB', a: 'A', b: -2.5, dst: 'B' }, { t: 'math', op: 'MUL', a: 'A', b: 'B', dst: 'C' }, { t: 'math', op: 'DIV', a: 'A', b: 'B', dst: 'C' },
      ],
    ]);
  });

  it('comparisons, the plain wire and tags that look like keywords', () => {
    const p = ld('Level > 80 => Alarm ; Count == 3 | Count <> Old | -5 <= Temp => Y ; TRUE => S First ; A => S ; A => TON');
    expect(p.rungs[0].in).toEqual({ t: 'compare', op: 'GT', a: 'Level', b: 80 });
    expect(p.rungs[1].in).toEqual({ t: 'parallel', branches: [
      { t: 'compare', op: 'EQ', a: 'Count', b: 3 }, { t: 'compare', op: 'NE', a: 'Count', b: 'Old' }, { t: 'compare', op: 'LE', a: -5, b: 'Temp' },
    ] });
    expect(p.rungs[2].in).toEqual({ t: 'wire' });
    expect(p.rungs[3].out).toEqual([{ t: 'coil', tag: 'S', mode: 'normal' }]);
    expect(p.rungs[4].out).toEqual([{ t: 'coil', tag: 'TON', mode: 'normal' }]);
    expect(ld('Level>=80=>Alarm')).toEqual(ld('Level >= 80 => Alarm'));
  });

  it('slots: ? is empty, ?X is pre-filled, on both sides of =>', () => {
    const p = ld('(? | ?Motor) & ?!Stop & ?P(Sensor) => ?, ?Lamp, ?S Run');
    expect(p.rungs[0].in).toEqual({ t: 'series', items: [
      { t: 'parallel', branches: [{ t: 'contact', tag: '', mode: 'NO', slot: true }, { t: 'contact', tag: 'Motor', mode: 'NO', slot: true }] },
      { t: 'contact', tag: 'Stop', mode: 'NC', slot: true },
      { t: 'contact', tag: 'Sensor', mode: 'P', slot: true },
    ] });
    expect(p.rungs[0].out).toEqual([
      { t: 'coil', tag: '', mode: 'normal', slot: true }, { t: 'coil', tag: 'Lamp', mode: 'normal', slot: true }, { t: 'coil', tag: 'Run', mode: 'set', slot: true },
    ]);
  });

  it('comments become rung comments; rungs split on new lines and ;', () => {
    const p = ld(`
      // 自保持電路
      // Stop 是常閉按鈕
      (Start | Motor) & StopPB => Motor

      Motor => Lamp // 運轉指示
      A => B ; C => D
      // trailing comment without a rung is dropped
    `);
    expect(p.rungs.map((r) => r.comment)).toEqual(['自保持電路\nStop 是常閉按鈕', '運轉指示', undefined, undefined]);
    expect(p.rungs).toHaveLength(4);
    expect(ld('')).toEqual({ rungs: [] });
  });

  it('accepts %addresses and dotted names as tags', () => {
    const p = ld('%I0.0 & !I0.1 & T1.Q => %Q0.0 ; %I0.0 => TON T1 1s');
    expect(p.rungs[0].in).toEqual({ t: 'series', items: [contact('%I0.0'), contact('I0.1', 'NC'), contact('T1.Q')] });
    expect(p.rungs[0].out[0]).toEqual({ t: 'coil', tag: '%Q0.0', mode: 'normal' });
  });
});

describe('parse errors', () => {
  it('carry line, column, a code and a zh-TW message', () => {
    const errs = errorsOf('Start => Motor\nStart Stop => Motor\nA & => B');
    expect(errs.map((e) => [e.line, e.col, e.code])).toEqual([[2, 7, 'expected-arrow'], [3, 5, 'expected-input']]);
    expect(errs[0].message).toContain('&');
    expect(errs[0].pos).toBe(21);
    expect(errs[0].length).toBe(4);
    expect(errs[1].message).toContain('少了一個接點');
  });

  it('explains the usual mistakes', () => {
    const codes = (text: string): string[] => errorsOf(text).map((e) => e.code);
    expect(codes('Start & Stop')).toEqual(['expected-arrow']);
    expect(codes('=> Motor')).toEqual(['expected-input']);
    expect(codes('Start =>')).toEqual(['expected-output']);
    expect(codes('(Start | Motor & !Stop => Motor')).toEqual(['unbalanced-paren']);
    expect(codes('Start) => Motor')).toEqual(['unbalanced-paren']);
    expect(codes('!(A & B) => Y')).toEqual(['bad-negation']);
    expect(codes('A => TON T1')).toEqual(['bad-parameter']);
    expect(codes('A => CTU C1 2.5')).toEqual(['bad-parameter']);
    expect(codes('A => CTU C1 3s')).toEqual(['bad-parameter']);
    expect(codes('A => TON T1 3x')).toEqual(['bad-number']);
    expect(codes('80 => Y')).toEqual(['expected-input']);
    expect(codes('A => B C')).toEqual(['unexpected-token']);
    expect(codes('A # B => Y')).toEqual(['unexpected-char', 'expected-arrow']);
    expect(codes('A => RES T9')).toEqual(['unknown-tag']);
    expect(errorsOf('!(A & B) => Y')[0].message).toContain('常閉接點');
    expect(errorsOf('Start & Stop')[0]).toMatchObject({ line: 1, col: 13 });
  });

  it('one bad rung does not hide the others', () => {
    const r = parseLadder('A => B\nA & => C\nD => E\nF => => G');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.map((e) => e.line)).toEqual([2, 4]);
  });

  it('with a tag table, unknown tags are errors with a suggestion', () => {
    const tags = new TagTable([{ name: 'Start', type: 'BOOL' }, { name: 'Stop', type: 'BOOL' }, { name: 'Motor', type: 'BOOL', address: '%Q0.0' }]);
    expect(errorsOf('(Start | Motor) & !Stop => Motor ; Motor => TON T1 3s ; T1.Q => %Q0.0 ; Start => R T1', tags)).toEqual([]);
    const errs = errorsOf('Strat & !Stop => Motro\nT1.Q => Motor\nMotor => TON T2 1s\nT2.CV > 1 => Motor', tags);
    expect(errs.map((e) => [e.line, e.col, e.code])).toEqual([[1, 1, 'unknown-tag'], [1, 18, 'unknown-tag'], [2, 1, 'unknown-tag'], [4, 1, 'unknown-tag']]);
    expect(errs[0].message).toContain('Start');
    expect(errs[1].message).toContain('Motor');
    expect(errs[3].message).toContain('T2.ET');
  });

  it('ld() throws with every problem listed', () => {
    expect(() => ld('A & => B\nC =>')).toThrow(/1:5[\s\S]*2:5/);
  });

  it('suggestName finds near misses only', () => {
    expect(suggestName('Motr', ['Start', 'Motor', 'Stop'])).toBe('Motor');
    expect(suggestName('start', ['Start'])).toBe('Start');
    expect(suggestName('Conveyor', ['Start', 'Motor'])).toBeUndefined();
  });
});

describe('formatLadder', () => {
  const text = [
    '// 自保持',
    '(Start | Motor) & !Stop & !Overload => Motor',
    'P(Sensor) => CTU C1 5',
    'N(Sensor) & (A & B | C) => S Run, !Idle',
    'C1.Q => R C1',
    'Start => S Run',
    'Stop => R Run',
    '// 延遲',
    '// 兩行註解',
    'Run => TON T1 3s, TOF T2 1m30s500ms, TP T3 250ms',
    'Level > 80 => Alarm',
    'T1.Q => MOV 0 Count',
    'TRUE => ADD Count -1.5 Count, CTD C2 3',
    '(? | ?Motor) & ?!Stop => ?, ?S Run',
    'T1.ET >= 500 => R T1',
  ].join('\n');

  it('round trip: text → program → text is stable, and program → text → program is equal', () => {
    const program = ld(text);
    expect(formatLadder(program)).toBe(text.replace('(A & B | C)', '((A & B) | C)'));
    expect(ld(formatLadder(program))).toEqual(program);
    expect(formatLadder(ld(formatLadder(program)))).toBe(formatLadder(program));
  });

  it('writes the spec examples in canonical form', () => {
    expect(formatLadder(ld('^Sensor => CTU C1 5'))).toBe('P(Sensor) => CTU C1 5');
    expect(formatLadder(ld('A AND NOT B OR C => Y'))).toBe('(A & !B) | C => Y');
    expect(formatLadder(ld('Run => TON T1 T#90s'))).toBe('Run => TON T1 1m30s');
    expect(formatLadder(ld('Count == 3 => Y ; Count != 3 => Z'))).toBe('Count = 3 => Y\nCount <> 3 => Z');
    expect(formatLadder(ld('A => TON T1 1s ; B => RES T1'))).toBe('A => TON T1 1s\nB => R T1');
  });

  it('formatInput / formatRung work on fragments', () => {
    const rung = ld('(Start | Motor) & !Stop => Motor').rungs[0];
    expect(formatInput(rung.in)).toBe('(Start | Motor) & !Stop');
    expect(formatRung(rung)).toBe('(Start | Motor) & !Stop => Motor');
    expect(formatInput({ t: 'series', items: [] })).toBe('TRUE');
    // A reset of an instance the fragment does not declare is written with the explicit keyword.
    expect(formatRung({ in: { t: 'wire' }, out: [{ t: 'reset', inst: 'C9' }] })).toBe('TRUE => RES C9');
  });
});

describe('editing helpers', () => {
  const base = ld('Start & !Stop => Motor ; A => B');
  const text = (p: LadderProgram): string => formatLadder(p);

  it('insertSeries puts an element before or after, also around groups', () => {
    expect(text(insertSeries(base, 'r0.in.0', contact('Auto')))).toBe('Start & Auto & !Stop => Motor\nA => B');
    expect(text(insertSeries(base, 'r0.in.0', contact('Auto'), 'before'))).toBe('Auto & Start & !Stop => Motor\nA => B');
    expect(text(insertSeries(base, 'r1.in', contact('C')))).toBe('Start & !Stop => Motor\nA & C => B');
    expect(text(insertSeries(base, 'r0.in', contact('Z')))).toBe('Start & !Stop & Z => Motor\nA => B');
    const par = ld('A | B => Y');
    expect(text(insertSeries(par, 'r0.in.0', contact('C')))).toBe('(A & C) | B => Y');
    expect(text(insertSeries(par, 'r0.in', contact('C')))).toBe('(A | B) & C => Y');
  });

  it('insertParallel builds the seal-in branch', () => {
    const sealed = insertParallel(base, 'r0.in.0', contact('Motor'));
    expect(text(sealed)).toBe('(Start | Motor) & !Stop => Motor\nA => B');
    expect(text(insertParallel(sealed, 'r0.in.0.0', contact('Jog')))).toBe('(Start | Jog | Motor) & !Stop => Motor\nA => B');
    expect(text(insertParallel(sealed, 'r0.in.0', contact('Jog')))).toBe('(Start | Motor | Jog) & !Stop => Motor\nA => B');
    expect(text(insertParallel(base, 'r0.in', contact('Bypass')))).toBe('(Start & !Stop) | Bypass => Motor\nA => B');
  });

  it('deleteElement collapses groups and never leaves a rung without a condition', () => {
    const sealed = ld('(Start | Motor) & !Stop => Motor, Lamp');
    expect(text(deleteElement(sealed, 'r0.in.0.1'))).toBe('Start & !Stop => Motor, Lamp');
    expect(text(deleteElement(sealed, 'r0.in.0'))).toBe('!Stop => Motor, Lamp');
    expect(text(deleteElement(deleteElement(sealed, 'r0.in.0'), 'r0.in'))).toBe('? => Motor, Lamp');
    expect(text(deleteElement(sealed, 'r0.out.0'))).toBe('(Start | Motor) & !Stop => Lamp');
    const one = ld('A => B');
    expect(deleteElement(one, 'r0.out.0')).toBe(one); // the only output stays
  });

  it('replaceElement swaps inputs and outputs', () => {
    expect(text(replaceElement(base, 'r0.in.1', contact('Stop', 'NO')))).toBe('Start & Stop => Motor\nA => B');
    expect(text(replaceElement(base, 'r0.out.0', { t: 'timer', fb: 'TON', inst: 'T1', ptMs: 2000 }))).toBe('Start & !Stop => TON T1 2s\nA => B');
  });

  it('rung helpers', () => {
    expect(text(addRung(base))).toBe('Start & !Stop => Motor\nA => B\n? => ?');
    expect(text(addRung(base, ld('X => Y').rungs[0], 0))).toBe('X => Y\nStart & !Stop => Motor\nA => B');
    expect(text(removeRung(base, 0))).toBe('A => B');
    expect(text(moveRung(base, 1, 0))).toBe('A => B\nStart & !Stop => Motor');
    expect(text(addOutput(base, 1, { t: 'coil', tag: 'C', mode: 'set' }))).toBe('Start & !Stop => Motor\nA => B, S C');
    expect(text(setRungComment(base, 1, '說明'))).toBe('Start & !Stop => Motor\n// 說明\nA => B');
    expect(setRungComment(setRungComment(base, 1, '說明'), 1, undefined).rungs[1]).toEqual(base.rungs[1]);
    expect(emptyRung()).toEqual({ in: emptyContact(), out: [{ t: 'coil', tag: '', mode: 'normal', slot: true }] });
  });

  it('helpers never mutate and ignore ids that do not exist', () => {
    const frozen = JSON.stringify(base);
    const edited = insertParallel(insertSeries(base, 'r0.in.0', contact('X')), 'r0.in.1', contact('Y'));
    expect(JSON.stringify(base)).toBe(frozen);
    expect(edited.rungs[1]).toBe(base.rungs[1]); // untouched rungs are shared
    for (const id of ['r9.in', 'r0.in.7', 'nonsense', 'r0.out.4']) {
      expect(insertSeries(base, id, contact('X'))).toBe(base);
      expect(insertParallel(base, id, contact('X'))).toBe(base);
      expect(deleteElement(base, id)).toBe(base);
      expect(replaceElement(base, id, contact('X'))).toBe(base);
    }
    expect(removeRung(base, 5)).toBe(base);
    expect(moveRung(base, 0, 0)).toBe(base);
  });

  it('normalizeInput flattens, collapses and keeps leaf identity', () => {
    const a = contact('A'); const b = contact('B'); const c = contact('C');
    const messy: LdInput = { t: 'series', items: [{ t: 'series', items: [a, { t: 'wire' }] }, { t: 'parallel', branches: [{ t: 'parallel', branches: [b] }] }, { t: 'series', items: [c] }] };
    const clean = normalizeInput(messy);
    expect(clean).toEqual({ t: 'series', items: [a, b, c] });
    expect((clean as { items: LdInput[] }).items[0]).toBe(a);
    expect(normalizeInput({ t: 'series', items: [] })).toEqual({ t: 'wire' });
    const tidy = ld('(A | B) & C => Y');
    expect(normalizeLadder(tidy)).toBe(tidy); // already canonical: same object
    expect(normalizeLadder({ rungs: [{ in: messy, out: [] }] }).rungs[0].in).toEqual(clean);
  });
});
