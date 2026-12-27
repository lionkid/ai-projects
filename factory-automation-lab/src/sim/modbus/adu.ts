/**
 * Application data units: how a PDU is wrapped for a serial line (RTU) and for TCP.
 *
 *   RTU : [unit address 1][ PDU ][CRC low][CRC high]                 ≤ 256 bytes
 *   TCP : [transaction id 2][protocol id 2 = 0][length 2][unit id 1][ PDU ]   ≤ 260 bytes
 *
 * Sources: Modbus over Serial Line V1.02 (RTU framing) and MODBUS Messaging on TCP/IP
 * Implementation Guide V1.0b (MBAP header).
 */
import { crc16Modbus, crcBytes } from './crc';
import { readU16, u16 } from './pdu';

/** Registered TCP port of Modbus. */
export const MODBUS_TCP_PORT = 502;
/** Unit address 0 is the broadcast address: every slave executes the request, nobody answers. */
export const BROADCAST_ADDRESS = 0;
/** Individual slave addresses on a serial line are 1..247 (248..255 are reserved). */
export const MIN_UNIT_ADDRESS = 1;
export const MAX_UNIT_ADDRESS = 247;
/** Largest RTU frame: 1 address + 253 PDU + 2 CRC bytes. */
export const MAX_RTU_FRAME_BYTES = 256;
/** Largest TCP ADU: 7 MBAP + 253 PDU bytes. */
export const MAX_TCP_ADU_BYTES = 260;
/** Length of the MBAP header in bytes. */
export const MBAP_BYTES = 7;

/** True for an address a single slave may have on a serial line (1..247). */
export function isSlaveAddress(unitId: number): boolean {
  return Number.isInteger(unitId) && unitId >= MIN_UNIT_ADDRESS && unitId <= MAX_UNIT_ADDRESS;
}

// ------------------------------------------------------------------------------------ RTU

/** A received RTU frame split into its parts. */
export interface RtuFrame {
  unitId: number;
  pdu: number[];
  /** CRC found in the frame (the last two bytes, low byte first, as a 16-bit value). */
  crc: number;
  /** CRC calculated over the address and PDU. */
  crcComputed: number;
  crcOk: boolean;
}

/**
 * Wrap a PDU for the serial line: address + PDU + CRC (low byte first).
 * `buildRtuFrame(1, [0x03, 0, 0, 0, 10])` → `01 03 00 00 00 0A C5 CD`
 */
export function buildRtuFrame(unitId: number, pdu: ArrayLike<number>): number[] {
  const frame = [unitId & 0xff, ...Array.from(pdu, (b) => b & 0xff)];
  frame.push(...crcBytes(crc16Modbus(frame)));
  return frame;
}

/** Split an RTU frame. Returns `null` when it is shorter than the minimum of 4 bytes. */
export function parseRtuFrame(bytes: ArrayLike<number>): RtuFrame | null {
  if (bytes.length < 4) return null;
  const n = bytes.length - 2;
  const crc = (bytes[n] & 0xff) | ((bytes[n + 1] & 0xff) << 8);
  const crcComputed = crc16Modbus(bytes, n);
  return {
    unitId: bytes[0] & 0xff,
    pdu: Array.from({ length: n - 1 }, (_, i) => bytes[1 + i] & 0xff),
    crc,
    crcComputed,
    crcOk: crc === crcComputed,
  };
}

// ------------------------------------------------------------------------------------ TCP

/** A Modbus TCP ADU split into its MBAP header fields and the PDU. */
export interface TcpFrame {
  /** Chosen by the client and echoed by the server so responses can be matched to requests. */
  transactionId: number;
  /** Always 0 for Modbus. */
  protocolId: number;
  /** Number of bytes that follow the length field: unit id + PDU. */
  length: number;
  /** Addresses a slave behind a gateway; a device reached directly usually expects 255 (0xFF). */
  unitId: number;
  pdu: number[];
  /** True when `length` equals the number of bytes actually present after it. */
  lengthOk: boolean;
}

/**
 * Wrap a PDU for TCP: MBAP header + PDU, no CRC (TCP and Ethernet already protect the data).
 * `buildTcpFrame(1, 1, [0x03, 0, 0, 0, 10])` → `00 01 00 00 00 06 01 03 00 00 00 0A`
 */
export function buildTcpFrame(transactionId: number, unitId: number, pdu: ArrayLike<number>, protocolId = 0): number[] {
  return [...u16(transactionId), ...u16(protocolId), ...u16(pdu.length + 1), unitId & 0xff, ...Array.from(pdu, (b) => b & 0xff)];
}

/** Split a Modbus TCP ADU. Returns `null` when it is shorter than header + function code (8 bytes). */
export function parseTcpFrame(bytes: ArrayLike<number>): TcpFrame | null {
  if (bytes.length < MBAP_BYTES + 1) return null;
  const length = readU16(bytes, 4);
  return {
    transactionId: readU16(bytes, 0),
    protocolId: readU16(bytes, 2),
    length,
    unitId: bytes[6] & 0xff,
    pdu: Array.from({ length: bytes.length - MBAP_BYTES }, (_, i) => bytes[MBAP_BYTES + i] & 0xff),
    lengthOk: length === bytes.length - 6,
  };
}

// ------------------------------------------------------------------------------------ sizes

/**
 * Length in bytes of the normal response PDU to a request PDU, or `null` when the request is
 * too short or its function code is unknown. An exception response is always 2 bytes.
 */
export function expectedResponsePduLength(requestPdu: ArrayLike<number>): number | null {
  if (requestPdu.length < 5) return null;
  const quantity = readU16(requestPdu, 3);
  switch (requestPdu[0] & 0xff) {
    case 1: case 2: return 2 + Math.ceil(quantity / 8);
    case 3: case 4: return 2 + quantity * 2;
    case 5: case 6: case 15: case 16: return 5;
    default: return null;
  }
}

/** Length of the normal RTU response frame (address + PDU + CRC) to a request PDU. */
export function expectedRtuResponseLength(requestPdu: ArrayLike<number>): number | null {
  const n = expectedResponsePduLength(requestPdu);
  return n === null ? null : n + 3;
}

/** Length of the normal TCP response ADU (MBAP + PDU) to a request PDU. */
export function expectedTcpResponseLength(requestPdu: ArrayLike<number>): number | null {
  const n = expectedResponsePduLength(requestPdu);
  return n === null ? null : n + MBAP_BYTES;
}
