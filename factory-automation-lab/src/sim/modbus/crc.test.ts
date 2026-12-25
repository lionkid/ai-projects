import { describe, it, expect } from 'vitest';
import { parseHexBytes } from '../util';
import { appendCrc, checkCrc, crc16Modbus, crc16Trace, crcBytes } from './crc';

const hex = (text: string): number[] => parseHexBytes(text)!;

describe('crc16Modbus', () => {
  it('matches the published check value of CRC-16/MODBUS', () => {
    // "123456789" → 0x4B37 is the catalogue check value for poly 0xA001 (reflected), init 0xFFFF.
    expect(crc16Modbus(Array.from('123456789', (c) => c.charCodeAt(0)))).toBe(0x4b37);
    expect(crc16Modbus([])).toBe(0xffff);
  });

  it('matches well-known request frames (CRC is sent low byte first)', () => {
    const vectors: [string, string][] = [
      ['01 03 00 00 00 0A', 'C5 CD'], // read 10 holding registers from unit 1
      ['11 03 00 6B 00 03', '76 87'], // the example of the Modicon reference guide
      ['11 01 00 13 00 25', '0E 84'],
      ['11 0F 00 13 00 0A 02 CD 01', 'BF 0B'],
      ['01 06 00 01 00 03', '98 0B'],
      ['01 83 02', 'C0 F1'], // exception response: illegal data address
    ];
    for (const [body, crc] of vectors) {
      expect(crcBytes(crc16Modbus(hex(body)))).toEqual(hex(crc));
      expect(appendCrc(hex(body))).toEqual([...hex(body), ...hex(crc)]);
    }
  });

  it('crcBytes puts the low byte first', () => {
    expect(crcBytes(0xcdc5)).toEqual([0xc5, 0xcd]);
  });

  it('checkCrc accepts intact frames and rejects any single-bit error', () => {
    const frame = hex('01 03 00 00 00 0A C5 CD');
    expect(checkCrc(frame)).toBe(true);
    for (let byte = 0; byte < frame.length; byte++) {
      for (let bit = 0; bit < 8; bit++) {
        const bad = [...frame];
        bad[byte] ^= 1 << bit;
        expect(checkCrc(bad)).toBe(false);
      }
    }
    expect(checkCrc(hex('01 03'))).toBe(false);
    expect(checkCrc(hex('01 03 00 00 00 0A CD C5'))).toBe(false); // CRC bytes in the wrong order
  });

  it('crc16Trace shows the register after every byte', () => {
    const steps = crc16Trace(hex('01 03'));
    expect(steps).toHaveLength(2);
    expect(steps[0]).toMatchObject({ index: 0, byte: 0x01, before: 0xffff, afterXor: 0xfffe });
    // 0x807E is the CRC of the single byte 01 (so "01 7E 80" is a self-consistent frame).
    expect(steps[0].after).toBe(0x807e);
    expect(steps[1].before).toBe(0x807e);
    expect(steps[1].after).toBe(crc16Modbus(hex('01 03')));
    expect(checkCrc([0x01, 0x7e, 0x80])).toBe(true);
  });
});
