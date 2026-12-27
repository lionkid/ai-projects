import { describe, it, expect } from 'vitest';
import { TagTable, UnknownTagError, coerceTagValue, roundHalfEven, isValidTagName } from './tags';
import { parseTimeLiteral, formatDuration, formatTimeLiteral, formatElapsed } from './time';

describe('TagTable', () => {
  const make = () => new TagTable([
    { name: 'Start', type: 'BOOL', kind: 'input', address: '%I0.0', comment: '啟動按鈕' },
    { name: 'StopOk', type: 'BOOL', kind: 'input', address: '%I0.1', initial: true },
    { name: 'Motor', type: 'BOOL', kind: 'output', address: '%Q0.0' },
    { name: 'Count', type: 'INT' },
    { name: 'Total', type: 'DINT', retain: true },
    { name: 'Level', type: 'REAL', initial: 12.5 },
    { name: 'Delay', type: 'TIME', initial: 3000 },
  ]);

  it('starts from the initial values and defaults', () => {
    const t = make();
    expect(t.get('Start')).toBe(false);
    expect(t.get('StopOk')).toBe(true);
    expect(t.get('Count')).toBe(0);
    expect(t.get('Level')).toBe(12.5);
    expect(t.num('Delay')).toBe(3000);
    expect(t.def('Count')?.kind).toBe('memory');
    expect(t.defs().map((d) => d.name)).toEqual(['Start', 'StopOk', 'Motor', 'Count', 'Total', 'Level', 'Delay']);
  });

  it('treats names as case-insensitive and resolves %addresses', () => {
    const t = make();
    t.set('MOTOR', true);
    expect(t.bool('motor')).toBe(true);
    expect(t.has('start')).toBe(true);
    expect(t.has('Strat')).toBe(false);
    t.set('%I0.0', true);
    expect(t.bool('Start')).toBe(true);
    expect(t.def('%q0.0')?.name).toBe('Motor');
  });

  it('wraps INT as 16-bit and DINT as 32-bit signed', () => {
    const t = make();
    t.set('Count', 32767);
    t.set('Count', t.num('Count') + 1);
    expect(t.get('Count')).toBe(-32768);
    t.set('Count', -32769);
    expect(t.get('Count')).toBe(32767);
    t.set('Count', 65536 + 5);
    expect(t.get('Count')).toBe(5);
    t.set('Total', 2147483647);
    t.set('Total', t.num('Total') + 1);
    expect(t.get('Total')).toBe(-2147483648);
    t.set('Total', 4294967296 + 7);
    expect(t.get('Total')).toBe(7);
  });

  it('coerces between BOOL and numbers and rounds like REAL_TO_INT', () => {
    const t = make();
    t.set('Count', true);
    expect(t.get('Count')).toBe(1);
    t.set('Motor', 5);
    expect(t.get('Motor')).toBe(true);
    t.set('Motor', 0);
    expect(t.get('Motor')).toBe(false);
    t.set('Count', 2.5);
    expect(t.get('Count')).toBe(2);
    t.set('Count', 3.5);
    expect(t.get('Count')).toBe(4);
    t.set('Count', -1.5);
    expect(t.get('Count')).toBe(-2);
    t.set('Count', NaN);
    expect(t.get('Count')).toBe(0);
    expect(t.num('Motor')).toBe(0);
    expect(t.bool('Delay')).toBe(true);
  });

  it('stores REAL in single precision', () => {
    const t = make();
    t.set('Level', 0.1);
    expect(t.get('Level')).toBe(Math.fround(0.1));
    expect(t.get('Level')).not.toBe(0.1);
    expect(t.num('Level')).toBeCloseTo(0.1, 6);
  });

  it('toggles, resets, snapshots and restores', () => {
    const t = make();
    expect(t.toggle('Start')).toBe(true);
    t.set('Count', 7); t.set('Total', 99);
    const snap = t.snapshot();
    expect(snap).toMatchObject({ Start: true, StopOk: true, Count: 7, Total: 99 });
    t.resetNonRetain();
    expect(t.get('Count')).toBe(0);
    expect(t.get('Total')).toBe(99); // retain
    t.reset();
    expect(t.get('Total')).toBe(0);
    expect(t.get('StopOk')).toBe(true);
    t.restore({ ...snap, Gone: 1 });
    expect(t.get('Count')).toBe(7);
    expect(t.bool('Start')).toBe(true);
  });

  it('rejects unknown tags, bad names and conflicting definitions', () => {
    const t = make();
    expect(() => t.get('Motr')).toThrow(UnknownTagError);
    expect(() => t.set('Motr', true)).toThrow(/Motr/);
    expect(() => t.define({ name: 'bad name', type: 'BOOL' })).toThrow(/Invalid/);
    expect(() => t.define({ name: 'COUNT', type: 'BOOL' })).toThrow(/already defined as INT/);
    expect(() => t.define({ name: 'Other', type: 'BOOL', address: '%I0.0' })).toThrow(/already used by tag "Start"/);
    expect(t.define({ name: 'count', type: 'INT' }).name).toBe('Count'); // same type: existing tag is kept
    expect(isValidTagName('T1.Q')).toBe(true);
    expect(isValidTagName('1st')).toBe(false);
    expect(isValidTagName('%I0.0')).toBe(false);
  });

  it('coerceTagValue and roundHalfEven are usable on their own', () => {
    expect(coerceTagValue('INT', 40000)).toBe(40000 - 65536);
    expect(coerceTagValue('TIME', 1500.4)).toBe(1500);
    expect(coerceTagValue('BOOL', NaN)).toBe(false);
    expect(coerceTagValue('REAL', Infinity)).toBe(Infinity);
    expect([0.5, 1.5, 2.5, -0.5, -2.5, 1.4, 1.6].map(roundHalfEven)).toEqual([0, 2, 2, 0, -2, 1, 2]);
  });
});

describe('time literals', () => {
  it('parses IEC durations into milliseconds', () => {
    expect(parseTimeLiteral('T#5s')).toBe(5000);
    expect(parseTimeLiteral('t#500ms')).toBe(500);
    expect(parseTimeLiteral('TIME#1m30s')).toBe(90000);
    expect(parseTimeLiteral('T#1h_30m')).toBe(5400000);
    expect(parseTimeLiteral('T#1.5s')).toBe(1500);
    expect(parseTimeLiteral('T#1d2h3m4s5ms')).toBe(93784005);
    expect(parseTimeLiteral('T#-250ms')).toBe(-250);
    expect(parseTimeLiteral('3s')).toBe(3000);
    expect(parseTimeLiteral('T#90s')).toBe(90000);
  });

  it('rejects malformed durations', () => {
    for (const bad of ['', 'T#', 'T#5', '5', 'T#5x', 'T#5s1m', 'T#1s1s', 'T#s', 'T#5 s', 'T#10us']) expect(parseTimeLiteral(bad)).toBeNull();
  });

  it('formats durations so that they parse back', () => {
    expect(formatDuration(3000)).toBe('3s');
    expect(formatDuration(250)).toBe('250ms');
    expect(formatDuration(90500)).toBe('1m30s500ms');
    expect(formatDuration(0)).toBe('0s');
    expect(formatDuration(-1500)).toBe('-1s500ms');
    expect(formatTimeLiteral(5400000)).toBe('T#1h30m');
    for (const ms of [0, 1, 999, 1000, 61001, 86400000, 93784005]) expect(parseTimeLiteral(formatTimeLiteral(ms))).toBe(ms);
  });

  it('formatElapsed keeps a steady width for live read-outs', () => {
    expect(formatElapsed(0)).toBe('0.00s');
    expect(formatElapsed(1239)).toBe('1.23s');
    expect(formatElapsed(12340)).toBe('12.3s');
    expect(formatElapsed(65000)).toBe('1m05s');
    expect(formatElapsed(3723000)).toBe('1h02m');
  });
});
