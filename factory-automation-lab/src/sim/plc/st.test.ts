import { describe, it, expect } from 'vitest';
import { compileST, describeStFault } from './st';
import type { StError, StProgram } from './st';
import { TagTable } from './tags';
import type { TagValue } from './tags';
import { PlcRuntime } from './runtime';
import { ld } from './ladderText';

const makeTags = (): TagTable => new TagTable([
  { name: 'Start', type: 'BOOL', kind: 'input', address: '%I0.0' },
  { name: 'Stop', type: 'BOOL', kind: 'input', address: '%I0.1' },
  { name: 'LevelHigh', type: 'BOOL', kind: 'input', address: '%I0.2' },
  { name: 'Raw', type: 'INT', kind: 'input', address: '%IW2' },
  { name: 'Valve', type: 'BOOL', kind: 'output', address: '%Q0.0' },
  { name: 'Mixer', type: 'BOOL', kind: 'output', address: '%Q0.1' },
  { name: 'Pump', type: 'BOOL', kind: 'output', address: '%Q0.2' },
  { name: 'State', type: 'INT' }, { name: 'Count', type: 'INT' }, { name: 'Total', type: 'DINT' },
  { name: 'Temp', type: 'REAL' }, { name: 'Delay', type: 'TIME' },
  { name: 'B', type: 'BOOL' }, { name: 'X', type: 'INT' }, { name: 'Y', type: 'INT' }, { name: 'R', type: 'REAL' },
]);

function compile(source: string, tags = makeTags(), maxLoopIterations?: number): { program: StProgram; tags: TagTable; warnings: StError[] } {
  const r = compileST(source, { tags, maxLoopIterations });
  if (!r.ok) throw new Error(r.errors.map((e) => `${e.line}:${e.col} ${e.code} ${e.message}`).join('\n'));
  return { program: r.program, tags, warnings: r.warnings };
}

function errorsOf(source: string, tags = makeTags()): StError[] {
  const r = compileST(source, { tags });
  return r.ok ? [] : r.errors;
}

/** Run `target := expression;` once and return what ended up in the tag. */
function calc(target: string, expression: string, preset: Record<string, TagValue> = {}): TagValue {
  const { program, tags } = compile(`${target} := ${expression};`);
  for (const [k, v] of Object.entries(preset)) tags.set(k, v);
  expect(program.run({ tags, dtMs: 10 }).fault).toBeNull();
  return tags.get(target);
}

describe('expressions', () => {
  it('follows the IEC operator precedence', () => {
    expect(calc('X', '2 + 3 * 4')).toBe(14);
    expect(calc('X', '(2 + 3) * 4')).toBe(20);
    expect(calc('X', '10 - 4 - 3')).toBe(3); // left to right
    expect(calc('X', '2 * 3 MOD 4')).toBe(2); // * / MOD share a level
    expect(calc('X', '-2 * 3')).toBe(-6);
    expect(calc('X', '2 - -3')).toBe(5);
    expect(calc('B', '1 + 2 = 3')).toBe(true); // arithmetic before comparison
    expect(calc('B', '1 < 2 = TRUE')).toBe(true); // < > <= >= before = <>
    expect(calc('B', '3 > 2 AND 2 > 1')).toBe(true); // comparison before AND
    expect(calc('B', 'TRUE OR FALSE AND FALSE')).toBe(true); // AND before OR
    expect(calc('B', 'FALSE OR TRUE XOR TRUE')).toBe(false); // XOR before OR
    expect(calc('B', 'TRUE XOR TRUE AND FALSE')).toBe(true); // AND before XOR
    expect(calc('B', 'NOT FALSE AND FALSE')).toBe(false); // NOT binds tightest
    expect(calc('B', 'NOT (FALSE AND FALSE)')).toBe(true);
    expect(calc('B', 'X = 0 & NOT B')).toBe(true); // & is AND
    expect(calc('B', 'NOT (X > 5) OR X = 7', { X: 7 })).toBe(true);
    expect(errorsOf('B := NOT X > 5;')[0]).toMatchObject({ line: 1, code: 'type-mismatch' }); // NOT applies to X alone
  });

  it('does integer arithmetic like a PLC', () => {
    expect(calc('X', '7 / 2')).toBe(3);
    expect(calc('X', '-7 / 2')).toBe(-3); // truncates toward zero
    expect(calc('X', '7 MOD 3')).toBe(1);
    expect(calc('X', '-7 MOD 3')).toBe(-1);
    expect(calc('X', '32767 + 1')).toBe(-32768); // INT wraps at 16 bits
    expect(calc('Total', 'Count * 1000', { Count: 100 })).toBe(-31072); // INT * INT overflows before the assignment
    expect(calc('Total', 'INT_TO_DINT(Count) * 1000', { Count: 100 })).toBe(100000);
    expect(calc('Total', '100000 + Count', { Count: 5 })).toBe(100005); // a literal beyond INT is a DINT
    expect(calc('X', '16#FF + 2#1010 + 8#17 + 1_000')).toBe(255 + 10 + 15 + 1000);
  });

  it('mixes INT and REAL by widening', () => {
    expect(calc('R', '7 / 2')).toBe(3); // integer division happens first
    expect(calc('R', '7.0 / 2')).toBe(3.5);
    expect(calc('Temp', 'Raw * 100.0 / 27648.0', { Raw: 13824 })).toBe(50);
    expect(calc('Temp', 'INT_TO_REAL(Raw) / 10', { Raw: 253 })).toBeCloseTo(25.3, 5);
    expect(calc('R', '1.5e2 + 0.5')).toBe(150.5);
    expect(calc('B', 'Temp > 20', { Temp: 20.5 })).toBe(true);
  });

  it('has the standard functions and conversions', () => {
    expect(calc('X', 'ABS(-5)')).toBe(5);
    expect(calc('X', 'MIN(3, 1, 2)')).toBe(1);
    expect(calc('X', 'MAX(3, 7)')).toBe(7);
    expect(calc('X', 'LIMIT(0, 150, 100)')).toBe(100);
    expect(calc('X', 'LIMIT(0, -5, 100)')).toBe(0);
    expect(calc('X', 'LIMIT(0, Y, 100)', { Y: 42 })).toBe(42);
    expect(calc('R', 'LIMIT(0, R, 1.5)', { R: 9 })).toBe(1.5);
    expect(calc('X', 'SEL(B, 1, 2)', { B: true })).toBe(2);
    expect(calc('X', 'SEL(B, 1, 2)', { B: false })).toBe(1);
    expect(calc('X', 'REAL_TO_INT(2.5)')).toBe(2); // IEC rounding: to nearest, ties to even
    expect(calc('X', 'REAL_TO_INT(3.5)')).toBe(4);
    expect(calc('X', 'DINT_TO_INT(TRUNC(-2.9))')).toBe(-2);
    expect(calc('X', 'BOOL_TO_INT(TRUE) + BOOL_TO_INT(B)')).toBe(1);
    expect(calc('B', 'INT_TO_BOOL(X)', { X: 3 })).toBe(true);
    expect(calc('X', 'TO_INT(R)', { R: 7.6 })).toBe(8);
    expect(calc('Total', 'TIME_TO_DINT(T#1m30s)')).toBe(90000);
  });

  it('reads time literals and does time arithmetic', () => {
    expect(calc('Delay', 'T#5s')).toBe(5000);
    expect(calc('Delay', 'T#500ms')).toBe(500);
    expect(calc('Delay', 'T#1m30s')).toBe(90000);
    expect(calc('Delay', 'TIME#2h')).toBe(7_200_000);
    expect(calc('Delay', 't#1.5s')).toBe(1500);
    expect(calc('Delay', 'T#1s + T#500ms')).toBe(1500);
    expect(calc('Delay', 'T#1s * 3')).toBe(3000);
    expect(calc('Delay', 'T#1s / 4')).toBe(250);
    expect(calc('Delay', 'MAX(T#1s, T#1500ms)')).toBe(1500);
    expect(calc('B', 'T#2s > T#1500ms')).toBe(true);
    expect(calc('B', 'Delay = T#0s')).toBe(true);
  });

  it('is case-insensitive and skips comments', () => {
    const { program, tags } = compile(`
      (* block comment
         over two lines *)
      if start and not STOP then   // line comment
        valve := true;             /* another style */
      end_if;
    `);
    tags.set('Start', true);
    program.run({ tags, dtMs: 10 });
    expect(tags.bool('Valve')).toBe(true);
  });

  it('accepts direct addresses', () => {
    const { program, tags } = compile('%Q0.0 := %I0.0 AND NOT %I0.1;');
    tags.set('Start', true);
    program.run({ tags, dtMs: 10 });
    expect(tags.bool('Valve')).toBe(true);
  });
});

describe('statements', () => {
  it('IF / ELSIF / ELSE reports the lines it executed', () => {
    const { program, tags } = compile([
      'IF X > 10 THEN', //   1
      '  Y := 1;', //        2
      'ELSIF X > 5 THEN', // 3
      '  Y := 2;', //        4
      'ELSE', //             5
      '  Y := 3;', //        6
      'END_IF;', //          7
    ].join('\n'));
    const run = (x: number): [number, number[]] => {
      tags.set('X', x);
      const r = program.run({ tags, dtMs: 10 });
      return [tags.num('Y'), [...r.lines].sort((a, b) => a - b)];
    };
    expect(run(20)).toEqual([1, [1, 2]]);
    expect(run(7)).toEqual([2, [1, 3, 4]]);
    expect(run(0)).toEqual([3, [1, 3, 6]]);
  });

  it('CASE takes lists, ranges and ELSE', () => {
    const { program, tags } = compile(`
      CASE X OF
        1: Y := 10;
        2, 3: Y := 20;
        4..6, 9: Y := 30;
        -2..-1: Y := 40;
      ELSE
        Y := -1;
      END_CASE;
    `);
    const run = (x: number): number => { tags.set('X', x); program.run({ tags, dtMs: 10 }); return tags.num('Y'); };
    expect([1, 2, 3, 4, 5, 6, 9, -2, -1, 0, 7].map(run)).toEqual([10, 20, 20, 30, 30, 30, 30, 40, 40, -1, -1]);
  });

  it('FOR, WHILE and REPEAT loops, EXIT and RETURN', () => {
    const { program, tags } = compile(`
      VAR i, j : INT; sum : INT; steps : INT; END_VAR
      sum := 0;
      FOR i := 1 TO 10 DO sum := sum + i; END_FOR;
      X := sum;                                  // 55
      steps := 0;
      FOR i := 10 TO 1 BY -2 DO steps := steps + 1; END_FOR;
      Y := steps;                                // 10, 8, 6, 4, 2
      FOR i := 5 TO 1 DO Y := 99; END_FOR;       // runs zero times
      Count := 0;
      FOR i := 1 TO 3 DO
        FOR j := 1 TO 10 DO
          IF j > 2 THEN EXIT; END_IF;            // leaves the inner loop only
          Count := Count + 1;
        END_FOR;
      END_FOR;                                   // 3 * 2
      Total := 1;
      WHILE Total < 1000 DO Total := Total * 2; END_WHILE;
      State := 0;
      REPEAT State := State + 1; UNTIL State >= 3 END_REPEAT;
      IF B THEN RETURN; END_IF;
      State := -1;
    `);
    tags.set('B', true);
    expect(program.run({ tags, dtMs: 10 }).fault).toBeNull();
    expect([tags.num('X'), tags.num('Y'), tags.num('Count'), tags.num('Total'), tags.num('State')]).toEqual([55, 5, 6, 1024, 3]);
    tags.set('B', false);
    program.run({ tags, dtMs: 10 });
    expect(tags.num('State')).toBe(-1);
  });

  it('local variables keep their value between scans and reset() restores them', () => {
    const { program, tags } = compile(`
      VAR
        n : INT := 5;
        ratio : REAL := 0.5;
        on : BOOL := TRUE;
        hold : TIME := T#2s;
        neg : INT := -3;
      END_VAR
      n := n + 1;
      X := n;
    `);
    program.run({ tags, dtMs: 10 });
    program.run({ tags, dtMs: 10 });
    expect(tags.num('X')).toBe(7);
    expect(program.getVar('N')).toBe(7);
    expect(program.variables()).toEqual([
      { name: 'n', type: 'INT', value: 7 }, { name: 'ratio', type: 'REAL', value: 0.5 }, { name: 'on', type: 'BOOL', value: true },
      { name: 'hold', type: 'TIME', value: 2000 }, { name: 'neg', type: 'INT', value: -3 },
    ]);
    program.reset();
    expect(program.getVar('n')).toBe(5);
    expect(program.getVar('nope')).toBeUndefined();
  });

  it('tolerates PROGRAM … END_PROGRAM, empty statements and END_IF without a semicolon', () => {
    const { program, tags } = compile('PROGRAM Main\nVAR k : INT; END_VAR\n;;\nIF TRUE THEN X := 4; END_IF\nY := X;;\nEND_PROGRAM');
    program.run({ tags, dtMs: 10 });
    expect(tags.num('Y')).toBe(4);
    expect(compile('').program.run({ tags, dtMs: 10 })).toEqual({ lines: new Set(), fault: null });
  });
});

describe('function blocks', () => {
  it('a TON counts scan time and offers its outputs as members or through =>', () => {
    const { program, tags } = compile(`
      VAR t1 : TON; END_VAR
      t1(IN := Start, PT := T#300ms, ET => Delay);
      Valve := t1.Q;
    `);
    tags.set('Start', true);
    const seen: [boolean, number][] = [];
    for (let k = 0; k < 5; k++) { program.run({ tags, dtMs: 100 }); seen.push([tags.bool('Valve'), tags.num('Delay')]); }
    expect(seen).toEqual([[false, 0], [false, 100], [false, 200], [true, 300], [true, 300]]);
    expect(program.getVar('t1.ET')).toBe(300);
    expect(program.getVar('t1.PT')).toBe(300);
    expect(program.variables()).toEqual([{ name: 't1', type: 'TON', members: { IN: true, PT: 300, Q: true, ET: 300 } }]);
    tags.set('Start', false);
    program.run({ tags, dtMs: 100 });
    expect([tags.bool('Valve'), tags.num('Delay')]).toEqual([false, 0]);
  });

  it('inputs that are left out keep their last value', () => {
    const { program, tags } = compile(`
      VAR t : TON; END_VAR
      IF X = 0 THEN t(IN := FALSE, PT := T#200ms); X := 1; ELSE t(IN := TRUE); END_IF;
      B := t.Q;
    `);
    const q: boolean[] = [];
    for (let k = 0; k < 5; k++) { program.run({ tags, dtMs: 100 }); q.push(tags.bool('B')); }
    expect(q).toEqual([false, false, false, true, true]); // PT stayed 200 ms
  });

  it('counters and edge detection', () => {
    const { program, tags } = compile(`
      VAR c : CTU; edge : R_TRIG; fall : F_TRIG; latch : SR; END_VAR
      c(CU := B, R := Stop, PV := 3);
      Count := c.CV;
      Pump := c.Q;
      edge(CLK := B);
      IF edge.Q THEN Total := Total + 1; END_IF;
      fall(CLK := B);
      IF fall.Q THEN X := X + 1; END_IF;
      latch(S1 := Start, R := Stop);
      Mixer := latch.Q1;
    `);
    const pulse = (): void => { tags.set('B', true); program.run({ tags, dtMs: 10 }); program.run({ tags, dtMs: 10 }); tags.set('B', false); program.run({ tags, dtMs: 10 }); };
    program.run({ tags, dtMs: 10 }); // F_TRIG fires on its first call when CLK is FALSE (IEC quirk)
    const firstFall = tags.num('X');
    pulse(); pulse();
    expect([tags.num('Count'), tags.bool('Pump'), tags.num('Total'), tags.num('X') - firstFall]).toEqual([2, false, 2, 2]);
    pulse();
    expect([tags.num('Count'), tags.bool('Pump')]).toEqual([3, true]);
    tags.set('Start', true); program.run({ tags, dtMs: 10 });
    tags.set('Start', false); program.run({ tags, dtMs: 10 });
    expect(tags.bool('Mixer')).toBe(true);
    tags.set('Stop', true); program.run({ tags, dtMs: 10 });
    expect([tags.bool('Mixer'), tags.num('Count')]).toEqual([false, 0]);
  });

  it('a timer that is not called does not see time pass until its next call', () => {
    // The classic mistake: the call sits inside an IF, so the block never sees IN go FALSE.
    const { program, tags } = compile(`
      VAR t : TON; END_VAR
      IF B THEN t(IN := TRUE, PT := T#300ms); END_IF;
      Valve := t.Q;
    `);
    const run = (b: boolean, n: number): void => { tags.set('B', b); for (let k = 0; k < n; k++) program.run({ tags, dtMs: 100 }); };
    run(true, 2); // ET = 100 ms
    expect(tags.bool('Valve')).toBe(false);
    run(false, 5); // not called for 500 ms
    run(true, 1); // IN was TRUE at both calls: 600 ms have passed in between
    expect(tags.bool('Valve')).toBe(true);
  });

  it('CASE + TON: a fill / mix / drain sequence', () => {
    const tags = makeTags();
    const r = compileST(`
      VAR
        tMix : TON;
      END_VAR
      CASE State OF
        0:  (* idle *)
          Valve := FALSE; Mixer := FALSE; Pump := FALSE;
          IF Start THEN State := 1; END_IF;
        1:  (* fill until the level switch closes *)
          Valve := TRUE;
          IF LevelHigh THEN State := 2; END_IF;
        2:  (* mix for 500 ms *)
          Valve := FALSE; Mixer := TRUE;
          IF tMix.Q THEN State := 3; END_IF;
        3:  (* drain until the level switch opens *)
          Mixer := FALSE; Pump := TRUE;
          IF NOT LevelHigh THEN State := 0; END_IF;
      ELSE
        State := 0;
      END_CASE;
      tMix(IN := State = 2, PT := T#500ms);
    `, { tags });
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    const plc = new PlcRuntime({ tags, scanMs: 100 });
    plc.load('main', r.program);
    const out = (): string => `${plc.getOutput('Valve') ? 'V' : '-'}${plc.getOutput('Mixer') ? 'M' : '-'}${plc.getOutput('Pump') ? 'P' : '-'}`;
    plc.scan();
    expect([tags.num('State'), out()]).toEqual([0, '---']);
    plc.setInput('Start', true); plc.scan(); // 0 → 1
    plc.setInput('Start', false); plc.scan();
    expect([tags.num('State'), out()]).toEqual([1, 'V--']);
    plc.setInput('LevelHigh', true); plc.scan(); // 1 → 2, the timer starts with ET = 0
    expect([tags.num('State'), out()]).toEqual([2, 'V--']);
    let mixing = 0;
    for (let k = 0; k < 12 && tags.num('State') === 2; k++) { plc.scan(); if (plc.getOutput('Mixer')) mixing++; }
    // ET reaches 500 ms in the 5th scan after the start; the CASE sees Q one scan later.
    expect([tags.num('State'), mixing, out()]).toEqual([3, 6, '-M-']);
    plc.scan();
    expect(out()).toBe('--P');
    expect([...plc.executedLines()].length).toBeGreaterThan(3);
    plc.setInput('LevelHigh', false); plc.scan(); plc.scan();
    expect([tags.num('State'), out()]).toEqual([0, '---']);
    tags.set('State', 99); plc.scan(); // ELSE branch recovers from an invalid state
    expect(tags.num('State')).toBe(0);
    // A warm restart puts the program's own variables and blocks back to their initial state.
    plc.setInput('Start', true); plc.scan(); plc.setInput('LevelHigh', true); plc.scan(); plc.scan(); plc.scan();
    expect(r.program.getVar('tMix.ET')).toBe(200);
    plc.mode = 'STOP'; plc.mode = 'RUN';
    expect(r.program.getVar('tMix.ET')).toBe(0);
  });

  it('works next to a ladder unit and can read its timer through the tag table', () => {
    const tags = makeTags();
    const plc = new PlcRuntime({ tags, scanMs: 100 });
    plc.load('ladder', ld('Start => TON T1 200ms'));
    const r = compileST('Pump := T1.Q AND NOT Stop;\nDelay := T1.ET;', { tags });
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    plc.load('st', r.program);
    plc.setInput('Start', true);
    plc.advance(300);
    expect([plc.getOutput('Pump'), tags.num('Delay')]).toEqual([true, 200]);
    expect(plc.unitList().map((u) => u.kind)).toEqual(['ladder', 'st']);
  });
});

describe('compile errors', () => {
  const first = (source: string): string => {
    const e = errorsOf(source)[0];
    return e ? `${e.line}:${e.col} ${e.code}` : 'ok';
  };
  const message = (source: string): string => errorsOf(source)[0]?.message ?? '';

  it('points at the line where a semicolon is missing, not at the next line', () => {
    expect(first('X := 1\nY := 2;')).toBe('1:7 expected-semicolon');
    expect(first('X := 1;\nY := X + 2\n\n\nB := TRUE;')).toBe('2:11 expected-semicolon');
    expect(first('X := 1;\nY := 2')).toBe('2:7 expected-semicolon');
  });

  it('explains habits from other languages', () => {
    expect(first('X = 1;')).toBe('1:3 syntax');
    expect(message('X = 1;')).toContain(':=');
    expect(message('IF X == 1 THEN Y := 1; END_IF;')).toContain('==');
    expect(message('IF X != 1 THEN Y := 1; END_IF;')).toContain('<>');
    expect(message('IF B && B THEN Y := 1; END_IF;')).toContain('AND');
    expect(message('IF B || B THEN Y := 1; END_IF;')).toContain('OR');
    expect(message('B := !B;')).toContain('NOT');
    expect(message('IF X := 1 THEN Y := 1; END_IF;')).toContain('比較');
    expect(message('IF B { Y := 1; }')).toContain('大括號');
    expect(message('Delay := 5s;')).toContain('T#5s');
    expect(first("X := 'a';")).toBe('1:6 unsupported');
    expect(first('X := 3 ** 2;')).toBe('1:8 unsupported');
    expect(message('INT k;')).toContain('VAR');
    expect(message('k : INT;')).toContain('VAR');
  });

  it('reports missing keywords and unclosed blocks at a useful place', () => {
    expect(first('X := 1;\nIF X > 0\n  Y := 1;\nEND_IF;')).toBe('2:9 expected-keyword');
    expect(first('X := 1;\nIF X > 0 THEN\n  Y := 1;\n')).toBe('2:1 unclosed-block');
    expect(first('WHILE X > 0\n  X := X - 1;\nEND_WHILE;')).toBe('1:12 expected-keyword');
    expect(first('FOR X := 1 TO 3\n  Y := X;\nEND_FOR;')).toBe('1:16 expected-keyword');
    expect(first('CASE X\n 1: Y := 1;\nEND_CASE;')).toBe('1:7 expected-keyword');
    expect(first('IF B THEN\n  WHILE B DO\n    Y := 1;\nEND_IF;')).toBe('4:1 unclosed-block');
    expect(first('Y := 1;\nEND_IF;')).toBe('2:1 syntax');
    expect(first('Y := 1;\nELSE\nY := 2;')).toBe('2:1 syntax');
    expect(first('X := (1 + 2;')).toBe('1:12 syntax');
    expect(first('X := ;')).toBe('1:6 syntax');
    expect(first('X := 1 +')).toBe('1:9 syntax');
    expect(first('(* never closed\nX := 1;')).toBe('1:1 syntax');
    expect(first('X := 1;\nVAR k : INT; END_VAR')).toBe('2:1 syntax');
    expect(first('VAR k : INT;\nX := 1;')).toBe('2:3 syntax');
    const elseIf = errorsOf('IF X = 1 THEN\n  Y := 1;\nELSE IF X = 2 THEN\n  Y := 2;\nEND_IF;')[0];
    expect([elseIf.line, elseIf.code]).toEqual([1, 'unclosed-block']);
    expect(elseIf.message).toContain('ELSIF');
  });

  it('lists every name and type error with its line', () => {
    const errors = errorsOf([
      'X := TRUE;', //     1 BOOL into INT
      'B := 5;', //        2 INT into BOOL
      'Foo := 1;', //      3 unknown
      'IF X THEN', //      4 condition is not BOOL
      '  Y := 1.5;', //    5 REAL into INT
      'END_IF;',
      'X := Total;', //    7 DINT into INT
      'B := Delay > 5;', // 8 TIME against a number
      'X := 40000;', //    9 out of range
      'Y := X AND 3;', //  10 AND on numbers
      'Delay := 5;', //    11 number into TIME
      'X := Vlave;', //    12 unknown, with a suggestion
    ].join('\n'));
    expect(errors.map((e) => `${e.line} ${e.code}`)).toEqual([
      '1 type-mismatch', '2 type-mismatch', '3 unknown-identifier', '4 type-mismatch', '5 type-mismatch', '7 type-mismatch',
      '8 type-mismatch', '9 type-mismatch', '10 type-mismatch', '11 type-mismatch', '12 unknown-identifier',
    ]);
    expect(errors[4].message).toContain('REAL_TO_INT');
    expect(errors[5].message).toContain('DINT_TO_INT');
    expect(errors[6].message).toContain('T#');
    expect(errors[10].message).toContain('Valve');
  });

  it('checks function-block calls', () => {
    const src = (body: string): string => `VAR t : TON; c : CTU; n : INT; END_VAR\n${body}`;
    const codes = (body: string): string[] => errorsOf(src(body)).map((e) => `${e.line} ${e.code}`);
    expect(codes('t(INN := TRUE);')).toEqual(['2 unknown-parameter']);
    expect(codes('t(IN := 5);')).toEqual(['2 type-mismatch']);
    expect(codes('t(IN := TRUE, PT := 500);')).toEqual(['2 type-mismatch']);
    expect(codes('t(IN := TRUE, IN := FALSE);')).toEqual(['2 bad-argument']);
    expect(codes('t(IN := TRUE, Q => X);')).toEqual(['2 type-mismatch']);
    expect(codes('t(IN := TRUE, PT => Delay);')).toEqual(['2 unknown-parameter']);
    expect(codes('t(TRUE, T#1s);')).toEqual(['2 bad-argument']);
    expect(codes('t.Q := TRUE;')).toEqual(['2 not-assignable']);
    expect(codes('t.IN := TRUE;')).toEqual(['2 not-assignable']);
    expect(codes('B := t.Z;')).toEqual(['2 unknown-member']);
    expect(codes('B := t;')).toEqual(['2 type-mismatch']);
    expect(codes('B := n.Q;')).toEqual(['2 unknown-member']);
    expect(codes('t2(IN := TRUE);')).toEqual(['2 unknown-identifier']);
    expect(codes('n(IN := TRUE);')).toEqual(['2 bad-argument']);
    expect(codes('TON(IN := TRUE);')).toEqual(['2 bad-argument']);
    expect(codes('B := t(IN := TRUE);')).toEqual(['2 bad-argument']); // a block call is a statement, not a value
    expect(codes('X := LIMIT(MN := 0, IN := X, MX := 5);')).toEqual(['2 unsupported']);
    expect(codes('c(CU := B, PV := 3);\nCount := c.CV;\nB := c.Q;')).toEqual([]);
  });

  it('checks functions, CASE, FOR, EXIT and declarations', () => {
    const codes = (source: string): string[] => errorsOf(source).map((e) => `${e.line} ${e.code}`);
    expect(codes('X := ABS(1, 2);')).toEqual(['1 bad-argument']);
    expect(codes('X := ABS(B);')).toEqual(['1 bad-argument']);
    expect(codes('X := SQRT(4);')).toEqual(['1 unknown-function']);
    expect(codes('X := MAX;')).toEqual(['1 unknown-identifier']);
    expect(codes('ABS(X);')).toEqual(['1 syntax']);
    expect(codes('X := REAL_TO_INT(B);')).toEqual(['1 bad-argument']);
    expect(codes('CASE B OF\n 1: X := 1;\nEND_CASE;')).toEqual(['1 type-mismatch']);
    expect(codes('CASE X OF\n 1: Y := 1;\n 2, 1: Y := 2;\n 0..5: Y := 3;\nEND_CASE;')).toEqual(['3 duplicate-case', '4 duplicate-case']);
    expect(codes('FOR R := 1 TO 3 DO X := 1; END_FOR;')).toEqual(['1 type-mismatch']);
    expect(codes('FOR X := 1 TO 3.5 DO Y := 1; END_FOR;')).toEqual(['1 type-mismatch']);
    expect(codes('EXIT;')).toEqual(['1 misplaced-exit']);
    expect(codes('WHILE B DO IF B THEN EXIT; END_IF; END_WHILE;')).toEqual([]);
    expect(codes('VAR a : INT; a : BOOL; END_VAR')).toEqual(['1 duplicate-name']);
    expect(codes('VAR Count : INT; END_VAR')).toEqual(['1 duplicate-name']);
    expect(codes('VAR w : WORD; END_VAR')).toEqual(['1 unknown-type']);
    expect(codes('VAR a : INT := TRUE; END_VAR')).toEqual(['1 type-mismatch']);
    expect(codes('VAR a : INT := X; END_VAR')).toEqual(['1 syntax']);
    expect(codes('VAR_INPUT a : INT; END_VAR')).toEqual(['1 unsupported']);
    expect(codes('X := 99999999999;')).toEqual(['1 bad-literal']);
    expect(codes('X := 16#XYZ;')).toEqual(['1 bad-literal']);
    expect(codes('X := 12abc;')).toEqual(['1 bad-literal']);
    expect(codes('Delay := T#5x;')).toEqual(['1 bad-literal']);
  });

  it('never throws, whatever the learner types', () => {
    const words = ['IF', 'THEN', 'ELSE', 'ELSIF', 'END_IF', 'CASE', 'OF', 'END_CASE', 'FOR', 'TO', 'BY', 'DO', 'END_FOR', 'WHILE', 'END_WHILE', 'REPEAT',
      'UNTIL', 'END_REPEAT', 'EXIT', 'RETURN', 'VAR', 'END_VAR', 'NOT', 'AND', 'OR', 'XOR', 'MOD', 'TRUE', 'FALSE', 'X', 'Y', 'B', 'R', 'Delay', 't', 'TON',
      'INT', 'ABS', 'MAX', ':=', '=', '<>', '<', '>=', '+', '-', '*', '/', '(', ')', ';', ';', ';', ',', ':', '.', '..', '=>', '1', '2', '0', '3.5', 'T#1s',
      '16#F', '\n', '\n', '(*', '*)', '//', '&', '%I0.0', '{', '!', "'", 'Q', 'IN', 'PT'];
    let seed = 12345;
    const rnd = (n: number): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
    let compiled = 0;
    for (let k = 0; k < 1500; k++) {
      const n = 1 + rnd(14);
      let src = k % 3 === 0 ? 'VAR t : TON; END_VAR\n' : '';
      for (let j = 0; j < n; j++) src += `${words[rnd(words.length)]} `;
      const tags = makeTags();
      const r = compileST(src, { tags, maxLoopIterations: 50 });
      if (r.ok) {
        compiled++;
        const out = r.program.run({ tags, dtMs: 10 });
        expect(out.fault === null || out.fault.line >= 1).toBe(true);
      } else {
        expect(r.errors.length).toBeGreaterThan(0);
        for (const e of r.errors) { expect(e.line).toBeGreaterThanOrEqual(1); expect(e.col).toBeGreaterThanOrEqual(1); expect(e.message.length).toBeGreaterThan(3); }
      }
    }
    expect(compiled).toBeGreaterThan(10);
    expect(errorsOf(`X := ${'('.repeat(20000)}1${')'.repeat(20000)};`)[0].code).toBe('unsupported');
  });

  it('warns about writing an input but still compiles', () => {
    const { warnings } = compile('X := 1;\nStart := TRUE;');
    expect(warnings.map((w) => `${w.line} ${w.code}`)).toEqual(['2 write-to-input']);
  });

  it('every message is non-empty Chinese text', () => {
    for (const src of ['X := 1', 'IF X THEN', 'Foo := 1;', 'X := TRUE;', 'X := ABS();', 'CASE X OF END_CASE', 'VAR a : STRING; END_VAR']) {
      for (const e of errorsOf(src)) expect(e.message).toMatch(/[\u4e00-\u9fff]/);
    }
  });
});

describe('run-time faults', () => {
  it('a loop that does not end is stopped by the iteration limit', () => {
    const { program, tags } = compile('X := 0;\nWHILE TRUE DO\n  X := X + 1;\nEND_WHILE;\nY := 1;', makeTags(), 100);
    const r = program.run({ tags, dtMs: 10 });
    expect(r.fault).toEqual({ code: 'loop-limit', line: 2, detail: 'more than 100 loop iterations in one scan' });
    expect([tags.num('X'), tags.num('Y')]).toEqual([100, 0]);
    expect(describeStFault(r.fault!)).toContain('第 2 行');
    expect(compile('FOR X := 1 TO 10 BY 0 DO Y := Y + 1; END_FOR;').program.run({ tags, dtMs: 10 }).fault?.code).toBe('loop-limit');
    // The limit counts iterations per scan, so a bounded loop may run every scan forever.
    const ok = compile('FOR X := 1 TO 60 DO Y := Y + 1; END_FOR;', makeTags(), 100);
    for (let k = 0; k < 5; k++) expect(ok.program.run({ tags: ok.tags, dtMs: 10 }).fault).toBeNull();
  });

  it('division by zero is a fault with the line of the division', () => {
    const { program, tags } = compile('X := 5;\nX := 10 / Y;\nX := 7;');
    expect(program.run({ tags, dtMs: 10 }).fault).toEqual({ code: 'div-by-zero', line: 2, detail: 'division by zero' });
    expect(tags.num('X')).toBe(5);
    expect(compile('R := 1.0 / R;').program.run({ tags, dtMs: 10 }).fault?.code).toBe('div-by-zero');
    expect(compile('X := 5 MOD Y;').program.run({ tags, dtMs: 10 }).fault?.detail).toBe('MOD by zero');
    // AND does not short-circuit: both sides are evaluated, as in IEC 61131-3.
    expect(compile('B := Y <> 0 AND 10 / Y > 1;').program.run({ tags, dtMs: 10 }).fault?.code).toBe('div-by-zero');
    expect(compile('IF Y <> 0 THEN B := 10 / Y > 1; END_IF;').program.run({ tags, dtMs: 10 }).fault).toBeNull();
  });

  it('the runtime turns ST faults into a controller fault', () => {
    const tags = makeTags();
    const plc = new PlcRuntime({ tags });
    plc.load('main', compile('Valve := TRUE;\nIF Start THEN\n  WHILE TRUE DO X := X + 1; END_WHILE;\nEND_IF;\nIF Stop THEN X := 1 / Y; END_IF;', tags).program);
    plc.scan();
    expect(plc.getOutput('Valve')).toBe(true);
    plc.setInput('Start', true);
    expect(plc.scan()).toBe(false);
    expect(plc.fault).toMatchObject({ code: 'watchdog', unit: 'main', cause: 'loop-limit', line: 3 });
    expect([plc.mode, plc.getOutput('Valve')]).toEqual(['STOP', false]);
    plc.setInput('Start', false); plc.setInput('Stop', true);
    plc.mode = 'RUN';
    expect(plc.scan()).toBe(false);
    expect(plc.fault).toMatchObject({ code: 'program-fault', cause: 'div-by-zero', line: 5 });
  });

  it('a tag that is missing at run time is a fault, not an exception', () => {
    const { program } = compile('X := 1;\nY := 2;');
    const r = program.run({ tags: new TagTable([{ name: 'X', type: 'INT' }]), dtMs: 10 });
    expect(r.fault?.code).toBe('unknown-tag');
    expect(r.fault?.line).toBe(2);
  });
});
