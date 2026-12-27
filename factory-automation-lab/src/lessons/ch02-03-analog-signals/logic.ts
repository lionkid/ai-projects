/** Pure 4–20 mA arithmetic used by the scenes of this lesson (no DOM, unit-tested). */

/** Raw value an analog input reports at 20 mA in this lesson (vendors differ: 27648, 32767, 4095 …). */
export const RAW_FULL = 27648;
/** Resistivity of copper in Ω·mm²/m. */
export const RHO_COPPER = 0.0175;

/** Loop current in mA that a 4–20 mA transmitter sends for a process value (not clamped). */
export function currentForPv(pv: number, lo: number, hi: number): number {
  return 4 + (16 * (pv - lo)) / (hi - lo);
}

/** Process value that a loop current stands for (inverse of `currentForPv`). */
export function pvForCurrent(mA: number, lo: number, hi: number): number {
  return lo + ((mA - 4) / 16) * (hi - lo);
}

/** Raw integer of an input that maps 4 mA → 0 and 20 mA → `rawFull` (linear beyond both ends). */
export function rawForCurrent(mA: number, rawFull = RAW_FULL): number {
  return Math.round(((mA - 4) / 16) * rawFull) + 0; // "+ 0" turns −0 into 0
}

/** PLC scaling block: raw 0…`rawFull` → engineering value `lo`…`hi`. */
export function scaleRaw(raw: number, lo: number, hi: number, rawFull = RAW_FULL): number {
  return lo + (raw / rawFull) * (hi - lo);
}

/** What a loop current means according to NAMUR NE 43. */
export type Ne43State = 'fault-low' | 'undefined-low' | 'under-range' | 'normal' | 'over-range' | 'undefined-high' | 'fault-high';

/**
 * NAMUR NE 43 bands: 3.8–20.5 mA carries measurement information (4–20 mA plus a little under- and
 * over-range), ≤ 3.6 mA and ≥ 21 mA are failure signals, the gaps in between are not defined.
 */
export function ne43State(mA: number): Ne43State {
  if (mA <= 3.6) return 'fault-low';
  if (mA < 3.8) return 'undefined-low';
  if (mA < 4) return 'under-range';
  if (mA <= 20) return 'normal';
  if (mA <= 20.5) return 'over-range';
  if (mA < 21) return 'undefined-high';
  return 'fault-high';
}

/** Resistance of a two-conductor copper cable: the current goes out and comes back (2 × length). */
export function cableLoopOhms(lengthM: number, areaMm2: number): number {
  return (2 * lengthM * RHO_COPPER) / areaMm2;
}

/** Largest total loop resistance that still lets a loop-powered transmitter drive `mA`. */
export function maxLoopOhms(supplyVolts: number, minVolts: number, mA: number): number {
  return (supplyVolts - minVolts) / (mA / 1000);
}

/** Voltage left across the transmitter when `mA` flows through `loopOhms`. */
export function transmitterVolts(supplyVolts: number, loopOhms: number, mA: number): number {
  return supplyVolts - (loopOhms * mA) / 1000;
}

/** Current a loop really carries: the wanted value, or less when the transmitter runs out of voltage. */
export function loopCurrent(targetMa: number, supplyVolts: number, minVolts: number, loopOhms: number): number {
  return Math.min(targetMa, ((supplyVolts - minVolts) / loopOhms) * 1000);
}
