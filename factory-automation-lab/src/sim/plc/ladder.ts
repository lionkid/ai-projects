/**
 * Ladder Diagram (IEC 61131-3 LD): data model, evaluation with a power-flow trace and static checks.
 *
 * A program is plain JSON-serialisable data. The input side of a rung is a series/parallel tree
 * (series = AND, parallel = OR); the output side is a list of elements that all receive the
 * rung's power. The text notation lives in `ladderText.ts`, the editing helpers in `ladderEdit.ts`.
 *
 * Simplifications (see README): outputs sit at the end of a rung only (no blocks in the middle of
 * a rung, no jumps, no subroutines); timers and counters are output elements that publish
 * `<inst>.Q`, `<inst>.ET` / `<inst>.CV` as tags.
 */
import { CTD, CTU, TOF, TON, TP } from './fb';
import type { TagTable, TagValue } from './tags';

/** A tag name (or `%address`) or a numeric constant. */
export type Operand = string | number;

export type ContactMode = 'NO' | 'NC' | 'P' | 'N';
export type CoilMode = 'normal' | 'negated' | 'set' | 'reset';
export type CompareOp = 'EQ' | 'NE' | 'GT' | 'GE' | 'LT' | 'LE';
export type MathOp = 'ADD' | 'SUB' | 'MUL' | 'DIV';
export type TimerFb = 'TON' | 'TOF' | 'TP';
export type CounterFb = 'CTU' | 'CTD';

/**
 * Contact. `NO` conducts while the tag is TRUE, `NC` while it is FALSE; `P` / `N` conduct for
 * one scan after the tag changed FALSE → TRUE / TRUE → FALSE. An empty `tag` is an unfilled
 * exercise slot and never conducts. `slot` marks the element as changeable in `'slots'` mode.
 */
export interface LdContact { t: 'contact'; tag: string; mode: ContactMode; slot?: boolean }
/** Comparison box: conducts while `a op b` holds (numeric; BOOL counts as 1 / 0, TIME as ms). */
export interface LdCompare { t: 'compare'; op: CompareOp; a: Operand; b: Operand }
/** Elements one after the other: all must conduct (AND). */
export interface LdSeries { t: 'series'; items: LdInput[] }
/** Branches side by side: one conducting branch is enough (OR). */
export interface LdParallel { t: 'parallel'; branches: LdInput[] }
/** A plain wire: always conducts. */
export interface LdWire { t: 'wire' }
export type LdInput = LdContact | LdCompare | LdSeries | LdParallel | LdWire;

/**
 * Coil. `normal`: tag := power. `negated`: tag := NOT power. `set` / `reset`: latch the tag
 * TRUE / FALSE while powered and leave it alone otherwise. An empty `tag` writes nothing.
 */
export interface LdCoil { t: 'coil'; tag: string; mode: CoilMode; slot?: boolean }
/** Timer whose IN is the rung power. Publishes `<inst>.Q` (BOOL) and `<inst>.ET` (TIME, ms). */
export interface LdTimer { t: 'timer'; fb: TimerFb; inst: string; ptMs: number }
/**
 * Counter that counts rising edges of the rung power. Publishes `<inst>.Q` and `<inst>.CV`.
 * CTU: Q = CV ≥ PV. CTD: Q = CV ≤ 0 (load it with a `reset` element first).
 */
export interface LdCounter { t: 'counter'; fb: CounterFb; inst: string; pv: number }
/**
 * While powered: holds a timer at ET = 0 / Q = FALSE, a CTU at CV = 0, or loads a CTD with its PV.
 */
export interface LdReset { t: 'reset'; inst: string }
/** While powered: dst := src. */
export interface LdMove { t: 'move'; src: Operand; dst: string }
/** While powered: dst := a op b. DIV truncates toward zero when both operands are whole numbers and dst is an integer tag. */
export interface LdMath { t: 'math'; op: MathOp; a: Operand; b: Operand; dst: string }
export type LdOutput = LdCoil | LdTimer | LdCounter | LdReset | LdMove | LdMath;

export interface Rung {
  /** Learner-facing description shown above the rung (zh-TW). */
  comment?: string;
  in: LdInput;
  out: LdOutput[];
}
export interface LadderProgram { rungs: Rung[] }

// ---------------------------------------------------------------- element ids

/** Id of rung `i`'s input tree root; children append `.0`, `.1`, … (e.g. `r2.in.0.1`). */
export function inputId(rung: number, path: readonly number[] = []): string {
  return path.length ? `r${rung}.in.${path.join('.')}` : `r${rung}.in`;
}

/** Id of output `k` of rung `i` (e.g. `r2.out.0`). */
export function outputId(rung: number, k: number): string {
  return `r${rung}.out.${k}`;
}

export interface ElementRef { rung: number; side: 'in' | 'out'; path: number[] }

/** Split an element id into rung index, side and child path. Returns null for a malformed id. */
export function parseElementId(id: string): ElementRef | null {
  const m = /^r(\d+)\.(in|out)((?:\.\d+)*)$/.exec(id);
  if (!m) return null;
  const path = m[3] ? m[3].slice(1).split('.').map(Number) : [];
  if (m[2] === 'out' && path.length !== 1) return null;
  return { rung: Number(m[1]), side: m[2] as 'in' | 'out', path };
}

function childrenOf(el: LdInput): LdInput[] {
  return el.t === 'series' ? el.items : el.t === 'parallel' ? el.branches : [];
}

export interface LadderVisitor {
  input?(el: LdInput, id: string, rung: number): void;
  output?(el: LdOutput, id: string, rung: number): void;
}

/** Visit every element (groups before their children, inputs before outputs) with its id. */
export function walkLadder(program: LadderProgram, visitor: LadderVisitor): void {
  program.rungs.forEach((rung, i) => {
    const visit = (el: LdInput, id: string): void => {
      visitor.input?.(el, id, i);
      childrenOf(el).forEach((c, k) => visit(c, `${id}.${k}`));
    };
    visit(rung.in, inputId(i));
    rung.out.forEach((o, k) => visitor.output?.(o, outputId(i, k), i));
  });
}

/** The element with the given id, or undefined. */
export function getElement(program: LadderProgram, id: string): LdInput | LdOutput | undefined {
  const ref = parseElementId(id);
  const rung = ref && program.rungs[ref.rung];
  if (!ref || !rung) return undefined;
  if (ref.side === 'out') return rung.out[ref.path[0]];
  let el: LdInput | undefined = rung.in;
  for (const k of ref.path) {
    if (!el) return undefined;
    el = childrenOf(el)[k];
  }
  return el;
}

/** Id of an element object inside `program` (found by identity), or undefined. */
export function findElementId(program: LadderProgram, element: LdInput | LdOutput): string | undefined {
  let found: string | undefined;
  walkLadder(program, {
    input: (el, id) => { if (el === element && found === undefined) found = id; },
    output: (el, id) => { if (el === element && found === undefined) found = id; },
  });
  return found;
}

// ---------------------------------------------------------------- usage

export interface LadderInstance {
  inst: string;
  fb: TimerFb | CounterFb;
  /** PT in ms for a timer, PV for a counter. */
  preset: number;
}

export interface LadderUsage {
  /** Tags read by contacts, comparisons and operands (declared spelling of first use). */
  reads: string[];
  /** Tags written by coils, MOV and math outputs. */
  writes: string[];
  /** Timer and counter instances in program order (first declaration of each name). */
  instances: LadderInstance[];
}

/** Which tags a program reads and writes and which timer/counter instances it declares. */
export function ladderUsage(program: LadderProgram): LadderUsage {
  const reads = new Map<string, string>();
  const writes = new Map<string, string>();
  const instances = new Map<string, LadderInstance>();
  const add = (map: Map<string, string>, tag: Operand): void => {
    if (typeof tag === 'string' && tag !== '' && !map.has(tag.toUpperCase())) map.set(tag.toUpperCase(), tag);
  };
  walkLadder(program, {
    input(el) {
      if (el.t === 'contact') add(reads, el.tag);
      else if (el.t === 'compare') { add(reads, el.a); add(reads, el.b); }
    },
    output(el) {
      if (el.t === 'coil') add(writes, el.tag);
      else if (el.t === 'move') { add(reads, el.src); add(writes, el.dst); }
      else if (el.t === 'math') { add(reads, el.a); add(reads, el.b); add(writes, el.dst); }
      else if ((el.t === 'timer' || el.t === 'counter') && el.inst !== '' && !instances.has(el.inst.toUpperCase())) {
        instances.set(el.inst.toUpperCase(), { inst: el.inst, fb: el.fb, preset: el.t === 'timer' ? el.ptMs : el.pv });
      }
    },
  });
  return { reads: [...reads.values()], writes: [...writes.values()], instances: [...instances.values()] };
}

/**
 * Define the member tags of every timer and counter in `tags` (`T1.Q`, `T1.ET`, `C1.Q`, `C1.CV`)
 * so that contacts, comparisons, Structured Text and views can read them. Idempotent; called by
 * {@link evalLadder} and by `PlcRuntime.load`.
 */
export function declareLadderInstances(program: LadderProgram, tags: TagTable, instances: readonly LadderInstance[] = ladderUsage(program).instances): void {
  for (const { inst, fb } of instances) {
    const timer = fb === 'TON' || fb === 'TOF' || fb === 'TP';
    const q = `${inst}.Q`;
    const value = timer ? `${inst}.ET` : `${inst}.CV`;
    try {
      if (!tags.has(q)) tags.define({ name: q, type: 'BOOL' });
      if (!tags.has(value)) tags.define({ name: value, type: timer ? 'TIME' : 'INT' });
    } catch { /* invalid instance name: reported by validateLadder, ignored at run time */ }
  }
}

// ---------------------------------------------------------------- evaluation

export type LadderDiagCode =
  | 'unknown-tag' | 'empty-slot' | 'type-mismatch' | 'duplicate-coil' | 'write-to-input'
  | 'unknown-instance' | 'instance-conflict' | 'duplicate-instance' | 'bad-parameter' | 'div-by-zero';

export interface LadderDiagnostic {
  /** Element id the finding belongs to. */
  id: string;
  code: LadderDiagCode;
  /** `error`: the element cannot work. `warning`: legal but a classic mistake. */
  severity: 'error' | 'warning';
  /** Tag or instance name involved, when there is one. */
  subject?: string;
  /** English explanation for logs and tests; use `describeLadderDiagnostic` for learners. */
  detail: string;
}

/** Power at the left and at the right of an input element during one scan. */
export interface PowerState { in: boolean; out: boolean }

/** What happened in one evaluation of a program; the ladder view draws power flow from it. */
export interface LadderTrace {
  /** Every input element (contacts, comparisons, wires and the series/parallel groups) by id. */
  inputs: Record<string, PowerState>;
  /** Every output element by id: TRUE when the rung's power reached it. */
  outputs: Record<string, boolean>;
  /** Power at the end of each rung's input network (index = rung number). */
  rungs: boolean[];
  /** Run-time findings of this scan (unknown tags, division by zero, …). */
  diagnostics: LadderDiagnostic[];
}

type LadderFb = TON | TOF | TP | CTU | CTD;

/** Memory of one loaded ladder program between scans: block instances and edge-contact memory. */
export interface LadderState {
  /** Timer / counter instances by upper-case instance name. */
  fbs: Map<string, { fb: TimerFb | CounterFb; block: LadderFb; preset: number }>;
  /** Previous tag value seen by each P / N contact, by element id. */
  edges: Map<string, boolean>;
  /** Program of the previous evaluation (to carry memory over an edit). */
  program?: LadderProgram;
}

export function createLadderState(): LadderState {
  return { fbs: new Map(), edges: new Map() };
}

function newBlock(fb: TimerFb | CounterFb): LadderFb {
  switch (fb) {
    case 'TON': return new TON();
    case 'TOF': return new TOF();
    case 'TP': return new TP();
    case 'CTU': return new CTU();
    case 'CTD': return new CTD();
  }
}

/**
 * Carry the memory of `state` over from the previously evaluated program to `next`:
 * instances keep their state while name and type stay the same; an edge contact keeps its memory
 * when it is the same object or sits at the same id with the same tag; a new edge contact starts
 * from the tag's present value, so inserting one never fires a spurious edge.
 */
function migrateState(state: LadderState, next: LadderProgram, tags: TagTable, instances: readonly LadderInstance[]): void {
  const prev = state.program;
  state.program = next;
  if (!prev || prev === next) return;
  const declared = new Map(instances.map((i) => [i.inst.toUpperCase(), i.fb]));
  for (const [key, entry] of state.fbs) if (declared.get(key) !== entry.fb) state.fbs.delete(key);
  const oldIds = new Map<LdInput, string>();
  walkLadder(prev, { input: (el, id) => { if (el.t === 'contact') oldIds.set(el, id); } });
  const edges = new Map<string, boolean>();
  walkLadder(next, {
    input(el, id) {
      if (el.t !== 'contact' || (el.mode !== 'P' && el.mode !== 'N')) return;
      const sameObject = oldIds.get(el);
      const before = getElement(prev, id);
      let memory: boolean | undefined;
      if (sameObject !== undefined) memory = state.edges.get(sameObject);
      else if (before && before.t === 'contact' && before.mode === el.mode && before.tag.toUpperCase() === el.tag.toUpperCase()) memory = state.edges.get(id);
      if (memory === undefined) memory = el.tag !== '' && tags.has(el.tag) ? tags.bool(el.tag) : false;
      edges.set(id, memory);
    },
  });
  state.edges = edges;
}

/** Numeric value of an operand; undefined when it names an unknown tag. */
function operandValue(op: Operand, tags: TagTable): number | undefined {
  if (typeof op === 'number') return op;
  return op !== '' && tags.has(op) ? tags.num(op) : undefined;
}

/** Whether a comparison holds for the present tag values (false when an operand is unknown). */
export function evalCompare(el: LdCompare, tags: TagTable): boolean {
  const a = operandValue(el.a, tags);
  const b = operandValue(el.b, tags);
  if (a === undefined || b === undefined) return false;
  switch (el.op) {
    case 'EQ': return a === b;
    case 'NE': return a !== b;
    case 'GT': return a > b;
    case 'GE': return a >= b;
    case 'LT': return a < b;
    case 'LE': return a <= b;
  }
}

/**
 * Execute one scan of a ladder program.
 *
 * Rungs run top to bottom, and within a rung the outputs run in order. Coils write the tag table
 * immediately, so a later rung already sees the new value and the last writer of a tag wins.
 * Every element is evaluated whether or not power reaches it, which keeps edge memories and the
 * trace complete. Nothing here throws for a faulty program: unknown tags read as FALSE / are
 * not written and show up in `trace.diagnostics`.
 *
 * @param dtMs time since the previous evaluation (the scan time); advances the timers.
 */
export function evalLadder(program: LadderProgram, tags: TagTable, state: LadderState, dtMs: number): LadderTrace {
  const trace: LadderTrace = { inputs: {}, outputs: {}, rungs: [], diagnostics: [] };
  const diag = (id: string, code: LadderDiagCode, subject: string, detail: string): void => {
    trace.diagnostics.push({ id, code, severity: 'error', subject, detail });
  };
  const { instances } = ladderUsage(program);
  declareLadderInstances(program, tags, instances);
  migrateState(state, program, tags, instances);

  // Instances exist from the first scan on, so a reset rung may come before the block's own rung.
  for (const { inst, fb, preset } of instances) {
    const key = inst.toUpperCase();
    const entry = state.fbs.get(key);
    if (entry) entry.preset = preset;
    else state.fbs.set(key, { fb, block: newBlock(fb), preset });
  }
  const updated = new Set<string>(); // instances already called in this scan get dt = 0 afterwards

  const publish = (inst: string, block: LadderFb): void => {
    const q = `${inst}.Q`;
    const value = block instanceof CTU || block instanceof CTD ? `${inst}.CV` : `${inst}.ET`;
    if (tags.has(q)) tags.set(q, block.Q);
    if (tags.has(value)) tags.set(value, block instanceof CTU || block instanceof CTD ? block.CV : block.ET);
  };

  const evalInput = (el: LdInput, powerIn: boolean, id: string): boolean => {
    let out = false;
    switch (el.t) {
      case 'wire': out = powerIn; break;
      case 'contact': {
        let conducts = false;
        if (el.tag === '') conducts = false;
        else if (!tags.has(el.tag)) diag(id, 'unknown-tag', el.tag, `contact reads unknown tag "${el.tag}"`);
        else {
          const v = tags.bool(el.tag);
          if (el.mode === 'NO') conducts = v;
          else if (el.mode === 'NC') conducts = !v;
          else {
            const before = state.edges.get(id) ?? false;
            conducts = el.mode === 'P' ? v && !before : !v && before;
            state.edges.set(id, v);
          }
        }
        out = powerIn && conducts;
        break;
      }
      case 'compare': {
        for (const op of [el.a, el.b]) {
          if (typeof op === 'string' && !tags.has(op)) diag(id, 'unknown-tag', op, `comparison reads unknown tag "${op}"`);
        }
        out = powerIn && evalCompare(el, tags);
        break;
      }
      case 'series': {
        let p = powerIn;
        el.items.forEach((item, k) => { p = evalInput(item, p, `${id}.${k}`); });
        out = p;
        break;
      }
      case 'parallel': {
        el.branches.forEach((branch, k) => { if (evalInput(branch, powerIn, `${id}.${k}`)) out = true; });
        break;
      }
    }
    trace.inputs[id] = { in: powerIn, out };
    return out;
  };

  const execOutput = (el: LdOutput, power: boolean, id: string): void => {
    switch (el.t) {
      case 'coil': {
        if (el.tag === '') return;
        if (!tags.has(el.tag)) { diag(id, 'unknown-tag', el.tag, `coil writes unknown tag "${el.tag}"`); return; }
        if (el.mode === 'normal') tags.set(el.tag, power);
        else if (el.mode === 'negated') tags.set(el.tag, !power);
        else if (power) tags.set(el.tag, el.mode === 'set');
        return;
      }
      case 'timer':
      case 'counter': {
        const key = el.inst.toUpperCase();
        const entry = state.fbs.get(key);
        if (!entry || entry.fb !== el.fb) {
          diag(id, 'instance-conflict', el.inst, `instance "${el.inst}" is already a ${entry?.fb ?? '?'}, not a ${el.fb}`);
          return;
        }
        const dt = updated.has(key) ? 0 : dtMs;
        updated.add(key);
        const block = entry.block;
        if (block instanceof CTU) block.update({ CU: power, R: false, PV: (el as LdCounter).pv });
        else if (block instanceof CTD) block.update({ CD: power, LD: false, PV: (el as LdCounter).pv });
        else block.update({ IN: power, PT: (el as LdTimer).ptMs }, dt);
        publish(el.inst, block);
        return;
      }
      case 'reset': {
        const entry = state.fbs.get(el.inst.toUpperCase());
        if (!entry) { diag(id, 'unknown-instance', el.inst, `reset of "${el.inst}", which is not a timer or counter of this program`); return; }
        if (!power) return;
        const block = entry.block;
        if (block instanceof CTU) block.clear(entry.preset);
        else if (block instanceof CTD) block.load(entry.preset);
        else block.reset();
        publish(el.inst, block);
        return;
      }
      case 'move': {
        let value: TagValue | undefined;
        if (typeof el.src === 'number') value = el.src;
        else if (tags.has(el.src)) value = tags.get(el.src);
        else diag(id, 'unknown-tag', el.src, `MOV reads unknown tag "${el.src}"`);
        if (!tags.has(el.dst)) { diag(id, 'unknown-tag', el.dst, `MOV writes unknown tag "${el.dst}"`); return; }
        if (power && value !== undefined) tags.set(el.dst, value);
        return;
      }
      case 'math': {
        const a = operandValue(el.a, tags);
        const b = operandValue(el.b, tags);
        if (a === undefined) diag(id, 'unknown-tag', String(el.a), `${el.op} reads unknown tag "${el.a}"`);
        if (b === undefined) diag(id, 'unknown-tag', String(el.b), `${el.op} reads unknown tag "${el.b}"`);
        if (!tags.has(el.dst)) { diag(id, 'unknown-tag', el.dst, `${el.op} writes unknown tag "${el.dst}"`); return; }
        if (!power || a === undefined || b === undefined) return;
        let r: number;
        if (el.op === 'ADD') r = a + b;
        else if (el.op === 'SUB') r = a - b;
        else if (el.op === 'MUL') r = a * b;
        else {
          if (b === 0) { diag(id, 'div-by-zero', el.dst, 'DIV by zero: the destination keeps its value'); return; }
          const type = tags.def(el.dst)!.type;
          const integer = (type === 'INT' || type === 'DINT') && Number.isInteger(a) && Number.isInteger(b);
          r = integer ? Math.trunc(a / b) : a / b;
        }
        tags.set(el.dst, r);
        return;
      }
    }
  };

  program.rungs.forEach((rung, i) => {
    const power = evalInput(rung.in, true, inputId(i));
    trace.rungs.push(power);
    rung.out.forEach((o, k) => {
      const id = outputId(i, k);
      trace.outputs[id] = power;
      execOutput(o, power, id);
    });
  });
  return trace;
}

// ---------------------------------------------------------------- static checks

const INT_RANGE: [number, number] = [-32768, 32767];

/**
 * Check a program without running it. With a tag table, tag names and data types are checked
 * too. Errors mean an element cannot work as drawn; warnings point at classic mistakes
 * (two coils on one tag, writing to an input) that a lesson may want to explain.
 */
export function validateLadder(program: LadderProgram, tags?: TagTable): LadderDiagnostic[] {
  const out: LadderDiagnostic[] = [];
  const push = (id: string, code: LadderDiagCode, severity: 'error' | 'warning', subject: string, detail: string): void => {
    out.push({ id, code, severity, subject, detail });
  };
  const instances = new Map<string, { fb: string; id: string }>();
  walkLadder(program, {
    output(el, id) {
      if (el.t !== 'timer' && el.t !== 'counter') return;
      const key = el.inst.toUpperCase();
      const seen = instances.get(key);
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(el.inst)) push(id, 'bad-parameter', 'error', el.inst, `"${el.inst}" is not a valid instance name`);
      else if (!seen) instances.set(key, { fb: el.fb, id });
      else if (seen.fb !== el.fb) push(id, 'instance-conflict', 'error', el.inst, `instance "${el.inst}" is already a ${seen.fb}`);
      else push(id, 'duplicate-instance', 'warning', el.inst, `instance "${el.inst}" is called by more than one rung`);
      if (el.t === 'timer' && !(Number.isFinite(el.ptMs) && el.ptMs >= 0)) push(id, 'bad-parameter', 'error', el.inst, 'PT must be a duration of 0 ms or more');
      if (el.t === 'counter' && !(Number.isInteger(el.pv) && el.pv >= INT_RANGE[0] && el.pv <= INT_RANGE[1])) push(id, 'bad-parameter', 'error', el.inst, 'PV must be an INT (-32768 … 32767)');
    },
  });
  const coils = new Map<string, string>();
  const readTag = (id: string, tag: string, wantBool: boolean, what: string): void => {
    if (!tags) return;
    const def = tags.def(tag);
    if (!def) push(id, 'unknown-tag', 'error', tag, `${what} reads unknown tag "${tag}"`);
    else if (wantBool !== (def.type === 'BOOL')) push(id, 'type-mismatch', 'error', tag, `${what} needs a ${wantBool ? 'BOOL' : 'numeric'} tag, "${tag}" is ${def.type}`);
  };
  const writeTag = (id: string, tag: string, wantBool: boolean | null, what: string): void => {
    if (!tags) return;
    const def = tags.def(tag);
    if (!def) { push(id, 'unknown-tag', 'error', tag, `${what} writes unknown tag "${tag}"`); return; }
    if (wantBool !== null && wantBool !== (def.type === 'BOOL')) push(id, 'type-mismatch', 'error', tag, `${what} needs a ${wantBool ? 'BOOL' : 'numeric'} tag, "${tag}" is ${def.type}`);
    if (def.kind === 'input') push(id, 'write-to-input', 'warning', tag, `"${tag}" is an input: the next input read overwrites what the program wrote`);
  };
  walkLadder(program, {
    input(el, id) {
      if (el.t === 'contact') {
        if (el.tag === '') push(id, 'empty-slot', 'error', '', 'contact has no tag yet');
        else readTag(id, el.tag, true, 'contact');
      } else if (el.t === 'compare') {
        for (const op of [el.a, el.b]) if (typeof op === 'string') readTag(id, op, false, 'comparison');
      }
    },
    output(el, id) {
      if (el.t === 'coil') {
        if (el.tag === '') { push(id, 'empty-slot', 'error', '', 'coil has no tag yet'); return; }
        writeTag(id, el.tag, true, 'coil');
        if (el.mode === 'normal' || el.mode === 'negated') {
          const key = (tags?.def(el.tag)?.name ?? el.tag).toUpperCase();
          const first = coils.get(key);
          if (first) push(id, 'duplicate-coil', 'warning', el.tag, `"${el.tag}" is also driven by the coil ${first}: the last rung wins`);
          else coils.set(key, id);
        }
      } else if (el.t === 'reset') {
        if (!instances.has(el.inst.toUpperCase())) push(id, 'unknown-instance', 'error', el.inst, `"${el.inst}" is not a timer or counter of this program`);
      } else if (el.t === 'move') {
        if (typeof el.src === 'string' && tags && !tags.has(el.src)) push(id, 'unknown-tag', 'error', el.src, `MOV reads unknown tag "${el.src}"`);
        writeTag(id, el.dst, null, 'MOV');
      } else if (el.t === 'math') {
        for (const op of [el.a, el.b]) if (typeof op === 'string') readTag(id, op, false, el.op);
        writeTag(id, el.dst, false, el.op);
        if (el.op === 'DIV' && el.b === 0) push(id, 'div-by-zero', 'error', el.dst, 'DIV by the constant 0');
      }
    },
  });
  return out;
}

/** Learner-facing (zh-TW) sentence for a diagnostic of {@link validateLadder} / {@link evalLadder}. */
export function describeLadderDiagnostic(d: LadderDiagnostic): string {
  const s = d.subject ?? '';
  switch (d.code) {
    case 'unknown-tag': return `找不到標籤「${s}」，請確認名稱是否和標籤表一致。`;
    case 'empty-slot': return '這個元件還沒有指定標籤。';
    case 'type-mismatch': return `標籤「${s}」的資料型別不適合這個元件（接點與線圈要用 BOOL，比較與運算要用數值）。`;
    case 'duplicate-coil': return `「${s}」被不只一個線圈驅動：每次掃描以最後執行的階梯為準（last write wins）。`;
    case 'write-to-input': return `「${s}」是輸入點，程式寫入的值會在下一次讀取輸入時被蓋掉。`;
    case 'unknown-instance': return `程式裡沒有名為「${s}」的計時器或計數器可以重置。`;
    case 'instance-conflict': return `實例名稱「${s}」已經被另一種功能塊使用。`;
    case 'duplicate-instance': return `實例「${s}」在不只一個階梯被呼叫，計時或計數的結果會互相干擾。`;
    case 'bad-parameter': return `「${s}」的參數不正確（PT 不可為負，PV 必須是 -32768 到 32767 的整數）。`;
    case 'div-by-zero': return '除數為 0：這次運算沒有執行，目的標籤維持原值。';
  }
}
