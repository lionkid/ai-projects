/**
 * DOM-free model of lesson ch01-02: one bottle's signal from photo-eye B1 to a cloud dashboard.
 *
 *   conveyor → B1 → input filter → input image → program (CTU) → register → SCADA poll
 *            → edge gateway (publish rule) → broker / dashboard
 *
 * The conveyor gives the exact instant of every sensor edge and the PLC is a real `PlcRuntime`.
 * SCADA and MQTT are simplified to a poll timer, a publish rule and fixed transport times.
 * Everything runs on one event clock, so results do not depend on the frame rate.
 */
import { Conveyor } from '@/sim/process';
import { PlcRuntime, ld, type TagDef } from '@/sim/plc';

export const BOTTLE_M = 0.06;
export const BELT_M = 1.6;
export const B1_X = 0.6;
/** The shortest gap keeps two pulses apart by more than the slowest scan plus filter at top speed. */
export const MIN_GAP_M = 0.25;
export const MAX_GAP_M = 0.4;
/** Request + response between SCADA and the PLC, ms (a value chosen for this lesson). */
export const POLL_NET_MS = 10;
/** Gateway → broker → dashboard, ms (a value chosen for this lesson). */
export const CLOUD_NET_MS = 150;

/** Line rate the learner has to keep in the "count every bottle" task, m/s. */
export const REQUIRED_SPEED = 1.0;
export const BATCH = 100;
export const LATENCY_GOAL_MS = 1000;
export const LATENCY_SAMPLES = 10;

export const TAGS: TagDef[] = [
  { name: 'BottleAtInlet', type: 'BOOL', kind: 'input', address: '%I0.2', comment: 'B1 入口光電' },
  { name: 'BottleCount', type: 'INT', kind: 'memory', comment: '給上層讀的累計瓶數' },
];
export const PROGRAM = `
// 上升緣計數
BottleAtInlet => CTU C1 30000
// 把結果放到通訊讀得到的暫存器
TRUE => MOV C1.CV BottleCount
`;

export type PublishRule =
  | { type: 'interval'; everyS: number }
  /** Report by exception: publish once the value has moved by at least `delta`. */
  | { type: 'change'; delta: number };

export interface JourneyConfig {
  speed: number;
  scanMs: number;
  filterMs: number;
  pollS: number;
  publish: PublishRule;
}

export const DEFAULTS: JourneyConfig = {
  speed: 0.5, scanMs: 20, filterMs: 3, pollS: 1, publish: { type: 'interval', everyS: 5 },
};

/** The instants (s) at which one bottle's signal reached each station. */
export interface Trip {
  itemId: number;
  /** Beam interrupted. */
  edge: number;
  /** Input module reports 1 (after the filter). */
  filtered?: number;
  /** Copied into the input image. */
  image?: number;
  /** Count written to the register at the end of the scan, and its value. */
  counted?: number;
  n?: number;
  /** SCADA has received a value that includes this bottle. */
  scada?: number;
  /** The gateway published such a value; the dashboard shows it. */
  published?: number;
  shown?: number;
}

export interface Outcome { itemId: number; t0: number; t1: number; seen: boolean }
export interface Message { t: number; value: number; repeat: boolean }

export interface JourneyHooks {
  /** A signal changed at time `t`. */
  onSignal?(t: number, lane: 'phys' | 'filt' | 'img' | 'count', value: boolean | number): void;
  /** An input read (start of a scan) at time `t`. */
  onScan?(t: number): void;
  onPoll?(t: number, bit: boolean, count: number): void;
  onOutcome?(o: Outcome): void;
  onMessage?(m: Message): void;
}

const EPS = 1e-9;

export class Journey {
  readonly plc: PlcRuntime;
  readonly line: Conveyor;
  readonly cfg: JourneyConfig;
  hooks: JourneyHooks = {};

  // Values shown at the stations.
  phys = false;
  filtered = false;
  image = false;
  scadaBit = false;
  scadaCount = 0;
  dashboard = 0;
  /** The latest bottle whose count reached the register. */
  lastCounted: Trip | null = null;

  /** Bottles whose front edge reached B1. */
  arrived = 0;
  /** Bottles that have completely passed B1, and those the PLC never saw. */
  passed = 0;
  missed = 0;
  /** Rising edges found by comparing the sensor bit between two polls. */
  bitCount = 0;
  messages = 0;
  repeats = 0;
  /** Trips that have reached the dashboard since the last `restartStats()`. */
  finished: Trip[] = [];

  private now = 0;
  private trips: Trip[] = [];
  private statsFrom = 0;
  private filterChange: { t: number; value: boolean } | null = null;
  private passing: { trip: Trip; t1: number } | null = null;
  private current: Trip | null = null;
  private seenTrip: Trip | null = null;
  private nextScan = 0;
  private scanning = false;
  private nextPoll = 0;
  private response: { t: number; bit: boolean; count: number } | null = null;
  private nextPublish = 0;
  private lastPublished: number | null = null;
  private inFlight: Message[] = [];

  constructor(cfg: Partial<JourneyConfig> = {}, seed = 5) {
    this.cfg = { ...DEFAULTS, ...cfg };
    this.plc = new PlcRuntime({ tags: TAGS, scanMs: this.cfg.scanMs });
    this.plc.load('main', ld(PROGRAM));
    this.line = new Conveyor({
      lengthM: BELT_M, speed: this.cfg.speed, seed,
      spawn: { type: 'random', minGapM: MIN_GAP_M, maxGapM: MAX_GAP_M, item: { lengthM: BOTTLE_M, kind: 'bottle', tall: true } },
      sensors: [{ id: 'B1', x: B1_X }],
    });
  }

  get time(): number { return this.now; }
  /** What the program has counted: the register. */
  get count(): number { return this.plc.tags.num('BottleCount'); }
  get cv(): number { return this.plc.tags.num('C1.CV'); }

  /** Change settings while running. */
  configure(c: Partial<JourneyConfig>): void {
    Object.assign(this.cfg, c);
    this.line.speed = this.cfg.speed;
    this.plc.scanMs = this.cfg.scanMs;
    if (c.pollS !== undefined) this.nextPoll = Math.min(this.nextPoll, this.now + c.pollS);
    if (c.publish?.type === 'interval') this.nextPublish = this.now + c.publish.everyS;
  }

  /** Forget the latency samples: only bottles that reach B1 from now on are measured. */
  restartStats(): void {
    this.finished = [];
    this.statsFrom = this.now;
  }

  step(dt: number): void {
    // Small slices keep the belt picture and the hand-over between bottles simple.
    const end = this.now + dt;
    while (this.now < end - EPS) this.slice(Math.min(0.02, end - this.now));
  }

  private slice(dt: number): void {
    const end = this.now + dt;
    for (const ev of this.line.step(dt)) {
      if (ev.type !== 'sensor') continue;
      this.runTo(ev.time);
      this.setPhysical(ev.time, ev.blocked, ev.itemId);
    }
    this.runTo(end);
  }

  private setPhysical(t: number, blocked: boolean, itemId: number): void {
    this.phys = blocked;
    this.hooks.onSignal?.(t, 'phys', blocked);
    const delay = this.cfg.filterMs / 1000;
    // The input module only follows a level that lasts for the filter time.
    this.filterChange = blocked === this.filtered ? null : { t: t + delay, value: blocked };
    if (blocked) {
      this.arrived++;
      this.current = { itemId, edge: t };
      this.trips.push(this.current);
    } else if (this.current) {
      this.passing = { trip: this.current, t1: t };
      if (!this.filterChange) this.closePulse();
    }
  }

  /** The pulse is over behind the filter as well: was it seen? */
  private closePulse(): void {
    const p = this.passing;
    if (!p) return;
    this.passing = null;
    const seen = p.trip.image !== undefined;
    this.passed++;
    if (!seen) {
      this.missed++;
      this.trips = this.trips.filter((x) => x !== p.trip);
    }
    this.hooks.onOutcome?.({ itemId: p.trip.itemId, t0: p.trip.edge, t1: p.t1, seen });
  }

  /** Handle all timed events up to and including `t`, in order. */
  private runTo(t: number): void {
    for (;;) {
      const at = [
        this.filterChange?.t ?? Infinity, this.nextScan, this.nextPoll, this.response?.t ?? Infinity,
        this.cfg.publish.type === 'interval' ? this.nextPublish : Infinity, this.inFlight[0]?.t ?? Infinity,
      ];
      const next = Math.min(...at);
      if (next > t + EPS) break;
      this.now = Math.max(this.now, next);
      const which = at.indexOf(next);
      if (which === 0) this.onFilter();
      else if (which === 1) this.onScan();
      else if (which === 2) this.onPoll();
      else if (which === 3) this.onResponse();
      else if (which === 4) { this.nextPublish += (this.cfg.publish as { everyS: number }).everyS; this.publish(); }
      else this.onArrival();
    }
    this.now = Math.max(this.now, t);
  }

  private onFilter(): void {
    const c = this.filterChange!;
    this.filterChange = null;
    this.filtered = c.value;
    this.plc.setInput('BottleAtInlet', c.value);
    this.hooks.onSignal?.(c.t, 'filt', c.value);
    if (c.value) { if (this.current) this.current.filtered = c.t; } else this.closePulse();
  }

  /** End of one scan (results become visible) and start of the next one (inputs are read). */
  private onScan(): void {
    const t = this.nextScan;
    if (this.scanning) {
      const before = this.count;
      this.plc.execute();
      this.plc.writeOutputs();
      if (this.count !== before) {
        if (this.seenTrip) { this.seenTrip.counted = t; this.seenTrip.n = this.count; this.lastCounted = this.seenTrip; }
        this.hooks.onSignal?.(t, 'count', this.count);
      }
    }
    this.plc.readInputs();
    this.scanning = true;
    this.hooks.onScan?.(t);
    const img = this.plc.tags.bool('BottleAtInlet');
    if (img !== this.image) {
      this.image = img;
      if (img && this.current) { this.current.image = t; this.seenTrip = this.current; }
      this.hooks.onSignal?.(t, 'img', img);
    }
    this.nextScan = t + this.cfg.scanMs / 1000;
  }

  private onPoll(): void {
    this.response = { t: this.nextPoll + POLL_NET_MS / 1000, bit: this.image, count: this.count };
    this.hooks.onPoll?.(this.nextPoll, this.image, this.count);
    this.nextPoll += this.cfg.pollS;
  }

  private onResponse(): void {
    const r = this.response!;
    this.response = null;
    if (r.bit && !this.scadaBit) this.bitCount++;
    this.scadaBit = r.bit;
    this.scadaCount = r.count;
    for (const x of this.trips) if (x.n !== undefined && x.n <= r.count && x.scada === undefined) x.scada = r.t;
    const p = this.cfg.publish;
    if (p.type === 'change' && Math.abs(r.count - (this.lastPublished ?? 0)) >= p.delta) this.publish();
  }

  private publish(): void {
    const value = this.scadaCount;
    const repeat = value === this.lastPublished;
    this.lastPublished = value;
    this.messages++;
    if (repeat) this.repeats++;
    for (const x of this.trips) if (x.scada !== undefined && x.n! <= value && x.published === undefined) x.published = this.now;
    this.inFlight.push({ t: this.now + CLOUD_NET_MS / 1000, value, repeat });
  }

  private onArrival(): void {
    const m = this.inFlight.shift()!;
    this.dashboard = m.value;
    for (const x of this.trips) if (x.published !== undefined && x.n! <= m.value) x.shown = m.t;
    for (const x of this.trips) if (x.shown !== undefined && x.edge >= this.statsFrom) this.finished.push(x);
    this.trips = this.trips.filter((x) => x.shown === undefined);
    this.hooks.onMessage?.(m);
  }
}

// ---------------------------------------------------------------- rules of thumb

/** Time one bottle keeps the beam interrupted, ms. */
export const pulseMs = (speed: number): number => (BOTTLE_M / speed) * 1000;

/** Design rule: the signal must last longer than one scan plus the input filter. */
export const surelySeen = (c: Pick<JourneyConfig, 'speed' | 'scanMs' | 'filterMs'>): boolean =>
  pulseMs(c.speed) > c.scanMs + c.filterMs + EPS;

export interface BatchResult { cfg: JourneyConfig; actual: number; counted: number; missed: number }

/** "count-all": a full batch at the required line speed, nothing lost, and not by luck. */
export const countedAll = (r: BatchResult | null): boolean =>
  !!r && r.actual >= BATCH && r.counted === r.actual && r.cfg.speed >= REQUIRED_SPEED - EPS && surelySeen(r.cfg);

export const STAGES = ['輸入濾波', '等掃描讀入', '程式運算', '等 SCADA 輪詢', '等發布', '網路到雲端'] as const;

/** Duration of each stage of a finished trip, ms. */
export function stagesMs(x: Trip): number[] {
  const at = [x.edge, x.filtered!, x.image!, x.counted!, x.scada!, x.published!, x.shown!];
  return at.slice(1).map((t, i) => (t - at[i]) * 1000);
}
export const totalMs = (x: Trip): number => (x.shown! - x.edge) * 1000;

/** Longest possible time of each stage, ms. */
export function worstStagesMs(c: JourneyConfig): number[] {
  const p = c.publish;
  const wait = p.type === 'interval' ? p.everyS * 1000
    // "Every N bottles": the value waits for N − 1 more bottles, and then for the poll that sees the last one.
    : p.delta > 1 ? (p.delta - 1) * ((BOTTLE_M + MAX_GAP_M) / c.speed) * 1000 + c.pollS * 1000 : 0;
  return [c.filterMs, c.scanMs, c.scanMs, c.pollS * 1000 + POLL_NET_MS, wait, CLOUD_NET_MS];
}
export const sum = (a: number[]): number => a.reduce((x, y) => x + y, 0);

/** "latency-budget": measured on enough bottles, and the worst case holds too. */
export function withinBudget(j: Journey): boolean {
  return j.finished.length >= LATENCY_SAMPLES
    && Math.max(...j.finished.map(totalMs)) < LATENCY_GOAL_MS
    && sum(worstStagesMs(j.cfg)) < LATENCY_GOAL_MS;
}

export type Source = 'bit' | 'count';
export interface PollRun { source: Source; pollS: number; actual: number; got: number }

/** "poll-vs-event": the bit was tried and lost bottles, the register was tried and was right. */
export const comparedBoth = (runs: PollRun[]): boolean =>
  runs.some((r) => r.source === 'bit' && Math.abs(r.got - r.actual) >= 3)
  && runs.some((r) => r.source === 'count' && Math.abs(r.got - r.actual) <= 1);
