import { describe, it, expect } from 'vitest';
import { TON, TOF, TP, CTU, CTD, CTUD, R_TRIG, F_TRIG, SR, RS, FB_INFO, createFb, isFbType } from './fb';

/** '1' / '0' per scan → booleans. */
const bits = (s: string): boolean[] => [...s.replace(/\s/g, '')].map((c) => c === '1');
const str = (b: boolean[]): string => b.map((x) => (x ? '1' : '0')).join('');

describe('TON (on-delay)', () => {
  it('follows the timing table: 10 ms scans, PT = 30 ms', () => {
    const t = new TON();
    //            scan: 0  1  2  3  4  5  6  7  8  9
    const IN = bits('0  1  1  1  1  1  0  1  1  0');
    const expQ = bits('0  0  0  0  1  1  0  0  0  0');
    const expET = [0, 0, 10, 20, 30, 30, 0, 0, 10, 0];
    const q: boolean[] = []; const et: number[] = [];
    for (const i of IN) { t.update({ IN: i, PT: 30 }, 10); q.push(t.Q); et.push(t.ET); }
    expect(str(q)).toBe(str(expQ));
    expect(et).toEqual(expET);
  });

  it('PT that is not a multiple of the scan time fires on the first scan at or after PT', () => {
    const t = new TON();
    const q: boolean[] = [];
    for (let k = 0; k < 6; k++) q.push(t.update({ IN: true, PT: 25 }, 10).Q);
    expect(str(q)).toBe('000111'); // ET: 0, 10, 20, 25 (clamped)
    expect(t.ET).toBe(25);
  });

  it('PT = 0 makes Q follow IN, and reset() clears a running timer', () => {
    const t = new TON();
    expect(t.update({ IN: true, PT: 0 }, 10).Q).toBe(true);
    expect(t.update({ IN: false, PT: 0 }, 10).Q).toBe(false);
    t.update({ IN: true, PT: 100 }, 10); t.update({ IN: true, PT: 100 }, 10);
    expect(t.ET).toBe(10);
    t.reset();
    expect([t.Q, t.ET]).toEqual([false, 0]);
    expect(t.update({ IN: true, PT: 100 }, 10).ET).toBe(0); // starts again from zero
  });
});

describe('TOF (off-delay)', () => {
  it('follows the timing table: 10 ms scans, PT = 30 ms', () => {
    const t = new TOF();
    //            scan: 0  1  2  3  4  5  6  7  8  9 10 11 12
    const IN = bits('0  1  1  0  0  0  0  0  1  0  1  0  0');
    const expQ = bits('0  1  1  1  1  1  0  0  1  1  1  1  1');
    const expET = [0, 0, 0, 0, 10, 20, 30, 30, 0, 0, 0, 0, 10];
    const q: boolean[] = []; const et: number[] = [];
    for (const i of IN) { t.update({ IN: i, PT: 30 }, 10); q.push(t.Q); et.push(t.ET); }
    expect(str(q)).toBe(str(expQ));
    expect(et).toEqual(expET);
  });

  it('PT = 0 makes Q follow IN', () => {
    const t = new TOF();
    expect(t.update({ IN: true, PT: 0 }, 10).Q).toBe(true);
    expect(t.update({ IN: false, PT: 0 }, 10).Q).toBe(false);
  });
});

describe('TP (pulse)', () => {
  it('gives a pulse of exactly PT that cannot be retriggered or shortened', () => {
    const t = new TP();
    //            scan: 0  1  2  3  4  5  6  7  8  9 10 11 12 13 14
    const IN = bits('0  1  0  1  0  0  1  1  1  1  1  0  1  0  0');
    const expQ = bits('0  1  1  1  0  0  1  1  1  0  0  0  1  1  1');
    const expET = [0, 0, 10, 20, 0, 0, 0, 10, 20, 30, 30, 0, 0, 10, 20];
    const q: boolean[] = []; const et: number[] = [];
    for (const i of IN) { t.update({ IN: i, PT: 30 }, 10); q.push(t.Q); et.push(t.ET); }
    expect(str(q)).toBe(str(expQ));
    expect(et).toEqual(expET);
  });

  it('an IN that is still held after the pulse does not start a new one', () => {
    const t = new TP();
    const q: boolean[] = [];
    for (let k = 0; k < 8; k++) q.push(t.update({ IN: true, PT: 20 }, 10).Q);
    expect(str(q)).toBe('11000000');
  });
});

describe('counters', () => {
  it('CTU counts rising edges, Q = CV >= PV, R has priority', () => {
    const c = new CTU();
    const CU = bits('0 1 1 0 1 0 1 1 0 1');
    const R = bits(' 0 0 0 0 0 0 0 1 0 0');
    const cv: number[] = []; const q: boolean[] = [];
    CU.forEach((cu, k) => { c.update({ CU: cu, R: R[k], PV: 3 }); cv.push(c.CV); q.push(c.Q); });
    expect(cv).toEqual([0, 1, 1, 1, 2, 2, 3, 0, 0, 1]);
    expect(str(q)).toBe('0000001000');
  });

  it('CTU stops at 32767 and clear() keeps the edge memory', () => {
    const c = new CTU();
    c.CV = 32766;
    c.update({ CU: true, PV: 10 }); c.update({ CU: false, PV: 10 }); c.update({ CU: true, PV: 10 });
    expect(c.CV).toBe(32767);
    c.clear();
    expect([c.CV, c.Q]).toEqual([0, false]);
    c.update({ CU: true, PV: 10 }); // CU was already TRUE: no new edge
    expect(c.CV).toBe(0);
  });

  it('CTD loads PV and counts down to Q = CV <= 0', () => {
    const c = new CTD();
    expect(c.update({ CD: false, PV: 3 }).Q).toBe(true); // never loaded: CV = 0
    const CD = bits('0 1 0 1 0 1 0 1');
    const LD = bits('1 0 0 0 0 0 0 0');
    const cv: number[] = []; const q: boolean[] = [];
    CD.forEach((cd, k) => { c.update({ CD: cd, LD: LD[k], PV: 3 }); cv.push(c.CV); q.push(c.Q); });
    expect(cv).toEqual([3, 2, 2, 1, 1, 0, 0, -1]);
    expect(str(q)).toBe('00000111');
    c.load();
    expect([c.CV, c.Q]).toEqual([3, false]);
  });

  it('CTUD: R over LD over counting; simultaneous edges cancel', () => {
    const c = new CTUD();
    c.update({ CU: true, CD: false, PV: 2 });
    expect([c.CV, c.QU, c.QD]).toEqual([1, false, false]);
    c.update({ CU: false, CD: false, PV: 2 });
    c.update({ CU: true, CD: true, PV: 2 }); // both edges: no change
    expect(c.CV).toBe(1);
    c.update({ CU: false, CD: false, PV: 2 });
    c.update({ CU: true, CD: false, PV: 2 });
    expect([c.CV, c.QU]).toEqual([2, true]);
    c.update({ CU: false, CD: true, PV: 2 });
    expect(c.CV).toBe(1);
    c.update({ CU: false, CD: false, LD: true, PV: 2 });
    expect(c.CV).toBe(2);
    c.update({ CU: false, CD: false, R: true, LD: true, PV: 2 });
    expect([c.CV, c.QU, c.QD]).toEqual([0, false, true]);
  });
});

describe('edge detection', () => {
  it('R_TRIG is TRUE for exactly one call per rising edge', () => {
    const r = new R_TRIG();
    const q = bits('0 0 1 1 1 0 1 0').map((clk) => r.update({ CLK: clk }).Q);
    expect(str(q)).toBe('00100010');
  });

  it('R_TRIG fires on the first call when CLK is already TRUE (as the standard defines it)', () => {
    expect(new R_TRIG().update({ CLK: true }).Q).toBe(true);
  });

  it('F_TRIG is TRUE for exactly one call per falling edge', () => {
    const f = new F_TRIG();
    const q = bits('1 1 0 0 1 0 0 1').map((clk) => f.update({ CLK: clk }).Q);
    expect(str(q)).toBe('00100100');
  });

  it('F_TRIG fires on the first call when CLK is FALSE (as the standard defines it)', () => {
    const f = new F_TRIG();
    expect(f.update({ CLK: false }).Q).toBe(true);
    expect(f.update({ CLK: false }).Q).toBe(false);
  });
});

describe('bistables', () => {
  it('SR is set dominant, RS is reset dominant', () => {
    const sr = new SR(); const rs = new RS();
    expect(sr.update({ S1: true, R: false }).Q1).toBe(true);
    expect(sr.update({ S1: false, R: false }).Q1).toBe(true); // holds
    expect(sr.update({ S1: true, R: true }).Q1).toBe(true); // both: set wins
    expect(sr.update({ S1: false, R: true }).Q1).toBe(false);
    expect(rs.update({ S: true, R1: false }).Q1).toBe(true);
    expect(rs.update({ S: false, R1: false }).Q1).toBe(true);
    expect(rs.update({ S: true, R1: true }).Q1).toBe(false); // both: reset wins
    expect(rs.update({ S: true, R1: false }).Q1).toBe(true);
  });
});

describe('FB_INFO / createFb', () => {
  it('describes the interface of every block and can create each one', () => {
    expect(FB_INFO.TON.inputs).toEqual({ IN: 'BOOL', PT: 'TIME' });
    expect(FB_INFO.CTUD.outputs).toEqual({ QU: 'BOOL', QD: 'BOOL', CV: 'INT' });
    expect(isFbType('TON')).toBe(true);
    expect(isFbType('ton')).toBe(false);
    expect(isFbType('toString')).toBe(false);
    for (const type of Object.keys(FB_INFO)) {
      const fb = createFb(type as keyof typeof FB_INFO) as unknown as Record<string, unknown>;
      for (const out of Object.keys(FB_INFO[type as keyof typeof FB_INFO].outputs)) expect(fb[out]).toBeDefined();
    }
  });
});
