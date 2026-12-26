import { describe, it, expect } from 'vitest';
import { createRng, parseHexBytes } from '../util';
import { parseUartConfig } from '../serial/uart';
import { appendCrc } from './crc';
import { ModbusDataStore } from './datastore';
import {
  FRAME_TONE_LABELS, describeException, describeGatewayEvent, describePdu, describeRtuEvent, describeRtuFrame, describeSlaveOutcome,
  describeStatus, describeTcpFrame, type FrameField,
} from './describe';
import { ModbusGateway } from './gateway';
import { buildRequest } from './pdu';
import { RtuBus, type TransactionStatus } from './rtuBus';
import { ModbusSlave } from './slave';
import { buildTcpFrame } from './adu';

const hex = (text: string): number[] => parseHexBytes(text)!;
const col = <K extends keyof FrameField>(fields: FrameField[], k: K): FrameField[K][] => fields.map((f) => f[k]);

/** Every byte of the frame belongs to exactly one field, in order. */
function expectTiling(fields: FrameField[], length: number): void {
  let at = 0;
  for (const f of fields) {
    expect(f.start).toBe(at);
    expect(f.length).toBeGreaterThan(0);
    at += f.length;
  }
  expect(at).toBe(length);
  expect(new Set(col(fields, 'key')).size).toBe(fields.length); // keys are unique within a frame
}

describe('describeRtuFrame: requests', () => {
  it('splits the classic read request into address, function, start address, quantity and CRC', () => {
    const frame = hex('11 03 00 6B 00 03 76 87');
    const f = describeRtuFrame(frame, 'request');
    expect(col(f, 'key')).toEqual(['address', 'function', 'startAddress', 'quantity', 'crc']);
    expect(col(f, 'start')).toEqual([0, 1, 2, 4, 6]);
    expect(col(f, 'length')).toEqual([1, 1, 2, 2, 2]);
    expect(col(f, 'tone')).toEqual(['addr', 'fc', 'data', 'data', 'crc']);
    expect(col(f, 'label')).toEqual(['從站位址', '功能碼', '起始位址', '數量', 'CRC-16']);
    expect(col(f, 'valueText')).toEqual(['17', '03 讀取保持暫存器', '107 (0x006B)', '3 個暫存器', '0x8776']);
    expect(f[2].note).toContain('40108');      // protocol address 107 is reference 40108
    expect(f[3].note).toContain('109');        // … read up to address 109
    expect(f[4].note).toContain('76 87');      // low byte first on the wire
    expectTiling(f, frame.length);
  });

  it('flags a quantity over the limit, a broadcast and a reserved address', () => {
    const tooMany = describeRtuFrame(appendCrc(hex('01 03 00 00 00 7E')), 'request'); // 126 registers
    expect(tooMany[3]).toMatchObject({ key: 'quantity', tone: 'error' });
    expect(tooMany[3].note).toContain('125');
    const broadcast = describeRtuFrame(appendCrc(hex('00 06 00 01 00 03')), 'request');
    expect(broadcast[0]).toMatchObject({ valueText: '0（廣播）', tone: 'addr' });
    expect(describeRtuFrame(appendCrc(hex('FA 03 00 00 00 01')), 'request')[0].tone).toBe('error'); // 250 > 247
  });

  it('describes writes', () => {
    const coil = describeRtuFrame(appendCrc(hex('01 05 00 AC FF 00')), 'request');
    expect(col(coil, 'key')).toEqual(['address', 'function', 'startAddress', 'value', 'crc']);
    expect(coil[3]).toMatchObject({ valueText: 'FF00 = ON', tone: 'data' });
    const wrong = describeRtuFrame(appendCrc(hex('01 05 00 AC 00 01')), 'request');
    expect(wrong[3].tone).toBe('error'); // 0001 is neither ON nor OFF
    const reg = describeRtuFrame(appendCrc(hex('01 06 00 01 FF CE')), 'request');
    expect(reg[3].valueText).toBe('65486 (0xFFCE)');
    expect(reg[3].note).toContain('-50'); // the signed reading
    const many = hex('11 10 00 01 00 02 04 00 0A 01 02');
    const f = describeRtuFrame(appendCrc(many), 'request');
    expect(col(f, 'key')).toEqual(['address', 'function', 'startAddress', 'quantity', 'byteCount', 'reg0', 'reg1', 'crc']);
    expect(col(f, 'label').slice(5, 7)).toEqual(['暫存器 1', '暫存器 2']);
    expect(col(f, 'valueText').slice(5, 7)).toEqual(['10 (0x000A)', '258 (0x0102)']);
    expectTiling(f, many.length + 2);
    const coils = describeRtuFrame(appendCrc(hex('11 0F 00 13 00 0A 02 CD 01')), 'request');
    expect(col(coils, 'key')).toEqual(['address', 'function', 'startAddress', 'quantity', 'byteCount', 'bits0', 'bits1', 'crc']);
    expect(coils[5]).toMatchObject({ label: '線圈 19–26', valueText: '1100 1101' });
    expect(coils[6]).toMatchObject({ label: '線圈 27–28', valueText: '0000 0001' });
    expect(coils[6].note).toContain('ON、OFF'); // coil 27 on, coil 28 off
  });
});

describe('describeRtuFrame: responses', () => {
  const request = hex('03 00 6B 00 03');
  const frame = appendCrc(hex('11 03 06 02 2B 00 00 00 64'));

  it('labels the registers with their addresses when it knows the request', () => {
    const f = describeRtuFrame(frame, 'response', { requestPdu: request });
    expect(col(f, 'key')).toEqual(['address', 'function', 'byteCount', 'reg0', 'reg1', 'reg2', 'crc']);
    expect(col(f, 'label').slice(3, 6)).toEqual(['暫存器 107', '暫存器 108', '暫存器 109']);
    expect(col(f, 'valueText').slice(2, 6)).toEqual(['6', '555 (0x022B)', '0 (0x0000)', '100 (0x0064)']);
    expect(f[3].note).toContain('0x02 × 256 + 0x2B = 555');
    expect(f[3].note).toContain('40108');
    expectTiling(f, frame.length);
  });

  it('falls back to ordinal labels without the request, and uses point names when given', () => {
    const plain = describeRtuFrame(frame, 'response');
    expect(col(plain, 'label').slice(3, 6)).toEqual(['第 1 個暫存器', '第 2 個暫存器', '第 3 個暫存器']);
    const named = describeRtuFrame(frame, 'response', { requestPdu: request, pointName: (t, a) => (t === 'holdingRegisters' && a === 107 ? '設定溫度' : undefined) });
    expect(named[3].note).toContain('設定溫度');
    expect(named[4].note).not.toContain('設定溫度');
  });

  it('shows bit responses as binary with the coil numbers', () => {
    const f = describeRtuFrame(appendCrc(hex('11 01 03 CD 6B 05')), 'response', { requestPdu: hex('01 00 13 00 13') }); // 19 coils from 19
    expect(col(f, 'key')).toEqual(['address', 'function', 'byteCount', 'bits0', 'bits1', 'bits2', 'crc']);
    expect(col(f, 'label').slice(3, 6)).toEqual(['線圈 19–26', '線圈 27–34', '線圈 35–37']);
    expect(col(f, 'valueText').slice(3, 6)).toEqual(['1100 1101', '0110 1011', '0000 0101']);
    expect(f[5].note).toContain('ON、OFF、ON'); // coils 35, 36, 37
    expect(f[5].note).toContain('5 個高位元');   // the padding
  });

  it('marks an exception response in the error tone and explains the code', () => {
    const f = describeRtuFrame(hex('01 83 02 C0 F1'), 'response');
    expect(col(f, 'key')).toEqual(['address', 'function', 'exceptionCode', 'crc']);
    expect(col(f, 'tone')).toEqual(['addr', 'error', 'error', 'crc']);
    expect(f[1].note).toContain('0x83 = 0x03 + 0x80');
    expect(f[2].valueText).toBe('02 不合法的資料位址');
    expect(f[2].note).toContain('40001');
    expectTiling(f, 5);
    // The same bytes as a REQUEST are not an exception: 0x83 is just an unknown function code.
    expect(describeRtuFrame(hex('01 83 02 C0 F1'), 'request')[1].tone).toBe('fc');
  });

  it('shows a bad CRC with the received and the computed value', () => {
    const bad = hex('11 03 00 6B 00 07 76 87'); // one data bit flipped on the way
    const crc = describeRtuFrame(bad, 'request').at(-1)!;
    expect(crc).toMatchObject({ key: 'crc', label: 'CRC 錯誤', tone: 'error' });
    expect(crc.valueText).toContain('0x8776');
    expect(crc.valueText).toMatch(/計算 0x[0-9A-F]{4}/);
    expect(crc.valueText).not.toMatch(/計算 0x8776/);
    expect(crc.numeric).toBe(false); // a checksum is not a quantity: viewers show no decimal value for it
    expect(describeRtuFrame(hex('11 03 00 6B 00 03 76 87'), 'request').map((f) => f.numeric)).toEqual([undefined, undefined, undefined, undefined, false]);
  });

  it('copes with fragments and damaged frames without throwing', () => {
    expect(describeRtuFrame([], 'response')).toEqual([]);
    const short = describeRtuFrame(hex('01 03 7F'), 'response');
    expect(short).toHaveLength(1);
    expect(short[0]).toMatchObject({ key: 'malformed', start: 0, length: 3, tone: 'error' });
    // Byte count says 6, but only 4 data bytes arrived.
    const cut = appendCrc(hex('11 03 06 02 2B 00 00'));
    const f = describeRtuFrame(cut, 'response');
    expect(col(f, 'key')).toEqual(['address', 'function', 'byteCount', 'malformed', 'crc']);
    expect(f[2].tone).toBe('error');
    expectTiling(f, cut.length);
    // Random bytes: still a complete tiling.
    const rng = createRng(9);
    for (let i = 0; i < 300; i++) {
      const noise = Array.from({ length: rng.int(4, 40) }, () => rng.int(0, 255));
      for (const role of ['request', 'response'] as const) expectTiling(describeRtuFrame(noise, role), noise.length);
    }
  });
});

describe('describeTcpFrame', () => {
  it('describes the MBAP header and the same PDU, without a CRC', () => {
    const frame = hex('12 34 00 00 00 06 FF 03 00 04 00 01');
    const f = describeTcpFrame(frame, 'request');
    expect(col(f, 'key')).toEqual(['transactionId', 'protocolId', 'length', 'unitId', 'function', 'startAddress', 'quantity']);
    expect(col(f, 'start')).toEqual([0, 2, 4, 6, 7, 8, 10]);
    expect(col(f, 'tone')).toEqual(['mbap', 'mbap', 'mbap', 'addr', 'fc', 'data', 'data']);
    expect(col(f, 'valueText').slice(0, 4)).toEqual(['4660 (0x1234)', '0 = Modbus', '6', '255 (0xFF)']);
    expect(f[2].note).toContain('PDU 5');
    expectTiling(f, frame.length);
  });

  it('describes responses, exceptions from a gateway and broken headers', () => {
    const res = describeTcpFrame(hex('12 34 00 00 00 05 01 03 02 00 FD'), 'response', { requestPdu: hex('03 00 00 00 01') });
    expect(col(res, 'key')).toEqual(['transactionId', 'protocolId', 'length', 'unitId', 'function', 'byteCount', 'reg0']);
    expect(res[6]).toMatchObject({ label: '暫存器 0', valueText: '253 (0x00FD)' });
    const exc = describeTcpFrame(hex('00 42 00 00 00 03 09 83 0B'), 'response');
    expect(exc.at(-1)).toMatchObject({ key: 'exceptionCode', valueText: '0B 閘道目標設備未回應', tone: 'error' });
    expect(describeTcpFrame(hex('00 01 00 07 00 06 01 03 00 00 00 01'), 'request')[1].tone).toBe('error'); // protocol id 7
    expect(describeTcpFrame(hex('00 01 00 00 00 09 01 03 00 00 00 01'), 'request')[2].tone).toBe('error'); // length 9 ≠ 6
    expect(describeTcpFrame(hex('00 01 00 00'), 'request')).toMatchObject([{ key: 'malformed', length: 4, tone: 'error' }]);
    expect(describeTcpFrame([], 'request')).toEqual([]);
  });

  it('gives the PDU fields the same keys as in an RTU frame, shifted by the header', () => {
    const pdu = buildRequest({ fc: 16, address: 1, values: [10, 258] });
    const rtu = describePdu(pdu, 'request', {}, 1), tcp = describePdu(pdu, 'request', {}, 7);
    expect(col(tcp, 'key')).toEqual(col(rtu, 'key'));
    expect(col(tcp, 'start')).toEqual(col(rtu, 'start').map((s) => s + 6));
    expect(describePdu([], 'request')).toEqual([]);
    expect(describePdu([0x2b, 0x0e, 0x01], 'request').map((x) => x.key)).toEqual(['function', 'data']); // a function outside this course
  });
});

describe('texts for results and events', () => {
  it('explains every transaction status', () => {
    const all: TransactionStatus[] = ['ok', 'exception', 'timeout', 'crc-error', 'frame-error', 'broadcast'];
    for (const s of all) {
      const d = describeStatus(s, 2);
      expect(d.title.length).toBeGreaterThan(0);
      expect(d.text.length).toBeGreaterThan(5);
    }
    expect(describeStatus('timeout').hints.length).toBeGreaterThanOrEqual(3);
    expect(describeStatus('exception', 2).title).toContain('不合法的資料位址');
    expect(describeStatus('exception', 0x0b).hints[0]).toContain('閘道器');
  });

  it('names the exceptions', () => {
    expect(describeException(1)).toMatchObject({ name: 'Illegal Function', zh: '不合法的功能碼' });
    expect(describeException(0x0a).zh).toBe('閘道路徑無法使用');
    expect(describeException(0x0b).zh).toBe('閘道目標設備未回應');
    expect(describeException(0x55).hint.length).toBeGreaterThan(5);
    expect(Object.keys(FRAME_TONE_LABELS).sort()).toEqual(['addr', 'crc', 'data', 'error', 'fc', 'mbap']);
  });

  it('turns the events of real transactions into log lines', () => {
    const store = () => new ModbusDataStore().define({ table: 'holdingRegisters', address: 0, name: 'R0', initial: 7 });
    const bus = new RtuBus({ config: parseUartConfig('19200 8E1')!, rng: createRng(8) });
    bus.attach(new ModbusSlave({ unitId: 1, store: store() }));
    const wrong = bus.attach(new ModbusSlave({ unitId: 2, store: store() }));
    wrong.config.baud = 9600;
    bus.attach(new ModbusSlave({ unitId: 3, store: store() }));
    bus.attach(new ModbusSlave({ unitId: 3, store: store().define({ table: 'holdingRegisters', address: 0, name: 'R0', initial: 99 }) }));
    const read = buildRequest({ fc: 3, address: 0, quantity: 1 });
    const lines: string[] = [];
    for (const tx of [
      bus.transact(1, read), bus.transact(1, buildRequest({ fc: 3, address: 5, quantity: 1 })), bus.transact(2, read, { timeoutMs: 50 }),
      bus.transact(3, read, { timeoutMs: 50 }), bus.transact(0, buildRequest({ fc: 6, address: 0, value: 1 })),
    ]) {
      for (const ev of tx.events) {
        const line = describeRtuEvent(ev);
        expect(line.length).toBeGreaterThan(3);
        lines.push(line);
      }
      for (const s of tx.slaves) expect(describeSlaveOutcome(s.outcome).length).toBeGreaterThan(3);
    }
    const text = lines.join('\n');
    expect(text).toContain('主站送出請求（8 個位元組）：01 03 00 00 00 01 84 0A');
    expect(text).toContain('S1 送出例外回應');
    expect(text).toContain('S2 偵測到');            // parity or framing error at the slave with the wrong baud rate
    expect(text).toContain('逾時');
    expect(text).toContain('匯流排衝突：S3 與 S4');
    expect(text).toContain('收到廣播');

    const gateway = new ModbusGateway({ ports: { COM1: bus }, routes: [{ unitIds: [1, 2], port: 'COM1' }], timeoutMs: 50, retries: 1 });
    const glines: string[] = [];
    for (const unit of [1, 2, 9, 0]) {
      for (const ev of gateway.handleTcpAdu(buildTcpFrame(1, unit, unit === 0 ? buildRequest({ fc: 6, address: 0, value: 2 }) : read)).events) glines.push(describeGatewayEvent(ev));
    }
    glines.push(...gateway.handleTcpAdu([1, 2, 3]).events.map(describeGatewayEvent));
    const gtext = glines.join('\n');
    expect(glines.every((l) => l.length > 3)).toBe(true);
    expect(gtext).toContain('單元識別碼 1 → 序列埠「COM1」');
    expect(gtext).toContain('例外碼 0A');
    expect(gtext).toContain('例外碼 0B');
    expect(gtext).toContain('重試（第 2 次）');
    expect(gtext).toContain('丟棄');
  });
});
