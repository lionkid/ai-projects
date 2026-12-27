import { describe, expect, it } from 'vitest';
import { bitTime, charBits, charTime, frameTimeMs, parseUartConfig, STANDARD_BAUD_RATES, type UartConfig } from '@/sim/serial';
import {
  baudFromPulse, caughtByParity, CFG_9600_8N1, edgeTimes, fastEnough, judgeDecode, lineWaveform, MYSTERY_BYTES,
  noisyCells, receiveLine, reverseBits, sendWithNoise, slippedThrough, TC1_PORT,
} from './logic';

const cfg = (s: string): UartConfig => parseUartConfig(s)!;

describe('ch04-01 numbers quoted in the lesson text', () => {
  it('bit time and character length', () => {
    expect(bitTime(CFG_9600_8N1) * 1e6).toBeCloseTo(104.17, 2);
    expect(charBits(cfg('9600 8N1'))).toBe(10);
    expect(charBits(cfg('19200 8E1'))).toBe(11);
    expect(charTime(cfg('9600 8N1')) * 1e3).toBeCloseTo(1.0417, 3);
    expect(bitTime(cfg('19200 8E1')) * 1e6).toBeCloseTo(52.08, 2);
  });
  it('transfer times of the task and the quiz', () => {
    expect(frameTimeMs(256, cfg('9600 8E1'))).toBeCloseTo(293.3, 1);
    expect(frameTimeMs(256, cfg('19200 8E1'))).toBeCloseTo(146.7, 1);
    expect(frameTimeMs(100, cfg('19200 8E1'))).toBeCloseTo(57.3, 1);
    expect(fastEnough(cfg('9600 8E1'))).toBe(false);
    expect(fastEnough(cfg('19200 8E1'))).toBe(true);
    expect(fastEnough(cfg('115200 8E1'))).toBe(true);
    expect(fastEnough(cfg('19200 8N1'))).toBe(false); // right speed, wrong format
    expect(fastEnough(cfg('115200 8E2'))).toBe(false);
  });
});

describe('decode challenge', () => {
  it('mystery bytes cannot be confused or reached by switching bits on in order', () => {
    const cumulative = new Set<number>();
    let up = 0; let down = 0;
    for (let i = 0; i < 8; i++) { up |= 1 << i; down |= 0x80 >> i; cumulative.add(up); cumulative.add(down); }
    for (const b of MYSTERY_BYTES) {
      expect(b).toBeGreaterThanOrEqual(0x21);
      expect(b).toBeLessThanOrEqual(0x7e);
      expect(reverseBits(b)).not.toBe(b);
      expect(cumulative.has(b)).toBe(false);
    }
  });
  it('recognises the typical misreadings', () => {
    expect(reverseBits(0x4b)).toBe(0xd2);
    expect(judgeDecode(0x4b, 0x4b)).toBe('correct');
    expect(judgeDecode(0xd2, 0x4b)).toBe('reversed');
    expect(judgeDecode(0xb4, 0x4b)).toBe('inverted');
    expect(judgeDecode(0x00, 0x4b)).toBe('wrong');
  });
});

describe('parity and noise', () => {
  const e = cfg('9600 8E1');
  it('a clean character arrives', () => {
    const r = sendWithNoise(0x41, e, new Set());
    expect(r).toMatchObject({ received: 0x41, detected: false, corrupted: false });
    expect(caughtByParity(r)).toBe(false);
    expect(slippedThrough(r)).toBe(false);
  });
  it('one inverted bit is always caught, whichever cell it is', () => {
    for (let cell = 1; cell <= 9; cell++) {
      const r = sendWithNoise(0x41, e, new Set([cell]));
      expect(r.parityError).toBe(true);
      expect(caughtByParity(r)).toBe(true);
    }
  });
  it('two inverted bits always slip through with wrong data', () => {
    for (let a = 1; a <= 9; a++) for (let b = a + 1; b <= 9; b++) {
      const r = sendWithNoise(0x41, e, new Set([a, b]));
      expect(r.detected).toBe(false);
      expect(r.corrupted).toBe(true);
      expect(slippedThrough(r)).toBe(true);
      expect(caughtByParity(r)).toBe(false);
    }
  });
  it('three are caught again, four slip through', () => {
    expect(sendWithNoise(0x41, e, new Set([1, 2, 3])).parityError).toBe(true);
    expect(slippedThrough(sendWithNoise(0x41, e, new Set([1, 2, 3, 4])))).toBe(true);
  });
  it('without a parity bit nothing is ever detected and no task counts', () => {
    const n = cfg('9600 8N1');
    const r = sendWithNoise(0x41, n, new Set([3]));
    expect(r).toMatchObject({ received: 0x45, detected: false, corrupted: true });
    expect(caughtByParity(r)).toBe(false);
    expect(slippedThrough(sendWithNoise(0x41, n, new Set([3, 4])))).toBe(false);
  });
  it('noise changes the level of exactly the chosen cells', () => {
    const clean = noisyCells(0x41, e, new Set());
    const noisy = noisyCells(0x41, e, new Set([2, 9]));
    expect(noisy.map((c, i) => c.level !== clean[i].level)).toEqual([false, false, true, false, false, false, false, false, false, true, false]);
  });
});

describe('receiver with other settings than the sender', () => {
  it('only the sender settings give clean lines', () => {
    expect(receiveLine(cfg('19200 8E1'))).toMatchObject({ ok: true, text: 'TEMP=25.3\\r\\n' });
    const factory = receiveLine(cfg('9600 8N1'));
    expect(factory.ok).toBe(false);
    expect(factory.sameBytes).toBe(false);
    expect(factory.framingErrors).toBeGreaterThan(0);
  });
  it('right baud rate but wrong parity: readable text with error flags', () => {
    const none = receiveLine(cfg('19200 8N1'));
    expect(none.sameBytes).toBe(true);
    expect(none.framingErrors).toBeGreaterThan(0);
    expect(none.ok).toBe(false);
    const odd = receiveLine(cfg('19200 8O1'));
    expect(odd.sameBytes).toBe(true);
    expect(odd.parityErrors).toBe(11);
    expect(odd.ok).toBe(false);
  });
  it('only 19200 8E_ is accepted (most UARTs check just the first stop bit)', () => {
    for (const baud of STANDARD_BAUD_RATES) for (const dataBits of [7, 8] as const) for (const parity of ['N', 'E', 'O'] as const) for (const stopBits of [1, 2] as const) {
      const ok = receiveLine({ baud, dataBits, parity, stopBits }).ok;
      expect(ok, `${baud} ${dataBits}${parity}${stopBits}`).toBe(baud === 19200 && dataBits === 8 && parity === 'E');
    }
  });
  it('no other standard baud rate works', () => {
    for (const baud of STANDARD_BAUD_RATES) {
      if (baud === TC1_PORT.baud) continue;
      expect(receiveLine({ ...TC1_PORT, baud }).ok).toBe(false);
    }
  });
  it('the narrowest pulse on the line is one bit time of 19200 bit/s', () => {
    const t = edgeTimes(lineWaveform(), 0, 1.2e-3);
    let min = Infinity;
    for (let i = 1; i < t.length; i++) min = Math.min(min, t[i] - t[i - 1]);
    expect(min * 1e6).toBeCloseTo(52.08, 2);
    expect(baudFromPulse(min, STANDARD_BAUD_RATES)).toBe(19200);
    expect(baudFromPulse(3 * min, STANDARD_BAUD_RATES)).toBeNull();
    expect(baudFromPulse(2 * min, STANDARD_BAUD_RATES)).toBe(9600);
  });
});
