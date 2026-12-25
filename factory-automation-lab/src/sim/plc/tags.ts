/**
 * PLC tag table: the named, typed variables a program works on (the "process image" plus memory).
 *
 * Data types follow IEC 61131-3 elementary types:
 *   BOOL  one bit
 *   INT   16-bit signed integer, wraps at -32768 / 32767
 *   DINT  32-bit signed integer, wraps at -2147483648 / 2147483647
 *   REAL  32-bit IEEE 754 float (values are stored rounded to single precision)
 *   TIME  duration in milliseconds, stored like a DINT
 */

export type TagType = 'BOOL' | 'INT' | 'DINT' | 'REAL' | 'TIME';
export type TagValue = boolean | number;
export type TagKind = 'input' | 'output' | 'memory';

export interface TagDef {
  /** Symbolic name, e.g. `Start`. Case-insensitive like every IEC identifier. */
  name: string;
  type: TagType;
  /** Value after a cold restart. Default FALSE / 0. */
  initial?: TagValue;
  /** Direct address for display and for `%`-lookups, e.g. `%I0.0`, `%Q0.1`, `%MW10`. */
  address?: string;
  /** Learner-facing description (zh-TW). */
  comment?: string;
  /**
   * `input`: copied from the physical input at the start of every scan.
   * `output`: copied to the physical output at the end of every scan.
   * `memory` (default): internal variable.
   */
  kind?: TagKind;
  /** Keeps its value over a warm restart (STOP → RUN). Default false. */
  retain?: boolean;
}

/** Thrown when a tag name is not in the table: almost always a typo in lesson code. */
export class UnknownTagError extends Error {
  constructor(readonly tag: string) {
    super(`Unknown PLC tag "${tag}"`);
    this.name = 'UnknownTagError';
  }
}

const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)*$/;

/** True when `name` can be used as a tag name (letters, digits, `_`; dots separate members). */
export function isValidTagName(name: string): boolean {
  return NAME_RE.test(name);
}

/** Round to the nearest integer, ties to even (the IEC 60559 rule used by `REAL_TO_INT`). */
export function roundHalfEven(x: number): number {
  const f = Math.floor(x);
  const d = x - f;
  if (d < 0.5) return f;
  if (d > 0.5) return f + 1;
  return f % 2 === 0 ? f : f + 1;
}

function toNumber(v: TagValue): number {
  return typeof v === 'boolean' ? (v ? 1 : 0) : v;
}

/** Value of a type after a cold restart when the tag has no `initial`. */
export function defaultTagValue(type: TagType): TagValue {
  return type === 'BOOL' ? false : 0;
}

/**
 * Convert any value to what a tag of `type` can hold: BOOL ← number is "non-zero"; integers are
 * rounded (ties to even) and wrap around like two's complement; REAL is rounded to single
 * precision; NaN/±Infinity become 0 for the integer types.
 */
export function coerceTagValue(type: TagType, value: TagValue): TagValue {
  if (type === 'BOOL') return typeof value === 'boolean' ? value : Number.isFinite(value) && value !== 0;
  const n = toNumber(value);
  if (type === 'REAL') return Math.fround(n);
  if (!Number.isFinite(n)) return 0;
  return wrapSigned(roundHalfEven(n), type === 'INT' ? 65536 : 4294967296); // DINT and TIME are 32 bit
}

/** Two's-complement wrap of an integer into `-modulus/2 … modulus/2 - 1` (`%` is exact on doubles). */
function wrapSigned(r: number, modulus: number): number {
  let v = r % modulus;
  if (v < 0) v += modulus;
  return (v >= modulus / 2 ? v - modulus : v) + 0;
}

interface Entry { def: TagDef; value: TagValue }

/**
 * The variables of one controller. Reads and writes go through `get`/`set` (or the typed
 * shortcuts `bool`/`num`); writes are coerced to the tag's data type.
 *
 * ```ts
 * const tags = new TagTable([
 *   { name: 'Start', type: 'BOOL', kind: 'input', address: '%I0.0', comment: '啟動按鈕' },
 *   { name: 'Count', type: 'INT' },
 * ]);
 * tags.set('count', 32767); tags.set('Count', tags.num('Count') + 1);   // → -32768 (wraps)
 * tags.bool('%I0.0');                                                    // lookup by address
 * ```
 */
export class TagTable {
  private byName = new Map<string, Entry>();
  private byAddress = new Map<string, Entry>();
  private order: Entry[] = [];

  constructor(defs: readonly TagDef[] = []) {
    for (const d of defs) this.define(d);
  }

  /**
   * Add a tag. Defining the same name again is allowed only with the same type (the existing
   * tag is kept); a different type, an invalid name or an address that is already taken throws.
   */
  define(def: TagDef): TagDef {
    if (!isValidTagName(def.name)) throw new Error(`Invalid PLC tag name "${def.name}"`);
    const key = def.name.toUpperCase();
    const existing = this.byName.get(key);
    if (existing) {
      if (existing.def.type !== def.type) throw new Error(`PLC tag "${def.name}" is already defined as ${existing.def.type}`);
      return existing.def;
    }
    const stored: TagDef = { ...def, kind: def.kind ?? 'memory' };
    const entry: Entry = { def: stored, value: coerceTagValue(def.type, def.initial ?? defaultTagValue(def.type)) };
    if (def.address) {
      const akey = def.address.toUpperCase();
      const other = this.byAddress.get(akey);
      if (other) throw new Error(`Address ${def.address} is already used by tag "${other.def.name}"`);
      this.byAddress.set(akey, entry);
    }
    this.byName.set(key, entry);
    this.order.push(entry);
    return stored;
  }

  private find(name: string): Entry | undefined {
    return name.startsWith('%') ? this.byAddress.get(name.toUpperCase()) : this.byName.get(name.toUpperCase());
  }

  private need(name: string): Entry {
    const e = this.find(name);
    if (!e) throw new UnknownTagError(name);
    return e;
  }

  /** True when the name (or `%address`) is defined. */
  has(name: string): boolean { return this.find(name) !== undefined; }

  /** Definition of a tag, or undefined when it does not exist. */
  def(name: string): TagDef | undefined { return this.find(name)?.def; }

  /** All definitions in the order they were added. */
  defs(): TagDef[] { return this.order.map((e) => e.def); }

  /** Current value. Throws {@link UnknownTagError} for an unknown name. */
  get(name: string): TagValue { return this.need(name).value; }

  /** Write a value, coerced to the tag's type (see {@link coerceTagValue}). Throws for an unknown name. */
  set(name: string, value: TagValue): void {
    const e = this.need(name);
    e.value = coerceTagValue(e.def.type, value);
  }

  /** Value as a boolean (numeric tags: non-zero). */
  bool(name: string): boolean {
    const v = this.need(name).value;
    return typeof v === 'boolean' ? v : v !== 0;
  }

  /** Value as a number (BOOL: 1 / 0; TIME: milliseconds). */
  num(name: string): number { return toNumber(this.need(name).value); }

  /** Invert a tag (BOOL: NOT; numeric: 0 ↔ 1) and return the new value as a boolean. */
  toggle(name: string): boolean {
    const next = !this.bool(name);
    this.set(name, next);
    return next;
  }

  /** Put every tag back to its initial value (cold restart). */
  reset(): void {
    for (const e of this.order) e.value = coerceTagValue(e.def.type, e.def.initial ?? defaultTagValue(e.def.type));
  }

  /** Put the non-retentive tags back to their initial values (warm restart). */
  resetNonRetain(): void {
    for (const e of this.order) if (!e.def.retain) e.value = coerceTagValue(e.def.type, e.def.initial ?? defaultTagValue(e.def.type));
  }

  /** Copy of all values keyed by the declared tag names. */
  snapshot(): Record<string, TagValue> {
    const out: Record<string, TagValue> = {};
    for (const e of this.order) out[e.def.name] = e.value;
    return out;
  }

  /** Write back values from {@link snapshot}. Names that no longer exist are ignored. */
  restore(snapshot: Readonly<Record<string, TagValue>>): void {
    for (const [name, value] of Object.entries(snapshot)) {
      const e = this.find(name);
      if (e) e.value = coerceTagValue(e.def.type, value);
    }
  }
}
