import { describe, it, expect } from 'vitest';
import { parseHexBytes } from '../util';
import {
  BROADCAST_ADDRESS, MAX_RTU_FRAME_BYTES, MAX_TCP_ADU_BYTES, MBAP_BYTES, MODBUS_TCP_PORT,
  buildRtuFrame, buildTcpFrame, expectedResponsePduLength, expectedRtuResponseLength, expectedTcpResponseLength,
  isSlaveAddress, parseRtuFrame, parseTcpFrame,
} from './adu';
import { buildRequest } from './pdu';

const hex = (text: string): number[] => parseHexBytes(text)!;

describe('constants', () => {
  it('carry the numbers of the specifications', () => {
    expect(MODBUS_TCP_PORT).toBe(502);
    expect(BROADCAST_ADDRESS).toBe(0);
    expect(MAX_RTU_FRAME_BYTES).toBe(256);
    expect(MAX_TCP_ADU_BYTES).toBe(260);
    expect(MBAP_BYTES).toBe(7);
    expect([0, 1, 247, 248, 1.5].map(isSlaveAddress)).toEqual([false, true, true, false, false]);
  });
});

describe('RTU frames', () => {
  it('builds address + PDU + CRC (low byte first)', () => {
    expect(buildRtuFrame(1, buildRequest({ fc: 3, address: 0, quantity: 10 }))).toEqual(hex('01 03 00 00 00 0A C5 CD'));
    expect(buildRtuFrame(0x11, hex('03 00 6B 00 03'))).toEqual(hex('11 03 00 6B 00 03 76 87'));
    expect(buildRtuFrame(1, [0x83, 0x02])).toEqual(hex('01 83 02 C0 F1'));
  });

  it('parses a frame and verifies its CRC', () => {
    expect(parseRtuFrame(hex('11 03 00 6B 00 03 76 87'))).toEqual({
      unitId: 0x11, pdu: hex('03 00 6B 00 03'), crc: 0x8776, crcComputed: 0x8776, crcOk: true,
    });
    const damaged = parseRtuFrame(hex('11 03 00 6B 00 07 76 87'))!;
    expect(damaged.crcOk).toBe(false);
    expect(damaged.crc).toBe(0x8776);
    expect(damaged.crcComputed).not.toBe(0x8776);
    expect(parseRtuFrame(hex('11 03 76'))).toBeNull(); // shorter than address + function + CRC
  });
});

describe('TCP frames (MBAP header)', () => {
  it('builds transaction id, protocol id 0, length (unit id + PDU), unit id, PDU', () => {
    // Length = 1 (unit id) + 5 (PDU) = 6; there is no CRC.
    expect(buildTcpFrame(0x0001, 1, hex('03 00 00 00 0A'))).toEqual(hex('00 01 00 00 00 06 01 03 00 00 00 0A'));
    expect(buildTcpFrame(0x1234, 0xff, hex('03 00 04 00 01'))).toEqual(hex('12 34 00 00 00 06 FF 03 00 04 00 01'));
  });

  it('parses the header and checks the length field', () => {
    expect(parseTcpFrame(hex('12 34 00 00 00 06 FF 03 00 04 00 01'))).toEqual({
      transactionId: 0x1234, protocolId: 0, length: 6, unitId: 0xff, pdu: hex('03 00 04 00 01'), lengthOk: true,
    });
    expect(parseTcpFrame(hex('12 34 00 00 00 09 FF 03 00 04 00 01'))!.lengthOk).toBe(false);
    expect(parseTcpFrame(hex('12 34 00 01 00 06 FF 03 00 04 00 01'))!.protocolId).toBe(1);
    expect(parseTcpFrame(hex('12 34 00 00 00 01 FF'))).toBeNull();
  });

  it('round-trips with the same PDU as RTU', () => {
    const pdu = buildRequest({ fc: 16, address: 1, values: [10, 258] });
    expect(parseTcpFrame(buildTcpFrame(7, 3, pdu))!.pdu).toEqual(pdu);
    expect(parseRtuFrame(buildRtuFrame(3, pdu))!.pdu).toEqual(pdu);
  });
});

describe('expected response sizes', () => {
  it('follows from the request', () => {
    expect(expectedResponsePduLength(buildRequest({ fc: 3, address: 0, quantity: 10 }))).toBe(22); // fc + count + 20 data bytes
    expect(expectedRtuResponseLength(buildRequest({ fc: 3, address: 0, quantity: 10 }))).toBe(25);
    expect(expectedTcpResponseLength(buildRequest({ fc: 3, address: 0, quantity: 10 }))).toBe(29);
    expect(expectedResponsePduLength(buildRequest({ fc: 1, address: 0, quantity: 19 }))).toBe(5);  // 19 bits → 3 bytes
    expect(expectedResponsePduLength(buildRequest({ fc: 4, address: 0, quantity: 125 }))).toBe(252);
    expect(expectedRtuResponseLength(buildRequest({ fc: 4, address: 0, quantity: 125 }))).toBe(255);
    expect(expectedRtuResponseLength(buildRequest({ fc: 6, address: 0, value: 1 }))).toBe(8);
    expect(expectedRtuResponseLength(buildRequest({ fc: 16, address: 0, values: [1, 2, 3] }))).toBe(8);
    expect(expectedResponsePduLength([0x2b, 0x0e, 0x01, 0x00, 0x00])).toBeNull();
    expect(expectedResponsePduLength([0x03])).toBeNull();
  });
});
