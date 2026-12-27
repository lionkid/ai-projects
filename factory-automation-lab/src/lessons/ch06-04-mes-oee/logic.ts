/** Lesson ch06-04: models and checks that do not touch the DOM. */
import {
  ProductionLine, computeOee, simulateOrderFlow,
  type ImprovementKind, type LineTimeKind, type OeeInput, type OeeResult, type OrderFlow, type ProductionLineConfig,
} from '@/sim/production';

export const pct = (ratio: number, digits = 1): string => `${(ratio * 100).toFixed(digits)} %`;
export const thousands = (n: number): string => Math.round(n).toLocaleString('en-US');
export const minutes = (s: number): string => (s / 60).toFixed(1);

/* ---------------------------------------------------------------- step 1: dispatch a work order */

export const ORDER = { orderId: 'PO-2041', material: '瓶裝水 600 ml', quantity: 12000, volumeMl: 600, due: '今天下班前' } as const;

export interface Recipe { id: string; number: number; volumeMl: number }
export const RECIPES: readonly Recipe[] = [
  { id: 'WATER-330', number: 11, volumeMl: 330 },
  { id: 'WATER-600', number: 12, volumeMl: 600 },
  { id: 'WATER-1500', number: 13, volumeMl: 1500 },
];
/** Largest work order the form accepts (more than one shift can make). */
export const MAX_TARGET = 20000;
/** The PLC stops the line after this many rejects in a row. */
export const REJECT_STREAK = 50;
/** More good bottles than this above the order counts as overproduction. */
export const SURPLUS_LIMIT = 500;

export type DispatchOutcome = 'completed' | 'short' | 'overproduced' | 'wrong-recipe';

export interface WorkOrderRun {
  recipe: Recipe;
  line: ProductionLine;
  /** Line time at which the job ends: target reached, shift over, or stopped by the reject streak. */
  endS: number;
  flow: OrderFlow;
  outcome: DispatchOutcome;
}

/** Earliest line time at which `count` bottles have been made (or the end of the shift). */
function timeOfCount(line: ProductionLine, count: number): number {
  let lo = 0;
  let hi = line.config.shiftLengthS;
  line.seek(hi);
  if (line.counters.totalCount < count) return hi;
  while (hi - lo > 0.01) {
    const mid = (lo + hi) / 2;
    line.seek(mid);
    if (line.counters.totalCount >= count) hi = mid; else lo = mid;
  }
  return hi;
}

/** Produce one work order. The number of rejects is whatever the simulated line delivers. */
export function runWorkOrder(recipeId: string, target: number): WorkOrderRun {
  const recipe = RECIPES.find((r) => r.id === recipeId);
  if (!recipe) throw new Error(`unknown recipe ${recipeId}`);
  const right = recipe.volumeMl === ORDER.volumeMl;
  // A wrong fill volume makes the inspection station reject every bottle.
  const line = new ProductionLine({ seed: 5, changeovers: [], rejectRate: right ? 0.02 : 1 });
  const endS = timeOfCount(line, right ? target : Math.min(target, REJECT_STREAK));
  line.seek(endS);
  const flow = simulateOrderFlow(
    { orderId: ORDER.orderId, material: ORDER.material, quantity: ORDER.quantity, dueDate: '' },
    {
      line: 'Line1', recipe: recipe.id, recipeNumber: recipe.number, setpoints: { fillVolumeMl: recipe.volumeMl },
      expectedScrapRate: Math.max(0, 1 - ORDER.quantity / target), actual: line.oeeInput(),
    },
  );
  const outcome: DispatchOutcome = !right ? 'wrong-recipe'
    : !flow.report.completed ? 'short'
      : flow.report.goodQuantity - ORDER.quantity > SURPLUS_LIMIT ? 'overproduced' : 'completed';
  return { recipe, line, endS, flow, outcome };
}

/* ---------------------------------------------------------------- step 2: compute OEE from a shift */

/** The shift of steps 2 and 5. Waiting for material is switched off to keep the exercise readable. */
export const SHIFT_CONFIG: Partial<ProductionLineConfig> = {
  seed: 4, mtbfS: 60 * 60, mttrS: 9 * 60, microStopsPerHour: 18, microStopDurationS: 18, speedFactor: 0.94,
  rejectRate: 0.03, starvedPerHour: 0, blockedPerHour: 0,
};

export interface ShiftData {
  line: ProductionLine;
  input: OeeInput;
  result: OeeResult;
  durationsS: Record<LineTimeKind, number>;
}

export function finishedShift(config: Partial<ProductionLineConfig>): ShiftData {
  const line = new ProductionLine(config);
  line.runToEnd();
  return shiftDataOf(line);
}

function shiftDataOf(line: ProductionLine): ShiftData {
  line.runToEnd();
  return { line, input: line.oeeInput(), result: line.oee(), durationsS: line.durationsS };
}

/** Evaluate `+ - * / ( )` arithmetic; also accepts × ÷ and thousands separators. Null when malformed. */
export function evaluate(text: string): number | null {
  const s = text.replace(/[\s,，]/g, '').replace(/[×xX＊]/g, '*').replace(/[÷／]/g, '/').replace(/（/g, '(').replace(/）/g, ')').replace(/－/g, '-');
  if (!s) return null;
  let i = 0;
  const fail = (): never => { throw new Error('syntax'); };
  const atom = (): number => {
    if (s[i] === '-') { i++; return -atom(); }
    if (s[i] === '(') {
      i++;
      const v = sum();
      if (s[i++] !== ')') fail();
      return v;
    }
    const m = /^(\d+\.?\d*|\.\d+)/.exec(s.slice(i));
    if (!m) return fail();
    i += m[0].length;
    return Number(m[0]);
  };
  const product = (): number => {
    let v = atom();
    while (s[i] === '*' || s[i] === '/') { const op = s[i++]; const w = atom(); v = op === '*' ? v * w : v / w; }
    return v;
  };
  const sum = (): number => {
    let v = product();
    while (s[i] === '+' || s[i] === '-') { const op = s[i++]; const w = product(); v = op === '+' ? v + w : v - w; }
    return v;
  };
  try {
    const v = sum();
    return i === s.length && Number.isFinite(v) ? v : null;
  } catch { return null; }
}

/** Read an answer as a percentage: `88.1`, `88.1 %`, `0.881` and `370/420` all mean 88.1. */
export function readPercent(text: string): number | null {
  const t = text.trim();
  const explicit = /[%％]$/.test(t);
  const v = evaluate(explicit ? t.slice(0, -1) : t);
  if (v === null) return null;
  // No factor of a real shift is below 2 %, so a small bare number must be a ratio.
  return !explicit && Math.abs(v) <= 2 ? v * 100 : v;
}

export type OeeField = 'availability' | 'performance' | 'quality' | 'oee';
export const OEE_FIELDS: readonly OeeField[] = ['availability', 'performance', 'quality', 'oee'];
export const TOLERANCE_POINTS = 1;

export interface FieldVerdict { ok: boolean; text: string }

/** Check one answer (in percent) and recognise the usual mistakes. */
export function judge(field: OeeField, answer: number | null, d: ShiftData): FieldVerdict {
  if (answer === null) return { ok: false, text: '還沒有可讀的數字' };
  const near = (ratio: number): boolean => Math.abs(answer - ratio * 100) <= TOLERANCE_POINTS;
  if (near(d.result[field])) return { ok: true, text: `正確（${pct(d.result[field])}）` };
  const { plannedProductionTimeS: planned, runTimeS: run, idealCycleTimeS: ideal, totalCount: total, goodCount: good } = d.input;
  const shift = planned + d.durationsS.idle;
  const pureRun = d.durationsS.running;
  switch (field) {
    case 'availability':
      if (near(pureRun / planned)) return { ok: false, text: '你把短暫停機也扣掉了；它算在產能效率' };
      if (near(run / shift) || near((run + d.durationsS.idle) / shift)) return { ok: false, text: '分母要先扣掉計畫休息' };
      return { ok: false, text: '運轉時間 = 計畫生產時間 − 故障 − 換線' };
    case 'performance':
      if (near((ideal * good) / run)) return { ok: false, text: '這裡用總產量，不是良品數' };
      if (near((ideal * total) / pureRun)) return { ok: false, text: '運轉時間要包含短暫停機' };
      if (near((ideal * total) / planned)) return { ok: false, text: '分母是運轉時間，不是計畫生產時間' };
      return { ok: false, text: '檢查單位：理想週期是秒，時間是分鐘' };
    case 'quality':
      return { ok: false, text: '良品數 ÷ 總產量' };
    case 'oee':
      if (near((d.result.availability + d.result.performance + d.result.quality) / 3)) return { ok: false, text: '是相乘，不是平均' };
      return { ok: false, text: '三個因子相乘（先換成小數）' };
  }
}

/* ---------------------------------------------------------------- step 4: which improvement pays most */

export const OPTIONS: readonly { kind: ImprovementKind; name: string; change: string; factor: string }[] = [
  { kind: 'quick-changeover', name: '縮短換線', change: '換線時間減半', factor: '稼動率' },
  { kind: 'minor-stops', name: '減少短暫停機', change: '卡瓶、誤觸次數減半', factor: '產能效率' },
  { kind: 'quality', name: '降低不良', change: '不良率與換線後報廢減半', factor: '良率' },
  { kind: 'preventive-maintenance', name: '減少故障', change: '故障間隔加倍、修復時間少三成', factor: '稼動率' },
];

export const IMPROVE_CONFIG: Partial<ProductionLineConfig> = {
  seed: 12, mtbfS: 40 * 60, mttrS: 10 * 60, microStopsPerHour: 36, microStopDurationS: 15, speedFactor: 0.96,
  rejectRate: 0.03, starvedPerHour: 0, blockedPerHour: 0,
};
export const ROUNDS = 2;

export interface Trial { data: ShiftData; gain: number }

/**
 * Two rounds of continuous improvement. A decision needs all four trials of the round; a wrong
 * one discards them, so the answer has to come from comparing results.
 */
export class ImprovementStudy {
  /** Baseline of every round reached so far; the last one is the current line. */
  readonly baselines: ShiftData[] = [finishedShift(IMPROVE_CONFIG)];
  readonly adopted: ImprovementKind[] = [];
  private trials = new Map<ImprovementKind, Trial>();

  get base(): ShiftData { return this.baselines[this.baselines.length - 1]; }
  get done(): boolean { return this.adopted.length >= ROUNDS; }
  get canDecide(): boolean { return !this.done && this.trials.size === OPTIONS.length; }
  trial(kind: ImprovementKind): Trial | undefined { return this.trials.get(kind); }

  run(kind: ImprovementKind): Trial | null {
    if (this.done) return null;
    const data = shiftDataOf(this.base.line.withImprovement(kind));
    const t = { data, gain: data.result.oee - this.base.result.oee };
    this.trials.set(kind, t);
    return t;
  }

  /** Decide for one option. Returns how many OEE points better the best option would have been (0 = right). */
  adopt(kind: ImprovementKind): number | null {
    if (!this.canDecide) return null;
    const best = Math.max(...[...this.trials.values()].map((t) => t.gain));
    const mine = this.trials.get(kind)!;
    const missed = best - mine.gain;
    if (missed > 0) { this.trials.clear(); return missed; }
    this.adopted.push(kind);
    // The last round's comparison stays on show.
    if (!this.done) this.trials.clear();
    this.baselines.push(mine.data);
    return 0;
  }
}

export function lowestFactor(r: OeeResult): string {
  const f: [string, number][] = [['稼動率', r.availability], ['產能效率', r.performance], ['良率', r.quality]];
  return f.sort((a, b) => a[1] - b[1])[0][0];
}

/* ---------------------------------------------------------------- step 5: the same shift, other definitions */

/** Recompute the OEE of a shift with another ideal cycle time, optionally treating changeovers as planned stops. */
export function restate(d: ShiftData, idealCycleTimeS: number, changeoverIsPlanned: boolean): OeeResult {
  return computeOee({
    ...d.input, idealCycleTimeS,
    plannedProductionTimeS: d.input.plannedProductionTimeS - (changeoverIsPlanned ? d.durationsS.changeover : 0),
  });
}
