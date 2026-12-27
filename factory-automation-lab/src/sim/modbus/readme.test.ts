/** Keeps the examples and the fault → symptom table of README.md true. */
import { describe, it, expect } from 'vitest';
import { createRng, hexBytes } from '../util';
import { daisyChain, parseUartConfig, type Rs485Node, type Rs485Segment } from '../serial';
import {
  ModbusDataStore, ModbusGateway, ModbusMaster, ModbusSlave, ModbusTcpClient, ModbusTcpServer, PowerMeter, RemoteIo, RtuBus,
  TemperatureController, VFD_CONTROL, VariableFrequencyDrive, allInterpretations, applyScale, buildRequest, buildRtuFrame, buildTcpFrame,
  decodeRegisters, encodeRegisters, estimateRtuTransactionMs, parseReference, parseResponse, toInt16, toReference, validateRequest,
  type RtuTransaction,
} from './index';

const cfg = parseUartConfig('19200 8E1')!;
const READ = buildRequest({ fc: 3, address: 0, quantity: 1 });

describe('modbus README: examples', () => {
  it('quick start', () => {
    const tc = new TemperatureController({ unitId: 1 });
    const bus = new RtuBus({ config: cfg });
    bus.attach(tc.slave);
    const tx = bus.transact(1, buildRequest({ fc: 4, address: 0, quantity: 3 }));
    expect(tx.status).toBe('ok');
    expect(hexBytes(tx.request.bytes)).toBe('01 04 00 00 00 03 B0 0B');
    expect(hexBytes(tx.response!.bytes)).toBe('01 04 06 00 FA 00 00 00 01 79 47');
    expect(tx.response!.parsed).toEqual({ kind: 'registers', fc: 4, values: [250, 0, 1] });
    expect(tx.requestMs).toBeCloseTo(4.58, 2);
    expect(tx.responseMs).toBeCloseTo(6.30, 2);
    expect(tx.totalMs).toBeGreaterThan(17.9);  // turnaround = 3.5 char + 5 ms + 0…1 ms jitter
    expect(tx.totalMs).toBeLessThan(19);
  });

  it('frames and codec', () => {
    const pdu = buildRequest({ fc: 3, address: 107, quantity: 3 });
    expect(hexBytes(buildRtuFrame(0x11, pdu))).toBe('11 03 00 6B 00 03 76 87');
    expect(hexBytes(buildTcpFrame(1, 0x11, pdu))).toBe('00 01 00 00 00 06 11 03 00 6B 00 03');
    expect(parseResponse([0x03, 0x06, 0x02, 0x2b, 0, 0, 0, 0x64], { fc: 3, address: 107, quantity: 3 })).toEqual({ ok: true, response: { kind: 'registers', fc: 3, values: [555, 0, 100] } });
    expect(parseResponse([0x83, 0x02])).toEqual({ ok: true, response: { kind: 'exception', fc: 3, exceptionCode: 2 } });
    expect(validateRequest({ fc: 3, address: 0, quantity: 126 })).toMatchObject({ field: 'quantity', exception: 3 });
    expect(decodeRegisters([0x4366, 0x8000], 'float32')).toBe(230.5);
    expect(decodeRegisters([0x8000, 0x4366], 'float32', 'CDAB')).toBe(230.5);
    expect(encodeRegisters(-50, 'int16')).toEqual([0xffce]);
    expect(toInt16(0xffce)).toBe(-50);
    expect(decodeRegisters([0x5443, 0x2d31, 0x3030], 'ascii')).toBe('TC-100');
    expect(applyScale(253, 0.1)).toBeCloseTo(25.3, 9);
    expect(allInterpretations([0x4366, 0x8000]).find((i) => i.type === 'float32' && i.order === 'ABCD')!.value).toBe(230.5);
    expect(parseReference('40108')).toEqual({ table: 'holdingRegisters', address: 107, number: 108, readFunction: 3, digits: 5 });
    expect(toReference('holdingRegisters', 107)).toBe('40108');
    expect(estimateRtuTransactionMs(buildRequest({ fc: 3, address: 0, quantity: 10 }), cfg)).toBeCloseTo(25.91, 1);
    expect(estimateRtuTransactionMs(buildRequest({ fc: 3, address: 0, quantity: 10 }), { ...cfg, baud: 9600 })).toBeCloseTo(46.82, 1);
  });

  it('a device of your own', () => {
    const written: number[] = [];
    const store = new ModbusDataStore()
      .define({ table: 'holdingRegisters', address: 0, name: '設定溫度', unit: '°C', initial: 250, validate: (v) => v <= 4000 })
      .define({ table: 'inputRegisters', address: 0, name: '現在溫度', get: () => 253 })
      .define({ table: 'coils', address: 0, name: '運轉', onWrite: (v) => { written.push(v); } });
    const slave = new ModbusSlave({ unitId: 7, name: '烤箱', store, supportedFunctions: [1, 3, 4, 5, 6] });
    expect(slave.process([0x04, 0x00, 0x00, 0x00, 0x01])).toEqual([0x04, 0x02, 0x00, 0xfd]);
    expect(slave.process([0x06, 0x00, 0x00, 0x13, 0x88])).toEqual([0x86, 0x03]);
    expect(slave.process([0x03, 0x00, 0x05, 0x00, 0x01])).toEqual([0x83, 0x02]);
    expect(slave.process([0x10, 0, 0, 0, 1, 2, 0, 1])).toEqual([0x90, 0x01]);
    expect(slave.process([0x05, 0x00, 0x00, 0xff, 0x00])).toEqual([0x05, 0x00, 0x00, 0xff, 0x00]);
    expect(written).toEqual([1]);
    slave.forcedException = 6;
    expect(slave.process([0x03, 0, 0, 0, 1])).toEqual([0x83, 0x06]);
  });

  it('polling, TCP and the gateway', () => {
    const tc = new TemperatureController({ unitId: 1 });
    const bus = new RtuBus({ config: cfg });
    bus.attach(tc.slave);
    const master = new ModbusMaster(bus, { timeoutMs: 200, retries: 1 });
    master.addPoll({ id: 'pv', unitId: 1, fc: 4, address: 0, quantity: 3, intervalMs: 100 });
    master.addPoll({ id: 'sv', unitId: 1, fc: 3, address: 0, quantity: 3, intervalMs: 500 });
    master.tick(999);                                  // polls due at 0, 100 … 900 and at 0, 500
    expect(master.stats('pv')).toMatchObject({ polls: 10, ok: 10, lastValues: [250, 0, 1] });
    expect(master.stats('sv')!.polls).toBe(2);
    expect(master.stats('pv')!.actualIntervalMs).toBeCloseTo(100, 6);
    expect(master.execute(1, { fc: 6, address: 0, value: 800 }, 1000)[0].result.status).toBe('ok');
    expect(tc.setpointC).toBe(80);

    const pdu = buildRequest({ fc: 4, address: 0, quantity: 3 });
    const direct = new ModbusTcpClient(new ModbusTcpServer(tc.slave));
    expect(direct.transact(255, pdu)).toMatchObject({ status: 'ok', totalMs: 3 });
    expect(direct.transact(7, pdu, { timeoutMs: 500 }).status).toBe('timeout'); // unit id 7 is not answered at all

    const gateway = new ModbusGateway({ ports: { COM1: bus }, routes: [{ unitIds: [1, 10], port: 'COM1' }], timeoutMs: 300, retries: 1 });
    const viaGw = new ModbusTcpClient(gateway);
    expect(viaGw.transact(1, pdu).status).toBe('ok');
    const noAnswer = viaGw.transact(5, pdu, { timeoutMs: 2000 });
    expect(noAnswer).toMatchObject({ status: 'exception', exceptionCode: 0x0b });
    expect(noAnswer.totalMs).toBeGreaterThan(600);
    expect(noAnswer.totalMs).toBeLessThan(630);
    expect(gateway.last).toMatchObject({ status: 'target-failed', exceptionSource: 'gateway' });
    expect(gateway.last!.attempts).toHaveLength(2);
    const noRoute = viaGw.transact(20, pdu);
    expect(noRoute).toMatchObject({ status: 'exception', exceptionCode: 0x0a });
    expect(noRoute.totalMs).toBeLessThan(5);
    expect(viaGw.transact(5, pdu, { timeoutMs: 500 }).status).toBe('timeout'); // the impatient client never sees 0B
  });

  it('device models', () => {
    const vfd = new VariableFrequencyDrive({ unitId: 3 });
    expect(vfd.slave.process(buildRequest({ fc: 16, address: 0x2000, values: [VFD_CONTROL.RUN, 3000] }))).toEqual([0x10, 0x20, 0x00, 0x00, 0x02]);
    for (let i = 0; i < 3; i++) vfd.tick(1);
    expect([vfd.outputHz, vfd.running, vfd.statusWord]).toEqual([30, true, 5]);
    const rio = new RemoteIo({ unitId: 4 });
    rio.setInput(2, true);
    rio.setAnalog(0, 12.5);
    expect(rio.slave.process([2, 0, 0, 0, 8])).toEqual([2, 1, 0x04]);
    expect(rio.slave.process([4, 0, 0, 0, 2])).toEqual([4, 4, 0x30, 0xd4, 0x0f, 0xa0]);
    const pm = new PowerMeter({ unitId: 2 });
    expect(pm.slave.process([1, 0, 0, 0, 8])).toEqual([0x81, 0x01]);
    expect(pm.registers.map((d) => d.reference).slice(0, 3)).toEqual(['30001', '30003', '30005']);
  });
});

describe('modbus README: fault → symptom', () => {
  type Mut = (n: Rs485Node) => Partial<Rs485Node>;
  /** Master + three slaves (unit 1–3, register 0 = unit id) on a 300 m daisy chain. */
  function setup(opts: { mut?: Mut; baud?: number; lengthM?: number } = {}): RtuBus {
    const config = { ...cfg, baud: opts.baud ?? 19200 };
    let segment: Rs485Segment = daisyChain(['master', 'S1', 'S2', 'S3'], { lengthM: opts.lengthM ?? 300, baud: config.baud });
    if (opts.mut) segment = { ...segment, nodes: segment.nodes.map((n) => ({ ...n, ...opts.mut!(n) })) };
    const bus = new RtuBus({ config, segment, rng: createRng(5) });
    for (let i = 1; i <= 3; i++) {
      bus.attach(new ModbusSlave({ unitId: i, store: new ModbusDataStore().define({ table: 'holdingRegisters', address: 0, name: 'r', initial: i }) }), { nodeId: `S${i}` });
    }
    return bus;
  }
  const outcomes = (tx: RtuTransaction): string => tx.slaves.map((s) => s.outcome).join(',');
  const tally = (bus: RtuBus, unit: number, n = 100): Record<string, number> => {
    const count: Record<string, number> = {};
    for (let i = 0; i < n; i++) { const s = bus.transact(unit, READ, { timeoutMs: 100 }).status; count[s] = (count[s] ?? 0) + 1; }
    return count;
  };

  it('nobody has the address; wrong settings; power; wiring', () => {
    let tx = setup().transact(9, READ, { timeoutMs: 100 });
    expect([tx.status, outcomes(tx)]).toEqual(['timeout', 'not-addressed,not-addressed,not-addressed']);

    let bus = setup();
    bus.attachments[1].config.baud = 9600;
    tx = bus.transact(2, READ, { timeoutMs: 100 });
    expect([tx.status, outcomes(tx)]).toEqual(['timeout', 'not-addressed,char-error,not-addressed']);
    expect(tx.slaves[1].received).not.toEqual(tx.request.bytes);           // garbage
    expect(bus.transact(1, READ).status).toBe('ok');                        // the others are fine

    bus = setup();
    bus.attachments[1].config.parity = 'N';
    tx = bus.transact(2, READ, { timeoutMs: 100 });
    expect([tx.status, outcomes(tx)]).toEqual(['timeout', 'not-addressed,char-error,not-addressed']);
    expect(tx.slaves[1].received).toEqual(tx.request.bytes);               // the right bytes, flagged as errors

    bus = setup();
    bus.attachments[1].online = false;
    expect(outcomes(bus.transact(2, READ, { timeoutMs: 100 }))).toBe('not-addressed,offline,not-addressed');
    expect(outcomes(setup({ mut: (n) => ({ powered: n.id !== 'S2' }) }).transact(2, READ, { timeoutMs: 100 }))).toBe('not-addressed,offline,not-addressed');

    tx = setup({ mut: (n) => ({ swapped: n.id === 'S2' }) }).transact(2, READ, { timeoutMs: 100 });
    expect([tx.status, outcomes(tx)]).toEqual(['timeout', 'not-addressed,char-error,not-addressed']);
    tx = setup({ mut: (n) => ({ swapped: n.id === 'master' }) }).transact(2, READ, { timeoutMs: 100 });
    expect([tx.status, outcomes(tx)]).toEqual(['timeout', 'char-error,char-error,char-error']);
  });

  it('duplicate address: collision, never a good answer', () => {
    const bus = setup();
    bus.attachments[2].slave.unitId = 2;
    const tx = bus.transact(2, READ, { timeoutMs: 100 });
    expect(outcomes(tx)).toBe('not-addressed,accepted,accepted');
    expect(tx.events.some((e) => e.type === 'collision')).toBe(true);
    const count = tally(bus, 2);
    expect(count.ok ?? 0).toBe(0);
    expect((count['frame-error'] ?? 0) + (count['crc-error'] ?? 0)).toBeGreaterThan(70);
    expect(tally(bus, 1).ok).toBe(100);
  });

  it('a slave slower than the timeout: every other poll fails and the good ones are one poll old', () => {
    const bus = new RtuBus({ config: cfg, rng: createRng(5) });
    let v = 100;
    bus.attach(new ModbusSlave({ unitId: 1, store: new ModbusDataStore().define({ table: 'holdingRegisters', address: 0, name: 'r', get: () => v++ }) }), { responseDelayMs: 150 });
    const seen = [0, 1, 2, 3].map(() => { const tx = bus.transact(1, READ, { timeoutMs: 100 }); return `${tx.status}/${tx.slaves[0].outcome}`; });
    expect(seen).toEqual(['timeout/accepted', 'ok/busy', 'timeout/accepted', 'ok/busy']);
  });

  it('idle level and termination', () => {
    const noBias = tally(setup({ mut: () => ({ bias: false }) }), 1, 200);
    expect(noBias.ok).toBeGreaterThan(120);
    expect(noBias.ok).toBeLessThan(165);
    expect(Object.keys(noBias).sort()).toEqual(['crc-error', 'frame-error', 'ok', 'timeout']);
    expect(tally(setup({ mut: () => ({ bias: false, failsafeReceiver: true }) }), 1).ok).toBe(100);
    for (const baud of [9600, 115200]) expect(tally(setup({ mut: () => ({ termination: false }), baud }), 3).ok).toBe(100);
    const fast = setup({ mut: () => ({ termination: false }), baud: 921600, lengthM: 100 });
    expect(tally(fast, 1).ok).toBe(100);
    const far = tally(fast, 3, 200);
    expect(far.timeout).toBeGreaterThan(100);
    expect(far.ok).toBeGreaterThan(20);
    expect(tally(setup({ baud: 921600, lengthM: 100 }), 3).ok).toBe(100);
  });
});
