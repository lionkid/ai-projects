import { describe, it, expect } from 'vitest';
import { createRng, parseHexBytes } from '../util';
import { parseUartConfig } from '../serial/uart';
import { buildTcpFrame, parseTcpFrame } from './adu';
import { ModbusDataStore } from './datastore';
import { ModbusGateway } from './gateway';
import { buildRequest } from './pdu';
import { RtuBus } from './rtuBus';
import { ModbusSlave } from './slave';
import { ModbusTcpClient, ModbusTcpServer, handleTcpAdu } from './tcp';

const hex = (text: string): number[] => parseHexBytes(text)!;

function device(unitId: number): ModbusSlave {
  const store = new ModbusDataStore();
  for (let a = 0; a < 20; a++) store.define({ table: 'holdingRegisters', address: a, name: `R${a}`, initial: unitId * 100 + a });
  return new ModbusSlave({ unitId, store });
}

const READ2 = buildRequest({ fc: 3, address: 0, quantity: 2 });

describe('handleTcpAdu (a device with a native Modbus TCP port)', () => {
  it('answers with the same transaction id and unit id, and without a CRC', () => {
    const res = handleTcpAdu(device(1), buildTcpFrame(7, 255, READ2));
    expect(res.status).toBe('ok');
    // MBAP: transaction 0007, protocol 0000, length 0007 (unit id + 6 PDU bytes), unit FF; PDU: 03 04 0064 0065.
    expect(res.response).toEqual(hex('00 07 00 00 00 07 FF 03 04 00 64 00 65'));
    expect(res.responsePdu).toEqual(hex('03 04 00 64 00 65'));
    expect(res.request).toMatchObject({ transactionId: 7, unitId: 255, protocolId: 0, length: 6 });
  });

  it('accepts unit id 255, 0 and 1 by default and ignores the others', () => {
    for (const unit of [255, 0, 1]) expect(handleTcpAdu(device(1), buildTcpFrame(1, unit, READ2)).status).toBe('ok');
    const ignored = handleTcpAdu(device(1), buildTcpFrame(1, 5, READ2));
    expect(ignored).toMatchObject({ response: null, status: 'ignored-unit' });
    expect(handleTcpAdu(device(1), buildTcpFrame(1, 5, READ2), { acceptUnitIds: 'any' }).status).toBe('ok');
    expect(handleTcpAdu(device(1), buildTcpFrame(1, 1, READ2), { acceptUnitIds: [255] }).status).toBe('ignored-unit');
  });

  it('passes exceptions on inside a normal MBAP header', () => {
    const res = handleTcpAdu(device(1), buildTcpFrame(0x0102, 255, buildRequest({ fc: 3, address: 30, quantity: 1 })));
    expect(res.status).toBe('exception');
    expect(res.exceptionCode).toBe(2);
    expect(res.response).toEqual(hex('01 02 00 00 00 03 FF 83 02'));
  });

  it('ignores frames with a broken header', () => {
    expect(handleTcpAdu(device(1), hex('00 01 00 01 00 06 FF 03 00 00 00 02'))).toMatchObject({ response: null, status: 'bad-protocol' });
    expect(handleTcpAdu(device(1), hex('00 01 00 00 00 09 FF 03 00 00 00 02'))).toMatchObject({ response: null, status: 'bad-length' });
    expect(handleTcpAdu(device(1), hex('00 01 00 00 00 01 FF'))).toMatchObject({ response: null, status: 'too-short' });
  });
});

describe('ModbusTcpClient', () => {
  it('numbers its transactions and measures the exchange', () => {
    const client = new ModbusTcpClient(new ModbusTcpServer(device(1)));
    const a = client.transact(255, READ2);
    const b = client.transact(255, buildRequest({ fc: 6, address: 3, value: 77 }));
    expect(a).toMatchObject({ status: 'ok', transactionId: 1, startMs: 0, totalMs: 3 }); // 2 ms device + 1 ms network
    expect(a.request.bytes).toEqual(hex('00 01 00 00 00 06 FF 03 00 00 00 02'));
    expect(a.response!.parsed).toEqual({ kind: 'registers', fc: 3, values: [100, 101] });
    expect(b).toMatchObject({ status: 'ok', transactionId: 2, startMs: 3 });
    expect(client.transact(255, buildRequest({ fc: 3, address: 3, quantity: 1 })).response!.parsed).toEqual({ kind: 'registers', fc: 3, values: [77] });
    expect(client.transact(255, buildRequest({ fc: 3, address: 99, quantity: 1 }))).toMatchObject({ status: 'exception', exceptionCode: 2 });
  });

  it('wraps the transaction id at 65535 and times out when nobody answers', () => {
    const client = new ModbusTcpClient(new ModbusTcpServer(device(1)), { firstTransactionId: 0xffff });
    expect(client.transact(255, READ2).transactionId).toBe(0xffff);
    expect(client.transact(255, READ2).transactionId).toBe(0);
    const t = client.transact(9, READ2, { timeoutMs: 250 }); // unit id the device does not serve
    expect(t).toMatchObject({ status: 'timeout', totalMs: 250 });
    expect(t.response).toBeUndefined();
  });
});

describe('ModbusGateway', () => {
  /** Serial port COM1 at 19200 8E1 with slaves 1, 2 and 3; unit ids 1–10 are routed to it. */
  function setup(opts: { retries?: number; timeoutMs?: number } = {}) {
    const bus = new RtuBus({ config: parseUartConfig('19200 8E1')!, rng: createRng(2) });
    const atts = [1, 2, 3].map((id) => bus.attach(device(id), { responseJitterMs: 0 }));
    const gateway = new ModbusGateway({ ports: { COM1: bus }, routes: [{ unitIds: [1, 10], port: 'COM1' }], timeoutMs: opts.timeoutMs ?? 200, retries: opts.retries ?? 1 });
    return { bus, atts, gateway };
  }

  it('converts the frame: MBAP header off, address and CRC on — and back', () => {
    const { gateway } = setup();
    const res = gateway.handleTcpAdu(hex('12 34 00 00 00 06 02 03 00 00 00 02'));
    expect(res.status).toBe('ok');
    expect(res.port).toBe('COM1');
    expect(res.rtuRequest).toEqual(hex('02 03 00 00 00 02 C4 38'));
    expect(res.rtuResponse).toEqual(hex('02 03 04 00 C8 00 C9 88 9B'));
    expect(res.response).toEqual(hex('12 34 00 00 00 07 02 03 04 00 C8 00 C9'));
    expect(res.attempts).toHaveLength(1);
    // 1 ms processing + serial exchange (4.583 request + 2.005 silence + 5 processing + 5.156 response) + 1 ms processing
    expect(res.totalMs).toBeCloseTo(18.745, 2);
    expect(res.events.map((e) => e.type)).toEqual(['tcp-request', 'route', 'serial-request', 'serial-result', 'tcp-response']);
  });

  it('echoes the transaction id whatever it is', () => {
    const { gateway } = setup();
    for (const tid of [0, 1, 0x00ff, 0xabcd, 0xffff]) {
      const res = gateway.handleTcpAdu(buildTcpFrame(tid, 1, READ2));
      expect(parseTcpFrame(res.response!)).toMatchObject({ transactionId: tid, unitId: 1, protocolId: 0, lengthOk: true });
      expect(res.transactionId).toBe(tid);
    }
  });

  it('no route for the unit id → exception 0A at once, nothing is sent on the serial line', () => {
    const { gateway, bus } = setup();
    const res = gateway.handleTcpAdu(hex('12 34 00 00 00 06 32 03 00 00 00 02')); // unit 50
    expect(res.status).toBe('no-route');
    expect(res.exceptionCode).toBe(0x0a);
    expect(res.exceptionSource).toBe('gateway');
    expect(res.response).toEqual(hex('12 34 00 00 00 03 32 83 0A'));
    expect(res.attempts).toHaveLength(0);
    expect(res.rtuRequest).toBeUndefined();
    expect(res.totalMs).toBe(1);
    expect(bus.nowMs).toBe(0);
  });

  it('routed but nobody answers → exception 0B after timeout × (1 + retries)', () => {
    const { gateway } = setup({ retries: 1, timeoutMs: 200 });
    const res = gateway.handleTcpAdu(buildTcpFrame(0x0042, 9, READ2)); // unit 9 is routed, but no such slave exists
    expect(res.status).toBe('target-failed');
    expect(res.exceptionCode).toBe(0x0b);
    expect(res.exceptionSource).toBe('gateway');
    expect(res.response).toEqual(hex('00 42 00 00 00 03 09 83 0B'));
    expect(res.attempts.map((a) => a.status)).toEqual(['timeout', 'timeout']);
    // 1 + (4.583 + 200) + 2.005 silence + (4.583 + 200) + 1
    expect(res.totalMs).toBeCloseTo(413.17, 1);
    expect(res.events.filter((e) => e.type === 'retry')).toHaveLength(1);
    expect(res.events.some((e) => e.type === 'target-failed')).toBe(true);

    const noRetry = setup({ retries: 0, timeoutMs: 500 }).gateway.handleTcpAdu(buildTcpFrame(1, 9, READ2));
    expect(noRetry.attempts).toHaveLength(1);
    expect(noRetry.totalMs).toBeCloseTo(1 + 4.583 + 500 + 1, 2);
  });

  it('wrong serial settings at the slave look exactly the same from the TCP side: 0B', () => {
    const { gateway, atts } = setup();
    atts[1].config.baud = 9600;
    const res = gateway.handleTcpAdu(buildTcpFrame(5, 2, READ2));
    expect(res.exceptionCode).toBe(0x0b);
    expect(res.attempts[0].slaves[1].outcome).toBe('char-error');
    expect(gateway.handleTcpAdu(buildTcpFrame(6, 1, READ2)).status).toBe('ok');
  });

  it('a damaged serial response (duplicate address) is retried and ends in 0B as well', () => {
    const { gateway, bus } = setup({ retries: 2 });
    const twin = device(3);
    twin.store.set('holdingRegisters', 0, 4321);
    bus.attach(twin);
    const res = gateway.handleTcpAdu(buildTcpFrame(9, 3, READ2));
    expect(res.status).toBe('target-failed');
    expect(res.exceptionCode).toBe(0x0b);
    expect(res.attempts).toHaveLength(3);
    for (const a of res.attempts) expect(['crc-error', 'frame-error']).toContain(a.status);
    expect(res.rtuResponse).toBeDefined(); // the damaged bytes can be inspected
  });

  it('an exception from the slave passes through unchanged', () => {
    const { gateway } = setup();
    const res = gateway.handleTcpAdu(buildTcpFrame(0x0010, 1, buildRequest({ fc: 3, address: 18, quantity: 4 })));
    expect(res.status).toBe('exception');
    expect(res.exceptionCode).toBe(2);
    expect(res.exceptionSource).toBe('slave');
    expect(res.rtuResponse).toEqual(hex('01 83 02 C0 F1'));
    expect(res.response).toEqual(hex('00 10 00 00 00 03 01 83 02'));
    expect(res.attempts).toHaveLength(1); // not retried
  });

  it('unit id 0 is forwarded as a broadcast and not answered', () => {
    const { gateway, atts } = setup();
    const res = gateway.handleTcpAdu(buildTcpFrame(3, 0, buildRequest({ fc: 6, address: 7, value: 55 })));
    expect(res.status).toBe('broadcast');
    expect(res.response).toBeNull();
    expect(res.rtuRequest!.slice(0, 2)).toEqual([0x00, 0x06]);
    for (const a of atts) expect(a.slave.store.get('holdingRegisters', 7)).toBe(55);
  });

  it('drops malformed TCP frames', () => {
    const { gateway } = setup();
    expect(gateway.handleTcpAdu(hex('00 01 00 05 00 06 01 03 00 00 00 02'))).toMatchObject({ response: null, status: 'discarded' });
    expect(gateway.handleTcpAdu(hex('00 01 00 00'))).toMatchObject({ response: null, status: 'discarded' });
  });

  it('routes by unit id to different serial ports', () => {
    const cfg = parseUartConfig('9600 8N1')!;
    const busA = new RtuBus({ config: cfg }), busB = new RtuBus({ config: cfg });
    busA.attach(device(1));
    busB.attach(device(20));
    const gateway = new ModbusGateway({ ports: { A: busA, B: busB }, routes: [{ unitIds: 1, port: 'A' }, { unitIds: [20, 29], port: 'B' }, { unitIds: 99, port: 'missing' }] });
    expect(gateway.routeFor(1)?.port).toBe('A');
    expect(gateway.routeFor(25)?.port).toBe('B');
    expect(gateway.routeFor(2)).toBeNull();
    expect(gateway.routeFor(99)).toBeNull(); // the port does not exist
    const res = gateway.handleTcpAdu(buildTcpFrame(1, 20, READ2));
    expect(res.port).toBe('B');
    expect(parseTcpFrame(res.response!)!.pdu).toEqual(hex('03 04 07 D0 07 D1')); // 2000, 2001
    expect(gateway.last).toBe(res);
  });

  it('a TCP client must wait longer than the gateway does', () => {
    const { gateway } = setup({ retries: 1, timeoutMs: 200 }); // needs about 413 ms to give up
    const impatient = new ModbusTcpClient(gateway);
    expect(impatient.transact(9, READ2, { timeoutMs: 300 }).status).toBe('timeout');
    const patient = new ModbusTcpClient(setup({ retries: 1, timeoutMs: 200 }).gateway);
    const t = patient.transact(9, READ2, { timeoutMs: 1000 });
    expect(t).toMatchObject({ status: 'exception', exceptionCode: 0x0b });
    expect(t.totalMs).toBeCloseTo(414.17, 1);
    expect(patient.transact(2, READ2).response!.parsed).toEqual({ kind: 'registers', fc: 3, values: [200, 201] });
  });

  it('a new client is in step with a bus that has been running; an explicit send time can queue behind the port', () => {
    const { gateway, bus } = setup({ timeoutMs: 200 });
    for (let i = 0; i < 20; i++) bus.transact(1, READ2);   // some other master used the line first
    const busClock = bus.nowMs;
    expect(busClock).toBeGreaterThan(300);
    expect(gateway.nowMs).toBe(busClock);
    // Without a send time the request leaves when client and gateway are free: no waiting is charged.
    const client = new ModbusTcpClient(gateway);
    const first = client.transact(1, READ2);
    expect(first.status).toBe('ok');
    expect(first.startMs).toBe(busClock);
    expect(first.totalMs).toBeLessThan(30);
    // A request that arrives while the serial port is still busy waits for it — two SCADA clients on one gateway.
    const other = new ModbusTcpClient(gateway);
    const queued = other.transact(2, READ2, { atMs: first.startMs + 1 });
    expect(queued.status).toBe('ok');
    expect(queued.totalMs).toBeGreaterThan(first.totalMs + 15);
    expect(queued.totalMs).toBeLessThan(2 * first.totalMs + 5);
  });
});
