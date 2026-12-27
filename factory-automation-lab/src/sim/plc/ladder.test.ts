import { describe, it, expect } from 'vitest';
import {
  evalLadder, createLadderState, validateLadder, ladderUsage, walkLadder, getElement, findElementId, parseElementId, inputId, outputId,
  declareLadderInstances, evalCompare, describeLadderDiagnostic,
} from './ladder';
import type { LadderProgram, LdCompare } from './ladder';
import { ld } from './ladderText';
import { insertSeries } from './ladderEdit';
import { TagTable } from './tags';

const tagsOf = (...names: string[]): TagTable => new TagTable(names.map((n) => {
  const [name, type = 'BOOL'] = n.split(':');
  return { name, type: type as 'BOOL' | 'INT' | 'DINT' | 'REAL' | 'TIME' };
}));

/** Run `scans` evaluations with 10 ms scan time; returns the last trace. */
function run(program: LadderProgram, tags: TagTable, state = createLadderState(), scans = 1, dtMs = 10) {
  let trace = evalLadder(program, tags, state, dtMs);
  for (let k = 1; k < scans; k++) trace = evalLadder(program, tags, state, dtMs);
  return trace;
}

describe('ladder basics', () => {
  it('series is AND, parallel is OR, NC contacts conduct while the tag is FALSE', () => {
    const tags = tagsOf('A', 'B', 'C', 'Y', 'Z', 'N');
    const program = ld(`
      A & B => Y
      A | B => Z
      !C => N
    `);
    const table: [boolean, boolean, boolean, boolean][] = [
      // A      B      Y=A&B  Z=A|B
      [false, false, false, false],
      [true, false, false, true],
      [false, true, false, true],
      [true, true, true, true],
    ];
    for (const [a, b, y, z] of table) {
      tags.set('A', a); tags.set('B', b);
      run(program, tags);
      expect([tags.bool('Y'), tags.bool('Z')]).toEqual([y, z]);
    }
    expect(tags.bool('N')).toBe(true);
    tags.set('C', true);
    run(program, tags);
    expect(tags.bool('N')).toBe(false);
  });

  it('seal-in: a start pulse latches the motor, the stop contact drops it', () => {
    // Stop is TRUE while the stop command is active (see the NC-button test below for real wiring).
    const tags = tagsOf('Start', 'Stop', 'Overload', 'Motor');
    const program = ld('(Start | Motor) & !Stop & !Overload => Motor');
    const state = createLadderState();
    run(program, tags, state);
    expect(tags.bool('Motor')).toBe(false);
    tags.set('Start', true); run(program, tags, state);
    expect(tags.bool('Motor')).toBe(true);
    tags.set('Start', false); run(program, tags, state, 5);
    expect(tags.bool('Motor')).toBe(true); // held by its own contact
    tags.set('Stop', true); run(program, tags, state);
    expect(tags.bool('Motor')).toBe(false);
    tags.set('Stop', false); run(program, tags, state, 3);
    expect(tags.bool('Motor')).toBe(false); // releasing stop does not restart
    tags.set('Start', true); tags.set('Stop', true); run(program, tags, state);
    expect(tags.bool('Motor')).toBe(false); // stop wins over start
  });

  it('NC stop button: the input is TRUE while the button is NOT pressed, so the program uses a NO contact', () => {
    const tags = new TagTable([
      { name: 'Start', type: 'BOOL', kind: 'input' },
      { name: 'StopPB', type: 'BOOL', kind: 'input', initial: true }, // normally-closed button, wired fail-safe
      { name: 'Motor', type: 'BOOL', kind: 'output' },
    ]);
    const program = ld('(Start | Motor) & StopPB => Motor');
    const state = createLadderState();
    tags.set('Start', true); run(program, tags, state);
    tags.set('Start', false); run(program, tags, state);
    expect(tags.bool('Motor')).toBe(true);
    tags.set('StopPB', false); run(program, tags, state); // pressed … or the wire broke: same safe result
    expect(tags.bool('Motor')).toBe(false);
    tags.set('StopPB', true); run(program, tags, state);
    expect(tags.bool('Motor')).toBe(false);

    // The classic mistake: an NC contact on the NC button can never run the motor.
    const wrong = ld('(Start | Motor) & !StopPB => Motor');
    const s2 = createLadderState();
    tags.set('Start', true); run(wrong, tags, s2, 3);
    expect(tags.bool('Motor')).toBe(false);
  });

  it('last write wins: two coils on one tag', () => {
    const tags = tagsOf('A', 'B', 'Lamp', 'SeenByRung2');
    const program = ld(`
      A => Lamp
      Lamp => SeenByRung2
      B => Lamp
    `);
    tags.set('A', true); tags.set('B', false);
    run(program, tags);
    expect(tags.bool('Lamp')).toBe(false); // rung 3 overwrote rung 1
    expect(tags.bool('SeenByRung2')).toBe(true); // … but rung 2 ran in between and saw TRUE
    tags.set('A', false); tags.set('B', true);
    run(program, tags);
    expect(tags.bool('Lamp')).toBe(true);
    expect(tags.bool('SeenByRung2')).toBe(false);
    const warnings = validateLadder(program, tags).filter((d) => d.code === 'duplicate-coil');
    expect(warnings).toMatchObject([{ id: 'r2.out.0', severity: 'warning', subject: 'Lamp' }]);
  });

  it('a later rung sees the value an earlier rung wrote in the same scan, an earlier rung does not', () => {
    const tags = tagsOf('X', 'A', 'B', 'C');
    const program = ld(`
      B => C
      A => B
      X => A
    `);
    tags.set('X', true);
    const state = createLadderState();
    run(program, tags, state);
    expect([tags.bool('A'), tags.bool('B'), tags.bool('C')]).toEqual([true, false, false]);
    run(program, tags, state);
    expect([tags.bool('A'), tags.bool('B'), tags.bool('C')]).toEqual([true, true, false]);
    run(program, tags, state);
    expect([tags.bool('A'), tags.bool('B'), tags.bool('C')]).toEqual([true, true, true]); // one scan per rung "upwards"
  });

  it('negated, set and reset coils', () => {
    const tags = tagsOf('A', 'S1', 'R1', 'Inv', 'Latch');
    const program = ld(`
      A => !Inv
      S1 => S Latch
      R1 => R Latch
    `);
    const state = createLadderState();
    run(program, tags, state);
    expect(tags.bool('Inv')).toBe(true);
    tags.set('A', true); tags.set('S1', true); run(program, tags, state);
    expect([tags.bool('Inv'), tags.bool('Latch')]).toEqual([false, true]);
    tags.set('S1', false); run(program, tags, state, 4);
    expect(tags.bool('Latch')).toBe(true); // stays set without power
    tags.set('R1', true); run(program, tags, state);
    expect(tags.bool('Latch')).toBe(false);
    tags.set('S1', true); run(program, tags, state);
    expect(tags.bool('Latch')).toBe(false); // the reset rung comes last, so reset wins
  });

  it('an empty slot never conducts and an empty coil writes nothing', () => {
    const tags = tagsOf('A', 'Y');
    const program = ld('A & ? => Y ; A => ?');
    tags.set('A', true);
    const trace = run(program, tags);
    expect(tags.bool('Y')).toBe(false);
    expect(trace.inputs['r0.in.1']).toEqual({ in: true, out: false });
    expect(trace.diagnostics).toEqual([]);
    expect(validateLadder(program, tags).map((d) => [d.id, d.code])).toEqual([['r0.in.1', 'empty-slot'], ['r1.out.0', 'empty-slot']]);
  });
});

describe('edge contacts', () => {
  it('P and N conduct for exactly one scan after the tag changed', () => {
    const tags = tagsOf('Sensor', 'Rise', 'Fall');
    const program = ld('P(Sensor) => Rise ; N(Sensor) => Fall');
    const state = createLadderState();
    const seq = [false, false, true, true, true, false, false, true, false];
    const rise: boolean[] = []; const fall: boolean[] = [];
    for (const v of seq) { tags.set('Sensor', v); run(program, tags, state); rise.push(tags.bool('Rise')); fall.push(tags.bool('Fall')); }
    expect(rise).toEqual([false, false, true, false, false, false, false, true, false]);
    expect(fall).toEqual([false, false, false, false, false, true, false, false, true]);
  });

  it('a tag that is already TRUE at the first scan counts as a rising edge (memory starts FALSE)', () => {
    const tags = tagsOf('Sensor', 'Rise', 'Fall');
    tags.set('Sensor', true);
    const program = ld('^Sensor => Rise ; N(Sensor) => Fall');
    const state = createLadderState();
    run(program, tags, state);
    expect([tags.bool('Rise'), tags.bool('Fall')]).toEqual([true, false]);
    run(program, tags, state);
    expect(tags.bool('Rise')).toBe(false);
  });

  it('each edge contact has its own memory, also without power in front of it', () => {
    const tags = tagsOf('En', 'Sensor', 'A', 'B');
    const program = ld('En & P(Sensor) => A ; P(Sensor) => B');
    const state = createLadderState();
    run(program, tags, state);
    tags.set('Sensor', true); run(program, tags, state); // En is FALSE: the edge is consumed unseen
    expect([tags.bool('A'), tags.bool('B')]).toEqual([false, true]);
    tags.set('En', true); run(program, tags, state);
    expect(tags.bool('A')).toBe(false); // no late pulse
  });

  it('editing the program keeps edge memory and never fires a spurious edge', () => {
    const tags = tagsOf('Sensor', 'En', 'Count:INT', 'New');
    let program = ld('P(Sensor) => ADD Count 1 Count');
    const state = createLadderState();
    tags.set('Sensor', true); tags.set('En', true);
    run(program, tags, state, 3);
    expect(tags.num('Count')).toBe(1);
    program = insertSeries(program, 'r0.in', { t: 'contact', tag: 'En', mode: 'NO' }, 'before'); // ids shift: r0.in → r0.in.1
    run(program, tags, state, 3);
    expect(tags.num('Count')).toBe(1);
    program = ld('En & P(Sensor) => ADD Count 1 Count\nP(Sensor) => New'); // re-parsed text: all new objects
    run(program, tags, state, 2);
    expect(tags.num('Count')).toBe(1);
    expect(tags.bool('New')).toBe(false); // a new edge contact starts from the present value
    tags.set('Sensor', false); run(program, tags, state);
    tags.set('Sensor', true); run(program, tags, state);
    expect(tags.num('Count')).toBe(2);
    expect(tags.bool('New')).toBe(true);
  });
});

describe('timers and counters in rungs', () => {
  it('TON output: <inst>.Q and <inst>.ET are readable tags', () => {
    const tags = tagsOf('Run', 'Lamp');
    const program = ld('Run => TON T1 30ms ; T1.Q => Lamp');
    const state = createLadderState();
    tags.set('Run', true);
    const et: number[] = []; const lamp: boolean[] = [];
    for (let k = 0; k < 6; k++) { run(program, tags, state); et.push(tags.num('T1.ET')); lamp.push(tags.bool('Lamp')); }
    expect(et).toEqual([0, 10, 20, 30, 30, 30]);
    expect(lamp).toEqual([false, false, false, true, true, true]);
    expect(tags.def('T1.ET')?.type).toBe('TIME');
    tags.set('Run', false); run(program, tags, state);
    expect([tags.num('T1.ET'), tags.bool('T1.Q'), tags.bool('Lamp')]).toEqual([0, false, false]);
  });

  it('a contact above the timer rung sees the Q of the previous scan', () => {
    const tags = tagsOf('Run', 'Lamp');
    const program = ld('T1.Q => Lamp ; Run => TON T1 10ms');
    const state = createLadderState();
    tags.set('Run', true);
    const lamp: boolean[] = [];
    for (let k = 0; k < 4; k++) { run(program, tags, state); lamp.push(tags.bool('Lamp')); }
    expect(lamp).toEqual([false, false, true, true]); // T1.Q turns TRUE in scan 1, the lamp follows in scan 2
  });

  it('TOF and TP outputs', () => {
    const tags = tagsOf('In', 'Fan', 'Pulse');
    const program = ld('In => TOF T1 20ms, TP T2 20ms ; T1.Q => Fan ; T2.Q => Pulse');
    const state = createLadderState();
    const seq = [true, false, false, false, false];
    const fan: boolean[] = []; const pulse: boolean[] = [];
    for (const v of seq) { tags.set('In', v); run(program, tags, state); fan.push(tags.bool('Fan')); pulse.push(tags.bool('Pulse')); }
    expect(fan).toEqual([true, true, true, false, false]); // falls 20 ms after In fell
    expect(pulse).toEqual([true, true, false, false, false]); // 20 ms pulse
  });

  it('CTU counts rising edges of the rung power and a reset rung clears it', () => {
    const tags = tagsOf('Sensor', 'Ack', 'Full');
    const program = ld(`
      Sensor => CTU C1 3
      C1.Q => Full
      Ack => R C1
    `);
    expect(program.rungs[2].out[0]).toEqual({ t: 'reset', inst: 'C1' });
    const state = createLadderState();
    const pulse = (): void => { tags.set('Sensor', true); run(program, tags, state); tags.set('Sensor', false); run(program, tags, state); };
    pulse(); pulse();
    expect([tags.num('C1.CV'), tags.bool('Full')]).toEqual([2, false]);
    tags.set('Sensor', true); run(program, tags, state, 5); // held: still one edge
    expect([tags.num('C1.CV'), tags.bool('Full')]).toEqual([3, true]);
    tags.set('Ack', true); run(program, tags, state);
    expect([tags.num('C1.CV'), tags.bool('C1.Q')]).toEqual([0, false]);
    expect(tags.bool('Full')).toBe(true); // rung 2 ran before the reset rung in this scan
    run(program, tags, state);
    expect(tags.bool('Full')).toBe(false);
    tags.set('Ack', false); run(program, tags, state, 2);
    expect(tags.num('C1.CV')).toBe(0); // Sensor is still held: no new edge after the reset
  });

  it('a self-resetting counter shows why rung order matters', () => {
    const tags = tagsOf('Sensor', 'After', 'Batches:INT');
    const program = ld(`
      P(Sensor) => CTU C1 2
      C1.Q => ADD Batches 1 Batches
      C1.Q => R C1
      C1.Q => After
    `);
    const state = createLadderState();
    for (let k = 0; k < 4; k++) { tags.set('Sensor', true); run(program, tags, state); tags.set('Sensor', false); run(program, tags, state); }
    expect(tags.num('Batches')).toBe(2); // rung 2 sees C1.Q for one scan per batch
    expect(tags.bool('After')).toBe(false); // rung 4 never does: C1 was reset one rung earlier
  });

  it('CTD is loaded by its reset element and counts down to Q', () => {
    const tags = tagsOf('Load', 'Take', 'Empty');
    const program = ld('Load => R C2 ; Take => CTD C2 2 ; C2.Q => Empty');
    const never = tagsOf('Load', 'Take', 'Empty');
    run(program, never);
    expect(never.bool('Empty')).toBe(true); // CV = 0 until the first load
    const state = createLadderState();
    tags.set('Load', true); run(program, tags, state); // loading works in the very first scan too
    expect([tags.num('C2.CV'), tags.bool('Empty')]).toEqual([2, false]);
    tags.set('Load', false); run(program, tags, state);
    for (let k = 0; k < 2; k++) { tags.set('Take', true); run(program, tags, state); tags.set('Take', false); run(program, tags, state); }
    expect([tags.num('C2.CV'), tags.bool('Empty')]).toEqual([0, true]);
  });

  it('resetting a timer holds it at zero while the reset rung has power', () => {
    const tags = tagsOf('Run', 'Hold');
    const program = ld('Run => TON T1 50ms ; Hold => RES T1');
    const state = createLadderState();
    tags.set('Run', true); run(program, tags, state, 4);
    expect(tags.num('T1.ET')).toBe(30);
    tags.set('Hold', true); run(program, tags, state, 3);
    expect(tags.num('T1.ET')).toBe(0);
    tags.set('Hold', false); run(program, tags, state, 3);
    expect(tags.num('T1.ET')).toBe(20); // restarted from zero: 0, 10, 20
  });
});

describe('comparison, MOV and math', () => {
  it('comparison boxes conduct while the relation holds', () => {
    const tags = tagsOf('Level:REAL', 'Count:INT', 'Hi', 'Eq', 'Band');
    const program = ld('Level > 80 => Hi ; Count = 3 => Eq ; Level >= 20 & Level <= 60.5 => Band');
    tags.set('Level', 80); tags.set('Count', 3);
    run(program, tags);
    expect([tags.bool('Hi'), tags.bool('Eq'), tags.bool('Band')]).toEqual([false, true, false]);
    tags.set('Level', 60.5); tags.set('Count', 4);
    run(program, tags);
    expect([tags.bool('Hi'), tags.bool('Eq'), tags.bool('Band')]).toEqual([false, false, true]);
    tags.set('Level', 80.5);
    run(program, tags);
    expect(tags.bool('Hi')).toBe(true);
    const cmp = program.rungs[0].in as LdCompare;
    expect(evalCompare(cmp, tags)).toBe(true);
    expect(evalCompare({ ...cmp, a: 'Nope' }, tags)).toBe(false);
  });

  it('timer values compare in milliseconds', () => {
    const tags = tagsOf('Run', 'Half');
    const program = ld('Run => TON T1 1s ; T1.ET >= 500ms => Half');
    expect(program.rungs[1].in).toEqual({ t: 'compare', op: 'GE', a: 'T1.ET', b: 500 });
    const state = createLadderState();
    tags.set('Run', true);
    run(program, tags, state, 50); // ET = 490
    expect(tags.bool('Half')).toBe(false);
    run(program, tags, state, 1);
    expect(tags.bool('Half')).toBe(true);
  });

  it('MOV and ADD/SUB/MUL/DIV execute only while powered', () => {
    const tags = tagsOf('Go', 'A:INT', 'B:INT', 'R:REAL', 'D:DINT');
    const program = ld(`
      Go => MOV 7 A, ADD A 5 B
      Go => MUL B 1000 D, DIV A 2 R
      Go => SUB 0 A A, DIV A 2 A
    `);
    const state = createLadderState();
    run(program, tags, state);
    expect([tags.num('A'), tags.num('B')]).toEqual([0, 0]);
    tags.set('Go', true); run(program, tags, state);
    expect(tags.num('B')).toBe(12);
    expect(tags.num('D')).toBe(12000);
    expect(tags.num('R')).toBe(3.5); // REAL destination: real division
    expect(tags.num('A')).toBe(-3); // INT destination: -7 / 2 truncates toward zero
  });

  it('INT results wrap and DIV by zero is reported without changing the destination', () => {
    const tags = tagsOf('Go', 'A:INT', 'Z:INT');
    tags.set('A', 32767); tags.set('Go', true);
    const program = ld('Go => ADD A 1 A ; Go => DIV A Z A');
    const trace = run(program, tags);
    expect(tags.num('A')).toBe(-32768);
    expect(trace.diagnostics).toMatchObject([{ id: 'r1.out.0', code: 'div-by-zero' }]);
    expect(describeLadderDiagnostic(trace.diagnostics[0])).toContain('除數為 0');
  });
});

describe('trace', () => {
  it('reports power at both sides of every input element and at every output', () => {
    const tags = tagsOf('Start', 'Motor', 'Stop', 'Lamp');
    const program = ld('(Start | Motor) & !Stop => Motor, Lamp');
    tags.set('Motor', true); tags.set('Stop', true);
    const trace = run(program, tags);
    expect(trace.inputs).toEqual({
      'r0.in': { in: true, out: false }, // the series as a whole
      'r0.in.0': { in: true, out: true }, // the parallel group
      'r0.in.0.0': { in: true, out: false }, // Start
      'r0.in.0.1': { in: true, out: true }, // Motor (seal-in branch)
      'r0.in.1': { in: true, out: false }, // !Stop: power arrives but does not pass
    });
    expect(trace.outputs).toEqual({ 'r0.out.0': false, 'r0.out.1': false });
    expect(trace.rungs).toEqual([false]);
    tags.set('Stop', false); tags.set('Motor', true);
    const t2 = run(program, tags);
    expect(t2.inputs['r0.in.1']).toEqual({ in: true, out: true });
    expect(t2.outputs).toEqual({ 'r0.out.0': true, 'r0.out.1': true });
    expect(t2.rungs).toEqual([true]);
  });

  it('elements behind an open contact are still evaluated (in = false)', () => {
    const tags = tagsOf('A', 'B', 'Y');
    tags.set('B', true);
    const trace = run(ld('A & B => Y'), tags);
    expect(trace.inputs['r0.in.1']).toEqual({ in: false, out: false });
  });

  it('never throws for unknown tags: they read FALSE and are listed', () => {
    const tags = tagsOf('A');
    tags.set('A', true);
    const trace = run(ld('A & Ghost => Nowhere ; Missing > 3 => MOV 1 Gone'), tags);
    expect(trace.diagnostics.map((d) => [d.id, d.code, d.subject])).toEqual([
      ['r0.in.1', 'unknown-tag', 'Ghost'],
      ['r0.out.0', 'unknown-tag', 'Nowhere'],
      ['r1.in', 'unknown-tag', 'Missing'],
      ['r1.out.0', 'unknown-tag', 'Gone'],
    ]);
  });
});

describe('ids, walking and usage', () => {
  const program = ld('(Start | Motor) & !Stop => Motor ; Motor => TON T1 3s ; Level > Limit => MOV Level Peak');

  it('ids are path based', () => {
    expect(inputId(2)).toBe('r2.in');
    expect(inputId(2, [0, 1])).toBe('r2.in.0.1');
    expect(outputId(1, 0)).toBe('r1.out.0');
    expect(parseElementId('r2.in.0.1')).toEqual({ rung: 2, side: 'in', path: [0, 1] });
    expect(parseElementId('r0.out.3')).toEqual({ rung: 0, side: 'out', path: [3] });
    expect(parseElementId('r0.out')).toBeNull();
    expect(parseElementId('x')).toBeNull();
    expect(getElement(program, 'r0.in.0.1')).toEqual({ t: 'contact', tag: 'Motor', mode: 'NO' });
    expect(getElement(program, 'r1.out.0')).toEqual({ t: 'timer', fb: 'TON', inst: 'T1', ptMs: 3000 });
    expect(getElement(program, 'r0.in.5')).toBeUndefined();
    expect(getElement(program, 'r9.in')).toBeUndefined();
    const stop = getElement(program, 'r0.in.1')!;
    expect(findElementId(program, stop)).toBe('r0.in.1');
  });

  it('walkLadder visits groups before children and inputs before outputs', () => {
    const seen: string[] = [];
    walkLadder(program, { input: (_el, id) => seen.push(id), output: (_el, id) => seen.push(id) });
    expect(seen).toEqual(['r0.in', 'r0.in.0', 'r0.in.0.0', 'r0.in.0.1', 'r0.in.1', 'r0.out.0', 'r1.in', 'r1.out.0', 'r2.in', 'r2.out.0']);
  });

  it('ladderUsage lists reads, writes and instances', () => {
    expect(ladderUsage(program)).toEqual({
      reads: ['Start', 'Motor', 'Stop', 'Level', 'Limit'],
      writes: ['Motor', 'Peak'],
      instances: [{ inst: 'T1', fb: 'TON', preset: 3000 }],
    });
  });

  it('declareLadderInstances defines the member tags once', () => {
    const tags = tagsOf('Motor');
    declareLadderInstances(program, tags);
    declareLadderInstances(program, tags);
    expect(tags.defs().map((d) => `${d.name}:${d.type}`)).toEqual(['Motor:BOOL', 'T1.Q:BOOL', 'T1.ET:TIME']);
  });
});

describe('validateLadder', () => {
  it('finds unknown tags, type mismatches, writes to inputs and instance problems', () => {
    const tags = new TagTable([
      { name: 'Start', type: 'BOOL', kind: 'input' },
      { name: 'Level', type: 'INT' },
      { name: 'Motor', type: 'BOOL', kind: 'output' },
    ]);
    const program = ld(`
      Start & Level => Motor
      Motr => Start
      Start > 3 => TON T1 1s
      Start => CTU T1 5, TON T1 2s
      Start => Motor, ADD Level 1 Motor
    `);
    program.rungs[4].out[0] = { t: 'reset', inst: 'T9' }; // the text parser itself refuses `RES T9`
    const found = validateLadder(program, tags).map((d) => `${d.id} ${d.code} ${d.severity}`);
    expect(found).toEqual([
      'r3.out.0 instance-conflict error',
      'r3.out.1 duplicate-instance warning',
      'r0.in.1 type-mismatch error',
      'r1.in unknown-tag error',
      'r1.out.0 write-to-input warning',
      'r2.in type-mismatch error',
      'r4.out.0 unknown-instance error',
      'r4.out.1 type-mismatch error',
    ]);
    for (const d of validateLadder(program, tags)) expect(describeLadderDiagnostic(d).length).toBeGreaterThan(5);
  });

  it('accepts a correct program', () => {
    const tags = new TagTable([{ name: 'Start', type: 'BOOL' }, { name: 'Stop', type: 'BOOL' }, { name: 'Motor', type: 'BOOL' }, { name: 'N', type: 'INT' }]);
    const program = ld('(Start | Motor) & !Stop => Motor ; Motor => TON T1 3s ; P(T1.Q) => CTU C1 5 ; C1.CV >= 2 => MOV C1.CV N');
    declareLadderInstances(program, tags);
    expect(validateLadder(program, tags)).toEqual([]);
    expect(validateLadder(program)).toEqual([]);
  });
});
