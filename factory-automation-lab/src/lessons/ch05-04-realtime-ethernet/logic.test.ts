import { describe, expect, it } from 'vitest';
import { CommissionBench, FACTORS, IoBench, PROTOCOLS, REAL_MODULES, RIO_IP, UPDATE_TIMES, loadPct, processOnTheFly, stationNameError, testTiming } from './logic';

describe('IoBench', () => {
  it('exchanges inputs and outputs in both directions', () => {
    const b = new IoBench(8, 3);
    expect(b.io.state).toBe('running');
    b.b2 = true;
    b.run(20);
    expect(b.y1).toBe(true);
    expect(b.b2InPlc).toBe(true);
    b.y1Command = false;
    b.run(20);
    expect(b.y1).toBe(false);
  });

  it('completes the observation only after trip and recovery', () => {
    const b = new IoBench(8, 3);
    b.run(40);
    b.setPlugged(false);
    b.run(10);
    b.setPlugged(true);           // too early: the watchdog has not expired
    b.run(100);
    expect(b.observed).toBe(false);
    b.setPlugged(false);
    b.run(60);
    expect(b.y1).toBe(false);
    expect(b.reactionMs).toBeGreaterThanOrEqual(2.5 * 8 - 0.5);
    expect(b.reactionMs).toBeLessThanOrEqual(3.5 * 8 + 0.5);
    expect(b.observed).toBe(false);
    b.setPlugged(true);
    b.run(100);
    expect(b.observed).toBe(true);
  });

  it('does not count when Y1 was off from the start', () => {
    const b = new IoBench(8, 3);
    b.y1Command = false;
    b.run(40);
    b.setPlugged(false);
    b.run(60);
    b.y1Command = true;
    b.setPlugged(true);
    b.run(100);
    expect(b.observed).toBe(false);
  });
});

describe('testTiming', () => {
  it('computes the load of 40 devices', () => {
    expect(loadPct(1)).toBeCloseTo(26.88, 2);
    expect(loadPct(8)).toBeCloseTo(3.36, 2);
  });

  it('accepts exactly the combinations that meet all three requirements', () => {
    const good: string[] = [];
    for (const p of UPDATE_TIMES) for (const f of FACTORS) if (testTiming(p, f).ok) good.push(`${p}x${f}`);
    expect(good).toEqual(['8x3', '8x4', '8x5', '8x6', '8x8', '8x10', '16x3', '16x4', '16x5']);
  });

  it('measures about half a cycle more than the formula when the cable fails right after a frame', () => {
    const t = testTiming(32, 3);
    expect(t.reactionMs).toBeGreaterThan(108);
    expect(t.reactionMs).toBeLessThan(113);
    expect(t.survives).toBe(true);
    expect(testTiming(8, 2).survives).toBe(false);
  });
});

describe('CommissionBench', () => {
  it('needs the name first, then the modules', () => {
    const b = new CommissionBench();
    b.download(['DI8', 'DO8', '']);
    expect(b.io.failure).toBe('name-mismatch');
    expect(b.rio.ip).toBe('');
    b.assignName('rio-1');
    expect(b.nameFound).toBe(false);
    b.assignName('rio1');
    expect(b.nameFound).toBe(true);
    expect(b.io.failure).toBe('module-mismatch');
    expect(b.diff.map((d) => d.slot)).toEqual([1]);
    expect(b.rio.ip).toBe(RIO_IP);
    b.download(['DO8', 'DI16', '']);
    expect(b.running).toBe(false);
    b.download([...REAL_MODULES, '']);
    expect(b.running).toBe(true);
  });

  it('checks device names', () => {
    for (const ok of ['rio1', 'rio-1', 'line1.rio1']) expect(stationNameError(ok)).toBeNull();
    for (const bad of ['RIO1', 'rio_1', 'rio 1', '-rio', 'rio..1']) expect(stationNameError(bad)).not.toBeNull();
  });
});

describe('protocol walk-throughs', () => {
  it('an EtherCAT slave changes only its own part', () => {
    const f = [1, 2].map((station) => ({ station, output: 1, input: null }));
    expect(processOnTheFly(f, 2, 5)).toEqual([{ station: 1, output: 1, input: null }, { station: 2, output: 1, input: 5 }]);
  });
  it('has a valid answer per protocol', () => {
    for (const p of PROTOCOLS) expect(p.options[p.answer]).toBeTruthy();
  });
});
