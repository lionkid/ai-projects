/**
 * DC operating-point solver for low-voltage (24 VDC) control circuits.
 *
 * Model in one paragraph: every device terminal is a node, every wire is a small resistor and
 * every source is a Norton equivalent (current source ∥ conductance), so the whole circuit is a
 * plain conductance matrix `G·v = i` solved by Gaussian elimination with partial pivoting.
 * Non-linear and stateful devices (transistor outputs, relays, current regulators, protective
 * devices) are handled by state iteration: after each solve every device may change its discrete
 * state, then the circuit is stamped and solved again until nothing changes (or the iteration cap
 * is reached, which is reported as `converged: false`).
 *
 * This file is DOM-free and deterministic. See README.md for the limits of the model.
 */

/** Conductance (siemens) from every node to the reference so floating nets stay solvable. */
export const GMIN = 1e-9;
/** Default resistance of one wire: roughly 1 m of 1.5 mm² copper plus its two terminal contacts. */
export const DEFAULT_WIRE_OHMS = 0.01;
/** A resistance at or above this value is not a "conductive path" for the floating-net analysis. */
export const FLOATING_OHMS = 500e3;
/** Input resistance of the voltmeter that `solve({ meter })` connects (typical handheld DMM). */
export const METER_OHMS = 10e6;
/** Default cap on solve passes per `Circuit.solve()` call. */
export const MAX_ITERATIONS = 40;

/**
 * Resistance of ONE copper conductor: ρ·L/A with ρ = 0.0175 Ω·mm²/m (20 °C).
 * A two-wire cable run has this resistance in the supply wire and again in the return wire.
 * `wireOhms(50, 0.5)` → 1.75 Ω.
 */
export function wireOhms(lengthM: number, areaMm2: number): number {
  return (0.0175 * lengthM) / areaMm2;
}

/** Schmitt trigger: true at or above `onAt`, false at or below `offAt`, otherwise unchanged. */
export function hysteresis(prev: boolean, x: number, onAt: number, offAt: number): boolean {
  return x >= onAt ? true : x <= offAt ? false : prev;
}

// ---------------------------------------------------------------------------------------------
// Public data types

/** A connection between two terminals, modelled as a resistor of `ohms`. */
export interface Wire {
  readonly id: string;
  /** `'deviceId.terminal'` */
  readonly a: string;
  readonly b: string;
  readonly ohms: number;
  /**
   * A broken conductor: still part of the wiring (`isWired`, nets) but electrically open.
   * Used for hidden faults in troubleshooting labs.
   */
  readonly broken: boolean;
  /** Free-form marker for the caller (the wiring lab uses `'fixed'` / `'user'`). */
  readonly tag?: string;
}

export interface ConnectOptions {
  /** Wire id; generated (`w1`, `w2`, …) when omitted. Must be unique. */
  id?: string;
  /** Resistance of this wire; default 0.01 Ω. Use `wireOhms(length, area)` for long cables. */
  ohms?: number;
  /** Create the wire already broken (electrically open). */
  broken?: boolean;
  tag?: string;
}

/** Codes produced by the solver itself and by the device library. Custom devices may add their own. */
export type WarningCode =
  | 'not-converged'      // state iteration hit the cap (oscillating circuit)
  | 'short-circuit'      // a supply shut down because its output was (nearly) short-circuited
  | 'psu-overload'       // a supply shut down on overload (also emitted together with short-circuit)
  | 'psu-current-limit'  // a supply is limiting its current (onOverload: 'limit')
  | 'fuse-blown'
  | 'breaker-tripped'
  | 'do-overload'        // a transistor output channel switched off on over-current
  | 'contact-overload'   // a relay-output contact carries more than its rating
  | 'sensor-overload'    // a sensor output switched off on over-current
  | 'ai-overcurrent'     // more current through an analog input than typical modules survive
  | 'ao-overload';       // a voltage output is current-limited (load resistance too low)

export interface CircuitWarning {
  code: WarningCode | (string & {});
  deviceId?: string;
  /** 0-based channel index for module diagnostics. */
  channel?: number;
  /** Short English explanation; use `describeWarning()` for zh-TW text shown to learners. */
  detail: string;
}

/**
 * Terminals joined by wires (or by the jumper bar of a terminal block). Every terminal belongs
 * to exactly one net, possibly alone.
 */
export interface CircuitNet {
  /** Stable for a given wiring: `net:<first terminal>`. */
  id: string;
  terminals: string[];
  /** Mean voltage of the terminals relative to the reference (they differ along long cables). */
  volts: number;
  /** True when no terminal of the net has a conductive path to the reference or to an active source. */
  floating: boolean;
}

/**
 * What a device may add to the circuit in `stamp()`. Names are the device's own terminal names,
 * or any other string for a device-internal node (convention: start it with `_`).
 */
export interface Stamper {
  /** Resistor between two nodes. */
  resistor(a: string, b: string, ohms: number): void;
  /**
   * Active voltage source with series resistance (power supply, analog voltage output):
   * `v(plus) − v(minus) = volts − i·seriesOhms`. Its terminals count as "powered" for the
   * floating-net analysis.
   */
  source(plus: string, minus: string, volts: number, seriesOhms: number): void;
  /**
   * Active current source: `amps` flow inside the device from `from` to `to` (they leave the
   * device at `to`). Its terminals count as "powered".
   */
  current(from: string, to: string, amps: number): void;
  /**
   * Passive forward voltage drop (conducting diode, saturated regulator, 2-wire sensor):
   * `v(from) − v(to) = volts + i·seriesOhms` for the current i flowing from `from` to `to`.
   * Same mathematics as `source`, but not a power source: stamp it only while current really
   * flows forward (check in `update()`).
   */
  drop(from: string, to: string, volts: number, seriesOhms: number): void;
  /** Passive current regulation (2-wire transmitter): the device lets exactly `amps` pass from `from` to `to`. */
  sink(from: string, to: string, amps: number): void;
}

/**
 * Request a delayed state change from `update()`: `later(order, action)`. Per pass at most one
 * pending action runs, the one with the lowest `order`; all other requests are dropped and must
 * be re-issued if they still apply. This gives a deterministic "who reacts first" without
 * simulating time.
 *
 * Actions slower than electronic protection (`order ≥ ORDER.fuse`) wait until no device changes
 * state immediately any more, i.e. they are decided on a settled operating point (a fuse sees
 * the current the supply can really deliver, not the first-pass peak). Electronic protection
 * (`order < ORDER.fuse`) acts on the very pass that shows the over-current.
 */
export type Later = (order: number, action: () => void) => void;

/**
 * Reaction-time classes for `later()`, fastest first. Semiconductor switching and regulation is
 * immediate (return `true` from `update()` instead).
 */
export const ORDER = {
  /** Electronic short-circuit protection of outputs (< 1 ms): latches before anything else reacts. */
  protection: 1,
  /** Fuses and miniature circuit breakers. */
  fuse: 2,
  /** Overload shutdown of a power supply. */
  supply: 3,
  /** Relays, contactors (10 ms and more). */
  mechanical: 4,
} as const;

/** Plain-data snapshot of a device (settings + latched/internal state), see `Device.getState()`. */
export type DeviceState = Record<string, unknown>;

// ---------------------------------------------------------------------------------------------
// Device

/**
 * Base class of everything that can be placed in a `Circuit`.
 *
 * A minimal custom device:
 * ```ts
 * class Heater extends Device {
 *   readonly kind = 'heater';
 *   readonly terminals = ['1', '2'];
 *   hot = false;
 *   stamp(s: Stamper) { s.resistor('1', '2', 48); }            // 12 W at 24 V
 *   settle(sol: Solution) { this.hot = Math.abs(this.v(sol, '1', '2')) > 20; }
 * }
 * ```
 */
export abstract class Device {
  /** Short type name, e.g. `'psu'`, `'relay'`; the wiring lab picks the drawing by it. */
  abstract readonly kind: string;
  /** Terminal names in display order. Must not contain a dot. */
  abstract readonly terminals: readonly string[];
  /**
   * Terminal that should be the circuit's 0 V reference when this is the first such device in
   * the circuit (`PowerSupply` → `'M'`).
   */
  readonly referenceTerminal?: string;
  /**
   * Groups of terminals that are permanently joined inside the device (the jumper bar of a
   * terminal block). Wiring checks (`isWired`, nets) treat them like wires; the electrical
   * connection itself must still be stamped.
   */
  readonly bridges?: readonly (readonly string[])[];

  constructor(readonly id: string) {
    if (!/^[\w-]+$/.test(id)) throw new Error(`Invalid device id "${id}": use letters, digits, "_" or "-"`);
  }

  /** Add the device's present electrical behaviour to the circuit. Called once per solve pass. */
  abstract stamp(s: Stamper): void;

  /**
   * Called after every solve pass. Change discrete state that affects `stamp()` and return
   * `true`, or request a delayed change through `later`. Return `false` when the solution is
   * consistent with the present state. Use hysteresis for thresholds so the iteration settles.
   */
  update(_sol: Solution, _later: Later): boolean { return false; }

  /**
   * Called once per `Circuit.solve()` with the final solution. Latch observable values here
   * (LEDs, input images, measured currents): things that do not feed back into the circuit.
   */
  settle(_sol: Solution): void { /* nothing to observe */ }

  /** Called once at the start of every `Circuit.solve()`, e.g. to retry a self-resetting protection. */
  beginSolve(): void { /* no per-solve preparation */ }

  /** Present protective events / damage conditions, reported in `Solution.warnings`. */
  diagnostics(): CircuitWarning[] { return []; }

  /** Clear latched protection (tripped supply, blown fuse, faulted output). Optional. */
  reset?(): void;

  /**
   * Names of the properties that make up the device's state: what the learner or the lesson
   * changes plus latched and internal state. Used by `getState()` / `setState()`.
   */
  protected stateKeys(): readonly string[] { return []; }

  /** Plain-data snapshot for scenes and what-if checks. */
  getState(): DeviceState {
    const out: DeviceState = {};
    const self = this as unknown as Record<string, unknown>;
    for (const k of this.stateKeys()) out[k] = cloneValue(self[k]);
    return out;
  }

  /** Restore a snapshot taken with `getState()`; unknown keys are ignored. */
  setState(state: DeviceState): void {
    const self = this as unknown as Record<string, unknown>;
    for (const k of this.stateKeys()) if (k in state) self[k] = cloneValue(state[k]);
  }

  /** `'deviceId.terminal'` */
  ref(terminal: string): string { return `${this.id}.${terminal}`; }

  /** Voltage of terminal/internal node `a` relative to `b` (or to the circuit reference). */
  protected v(sol: Solution, a: string, b?: string): number {
    const va = sol.voltage(`${this.id}.${a}`);
    return b === undefined ? va : va - sol.voltage(`${this.id}.${b}`);
  }
}

function cloneValue(v: unknown): unknown {
  if (Array.isArray(v)) return v.slice();
  if (v && typeof v === 'object') return { ...(v as Record<string, unknown>) };
  return v;
}

// ---------------------------------------------------------------------------------------------
// Assembly

/** Collects the stamps of one solve pass and owns the node table of one `solve()` call. */
class Assembler implements Stamper {
  readonly index = new Map<string, number>();
  readonly names: string[] = [];
  // conductances
  ga: number[] = []; gb: number[] = []; gs: number[] = [];
  // current injections: `amps` leave node ia and enter node ib
  ia: number[] = []; ib: number[] = []; iamps: number[] = [];
  // conductive edges and powered nodes for the floating analysis
  ea: number[] = []; eb: number[] = [];
  seeds: number[] = [];
  private prefix = '';
  private matrix = new Float64Array(0);
  private rhs = new Float64Array(0);

  /** Zeroed n×n matrix and right-hand side, reused between passes while the size is unchanged. */
  buffers(n: number): { A: Float64Array; b: Float64Array } {
    if (this.rhs.length !== n) { this.matrix = new Float64Array(n * n); this.rhs = new Float64Array(n); }
    else { this.matrix.fill(0); this.rhs.fill(0); }
    return { A: this.matrix, b: this.rhs };
  }

  node(globalName: string): number {
    let i = this.index.get(globalName);
    if (i === undefined) { i = this.names.length; this.names.push(globalName); this.index.set(globalName, i); }
    return i;
  }

  begin(): void {
    this.ga.length = this.gb.length = this.gs.length = 0;
    this.ia.length = this.ib.length = this.iamps.length = 0;
    this.ea.length = this.eb.length = 0;
    this.seeds.length = 0;
  }

  use(deviceId: string): void { this.prefix = `${deviceId}.`; }

  private local(name: string): number { return this.node(this.prefix + name); }

  /** Resistor between two node indices; `conductive` = counts as a path for the floating analysis. */
  conduct(i: number, j: number, ohms: number, conductive = ohms < FLOATING_OHMS): void {
    if (i === j || !(ohms < Infinity)) return; // also skips NaN
    this.ga.push(i); this.gb.push(j); this.gs.push(1 / Math.max(ohms, 1e-6));
    if (conductive) { this.ea.push(i); this.eb.push(j); }
  }

  private inject(from: number, to: number, amps: number): void {
    this.ia.push(from); this.ib.push(to); this.iamps.push(amps);
  }

  resistor(a: string, b: string, ohms: number): void { this.conduct(this.local(a), this.local(b), ohms); }

  source(plus: string, minus: string, volts: number, seriesOhms: number): void {
    const p = this.local(plus), m = this.local(minus);
    const r = Math.max(seriesOhms, 1e-6);
    this.conduct(p, m, r, true);
    this.inject(m, p, volts / r);
    this.seeds.push(p, m);
  }

  drop(from: string, to: string, volts: number, seriesOhms: number): void {
    const p = this.local(from), m = this.local(to);
    const r = Math.max(seriesOhms, 1e-6);
    this.conduct(p, m, r, true);
    this.inject(m, p, volts / r);
  }

  current(from: string, to: string, amps: number): void {
    if (!amps) return;
    const f = this.local(from), t = this.local(to);
    this.inject(f, t, amps);
    this.ea.push(f); this.eb.push(t);
    this.seeds.push(f, t);
  }

  sink(from: string, to: string, amps: number): void {
    if (!amps) return;
    const f = this.local(from), t = this.local(to);
    this.inject(f, t, amps);
    this.ea.push(f); this.eb.push(t);
  }
}

/**
 * Solve `A·x = b` in place by Gaussian elimination with partial pivoting; the result is left in
 * `b`. `A` is row-major n×n. A numerically zero pivot (cannot happen while GMIN is on every
 * diagonal) leaves that unknown at 0 and returns false.
 */
export function solveLinear(A: Float64Array, b: Float64Array, n: number): boolean {
  let ok = true;
  for (let k = 0; k < n; k++) {
    let p = k;
    let max = Math.abs(A[k * n + k]);
    for (let i = k + 1; i < n; i++) {
      const a = Math.abs(A[i * n + k]);
      if (a > max) { max = a; p = i; }
    }
    if (max < 1e-300) { ok = false; continue; }
    if (p !== k) {
      for (let j = k; j < n; j++) { const t = A[k * n + j]; A[k * n + j] = A[p * n + j]; A[p * n + j] = t; }
      const t = b[k]; b[k] = b[p]; b[p] = t;
    }
    const pivot = A[k * n + k];
    for (let i = k + 1; i < n; i++) {
      const f = A[i * n + k] / pivot;
      if (f === 0) continue; // circuit matrices are sparse: most rows are skipped here
      for (let j = k + 1; j < n; j++) A[i * n + j] -= f * A[k * n + j];
      b[i] -= f * b[k];
    }
  }
  for (let k = n - 1; k >= 0; k--) {
    const pivot = A[k * n + k];
    if (Math.abs(pivot) < 1e-300) { b[k] = 0; continue; }
    let s = b[k];
    for (let j = k + 1; j < n; j++) s -= A[k * n + j] * b[j];
    b[k] = s / pivot;
  }
  return ok;
}

// ---------------------------------------------------------------------------------------------
// Solution

/** Result of `Circuit.solve()`: node voltages plus derived currents, nets and warnings. */
export class Solution {
  /** False when the state iteration hit its cap; the voltages then describe the last pass. */
  converged = true;
  /** Number of solve passes that were needed. */
  iterations = 0;
  warnings: CircuitWarning[] = [];

  private netList: CircuitNet[] | null = null;
  private netByTerminal: Map<string, CircuitNet> | null = null;
  private floatingNode: Uint8Array | null = null;
  private islandOffset: Float64Array | null = null;

  /** @internal Built by `Circuit`; lesson code never constructs a Solution. */
  constructor(
    private readonly index: ReadonlyMap<string, number>,
    private readonly volts: Float64Array,
    private readonly wireList: readonly Wire[],
    private readonly terminalList: readonly string[],
    private readonly edgeA: readonly number[],
    private readonly edgeB: readonly number[],
    private readonly seedNodes: readonly number[],
    private readonly refNode: number,
    private readonly bridgePairs: readonly (readonly [string, string])[] = [],
    private readonly localRefNodes: readonly number[] = [],
  ) {}

  private nodeOf(ref: string): number {
    const i = this.index.get(ref);
    if (i === undefined || i >= this.volts.length) throw new Error(`Unknown terminal "${ref}" (expected 'deviceId.terminal')`);
    return i;
  }

  /** True when `ref` names a terminal (or internal node) of this solution. */
  has(ref: string): boolean { const i = this.index.get(ref); return i !== undefined && i < this.volts.length; }

  /** Voltage of a terminal relative to the reference (the `M` terminal of the first power supply). */
  voltage(ref: string): number { return this.volts[this.nodeOf(ref)]; }

  /** `voltage(a) − voltage(b)`: what a voltmeter shows with the red probe on `a` and the black one on `b`. */
  voltageBetween(a: string, b: string): number { return this.volts[this.nodeOf(a)] - this.volts[this.nodeOf(b)]; }

  /**
   * Current through a wire in amps, positive when it flows from the wire's `a` end to its `b`
   * end (0 for a broken wire).
   */
  wireCurrent(wireId: string): number {
    const w = this.wireList.find((x) => x.id === wireId);
    if (!w) throw new Error(`Unknown wire "${wireId}"`);
    return w.broken ? 0 : (this.voltage(w.a) - this.voltage(w.b)) / w.ohms;
  }

  /** Amps flowing from the wiring INTO the device at that terminal (sum over the wires attached to it). */
  terminalCurrent(ref: string): number {
    this.nodeOf(ref);
    let sum = 0;
    for (const w of this.wireList) {
      if (w.broken || (w.a !== ref && w.b !== ref)) continue;
      const i = (this.voltage(w.a) - this.voltage(w.b)) / w.ohms;
      sum += w.b === ref ? i : -i;
    }
    return sum;
  }

  /** All nets (groups of terminals joined by wires), in circuit order. */
  get nets(): CircuitNet[] {
    if (!this.netList) this.buildNets();
    return this.netList!;
  }

  /** The net a terminal belongs to. */
  netOf(ref: string): CircuitNet {
    if (!this.netByTerminal) this.buildNets();
    const net = this.netByTerminal!.get(ref);
    if (!net) throw new Error(`Unknown terminal "${ref}" (expected 'deviceId.terminal')`);
    return net;
  }

  /**
   * True when this terminal has no conductive path (ignoring GMIN, leakage ≥ 500 kΩ and the
   * voltmeter) to the reference or to a terminal of an active source: its voltage is not
   * defined by the circuit, only by leakage.
   */
  isFloating(ref: string): boolean {
    if (!this.floatingNode) this.buildFloating();
    return this.floatingNode![this.nodeOf(ref)] === 1;
  }

  /**
   * Voltage relative to the 0 V of the terminal's own "island". Circuits normally have one
   * island and this equals `voltage()`. A part that has its own source but no conductive
   * connection to the reference (a second, unbonded power supply; the auxiliary supply of a
   * drive) has no defined potential against the reference, yet inside it "+24 V" and "0 V" are
   * perfectly meaningful: this method measures from that island's own reference terminal (the
   * first `Device.referenceTerminal` found in it). The wiring lab colours wires with it.
   */
  localVoltage(ref: string): number {
    if (!this.islandOffset) this.buildFloating();
    const i = this.nodeOf(ref);
    return this.volts[i] - this.islandOffset![i];
  }

  /** Convenience for lesson checks: `sol.hasWarning('psu-overload')`. */
  hasWarning(code: string, deviceId?: string): boolean {
    return this.warnings.some((w) => w.code === code && (deviceId === undefined || w.deviceId === deviceId));
  }

  private buildFloating(): void {
    const n = this.volts.length;
    const parent = new Int32Array(n);
    for (let i = 0; i < n; i++) parent[i] = i;
    const find = (i: number): number => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
    const union = (a: number, b: number) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[ra] = rb; };
    for (let k = 0; k < this.edgeA.length; k++) union(this.edgeA[k], this.edgeB[k]);
    for (const w of this.wireList) if (!w.broken && w.ohms < FLOATING_OHMS) union(this.nodeOf(w.a), this.nodeOf(w.b));
    const driven = new Uint8Array(n);
    if (this.refNode >= 0) driven[find(this.refNode)] = 1;
    for (const s of this.seedNodes) driven[find(s)] = 1;
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[i] = driven[find(i)] ? 0 : 1;
    this.floatingNode = out;
    // Islands without a conductive path to the reference measure from their own 0 V terminal.
    const offsetOf = new Map<number, number>();
    if (this.refNode >= 0) offsetOf.set(find(this.refNode), 0);
    for (const c of this.localRefNodes) { const r = find(c); if (!offsetOf.has(r)) offsetOf.set(r, this.volts[c]); }
    const offset = new Float64Array(n);
    for (let i = 0; i < n; i++) offset[i] = offsetOf.get(find(i)) ?? 0;
    this.islandOffset = offset;
  }

  private buildNets(): void {
    const terms = this.terminalList;
    const pos = new Map<string, number>();
    terms.forEach((t, i) => pos.set(t, i));
    const parent = terms.map((_, i) => i);
    const find = (i: number): number => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
    const join = (a: string, b: string): void => {
      const ra = find(pos.get(a)!), rb = find(pos.get(b)!);
      if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb); // keep the earliest terminal as root
    };
    for (const w of this.wireList) join(w.a, w.b);
    for (const [a, b] of this.bridgePairs) join(a, b);
    const byRoot = new Map<number, CircuitNet>();
    const list: CircuitNet[] = [];
    const map = new Map<string, CircuitNet>();
    terms.forEach((t, i) => {
      const r = find(i);
      let net = byRoot.get(r);
      if (!net) { net = { id: `net:${terms[r]}`, terminals: [], volts: 0, floating: true }; byRoot.set(r, net); list.push(net); }
      net.terminals.push(t);
      map.set(t, net);
    });
    for (const net of list) {
      let sum = 0;
      let floating = true;
      for (const t of net.terminals) { sum += this.voltage(t); if (!this.isFloating(t)) floating = false; }
      net.volts = sum / net.terminals.length;
      net.floating = floating;
    }
    this.netList = list;
    this.netByTerminal = map;
  }
}

// ---------------------------------------------------------------------------------------------
// Circuit

export interface CircuitOptions {
  /** Cap on solve passes per `solve()` (default 40). */
  maxIterations?: number;
  /** Resistance of a wire created without `ohms` (default 0.01 Ω). */
  wireOhms?: number;
}

export interface SolveOptions {
  /**
   * Connect a voltmeter between two terminals while solving (default input resistance 10 MΩ).
   * It makes readings on floating nets realistic ("ghost voltages") and is ignored by the
   * floating-net analysis.
   */
  meter?: { a: string; b: string; ohms?: number } | null;
}

/** A set of devices and the wires between their terminals. */
export class Circuit {
  readonly maxIterations: number;
  readonly defaultWireOhms: number;
  private readonly devs: Device[] = [];
  private readonly byId = new Map<string, Device>();
  private wireList: Wire[] = [];
  private wireSeq = 0;
  private explicitReference: string | null = null;
  private lastSolution: Solution | null = null;

  constructor(opts: CircuitOptions = {}) {
    this.maxIterations = Math.max(1, opts.maxIterations ?? MAX_ITERATIONS);
    this.defaultWireOhms = opts.wireOhms ?? DEFAULT_WIRE_OHMS;
  }

  // ---- devices

  get devices(): readonly Device[] { return this.devs; }

  addDevice<T extends Device>(device: T): T {
    if (this.byId.has(device.id)) throw new Error(`Duplicate device id "${device.id}"`);
    const seen = new Set<string>();
    for (const t of device.terminals) {
      if (!t || t.includes('.')) throw new Error(`Device "${device.id}": invalid terminal name "${t}"`);
      if (seen.has(t)) throw new Error(`Device "${device.id}": duplicate terminal "${t}"`);
      seen.add(t);
    }
    this.devs.push(device);
    this.byId.set(device.id, device);
    return device;
  }

  /** Remove a device and every wire attached to it. Returns false when there is no such device. */
  removeDevice(id: string): boolean {
    const d = this.byId.get(id);
    if (!d) return false;
    this.byId.delete(id);
    this.devs.splice(this.devs.indexOf(d), 1);
    const prefix = `${id}.`;
    this.wireList = this.wireList.filter((w) => !w.a.startsWith(prefix) && !w.b.startsWith(prefix));
    if (this.explicitReference?.startsWith(prefix)) this.explicitReference = null;
    return true;
  }

  /** Look a device up by id; throws when it does not exist. */
  device<T extends Device = Device>(id: string): T {
    const d = this.byId.get(id);
    if (!d) throw new Error(`Unknown device "${id}"`);
    return d as T;
  }

  hasDevice(id: string): boolean { return this.byId.has(id); }

  /** True when `ref` is `'deviceId.terminal'` of an existing device terminal. */
  hasTerminal(ref: string): boolean {
    const dot = ref.indexOf('.');
    if (dot <= 0) return false;
    const d = this.byId.get(ref.slice(0, dot));
    return !!d && d.terminals.includes(ref.slice(dot + 1));
  }

  /** Every terminal reference of the circuit, in device order. */
  get terminals(): string[] {
    const out: string[] = [];
    for (const d of this.devs) for (const t of d.terminals) out.push(`${d.id}.${t}`);
    return out;
  }

  /**
   * The 0 V reference terminal. Defaults to the `referenceTerminal` of the first device that
   * declares one (the `M` of the first `PowerSupply`); assign a terminal reference to override,
   * or `null` to return to the default.
   */
  get reference(): string | null {
    if (this.explicitReference) return this.explicitReference;
    for (const d of this.devs) if (d.referenceTerminal) return d.ref(d.referenceTerminal);
    return null;
  }

  set reference(ref: string | null) {
    if (ref !== null) this.assertTerminal(ref);
    this.explicitReference = ref;
  }

  private assertTerminal(ref: string): void {
    if (this.hasTerminal(ref)) return;
    const dot = ref.indexOf('.');
    const d = dot > 0 ? this.byId.get(ref.slice(0, dot)) : undefined;
    throw new Error(d
      ? `Device "${d.id}" has no terminal "${ref.slice(dot + 1)}" (it has ${d.terminals.join(', ')})`
      : `Unknown terminal "${ref}" (expected 'deviceId.terminal')`);
  }

  // ---- wires

  get wires(): readonly Wire[] { return this.wireList; }

  /** Connect two terminals with a wire. Throws on unknown terminals, `a === b` or a duplicate id. */
  connect(a: string, b: string, opts: ConnectOptions = {}): Wire {
    this.assertTerminal(a);
    this.assertTerminal(b);
    if (a === b) throw new Error(`Cannot wire terminal "${a}" to itself`);
    let id = opts.id;
    if (id === undefined) { do { id = `w${++this.wireSeq}`; } while (this.wireList.some((w) => w.id === id)); }
    else if (this.wireList.some((w) => w.id === id)) throw new Error(`Duplicate wire id "${id}"`);
    const ohms = opts.ohms ?? this.defaultWireOhms;
    if (!(ohms > 0)) throw new Error(`Wire resistance must be positive (got ${ohms})`);
    const wire: Wire = { id, a, b, ohms, broken: !!opts.broken, tag: opts.tag };
    this.wireList = [...this.wireList, wire];
    return wire;
  }

  private replaceWire(wireId: string, change: Partial<Wire>): boolean {
    const k = this.wireList.findIndex((w) => w.id === wireId);
    if (k < 0) return false;
    this.wireList = this.wireList.map((w, i) => (i === k ? { ...w, ...change } : w));
    return true;
  }

  /** Change the resistance of an existing wire (cable length / cross-section sliders). */
  setWireOhms(wireId: string, ohms: number): boolean {
    if (!(ohms > 0)) throw new Error(`Wire resistance must be positive (got ${ohms})`);
    return this.replaceWire(wireId, { ohms });
  }

  /** Break or repair a wire: a broken wire stays in the wiring but carries no current. */
  setWireBroken(wireId: string, broken: boolean): boolean {
    return this.replaceWire(wireId, { broken });
  }

  /** Remove a wire by id. Returns false when there is no such wire. */
  disconnect(wireId: string): boolean {
    const n = this.wireList.length;
    this.wireList = this.wireList.filter((w) => w.id !== wireId);
    return this.wireList.length !== n;
  }

  /** Remove all wires, or only those the filter selects. */
  disconnectAll(filter?: (w: Wire) => boolean): void {
    this.wireList = filter ? this.wireList.filter((w) => !filter(w)) : [];
  }

  wire(id: string): Wire | undefined { return this.wireList.find((w) => w.id === id); }

  /** Wires attached to a terminal. */
  wiresAt(ref: string): Wire[] { return this.wireList.filter((w) => w.a === ref || w.b === ref); }

  /** Pairs of terminals joined inside devices (`Device.bridges`), as terminal references. */
  private bridgePairs(): [string, string][] {
    const out: [string, string][] = [];
    for (const d of this.devs) {
      for (const group of d.bridges ?? []) for (let i = 1; i < group.length; i++) out.push([d.ref(group[0]), d.ref(group[i])]);
    }
    return out;
  }

  /**
   * All terminals on the same net as `ref`: joined by wires or by the jumper bar of a terminal
   * block (including `ref` itself).
   */
  wiredTo(ref: string): string[] {
    this.assertTerminal(ref);
    const links: (readonly [string, string])[] = [...this.wireList.map((w) => [w.a, w.b] as const), ...this.bridgePairs()];
    const seen = new Set<string>([ref]);
    const queue = [ref];
    while (queue.length) {
      const t = queue.pop()!;
      for (const [a, b] of links) {
        const other = a === t ? b : b === t ? a : null;
        if (other && !seen.has(other)) { seen.add(other); queue.push(other); }
      }
    }
    return [...seen];
  }

  /**
   * Pure wiring connectivity: are the two terminals on the same net, through any number of
   * wires (daisy chains and bridged terminal blocks included)? Other devices in between (a
   * closed switch, a fuse) do not count, and a broken wire still counts: this is what the
   * wiring looks like, not whether current can flow. `isWired(x, x)` is true. Needs no solve.
   */
  isWired(a: string, b: string): boolean {
    this.assertTerminal(b);
    return this.wiredTo(a).includes(b);
  }

  // ---- solving

  /** The result of the most recent `solve()`, or null. */
  get last(): Solution | null { return this.lastSolution; }

  /**
   * Find the DC operating point. Device state (relay positions, tripped supplies, …) persists
   * between calls, so latching circuits behave as expected when called after every change.
   */
  solve(opts: SolveOptions = {}): Solution {
    const devs = this.devs;
    const asm = new Assembler();
    for (const d of devs) for (const t of d.terminals) asm.node(`${d.id}.${t}`);
    const terminalList = asm.names.slice();
    const bridges = this.bridgePairs();
    const meter = opts.meter && this.hasTerminal(opts.meter.a) && this.hasTerminal(opts.meter.b) && opts.meter.a !== opts.meter.b ? opts.meter : null;
    for (const d of devs) d.beginSolve();

    const pending: { order: number; run: () => void; deviceId: string }[] = [];
    let current = '';
    const later: Later = (order, run) => { pending.push({ order, run, deviceId: current }); };

    let sol = this.pass(asm, terminalList, bridges, meter);
    let iterations = 1;
    let converged = false;
    let lastActor: string | undefined;
    for (;;) {
      pending.length = 0;
      let changed = false;
      for (const d of devs) {
        current = d.id;
        if (d.update(sol, later)) { changed = true; lastActor = d.id; }
      }
      // The earliest pending action. Electronic protection is as fast as the immediate changes and
      // acts even while the operating point is still moving (otherwise a collapsing supply could
      // hide the short that causes the collapse); everything slower waits for a settled pass.
      let first: (typeof pending)[number] | null = null;
      for (const p of pending) if (!first || p.order < first.order) first = p;
      const act = first && (!changed || first.order < ORDER.fuse) ? first : null;
      if (!changed && !act) { converged = true; break; }
      if (iterations >= this.maxIterations) {
        // Keep the returned voltages consistent with the device states we leave behind.
        if (changed) sol = this.pass(asm, terminalList, bridges, meter);
        break;
      }
      if (act) { act.run(); lastActor = act.deviceId; }
      sol = this.pass(asm, terminalList, bridges, meter);
      iterations++;
    }
    for (const d of devs) d.settle(sol);

    sol.converged = converged;
    sol.iterations = iterations;
    const warnings: CircuitWarning[] = [];
    if (!converged) {
      warnings.push({
        code: 'not-converged',
        deviceId: lastActor,
        detail: `device states kept changing after ${iterations} solve passes (oscillating circuit, e.g. a relay switching its own coil)`,
      });
    }
    for (const d of devs) warnings.push(...d.diagnostics());
    sol.warnings = warnings;
    this.lastSolution = sol;
    return sol;
  }

  /** One stamp + linear solve with the present device states. */
  private pass(asm: Assembler, terminalList: readonly string[], bridges: readonly (readonly [string, string])[], meter: SolveOptions['meter']): Solution {
    asm.begin();
    for (const d of this.devs) { asm.use(d.id); d.stamp(asm); }
    for (const w of this.wireList) if (!w.broken) asm.conduct(asm.node(w.a), asm.node(w.b), w.ohms);
    if (meter) asm.conduct(asm.node(meter.a), asm.node(meter.b), meter.ohms ?? METER_OHMS, false);

    const nodes = asm.names.length;
    const refName = this.reference;
    const ref = refName !== null ? asm.index.get(refName) ?? -1 : -1;
    // Matrix index of a node: the reference node is eliminated (its voltage is 0 by definition).
    const mi = (i: number): number => (ref < 0 || i < ref ? i : i === ref ? -1 : i - 1);
    const n = ref < 0 ? nodes : nodes - 1;
    const { A, b } = asm.buffers(n);
    for (let k = 0; k < n; k++) A[k * n + k] = GMIN;
    for (let k = 0; k < asm.gs.length; k++) {
      const i = mi(asm.ga[k]), j = mi(asm.gb[k]), g = asm.gs[k];
      if (i >= 0) A[i * n + i] += g;
      if (j >= 0) A[j * n + j] += g;
      if (i >= 0 && j >= 0) { A[i * n + j] -= g; A[j * n + i] -= g; }
    }
    for (let k = 0; k < asm.iamps.length; k++) {
      const i = mi(asm.ia[k]), j = mi(asm.ib[k]), amps = asm.iamps[k];
      if (i >= 0) b[i] -= amps;
      if (j >= 0) b[j] += amps;
    }
    solveLinear(A, b, n);
    const volts = new Float64Array(nodes);
    for (let i = 0; i < nodes; i++) { const m = mi(i); volts[i] = m < 0 ? 0 : b[m]; }
    // The assembler lives for one solve() call and its lists are only rewritten by the next pass,
    // by which time the previous Solution is no longer used: sharing them is safe.
    const localRefs: number[] = [];
    for (const d of this.devs) {
      const i = d.referenceTerminal !== undefined ? asm.index.get(`${d.id}.${d.referenceTerminal}`) : undefined;
      if (i !== undefined) localRefs.push(i);
    }
    return new Solution(asm.index, volts, this.wireList, terminalList, asm.ea, asm.eb, asm.seeds, ref, bridges, localRefs);
  }
}
