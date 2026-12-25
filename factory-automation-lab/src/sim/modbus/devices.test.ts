import { describe, it, expect } from 'vitest';
import { parseHexBytes } from '../util';
import { decodeRegisters, parseReference } from './codec';
import {
  PowerMeter, RemoteIo, TemperatureController, VariableFrequencyDrive, VFD_CONTROL, VFD_FAULT, VFD_STATUS,
  decodeByDoc, findDoc, readDocValue, type SimDevice,
} from './devices';
import { buildRequest, parseResponse, type ModbusRequest } from './pdu';

const hex = (text: string): number[] => parseHexBytes(text)!;

/** Send a request straight to the device's slave and return the response PDU. */
const ask = (dev: SimDevice, req: ModbusRequest): number[] => dev.slave.process(buildRequest(req));
/** Read registers and return their values (throws when the device answers with an exception). */
function regs(dev: SimDevice, fc: 3 | 4, address: number, quantity: number): number[] {
  const res = parseResponse(ask(dev, { fc, address, quantity }));
  if (!res.ok || res.response.kind !== 'registers') throw new Error('no register response');
  return res.response.values;
}

describe('documentation of every device', () => {
  const devices: SimDevice[] = [
    new TemperatureController({ unitId: 1 }), new PowerMeter({ unitId: 2 }), new VariableFrequencyDrive({ unitId: 3 }), new RemoteIo({ unitId: 4 }),
  ];

  it('is consistent with the data store', () => {
    for (const dev of devices) {
      expect(dev.registers.length).toBeGreaterThan(3);
      for (const d of dev.registers) {
        // The printed reference number leads back to the same table and 0-based address …
        expect(parseReference(d.reference)).toMatchObject({ table: d.table, address: d.address });
        // … and every documented register or bit really exists in the device.
        for (let i = 0; i < d.length; i++) expect(dev.slave.store.has(d.table, d.address + i)).toBe(true);
        expect(d.zh.length).toBeGreaterThan(0);
      }
      expect(dev.slave.name).toContain(dev.model);
    }
  });

  it('uses the reference numbers a manual would print', () => {
    const [tc, pm, vfd, rio] = devices;
    expect(findDoc(tc, 'Process value PV')!.reference).toBe('30001');
    expect(findDoc(tc, 'Setpoint SV')!.reference).toBe('40001');
    expect(findDoc(tc, 'Model name')!.reference).toBe('40101');
    expect(findDoc(tc, 'Run')!.reference).toBe('00001');
    expect(findDoc(tc, 'High alarm')!.reference).toBe('10002');
    expect(findDoc(pm, 'Active power')!.reference).toBe('30005');
    expect(findDoc(vfd, 'Control word')!.reference).toBe('48193');   // 0x2000 + 1
    expect(findDoc(vfd, 'Status word')!.reference).toBe('48449');    // 0x2100 + 1
    expect(findDoc(rio, 'Analogue input AI1')!.reference).toBe('30002');
    expect(findDoc(rio, 'nope')).toBeUndefined();
  });
});

describe('TemperatureController', () => {
  it('reports PV as a scaled, signed 16-bit value', () => {
    const tc = new TemperatureController({ unitId: 1, ambientC: 25 });
    expect(ask(tc, { fc: 4, address: 0, quantity: 1 })).toEqual(hex('04 02 00 FA')); // 250 → 25.0 °C
    const cold = new TemperatureController({ unitId: 1, ambientC: -20 });
    cold.running = false;
    cold.tick(1);
    expect(ask(cold, { fc: 4, address: 0, quantity: 1 })).toEqual(hex('04 02 FF 38')); // −200 → −20.0 °C
    expect(readDocValue(cold, findDoc(cold, 'Process value PV')!)).toBe(-20);
    expect(decodeByDoc(findDoc(cold, 'Process value PV')!, [0xff38])).toBe(-20);
  });

  it('heats towards the setpoint and then switches around it', () => {
    const tc = new TemperatureController({ unitId: 1, ambientC: 25, setpointC: 60 });
    tc.tick(1);
    // Heater on: the temperature heads for 25 + 250 = 275 °C with a 60 s time constant.
    // After 1 s: 275 − 250 · e^(−1/60) = 29.13 °C.
    expect(tc.heating).toBe(true);
    expect(tc.temperatureC).toBeCloseTo(29.132, 2);
    expect(regs(tc, 4, 0, 3)).toEqual([291, 1000, 0b0011]); // PV 29.1 °C, MV 100.0 %, status: run + heater
    expect(ask(tc, { fc: 2, address: 0, quantity: 3 })).toEqual(hex('02 01 01')); // heater on, no alarm, no fault
    for (let i = 0; i < 1200; i++) tc.tick(0.5);
    expect(tc.temperatureC).toBeGreaterThan(58.5);  // setpoint − hysteresis (1.0 K) − a little undershoot
    expect(tc.temperatureC).toBeLessThan(61);
  });

  it('accepts setpoints in range and refuses the rest with exception 03', () => {
    const tc = new TemperatureController({ unitId: 1 });
    expect(ask(tc, { fc: 6, address: 0, value: 855 })).toEqual(hex('06 00 00 03 57'));
    expect(tc.setpointC).toBe(85.5);
    expect(ask(tc, { fc: 6, address: 0, value: 4000 })).toEqual(hex('06 00 00 0F A0'));
    expect(ask(tc, { fc: 6, address: 0, value: 4001 })).toEqual(hex('86 03'));
    expect(ask(tc, { fc: 6, address: 0, value: -1 })).toEqual(hex('86 03'));     // 0xFFFF is −0.1 °C: below the range
    expect(ask(tc, { fc: 16, address: 0, values: [500, 9999] })).toEqual(hex('90 03')); // second value out of range …
    expect(tc.setpointC).toBe(400);                                                      // … so the first was not written either
    expect(ask(tc, { fc: 16, address: 0, values: [500, 1200, 20] })).toEqual(hex('10 00 00 00 03'));
    expect([tc.setpointC, tc.alarmLimitC, tc.hysteresisC]).toEqual([50, 120, 2]);
    expect(ask(tc, { fc: 6, address: 2, value: 0 })).toEqual(hex('86 03'));      // hysteresis must be at least 0.1 K
  });

  it('has a hole in the register map and a read-only model name', () => {
    const tc = new TemperatureController({ unitId: 1 });
    expect(ask(tc, { fc: 3, address: 0, quantity: 3 })).toEqual(hex('03 06 02 58 05 DC 00 0A')); // 60.0 °C, 150.0 °C, 1.0 K
    expect(ask(tc, { fc: 3, address: 0, quantity: 4 })).toEqual(hex('83 02'));   // 40004 does not exist
    expect(ask(tc, { fc: 3, address: 100, quantity: 3 })).toEqual(hex('03 06 54 43 2D 31 30 30')); // "TC-100"
    expect(readDocValue(tc, findDoc(tc, 'Model name')!)).toBe('TC-100');
    expect(ask(tc, { fc: 6, address: 100, value: 0x4142 })).toEqual(hex('86 02'));
    expect(ask(tc, { fc: 4, address: 3, quantity: 1 })).toEqual(hex('84 02'));
  });

  it('stops heating when the run coil is switched off', () => {
    const tc = new TemperatureController({ unitId: 1 });
    tc.tick(1);
    expect(tc.heating).toBe(true);
    expect(ask(tc, { fc: 5, address: 0, value: false })).toEqual(hex('05 00 00 00 00'));
    tc.tick(1);
    expect(tc.heating).toBe(false);
    expect(ask(tc, { fc: 1, address: 0, quantity: 1 })).toEqual(hex('01 01 00'));
    expect(regs(tc, 4, 2, 1)).toEqual([0]);
  });

  it('raises the high alarm and reports a broken sensor', () => {
    const tc = new TemperatureController({ unitId: 1, temperatureC: 160 });
    expect(tc.alarm).toBe(true);
    expect(ask(tc, { fc: 2, address: 0, quantity: 3 })).toEqual(hex('02 01 02'));
    expect(tc.statusWord & 0b0100).toBe(0b0100);
    tc.sensorFault = true;
    tc.tick(1);
    expect(regs(tc, 4, 0, 1)).toEqual([0x7fff]);
    expect(tc.heating).toBe(false);
    expect(ask(tc, { fc: 2, address: 0, quantity: 3 })).toEqual(hex('02 01 04'));
  });
});

describe('PowerMeter', () => {
  it('delivers float32 values with the low word first (CDAB) by default', () => {
    const pm = new PowerMeter({ unitId: 2 });
    const raw = regs(pm, 4, 0, 2);
    const volts = decodeRegisters(raw, 'float32', 'CDAB') as number;
    expect(volts).toBeGreaterThan(218.8); // 220 V ± 0.5 %
    expect(volts).toBeLessThan(221.2);
    expect(volts).toBeCloseTo(pm.voltageV, 3);
    // The same registers read as ABCD: no error, just nonsense.
    const wrong = decodeRegisters(raw, 'float32', 'ABCD') as number;
    expect(Math.abs(wrong - 220)).toBeGreaterThan(100);
    expect(readDocValue(pm, findDoc(pm, 'Voltage')!)).toBeCloseTo(pm.voltageV, 3);
    expect(findDoc(pm, 'Voltage')!.wordOrder).toBe('CDAB');
  });

  it('measures a plausible load: I = P / (U · cos φ)', () => {
    const pm = new PowerMeter({ unitId: 2, loadKw: 3.3 });
    const [u, i, p, pf, f] = [0, 2, 4, 6, 8].map((a) => decodeRegisters(regs(pm, 4, a, 2), 'float32', 'CDAB') as number);
    expect(p).toBeGreaterThan(3.26);
    expect(p).toBeLessThan(3.34);
    expect(pf).toBeCloseTo(0.92, 5);
    expect(i).toBeCloseTo((p * 1000) / (u * pf), 2); // about 16.3 A
    expect(f).toBeGreaterThan(59.97);
    expect(f).toBeLessThan(60.03);
    // All ten registers in one request give the same picture.
    expect(decodeRegisters(regs(pm, 4, 0, 10).slice(4, 6), 'float32', 'CDAB')).toBeCloseTo(p, 5);
  });

  it('counts energy as an unsigned 32-bit integer in 0.01 kWh', () => {
    const pm = new PowerMeter({ unitId: 2, loadKw: 3.3 });
    for (let i = 0; i < 3600; i++) pm.tick(1); // one hour at about 3.3 kW
    expect(pm.energyKwh).toBeGreaterThan(3.27);
    expect(pm.energyKwh).toBeLessThan(3.33);
    const counts = decodeRegisters(regs(pm, 4, 10, 2), 'uint32', 'CDAB') as number;
    expect(counts).toBe(Math.floor(pm.energyKwh * 100));
    expect(readDocValue(pm, findDoc(pm, 'Active energy')!)).toBeCloseTo(counts / 100, 6);
    pm.loadKw = 0;
    const before = pm.energyKwh;
    pm.tick(100);
    expect(pm.energyKwh).toBe(before);
  });

  it('lets the master change the word order, within 0…3', () => {
    const pm = new PowerMeter({ unitId: 2 });
    expect(regs(pm, 3, 0, 1)).toEqual([1]); // CDAB
    expect(ask(pm, { fc: 6, address: 0, value: 0 })).toEqual(hex('06 00 00 00 00'));
    expect(pm.wordOrder).toBe('ABCD');
    expect(findDoc(pm, 'Voltage')!.wordOrder).toBe('ABCD');
    expect(decodeRegisters(regs(pm, 4, 0, 2), 'float32', 'ABCD')).toBeCloseTo(pm.voltageV, 3);
    expect(ask(pm, { fc: 6, address: 0, value: 4 })).toEqual(hex('86 03'));
    for (const order of ['ABCD', 'CDAB', 'BADC', 'DCBA'] as const) {
      const m = new PowerMeter({ unitId: 2, wordOrder: order });
      expect(decodeRegisters(regs(m, 4, 4, 2), 'float32', order)).toBeCloseTo(m.powerKw, 4);
    }
  });

  it('has no coils, and its measurements are not in the holding registers', () => {
    const pm = new PowerMeter({ unitId: 2 });
    expect(ask(pm, { fc: 1, address: 0, quantity: 1 })).toEqual(hex('81 01'));
    expect(ask(pm, { fc: 5, address: 0, value: true })).toEqual(hex('85 01'));
    expect(ask(pm, { fc: 3, address: 2, quantity: 2 })).toEqual(hex('83 02'));
    expect(ask(pm, { fc: 4, address: 0, quantity: 13 })).toEqual(hex('84 02')); // only 12 input registers exist
  });

  it('is reproducible', () => {
    const a = new PowerMeter({ unitId: 2 }), b = new PowerMeter({ unitId: 2 });
    for (let i = 0; i < 10; i++) { a.tick(1); b.tick(1); }
    expect(a.voltageV).toBe(b.voltageV);
    expect(new PowerMeter({ unitId: 2, seed: 99 }).voltageV).not.toBe(new PowerMeter({ unitId: 2 }).voltageV);
  });
});

describe('VariableFrequencyDrive', () => {
  const start = (vfd: VariableFrequencyDrive, hz: number, control: number = VFD_CONTROL.RUN) => {
    expect(ask(vfd, { fc: 6, address: 0x2001, value: Math.round(hz * 100) })[0]).toBe(6);
    expect(ask(vfd, { fc: 6, address: 0x2000, value: control })[0]).toBe(6);
  };

  it('only has holding registers', () => {
    const vfd = new VariableFrequencyDrive({ unitId: 3 });
    expect(ask(vfd, { fc: 4, address: 0x2100, quantity: 1 })).toEqual(hex('84 01'));
    expect(ask(vfd, { fc: 1, address: 0, quantity: 1 })).toEqual(hex('81 01'));
    expect(ask(vfd, { fc: 3, address: 0x2000, quantity: 4 })).toEqual(hex('03 08 00 00 00 00 00 32 00 32')); // stopped, 0 Hz, 5.0 s, 5.0 s
    expect(ask(vfd, { fc: 3, address: 0x2000, quantity: 5 })).toEqual(hex('83 02')); // 0x2004 does not exist
    expect(ask(vfd, { fc: 3, address: 0, quantity: 1 })).toEqual(hex('83 02'));      // 40001 neither
  });

  it('ramps to the reference with the configured acceleration', () => {
    const vfd = new VariableFrequencyDrive({ unitId: 3 });
    start(vfd, 50);
    vfd.tick(1); // 60 Hz in 5.0 s → 12 Hz per second
    expect(vfd.outputHz).toBeCloseTo(12, 9);
    // Current at 20 % speed and half load: 7.5 A × (0.3 + 0.7 × 0.5 × (0.2 + 0.2)) = 3.3 A.
    expect(regs(vfd, 3, 0x2100, 4)).toEqual([VFD_STATUS.RUNNING, 1200, 33, 0]); // 12.00 Hz, 3.3 A, no fault
    for (let i = 0; i < 40; i++) vfd.tick(0.1);
    expect(vfd.outputHz).toBe(50);
    // At speed with half load: 7.5 A × (0.3 + 0.7 × 0.5) = 4.875 A → 49 in units of 0.1 A.
    expect(regs(vfd, 3, 0x2100, 4)).toEqual([VFD_STATUS.RUNNING | VFD_STATUS.AT_REFERENCE, 5000, 49, 0]);
    expect(readDocValue(vfd, findDoc(vfd, 'Output frequency')!)).toBe(50);
  });

  it('decelerates to a stop and reverses through zero', () => {
    const vfd = new VariableFrequencyDrive({ unitId: 3 });
    ask(vfd, { fc: 16, address: 0x2002, values: [10, 20] }); // accelerate in 1.0 s, decelerate in 2.0 s
    start(vfd, 30);
    for (let i = 0; i < 10; i++) vfd.tick(0.1);
    expect(vfd.outputHz).toBeCloseTo(30, 9);
    start(vfd, 30, VFD_CONTROL.RUN | VFD_CONTROL.REVERSE);
    vfd.tick(0.5); // decelerating at 30 Hz/s: 15 Hz left, still forward
    expect(vfd.outputHz).toBeCloseTo(15, 9);
    expect(vfd.statusWord & VFD_STATUS.REVERSE).toBe(0);
    for (let i = 0; i < 20; i++) vfd.tick(0.1);
    expect(vfd.outputHz).toBeCloseTo(-30, 9);
    expect(regs(vfd, 3, 0x2100, 2)).toEqual([VFD_STATUS.RUNNING | VFD_STATUS.REVERSE | VFD_STATUS.AT_REFERENCE, 3000]);
    ask(vfd, { fc: 6, address: 0x2000, value: 0 });
    vfd.tick(0.5);
    expect(vfd.outputHz).toBeCloseTo(-15, 9);
    expect(vfd.statusWord & VFD_STATUS.RUNNING).toBe(VFD_STATUS.RUNNING); // still turning
    vfd.tick(1);
    expect(vfd.outputHz).toBe(0);
    expect(vfd.statusWord).toBe(0);
  });

  it('checks what is written', () => {
    const vfd = new VariableFrequencyDrive({ unitId: 3 });
    expect(ask(vfd, { fc: 6, address: 0x2001, value: 6000 })).toEqual(hex('06 20 01 17 70'));
    expect(ask(vfd, { fc: 6, address: 0x2001, value: 6001 })).toEqual(hex('86 03')); // above 60.00 Hz
    expect(ask(vfd, { fc: 6, address: 0x2000, value: 0x0004 })).toEqual(hex('86 03')); // undefined control bit
    expect(ask(vfd, { fc: 6, address: 0x2002, value: 0 })).toEqual(hex('86 03'));
    expect(ask(vfd, { fc: 6, address: 0x2100, value: 1 })).toEqual(hex('86 02')); // the status word is read-only
    expect(new VariableFrequencyDrive({ unitId: 3, maxFrequencyHz: 50 }).registers[1].max).toBe(5000);
  });

  it('trips, stays tripped and is reset through the control word', () => {
    const vfd = new VariableFrequencyDrive({ unitId: 3 });
    start(vfd, 40);
    for (let i = 0; i < 50; i++) vfd.tick(0.1);
    vfd.trip(VFD_FAULT.OVERCURRENT);
    expect(vfd.running).toBe(false);
    expect(regs(vfd, 3, 0x2100, 4)).toEqual([VFD_STATUS.FAULT, 0, 0, 1]);
    vfd.tick(1);
    expect(vfd.outputHz).toBe(0); // the run bit is still set, but the fault keeps the drive off
    expect(ask(vfd, { fc: 6, address: 0x2000, value: VFD_CONTROL.FAULT_RESET | VFD_CONTROL.RUN })).toEqual(hex('06 20 00 00 81'));
    expect(vfd.faultCode).toBe(0);
    expect(regs(vfd, 3, 0x2000, 1)).toEqual([0]); // reset clears the whole control word: a new run command is needed
    vfd.tick(1);
    expect(vfd.outputHz).toBe(0);
    start(vfd, 40);
    vfd.tick(1);
    expect(vfd.outputHz).toBeCloseTo(12, 9);
  });

  it('can watch the communication and trip when the master falls silent', () => {
    const vfd = new VariableFrequencyDrive({ unitId: 3, commTimeoutS: 2 });
    start(vfd, 20);
    for (let i = 0; i < 15; i++) { vfd.tick(0.1); regs(vfd, 3, 0x2100, 1); } // polled all the time: fine
    expect(vfd.faultCode).toBe(0);
    for (let i = 0; i < 25; i++) vfd.tick(0.1); // 2.5 s without a single request
    expect(vfd.faultCode).toBe(VFD_FAULT.COMM_LOSS);
    expect(vfd.outputHz).toBe(0);
    const unwatched = new VariableFrequencyDrive({ unitId: 3 });
    start(unwatched, 20);
    for (let i = 0; i < 100; i++) unwatched.tick(0.1);
    expect(unwatched.faultCode).toBe(0);
  });
});

describe('RemoteIo', () => {
  it('maps inputs, outputs and analogue values', () => {
    const rio = new RemoteIo({ unitId: 4 });
    rio.setInput(0, true);
    rio.setInput(3, true);
    expect(ask(rio, { fc: 2, address: 0, quantity: 8 })).toEqual(hex('02 01 09'));
    expect(ask(rio, { fc: 15, address: 0, values: [true, false, true, true] })).toEqual(hex('0F 00 00 00 04'));
    expect(ask(rio, { fc: 5, address: 7, value: true })).toEqual(hex('05 00 07 FF 00'));
    expect(rio.outputs).toEqual([true, false, true, true, false, false, false, true]);
    expect(ask(rio, { fc: 1, address: 0, quantity: 8 })).toEqual(hex('01 01 8D'));
    rio.setAnalog(0, 12);
    rio.setAnalog(1, 25);   // above the range: clipped at 22 mA
    expect(ask(rio, { fc: 4, address: 0, quantity: 2 })).toEqual(hex('04 04 2E E0 55 F0')); // 12000 µA, 22000 µA
    expect(readDocValue(rio, findDoc(rio, 'Analogue input AI0')!)).toBe(12);
    rio.setAnalog(0, 0);    // broken loop
    expect(regs(rio, 4, 0, 1)).toEqual([0]);
    rio.tick(1);
  });

  it('answers what it does not have with exceptions', () => {
    const rio = new RemoteIo({ unitId: 4 });
    expect(ask(rio, { fc: 3, address: 0, quantity: 1 })).toEqual(hex('83 01'));
    expect(ask(rio, { fc: 6, address: 0, value: 1 })).toEqual(hex('86 01'));
    expect(ask(rio, { fc: 1, address: 0, quantity: 9 })).toEqual(hex('81 02'));
    expect(ask(rio, { fc: 4, address: 2, quantity: 1 })).toEqual(hex('84 02'));
    expect(ask(rio, { fc: 5, address: 8, value: true })).toEqual(hex('85 02'));
  });
});

describe('decodeByDoc', () => {
  it('handles bits and bit fields', () => {
    const tc = new TemperatureController({ unitId: 1 });
    expect(decodeByDoc(findDoc(tc, 'Run')!, [1])).toBe(true);
    expect(decodeByDoc(findDoc(tc, 'Run')!, [0])).toBe(false);
    expect(decodeByDoc(findDoc(tc, 'Status word')!, [0b1010])).toBe(0b1010);
    expect(decodeByDoc(findDoc(tc, 'Setpoint SV')!, [855])).toBe(85.5);
  });
});
