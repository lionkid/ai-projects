/**
 * Worked example of a custom device: the control terminal strip of a small frequency inverter
 * (變頻器控制端子). It is not part of the standard library; lessons may import it from
 * `@/sim/electrical/examples/vfdTerminals` or copy it as a starting point.
 *
 *   24V   +24 V auxiliary supply for the digital inputs (24 V behind 2 Ω)
 *   MI1   digital input "forward", MI2 "reverse". Sink wiring as shipped: an input is ON when
 *         it is connected to DCM (internal 4.7 kΩ pull-up to 24V; ON below 8 V, OFF above 16 V)
 *   DCM   digital common, the 0 V of the auxiliary supply
 *   10V   +10 V reference for a speed potentiometer (10 V behind 10 Ω)
 *   AVI   analog voltage input 0–10 V (100 kΩ to ACM)
 *   ACM   analog common, tied to DCM inside the drive
 *
 * Simplifications: no overload protection of the two auxiliary supplies, no source/sink
 * selector, and the inputs are evaluated in `settle()` because nothing in the circuit depends
 * on them.
 */
import { Device, hysteresis, type Solution, type Stamper } from '../circuit';

export type VfdRun = 'stop' | 'fwd' | 'rev';

export class VfdTerminals extends Device {
  readonly kind = 'vfd-io';
  readonly terminals = ['24V', 'MI1', 'MI2', 'DCM', '10V', 'AVI', 'ACM'] as const;
  /** Lets a circuit without a separate power supply use DCM as its 0 V reference. */
  readonly referenceTerminal = 'DCM';
  /** Mains present: the drive's electronics and auxiliary supplies work. */
  powered = true;
  /** Output frequency at 10 V on AVI. */
  maxHz = 60;
  private inputs = [false, false];
  private avi = 0;

  /** MI1 / MI2 as the drive sees them. */
  input(i: 0 | 1): boolean { return this.inputs[i]; }
  /** Voltage on AVI relative to ACM. */
  get refVolts(): number { return this.avi; }
  /** Frequency reference derived from AVI: 0–10 V → 0–maxHz. */
  get refHz(): number { return this.powered ? this.maxHz * Math.min(1, Math.max(0, this.avi / 10)) : 0; }
  /** Run command: exactly one of MI1 (forward) / MI2 (reverse) must be ON. */
  get run(): VfdRun { return this.inputs[0] === this.inputs[1] ? 'stop' : this.inputs[0] ? 'fwd' : 'rev'; }

  // What scenes and `lab.whatIf()` must save and restore.
  protected stateKeys(): readonly string[] { return ['powered', 'maxHz', 'inputs']; }

  stamp(s: Stamper): void {
    if (this.powered) {
      s.source('24V', 'DCM', 24, 2);
      s.source('10V', 'ACM', 10, 10);
    }
    s.resistor('24V', 'MI1', 4700);
    s.resistor('24V', 'MI2', 4700);
    s.resistor('AVI', 'ACM', 100e3);
    s.resistor('ACM', 'DCM', 0.01);
  }

  settle(sol: Solution): void {
    for (let i = 0; i < 2; i++) {
      // Active low: "how far the input is pulled below 24 V" has to exceed 16 V, and falls out below 8 V.
      const pulledDown = 24 - this.v(sol, `MI${i + 1}`, 'DCM');
      this.inputs[i] = this.powered && hysteresis(this.inputs[i], pulledDown, 16, 8);
    }
    this.avi = this.v(sol, 'AVI', 'ACM');
  }
}
