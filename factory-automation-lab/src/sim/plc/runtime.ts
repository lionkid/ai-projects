/**
 * The PLC as a device: a tag table, one or more program units and the scan cycle.
 *
 * One scan has three phases, and the separation between the physical I/O and the process image
 * is the whole point of the model:
 *
 *   1. read inputs    physical inputs → input tags (the input image)
 *   2. execute        program units run in order and work on tags only
 *   3. write outputs  output tags → physical outputs
 *
 * The environment (buttons, sensors, another simulation) talks to the physical side with
 * `setInput()` / `getOutput()` at any time; the program never sees a change before the next
 * input read, and the outside world never sees a result before the next output write.
 *
 * Simplifications (see README): execution takes no simulated time, a scan lasts exactly
 * `scanMs`; there is one cyclic task and no interrupts; module filter and switching delays of
 * real I/O cards are not modelled.
 */
import { createLadderState, declareLadderInstances, evalLadder } from './ladder';
import type { LadderProgram, LadderState, LadderTrace } from './ladder';
import { TagTable, coerceTagValue, defaultTagValue } from './tags';
import type { TagDef, TagValue } from './tags';

export type PlcMode = 'RUN' | 'STOP';
export type ScanPhase = 'read-inputs' | 'execute' | 'write-outputs';

/** A problem reported by a program unit while it ran. */
export interface UnitFault {
  /** Machine-readable cause, e.g. `div-by-zero`, `loop-limit`. */
  code: string;
  /** 1-based source line, when the unit has source text. */
  line?: number;
  /** English explanation for logs and tests. */
  detail: string;
}

/** What a program unit may return from one scan. */
export interface UnitResult {
  fault?: UnitFault | null;
  /** Source lines executed in this scan (Structured Text). */
  lines?: ReadonlySet<number>;
}

export interface PlcScanContext {
  tags: TagTable;
  /** Time since the previous scan in ms (= `scanMs`). */
  dtMs: number;
  /** PLC time at the start of this scan in ms. */
  timeMs: number;
  /** Scans completed before this one. */
  scanCount: number;
  /** TRUE during the first scan after a restart. */
  firstScan: boolean;
}

/** A program unit written in TypeScript (for lessons that only need "some logic" in the PLC). */
export type PlcCallback = (ctx: PlcScanContext) => void | UnitResult;

/** Anything with a `run` method, in particular a compiled Structured Text program. */
export interface RunnableProgram {
  run(ctx: PlcScanContext): UnitResult;
  /** Back to the state after a cold restart (local variables, block instances). */
  reset?(): void;
}

export type ProgramUnit = LadderProgram | RunnableProgram | PlcCallback;
export type UnitKind = 'ladder' | 'st' | 'callback';

export interface PlcFault {
  /**
   * `watchdog`: a scan would take longer than allowed (cycle time above `watchdogMs`, or a loop
   * that does not end). `program-fault`: any other run-time error of a unit.
   */
  code: 'watchdog' | 'program-fault';
  /** Name of the unit that caused it; empty for the cycle-time check. */
  unit: string;
  /** The unit's own fault code (`loop-limit`, `div-by-zero`, …) or `cycle-time`. */
  cause: string;
  line?: number;
  detail: string;
  /** Number of scans completed when it happened. */
  scan: number;
}

export interface PlcRuntimeOptions {
  /** Tag table to use, or tag definitions to build one from. */
  tags?: TagTable | readonly TagDef[];
  /** Duration of one scan in ms. Default 10. */
  scanMs?: number;
  /** Maximum allowed scan time in ms; a longer `scanMs` trips the watchdog. Default: no limit. */
  watchdogMs?: number;
  /** Mode after construction and after `reset()`. Default `RUN`. */
  mode?: PlcMode;
  /** Upper bound of scans executed by one `advance()` call (protects the UI after a long pause). Default 1000. */
  maxScansPerAdvance?: number;
}

interface Unit {
  name: string;
  kind: UnitKind;
  program: ProgramUnit;
  state?: LadderState;
  trace: LadderTrace | null;
  lines: ReadonlySet<number>;
}

const NO_LINES: ReadonlySet<number> = new Set<number>();

function isLadder(p: ProgramUnit): p is LadderProgram {
  return typeof p === 'object' && p !== null && Array.isArray((p as LadderProgram).rungs);
}

/**
 * ```ts
 * const plc = new PlcRuntime({ tags: [
 *   { name: 'Start', type: 'BOOL', kind: 'input', address: '%I0.0' },
 *   { name: 'StopPB', type: 'BOOL', kind: 'input', address: '%I0.1', initial: true },  // NC button
 *   { name: 'Motor', type: 'BOOL', kind: 'output', address: '%Q0.0' },
 * ], scanMs: 10 });
 * plc.load('main', ld('(Start | Motor) & StopPB => Motor'));
 *
 * plc.setInput('Start', true);   // the button is pressed …
 * plc.getOutput('Motor');        // … false: no scan has run yet
 * plc.scan();
 * plc.getOutput('Motor');        // true
 * ```
 */
export class PlcRuntime {
  readonly tags: TagTable;
  /** Maximum allowed scan time in ms (undefined = no check). */
  watchdogMs: number | undefined;

  private _scanMs = 10;
  private _mode: PlcMode;
  private readonly initialMode: PlcMode;
  private readonly maxScans: number;
  private units: Unit[] = [];
  private physIn = new Map<string, TagValue>();
  private physOut = new Map<string, TagValue>();
  private forced = new Map<string, TagValue>();
  private _phase: ScanPhase = 'read-inputs';
  private _scanCount = 0;
  private _timeMs = 0;
  private _fault: PlcFault | null = null;
  private firstScan = true;
  private acc = 0;

  constructor(opts: PlcRuntimeOptions = {}) {
    this.tags = opts.tags instanceof TagTable ? opts.tags : new TagTable(opts.tags ?? []);
    if (opts.scanMs !== undefined) this.scanMs = opts.scanMs;
    this.watchdogMs = opts.watchdogMs;
    this.initialMode = opts.mode ?? 'RUN';
    this._mode = this.initialMode;
    this.maxScans = Math.max(1, opts.maxScansPerAdvance ?? 1000);
  }

  // ---------------------------------------------------------------- state

  /** Duration of one scan in ms; also the step by which timers advance. Must be positive. */
  get scanMs(): number { return this._scanMs; }
  set scanMs(ms: number) {
    if (!(Number.isFinite(ms) && ms > 0)) throw new RangeError(`scanMs must be a positive number, got ${ms}`);
    this._scanMs = ms;
  }

  /** `RUN`: scans execute. `STOP`: nothing executes and every physical output is off. */
  get mode(): PlcMode { return this._mode; }
  set mode(mode: PlcMode) { this.setMode(mode); }

  /** Scans completed since the last cold restart. */
  get scanCount(): number { return this._scanCount; }
  /** PLC time in ms: scans completed × scan time since the last cold restart. */
  get timeMs(): number { return this._timeMs; }
  /** The phase the next `stepPhase()` (or `scan()`) will run. */
  get phase(): ScanPhase { return this._phase; }
  /** Why the controller stopped itself, or null. Cleared by going to RUN, `restart()` or `reset()`. */
  get fault(): PlcFault | null { return this._fault; }

  /**
   * Switch between RUN and STOP. STOP switches all physical outputs off. STOP → RUN is a warm
   * restart: non-retentive tags return to their initial values, timers, counters and edge
   * memories are cleared, a pending fault is acknowledged.
   */
  setMode(mode: PlcMode): void {
    if (mode === this._mode) return;
    if (mode === 'STOP') { this.enterStop(); return; }
    this.restart('warm');
  }

  private enterStop(): void {
    this._mode = 'STOP';
    this._phase = 'read-inputs';
    this.acc = 0;
    this.outputsOff();
  }

  private outputsOff(): void {
    for (const def of this.tags.defs()) if (def.kind === 'output') this.physOut.set(def.name.toUpperCase(), defaultTagValue(def.type));
  }

  /**
   * Restart the controller and go to RUN. `warm`: retentive tags keep their values. `cold`:
   * every tag returns to its initial value and the scan counter and PLC time start from zero.
   * The physical inputs are not touched (the sensors do not care that the PLC restarted).
   */
  restart(kind: 'warm' | 'cold' = 'cold'): void {
    if (kind === 'cold') { this.tags.reset(); this._scanCount = 0; this._timeMs = 0; }
    else this.tags.resetNonRetain();
    for (const u of this.units) {
      if (u.kind === 'ladder') u.state = createLadderState();
      else if (u.kind === 'st') (u.program as RunnableProgram).reset?.();
      u.trace = null;
      u.lines = NO_LINES;
    }
    this._fault = null;
    this._phase = 'read-inputs';
    this.acc = 0;
    this.firstScan = true;
    this.outputsOff();
    this._mode = 'RUN';
  }

  /**
   * Put the whole station back to its power-on state: cold restart, physical inputs back to the
   * tags' initial values, forces removed, mode as given to the constructor.
   */
  reset(): void {
    this.restart('cold');
    this.physIn.clear();
    this.forced.clear();
    if (this.initialMode === 'STOP') this.enterStop();
  }

  // ---------------------------------------------------------------- program units

  /**
   * Add a program unit, or replace the unit of the same name (it keeps its place in the
   * execution order; a replaced ladder program keeps its timers, counters and edge memory).
   * Units run in the order they were first loaded.
   */
  load(name: string, program: ProgramUnit): void {
    const kind: UnitKind = typeof program === 'function' ? 'callback' : isLadder(program) ? 'ladder' : 'st';
    if (kind === 'ladder') declareLadderInstances(program as LadderProgram, this.tags);
    const existing = this.units.find((u) => u.name === name);
    if (existing) {
      const keepState = existing.kind === 'ladder' && kind === 'ladder';
      existing.kind = kind;
      existing.program = program;
      existing.state = kind === 'ladder' ? (keepState ? existing.state : createLadderState()) : undefined;
      existing.trace = null;
      existing.lines = NO_LINES;
      return;
    }
    this.units.push({ name, kind, program, state: kind === 'ladder' ? createLadderState() : undefined, trace: null, lines: NO_LINES });
  }

  /** Remove a unit. Returns false when there is no unit of that name. */
  unload(name: string): boolean {
    const i = this.units.findIndex((u) => u.name === name);
    if (i < 0) return false;
    this.units.splice(i, 1);
    return true;
  }

  /** Loaded units in execution order. */
  unitList(): { name: string; kind: UnitKind }[] {
    return this.units.map((u) => ({ name: u.name, kind: u.kind }));
  }

  /** The program of a unit, as it was passed to `load`. */
  program(name: string): ProgramUnit | undefined {
    return this.units.find((u) => u.name === name)?.program;
  }

  /** Power-flow trace of a ladder unit from its latest execution (default: the first ladder unit). */
  trace(name?: string): LadderTrace | null {
    const u = name === undefined ? this.units.find((x) => x.kind === 'ladder') : this.units.find((x) => x.name === name);
    return u?.trace ?? null;
  }

  /** Trace of the first ladder unit from the latest scan, or null. */
  get lastTrace(): LadderTrace | null { return this.trace(); }

  /** Source lines a Structured Text unit executed in its latest run (default: the first ST unit). */
  executedLines(name?: string): ReadonlySet<number> {
    const u = name === undefined ? this.units.find((x) => x.kind === 'st') : this.units.find((x) => x.name === name);
    return u?.lines ?? NO_LINES;
  }

  // ---------------------------------------------------------------- physical I/O

  private io(tag: string, kind: 'input' | 'output'): TagDef {
    const def = this.tags.def(tag);
    if (!def) throw new Error(`Unknown PLC tag "${tag}"`);
    if (def.kind !== kind) throw new Error(`PLC tag "${def.name}" is not an ${kind} (kind: ${def.kind})`);
    return def;
  }

  /** Set a physical input (what the sensor or button delivers). The program sees it at the next input read. */
  setInput(tag: string, value: TagValue): void {
    const def = this.io(tag, 'input');
    this.physIn.set(def.name.toUpperCase(), coerceTagValue(def.type, value));
  }

  /** Present value at a physical input. */
  getInput(tag: string): TagValue {
    const def = this.io(tag, 'input');
    return this.physIn.get(def.name.toUpperCase()) ?? coerceTagValue(def.type, def.initial ?? defaultTagValue(def.type));
  }

  /** Present value at a physical output (what the actuator gets). Changes only when outputs are written. */
  getOutput(tag: string): TagValue {
    const def = this.io(tag, 'output');
    return this.physOut.get(def.name.toUpperCase()) ?? defaultTagValue(def.type);
  }

  /** All physical inputs by tag name. */
  inputs(): Record<string, TagValue> {
    const out: Record<string, TagValue> = {};
    for (const def of this.tags.defs()) if (def.kind === 'input') out[def.name] = this.getInput(def.name);
    return out;
  }

  /** All physical outputs by tag name. */
  outputs(): Record<string, TagValue> {
    const out: Record<string, TagValue> = {};
    for (const def of this.tags.defs()) if (def.kind === 'output') out[def.name] = this.getOutput(def.name);
    return out;
  }

  /**
   * Force a tag (commissioning aid), or remove the force with `undefined`.
   * Input: the forced value replaces the physical input in the image. Output: the forced value
   * goes to the physical output while the program keeps computing its own value in the tag.
   * Memory: the value is rewritten before and after every execution.
   * Forces do not drive outputs in STOP.
   */
  force(tag: string, value: TagValue | undefined): void {
    const def = this.tags.def(tag);
    if (!def) throw new Error(`Unknown PLC tag "${tag}"`);
    const key = def.name.toUpperCase();
    if (value === undefined) this.forced.delete(key);
    else this.forced.set(key, coerceTagValue(def.type, value));
  }

  /** The forced value of a tag, or undefined when it is not forced. */
  forcedValue(tag: string): TagValue | undefined {
    const def = this.tags.def(tag);
    return def ? this.forced.get(def.name.toUpperCase()) : undefined;
  }

  /** All active forces by tag name. */
  forces(): Record<string, TagValue> {
    const out: Record<string, TagValue> = {};
    for (const def of this.tags.defs()) {
      const v = this.forced.get(def.name.toUpperCase());
      if (v !== undefined) out[def.name] = v;
    }
    return out;
  }

  // ---------------------------------------------------------------- scan cycle

  private applyMemoryForces(): void {
    if (!this.forced.size) return;
    for (const def of this.tags.defs()) {
      if (def.kind !== 'memory') continue;
      const v = this.forced.get(def.name.toUpperCase());
      if (v !== undefined) this.tags.set(def.name, v);
    }
  }

  /** Phase 1: copy the physical inputs (or their forced values) into the input tags. No-op in STOP. */
  readInputs(): void {
    if (this._mode !== 'RUN') return;
    for (const def of this.tags.defs()) {
      if (def.kind !== 'input') continue;
      const key = def.name.toUpperCase();
      this.tags.set(def.name, this.forced.get(key) ?? this.getInput(def.name));
    }
    this._phase = 'execute';
  }

  /**
   * Phase 2: run every program unit once, in order. A unit that reports a fault, or a scan time
   * above the watchdog limit, stops the controller (mode STOP, outputs off, `fault` set).
   * No-op in STOP.
   */
  execute(): void {
    if (this._mode !== 'RUN') return;
    if (this.watchdogMs !== undefined && this._scanMs > this.watchdogMs) {
      this.trip({ code: 'watchdog', unit: '', cause: 'cycle-time', detail: `scan time ${this._scanMs} ms exceeds the watchdog limit of ${this.watchdogMs} ms`, scan: this._scanCount });
      return;
    }
    this.applyMemoryForces();
    if (this.tags.has('FirstScan')) this.tags.set('FirstScan', this.firstScan);
    const ctx: PlcScanContext = { tags: this.tags, dtMs: this._scanMs, timeMs: this._timeMs, scanCount: this._scanCount, firstScan: this.firstScan };
    for (const u of this.units) {
      let result: UnitResult | void;
      if (u.kind === 'ladder') {
        u.state ??= createLadderState();
        u.trace = evalLadder(u.program as LadderProgram, this.tags, u.state, this._scanMs);
        continue;
      }
      if (u.kind === 'callback') result = (u.program as PlcCallback)(ctx);
      else result = (u.program as RunnableProgram).run(ctx);
      if (result?.lines) u.lines = result.lines;
      const f = result?.fault;
      if (f) {
        this.trip({ code: f.code === 'loop-limit' || f.code === 'watchdog' ? 'watchdog' : 'program-fault', unit: u.name, cause: f.code, line: f.line, detail: f.detail, scan: this._scanCount });
        return;
      }
    }
    this.applyMemoryForces();
    this.firstScan = false;
    this._phase = 'write-outputs';
  }

  private trip(fault: PlcFault): void {
    this._fault = fault;
    this.enterStop();
  }

  /**
   * Phase 3: copy the output tags (or their forced values) to the physical outputs. This ends
   * the scan: the scan counter goes up and PLC time advances by `scanMs`. No-op in STOP.
   */
  writeOutputs(): void {
    if (this._mode !== 'RUN') return;
    for (const def of this.tags.defs()) {
      if (def.kind !== 'output') continue;
      const key = def.name.toUpperCase();
      this.physOut.set(key, this.forced.get(key) ?? this.tags.get(def.name));
    }
    this._scanCount += 1;
    this._timeMs += this._scanMs;
    this._phase = 'read-inputs';
  }

  /**
   * Run the next phase of the cycle and return which one ran (null in STOP). Three calls make
   * one scan; use it to single-step or animate the cycle.
   */
  stepPhase(): ScanPhase | null {
    if (this._mode !== 'RUN') return null;
    const phase = this._phase;
    if (phase === 'read-inputs') this.readInputs();
    else if (phase === 'execute') this.execute();
    else this.writeOutputs();
    return phase;
  }

  /**
   * Complete one scan: run the phases that are still due, up to and including the output write.
   * Returns false when the controller is (or went) in STOP.
   */
  scan(): boolean {
    if (this._mode !== 'RUN') return false;
    do { this.stepPhase(); } while (this._mode === 'RUN' && this._phase !== 'read-inputs');
    return this._mode === 'RUN';
  }

  /**
   * Let `dtMs` of time pass: runs as many whole scans as fit (time that is left over is carried
   * to the next call) and returns how many ran. Inputs are sampled at the moment each scan runs.
   */
  advance(dtMs: number): number {
    if (this._mode !== 'RUN') return 0;
    if (Number.isFinite(dtMs) && dtMs > 0) this.acc += dtMs;
    let n = 0;
    while (this.acc + 1e-9 >= this._scanMs && n < this.maxScans) {
      this.acc = Math.max(0, this.acc - this._scanMs);
      n++;
      if (!this.scan()) return n;
    }
    if (n >= this.maxScans) this.acc %= this._scanMs; // a long pause is not replayed scan by scan
    return n;
  }
}

/** Learner-facing (zh-TW) sentence for a controller fault. */
export function describePlcFault(fault: PlcFault): string {
  const where = fault.line !== undefined ? `（第 ${fault.line} 行）` : '';
  if (fault.cause === 'cycle-time') return 'Watchdog 動作：掃描時間超過看門狗設定值，CPU 進入 STOP，所有輸出關閉。';
  if (fault.cause === 'loop-limit') return `Watchdog 動作${where}：迴圈在一次掃描內跑不完，CPU 進入 STOP，所有輸出關閉。`;
  if (fault.cause === 'div-by-zero') return `程式錯誤${where}：除以零，CPU 進入 STOP，所有輸出關閉。`;
  return `程式錯誤${where}：${fault.detail}，CPU 進入 STOP，所有輸出關閉。`;
}

// ---------------------------------------------------------------- scenarios

export interface ScenarioStep {
  /** Values to apply first: input tags are set at the physical input, other tags in the tag table. */
  set?: Readonly<Record<string, TagValue | undefined>>;
  /** Scans to run after that. Default 1 (0 is allowed). */
  scans?: number;
  /** Instead of `scans`: run for this much PLC time (rounded up to whole scans). */
  ms?: number;
  /** Values that must hold afterwards: output tags are read at the physical output, others in the tag table. */
  expect?: Readonly<Record<string, TagValue | undefined>>;
  /** Name of the step for reports. */
  label?: string;
}

export interface ScenarioMismatch { step: number; label?: string; tag: string; expected: TagValue; actual: TagValue }

export interface ScenarioResult {
  /** TRUE when every expectation held and no fault occurred. */
  ok: boolean;
  mismatches: ScenarioMismatch[];
  fault: PlcFault | null;
}

function sameValue(a: TagValue, b: TagValue): boolean {
  if (typeof a === 'boolean' || typeof b === 'boolean') return Boolean(a) === Boolean(b) && (typeof a === typeof b || Number(a) === Number(b));
  return Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(b));
}

/**
 * Drive a controller through a sequence of input changes and check what it does: the way to
 * verify a learner's program by behaviour instead of by its shape. Use a fresh runtime (or call
 * `plc.reset()` first); the scenario leaves the runtime in its final state.
 *
 * ```ts
 * const result = runScenario(plc, [
 *   { set: { Start: true }, expect: { Motor: true }, label: '按下啟動' },
 *   { set: { Start: false }, scans: 3, expect: { Motor: true }, label: '放開後自保持' },
 *   { set: { StopPB: false }, expect: { Motor: false }, label: '按下停止' },
 * ]);
 * if (result.ok) ctx.completeTask('seal-in');
 * ```
 */
export function runScenario(plc: PlcRuntime, steps: readonly ScenarioStep[]): ScenarioResult {
  const mismatches: ScenarioMismatch[] = [];
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    for (const [tag, value] of Object.entries(step.set ?? {})) {
      if (value === undefined) continue;
      if (plc.tags.def(tag)?.kind === 'input') plc.setInput(tag, value);
      else plc.tags.set(tag, value);
    }
    const scans = step.ms !== undefined ? Math.ceil(step.ms / plc.scanMs - 1e-9) : step.scans ?? 1;
    for (let k = 0; k < scans; k++) if (!plc.scan()) break;
    if (plc.fault) return { ok: false, mismatches, fault: plc.fault };
    for (const [tag, expected] of Object.entries(step.expect ?? {})) {
      if (expected === undefined) continue;
      const actual = plc.tags.def(tag)?.kind === 'output' ? plc.getOutput(tag) : plc.tags.get(tag);
      if (!sameValue(actual, expected)) mismatches.push({ step: i, label: step.label, tag, expected, actual });
    }
  }
  return { ok: mismatches.length === 0, mismatches, fault: null };
}
