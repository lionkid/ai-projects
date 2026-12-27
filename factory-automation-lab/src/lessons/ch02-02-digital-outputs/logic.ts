/** Lesson-local models: coil turn-off transient, contactor feedback check, a contactor that can jam. */
import { Contactor } from '@/sim/electrical';

/** Current of a load from its rating (A). */
export const loadAmps = (watts: number, volts: number): number => watts / volts;

export interface CoilModel {
  /** Winding resistance (Ω) and inductance (H). */
  ohms: number;
  henry: number;
  /** Equivalent resistance of the path left for the current when the output switches off without a diode (Ω). */
  offOhms: number;
  /** Forward drop of the free-wheeling diode (V). */
  diodeVolts: number;
}

/** The relay coil of the bench (650 Ω) with an assumed inductance and an assumed off-state path. */
export const K1_COIL: CoilModel = { ohms: 650, henry: 0.5, offOhms: 10_000, diodeVolts: 0.7 };

export interface CoilSample { amps: number; volts: number }

/**
 * Coil current and coil voltage (A1 to A2) `t` seconds after the output switched off; `i0` is the
 * current just before. The current cannot jump, so it keeps flowing in the same direction:
 * - without a diode through `offOhms`: a fast exponential, the coil voltage starts at −i0·offOhms;
 * - with a diode: L·di/dt = −R·i − Vd until the current reaches zero, the voltage stays at −Vd.
 */
export function coilTurnOff(m: CoilModel, i0: number, t: number, withDiode: boolean): CoilSample {
  if (withDiode) {
    const k = m.diodeVolts / m.ohms;
    const amps = (i0 + k) * Math.exp((-t * m.ohms) / m.henry) - k;
    return amps > 0 ? { amps, volts: -m.diodeVolts } : { amps: 0, volts: 0 };
  }
  const amps = i0 * Math.exp((-t * (m.ohms + m.offOhms)) / m.henry);
  return { amps, volts: -amps * m.offOhms };
}

/** Time until the coil current has fallen to `fraction` of `i0` (s): the electrical part of the release time. */
export function decayTime(m: CoilModel, i0: number, fraction: number, withDiode: boolean): number {
  if (withDiode) {
    const k = m.diodeVolts / m.ohms;
    return (m.henry / m.ohms) * Math.log((i0 + k) / (fraction * i0 + k));
  }
  return (m.henry / (m.ohms + m.offOhms)) * Math.log(1 / fraction);
}

export type FeedbackState = 'stopped' | 'running' | 'no-feedback' | 'still-closed';

/** What a PLC program concludes from its command and the contactor's auxiliary contact (after the monitoring time). */
export function feedbackState(command: boolean, feedback: boolean): FeedbackState {
  if (command) return feedback ? 'running' : 'no-feedback';
  return feedback ? 'still-closed' : 'stopped';
}

/** Contactor whose armature can be blocked: the coil gets its current, the contacts do not move. */
export class JammableContactor extends Contactor {
  jammed = false;
  override get mainsClosed(): boolean { return !this.jammed && super.mainsClosed; }
  protected override stateKeys(): readonly string[] { return [...super.stateKeys(), 'jammed']; }
}
