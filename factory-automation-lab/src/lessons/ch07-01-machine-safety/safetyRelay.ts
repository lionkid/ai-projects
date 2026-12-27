/**
 * Teaching model of a safety relay module (dual-channel input, monitored manual reset, feedback
 * loop, two enabling contacts). It shows the principle only: the redundancy INSIDE a real module,
 * its self-tests, its timing (synchronism time, response time) and its approvals are not modelled.
 *
 *   A1 / A2      24 V DC supply
 *   S11–S12      channel 1: S11 feeds +24 V, S12 is closed when it sees that +24 V
 *   S21–S22      channel 2: S21 feeds 0 V, S22 is closed when it is pulled down to that 0 V.
 *                The opposite polarity makes a short between the channels visible as over-current.
 *   S33–S34      reset button and feedback loop in series (closed = +24 V on S34)
 *   13–14, 23–24 enabling contacts (NO)
 *
 * Reset is accepted on the OPEN → CLOSED edge of S33–S34 while both channels are closed, so a
 * bridged or jammed reset button does not start anything. (Real modules differ in the details,
 * e.g. many react to the release of the button.)
 */
import { CONTACT_OHMS, Device, hysteresis, ORDER, type Solution, type Stamper } from '@/sim/electrical';

/** `mismatch`: only one channel opened. `cross-fault`: the test outputs S11 / S21 are shorted. */
export type RelayFault = 'mismatch' | 'cross-fault';

type Later = Parameters<Device['update']>[1];

const FEED_OHMS = 100;
const INPUT_OHMS = 4700;

export class SafetyRelay extends Device {
  readonly kind = 'safety-relay';
  readonly terminals = ['A1', 'A2', 'S11', 'S12', 'S21', 'S22', 'S33', 'S34', '13', '14', '23', '24'] as const;

  private _powered = false;
  private _ch1 = false;
  private _ch2 = false;
  private _loop = false;
  /** Both channels have been closed together since the last time both were open. */
  private _armed = false;
  private _latched = false;
  private _out = false;
  private _fault: RelayFault | null = null;

  get powered(): boolean { return this._powered; }
  get ch1Closed(): boolean { return this._ch1; }
  get ch2Closed(): boolean { return this._ch2; }
  /** S33–S34 is closed right now (button pressed AND feedback contacts closed). */
  get resetLoopClosed(): boolean { return this._loop; }
  /** Enabling contacts closed. */
  get enabled(): boolean { return this._out; }
  /** Locked out: opening both channels together (press the E-stop) clears it once the cause is gone. */
  get fault(): RelayFault | null { return this._fault; }

  protected stateKeys(): readonly string[] { return ['_powered', '_ch1', '_ch2', '_loop', '_armed', '_latched', '_out', '_fault']; }

  stamp(s: Stamper): void {
    s.resistor('A1', 'A2', 480);
    s.resistor('A1', 'S11', FEED_OHMS);
    s.resistor('S12', 'A2', INPUT_OHMS);
    s.resistor('S21', 'A2', FEED_OHMS);
    s.resistor('A1', 'S22', INPUT_OHMS);
    s.resistor('A1', 'S33', FEED_OHMS);
    s.resistor('S34', 'A2', INPUT_OHMS);
    if (this._out) {
      s.resistor('13', '14', CONTACT_OHMS);
      s.resistor('23', '24', CONTACT_OHMS);
    }
  }

  update(sol: Solution, later: Later): boolean {
    this._powered = hysteresis(this._powered, this.v(sol, 'A1', 'A2'), 18, 10);
    // Normal load on a test output is about 5 mA (0.5 V across the feed resistor).
    const crossed = this._powered && (this.v(sol, 'A1', 'S11') > 6 || this.v(sol, 'S21', 'A2') > 6);
    const sees = (prev: boolean, volts: number): boolean => this._powered && hysteresis(prev, volts, 16, 14);
    this._ch1 = !crossed && sees(this._ch1, this.v(sol, 'S12', 'A2'));
    this._ch2 = !crossed && sees(this._ch2, this.v(sol, 'A1', 'S22'));
    const loopBefore = this._loop;
    this._loop = sees(this._loop, this.v(sol, 'S34', 'A2'));

    const both = this._ch1 && this._ch2;
    if (crossed) this._fault = 'cross-fault';
    else if (!this._ch1 && !this._ch2) { this._fault = null; this._armed = false; }
    else if (both) this._armed = true;
    else if (this._armed) this._fault = 'mismatch';

    if (!both || this._fault) this._latched = false;
    else if (this._loop && !loopBefore) this._latched = true;
    if (this._out !== this._latched) later(ORDER.mechanical, () => { this._out = this._latched; });
    return false;
  }
}
