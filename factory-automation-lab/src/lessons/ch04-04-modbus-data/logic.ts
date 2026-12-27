/**
 * DOM-free logic of the lesson "Interpreting Modbus data": the devices on the demo bus, decoding
 * with a chosen type / word order / scale, the diagnosis of a wrong reading, and tag definitions.
 */
import type { UartConfig } from '@/sim/serial';
import {
  ModbusDataStore, ModbusSlave, PowerMeter, RtuBus, TemperatureController, VFD_CONTROL, VFD_STATUS,
  VariableFrequencyDrive, applyScale, buildRequest, decodeRegisters, registerCount,
  type RegisterDoc, type RegisterType, type RtuTransaction, type WordOrder,
} from '@/sim/modbus';
import { createRng } from '@/sim/util';

/** Serial settings of the demo bus: 19200 8E1. */
export const BUS_CONFIG: UartConfig = { baud: 19200, dataBits: 8, parity: 'E', stopBits: 1 };
export const TIMEOUT_MS = 300;

// ------------------------------------------------------------------ devices

/** One line of PM1's block of scaled 16-bit integers (holding registers). */
export interface IntPoint { reference: string; address: number; zh: string; scale: number; unit: string; digits: number }

export const INT_POINTS: IntPoint[] = [
  { reference: '40011', address: 10, zh: '電壓', scale: 0.1, unit: 'V', digits: 1 },
  { reference: '40012', address: 11, zh: '電流', scale: 0.01, unit: 'A', digits: 2 },
  { reference: '40013', address: 12, zh: '有效功率', scale: 0.01, unit: 'kW', digits: 2 },
  { reference: '40014', address: 13, zh: '功率因數', scale: 0.01, unit: '', digits: 2 },
  { reference: '40015', address: 14, zh: '頻率', scale: 0.1, unit: 'Hz', digits: 1 },
  { reference: '40016', address: 15, zh: '視在功率', scale: 0.01, unit: 'kVA', digits: 2 },
];

/** Many meters repeat their readings as scaled integers; the toolkit's PM1 model has floats only. */
export function addIntegerBlock(pm: PowerMeter): void {
  const get = [
    () => pm.voltageV, () => pm.currentA, () => pm.powerKw,
    () => pm.powerFactor, () => pm.frequencyHz, () => pm.powerKw / pm.powerFactor,
  ];
  INT_POINTS.forEach((p, i) => pm.slave.store.define({
    table: 'holdingRegisters', address: p.address, name: p.zh, unit: p.unit, get: () => Math.round(get[i]() / p.scale),
  }));
}

/** Freezer thermometer, unit 4: a single int16 × 0.1 °C input register. */
export function createFreezer(temperatureC = -5): ModbusSlave {
  const store = new ModbusDataStore().define({
    table: 'inputRegisters', address: 0, name: '冷凍庫溫度', unit: '°C', get: () => Math.round(temperatureC * 10) & 0xffff,
  });
  return new ModbusSlave({ unitId: 4, name: '冷凍庫溫度計', store, supportedFunctions: [3, 4] });
}

export interface Plant {
  tc: TemperatureController; pm: PowerMeter; vfd: VariableFrequencyDrive; bus: RtuBus;
  /** Advance all devices. The meter takes a new measurement at every call, so call this once a second. */
  tick(dtS: number): void;
}

export function createPlant(): Plant {
  // TC1 is stopped and cools down from 48 °C: PV moves and never meets the set point of 60 °C.
  const tc = new TemperatureController({ unitId: 1, temperatureC: 48, setpointC: 60 });
  tc.slave.store.set('coils', 0, false);
  const pm = new PowerMeter({ unitId: 2 });
  pm.energyKwh = 12846.5;
  addIntegerBlock(pm);
  const vfd = new VariableFrequencyDrive({ unitId: 3 });
  const bus = new RtuBus({ config: { ...BUS_CONFIG }, rng: createRng(4) });
  bus.attach(tc.slave);
  bus.attach(pm.slave);
  bus.attach(vfd.slave);
  bus.attach(createFreezer());
  return { tc, pm, vfd, bus, tick(dtS) { tc.tick(dtS); pm.tick(dtS); vfd.tick(dtS); } };
}

/** Read registers over the bus. */
export function readRegisters(bus: RtuBus, unit: number, fc: 3 | 4, address: number, quantity: number): { tx: RtuTransaction; values: number[] | null } {
  const tx = bus.transact(unit, buildRequest({ fc, address, quantity }), { timeoutMs: TIMEOUT_MS });
  const parsed = tx.status === 'ok' ? tx.response?.parsed : undefined;
  return { tx, values: parsed?.kind === 'registers' ? parsed.values : null };
}

/** Bring a drive to 45 Hz forward, settled. */
export function runDrive(vfd: VariableFrequencyDrive): void {
  vfd.slave.process([6, 0x20, 0x01, 0x11, 0x94]); // 4500 × 0.01 Hz
  vfd.slave.process([6, 0x20, 0x00, 0x00, VFD_CONTROL.RUN]);
  for (let i = 0; i < 200; i++) vfd.tick(0.1);
}

// ------------------------------------------------------------------ decoding

export type NumType = Exclude<RegisterType, 'ascii'>;
export interface Decode { type: NumType; order: WordOrder; scale: number }

export const TYPE_OPTIONS: { value: NumType; label: string }[] = [
  { value: 'uint16', label: 'uint16 無號 16 位元' },
  { value: 'int16', label: 'int16 有號 16 位元' },
  { value: 'uint32', label: 'uint32 無號 32 位元' },
  { value: 'int32', label: 'int32 有號 32 位元' },
  { value: 'float32', label: 'float32 浮點數' },
];
export const ORDER_OPTIONS: { value: WordOrder; label: string }[] = [
  { value: 'ABCD', label: 'ABCD 高位字組在前' },
  { value: 'CDAB', label: 'CDAB 低位字組在前' },
  { value: 'BADC', label: 'BADC 字組內位元組對調' },
  { value: 'DCBA', label: 'DCBA 完全反序' },
];
export const SCALE_OPTIONS = ['1', '0.1', '0.01', '0.001'].map((v) => ({ value: v, label: `× ${v}` }));

export const is32 = (t: NumType): boolean => registerCount(t) === 2;

/** Engineering value of raw registers, or null when a 32-bit type gets only one register. */
export function decodeWith(regs: readonly number[], d: Decode): number | null {
  if (regs.length < registerCount(d.type)) return null;
  return applyScale(decodeRegisters(regs, d.type, d.order) as number, d.scale);
}

/** The four bytes as received, each with its letter (A = most significant), and sorted A–D. */
export function arrangeBytes(regs: readonly number[], order: WordOrder): { received: { letter: string; byte: number }[]; assembled: number[] } {
  const bytes = regs.slice(0, 2).flatMap((r) => [(r >> 8) & 0xff, r & 0xff]);
  const received = bytes.map((byte, i) => ({ letter: order[i], byte }));
  return { received, assembled: [...received].sort((a, b) => a.letter.localeCompare(b.letter)).map((x) => x.byte) };
}

export function formatNumber(v: number, digits: number): string {
  if (Number.isNaN(v)) return 'NaN（不是數字）';
  if (!Number.isFinite(v)) return v > 0 ? '∞' : '−∞';
  const a = Math.abs(v);
  const text = v !== 0 && (a >= 1e8 || a < 1e-3) ? v.toExponential(2) : v.toFixed(digits);
  return text.replace('-', '−').replace('e-', 'e−').replace('e+', 'e');
}

/** Same value apart from rounding noise. */
export function sameValue(a: number | null, b: number): boolean {
  return a !== null && Math.abs(a - b) <= Math.max(1e-6, Math.abs(b) * 1e-5);
}

export type Diagnosis = 'match' | 'sign' | 'scale' | 'type-order' | 'other-point';

/**
 * What the size of an error says about its cause; the rules of thumb of step 6.
 * `tolerance`: absolute difference that still counts as equal, e.g. half the last digit of a display.
 */
export function diagnose(value: number, truth: number, tolerance = 0): Diagnosis {
  if (sameValue(value, truth) || Math.abs(value - truth) <= tolerance) return 'match';
  if (!Number.isFinite(value) || value === 0) return 'type-order';
  if (truth < 0 && value > 0) return 'sign';
  const exp = Math.log10(Math.abs(value / truth));
  if (value / truth > 0 && Math.round(exp) !== 0 && Math.abs(exp) < 3.5 && Math.abs(exp - Math.round(exp)) < 1e-3) return 'scale';
  return Math.abs(exp) > 2.5 ? 'type-order' : 'other-point';
}

/**
 * Integer types of the same width that differ only in sign: they agree on small positive values
 * and go wrong below zero (or in the upper half of the range).
 */
export function signednessDiffers(a: NumType, b: RegisterDoc['type']): boolean {
  return a !== b && a.replace(/^u/, '') === b.replace(/^u/, '');
}

// ------------------------------------------------------------------ tags

/** Protocol address typed as decimal or 0x hex; null when it is not a 16-bit number. */
export function parseAddress(text: string): number | null {
  const t = text.trim();
  if (!/^(\d+|0x[0-9a-f]+)$/i.test(t)) return null;
  const n = Number(t);
  return n <= 0xffff ? n : null;
}

/** Unit id as typed; null unless it is a valid server address (1–247). */
export function parseUnit(text: string): number | null {
  const n = parseAddress(text);
  return n !== null && n >= 1 && n <= 247 ? n : null;
}

/** The tag form as typed; empty strings are fields the learner has not filled in yet. */
export interface TagDraft { unit: string; fc: '' | '3' | '4'; address: string; type: '' | NumType; order: '' | WordOrder; scale: string }
export const emptyDraft = (): TagDraft => ({ unit: '', fc: '', address: '', type: '', order: '', scale: '' });

export interface Tag extends Decode { unit: number; fc: 3 | 4; address: number }

/** A complete tag, or null while something is missing. The word order only matters for 32-bit types. */
export function resolveTag(d: TagDraft): Tag | null {
  const unit = parseUnit(d.unit);
  const address = parseAddress(d.address);
  if (unit === null || address === null || !d.fc || !d.type || !d.scale) return null;
  if (is32(d.type) && !d.order) return null;
  return { unit, address, fc: Number(d.fc) as 3 | 4, type: d.type, order: d.order || 'ABCD', scale: Number(d.scale) };
}

// ------------------------------------------------------------------ status word

export interface StatusAnswers { run: string; dir: string; fault: string }

/** The right answers for a status word of the drive. */
export function statusFacts(word: number): StatusAnswers {
  return {
    run: word & VFD_STATUS.RUNNING ? 'on' : 'off',
    dir: word & VFD_STATUS.REVERSE ? 'reverse' : 'forward',
    fault: word & VFD_STATUS.FAULT ? 'yes' : 'no',
  };
}

/** Course wording for texts from the toolkit (「參考編號」, 「站號」). */
export function courseWording(text: string): string {
  return text.replaceAll('參照編號', '參考編號').replaceAll('從站位址', '站號');
}
