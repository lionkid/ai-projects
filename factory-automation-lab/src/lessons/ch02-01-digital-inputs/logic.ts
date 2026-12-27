/** DOM-free helpers of this lesson: input thresholds, the demo program of step 5, leakage arithmetic. */

/** IEC 61131-2 Type 1 digital input, 24 V DC: guaranteed ON from 15 V, guaranteed OFF up to 5 V. */
export const TYPE1 = { onVolts: 15, offVolts: 5 } as const;

export type InputZone = 'on' | 'off' | 'undefined';

/** Where an input voltage lies for a Type 1 input; between the two thresholds the state is not defined. */
export function type1Zone(volts: number): InputZone {
  if (volts >= TYPE1.onVolts) return 'on';
  if (volts <= TYPE1.offVolts) return 'off';
  return 'undefined';
}

/**
 * The start/stop program of step 5: Run := (Start OR Run) AND StopCircuitOk.
 * The stop circuit is wired with an NC contact, so "ok" is a closed loop (input ON); stop wins over start.
 */
export function runLatch(run: boolean, start: boolean, stopCircuitOk: boolean): boolean {
  return (start || run) && stopCircuitOk;
}

/**
 * Voltage that a series leakage path leaves across an input: a plain divider,
 * supply · Rin / (Rleak + Rin). This is what an "off" two-wire sensor does to a DI.
 */
export function leakageVolts(supplyVolts: number, leakOhms: number, inputOhms: number): number {
  return (supplyVolts * inputOhms) / (leakOhms + inputOhms);
}
