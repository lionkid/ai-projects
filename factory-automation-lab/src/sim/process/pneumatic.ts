/**
 * Pneumatic cylinder with its directional valve and two end-position (reed) switches.
 *
 * Simplifications: the piston moves at constant speed (as with meter-out flow controls), there is
 * no cushioning, no load dependence and no drift when the air is cut. The end switches are ideal.
 */
import { clamp } from './dynamics';

export interface CylinderOptions {
  /** Time for a full extend stroke in seconds. Default 0.5. */
  extendS?: number;
  /** Time for a full retract stroke in seconds. Defaults to `extendS`. */
  retractS?: number;
  /** Initial position, 0 = retracted … 1 = extended. Default 0. */
  position?: number;
  /**
   * Valve type. `'single'` (default): 5/2 single-solenoid, spring return — the cylinder extends
   * while the command is on and retracts by itself when it drops. `'double'`: 5/2 double-solenoid
   * (bistable) — a pulse on `extend` or `retract` is remembered.
   */
  valve?: 'single' | 'double';
  /**
   * Part of the stroke over which an end switch responds. Default 0.02 (2 % — a typical reed
   * switch on a short cylinder, not a standardised figure).
   */
  switchWindow?: number;
}

/** `true`/`false` for a single-solenoid valve; one flag per coil for a double-solenoid valve. */
export type CylinderCommand = boolean | { extend?: boolean; retract?: boolean };

/**
 * ```ts
 * const cyl = new Cylinder({ extendS: 0.4 });
 * cyl.step(plcOutput, dt);          // every tick
 * inputs.extended = cyl.extended;   // reed switch at the front end
 * inputs.retracted = cyl.retracted; // reed switch at the rear end
 * ```
 */
export class Cylinder {
  extendS: number;
  retractS: number;
  readonly valve: 'single' | 'double';
  switchWindow: number;
  /** 0 = fully retracted … 1 = fully extended. */
  position: number;
  /**
   * Fault injection: a stuck cylinder (jammed load, no air, seized rod) stays where it is, so the
   * end switch the sequence is waiting for never comes.
   */
  stuck = false;
  /** Direction the valve currently connects: +1 extend, −1 retract. */
  private dir: 1 | -1 = -1;
  private wasMoving = false;

  constructor(o: CylinderOptions = {}) {
    this.extendS = o.extendS ?? 0.5;
    this.retractS = o.retractS ?? this.extendS;
    this.valve = o.valve ?? 'single';
    this.switchWindow = o.switchWindow ?? 0.02;
    this.position = clamp(o.position ?? 0, 0, 1);
    this.dir = this.position > 0.5 ? 1 : -1;
  }

  /** Reed switch at the front end. */
  get extended(): boolean { return this.position >= 1 - this.switchWindow; }
  /** Reed switch at the rear end. */
  get retracted(): boolean { return this.position <= this.switchWindow; }
  /** True while the piston travelled during the last step. */
  get moving(): boolean { return this.wasMoving; }
  /** True while the valve is switched to "extend". */
  get extending(): boolean { return this.dir > 0; }

  /** Apply a valve command without advancing time. */
  command(cmd: CylinderCommand): void {
    if (typeof cmd === 'boolean') {
      if (this.valve === 'single') this.dir = cmd ? 1 : -1;
      else if (cmd) this.dir = 1;      // a lone boolean on a bistable valve only pulses "extend"
      return;
    }
    const ext = !!cmd.extend, ret = !!cmd.retract;
    if (this.valve === 'single') this.dir = ext && !ret ? 1 : -1;
    else if (ext && !ret) this.dir = 1;
    else if (ret && !ext) this.dir = -1;  // both or neither coil: the spool keeps its position
  }

  /**
   * Seconds until the piston reaches the end it is heading for with the present valve position
   * (0 when it is already there, Infinity when it is stuck).
   */
  timeToEnd(): number {
    const remaining = this.dir > 0 ? 1 - this.position : this.position;
    if (remaining <= 0) return 0;
    if (this.stuck) return Infinity;
    return remaining * Math.max(0, this.dir > 0 ? this.extendS : this.retractS);
  }

  /** Apply `cmd`, then move for `dt` seconds. Returns the new position. */
  step(cmd: CylinderCommand, dt: number): number {
    this.command(cmd);
    return this.advance(dt);
  }

  /** Move for `dt` seconds with the valve as it is. Returns the new position. */
  advance(dt: number): number {
    const before = this.position;
    if (!this.stuck && dt > 0) {
      const stroke = this.dir > 0 ? this.extendS : this.retractS;
      const travel = stroke > 0 ? dt / stroke : 1;
      this.position = clamp(this.position + this.dir * travel, 0, 1);
      // Land exactly on the end stop when rounding leaves a hair's breadth.
      if (this.position > 1 - 1e-12) this.position = 1;
      else if (this.position < 1e-12) this.position = 0;
    }
    this.wasMoving = this.position !== before;
    return this.position;
  }
}
