import { describe, expect, it } from 'vitest';
import {
  DECIDERS, DEVICE_CARDS, DEVICES, HUNT, Hunt, LEVEL_IDS, LEVELS, LINKS, ORDER_SIZES, OrderTrace, ROUTES, TIME_CARDS,
  acceptedLevels, frameLabel, hitsBottle, hoursMinutes, levelOf, messageText, runOrder, thousands, travelMm,
} from './logic';

describe('levels and plant data', () => {
  it('lists the five levels from the top of the pyramid down', () => {
    expect(LEVELS.map((l) => l.n)).toEqual([4, 3, 2, 1, 0]);
    expect(LEVEL_IDS).toEqual(['l4', 'l3', 'l2', 'l1', 'l0']);
    expect(levelOf('l1').name).toBe('L1 控制層');
  });

  it('puts every device on the level the curriculum gives it', () => {
    const level = Object.fromEntries(DEVICES.map((d) => [d.id, d.level]));
    expect(level).toEqual({
      erp: 'l4', mes1: 'l3', hist: 'l3', scada1: 'l2', hmi1: 'l2', plc1: 'l1', rio1: 'l1', vfd1: 'l1', b1: 'l0', y1: 'l0', lt1: 'l0', m1: 'l0',
    });
    for (const id of LEVEL_IDS) expect(DEVICES.some((d) => d.level === id), id).toBe(true);
  });

  it('links only devices that exist, between the same or neighbouring levels', () => {
    const n = (id: string): number => levelOf(DEVICES.find((d) => d.id === id)!.level).n;
    for (const l of LINKS) {
      expect(DEVICES.some((d) => d.id === l.a) && DEVICES.some((d) => d.id === l.b), l.id).toBe(true);
      expect(Math.abs(n(l.a) - n(l.b)), l.id).toBeLessThanOrEqual(1);
    }
    expect(new Set(LINKS.map((l) => l.id)).size).toBe(LINKS.length);
    // Hardwired signals carry the id prefix the stylesheet keys on.
    for (const l of LINKS) expect(l.id.startsWith('w-'), l.id).toBe(l.kind === 'wire');
  });
});

describe('Hunt', () => {
  it('asks about each level exactly once', () => {
    expect([...HUNT.map((q) => q.answer)].sort()).toEqual(['l0', 'l1', 'l2', 'l3', 'l4']);
  });

  it('keeps a question open after a wrong answer and advances on the right one', () => {
    const h = new Hunt();
    expect(h.current?.answer).toBe('l3');
    expect(h.answer('l1')).toBe(false);
    expect(h.solved).toBe(0);
    expect(h.answer('l3')).toBe(true);
    expect(h.solved).toBe(1);
    expect(h.done).toBe(false);
  });

  it('is done after five right answers and cannot be finished with one level', () => {
    const h = new Hunt();
    for (let k = 0; k < 20; k++) h.answer('l1');
    expect(h.done).toBe(false);
    h.reset();
    for (const q of HUNT) expect(h.answer(q.answer)).toBe(true);
    expect(h.done).toBe(true);
    expect(h.current).toBeNull();
    expect(h.answer('l0')).toBe(false);
  });
});

describe('sorting cards', () => {
  it('device cards: ten cards, every level used, Historian accepted on L3 and L2', () => {
    expect(DEVICE_CARDS).toHaveLength(10);
    const first = DEVICE_CARDS.map((c) => acceptedLevels(c)[0]);
    for (const id of LEVEL_IDS) expect(first).toContain(id);
    expect(acceptedLevels(DEVICE_CARDS.find((c) => c.id === 'hist')!)).toEqual(['l3', 'l2']);
    expect(Object.fromEntries(DEVICE_CARDS.map((c) => [c.id, acceptedLevels(c)[0]]))).toEqual({
      photo: 'l0', valve: 'l0', plc: 'l1', vfd: 'l1', rio: 'l1', hmi: 'l2', scada: 'l2', hist: 'l3', mes: 'l3', erp: 'l4',
    });
  });

  it('time cards: every level gets at least one reaction time', () => {
    const answers = TIME_CARDS.map((c) => acceptedLevels(c)[0]);
    for (const id of LEVEL_IDS) expect(answers).toContain(id);
    expect(Object.fromEntries(TIME_CARDS.map((c) => [c.id, c.answer]))).toEqual({
      't-cont': 'l0', 't-10ms': 'l1', 't-1s': 'l2', 't-min': 'l3', 't-shift': 'l3', 't-month': 'l4',
    });
  });

  it('cards are not listed in the order of their answers', () => {
    for (const cards of [DEVICE_CARDS, TIME_CARDS]) {
      const order = cards.map((c) => levelOf(acceptedLevels(c)[0]).n);
      expect(order).not.toEqual([...order].sort((a, b) => a - b));
      expect(order).not.toEqual([...order].sort((a, b) => b - a));
    }
  });
});

describe('runOrder', () => {
  it('adds the scrap allowance: 6 000 ordered → 6 123 started (6000 / 0.98, rounded up)', () => {
    const run = runOrder(6000);
    expect(run.flow.workOrder.targetQuantity).toBe(6123);
    expect(run.flow.job.targetCount).toBe(6123);
    // The PLC stops at the target count.
    expect(run.reachedTarget).toBe(true);
    expect(run.flow.report.producedQuantity).toBe(6123);
    expect(run.flow.report.goodQuantity + run.flow.report.scrapQuantity).toBe(6123);
    expect(run.flow.report.completed).toBe(true);
    expect(run.stoppedAtS).toBeLessThan(3 * 3600);
  });

  it('the 18 000 order is finished within the shift, the 24 000 order is not', () => {
    const fits = runOrder(18000);
    expect(fits.flow.workOrder.targetQuantity).toBe(18368);
    expect(fits.reachedTarget).toBe(true);
    expect(fits.flow.report.completed).toBe(true);
    expect(fits.stoppedAtS).toBeGreaterThan(7.5 * 3600);
    expect(fits.stoppedAtS).toBeLessThan(8 * 3600);

    const tooBig = runOrder(24000);
    expect(tooBig.reachedTarget).toBe(false);
    expect(tooBig.stoppedAtS).toBe(8 * 3600);
    const r = tooBig.flow.report;
    expect(r.completed).toBe(false);
    expect(r.producedQuantity).toBeLessThan(24490);
    expect(r.shortfall).toBe(24000 - r.goodQuantity);
    expect(r.shortfall).toBeGreaterThan(5000);
  });

  it('is deterministic and offers sizes with both outcomes', () => {
    expect(runOrder(18000)).toEqual(runOrder(18000));
    const outcomes = ORDER_SIZES.map((q) => runOrder(q).flow.report.completed);
    expect(outcomes).toContain(true);
    expect(outcomes).toContain(false);
  });
});

describe('OrderTrace', () => {
  it('delivers the nine messages in order and then stops', () => {
    const t = new OrderTrace(runOrder(6000));
    const steps: number[] = [];
    for (let m = t.deliverNext(); m; m = t.deliverNext()) steps.push(m.step);
    expect(steps).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(t.done).toBe(true);
    expect(t.deliverNext()).toBeNull();
  });

  it('shows a level only the messages that have reached or left it so far', () => {
    const t = new OrderTrace(runOrder(6000));
    expect(t.at('l3')).toEqual([]);
    t.deliverNext();
    expect(t.at('l4').map((m) => m.step)).toEqual([1]);
    expect(t.at('l3').map((m) => m.step)).toEqual([1]);
    expect(t.at('l2')).toEqual([]);
    while (t.deliverNext());
    expect(t.at('l4').map((m) => m.step)).toEqual([1, 9]);
    expect(t.at('l3').map((m) => m.step)).toEqual([1, 2, 3, 8, 9]);
    expect(t.at('l2').map((m) => m.step)).toEqual([3, 4, 7, 8]);
    expect(t.at('l1').map((m) => m.step)).toEqual([4, 5, 6, 7]);
    expect(t.at('l0').map((m) => m.step)).toEqual([5, 6]);
  });

  it('counts a level as opened only after the round trip, and needs all five', () => {
    const t = new OrderTrace(runOrder(6000));
    // Opening levels before or during the trip does not count.
    for (const id of LEVEL_IDS) expect(t.open(id)).toBe(false);
    for (let k = 0; k < 8; k++) t.deliverNext();
    for (const id of LEVEL_IDS) t.open(id);
    expect(t.traced).toBe(false);
    t.deliverNext();
    expect(t.done).toBe(true);
    expect(t.traced).toBe(false);
    for (const id of ['l4', 'l3', 'l2', 'l1'] as const) t.open(id);
    expect(t.traced).toBe(false);
    expect(t.unopened).toEqual(['l0']);
    t.open('l0');
    expect(t.traced).toBe(true);
  });
});

describe('routes and wording', () => {
  it('every leg runs along an existing link, starting at one of its ends', () => {
    for (let step = 1; step <= 9; step++) {
      for (const stage of ROUTES[step]) {
        for (const leg of stage) {
          const link = LINKS.find((l) => l.id === leg.link);
          expect(link, `step ${step}: ${leg.link}`).toBeTruthy();
          expect([link!.a, link!.b], `step ${step}: ${leg.link}`).toContain(leg.from);
        }
      }
      expect(frameLabel(step).length).toBeGreaterThan(0);
    }
    expect(ROUTES[2]).toEqual([]);
  });

  it('formats numbers and durations', () => {
    expect(thousands(12245)).toBe('12,245');
    expect(thousands(600)).toBe('600');
    expect(hoursMinutes(4 * 3600 + 12 * 60)).toBe('4 小時 12 分');
  });

  it('words the messages of the 6 000 order', () => {
    const run = runOrder(6000);
    const text = run.flow.messages.map((m) => messageText(m, run));
    expect(text[0]).toMatchObject({ title: '① 生產訂單', path: 'ERP → MES', body: 'PO-1001：瓶裝水 600 mL × 6,000 支，交期 2027-01-08' });
    expect(text[1].path).toBe('MES 內部');
    expect(text[1].body).toContain('投產 6,123 支（多排 2 % 留給不良品）');
    expect(text[2].body).toBe('配方編號 12、目標 6,123 支');
    expect(text[3].body).toBe('充填量 600 mL、速度 60 支/分、目標計數 6,123');
    expect(text[4].path).toBe('PLC → 機台');
    expect(text[6].body).toContain('計數 6,123 支');
    expect(text[8].title).toBe('⑨ 完工回報');
    expect(text[8].body).toContain('如期完工');
    const big = runOrder(24000);
    expect(messageText(big.flow.messages[8], big).body).toContain(`還缺 ${thousands(big.flow.report.shortfall)} 支`);
  });
});

describe('where may the decision live?', () => {
  it('a bottle at 0.3 m/s moves 3 mm in 10 ms and 300 mm in 1 s', () => {
    expect(travelMm(0.3, 10)).toBeCloseTo(3);
    expect(travelMm(0.3, 1000)).toBeCloseTo(300);
  });

  it('only the PLC is fast enough at useful speeds; the cloud just makes it at the slowest slider position', () => {
    for (const v of [0.1, 0.3, 1]) {
      expect(DECIDERS.filter((d) => hitsBottle(v, d.delayMs)).map((d) => d.id), `${v} m/s`).toEqual(['plc']);
    }
    expect(DECIDERS.filter((d) => hitsBottle(0.05, d.delayMs)).map((d) => d.id)).toEqual(['plc', 'cloud']);
  });
});
