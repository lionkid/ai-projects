/** Small seeded pseudo-random generator (mulberry32) so simulations and tests are reproducible. */
export interface Rng {
  /** Uniform in [0, 1). */
  next(): number;
  /** Uniform in [min, max). */
  range(min: number, max: number): number;
  /** Integer in [min, max] inclusive. */
  int(min: number, max: number): number;
  /** True with probability p. */
  chance(p: number): boolean;
  /** Approximately normal (mean 0, sd 1) via the sum of uniforms. */
  normal(): number;
  pick<T>(items: readonly T[]): T;
}

export function createRng(seed = 1): Rng {
  let a = seed >>> 0;
  const next = (): number => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    range: (min, max) => min + (max - min) * next(),
    int: (min, max) => Math.floor(min + (max - min + 1) * next()),
    chance: (p) => next() < p,
    normal: () => { let s = 0; for (let i = 0; i < 6; i++) s += next(); return (s - 3) * Math.SQRT2; },
    pick: (items) => items[Math.floor(next() * items.length)],
  };
}
