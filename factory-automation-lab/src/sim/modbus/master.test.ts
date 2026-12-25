import { describe, it, expect } from 'vitest';
import { createRng } from '../util';
import { parseUartConfig, type UartConfig } from '../serial/uart';
import { ModbusDataStore } from './datastore';
import { ModbusGateway } from './gateway';
import { ModbusMaster, estimatePollCycleMs, estimateRtuTransactionMs, frameBits, type PollItem } from './master';
import { buildRequest } from './pdu';
import { RtuBus } from './rtuBus';
import { ModbusSlave } from './slave';
import { ModbusTcpClient } from './tcp';

const cfg = (text: string): UartConfig => parseUartConfig(text)!;

function device(unitId: number): ModbusSlave {
  const store = new ModbusDataStore();
  for (let a = 0; a < 20; a++) store.define({ table: 'holdingRegisters', address: a, name: `R${a}`, initial: unitId * 100 + a });
  for (let a = 0; a < 8; a++) store.define({ table: 'coils', address: a, name: `C${a}`, initial: a % 2 === 0 });
  return new ModbusSlave({ unitId, store });
}

function setup(settings = '9600 8E1') {
  const bus = new RtuBus({ config: cfg(settings), rng: createRng(4) });
  const atts = [1, 2, 3].map((id) => bus.attach(device(id), { responseJitterMs: 0 }));
  return { bus, atts };
}

const ITEMS: PollItem[] = [1, 2, 3].map((id) => ({ id: `dev${id}`, unitId: id, fc: 3, address: 0, quantity: 10, intervalMs: 1000 }));

// At 9600 8E1 one character takes 11 / 9600 s = 1.1458 ms.
const REQUEST_MS = 8 * 1.14583;    //  9.1667 ms
const RESPONSE_MS = 25 * 1.14583;  // 28.6458 ms (address + function + count + 20 data bytes + CRC)
const T35_MS = 3.5 * 1.14583;      //  4.0104 ms
const TRANSACTION_MS = REQUEST_MS + T35_MS + 5 + RESPONSE_MS; // 46.82 ms with 5 ms processing

describe('estimates', () => {
  it('predicts one transaction and one scan', () => {
    const pdu = buildRequest({ fc: 3, address: 0, quantity: 10 });
    expect(estimateRtuTransactionMs(pdu, cfg('9600 8E1'))).toBeCloseTo(TRANSACTION_MS, 2);
    expect(estimateRtuTransactionMs(pdu, cfg('9600 8E1'), 20)).toBeCloseTo(TRANSACTION_MS + 15, 2);
    expect(estimatePollCycleMs(ITEMS, cfg('9600 8E1'))).toBeCloseTo(3 * (TRANSACTION_MS + T35_MS), 2); // 152.5 ms
    // The same scan at 115200 bit/s is dominated by the slaves' processing time, not by the wire.
    expect(estimatePollCycleMs(ITEMS, cfg('115200 8E1'))).toBeCloseTo(3 * (33 * 11 / 115.2 + 1.75 + 5 + 1.75), 2); // 34.95 ms
    expect(estimatePollCycleMs(ITEMS.map((it, i) => ({ ...it, enabled: i !== 1 })), cfg('9600 8E1'))).toBeCloseTo(2 * (TRANSACTION_MS + T35_MS), 2);
    expect(frameBits(8, cfg('9600 8E1'))).toBe(88);
    expect(frameBits(8, cfg('9600 8N1'))).toBe(80);
  });
});

describe('ModbusMaster on an RTU bus', () => {
  it('polls one item after the other; the measured cycle equals frame times plus delays', () => {
    const { bus } = setup();
    const master = new ModbusMaster(bus);
    master.setPolls(ITEMS);
    expect(master.cycleTimeMs).toBeNull();
    expect(master.tick(0).map((t) => t.itemId)).toEqual(['dev1']); // only the first one fits at t = 0
    const rest = master.tick(200);
    expect(rest.map((t) => t.itemId)).toEqual(['dev2', 'dev3']);
    expect(rest[0].result.startMs).toBeCloseTo(TRANSACTION_MS + T35_MS, 2);
    expect(rest[1].result.startMs).toBeCloseTo(2 * (TRANSACTION_MS + T35_MS), 2);
    expect(master.cycleTimeMs).toBeCloseTo(3 * (TRANSACTION_MS + T35_MS), 2);
    expect(master.cycleTimeMs).toBeCloseTo(estimatePollCycleMs(ITEMS, cfg('9600 8E1')), 2);
    const s = master.stats('dev2')!;
    expect(s).toMatchObject({ polls: 1, ok: 1, failures: 0, retries: 0, lastStatus: 'ok', consecutiveFailures: 0 });
    expect(s.lastValues).toEqual([200, 201, 202, 203, 204, 205, 206, 207, 208, 209]);
    expect(s.lastDurationMs).toBeCloseTo(TRANSACTION_MS, 2);
    expect(s.lastUpdateMs).toBeCloseTo(2 * TRANSACTION_MS + T35_MS, 2);
    expect(s.actualIntervalMs).toBeNull();
  });

  it('keeps the requested interval when the bus has time to spare', () => {
    const { bus } = setup();
    const master = new ModbusMaster(bus);
    master.setPolls(ITEMS);
    master.tick(200);
    expect(master.tick(999)).toHaveLength(0);
    expect(master.tick(1200)).toHaveLength(3);
    for (const it of ITEMS) expect(master.stats(it.id)!.actualIntervalMs).toBeCloseTo(1000, 6);
    master.tick(10_000);
    expect(master.stats('dev1')!.polls).toBe(11); // t = 0, 1000, …, 10000
  });

  it('cannot poll faster than the cycle time: the interval stretches', () => {
    const { bus } = setup();
    const master = new ModbusMaster(bus);
    master.setPolls(ITEMS.map((it) => ({ ...it, intervalMs: 100 }))); // asked: every 100 ms; possible: every 152.5 ms
    const order = master.tick(2000).map((t) => t.itemId);
    expect(order.slice(0, 7)).toEqual(['dev1', 'dev2', 'dev3', 'dev1', 'dev2', 'dev3', 'dev1']); // fair round robin
    for (const it of ITEMS) expect(master.stats(it.id)!.actualIntervalMs).toBeCloseTo(3 * (TRANSACTION_MS + T35_MS), 2);
  });

  it('a higher baud rate shortens the cycle, an extra inter-poll delay lengthens it', () => {
    const fast = setup('115200 8E1');
    const m1 = new ModbusMaster(fast.bus);
    m1.setPolls(ITEMS);
    m1.tick(500);
    expect(m1.cycleTimeMs).toBeCloseTo(34.95, 1);
    const slow = setup('9600 8E1');
    const m2 = new ModbusMaster(slow.bus, { interPollDelayMs: 20 });
    m2.setPolls(ITEMS);
    m2.tick(500);
    expect(m2.cycleTimeMs).toBeCloseTo(3 * (TRANSACTION_MS + T35_MS + 20), 2);
    expect(m2.gapMs).toBeCloseTo(T35_MS + 20, 3);
  });

  it('a dead slave costs timeout × attempts on every scan and slows down everybody', () => {
    const { bus, atts } = setup();
    atts[1].online = false;
    const master = new ModbusMaster(bus, { timeoutMs: 100, retries: 2 });
    master.setPolls(ITEMS);
    const txs = master.tick(900); // one scan; the next one is due at t = 1000 ms
    expect(txs.filter((t) => t.itemId === 'dev2').map((t) => t.attempt)).toEqual([1, 2, 3]);
    const s = master.stats('dev2')!;
    expect(s).toMatchObject({ polls: 1, ok: 0, failures: 1, timeouts: 3, retries: 2, consecutiveFailures: 1, lastStatus: 'timeout', lastValues: null });
    // three attempts of (request + 100 ms), with the 3.5-character silence between them
    expect(s.lastDurationMs).toBeCloseTo(3 * (REQUEST_MS + 100) + 2 * T35_MS, 2);
    expect(master.cycleTimeMs).toBeCloseTo(2 * (TRANSACTION_MS + T35_MS) + 3 * (REQUEST_MS + 100 + T35_MS), 2); // 441 ms instead of 152 ms
    expect(master.stats('dev1')!.ok).toBe(1);
    expect(master.stats('dev3')!.ok).toBe(1);
  });

  it('keeps the last good values when polls start failing — they are stale, not current', () => {
    const { bus, atts } = setup();
    const master = new ModbusMaster(bus, { timeoutMs: 100, retries: 0 });
    master.addPoll({ id: 'a', unitId: 1, fc: 3, address: 0, quantity: 2, intervalMs: 500 });
    master.tick(100);
    const updated = master.stats('a')!.lastUpdateMs;
    atts[0].slave.store.set('holdingRegisters', 0, 9999);
    atts[0].online = false;
    master.tick(1600); // polls at 500, 1000, 1500 all fail
    const s = master.stats('a')!;
    expect(s).toMatchObject({ polls: 4, ok: 1, failures: 3, consecutiveFailures: 3, lastStatus: 'timeout' });
    expect(s.lastValues).toEqual([100, 101]);
    expect(s.lastUpdateMs).toBe(updated);
    atts[0].online = true;
    master.tick(2100);
    expect(master.stats('a')!).toMatchObject({ consecutiveFailures: 0, lastStatus: 'ok', lastValues: [9999, 101] });
  });

  it('does not retry an exception response', () => {
    const { bus } = setup();
    const master = new ModbusMaster(bus, { retries: 3 });
    master.addPoll({ id: 'bad', unitId: 1, fc: 3, address: 15, quantity: 10, intervalMs: 1000 }); // registers 20–24 do not exist
    master.addPoll({ id: 'nofc', unitId: 1, fc: 4, address: 0, quantity: 1, intervalMs: 1000 });
    const txs = master.tick(500);
    expect(txs).toHaveLength(2);
    expect(master.stats('bad')!).toMatchObject({ exceptions: 1, retries: 0, failures: 0, lastStatus: 'exception', lastException: 2, lastValues: null });
    expect(master.stats('nofc')!.lastException).toBe(2);
  });

  it('reads bits as 0/1, skips disabled items and can replace, remove and reset', () => {
    const { bus } = setup();
    const master = new ModbusMaster(bus);
    master.addPoll({ id: 'coils', unitId: 2, fc: 1, address: 0, quantity: 5, intervalMs: 100 });
    master.addPoll({ id: 'off', unitId: 3, fc: 3, address: 0, quantity: 1, intervalMs: 100, enabled: false });
    master.tick(50);
    expect(master.stats('coils')!.lastValues).toEqual([1, 0, 1, 0, 1]);
    expect(master.stats('off')!.polls).toBe(0);
    expect(master.polls.map((p) => p.id)).toEqual(['coils', 'off']);
    master.addPoll({ id: 'coils', unitId: 2, fc: 1, address: 0, quantity: 2, intervalMs: 100 }); // same id: replaced
    expect(master.polls).toHaveLength(2);
    expect(master.stats('coils')!.polls).toBe(0);
    master.removePoll('off');
    expect(master.stats('off')).toBeUndefined();
    master.tick(400);
    expect(master.stats('coils')!.polls).toBeGreaterThan(1);
    master.resetStats();
    expect(master.stats('coils')!.polls).toBe(0);
  });

  it('executes one-off writes between polls', () => {
    const { bus, atts } = setup();
    const master = new ModbusMaster(bus);
    master.setPolls(ITEMS);
    master.tick(200);
    const [w] = master.execute(2, { fc: 6, address: 4, value: 1234 }, 300);
    expect(w).toMatchObject({ itemId: null, attempt: 1, unitId: 2 });
    expect(w.result.status).toBe('ok');
    expect(w.result.startMs).toBe(300);
    expect(atts[1].slave.store.get('holdingRegisters', 4)).toBe(1234);
    const raw = master.execute(3, buildRequest({ fc: 16, address: 0, values: [1, 2] }), 300);
    expect(raw[0].result.status).toBe('ok');
    expect(raw[0].result.startMs).toBeGreaterThan(300); // had to wait for the previous write
    const lost = master.execute(9, { fc: 6, address: 0, value: 1 }, 400);
    expect(lost.map((t) => t.result.status)).toEqual(['timeout', 'timeout', 'timeout']); // default: 2 retries
  });
});

describe('ModbusMaster over Modbus TCP and a gateway', () => {
  it('polls serial slaves through the gateway', () => {
    const { bus } = setup('19200 8E1');
    const gateway = new ModbusGateway({ ports: { COM1: bus }, routes: [{ unitIds: [1, 3], port: 'COM1' }], timeoutMs: 100 });
    const client = new ModbusTcpClient(gateway, { latencyMs: 2 });
    const master = new ModbusMaster(client, { timeoutMs: 500, retries: 0 });
    master.setPolls([
      { id: 'a', unitId: 1, fc: 3, address: 0, quantity: 2, intervalMs: 200 },
      { id: 'b', unitId: 3, fc: 3, address: 0, quantity: 2, intervalMs: 200 },
      { id: 'c', unitId: 7, fc: 3, address: 0, quantity: 2, intervalMs: 200 }, // no route
    ]);
    master.tick(150);
    expect(master.stats('a')!.lastValues).toEqual([100, 101]);
    expect(master.stats('b')!.lastValues).toEqual([300, 301]);
    expect(master.stats('c')!).toMatchObject({ lastStatus: 'exception', lastException: 0x0a });
    // serial exchange 16.74 ms + 2 × 1 ms gateway processing + 2 ms network
    expect(master.stats('a')!.lastDurationMs).toBeCloseTo(20.74, 1);
    expect(master.gapMs).toBe(0);
  });
});
