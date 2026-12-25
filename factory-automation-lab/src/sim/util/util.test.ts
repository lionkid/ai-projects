import { describe, it, expect } from 'vitest';
import { createRng, EventQueue, hexBytes, parseHexBytes, bin16, hex4 } from './index';

describe('createRng', () => {
  it('is reproducible for a given seed and stays in range', () => {
    const a = createRng(42), b = createRng(42);
    const xs = Array.from({ length: 200 }, () => a.next());
    expect(Array.from({ length: 200 }, () => b.next())).toEqual(xs);
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...xs)).toBeLessThan(1);
    const r = createRng(7);
    for (let i = 0; i < 100; i++) { const v = r.int(3, 5); expect(v).toBeGreaterThanOrEqual(3); expect(v).toBeLessThanOrEqual(5); }
  });
});

describe('EventQueue', () => {
  it('pops in time order and keeps insertion order for ties', () => {
    const q = new EventQueue<string>();
    q.push(5, 'c'); q.push(1, 'a'); q.push(5, 'd'); q.push(3, 'b');
    expect(q.nextTime).toBe(1);
    const out: string[] = [];
    while (q.size) out.push(q.pop()!.item);
    expect(out).toEqual(['a', 'b', 'c', 'd']);
    expect(q.nextTime).toBe(Infinity);
  });
});

describe('hex helpers', () => {
  it('formats and parses bytes', () => {
    expect(hexBytes([1, 3, 0, 255])).toBe('01 03 00 FF');
    expect(parseHexBytes('01 03 00 ff')).toEqual([1, 3, 0, 255]);
    expect(parseHexBytes('0x01,0x03')).toEqual([1, 3]);
    expect(parseHexBytes('0103 0')).toBeNull();
    expect(parseHexBytes('zz')).toBeNull();
    expect(hex4(31)).toBe('001F');
    expect(bin16(5)).toBe('0000 0000 0000 0101');
  });
});
