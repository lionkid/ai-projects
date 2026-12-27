import { describe, expect, it } from 'vitest';
import { PlcRuntime } from '@/sim/plc';
import {
  BatchCell, LANG_TAGS, SCAN_MS, langLadder, langSt, SRC_COMPLETE, SRC_FILL_B_GAP, SRC_MIX_5S, SRC_NO_STOP, SRC_WITH_STOP, compile, judgeAbort, judgeMixTime,
  judgeRatio, runOneBatch,
} from './logic';

const startBatch = (cell: BatchCell): void => { cell.inputs.start = true; cell.run(0.2); cell.inputs.start = false; };

describe('ST sources', () => {
  it('all compile without errors or warnings', () => {
    for (const src of [SRC_COMPLETE, SRC_FILL_B_GAP, SRC_MIX_5S, SRC_WITH_STOP]) {
      const c = compile(src);
      expect(c.errors).toEqual([]);
      expect(c.warnings).toEqual([]);
    }
  });
  it('reports compile errors with their line', () => {
    const c = compile(SRC_COMPLETE.replace('Step := 2;', 'Step = 2;'));
    expect(c.ok).toBe(false);
    expect(c.errors[0].line).toBe(9);
  });
});

describe('the complete sequence', () => {
  it('fills A, fills B, mixes 10 s, drains and returns to step 0', () => {
    const cell = new BatchCell(compile(SRC_COMPLETE).program!);
    startBatch(cell);
    const seen: number[] = [];
    cell.run(40, () => { if (seen[seen.length - 1] !== cell.step) seen.push(cell.step); return cell.reports.length > 0; });
    expect(seen).toEqual([1, 2, 3, 4, 0]);
    const r = cell.lastReport!;
    expect(r.litresA).toBeCloseTo(240, 0);
    expect(r.litresB).toBeCloseTo(240, 0);
    expect(r.mixedS).toBeCloseTo(10, 1);
    expect(r.clean).toBe(true);
    expect(cell.time).toBeGreaterThan(28);
    expect(cell.time).toBeLessThan(32);
    cell.run(0.1);
    expect(cell.step).toBe(0);
    expect(cell.idleEmpty).toBe(true);
    expect(judgeRatio(r).ok).toBe(true);
    expect(judgeMixTime(r).ok).toBe(false);
  });
  it('marks the executed lines of the active step', () => {
    const cell = new BatchCell(compile(SRC_COMPLETE).program!);
    cell.tick();
    expect([...cell.plc.executedLines('main')]).toEqual(expect.arrayContaining([5, 6, 7, 18, 21, 22, 23, 24]));
    startBatch(cell);
    expect([...cell.plc.executedLines('main')]).toContain(8);
    expect([...cell.plc.executedLines('main')]).not.toContain(6);
  });
});

describe('step 3: the gap', () => {
  it('the template gets stuck in step 2 with the level at 40 %', () => {
    const r = runOneBatch(SRC_FILL_B_GAP, 60)!;
    expect(r.report).toBeNull();
    expect(r.cell.step).toBe(2);
    expect(r.cell.level).toBeCloseTo(40, 0);
    expect(r.cell.stepAge).toBeGreaterThan(50);
  });
  it('opening the valve without a transition overflows', () => {
    const r = runOneBatch(SRC_FILL_B_GAP.replace('FALSE;', '(Step = 2);'), 60)!;
    expect(r.report).toBeNull();
    expect(r.cell.spilled).toBe(true);
  });
  it('a wrong threshold gives the wrong ratio', () => {
    const r = runOneBatch(SRC_COMPLETE.replace('80.0', '70.0'))!;
    expect(judgeRatio(r.report).ok).toBe(false);
    expect(judgeRatio(r.report).reason).toContain('不是 1：1');
  });
  it('the complete program passes', () => {
    expect(judgeRatio(runOneBatch(SRC_COMPLETE)!.report).ok).toBe(true);
  });
});

describe('step 4: mixing time', () => {
  it('accepts 5 s and rejects 10 s, 4 s and 6 s', () => {
    expect(judgeMixTime(runOneBatch(SRC_MIX_5S)!.report).ok).toBe(true);
    for (const t of ['T#10s', 'T#4s', 'T#6s', 'T#500ms']) {
      expect(judgeMixTime(runOneBatch(SRC_MIX_5S.replace('T#5s', t))!.report).ok, t).toBe(false);
    }
  });
  it('a batch that was stopped or drained by hand does not count', () => {
    const cell = new BatchCell(compile(SRC_WITH_STOP).program!);
    startBatch(cell);
    cell.run(3);
    cell.inputs.stop = true; cell.run(0.3); cell.inputs.stop = false;
    expect(cell.step).toBe(0);
    cell.inputs.manualDrain = true;
    cell.run(30, () => cell.tank.empty);
    cell.inputs.manualDrain = false;
    cell.run(0.1);
    expect(cell.lastReport?.clean).toBe(false);
    expect(judgeRatio(cell.lastReport).ok).toBe(false);
    startBatch(cell);                                 // the next batch is clean again
    cell.run(40, () => cell.reports.length > 1);
    expect(judgeMixTime(cell.lastReport).ok).toBe(true);
  });
});

describe('claims made in the lesson text', () => {
  it('PT without the T# prefix does not compile', () => {
    expect(compile(SRC_COMPLETE.replace('T#10s', '5')).ok).toBe(false);
  });
  it('a threshold of 120 % overflows', () => {
    const r = runOneBatch(SRC_WITH_STOP.replace('80.0', '120.0'), 40)!;
    expect(r.report).toBeNull();
    expect(r.cell.spilled).toBe(true);
  });
});

describe('step 5: stop request', () => {
  it('rejects the program without stop handling', () => {
    expect(judgeAbort(SRC_NO_STOP).ok).toBe(false);
  });
  it('accepts the stop after the CASE, and a stop wrapped around the CASE', () => {
    expect(judgeAbort(SRC_WITH_STOP)).toEqual({ ok: true, reason: '' });
    const wrapped = SRC_NO_STOP.replace('CASE Step OF', 'IF Stop THEN\n  Step := 0;\nELSE\nCASE Step OF').replace('END_CASE;', 'END_CASE;\nEND_IF;');
    expect(compile(wrapped).ok).toBe(true);
    expect(judgeAbort(wrapped).ok).toBe(true);
  });
  it('rejects a stop in front of the CASE (Start wins) and a stop that only closes the valves', () => {
    const before = SRC_NO_STOP.replace('CASE Step OF', 'IF Stop THEN Step := 0; END_IF;\nCASE Step OF');
    expect(judgeAbort(before).reason).toContain('同時');
    const valvesOnly = SRC_NO_STOP.replace('ValveA     := (Step = 1);', 'ValveA     := (Step = 1) AND NOT Stop;');
    expect(judgeAbort(valvesOnly).ok).toBe(false);
  });
  it('rejects a stop that only pauses the sequence', () => {
    const pause = SRC_NO_STOP
      .replace('ValveA     := (Step = 1);', 'ValveA     := (Step = 1) AND NOT Stop;')
      .replace('ValveB     := (Step = 2);', 'ValveB     := (Step = 2) AND NOT Stop;')
      .replace('Agitator   := (Step = 3);', 'Agitator   := (Step = 3) AND NOT Stop;')
      .replace('DrainValve := (Step = 4);', 'DrainValve := (Step = 4) AND NOT Stop;');
    expect(compile(pause).ok).toBe(true);
    expect(judgeAbort(pause).ok).toBe(false);
  });
  it('is fast enough to run on a download', () => {
    const t0 = performance.now();
    judgeAbort(SRC_WITH_STOP);
    expect(performance.now() - t0).toBeLessThan(400);
  });
});

describe('step 6: the same circuit in LD and ST', () => {
  it('both programs agree on every input sequence', () => {
    const a = new PlcRuntime({ tags: LANG_TAGS, scanMs: SCAN_MS });
    const b = new PlcRuntime({ tags: LANG_TAGS, scanMs: SCAN_MS });
    a.load('main', langLadder());
    b.load('main', langSt());
    const seen: boolean[] = [];
    for (const [start, stopPb] of [[false, true], [true, true], [false, true], [false, false], [false, true], [true, false], [false, true]]) {
      for (const plc of [a, b]) { plc.setInput('Start', start); plc.setInput('StopPB', stopPb); plc.scan(); }
      expect(a.getOutput('Motor')).toBe(b.getOutput('Motor'));
      seen.push(a.getOutput('Motor') === true);
    }
    expect(seen).toEqual([false, true, true, false, false, false, false]);
  });
});
