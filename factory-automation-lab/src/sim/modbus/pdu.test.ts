import { describe, it, expect } from 'vitest';
import { parseHexBytes } from '../util';
import {
  EXCEPTION, FC, FUNCTIONS, FUNCTION_CODES, LIMITS, TABLES,
  buildException, buildRequest, buildResponse, exceptionInfo, functionInfo, isExceptionPdu,
  packBits, parseRequest, parseResponse, readU16, requestQuantity, toInt16, toUint16, u16, unpackBits, validateRequest,
  type ModbusRequest, type ModbusResponse,
} from './pdu';

const hex = (text: string): number[] => parseHexBytes(text)!;
const bits = (pattern: string): boolean[] => Array.from(pattern.replace(/\s/g, ''), (c) => c === '1');

describe('function and exception tables', () => {
  it('lists the eight public function codes with their limits', () => {
    expect(FUNCTION_CODES).toEqual([1, 2, 3, 4, 5, 6, 15, 16]);
    expect(FC.WRITE_MULTIPLE_COILS).toBe(0x0f);
    expect(FC.WRITE_MULTIPLE_REGISTERS).toBe(0x10);
    expect(FUNCTIONS[1].maxQuantity).toBe(2000);
    expect(FUNCTIONS[2].maxQuantity).toBe(2000);
    expect(FUNCTIONS[3].maxQuantity).toBe(125);
    expect(FUNCTIONS[4].maxQuantity).toBe(125);
    expect(FUNCTIONS[15].maxQuantity).toBe(1968);
    expect(FUNCTIONS[16].maxQuantity).toBe(123);
    expect(FUNCTIONS[3]).toMatchObject({ name: 'Read Holding Registers', zh: '讀取保持暫存器', table: 'holdingRegisters', kind: 'read' });
    expect(functionInfo(4)?.table).toBe('inputRegisters');
    expect(functionInfo(7)).toBeUndefined();
    expect(functionInfo(0x83)).toBeUndefined();
    expect(LIMITS.PDU_BYTES).toBe(253);
  });

  it('maps each table to its reference prefix and functions', () => {
    expect(TABLES.coils).toMatchObject({ prefix: 0, bits: 1, readFunction: 1, writeSingleFunction: 5, writeMultipleFunction: 15 });
    expect(TABLES.discreteInputs).toMatchObject({ prefix: 1, bits: 1, readFunction: 2, writable: false });
    expect(TABLES.inputRegisters).toMatchObject({ prefix: 3, bits: 16, readFunction: 4, writable: false });
    expect(TABLES.holdingRegisters).toMatchObject({ prefix: 4, bits: 16, readFunction: 3, writeSingleFunction: 6, writeMultipleFunction: 16 });
  });

  it('names the exception codes', () => {
    expect(EXCEPTION.GATEWAY_PATH_UNAVAILABLE).toBe(0x0a);
    expect(EXCEPTION.GATEWAY_TARGET_FAILED_TO_RESPOND).toBe(0x0b);
    expect(exceptionInfo(1).name).toBe('Illegal Function');
    expect(exceptionInfo(2)).toMatchObject({ name: 'Illegal Data Address', zh: '不合法的資料位址' });
    expect(exceptionInfo(3).name).toBe('Illegal Data Value');
    expect(exceptionInfo(4).name).toBe('Server Device Failure');
    expect(exceptionInfo(5).name).toBe('Acknowledge');
    expect(exceptionInfo(6).name).toBe('Server Device Busy');
    expect(exceptionInfo(0x0a).name).toBe('Gateway Path Unavailable');
    expect(exceptionInfo(0x0b).name).toBe('Gateway Target Device Failed to Respond');
    expect(exceptionInfo(0x77).name).toBe('Unknown Exception');
  });
});

describe('small helpers', () => {
  it('converts 16-bit values', () => {
    expect(u16(0x1234)).toEqual([0x12, 0x34]);
    expect(readU16([0xab, 0x12, 0x34], 1)).toBe(0x1234);
    expect(toInt16(0xffce)).toBe(-50);
    expect(toInt16(0x7fff)).toBe(32767);
    expect(toUint16(-50)).toBe(0xffce);
    expect(toUint16(-1)).toBe(0xffff);
  });

  it('packs bits LSB first, as in the specification example', () => {
    // Coils 20–38 (specification §6.1): 27..20 = 1100 1101 → 0xCD, 35..28 = 0110 1011 → 0x6B, 38..36 = 101 → 0x05.
    const coils = bits('10110011 11010110 101');
    expect(packBits(coils)).toEqual([0xcd, 0x6b, 0x05]);
    expect(unpackBits([0xcd, 0x6b, 0x05], 19)).toEqual(coils);
    expect(packBits([true, false, true])).toEqual([0x05]);
    expect(unpackBits([0x05])).toEqual([true, false, true, false, false, false, false, false]);
    expect(packBits([])).toEqual([]);
  });
});

describe('requests', () => {
  // Every example below is taken from the specification (V1.1b3, section 6).
  const examples: [string, ModbusRequest, string][] = [
    ['FC 01 read 19 coils from address 19', { fc: 1, address: 19, quantity: 19 }, '01 00 13 00 13'],
    ['FC 02 read 22 inputs from address 196', { fc: 2, address: 196, quantity: 22 }, '02 00 C4 00 16'],
    ['FC 03 read 3 registers from address 107', { fc: 3, address: 107, quantity: 3 }, '03 00 6B 00 03'],
    ['FC 04 read 1 register from address 8', { fc: 4, address: 8, quantity: 1 }, '04 00 08 00 01'],
    ['FC 05 switch coil 172 on', { fc: 5, address: 172, value: true }, '05 00 AC FF 00'],
    ['FC 06 write 3 to register 1', { fc: 6, address: 1, value: 3 }, '06 00 01 00 03'],
    ['FC 15 write 10 coils from address 19', { fc: 15, address: 19, values: bits('10110011 10') }, '0F 00 13 00 0A 02 CD 01'],
    ['FC 16 write 2 registers from address 1', { fc: 16, address: 1, values: [0x000a, 0x0102] }, '10 00 01 00 02 04 00 0A 01 02'],
  ];

  for (const [name, req, pdu] of examples) {
    it(`${name}: build and parse round trip`, () => {
      expect(buildRequest(req)).toEqual(hex(pdu));
      expect(parseRequest(hex(pdu))).toEqual({ ok: true, request: req });
      expect(validateRequest(req)).toBeNull();
    });
  }

  it('encodes OFF as 0x0000 and negative register values as two\'s complement', () => {
    expect(buildRequest({ fc: 5, address: 0, value: false })).toEqual(hex('05 00 00 00 00'));
    expect(buildRequest({ fc: 6, address: 0, value: -50 })).toEqual(hex('06 00 00 FF CE'));
    expect(buildRequest({ fc: 16, address: 0, values: [-1] })).toEqual(hex('10 00 00 00 01 02 FF FF'));
  });

  it('requestQuantity counts the items touched', () => {
    expect(requestQuantity({ fc: 3, address: 0, quantity: 7 })).toBe(7);
    expect(requestQuantity({ fc: 6, address: 0, value: 1 })).toBe(1);
    expect(requestQuantity({ fc: 15, address: 0, values: [true, false, true] })).toBe(3);
  });

  it('accepts the maximum quantities and rejects one more with exception 03', () => {
    const limits: [1 | 2 | 3 | 4, number][] = [[1, 2000], [2, 2000], [3, 125], [4, 125]];
    for (const [fc, max] of limits) {
      expect(validateRequest({ fc, address: 0, quantity: max })).toBeNull();
      expect(parseRequest(buildRequest({ fc, address: 0, quantity: max })).ok).toBe(true);
      expect(validateRequest({ fc, address: 0, quantity: max + 1 })).toMatchObject({ field: 'quantity', exception: 3 });
      expect(parseRequest(buildRequest({ fc, address: 0, quantity: max + 1 }))).toMatchObject({ ok: false, exception: 3 });
      expect(parseRequest(buildRequest({ fc, address: 0, quantity: 0 }))).toMatchObject({ ok: false, exception: 3 });
    }
    const coils = (n: number): ModbusRequest => ({ fc: 15, address: 0, values: new Array<boolean>(n).fill(true) });
    const regs = (n: number): ModbusRequest => ({ fc: 16, address: 0, values: new Array<number>(n).fill(1) });
    expect(validateRequest(coils(1968))).toBeNull();
    expect(parseRequest(buildRequest(coils(1968))).ok).toBe(true);
    expect(buildRequest(coils(1968))).toHaveLength(6 + 246);
    expect(validateRequest(coils(1969))).toMatchObject({ exception: 3 });
    expect(parseRequest(buildRequest(coils(1969)))).toMatchObject({ ok: false, exception: 3 });
    expect(validateRequest(regs(123))).toBeNull();
    expect(parseRequest(buildRequest(regs(123))).ok).toBe(true);
    expect(buildRequest(regs(123))).toHaveLength(252); // 6 header bytes + 246 data bytes, within the 253-byte PDU limit
    expect(validateRequest(regs(124))).toMatchObject({ exception: 3 });
    expect(parseRequest(buildRequest(regs(124)))).toMatchObject({ ok: false, exception: 3 });
  });

  it('rejects malformed requests the way a slave must', () => {
    expect(parseRequest(hex('07 00 00 00 01'))).toMatchObject({ ok: false, fc: 7, exception: EXCEPTION.ILLEGAL_FUNCTION });
    expect(parseRequest(hex('83 00 00 00 01'))).toMatchObject({ ok: false, exception: EXCEPTION.ILLEGAL_FUNCTION });
    expect(parseRequest([])).toMatchObject({ ok: false, exception: EXCEPTION.ILLEGAL_FUNCTION });
    expect(parseRequest(hex('03 00 00 00'))).toMatchObject({ ok: false, exception: EXCEPTION.ILLEGAL_DATA_VALUE });
    expect(parseRequest(hex('03 00 00 00 01 00'))).toMatchObject({ ok: false, exception: EXCEPTION.ILLEGAL_DATA_VALUE });
    // FC 05 only knows FF00 and 0000: "1" is a classic mistake.
    expect(parseRequest(hex('05 00 00 00 01'))).toMatchObject({ ok: false, exception: EXCEPTION.ILLEGAL_DATA_VALUE });
    // FC 16: byte count must be twice the quantity, and the data must really be there.
    expect(parseRequest(hex('10 00 01 00 02 03 00 0A 01'))).toMatchObject({ ok: false, exception: EXCEPTION.ILLEGAL_DATA_VALUE });
    expect(parseRequest(hex('10 00 01 00 02 04 00 0A'))).toMatchObject({ ok: false, exception: EXCEPTION.ILLEGAL_DATA_VALUE });
    // FC 15: 10 coils need 2 data bytes.
    expect(parseRequest(hex('0F 00 13 00 0A 01 CD'))).toMatchObject({ ok: false, exception: EXCEPTION.ILLEGAL_DATA_VALUE });
    // Address + quantity must not run past 65535.
    expect(parseRequest(hex('03 FF FF 00 02'))).toMatchObject({ ok: false, exception: EXCEPTION.ILLEGAL_DATA_ADDRESS });
    expect(parseRequest(hex('03 FF FF 00 01'))).toMatchObject({ ok: true });
    expect(validateRequest({ fc: 3, address: 65535, quantity: 2 })).toMatchObject({ field: 'address', exception: 2 });
    expect(validateRequest({ fc: 3, address: 70000, quantity: 1 })).toMatchObject({ field: 'address', exception: 2 });
    expect(validateRequest({ fc: 6, address: 0, value: 70000 })).toMatchObject({ field: 'value', exception: 3 });
    expect(validateRequest({ fc: 16, address: 0, values: [1, 1.5] })).toMatchObject({ field: 'value', exception: 3 });
  });
});

describe('responses', () => {
  const examples: [string, ModbusResponse, string][] = [
    ['FC 01', { kind: 'bits', fc: 1, values: bits('10110011 11010110 10100000') }, '01 03 CD 6B 05'],
    ['FC 02', { kind: 'bits', fc: 2, values: bits('00110101 11011011 10101100') }, '02 03 AC DB 35'],
    ['FC 03', { kind: 'registers', fc: 3, values: [0x022b, 0x0000, 0x0064] }, '03 06 02 2B 00 00 00 64'],
    ['FC 04', { kind: 'registers', fc: 4, values: [0x000a] }, '04 02 00 0A'],
    ['FC 05', { kind: 'write-coil', fc: 5, address: 172, value: true }, '05 00 AC FF 00'],
    ['FC 06', { kind: 'write-register', fc: 6, address: 1, value: 3 }, '06 00 01 00 03'],
    ['FC 15', { kind: 'write-multiple', fc: 15, address: 19, quantity: 10 }, '0F 00 13 00 0A'],
    ['FC 16', { kind: 'write-multiple', fc: 16, address: 1, quantity: 2 }, '10 00 01 00 02'],
    ['exception', { kind: 'exception', fc: 1, exceptionCode: 2 }, '81 02'],
  ];

  for (const [name, res, pdu] of examples) {
    it(`${name}: build and parse round trip`, () => {
      expect(buildResponse(res)).toEqual(hex(pdu));
      expect(parseResponse(hex(pdu))).toEqual({ ok: true, response: res });
    });
  }

  it('uses the request to trim the padding bits of FC 01/02', () => {
    const r = parseResponse(hex('01 03 CD 6B 05'), { fc: 1, address: 19, quantity: 19 });
    expect(r).toEqual({ ok: true, response: { kind: 'bits', fc: 1, values: bits('10110011 11010110 101') } });
  });

  it('checks the response against the request', () => {
    const read3: ModbusRequest = { fc: 3, address: 107, quantity: 3 };
    expect(parseResponse(hex('03 06 02 2B 00 00 00 64'), read3).ok).toBe(true);
    expect(parseResponse(hex('03 04 02 2B 00 00'), read3)).toMatchObject({ ok: false });       // one register short
    expect(parseResponse(hex('04 06 02 2B 00 00 00 64'), read3)).toMatchObject({ ok: false }); // wrong function
    expect(parseResponse(hex('03 06 02 2B 00 00'), read3)).toMatchObject({ ok: false });       // byte count lies
    expect(parseResponse(hex('06 00 02 00 03'), { fc: 6, address: 1, value: 3 })).toMatchObject({ ok: false }); // wrong address echoed
    expect(parseResponse(hex('01 02 CD 6B'), { fc: 1, address: 0, quantity: 19 })).toMatchObject({ ok: false });
    expect(parseResponse(hex('83 02'), read3)).toEqual({ ok: true, response: { kind: 'exception', fc: 3, exceptionCode: 2 } });
    expect(parseResponse(hex('84 02'), read3)).toMatchObject({ ok: false });
    expect(parseResponse(hex('03'))).toMatchObject({ ok: false });
    expect(parseResponse(hex('2B 0E'))).toMatchObject({ ok: false });
  });

  it('builds and recognises exception PDUs', () => {
    expect(buildException(3, EXCEPTION.ILLEGAL_DATA_ADDRESS)).toEqual([0x83, 0x02]);
    expect(isExceptionPdu([0x83, 0x02])).toBe(true);
    expect(isExceptionPdu([0x03, 0x02, 0x00, 0x01])).toBe(false);
  });
});
