/** The examples of README.md, executed: if one of these fails, the README is wrong. */
import { describe, expect, it } from 'vitest';
import { IMPROVEMENTS, ProductionLine, SIX_BIG_LOSSES, computeOee, computeTeep, simulateOrderFlow } from './index';

const r4 = (v: number): number => Math.round(v * 1e4) / 1e4;

describe('README examples', () => {
  it('the worked OEE example', () => {
    const r = computeOee({ plannedProductionTimeS: 25200, runTimeS: 22380, idealCycleTimeS: 1, totalCount: 19271, goodCount: 18848 });
    expect([r4(r.availability), r4(r.performance), r4(r.quality), r4(r.oee)]).toEqual([0.8881, 0.8611, 0.978, 0.7479]);
    expect(r.oee).toBeCloseTo(18848 / 25200, 12); // good count × ideal cycle time ÷ planned production time
    expect(r.losses).toEqual({ availabilityLossS: 2820, performanceLossS: 3109, qualityLossS: 423, fullyProductiveTimeS: 18848 });
    expect(2820 + 3109 + 423 + 18848).toBe(25200);
    expect([r.netRunTimeS, r.rejectCount, r.issues]).toEqual([19271, 423, []]);
    const teep = computeTeep(r.oee, 25200, 86400);
    expect([r4(teep.utilization), r4(teep.teep)]).toEqual([0.2917, 0.2181]);
    const bad = computeOee({ plannedProductionTimeS: 25200, runTimeS: 26000, idealCycleTimeS: 1, totalCount: 19271, goodCount: 19300 });
    expect(bad.issues.map((i) => i.code)).toEqual(['run-time-exceeds-planned', 'good-exceeds-total']);
    expect(computeOee({ plannedProductionTimeS: 25200, runTimeS: 22380, idealCycleTimeS: 1.5, totalCount: 19271, goodCount: 18848 }).issues.map((i) => i.code)).toEqual(['performance-above-100']);
  });

  it('a simulated shift', () => {
    const line = new ProductionLine({ seed: 1 });
    line.step(3600);
    expect([line.timeS, line.state, line.counters.totalCount, line.counters.microStops]).toEqual([3600, 'running', 3150, 10]);
    line.runToEnd();
    const r = line.oee();
    expect(line.oeeInput()).toMatchObject({ plannedProductionTimeS: 25200, idealCycleTimeS: 1, totalCount: 18071, goodCount: 17628 });
    expect([r4(r.availability), r4(r.performance), r4(r.quality), r4(r.oee)]).toEqual([0.8136, 0.8814, 0.9755, 0.6995]);
    expect(line.counters).toEqual({ totalCount: 18071, goodCount: 17628, rejectCount: 443, startupRejectCount: 30, breakdowns: 9, changeovers: 1, microStops: 73, starved: 7, blocked: 0 });
    const d = line.durationsS;
    expect(Object.fromEntries(Object.entries(d).map(([k, v]) => [k, Math.round(v)]))).toEqual({ running: 19432, 'micro-stop': 1071, breakdown: 2984, changeover: 1200, starved: 513, blocked: 0, idle: 3600 });
    const big = line.bigLossesS();
    expect(SIX_BIG_LOSSES.map((l) => Math.round(big[l.loss]))).toEqual([3497, 1200, 1071, 1361, 413, 30]);
    expect(Math.round(big['equipment-failure'] + big['setup-and-adjustments'])).toBe(Math.round(r.losses.availabilityLossS));

    const improved = Object.fromEntries(IMPROVEMENTS.map((i) => [i.kind, r4(line.withImprovement(i.kind).runToEnd().oee()[i.factor])]));
    expect(improved).toEqual({ 'preventive-maintenance': 0.8919, 'quick-changeover': 0.8374, 'material-flow': 0.8201, 'minor-stops': 0.9037, speed: 0.9146, quality: 0.9872 });
  });

  it('an order travels down the pyramid and the result comes back', () => {
    const line = new ProductionLine({ seed: 1 }).runToEnd();
    const flow = simulateOrderFlow(
      { orderId: 'PO-1001', material: 'Cola 330 ml', quantity: 18000, dueDate: '2025-01-07' },
      { line: 'Line1', recipe: 'COLA-330', recipeNumber: 12, setpoints: { fillVolumeMl: 330, speedBpm: 120 }, actual: line.oeeInput() },
    );
    expect(flow.workOrder).toEqual({ workOrderId: 'WO-1001-1', orderId: 'PO-1001', line: 'Line1', recipe: 'COLA-330', targetQuantity: 18368, idealRunTimeS: 18368 });
    expect(flow.job).toEqual({ jobId: 1, recipeNumber: 12, targetCount: 18368, setpoints: { fillVolumeMl: 330, speedBpm: 120 } });
    expect(flow.report).toMatchObject({ producedQuantity: 18071, goodQuantity: 17628, scrapQuantity: 443, completed: false, shortfall: 372 });
    expect(flow.messages.map((m) => `${m.step} ${m.from}→${m.to} ${m.direction}: ${m.name}`)).toEqual([
      '1 ERP→MES down: Production order',
      '2 MES→MES internal: Schedule work order',
      '3 MES→SCADA down: Job order',
      '4 SCADA→PLC down: Recipe download',
      '5 PLC→Machine down: Control outputs',
      '6 Machine→PLC up: Sensor inputs',
      '7 PLC→SCADA up: Process data',
      '8 SCADA→MES up: Production data',
      '9 MES→ERP up: Production report',
    ]);
    expect(flow.messages[0]).toMatchObject({ fromLevel: 4, toLevel: 3, isa95Object: 'Operations schedule' });
  });
});
