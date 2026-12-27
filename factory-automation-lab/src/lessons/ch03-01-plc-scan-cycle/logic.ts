/**
 * DOM-free models of lesson ch03-01 (the PLC scan cycle).
 *
 *  - `ScanClock`  puts the three phases of a `PlcRuntime` scan on a time axis.
 *  - `DelayMeter` measures "input changed → output followed" delays.
 *  - `PulseLine`  bottles on a belt pass photo-eye B1; the PLC counts what it manages to see.
 *  - checks for the double-coil exercise, run against a fresh controller.
 */
import { PlcRuntime, ld, runScenario, validateLadder } from '@/sim/plc';
import type { LadderProgram, ScanPhase, ScenarioStep, TagDef } from '@/sim/plc';
import { Conveyor } from '@/sim/process';

// ---------------------------------------------------------------- scan clock

export interface PhaseEvent {
  phase: ScanPhase;
  /** Simulated time of the phase in s. */
  t: number;
  /** 1-based number of the scan the phase belongs to. */
  scan: number;
}

const EPS = 1e-9;

/**
 * Runs the phases of a controller at their instants. A scan that starts at time S reads its
 * inputs at S, has finished executing the program at S + `execAt` × T and writes its outputs at
 * S + T, which is also where the next scan starts. `PlcRuntime` itself treats execution as
 * instantaneous; spreading the phases over the scan time is what makes the process image visible.
 */
export class ScanClock {
  /** Simulated time in s. */
  t = 0;
  /** Fraction of the scan time after which the program has been executed (0 < execAt < 1). */
  readonly execAt: number;
  private scanStart = 0;

  constructor(readonly plc: PlcRuntime, opts: { execAt?: number } = {}) {
    this.execAt = opts.execAt ?? 0.5;
  }

  /** Scan time in s. */
  get scanS(): number { return this.plc.scanMs / 1000; }

  /** Time at which the phase that is due next will run. */
  get nextAt(): number {
    const p = this.plc.phase;
    return this.scanStart + (p === 'read-inputs' ? 0 : p === 'execute' ? this.execAt : 1) * this.scanS;
  }

  /** Time at which the next input read will run. */
  get nextReadAt(): number {
    return this.plc.phase === 'read-inputs' ? this.scanStart : this.scanStart + this.scanS;
  }

  /** Change the scan time; the part of the present scan that has already passed keeps its share. */
  setScanMs(ms: number): void {
    const done = Math.max(0, Math.min(1, (this.t - this.scanStart) / this.scanS));
    this.plc.scanMs = ms;
    this.scanStart = this.t - done * this.scanS;
  }

  /** Let time pass up to `to` (s) and run every phase that falls due on the way, in order. */
  advanceTo(to: number, onPhase?: (e: PhaseEvent) => void): void {
    if (!(to >= this.t)) return;
    for (let guard = 0; guard < 200000; guard++) {
      if (this.plc.mode !== 'RUN') { this.scanStart = to; break; } // a stopped CPU starts a fresh scan when it returns
      const due = this.nextAt;
      if (due > to + EPS) break;
      this.run(Math.max(due, this.t), onPhase);
    }
    this.t = to;
  }

  /** Single step: jump to the instant of the next phase and run it. Null while the CPU is in STOP. */
  stepPhase(onPhase?: (e: PhaseEvent) => void): PhaseEvent | null {
    if (this.plc.mode !== 'RUN') return null;
    return this.run(Math.max(this.nextAt, this.t), onPhase);
  }

  /** Back to time zero (the controller is reset by its owner). */
  reset(): void { this.t = 0; this.scanStart = 0; }

  private run(at: number, onPhase?: (e: PhaseEvent) => void): PhaseEvent | null {
    this.t = at;
    const scan = this.plc.scanCount + 1;
    const phase = this.plc.stepPhase();
    if (!phase) return null;
    if (phase === 'read-inputs') this.scanStart = at;                 // a scan is anchored where its read really ran
    else if (phase === 'write-outputs') this.scanStart += this.scanS; // the next scan starts where this one ends
    const ev: PhaseEvent = { phase, t: at, scan };
    onPhase?.(ev);
    return ev;
  }
}

// ---------------------------------------------------------------- reaction delay

export interface DelaySample { t0: number; t1: number; ms: number }

/**
 * Measures how long an output takes to follow an input change, for a program whose output
 * simply copies the input (`Start => Lamp`). A measurement is discarded when the input changes
 * again before the output has answered, so every sample belongs to exactly one input edge.
 */
export class DelayMeter {
  readonly samples: DelaySample[] = [];
  private pending: { t0: number; want: boolean } | null = null;
  private dirty = false;

  /** The physical input changed to `level` at time `t` (s). */
  inputChanged(t: number, level: boolean): void {
    if (this.pending || this.dirty) { this.pending = null; this.dirty = true; return; }
    this.pending = { t0: t, want: level };
  }

  /** The physical output changed to `level` at time `t`. Returns the sample this completes, if any. */
  outputChanged(t: number, level: boolean): DelaySample | null {
    const p = this.pending;
    if (!p || p.want !== level) return null;
    this.pending = null;
    const s: DelaySample = { t0: p.t0, t1: t, ms: (t - p.t0) * 1000 };
    this.samples.push(s);
    return s;
  }

  /**
   * Call after every scan phase with the three places the signal lives in. Once they agree,
   * nothing is on its way any more: a discarded measurement is forgotten and measuring can
   * start again (an edge that is still pending then can no longer be answered either).
   */
  settle(input: boolean, image: boolean, output: boolean): void {
    if (input === image && image === output) { this.dirty = false; this.pending = null; }
  }

  get count(): number { return this.samples.length; }
  get last(): DelaySample | null { return this.samples[this.samples.length - 1] ?? null; }
  get minMs(): number { return this.samples.reduce((m, s) => Math.min(m, s.ms), Infinity); }
  get maxMs(): number { return this.samples.reduce((m, s) => Math.max(m, s.ms), -Infinity); }
  clear(): void { this.samples.length = 0; this.pending = null; this.dirty = false; }
}

/** Scan time and thresholds of the `measure-delay` task. */
export const MEASURE_SCAN_MS = 100;
export const MEASURE_MIN_SAMPLES = 3;
export const MEASURE_NEAR_WORST = 1.8;

/** `measure-delay`: at a 100 ms scan, a few measurements and one of them close to two scan times. */
export function delayMeasured(scanMs: number, meter: DelayMeter): boolean {
  return scanMs === MEASURE_SCAN_MS && meter.count >= MEASURE_MIN_SAMPLES && meter.maxMs >= MEASURE_NEAR_WORST * scanMs - 1e-6;
}

export const SCAN_TAGS: TagDef[] = [
  { name: 'Start', type: 'BOOL', kind: 'input', address: '%I0.0', comment: 'S1 按鈕' },
  { name: 'Lamp', type: 'BOOL', kind: 'output', address: '%Q0.0', comment: 'H1 指示燈' },
];
export const SCAN_PROGRAM = 'Start => Lamp';

// ---------------------------------------------------------------- pulses shorter than a scan

/** Length of a bottle along the belt in m: the beam of B1 is interrupted for BOTTLE_M / speed seconds. */
export const BOTTLE_M = 0.05;
/** Position of photo-eye B1 on the belt in m. */
export const B1_X = 0.8;
export const BELT_M = 1.6;
/** `catch-all` asks for a line speed of at least this many m/s. */
export const FAST_SPEED = 1.5;
export const STREAK_GOAL = 20;
/** `miss-a-pulse` asks for this many bottles that passed B1 without being counted. */
export const MISS_GOAL = 3;

export const PULSE_TAGS: TagDef[] = [
  { name: 'BottleAtInlet', type: 'BOOL', kind: 'input', address: '%I0.2', comment: 'B1 入口光電' },
];
/** Every rising edge that the program sees in the input image adds one to C1.CV. */
export const PULSE_PROGRAM = 'BottleAtInlet => CTU C1 30000';

export interface PulseOutcome {
  /** Id of the conveyor item that made the pulse. */
  itemId: number;
  /** Beam interrupted from t0 to t1 (s). */
  t0: number;
  t1: number;
  /** Belt speed while the bottle passed, m/s. */
  speed: number;
  /** An input read fell inside the pulse, so the program saw it. */
  seen: boolean;
}

export interface PulseHooks {
  onPhase?(e: PhaseEvent): void;
  /** B1 changed at time `t`. */
  onEdge?(t: number, blocked: boolean): void;
  onOutcome?(o: PulseOutcome): void;
}

/**
 * Bottles on the infeed belt pass photo-eye B1; the PLC counts the rising edges it sees.
 * The conveyor model places every sensor edge at its exact instant, the scan clock places every
 * input read: a pulse is counted only if a read falls between its two edges.
 */
export class PulseLine {
  readonly plc: PlcRuntime;
  readonly clock: ScanClock;
  readonly line: Conveyor;
  /** Bottles that have completely passed B1. */
  passed = 0;
  /** … of which the PLC never saw the pulse. */
  missed = 0;
  /** Bottles in a row that were seen, all of them at FAST_SPEED or faster. */
  fastStreak = 0;
  private open: { itemId: number; t0: number; seen: boolean; speed: number } | null = null;

  constructor(opts: { speed?: number; scanMs?: number; seed?: number } = {}) {
    this.plc = new PlcRuntime({ tags: PULSE_TAGS, scanMs: opts.scanMs ?? 40 });
    this.plc.load('main', ld(PULSE_PROGRAM));
    this.clock = new ScanClock(this.plc);
    this.line = new Conveyor({
      lengthM: BELT_M, speed: opts.speed ?? 0.5, seed: opts.seed ?? 7,
      // Clear gaps of at least 0.25 m keep two bottles apart by more than the longest scan time
      // at any speed the lesson offers, so two pulses never merge into one in the input image.
      spawn: { type: 'random', minGapM: 0.25, maxGapM: 0.45, item: { lengthM: BOTTLE_M, kind: 'bottle', tall: true } },
      sensors: [{ id: 'B1', x: B1_X }],
    });
  }

  get speed(): number { return this.line.speed; }
  set speed(v: number) { this.line.speed = v; }
  get scanMs(): number { return this.plc.scanMs; }
  /** A new scan time starts a new streak: twenty bottles counted by luck do not vouch for it. */
  set scanMs(ms: number) {
    if (ms !== this.plc.scanMs) this.fastStreak = 0;
    this.clock.setScanMs(ms);
  }
  /** Time one bottle keeps the beam interrupted, in ms. */
  get pulseMs(): number { return (BOTTLE_M / this.line.speed) * 1000; }
  /** What the program has counted (C1.CV). */
  get counted(): number { return this.plc.tags.num('C1.CV'); }
  get time(): number { return this.line.time; }
  get beamBlocked(): boolean { return this.line.sensor('B1').blocked; }

  /** Advance belt and controller by `dt` seconds. */
  step(dt: number, hooks: PulseHooks = {}): void {
    const onPhase = (e: PhaseEvent): void => {
      if (e.phase === 'read-inputs' && this.open && this.plc.getInput('BottleAtInlet') === true) this.open.seen = true;
      hooks.onPhase?.(e);
    };
    for (const ev of this.line.step(dt)) {
      if (ev.type !== 'sensor' || ev.sensorId !== 'B1') continue;
      this.clock.advanceTo(ev.time, onPhase);
      this.plc.setInput('BottleAtInlet', ev.blocked);
      hooks.onEdge?.(ev.time, ev.blocked);
      if (ev.blocked) { this.open = { itemId: ev.itemId, t0: ev.time, seen: false, speed: this.line.speed }; continue; }
      const o = this.open;
      this.open = null;
      if (!o) continue;
      this.passed++;
      if (!o.seen) this.missed++;
      this.fastStreak = o.seen && o.speed >= FAST_SPEED - 1e-9 ? this.fastStreak + 1 : 0;
      hooks.onOutcome?.({ itemId: o.itemId, t0: o.t0, t1: ev.time, speed: o.speed, seen: o.seen });
    }
    this.clock.advanceTo(this.line.time, onPhase);
  }
}

/**
 * Worst-case test in a fresh controller: is a pulse of `widthMs` seen whatever its position
 * relative to the scan? Tried at many phases, including one that starts just after an input read.
 */
export function pulseAlwaysSeen(widthMs: number, scanMs: number): boolean {
  const phases = [1e-6, 0.02, 0.1, 0.25, 0.5, 0.75, 0.9, 0.98];
  for (const f of phases) {
    const plc = new PlcRuntime({ tags: PULSE_TAGS, scanMs });
    plc.load('main', ld(PULSE_PROGRAM));
    const clock = new ScanClock(plc);
    const t0 = (3 + f) * (scanMs / 1000);
    clock.advanceTo(t0);
    plc.setInput('BottleAtInlet', true);
    clock.advanceTo(t0 + widthMs / 1000);
    plc.setInput('BottleAtInlet', false);
    clock.advanceTo(t0 + widthMs / 1000 + 3 * (scanMs / 1000));
    if (plc.tags.num('C1.CV') !== 1) return false;
  }
  return true;
}

/** `catch-all`: twenty fast bottles in a row were counted, and not by luck. */
export function allCaught(p: PulseLine): boolean {
  return p.fastStreak >= STREAK_GOAL && p.speed >= FAST_SPEED - 1e-9 && pulseAlwaysSeen(p.pulseMs, p.scanMs);
}

// ---------------------------------------------------------------- the last coil wins

export const ALARM_TAGS: TagDef[] = [
  { name: 'LowLevel', type: 'BOOL', kind: 'input', address: '%I0.4', comment: '水位過低' },
  { name: 'Jam', type: 'BOOL', kind: 'input', address: '%I0.5', comment: '輸送帶卡瓶' },
  { name: 'Lamp', type: 'BOOL', kind: 'output', address: '%Q0.1', comment: 'H2 故障燈' },
];

/** The mistake: two rungs drive the same coil. */
export const DOUBLE_COIL = `
// 水位過低就亮故障燈
LowLevel => Lamp
// 卡瓶也要亮故障燈
Jam => Lamp
`;
/** The repair, with the two conditions left for the learner. */
export const MERGED_TEMPLATE = `
// 任一個條件成立就亮故障燈
(? | ?) => Lamp
`;
export const MERGED_ANSWER = `
// 任一個條件成立就亮故障燈
(?LowLevel | ?Jam) => Lamp
`;

/** The lamp must follow "LowLevel OR Jam", steadily, through every combination and back to off. */
const EITHER_STEPS: ScenarioStep[] = [
  { label: '兩個條件都不成立時，燈不應該亮', scans: 3, expect: { Lamp: false } },
  { label: '只有水位過低時，燈應該亮', set: { LowLevel: true }, scans: 3, expect: { Lamp: true } },
  { label: '兩個條件都成立時，燈應該亮', set: { Jam: true }, scans: 3, expect: { Lamp: true } },
  { label: '只剩卡瓶時，燈應該亮', set: { LowLevel: false }, scans: 3, expect: { Lamp: true } },
  { label: '條件都解除後，燈應該熄滅', set: { Jam: false }, scans: 3, expect: { Lamp: false } },
  { label: '只有卡瓶時，燈應該亮', set: { Jam: true }, scans: 3, expect: { Lamp: true } },
  { label: '條件都解除後，燈應該熄滅', set: { Jam: false }, scans: 3, expect: { Lamp: false } },
];

export interface BehaviourCheck { ok: boolean; reason: string }

export function hasDoubleCoil(program: LadderProgram): boolean {
  return validateLadder(program).some((d) => d.code === 'duplicate-coil');
}

/** `fix-double-coil`: one coil only, and the lamp lights for either condition. */
export function lampFollowsEither(program: LadderProgram): BehaviourCheck {
  const plc = new PlcRuntime({ tags: ALARM_TAGS });
  plc.load('main', program);
  if (validateLadder(program, plc.tags).some((d) => d.code === 'empty-slot')) return { ok: false, reason: '還有空格沒有填。' };
  if (hasDoubleCoil(program)) return { ok: false, reason: 'Lamp 仍然被兩個線圈寫入。' };
  const r = runScenario(plc, EITHER_STEPS);
  return r.ok ? { ok: true, reason: '' } : { ok: false, reason: `${r.mismatches[0].label ?? '行為不對'}。` };
}
