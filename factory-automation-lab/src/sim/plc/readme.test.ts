/** Keeps the statements and examples of README.md honest. */
import { describe, it, expect } from 'vitest';
import {
  PlcRuntime, TagTable, UnknownTagError, compileST, createLadderState, evalLadder, formatLadder, ladderUsage, ld, parseLadder, runScenario, validateLadder,
} from './index';
import type { LadderProgram, TagDef } from './index';

const TAGS: TagDef[] = [
  { name: 'Start', type: 'BOOL', kind: 'input', address: '%I0.0', comment: '啟動按鈕 (NO)' },
  { name: 'StopPB', type: 'BOOL', kind: 'input', address: '%I0.1', comment: '停止按鈕 (NC)', initial: true },
  { name: 'Sensor', type: 'BOOL', kind: 'input' }, { name: 'Reset', type: 'BOOL', kind: 'input' },
  { name: 'Motor', type: 'BOOL', kind: 'output', address: '%Q0.0' }, { name: 'Lamp', type: 'BOOL', kind: 'output' },
  { name: 'BatchDone', type: 'BOOL', kind: 'output' },
  { name: 'A', type: 'BOOL' }, { name: 'B', type: 'BOOL' }, { name: 'X', type: 'INT' }, { name: 'Y', type: 'BOOL' }, { name: 'Y2', type: 'BOOL' },
  { name: 'Speed', type: 'INT' }, { name: 'Count', type: 'INT' }, { name: 'Total', type: 'DINT' },
];

describe('README', () => {
  it('quick start', () => {
    const plc = new PlcRuntime({ scanMs: 10, tags: TAGS });
    plc.load('main', ld('(Start | Motor) & StopPB => Motor'));
    expect((plc.program('main') as LadderProgram).rungs).toHaveLength(1);
    plc.setInput('Start', true);
    expect(plc.advance(25)).toBe(2);
    expect(plc.getOutput('Motor')).toBe(true);
    expect(plc.lastTrace?.rungs).toEqual([true]);
  });

  it('every form of the text notation parses and round-trips', () => {
    const tags = new TagTable(TAGS);
    const text = `
      // comment of the next rung
      A & !B & P(Start) & N(Sensor) => Y
      ^A & ↑B | ↓Start => Y
      A AND B OR Start => Y
      X > 5 & X = 3 & X <> 3 & X >= 1 & X < 9 & X <= 9 & X == 3 & X != 4 => Y
      TRUE => Y
      ? & ?A & ?!B & ?P(Start) => ?
      A => !Y, S Y2, R Y2
      A => TON T1 3s, TOF T2 500ms, TP T3 1m30s
      A => TON T4 T#3s, TON T5 250
      A => CTU C1 5, CTD C2 3
      B => R T1, RES C1
      A => MOV 100 Speed, ADD X 1 X, SUB X 1 X, MUL X 2 X, DIV X 2 X
      T1.Q & C1.CV >= 3 => Lamp   // trailing comment
      A => Y ; B => Y2
    `;
    const r = parseLadder(text, { tags });
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    expect(r.program.rungs).toHaveLength(15);
    expect(r.program.rungs[0].comment).toBe('comment of the next rung');
    expect(r.program.rungs[12].comment).toBe('trailing comment');
    expect(ld(formatLadder(r.program))).toEqual(r.program);
    const bad = parseLadder('A => Y\nA & => Y\nMotr => Y', { tags });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.errors.map((e) => e.line)).toEqual([2, 3]);
      expect(bad.errors[1].message).toContain('Motor');
      expect(Object.keys(bad.errors[0]).sort()).toEqual(['code', 'col', 'length', 'line', 'message', 'pos']);
    }
    expect(() => ld('A & => Y')).toThrow();
  });

  it('evaluation rules', () => {
    const tags = new TagTable(TAGS);
    const run = (text: string, n = 1): TagTable => {
      const p = ld(text);
      const state = createLadderState();
      for (let k = 0; k < n; k++) evalLadder(p, tags, state, 10);
      return tags;
    };
    tags.set('A', true);
    expect(run('A => Y ; !A => Y').bool('Y')).toBe(false); // the last rung wins
    expect(run('A => Y ; Y => Y2').bool('Y2')).toBe(true); // a later rung sees the new value in the same scan
    expect(run('Nope => Y').bool('Y')).toBe(false); // unknown tag never conducts
    expect(run('? => Y').bool('Y')).toBe(false); // empty slot never conducts
    tags.set('X', 7); tags.set('Count', 0);
    const p = ld('A => DIV X Count X');
    const trace = evalLadder(p, tags, createLadderState(), 10);
    expect(tags.num('X')).toBe(7); // division by zero leaves the destination unchanged
    expect(trace.diagnostics.map((d) => d.code)).toContain('div-by-zero');
    tags.set('X', 0);
    run('P(A) => ADD X 1 X', 3); // A is already TRUE in the first scan: one pulse
    expect(tags.num('X')).toBe(1);
    const codes = (text: string): string[] => validateLadder(ld(text), tags).map((d) => `${d.code}:${d.severity}`);
    expect(codes('A => Y ; B => Y')).toContain('duplicate-coil:warning');
    expect(codes('A => Start')).toContain('write-to-input:warning');
    expect(codes('? => Y')).toContain('empty-slot:error');
    expect(ladderUsage(ld('A => TON T1 3s')).instances).toEqual([{ inst: 'T1', fb: 'TON', preset: 3000 }]);
    expect(ladderUsage(ld('A => TON T1 250, TOF T2 T#1m30s, TP T3 500ms')).instances.map((i) => i.preset)).toEqual([250, 90_000, 500]);
    // R on a down counter loads PV; on an up counter it clears CV
    const counters = new PlcRuntime({ tags: TAGS });
    counters.load('main', ld('P(A) => CTD C2 3, CTU C1 3 ; B => R C2, R C1'));
    counters.tags.set('B', true); counters.scan(); counters.tags.set('B', false);
    counters.tags.set('A', true); counters.scan();
    expect([counters.tags.get('C2.CV'), counters.tags.get('C1.CV')]).toEqual([2, 1]);
    counters.tags.set('B', true); counters.scan();
    expect([counters.tags.get('C2.CV'), counters.tags.get('C1.CV')]).toEqual([3, 0]);
    expect(Object.keys(trace).sort()).toEqual(['diagnostics', 'inputs', 'outputs', 'rungs']);
  });

  it('instance outputs are tags', () => {
    const plc = new PlcRuntime({ tags: TAGS, scanMs: 100 });
    plc.load('main', ld('Motor => TON T1 300ms ; T1.Q => Lamp ; Sensor => CTU C1 2 ; C1.CV >= 1 => BatchDone ; TRUE => Motor'));
    plc.setInput('Sensor', true);
    plc.advance(500);
    expect([plc.tags.get('T1.Q'), plc.tags.get('T1.ET'), plc.tags.get('C1.CV'), plc.tags.def('T1.ET')?.type]).toEqual([true, 300, 1, 'TIME']);
    expect([plc.getOutput('Lamp'), plc.getOutput('BatchDone')]).toEqual([true, true]);
  });

  it('ST notes', () => {
    const tags = new TagTable(TAGS);
    const r = compileST('Total := Count * 1000;\nSpeed := REAL_TO_INT(INT_TO_REAL(X) * 100.0 / 27648.0);\n%Q0.0 := %I0.0;', { tags });
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    tags.set('Count', 100); tags.set('X', 13824); tags.set('Start', true);
    const out = r.program.run({ tags, dtMs: 10 });
    expect([out.fault, [...out.lines], tags.num('Total'), tags.num('Speed'), tags.bool('Motor')]).toEqual([null, [1, 2, 3], -31072, 50, true]);
    const bad = compileST('Motor = TRUE;', { tags });
    expect(bad.ok ? [] : Object.keys(bad.errors[0]).sort()).toEqual(['code', 'col', 'line', 'message']);
  });

  it('tag table notes', () => {
    const tags = new TagTable(TAGS);
    tags.set('X', 2.5); expect(tags.get('X')).toBe(2);
    tags.set('X', 3.5); expect(tags.get('X')).toBe(4);
    tags.set('X', 32768); expect(tags.get('X')).toBe(-32768);
    tags.set('%Q0.0', true); expect([tags.get('motor'), tags.get('%Q0.0')]).toEqual([true, true]);
    expect(() => tags.get('Nope')).toThrow(UnknownTagError);
    expect(() => tags.set('Nope', 1)).toThrow(UnknownTagError);
  });

  it('ST subset as documented', () => {
    const tags = new TagTable([...TAGS, { name: 'R', type: 'REAL' }, { name: 'D', type: 'DINT' }, { name: 'T', type: 'TIME' }, { name: 'I2', type: 'INT' }]);
    const run = (src: string): { ok: boolean; codes: string[]; fault: string | null } => {
      const r = compileST(src, { tags });
      if (!r.ok) return { ok: false, codes: r.errors.map((e) => e.code), fault: null };
      const out = r.program.run({ tags, dtMs: 10 });
      return { ok: true, codes: [], fault: out.fault?.code ?? null };
    };
    expect(run('R := 7 / 2; X := REAL_TO_INT(2.5); I2 := REAL_TO_INT(3.5); D := TRUNC(-2.9);')).toEqual({ ok: true, codes: [], fault: null });
    expect([tags.get('R'), tags.get('X'), tags.get('I2'), tags.get('D')]).toEqual([3, 2, 4, -2]);
    expect(run('X := 1_000 + 16#FF + 2#1010; R := 1.5 + 2.0e-3; T := T#500ms + T#1m30s + TIME#2h; A := TRUE; B := FALSE;').ok).toBe(true);
    expect([tags.get('X'), tags.get('T')]).toEqual([1265, 500 + 90_000 + 7_200_000]);
    tags.set('X', 0);
    expect(run('A := X <> 0 AND 10 / X > 1;').fault).toBe('div-by-zero'); // no short-circuit
    expect(run('A := NOT X > 5;').codes).toEqual(['type-mismatch']);
    expect(run('A := NOT (X > 5);').ok).toBe(true);
    expect(run('X := MIN(3, 4) + MAX(3, 4) + ABS(-2) + LIMIT(0, 99, 10) + SEL(TRUE, 1, 2); X := TO_INT(R); R := TO_REAL(X);')).toEqual({ ok: true, codes: [], fault: null });
    const types = ['BOOL', 'INT', 'DINT', 'REAL', 'TIME'];
    const vars: Record<string, string> = { BOOL: 'A', INT: 'X', DINT: 'D', REAL: 'R', TIME: 'T' };
    for (const from of types) for (const to of types) {
      if (from !== to) expect([from, to, run(`${vars[to]} := ${from}_TO_${to}(${vars[from]});`).codes]).toEqual([from, to, []]);
    }
    for (const src of [
      'VAR s : STRING; END_VAR', 'VAR a : ARRAY[0..3] OF INT; END_VAR', 'X := X ** 2;', 'X := INT#5;', 'VAR w : WORD; END_VAR',
      'X := X AND 3;', 'VAR_INPUT k : INT; END_VAR', "X := 'text';",
    ]) expect([src, run(src).ok]).toEqual([src, false]);
  });

  it('runtime notes', () => {
    const plc = new PlcRuntime({ tags: [...TAGS, { name: 'Keep', type: 'INT', retain: true }], scanMs: 10 });
    plc.load('main', ld('Start => Motor ; Start => ADD Count 1 Count, ADD Keep 1 Keep'));
    plc.setInput('Start', true);
    expect([plc.phase, plc.stepPhase(), plc.phase, plc.stepPhase(), plc.stepPhase(), plc.scanCount]).toEqual(['read-inputs', 'read-inputs', 'execute', 'execute', 'write-outputs', 1]);
    expect(plc.stepPhase()).toBe('read-inputs');
    expect([plc.scan(), plc.scanCount, plc.advance(35), plc.advance(5), plc.timeMs]).toEqual([true, 2, 3, 1, 60]);
    plc.mode = 'STOP';
    expect([plc.getOutput('Motor'), plc.scan(), plc.advance(100), plc.stepPhase()]).toEqual([false, false, 0, null]);
    plc.mode = 'RUN'; // warm restart
    expect([plc.tags.get('Count'), plc.tags.get('Keep'), plc.scanCount, plc.getInput('Start')]).toEqual([0, 6, 6, true]);
    plc.restart('cold');
    expect([plc.tags.get('Keep'), plc.scanCount, plc.timeMs, plc.mode, plc.getInput('Start')]).toEqual([0, 0, 0, 'RUN', true]);
    plc.force('Motor', false);
    plc.scan();
    expect([plc.tags.get('Motor'), plc.getOutput('Motor')]).toEqual([true, false]); // forced output: the tag keeps the logic value
    plc.reset();
    expect([plc.getInput('Start'), plc.getInput('StopPB'), plc.forces()]).toEqual([false, true, {}]);
  });

  it('checking by behaviour rejects the trivial program', () => {
    const steps = [
      { label: '一開始馬達不轉', expect: { Motor: false } },
      { label: '按下啟動', set: { Start: true }, expect: { Motor: true } },
      { label: '放開後自保持', set: { Start: false }, scans: 3, expect: { Motor: true } },
      { label: '按下停止', set: { StopPB: false }, expect: { Motor: false } },
      { label: '放開停止不會自己再啟動', set: { StopPB: true }, ms: 50, expect: { Motor: false } },
    ];
    const works = (text: string): boolean => {
      const test = new PlcRuntime({ tags: TAGS });
      test.load('main', ld(text));
      return runScenario(test, steps).ok;
    };
    expect(works('(Start | Motor) & StopPB => Motor')).toBe(true);
    expect(works('TRUE => Motor')).toBe(false);
    expect(works('(Start | Motor) & !StopPB => Motor')).toBe(false); // the classic NC-contact mistake
    expect(works('Start & StopPB => Motor')).toBe(false);
  });
});
