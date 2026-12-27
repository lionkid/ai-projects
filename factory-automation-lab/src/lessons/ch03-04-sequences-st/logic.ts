/**
 * The batch mixing cell of the lesson on sequences and Structured Text: ST sources, the fixed-step
 * co-simulation of tank and controller, batch reports and the behavioural judges. No DOM in here.
 */
import { BatchTank } from '@/sim/process';
import type { BatchRecord } from '@/sim/process';
import { PlcRuntime, compileST, ld } from '@/sim/plc';
import type { LadderProgram, StProgram, TagDef } from '@/sim/plc';

export const SCAN_MS = 10;

export const BATCH_TAGS: TagDef[] = [
  { name: 'Start', type: 'BOOL', kind: 'input', address: '%I0.0', comment: 'S1 啟動' },
  { name: 'Stop', type: 'BOOL', kind: 'input', address: '%I0.1', comment: 'S2 停止（TRUE = 要求停止）' },
  { name: 'Level', type: 'REAL', kind: 'input', address: '%ID4', comment: '液位，%' },
  { name: 'ValveA', type: 'BOOL', kind: 'output', address: '%Q0.0', comment: 'A 料進料閥' },
  { name: 'ValveB', type: 'BOOL', kind: 'output', address: '%Q0.1', comment: 'B 料進料閥' },
  { name: 'Agitator', type: 'BOOL', kind: 'output', address: '%Q0.2', comment: '攪拌器' },
  { name: 'DrainValve', type: 'BOOL', kind: 'output', address: '%Q0.3', comment: '排料閥' },
  { name: 'Step', type: 'INT', address: '%MW0', comment: '目前步驟' },
];

/** The process as designed: step names, actions and the condition that ends each step. */
export const STEPS = [
  { n: 0, name: '待機', action: '全部關閉', next: 'Start' },
  { n: 1, name: '加 A 料', action: 'ValveA', next: 'Level ≥ 40 %' },
  { n: 2, name: '加 B 料', action: 'ValveB', next: 'Level ≥ 80 %' },
  { n: 3, name: '攪拌', action: 'Agitator', next: 'tMix.Q' },
  { n: 4, name: '排空', action: 'DrainValve', next: 'Level ≤ 1 %' },
] as const;

// ---------------------------------------------------------------- ST sources

const HEAD = `VAR
  tMix : TON;   // 攪拌計時器
END_VAR

CASE Step OF
  0:  // 待機：等啟動
    IF Start THEN Step := 1; END_IF;
  1:  // 加 A 料到 40 %
    IF Level >= 40.0 THEN Step := 2; END_IF;
`;

const FILL_B = `  2:  // 加 B 料到 80 %
    IF Level >= 80.0 THEN Step := 3; END_IF;
`;

const FILL_B_GAP = `  2:  // 加 B 料：加到多少算夠？接著去哪一步？
    ;
`;

const CASE_TAIL = `  3:  // 攪拌：時間到就排料
    IF tMix.Q THEN Step := 4; END_IF;
  4:  // 排空
    IF Level <= 1.0 THEN Step := 0; END_IF;
END_CASE;
`;

const STOP_BLOCK = `
// 停止：寫在 CASE 之後，最後寫入的值算數
IF Stop THEN
  Step := 0;
END_IF;
`;

function source(o: { mixS: number; fillB?: boolean; stop?: boolean }): string {
  const fillB = o.fillB ?? true;
  return `${HEAD}${fillB ? FILL_B : FILL_B_GAP}${CASE_TAIL}${o.stop ? STOP_BLOCK : ''}
tMix(IN := (Step = 3), PT := T#${o.mixS}s);

// 輸出：每個輸出只在這裡寫一次
ValveA     := (Step = 1);
ValveB     := ${fillB ? '(Step = 2);' : 'FALSE;        // 哪一步要打開 B 閥？'}
Agitator   := (Step = 3);
DrainValve := (Step = 4);
`;
}

/** The complete program of steps 1–2 and the starting point of step 4. */
export const SRC_COMPLETE = source({ mixS: 10 });
/** Step 3: branch 2 and the B valve are left for the learner. */
export const SRC_FILL_B_GAP = source({ mixS: 10, fillB: false });
/** Step 4 solved. */
export const SRC_MIX_5S = source({ mixS: 5 });
/** Step 5: starting point (no reaction to Stop yet). */
export const SRC_NO_STOP = SRC_MIX_5S;
/** Step 5 solved, and the sandbox of the last step. */
export const SRC_WITH_STOP = source({ mixS: 5, stop: true });

export interface Compiled {
  ok: boolean;
  program: StProgram | null;
  errors: { line: number; message: string }[];
  warnings: string[];
}

/** Compile learner code against the cell's tag table. */
export function compile(src: string): Compiled {
  const plc = new PlcRuntime({ tags: BATCH_TAGS, scanMs: SCAN_MS });
  const r = compileST(src, { tags: plc.tags });
  if (!r.ok) return { ok: false, program: null, errors: r.errors.map((e) => ({ line: e.line, message: e.message })), warnings: [] };
  return { ok: true, program: r.program, errors: [], warnings: r.warnings.map((w) => w.message) };
}

// ---------------------------------------------------------------- the cell

/** Tank capacity and feed rates: A and B take 6 s each for 40 %, draining takes about 8 s. */
export const TANK = { area: 0.5, height: 1.2, flowA: 0.04, flowB: 0.04, drainFlow: 0.12 } as const;
export const CAPACITY_M3 = TANK.area * TANK.height;

export interface BatchReport {
  index: number;
  /** Litres of A and B in the tank when draining began. */
  litresA: number;
  litresB: number;
  /** A : B as a number (1 = equal parts); Infinity without B. */
  ratio: number;
  mixedS: number;
  overflowed: boolean;
  fedWhileDraining: boolean;
  /** Made by the program alone: no stop request, no manual draining on the way. */
  clean: boolean;
  record: BatchRecord;
}

export interface CellInputs { start: boolean; stop: boolean; manualDrain: boolean }

/**
 * Tank + controller, advanced one scan (10 ms) at a time: plant → inputs → scan → outputs. Build
 * a new cell for every program download: the plant then starts empty and the PLC cold.
 */
export class BatchCell {
  readonly tank: BatchTank;
  readonly plc: PlcRuntime;
  readonly inputs: CellInputs = { start: false, stop: false, manualDrain: false };
  readonly reports: BatchReport[] = [];
  /** Seconds since the cell was built. */
  time = 0;
  /** Seconds the controller has been in the present step. */
  stepAge = 0;
  /** The tank ran over at least once. */
  spilled = false;
  private dirty = false;
  private stepWas = 0;

  constructor(readonly program: StProgram) {
    this.tank = new BatchTank({ ...TANK });
    this.tank.tank.emptyLevel = 0.01 * TANK.height;       // "empty" at 1 %, where the program stops draining
    this.plc = new PlcRuntime({ tags: BATCH_TAGS, scanMs: SCAN_MS });
    this.plc.load('main', program);
  }

  get step(): number { return this.plc.tags.num('Step'); }
  /** Elapsed time of the mixing timer in s (0 when the program has no `tMix`). */
  get mixElapsedS(): number {
    try {
      const v = this.program.getVar('tMix.ET');
      return typeof v === 'number' ? v / 1000 : 0;
    } catch { return 0; }
  }
  get level(): number { return this.tank.fill * 100; }
  out(name: 'ValveA' | 'ValveB' | 'Agitator' | 'DrainValve'): boolean { return this.plc.getOutput(name) === true; }
  /** All four outputs are off. */
  get allOff(): boolean { return !this.out('ValveA') && !this.out('ValveB') && !this.out('Agitator') && !this.out('DrainValve'); }
  /** Nothing in the tank and nothing going on. */
  get idleEmpty(): boolean { return this.tank.empty && !this.tank.draining && this.step === 0; }

  tick(): void {
    const dt = SCAN_MS / 1000;
    const i = this.inputs;
    const before = this.tank.batches.length;
    this.tank.step({
      valveA: this.out('ValveA'), valveB: this.out('ValveB'), agitator: this.out('Agitator'),
      drain: this.out('DrainValve') || i.manualDrain,
    }, dt);
    if (this.tank.overflow) this.spilled = true;
    if ((i.stop || i.manualDrain) && !(this.tank.empty && !this.tank.draining)) this.dirty = true;
    if (this.tank.batches.length > before) {
      const record = this.tank.batches[this.tank.batches.length - 1];
      this.reports.push({
        index: record.index,
        litresA: record.volumeA * 1000,
        litresB: record.volumeB * 1000,
        ratio: record.volumeB > 1e-9 ? record.volumeA / record.volumeB : Infinity,
        mixedS: record.mixedS,
        overflowed: record.overflowed,
        fedWhileDraining: record.fedWhileDraining,
        clean: !this.dirty,
        record,
      });
      this.dirty = false;
    }
    this.plc.setInput('Start', i.start);
    this.plc.setInput('Stop', i.stop);
    this.plc.setInput('Level', this.level);
    this.plc.scan();
    const s = this.step;
    this.stepAge = s === this.stepWas ? this.stepAge + dt : 0;
    this.stepWas = s;
    this.time += dt;
  }

  /** Run for `seconds`, or until `until()` holds. Returns true when the condition was met. */
  run(seconds: number, until?: () => boolean): boolean {
    const n = Math.round((seconds * 1000) / SCAN_MS);
    for (let k = 0; k < n; k++) {
      this.tick();
      if (until?.()) return true;
    }
    return !until;
  }

  get lastReport(): BatchReport | null { return this.reports[this.reports.length - 1] ?? null; }
}

// ---------------------------------------------------------------- judges

export interface Verdict { ok: boolean; reason: string }
const OK: Verdict = { ok: true, reason: '' };
const no = (reason: string): Verdict => ({ ok: false, reason });

export const RATIO_TOLERANCE = 0.05;
export const MIX_TARGET_S = 5;
export const MIX_TOLERANCE_S = 0.3;

/** Task of step 3: a batch made by the program alone with A : B = 1 : 1 (±5 %), and not drained unmixed. */
export function judgeRatio(r: BatchReport | null): Verdict {
  if (!r) return no('還沒有完成的批次。');
  if (!r.clean) return no('這一批中途被停止或手動排空，不算。再跑一批完整的。');
  if (r.overflowed) return no('這一批溢流了：B 閥沒有在該關的時候關。');
  if (r.fedWhileDraining) return no('排料時進料閥還開著。');
  if (r.litresA + r.litresB < 0.2 * CAPACITY_M3 * 1000) return no('這一批的量太少了。');
  if (!(Math.abs(r.ratio - 1) <= RATIO_TOLERANCE)) {
    return no(`A：B = ${r.litresA.toFixed(0)} L：${r.litresB.toFixed(0)} L，不是 1：1。B 料要加到 Level 80 %。`);
  }
  if (r.mixedS < 1) return no('這一批沒有攪拌就排掉了：加完 B 料之後，下一步應該是攪拌（步驟 3）。');
  return OK;
}

/** Task of step 4: a clean batch that was mixed for 5 s (±0.3 s). */
export function judgeMixTime(r: BatchReport | null): Verdict {
  const base = judgeRatio(r);
  if (!base.ok || !r) return base;
  if (Math.abs(r.mixedS - MIX_TARGET_S) > MIX_TOLERANCE_S) return no(`這一批攪拌了 ${r.mixedS.toFixed(1)} s，要求是 ${MIX_TARGET_S} s。`);
  return OK;
}

/**
 * Task of step 5, checked on a fresh cell: in every step a stop request must switch all outputs
 * off and bring the sequence back to step 0 within two scans, Stop must win over Start, the
 * sequence must not resume by itself, and a normal batch must still work.
 */
export function judgeAbort(src: string): Verdict {
  const c = compile(src);
  if (!c.ok || !c.program) return no('程式還有編譯錯誤。');
  const names = ['待機', '加 A 料', '加 B 料', '攪拌', '排空'];
  for (let target = 1; target <= 4; target++) {
    const again = compile(src).program!;            // every run needs its own instance (own timer)
    const cell = new BatchCell(again);
    cell.inputs.start = true;
    cell.run(0.2);
    cell.inputs.start = false;
    if (!cell.run(60, () => cell.step === target && cell.stepAge >= 0.5)) {
      return no(`正常流程走不到步驟 ${target}（${names[target]}）：先確認不按停止時批次能跑完。`);
    }
    cell.inputs.stop = true;
    cell.run(0.02);
    if (cell.step !== 0 || !cell.allOff) {
      return no(`在步驟 ${target}（${names[target]}）按停止：${cell.step !== 0 ? `Step 還是 ${cell.step}` : '還有輸出開著'}。`);
    }
    cell.inputs.start = true;                       // Start and Stop together: Stop must win
    cell.run(0.5);
    if (cell.step !== 0 || !cell.allOff) return no('Stop 和 Start 同時為 TRUE 時又啟動了：停止要優先，把它放在 CASE 之後處理。');
    cell.inputs.start = false;
    cell.inputs.stop = false;
    cell.run(2);
    if (cell.step !== 0 || !cell.allOff) return no('放開停止後，流程自己又動了起來：停止後要留在步驟 0，等下一次啟動。');
  }
  const cell = new BatchCell(compile(src).program!);
  cell.inputs.start = true;
  cell.run(0.2);
  cell.inputs.start = false;
  if (!cell.run(90, () => cell.reports.length > 0) || !judgeRatio(cell.lastReport).ok) {
    return no('加了停止之後，正常的批次跑不完了。');
  }
  return OK;
}

/** Headless run of one batch from an empty cell (for tests and for checking a download). */
export function runOneBatch(src: string, maxS = 90): { cell: BatchCell; report: BatchReport | null } | null {
  const c = compile(src);
  if (!c.ok || !c.program) return null;
  const cell = new BatchCell(c.program);
  cell.inputs.start = true;
  cell.run(0.2);
  cell.inputs.start = false;
  cell.run(maxS, () => cell.reports.length > 0);
  return { cell, report: cell.lastReport };
}

// ---------------------------------------------------------------- step 6: one circuit, several languages

export const LANG_TAGS: TagDef[] = [
  { name: 'Start', type: 'BOOL', kind: 'input', address: '%I0.0', comment: 'S1 啟動 (NO)' },
  { name: 'StopPB', type: 'BOOL', kind: 'input', address: '%I0.1', comment: 'S2 停止 (NC)', initial: true },
  { name: 'Motor', type: 'BOOL', kind: 'output', address: '%Q0.0', comment: '馬達' },
];
export const LANG_ST = `// 啟動／停止自保持
Motor := (Start OR Motor) AND StopPB;
`;
export const langLadder = (): LadderProgram => ld(`
// 啟動／停止自保持
(Start | Motor) & StopPB => Motor
`);
export function langSt(): StProgram {
  const r = compileST(LANG_ST, { tags: new PlcRuntime({ tags: LANG_TAGS, scanMs: SCAN_MS }).tags });
  if (!r.ok) throw new Error(r.errors[0].message);
  return r.program;
}
