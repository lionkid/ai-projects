/**
 * CRC-16 as used by Modbus RTU (Modbus over Serial Line V1.02, §2.5.1.2 and appendix B).
 *
 * Generator polynomial x^16 + x^15 + x^2 + 1. The register is shifted right (LSB first), so the
 * polynomial appears bit-reversed as 0xA001. Initial value 0xFFFF, no final XOR. The 16-bit
 * result is appended to the frame LOW byte first — the only little-endian field in Modbus.
 */

/** CRC-16/MODBUS of `bytes` (optionally only the first `length` bytes). Returns 0..0xFFFF. */
export function crc16Modbus(bytes: ArrayLike<number>, length: number = bytes.length): number {
  let crc = 0xffff;
  for (let i = 0; i < length; i++) {
    crc ^= bytes[i] & 0xff;
    for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
  }
  return crc;
}

/** The two CRC bytes in transmission order: `[low, high]`. */
export function crcBytes(crc: number): [number, number] {
  return [crc & 0xff, (crc >>> 8) & 0xff];
}

/** Copy of `bytes` with its CRC appended (low byte first). */
export function appendCrc(bytes: ArrayLike<number>): number[] {
  const out = Array.from(bytes, (b) => b & 0xff);
  out.push(...crcBytes(crc16Modbus(out)));
  return out;
}

/** True when the last two bytes of `frame` are the CRC (low byte first) of everything before them. */
export function checkCrc(frame: ArrayLike<number>): boolean {
  if (frame.length < 3) return false;
  const n = frame.length - 2;
  return crc16Modbus(frame, n) === ((frame[n] & 0xff) | ((frame[n + 1] & 0xff) << 8));
}

/** One step of {@link crc16Trace}: the register before and after a byte was processed. */
export interface CrcTraceStep {
  index: number;
  byte: number;
  /** Register value before this byte. */
  before: number;
  /** Register after XOR-ing the byte into the low half (before the eight shifts). */
  afterXor: number;
  /** Register after the eight shift/XOR rounds. */
  after: number;
}

/** Byte-by-byte trace of the CRC calculation, for lessons that show how the check value builds up. */
export function crc16Trace(bytes: ArrayLike<number>): CrcTraceStep[] {
  const steps: CrcTraceStep[] = [];
  let crc = 0xffff;
  for (let i = 0; i < bytes.length; i++) {
    const before = crc;
    crc ^= bytes[i] & 0xff;
    const afterXor = crc;
    for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
    steps.push({ index: i, byte: bytes[i] & 0xff, before, afterXor, after: crc });
  }
  return steps;
}
