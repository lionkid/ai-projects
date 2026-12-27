import { describe, it, expect } from 'vitest';
import { parseHexBytes } from '../util';
import { ModbusDataStore } from './datastore';
import { ModbusSlave } from './slave';
import { buildRequest } from './pdu';

const hex = (text: string): number[] => parseHexBytes(text)!;

/** A small device: 4 coils, 2 discrete inputs, 2 input registers, holding registers 0–2 and 10 (note the gap). */
function makeStore() {
  const written: [number, number][] = [];
  let live = 123;
  const store = new ModbusDataStore();
  for (let a = 0; a < 4; a++) store.define({ table: 'coils', address: a, name: `DO${a}` });
  store.define({ table: 'discreteInputs', address: 0, name: 'DI0', initial: true });
  store.define({ table: 'discreteInputs', address: 1, name: 'DI1' });
  store.define({ table: 'inputRegisters', address: 0, name: 'PV', unit: '°C', initial: 253 });
  store.define({ table: 'inputRegisters', address: 1, name: 'live', get: () => live });
  store.define({ table: 'holdingRegisters', address: 0, name: 'SV', unit: '°C', initial: 300, onWrite: (v, a) => written.push([a, v]) });
  store.define({ table: 'holdingRegisters', address: 1, name: 'limit', initial: 500, validate: (v) => v <= 1000 });
  store.define({ table: 'holdingRegisters', address: 2, name: 'serial number', initial: 4711, writable: false });
  store.define({ table: 'holdingRegisters', address: 10, name: 'mode', validate: (v) => (v > 3 ? 4 : true) });
  return { store, written, setLive: (v: number) => { live = v; } };
}

describe('ModbusDataStore', () => {
  it('lists the defined points with their current values', () => {
    const { store } = makeStore();
    const points = store.points();
    expect(points).toHaveLength(12);
    expect(points[0]).toMatchObject({ table: 'coils', address: 0, name: 'DO0', value: 0, writable: true });
    expect(store.points('inputRegisters').map((p) => [p.address, p.name, p.value, p.writable])).toEqual([[0, 'PV', 253, false], [1, 'live', 123, false]]);
    expect(store.points('holdingRegisters').map((p) => p.writable)).toEqual([true, true, false, true]);
    expect(store.has('holdingRegisters', 10)).toBe(true);
    expect(store.has('holdingRegisters', 3)).toBe(false);
    expect(store.point('inputRegisters', 0)?.unit).toBe('°C');
  });

  it('reads blocks, and refuses blocks that touch an undefined address with exception 02', () => {
    const { store, setLive } = makeStore();
    expect(store.read('holdingRegisters', 0, 3)).toEqual({ ok: true, values: [300, 500, 4711] });
    expect(store.read('discreteInputs', 0, 2)).toEqual({ ok: true, values: [1, 0] });
    setLive(456);
    expect(store.read('inputRegisters', 0, 2)).toEqual({ ok: true, values: [253, 456] });
    expect(store.read('holdingRegisters', 0, 4)).toEqual({ ok: false, exception: 2 }); // address 3 does not exist
    expect(store.read('holdingRegisters', 9, 2)).toEqual({ ok: false, exception: 2 });
    expect(store.read('coils', 4, 1)).toEqual({ ok: false, exception: 2 });
  });

  it('refuses an out-of-range quantity with exception 03', () => {
    const { store } = makeStore();
    expect(store.read('holdingRegisters', 0, 0)).toEqual({ ok: false, exception: 3 });
    expect(store.read('holdingRegisters', 0, 126)).toEqual({ ok: false, exception: 3 });
    expect(store.read('coils', 0, 2001)).toEqual({ ok: false, exception: 3 });
    expect(store.write('holdingRegisters', 0, [])).toEqual({ ok: false, exception: 3 });
    expect(store.write('holdingRegisters', 0, new Array<number>(124).fill(0))).toEqual({ ok: false, exception: 3 });
  });

  it('writes with hooks, validation and all-or-nothing semantics', () => {
    const { store, written } = makeStore();
    expect(store.write('holdingRegisters', 0, [350, 600])).toEqual({ ok: true, values: 2 });
    expect(store.get('holdingRegisters', 0)).toBe(350);
    expect(written).toEqual([[0, 350]]);
    // validate() returning false → exception 03, and the first register of the block stays untouched.
    expect(store.write('holdingRegisters', 0, [400, 2000])).toEqual({ ok: false, exception: 3 });
    expect(store.get('holdingRegisters', 0)).toBe(350);
    // validate() may choose the exception code.
    expect(store.write('holdingRegisters', 10, [7])).toEqual({ ok: false, exception: 4 });
    expect(store.write('holdingRegisters', 10, [2])).toEqual({ ok: true, values: 1 });
    // Read-only and undefined addresses → exception 02.
    expect(store.write('holdingRegisters', 2, [1])).toEqual({ ok: false, exception: 2 });
    expect(store.write('holdingRegisters', 1, [1, 1])).toEqual({ ok: false, exception: 2 });
    expect(store.write('holdingRegisters', 3, [1])).toEqual({ ok: false, exception: 2 });
    expect(store.write('coils', 2, [true, true])).toEqual({ ok: true, values: 2 });
    expect(store.getBit('coils', 3)).toBe(true);
    // The protocol has no write function for the read-only tables.
    expect(store.write('inputRegisters', 0, [1])).toEqual({ ok: false, exception: 1 });
  });

  it('lets the device model set anything, storing negative numbers as two\'s complement', () => {
    const { store } = makeStore();
    store.set('inputRegisters', 0, -50); // −5.0 °C at a scale of 0.1
    expect(store.get('inputRegisters', 0)).toBe(0xffce);
    store.set('discreteInputs', 1, true);
    expect(store.getBit('discreteInputs', 1)).toBe(true);
    store.set('holdingRegisters', 2, 9999); // read-only for the master, not for the device itself
    expect(store.get('holdingRegisters', 2)).toBe(9999);
    expect(store.get('holdingRegisters', 99)).toBe(0);
    expect(() => store.set('holdingRegisters', 99, 1)).toThrow(RangeError);
    expect(() => store.define({ table: 'coils', address: 70000, name: 'x' })).toThrow(RangeError);
  });
});

describe('ModbusSlave', () => {
  const makeSlave = () => {
    const ctx = makeStore();
    return { ...ctx, slave: new ModbusSlave({ unitId: 17, name: 'test device', store: ctx.store }) };
  };

  it('answers every function code against its store', () => {
    const { slave, written } = makeSlave();
    expect(slave.process(buildRequest({ fc: 3, address: 0, quantity: 3 }))).toEqual(hex('03 06 01 2C 01 F4 12 67'));
    expect(slave.process(buildRequest({ fc: 4, address: 0, quantity: 2 }))).toEqual(hex('04 04 00 FD 00 7B'));
    expect(slave.process(buildRequest({ fc: 2, address: 0, quantity: 2 }))).toEqual(hex('02 01 01'));
    expect(slave.process(buildRequest({ fc: 5, address: 1, value: true }))).toEqual(hex('05 00 01 FF 00'));
    expect(slave.process(buildRequest({ fc: 15, address: 2, values: [true, true] }))).toEqual(hex('0F 00 02 00 02'));
    expect(slave.process(buildRequest({ fc: 1, address: 0, quantity: 4 }))).toEqual(hex('01 01 0E')); // coils 1, 2, 3 on
    expect(slave.process(buildRequest({ fc: 6, address: 0, value: 280 }))).toEqual(hex('06 00 00 01 18'));
    expect(slave.process(buildRequest({ fc: 16, address: 0, values: [290, 700] }))).toEqual(hex('10 00 00 00 02'));
    expect(written).toEqual([[0, 280], [0, 290]]);
    expect(slave.counters).toMatchObject({ requests: 8, responses: 8, exceptions: 0, broadcasts: 0 });
    expect(slave.counters.byFunction[3]).toBe(1);
    expect(slave.lastRequest).toEqual(buildRequest({ fc: 16, address: 0, values: [290, 700] }));
    expect(slave.lastResponse).toEqual(hex('10 00 00 00 02'));
  });

  it('answers with the right exception', () => {
    const { slave } = makeSlave();
    expect(slave.process(hex('2B 0E 01 00'))).toEqual(hex('AB 01'));                                   // unknown function
    expect(slave.process(buildRequest({ fc: 3, address: 0, quantity: 126 }))).toEqual(hex('83 03'));   // quantity too large
    expect(slave.process(buildRequest({ fc: 3, address: 0, quantity: 4 }))).toEqual(hex('83 02'));     // hole in the map
    expect(slave.process(buildRequest({ fc: 3, address: 100, quantity: 1 }))).toEqual(hex('83 02'));
    expect(slave.process(hex('05 00 00 00 01'))).toEqual(hex('85 03'));                                // neither FF00 nor 0000
    expect(slave.process(buildRequest({ fc: 6, address: 1, value: 2000 }))).toEqual(hex('86 03'));     // refused by validate()
    expect(slave.process(buildRequest({ fc: 6, address: 2, value: 1 }))).toEqual(hex('86 02'));        // read-only register
    expect(slave.process(buildRequest({ fc: 6, address: 10, value: 9 }))).toEqual(hex('86 04'));       // validate() chose 04
    expect(slave.counters.exceptions).toBe(8);
    expect(slave.counters.responses).toBe(0);
  });

  it('answers exception 01 for functions the device does not implement', () => {
    const { store } = makeStore();
    const drive = new ModbusSlave({ unitId: 3, store, supportedFunctions: [3, 6, 16] });
    expect(drive.process(buildRequest({ fc: 4, address: 0, quantity: 1 }))).toEqual(hex('84 01'));
    expect(drive.process(buildRequest({ fc: 1, address: 0, quantity: 1 }))).toEqual(hex('81 01'));
    expect(drive.process(buildRequest({ fc: 3, address: 0, quantity: 1 }))).toEqual(hex('03 02 01 2C'));
  });

  it('can be forced to report device failure (04) or busy (06)', () => {
    const { slave } = makeSlave();
    slave.forcedException = 4;
    expect(slave.process(buildRequest({ fc: 3, address: 0, quantity: 1 }))).toEqual(hex('83 04'));
    slave.forcedException = 6;
    expect(slave.process(buildRequest({ fc: 6, address: 0, value: 1 }))).toEqual(hex('86 06'));
    expect(slave.store.get('holdingRegisters', 0)).toBe(300); // nothing was written
    slave.forcedException = null;
    expect(slave.process(buildRequest({ fc: 3, address: 0, quantity: 1 }))).toEqual(hex('03 02 01 2C'));
  });

  it('executes broadcast writes and ignores broadcast reads', () => {
    const { slave } = makeSlave();
    slave.process(buildRequest({ fc: 6, address: 0, value: 111 }), { broadcast: true });
    expect(slave.store.get('holdingRegisters', 0)).toBe(111);
    expect(slave.process(buildRequest({ fc: 3, address: 0, quantity: 1 }), { broadcast: true })).toEqual([]);
    expect(slave.counters.broadcasts).toBe(2);
  });
});
