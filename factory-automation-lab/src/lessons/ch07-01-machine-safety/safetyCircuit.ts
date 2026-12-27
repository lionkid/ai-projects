/**
 * The circuit of steps 3–5 without any DOM: devices, wiring, and functional checks that ask
 * "does the safety function survive this single fault?" instead of comparing wire lists.
 */
import { CONTACT_OHMS, Contactor, ContactSwitch, Device, DoModule, EStop, PowerSupply, type Solution, type Stamper } from '@/sim/electrical';
import { SafetyRelay } from './safetyRelay';

export type Pair = readonly [string, string];

/** A contactor reduced to the terminals this lesson uses: coil, one drawn pole, mirror contact. */
export function compactContactor(id: string): Contactor {
  const q = new Contactor(id);
  // The other poles still exist in the model as internal nodes without terminals.
  (q as unknown as { terminals: readonly string[] }).terminals = ['A1', 'A2', '1', '2', '21', '22'];
  return q;
}

/**
 * Mains feed and motor in one box, drawn as a single line: L1 leaves to the contactors, U comes
 * back. Simplification: the isolated three-phase power circuit is represented by one DC loop,
 * only to find out whether the contactors let current through.
 */
export class MotorFeed extends Device {
  readonly kind = 'motor-feed';
  readonly terminals = ['L1', 'U'] as const;
  /** Internal return path of the power circuit; not a terminal, so it never touches the 24 V side. */
  override readonly referenceTerminal = '_n';
  private _amps = 0;
  get running(): boolean { return this._amps > 0.5; }
  protected stateKeys(): readonly string[] { return ['_amps']; }
  stamp(s: Stamper): void {
    s.source('L1', '_n', 24, CONTACT_OHMS);
    s.resistor('U', '_n', 12);
  }
  settle(sol: Solution): void { this._amps = this.v(sol, 'U', '_n') / 12; }
}

export interface SafetyBench {
  g1: PowerSupply; plc: DoModule; s0: EStop; s3: ContactSwitch;
  ks: SafetyRelay; q1: Contactor; q2: Contactor; m1: MotorFeed;
}

export const makeBench = (): SafetyBench => ({
  g1: new PowerSupply('G1'),
  plc: new DoModule('PLC1', { channels: 1 }),
  s0: new EStop('S0'),
  s3: new ContactSwitch('S3', { contact: 'NO' }),
  ks: new SafetyRelay('KS1'),
  q1: compactContactor('Q1'),
  q2: compactContactor('Q2'),
  m1: new MotorFeed('M1'),
});

/** Pre-installed: supplies, coil returns, first contactor, reset button feed. */
export const FIXED: readonly Pair[] = [
  ['G1.L+', 'PLC1.L+'], ['G1.M', 'PLC1.M'], ['G1.L+', 'KS1.A1'], ['G1.M', 'KS1.A2'],
  ['PLC1.Q0', 'KS1.13'], ['PLC1.Q0', 'KS1.23'],
  ['KS1.14', 'Q1.A1'], ['KS1.A2', 'Q1.A2'], ['KS1.A2', 'Q2.A2'],
  ['KS1.S33', 'S3.13'], ['M1.L1', 'Q1.1'],
];
/** Step 3: two input channels, second contactor coil, both main contacts in series. */
export const DUAL: readonly Pair[] = [
  ['KS1.S11', 'S0.11'], ['S0.12', 'KS1.S12'], ['KS1.S21', 'S0.21'], ['S0.22', 'KS1.S22'],
  ['KS1.24', 'Q2.A1'], ['Q1.2', 'Q2.1'], ['Q2.2', 'M1.U'],
];
/** Reset button straight to S34: works, but nobody watches the contactors. */
export const RESET_DIRECT: Pair = ['S3.14', 'KS1.S34'];
/** Step 4: mirror contacts of both contactors in series with the reset button. */
export const FEEDBACK: readonly Pair[] = [['S3.14', 'Q1.21'], ['Q1.22', 'Q2.21'], ['Q2.22', 'KS1.S34']];

/** Fault-free contactors and E-stop, everything released, start command off. */
function clean(b: SafetyBench): void {
  b.s0.stuckCh1 = b.s0.stuckCh2 = false;
  b.q1.welded = b.q2.welded = false;
  b.s3.actuated = false;
  b.plc.setOutput(0, false);
}

/** E-stop in and out, then reset. False when the relay is not enabled by the reset button alone. */
function resetCycle(b: SafetyBench, solve: () => void): boolean {
  b.s3.actuated = false;
  b.plc.setOutput(0, false);
  b.s0.pressed = true; solve();
  b.s0.pressed = false; solve();
  if (b.ks.enabled) return false;
  b.s3.actuated = true; solve();
  b.s3.actuated = false; solve();
  return b.ks.enabled;
}

/** Healthy start: reset, then the PLC output; the motor must not run before the start command. */
function startCycle(b: SafetyBench, solve: () => void): boolean {
  clean(b);
  if (!resetCycle(b, solve) || b.m1.running) return false;
  b.plc.setOutput(0, true); solve();
  return b.m1.running;
}

/** Press the E-stop while the PLC output stays ON: the safety circuit alone has to stop the motor. */
function stops(b: SafetyBench, solve: () => void): boolean {
  b.s0.pressed = true; solve();
  return !b.m1.running;
}

const SINGLE_FAULTS: readonly ((b: SafetyBench) => void)[] = [
  () => { /* no fault */ },
  (b) => { b.s0.stuckCh1 = true; },
  (b) => { b.s0.stuckCh2 = true; },
  (b) => { b.q1.welded = true; },
  (b) => { b.q2.welded = true; },
];

/**
 * Step 3: the motor can be started, and the E-stop stops it even with one channel stuck or one
 * contactor welded. Changes device states: call it on a scratch circuit or inside `whatIf`.
 */
export function redundancyWorks(b: SafetyBench, solve: () => void): boolean {
  return SINGLE_FAULTS.every((inject) => {
    if (!startCycle(b, solve)) return false;
    inject(b); solve();
    return stops(b, solve);
  });
}

/** Step 4: additionally, a weld in either contactor prevents the next reset. */
export function monitoringWorks(b: SafetyBench, solve: () => void): boolean {
  return redundancyWorks(b, solve) && [b.q1, b.q2].every((q) => {
    if (!startCycle(b, solve)) return false;
    q.welded = true; solve();
    return stops(b, solve) && !resetCycle(b, solve);
  });
}
