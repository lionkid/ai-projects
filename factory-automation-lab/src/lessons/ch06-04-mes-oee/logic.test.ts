import { describe, expect, it } from 'vitest';
import {
  IMPROVE_CONFIG, ImprovementStudy, OEE_FIELDS, OPTIONS, ORDER, SHIFT_CONFIG, evaluate, finishedShift, judge, lowestFactor,
  readPercent, restate, runWorkOrder,
} from './logic';

describe('work order', () => {
  it('needs the right recipe and a scrap allowance', () => {
    const ok = runWorkOrder('WATER-600', 12308);
    expect(ok.outcome).toBe('completed');
    expect(ok.flow.job.targetCount).toBe(12308);
    expect(ok.flow.report.producedQuantity).toBe(12308);
    expect(runWorkOrder('WATER-600', ORDER.quantity).outcome).toBe('short');
    expect(runWorkOrder('WATER-600', 14000).outcome).toBe('overproduced');
    const bad = runWorkOrder('WATER-330', 12308);
    expect(bad.outcome).toBe('wrong-recipe');
    expect(bad.flow.report.goodQuantity).toBe(0);
  });
});

describe('answers', () => {
  it('evaluates arithmetic', () => {
    expect(evaluate('(480-60)/2')).toBe(210);
    expect(evaluate('1 × 18,000 ÷ 60')).toBe(300);
    expect(evaluate('2+')).toBeNull();
    expect(evaluate('alert(1)')).toBeNull();
    expect(evaluate('1/0')).toBeNull();
  });
  it('reads ratios and percentages', () => {
    expect(readPercent('0.881')).toBeCloseTo(88.1);
    expect(readPercent('88.1%')).toBeCloseTo(88.1);
    expect(readPercent('370/420')).toBeCloseTo(88.095, 2);
  });
  it('accepts the hand calculation and recognises mistakes', () => {
    const d = finishedShift(SHIFT_CONFIG);
    const m = (s: number): number => Number((s / 60).toFixed(1));
    const run = 420 - m(d.durationsS.breakdown) - m(d.durationsS.changeover);
    const a = run / 420;
    const p = d.input.totalCount / 60 / run;
    const q = d.input.goodCount / d.input.totalCount;
    const answers = { availability: a, performance: p, quality: q, oee: a * p * q };
    for (const f of OEE_FIELDS) expect(judge(f, answers[f] * 100, d).ok).toBe(true);
    expect(judge('availability', (d.durationsS.running / 25200) * 100, d)).toMatchObject({ ok: false, text: expect.stringContaining('短暫停機') });
    expect(judge('oee', ((a + p + q) / 3) * 100, d).ok).toBe(false);
  });
});

describe('improvement study', () => {
  it('moves the bottleneck from availability to performance', () => {
    const s = new ImprovementStudy();
    expect(lowestFactor(s.base.result)).toBe('稼動率');
    expect(s.adopt('preventive-maintenance')).toBeNull();
    OPTIONS.forEach((o) => s.run(o.kind));
    expect(s.adopt('quality')).toBeGreaterThan(0.01);
    expect(s.canDecide).toBe(false);
    OPTIONS.forEach((o) => s.run(o.kind));
    expect(s.adopt('preventive-maintenance')).toBe(0);
    expect(lowestFactor(s.base.result)).toBe('產能效率');
    const gains = OPTIONS.map((o) => s.run(o.kind)!.gain).sort((a, b) => b - a);
    expect(gains[0] - gains[1]).toBeGreaterThan(0.01);
    expect(s.adopt('minor-stops')).toBe(0);
    expect(s.done).toBe(true);
    expect(IMPROVE_CONFIG.seed).toBeDefined();
  });
});

describe('definitions', () => {
  it('flatters the figure without making one more bottle', () => {
    const d = finishedShift(SHIFT_CONFIG);
    expect(restate(d, 1, false).oee).toBeCloseTo(d.result.oee, 6);
    expect(restate(d, 1.1, false).oee / d.result.oee).toBeCloseTo(1.1, 6);
    expect(restate(d, 1.3, false).issues.map((i) => i.code)).toContain('performance-above-100');
    expect(restate(d, 1, true).availability).toBeGreaterThan(d.result.availability);
  });
});
