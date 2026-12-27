import { describe, expect, it } from 'vitest';
import { findDoc, readDocValue } from '@/sim/modbus';
import {
  INT_POINTS, arrangeBytes, createPlant, decodeWith, diagnose, emptyDraft, formatNumber, parseAddress, parseUnit, signednessDiffers, readRegisters,
  resolveTag, runDrive, sameValue, statusFacts,
} from './logic';

describe('offset scene', () => {
  it('address = item number − 1; one further is the neighbour, without any error', () => {
    const { bus, pm } = createPlant();
    const freq = INT_POINTS.find((p) => p.zh === '頻率')!;
    for (const p of INT_POINTS) expect(Number(p.reference) - 40001).toBe(p.address);
    expect(readRegisters(bus, 2, 3, freq.address, 1).values![0] * 0.1).toBeCloseTo(60, 0);
    const wrong = readRegisters(bus, 2, 3, 15, 1);
    expect(wrong.tx.status).toBe('ok');
    expect(wrong.values![0]).toBe(Math.round((pm.powerKw / 0.92) * 100));
    expect(readRegisters(bus, 2, 3, 40015, 1).tx.exceptionCode).toBe(2);
    expect(readRegisters(bus, 2, 4, 14, 1).tx.exceptionCode).toBe(2);
  });
});

describe('decoding', () => {
  it('reads the freezer as −5.0 °C only when signed and scaled', () => {
    const { values } = readRegisters(createPlant().bus, 4, 4, 0, 1);
    expect(values).toEqual([0xffce]);
    expect(decodeWith(values!, { type: 'int16', order: 'ABCD', scale: 0.1 })).toBe(-5);
    expect(decodeWith(values!, { type: 'uint16', order: 'ABCD', scale: 0.1 })).toBe(6548.6);
    expect(decodeWith(values!, { type: 'float32', order: 'ABCD', scale: 1 })).toBeNull();
  });
  it('123.456 is 42F6 E979 (ABCD) and E979 42F6 (CDAB)', () => {
    expect(decodeWith([0x42f6, 0xe979], { type: 'float32', order: 'ABCD', scale: 1 })).toBeCloseTo(123.456, 3);
    expect(decodeWith([0xe979, 0x42f6], { type: 'float32', order: 'CDAB', scale: 1 })).toBeCloseTo(123.456, 3);
    for (const [order, regs] of [['ABCD', [0x42f6, 0xe979]], ['CDAB', [0xe979, 0x42f6]], ['BADC', [0xf642, 0x79e9]], ['DCBA', [0x79e9, 0xf642]]] as const) {
      expect(arrangeBytes(regs, order).assembled).toEqual([0x42, 0xf6, 0xe9, 0x79]);
      expect(decodeWith(regs, { type: 'float32', order, scale: 1 })).toBeCloseTo(123.456, 3);
    }
  });
  it('the numbers quoted in the quiz are right', () => {
    // 220.0 = 435C 0000, sent low word first and read high word first
    expect(decodeWith([0x0000, 0x435c], { type: 'float32', order: 'CDAB', scale: 1 })).toBe(220);
    expect(formatNumber(decodeWith([0x0000, 0x435c], { type: 'float32', order: 'ABCD', scale: 1 })!, 1)).toBe('2.42e−41');
    expect(decodeWith([0xff38], { type: 'int16', order: 'ABCD', scale: 0.1 })).toBe(-20);
  });
  it('diagnoses typical mistakes', () => {
    expect(diagnose(-5, -5)).toBe('match');
    expect(diagnose(6548.6, -5)).toBe('sign');
    expect(diagnose(-50, -5)).toBe('scale');
    expect(diagnose(2.4e-41, 220)).toBe('type-order');
    expect(diagnose(NaN, 220)).toBe('type-order');
    expect(diagnose(60, 47.3)).toBe('other-point');
  });
  it('accepts what the panel shows as equal, and never calls an equal size a scale error', () => {
    expect(diagnose(220.5, 220.506, 0.05)).toBe('match');
    expect(diagnose(220.6, 220.506, 0.05)).toBe('other-point');
  });
  it('tells types apart that agree only by luck', () => {
    expect(signednessDiffers('uint16', 'int16')).toBe(true);
    expect(signednessDiffers('int32', 'uint32')).toBe(true);
    expect(signednessDiffers('int16', 'int16')).toBe(false);
    expect(signednessDiffers('uint16', 'float32')).toBe(false);
  });
});

describe('tags', () => {
  it('needs every field, the word order only for 32 bits', () => {
    const d = { ...emptyDraft(), unit: '1', fc: '4' as const, address: '0', type: 'int16' as const };
    expect(resolveTag(d)).toBeNull();
    expect(resolveTag({ ...d, scale: '0.1' })).not.toBeNull();
    expect(resolveTag({ ...d, scale: '1', type: 'float32' })).toBeNull();
    expect(parseAddress('0x2100')).toBe(8448);
    expect(parseAddress('')).toBeNull();
    expect(parseAddress('-1')).toBeNull();
    expect(parseAddress('70000')).toBeNull();
    expect(parseUnit('247')).toBe(247);
    expect(parseUnit('0')).toBeNull();
    expect(parseUnit('300')).toBeNull();
  });
  it('correct tags follow the devices; the set point never looks like PV', () => {
    const { bus, pm, tc, tick } = createPlant();
    for (let i = 0; i < 300; i++) {
      tick(1);
      const pv = readRegisters(bus, 1, 4, 0, 1).values!;
      expect(sameValue(decodeWith(pv, { type: 'int16', order: 'ABCD', scale: 0.1 }), readDocValue(tc, findDoc(tc, 'Process value (PV)') ?? tc.registers[0]) as number)).toBe(true);
      expect(pv[0]).toBeLessThan(500);
    }
    const kwh = decodeWith(readRegisters(bus, 2, 4, 10, 2).values!, { type: 'uint32', order: 'CDAB', scale: 0.01 });
    expect(sameValue(kwh, readDocValue(pm, findDoc(pm, 'Active energy')!) as number)).toBe(true);
  });
});

describe('status word', () => {
  it('45 Hz forward gives running + at reference', () => {
    const { bus, vfd } = createPlant();
    runDrive(vfd);
    const word = readRegisters(bus, 3, 3, 0x2100, 1).values![0];
    expect(word).toBe(0x0005);
    expect(statusFacts(word)).toEqual({ run: 'on', dir: 'forward', fault: 'no' });
    expect(statusFacts(0x000a)).toEqual({ run: 'off', dir: 'reverse', fault: 'yes' });
  });
});
