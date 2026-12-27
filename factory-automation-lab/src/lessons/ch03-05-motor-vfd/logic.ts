/** Lesson-specific models without DOM: drive terminal strip, stop-test monitor, register map. */
import { Device, hysteresis, type Solution, type Stamper } from '@/sim/electrical';
import type { VfdInputs, VfdState } from '@/sim/process';

/** Synchronous speed n = 120 f / P in rpm. */
export const syncRpm = (hz: number, poles = 4): number => (120 * hz) / poles;

/**
 * Control terminals of VFD1. FWD / REV / RST are 24 V digital inputs that sink into COM (ON above
 * 15 V, OFF below 5 V), AI1 is a high-impedance 0–10 V input against ACM, 10V is the reference for
 * a potentiometer and TA–TC the fault relay contact.
 */
export class VfdIo extends Device {
  readonly kind = 'vfd1-io';
  readonly terminals = ['FWD', 'REV', 'RST', 'COM', '10V', 'AI1', 'ACM', 'TA', 'TC'] as const;
  readonly referenceTerminal = 'COM';
  private inputs = [false, false, false];
  private ai = 0;
  private com = 0;

  get fwd(): boolean { return this.inputs[0]; }
  get rev(): boolean { return this.inputs[1]; }
  get rst(): boolean { return this.inputs[2]; }
  /** Voltage on AI1 relative to ACM. */
  get volts(): number { return this.ai; }
  /** Voltage FWD–COM. */
  get fwdVolts(): number { return this.com; }

  protected stateKeys(): readonly string[] { return ['inputs']; }

  stamp(s: Stamper): void {
    for (const t of ['FWD', 'REV', 'RST']) s.resistor(t, 'COM', 4700);
    s.source('10V', 'ACM', 10, 10);
    s.resistor('AI1', 'ACM', 100e3);
    // Leakage between the two commons: gives the floating analog circuit a potential, so that the
    // bench colours ACM as 0 V. Far too weak to replace a missing signal wire.
    s.resistor('ACM', 'COM', 1e6);
  }

  settle(sol: Solution): void {
    ['FWD', 'REV', 'RST'].forEach((t, i) => {
      this.inputs[i] = hysteresis(this.inputs[i], this.v(sol, t, 'COM'), 15, 5);
    });
    this.com = this.v(sol, 'FWD', 'COM');
    this.ai = this.v(sol, 'AI1', 'ACM');
  }
}

export interface StopResult { ok: boolean; seconds: number; peakBus: number; fault: string | null }

/**
 * Watches a drive and judges every stop that starts at (nearly) full speed: how long the ramp to
 * 0 Hz took, how high the DC bus rose, and whether the drive tripped on the way.
 */
export class StopMonitor {
  results: StopResult[] = [];
  private stopping = false;
  private t = 0;
  private peak = 0;
  private lastRun = false;
  constructor(readonly fromHz = 59) {}

  get active(): boolean { return this.stopping; }
  get last(): StopResult | undefined { return this.results[this.results.length - 1]; }

  /** `run` is the present run command, `prevHz` the output frequency before this step. */
  step(run: boolean, prevHz: number, s: VfdState, dt: number): void {
    if (this.lastRun && !run && prevHz >= this.fromHz) { this.stopping = true; this.t = 0; this.peak = 0; }
    this.lastRun = run;
    if (!this.stopping) return;
    this.t += dt;
    this.peak = Math.max(this.peak, s.dcBusVolts);
    if (s.fault) this.finish(s.fault);
    else if (run) this.stopping = false;                      // restarted on the way down: no verdict
    else if (s.status === 'ready') this.finish(null);
  }

  private finish(fault: string | null): void {
    this.stopping = false;
    this.results.push({ ok: !fault, seconds: this.t, peakBus: this.peak, fault });
  }
}

// ---- demonstration register map (every maker has its own)

export const REG = { control: 0x2000, reference: 0x2001, status: 0x2100, output: 0x2101 } as const;
export const CW = { run: 1, reverse: 2, reset: 4 } as const;
export const SW = { running: 1, reverse: 2, atSpeed: 4, fault: 8 } as const;

/** Control word + reference register (0.01 Hz per count) → the drive's fieldbus inputs. */
export function decodeCommand(control: number, reference: number): Partial<VfdInputs> {
  return {
    fieldbusRun: !!(control & CW.run),
    fieldbusReverse: !!(control & CW.reverse),
    reset: !!(control & CW.reset),
    fieldbusRef: reference / 100,
  };
}

export function encodeStatus(s: VfdState): { status: number; output: number } {
  const on = Math.abs(s.outputHz) > 0;
  return {
    status: (on ? SW.running : 0) | (s.outputHz < 0 ? SW.reverse : 0)
      | (s.status === 'running' ? SW.atSpeed : 0) | (s.fault ? SW.fault : 0),
    output: Math.round(Math.abs(s.outputHz) * 100),
  };
}

export const hex4 = (v: number): string => `0x${v.toString(16).toUpperCase().padStart(4, '0')}`;
