/**
 * Modbus protocol data units (PDU = function code + data), identical for RTU and TCP.
 * Source of every number in this file: MODBUS Application Protocol Specification V1.1b3.
 *
 * Addresses in a PDU are 0-based ("protocol addresses"). The 1-based reference numbers printed
 * in many manuals (40001 …) are handled by `parseReference` / `toReference` in `codec.ts`.
 */

/** The eight public function codes this simulation implements. */
export const FC = {
  READ_COILS: 0x01,
  READ_DISCRETE_INPUTS: 0x02,
  READ_HOLDING_REGISTERS: 0x03,
  READ_INPUT_REGISTERS: 0x04,
  WRITE_SINGLE_COIL: 0x05,
  WRITE_SINGLE_REGISTER: 0x06,
  WRITE_MULTIPLE_COILS: 0x0f,
  WRITE_MULTIPLE_REGISTERS: 0x10,
} as const;

export type FunctionCode = (typeof FC)[keyof typeof FC];

/** The four primary tables of the Modbus data model. */
export type ModbusTable = 'coils' | 'discreteInputs' | 'inputRegisters' | 'holdingRegisters';

export interface TableInfo {
  table: ModbusTable;
  /** English name. */
  name: string;
  /** zh-TW name. */
  zh: string;
  /** Leading digit of the traditional reference number (0xxxx, 1xxxx, 3xxxx, 4xxxx). */
  prefix: 0 | 1 | 3 | 4;
  /** Size of one item in bits. */
  bits: 1 | 16;
  /** Whether the protocol offers write functions for this table. */
  writable: boolean;
  readFunction: FunctionCode;
  writeSingleFunction?: FunctionCode;
  writeMultipleFunction?: FunctionCode;
}

export const TABLES: Record<ModbusTable, TableInfo> = {
  coils: { table: 'coils', name: 'Coils', zh: '線圈', prefix: 0, bits: 1, writable: true, readFunction: 0x01, writeSingleFunction: 0x05, writeMultipleFunction: 0x0f },
  discreteInputs: { table: 'discreteInputs', name: 'Discrete Inputs', zh: '離散輸入', prefix: 1, bits: 1, writable: false, readFunction: 0x02 },
  inputRegisters: { table: 'inputRegisters', name: 'Input Registers', zh: '輸入暫存器', prefix: 3, bits: 16, writable: false, readFunction: 0x04 },
  holdingRegisters: { table: 'holdingRegisters', name: 'Holding Registers', zh: '保持暫存器', prefix: 4, bits: 16, writable: true, readFunction: 0x03, writeSingleFunction: 0x06, writeMultipleFunction: 0x10 },
};

/** Quantity limits per request (they keep every PDU within 253 bytes). */
export const LIMITS = {
  /** FC 01 / 02: 1..2000 bits (0x07D0). */
  READ_BITS: 2000,
  /** FC 03 / 04: 1..125 registers (0x7D). */
  READ_REGISTERS: 125,
  /** FC 15: 1..1968 coils (0x07B0). */
  WRITE_COILS: 1968,
  /** FC 16: 1..123 registers (0x7B). */
  WRITE_REGISTERS: 123,
  /** Largest PDU: 253 bytes (so that an RTU frame fits in 256 bytes). */
  PDU_BYTES: 253,
} as const;

/** FC 05 encodes ON as 0xFF00 and OFF as 0x0000; any other value is illegal (exception 03). */
export const COIL_ON = 0xff00;
export const COIL_OFF = 0x0000;

export interface FunctionInfo {
  code: FunctionCode;
  /** Name as printed in the specification. */
  name: string;
  /** zh-TW name. */
  zh: string;
  table: ModbusTable;
  kind: 'read' | 'write-single' | 'write-multiple';
  /** Largest allowed quantity (1 for the single-write functions). */
  maxQuantity: number;
}

export const FUNCTIONS: Record<FunctionCode, FunctionInfo> = {
  0x01: { code: 0x01, name: 'Read Coils', zh: '讀取線圈', table: 'coils', kind: 'read', maxQuantity: LIMITS.READ_BITS },
  0x02: { code: 0x02, name: 'Read Discrete Inputs', zh: '讀取離散輸入', table: 'discreteInputs', kind: 'read', maxQuantity: LIMITS.READ_BITS },
  0x03: { code: 0x03, name: 'Read Holding Registers', zh: '讀取保持暫存器', table: 'holdingRegisters', kind: 'read', maxQuantity: LIMITS.READ_REGISTERS },
  0x04: { code: 0x04, name: 'Read Input Registers', zh: '讀取輸入暫存器', table: 'inputRegisters', kind: 'read', maxQuantity: LIMITS.READ_REGISTERS },
  0x05: { code: 0x05, name: 'Write Single Coil', zh: '寫入單一線圈', table: 'coils', kind: 'write-single', maxQuantity: 1 },
  0x06: { code: 0x06, name: 'Write Single Register', zh: '寫入單一暫存器', table: 'holdingRegisters', kind: 'write-single', maxQuantity: 1 },
  0x0f: { code: 0x0f, name: 'Write Multiple Coils', zh: '寫入多個線圈', table: 'coils', kind: 'write-multiple', maxQuantity: LIMITS.WRITE_COILS },
  0x10: { code: 0x10, name: 'Write Multiple Registers', zh: '寫入多個暫存器', table: 'holdingRegisters', kind: 'write-multiple', maxQuantity: LIMITS.WRITE_REGISTERS },
};

/** All implemented function codes in numeric order. */
export const FUNCTION_CODES: FunctionCode[] = [0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x0f, 0x10];

/** Look up a function code; `undefined` for codes this simulation does not implement. */
export function functionInfo(code: number): FunctionInfo | undefined {
  return (FUNCTIONS as Record<number, FunctionInfo | undefined>)[code];
}

/** Exception codes of the application protocol (§7 of the specification). */
export const EXCEPTION = {
  ILLEGAL_FUNCTION: 0x01,
  ILLEGAL_DATA_ADDRESS: 0x02,
  ILLEGAL_DATA_VALUE: 0x03,
  SERVER_DEVICE_FAILURE: 0x04,
  ACKNOWLEDGE: 0x05,
  SERVER_DEVICE_BUSY: 0x06,
  MEMORY_PARITY_ERROR: 0x08,
  GATEWAY_PATH_UNAVAILABLE: 0x0a,
  GATEWAY_TARGET_FAILED_TO_RESPOND: 0x0b,
} as const;

export interface ExceptionInfo {
  code: number;
  /** Name as printed in the specification. */
  name: string;
  /** zh-TW name. */
  zh: string;
}

export const EXCEPTIONS: Record<number, ExceptionInfo> = {
  0x01: { code: 0x01, name: 'Illegal Function', zh: '不合法的功能碼' },
  0x02: { code: 0x02, name: 'Illegal Data Address', zh: '不合法的資料位址' },
  0x03: { code: 0x03, name: 'Illegal Data Value', zh: '不合法的資料值' },
  0x04: { code: 0x04, name: 'Server Device Failure', zh: '從站設備故障' },
  0x05: { code: 0x05, name: 'Acknowledge', zh: '已接受，處理中' },
  0x06: { code: 0x06, name: 'Server Device Busy', zh: '從站忙碌' },
  0x08: { code: 0x08, name: 'Memory Parity Error', zh: '記憶體同位錯誤' },
  0x0a: { code: 0x0a, name: 'Gateway Path Unavailable', zh: '閘道路徑無法使用' },
  0x0b: { code: 0x0b, name: 'Gateway Target Device Failed to Respond', zh: '閘道目標設備未回應' },
};

/** Look up an exception code; unknown codes get a generic entry instead of `undefined`. */
export function exceptionInfo(code: number): ExceptionInfo {
  return EXCEPTIONS[code] ?? { code, name: 'Unknown Exception', zh: '未定義的例外碼' };
}

// ---------------------------------------------------------------------------------- helpers

/** 16-bit value → `[high, low]` (Modbus sends every 16-bit field big-endian, except the CRC). */
export function u16(value: number): [number, number] {
  return [(value >>> 8) & 0xff, value & 0xff];
}

/** Read a big-endian 16-bit value at `offset`. */
export function readU16(bytes: ArrayLike<number>, offset: number): number {
  return ((bytes[offset] & 0xff) << 8) | (bytes[offset + 1] & 0xff);
}

/** Reinterpret a register (0..65535) as a signed 16-bit number (−32768..32767). */
export function toInt16(register: number): number {
  const v = register & 0xffff;
  return v >= 0x8000 ? v - 0x10000 : v;
}

/** Two's-complement encode a number into a register: `toUint16(-1)` → 65535. */
export function toUint16(value: number): number {
  return Math.round(value) & 0xffff;
}

/**
 * Pack coil/input states into bytes as FC 01/02/15 do: the first item is the LEAST significant
 * bit of the first byte; unused bits of the last byte are 0.
 * `packBits([true, false, true])` → `[0x05]`.
 */
export function packBits(bits: ArrayLike<boolean | number>): number[] {
  const out = new Array<number>(Math.ceil(bits.length / 8)).fill(0);
  for (let i = 0; i < bits.length; i++) if (bits[i]) out[i >> 3] |= 1 << (i & 7);
  return out;
}

/** Inverse of {@link packBits}: the first `count` bits of `bytes` (default: all of them). */
export function unpackBits(bytes: ArrayLike<number>, count: number = bytes.length * 8): boolean[] {
  const out: boolean[] = [];
  for (let i = 0; i < count; i++) out.push(((bytes[i >> 3] ?? 0) & (1 << (i & 7))) !== 0);
  return out;
}

// ---------------------------------------------------------------------------------- requests

/** A decoded request. `address` is the 0-based protocol address. */
export type ModbusRequest =
  | { fc: 1 | 2 | 3 | 4; address: number; quantity: number }
  | { fc: 5; address: number; value: boolean }
  | { fc: 6; address: number; value: number }
  | { fc: 15; address: number; values: boolean[] }
  | { fc: 16; address: number; values: number[] };

/** A reason why a request breaks the specification, and the exception a slave would answer. */
export interface RequestProblem {
  field: 'address' | 'quantity' | 'value';
  /** 02 = illegal data address, 03 = illegal data value. */
  exception: 2 | 3;
  detail: string;
}

/** Number of items a request reads or writes. */
export function requestQuantity(req: ModbusRequest): number {
  switch (req.fc) {
    case 5: case 6: return 1;
    case 15: case 16: return req.values.length;
    default: return req.quantity;
  }
}

/**
 * Check a request against the limits of the specification (not against any particular device).
 * Returns `null` when the request is well-formed.
 */
export function validateRequest(req: ModbusRequest): RequestProblem | null {
  const info = FUNCTIONS[req.fc];
  if (!Number.isInteger(req.address) || req.address < 0 || req.address > 0xffff) {
    return { field: 'address', exception: 2, detail: `address ${req.address} is outside 0..65535` };
  }
  const quantity = requestQuantity(req);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > info.maxQuantity) {
    return { field: 'quantity', exception: 3, detail: `quantity ${quantity} is outside 1..${info.maxQuantity} for function ${req.fc}` };
  }
  if (req.address + quantity > 0x10000) {
    return { field: 'address', exception: 2, detail: `address ${req.address} + quantity ${quantity} runs past 65535` };
  }
  if (req.fc === 6 && !registerValueOk(req.value)) {
    return { field: 'value', exception: 3, detail: `value ${req.value} does not fit in 16 bits` };
  }
  if (req.fc === 16) {
    const bad = req.values.find((v) => !registerValueOk(v));
    if (bad !== undefined) return { field: 'value', exception: 3, detail: `value ${bad} does not fit in 16 bits` };
  }
  return null;
}

function registerValueOk(v: number): boolean {
  return Number.isInteger(v) && v >= -0x8000 && v <= 0xffff;
}

/**
 * Encode a request PDU. Never throws: fields are masked to their width, so a request that breaks
 * a limit (126 registers, say) is still encoded and a simulated slave can answer it with the
 * proper exception. Call {@link validateRequest} first when you want to catch such requests.
 * Negative register values are sent as two's complement (−1 → 0xFFFF).
 *
 * `buildRequest({ fc: 3, address: 0, quantity: 10 })` → `[0x03, 0x00, 0x00, 0x00, 0x0A]`
 */
export function buildRequest(req: ModbusRequest): number[] {
  switch (req.fc) {
    case 5: return [5, ...u16(req.address), ...u16(req.value ? COIL_ON : COIL_OFF)];
    case 6: return [6, ...u16(req.address), ...u16(req.value)];
    case 15: {
      const data = packBits(req.values);
      return [15, ...u16(req.address), ...u16(req.values.length), data.length & 0xff, ...data];
    }
    case 16: {
      const data = req.values.flatMap((v) => u16(v));
      return [16, ...u16(req.address), ...u16(req.values.length), data.length & 0xff, ...data];
    }
    default: return [req.fc, ...u16(req.address), ...u16(req.quantity)];
  }
}

export type ParsedRequest =
  | { ok: true; request: ModbusRequest }
  /** `exception` is what a slave must answer: 01 unknown function, 03 malformed or out of range, 02 address overflow. */
  | { ok: false; fc: number; exception: number; detail: string };

/**
 * Decode and validate a request PDU the way a slave does, in the order the specification
 * prescribes: function code known (else 01) → quantity/value in range and length consistent
 * (else 03) → address range representable (else 02). Whether the addresses exist in a device is
 * decided later by its data store.
 */
export function parseRequest(pdu: ArrayLike<number>): ParsedRequest {
  const fc = pdu.length ? pdu[0] & 0xff : 0;
  const fail = (exception: number, detail: string): ParsedRequest => ({ ok: false, fc, exception, detail });
  const info = functionInfo(fc);
  if (!pdu.length || !info) return fail(EXCEPTION.ILLEGAL_FUNCTION, `function code ${fc} is not supported`);
  if (pdu.length < 5) return fail(EXCEPTION.ILLEGAL_DATA_VALUE, `request for function ${fc} is too short (${pdu.length} bytes)`);
  const address = readU16(pdu, 1);
  const word = readU16(pdu, 3);
  const overflow = (quantity: number): ParsedRequest | null =>
    address + quantity > 0x10000 ? fail(EXCEPTION.ILLEGAL_DATA_ADDRESS, `address ${address} + quantity ${quantity} runs past 65535`) : null;
  switch (fc) {
    case 1: case 2: case 3: case 4: {
      if (pdu.length !== 5) return fail(EXCEPTION.ILLEGAL_DATA_VALUE, `request for function ${fc} must be 5 bytes, got ${pdu.length}`);
      if (word < 1 || word > info.maxQuantity) return fail(EXCEPTION.ILLEGAL_DATA_VALUE, `quantity ${word} is outside 1..${info.maxQuantity}`);
      return overflow(word) ?? { ok: true, request: { fc, address, quantity: word } };
    }
    case 5: {
      if (pdu.length !== 5) return fail(EXCEPTION.ILLEGAL_DATA_VALUE, `request for function 5 must be 5 bytes, got ${pdu.length}`);
      if (word !== COIL_ON && word !== COIL_OFF) return fail(EXCEPTION.ILLEGAL_DATA_VALUE, `coil value 0x${word.toString(16).toUpperCase().padStart(4, '0')} is neither 0xFF00 nor 0x0000`);
      return { ok: true, request: { fc: 5, address, value: word === COIL_ON } };
    }
    case 6: {
      if (pdu.length !== 5) return fail(EXCEPTION.ILLEGAL_DATA_VALUE, `request for function 6 must be 5 bytes, got ${pdu.length}`);
      return { ok: true, request: { fc: 6, address, value: word } };
    }
    default: {
      // 15 and 16: address, quantity, byte count, data.
      if (pdu.length < 6) return fail(EXCEPTION.ILLEGAL_DATA_VALUE, `request for function ${fc} is too short (${pdu.length} bytes)`);
      const byteCount = pdu[5] & 0xff;
      if (word < 1 || word > info.maxQuantity) return fail(EXCEPTION.ILLEGAL_DATA_VALUE, `quantity ${word} is outside 1..${info.maxQuantity}`);
      const expected = fc === 15 ? Math.ceil(word / 8) : word * 2;
      if (byteCount !== expected) return fail(EXCEPTION.ILLEGAL_DATA_VALUE, `byte count ${byteCount} does not match quantity ${word} (expected ${expected})`);
      if (pdu.length !== 6 + byteCount) return fail(EXCEPTION.ILLEGAL_DATA_VALUE, `request carries ${pdu.length - 6} data bytes but announces ${byteCount}`);
      const over = overflow(word);
      if (over) return over;
      const data = Array.from({ length: byteCount }, (_, i) => pdu[6 + i] & 0xff);
      if (fc === 15) return { ok: true, request: { fc: 15, address, values: unpackBits(data, word) } };
      return { ok: true, request: { fc: 16, address, values: Array.from({ length: word }, (_, i) => readU16(data, i * 2)) } };
    }
  }
}

// ---------------------------------------------------------------------------------- responses

/** A decoded response. Discriminate on `kind`. */
export type ModbusResponse =
  | { kind: 'bits'; fc: 1 | 2; values: boolean[] }
  | { kind: 'registers'; fc: 3 | 4; values: number[] }
  | { kind: 'write-coil'; fc: 5; address: number; value: boolean }
  | { kind: 'write-register'; fc: 6; address: number; value: number }
  | { kind: 'write-multiple'; fc: 15 | 16; address: number; quantity: number }
  /** `fc` is the function code of the request (without the 0x80 flag). */
  | { kind: 'exception'; fc: number; exceptionCode: number };

/** Exception response PDU: the function code with its top bit set, followed by the exception code. */
export function buildException(fc: number, exceptionCode: number): number[] {
  return [(fc | 0x80) & 0xff, exceptionCode & 0xff];
}

/** True when the PDU is an exception response (bit 7 of the function code set). */
export function isExceptionPdu(pdu: ArrayLike<number>): boolean {
  return pdu.length >= 1 && (pdu[0] & 0x80) !== 0;
}

/** Encode a response PDU. */
export function buildResponse(res: ModbusResponse): number[] {
  switch (res.kind) {
    case 'bits': { const data = packBits(res.values); return [res.fc, data.length & 0xff, ...data]; }
    case 'registers': return [res.fc, (res.values.length * 2) & 0xff, ...res.values.flatMap((v) => u16(v))];
    case 'write-coil': return [5, ...u16(res.address), ...u16(res.value ? COIL_ON : COIL_OFF)];
    case 'write-register': return [6, ...u16(res.address), ...u16(res.value)];
    case 'write-multiple': return [res.fc, ...u16(res.address), ...u16(res.quantity)];
    case 'exception': return buildException(res.fc, res.exceptionCode);
  }
}

export type ParsedResponse = { ok: true; response: ModbusResponse } | { ok: false; detail: string };

/**
 * Decode a response PDU. Pass the request it answers when you have it: the bit count of an
 * FC 01/02 response is only known from the request (the response carries whole bytes), and the
 * function code, byte count and echoed fields are then checked against it.
 */
export function parseResponse(pdu: ArrayLike<number>, request?: ModbusRequest): ParsedResponse {
  const bad = (detail: string): ParsedResponse => ({ ok: false, detail });
  if (pdu.length < 2) return bad(`response is too short (${pdu.length} bytes)`);
  const fc = pdu[0] & 0xff;
  if (fc & 0x80) {
    if (pdu.length !== 2) return bad(`exception response must be 2 bytes, got ${pdu.length}`);
    if (request && (fc & 0x7f) !== request.fc) return bad(`exception answers function ${fc & 0x7f} but the request was function ${request.fc}`);
    return { ok: true, response: { kind: 'exception', fc: fc & 0x7f, exceptionCode: pdu[1] & 0xff } };
  }
  if (request && fc !== request.fc) return bad(`response has function ${fc} but the request was function ${request.fc}`);
  switch (fc) {
    case 1: case 2: {
      const byteCount = pdu[1] & 0xff;
      if (pdu.length !== 2 + byteCount) return bad(`byte count ${byteCount} does not match ${pdu.length - 2} data bytes`);
      const quantity = request && (request.fc === 1 || request.fc === 2) ? request.quantity : byteCount * 8;
      if (byteCount !== Math.ceil(quantity / 8)) return bad(`expected ${Math.ceil(quantity / 8)} data bytes for ${quantity} bits, got ${byteCount}`);
      return { ok: true, response: { kind: 'bits', fc, values: unpackBits(Array.from({ length: byteCount }, (_, i) => pdu[2 + i]), quantity) } };
    }
    case 3: case 4: {
      const byteCount = pdu[1] & 0xff;
      if (pdu.length !== 2 + byteCount || byteCount % 2) return bad(`byte count ${byteCount} does not match ${pdu.length - 2} data bytes`);
      if (request && (request.fc === 3 || request.fc === 4) && byteCount !== request.quantity * 2) return bad(`expected ${request.quantity} registers, got ${byteCount / 2}`);
      return { ok: true, response: { kind: 'registers', fc, values: Array.from({ length: byteCount / 2 }, (_, i) => readU16(pdu, 2 + i * 2)) } };
    }
    case 5: case 6: case 15: case 16: {
      if (pdu.length !== 5) return bad(`response to function ${fc} must be 5 bytes, got ${pdu.length}`);
      const address = readU16(pdu, 1);
      const word = readU16(pdu, 3);
      if (request && address !== request.address) return bad(`response echoes address ${address}, the request wrote address ${request.address}`);
      if (fc === 5) {
        if (word !== COIL_ON && word !== COIL_OFF) return bad(`coil value 0x${word.toString(16)} is neither 0xFF00 nor 0x0000`);
        return { ok: true, response: { kind: 'write-coil', fc: 5, address, value: word === COIL_ON } };
      }
      if (fc === 6) return { ok: true, response: { kind: 'write-register', fc: 6, address, value: word } };
      return { ok: true, response: { kind: 'write-multiple', fc, address, quantity: word } };
    }
    default: return bad(`function code ${fc} is not supported`);
  }
}
