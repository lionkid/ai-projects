/**
 * Three-phase squirrel-cage induction motor behind a direct-on-line starter (`DolStarter`) or a
 * variable-frequency drive (`Vfd`), with the driven load.
 *
 * The motor is a quasi-static model built from nameplate ratios, not an equivalent circuit:
 *
 *  - flux  φ = (V/f) / (V_rated/f_rated);
 *  - slip frequency  f_s = f − rpm·poles/120, normalised  x = f_s / f_s,rated;
 *  - torque  T = T_rated · φ² · g(x): proportional to the slip up to the breakdown torque, then
 *    falling in a straight line to the locked-rotor torque;
 *  - current  I = √(I_m² + I_r²): magnetising current I_m (grows steeply when over-fluxed) and a
 *    rotor component I_r ∝ φ·x that saturates towards the locked-rotor current.
 *
 * The shaft follows  J·dω/dt = T − T_load. Everything electrical faster than that (stator
 * transients, PWM ripple, current control) is left out. The drive is a plain V/f drive: no
 * voltage boost, no slip compensation, no stall prevention, no flying start.
 */
import { clamp } from './dynamics';

// ------------------------------------------------------------------ motor and load

export interface MotorNameplate {
  /** Rated shaft power in kW. */
  ratedKw: number;
  /** Rated line voltage in V. */
  ratedVolts: number;
  /** Rated frequency in Hz. */
  ratedHz: number;
  /** Rated line current in A. */
  ratedAmps: number;
  /** Rated speed in rpm (below the synchronous speed 120·f/poles). */
  ratedRpm: number;
  poles: number;
  /** Rotor inertia in kg·m². */
  inertia: number;
  /** Locked-rotor (starting) current as a multiple of the rated current. Typically 6–8. */
  lockedRotorCurrentRatio: number;
  /** Locked-rotor (starting) torque as a multiple of the rated torque. Typically 1.5–2.5. */
  lockedRotorTorqueRatio: number;
  /** Breakdown (pull-out) torque as a multiple of the rated torque. Typically 2–3. */
  breakdownTorqueRatio: number;
  /** No-load (magnetising) current as a multiple of the rated current. Typically 0.3–0.5. */
  noLoadCurrentRatio: number;
  /** Efficiency at rated load, 0…1. */
  efficiency: number;
}

/**
 * A typical small motor as sold in Taiwan: 0.75 kW (1 HP), 4 poles, 220 V, 60 Hz.
 * The catalogue ratios are typical figures for this size, not the data of a particular make.
 */
export const DEFAULT_MOTOR: MotorNameplate = {
  ratedKw: 0.75, ratedVolts: 220, ratedHz: 60, ratedAmps: 3.4, ratedRpm: 1720, poles: 4,
  inertia: 0.002,
  lockedRotorCurrentRatio: 6.5, lockedRotorTorqueRatio: 2.0, breakdownTorqueRatio: 2.6,
  noLoadCurrentRatio: 0.45, efficiency: 0.8,
};

/** The same size for a 400 V / 50 Hz supply (typical figures). */
export const MOTOR_400V_50HZ: MotorNameplate = {
  ...DEFAULT_MOTOR, ratedVolts: 400, ratedHz: 50, ratedAmps: 1.9, ratedRpm: 1420,
};

export interface MechanicalLoad {
  /** Inertia of the driven machine referred to the motor shaft, kg·m². */
  inertia: number;
  /**
   * Torque the load demands at the given motor speed, N·m.
   * Passive load (default): called with |rpm|, must return a value ≥ 0; the torque always opposes
   * the motion and holds the shaft at standstill until the motor overcomes it.
   * Active load: called with the signed rpm; a positive value pushes the shaft backwards whatever
   * it is doing (a hoist with a hanging load).
   */
  loadTorque(rpm: number): number;
  /** See `loadTorque`. Default false. */
  active?: boolean;
}

/** Friction-like load whose torque does not depend on speed: conveyor, extruder, positive-displacement pump. */
export function constantTorqueLoad(torqueNm: number, inertia: number): MechanicalLoad {
  return { inertia, loadTorque: () => torqueNm };
}

/** Fan or centrifugal pump: torque grows with the square of the speed, `torqueAtRatedNm` at `ratedRpm`. */
export function fanLoad(torqueAtRatedNm: number, ratedRpm: number, inertia: number): MechanicalLoad {
  return { inertia, loadTorque: (rpm) => torqueAtRatedNm * (rpm / ratedRpm) ** 2 };
}

const RPM_TO_RAD = (2 * Math.PI) / 60;
/** Integration step used inside the drive models, s. */
const SUBSTEP = 0.001;
/** Share of the rated losses that does not depend on the load (iron, friction); typical. */
const FIXED_LOSS_SHARE = 0.3;

export class InductionMotor {
  readonly nameplate: MotorNameplate;
  load: MechanicalLoad;
  /** Shaft speed in rpm (positive = forward). */
  rpm = 0;
  /** Air-gap torque in N·m (positive = forward). */
  torqueNm = 0;
  /** Line current in A. */
  amps = 0;
  /** Power drawn from the supply in W; negative while the motor regenerates. */
  electricalW = 0;
  /** Rated torque in N·m: rated power / rated angular speed. */
  readonly ratedTorqueNm: number;
  /** Synchronous speed at rated frequency in rpm: 120·f / poles. */
  readonly syncRpm: number;
  /** Slip frequency at rated load in Hz. */
  readonly ratedSlipHz: number;
  private readonly xLocked: number;
  private readonly xSat: number;
  private readonly iMagN: number;
  private readonly iRotorN: number;
  private readonly ratedLossW: number;

  /**
   * @param nameplate Anything omitted is taken from `DEFAULT_MOTOR`.
   * @param load The driven machine. Default: the bare motor — no added inertia, and 1 % of the
   *   rated torque as bearing and fan friction so that it coasts to a stop. A load you pass in is
   *   taken as given (a frictionless flywheel never stops by itself).
   */
  constructor(nameplate: Partial<MotorNameplate> = {}, load?: MechanicalLoad) {
    const n = { ...DEFAULT_MOTOR, ...nameplate };
    this.nameplate = n;
    this.syncRpm = (120 * n.ratedHz) / n.poles;
    if (!(n.ratedRpm > 0 && n.ratedRpm < this.syncRpm)) {
      throw new Error(`InductionMotor: ratedRpm ${n.ratedRpm} must lie below the synchronous speed ${this.syncRpm}`);
    }
    this.ratedTorqueNm = (n.ratedKw * 1000) / (n.ratedRpm * RPM_TO_RAD);
    this.load = load ?? constantTorqueLoad(0.01 * this.ratedTorqueNm, 0);
    this.ratedSlipHz = n.ratedHz - (n.ratedRpm * n.poles) / 120;
    this.xLocked = n.ratedHz / this.ratedSlipHz;
    this.iMagN = n.noLoadCurrentRatio * n.ratedAmps;
    this.iRotorN = Math.sqrt(Math.max(1e-9, n.ratedAmps ** 2 - this.iMagN ** 2));
    // Saturation constant of the rotor current, chosen so that the total current at standstill on
    // the rated supply equals the locked-rotor current while the rated point stays exact.
    const r = Math.sqrt(Math.max(1, (n.lockedRotorCurrentRatio * n.ratedAmps) ** 2 - this.iMagN ** 2)) / this.iRotorN;
    const xl = this.xLocked;
    this.xSat = r > 1 && xl > r ? xl * Math.sqrt((r * r - 1) / (xl * xl - r * r)) : Infinity;
    this.ratedLossW = n.ratedKw * 1000 * (1 / clamp(n.efficiency, 0.3, 0.999) - 1);
  }

  /** Flux relative to rated for a supply of `volts` at `hz`. */
  fluxAt(volts: number, hz: number): number {
    const n = this.nameplate;
    return hz === 0 ? 0 : Math.abs(volts / hz) / (n.ratedVolts / n.ratedHz);
  }

  /** Slip frequency in Hz for a supply frequency `hz` (signed) at shaft speed `rpm`. */
  slipHz(hz: number, rpm: number): number {
    return hz - (rpm * this.nameplate.poles) / 120;
  }

  /** Static torque–speed characteristic: air-gap torque in N·m. */
  torqueAt(volts: number, hz: number, rpm: number): number {
    const phi = this.fluxAt(volts, hz);
    if (phi === 0) return 0;
    const x = this.slipHz(hz, rpm) / this.ratedSlipHz;
    return this.ratedTorqueNm * phi * phi * Math.sign(x) * this.shape(Math.abs(x));
  }

  /** Static current–speed characteristic: line current in A. */
  ampsAt(volts: number, hz: number, rpm: number): number {
    const phi = this.fluxAt(volts, hz);
    if (phi === 0) return 0;
    const x = Math.abs(this.slipHz(hz, rpm) / this.ratedSlipHz);
    // Magnetising current with a typical saturation curve: +30 % at 110 % flux, ×1.75 at 120 %.
    const im = (this.iMagN * (phi + 0.3 * phi ** 7)) / 1.3;
    const xs = this.xSat;
    const ir = Number.isFinite(xs)
      ? (this.iRotorN * phi * x * Math.sqrt(1 + 1 / (xs * xs))) / Math.sqrt(1 + (x / xs) ** 2)
      : this.iRotorN * phi * x;
    return Math.hypot(im, ir);
  }

  /** Torque as a multiple of rated for a normalised slip x ≥ 0 at rated flux. */
  private shape(x: number): number {
    const n = this.nameplate;
    const kb = n.breakdownTorqueRatio, kl = n.lockedRotorTorqueRatio, xl = this.xLocked;
    if (x <= kb) return x;
    if (x >= xl || xl <= kb) return kl;
    return kb + ((kl - kb) * (x - kb)) / (xl - kb);
  }

  /**
   * One integration step of `dt` seconds on a supply of `volts` at `hz` (negative `hz` = reversed
   * phase sequence; `volts` = 0 = disconnected, the motor coasts). Keep `dt` at a few milliseconds
   * or use `run()`, which sub-steps.
   */
  step(volts: number, hz: number, dt: number): void {
    const n = this.nameplate, load = this.load;
    const J = Math.max(1e-6, n.inertia + Math.max(0, load.inertia));
    const w = this.rpm * RPM_TO_RAD;
    const tm = this.torqueAt(volts, hz, this.rpm);
    // Slope −dT/dω of the motor in its stable (linear) region, used implicitly: the mechanical
    // time constant J/slope is often shorter than the step.
    const phi = this.fluxAt(volts, hz);
    const linear = Math.abs(this.slipHz(hz, this.rpm)) <= n.breakdownTorqueRatio * this.ratedSlipHz;
    const kMotor = phi > 0 && linear ? (this.ratedTorqueNm * phi * phi * n.poles) / (4 * Math.PI * this.ratedSlipHz) : 0;
    let wNew: number;
    if (load.active) {
      const tl = load.loadTorque(this.rpm);
      wNew = w + (dt * (tm - tl)) / (J + dt * kMotor);
    } else {
      const speed = Math.abs(this.rpm);
      const mag = Math.max(0, load.loadTorque(speed));
      const kLoad = Math.max(0, (load.loadTorque(speed + 1) - mag) / RPM_TO_RAD);
      if (Math.abs(w) < 1e-9) {
        // At rest: static friction holds until the motor torque exceeds it.
        wNew = Math.abs(tm) <= mag ? 0 : (dt * (tm - Math.sign(tm) * mag)) / (J + dt * (kMotor + kLoad));
      } else {
        wNew = w + (dt * (tm - Math.sign(w) * mag)) / (J + dt * (kMotor + kLoad));
        // Friction cannot push the shaft through zero: it stops there unless the motor drives on.
        if (wNew * w < 0 && Math.abs(this.torqueAt(volts, hz, 0)) <= Math.max(0, load.loadTorque(0))) wNew = 0;
      }
    }
    this.rpm = wNew / RPM_TO_RAD;
    this.torqueNm = this.torqueAt(volts, hz, this.rpm);
    this.amps = this.ampsAt(volts, hz, this.rpm);
    const loss = phi > 0
      ? this.ratedLossW * (FIXED_LOSS_SHARE * phi * phi * Math.abs(hz) / n.ratedHz + (1 - FIXED_LOSS_SHARE) * (this.amps / n.ratedAmps) ** 2)
      : 0;
    this.electricalW = this.torqueNm * wNew + loss;
  }

  /** Advance by `dt` seconds in sub-steps of at most 1 ms. */
  run(volts: number, hz: number, dt: number): void {
    if (!(dt > 0)) return;
    const k = Math.max(1, Math.ceil(dt / SUBSTEP - 1e-9));
    for (let i = 0; i < k; i++) this.step(volts, hz, dt / k);
  }
}

// ------------------------------------------------------------------ thermal overload (I²t)

/**
 * Thermal image used by the overload relay and by the drive's electronic motor protection:
 * dθ/dt = ((I/I_set)² − θ) / τ, trip at θ = 1.125² (the relay must hold 1.05 × and must trip at
 * 1.2 × its setting; 1.125 is the usual middle).
 */
class ThermalImage {
  static readonly TRIP = 1.125 ** 2;
  theta = 0;
  constructor(public tau: number) {}

  /** Time constant that trips in `seconds` from cold at `multiple` times the setting. */
  static tauFor(seconds: number, multiple: number): number {
    const m2 = multiple * multiple;
    return seconds / Math.log(m2 / (m2 - ThermalImage.TRIP));
  }

  /** Returns true when the trip level is reached. */
  step(currentRatio: number, dt: number): boolean {
    const target = currentRatio * currentRatio;
    this.theta = target + (this.theta - target) * Math.exp(-dt / this.tau);
    return this.theta >= ThermalImage.TRIP;
  }

  /** Skip the cooling-down wait before a reset: at most `fraction` of the trip level is kept. */
  coolTo(fraction: number): void { this.theta = Math.min(this.theta, fraction * ThermalImage.TRIP); }

  get pct(): number { return (this.theta / ThermalImage.TRIP) * 100; }
}

/** Heat left in a thermal image after a reset, as a fraction of the trip level ("warm", not cold). */
const WARM_AFTER_RESET = 0.7;

// ------------------------------------------------------------------ direct-on-line starter

export interface DolInputs {
  /** Forward contactor coil energised. */
  run: boolean;
  /** Reverse contactor coil energised (reversing starter). */
  reverse: boolean;
  /** Reset button of the overload relay / re-closing the breaker (acts on the rising edge). */
  reset: boolean;
}

export type DolStatus = 'stopped' | 'starting' | 'running' | 'tripped';
/** `OL`: thermal overload relay tripped. `SC`: both contactors closed at once — a phase-to-phase short. */
export type DolFault = null | 'OL' | 'SC';

export interface DolOptions {
  motor?: Partial<MotorNameplate>;
  load?: MechanicalLoad;
  /** Supply line voltage in V and frequency in Hz. Default: the motor's rated values. */
  lineVolts?: number;
  lineHz?: number;
  /** Current setting of the overload relay in A. Default: the motor's rated current. */
  overloadAmps?: number;
  /**
   * Trip class of the overload relay (IEC 60947-4-1): class 10 must trip within 4…10 s at 7.2 ×
   * the setting from cold, class 20 within 6…20 s, class 30 within 9…30 s. Default 10. The model
   * trips after 0.8 × the class time at 7.2 ×.
   */
  tripClass?: number;
}

/**
 * Motor started by switching it straight onto the line with a contactor, protected by a thermal
 * overload relay.
 *
 * ```ts
 * const dol = new DolStarter({ load: constantTorqueLoad(3, 0.01) });
 * dol.step({ run: plc.q.km1 }, dt);
 * plc.i.overloadOk = !dol.tripped;      // the relay's NC contact 95–96
 * ```
 *
 * The starting current is about `lockedRotorCurrentRatio` × rated and stays high until the motor
 * is nearly up to speed.
 *
 * `run` / `reverse` are the contactor coils, so whether the motor restarts after a reset is up to
 * the control circuit (your PLC program): with a maintained run signal it restarts at once.
 *
 * Simplification: a real bimetal relay can only be reset after cooling down for a few minutes.
 * The model skips that wait — a reset always works and leaves the relay warm (70 % of its trip
 * level), so a restart succeeds, and a persisting overload trips sooner than it did from cold.
 */
export class DolStarter {
  readonly motor: InductionMotor;
  readonly inputs: DolInputs = { run: false, reverse: false, reset: false };
  lineVolts: number;
  lineHz: number;
  overloadAmps: number;
  /** Two motor leads swapped: the motor turns the other way. */
  phaseSwapped = false;
  /** Main contacts closed: +1 forward contactor, −1 reverse contactor, 0 open. */
  direction: -1 | 0 | 1 = 0;
  fault: DolFault = null;
  /** Simulated time in s. */
  time = 0;
  /** Time of the last trip in s (NaN before the first one). */
  trippedAt = NaN;
  private thermal: ThermalImage;
  private lastReset = false;

  constructor(o: DolOptions = {}) {
    this.motor = new InductionMotor(o.motor, o.load);
    const n = this.motor.nameplate;
    this.lineVolts = o.lineVolts ?? n.ratedVolts;
    this.lineHz = o.lineHz ?? n.ratedHz;
    this.overloadAmps = o.overloadAmps ?? n.ratedAmps;
    this.thermal = new ThermalImage(ThermalImage.tauFor(0.8 * (o.tripClass ?? 10), 7.2));
  }

  /** True while a contactor is closed. */
  get contactor(): boolean { return this.direction !== 0; }
  /** True once the overload relay has tripped (its NC contact 95–96 is open) until reset. */
  get tripped(): boolean { return this.fault === 'OL'; }
  get motorRpm(): number { return this.motor.rpm; }
  get amps(): number { return this.motor.amps; }
  /** Motor torque in percent of rated. */
  get torquePct(): number { return (this.motor.torqueNm / this.motor.ratedTorqueNm) * 100; }
  /** Heating of the overload relay in percent of its trip level. */
  get thermalPct(): number { return this.thermal.pct; }
  get status(): DolStatus {
    if (this.fault) return 'tripped';
    if (!this.direction) return 'stopped';
    return Math.abs(this.motor.rpm) < 0.9 * this.motor.syncRpm * (this.lineHz / this.motor.nameplate.ratedHz) ? 'starting' : 'running';
  }

  private trip(fault: Exclude<DolFault, null>): void {
    this.fault = fault;
    this.trippedAt = this.time;
  }

  /** Merge `inputs` into the present commands and advance by `dt` seconds. */
  step(inputs: Partial<DolInputs>, dt: number): void {
    Object.assign(this.inputs, inputs);
    const inp = this.inputs;
    if (inp.reset && !this.lastReset && this.fault) {
      this.fault = null;
      this.thermal.coolTo(WARM_AFTER_RESET);
    }
    this.lastReset = inp.reset;
    if (!(dt > 0)) return;
    const k = Math.max(1, Math.ceil(dt / SUBSTEP - 1e-9));
    const h = dt / k, t0 = this.time;
    for (let i = 0; i < k; i++) {
      this.time = t0 + (i + 1) * h;
      if (!this.fault && inp.run && inp.reverse) this.trip('SC');
      this.direction = this.fault ? 0 : inp.run ? 1 : inp.reverse ? -1 : 0;
      const sign = this.direction * (this.phaseSwapped ? -1 : 1);
      this.motor.step(this.direction ? this.lineVolts : 0, sign * this.lineHz, h);
      if (this.thermal.step(this.motor.amps / this.overloadAmps, h) && !this.fault) this.trip('OL');
    }
    this.time = t0 + dt;
  }
}

// ------------------------------------------------------------------ variable-frequency drive

export type VfdControlSource = 'keypad' | 'terminal' | 'fieldbus';
export type VfdReferenceSource = 'keypad' | 'analog' | 'preset' | 'fieldbus';
export type VfdStopMode = 'ramp' | 'coast';

export interface VfdParams {
  /** Motor rated (base) frequency in Hz: the output voltage reaches `ratedVolts` here. */
  ratedHz: number;
  /** Motor rated voltage in V. */
  ratedVolts: number;
  /** Motor rated current in A: 100 % for the overload protection and the over-current level. */
  ratedAmps: number;
  /** Motor rated speed in rpm (used for the speed display). */
  ratedRpm: number;
  /** Number of motor poles. */
  poles: number;
  /** Lower limit of the frequency reference while running, Hz. */
  minHz: number;
  /** Upper limit of the output frequency, Hz; also the base of the ramp times. */
  maxHz: number;
  /** Time to accelerate from 0 Hz to `maxHz`, s. */
  accelS: number;
  /** Time to decelerate from `maxHz` to 0 Hz, s. */
  decelS: number;
  /** Who may start and stop the motor. */
  controlSource: VfdControlSource;
  /** Where the frequency reference comes from. */
  referenceSource: VfdReferenceSource;
  /** `'ramp'`: decelerate to 0 Hz. `'coast'`: switch the output off at once. */
  stopMode: VfdStopMode;
  /** Frequency for 0 V at the analog input, Hz. */
  analogMinHz: number;
  /** Frequency for 10 V at the analog input, Hz. */
  analogMaxHz: number;
  /** Preset ("multi-step") frequencies in Hz, selected by `presetIndex`. */
  presets: number[];
  /** A braking resistor is connected and the braking chopper enabled. */
  brakingResistor: boolean;
  /** Over-current trip level in percent of `ratedAmps`. */
  currentLimitPct: number;
}

export interface VfdInputs {
  /** Terminal FWD (maintained contact). */
  runFwd: boolean;
  /** Terminal REV (maintained contact). FWD and REV together = stop. */
  runRev: boolean;
  /** Fault reset from any source (terminal, keypad STOP/RESET key, fieldbus); acts on the rising edge. */
  reset: boolean;
  /** Voltage at the analog input, 0…10 V. */
  analogVolts: number;
  /** Frequency set on the keypad, Hz. */
  keypadRef: number;
  /** Keypad run state: true after RUN was pressed, false after STOP. */
  keypadRun: boolean;
  /** Keypad direction key: true = reverse. */
  keypadReverse: boolean;
  /** Frequency reference written over the fieldbus, Hz. */
  fieldbusRef: number;
  /** Run bit of the fieldbus control word. */
  fieldbusRun: boolean;
  /** Reverse bit of the fieldbus control word. */
  fieldbusReverse: boolean;
  /** Preset selected by the multi-step terminals (binary coded), 0-based index into `presets`. */
  presetIndex: number;
}

export type VfdStatus = 'ready' | 'accelerating' | 'running' | 'decelerating' | 'fault';
/** `OC` over-current, `OV` DC-bus over-voltage, `OL` motor overload (I²t). */
export type VfdFault = null | 'OC' | 'OV' | 'OL';

export interface VfdState {
  /** Output frequency in Hz; negative = reverse. */
  outputHz: number;
  /** Frequency the drive is ramping to in Hz (0 when stopped); negative = reverse. */
  referenceHz: number;
  /** Output line voltage in V (follows V/f). */
  outputVolts: number;
  /** Actual shaft speed in rpm; negative = reverse. */
  motorRpm: number;
  /** Speed shown on the keypad: output frequency × ratedRpm / ratedHz (from the parameters). */
  displayRpm: number;
  /** Output current in A. */
  amps: number;
  /** Motor torque in percent of the motor's rated torque; negative while braking a forward-turning motor. */
  torquePct: number;
  /** DC-link voltage in V. */
  dcBusVolts: number;
  status: VfdStatus;
  fault: VfdFault;
  /** Motor thermal model in percent of the OL trip level. */
  thermalPct: number;
  /** True while the braking chopper is dumping energy into the resistor. */
  braking: boolean;
}

export interface VfdFaultRecord {
  fault: Exclude<VfdFault, null>;
  /** Simulated time of the trip, s. */
  time: number;
  /** Operating point at the trip. */
  outputHz: number;
  amps: number;
  dcBusVolts: number;
}

/** Properties of the drive hardware and installation that are not keypad parameters. */
export interface VfdHardware {
  /** Supply line voltage in V. Default: the motor's rated voltage. */
  supplyVolts: number;
  /** DC-link capacitance in F. Default: about 23 J stored per kW at the nominal bus voltage (typical). */
  busCapacitanceF: number;
  /** Bus voltage at which the drive trips on OV. Default 410 V (200 V class) / 820 V (400 V class), typical. */
  ovTripVolts: number;
  /** Bus voltage at which the braking chopper switches on. Default 380 V / 760 V, typical. */
  chopperOnVolts: number;
  /** Braking resistor in Ω. Default: peak braking power equal to the motor's rated power. */
  brakeOhms: number;
  /** Motor overload protection: seconds until OL at 150 % current from cold. Default 60 (a common drive rating). */
  overloadSecondsAt150: number;
  /** Power the drive itself takes from the DC link (fan, control), W. Default 15. */
  standbyW: number;
}

export interface VfdOptions {
  /** The motor actually on the shaft. Default `DEFAULT_MOTOR`. */
  motor?: Partial<MotorNameplate>;
  load?: MechanicalLoad;
  /** Keypad parameters; anything omitted is taken from `defaultVfdParams(motor)`. */
  params?: Partial<VfdParams>;
  hardware?: Partial<VfdHardware>;
}

/**
 * V/f drive with ramps, command/reference source selection and the three classic trips.
 *
 * ```ts
 * const vfd = new Vfd({ load: constantTorqueLoad(2, 0.01), params: { controlSource: 'terminal', referenceSource: 'analog', accelS: 3, decelS: 3 } });
 * const s = vfd.step({ runFwd: plc.q.run, analogVolts: 5 }, dt);   // inputs persist between calls
 * conveyor.setMotorRpm(s.motorRpm);
 * if (s.fault) hmi.alarm(describeVfdFault(s.fault).name);
 * ```
 *
 * Only the selected sources are obeyed: with `controlSource: 'keypad'` the terminals do nothing.
 * Faults latch and switch the output off (the motor coasts). `reset` clears the fault; a run
 * command that is still on at that moment is ignored until it has been removed and given again.
 * Like the overload relay, the motor thermal model is left warm (70 %) by a reset instead of
 * making you wait for it to cool.
 */
export class Vfd {
  readonly params: VfdParams;
  readonly inputs: VfdInputs = {
    runFwd: false, runRev: false, reset: false, analogVolts: 0, keypadRef: 0, keypadRun: false, keypadReverse: false,
    fieldbusRef: 0, fieldbusRun: false, fieldbusReverse: false, presetIndex: 0,
  };
  readonly motor: InductionMotor;
  readonly hardware: VfdHardware;
  /** Two motor leads swapped: the motor turns against the direction the drive shows. */
  phaseSwapped = false;
  /** Trips so far, oldest first. */
  readonly faultLog: VfdFaultRecord[] = [];
  /** Simulated time in s. */
  time = 0;
  outputHz = 0;
  referenceHz = 0;
  outputVolts = 0;
  amps = 0;
  dcBusVolts: number;
  status: VfdStatus = 'ready';
  fault: VfdFault = null;
  braking = false;
  private enabled = false;
  private startInhibit = false;
  private lastReset = false;
  private busJ: number;
  private thermal: ThermalImage;

  constructor(o: VfdOptions = {}) {
    this.motor = new InductionMotor(o.motor, o.load);
    const n = this.motor.nameplate;
    this.params = { ...defaultVfdParams(n), ...o.params };
    this.params.presets = [...this.params.presets];
    const supplyVolts = o.hardware?.supplyVolts ?? n.ratedVolts;
    const high = supplyVolts > 260;                       // 400 V class
    const chopperOnVolts = o.hardware?.chopperOnVolts ?? (high ? 760 : 380);
    const nominalBus = 1.35 * supplyVolts;
    this.hardware = {
      supplyVolts,
      busCapacitanceF: (2 * 23 * n.ratedKw) / nominalBus ** 2,
      ovTripVolts: high ? 820 : 410,
      chopperOnVolts,
      brakeOhms: chopperOnVolts ** 2 / (1000 * n.ratedKw),
      overloadSecondsAt150: 60,
      standbyW: 15,
      ...o.hardware,
    };
    this.dcBusVolts = nominalBus;
    this.busJ = 0.5 * this.hardware.busCapacitanceF * nominalBus ** 2;
    this.thermal = new ThermalImage(ThermalImage.tauFor(this.hardware.overloadSecondsAt150, 1.5));
  }

  /** Nominal DC-link voltage: 1.35 × supply line voltage (three-phase diode rectifier). */
  get nominalBusVolts(): number { return 1.35 * this.hardware.supplyVolts; }
  get motorRpm(): number { return this.motor.rpm; }
  get torquePct(): number { return (this.motor.torqueNm / this.motor.ratedTorqueNm) * 100; }
  get displayRpm(): number { return (this.outputHz * this.params.ratedRpm) / this.params.ratedHz; }
  get thermalPct(): number { return this.thermal.pct; }
  /** True while the output stage is switched on (running or ramping). */
  get outputOn(): boolean { return this.enabled; }

  /** Snapshot of the present state as a plain object. */
  get state(): VfdState {
    return {
      outputHz: this.outputHz, referenceHz: this.referenceHz, outputVolts: this.outputVolts,
      motorRpm: this.motorRpm, displayRpm: this.displayRpm, amps: this.amps, torquePct: this.torquePct,
      dcBusVolts: this.dcBusVolts, status: this.status, fault: this.fault, thermalPct: this.thermalPct, braking: this.braking,
    };
  }

  /** Read a parameter the way the keypad shows it (see `VFD_PARAMS`); NaN for an unknown code. */
  getParam(code: string): number { return readVfdParam(this.params, code); }

  /** Change a parameter from the keypad; motor data and source selection are refused while running. */
  setParam(code: string, value: number): VfdParamResult {
    return writeVfdParam(this.params, code, value, this.enabled);
  }

  /** Merge `inputs` into the present inputs and advance by `dt` seconds. Returns the new state. */
  step(inputs: Partial<VfdInputs>, dt: number): VfdState {
    Object.assign(this.inputs, inputs);
    const reset = !!this.inputs.reset;
    if (reset && !this.lastReset && this.fault) {
      this.fault = null;
      this.startInhibit = true;                 // a run command that is still on must be cycled
      this.thermal.coolTo(WARM_AFTER_RESET);
    }
    this.lastReset = reset;
    if (dt > 0) {
      const k = Math.max(1, Math.ceil(dt / SUBSTEP - 1e-9));
      const t0 = this.time, h = dt / k;
      for (let i = 0; i < k; i++) {
        this.time = t0 + (i + 1) * h;          // so that a trip is time-stamped to the millisecond
        this.substep(h);
      }
      this.time = t0 + dt;
    }
    return this.state;
  }

  private trip(fault: Exclude<VfdFault, null>): void {
    if (this.fault) return;
    this.faultLog.push({ fault, time: this.time, outputHz: this.outputHz, amps: this.amps, dcBusVolts: this.dcBusVolts });
    this.fault = fault;
    this.enabled = false;
    this.startInhibit = true;
  }

  private substep(h: number): void {
    const p = this.params, inp = this.inputs, hw = this.hardware;

    // Run command and direction from the selected control source only.
    let run = false, dir = 1;
    if (p.controlSource === 'keypad') { run = !!inp.keypadRun; dir = inp.keypadReverse ? -1 : 1; }
    else if (p.controlSource === 'terminal') { run = !!inp.runFwd !== !!inp.runRev; dir = inp.runRev ? -1 : 1; }
    else { run = !!inp.fieldbusRun; dir = inp.fieldbusReverse ? -1 : 1; }
    if (this.startInhibit) { if (!run) this.startInhibit = false; run = false; }
    if (this.fault) run = false;

    // Frequency reference from the selected reference source only.
    let ref = 0;
    if (p.referenceSource === 'keypad') ref = inp.keypadRef;
    else if (p.referenceSource === 'analog') ref = p.analogMinHz + (clamp(inp.analogVolts, 0, 10) / 10) * (p.analogMaxHz - p.analogMinHz);
    else if (p.referenceSource === 'preset') ref = p.presets[Math.trunc(inp.presetIndex)] ?? 0;
    else ref = inp.fieldbusRef;
    ref = clamp(Number.isFinite(ref) ? Math.abs(ref) : 0, Math.min(p.minHz, p.maxHz), p.maxHz);
    const target = run ? dir * ref : 0;
    this.referenceHz = target;

    // Output stage and ramp.
    if (this.fault) this.enabled = false;
    else if (run) this.enabled = true;
    else if (p.stopMode === 'coast') this.enabled = false;
    let f = this.enabled ? this.outputHz : 0;
    let phase: VfdStatus = 'ready';
    if (this.enabled && f !== target) {
      const speedingUp = f * target >= 0 && Math.abs(target) > Math.abs(f);
      const rate = p.maxHz / Math.max(0.01, speedingUp ? p.accelS : p.decelS);
      const goal = f * target < 0 ? 0 : target;          // reversing: first down to zero
      const d = goal - f;
      f = Math.abs(d) <= rate * h ? goal : f + Math.sign(d) * rate * h;
      if (f !== target) phase = speedingUp ? 'accelerating' : 'decelerating';
    }
    if (this.enabled && !run && f === 0) this.enabled = false;   // ramp stop completed
    this.outputHz = f;

    // Motor on the V/f curve (the output cannot exceed the supply voltage).
    const volts = this.enabled ? Math.min(p.ratedVolts * Math.min(1, Math.abs(f) / p.ratedHz), hw.supplyVolts) : 0;
    this.outputVolts = volts;
    this.motor.step(volts, this.phaseSwapped ? -f : f, h);
    this.amps = this.enabled ? this.motor.amps : 0;

    // OC: instantaneous over-current.
    if (this.enabled && this.amps > (p.currentLimitPct / 100) * p.ratedAmps) this.trip('OC');

    // DC link: the diode rectifier holds the bus up but cannot take energy back, so braking
    // energy charges the capacitors until the chopper (if fitted) burns it in the resistor.
    const cap = hw.busCapacitanceF;
    const floorJ = 0.5 * cap * this.nominalBusVolts ** 2;
    this.busJ -= ((this.enabled ? this.motor.electricalW : 0) + hw.standbyW) * h;
    let vdc = Math.sqrt(Math.max(0, (2 * this.busJ) / cap));
    if (p.brakingResistor) {
      if (vdc >= hw.chopperOnVolts) this.braking = true;
      else if (vdc < 0.97 * hw.chopperOnVolts) this.braking = false;
      if (this.braking) this.busJ -= ((vdc * vdc) / hw.brakeOhms) * h;
    } else this.braking = false;
    if (this.busJ < floorJ) this.busJ = floorJ;
    vdc = Math.sqrt((2 * this.busJ) / cap);
    this.dcBusVolts = vdc;
    if (vdc >= hw.ovTripVolts) this.trip('OV');

    // OL: electronic thermal overload of the motor.
    if (this.thermal.step(this.amps / p.ratedAmps, h)) this.trip('OL');

    this.status = this.fault ? 'fault' : !this.enabled ? 'ready' : phase !== 'ready' ? phase : 'running';
    if (!this.enabled) this.outputHz = 0;
  }
}

// ------------------------------------------------------------------ parameter table

export interface VfdParamOption {
  /** Number shown on the keypad. */
  value: number;
  /** Value stored in `VfdParams`. */
  key: string | boolean | number;
  /** zh-TW label. */
  label: string;
}

export interface VfdParamDef {
  /** Parameter number as shown on the keypad, e.g. `P12`. */
  code: string;
  /** Field of `VfdParams` this parameter maps to. */
  field: keyof VfdParams;
  /** Index into the array when `field` is `presets`. */
  index?: number;
  group: 'motor' | 'frequency' | 'command' | 'preset' | 'protection';
  /** zh-TW name. */
  name: string;
  unit: string;
  min: number;
  max: number;
  /** Factory default (keypad value). */
  default: number;
  /** Keypad resolution. */
  step: number;
  /** For selection parameters: keypad number ↔ stored value. */
  options?: VfdParamOption[];
  /** zh-TW explanation. */
  help: string;
  /** True when a real drive refuses to change it while the motor is running. */
  stopOnly: boolean;
}

/**
 * The parameter list of the simulated drive: a generic numbering (not copied from a particular
 * make) with zh-TW names and help texts, ready for a keypad or a parameter table.
 */
export const VFD_PARAMS: readonly VfdParamDef[] = [
  { code: 'P01', field: 'ratedVolts', group: 'motor', name: '馬達額定電壓', unit: 'V', min: 100, max: 480, default: 220, step: 1, stopOnly: true,
    help: '依馬達銘牌輸入。變頻器在額定頻率（P03）時輸出這個電壓，頻率較低時依 V/f 比例降低。設得比銘牌高會讓馬達過激磁、電流暴增。' },
  { code: 'P02', field: 'ratedAmps', group: 'motor', name: '馬達額定電流', unit: 'A', min: 0.1, max: 100, default: 3.4, step: 0.1, stopOnly: true,
    help: '依馬達銘牌輸入。電子熱電驛（OL）與過電流準位（P40）都以它為 100 %。設太小會誤跳脫，設太大馬達就失去過載保護。' },
  { code: 'P03', field: 'ratedHz', group: 'motor', name: '馬達額定頻率', unit: 'Hz', min: 50, max: 60, default: 60, step: 10, stopOnly: true,
    options: [{ value: 50, key: 50, label: '50 Hz' }, { value: 60, key: 60, label: '60 Hz' }],
    help: '依馬達銘牌輸入（台灣電網為 60 Hz）。又稱基底頻率：輸出電壓在這個頻率達到額定電壓。' },
  { code: 'P04', field: 'ratedRpm', group: 'motor', name: '馬達額定轉速', unit: 'rpm', min: 100, max: 3600, default: 1720, step: 1, stopOnly: true,
    help: '依馬達銘牌輸入，會略低於同步轉速（120 × 頻率 ÷ 極數）。面板顯示的轉速用它換算。' },
  { code: 'P05', field: 'poles', group: 'motor', name: '馬達極數', unit: '極', min: 2, max: 12, default: 4, step: 2, stopOnly: true,
    help: '同步轉速 = 120 × 頻率 ÷ 極數。4 極馬達在 60 Hz 時為 1800 rpm。' },
  { code: 'P10', field: 'minHz', group: 'frequency', name: '下限頻率', unit: 'Hz', min: 0, max: 120, default: 0, step: 0.1, stopOnly: false,
    help: '運轉中的頻率指令不會低於這個值。' },
  { code: 'P11', field: 'maxHz', group: 'frequency', name: '上限頻率', unit: 'Hz', min: 1, max: 120, default: 60, step: 0.1, stopOnly: true,
    help: '輸出頻率的上限，也是加速／減速時間（P12、P13）的基準。' },
  { code: 'P12', field: 'accelS', group: 'frequency', name: '加速時間', unit: 's', min: 0.1, max: 600, default: 10, step: 0.1, stopOnly: false,
    help: '輸出頻率從 0 Hz 升到上限頻率（P11）所需的時間。設得太短，加速所需電流超過 P40 就會跳 OC。' },
  { code: 'P13', field: 'decelS', group: 'frequency', name: '減速時間', unit: 's', min: 0.1, max: 600, default: 10, step: 0.1, stopOnly: false,
    help: '輸出頻率從上限頻率（P11）降到 0 Hz 所需的時間。慣量大的負載減速太快，回生能量會抬高直流母線電壓而跳 OV；請拉長時間或加裝煞車電阻（P41）。' },
  { code: 'P14', field: 'stopMode', group: 'frequency', name: '停止方式', unit: '', min: 0, max: 1, default: 0, step: 1, stopOnly: false,
    options: [{ value: 0, key: 'ramp', label: '減速停止' }, { value: 1, key: 'coast', label: '自由運轉停止' }],
    help: '0：依減速時間降到 0 Hz 後停止。1：立即切斷輸出，馬達靠負載摩擦自由滑行到停。' },
  { code: 'P20', field: 'controlSource', group: 'command', name: '運轉指令來源', unit: '', min: 0, max: 2, default: 0, step: 1, stopOnly: true,
    options: [{ value: 0, key: 'keypad', label: '操作面板 RUN／STOP' }, { value: 1, key: 'terminal', label: '外部端子 FWD／REV' }, { value: 2, key: 'fieldbus', label: '通訊' }],
    help: '決定誰能啟動與停止馬達，其他來源一律不理會。端子線都接好了卻不轉，最常見的原因就是這裡還停在「操作面板」。' },
  { code: 'P21', field: 'referenceSource', group: 'command', name: '頻率指令來源', unit: '', min: 0, max: 3, default: 0, step: 1, stopOnly: true,
    options: [{ value: 0, key: 'keypad', label: '操作面板' }, { value: 1, key: 'analog', label: '類比輸入 AI（0–10 V）' }, { value: 2, key: 'preset', label: '多段速端子' }, { value: 3, key: 'fieldbus', label: '通訊' }],
    help: '決定目標頻率從哪裡來，其他來源一律不理會。' },
  { code: 'P22', field: 'analogMinHz', group: 'command', name: '類比輸入 0 V 對應頻率', unit: 'Hz', min: 0, max: 120, default: 0, step: 0.1, stopOnly: false,
    help: 'AI 端子為 0 V 時的頻率指令；0–10 V 之間依直線換算。' },
  { code: 'P23', field: 'analogMaxHz', group: 'command', name: '類比輸入 10 V 對應頻率', unit: 'Hz', min: 0, max: 120, default: 60, step: 0.1, stopOnly: false,
    help: 'AI 端子為 10 V 時的頻率指令。' },
  { code: 'P30', field: 'presets', index: 0, group: 'preset', name: '多段速 1', unit: 'Hz', min: 0, max: 120, default: 15, step: 0.1, stopOnly: false,
    help: '頻率來源為「多段速端子」時，多段速端子都沒導通所選用的頻率。' },
  { code: 'P31', field: 'presets', index: 1, group: 'preset', name: '多段速 2', unit: 'Hz', min: 0, max: 120, default: 30, step: 0.1, stopOnly: false,
    help: '多段速端子 1 導通時選用的頻率。' },
  { code: 'P32', field: 'presets', index: 2, group: 'preset', name: '多段速 3', unit: 'Hz', min: 0, max: 120, default: 45, step: 0.1, stopOnly: false,
    help: '多段速端子 2 導通時選用的頻率。' },
  { code: 'P33', field: 'presets', index: 3, group: 'preset', name: '多段速 4', unit: 'Hz', min: 0, max: 120, default: 60, step: 0.1, stopOnly: false,
    help: '多段速端子 1、2 都導通時選用的頻率。' },
  { code: 'P40', field: 'currentLimitPct', group: 'protection', name: '過電流跳脫準位', unit: '%', min: 50, max: 250, default: 200, step: 1, stopOnly: false,
    help: '輸出電流超過「馬達額定電流（P02）× 此百分比」就立即跳 OC 並切斷輸出。' },
  { code: 'P41', field: 'brakingResistor', group: 'protection', name: '煞車電阻', unit: '', min: 0, max: 1, default: 0, step: 1, stopOnly: true,
    options: [{ value: 0, key: false, label: '未安裝' }, { value: 1, key: true, label: '已安裝' }],
    help: '裝了煞車電阻，減速時的回生能量會由電阻變成熱散掉，可以用較短的減速時間而不跳 OV。' },
];

/** Look up a parameter definition by its code. */
export function vfdParamDef(code: string): VfdParamDef | undefined {
  return VFD_PARAMS.find((d) => d.code === code);
}

/**
 * Parameters as they are after commissioning for the given motor: the motor data (P01–P05) match
 * its nameplate, everything else is the factory default. Call it without an argument for the
 * plain factory defaults.
 */
export function defaultVfdParams(motor?: Partial<MotorNameplate>): VfdParams {
  const p = {} as Record<string, unknown>;
  const presets: number[] = [];
  for (const d of VFD_PARAMS) {
    const v = d.options ? d.options.find((o) => o.value === d.default)!.key : d.default;
    if (d.field === 'presets') presets[d.index ?? 0] = d.default;
    else p[d.field] = v;
  }
  p.presets = presets;
  const out = p as unknown as VfdParams;
  if (motor) {
    if (motor.ratedVolts != null) out.ratedVolts = motor.ratedVolts;
    if (motor.ratedAmps != null) out.ratedAmps = motor.ratedAmps;
    if (motor.ratedHz != null) { out.ratedHz = motor.ratedHz; out.maxHz = motor.ratedHz; out.analogMaxHz = motor.ratedHz; }
    if (motor.ratedRpm != null) out.ratedRpm = motor.ratedRpm;
    if (motor.poles != null) out.poles = motor.poles;
  }
  return out;
}

/** Value of a parameter as the keypad shows it (selections as their number); NaN for an unknown code. */
export function readVfdParam(params: VfdParams, code: string): number {
  const d = vfdParamDef(code);
  if (!d) return NaN;
  const raw = d.field === 'presets' ? params.presets[d.index ?? 0] ?? 0 : params[d.field];
  if (d.options) return d.options.find((o) => o.key === raw)?.value ?? NaN;
  return raw as number;
}

export type VfdParamError = 'unknown-code' | 'out-of-range' | 'not-an-option' | 'locked-while-running';
export type VfdParamResult = { ok: true } | { ok: false; error: VfdParamError; detail: string };

/**
 * Write a parameter with the checks a keypad makes: the code must exist, the value must be within
 * the limits (or one of the options) and motor data / source selection cannot change while
 * `running`. On success `params` is modified in place.
 */
export function writeVfdParam(params: VfdParams, code: string, value: number, running = false): VfdParamResult {
  const d = vfdParamDef(code);
  if (!d) return { ok: false, error: 'unknown-code', detail: `no parameter ${code}` };
  if (running && d.stopOnly) return { ok: false, error: 'locked-while-running', detail: `${code} can only be changed while the drive is stopped` };
  if (d.options) {
    const opt = d.options.find((o) => o.value === value);
    if (!opt) return { ok: false, error: 'not-an-option', detail: `${code} accepts ${d.options.map((o) => o.value).join(', ')}` };
    (params as unknown as Record<string, unknown>)[d.field] = opt.key;
    return { ok: true };
  }
  if (!Number.isFinite(value) || value < d.min || value > d.max) {
    return { ok: false, error: 'out-of-range', detail: `${code} must be within ${d.min}…${d.max} ${d.unit}`.trim() };
  }
  if (d.field === 'minHz' && value > params.maxHz) return { ok: false, error: 'out-of-range', detail: 'P10 cannot exceed the upper limit P11' };
  if (d.field === 'maxHz' && value < params.minHz) return { ok: false, error: 'out-of-range', detail: 'P11 cannot be below the lower limit P10' };
  if (d.field === 'presets') params.presets[d.index ?? 0] = value;
  else (params as unknown as Record<string, unknown>)[d.field] = value;
  return { ok: true };
}

export interface VfdFaultInfo {
  code: Exclude<VfdFault, null>;
  /** zh-TW name of the fault. */
  name: string;
  /** zh-TW: what the drive detected. */
  meaning: string;
  /** zh-TW: usual causes, most likely first. */
  causes: string[];
  /** zh-TW: what to do about it. */
  remedies: string[];
}

/** zh-TW description of a drive fault for an HMI alarm text or a troubleshooting hint. */
export function describeVfdFault(fault: Exclude<VfdFault, null>): VfdFaultInfo {
  switch (fault) {
    case 'OC': return {
      code: 'OC', name: '過電流',
      meaning: '輸出電流瞬間超過過電流跳脫準位（P40）。',
      causes: ['加速時間（P12）太短，負載慣量跟不上', '負載卡住或突然加重', '馬達還在滑行就重新啟動', '馬達額定電流（P02）設得比銘牌小'],
      remedies: ['拉長加速時間', '排除機械卡阻', '等馬達停妥再啟動', '核對馬達銘牌參數'],
    };
    case 'OV': return {
      code: 'OV', name: '直流母線過電壓',
      meaning: '減速時馬達變成發電機，回生能量把直流母線電壓充到跳脫準位。',
      causes: ['減速時間（P13）太短', '負載慣量大', '沒有裝煞車電阻（P41）'],
      remedies: ['拉長減速時間', '加裝煞車電阻並啟用 P41', '改用自由運轉停止（P14）'],
    };
    case 'OL': return {
      code: 'OL', name: '馬達過負載',
      meaning: '電流長時間高於馬達額定電流，電子熱電驛（I²t）累積到跳脫準位。',
      causes: ['負載長時間超過馬達能力', '機械摩擦變大（軸承、皮帶過緊）', '馬達額定電流（P02）設得比銘牌小'],
      remedies: ['減輕負載或換大一級的馬達', '檢查機械', '核對馬達銘牌參數', '讓馬達冷卻後再復歸'],
    };
  }
}
