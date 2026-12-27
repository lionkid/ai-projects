/**
 * Lesson ch06-01 models (no DOM):
 *  1. the PLC data area a SCADA tag points into, tag decoding and scaling;
 *  2. the tank station behind that data area (T1 with inlet valve V1 and outlet pump P1);
 *  3. a high alarm with deadband, on-delay and off-delay, and a recorded high-level event to tune it on;
 *  4. trend sampling and historian deadband compression on a recorded motor current.
 */
import { DEFAULT_MOTOR, InductionMotor, Tank, Transmitter, scaleLinear } from '@/sim/process';
import { createRng } from '@/sim/util';

// ------------------------------------------------------------------ 1. data area, tags

export type TagType = 'INT16' | 'UINT16' | 'REAL32';
export const TAG_TYPES: TagType[] = ['INT16', 'UINT16', 'REAL32'];

/** What one poll of PLC1 returns. */
export interface PlcImage {
  /** Holding registers as unsigned 16-bit words; index = protocol address (0-based). */
  regs: number[];
  /** Bits (coils); index = protocol address (0-based). */
  bits: boolean[];
}

/** One row of the point list the PLC programmer hands over. Text is shown to the learner (zh-TW). */
export interface RegisterDoc { addr: number; words: number; symbol: string; type: TagType; desc: string }
export interface BitDoc { addr: number; symbol: string; access: '唯讀' | '讀寫'; desc: string }

/** Full scale of the analog input: 4–20 mA ↔ 0–27648. */
export const RAW_FULL = 27648;
/** Span of LT1 and height of T1, m. */
export const LEVEL_SPAN_M = 2.0;

export const REG = { starts: 0, levelRaw: 1, temperature: 2 } as const;
export const BIT = { valveOpen: 0, trip: 1, cmd: 2, run: 3 } as const;

export const REGISTER_MAP: RegisterDoc[] = [
  { addr: REG.starts, words: 1, symbol: 'P1_Starts', type: 'UINT16', desc: 'P1 累計啟動次數' },
  { addr: REG.levelRaw, words: 1, symbol: 'LT1_Raw', type: 'INT16', desc: 'T1 液位原始值：0–27648 ↔ 0–2.0 m' },
  { addr: REG.temperature, words: 2, symbol: 'TC1_PV', type: 'REAL32', desc: '水溫 °C（浮點數，佔位址 2、3）' },
];
export const REGISTER_COUNT = 4;

export const BIT_MAP: BitDoc[] = [
  { addr: BIT.valveOpen, symbol: 'V1_Open', access: '唯讀', desc: 'V1 進水閥開到位（閥位開關）' },
  { addr: BIT.trip, symbol: 'P1_Trip', access: '唯讀', desc: 'P1 過載電驛跳脫' },
  { addr: BIT.cmd, symbol: 'P1_Cmd', access: '讀寫', desc: 'P1 啟動命令（HMI／SCADA 寫入）' },
  { addr: BIT.run, symbol: 'P1_Run', access: '唯讀', desc: 'P1 接觸器回授（輔助接點）' },
];

/** IEEE 754 single precision → two words, high word first (the order PLC1's point list states). */
export function float32ToWords(x: number): [number, number] {
  const dv = new DataView(new ArrayBuffer(4));
  dv.setFloat32(0, x);
  return [dv.getUint16(0), dv.getUint16(2)];
}

/** Interpret the word(s) at `addr` as `type`; null when the tag reaches outside the data area. */
export function decodeTag(regs: readonly number[], addr: number, type: TagType): number | null {
  const words = type === 'REAL32' ? 2 : 1;
  if (!Number.isInteger(addr) || addr < 0 || addr + words > regs.length) return null;
  const w = regs[addr] & 0xffff;
  if (type === 'UINT16') return w;
  if (type === 'INT16') return w >= 0x8000 ? w - 0x10000 : w;
  const dv = new DataView(new ArrayBuffer(4));
  dv.setUint16(0, w);
  dv.setUint16(2, regs[addr + 1] & 0xffff);
  return dv.getFloat32(0);
}

/** Linear raw → engineering-unit scaling of a tag. */
export interface Scaling { rawLo: number; rawHi: number; euLo: number; euHi: number }

/** Engineering value of `raw` (not clamped: a wrong scaling must show a wrong number). NaN for an empty raw range. */
export function applyScaling(raw: number, s: Scaling): number {
  if (s.rawHi === s.rawLo) return NaN;
  return scaleLinear(raw, s.rawLo, s.rawHi, s.euLo, s.euHi);
}

/** The level bar's tag: where to read, how to interpret, how to scale. `addr` null = not bound yet. */
export interface LevelBinding extends Scaling { addr: number | null; type: TagType }

/** What the screen shows for the level under this binding (m), or null when there is nothing to show. */
export function readLevel(image: PlcImage, b: LevelBinding): number | null {
  if (b.addr === null) return null;
  const raw = decodeTag(image.regs, b.addr, b.type);
  if (raw === null) return null;
  const v = applyScaling(raw, b);
  return Number.isFinite(v) ? v : null;
}

// ------------------------------------------------------------------ 2. tank station (plant + PLC)

/** PLC on/off control of the inlet valve: open at or below, close at or above (m). */
export const FILL_BELOW_M = 0.9;
export const STOP_FILL_M = 1.5;
const AREA_M2 = 0.2;
const V1_FLOW = 0.009;        // m³/s with V1 open
const P1_FLOW = 0.0045;       // m³/s while P1 runs

export type WriteResult = 'accepted' | 'overwritten' | 'bad-address';

/**
 * Buffer tank T1 with its PLC logic:
 *  - V1 refills the tank between FILL_BELOW_M and STOP_FILL_M (on/off control in the PLC);
 *  - P1 runs while the command bit is set and the overload relay has not tripped (its contact
 *    sits in series with the contactor coil), and takes a constant flow out of the tank;
 *  - `image()` is the data area a SCADA polls; `writeBit()` is a SCADA write.
 */
export class TankStation {
  readonly tank: Tank;
  /** Run command of P1 (bit P1_Cmd): the only bit an HMI is meant to write. */
  cmd: boolean;
  /** Overload relay of P1 tripped. */
  tripped = false;
  /** Fault: V1 does not close although the PLC tells it to. */
  valveStuckOpen = false;
  /** Contactor of P1 pulled in = pump running (aux contact, bit P1_Run). */
  running = false;
  /** What the PLC tells V1 to do. */
  valveCmd: boolean;
  starts = 12;
  time = 0;

  constructor(o: { level?: number; cmd?: boolean; valveOpen?: boolean; seed?: number } = {}) {
    const level = o.level ?? 1.2;
    this.valveCmd = o.valveOpen ?? false;
    this.tank = new Tank({
      area: AREA_M2, height: LEVEL_SPAN_M, level,
      inlets: [{ id: 'V1', maxFlow: V1_FLOW, strokeS: 1, opening: this.valveCmd ? 1 : 0 }],
      outlet: { mode: 'demand', flow: 0 },
      transmitter: { min: 0, max: LEVEL_SPAN_M, tau: 0.3, noiseSd: 0.002, seed: o.seed ?? 5 },
    });
    this.cmd = o.cmd ?? true;
    this.running = this.cmd;
    this.scan();
  }

  /** One PLC scan: read inputs, solve the logic, write outputs. */
  private scan(): void {
    const level = this.tank.transmitter.value;
    if (level <= FILL_BELOW_M) this.valveCmd = true;
    else if (level >= STOP_FILL_M) this.valveCmd = false;
    const run = this.cmd && !this.tripped;
    if (run && !this.running) this.starts++;
    this.running = run;
    this.tank.setInlet('V1', this.valveStuckOpen || this.valveCmd);
    this.tank.setDemand(run ? P1_FLOW : 0);
  }

  /** Advance plant and PLC by `dt` seconds (at most 50 ms per call keeps the valve travel smooth). */
  step(dt: number): void {
    this.scan();
    this.tank.step(dt);
    this.time += dt;
  }

  /** True level in m. */
  get level(): number { return this.tank.level; }
  /** Analog input word of LT1: 4–20 mA ↔ 0–27648. */
  get levelRaw(): number { return Math.round(scaleLinear(this.tank.transmitter.mA, 4, 20, 0, RAW_FULL)); }
  /** Water temperature in °C (slow drift around 25 °C; the heater loop is not part of this lesson). */
  get temperatureC(): number { return 25.3 + 0.4 * Math.sin(this.time / 40); }
  /** Position switch "V1 open". */
  get valveOpen(): boolean { return this.tank.inlet('V1').opening > 0.95; }

  image(): PlcImage {
    const [hi, lo] = float32ToWords(this.temperatureC);
    return {
      regs: [this.starts & 0xffff, this.levelRaw & 0xffff, hi, lo],
      bits: [this.valveOpen, this.tripped, this.cmd, this.running],
    };
  }

  /**
   * A SCADA write to a bit. Only P1_Cmd is a command; the other bits are results that the PLC
   * program computes again in its next scan, so a value written there does not survive.
   */
  writeBit(addr: number, value: boolean): WriteResult {
    if (addr === BIT.cmd) { this.cmd = value; this.scan(); return 'accepted'; }
    if (Number.isInteger(addr) && addr >= 0 && addr < BIT_MAP.length) return 'overwritten';
    return 'bad-address';
  }

  trip(): void { this.tripped = true; this.scan(); }
  resetTrip(): void { this.tripped = false; this.scan(); }
}

/** True when the binding shows the real level over the whole range (one point can agree by accident). */
export function levelBindingWorks(b: LevelBinding, tolM = 0.02): boolean {
  return [0.25, 1.0, 1.75].every((h) => {
    const shown = readLevel(new TankStation({ level: h }).image(), b);
    return shown !== null && Math.abs(shown - h) <= tolM;
  });
}

/** True when writing 1 / 0 to this bit really starts / stops a healthy pump. */
export function commandBindingWorks(addr: number | null): boolean {
  if (addr === null) return false;
  const st = new TankStation({ cmd: false });
  st.writeBit(addr, true); st.step(0.05);
  const started = st.running;
  st.writeBit(addr, false); st.step(0.05);
  return started && !st.running;
}

/** True when this bit equals "the pump is running" in every situation, tripped or not, valve open or closed. */
export function feedbackBindingWorks(addr: number | null): boolean {
  if (addr === null) return false;
  for (const cmd of [false, true]) for (const tripped of [false, true]) for (const level of [0.5, 1.8]) {
    const st = new TankStation({ cmd, level, valveOpen: level < 1 });
    if (tripped) st.trip();
    for (let k = 0; k < 40; k++) st.step(0.05);
    if (st.image().bits[addr] !== st.running) return false;
  }
  return true;
}

/** "Commanded but no feedback" supervision: active once the mismatch has lasted `timeoutS`. */
export class FeedbackMonitor {
  active = false;
  private since: number | null = null;
  constructor(readonly timeoutS = 1) {}

  update(cmd: boolean, run: boolean, t: number): boolean {
    if (cmd && !run) {
      if (this.since === null) this.since = t;
      this.active = t - this.since >= this.timeoutS - 1e-9;
    } else this.reset();
    return this.active;
  }

  reset(): void { this.since = null; this.active = false; }
}

// ------------------------------------------------------------------ 3. alarms

export interface Sample { t: number; v: number }

export interface AlarmSettings {
  /** The alarm condition is `value >= limit`. */
  limit: number;
  /** Hysteresis: the alarm returns to normal below `limit - deadband`. */
  deadband: number;
  /** The condition must hold this long before the alarm is raised, s. */
  onDelayS: number;
  /** The return-to-normal condition must hold this long before the alarm clears, s. */
  offDelayS: number;
}

export interface AlarmEvent { raisedAt: number; clearedAt: number | null }

/** High alarm with deadband, on-delay and off-delay; feed it one sample per scan. */
export class HighAlarm {
  active = false;
  private pendingSince: number | null = null;
  private clearSince: number | null = null;
  constructor(public settings: AlarmSettings) {}

  update(t: number, v: number): 'raised' | 'cleared' | null {
    const s = this.settings;
    if (!this.active) {
      if (v >= s.limit) {
        if (this.pendingSince === null) this.pendingSince = t;
        if (t - this.pendingSince >= s.onDelayS - 1e-9) { this.active = true; this.clearSince = null; return 'raised'; }
      } else this.pendingSince = null;
    } else if (v < s.limit - s.deadband) {
      if (this.clearSince === null) this.clearSince = t;
      if (t - this.clearSince >= s.offDelayS - 1e-9) { this.active = false; this.pendingSince = null; return 'cleared'; }
    } else this.clearSince = null;
    return null;
  }
}

/** Run a record through a `HighAlarm` and list every alarm it produces. */
export function evaluateAlarm(samples: readonly Sample[], s: AlarmSettings): AlarmEvent[] {
  const alarm = new HighAlarm(s);
  const events: AlarmEvent[] = [];
  for (const p of samples) {
    const change = alarm.update(p.t, p.v);
    if (change === 'raised') events.push({ raisedAt: p.t, clearedAt: null });
    else if (change === 'cleared') events[events.length - 1].clearedAt = p.t;
  }
  return events;
}

export interface AlarmScenario {
  limit: number;
  dt: number;
  /** What LT1 reports: the level under the sensor, surface waves and noise included. */
  measured: Sample[];
  /** The calm level of the tank (mass balance only). */
  truth: Sample[];
  /** When the calm level first reaches the limit / first falls below it again, s. */
  exceededAt: number;
  recoveredAt: number;
}

/** Surface waves under the level sensor while the tank is being filled, m (about 7 cm peak to peak). */
export function surfaceWave(t: number): number {
  return 0.022 * Math.sin((2 * Math.PI * t) / 3.1) + 0.012 * Math.sin((2 * Math.PI * t) / 1.37 + 1);
}

/**
 * One recorded high-level event (150 s at 10 samples/s): the inlet valve of the tank model opens
 * further for 20 s, the level climbs from 1.50 m to about 1.62 m, stays there for 50 s and comes
 * back. The transmitter sees the surface, waves included, so its signal crosses the 1.60 m limit
 * again and again.
 */
export function recordHighLevelEvent(seed = 11): AlarmScenario {
  const dt = 0.1, limit = 1.6, demand = 0.004;
  const tank = new Tank({
    area: AREA_M2, height: LEVEL_SPAN_M, level: 1.5,
    inlets: [{ id: 'V1', maxFlow: 0.008, opening: 0.5 }],
    outlet: { mode: 'demand', flow: demand },
  });
  const lt = new Transmitter({ min: 0, max: LEVEL_SPAN_M, tau: 0.2, noiseSd: 0.0015, seed });
  lt.reset(tank.level + surfaceWave(0));
  const opening = (t: number): number => (t >= 20 && t < 40 ? 0.65 : t >= 90 && t < 110 ? 0.35 : 0.5);
  const measured: Sample[] = [], truth: Sample[] = [];
  let exceededAt = NaN, recoveredAt = NaN;
  for (let k = 0; k <= 1500; k++) {
    const t = k * dt;
    if (k > 0) {
      tank.setInlet('V1', opening(t - dt));
      tank.step(dt);
      lt.step(tank.level + surfaceWave(t), dt);
    }
    truth.push({ t, v: tank.level });
    measured.push({ t, v: lt.value });
    if (Number.isNaN(exceededAt) && tank.level >= limit) exceededAt = t;
    else if (!Number.isNaN(exceededAt) && Number.isNaN(recoveredAt) && tank.level < limit) recoveredAt = t;
  }
  return { limit, dt, measured, truth, exceededAt, recoveredAt };
}

/** The alarm must be raised no later than this after the calm level exceeded the limit, s. */
export const RAISE_WITHIN_S = 5;
/** …and must have returned to normal no later than this after the calm level recovered, s. */
export const CLEAR_WITHIN_S = 15;
/** Clearing up to this long before the calm level recovers is still "held through the event", s. */
export const CLEAR_EARLY_S = 5;

export interface AlarmVerdict {
  count: number;
  /** First raise relative to `exceededAt`, s (negative = early); null when no alarm was raised. */
  raiseDelayS: number | null;
  /** Last return to normal relative to `recoveredAt`, s; null while the last alarm is still active. */
  clearDelayS: number | null;
  /** Exactly one alarm for the one event. */
  single: boolean;
  /** Raised within RAISE_WITHIN_S of the real exceedance. */
  timely: boolean;
  /** Held through the event and returned to normal within CLEAR_WITHIN_S afterwards. */
  clears: boolean;
  ok: boolean;
}

export function judgeAlarm(sc: AlarmScenario, events: readonly AlarmEvent[]): AlarmVerdict {
  const first = events[0], last = events[events.length - 1];
  const raiseDelayS = first ? first.raisedAt - sc.exceededAt : null;
  const clearDelayS = last && last.clearedAt !== null ? last.clearedAt - sc.recoveredAt : null;
  const single = events.length === 1;
  const timely = raiseDelayS !== null && raiseDelayS <= RAISE_WITHIN_S;
  const clears = clearDelayS !== null && clearDelayS >= -CLEAR_EARLY_S && clearDelayS <= CLEAR_WITHIN_S;
  return { count: events.length, raiseDelayS, clearDelayS, single, timely, clears, ok: single && timely && clears };
}

// ------------------------------------------------------------------ 4. trend: sampling and compression

/** Sampling periods a learner can choose from, s. */
export const SAMPLE_PERIODS = [0.5, 1, 2, 5, 10, 30];
/** How long the bottle jams the conveyor, s: "about two seconds". */
export const JAM_S = 2.1;
const RECORD_S = 180;
const RECORD_DT = 0.05;
const JAM_TORQUE = 3.0;       // extra load torque while the bottle is stuck, N·m

export interface CurrentRecord {
  dt: number;
  t: number[];
  /** Motor current as the drive reports it, A. */
  amps: number[];
  jamStart: number;
  /** Current just before the jam and the highest value during it, A. */
  baseAmps: number;
  peakAmps: number;
  /** First and last instant at which the current is at least half-way up the spike, s. */
  spikeFrom: number;
  spikeTo: number;
}

/** Load torque of the conveyor at the motor shaft without a jam: it breathes with the bottles on the belt, N·m. */
function beltTorque(t: number): number {
  return 2.2 + 0.35 * Math.sin((2 * Math.PI * t) / 53) + 0.15 * Math.sin((2 * Math.PI * t) / 17 + 0.7);
}

/**
 * Current of the conveyor motor M1 (the 0.75 kW motor model at 60 Hz) over 180 s, with one jam of
 * JAM_S seconds. The run without a jam is simulated once; for each jam position only the seconds
 * around it are simulated again from the stored shaft speed.
 */
export class MotorCurrentRecorder {
  readonly dt = RECORD_DT;
  readonly durationS = RECORD_S;
  private readonly t: number[] = [];
  private readonly baseAmps: number[] = [];
  private readonly baseRpm: number[] = [];
  private readonly noise: number[] = [];
  private torque = beltTorque(0);
  private readonly motor = new InductionMotor(DEFAULT_MOTOR, { inertia: 0.02, loadTorque: () => this.torque });

  constructor(seed = 3) {
    const rng = createRng(seed);
    const m = this.motor, V = DEFAULT_MOTOR.ratedVolts, F = DEFAULT_MOTOR.ratedHz;
    for (let k = 0; k < 60; k++) m.run(V, F, RECORD_DT);            // run up before the record starts
    const n = Math.round(RECORD_S / RECORD_DT);
    for (let k = 0; k <= n; k++) {
      const t = k * RECORD_DT;
      if (k > 0) { this.torque = beltTorque(t); m.run(V, F, RECORD_DT); }
      this.t.push(t);
      this.baseAmps.push(m.amps);
      this.baseRpm.push(m.rpm);
      this.noise.push(0.012 * rng.normal());
    }
  }

  /** The record with the jam starting at `jamStart` seconds. */
  record(jamStart: number): CurrentRecord {
    const m = this.motor, V = DEFAULT_MOTOR.ratedVolts, F = DEFAULT_MOTOR.ratedHz;
    const n = this.t.length - 1;
    const i0 = Math.max(0, Math.min(n - 1, Math.floor(jamStart / RECORD_DT + 1e-9)));
    const i1 = Math.min(n, Math.ceil((jamStart + JAM_S + 1.5) / RECORD_DT));
    const clean = this.baseAmps.slice();
    m.rpm = this.baseRpm[i0];
    for (let k = i0 + 1; k <= i1; k++) {
      const t = k * RECORD_DT;
      const mid = t - RECORD_DT / 2;
      this.torque = beltTorque(t) + (mid >= jamStart && mid < jamStart + JAM_S ? JAM_TORQUE : 0);
      m.run(V, F, RECORD_DT);
      clean[k] = m.amps;
    }
    const base = clean[i0];
    let peak = base;
    for (let k = i0; k <= i1; k++) peak = Math.max(peak, clean[k]);
    const half = (base + peak) / 2;
    let from = NaN, to = NaN;
    for (let k = i0; k <= i1; k++) if (clean[k] >= half) { if (Number.isNaN(from)) from = this.t[k]; to = this.t[k]; }
    return {
      dt: RECORD_DT, t: this.t, amps: clean.map((a, k) => a + this.noise[k]),
      jamStart, baseAmps: base, peakAmps: peak, spikeFrom: from, spikeTo: to,
    };
  }
}

/** What a SCADA polling every `periodS` seconds reads: the value at t = 0, period, 2·period, … */
export function sampleRecord(rec: CurrentRecord, periodS: number): Sample[] {
  const out: Sample[] = [];
  const end = rec.t[rec.t.length - 1];
  for (let k = 0; k * periodS <= end + 1e-9; k++) {
    const i = Math.round((k * periodS) / rec.dt);
    out.push({ t: rec.t[i], v: rec.amps[i] });
  }
  return out;
}

/**
 * Historian exception test: keep a sample only when it differs from the last stored one by more
 * than `deadband`. (Simplified: no maximum time between stored points, no slope-based compression.)
 */
export function compressDeadband(samples: readonly Sample[], deadband: number): Sample[] {
  const out: Sample[] = [];
  for (const p of samples) {
    if (!out.length || Math.abs(p.v - out[out.length - 1].v) > deadband) out.push(p);
  }
  return out;
}

/** True when some point lies inside the spike, at least half-way up: the jam shows in the trend. */
export function spikeVisible(points: readonly Sample[], rec: CurrentRecord): boolean {
  const half = (rec.baseAmps + rec.peakAmps) / 2;
  return points.some((p) => p.t >= rec.spikeFrom - 1e-9 && p.t <= rec.spikeTo + 1e-9 && p.v >= half);
}

/** Width of the spike at half height, s. */
export function spikeWidth(rec: CurrentRecord): number { return rec.spikeTo - rec.spikeFrom + rec.dt; }

/** True when a poll every `periodS` seconds lands inside the spike wherever the spike happens to fall. */
export function alwaysCatches(rec: CurrentRecord, periodS: number): boolean { return periodS <= spikeWidth(rec) + 1e-9; }

/** The longest selectable period that never misses the spike. */
export function longestSafePeriod(rec: CurrentRecord): number {
  return Math.max(...SAMPLE_PERIODS.filter((p) => alwaysCatches(rec, p)));
}

/** Stored points must drop by at least this much, %. */
export const MIN_REDUCTION_PCT = 80;

export interface TrendVerdict {
  sampled: Sample[];
  stored: Sample[];
  reductionPct: number;
  /** The spike shows among the samples / among the stored points of this record. */
  seenSampled: boolean;
  seenStored: boolean;
  /** The period catches the spike at any position, and it is the longest one that does. */
  safe: boolean;
  longest: boolean;
  ok: boolean;
}

export function judgeTrend(rec: CurrentRecord, periodS: number, deadband: number): TrendVerdict {
  const sampled = sampleRecord(rec, periodS);
  const stored = compressDeadband(sampled, deadband);
  const reductionPct = (1 - stored.length / sampled.length) * 100;
  const seenSampled = spikeVisible(sampled, rec);
  const seenStored = spikeVisible(stored, rec);
  const safe = alwaysCatches(rec, periodS);
  const longest = safe && periodS === longestSafePeriod(rec);
  return { sampled, stored, reductionPct, seenSampled, seenStored, safe, longest, ok: longest && seenStored && reductionPct >= MIN_REDUCTION_PCT - 1e-9 };
}

/** The chosen settings tried on many jams, each at another moment. */
export interface TrendTest {
  runs: number;
  /** Runs in which a sample / a stored point shows the spike. */
  caught: number;
  kept: number;
  longest: boolean;
  /** Smallest saving of stored points over all runs, %. */
  minReductionPct: number;
  ok: boolean;
}

export function testTrend(recorder: MotorCurrentRecorder, jamStarts: readonly number[], periodS: number, deadband: number): TrendTest {
  const verdicts = jamStarts.map((s) => judgeTrend(recorder.record(s), periodS, deadband));
  const runs = verdicts.length;
  const caught = verdicts.filter((v) => v.seenSampled).length;
  const kept = verdicts.filter((v) => v.seenStored).length;
  const longest = runs > 0 && verdicts.every((v) => v.longest);
  const minReductionPct = Math.min(...verdicts.map((v) => v.reductionPct));
  return { runs, caught, kept, longest, minReductionPct, ok: longest && kept === runs && minReductionPct >= MIN_REDUCTION_PCT - 1e-9 };
}
