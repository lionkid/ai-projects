/** Pure sizing arithmetic for the 24 V side of a control cabinet (no DOM, unit-tested). */

/** Resistivity of copper in Ω·mm²/m. */
export const RHO_COPPER = 0.0175;
/** IEC 61131-2 limits for a 24 V DC supply: −15 % / +20 %. */
export const SUPPLY_MIN_VOLTS = 20.4;
export const SUPPLY_MAX_VOLTS = 28.8;
/** Design target used in this lesson: keep 10 % in hand at the far end. */
export const TARGET_VOLTS = 21.6;

/** The 24 V branches of the demo plant's cabinet (typical currents). */
export const BRANCHES = [
  { id: 'PLC', fuse: 'F1', name: 'PLC1 與 I/O', amps: 0.5 },
  { id: 'SEN', fuse: 'F2', name: '感測器', amps: 0.3 },
  { id: 'Y', fuse: 'F3', name: '電磁閥 Y1・Y2', amps: 1.2 },
  { id: 'HMI', fuse: 'F4', name: 'HMI1', amps: 0.6 },
  { id: 'H', fuse: 'F5', name: '指示燈 H1・H2', amps: 0.4 },
] as const;

export function totalAmps(amps: readonly number[]): number {
  return Math.round(amps.reduce((a, b) => a + b, 0) * 1000) / 1000;
}

/** Load current as a fraction of the supply's rated current. */
export function loadFactor(amps: number, ratedAmps: number): number {
  return amps / ratedAmps;
}

/** A supply is sized properly when the continuous load stays at or below 80 % of its rating. */
export function sizedWithMargin(amps: number, ratedAmps: number, maxFactor = 0.8): boolean {
  return loadFactor(amps, ratedAmps) <= maxFactor + 1e-9;
}

/** Voltage lost in a two-conductor cable: the current flows out and back, hence 2 × length. */
export function voltageDrop(lengthM: number, amps: number, areaMm2: number): number {
  return (2 * lengthM * amps * RHO_COPPER) / areaMm2;
}

/** Smallest cross-section (mm²) that keeps the drop within `maxDrop` volts. */
export function minArea(lengthM: number, amps: number, maxDrop: number): number {
  return (2 * lengthM * amps * RHO_COPPER) / maxDrop;
}

/**
 * Can a current-limited supply blow a branch fuse on a dead short? The fuse needs
 * `blowFactor` × its rating; the supply delivers at most `limitFactor` × its rating.
 */
export function supplyCanBlow(fuseAmps: number, supplyAmps: number, blowFactor = 1.5, limitFactor = 1.05): boolean {
  return fuseAmps * blowFactor < supplyAmps * limitFactor;
}

/**
 * A round of judgements with a limited number of mistakes. One mistake too many clears the
 * round, so a set of right answers cannot be collected by trying everything.
 */
export class StrikeRound {
  readonly solved = new Set<string>();
  strikes = 0;

  constructor(readonly maxStrikes = 2) {}

  /** Records an answer. `'restart'` means the round was cleared by this mistake. */
  answer(id: string, right: boolean): 'right' | 'wrong' | 'restart' {
    if (right) { this.solved.add(id); return 'right'; }
    this.strikes++;
    if (this.strikes <= this.maxStrikes) return 'wrong';
    this.clear();
    return 'restart';
  }

  clear(): void { this.solved.clear(); this.strikes = 0; }
}

export function shuffled<T>(items: readonly T[], random: () => number = Math.random): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
