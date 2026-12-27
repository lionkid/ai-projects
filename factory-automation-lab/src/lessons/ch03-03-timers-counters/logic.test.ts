import { describe, expect, it } from 'vitest';
import {
  COUNT_EVERY_S, KICK_EVERY_S, LineSim, countProgram, countPulses, countVerdict, edgeProgram, fanProgram,
  holdStartProgram, judgeEdge, judgeFan, judgeHoldStart, kickProgram, kickVerdict, runLineTest, tonDelayRange,
  tonDelayTrial,
} from './logic';

describe('step 1: hold S1 for 3 s', () => {
  it('accepts only PT = 3 s', () => {
    expect(judgeHoldStart(holdStartProgram(3000)).ok).toBe(true);
    for (const pt of [500, 1000, 2500, 3500, 10_000]) expect(judgeHoldStart(holdStartProgram(pt)).ok).toBe(false);
    expect(judgeHoldStart(holdStartProgram(2500)).reason).toContain('PT 太短');
    expect(judgeHoldStart(holdStartProgram(3500)).reason).toContain('PT 太長');
  });
});

describe('step 2: fan overrun', () => {
  it('accepts only TOF with PT = 5 s', () => {
    for (const fb of ['TON', 'TOF', 'TP'] as const) {
      for (const pt of [1000, 2000, 4500, 5000, 5500, 10_000]) {
        expect(judgeFan(fanProgram(fb, pt)).ok, `${fb} ${pt}`).toBe(fb === 'TOF' && pt === 5000);
      }
    }
  });
  it('explains what is wrong', () => {
    expect(judgeFan(fanProgram('TON', 5000)).reason).toContain('馬上');
    expect(judgeFan(fanProgram('TP', 5000)).reason).toContain('還在運轉');
    expect(judgeFan(fanProgram('TOF', 2000)).reason).toContain('PT 太短');
  });
});

describe('step 3: edge contact', () => {
  it('five presses add five only with an edge contact', () => {
    expect(judgeEdge(edgeProgram('NO')).ok).toBe(false);
    expect(judgeEdge(edgeProgram('NC')).ok).toBe(false);
    expect(judgeEdge(edgeProgram('P')).ok).toBe(true);
    expect(judgeEdge(edgeProgram('N')).ok).toBe(true);
  });
});

describe('step 4: count to six', () => {
  const test = (pv: number, tag: string) => runLineTest({ program: countProgram(pv, tag ? { tag } : null), everyS: COUNT_EVERY_S }, countVerdict);
  it('passes with PV = 6 and a reset by C1.Q', () => {
    expect(test(6, 'C1.Q')).toEqual({ done: true, ok: true, reason: '' });
  });
  it('fails with the wrong preset', () => {
    expect(test(4, 'C1.Q').reason).toContain('第 4 箱');
    expect(test(8, 'C1.Q').reason).toContain('PV');
  });
  it('fails without a reset, and with a reset that never lets it count', () => {
    expect(test(6, '').reason).toContain('沒有歸零');
    expect(test(6, 'BoxAtB1').reason).toContain('一直被歸零');
    expect(runLineTest({ program: countProgram(6, { tag: 'BoxAtB1', mode: 'N' }), everyS: COUNT_EVERY_S }, countVerdict).reason).toContain('還沒數到 6 就被歸零');
    expect(runLineTest({ program: countProgram(6, { tag: 'C1.Q', mode: 'NC' }), everyS: COUNT_EVERY_S }, countVerdict).ok).toBe(false);
  });
  it('the counter really starts again from zero', () => {
    const sim = new LineSim({ program: countProgram(6, { tag: 'C1.Q' }), everyS: COUNT_EVERY_S });
    while (sim.seen < 8) sim.step();
    expect(sim.cv).toBe(2);
    expect(sim.lampRises).toEqual([6]);
  });
});

describe('step 5: push off every third box', () => {
  const test = (delayMs: number, pulseMs: number) => runLineTest({ program: kickProgram(delayMs, pulseMs), everyS: KICK_EVERY_S, pusher: true }, kickVerdict);
  it('has a window of working delays, away from the slider steps next to it', () => {
    for (let d = 0; d <= 3000; d += 100) expect(test(d, 500).ok, `delay ${d}`).toBe(d >= 1500 && d <= 2000);
  });
  it('needs a pulse longer than the stroke and short enough for the next box', () => {
    expect(test(1700, 100).reason).toContain('還沒伸到底');
    expect(test(1700, 200).reason).toContain('還沒伸到底');
    expect(test(1700, 300).ok).toBe(true);
    expect(test(1700, 1000).ok).toBe(true);
    expect(test(1700, 2000).reason).toContain('脈波太長');
  });
  it('explains early and late strokes', () => {
    expect(test(500, 500).reason).toContain('延遲太短');
    expect(test(1200, 500).reason).toContain('延遲太短');
    expect(test(2300, 500).reason).toContain('延遲太長');
  });
  it('gives the same result however the steps are grouped', () => {
    const a = new LineSim({ program: kickProgram(1700, 400), everyS: KICK_EVERY_S, pusher: true });
    const b = new LineSim({ program: kickProgram(1700, 400), everyS: KICK_EVERY_S, pusher: true });
    a.run(34);
    for (let i = 0; i < 340; i++) b.run(0.1);
    expect([...a.fates]).toEqual([...b.fates]);
    expect(kickVerdict(a).ok).toBe(true);
    expect([...a.fates].filter(([, f]) => f === 'pushed').map(([id]) => id)).toEqual([3, 6, 9, 12]);
  });
});

describe('step 6: scan time limits timing', () => {
  it('a TON takes its preset plus one to three scans from input to output', () => {
    expect(tonDelayTrial(10, 100, 0).delayMs).toBe(120);
    expect(tonDelayRange(10, 100)).toEqual({ minMs: 110, maxMs: 120 });
    expect(tonDelayRange(30, 100)).toEqual({ minMs: 150, maxMs: 180 });
    expect(tonDelayRange(40, 100)).toEqual({ minMs: 160, maxMs: 200 });
  });
  it('pulses shorter than the scan get lost', () => {
    expect(countPulses(10, 40, 20)).toBe(20);
    expect(countPulses(40, 15, 20)).toBeLessThan(20);
  });
});
