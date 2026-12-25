import { describe, it, expect } from 'vitest';
import {
  WORD_ORDERS, allInterpretations, applyScale, decodeRegisters, encodeRegisters, formatValue, parseReference, registerCount,
  removeScale, toReference,
} from './codec';

describe('16-bit values', () => {
  it('decodes signed and unsigned', () => {
    expect(decodeRegisters([0xffce], 'int16')).toBe(-50);
    expect(decodeRegisters([0xffce], 'uint16')).toBe(65486);
    expect(decodeRegisters([0x00fd], 'int16')).toBe(253);
    expect(encodeRegisters(-50, 'int16')).toEqual([0xffce]);
    expect(encodeRegisters(65486, 'uint16')).toEqual([0xffce]);
  });

  it('BADC / DCBA swap the two bytes of a single register', () => {
    expect(decodeRegisters([0x1234], 'uint16', 'BADC')).toBe(0x3412);
    expect(decodeRegisters([0x1234], 'uint16', 'DCBA')).toBe(0x3412);
    expect(decodeRegisters([0x1234], 'uint16', 'CDAB')).toBe(0x1234);
    expect(encodeRegisters(0x3412, 'uint16', 'BADC')).toEqual([0x1234]);
  });
});

describe('32-bit values in the four byte orders', () => {
  // 123.456 as IEEE 754 single precision is 0x42F6E979: A = 42, B = F6, C = E9, D = 79.
  const float: Record<string, number[]> = {
    ABCD: [0x42f6, 0xe979],
    CDAB: [0xe979, 0x42f6],
    BADC: [0xf642, 0x79e9],
    DCBA: [0x79e9, 0xf642],
  };

  it('encodes 123.456 as float32', () => {
    for (const order of WORD_ORDERS) expect(encodeRegisters(123.456, 'float32', order)).toEqual(float[order]);
  });

  it('decodes 123.456 only with the matching order', () => {
    for (const order of WORD_ORDERS) expect(decodeRegisters(float[order], 'float32', order)).toBeCloseTo(123.456, 4);
    // The classic trap: a CDAB device read as ABCD gives nonsense, not an error.
    const wrong = decodeRegisters(float.CDAB, 'float32', 'ABCD') as number;
    expect(Math.abs(wrong - 123.456)).toBeGreaterThan(1e6);
  });

  it('handles integers, including negative ones', () => {
    // 0x12345678 = 305419896
    expect(encodeRegisters(305419896, 'uint32', 'ABCD')).toEqual([0x1234, 0x5678]);
    expect(encodeRegisters(305419896, 'uint32', 'CDAB')).toEqual([0x5678, 0x1234]);
    expect(encodeRegisters(305419896, 'uint32', 'BADC')).toEqual([0x3412, 0x7856]);
    expect(encodeRegisters(305419896, 'uint32', 'DCBA')).toEqual([0x7856, 0x3412]);
    expect(decodeRegisters([0x5678, 0x1234], 'uint32', 'CDAB')).toBe(305419896);
    // −123456 = 0xFFFE1DC0
    expect(encodeRegisters(-123456, 'int32', 'ABCD')).toEqual([0xfffe, 0x1dc0]);
    expect(decodeRegisters([0xfffe, 0x1dc0], 'int32', 'ABCD')).toBe(-123456);
    expect(decodeRegisters([0xfffe, 0x1dc0], 'uint32', 'ABCD')).toBe(4294843840);
    expect(decodeRegisters([0x1dc0, 0xfffe], 'int32', 'CDAB')).toBe(-123456);
    for (const order of WORD_ORDERS) {
      for (const type of ['int32', 'uint32'] as const) {
        const v = type === 'int32' ? -2000000000 : 4000000000;
        expect(decodeRegisters(encodeRegisters(v, type, order), type, order)).toBe(v);
      }
    }
  });

  it('returns NaN when a register is missing', () => {
    expect(decodeRegisters([0x42f6], 'float32')).toBeNaN();
    expect(decodeRegisters([], 'int16')).toBeNaN();
  });
});

describe('ASCII', () => {
  it('packs two characters per register, high byte first', () => {
    expect(encodeRegisters('TC-100', 'ascii')).toEqual([0x5443, 0x2d31, 0x3030]); // "TC" "-1" "00"
    expect(decodeRegisters([0x5443, 0x2d31, 0x3030], 'ascii')).toBe('TC-100');
    expect(encodeRegisters('ABC', 'ascii')).toEqual([0x4142, 0x4300]);             // padded with NUL
    expect(decodeRegisters([0x4142, 0x4300], 'ascii')).toBe('ABC');
    expect(decodeRegisters([0x4142, 0x2020], 'ascii')).toBe('AB');                 // trailing spaces trimmed
    expect(decodeRegisters([0x4142, 0x0143], 'ascii')).toBe('AB.C');               // unprintable byte shown as a dot
    expect(decodeRegisters([0x4241, 0x4443], 'ascii', 'BADC')).toBe('ABCD');
    expect(encodeRegisters('ABCD', 'ascii', 'BADC')).toEqual([0x4241, 0x4443]);
  });

  it('registerCount tells how many registers a type needs', () => {
    expect(registerCount('int16')).toBe(1);
    expect(registerCount('float32')).toBe(2);
    expect(registerCount('uint32')).toBe(2);
    expect(registerCount('ascii', 7)).toBe(4);
  });
});

describe('allInterpretations', () => {
  it('offers every reading of the same two registers', () => {
    const list = allInterpretations([0xe979, 0x42f6]);
    expect(list).toHaveLength(2 + 12 + 2);
    const find = (type: string, order: string | null) => list.find((i) => i.type === type && i.order === order)!;
    expect(find('uint16', null).value).toBe(0xe979);
    expect(find('int16', null).value).toBe(0xe979 - 65536);
    expect(find('float32', 'CDAB').text).toBe('123.456');
    expect(find('uint32', 'CDAB').value).toBe(0x42f6e979);
    expect(find('uint32', 'ABCD').value).toBe(0xe97942f6);
    expect(find('float32', 'CDAB').registers).toBe(2);
    expect(find('ascii', 'ABCD').registers).toBe(2);
  });

  it('offers only the 16-bit readings and text for one register', () => {
    expect(allInterpretations([0x00fd]).map((i) => `${i.type}:${i.text}`)).toEqual(['uint16:253', 'int16:253', 'ascii:', 'ascii:.']);
    expect(allInterpretations([])).toEqual([]);
  });
});

describe('scaling', () => {
  it('converts raw counts to engineering values without rounding noise', () => {
    expect(applyScale(253, 0.1)).toBe(25.3);
    expect(applyScale(-50, 0.1)).toBe(-5);
    expect(applyScale(6000, 0.01)).toBe(60);
    expect(applyScale(12000, 0.001, -4)).toBe(8);
    expect(applyScale(7)).toBe(7);
    expect(removeScale(25.3, 0.1)).toBe(253);
    expect(removeScale(-5, 0.1)).toBe(-50);
    expect(removeScale(8, 0.001, -4)).toBe(12000);
  });

  it('formats values compactly', () => {
    expect(formatValue(253)).toBe('253');
    expect(formatValue(123.45600128173828)).toBe('123.456');
    expect(formatValue(1.5e-7)).toBe('1.5000e-7');
    expect(formatValue(NaN)).toBe('NaN');
    expect(formatValue('abc')).toBe('abc');
  });
});

describe('reference numbers', () => {
  it('parses 5- and 6-digit references into table, 0-based address and read function', () => {
    expect(parseReference('40001')).toEqual({ table: 'holdingRegisters', address: 0, number: 1, readFunction: 3, digits: 5 });
    expect(parseReference('400001')).toEqual({ table: 'holdingRegisters', address: 0, number: 1, readFunction: 3, digits: 6 });
    expect(parseReference('30010')).toEqual({ table: 'inputRegisters', address: 9, number: 10, readFunction: 4, digits: 5 });
    expect(parseReference('00001')).toEqual({ table: 'coils', address: 0, number: 1, readFunction: 1, digits: 5 });
    expect(parseReference('10005')).toEqual({ table: 'discreteInputs', address: 4, number: 5, readFunction: 2, digits: 5 });
    expect(parseReference(40108)).toMatchObject({ table: 'holdingRegisters', address: 107 }); // the spec's "register 108" example
    expect(parseReference('465536')).toMatchObject({ table: 'holdingRegisters', address: 65535 });
    expect(parseReference(' 48193 ')).toMatchObject({ table: 'holdingRegisters', address: 8192 }); // 0x2000
    expect(parseReference(17)).toMatchObject({ table: 'coils', address: 16 });
  });

  it('rejects what is not a reference', () => {
    for (const bad of ['40000', '20001', '50001', '465537', '4x0001', '', 'abc', '4000001', '-40001', '300000']) {
      expect(parseReference(bad)).toBeNull();
    }
  });

  it('formats references and switches to six digits when needed', () => {
    expect(toReference('holdingRegisters', 0)).toBe('40001');
    expect(toReference('holdingRegisters', 0, 6)).toBe('400001');
    expect(toReference('inputRegisters', 9)).toBe('30010');
    expect(toReference('coils', 0)).toBe('00001');
    expect(toReference('discreteInputs', 4)).toBe('10005');
    expect(toReference('holdingRegisters', 8192)).toBe('48193');
    expect(toReference('holdingRegisters', 9998)).toBe('49999');
    expect(toReference('holdingRegisters', 9999)).toBe('410000');
    expect(toReference('holdingRegisters', 65535)).toBe('465536');
  });

  it('round-trips', () => {
    for (const ref of ['00001', '10005', '30010', '40001', '49999', '410000', '465536']) {
      const r = parseReference(ref)!;
      expect(toReference(r.table, r.address, r.digits)).toBe(ref);
    }
  });
});
