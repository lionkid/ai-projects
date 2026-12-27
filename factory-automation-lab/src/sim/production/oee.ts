/**
 * OEE (Overall Equipment Effectiveness) = Availability × Performance × Quality.
 *
 *   Availability = run time / planned production time
 *   Performance  = (ideal cycle time × total count) / run time
 *   Quality      = good count / total count
 *
 * Planned production time excludes planned breaks; run time is planned production time minus
 * all stops. The product simplifies to (good count × ideal cycle time) / planned production
 * time: the share of the planned time that made good parts at full speed.
 */

export interface OeeInput {
  /** Shift length minus planned breaks, seconds. */
  plannedProductionTimeS: number;
  /** Planned production time minus stop time (breakdowns, changeovers, waiting), seconds. */
  runTimeS: number;
  /** Fastest possible time per part (nameplate), seconds. */
  idealCycleTimeS: number;
  /** Parts produced, good and bad. */
  totalCount: number;
  goodCount: number;
}

export type OeeIssueCode = 'invalid-input' | 'run-time-exceeds-planned' | 'good-exceeds-total' | 'performance-above-100';

export interface OeeIssue {
  code: OeeIssueCode;
  detail: string;
}

export interface OeeResult {
  /** 0–1. */
  availability: number;
  /** 0–1 normally; above 1 means the ideal cycle time is set too long (see `issues`). */
  performance: number;
  /** 0–1. */
  quality: number;
  /** availability × performance × quality. */
  oee: number;
  /** Where the planned production time went, in seconds. The four numbers add up to the planned production time. */
  losses: {
    /** Time not running: planned production time − run time. */
    availabilityLossS: number;
    /** Time lost to slow cycles and small stops: run time − ideal cycle time × total count. */
    performanceLossS: number;
    /** Time spent making rejects: ideal cycle time × (total − good). */
    qualityLossS: number;
    /** Time that made good parts at ideal speed: ideal cycle time × good count. */
    fullyProductiveTimeS: number;
  };
  /** Ideal cycle time × total count: how long the output would have taken at ideal speed. */
  netRunTimeS: number;
  rejectCount: number;
  /** Inconsistent inputs; empty when everything is plausible. */
  issues: OeeIssue[];
}

/**
 * Compute OEE and its time-loss breakdown.
 *
 *   computeOee({ plannedProductionTimeS: 420 * 60, runTimeS: 373 * 60, idealCycleTimeS: 1.0, totalCount: 19271, goodCount: 18848 })
 *   // → availability 0.8881, performance 0.8611, quality 0.9780, oee 0.7479
 */
export function computeOee(input: OeeInput): OeeResult {
  const { plannedProductionTimeS: planned, runTimeS: run, idealCycleTimeS: ideal, totalCount: total, goodCount: good } = input;
  const issues: OeeIssue[] = [];
  const numbers = [planned, run, ideal, total, good];
  if (numbers.some((n) => !Number.isFinite(n) || n < 0)) {
    issues.push({ code: 'invalid-input', detail: 'All inputs must be finite and not negative.' });
    return { availability: 0, performance: 0, quality: 0, oee: 0, losses: { availabilityLossS: 0, performanceLossS: 0, qualityLossS: 0, fullyProductiveTimeS: 0 }, netRunTimeS: 0, rejectCount: 0, issues };
  }
  if (run > planned) issues.push({ code: 'run-time-exceeds-planned', detail: `Run time (${run} s) is longer than the planned production time (${planned} s).` });
  if (good > total) issues.push({ code: 'good-exceeds-total', detail: `Good count (${good}) is larger than total count (${total}).` });
  const netRunTimeS = ideal * total;
  const availability = planned > 0 ? run / planned : 0;
  const performance = run > 0 ? netRunTimeS / run : 0;
  const quality = total > 0 ? good / total : 0;
  if (performance > 1 + 1e-9) issues.push({ code: 'performance-above-100', detail: 'More parts than the ideal cycle time allows: the ideal cycle time is set too long (or the count is wrong).' });
  return {
    availability, performance, quality, oee: availability * performance * quality,
    losses: { availabilityLossS: planned - run, performanceLossS: run - netRunTimeS, qualityLossS: ideal * (total - good), fullyProductiveTimeS: ideal * good },
    netRunTimeS, rejectCount: total - good, issues,
  };
}

/**
 * TEEP (Total Effective Equipment Performance) = OEE × utilization, where utilization = planned
 * production time / all calendar time. OEE asks "how well did we use the time we planned?",
 * TEEP "how much of all time is productive?" (hidden capacity).
 */
export function computeTeep(oee: number, plannedProductionTimeS: number, allTimeS: number): { utilization: number; teep: number } {
  const utilization = allTimeS > 0 ? plannedProductionTimeS / allTimeS : 0;
  return { utilization, teep: oee * utilization };
}

/**
 * Often quoted "world class" OEE: 90 % availability × 95 % performance × 99.9 % quality ≈ 85 %
 * (from the TPM literature, where the quality figure is given as 99 % or 99.9 %; the course uses
 * 99.9 %). A benchmark for discussion, not a standard; many plants run near 60 %.
 */
export const OEE_WORLD_CLASS = { availability: 0.9, performance: 0.95, quality: 0.999, oee: 0.85 } as const;

export type OeeFactor = 'availability' | 'performance' | 'quality';

/** The Six Big Losses of TPM. */
export type BigLoss = 'equipment-failure' | 'setup-and-adjustments' | 'idling-and-minor-stops' | 'reduced-speed' | 'process-defects' | 'reduced-yield';

/** Which OEE factor each of the Six Big Losses reduces. */
export const SIX_BIG_LOSSES: readonly { loss: BigLoss; factor: OeeFactor; name: string; alsoKnownAs: string }[] = [
  { loss: 'equipment-failure', factor: 'availability', name: 'Equipment failure', alsoKnownAs: 'Unplanned stops' },
  { loss: 'setup-and-adjustments', factor: 'availability', name: 'Setup and adjustments', alsoKnownAs: 'Planned stops (changeovers)' },
  { loss: 'idling-and-minor-stops', factor: 'performance', name: 'Idling and minor stops', alsoKnownAs: 'Small stops' },
  { loss: 'reduced-speed', factor: 'performance', name: 'Reduced speed', alsoKnownAs: 'Slow cycles' },
  { loss: 'process-defects', factor: 'quality', name: 'Process defects', alsoKnownAs: 'Production rejects' },
  { loss: 'reduced-yield', factor: 'quality', name: 'Reduced yield', alsoKnownAs: 'Startup rejects' },
];

/** The OEE factor a loss belongs to. */
export function lossFactor(loss: BigLoss): OeeFactor {
  return SIX_BIG_LOSSES.find((l) => l.loss === loss)!.factor;
}

/** Learner-facing (zh-TW) name and meaning of an OEE factor. */
export function describeOeeFactor(factor: OeeFactor): string {
  switch (factor) {
    case 'availability': return '稼動率（Availability）＝ 運轉時間 ÷ 計畫生產時間。被停機吃掉：故障、換線調整。';
    case 'performance': return '產能效率（Performance，也稱性能）＝ 理想週期時間 × 總產量 ÷ 運轉時間。被速度吃掉：短暫停機、速度降低。';
    case 'quality': return '良率（Quality）＝ 良品數 ÷ 總產量。被不良品吃掉：製程不良、開機不良。';
  }
}

/** Learner-facing (zh-TW) explanation of one of the Six Big Losses. */
export function describeBigLoss(loss: BigLoss): string {
  switch (loss) {
    case 'equipment-failure': return '故障：設備壞掉而停下來，要修好才能再生產。計畫生產時間照算、運轉時間減少，影響稼動率。';
    case 'setup-and-adjustments': return '換線調整：換模、換料、換產品以及之後的調機。它沒有從計畫生產時間扣掉，所以算停機，影響稼動率。';
    case 'idling-and-minor-stops': return '短暫停機：卡料、感測器誤動作等一兩分鐘內就排除、通常不會被記錄成停機的短暫停頓。影響產能效率。';
    case 'reduced-speed': return '速度降低：機器有在跑，但比理想週期時間慢。影響產能效率。';
    case 'process-defects': return '製程不良：穩定生產中產生的報廢品與重工品。影響良率。';
    case 'reduced-yield': return '開機不良：開機或換線後、製程穩定前產生的不良品。影響良率。';
  }
}

/** Learner-facing (zh-TW) text for an input problem. */
export function describeOeeIssue(issue: OeeIssue): string {
  switch (issue.code) {
    case 'invalid-input': return '輸入值必須是不小於 0 的數字。';
    case 'run-time-exceeds-planned': return '運轉時間比計畫生產時間還長，請檢查停機時間有沒有算錯。';
    case 'good-exceeds-total': return '良品數比總產量還多，計數有誤。';
    case 'performance-above-100': return '產能效率超過 100 %：代表「理想週期時間」設得太寬鬆（機器實際上能跑得更快），OEE 會被高估。';
  }
}
