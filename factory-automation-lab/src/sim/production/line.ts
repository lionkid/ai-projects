/**
 * Shift simulator for one production line, deterministic for a seed.
 *
 * The whole shift is generated up front, then `step(dtS)` only moves the clock, so results do
 * not depend on how time is sliced and two lines with the same seed can be compared event by
 * event ("what if changeovers took half as long?").
 *
 * States: `running`; `down` with a reason (`breakdown`, `changeover`, `starved` = waiting for
 * material from upstream, `blocked` = downstream is full); `micro-stop` (a jam cleared within
 * seconds; counted as run time, so it costs Performance, not Availability); `idle` (planned
 * break, not part of the planned production time).
 */
import { createRng, type Rng } from '@/sim/util';
import { computeOee, type BigLoss, type OeeFactor, type OeeInput, type OeeResult } from './oee';

export type LineState = 'running' | 'down' | 'idle' | 'micro-stop';
export type DownReason = 'breakdown' | 'changeover' | 'starved' | 'blocked';

export interface LineSegment {
  startS: number;
  endS: number;
  state: LineState;
  /** Only for `down`. */
  reason?: DownReason;
  /** True when this segment continues a stop that was interrupted by a planned break. */
  continued?: boolean;
}

export interface ProductionLineConfig {
  /** Same seed, same shift. */
  seed: number;
  shiftLengthS: number;
  /** Planned breaks (shift time). During a break everything pauses, repairs included. */
  plannedBreaks: { startS: number; durationS: number }[];
  /** Nameplate time per part, seconds. */
  idealCycleTimeS: number;
  /** Actual speed while running as a fraction of ideal speed (0–1]. */
  speedFactor: number;
  /** Mean time from the end of a repair to the next breakdown, seconds (0 = never fails). */
  mtbfS: number;
  /** Mean time to repair, seconds. */
  mttrS: number;
  /** Product changeovers at fixed shift times. */
  changeovers: { atS: number; durationS: number }[];
  /** Short jams per hour of up time (mean; the gaps between them are exponentially distributed). */
  microStopsPerHour: number;
  /** Mean length of a micro-stop, seconds. */
  microStopDurationS: number;
  /** Times per hour the line waits for material from upstream (mean), and the mean length of such a wait in seconds. */
  starvedPerHour: number;
  starvedDurationS: number;
  /** Times per hour the line cannot discharge because downstream is full (mean), and the mean length in seconds. */
  blockedPerHour: number;
  blockedDurationS: number;
  /** Fraction of parts rejected in steady production. */
  rejectRate: number;
  /** Parts scrapped while the process settles after each changeover. */
  startupRejects: number;
}

/**
 * A plausible discrete line for lessons: 8 h shift with 60 min of breaks, 1 s cycle. The numbers
 * are typical classroom values, not measurements of a real plant.
 */
export const DEFAULT_LINE_CONFIG: ProductionLineConfig = {
  seed: 1,
  shiftLengthS: 8 * 3600,
  plannedBreaks: [{ startS: 2 * 3600, durationS: 15 * 60 }, { startS: 4 * 3600, durationS: 30 * 60 }, { startS: 6.25 * 3600, durationS: 15 * 60 }],
  idealCycleTimeS: 1,
  speedFactor: 0.93,
  mtbfS: 45 * 60,
  mttrS: 6 * 60,
  changeovers: [{ atS: 3 * 3600, durationS: 20 * 60 }],
  microStopsPerHour: 12,
  microStopDurationS: 15,
  starvedPerHour: 1,
  starvedDurationS: 60,
  blockedPerHour: 0.5,
  blockedDurationS: 90,
  rejectRate: 0.02,
  startupRejects: 30,
};

export type ImprovementKind = 'preventive-maintenance' | 'quick-changeover' | 'material-flow' | 'minor-stops' | 'speed' | 'quality';

/** Improvement scenarios and the OEE factor each one is meant to raise. */
export const IMPROVEMENTS: readonly { kind: ImprovementKind; factor: OeeFactor; name: string; change: string }[] = [
  { kind: 'preventive-maintenance', factor: 'availability', name: 'Preventive maintenance', change: 'MTBF × 2, MTTR × 0.7' },
  { kind: 'quick-changeover', factor: 'availability', name: 'Quick changeover (SMED)', change: 'changeover duration × 0.5' },
  { kind: 'material-flow', factor: 'availability', name: 'Material flow / line balancing', change: 'starved and blocked events × 0.5' },
  { kind: 'minor-stops', factor: 'performance', name: 'Eliminate minor stops', change: 'micro-stops × 0.5' },
  { kind: 'speed', factor: 'performance', name: 'Restore design speed', change: 'half of the speed gap closed' },
  { kind: 'quality', factor: 'quality', name: 'Process capability', change: 'reject rate × 0.5, startup rejects × 0.5' },
];

/** Learner-facing (zh-TW) description of an improvement scenario. */
export function describeImprovement(kind: ImprovementKind): string {
  switch (kind) {
    case 'preventive-maintenance': return '預防／預知保養：故障間隔（MTBF）加倍、修復時間（MTTR）縮短三成 → 稼動率上升。';
    case 'quick-changeover': return '快速換線（SMED）：換線時間減半 → 稼動率上升。';
    case 'material-flow': return '改善物流與產線平衡：等料（starved）與堵料（blocked）次數減半 → 稼動率上升。';
    case 'minor-stops': return '減少短暫停機：卡料等短暫停頓次數減半 → 產能效率上升。';
    case 'speed': return '恢復設計速度：把實際速度與理想速度的差距縮小一半 → 產能效率上升。';
    case 'quality': return '提升製程能力：不良率與換線後的調機報廢都減半 → 良率上升。';
  }
}

export type LineTimeKind = 'running' | 'micro-stop' | 'breakdown' | 'changeover' | 'starved' | 'blocked' | 'idle';

export interface LineCounters {
  totalCount: number;
  goodCount: number;
  /** All rejects (process defects + startup rejects). */
  rejectCount: number;
  startupRejectCount: number;
  breakdowns: number;
  changeovers: number;
  microStops: number;
  starved: number;
  blocked: number;
}

interface Seg extends LineSegment { kind: LineTimeKind }
interface PptSeg { start: number; end: number; kind: LineTimeKind }

const KINDS: readonly LineTimeKind[] = ['running', 'micro-stop', 'breakdown', 'changeover', 'starved', 'blocked', 'idle'];
const EPS = 1e-9;
const stream = (seed: number, k: number): Rng => createRng((Math.imul(seed | 0, 0x9e3779b1) ^ Math.imul(k + 1, 0x85ebca6b)) >>> 0);
const exponential = (rng: Rng, mean: number): number => (mean > 0 && Number.isFinite(mean) ? -mean * Math.log(1 - rng.next()) : Infinity);
/** Stop lengths vary ±50 % around their mean. */
const around = (rng: Rng, mean: number): number => mean * (0.5 + rng.next());

export class ProductionLine {
  readonly config: ProductionLineConfig;
  private readonly segs: Seg[];
  /** Per segment: time by kind before it starts. */
  private readonly before: Record<LineTimeKind, number>[];
  /** Per part (in order of completion): 0 good, 1 process defect, 2 startup reject. */
  private readonly partClass: Uint8Array;
  private readonly defectsBefore: Uint32Array;
  private readonly startupBefore: Uint32Array;
  private t = 0;

  constructor(config: Partial<ProductionLineConfig> = {}) {
    const c: ProductionLineConfig = { ...DEFAULT_LINE_CONFIG, ...config };
    c.shiftLengthS = Math.max(0, c.shiftLengthS);
    c.speedFactor = Math.min(1, Math.max(0.01, c.speedFactor));
    c.idealCycleTimeS = Math.max(1e-3, c.idealCycleTimeS);
    c.rejectRate = Math.min(1, Math.max(0, c.rejectRate));
    this.config = c;
    this.segs = this.build();
    const sums: Record<LineTimeKind, number> = { running: 0, 'micro-stop': 0, breakdown: 0, changeover: 0, starved: 0, blocked: 0, idle: 0 };
    this.before = this.segs.map((s) => { const snapshot = { ...sums }; sums[s.kind] += s.endS - s.startS; return snapshot; });

    // Parts: one every (ideal cycle time / speed factor) seconds of running time.
    const rate = c.speedFactor / c.idealCycleTimeS;
    const n = Math.floor(sums.running * rate + EPS);
    this.partClass = new Uint8Array(n);
    this.defectsBefore = new Uint32Array(n + 1);
    this.startupBefore = new Uint32Array(n + 1);
    const quality = stream(c.seed, 5);
    let k = 0;
    let running = 0;
    let startupLeft = 0;
    for (const s of this.segs) {
      if (s.kind === 'changeover') startupLeft = Math.round(c.startupRejects);
      if (s.kind !== 'running') continue;
      running += s.endS - s.startS;
      const upTo = Math.min(n, Math.floor(running * rate + EPS));
      for (; k < upTo; k++) {
        const defect = quality.next() < c.rejectRate; // always drawn, so scenarios share the same sequence
        this.partClass[k] = startupLeft > 0 ? 2 : defect ? 1 : 0;
        if (startupLeft > 0) startupLeft--;
      }
    }
    for (let i = 0; i < n; i++) {
      this.defectsBefore[i + 1] = this.defectsBefore[i] + (this.partClass[i] === 1 ? 1 : 0);
      this.startupBefore[i + 1] = this.startupBefore[i] + (this.partClass[i] === 2 ? 1 : 0);
    }
  }

  /** Seconds since the start of the shift. */
  get timeS(): number { return this.t; }
  get finished(): boolean { return this.t >= this.config.shiftLengthS; }

  /** Advance the shift clock (stops at the end of the shift). */
  step(dtS: number): void {
    if (dtS > 0) this.t = Math.min(this.config.shiftLengthS, this.t + dtS);
  }
  /** Jump to a time within the shift (also backwards, e.g. for a scrubber). */
  seek(tS: number): void { this.t = Math.min(this.config.shiftLengthS, Math.max(0, tS)); }
  /** Run to the end of the shift. */
  runToEnd(): this { this.t = this.config.shiftLengthS; return this; }
  reset(): void { this.t = 0; }

  private index(): number {
    // Last segment that has started (binary search).
    let lo = 0;
    let hi = this.segs.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.segs[mid].startS <= this.t) lo = mid; else hi = mid - 1;
    }
    return lo;
  }

  /** The segment the line is in now. */
  get current(): LineSegment {
    const s = this.segs[this.index()];
    return s ? { startS: s.startS, endS: s.endS, state: s.state, reason: s.reason, continued: s.continued } : { startS: 0, endS: 0, state: 'idle' };
  }
  get state(): LineState { return this.current.state; }
  get reason(): DownReason | undefined { return this.current.reason; }

  /** State segments from the start of the shift up to now (the last one is cut at the current time). */
  get timeline(): LineSegment[] {
    const out: LineSegment[] = [];
    for (const s of this.segs) {
      if (s.startS >= this.t) break;
      out.push({ startS: s.startS, endS: Math.min(s.endS, this.t), state: s.state, reason: s.reason, continued: s.continued });
    }
    return out;
  }

  /** The whole shift, including what has not happened yet (for drawing a schedule in advance). */
  get fullTimeline(): LineSegment[] {
    return this.segs.map((s) => ({ startS: s.startS, endS: s.endS, state: s.state, reason: s.reason, continued: s.continued }));
  }

  /** Seconds spent in each kind of time so far. */
  get durationsS(): Record<LineTimeKind, number> {
    const i = this.index();
    const s = this.segs[i];
    const out = s ? { ...this.before[i] } : { running: 0, 'micro-stop': 0, breakdown: 0, changeover: 0, starved: 0, blocked: 0, idle: 0 };
    if (s) out[s.kind] += Math.min(this.t, s.endS) - s.startS;
    return out;
  }

  get counters(): LineCounters {
    const d = this.durationsS;
    const total = Math.min(this.partClass.length, Math.floor((d.running * this.config.speedFactor) / this.config.idealCycleTimeS + EPS));
    const defects = this.defectsBefore[total];
    const startup = this.startupBefore[total];
    const started = (kind: LineTimeKind): number => this.segs.reduce((n, s) => n + (s.kind === kind && !s.continued && s.startS < this.t ? 1 : 0), 0);
    return {
      totalCount: total, goodCount: total - defects - startup, rejectCount: defects + startup, startupRejectCount: startup,
      breakdowns: started('breakdown'), changeovers: started('changeover'), microStops: started('micro-stop'), starved: started('starved'), blocked: started('blocked'),
    };
  }

  /** The five numbers `computeOee` needs, for the shift so far. Micro-stops count as run time. */
  oeeInput(): OeeInput {
    const d = this.durationsS;
    const c = this.counters;
    return { plannedProductionTimeS: this.t - d.idle, runTimeS: d.running + d['micro-stop'], idealCycleTimeS: this.config.idealCycleTimeS, totalCount: c.totalCount, goodCount: c.goodCount };
  }

  /** OEE of the shift so far. */
  oee(): OeeResult { return computeOee(this.oeeInput()); }

  /**
   * Time lost to each of the Six Big Losses so far, seconds. Breakdowns, starved and blocked
   * are all "unplanned stops" here. The sum equals the planned production time minus the fully
   * productive time (apart from the fraction of a part in progress).
   */
  bigLossesS(): Record<BigLoss, number> {
    const d = this.durationsS;
    const c = this.counters;
    const ideal = this.config.idealCycleTimeS;
    return {
      'equipment-failure': d.breakdown + d.starved + d.blocked,
      'setup-and-adjustments': d.changeover,
      'idling-and-minor-stops': d['micro-stop'],
      'reduced-speed': d.running - c.totalCount * ideal,
      'process-defects': (c.rejectCount - c.startupRejectCount) * ideal,
      'reduced-yield': c.startupRejectCount * ideal,
    };
  }

  /**
   * A new line with the same seed and one improvement applied (see `IMPROVEMENTS`). The random
   * draws are shared with this line, so differences come from the improvement, not from luck.
   */
  withImprovement(kind: ImprovementKind): ProductionLine {
    const c = this.config;
    switch (kind) {
      case 'preventive-maintenance': return new ProductionLine({ ...c, mtbfS: c.mtbfS * 2, mttrS: c.mttrS * 0.7 });
      case 'quick-changeover': return new ProductionLine({ ...c, changeovers: c.changeovers.map((x) => ({ ...x, durationS: x.durationS * 0.5 })) });
      case 'material-flow': return new ProductionLine({ ...c, starvedPerHour: c.starvedPerHour * 0.5, blockedPerHour: c.blockedPerHour * 0.5 });
      case 'minor-stops': return new ProductionLine({ ...c, microStopsPerHour: c.microStopsPerHour * 0.5 });
      case 'speed': return new ProductionLine({ ...c, speedFactor: 1 - (1 - c.speedFactor) / 2 });
      case 'quality': return new ProductionLine({ ...c, rejectRate: c.rejectRate * 0.5, startupRejects: Math.round(c.startupRejects * 0.5) });
    }
  }

  // ------------------------------------------------------------------ generation

  private build(): Seg[] {
    const c = this.config;
    const shift = c.shiftLengthS;
    // Breaks: sorted, clipped to the shift, overlaps merged.
    const breaks: { start: number; end: number }[] = [];
    for (const b of c.plannedBreaks.map((x) => ({ start: Math.max(0, x.startS), end: Math.min(shift, x.startS + Math.max(0, x.durationS)) })).filter((x) => x.end > x.start).sort((a, b2) => a.start - b2.start)) {
      const last = breaks[breaks.length - 1];
      if (last && b.start <= last.end) last.end = Math.max(last.end, b.end); else breaks.push({ ...b });
    }
    /** Shift time → planned-production time (break time taken out). */
    const toPpt = (tS: number): number => tS - breaks.reduce((n, b) => n + Math.max(0, Math.min(tS, b.end) - b.start), 0);
    const ppt = toPpt(shift);

    // Layer 1: stops, on the planned-production clock. Every kind of stop has its own random stream and its own
    // clock (time from the end of one stop to the start of the next), so removing stops of one kind does not
    // reshuffle the others. A stop that falls due while another one is in progress starts right after it.
    const failures = stream(c.seed, 0);
    const starving = stream(c.seed, 1);
    const blocking = stream(c.seed, 2);
    const starvedGap = c.starvedPerHour > 0 ? 3600 / c.starvedPerHour : 0;
    const blockedGap = c.blockedPerHour > 0 ? 3600 / c.blockedPerHour : 0;
    const changeovers = c.changeovers.filter((x) => x.durationS > 0 && x.atS < shift).map((x) => ({ at: toPpt(Math.max(0, x.atS)), duration: x.durationS })).sort((a, b) => a.at - b.at);
    const layer1: PptSeg[] = [];
    let t = 0;
    let nextChangeover = 0;
    let dueBreakdown = exponential(failures, c.mtbfS);
    let dueStarved = exponential(starving, starvedGap);
    let dueBlocked = exponential(blocking, blockedGap);
    const stop = (kind: LineTimeKind, duration: number): void => {
      const end = Math.min(ppt, t + duration);
      if (end > t) layer1.push({ start: t, end, kind });
      t = end;
    };
    for (let guard = 0; t < ppt - EPS && guard < 100000; guard++) {
      const co = changeovers[nextChangeover];
      const dueChangeover = co ? co.at : Infinity;
      const next = Math.min(dueChangeover, dueBreakdown, dueStarved, dueBlocked);
      if (next > t) {
        const end = Math.min(next, ppt);
        layer1.push({ start: t, end, kind: 'running' });
        t = end;
        if (t >= ppt - EPS) break;
      }
      // The stop that fell due first goes first; on a tie: changeover, breakdown, starved, blocked.
      if (co && dueChangeover <= dueBreakdown && dueChangeover <= dueStarved && dueChangeover <= dueBlocked) { nextChangeover++; stop('changeover', co.duration); }
      else if (dueBreakdown <= dueStarved && dueBreakdown <= dueBlocked) { stop('breakdown', around(failures, c.mttrS)); dueBreakdown = t + exponential(failures, c.mtbfS); }
      else if (dueStarved <= dueBlocked) { stop('starved', around(starving, c.starvedDurationS)); dueStarved = t + exponential(starving, starvedGap); }
      else { stop('blocked', around(blocking, c.blockedDurationS)); dueBlocked = t + exponential(blocking, blockedGap); }
    }

    // Layer 2: micro-stops, generated independently on the same clock and only visible while the line is up.
    const jams = stream(c.seed, 3);
    const meanGap = c.microStopsPerHour > 0 ? 3600 / c.microStopsPerHour : 0;
    const micro: [number, number][] = [];
    if (meanGap > 0 && c.microStopDurationS > 0) {
      for (let m = exponential(jams, meanGap); m < ppt && micro.length < 100000;) {
        const d = around(jams, c.microStopDurationS);
        micro.push([m, Math.min(ppt, m + d)]);
        m += d + exponential(jams, meanGap);
      }
    }
    const layer2: PptSeg[] = [];
    let mi = 0;
    for (const s of layer1) {
      if (s.kind !== 'running') { layer2.push(s); continue; }
      let a = s.start;
      while (mi < micro.length && micro[mi][1] <= a) mi++; // hidden behind an earlier stop
      while (mi < micro.length && micro[mi][0] < s.end) {
        const from = Math.max(a, micro[mi][0]);
        const to = Math.min(s.end, micro[mi][1]);
        if (from > a) layer2.push({ start: a, end: from, kind: 'running' });
        if (to > from) layer2.push({ start: from, end: to, kind: 'micro-stop' });
        a = to;
        if (micro[mi][1] > s.end) break; // runs into the next stop
        mi++;
      }
      if (s.end > a) layer2.push({ start: a, end: s.end, kind: 'running' });
    }

    // Layer 3: put the breaks back in (shift time). A stop that spans a break is split in two.
    const out: Seg[] = [];
    const push = (start: number, end: number, kind: LineTimeKind, continued: boolean): void => {
      if (!(end > start)) return;
      const state: LineState = kind === 'running' ? 'running' : kind === 'micro-stop' ? 'micro-stop' : kind === 'idle' ? 'idle' : 'down';
      const seg: Seg = { startS: start, endS: end, state, kind };
      if (state === 'down') seg.reason = kind as DownReason;
      if (continued) seg.continued = true;
      out.push(seg);
    };
    let offset = 0;
    let bi = 0;
    const breakAt = (): number => (bi < breaks.length ? breaks[bi].start - offset : Infinity); // on the planned-production clock
    for (const s of layer2) {
      let a = s.start;
      let continued = false;
      while (breakAt() < s.end - EPS) {
        const at = Math.max(a, breakAt());
        push(a + offset, at + offset, s.kind, continued);
        if (at > a + EPS) continued = true;
        const b = breaks[bi++];
        push(at + offset, at + offset + (b.end - b.start), 'idle', false);
        offset += b.end - b.start;
        a = at;
      }
      push(a + offset, s.end + offset, s.kind, continued && s.kind !== 'running');
    }
    for (; bi < breaks.length; bi++) { const b = breaks[bi]; push(ppt + offset, ppt + offset + (b.end - b.start), 'idle', false); offset += b.end - b.start; }
    for (let i = 1; i < out.length; i++) out[i].startS = out[i - 1].endS; // no gaps from rounding
    if (out.length) out[out.length - 1].endS = shift;
    return out;
  }
}

/** The kinds of time a line can spend, in a fixed order for legends and stacked bars. */
export const LINE_TIME_KINDS: readonly LineTimeKind[] = KINDS;

/** Learner-facing (zh-TW) label of a kind of time. */
export function describeLineTime(kind: LineTimeKind): string {
  switch (kind) {
    case 'running': return '運轉中';
    case 'micro-stop': return '短暫停機';
    case 'breakdown': return '故障停機';
    case 'changeover': return '換線';
    case 'starved': return '等料（上游沒送料）';
    case 'blocked': return '堵料（下游滿了）';
    case 'idle': return '計畫休息';
  }
}
