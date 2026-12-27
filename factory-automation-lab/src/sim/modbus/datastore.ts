/**
 * The Modbus data model of one device: four tables of individually defined points.
 *
 *   coils            0xxxx   1 bit    read/write   FC 01, 05, 15
 *   discreteInputs   1xxxx   1 bit    read only    FC 02
 *   inputRegisters   3xxxx   16 bit   read only    FC 04
 *   holdingRegisters 4xxxx   16 bit   read/write   FC 03, 06, 16
 *
 * Only addresses that were defined exist. A request that touches an undefined address — even one
 * in the middle of an otherwise valid block — is refused with exception 02, exactly like a real
 * device with gaps in its register map.
 */
import { EXCEPTION, LIMITS, TABLES, toUint16, type ModbusTable } from './pdu';

export type { ModbusTable } from './pdu';

/** Definition of one coil, input or register. */
export interface PointDef {
  table: ModbusTable;
  /** 0-based protocol address. */
  address: number;
  /** Display name (lessons use zh-TW). */
  name: string;
  /** Engineering unit of the scaled value, e.g. `°C`. */
  unit?: string;
  /**
   * Whether a master may write the point. Defaults to true for coils and holding registers.
   * Ignored for discrete inputs and input registers, which the protocol cannot write.
   */
  writable?: boolean;
  /** Value after creation: registers 0..65535 (negative numbers are stored as two's complement), bits true/false. Default 0. */
  initial?: number | boolean;
  /** Live value supplier; when present it is used for every read instead of the stored value. */
  get?: () => number | boolean;
  /**
   * Called before a master's write is accepted. Return `false` to refuse with exception 03
   * (illegal data value) or a number to refuse with that exception code. All points of a
   * multiple-write are validated before any of them is changed.
   */
  validate?: (value: number, address: number) => boolean | number | void;
  /** Called after a master's write has been stored (side effects: start a motor, change a setpoint). */
  onWrite?: (value: number, address: number) => void;
  /** Free-form remark for register-map listings. */
  note?: string;
}

/** A point with its current value, as returned by {@link ModbusDataStore.points}. */
export interface PointInfo extends PointDef {
  /** Current value: 0/1 for bits, 0..65535 for registers. */
  value: number;
  /** Effective write access. */
  writable: boolean;
}

/** Result of a master-side read or write: the values, or the exception code to answer with. */
export type StoreResult<T> = { ok: true; values: T } | { ok: false; exception: number };

interface Point { def: PointDef; value: number }

const TABLE_ORDER: ModbusTable[] = ['coils', 'discreteInputs', 'inputRegisters', 'holdingRegisters'];

export class ModbusDataStore {
  private readonly tables: Record<ModbusTable, Map<number, Point>> = {
    coils: new Map(), discreteInputs: new Map(), inputRegisters: new Map(), holdingRegisters: new Map(),
  };

  /** Add (or replace) a point. Returns the store so definitions can be chained. */
  define(def: PointDef): this {
    if (!Number.isInteger(def.address) || def.address < 0 || def.address > 0xffff) {
      throw new RangeError(`Modbus address ${def.address} is outside 0..65535`);
    }
    this.tables[def.table].set(def.address, { def, value: normalise(def.table, def.initial ?? 0) });
    return this;
  }

  /** Add several points at once. */
  defineMany(defs: PointDef[]): this {
    for (const d of defs) this.define(d);
    return this;
  }

  has(table: ModbusTable, address: number): boolean {
    return this.tables[table].has(address);
  }

  /** The definition of a point, or `undefined` when the address does not exist. */
  point(table: ModbusTable, address: number): PointDef | undefined {
    return this.tables[table].get(address)?.def;
  }

  /** Every defined point with its current value, ordered by table and address (for a register-map view). */
  points(table?: ModbusTable): PointInfo[] {
    const out: PointInfo[] = [];
    for (const t of table ? [table] : TABLE_ORDER) {
      const sorted = [...this.tables[t].values()].sort((a, b) => a.def.address - b.def.address);
      for (const p of sorted) out.push({ ...p.def, value: current(p), writable: isWritable(p.def) });
    }
    return out;
  }

  /**
   * Device-side read without any protocol checks: the current value (0/1 or 0..65535).
   * Returns 0 for an undefined address.
   */
  get(table: ModbusTable, address: number): number {
    const p = this.tables[table].get(address);
    return p ? current(p) : 0;
  }

  /** Device-side read of a bit as a boolean. */
  getBit(table: ModbusTable, address: number): boolean {
    return this.get(table, address) !== 0;
  }

  /**
   * Device-side write without access checks or hooks: this is how a device model updates its own
   * process values (it may write read-only tables). Negative numbers become two's complement.
   * Throws when the address was never defined, because that is a bug in the device model.
   */
  set(table: ModbusTable, address: number, value: number | boolean): void {
    const p = this.tables[table].get(address);
    if (!p) throw new RangeError(`${table}[${address}] is not defined`);
    p.value = normalise(table, value);
  }

  /**
   * Master-side read as FC 01–04 perform it. Quantity outside the function's limit → exception 03;
   * any address of the block undefined → exception 02. Bits are returned as 0/1.
   */
  read(table: ModbusTable, address: number, quantity: number): StoreResult<number[]> {
    const limit = TABLES[table].bits === 1 ? LIMITS.READ_BITS : LIMITS.READ_REGISTERS;
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > limit) return { ok: false, exception: EXCEPTION.ILLEGAL_DATA_VALUE };
    const map = this.tables[table];
    const values: number[] = [];
    for (let a = address; a < address + quantity; a++) {
      const p = map.get(a);
      if (!p) return { ok: false, exception: EXCEPTION.ILLEGAL_DATA_ADDRESS };
      values.push(current(p));
    }
    return { ok: true, values };
  }

  /**
   * Master-side write as FC 05, 06, 15 and 16 perform it. Quantity outside the limit → 03;
   * an undefined or read-only address → 02 (some real devices answer 03 or 04 for a read-only
   * register; 02 is the most common choice); a `validate` hook refusing a value → 03 or the code
   * it returns. Nothing is changed unless the whole block is acceptable.
   * On success `values` is the number of points written.
   */
  write(table: ModbusTable, address: number, values: ArrayLike<number | boolean>): StoreResult<number> {
    const info = TABLES[table];
    if (!info.writable) return { ok: false, exception: EXCEPTION.ILLEGAL_FUNCTION };
    const limit = info.bits === 1 ? LIMITS.WRITE_COILS : LIMITS.WRITE_REGISTERS;
    if (values.length < 1 || values.length > limit) return { ok: false, exception: EXCEPTION.ILLEGAL_DATA_VALUE };
    const map = this.tables[table];
    const targets: { point: Point; value: number; address: number }[] = [];
    for (let i = 0; i < values.length; i++) {
      const p = map.get(address + i);
      if (!p || !isWritable(p.def)) return { ok: false, exception: EXCEPTION.ILLEGAL_DATA_ADDRESS };
      targets.push({ point: p, value: normalise(table, values[i]), address: address + i });
    }
    for (const t of targets) {
      const verdict = t.point.def.validate?.(t.value, t.address);
      if (verdict === false) return { ok: false, exception: EXCEPTION.ILLEGAL_DATA_VALUE };
      if (typeof verdict === 'number') return { ok: false, exception: verdict };
    }
    for (const t of targets) {
      t.point.value = t.value;
      t.point.def.onWrite?.(t.value, t.address);
    }
    return { ok: true, values: targets.length };
  }
}

function isWritable(def: PointDef): boolean {
  return TABLES[def.table].writable && def.writable !== false;
}

function normalise(table: ModbusTable, value: number | boolean): number {
  if (TABLES[table].bits === 1) return value ? 1 : 0;
  return typeof value === 'boolean' ? (value ? 1 : 0) : toUint16(value);
}

function current(p: Point): number {
  return p.def.get ? normalise(p.def.table, p.def.get()) : p.value;
}
