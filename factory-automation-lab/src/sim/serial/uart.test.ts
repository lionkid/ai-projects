import { describe, it, expect } from 'vitest';
import { createRng } from '../util';
import {
  MODBUS_DEFAULT_UART, RX_EDGE_LATENCY_BITS, bitTime, charBits, charTime, describeUartChar, encodeUart, formatUartConfig, frameTimeMs,
  invertWaveform, levelAt, modbusRtuGaps, parityBit, parseUartConfig, sampleUart, shiftWaveform, superposeWaveforms, uartMismatch, waveformSteps,
  type UartConfig,
} from './uart';

const cfg = (text: string): UartConfig => parseUartConfig(text)!;
const values = (chars: { value: number }[]): number[] => chars.map((c) => c.value);

describe('settings', () => {
  it('formats and parses the usual notation', () => {
    expect(formatUartConfig({ baud: 19200, dataBits: 8, parity: 'E', stopBits: 1 })).toBe('19200 8E1');
    expect(parseUartConfig('19200 8E1')).toEqual({ baud: 19200, dataBits: 8, parity: 'E', stopBits: 1 });
    expect(parseUartConfig('9600,8,N,1')).toEqual({ baud: 9600, dataBits: 8, parity: 'N', stopBits: 1 });
    expect(parseUartConfig(' 9600-7-o-2 ')).toEqual({ baud: 9600, dataBits: 7, parity: 'O', stopBits: 2 });
    expect(parseUartConfig('115200/8N2')).toEqual({ baud: 115200, dataBits: 8, parity: 'N', stopBits: 2 });
    for (const bad of ['9600', '9600 9N1', '9600 8X1', '9600 8N3', 'fast 8N1', '0 8N1']) expect(parseUartConfig(bad)).toBeNull();
    expect(formatUartConfig(MODBUS_DEFAULT_UART)).toBe('19200 8E1');
  });

  it('counts bits and time per character', () => {
    expect(charBits(cfg('9600 8E1'))).toBe(11);
    expect(charBits(cfg('9600 8N2'))).toBe(11);
    expect(charBits(cfg('9600 8N1'))).toBe(10);
    expect(charBits(cfg('9600 7E1'))).toBe(10);
    expect(bitTime(cfg('9600 8E1'))).toBeCloseTo(104.167e-6, 9);
    expect(charTime(cfg('9600 8E1'))).toBeCloseTo(1.14583e-3, 8);
    // 8 bytes at 19200 8E1: 88 bits / 19200 = 4.583 ms
    expect(frameTimeMs(8, cfg('19200 8E1'))).toBeCloseTo(4.5833, 3);
    expect(frameTimeMs(8, cfg('19200 8N1'))).toBeCloseTo(4.1667, 3);
  });

  it('gives the Modbus RTU silent intervals', () => {
    // 9600 8E1: one character = 1.1458 ms → t1.5 = 1.719 ms, t3.5 = 4.010 ms
    expect(modbusRtuGaps(cfg('9600 8E1')).t15Ms).toBeCloseTo(1.7188, 3);
    expect(modbusRtuGaps(cfg('9600 8E1')).t35Ms).toBeCloseTo(4.0104, 3);
    expect(modbusRtuGaps(cfg('19200 8E1')).t35Ms).toBeCloseTo(2.0052, 3);
    // Above 19200 bit/s the specification fixes them.
    expect(modbusRtuGaps(cfg('38400 8E1'))).toEqual({ t15Ms: 0.75, t35Ms: 1.75 });
    expect(modbusRtuGaps(cfg('115200 8E1'))).toEqual({ t15Ms: 0.75, t35Ms: 1.75 });
  });

  it('reports which settings differ', () => {
    expect(uartMismatch(cfg('9600 8E1'), cfg('9600 8E1'))).toEqual([]);
    expect(uartMismatch(cfg('9600 8E1'), cfg('19200 8N2'))).toEqual(['baud', 'parity', 'stopBits']);
  });

  it('computes the parity bit', () => {
    expect(parityBit(0x41, cfg('9600 8E1'))).toBe(0); // two 1s: already even
    expect(parityBit(0x41, cfg('9600 8O1'))).toBe(1);
    expect(parityBit(0x01, cfg('9600 8E1'))).toBe(1);
    expect(parityBit(0x01, cfg('9600 8N1'))).toBeNull();
    expect(parityBit(0xff, cfg('9600 7E1'))).toBe(1); // only seven data bits count
  });
});

describe('encodeUart', () => {
  it('sends start bit, data LSB first, parity and stop on an idle-high line', () => {
    const c = cfg('9600 8E1');
    const T = bitTime(c);
    // 0x41 = 0100 0001: D0 = 1, D1..D5 = 0, D6 = 1, D7 = 0, even parity bit 0, stop 1.
    const w = encodeUart([0x41], c);
    expect(w.initial).toBe(1);
    expect(w.edges.map((e) => e.level)).toEqual([0, 1, 0, 1, 0, 1]);
    const at = [0, 1, 2, 7, 8, 10];
    w.edges.forEach((e, i) => expect(e.t).toBeCloseTo(at[i] * T, 12));
    expect(w.endTime).toBeCloseTo(11 * T, 12);
    const bits = Array.from({ length: 11 }, (_, k) => levelAt(w, (k + 0.5) * T));
    expect(bits).toEqual([0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 1]);
    expect(levelAt(w, -1)).toBe(1);
    expect(levelAt(w, 1)).toBe(1);
  });

  it('honours startTime, idle gaps and 7 data bits', () => {
    const c = cfg('9600 7N1');
    const T = bitTime(c);
    const w = encodeUart([0xff, 0x00], c, { startTime: 1e-3, idleBits: 5 });
    // 0xFF with 7 data bits: start, seven 1s, stop (+5 idle) → a single low bit; then 0x00: eight low bits.
    expect(w.edges.map((e) => [Math.round((e.t - 1e-3) / T), e.level])).toEqual([[0, 0], [1, 1], [14, 0], [22, 1]]);
    expect(w.endTime).toBeCloseTo(1e-3 + 28 * T, 12);
    const shaped = encodeUart([1, 2, 3], c, { idleBits: (i) => (i === 0 ? 20 : 0) });
    expect(shaped.endTime).toBeCloseTo((27 + 20) * T, 12);
  });

  it('describes the bit cells for an annotated diagram', () => {
    const cells = describeUartChar(0x41, cfg('9600 8E1'));
    expect(cells.map((c) => c.label)).toEqual(['Start', 'D0', 'D1', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7', 'P', 'Stop']);
    expect(cells.map((c) => c.level)).toEqual([0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 1]);
    expect(cells.map((c) => c.kind)).toEqual(['start', ...new Array(8).fill('data'), 'parity', 'stop']);
    expect(cells[7]).toMatchObject({ kind: 'data', index: 6, level: 1 });
    expect(cells[10].t1).toBeCloseTo(11 / 9600, 12);
    expect(describeUartChar(0x00, cfg('9600 8N2'), 0.5).map((c) => c.label).slice(-2)).toEqual(['Stop 1', 'Stop 2']);
    expect(describeUartChar(0x00, cfg('9600 8N2'), 0.5)[0].t0).toBe(0.5);
  });

  it('offers step-plot points, inversion and shifting', () => {
    const c = cfg('9600 8N1');
    const T = bitTime(c);
    const w = encodeUart([0xfe], c); // start + D0 low, everything else high
    expect(waveformSteps(w, -T, 12 * T)).toEqual([[-T, 1], [0, 1], [0, 0], [2 * T, 0], [2 * T, 1], [12 * T, 1]]);
    const inv = invertWaveform(w);
    expect(inv.initial).toBe(0);
    expect(levelAt(inv, T)).toBe(1);
    expect(shiftWaveform(w, 1).edges[0].t).toBe(1);
    expect(shiftWaveform(w, 1).endTime).toBeCloseTo(1 + 10 * T, 12);
    expect(encodeUart([0xfe], c, { invert: true })).toEqual(inv);
  });
});

describe('sampleUart', () => {
  const frame = [0x01, 0x03, 0x00, 0x00, 0x00, 0x0a, 0xc5, 0xcd];

  it('recovers the bytes when the settings match', () => {
    for (const text of ['9600 8E1', '19200 8O1', '115200 8N1', '9600 8N2', '2400 7E1']) {
      const c = cfg(text);
      const sent = c.dataBits === 7 ? frame.map((b) => b & 0x7f) : frame;
      const rx = sampleUart(encodeUart(frame, c, { startTime: 2e-3 }), c);
      expect(values(rx.chars)).toEqual(sent);
      expect(rx.chars.every((ch) => !ch.parityError && !ch.framingError)).toBe(true);
    }
  });

  it('reports where and what it sampled', () => {
    const c = cfg('9600 8E1');
    const T = bitTime(c);
    const [ch] = sampleUart(encodeUart([0x41], c, { startTime: 1e-3 }), c).chars;
    expect(ch.startTime).toBeCloseTo(1e-3, 12);
    expect(ch.endTime).toBeCloseTo(1e-3 + 11 * T, 12);
    expect(ch.bits).toEqual([0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 1]); // start, D0..D7, parity, stop
    expect(ch.sampleTimes).toHaveLength(11);
    expect(ch.sampleTimes[0]).toBeCloseTo(1e-3 + (0.5 + RX_EDGE_LATENCY_BITS) * T, 12);
    expect(ch.sampleTimes[10]).toBeCloseTo(1e-3 + (10.5 + RX_EDGE_LATENCY_BITS) * T, 12);
  });

  it('tolerates a small baud-rate error but not a large one', () => {
    const tx = cfg('9600 8E1');
    const ok = sampleUart(encodeUart(frame, tx), { ...tx, baud: 9600 * 1.02 });
    expect(values(ok.chars)).toEqual(frame);
    expect(ok.chars.some((ch) => ch.parityError || ch.framingError)).toBe(false);
    const bad = sampleUart(encodeUart(frame, tx), { ...tx, baud: 9600 * 1.1 });
    expect(values(bad.chars)).not.toEqual(frame);
  });

  it('a receiver at twice the baud rate reads 0x00 as 0x00 with a framing error', () => {
    // At 9600 the line is low for 9 bit times (start + 8 zeros). A 19200 receiver finishes its
    // character inside that low phase, so its stop-bit sample is still 0.
    const rx = sampleUart(encodeUart([0x00], cfg('9600 8N1')), cfg('19200 8N1'));
    expect(rx.chars).toHaveLength(1);
    expect(rx.chars[0]).toMatchObject({ value: 0x00, framingError: true });
  });

  it('a receiver at half the baud rate reads 0x00 as 0xF8 and misses 0x55 entirely', () => {
    // 19200 sender, 9600 receiver: every receiver bit spans two sender bits.
    // 0x00: line low for 9 fast bits = 4.5 slow bits → start, D0..D2 = 0, D3..D7 = 1 → 0xF8, stop looks fine.
    const a = sampleUart(encodeUart([0x00], cfg('19200 8N1')), cfg('9600 8N1'));
    expect(a.chars).toHaveLength(1);
    expect(a.chars[0]).toMatchObject({ value: 0xf8, framingError: false });
    // 0x55 toggles every fast bit: half a slow bit after each falling edge the line is high again,
    // so every start-bit check fails and nothing is received.
    const b = sampleUart(encodeUart([0x55], cfg('19200 8N1')), cfg('9600 8N1'));
    expect(b.chars).toHaveLength(0);
  });

  it('turns a Modbus request into garbage when the baud rates differ (9600 vs 19200)', () => {
    const fast = sampleUart(encodeUart(frame, cfg('9600 8E1')), cfg('19200 8E1'));
    expect(values(fast.chars)).not.toEqual(frame);
    expect(fast.chars.some((ch) => ch.framingError || ch.parityError)).toBe(true);
    const slow = sampleUart(encodeUart(frame, cfg('19200 8E1')), cfg('9600 8E1'));
    expect(values(slow.chars)).not.toEqual(frame);
    expect(slow.chars.length).toBeLessThan(frame.length);
  });

  it('8E1 sender, 8N1 receiver: bytes with an even number of 1s get a framing error', () => {
    // The receiver takes the parity bit for the stop bit. It is 1 for 0x01 (fine) and 0 for 0x03 (framing error).
    const tx = cfg('9600 8E1'), rx = cfg('9600 8N1');
    const one = sampleUart(encodeUart([0x01], tx), rx).chars;
    expect(one).toHaveLength(1);
    expect(one[0]).toMatchObject({ value: 0x01, framingError: false });
    const three = sampleUart(encodeUart([0x03], tx), rx).chars;
    expect(three[0]).toMatchObject({ value: 0x03, framingError: true });
    const all = sampleUart(encodeUart(frame, tx), rx).chars;
    expect(all.some((ch) => ch.framingError)).toBe(true);
  });

  it('8N1 sender, 8E1 receiver: the next start bit lands where the stop bit should be', () => {
    // 01 then 03 back to back. The receiver reads 0x01, takes the sender's stop bit as parity
    // (1 + 1 ones → even → fine) and then finds the next start bit instead of a stop bit.
    // It resynchronises on the next falling edge, inside the second character, and reads 0xE0.
    const chars = sampleUart(encodeUart([0x01, 0x03], cfg('9600 8N1')), cfg('9600 8E1')).chars;
    expect(chars).toHaveLength(2);
    expect(chars[0]).toMatchObject({ value: 0x01, parityError: false, framingError: true });
    expect(chars[1]).toMatchObject({ value: 0xe0, parityError: false, framingError: false });
  });

  it('even vs. odd parity: every character has a parity error', () => {
    const chars = sampleUart(encodeUart(frame, cfg('9600 8E1')), cfg('9600 8O1')).chars;
    expect(values(chars)).toEqual(frame);
    expect(chars.every((ch) => ch.parityError)).toBe(true);
  });

  it('a different number of stop bits does not break reception', () => {
    // Most UARTs check only the first stop bit, so 8N1 and 8N2 devices usually understand each other.
    expect(values(sampleUart(encodeUart(frame, cfg('9600 8N2')), cfg('9600 8N1')).chars)).toEqual(frame);
    expect(values(sampleUart(encodeUart(frame, cfg('9600 8N1')), cfg('9600 8N2')).chars)).toEqual(frame);
  });

  it('swapped A/B (inverted line) destroys every character', () => {
    const c = cfg('9600 8E1');
    const rx = sampleUart(encodeUart(frame, c, { invert: true }), c);
    expect(values(rx.chars)).not.toEqual(frame);
    expect(rx.chars.some((ch) => ch.framingError)).toBe(true); // the line now idles low: the last character never sees a stop bit
  });

  it('ignores glitches shorter than half a bit and respects `from`', () => {
    const c = cfg('9600 8N1');
    const T = bitTime(c);
    const spike = { initial: 1 as const, edges: [{ t: 0, level: 0 as const }, { t: 0.3 * T, level: 1 as const }], endTime: T };
    expect(sampleUart(spike, c).chars).toHaveLength(0);
    const w = encodeUart([0x11, 0x22, 0x33], c, { idleBits: 3 });
    expect(values(sampleUart(w, c, { from: 12 * T }).chars)).toEqual([0x22, 0x33]);
  });

  it('flips bits at the given bit error rate, reproducibly', () => {
    const c = cfg('9600 8E1');
    const data = Array.from({ length: 200 }, (_, i) => i & 0xff);
    // Three idle bits after every character, so that one damaged character cannot drag its neighbours along.
    const w = encodeUart(data, c, { idleBits: 3 });
    const run = (seed: number) => sampleUart(w, c, { bitErrorRate: 0.01, rng: createRng(seed) }).chars;
    const a = run(7), b = run(7);
    expect(values(a)).toEqual(values(b));
    const flagged = a.filter((ch) => ch.parityError || ch.framingError).length;
    // 200 characters × 11 sampled bits × 1 % ≈ 22 bit errors; most show up as a parity or framing error.
    expect(flagged).toBeGreaterThan(8);
    expect(flagged).toBeLessThan(45);
    expect(values(sampleUart(w, c, { bitErrorRate: 0 }).chars)).toEqual(data);
  });
});

describe('superposeWaveforms', () => {
  const c = cfg('9600 8N1');
  const T = bitTime(c);

  it('passes a single driver through and idles outside its window', () => {
    const w = encodeUart([0x5a], c, { startTime: 2 * T });
    const seen = superposeWaveforms([{ wave: w, from: 2 * T, to: w.endTime }]);
    expect(values(sampleUart(seen, c).chars)).toEqual([0x5a]);
    expect(levelAt(seen, 0)).toBe(1);
    const brokenIdle = superposeWaveforms([{ wave: w, from: 2 * T, to: w.endTime }], 0);
    expect(levelAt(brokenIdle, 0)).toBe(0);
    expect(levelAt(brokenIdle, w.endTime + T)).toBe(0);
  });

  it('keeps the previous level while two drivers disagree', () => {
    // Driver A sends 0x00 (low for 9 bits), driver B sends 0xFF (low for 1 bit) at the same time.
    const a = encodeUart([0x00], c), b = encodeUart([0xff], c);
    const seen = superposeWaveforms([{ wave: a, from: 0, to: a.endTime }, { wave: b, from: 0, to: b.endTime }]);
    // Both agree on the start bit (0); from bit 1 to 9 they disagree → the line holds 0; then both are 1.
    expect(seen.edges.map((e) => [Math.round(e.t / T), e.level])).toEqual([[0, 0], [9, 1]]);
  });

  it('two different frames sent at once are not received as either of them', () => {
    const fa = [0x11, 0x03, 0x02, 0x00, 0x7b], fb = [0x11, 0x03, 0x02, 0x01, 0xc8];
    const a = encodeUart(fa, c), b = encodeUart(fb, c, { startTime: 2.4 * T });
    const seen = superposeWaveforms([{ wave: a, from: 0, to: a.endTime }, { wave: b, from: 2.4 * T, to: b.endTime }]);
    const got = values(sampleUart(seen, c).chars);
    expect(got).not.toEqual(fa);
    expect(got).not.toEqual(fb);
  });
});
