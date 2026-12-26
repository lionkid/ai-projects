import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LINE_CONFIG, IMPROVEMENTS, ISA95_LEVELS, LINE_TIME_KINDS, OEE_WORLD_CLASS, ORDER_SYSTEM_LEVEL, ProductionLine, SIX_BIG_LOSSES,
  computeOee, computeTeep, describeBigLoss, describeImprovement, describeIsa95Level, describeLineTime, describeOeeFactor, describeOeeIssue, describeOrderFlowMessage,
  lossFactor, simulateOrderFlow, type ImprovementKind, type LineSegment,
} from './index';

/** 480 min shift, 60 min of planned breaks, 47 min of stops, ideal cycle 1.0 s, 19 271 parts, 18 848 good. */
const EXAMPLE = { plannedProductionTimeS: (480 - 60) * 60, runTimeS: (480 - 60 - 47) * 60, idealCycleTimeS: 1.0, totalCount: 19271, goodCount: 18848 };
const sum = (xs: number[]): number => xs.reduce((a, b) => a + b, 0);
const span = (segs: LineSegment[]): number => sum(segs.map((s) => s.endS - s.startS));

describe('computeOee', () => {
  it('reproduces the worked example', () => {
    const r = computeOee(EXAMPLE);
    expect(r.availability).toBeCloseTo(22380 / 25200, 12); // 373 min of 420 min
    expect(r.availability).toBeCloseTo(0.888095, 6);
    expect(r.performance).toBeCloseTo(19271 / 22380, 12);
    expect(r.performance).toBeCloseTo(0.861081, 6);
    expect(r.quality).toBeCloseTo(18848 / 19271, 12);
    expect(r.quality).toBeCloseTo(0.97805, 6);
    expect(r.oee).toBeCloseTo(18848 / 25200, 12); // good parts × ideal cycle ÷ planned time
    expect(r.oee).toBeCloseTo(0.747937, 6);
    expect(r.losses).toEqual({ availabilityLossS: 2820, performanceLossS: 3109, qualityLossS: 423, fullyProductiveTimeS: 18848 });
    expect(sum(Object.values(r.losses))).toBe(25200); // the breakdown accounts for every planned second
    expect([r.netRunTimeS, r.rejectCount, r.issues]).toEqual([19271, 423, []]);
  });
  it('is 100 % for a perfect shift and 0 when nothing ran or nothing was made', () => {
    expect(computeOee({ plannedProductionTimeS: 3600, runTimeS: 3600, idealCycleTimeS: 2, totalCount: 1800, goodCount: 1800 })).toMatchObject({ availability: 1, performance: 1, quality: 1, oee: 1 });
    expect(computeOee({ plannedProductionTimeS: 3600, runTimeS: 0, idealCycleTimeS: 2, totalCount: 0, goodCount: 0 })).toMatchObject({ availability: 0, performance: 0, quality: 0, oee: 0, issues: [] });
    expect(computeOee({ plannedProductionTimeS: 0, runTimeS: 0, idealCycleTimeS: 1, totalCount: 0, goodCount: 0 }).oee).toBe(0);
  });
  it('flags implausible inputs instead of hiding them', () => {
    const fast = computeOee({ plannedProductionTimeS: 3600, runTimeS: 3000, idealCycleTimeS: 2, totalCount: 1800, goodCount: 1800 });
    expect(fast.performance).toBeCloseTo(1.2, 12); // 3600 s of ideal work in 3000 s: the ideal cycle time is wrong
    expect(fast.issues.map((i) => i.code)).toEqual(['performance-above-100']);
    expect(describeOeeIssue(fast.issues[0])).toContain('理想週期時間');
    expect(computeOee({ ...EXAMPLE, runTimeS: 30000 }).issues.map((i) => i.code)).toEqual(['run-time-exceeds-planned']);
    expect(computeOee({ ...EXAMPLE, goodCount: 20000 }).issues.map((i) => i.code)).toEqual(['good-exceeds-total']);
    expect(computeOee({ ...EXAMPLE, totalCount: -1 })).toMatchObject({ oee: 0, issues: [{ code: 'invalid-input' }] });
    expect(computeOee({ ...EXAMPLE, runTimeS: NaN }).issues[0].code).toBe('invalid-input');
  });
  it('computes TEEP from the calendar time', () => {
    const { oee } = computeOee(EXAMPLE);
    const teep = computeTeep(oee, 25200, 24 * 3600); // one 7 h shift of production in a 24 h day
    expect(teep.utilization).toBeCloseTo(25200 / 86400, 12);
    expect(teep.teep).toBeCloseTo(18848 / 86400, 12);
    expect(computeTeep(0.5, 100, 0)).toEqual({ utilization: 0, teep: 0 });
    expect(OEE_WORLD_CLASS.availability * OEE_WORLD_CLASS.performance * OEE_WORLD_CLASS.quality).toBeCloseTo(0.846, 3);
  });
  it('maps the six big losses to the three factors', () => {
    expect(SIX_BIG_LOSSES.map((l) => [l.loss, l.factor])).toEqual([
      ['equipment-failure', 'availability'], ['setup-and-adjustments', 'availability'], ['idling-and-minor-stops', 'performance'],
      ['reduced-speed', 'performance'], ['process-defects', 'quality'], ['reduced-yield', 'quality'],
    ]);
    expect(lossFactor('reduced-speed')).toBe('performance');
    for (const l of SIX_BIG_LOSSES) expect(describeBigLoss(l.loss).length).toBeGreaterThan(10);
    expect(describeOeeFactor('availability')).toContain('Availability');
    expect(describeOeeFactor('performance')).toContain('Performance');
    expect(describeOeeFactor('quality')).toContain('Quality');
  });
});

describe('ProductionLine', () => {
  it('is reproducible for a seed and different between seeds', () => {
    const a = new ProductionLine({ seed: 42 }).runToEnd();
    const b = new ProductionLine({ seed: 42 }).runToEnd();
    const c = new ProductionLine({ seed: 43 }).runToEnd();
    expect(a.timeline).toEqual(b.timeline);
    expect(a.counters).toEqual(b.counters);
    expect(a.oeeInput()).toEqual(b.oeeInput());
    expect(c.timeline).not.toEqual(a.timeline);
    expect(c.counters.totalCount).not.toBe(a.counters.totalCount);
  });
  it('does not depend on how the time is sliced', () => {
    const whole = new ProductionLine({ seed: 7 }).runToEnd();
    const sliced = new ProductionLine({ seed: 7 });
    while (!sliced.finished) sliced.step(0.25 + (sliced.timeS % 7)); // irregular steps
    expect(sliced.timeS).toBe(28800);
    expect(sliced.counters).toEqual(whole.counters);
    expect(sliced.oeeInput()).toEqual(whole.oeeInput());
    expect(sliced.timeline).toEqual(whole.timeline);
    sliced.step(100);
    expect(sliced.timeS).toBe(28800); // the clock stops at the end of the shift
  });
  it('has a gapless timeline that adds up to the shift length', () => {
    for (const seed of [1, 2, 3, 99]) {
      const line = new ProductionLine({ seed }).runToEnd();
      const t = line.timeline;
      expect(t[0].startS).toBe(0);
      expect(t[t.length - 1].endS).toBe(28800);
      for (let i = 1; i < t.length; i++) expect(t[i].startS).toBe(t[i - 1].endS);
      expect(t.every((s) => s.endS > s.startS)).toBe(true);
      expect(span(t)).toBeCloseTo(28800, 6);
      expect(sum(Object.values(line.durationsS))).toBeCloseTo(28800, 6);
      expect(t.every((s) => (s.state === 'down') === (s.reason !== undefined))).toBe(true);
      expect(line.fullTimeline).toEqual(t);
    }
  });
  it('keeps the planned breaks where they were planned and pauses everything during them', () => {
    const line = new ProductionLine({ seed: 5 }).runToEnd();
    const idle = line.timeline.filter((s) => s.state === 'idle');
    expect(idle.map((s) => [s.startS, s.endS])).toEqual([[7200, 8100], [14400, 16200], [22500, 23400]]);
    expect(line.durationsS.idle).toBe(3600);
    expect(line.oeeInput().plannedProductionTimeS).toBe(25200); // 480 − 60 min
    // The changeover is planned at 3 h; it starts there or right after a stop that was in progress.
    const changeover = line.timeline.filter((s) => s.reason === 'changeover');
    expect(changeover[0].startS).toBeGreaterThanOrEqual(10800);
    expect(changeover[0].startS).toBeLessThan(10800 + 900);
    expect(span(changeover)).toBeCloseTo(1200, 6);
    expect(line.counters.changeovers).toBe(1);
  });
  it('feeds computeOee: micro-stops count as run time, stops and breaks do not', () => {
    const line = new ProductionLine({ seed: 3 }).runToEnd();
    const d = line.durationsS;
    const input = line.oeeInput();
    expect(input.runTimeS).toBeCloseTo(d.running + d['micro-stop'], 9);
    expect(input.plannedProductionTimeS - input.runTimeS).toBeCloseTo(d.breakdown + d.changeover + d.starved + d.blocked, 6);
    expect(input.idealCycleTimeS).toBe(1);
    expect(input.totalCount).toBe(Math.floor(d.running * 0.93 + 1e-9)); // 0.93 parts per running second
    const c = line.counters;
    expect(c.goodCount + c.rejectCount).toBe(c.totalCount);
    expect(c.startupRejectCount).toBe(30); // after the one changeover
    const oee = line.oee();
    expect(oee.issues).toEqual([]);
    // Plausible ranges for the default line (see the estimate in the README).
    expect(oee.availability).toBeGreaterThan(0.7);
    expect(oee.availability).toBeLessThan(0.92);
    expect(oee.performance).toBeGreaterThan(0.85);
    expect(oee.performance).toBeLessThan(0.91);
    expect(oee.quality).toBeGreaterThan(0.97);
    expect(oee.quality).toBeLessThan(0.985);
    expect(oee.oee).toBeCloseTo(oee.availability * oee.performance * oee.quality, 12);
    // Six big losses: together they are exactly the time that did not make good parts.
    const losses = line.bigLossesS();
    expect(sum(Object.values(losses))).toBeCloseTo(input.plannedProductionTimeS - oee.losses.fullyProductiveTimeS, 6);
    expect(losses['setup-and-adjustments']).toBeCloseTo(1200, 6);
    expect(losses['reduced-yield']).toBe(30);
    expect(losses['idling-and-minor-stops']).toBeCloseTo(d['micro-stop'], 9);
    expect(losses['reduced-speed'] / d.running).toBeCloseTo(0.07, 3); // 7 % slower than ideal
  });
  it('counts up during the shift and can be scrubbed', () => {
    const line = new ProductionLine({ seed: 9 });
    expect(line.counters).toMatchObject({ totalCount: 0, goodCount: 0, breakdowns: 0 });
    expect(line.timeline).toEqual([]);
    expect(line.oee().oee).toBe(0);
    let last = 0;
    for (let k = 0; k < 16; k++) {
      line.step(1800);
      expect(line.counters.totalCount).toBeGreaterThanOrEqual(last);
      last = line.counters.totalCount;
      expect(span(line.timeline)).toBeCloseTo(line.timeS, 6);
    }
    const end = line.counters;
    line.seek(7500); // inside the first break
    expect(line.state).toBe('idle');
    expect(line.reason).toBeUndefined();
    expect(line.current).toMatchObject({ startS: 7200, endS: 8100 });
    expect(line.counters.totalCount).toBeLessThan(end.totalCount);
    line.reset();
    expect(line.timeS).toBe(0);
    expect(line.runToEnd().counters).toEqual(end);
  });
  it('follows its parameters in the obvious direction', () => {
    const perfect = new ProductionLine({ plannedBreaks: [], changeovers: [], mtbfS: 0, microStopsPerHour: 0, starvedPerHour: 0, blockedPerHour: 0, speedFactor: 1, rejectRate: 0, shiftLengthS: 3600, idealCycleTimeS: 2 }).runToEnd();
    expect(perfect.timeline).toEqual([{ startS: 0, endS: 3600, state: 'running' }]);
    expect(perfect.counters).toMatchObject({ totalCount: 1800, goodCount: 1800, rejectCount: 0 });
    expect(perfect.oee()).toMatchObject({ availability: 1, performance: 1, quality: 1, oee: 1 });
    const slow = new ProductionLine({ ...perfect.config, speedFactor: 0.8 }).runToEnd();
    expect(slow.counters.totalCount).toBe(1440);
    expect(slow.oee().performance).toBeCloseTo(0.8, 12);
    const scrappy = new ProductionLine({ ...perfect.config, rejectRate: 1 }).runToEnd();
    expect(scrappy.oee()).toMatchObject({ availability: 1, performance: 1, quality: 0, oee: 0 });
    const changed = new ProductionLine({ ...perfect.config, changeovers: [{ atS: 600, durationS: 300 }], startupRejects: 10 }).runToEnd();
    expect(changed.timeline).toEqual([{ startS: 0, endS: 600, state: 'running' }, { startS: 600, endS: 900, state: 'down', reason: 'changeover' }, { startS: 900, endS: 3600, state: 'running' }]);
    expect(changed.counters).toMatchObject({ totalCount: 1650, goodCount: 1640, startupRejectCount: 10, changeovers: 1 });
    expect(changed.oee().availability).toBeCloseTo(3300 / 3600, 12);
    // A stop that is in progress when the break starts is paused and counted once.
    const paused = new ProductionLine({ ...perfect.config, plannedBreaks: [{ startS: 700, durationS: 500 }], changeovers: [{ atS: 600, durationS: 300 }] }).runToEnd();
    expect(paused.timeline).toEqual([
      { startS: 0, endS: 600, state: 'running' }, { startS: 600, endS: 700, state: 'down', reason: 'changeover' }, { startS: 700, endS: 1200, state: 'idle' },
      { startS: 1200, endS: 1400, state: 'down', reason: 'changeover', continued: true }, { startS: 1400, endS: 3600, state: 'running' },
    ]);
    expect(paused.counters.changeovers).toBe(1);
    expect(paused.oeeInput()).toMatchObject({ plannedProductionTimeS: 3100, runTimeS: 2800 });
  });
  it('produces breakdowns in line with MTBF and MTTR on average', () => {
    // Long run without anything else: availability → MTBF / (MTBF + MTTR) = 2700 / 3060 = 0.882.
    const line = new ProductionLine({ seed: 11, shiftLengthS: 400 * 3600, plannedBreaks: [], changeovers: [], microStopsPerHour: 0, starvedPerHour: 0, blockedPerHour: 0 }).runToEnd();
    expect(line.oee().availability).toBeCloseTo(0.882, 1);
    const repairs = line.timeline.filter((s) => s.reason === 'breakdown');
    expect(line.counters.breakdowns).toBe(repairs.length);
    expect(span(repairs) / repairs.length).toBeGreaterThan(330);
    expect(span(repairs) / repairs.length).toBeLessThan(390); // mean time to repair 360 s
    expect(Math.min(...repairs.map((s) => s.endS - s.startS))).toBeGreaterThanOrEqual(180 - 1e-6); // ±50 %
  });
  it('produces every kind of stop at its configured rate on average', () => {
    const n = 200;
    const mean = { breakdowns: 0, starved: 0, blocked: 0, microStops: 0 };
    for (let seed = 1; seed <= n; seed++) {
      const c = new ProductionLine({ seed }).runToEnd().counters;
      mean.breakdowns += c.breakdowns / n;
      mean.starved += c.starved / n;
      mean.blocked += c.blocked / n;
      mean.microStops += c.microStops / n;
    }
    // One stop per (mean gap + mean duration) of the 25 200 s planned production time:
    expect(Math.abs(mean.breakdowns - 25200 / (2700 + 360))).toBeLessThan(0.6); // 8.2
    expect(Math.abs(mean.starved - 25200 / (3600 + 60))).toBeLessThan(0.6); // 6.9
    expect(Math.abs(mean.blocked - 25200 / (7200 + 90))).toBeLessThan(0.5); // 3.5
    // Micro-stops only show while nothing else stops the line (about 82 % of the time): 25 200 / (300 + 15) × 0.82 ≈ 66.
    expect(Math.abs(mean.microStops - 66)).toBeLessThan(4);
  });

  it('improvements move the factor they are meant to move', () => {
    const gain: Record<string, number> = {};
    const seeds = [1, 2, 3, 4, 5, 6, 7, 8];
    for (const seed of seeds) {
      const base = new ProductionLine({ seed }).runToEnd();
      const b = base.oee();
      for (const { kind, factor } of IMPROVEMENTS) {
        const improved = base.withImprovement(kind).runToEnd();
        const r = improved.oee();
        expect(improved.config.seed).toBe(seed);
        expect(r[factor], `${kind} seed ${seed}`).toBeGreaterThan(b[factor]);
        expect(r.oee, `${kind} seed ${seed}`).toBeGreaterThan(b.oee);
        for (const other of ['availability', 'performance', 'quality'] as const) {
          if (other !== factor) expect(Math.abs(r[other] - b[other]), `${kind} → ${other}, seed ${seed}`).toBeLessThan(0.01);
        }
        gain[kind] = (gain[kind] ?? 0) + (r[factor] - b[factor]) / seeds.length;
      }
    }
    // Average gains in points of the intended factor, against rough expectations from the parameters:
    expect(gain['preventive-maintenance']).toBeGreaterThan(0.04); // breakdowns cost ≈ 12 % of the time; halved and shortened
    expect(gain['quick-changeover']).toBeCloseTo(600 / 25200, 2); // 10 of 420 minutes
    expect(gain['material-flow']).toBeGreaterThan(0.005);
    expect(gain['minor-stops']).toBeCloseTo(0.93 * 0.025, 2); // micro-stops ≈ 5 % of the run time, halved
    expect(gain.speed).toBeCloseTo(0.035 * 0.95, 2); // half of the 7 % speed gap
    expect(gain.quality).toBeGreaterThan(0.008); // 2 % rejects halved
  });
  it('shares the random draws between scenarios', () => {
    const base = new ProductionLine({ seed: 4 }).runToEnd();
    // Quality work changes no stop and no count: availability and performance are identical.
    const quality = base.withImprovement('quality').runToEnd();
    expect(quality.timeline).toEqual(base.timeline);
    expect(quality.counters.totalCount).toBe(base.counters.totalCount);
    expect(quality.counters.startupRejectCount).toBe(15);
    expect(quality.counters.rejectCount).toBeLessThan(base.counters.rejectCount * 0.6);
    // Speed and minor-stop work leave every stop where it was: availability is identical.
    for (const kind of ['speed', 'minor-stops'] as ImprovementKind[]) {
      const improved = base.withImprovement(kind).runToEnd();
      expect(improved.oee().availability).toBe(base.oee().availability);
      expect(improved.timeline.filter((s) => s.state === 'down')).toEqual(base.timeline.filter((s) => s.state === 'down'));
    }
    expect(base.withImprovement('speed').config.speedFactor).toBeCloseTo(0.965, 12);
    expect(base.withImprovement('minor-stops').runToEnd().counters.microStops).toBeLessThan(base.counters.microStops * 0.7);
    // Maintenance: the same failures, but half as often and repaired faster.
    const maintained = base.withImprovement('preventive-maintenance').runToEnd();
    expect(maintained.counters.breakdowns).toBeLessThan(base.counters.breakdowns);
    expect(maintained.durationsS.breakdown).toBeLessThan(base.durationsS.breakdown * 0.6);
    expect(base.withImprovement('quick-changeover').runToEnd().durationsS.changeover).toBeCloseTo(600, 6);
    expect(base.withImprovement('material-flow').runToEnd().counters.starved).toBeLessThanOrEqual(base.counters.starved);
    expect(base.config).toEqual({ ...DEFAULT_LINE_CONFIG, seed: 4 }); // the original is untouched
  });
  it('has zh-TW labels', () => {
    for (const { kind } of IMPROVEMENTS) expect(describeImprovement(kind).length).toBeGreaterThan(10);
    expect(LINE_TIME_KINDS.map(describeLineTime)).toHaveLength(7);
    expect(describeLineTime('starved')).toContain('等料');
  });
});

describe('order flow ERP → MES → PLC → report', () => {
  const order = { orderId: 'PO-1001', material: 'Cola 330 ml', quantity: 18000, dueDate: '2025-01-07' };
  const options = { line: 'Line1', recipe: 'COLA-330', recipeNumber: 12, setpoints: { fillVolumeMl: 330, speedBpm: 120 }, actual: EXAMPLE };
  it('turns an order into a work order and a PLC job, with a scrap allowance', () => {
    const flow = simulateOrderFlow(order, options);
    // 18 000 good units at 2 % expected scrap: 18 000 / 0.98 = 18 367.3 → start 18 368.
    expect(flow.workOrder).toEqual({ workOrderId: 'WO-1001-1', orderId: 'PO-1001', line: 'Line1', recipe: 'COLA-330', targetQuantity: 18368, idealRunTimeS: 18368 });
    expect(flow.job).toEqual({ jobId: 1, recipeNumber: 12, targetCount: 18368, setpoints: { fillVolumeMl: 330, speedBpm: 120 } });
    expect(simulateOrderFlow({ ...order, quantity: 9800 }, { ...options, expectedScrapRate: 0.02 }).workOrder.targetQuantity).toBe(10000);
    expect(simulateOrderFlow(order, { ...options, expectedScrapRate: 0 }).workOrder.targetQuantity).toBe(18000);
  });
  it('reports the result back up', () => {
    const { report } = simulateOrderFlow(order, options);
    expect(report).toMatchObject({ orderId: 'PO-1001', workOrderId: 'WO-1001-1', producedQuantity: 19271, goodQuantity: 18848, scrapQuantity: 423, completed: true, shortfall: 0, runTimeS: 22380, downTimeS: 2820 });
    expect(report.oee).toBeCloseTo(0.747937, 6);
    const short = simulateOrderFlow({ ...order, quantity: 20000 }, options).report;
    expect([short.completed, short.shortfall]).toEqual([false, 1152]);
  });
  it('lists the messages with their levels: five on the way down, four back up', () => {
    const { messages } = simulateOrderFlow(order, options);
    expect(messages.map((m) => [m.step, m.from, m.to, m.fromLevel, m.toLevel, m.direction])).toEqual([
      [1, 'ERP', 'MES', 4, 3, 'down'], [2, 'MES', 'MES', 3, 3, 'internal'], [3, 'MES', 'SCADA', 3, 2, 'down'], [4, 'SCADA', 'PLC', 2, 1, 'down'], [5, 'PLC', 'Machine', 1, 0, 'down'],
      [6, 'Machine', 'PLC', 0, 1, 'up'], [7, 'PLC', 'SCADA', 1, 2, 'up'], [8, 'SCADA', 'MES', 2, 3, 'up'], [9, 'MES', 'ERP', 3, 4, 'up'],
    ]);
    expect(messages.map((m) => m.isa95Object)).toEqual(['Operations schedule', 'Work schedule', 'Job order', undefined, undefined, undefined, undefined, 'Job response', 'Operations performance']);
    expect(messages[0].summary).toBe('PO-1001: 18000 × Cola 330 ml, due 2025-01-07');
    expect(messages[3].summary).toBe('fillVolumeMl = 330, speedBpm = 120');
    expect(messages[8].summary).toBe('PO-1001: 18848 good, 423 scrap, OEE 74.8 %');
    expect(messages[8].payload).toMatchObject({ goodQuantity: 18848 });
    for (const m of messages) expect(describeOrderFlowMessage(m).length).toBeGreaterThan(15);
    expect(ORDER_SYSTEM_LEVEL).toEqual({ ERP: 4, MES: 3, SCADA: 2, PLC: 1, Machine: 0 });
    expect(ISA95_LEVELS[3].systems).toContain('MES');
    for (const level of [0, 1, 2, 3, 4] as const) expect(describeIsa95Level(level)).toContain(`Level ${level}`);
  });
  it('accepts the result of a simulated shift', () => {
    const line = new ProductionLine({ seed: 2 }).runToEnd();
    const flow = simulateOrderFlow(order, { ...options, actual: line.oeeInput() });
    expect(flow.report.producedQuantity).toBe(line.counters.totalCount);
    expect(flow.report.oee).toBeCloseTo(line.oee().oee, 12);
  });
});
