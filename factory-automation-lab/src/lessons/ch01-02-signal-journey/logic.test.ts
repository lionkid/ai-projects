import { describe, expect, it } from 'vitest';
import {
  BATCH, Journey, comparedBoth, countedAll, pulseMs, stagesMs, sum, surelySeen, totalMs, withinBudget, worstStagesMs,
  type BatchResult, type JourneyConfig,
} from './logic';

function batch(cfg: Partial<JourneyConfig>): BatchResult {
  const j = new Journey(cfg);
  while (j.passed < BATCH) {
    if (j.line.counts.spawned >= BATCH) j.line.spawnPaused = true;
    j.step(0.02);
  }
  j.step(0.5);
  return { cfg: { ...j.cfg }, actual: j.passed, counted: j.count, missed: j.missed };
}

describe('signal journey', () => {
  it('knows the pulse of a 60 mm bottle', () => {
    expect(pulseMs(1.5)).toBeCloseTo(40, 9);
    expect(surelySeen({ speed: 1.5, scanMs: 50, filterMs: 3 })).toBe(false);
    expect(surelySeen({ speed: 1.5, scanMs: 40, filterMs: 3 })).toBe(false);
    expect(surelySeen({ speed: 1.5, scanMs: 30, filterMs: 3 })).toBe(true);
  });

  it('counts every bottle whenever the design rule holds', () => {
    for (const [speed, scanMs, filterMs] of [[1, 50, 3], [2, 25, 3], [1.5, 20, 10], [0.2, 100, 10], [2, 5, 1]]) {
      const r = batch({ speed, scanMs, filterMs });
      expect(r).toMatchObject({ actual: BATCH, counted: BATCH, missed: 0 });
      expect(countedAll(r)).toBe(speed >= 1);
    }
  });

  it('loses bottles when the pulse is shorter than a scan, and the books balance', () => {
    const r = batch({ speed: 2, scanMs: 100 });
    // A 30 ms pulse meets a read every 100 ms about 30 % of the time.
    expect(r.missed).toBeGreaterThan(50);
    expect(r.missed).toBeLessThan(85);
    expect(r.counted + r.missed).toBe(r.actual);
    expect(countedAll(r)).toBe(false);
  });

  it('a pulse shorter than the filter never gets in', () => {
    expect(batch({ speed: 2, scanMs: 5, filterMs: 40 }).counted).toBe(0);
  });

  it('does not depend on the step size', () => {
    const run = (dt: number): number[] => {
      const j = new Journey({ speed: 1.7, scanMs: 45 });
      for (let i = 0; i < Math.round(30 / dt); i++) j.step(dt);
      return [j.passed, j.count, j.missed, j.bitCount, j.scadaCount, j.messages];
    };
    expect(run(0.1)).toEqual(run(0.02));
  });

  it('polling the sensor bit loses bottles, polling the register does not', () => {
    const j = new Journey({ speed: 0.5, pollS: 1 });
    j.step(30);
    j.line.speed = 0;
    j.step(1.1);
    expect(j.scadaCount).toBe(j.arrived);
    expect(j.arrived - j.bitCount).toBeGreaterThan(10);
    const bit = { source: 'bit' as const, pollS: 1, actual: j.arrived, got: j.bitCount };
    const reg = { source: 'count' as const, pollS: 1, actual: j.arrived, got: j.scadaCount };
    expect(comparedBoth([bit])).toBe(false);
    expect(comparedBoth([reg, reg])).toBe(false);
    expect(comparedBoth([bit, reg])).toBe(true);
  });

  it('measures the latency of every stage, never above the worst case', () => {
    const cases: [Partial<JourneyConfig>, boolean][] = [
      [{ pollS: 0.5, publish: { type: 'change', delta: 1 } }, true],
      [{ pollS: 1, publish: { type: 'change', delta: 1 } }, false],
      [{ pollS: 0.2, publish: { type: 'interval', everyS: 1 } }, false],
      [{ pollS: 0.2, publish: { type: 'change', delta: 10 } }, false],
      [{ pollS: 1, publish: { type: 'interval', everyS: 5 } }, false],
    ];
    for (const [cfg, ok] of cases) {
      const j = new Journey(cfg);
      j.step(60);
      expect(j.finished.length).toBeGreaterThan(40);
      const worst = worstStagesMs(j.cfg);
      for (const x of j.finished) {
        const s = stagesMs(x);
        expect(sum(s)).toBeCloseTo(totalMs(x), 6);
        expect(totalMs(x)).toBeLessThanOrEqual(sum(worst) + 1e-6);
        expect(Math.min(...s)).toBeGreaterThanOrEqual(-1e-6);
      }
      expect(withinBudget(j)).toBe(ok);
    }
  });

  it('report by exception sends no repeated values', () => {
    const rbe = new Journey({ pollS: 0.2, publish: { type: 'change', delta: 1 } });
    const fixed = new Journey({ speed: 0.2, publish: { type: 'interval', everyS: 1 } });
    rbe.step(30); fixed.step(30);
    expect(rbe.repeats).toBe(0);
    expect(fixed.repeats).toBeGreaterThan(5);
  });
});
