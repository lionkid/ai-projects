/** Keeps the numbers quoted in README.md true. */
import { describe, it, expect } from 'vitest';
import { hexBytes } from '../util';
import {
  analyzeSegment, charBits, daisyChain, describeIssue, encodeUart, formatUartConfig, frameTimeMs, linkQuality, modbusRtuGaps,
  parseUartConfig, sampleUart, uartMismatch,
} from './index';

describe('serial README', () => {
  const cfg = parseUartConfig('19200 8E1')!;

  it('UART examples', () => {
    expect(formatUartConfig(cfg)).toBe('19200 8E1');
    expect(parseUartConfig('9600-8-N-1')).toEqual(parseUartConfig('9600 8n1'));
    expect(parseUartConfig('nonsense')).toBeNull();
    expect(['19200 8E1', '9600 8N2', '9600 8N1', '9600 7E1'].map((c) => charBits(parseUartConfig(c)!))).toEqual([11, 11, 10, 10]);
    expect(frameTimeMs(8, cfg)).toBeCloseTo(4.583, 3);
    expect(modbusRtuGaps(cfg).t15Ms).toBeCloseTo(0.859, 3);
    expect(modbusRtuGaps(cfg).t35Ms).toBeCloseTo(2.005, 3);
    expect(modbusRtuGaps({ ...cfg, baud: 38400 })).toEqual({ t15Ms: 0.75, t35Ms: 1.75 });
    expect(uartMismatch(cfg, parseUartConfig('9600 8N1')!)).toEqual(['baud', 'parity']);
  });

  it('what a mismatch looks like', () => {
    const wave = encodeUart([0x01, 0x03, 0x00, 0x00, 0x00, 0x01, 0x84, 0x0a], cfg);
    const rx = (settings: string) => {
      const chars = sampleUart(wave, parseUartConfig(settings)!).chars;
      return [hexBytes(chars.map((c) => c.value)), chars.filter((c) => c.parityError).length, chars.filter((c) => c.framingError).length];
    };
    expect(rx('19200 8E1')).toEqual(['01 03 00 00 00 01 84 0A', 0, 0]);
    expect(rx('9600 8E1')).toEqual(['14 00 84 FE', 2, 2]);
    expect(rx('38400 8E1')).toEqual(['06 1E 00 00 00 06 60 86 00', 0, 8]);
    expect(rx('19200 8O1')).toEqual(['01 03 00 00 00 01 84 0A', 8, 0]);
    expect(rx('19200 8N1')).toEqual(['01 03 00 00 00 01 84 0A', 0, 6]);
  });

  it('segment examples', () => {
    const seg = daisyChain(['master', 'S1', 'S2', 'S3'], { lengthM: 300, baud: 19200 });
    const a = analyzeSegment(seg);
    expect(a.issues).toEqual([]);
    expect([a.loadOhm.toFixed(1), a.driveVoltage.toFixed(2), a.idleVoltage.toFixed(2)]).toEqual(['56.4', '2.15', '0.25']);
    const open = { ...seg, nodes: seg.nodes.map((n) => ({ ...n, termination: false })) };
    expect(analyzeSegment(open).issues.map((i) => `${i.severity}: ${i.code}`)).toEqual(['warn: no-termination']);
    expect(linkQuality(open, 'master', 'S3').bitErrorRate).toBe(0);
    expect(describeIssue(analyzeSegment(open).issues[0]).title).toBe('沒有終端電阻');
    // The fault table: 100 m at 921600 bit/s without terminators, and a 30 m stub at 19200 bit/s.
    const fast = daisyChain(['master', 'S1', 'S2', 'S3'], { lengthM: 100, baud: 921600 });
    const fastOpen = { ...fast, nodes: fast.nodes.map((n) => ({ ...n, termination: false })) };
    expect(linkQuality(fastOpen, 'master', 'S1').bitErrorRate).toBe(0);
    for (const id of ['S2', 'S3']) {
      expect(linkQuality(fastOpen, 'master', id).bitErrorRate).toBeGreaterThan(0.005);
      expect(linkQuality(fastOpen, 'master', id).bitErrorRate).toBeLessThan(0.05);
      expect(linkQuality(fast, 'master', id).bitErrorRate).toBe(0);
    }
    const stub = { ...seg, nodes: seg.nodes.map((n) => (n.id === 'S1' ? { ...n, stubM: 30 } : n)) };
    expect(analyzeSegment(stub).issues.map((i) => `${i.severity}: ${i.code}`)).toEqual(['error: stub-too-long']);
    expect(['S1', 'S2', 'S3'].map((id) => linkQuality(stub, 'master', id).bitErrorRate)).toEqual([0, 0, 0]);
    const many = daisyChain(Array.from({ length: 40 }, (_, i) => (i ? `S${i}` : 'master')), { lengthM: 500, baud: 19200 });
    expect([analyzeSegment(many).loadOhm.toFixed(0), analyzeSegment(many).driveVoltage.toFixed(2)]).toEqual(['52', '2.09']);
  });
});
