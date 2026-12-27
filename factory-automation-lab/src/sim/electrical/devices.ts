/**
 * Device library for the DC control-circuit solver.
 *
 * Unless a comment names a standard, the numbers below are TYPICAL datasheet values chosen so
 * that the usual 24 VDC lesson circuits behave like the real thing; they are not requirements.
 * Numbers that do come from standards:
 *   - IEC 61131-2 Type 1 digital inputs: "1" at ≥ 15 V, "0" at ≤ 5 V (a compliant input draws
 *     ≥ 2 mA at 15 V; the default 4.7 kΩ input draws 3.2 mA).
 *   - IEC 60947-5-2 wire colours of DC proximity sensors: BN = +, BU = 0 V, BK = output.
 *   - NAMUR NE 43 levels of 4–20 mA signals: measuring range 3.8–20.5 mA, failure ≤ 3.6 mA or
 *     ≥ 21.0 mA.
 *   - IEC 60898-1 conventional tripping current of a miniature circuit breaker: 1.45 × rated.
 *   - Contact terminal numbers (EN 50005/50011): .1–.2 normally closed, .3–.4 normally open,
 *     11-12-14 changeover; A1/A2 coil; 13-14 / 21-22 contactor auxiliaries.
 */
import { Device, ORDER, hysteresis, type CircuitWarning, type Later, type Solution, type Stamper } from './circuit';

/** Resistance of a closed contact (typical 20 mΩ). */
export const CONTACT_OHMS = 0.02;
/** Off-state leakage path of a semiconductor output (order of magnitude; real parts leak µA). */
export const LEAK_OHMS = 1e6;

const EPS = 1e-9;
const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));
/** `later()` order for over-current protection: the more overloaded device reacts first. */
const sooner = (base: number, overloadRatio: number): number => base + 1 / (1 + overloadRatio);

// ---------------------------------------------------------------------------------------------
// Shared source behaviours

/** Voltage source with current limit: constant voltage, constant current, or blocking reverse current. */
type CvMode = 'cv' | 'cc' | 'blocked';

function stampLimited(s: Stamper, mode: CvMode, plus: string, minus: string, volts: number, ohms: number, limitAmps: number): void {
  if (mode === 'cv') s.source(plus, minus, volts, ohms);
  else if (mode === 'cc') s.current(minus, plus, limitAmps);
}

/** Next mode of a current-limited voltage source for the terminal voltage `v` of the last pass. */
function nextLimitedMode(mode: CvMode, v: number, volts: number, ohms: number, limitAmps: number): CvMode {
  if (mode === 'cv') {
    const amps = (volts - v) / ohms;
    if (amps > limitAmps) return 'cc';
    if (amps < -1e-3) return 'blocked'; // something else holds the terminals higher: do not sink current
    return 'cv';
  }
  if (mode === 'cc') return v >= volts ? 'cv' : 'cc';
  return v < volts ? 'cv' : 'blocked';
}

function limitedAmps(mode: CvMode, v: number, volts: number, ohms: number, limitAmps: number): number {
  return mode === 'cv' ? (volts - v) / ohms : mode === 'cc' ? limitAmps : 0;
}

/** Active current output with a compliance voltage: regulating, or saturated at the compliance voltage. */
type RegMode = 'reg' | 'sat';
const SAT_OHMS = 1;

function stampCompliant(s: Stamper, mode: RegMode, plus: string, minus: string, amps: number, complianceVolts: number): void {
  if (amps <= 0) return;
  if (mode === 'reg') s.current(minus, plus, amps);
  else s.source(plus, minus, complianceVolts, SAT_OHMS);
}

function nextCompliantMode(mode: RegMode, v: number, amps: number, complianceVolts: number): RegMode {
  if (amps <= 0) return 'reg';
  if (mode === 'reg') return v > complianceVolts ? 'sat' : 'reg';
  return (complianceVolts - v) / SAT_OHMS > amps ? 'reg' : 'sat';
}

// ---------------------------------------------------------------------------------------------
// 1. Power supply

export interface PowerSupplyOptions {
  /** Output voltage setpoint (default 24). */
  volts?: number;
  /** Rated output current (default 5). */
  maxAmps?: number;
  /** Internal resistance (default 0.05 Ω). */
  internalOhms?: number;
  /**
   * What happens on overload. `'trip'` (default): the output switches off and stays off until
   * `reset()`. `'limit'`: the supply keeps running in constant-current mode with reduced voltage.
   */
  onOverload?: 'trip' | 'limit';
}

/**
 * Regulated DC supply. Terminals `L+`, `M`.
 *
 * Above 1.05 × `maxAmps` it first limits its current; branch protection (fuses, breakers, output
 * channels) gets the chance to clear the fault with that limited current. If the overload
 * remains, the supply shuts down (`tripped`, warning `psu-overload`, plus `short-circuit` when
 * its output had collapsed below 10 %). A supply that is weaker than a fuse therefore trips
 * instead of blowing the fuse, as in a real cabinet.
 */
export class PowerSupply extends Device {
  readonly kind = 'psu';
  readonly terminals = ['L+', 'M'] as const;
  readonly referenceTerminal = 'M';
  volts: number;
  maxAmps: number;
  internalOhms: number;
  onOverload: 'trip' | 'limit';
  /** Mains switch: `false` removes the output. */
  on = true;
  private mode: CvMode = 'cv';
  private _tripped = false;
  private _cause: 'short-circuit' | 'overload' | null = null;
  private _amps = 0;
  private _outputVolts = 0;
  /** How often the supply went into current limit during the present solve. */
  private limitEntries = 0;
  /** Entering current limit this many times within one solve counts as hiccup → shut down. */
  private static readonly HICCUP_ENTRIES = 4;

  constructor(id: string, o: PowerSupplyOptions = {}) {
    super(id);
    this.volts = o.volts ?? 24;
    this.maxAmps = o.maxAmps ?? 5;
    this.internalOhms = o.internalOhms ?? 0.05;
    this.onOverload = o.onOverload ?? 'trip';
  }

  /** Current at which the supply starts limiting: 1.05 × rated (typical 1.05–1.5). */
  get limitAmps(): number { return 1.05 * this.maxAmps; }
  /** Latched overload shutdown; cleared by `reset()`. */
  get tripped(): boolean { return this._tripped; }
  /** Why the supply tripped: output collapsed (`'short-circuit'`) or too much load (`'overload'`). */
  get tripCause(): 'short-circuit' | 'overload' | null { return this._cause; }
  /** True while running in constant-current mode (`onOverload: 'limit'`). */
  get limiting(): boolean { return this.on && !this._tripped && this.mode === 'cc'; }
  /** Output current delivered at `L+` (amps) in the last solution. */
  get amps(): number { return this._amps; }
  /** Voltage between `L+` and `M` in the last solution. */
  get outputVolts(): number { return this._outputVolts; }

  /** Switch the output back on after an overload shutdown. */
  reset(): void { this._tripped = false; this._cause = null; this.mode = 'cv'; }

  protected stateKeys(): readonly string[] { return ['volts', 'on', 'mode', '_tripped', '_cause']; }

  stamp(s: Stamper): void {
    if (!this.on || this._tripped) return;
    stampLimited(s, this.mode, 'L+', 'M', this.volts, this.internalOhms, this.limitAmps);
  }

  beginSolve(): void { this.limitEntries = 0; }

  update(sol: Solution, later: Later): boolean {
    if (!this.on || this._tripped) return false;
    const v = this.v(sol, 'L+', 'M');
    const next = nextLimitedMode(this.mode, v, this.volts, this.internalOhms, this.limitAmps);
    if (next !== this.mode) {
      if (next === 'cc' && this.onOverload === 'trip' && ++this.limitEntries >= PowerSupply.HICCUP_ENTRIES) {
        // The load keeps dropping out as the voltage collapses and coming back when it recovers
        // (e.g. a module with under-voltage lock-out): a real supply hiccups and never
        // stabilises. Model that as an overload shutdown instead of an endless iteration.
        this._tripped = true;
        this._cause = 'overload';
        this.mode = 'cv';
        return true;
      }
      this.mode = next;
      return true;
    }
    if (this.mode === 'cc' && this.onOverload === 'trip') {
      later(ORDER.supply, () => {
        this._tripped = true;
        this._cause = v < 0.1 * this.volts ? 'short-circuit' : 'overload';
        this.mode = 'cv';
      });
    }
    return false;
  }

  settle(sol: Solution): void {
    const v = this.v(sol, 'L+', 'M');
    this._outputVolts = v;
    this._amps = !this.on || this._tripped ? 0 : limitedAmps(this.mode, v, this.volts, this.internalOhms, this.limitAmps);
  }

  diagnostics(): CircuitWarning[] {
    const out: CircuitWarning[] = [];
    if (this._tripped) {
      if (this._cause === 'short-circuit') out.push({ code: 'short-circuit', deviceId: this.id, detail: 'output was short-circuited; supply shut down' });
      out.push({ code: 'psu-overload', deviceId: this.id, detail: `load exceeded ${this.limitAmps.toFixed(2)} A; output is off until reset()` });
    } else if (this.limiting) {
      out.push({ code: 'psu-current-limit', deviceId: this.id, detail: `limiting at ${this.limitAmps.toFixed(2)} A, output ${this._outputVolts.toFixed(1)} V` });
    }
    return out;
  }
}

// ---------------------------------------------------------------------------------------------
// 2. Fuse, circuit breaker

/**
 * Fuse. Terminals `1`, `2`. Blows (opens, latched) when its current exceeds `blowFactor` ×
 * rated (default 1.5: a steady overload that blows a typical fuse within minutes; the
 * time–current curve is not modelled). `replace()` fits a new one.
 */
export class Fuse extends Device {
  readonly kind = 'fuse';
  readonly terminals = ['1', '2'] as const;
  ratedAmps: number;
  blowFactor: number;
  /** Cold resistance (typical for a small fuse). */
  ohms = 0.02;
  private _blown = false;
  private _amps = 0;

  constructor(id: string, o: { ratedAmps: number; blowFactor?: number }) {
    super(id);
    this.ratedAmps = o.ratedAmps;
    this.blowFactor = o.blowFactor ?? 1.5;
  }

  get blown(): boolean { return this._blown; }
  /** Current from terminal 1 to terminal 2 in the last solution. */
  get amps(): number { return this._amps; }
  replace(): void { this._blown = false; }
  reset(): void { this.replace(); }
  /** Fault injection for troubleshooting labs. */
  blow(): void { this._blown = true; }

  protected stateKeys(): readonly string[] { return ['_blown']; }

  stamp(s: Stamper): void { if (!this._blown) s.resistor('1', '2', this.ohms); }

  update(sol: Solution, later: Later): boolean {
    if (this._blown) return false;
    const amps = Math.abs(this.v(sol, '1', '2')) / this.ohms;
    const limit = this.blowFactor * this.ratedAmps;
    if (amps > limit) later(sooner(ORDER.fuse, amps / limit), () => { this._blown = true; });
    return false;
  }

  settle(sol: Solution): void { this._amps = this._blown ? 0 : this.v(sol, '1', '2') / this.ohms; }

  diagnostics(): CircuitWarning[] {
    return this._blown ? [{ code: 'fuse-blown', deviceId: this.id, detail: `${this.ratedAmps} A fuse is open` }] : [];
  }
}

/**
 * Miniature circuit breaker. Terminals `1`, `2`. Trips above `tripFactor` × rated (default
 * 1.45, the conventional tripping current of IEC 60898-1). `open` is the manual lever;
 * `reset()` switches it back on after a trip.
 */
export class CircuitBreaker extends Device {
  readonly kind = 'breaker';
  readonly terminals = ['1', '2'] as const;
  ratedAmps: number;
  tripFactor: number;
  ohms = 0.02;
  /** Lever switched off by hand. */
  open = false;
  private _tripped = false;
  private _amps = 0;

  constructor(id: string, o: { ratedAmps: number; tripFactor?: number }) {
    super(id);
    this.ratedAmps = o.ratedAmps;
    this.tripFactor = o.tripFactor ?? 1.45;
  }

  get tripped(): boolean { return this._tripped; }
  get closed(): boolean { return !this.open && !this._tripped; }
  get amps(): number { return this._amps; }
  /** Switch back on (clears a trip and the manual-off state). */
  reset(): void { this._tripped = false; this.open = false; }
  /** Fault injection: trip without an over-current. */
  trip(): void { this._tripped = true; }

  protected stateKeys(): readonly string[] { return ['open', '_tripped']; }

  stamp(s: Stamper): void { if (this.closed) s.resistor('1', '2', this.ohms); }

  update(sol: Solution, later: Later): boolean {
    if (!this.closed) return false;
    const amps = Math.abs(this.v(sol, '1', '2')) / this.ohms;
    const limit = this.tripFactor * this.ratedAmps;
    if (amps > limit) later(sooner(ORDER.fuse, amps / limit), () => { this._tripped = true; });
    return false;
  }

  settle(sol: Solution): void { this._amps = this.closed ? this.v(sol, '1', '2') / this.ohms : 0; }

  diagnostics(): CircuitWarning[] {
    return this._tripped ? [{ code: 'breaker-tripped', deviceId: this.id, detail: `${this.ratedAmps} A breaker tripped` }] : [];
  }
}

// ---------------------------------------------------------------------------------------------
// 3–4. Contacts

export type ContactType = 'NO' | 'NC';
export type SwitchStyle = 'pushbutton' | 'toggle' | 'limit';

export interface ContactSwitchOptions {
  /** Normally open (default) or normally closed. */
  contact?: ContactType;
  /** Only affects how the wiring lab draws and operates it. */
  style?: SwitchStyle;
  actuated?: boolean;
  /** Override the terminal names (default `13`,`14` for NO and `11`,`12` for NC). */
  terminals?: readonly [string, string];
}

/**
 * One contact operated by hand or by the machine: pushbutton, selector switch, limit switch.
 * Terminals follow the usual numbering: `13`–`14` for a normally-open contact, `11`–`12` for
 * a normally-closed one.
 */
export class ContactSwitch extends Device {
  readonly kind = 'switch';
  readonly terminals: readonly string[];
  readonly contact: ContactType;
  readonly style: SwitchStyle;
  /** Pressed / switched on / reached by the machine part. */
  actuated: boolean;
  /** Fault injection: the contact no longer follows the actuator. */
  fault: null | 'stuck-open' | 'stuck-closed' = null;

  constructor(id: string, o: ContactSwitchOptions = {}) {
    super(id);
    this.contact = o.contact ?? 'NO';
    this.style = o.style ?? 'pushbutton';
    this.actuated = o.actuated ?? false;
    this.terminals = o.terminals ?? (this.contact === 'NO' ? ['13', '14'] : ['11', '12']);
  }

  /** True while the contact conducts. */
  get closed(): boolean {
    if (this.fault) return this.fault === 'stuck-closed';
    return (this.contact === 'NO') === this.actuated;
  }

  protected stateKeys(): readonly string[] { return ['actuated', 'fault']; }

  stamp(s: Stamper): void { if (this.closed) s.resistor(this.terminals[0], this.terminals[1], CONTACT_OHMS); }
}

/**
 * Emergency-stop button with two normally-closed channels. Terminals `11`–`12` (channel 1) and
 * `21`–`22` (channel 2). `pressed` opens both; `stuckCh1` / `stuckCh2` simulate a contact that
 * fails to open (the fault a dual-channel safety circuit is there to detect).
 */
export class EStop extends Device {
  readonly kind = 'estop';
  readonly terminals = ['11', '12', '21', '22'] as const;
  /** Latched in (real E-stops stay pressed until twisted or pulled). */
  pressed = false;
  stuckCh1 = false;
  stuckCh2 = false;

  get ch1Closed(): boolean { return !this.pressed || this.stuckCh1; }
  get ch2Closed(): boolean { return !this.pressed || this.stuckCh2; }

  protected stateKeys(): readonly string[] { return ['pressed', 'stuckCh1', 'stuckCh2']; }

  stamp(s: Stamper): void {
    if (this.ch1Closed) s.resistor('11', '12', CONTACT_OHMS);
    if (this.ch2Closed) s.resistor('21', '22', CONTACT_OHMS);
  }
}

// ---------------------------------------------------------------------------------------------
// 5–6. Sensors

export interface Sensor3WireOptions {
  /** PNP switches `BK` to +V (sourcing); NPN switches `BK` to 0 V (sinking). Default PNP. */
  output?: 'PNP' | 'NPN';
  /** NO: output on while detecting (default). NC: output on while NOT detecting. */
  logic?: 'NO' | 'NC';
  detecting?: boolean;
}

/**
 * Three-wire DC sensor (inductive / capacitive / photoelectric). Terminals `BN` (brown, +V),
 * `BU` (blue, 0 V), `BK` (black, switched output) per IEC 60947-5-2.
 *
 * Typical values: works from 10 V, draws ≈ 10 mA (modelled as 2.4 kΩ across the supply pins),
 * switches up to 200 mA through ≈ 10 Ω (≈ 2 V drop at full load) and leaks through ≈ 1 MΩ when
 * off. Above 200 mA the short-circuit protection switches the output off (`overload`); like a
 * real sensor it retries at every `Circuit.solve()`, so the flag clears once the cause is gone.
 * Reverse polarity is survived but the sensor does not work (`reversed`).
 */
export class Sensor3Wire extends Device {
  readonly kind = 'sensor3';
  readonly terminals = ['BN', 'BU', 'BK'] as const;
  readonly output: 'PNP' | 'NPN';
  readonly logic: 'NO' | 'NC';
  /** Target present. */
  detecting: boolean;
  /** Fault injection: output stage stuck regardless of the target. */
  fault: null | 'stuck-on' | 'stuck-off' = null;
  minVolts = 10;
  supplyOhms = 2400;
  onOhms = 10;
  maxAmps = 0.2;
  private _powered = false;
  private _reversed = false;
  private _overload = false;
  private _amps = 0;

  constructor(id: string, o: Sensor3WireOptions = {}) {
    super(id);
    this.output = o.output ?? 'PNP';
    this.logic = o.logic ?? 'NO';
    this.detecting = o.detecting ?? false;
  }

  /** Supply between `BN` and `BU` is at least `minVolts` with the right polarity. */
  get powered(): boolean { return this._powered; }
  /** Supply polarity is reversed. */
  get reversed(): boolean { return this._reversed; }
  /** Output switched off by its short-circuit protection. */
  get overload(): boolean { return this._overload; }
  /** What the sensing element asks for, before power and protection are considered. */
  get active(): boolean {
    if (this.fault) return this.fault === 'stuck-on';
    return this.detecting !== (this.logic === 'NC');
  }
  /** The output transistor conducts (this is what the sensor's LED shows). */
  get outputOn(): boolean { return this._powered && !this._overload && this.active; }
  /** Load current through the output in the last solution (amps, ≥ 0). */
  get outputAmps(): number { return this._amps; }

  protected stateKeys(): readonly string[] { return ['detecting', 'fault', '_powered', '_reversed', '_overload']; }

  private get rail(): string { return this.output === 'PNP' ? 'BN' : 'BU'; }

  beginSolve(): void { this._overload = false; }

  stamp(s: Stamper): void {
    s.resistor('BN', 'BU', this._reversed ? LEAK_OHMS : this.supplyOhms);
    s.resistor(this.rail, 'BK', this.outputOn ? this.onOhms : LEAK_OHMS);
  }

  update(sol: Solution, later: Later): boolean {
    // Protection first: it must also latch on a pass in which the supply voltage collapses.
    if (this.outputOn) {
      const amps = Math.abs(this.v(sol, this.rail, 'BK')) / this.onOhms;
      if (amps > this.maxAmps) later(sooner(ORDER.protection, amps / this.maxAmps), () => { this._overload = true; });
    }
    const v = this.v(sol, 'BN', 'BU');
    const reversed = hysteresis(this._reversed, -v, 1, 0.2);
    const powered = !reversed && hysteresis(this._powered, v, this.minVolts, this.minVolts - 1);
    if (reversed !== this._reversed || powered !== this._powered) {
      this._reversed = reversed;
      this._powered = powered;
      return true;
    }
    return false;
  }

  settle(sol: Solution): void {
    this._amps = this.outputOn ? Math.abs(this.v(sol, this.rail, 'BK')) / this.onOhms : 0;
  }

  diagnostics(): CircuitWarning[] {
    return this._overload ? [{ code: 'sensor-overload', deviceId: this.id, detail: `output current above ${this.maxAmps * 1000} mA; output switched off` }] : [];
  }
}

/**
 * Two-wire DC sensor, wired in series with its load. Terminals `BN` (+), `BU` (−).
 *
 * Typical values: when on it keeps ≈ 3.5 V for itself (plus 20 Ω); when off it still passes
 * ≈ 0.6 mA (modelled as 40 kΩ), which a low-impedance IEC input ignores but a high-impedance
 * input may read as "on". `belowHoldingCurrent` is set when the on-state current is under the
 * 3 mA most two-wire sensors need (load impedance too high).
 */
export class Sensor2Wire extends Device {
  readonly kind = 'sensor2';
  readonly terminals = ['BN', 'BU'] as const;
  readonly logic: 'NO' | 'NC';
  detecting: boolean;
  residualVolts = 3.5;
  onOhms = 20;
  leakOhms = 40e3;
  holdingAmps = 0.003;
  private _conducting = false;
  private _amps = 0;

  constructor(id: string, o: { logic?: 'NO' | 'NC'; detecting?: boolean } = {}) {
    super(id);
    this.logic = o.logic ?? 'NO';
    this.detecting = o.detecting ?? false;
  }

  /** The sensor wants to switch on. */
  get active(): boolean { return this.detecting !== (this.logic === 'NC'); }
  /** The sensor is switched on and current flows. */
  get outputOn(): boolean { return this.active && this._conducting; }
  /** Current from `BN` to `BU` in the last solution (amps). */
  get amps(): number { return this._amps; }
  get belowHoldingCurrent(): boolean { return this.active && this._amps < this.holdingAmps; }

  protected stateKeys(): readonly string[] { return ['detecting', '_conducting']; }

  stamp(s: Stamper): void {
    if (this.outputOn) s.drop('BN', 'BU', this.residualVolts, this.onOhms);
    else s.resistor('BN', 'BU', this.leakOhms);
  }

  update(sol: Solution): boolean {
    if (!this.active) { this._conducting = false; return false; } // the stamp did not depend on it
    const v = this.v(sol, 'BN', 'BU');
    if (this._conducting) {
      if ((v - this.residualVolts) / this.onOhms < -EPS) { this._conducting = false; return true; }
      return false;
    }
    if (v > this.residualVolts + 1e-6) { this._conducting = true; return true; }
    return false;
  }

  settle(sol: Solution): void {
    const v = this.v(sol, 'BN', 'BU');
    this._amps = this.outputOn ? (v - this.residualVolts) / this.onOhms : v / this.leakOhms;
  }
}

// ---------------------------------------------------------------------------------------------
// 7–11. Loads

/**
 * Indicator lamp. Terminals `X1`, `X2`. A fixed resistance of ratedVolts² / watts (no cold
 * filament inrush). `lit` from about 70 % of the rated voltage.
 */
export class Lamp extends Device {
  readonly kind = 'lamp';
  readonly terminals = ['X1', 'X2'] as const;
  readonly ratedVolts: number;
  readonly watts: number;
  /** Fault injection: open filament / dead LED. */
  burnedOut = false;
  private _volts = 0;

  constructor(id: string, o: { ratedVolts?: number; watts?: number } = {}) {
    super(id);
    this.ratedVolts = o.ratedVolts ?? 24;
    this.watts = o.watts ?? 2.4;
  }

  get ohms(): number { return (this.ratedVolts * this.ratedVolts) / this.watts; }
  /** Voltage across the lamp in the last solution (magnitude). */
  get volts(): number { return this._volts; }
  /** 0..1, proportional to the electrical power. */
  get brightness(): number { return this.burnedOut ? 0 : clamp((this._volts / this.ratedVolts) ** 2, 0, 1); }
  get lit(): boolean { return !this.burnedOut && this._volts >= 0.7 * this.ratedVolts; }

  protected stateKeys(): readonly string[] { return ['burnedOut']; }
  stamp(s: Stamper): void { if (!this.burnedOut) s.resistor('X1', 'X2', this.ohms); }
  settle(sol: Solution): void { this._volts = Math.abs(this.v(sol, 'X1', 'X2')); }
}

export interface RelayOptions {
  /** Rated coil voltage (default 24). */
  coilVolts?: number;
  /** Coil resistance (default 650 Ω ≈ 0.9 W at 24 V, a typical interface relay). */
  coilOhms?: number;
  /** Number of changeover contacts (default 1). */
  poles?: 1 | 2;
}

/**
 * Relay with changeover contacts. Coil `A1`–`A2`; per pole common `11`, normally closed `12`,
 * normally open `14` (second pole `21`, `22`, `24`). Picks up at ≥ 75 % of the rated coil
 * voltage and drops out at ≤ 25 % (typical must-operate / must-release values), so a held relay
 * tolerates a sagging supply. The coil is not polarised.
 */
export class Relay extends Device {
  readonly kind = 'relay';
  readonly terminals: readonly string[];
  readonly coilVolts: number;
  readonly coilOhms: number;
  readonly poles: 1 | 2;
  /** Fault injection: the normally-open contacts are welded shut (contacts stay operated). */
  welded = false;
  /** Fault injection: broken coil winding. */
  coilOpen = false;
  /** Pick-up / release time; only used to decide which of several relays moves first. */
  operateMs = 10;
  private _energized = false;

  constructor(id: string, o: RelayOptions = {}) {
    super(id);
    this.coilVolts = o.coilVolts ?? 24;
    this.coilOhms = o.coilOhms ?? 650;
    this.poles = o.poles ?? 1;
    const t = ['A1', 'A2'];
    for (let p = 1; p <= this.poles; p++) t.push(`${p}1`, `${p}2`, `${p}4`);
    this.terminals = t;
  }

  /** Armature pulled in by the coil. */
  get energized(): boolean { return this._energized; }
  /** Position of the contacts: operated when energized or welded. */
  get contactsOperated(): boolean { return this._energized || this.welded; }

  protected stateKeys(): readonly string[] { return ['welded', 'coilOpen', '_energized']; }

  stamp(s: Stamper): void {
    if (!this.coilOpen) s.resistor('A1', 'A2', this.coilOhms);
    for (let p = 1; p <= this.poles; p++) s.resistor(`${p}1`, this.contactsOperated ? `${p}4` : `${p}2`, CONTACT_OHMS);
  }

  update(sol: Solution, later: Later): boolean {
    const v = this.coilOpen ? 0 : Math.abs(this.v(sol, 'A1', 'A2'));
    const order = ORDER.mechanical + this.operateMs / 1000;
    if (!this._energized && v >= 0.75 * this.coilVolts) later(order, () => { this._energized = true; });
    else if (this._energized && v <= 0.25 * this.coilVolts) later(order, () => { this._energized = false; });
    return false;
  }
}

/**
 * Contactor with a 24 VDC coil. Coil `A1`–`A2`; main poles `1`–`2`, `3`–`4`, `5`–`6`; auxiliary
 * `13`–`14` (NO) and `21`–`22` (NC mirror contact). With `welded` set, the main poles and the
 * NO auxiliary stay closed after the coil drops out and the mirror contact stays OPEN
 * (IEC 60947-4-1 Annex F), which is how a safety circuit notices the fault.
 */
export class Contactor extends Device {
  readonly kind = 'contactor';
  readonly terminals = ['A1', 'A2', '1', '2', '3', '4', '5', '6', '13', '14', '21', '22'] as const;
  readonly coilVolts: number;
  readonly coilOhms: number;
  /** Fault injection: a main contact is welded. */
  welded = false;
  coilOpen = false;
  operateMs = 20;
  private _energized = false;

  constructor(id: string, o: { coilVolts?: number; coilOhms?: number } = {}) {
    super(id);
    this.coilVolts = o.coilVolts ?? 24;
    this.coilOhms = o.coilOhms ?? 190; // ≈ 3 W, typical small contactor with DC coil
  }

  get energized(): boolean { return this._energized; }
  /** Main poles (and the NO auxiliary) are closed. */
  get mainsClosed(): boolean { return this._energized || this.welded; }

  protected stateKeys(): readonly string[] { return ['welded', 'coilOpen', '_energized']; }

  stamp(s: Stamper): void {
    if (!this.coilOpen) s.resistor('A1', 'A2', this.coilOhms);
    if (this.mainsClosed) {
      s.resistor('1', '2', CONTACT_OHMS);
      s.resistor('3', '4', CONTACT_OHMS);
      s.resistor('5', '6', CONTACT_OHMS);
      s.resistor('13', '14', CONTACT_OHMS);
    } else {
      s.resistor('21', '22', CONTACT_OHMS);
    }
  }

  update(sol: Solution, later: Later): boolean {
    const v = this.coilOpen ? 0 : Math.abs(this.v(sol, 'A1', 'A2'));
    const order = ORDER.mechanical + this.operateMs / 1000;
    if (!this._energized && v >= 0.75 * this.coilVolts) later(order, () => { this._energized = true; });
    else if (this._energized && v <= 0.25 * this.coilVolts) later(order, () => { this._energized = false; });
    return false;
  }
}

/**
 * Solenoid valve coil. Terminals `1`, `2` (24 V, 5 W by default). Pulls in at ≥ 19 V (about
 * 80 % of rated) and releases at ≤ 5 V (typical).
 */
export class SolenoidValve extends Device {
  readonly kind = 'valve';
  readonly terminals = ['1', '2'] as const;
  readonly ratedVolts: number;
  readonly watts: number;
  coilOpen = false;
  private _energized = false;
  private _volts = 0;

  constructor(id: string, o: { ratedVolts?: number; watts?: number } = {}) {
    super(id);
    this.ratedVolts = o.ratedVolts ?? 24;
    this.watts = o.watts ?? 5;
  }

  get ohms(): number { return (this.ratedVolts * this.ratedVolts) / this.watts; }
  get energized(): boolean { return this._energized; }
  get volts(): number { return this._volts; }

  protected stateKeys(): readonly string[] { return ['coilOpen', '_energized']; }
  stamp(s: Stamper): void { if (!this.coilOpen) s.resistor('1', '2', this.ohms); }
  settle(sol: Solution): void {
    this._volts = Math.abs(this.v(sol, '1', '2'));
    const r = this.ratedVolts / 24;
    this._energized = !this.coilOpen && hysteresis(this._energized, this._volts, 19 * r, 5 * r);
  }
}

export interface LoadOptions {
  /** Resistive load: resistance in Ω. Give either `ohms` or `amps`. */
  ohms?: number;
  /**
   * Constant-current load: draws exactly this many amperes (from `+` to `-`) as long as at
   * least `Load.DROPOUT_VOLTS` remain across it. This is the textbook assumption behind the
   * cable formula ΔV = 2·L·I·ρ/A, so a voltage-drop exercise gives the "book" number.
   */
  amps?: number;
  /** Voltage the load needs to work properly (default 19 V, i.e. 24 V − 20 %). */
  minVolts?: number;
  label?: string;
  /** When true the load only works with `+` positive (default false: either polarity). */
  polarized?: boolean;
  /** Switched on (default true). A load that is switched off draws nothing. */
  enabled?: boolean;
}

/**
 * Generic 24 V consumer. Terminals `+`, `-`. Either a plain resistance (`ohms`) or a
 * constant-current consumer (`amps`); `enabled = false` switches it off without rewiring.
 */
export class Load extends Device {
  /** A constant-current load stops regulating below this voltage. */
  static readonly DROPOUT_VOLTS = 1;
  private static readonly STARVED_OHMS = 0.05;
  readonly kind = 'load';
  readonly terminals = ['+', '-'] as const;
  /** Resistance in Ω (resistive loads). For a constant-current load: 24 V / amps, informative only. */
  ohms: number;
  /** Set for a constant-current load, `null` for a resistive one. */
  constantAmps: number | null;
  minVolts: number;
  label: string;
  polarized: boolean;
  enabled: boolean;
  private mode: 'off' | 'reg' | 'starved' = 'off';
  private _volts = 0;
  private _amps = 0;

  constructor(id: string, o: LoadOptions) {
    super(id);
    if (o.ohms === undefined && o.amps === undefined) throw new Error(`Load "${id}": give either ohms or amps`);
    this.constantAmps = o.amps ?? null;
    this.ohms = o.ohms ?? 24 / (o.amps as number);
    this.minVolts = o.minVolts ?? 19;
    this.label = o.label ?? id;
    this.polarized = o.polarized ?? false;
    this.enabled = o.enabled ?? true;
  }

  /** Voltage from `+` to `-` in the last solution (signed). */
  get volts(): number { return this._volts; }
  /** Current from `+` to `-` in the last solution (signed). */
  get amps(): number { return this._amps; }
  /** Switched on and supplied with at least `minVolts`. */
  get active(): boolean {
    if (!this.enabled) return false;
    if (this.constantAmps !== null) return this.mode === 'reg' && this._volts >= this.minVolts;
    return (this.polarized ? this._volts : Math.abs(this._volts)) >= this.minVolts;
  }
  /** A constant-current load that cannot get its current (cable too long / supply too weak). */
  get starved(): boolean { return this.enabled && this.constantAmps !== null && this.mode === 'starved'; }

  protected stateKeys(): readonly string[] { return ['enabled', 'mode']; }

  stamp(s: Stamper): void {
    if (!this.enabled) s.resistor('+', '-', LEAK_OHMS);
    else if (this.constantAmps === null) s.resistor('+', '-', this.ohms);
    else if (this.mode === 'reg') s.sink('+', '-', this.constantAmps);
    else if (this.mode === 'starved') s.drop('+', '-', Load.DROPOUT_VOLTS, Load.STARVED_OHMS);
    else s.resistor('+', '-', LEAK_OHMS);
  }

  update(sol: Solution): boolean {
    if (this.constantAmps === null) return false;
    if (!this.enabled || this.constantAmps <= 0) {
      if (this.mode === 'off') return false;
      this.mode = 'off';
      return true;
    }
    const v = this.v(sol, '+', '-');
    if (this.mode === 'reg') {
      if (v < Load.DROPOUT_VOLTS - EPS) { this.mode = 'starved'; return true; }
    } else if (this.mode === 'starved') {
      const amps = (v - Load.DROPOUT_VOLTS) / Load.STARVED_OHMS;
      if (amps > this.constantAmps + EPS) { this.mode = 'reg'; return true; }
      if (amps < -EPS) { this.mode = 'off'; return true; }
    } else if (v > Load.DROPOUT_VOLTS + EPS) {
      this.mode = 'reg';
      return true;
    }
    return false;
  }

  settle(sol: Solution): void {
    const v = this.v(sol, '+', '-');
    this._volts = v;
    if (!this.enabled) this._amps = v / LEAK_OHMS;
    else if (this.constantAmps === null) this._amps = v / this.ohms;
    else this._amps = this.mode === 'reg' ? this.constantAmps
      : this.mode === 'starved' ? Math.max(0, (v - Load.DROPOUT_VOLTS) / Load.STARVED_OHMS)
        : v / LEAK_OHMS;
  }
}

// ---------------------------------------------------------------------------------------------
// 12–15. PLC I/O modules

export type DiType = 'sink' | 'source' | 'bidirectional';

export interface DiModuleOptions {
  channels?: number;
  /**
   * `'sink'` (default): current flows INTO the input, common `COM` is wired to 0 V; pairs with
   * PNP sensors. `'source'`: current flows OUT of the input, `COM` is wired to +24 V; pairs
   * with NPN sensors. `'bidirectional'`: either way (AC/DC type inputs).
   */
  type?: DiType;
  /** Resistance from each input to `COM` (default 4.7 kΩ). */
  inputOhms?: number;
}

/**
 * Digital input module, 24 VDC. Terminals `I0…`, `COM`.
 * Thresholds follow IEC 61131-2 Type 1: on at ≥ 15 V, off at ≤ 5 V, unchanged in between.
 */
export class DiModule extends Device {
  readonly kind = 'di';
  readonly terminals: readonly string[];
  readonly channels: number;
  readonly type: DiType;
  readonly inputOhms: number;
  private states: boolean[];
  private volts: number[];

  constructor(id: string, o: DiModuleOptions = {}) {
    super(id);
    this.channels = o.channels ?? 4;
    this.type = o.type ?? 'sink';
    this.inputOhms = o.inputOhms ?? 4700;
    this.terminals = [...Array.from({ length: this.channels }, (_, i) => `I${i}`), 'COM'];
    this.states = new Array<boolean>(this.channels).fill(false);
    this.volts = new Array<number>(this.channels).fill(0);
  }

  private check(i: number): void {
    if (!Number.isInteger(i) || i < 0 || i >= this.channels) throw new Error(`${this.id}: no channel ${i}`);
  }

  /** Input image of channel i (what the PLC program sees). */
  channelOn(i: number): boolean { this.check(i); return this.states[i]; }
  /** Voltage from `Ii` to `COM` (signed; negative on a source-type module that is on). */
  channelVolts(i: number): number { this.check(i); return this.volts[i]; }
  /** Input current in mA, positive when flowing into the input terminal. */
  channelMilliamps(i: number): number { this.check(i); return (this.volts[i] / this.inputOhms) * 1000; }
  /** All channel states, index = channel. */
  get image(): boolean[] { return this.states.slice(); }

  protected stateKeys(): readonly string[] { return ['states']; }

  stamp(s: Stamper): void {
    for (let i = 0; i < this.channels; i++) s.resistor(`I${i}`, 'COM', this.inputOhms);
  }

  settle(sol: Solution): void {
    for (let i = 0; i < this.channels; i++) {
      const v = this.v(sol, `I${i}`, 'COM');
      this.volts[i] = v;
      const effective = this.type === 'sink' ? v : this.type === 'source' ? -v : Math.abs(v);
      this.states[i] = hysteresis(this.states[i], effective, 15, 5);
    }
  }
}

export type DoType = 'transistor-source' | 'transistor-sink' | 'relay';

export interface DoModuleOptions {
  channels?: number;
  /**
   * `'transistor-source'` (default): on connects `Qx` to `L+` (the load goes from `Qx` to 0 V).
   * `'transistor-sink'`: on connects `Qx` to `M` (the load goes from +24 V to `Qx`).
   * `'relay'`: dry contacts `Cx`–`Qx`, no `L+`/`M` terminals.
   */
  type?: DoType;
  /** Rated current per channel (default 0.5 A for transistor, 2 A for relay outputs). */
  maxAmps?: number;
}

/**
 * Digital output module. Transistor types have terminals `L+`, `M`, `Q0…` and must be supplied
 * with ≥ 19.2 V to switch; a channel that carries more than 1.2 × `maxAmps` is switched off and
 * stays in `fault` until `resetFaults()`. The relay type has `C0`,`Q0`,`C1`,`Q1`… and no
 * protection of its own.
 */
export class DoModule extends Device {
  readonly kind = 'do';
  readonly terminals: readonly string[];
  readonly channels: number;
  readonly type: DoType;
  readonly maxAmps: number;
  /** On-resistance of a transistor output (typical). */
  onOhms = 0.2;
  private cmd: boolean[];
  private faults: boolean[];
  private amps: number[];
  private _powered = false;

  constructor(id: string, o: DoModuleOptions = {}) {
    super(id);
    this.channels = o.channels ?? 4;
    this.type = o.type ?? 'transistor-source';
    this.maxAmps = o.maxAmps ?? (this.type === 'relay' ? 2 : 0.5);
    const ch = Array.from({ length: this.channels }, (_, i) => i);
    this.terminals = this.type === 'relay' ? ch.flatMap((i) => [`C${i}`, `Q${i}`]) : ['L+', 'M', ...ch.map((i) => `Q${i}`)];
    this.cmd = ch.map(() => false);
    this.faults = ch.map(() => false);
    this.amps = ch.map(() => 0);
  }

  private check(i: number): void {
    if (!Number.isInteger(i) || i < 0 || i >= this.channels) throw new Error(`${this.id}: no channel ${i}`);
  }

  /** Module supply present (always true for the relay type, which is fed from the backplane). */
  get powered(): boolean { return this.type === 'relay' || this._powered; }
  /** Set the output image of channel i (what the PLC program writes). */
  setOutput(i: number, on: boolean): void { this.check(i); this.cmd[i] = on; }
  /** Commanded state of channel i. */
  output(i: number): boolean { this.check(i); return this.cmd[i]; }
  /** The channel really conducts: commanded on, module powered, no fault. */
  conducting(i: number): boolean { this.check(i); return this.cmd[i] && !this.faults[i] && this.powered; }
  /** Load current of channel i in the last solution (amps). */
  channelAmps(i: number): number { this.check(i); return this.amps[i]; }
  /** Channel switched off by its over-current protection. */
  fault(i: number): boolean { this.check(i); return this.faults[i]; }
  get anyFault(): boolean { return this.faults.some(Boolean); }
  resetFaults(): void { this.faults.fill(false); }
  reset(): void { this.resetFaults(); }

  protected stateKeys(): readonly string[] { return ['cmd', 'faults', '_powered']; }

  private get rail(): string { return this.type === 'transistor-source' ? 'L+' : 'M'; }

  stamp(s: Stamper): void {
    if (this.type === 'relay') {
      for (let i = 0; i < this.channels; i++) if (this.cmd[i]) s.resistor(`C${i}`, `Q${i}`, CONTACT_OHMS);
      return;
    }
    s.resistor('L+', 'M', 1200); // module electronics ≈ 20 mA
    for (let i = 0; i < this.channels; i++) s.resistor(this.rail, `Q${i}`, this.conducting(i) ? this.onOhms : LEAK_OHMS);
  }

  update(sol: Solution, later: Later): boolean {
    if (this.type === 'relay') return false;
    // Protection first: a shorted output pulls the module's own supply down, and the channel
    // must latch its fault on that very pass (see `Later`).
    const limit = 1.2 * this.maxAmps;
    for (let i = 0; i < this.channels; i++) {
      if (!this.conducting(i)) continue;
      const amps = Math.abs(this.v(sol, this.rail, `Q${i}`)) / this.onOhms;
      if (amps > limit) later(sooner(ORDER.protection, amps / limit), () => { this.faults[i] = true; });
    }
    const powered = hysteresis(this._powered, this.v(sol, 'L+', 'M'), 19.2, 17);
    if (powered !== this._powered) { this._powered = powered; return true; }
    return false;
  }

  settle(sol: Solution): void {
    for (let i = 0; i < this.channels; i++) {
      if (this.type === 'relay') this.amps[i] = this.cmd[i] ? Math.abs(this.v(sol, `C${i}`, `Q${i}`)) / CONTACT_OHMS : 0;
      else this.amps[i] = Math.abs(this.v(sol, this.rail, `Q${i}`)) / (this.conducting(i) ? this.onOhms : LEAK_OHMS);
    }
  }

  diagnostics(): CircuitWarning[] {
    const out: CircuitWarning[] = [];
    for (let i = 0; i < this.channels; i++) {
      if (this.faults[i]) out.push({ code: 'do-overload', deviceId: this.id, channel: i, detail: `Q${i} carried more than ${(1.2 * this.maxAmps).toFixed(2)} A and was switched off` });
      else if (this.type === 'relay' && this.amps[i] > this.maxAmps) out.push({ code: 'contact-overload', deviceId: this.id, channel: i, detail: `relay contact ${i} carries ${this.amps[i].toFixed(2)} A, rated ${this.maxAmps} A` });
    }
    return out;
  }
}

export interface AiModuleOptions {
  channels?: number;
  /** `'current'` (default): 4–20 mA through a shunt. `'voltage'`: 0–10 V into 100 kΩ. */
  mode?: 'current' | 'voltage';
  /** Measuring shunt between `AIn+` and `AIn-` in current mode (default 250 Ω → 1–5 V). */
  shuntOhms?: number;
  /** Raw value at 4 mA / 0 V (default 0). */
  rawLo?: number;
  /** Raw value at 20 mA / 10 V (default 27648, the Siemens S7 convention). */
  rawHi?: number;
}

/**
 * Analog input module with isolated, differential channels. Terminals `AI0+`, `AI0-`, `AI1+`…
 * Current mode: `wireBreak` at ≤ 3.6 mA and `overRange` at ≥ 21.0 mA (NAMUR NE 43).
 */
export class AiModule extends Device {
  readonly kind = 'ai';
  readonly terminals: readonly string[];
  readonly channels: number;
  readonly mode: 'current' | 'voltage';
  readonly shuntOhms: number;
  readonly rawLo: number;
  readonly rawHi: number;
  /** Input resistance in voltage mode (typical). */
  readonly inputOhms = 100e3;
  private vin: number[];

  constructor(id: string, o: AiModuleOptions = {}) {
    super(id);
    this.channels = o.channels ?? 2;
    this.mode = o.mode ?? 'current';
    this.shuntOhms = o.shuntOhms ?? 250;
    this.rawLo = o.rawLo ?? 0;
    this.rawHi = o.rawHi ?? 27648;
    const ch = Array.from({ length: this.channels }, (_, i) => i);
    this.terminals = ch.flatMap((i) => [`AI${i}+`, `AI${i}-`]);
    this.vin = ch.map(() => 0);
  }

  private check(i: number): void {
    if (!Number.isInteger(i) || i < 0 || i >= this.channels) throw new Error(`${this.id}: no channel ${i}`);
  }

  /** Voltage from `AIi+` to `AIi-`. */
  volts(i: number): number { this.check(i); return this.vin[i]; }
  /** Current into `AIi+` in mA (through the shunt in current mode). */
  milliamps(i: number): number { this.check(i); return (this.vin[i] / (this.mode === 'current' ? this.shuntOhms : this.inputOhms)) * 1000; }
  /** Converted value: 4–20 mA (or 0–10 V) ↔ rawLo..rawHi, linear beyond both ends, rounded. */
  raw(i: number): number {
    const f = this.mode === 'current' ? (this.milliamps(i) - 4) / 16 : this.volts(i) / 10;
    return Math.round(this.rawLo + f * (this.rawHi - this.rawLo)) + 0; // "+ 0" turns −0 into 0
  }
  /** Raw value scaled to engineering units: `scaled(0, 0, 150)` → °C for a 0–150 °C transmitter. */
  scaled(i: number, lo: number, hi: number): number {
    const f = this.mode === 'current' ? (this.milliamps(i) - 4) / 16 : this.volts(i) / 10;
    return lo + f * (hi - lo);
  }
  /**
   * Current mode only: at or below 3.6 mA, the NE 43 failure level (broken wire, unpowered
   * transmitter, or a transmitter signalling a fault). Compared with a 5 µA tolerance.
   */
  wireBreak(i: number): boolean { return this.mode === 'current' && this.milliamps(i) < 3.605; }
  /**
   * At or above 21.0 mA in current mode (NE 43 failure level, 5 µA tolerance); above 11.76 V
   * in voltage mode (typical overflow limit).
   */
  overRange(i: number): boolean { return this.mode === 'current' ? this.milliamps(i) > 20.995 : this.volts(i) > 11.76; }

  stamp(s: Stamper): void {
    const r = this.mode === 'current' ? this.shuntOhms : this.inputOhms;
    for (let i = 0; i < this.channels; i++) s.resistor(`AI${i}+`, `AI${i}-`, r);
  }

  settle(sol: Solution): void {
    for (let i = 0; i < this.channels; i++) this.vin[i] = this.v(sol, `AI${i}+`, `AI${i}-`);
  }

  diagnostics(): CircuitWarning[] {
    const out: CircuitWarning[] = [];
    if (this.mode !== 'current') return out;
    for (let i = 0; i < this.channels; i++) {
      const mA = Math.abs(this.milliamps(i));
      // 40 mA is a typical destruction limit of current inputs.
      if (mA > 40) out.push({ code: 'ai-overcurrent', deviceId: this.id, channel: i, detail: `${mA.toFixed(0)} mA through the ${this.shuntOhms} Ω shunt of AI${i} (typical destruction limit 40 mA)` });
    }
    return out;
  }
}

export interface AoModuleOptions {
  channels?: number;
  /** `'voltage'` (default): 0–10 V. `'current'`: 0/4–20 mA, active (sourcing) output. */
  mode?: 'voltage' | 'current';
}

/**
 * Analog output module. Terminals `AO0+`, `AO0-`, …
 * Voltage mode: 0–10 V, short-circuit proof (0.5 Ω, limited to 25 mA, so the load must be
 * ≥ 400 Ω at 10 V; typical modules ask for ≥ 1 kΩ). Current mode: the module pushes the set
 * current through the load as long as that needs ≤ 12 V (load ≤ 600 Ω at 20 mA); above that
 * (or with an open loop) the output saturates and `openLoop(i)` is set.
 */
export class AoModule extends Device {
  readonly kind = 'ao';
  readonly terminals: readonly string[];
  readonly channels: number;
  readonly mode: 'voltage' | 'current';
  /** Compliance voltage of a current output (typical). */
  readonly complianceVolts = 12;
  /** Short-circuit current of a voltage output (typical). */
  readonly limitAmps = 0.025;
  private static readonly OUT_OHMS = 0.5;
  private setpoints: number[];
  private modes: string[];
  private vout: number[];

  constructor(id: string, o: AoModuleOptions = {}) {
    super(id);
    this.channels = o.channels ?? 1;
    this.mode = o.mode ?? 'voltage';
    const ch = Array.from({ length: this.channels }, (_, i) => i);
    this.terminals = ch.flatMap((i) => [`AO${i}+`, `AO${i}-`]);
    this.setpoints = ch.map(() => 0);
    this.modes = ch.map(() => (this.mode === 'voltage' ? 'cv' : 'reg'));
    this.vout = ch.map(() => 0);
  }

  private check(i: number, mode: 'voltage' | 'current' | null = null): void {
    if (!Number.isInteger(i) || i < 0 || i >= this.channels) throw new Error(`${this.id}: no channel ${i}`);
    if (mode && mode !== this.mode) throw new Error(`${this.id} is a ${this.mode} output module`);
  }

  /** Voltage mode: set the output to 0–10 V (clamped). */
  setVolts(i: number, volts: number): void { this.check(i, 'voltage'); this.setpoints[i] = clamp(volts, 0, 10); }
  /** Current mode: set the output to 0–20 mA (clamped). */
  setMilliamps(i: number, milliamps: number): void { this.check(i, 'current'); this.setpoints[i] = clamp(milliamps, 0, 20); }
  /** Setpoint in V (voltage mode) or mA (current mode). */
  setpoint(i: number): number { this.check(i); return this.setpoints[i]; }
  /** Voltage from `AOi+` to `AOi-` in the last solution. */
  volts(i: number): number { this.check(i); return this.vout[i]; }
  /** Current leaving `AOi+` in the last solution, in mA. */
  milliamps(i: number): number {
    this.check(i);
    const sp = this.setpoints[i];
    if (this.mode === 'voltage') return limitedAmps(this.modes[i] as CvMode, this.vout[i], sp, AoModule.OUT_OHMS, this.limitAmps) * 1000;
    if (sp <= 0) return 0;
    return this.modes[i] === 'reg' ? sp : Math.max(0, ((this.complianceVolts - this.vout[i]) / SAT_OHMS) * 1000);
  }
  /** Voltage mode: the output is current-limited (load resistance too low or shorted). */
  overload(i: number): boolean { this.check(i); return this.mode === 'voltage' && this.modes[i] === 'cc'; }
  /** Current mode: the set current cannot flow (open loop or load resistance too high). */
  openLoop(i: number): boolean { this.check(i); return this.mode === 'current' && this.setpoints[i] > 0 && this.modes[i] === 'sat'; }

  protected stateKeys(): readonly string[] { return ['setpoints', 'modes']; }

  stamp(s: Stamper): void {
    for (let i = 0; i < this.channels; i++) {
      const plus = `AO${i}+`, minus = `AO${i}-`;
      if (this.mode === 'voltage') stampLimited(s, this.modes[i] as CvMode, plus, minus, this.setpoints[i], AoModule.OUT_OHMS, this.limitAmps);
      else stampCompliant(s, this.modes[i] as RegMode, plus, minus, this.setpoints[i] / 1000, this.complianceVolts);
    }
  }

  update(sol: Solution): boolean {
    let changed = false;
    for (let i = 0; i < this.channels; i++) {
      const v = this.v(sol, `AO${i}+`, `AO${i}-`);
      const next = this.mode === 'voltage'
        ? nextLimitedMode(this.modes[i] as CvMode, v, this.setpoints[i], AoModule.OUT_OHMS, this.limitAmps)
        : nextCompliantMode(this.modes[i] as RegMode, v, this.setpoints[i] / 1000, this.complianceVolts);
      if (next !== this.modes[i]) { this.modes[i] = next; changed = true; }
    }
    return changed;
  }

  settle(sol: Solution): void {
    for (let i = 0; i < this.channels; i++) this.vout[i] = this.v(sol, `AO${i}+`, `AO${i}-`);
  }

  diagnostics(): CircuitWarning[] {
    const out: CircuitWarning[] = [];
    for (let i = 0; i < this.channels; i++) {
      if (this.overload(i)) out.push({ code: 'ao-overload', deviceId: this.id, channel: i, detail: `AO${i} is current-limited at ${this.limitAmps * 1000} mA (load resistance too low)` });
    }
    return out;
  }
}

// ---------------------------------------------------------------------------------------------
// 16–17. 4–20 mA transmitters

export interface TransmitterOptions {
  /** Process value at 4 mA (default 0). */
  lo?: number;
  /** Process value at 20 mA (default 100). */
  hi?: number;
  /** Engineering unit shown by the wiring lab (default '%'). */
  unit?: string;
  /** Initial process value (default `lo`). */
  pv?: number;
}

/** Shared process-value → current mapping of the 4–20 mA transmitters (NAMUR NE 43 levels). */
abstract class TransmitterBase extends Device {
  readonly lo: number;
  readonly hi: number;
  readonly unit: string;
  /** Process value in engineering units. */
  pv: number;
  /** Sensor/electronics failure signalled as 3.6 mA (`'low'`) or 21.0 mA (`'high'`). */
  fault: null | 'low' | 'high' = null;

  constructor(id: string, o: TransmitterOptions) {
    super(id);
    this.lo = o.lo ?? 0;
    this.hi = o.hi ?? 100;
    this.unit = o.unit ?? '%';
    this.pv = o.pv ?? this.lo;
  }

  /** The current the transmitter wants to send: 4 + 16·(pv−lo)/(hi−lo), clamped to 3.8–20.5 mA. */
  get targetMilliamps(): number {
    if (this.fault) return this.fault === 'low' ? 3.6 : 21.0;
    return clamp(4 + (16 * (this.pv - this.lo)) / (this.hi - this.lo), 3.8, 20.5);
  }
}

/**
 * Loop-powered (2-wire) transmitter. Terminals `+`, `-`; it sits in series with the supply and
 * the analog input and regulates the loop current as long as it keeps at least `minVolts`
 * (default 10 V, typical "lift-off" voltage) across its own terminals. If the supply minus the
 * drop over the loop resistance leaves less, it is `starved`: the loop only carries
 * (supply − minVolts) / R. Reverse polarity or an open loop gives ≈ 0 mA.
 */
export class Transmitter2Wire extends TransmitterBase {
  readonly kind = 'tx2';
  readonly terminals = ['+', '-'] as const;
  readonly minVolts: number;
  private static readonly STARVED_OHMS = 1;
  private mode: 'off' | 'reg' | 'starved' = 'off';
  private _amps = 0;
  private _volts = 0;

  constructor(id: string, o: TransmitterOptions & { minVolts?: number } = {}) {
    super(id, o);
    this.minVolts = o.minVolts ?? 10;
  }

  /** Loop current actually flowing, in mA. */
  get milliamps(): number { return this._amps * 1000; }
  /** Voltage across the transmitter terminals in the last solution. */
  get terminalVolts(): number { return this._volts; }
  /** The loop cannot supply the wanted current (supply too low, loop resistance too high, or loop open). */
  get starved(): boolean { return this.mode === 'starved'; }
  /** The electronics have enough voltage to run. */
  get powered(): boolean { return this.mode !== 'off'; }

  protected stateKeys(): readonly string[] { return ['pv', 'fault', 'mode']; }

  stamp(s: Stamper): void {
    if (this.mode === 'reg') s.sink('+', '-', this.targetMilliamps / 1000);
    else if (this.mode === 'starved') s.drop('+', '-', this.minVolts, Transmitter2Wire.STARVED_OHMS);
    else s.resistor('+', '-', LEAK_OHMS);
  }

  update(sol: Solution): boolean {
    const v = this.v(sol, '+', '-');
    const target = this.targetMilliamps / 1000;
    if (this.mode === 'reg') {
      if (v < this.minVolts - EPS) { this.mode = 'starved'; return true; }
    } else if (this.mode === 'starved') {
      const amps = (v - this.minVolts) / Transmitter2Wire.STARVED_OHMS;
      if (amps > target + EPS) { this.mode = 'reg'; return true; }
      if (amps < -EPS) { this.mode = 'off'; return true; }
    } else if (v > this.minVolts + EPS) {
      this.mode = 'reg';
      return true;
    }
    return false;
  }

  settle(sol: Solution): void {
    const v = this.v(sol, '+', '-');
    this._volts = v;
    this._amps = this.mode === 'reg' ? this.targetMilliamps / 1000
      : this.mode === 'starved' ? Math.max(0, (v - this.minVolts) / Transmitter2Wire.STARVED_OHMS)
        : v / LEAK_OHMS;
  }
}

/**
 * Separately powered (4-wire) transmitter with an active current output. Terminals `L+`, `M`
 * (supply, ≥ 18 V, ≈ 30 mA) and `OUT+`, `OUT-`. The output drives loads up to 600 Ω (12 V
 * compliance, typical). By default `OUT-` is internally tied to `M` (non-isolated output);
 * pass `isolated: true` for a floating output pair.
 */
export class Transmitter4Wire extends TransmitterBase {
  readonly kind = 'tx4';
  readonly terminals = ['L+', 'M', 'OUT+', 'OUT-'] as const;
  readonly isolated: boolean;
  readonly complianceVolts = 12;
  private _powered = false;
  private mode: RegMode = 'reg';
  private _amps = 0;

  constructor(id: string, o: TransmitterOptions & { isolated?: boolean } = {}) {
    super(id, o);
    this.isolated = o.isolated ?? false;
  }

  get powered(): boolean { return this._powered; }
  /** Output current actually flowing, in mA. */
  get milliamps(): number { return this._amps * 1000; }
  /** The output cannot drive the set current (open loop or load above 600 Ω). */
  get openLoop(): boolean { return this._powered && this.mode === 'sat'; }

  protected stateKeys(): readonly string[] { return ['pv', 'fault', '_powered', 'mode']; }

  stamp(s: Stamper): void {
    s.resistor('L+', 'M', 800);
    if (!this.isolated) s.resistor('OUT-', 'M', 0.01);
    if (this._powered) stampCompliant(s, this.mode, 'OUT+', 'OUT-', this.targetMilliamps / 1000, this.complianceVolts);
  }

  update(sol: Solution): boolean {
    const powered = hysteresis(this._powered, this.v(sol, 'L+', 'M'), 18, 16);
    if (powered !== this._powered) { this._powered = powered; return true; }
    if (!powered) return false;
    const next = nextCompliantMode(this.mode, this.v(sol, 'OUT+', 'OUT-'), this.targetMilliamps / 1000, this.complianceVolts);
    if (next !== this.mode) { this.mode = next; return true; }
    return false;
  }

  settle(sol: Solution): void {
    if (!this._powered) { this._amps = 0; return; }
    this._amps = this.mode === 'reg' ? this.targetMilliamps / 1000 : Math.max(0, (this.complianceVolts - this.v(sol, 'OUT+', 'OUT-')) / SAT_OHMS);
  }
}

// ---------------------------------------------------------------------------------------------
// 18. Passive parts

/** Resistor. Terminals `1`, `2`. */
export class Resistor extends Device {
  readonly kind = 'resistor';
  readonly terminals = ['1', '2'] as const;
  ohms: number;
  private _volts = 0;

  constructor(id: string, ohms: number | { ohms: number }) {
    super(id);
    this.ohms = typeof ohms === 'number' ? ohms : ohms.ohms;
  }

  /** Voltage from terminal 1 to terminal 2 in the last solution. */
  get volts(): number { return this._volts; }
  /** Current from terminal 1 to terminal 2. */
  get amps(): number { return this._volts / this.ohms; }

  protected stateKeys(): readonly string[] { return ['ohms']; }
  stamp(s: Stamper): void { s.resistor('1', '2', this.ohms); }
  settle(sol: Solution): void { this._volts = this.v(sol, '1', '2'); }
}

/**
 * Diode. Terminals `A` (anode), `K` (cathode). Piecewise-linear: 0.7 V forward drop plus
 * 0.05 Ω when conducting, open when reverse-biased (no breakdown, no current rating).
 */
export class Diode extends Device {
  readonly kind = 'diode';
  readonly terminals = ['A', 'K'] as const;
  readonly forwardVolts: number;
  private static readonly ON_OHMS = 0.05;
  private _conducting = false;
  private _amps = 0;

  constructor(id: string, o: { forwardVolts?: number } = {}) {
    super(id);
    this.forwardVolts = o.forwardVolts ?? 0.7;
  }

  get conducting(): boolean { return this._conducting; }
  /** Forward current (A → K) in the last solution. */
  get amps(): number { return this._amps; }

  protected stateKeys(): readonly string[] { return ['_conducting']; }

  stamp(s: Stamper): void { if (this._conducting) s.drop('A', 'K', this.forwardVolts, Diode.ON_OHMS); }

  update(sol: Solution): boolean {
    const v = this.v(sol, 'A', 'K');
    if (this._conducting) {
      if ((v - this.forwardVolts) / Diode.ON_OHMS < -EPS) { this._conducting = false; return true; }
    } else if (v > this.forwardVolts + 1e-6) {
      this._conducting = true;
      return true;
    }
    return false;
  }

  settle(sol: Solution): void {
    this._amps = this._conducting ? Math.max(0, (this.v(sol, 'A', 'K') - this.forwardVolts) / Diode.ON_OHMS) : 0;
  }
}

/**
 * Potentiometer. Terminals `1`, `W` (wiper), `2`. `position` 0 puts the wiper at terminal 1,
 * 1 at terminal 2.
 */
export class Potentiometer extends Device {
  readonly kind = 'pot';
  readonly terminals = ['1', 'W', '2'] as const;
  readonly ohms: number;
  private _position: number;

  constructor(id: string, o: { ohms?: number; position?: number } = {}) {
    super(id);
    this.ohms = o.ohms ?? 10000;
    this._position = clamp(o.position ?? 0.5, 0, 1);
  }

  get position(): number { return this._position; }
  set position(p: number) { this._position = clamp(p, 0, 1); }

  protected stateKeys(): readonly string[] { return ['_position']; }

  stamp(s: Stamper): void {
    s.resistor('1', 'W', Math.max(0.1, this._position * this.ohms));
    s.resistor('W', '2', Math.max(0.1, (1 - this._position) * this.ohms));
  }
}

/**
 * Bridged terminal block / potential distributor: all `ways` terminals (`1`, `2`, …) are
 * joined by a jumper bar. Use it as a +24 V or 0 V rail so that not every wire has to end at
 * the supply. `Circuit.isWired()` and the nets look through the bar, so a check such as
 * `isWired('b1.BN', 'psu.L+')` holds whichever way of the rail the learner used.
 */
export class TerminalBlock extends Device {
  readonly kind = 'terminal-block';
  readonly terminals: readonly string[];
  readonly bridges: readonly (readonly string[])[];
  readonly ways: number;

  constructor(id: string, o: { ways?: number } = {}) {
    super(id);
    this.ways = Math.max(2, o.ways ?? 4);
    this.terminals = Array.from({ length: this.ways }, (_, i) => String(i + 1));
    this.bridges = [this.terminals];
  }

  stamp(s: Stamper): void {
    for (const t of this.terminals) s.resistor(t, '_bar', 0.0005);
  }
}
