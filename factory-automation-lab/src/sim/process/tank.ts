/**
 * Liquid tanks: a general `Tank` (inlets, gravity or demand outflow, level switches, level
 * transmitter) and a `BatchTank` that additionally tracks what was filled in and how long it was
 * mixed, so a lesson can check that a batch was made to the recipe.
 *
 * Simplifications: the tank has a constant cross-section, the liquid is incompressible, inlet
 * flow does not depend on the level (the supply pressure is "high enough") and a gravity outlet
 * follows Torricelli's law, flow ∝ √level.
 */
import { clamp, RateLimiter, Transmitter, type TransmitterOptions } from './dynamics';

// ------------------------------------------------------------------ level switch

export interface LevelSwitchOptions {
  id: string;
  /** Mounting height above the tank bottom in metres. */
  at: number;
  /**
   * Switching differential in metres: the switch turns on when the level rises to `at` and off
   * when it falls below `at − hysteresis`. Default: 1 % of the tank height (a typical float
   * switch; not a standardised value).
   */
  hysteresis?: number;
}

/** Point level switch (float, vibrating fork, conductive probe): `on` means "liquid at the switch". */
export class LevelSwitch {
  readonly id: string;
  at: number;
  hysteresis: number;
  on = false;

  constructor(o: LevelSwitchOptions, defaultHysteresis = 0) {
    this.id = o.id;
    this.at = o.at;
    this.hysteresis = o.hysteresis ?? defaultHysteresis;
  }

  update(level: number): boolean {
    if (level >= this.at) this.on = true;
    else if (level < this.at - this.hysteresis) this.on = false;
    return this.on;
  }
}

// ------------------------------------------------------------------ tank

export interface InletOptions {
  id: string;
  /** Flow in m³/s when fully open (valve) or running at full speed (pump). */
  maxFlow: number;
  /** Initial opening 0…1. Default 0. */
  opening?: number;
  /** Time for the actuator to travel from closed to open in seconds. Default 0 (instant). */
  strokeS?: number;
}

/** A feed into the tank: a valve (opening 0…1) or a pump (0 = off, 1 = on, or a speed fraction). */
export interface TankInlet {
  readonly id: string;
  maxFlow: number;
  /** Commanded opening 0…1 (what the controller asks for). */
  command: number;
  /** Actual opening 0…1 (lags the command when `strokeS` > 0). */
  opening: number;
  /** Flow during the last step in m³/s. */
  flow: number;
  strokeS: number;
}

export type OutletOptions =
  | {
    /** Liquid leaves under its own head through an outlet valve: flow = maxFlow · opening · √(level / height). */
    mode: 'gravity';
    /** Flow in m³/s with the valve fully open and the tank full. */
    maxFlow: number;
    /** Initial opening 0…1. Default 1. */
    opening?: number;
    strokeS?: number;
  }
  | {
    /** A consumer or discharge pump takes a given flow regardless of the level (until the tank is empty). */
    mode: 'demand';
    /** Initial demand in m³/s. Default 0. */
    flow?: number;
  };

export interface TankOutlet {
  readonly mode: 'gravity' | 'demand';
  /** Gravity mode: flow with the valve fully open and the tank full, m³/s. */
  maxFlow: number;
  /** Gravity mode: commanded valve opening 0…1. */
  command: number;
  /** Gravity mode: actual valve opening 0…1. */
  opening: number;
  /** Demand mode: requested flow in m³/s. */
  demand: number;
  strokeS: number;
}

export interface TankOptions {
  /** Cross-section in m². */
  area: number;
  /** Height of the tank in m; liquid above it spills over. */
  height: number;
  /** Initial level in m. Default 0. */
  level?: number;
  inlets?: InletOptions[];
  /** Default: a closed bottom (no outflow). */
  outlet?: OutletOptions;
  switches?: LevelSwitchOptions[];
  /** Level transmitter; the range defaults to 0…height, without noise or damping. */
  transmitter?: Partial<TransmitterOptions>;
  /** Level in m below which the tank counts as empty. Default 0.001 (1 mm). */
  emptyLevel?: number;
}

/**
 * ```ts
 * const tank = new Tank({
 *   area: 0.5, height: 2,
 *   inlets: [{ id: 'V1', maxFlow: 0.01 }],                       // 10 L/s when open
 *   outlet: { mode: 'gravity', maxFlow: 0.006, opening: 0.5 },
 *   switches: [{ id: 'LSL', at: 0.2 }, { id: 'LSH', at: 1.8 }],
 * });
 * tank.setInlet('V1', plc.fillValve);       // boolean or 0…1
 * tank.step(dt);
 * plc.highLevel = tank.switchOn('LSH');
 * plc.levelRaw = tank.transmitter.mA;       // or .value (m) / .percent
 * ```
 */
export class Tank {
  readonly area: number;
  readonly height: number;
  /** Level above the bottom in m (0…height). */
  level: number;
  readonly inlets: TankInlet[];
  readonly outlet: TankOutlet;
  readonly switches: LevelSwitch[];
  /** Level transmitter (LT): `.value` in m, `.percent`, `.mA`. */
  readonly transmitter: Transmitter;
  emptyLevel: number;
  /** Total inflow during the last step, m³/s. */
  inflow = 0;
  /** Outflow through the outlet during the last step, m³/s. */
  outflow = 0;
  /** Flow lost over the rim during the last step, m³/s. */
  overflowFlow = 0;
  /** True while liquid is spilling over the rim. */
  overflow = false;
  /** True while the level is at or below `emptyLevel`. */
  empty: boolean;
  /** Volume spilled since the start (or the last `resetTotals()`), m³. */
  spilled = 0;
  /** Volume that entered since the start, m³. */
  totalIn = 0;
  /** Volume that left through the outlet since the start, m³. */
  totalOut = 0;
  /** Simulated time in s. */
  time = 0;
  private inletLimiters: RateLimiter[];
  private outletLimiter: RateLimiter;

  constructor(o: TankOptions) {
    if (!(o.area > 0) || !(o.height > 0)) throw new Error('Tank: area and height must be positive');
    this.area = o.area;
    this.height = o.height;
    this.level = clamp(o.level ?? 0, 0, o.height);
    this.emptyLevel = o.emptyLevel ?? 0.001;
    this.inlets = (o.inlets ?? []).map((i) => {
      const opening = clamp(i.opening ?? 0, 0, 1);
      return { id: i.id, maxFlow: i.maxFlow, command: opening, opening, flow: 0, strokeS: i.strokeS ?? 0 };
    });
    this.inletLimiters = this.inlets.map((i) => new RateLimiter({ risePerS: Infinity, y0: i.opening }));
    const out = o.outlet;
    const opening = out?.mode === 'gravity' ? clamp(out.opening ?? 1, 0, 1) : 0;
    this.outlet = {
      mode: out?.mode ?? 'gravity',
      maxFlow: out?.mode === 'gravity' ? out.maxFlow : 0,
      command: opening,
      opening,
      demand: out?.mode === 'demand' ? Math.max(0, out.flow ?? 0) : 0,
      strokeS: out?.mode === 'gravity' ? out.strokeS ?? 0 : 0,
    };
    this.outletLimiter = new RateLimiter({ risePerS: Infinity, y0: opening });
    this.switches = (o.switches ?? []).map((s) => new LevelSwitch(s, 0.01 * o.height));
    for (const s of this.switches) s.update(this.level);
    this.transmitter = new Transmitter({ min: 0, max: o.height, ...o.transmitter });
    this.transmitter.reset(this.level);
    this.empty = this.level <= this.emptyLevel;
  }

  /** Liquid volume in m³. */
  get volume(): number { return this.level * this.area; }
  /** Volume of the full tank in m³. */
  get capacity(): number { return this.height * this.area; }
  /** True level as a fraction 0…1 of the tank height (handy for drawing). */
  get fill(): number { return this.level / this.height; }

  /** Look up an inlet; throws when the id is unknown (a typo should not fail silently). */
  inlet(id: string): TankInlet {
    const i = this.inlets.find((x) => x.id === id);
    if (!i) throw new Error(`Tank: unknown inlet "${id}"`);
    return i;
  }

  /** Command an inlet: `true`/`false` or an opening 0…1. */
  setInlet(id: string, opening: number | boolean): void {
    this.inlet(id).command = toOpening(opening);
  }

  /** Command the outlet valve (gravity mode): `true`/`false` or an opening 0…1. */
  setOutlet(opening: number | boolean): void {
    this.outlet.command = toOpening(opening);
  }

  /** Set the flow drawn by the consumer (demand mode), m³/s. */
  setDemand(flow: number): void {
    this.outlet.demand = Math.max(0, flow);
  }

  /** State of a level switch; throws when the id is unknown. */
  switchOn(id: string): boolean {
    const s = this.switches.find((x) => x.id === id);
    if (!s) throw new Error(`Tank: unknown level switch "${id}"`);
    return s.on;
  }

  resetTotals(): void { this.spilled = 0; this.totalIn = 0; this.totalOut = 0; }

  /** Advance the tank by `dt` seconds. */
  step(dt: number): void {
    if (!(dt > 0)) return;
    this.time += dt;
    // Actuators
    let qin = 0;
    this.inlets.forEach((inl, k) => {
      const lim = this.inletLimiters[k];
      lim.risePerS = lim.fallPerS = inl.strokeS > 0 ? 1 / inl.strokeS : Infinity;
      inl.opening = lim.step(clamp(inl.command, 0, 1), dt);
      inl.flow = Math.max(0, inl.maxFlow) * inl.opening;
      qin += inl.flow;
    });
    const out = this.outlet;
    this.outletLimiter.risePerS = this.outletLimiter.fallPerS = out.strokeS > 0 ? 1 / out.strokeS : Infinity;
    out.opening = this.outletLimiter.step(clamp(out.command, 0, 1), dt);

    const A = this.area, H = this.height, h0 = this.level;
    let h: number, qout: number;
    if (out.mode === 'gravity') {
      // A·dh/dt = qin − c·√h, integrated with the implicit Euler rule. Solving the resulting
      // quadratic for s = √h keeps the level non-negative and the equilibrium exact for any dt.
      const c = (Math.max(0, out.maxFlow) * out.opening) / Math.sqrt(H);
      const b = (dt * c) / A;
      const s = (-b + Math.sqrt(b * b + 4 * (h0 + (dt * qin) / A))) / 2;
      h = s * s;
      qout = c * s;
      if (h > H) { h = H; qout = c * Math.sqrt(H); }
    } else {
      qout = out.demand;
      h = h0 + (dt * (qin - qout)) / A;
      if (h < 0) { qout = Math.max(0, qin + (h0 * A) / dt); h = 0; }   // cannot draw more than there is
      if (h > H) h = H;
    }
    // Whatever the balance leaves over once the tank is full goes over the rim.
    const spill = Math.max(0, (qin - qout) * dt - (h - h0) * A);
    this.overflowFlow = spill / dt;
    this.overflow = spill > 1e-12 * A * H;
    this.spilled += spill;
    this.level = h;
    this.inflow = qin;
    this.outflow = qout;
    this.totalIn += qin * dt;
    this.totalOut += qout * dt;
    this.empty = h <= this.emptyLevel;
    for (const sw of this.switches) sw.update(h);
    this.transmitter.step(h, dt);
  }

  /**
   * Level at which a gravity-drained tank settles for a constant inflow (m), ignoring the rim:
   * `height · (inflow / (maxFlow · opening))²`. Infinity when the outlet is closed.
   */
  equilibriumLevel(inflow: number, opening: number = this.outlet.opening): number {
    const q = this.outlet.maxFlow * opening;
    return q > 0 ? this.height * (inflow / q) ** 2 : Infinity;
  }
}

function toOpening(v: number | boolean): number {
  return typeof v === 'boolean' ? (v ? 1 : 0) : clamp(Number.isFinite(v) ? v : 0, 0, 1);
}

// ------------------------------------------------------------------ batch tank

export interface BatchTankOptions {
  /** Cross-section in m². Default 0.5. */
  area?: number;
  /** Height in m. Default 1.2. */
  height?: number;
  /** Feed flow of ingredient A with its valve open, m³/s. Default 0.02. */
  flowA?: number;
  /** Feed flow of ingredient B with its valve open, m³/s. Default 0.02. */
  flowB?: number;
  /** Drain flow with the drain valve open and the tank full, m³/s (gravity drain, ∝ √level). Default 0.04. */
  drainFlow?: number;
  /** Level switches. Default: `low` at 10 %, `mid` at 50 % and `high` at 90 % of the height. */
  switches?: LevelSwitchOptions[];
  /** Level in m the liquid must reach before the agitator mixes anything. Default 10 % of the height. */
  agitatorMinLevel?: number;
  /** Electric heater power in kW; 0 = no heater. Default 0. */
  heaterKw?: number;
  /** Level in m that covers the heater. Default 10 % of the height. */
  heaterMinLevel?: number;
  /** Ambient temperature in °C, also the default feed temperature. Default 25. */
  ambientC?: number;
  /** Feed temperatures in °C. Default: ambient. */
  tempA?: number;
  tempB?: number;
  /** Heat loss to the surroundings in W/K. Default 20. */
  lossWPerK?: number;
  transmitter?: Partial<TransmitterOptions>;
}

export interface BatchInputs {
  /** Feed valve of ingredient A. */
  valveA: boolean;
  /** Feed valve of ingredient B. */
  valveB: boolean;
  agitator: boolean;
  /** Drain valve at the bottom. */
  drain: boolean;
  heater: boolean;
}

/** What went into one batch, recorded at the moment the drain valve opened. */
export interface BatchRecord {
  /** 1-based batch number. */
  index: number;
  /** Volume of ingredient A in the tank when draining began, m³. */
  volumeA: number;
  /** Volume of ingredient B in the tank when draining began, m³. */
  volumeB: number;
  /** Seconds the agitator ran on the complete mixture (since the last feed stopped). */
  mixedS: number;
  /** Temperature when draining began, °C. */
  temperatureC: number;
  /** A feed valve was open after draining had begun: raw material went straight to the product. */
  fedWhileDraining: boolean;
  /** The tank ran over while this batch was being made. */
  overflowed: boolean;
  /** Time the first liquid entered the empty tank, s. */
  startedAt: number;
  /** Time the drain valve opened, s. */
  drainStartedAt: number;
  /** Time the tank was empty again, s. */
  finishedAt: number;
}

export interface Recipe {
  /** Target volume of ingredient A, m³. */
  volumeA: number;
  /** Target volume of ingredient B, m³. */
  volumeB: number;
  /** Minimum mixing time, s. */
  mixS: number;
  /** Allowed deviation of each volume as a fraction of its target. Default 0.05 (±5 %). */
  tolerance?: number;
  /** Minimum temperature at the start of draining, °C (omit when the recipe has no heating step). */
  minTempC?: number;
}

export type BatchError = 'volume-a' | 'volume-b' | 'mix-time' | 'temperature' | 'fed-while-draining' | 'overflow';

/** Compare a finished batch with its recipe. `errors` is empty when the batch is good. */
export function checkBatch(batch: BatchRecord, recipe: Recipe): { ok: boolean; errors: BatchError[] } {
  const tol = recipe.tolerance ?? 0.05;
  const errors: BatchError[] = [];
  if (Math.abs(batch.volumeA - recipe.volumeA) > tol * recipe.volumeA + 1e-12) errors.push('volume-a');
  if (Math.abs(batch.volumeB - recipe.volumeB) > tol * recipe.volumeB + 1e-12) errors.push('volume-b');
  if (batch.mixedS < recipe.mixS - 1e-9) errors.push('mix-time');
  if (recipe.minTempC != null && batch.temperatureC < recipe.minTempC) errors.push('temperature');
  if (batch.fedWhileDraining) errors.push('fed-while-draining');
  if (batch.overflowed) errors.push('overflow');
  return { ok: errors.length === 0, errors };
}

/** zh-TW wording for a batch error, for task feedback in lessons. */
export function describeBatchError(e: BatchError): string {
  switch (e) {
    case 'volume-a': return '原料 A 的量不符配方';
    case 'volume-b': return '原料 B 的量不符配方';
    case 'mix-time': return '攪拌時間不足';
    case 'temperature': return '排料時溫度未達配方要求';
    case 'fed-while-draining': return '排料期間進料閥仍開啟，原料直接流進成品';
    case 'overflow': return '桶槽溢流';
  }
}

const WATER_J_PER_M3_K = 1000 * 4186; // density × specific heat of water

/**
 * Mixing tank for sequence lessons: feed A, feed B, agitate, (heat,) drain.
 *
 * ```ts
 * const mixer = new BatchTank({ flowA: 0.02, flowB: 0.02 });
 * mixer.step({ valveA: q.fillA, valveB: q.fillB, agitator: q.mix, drain: q.drain }, dt);
 * i.low = mixer.switchOn('low'); i.mid = mixer.switchOn('mid'); i.high = mixer.switchOn('high');
 * const last = mixer.batches.at(-1);
 * if (last && checkBatch(last, { volumeA: 0.3, volumeB: 0.24, mixS: 5 }).ok) ctx.completeTask('good-batch');
 * ```
 *
 * The contents are treated as water and as perfectly mixed when they leave (drain and overflow
 * remove A and B in proportion). A batch is recorded when the drain valve opens and is finished
 * when the tank is empty again.
 */
export class BatchTank {
  /** The underlying vessel (level, switches, transmitter, flows). Inlets `A` and `B`. */
  readonly tank: Tank;
  /** Present commands; `step()` merges what it is given into this object. */
  readonly inputs: BatchInputs = { valveA: false, valveB: false, agitator: false, drain: false, heater: false };
  /** Volume of ingredient A in the tank, m³. */
  volumeA = 0;
  /** Volume of ingredient B in the tank, m³. */
  volumeB = 0;
  /** Seconds the agitator has run on the present contents since the last feed stopped. */
  mixedS = 0;
  temperatureC: number;
  /** Heater switched on without enough liquid over it (it would burn out). */
  dryFire = false;
  /** Finished batches, oldest first. */
  readonly batches: BatchRecord[] = [];
  agitatorMinLevel: number;
  heaterKw: number;
  heaterMinLevel: number;
  ambientC: number;
  tempA: number;
  tempB: number;
  lossWPerK: number;
  private startedAt: number | null = null;
  private pending: BatchRecord | null = null;
  private overflowed = false;

  constructor(o: BatchTankOptions = {}) {
    const height = o.height ?? 1.2;
    this.tank = new Tank({
      area: o.area ?? 0.5,
      height,
      inlets: [{ id: 'A', maxFlow: o.flowA ?? 0.02 }, { id: 'B', maxFlow: o.flowB ?? 0.02 }],
      outlet: { mode: 'gravity', maxFlow: o.drainFlow ?? 0.04, opening: 0 },
      switches: o.switches ?? [{ id: 'low', at: 0.1 * height }, { id: 'mid', at: 0.5 * height }, { id: 'high', at: 0.9 * height }],
      transmitter: o.transmitter,
    });
    this.agitatorMinLevel = o.agitatorMinLevel ?? 0.1 * height;
    this.heaterKw = o.heaterKw ?? 0;
    this.heaterMinLevel = o.heaterMinLevel ?? 0.1 * height;
    this.ambientC = o.ambientC ?? 25;
    this.tempA = o.tempA ?? this.ambientC;
    this.tempB = o.tempB ?? this.ambientC;
    this.lossWPerK = o.lossWPerK ?? 20;
    this.temperatureC = this.ambientC;
  }

  get level(): number { return this.tank.level; }
  get volume(): number { return this.tank.volume; }
  get fill(): number { return this.tank.fill; }
  get empty(): boolean { return this.tank.empty; }
  get overflow(): boolean { return this.tank.overflow; }
  get time(): number { return this.tank.time; }
  /** True from the moment the drain valve opened until the tank is empty. */
  get draining(): boolean { return this.pending !== null; }
  /** True while the agitator is running in enough liquid to mix. */
  get mixing(): boolean { return this.inputs.agitator && this.tank.level >= this.agitatorMinLevel; }
  /** Share of ingredient A in the present contents, 0…1 (0 when empty). */
  get ratioA(): number { const v = this.volumeA + this.volumeB; return v > 0 ? this.volumeA / v : 0; }

  switchOn(id: string): boolean { return this.tank.switchOn(id); }

  /** Merge `inputs` into the present commands and advance by `dt` seconds. */
  step(inputs: Partial<BatchInputs>, dt: number): void {
    Object.assign(this.inputs, inputs);
    if (!(dt > 0)) return;
    const { tank, inputs: cmd } = this;
    const v0 = tank.volume;
    // The batch is recorded at the instant the drain valve opens, before anything has left.
    if (cmd.drain && !this.pending && !tank.empty) {
      this.pending = {
        index: this.batches.length + 1,
        volumeA: this.volumeA, volumeB: this.volumeB, mixedS: this.mixedS, temperatureC: this.temperatureC,
        fedWhileDraining: false, overflowed: this.overflowed,
        startedAt: this.startedAt ?? tank.time, drainStartedAt: tank.time, finishedAt: NaN,
      };
    }
    tank.setInlet('A', cmd.valveA);
    tank.setInlet('B', cmd.valveB);
    tank.setOutlet(cmd.drain);
    tank.step(dt);

    // Composition: add the feeds, then take drain and overflow out in proportion.
    const dA = tank.inlet('A').flow * dt, dB = tank.inlet('B').flow * dt;
    const added = dA + dB;
    const v1 = v0 + added;
    if (added > 0 && v1 > 0) this.temperatureC = (v0 * this.temperatureC + dA * this.tempA + dB * this.tempB) / v1;
    const keep = v1 > 0 ? clamp(tank.volume / v1, 0, 1) : 0;
    this.volumeA = (this.volumeA + dA) * keep;
    this.volumeB = (this.volumeB + dB) * keep;

    if (added > 0 && this.startedAt === null) { this.startedAt = tank.time - dt; this.overflowed = false; }
    if (tank.overflow) { this.overflowed = true; if (this.pending) this.pending.overflowed = true; }

    // Mixing time counts on the complete mixture only: any fresh feed restarts it.
    if (added > 0) this.mixedS = 0;
    else if (this.mixing && !this.pending) this.mixedS += dt;

    // Heating and heat loss (contents treated as water).
    const vol = tank.volume;
    this.dryFire = cmd.heater && this.heaterKw > 0 && tank.level < this.heaterMinLevel;
    if (vol > 1e-9) {
      const cap = vol * WATER_J_PER_M3_K;
      const heat = cmd.heater && !this.dryFire ? this.heaterKw * 1000 : 0;
      // dT/dt = (heat − UA·(T − Tamb)) / C, solved exactly over the step.
      if (this.lossWPerK > 0) {
        const tInf = this.ambientC + heat / this.lossWPerK;
        this.temperatureC = tInf + (this.temperatureC - tInf) * Math.exp((-this.lossWPerK * dt) / cap);
      } else this.temperatureC += (heat * dt) / cap;
      if (this.temperatureC > 100) this.temperatureC = 100;   // it boils; no pressure vessel here
    } else this.temperatureC = this.ambientC;

    if (this.pending && added > 0) this.pending.fedWhileDraining = true;
    if (this.pending && tank.empty && added === 0) {
      this.pending.finishedAt = tank.time;
      this.batches.push(this.pending);
      this.pending = null;
      this.startedAt = null;
      this.volumeA = 0; this.volumeB = 0; this.mixedS = 0;
      tank.level = 0;
    }
  }
}
