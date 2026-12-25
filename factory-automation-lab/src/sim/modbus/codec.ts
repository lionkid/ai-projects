/**
 * Turning registers into engineering values and back: data types that span several registers,
 * the four possible byte orders of a 32-bit value, scaling, and the 1-based reference numbers
 * (40001 …) found in device manuals.
 *
 * The specification only fixes the order INSIDE one register (high byte first). How a 32-bit
 * value is split over two registers is the vendor's choice, which is why a master always has a
 * "word order" / "byte swap" setting.
 */
import { TABLES, toInt16, toUint16, type FunctionCode, type ModbusTable } from './pdu';

export type RegisterType = 'int16' | 'uint16' | 'int32' | 'uint32' | 'float32' | 'ascii';

/**
 * Order in which the four bytes of a 32-bit value (A = most significant … D = least significant)
 * appear on the wire, i.e. as [reg0 high, reg0 low, reg1 high, reg1 low].
 *
 *   ABCD  big-endian, high word first (the "natural" Modbus order)
 *   CDAB  low word first, bytes inside each word unchanged ("word swap") — very common in meters and PLCs
 *   BADC  high word first, bytes inside each word swapped ("byte swap")
 *   DCBA  little-endian (both swapped)
 */
export type WordOrder = 'ABCD' | 'CDAB' | 'BADC' | 'DCBA';

export const WORD_ORDERS: WordOrder[] = ['ABCD', 'CDAB', 'BADC', 'DCBA'];

export const WORD_ORDER_INFO: Record<WordOrder, { name: string; zh: string }> = {
  ABCD: { name: 'Big-endian (high word first)', zh: '高位字組在前（Big-endian）' },
  CDAB: { name: 'Word swap (low word first)', zh: '低位字組在前（字組交換）' },
  BADC: { name: 'Byte swap (bytes swapped inside each word)', zh: '字組內高低位元組交換' },
  DCBA: { name: 'Little-endian (words and bytes swapped)', zh: '完全反序（Little-endian）' },
};

/** Number of registers a value of `type` occupies (`ascii`: two characters per register). */
export function registerCount(type: RegisterType, textLength = 2): number {
  if (type === 'ascii') return Math.max(1, Math.ceil(textLength / 2));
  return type === 'int16' || type === 'uint16' ? 1 : 2;
}

/** True for the orders that swap the two bytes inside each 16-bit word. */
function swapsBytes(order: WordOrder): boolean {
  return order === 'BADC' || order === 'DCBA';
}

/** Registers → wire bytes [hi, lo, hi, lo, …]. */
function wireBytes(regs: ArrayLike<number>, count: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < count; i++) out.push(((regs[i] ?? 0) >>> 8) & 0xff, (regs[i] ?? 0) & 0xff);
  return out;
}

/**
 * Interpret registers as one value.
 *
 * - 16-bit types use `regs[0]`; `BADC` / `DCBA` swap its two bytes first.
 * - 32-bit types use `regs[0]` and `regs[1]` in the given order; with fewer than two registers
 *   the result is `NaN`.
 * - `ascii` reads two characters per register (high byte first, or low byte first for
 *   `BADC` / `DCBA`), stops at the first NUL and trims trailing spaces; bytes outside printable
 *   ASCII become `.`.
 *
 * `decodeRegisters([0xE979, 0x42F6], 'float32', 'CDAB')` → 123.456 (to float precision)
 */
export function decodeRegisters(regs: ArrayLike<number>, type: RegisterType, order: WordOrder = 'ABCD'): number | string {
  if (type === 'ascii') {
    let text = '';
    for (const [hi, lo] of pairs(wireBytes(regs, regs.length))) {
      for (const b of swapsBytes(order) ? [lo, hi] : [hi, lo]) {
        if (b === 0) return text.trimEnd();
        text += b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : '.';
      }
    }
    return text.trimEnd();
  }
  if (type === 'int16' || type === 'uint16') {
    if (regs.length < 1) return NaN;
    const raw = regs[0] & 0xffff;
    const v = swapsBytes(order) ? ((raw & 0xff) << 8) | (raw >>> 8) : raw;
    return type === 'int16' ? toInt16(v) : v;
  }
  if (regs.length < 2) return NaN;
  const w = wireBytes(regs, 2);
  const view = new DataView(new ArrayBuffer(4));
  // order[i] names the value byte found at wire position i.
  for (let i = 0; i < 4; i++) view.setUint8(order.charCodeAt(i) - 65, w[i]);
  if (type === 'float32') return view.getFloat32(0, false);
  return type === 'int32' ? view.getInt32(0, false) : view.getUint32(0, false);
}

/**
 * Encode one value into registers (the inverse of {@link decodeRegisters}).
 * Integers wrap to their width (two's complement for negative numbers); a string is padded with
 * NUL to a whole number of registers.
 *
 * `encodeRegisters(123.456, 'float32', 'ABCD')` → `[0x42F6, 0xE979]`
 */
export function encodeRegisters(value: number | string, type: RegisterType, order: WordOrder = 'ABCD'): number[] {
  if (type === 'ascii') {
    const text = String(value);
    const bytes = Array.from({ length: registerCount('ascii', text.length) * 2 }, (_, i) => (i < text.length ? text.charCodeAt(i) & 0xff : 0));
    return pairs(bytes).map(([first, second]) => (swapsBytes(order) ? (second << 8) | first : (first << 8) | second));
  }
  const num = Number(value);
  if (type === 'int16' || type === 'uint16') {
    const v = toUint16(num);
    return [swapsBytes(order) ? ((v & 0xff) << 8) | (v >>> 8) : v];
  }
  const view = new DataView(new ArrayBuffer(4));
  if (type === 'float32') view.setFloat32(0, num, false);
  else view.setUint32(0, Math.round(num) >>> 0, false);
  const w = Array.from({ length: 4 }, (_, i) => view.getUint8(order.charCodeAt(i) - 65));
  return [(w[0] << 8) | w[1], (w[2] << 8) | w[3]];
}

function pairs(bytes: number[]): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i + 1 < bytes.length; i += 2) out.push([bytes[i], bytes[i + 1]]);
  return out;
}

/** One way of reading a group of registers. */
export interface Interpretation {
  type: RegisterType;
  /** Byte order used; `null` for a plain 16-bit register in the standard order. */
  order: WordOrder | null;
  value: number | string;
  /** The value formatted for display (floats with 7 significant digits). */
  text: string;
  /** How many of the given registers this reading consumed. */
  registers: number;
}

/** Format a number compactly: integers as they are, floats with 7 significant digits. */
export function formatValue(v: number | string): string {
  if (typeof v === 'string') return v;
  if (!Number.isFinite(v) || Number.isInteger(v)) return String(v);
  const abs = Math.abs(v);
  if (abs >= 1e9 || abs < 1e-4) return v.toExponential(4);
  return String(Number(v.toPrecision(7)));
}

/**
 * Every plausible reading of the same registers, for a "which one makes sense?" explorer:
 * the first register as int16 / uint16, the first two as int32 / uint32 / float32 in all four
 * byte orders (when at least two registers are given), and all of them as ASCII text.
 */
export function allInterpretations(regs: ArrayLike<number>): Interpretation[] {
  const out: Interpretation[] = [];
  const add = (type: RegisterType, order: WordOrder | null, registers: number) => {
    const value = decodeRegisters(regs, type, order ?? 'ABCD');
    out.push({ type, order, value, text: formatValue(value), registers });
  };
  if (regs.length < 1) return out;
  add('uint16', null, 1);
  add('int16', null, 1);
  if (regs.length >= 2) {
    for (const type of ['uint32', 'int32', 'float32'] as const) for (const order of WORD_ORDERS) add(type, order, 2);
  }
  add('ascii', 'ABCD', regs.length);
  add('ascii', 'BADC', regs.length);
  return out;
}

/** raw × scale + offset, cleaned of binary rounding noise: `applyScale(253, 0.1)` → 25.3. */
export function applyScale(raw: number, scale = 1, offset = 0): number {
  const v = raw * scale + offset;
  return Number.isFinite(v) ? Number(v.toPrecision(12)) : v;
}

/** Inverse of {@link applyScale}: the integer raw value to write for an engineering value. */
export function removeScale(value: number, scale = 1, offset = 0): number {
  return Math.round((value - offset) / scale);
}

// ------------------------------------------------------------------------------ references

/** A traditional Modbus reference number resolved to what goes on the wire. */
export interface ModbusReference {
  table: ModbusTable;
  /** 0-based protocol address (= item number − 1). */
  address: number;
  /** 1-based item number within its table, e.g. 1 for 40001. */
  number: number;
  /** Function code that reads this table. */
  readFunction: FunctionCode;
  /** Digits of the notation that was parsed: 5 (4xxxx) or 6 (4xxxxx). */
  digits: 5 | 6;
}

const PREFIX_TABLE: Record<string, ModbusTable> = { '0': 'coils', '1': 'discreteInputs', '3': 'inputRegisters', '4': 'holdingRegisters' };

/**
 * Parse a reference number such as `40001`, `400001`, `30010`, `10005` or `00001`.
 *
 * The first digit selects the table (0 coils, 1 discrete inputs, 3 input registers, 4 holding
 * registers); the remaining digits are a 1-based item number, so the protocol address is one
 * less: 40001 → holding register address 0. Five digits reach items 1..9999, six digits
 * 1..65536. A number below 10000 written without leading zeros (e.g. `17`) is a coil.
 * Returns `null` for anything else (`20001`, `40000`, `4x0001`, …).
 */
export function parseReference(ref: string | number): ModbusReference | null {
  let text = String(ref).trim();
  if (!/^\d{1,6}$/.test(text)) return null;
  if (text.length < 5) text = text.padStart(5, '0');
  const table = PREFIX_TABLE[text[0]];
  if (!table) return null;
  const number = Number(text.slice(1));
  const digits = text.length as 5 | 6;
  if (number < 1 || number > (digits === 5 ? 9999 : 65536)) return null;
  return { table, address: number - 1, number, readFunction: TABLES[table].readFunction, digits };
}

/**
 * Reference number of a protocol address: `toReference('holdingRegisters', 0)` → `"40001"`.
 * Uses five digits when the item number fits (≤ 9999), otherwise six; pass `digits: 6` to force
 * the long form (`"400001"`).
 */
export function toReference(table: ModbusTable, address: number, digits: 5 | 6 = 5): string {
  const number = address + 1;
  const width = digits === 6 || number > 9999 ? 5 : 4;
  return `${TABLES[table].prefix}${String(number).padStart(width, '0')}`;
}
