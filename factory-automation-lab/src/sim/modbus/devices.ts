/**
 * Four small device models with realistic Modbus register maps — the kind of data sheet a
 * commissioning engineer gets handed — and just enough process behaviour to make the numbers move:
 *
 *   TemperatureController  TC-100   scaled int16, coils, discrete inputs, range checks (exception 03)
 *   PowerMeter             PM-210   float32 / uint32 over two registers, word order CDAB by default
 *   VariableFrequencyDrive VFD-07   holding registers only at 0x2000 / 0x2100, control and status words
 *   RemoteIo               RIO-8    8 DI, 8 DO, 2 analogue inputs
 *
 * The model names are invented. The register layouts are typical of each device class but do not
 * copy any particular product; the "typical" remarks in the code mark values chosen for realism.
 * Each device owns a `ModbusSlave`; attach it with `bus.attach(device.slave)` and call
 * `device.tick(dtS)` to advance its process.
 */
import { createRng, type Rng } from '../util';
import {
  applyScale, decodeRegisters, encodeRegisters, toReference, WORD_ORDERS, type RegisterType, type WordOrder,
} from './codec';
import { ModbusDataStore } from './datastore';
import { toInt16, toUint16, type ModbusTable } from './pdu';
import { ModbusSlave } from './slave';

/** One line of a device's register documentation. */
export interface RegisterDoc {
  table: ModbusTable;
  /** 0-based protocol address of the first register or bit. */
  address: number;
  /** Reference number as printed in manuals: `40001`, `30001`, `00001`, `10001` … (1-based). */
  reference: string;
  /** Name as an English manual would print it. */
  name: string;
  /** zh-TW name for learners. */
  zh: string;
  /** How to read the value. `bit` for coils and discrete inputs, `bitfield` for a status or control word. */
  type: RegisterType | 'bit' | 'bitfield';
  /** Number of registers (or bits) occupied. */
  length: number;
  /** Byte order of 32-bit values (see `WordOrder`). */
  wordOrder?: WordOrder;
  /** Engineering value = raw value × scale. */
  scale?: number;
  unit?: string;
  access: 'R' | 'RW';
  /** Allowed raw range for writes; values outside are refused with exception 03. */
  min?: number;
  max?: number;
  /** zh-TW remark: bit meanings, limits, traps. */
  note?: string;
}

export type DeviceKind = 'temperature-controller' | 'power-meter' | 'vfd' | 'remote-io';

export interface SimDevice {
  readonly kind: DeviceKind;
  /** Model name (invented). */
  readonly model: string;
  /** zh-TW device class, e.g. `溫度控制器`. */
  readonly zh: string;
  readonly slave: ModbusSlave;
  /** The register documentation ("data sheet"). */
  readonly registers: RegisterDoc[];
  /** Advance the device's process by `dtS` seconds. */
  tick(dtS: number): void;
}

function doc(
  table: ModbusTable, address: number, name: string, zh: string, type: RegisterDoc['type'],
  extra: Partial<Omit<RegisterDoc, 'table' | 'address' | 'reference' | 'name' | 'zh' | 'type'>> = {},
): RegisterDoc {
  const length = extra.length ?? (type === 'int32' || type === 'uint32' || type === 'float32' ? 2 : 1);
  const access = extra.access ?? 'R';
  return { table, address, reference: toReference(table, address), name, zh, type, ...extra, length, access };
}

/**
 * Turn raw values read from a device into the engineering value its documentation describes:
 * `true/false` for a bit, the raw word for a bit field, text for ASCII, otherwise the decoded
 * number times `scale`.
 */
export function decodeByDoc(d: RegisterDoc, raw: ArrayLike<number>): number | string | boolean {
  if (d.type === 'bit') return (raw[0] ?? 0) !== 0;
  if (d.type === 'bitfield') return raw[0] ?? 0;
  const v = decodeRegisters(raw, d.type, d.wordOrder ?? 'ABCD');
  return typeof v === 'number' ? applyScale(v, d.scale ?? 1) : v;
}

/** The current engineering value of a documented point, read straight from the device's store. */
export function readDocValue(device: SimDevice, d: RegisterDoc): number | string | boolean {
  const raw: number[] = [];
  for (let i = 0; i < d.length; i++) raw.push(device.slave.store.get(d.table, d.address + i));
  return decodeByDoc(d, raw);
}

/** Find a documentation line by its English name. */
export function findDoc(device: SimDevice, name: string): RegisterDoc | undefined {
  return device.registers.find((d) => d.name === name);
}

// =============================================================== temperature controller

export interface TemperatureControllerOptions {
  unitId: number;
  name?: string;
  /** Ambient temperature, °C. Default 25. May be negative (a cold store) to show signed values. */
  ambientC?: number;
  /** Initial process temperature, °C. Default: ambient. */
  temperatureC?: number;
  /** Initial setpoint, °C. Default 60. */
  setpointC?: number;
}

/**
 * On/off temperature controller with a heater and a first-order thermal load.
 *
 * | Ref.  | Addr. | Name              | Type      | Scale | Access |
 * |-------|-------|-------------------|-----------|-------|--------|
 * | 30001 | 0     | Process value PV  | int16     | 0.1 °C | R     |
 * | 30002 | 1     | Output MV         | uint16    | 0.1 %  | R     |
 * | 30003 | 2     | Status word       | bit field |        | R     |
 * | 40001 | 0     | Setpoint SV       | int16     | 0.1 °C | RW (0…400.0) |
 * | 40002 | 1     | High alarm limit  | int16     | 0.1 °C | RW (0…500.0) |
 * | 40003 | 2     | Hysteresis        | uint16    | 0.1 °C | RW (0.1…20.0) |
 * | 40101 | 100–102 | Model name      | ASCII ×6  |        | R     |
 * | 00001 | 0     | Run               | bit       |        | RW    |
 * | 10001–10003 | 0–2 | Heater on, high alarm, sensor fault | bit | | R |
 */
export class TemperatureController implements SimDevice {
  readonly kind = 'temperature-controller' as const;
  readonly model = 'TC-100';
  readonly zh = '溫度控制器';
  readonly slave: ModbusSlave;
  readonly registers: RegisterDoc[];
  /** Process temperature, °C. */
  temperatureC: number;
  /** Ambient temperature, °C. */
  ambientC: number;
  /** Temperature rise above ambient with the heater permanently on, K (typical small oven). */
  heaterRiseC = 250;
  /** Thermal time constant, s. */
  timeConstantS = 60;
  /** Simulate a broken sensor: PV reads 32767 and the heater is switched off. */
  sensorFault = false;
  /** Heater output state. */
  heating = false;

  constructor(opts: TemperatureControllerOptions) {
    this.ambientC = opts.ambientC ?? 25;
    this.temperatureC = opts.temperatureC ?? this.ambientC;
    const store = new ModbusDataStore();
    const signedRange = (lo: number, hi: number) => (v: number) => { const s = toInt16(v); return s >= lo && s <= hi; };
    store.defineMany([
      { table: 'inputRegisters', address: 0, name: 'Process value PV', unit: '°C', get: () => (this.sensorFault ? 0x7fff : toUint16(Math.round(this.temperatureC * 10))) },
      { table: 'inputRegisters', address: 1, name: 'Output MV', unit: '%', get: () => (this.heating ? 1000 : 0) },
      { table: 'inputRegisters', address: 2, name: 'Status word', get: () => this.statusWord },
      { table: 'holdingRegisters', address: 0, name: 'Setpoint SV', unit: '°C', initial: Math.round((opts.setpointC ?? 60) * 10), validate: signedRange(0, 4000) },
      { table: 'holdingRegisters', address: 1, name: 'High alarm limit', unit: '°C', initial: 1500, validate: signedRange(0, 5000) },
      { table: 'holdingRegisters', address: 2, name: 'Hysteresis', unit: '°C', initial: 10, validate: (v) => v >= 1 && v <= 200 },
      { table: 'coils', address: 0, name: 'Run', initial: true },
      { table: 'discreteInputs', address: 0, name: 'Heater on', get: () => this.heating },
      { table: 'discreteInputs', address: 1, name: 'High alarm', get: () => this.alarm },
      { table: 'discreteInputs', address: 2, name: 'Sensor fault', get: () => this.sensorFault },
    ]);
    encodeRegisters(this.model, 'ascii').forEach((word, i) => {
      store.define({ table: 'holdingRegisters', address: 100 + i, name: `Model name ${i + 1}`, initial: word, writable: false });
    });
    this.slave = new ModbusSlave({ unitId: opts.unitId, name: opts.name ?? `${this.model} #${opts.unitId}`, store });
    this.registers = [
      doc('inputRegisters', 0, 'Process value PV', '現在溫度 PV', 'int16', { scale: 0.1, unit: '°C', note: '有號數：零下溫度以二補數表示。感測器斷線時讀到 32767 (0x7FFF)。' }),
      doc('inputRegisters', 1, 'Output MV', '輸出量 MV', 'uint16', { scale: 0.1, unit: '%' }),
      doc('inputRegisters', 2, 'Status word', '狀態字', 'bitfield', { note: 'bit0 運轉中、bit1 加熱輸出、bit2 高溫警報、bit3 感測器異常' }),
      doc('holdingRegisters', 0, 'Setpoint SV', '設定溫度 SV', 'int16', { scale: 0.1, unit: '°C', access: 'RW', min: 0, max: 4000, note: '可寫範圍 0.0–400.0 °C，超出範圍回例外碼 03。' }),
      doc('holdingRegisters', 1, 'High alarm limit', '高溫警報值', 'int16', { scale: 0.1, unit: '°C', access: 'RW', min: 0, max: 5000 }),
      doc('holdingRegisters', 2, 'Hysteresis', '遲滯', 'uint16', { scale: 0.1, unit: '°C', access: 'RW', min: 1, max: 200 }),
      doc('holdingRegisters', 100, 'Model name', '機種名稱', 'ascii', { length: 3, note: '每個暫存器放兩個 ASCII 字元，高位元組在前。唯讀，寫入回例外碼 02。' }),
      doc('coils', 0, 'Run', '運轉／停止', 'bit', { access: 'RW', note: '1 = 運轉（允許加熱），0 = 停止。' }),
      doc('discreteInputs', 0, 'Heater on', '加熱輸出', 'bit'),
      doc('discreteInputs', 1, 'High alarm', '高溫警報', 'bit'),
      doc('discreteInputs', 2, 'Sensor fault', '感測器異常', 'bit'),
    ];
  }

  /** Setpoint, °C. */
  get setpointC(): number { return toInt16(this.slave.store.get('holdingRegisters', 0)) / 10; }
  set setpointC(v: number) { this.slave.store.set('holdingRegisters', 0, Math.round(v * 10)); }
  /** High alarm limit, °C. */
  get alarmLimitC(): number { return toInt16(this.slave.store.get('holdingRegisters', 1)) / 10; }
  /** Switching hysteresis, K. */
  get hysteresisC(): number { return this.slave.store.get('holdingRegisters', 2) / 10; }
  /** Run command (coil 00001). */
  get running(): boolean { return this.slave.store.getBit('coils', 0); }
  set running(v: boolean) { this.slave.store.set('coils', 0, v); }
  /** High alarm: PV above the alarm limit. */
  get alarm(): boolean { return !this.sensorFault && this.temperatureC > this.alarmLimitC; }
  /** Status word: bit0 run, bit1 heater, bit2 high alarm, bit3 sensor fault. */
  get statusWord(): number {
    return (this.running ? 1 : 0) | (this.heating ? 2 : 0) | (this.alarm ? 4 : 0) | (this.sensorFault ? 8 : 0);
  }

  tick(dtS: number): void {
    if (!(dtS > 0)) return;
    // On/off control: heat below SV − hysteresis, stop at SV.
    if (!this.running || this.sensorFault) this.heating = false;
    else if (this.temperatureC >= this.setpointC) this.heating = false;
    else if (this.temperatureC <= this.setpointC - this.hysteresisC) this.heating = true;
    // First-order lag towards ambient (+ heater rise): exact solution over the step.
    const target = this.ambientC + (this.heating ? this.heaterRiseC : 0);
    this.temperatureC = target + (this.temperatureC - target) * Math.exp(-dtS / this.timeConstantS);
  }
}

// =============================================================== power meter

export interface PowerMeterOptions {
  unitId: number;
  name?: string;
  /** Byte order of the 32-bit values. Default `CDAB` (low word first), a very common choice among power meters. */
  wordOrder?: WordOrder;
  /** Active power of the connected load, kW. Default 3.3. */
  loadKw?: number;
  /** Nominal line voltage, V. Default 220. */
  voltageV?: number;
  /** Mains frequency, Hz. Default 60. */
  frequencyHz?: number;
  /** Seed for the small measurement fluctuations. Default 7. */
  seed?: number;
}

/**
 * Single-phase power meter. Measurements are IEEE 754 float32 values spread over two registers.
 *
 * | Ref.  | Addr. | Name                | Type    | Unit |
 * |-------|-------|---------------------|---------|------|
 * | 30001 | 0–1   | Voltage             | float32 | V    |
 * | 30003 | 2–3   | Current             | float32 | A    |
 * | 30005 | 4–5   | Active power        | float32 | kW   |
 * | 30007 | 6–7   | Power factor        | float32 |      |
 * | 30009 | 8–9   | Frequency           | float32 | Hz   |
 * | 30011 | 10–11 | Active energy       | uint32  | 0.01 kWh |
 * | 40001 | 0     | Word order setting  | uint16  | 0 ABCD, 1 CDAB, 2 BADC, 3 DCBA (RW) |
 *
 * A master that assumes the wrong word order gets no error — just absurd numbers.
 */
export class PowerMeter implements SimDevice {
  readonly kind = 'power-meter' as const;
  readonly model = 'PM-210';
  readonly zh = '電力錶';
  readonly slave: ModbusSlave;
  /** Active power of the load, kW. Change it to move the readings. */
  loadKw: number;
  /** Power factor of the load. */
  powerFactor = 0.92;
  nominalVoltageV: number;
  nominalFrequencyHz: number;
  /** Present measurements. */
  voltageV: number;
  currentA = 0;
  powerKw = 0;
  frequencyHz: number;
  /** Accumulated active energy, kWh. */
  energyKwh = 0;
  private readonly rng: Rng;

  constructor(opts: PowerMeterOptions) {
    this.loadKw = opts.loadKw ?? 3.3;
    this.nominalVoltageV = opts.voltageV ?? 220;
    this.nominalFrequencyHz = opts.frequencyHz ?? 60;
    this.voltageV = this.nominalVoltageV;
    this.frequencyHz = this.nominalFrequencyHz;
    this.rng = createRng(opts.seed ?? 7);
    const store = new ModbusDataStore();
    const pair = (address: number, name: string, unit: string, type: 'float32' | 'uint32', value: () => number) => {
      for (let i = 0; i < 2; i++) {
        store.define({ table: 'inputRegisters', address: address + i, name: `${name} (${i === 0 ? '1st' : '2nd'} word)`, unit, get: () => encodeRegisters(value(), type, this.wordOrder)[i] });
      }
    };
    pair(0, 'Voltage', 'V', 'float32', () => this.voltageV);
    pair(2, 'Current', 'A', 'float32', () => this.currentA);
    pair(4, 'Active power', 'kW', 'float32', () => this.powerKw);
    pair(6, 'Power factor', '', 'float32', () => this.powerFactor);
    pair(8, 'Frequency', 'Hz', 'float32', () => this.frequencyHz);
    pair(10, 'Active energy', 'kWh', 'uint32', () => Math.floor(this.energyKwh * 100));
    store.define({
      table: 'holdingRegisters', address: 0, name: 'Word order setting', initial: WORD_ORDERS.indexOf(opts.wordOrder ?? 'CDAB'),
      validate: (v) => v >= 0 && v <= 3,
    });
    // Measuring devices commonly allow FC 03 and FC 04 but have no coils or discrete inputs.
    this.slave = new ModbusSlave({ unitId: opts.unitId, name: opts.name ?? `${this.model} #${opts.unitId}`, store, supportedFunctions: [3, 4, 6, 16] });
    this.update(0);
  }

  /** Byte order currently used for the 32-bit values (holding register 40001). */
  get wordOrder(): WordOrder { return WORD_ORDERS[this.slave.store.get('holdingRegisters', 0)] ?? 'ABCD'; }
  set wordOrder(order: WordOrder) { this.slave.store.set('holdingRegisters', 0, WORD_ORDERS.indexOf(order)); }

  /** The documentation reflects the word order currently configured. */
  get registers(): RegisterDoc[] {
    const wordOrder = this.wordOrder;
    const trap = '32 位元的值佔兩個暫存器；必須兩個一起讀，並依照位元組順序組合。';
    return [
      doc('inputRegisters', 0, 'Voltage', '電壓', 'float32', { unit: 'V', wordOrder, note: trap }),
      doc('inputRegisters', 2, 'Current', '電流', 'float32', { unit: 'A', wordOrder }),
      doc('inputRegisters', 4, 'Active power', '有效功率', 'float32', { unit: 'kW', wordOrder }),
      doc('inputRegisters', 6, 'Power factor', '功率因數', 'float32', { wordOrder }),
      doc('inputRegisters', 8, 'Frequency', '頻率', 'float32', { unit: 'Hz', wordOrder }),
      doc('inputRegisters', 10, 'Active energy', '累積電能', 'uint32', { scale: 0.01, unit: 'kWh', wordOrder, note: '無號 32 位元整數，每單位 0.01 kWh。' }),
      doc('holdingRegisters', 0, 'Word order setting', '位元組順序設定', 'uint16', { access: 'RW', min: 0, max: 3, note: '0 = ABCD、1 = CDAB（出廠值）、2 = BADC、3 = DCBA。其他值回例外碼 03。' }),
    ];
  }

  private update(dtS: number): void {
    // Small, slow fluctuations as on a real supply (typical: ±0.5 % voltage, ±0.02 Hz).
    this.voltageV = this.nominalVoltageV * (1 + this.rng.range(-0.005, 0.005));
    this.frequencyHz = this.nominalFrequencyHz + this.rng.range(-0.02, 0.02);
    this.powerKw = Math.max(0, this.loadKw) * (1 + this.rng.range(-0.01, 0.01));
    this.currentA = (this.powerKw * 1000) / (this.voltageV * this.powerFactor);
    this.energyKwh += (this.powerKw * dtS) / 3600;
  }

  tick(dtS: number): void {
    if (dtS > 0) this.update(dtS);
  }
}

// =============================================================== variable frequency drive

/** Control word bits of the drive (holding register 0x2000). */
export const VFD_CONTROL = { RUN: 0x0001, REVERSE: 0x0002, FAULT_RESET: 0x0080 } as const;
/** Status word bits of the drive (holding register 0x2100). */
export const VFD_STATUS = { RUNNING: 0x0001, REVERSE: 0x0002, AT_REFERENCE: 0x0004, FAULT: 0x0008 } as const;
/** Fault codes of the drive (holding register 0x2103). */
export const VFD_FAULT = { NONE: 0, OVERCURRENT: 1, OVERVOLTAGE: 2, COMM_LOSS: 3 } as const;

export interface VfdOptions {
  unitId: number;
  name?: string;
  /** Maximum output frequency, Hz. Default 60. */
  maxFrequencyHz?: number;
  /** Rated motor current, A. Default 7.5 (typical for a 1.5 kW / 220 V motor). */
  ratedCurrentA?: number;
  /**
   * Communication watchdog, s: trip with fault 3 when the drive is running and no request has
   * reached it for this long. 0 disables it (default) — as on most drives until someone enables it.
   */
  commTimeoutS?: number;
}

/**
 * Variable frequency drive controlled through holding registers only (FC 03, 06, 16 — FC 04 is
 * answered with exception 01, a classic surprise).
 *
 * | Ref.  | Addr.  | Name                | Scale    | Access |
 * |-------|--------|---------------------|----------|--------|
 * | 48193 | 0x2000 | Control word        | bit0 run, bit1 reverse, bit7 fault reset | RW |
 * | 48194 | 0x2001 | Frequency reference | 0.01 Hz  | RW (0…max) |
 * | 48195 | 0x2002 | Acceleration time   | 0.1 s    | RW (0.1…600.0) |
 * | 48196 | 0x2003 | Deceleration time   | 0.1 s    | RW (0.1…600.0) |
 * | 48449 | 0x2100 | Status word         | bit0 running, bit1 reverse, bit2 at reference, bit3 fault | R |
 * | 48450 | 0x2101 | Output frequency    | 0.01 Hz  | R |
 * | 48451 | 0x2102 | Output current      | 0.1 A    | R |
 * | 48452 | 0x2103 | Fault code          | 0 none, 1 overcurrent, 2 overvoltage, 3 communication loss | R |
 *
 * Nothing exists between 0x2004 and 0x20FF: reading 0x2000–0x2100 in one block gives exception 02.
 */
export class VariableFrequencyDrive implements SimDevice {
  readonly kind = 'vfd' as const;
  readonly model = 'VFD-07';
  readonly zh = '變頻器';
  readonly slave: ModbusSlave;
  readonly registers: RegisterDoc[];
  readonly maxFrequencyHz: number;
  readonly ratedCurrentA: number;
  commTimeoutS: number;
  /** Present output frequency, Hz (signed: negative while turning in reverse). */
  outputHz = 0;
  /** Mechanical load as a fraction of rated torque, 0…1.5. */
  load = 0.5;
  /** Active fault code (`VFD_FAULT`), 0 when healthy. */
  faultCode = 0;
  private silentS = 0;
  private seenRequests = 0;

  constructor(opts: VfdOptions) {
    this.maxFrequencyHz = opts.maxFrequencyHz ?? 60;
    this.ratedCurrentA = opts.ratedCurrentA ?? 7.5;
    this.commTimeoutS = opts.commTimeoutS ?? 0;
    const maxRaw = Math.round(this.maxFrequencyHz * 100);
    const known = VFD_CONTROL.RUN | VFD_CONTROL.REVERSE | VFD_CONTROL.FAULT_RESET;
    const store = new ModbusDataStore();
    store.defineMany([
      {
        table: 'holdingRegisters', address: 0x2000, name: 'Control word', initial: 0,
        validate: (v) => (v & ~known) === 0,
        onWrite: (v) => {
          if (v & VFD_CONTROL.FAULT_RESET) {
            this.faultCode = VFD_FAULT.NONE;
            // The reset bit clears itself; a run command given together with it is ignored for safety.
            store.set('holdingRegisters', 0x2000, 0);
          }
        },
      },
      { table: 'holdingRegisters', address: 0x2001, name: 'Frequency reference', unit: 'Hz', initial: 0, validate: (v) => v <= maxRaw },
      { table: 'holdingRegisters', address: 0x2002, name: 'Acceleration time', unit: 's', initial: 50, validate: (v) => v >= 1 && v <= 6000 },
      { table: 'holdingRegisters', address: 0x2003, name: 'Deceleration time', unit: 's', initial: 50, validate: (v) => v >= 1 && v <= 6000 },
      { table: 'holdingRegisters', address: 0x2100, name: 'Status word', writable: false, get: () => this.statusWord },
      { table: 'holdingRegisters', address: 0x2101, name: 'Output frequency', unit: 'Hz', writable: false, get: () => Math.round(Math.abs(this.outputHz) * 100) },
      { table: 'holdingRegisters', address: 0x2102, name: 'Output current', unit: 'A', writable: false, get: () => Math.round(this.outputCurrentA * 10) },
      { table: 'holdingRegisters', address: 0x2103, name: 'Fault code', writable: false, get: () => this.faultCode },
    ]);
    this.slave = new ModbusSlave({ unitId: opts.unitId, name: opts.name ?? `${this.model} #${opts.unitId}`, store, supportedFunctions: [3, 6, 16] });
    this.registers = [
      doc('holdingRegisters', 0x2000, 'Control word', '控制字', 'bitfield', { access: 'RW', note: 'bit0 運轉、bit1 反轉、bit7 故障復歸（寫 1 後自動清除）。其他位元必須為 0，否則回例外碼 03。' }),
      doc('holdingRegisters', 0x2001, 'Frequency reference', '頻率命令', 'uint16', { scale: 0.01, unit: 'Hz', access: 'RW', min: 0, max: maxRaw, note: `0–${this.maxFrequencyHz.toFixed(2)} Hz，超過上限回例外碼 03。` }),
      doc('holdingRegisters', 0x2002, 'Acceleration time', '加速時間', 'uint16', { scale: 0.1, unit: 's', access: 'RW', min: 1, max: 6000, note: '從 0 加速到最高頻率所需的時間。' }),
      doc('holdingRegisters', 0x2003, 'Deceleration time', '減速時間', 'uint16', { scale: 0.1, unit: 's', access: 'RW', min: 1, max: 6000 }),
      doc('holdingRegisters', 0x2100, 'Status word', '狀態字', 'bitfield', { note: 'bit0 運轉中、bit1 反轉、bit2 已到達命令頻率、bit3 故障' }),
      doc('holdingRegisters', 0x2101, 'Output frequency', '輸出頻率', 'uint16', { scale: 0.01, unit: 'Hz' }),
      doc('holdingRegisters', 0x2102, 'Output current', '輸出電流', 'uint16', { scale: 0.1, unit: 'A' }),
      doc('holdingRegisters', 0x2103, 'Fault code', '故障碼', 'uint16', { note: '0 無故障、1 過電流、2 過電壓、3 通訊中斷' }),
    ];
  }

  private get controlWord(): number { return this.slave.store.get('holdingRegisters', 0x2000); }
  /** Frequency reference, Hz. */
  get referenceHz(): number { return this.slave.store.get('holdingRegisters', 0x2001) / 100; }
  /** Run command present and no fault. */
  get running(): boolean { return this.faultCode === 0 && (this.controlWord & VFD_CONTROL.RUN) !== 0; }
  /** Output current, A: magnetising current plus a share that grows with load and speed. */
  get outputCurrentA(): number {
    const speed = Math.abs(this.outputHz) / this.maxFrequencyHz;
    return speed < 1e-6 ? 0 : this.ratedCurrentA * (0.3 + 0.7 * this.load * Math.min(1, speed + 0.2));
  }
  get statusWord(): number {
    const target = this.targetHz;
    return (Math.abs(this.outputHz) > 1e-9 || this.running ? VFD_STATUS.RUNNING : 0)
      | (this.outputHz < 0 ? VFD_STATUS.REVERSE : 0)
      | (this.running && Math.abs(this.outputHz - target) < 0.005 ? VFD_STATUS.AT_REFERENCE : 0)
      | (this.faultCode ? VFD_STATUS.FAULT : 0);
  }
  private get targetHz(): number {
    if (!this.running) return 0;
    return (this.controlWord & VFD_CONTROL.REVERSE ? -1 : 1) * this.referenceHz;
  }

  /** Inject a fault: the output is switched off at once and the motor coasts to a stop. */
  trip(code: number): void {
    this.faultCode = code;
    this.outputHz = 0;
  }

  tick(dtS: number): void {
    if (!(dtS > 0)) return;
    // Communication watchdog.
    const requests = this.slave.counters.requests;
    if (requests !== this.seenRequests) { this.seenRequests = requests; this.silentS = 0; } else this.silentS += dtS;
    if (this.commTimeoutS > 0 && this.running && this.silentS >= this.commTimeoutS) this.trip(VFD_FAULT.COMM_LOSS);
    // Ramp towards the target.
    const target = this.targetHz;
    const accel = this.maxFrequencyHz / (this.slave.store.get('holdingRegisters', 0x2002) / 10);
    const decel = this.maxFrequencyHz / (this.slave.store.get('holdingRegisters', 0x2003) / 10);
    const speedingUp = Math.abs(target) > Math.abs(this.outputHz) && Math.sign(target) === Math.sign(this.outputHz || target);
    const step = (speedingUp ? accel : decel) * dtS;
    const diff = target - this.outputHz;
    this.outputHz = Math.abs(diff) <= step ? target : this.outputHz + Math.sign(diff) * step;
  }
}

// =============================================================== remote I/O

export interface RemoteIoOptions {
  unitId: number;
  name?: string;
}

/**
 * Remote I/O module: 8 digital inputs, 8 digital outputs, 2 analogue inputs (4–20 mA).
 *
 * | Ref.        | Addr. | Name              | Access |
 * |-------------|-------|-------------------|--------|
 * | 00001–00008 | 0–7   | Digital outputs   | RW (FC 01, 05, 15) |
 * | 10001–10008 | 0–7   | Digital inputs    | R (FC 02) |
 * | 30001–30002 | 0–1   | Analogue inputs, µA (4000…20000) | R (FC 04) |
 *
 * There are no holding registers: FC 03, 06 and 16 are answered with exception 01.
 */
export class RemoteIo implements SimDevice {
  readonly kind = 'remote-io' as const;
  readonly model = 'RIO-8';
  readonly zh = '遠端 I/O 模組';
  readonly slave: ModbusSlave;
  readonly registers: RegisterDoc[];
  /** Field-side state of the 8 digital inputs. */
  readonly inputs: boolean[] = new Array<boolean>(8).fill(false);
  /** Loop current at the 2 analogue inputs, mA. */
  readonly analogMa: number[] = [4, 4];

  constructor(opts: RemoteIoOptions) {
    const store = new ModbusDataStore();
    for (let i = 0; i < 8; i++) {
      store.define({ table: 'coils', address: i, name: `DO${i}` });
      store.define({ table: 'discreteInputs', address: i, name: `DI${i}`, get: () => this.inputs[i] });
    }
    for (let i = 0; i < 2; i++) {
      // An open loop reads 0 µA; anything above 20 mA is clipped at 22 mA (typical input range).
      store.define({ table: 'inputRegisters', address: i, name: `AI${i}`, unit: 'µA', get: () => Math.round(Math.max(0, Math.min(22, this.analogMa[i])) * 1000) });
    }
    this.slave = new ModbusSlave({ unitId: opts.unitId, name: opts.name ?? `${this.model} #${opts.unitId}`, store, supportedFunctions: [1, 2, 4, 5, 15] });
    this.registers = [
      doc('coils', 0, 'Digital outputs DO0–DO7', '數位輸出 DO0–DO7', 'bit', { length: 8, access: 'RW', note: '每個線圈一個輸出點；FC 15 可一次寫入多點。' }),
      doc('discreteInputs', 0, 'Digital inputs DI0–DI7', '數位輸入 DI0–DI7', 'bit', { length: 8 }),
      doc('inputRegisters', 0, 'Analogue input AI0', '類比輸入 AI0', 'uint16', { scale: 0.001, unit: 'mA', note: '原始值的單位是 µA：4000 = 4 mA、20000 = 20 mA。低於 3600 通常代表斷線。' }),
      doc('inputRegisters', 1, 'Analogue input AI1', '類比輸入 AI1', 'uint16', { scale: 0.001, unit: 'mA' }),
    ];
  }

  /** State of the 8 digital outputs as the master last wrote them. */
  get outputs(): boolean[] {
    return Array.from({ length: 8 }, (_, i) => this.slave.store.getBit('coils', i));
  }

  /** Set a field input (a push button, a limit switch). */
  setInput(index: number, on: boolean): void {
    if (index >= 0 && index < 8) this.inputs[index] = on;
  }

  /** Set the loop current of an analogue input, mA. */
  setAnalog(index: number, milliAmps: number): void {
    if (index >= 0 && index < 2) this.analogMa[index] = milliAmps;
  }

  /** The module has no dynamics of its own. */
  tick(_dtS: number): void { /* nothing to do */ }
}
