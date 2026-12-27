import { describe, expect, it } from 'vitest';
import {
  analyze, BusPoller, checkDaisyChain, CLEAN_ROUNDS_NEEDED, initialInstall, installOk, polarityConsistent,
  DEMO_BITS, lineEnds, noiseDemo, ruleOfThumbLengthM, wireNet, type Install, type NodeId, type WireLike,
} from './logic';

const chain = (order: string[], nets = ['A', 'B', 'GND']): WireLike[] =>
  nets.flatMap((n) => order.slice(1).map((d, i) => ({ a: `${order[i]}.${n}`, b: `${d}.${n}` })));
const GOOD = chain(['GW1', 'TC1', 'PM1', 'VFD1']);

describe('daisy-chain wiring check', () => {
  it('accepts a chain, in any device order and with wires drawn in either direction', () => {
    expect(checkDaisyChain(GOOD).ok).toBe(true);
    expect(checkDaisyChain(chain(['TC1', 'GW1', 'VFD1', 'PM1'])).ok).toBe(true);
    expect(checkDaisyChain(GOOD.map((w) => ({ a: w.b, b: w.a }))).ok).toBe(true);
  });
  it('rejects unfinished wiring', () => {
    expect(checkDaisyChain([]).ok).toBe(false);
    expect(checkDaisyChain(GOOD.slice(0, 8)).ok).toBe(false);
    expect(checkDaisyChain(chain(['GW1', 'TC1', 'PM1', 'VFD1'], ['A', 'B'])).ok).toBe(false); // no signal common
    const r = checkDaisyChain(chain(['GW1', 'TC1', 'PM1']));
    expect(r.nets.A.ok).toBe(false);
    expect(r.nets.A.problem).toContain('VFD1');
  });
  it('rejects a star: every slave wired back to the gateway', () => {
    const star = ['A', 'B', 'GND'].flatMap((n) => ['TC1', 'PM1', 'VFD1'].map((d) => ({ a: `GW1.${n}`, b: `${d}.${n}` })));
    const r = checkDaisyChain(star);
    expect(r.ok).toBe(false);
    expect(r.nets.A.problem).toContain('分岔');
    expect(r.nets.A.problem).toContain('GW1');
  });
  it('rejects a ring', () => {
    const ring = [...GOOD, { a: 'VFD1.A', b: 'GW1.A' }, { a: 'VFD1.B', b: 'GW1.B' }, { a: 'VFD1.GND', b: 'GW1.GND' }];
    const r = checkDaisyChain(ring);
    expect(r.ok).toBe(false);
    expect(r.nets.B.problem).toContain('一圈');
  });
  it('rejects mixed conductors and conductors that take different routes', () => {
    const mixed = [...GOOD.filter((w) => !(w.a === 'TC1.A' && w.b === 'PM1.A')), { a: 'TC1.A', b: 'PM1.B' }];
    expect(checkDaisyChain(mixed).ok).toBe(false);
    expect(checkDaisyChain(mixed).mixed).toHaveLength(1);
    expect(wireNet({ a: 'TC1.A', b: 'PM1.B' })).toBeNull();
    expect(wireNet({ a: 'TC1.GND', b: 'PM1.GND' })).toBe('GND');
    const otherRoute = [...chain(['GW1', 'TC1', 'PM1', 'VFD1'], ['A', 'B']), ...chain(['GW1', 'PM1', 'TC1', 'VFD1'], ['GND'])];
    const r = checkDaisyChain(otherRoute);
    expect(r.nets.GND.ok).toBe(true);
    expect(r.samePath).toBe(false);
    expect(r.ok).toBe(false);
  });
  it('a doubled wire does not count as a branch', () => {
    expect(checkDaisyChain([...GOOD, { a: 'TC1.A', b: 'GW1.A' }]).ok).toBe(true);
  });
});

const set = (inst: Install, field: 'swapped' | 'termination' | 'bias', ids: NodeId[], value = true): Install =>
  ({ ...inst, [field]: { ...inst[field], ...Object.fromEntries(ids.map((id) => [id, value])) } });
const poll = (inst: Install, rounds: number, seed = 11): BusPoller => { const p = new BusPoller(inst, seed); for (let i = 0; i < rounds; i++) p.round(); return p; };
const everStable = (inst: Install, rounds: number): boolean => {
  const p = new BusPoller(inst, 5);
  for (let i = 0; i < rounds; i++) { p.round(); if (p.stable) return true; }
  return false;
};

describe('polarity step', () => {
  const start = initialInstall('polarity');
  it('starts with PM1 dead and the others fine, although nothing looks swapped', () => {
    expect(Object.values(start.swapped).some(Boolean)).toBe(false);
    expect(installOk('polarity', start)).toBe(false);
    const p = poll(start, 30);
    expect(p.stats.PM1).toMatchObject({ ok: 0, timeout: 30 });
    expect(p.stats.TC1.ok).toBe(30);
    expect(p.stats.VFD1.ok).toBe(30);
    expect(p.cleanStreak).toBe(0);
  });
  it('swapping the wires at PM1 fixes it', () => {
    const fixed = set(start, 'swapped', ['PM1']);
    expect(installOk('polarity', fixed)).toBe(true);
    expect(poll(fixed, CLEAN_ROUNDS_NEEDED).stable).toBe(true);
  });
  it('swapping at the gateway kills the other two instead', () => {
    const wrong = set(start, 'swapped', ['GW1']);
    expect(polarityConsistent(wrong)).toBe(false);
    const p = poll(wrong, 20);
    expect(p.stats.TC1.ok).toBe(0);
    expect(p.stats.VFD1.ok).toBe(0);
    expect(p.stats.PM1.ok).toBe(20);
  });
  it('swapping all the others is electrically the same fix', () => {
    const all = set(start, 'swapped', ['GW1', 'TC1', 'VFD1']);
    expect(installOk('polarity', all)).toBe(true);
    expect(analyze(all).issues).toHaveLength(0);
    expect(poll(all, CLEAN_ROUNDS_NEEDED).stable).toBe(true);
  });
});

describe('termination step', () => {
  const start = initialInstall('termination');
  it('fast and unterminated: reflections cause real failures', () => {
    expect(start).toMatchObject({ lengthM: 100, baud: 921600 });
    expect(analyze(start).issues.map((i) => i.code)).toContain('no-termination');
    expect(installOk('termination', start)).toBe(false);
    expect(everStable(start, 300)).toBe(false);
    const p = poll(start, 100);
    expect(p.stats.VFD1.timeout + p.stats.VFD1.error).toBeGreaterThan(50);
  });
  it('the same unterminated cable works at 19200 bit/s, but is still not a correct installation', () => {
    const slow = { ...start, baud: 19200 };
    expect(poll(slow, 100).cleanStreak).toBe(100);
    expect(installOk('termination', slow)).toBe(false);
  });
  it('terminators at both ends only', () => {
    const ends = set(start, 'termination', ['GW1', 'VFD1']);
    expect(installOk('termination', ends)).toBe(true);
    expect(poll(ends, 100).cleanStreak).toBe(100);
    expect(installOk('termination', set(start, 'termination', ['GW1']))).toBe(false);
    expect(installOk('termination', set(start, 'termination', ['TC1', 'PM1']))).toBe(false);
    expect(installOk('termination', set(start, 'termination', ['GW1', 'PM1', 'VFD1']))).toBe(false);
  });
  it('one terminator at the wrong end makes it worse than none', () => {
    expect(poll(set(start, 'termination', ['GW1']), 50).stats.TC1.ok).toBe(0);
  });
  it('too many terminators pull the idle voltage into the undefined band, at any baud rate', () => {
    const three = { ...set(start, 'termination', ['GW1', 'PM1', 'VFD1']), baud: 19200 };
    const four = { ...set(start, 'termination', ['GW1', 'TC1', 'PM1', 'VFD1']), baud: 19200 };
    expect(analyze(three).idleVoltage).toBeCloseTo(0.171, 2);
    expect(analyze(four).idleVoltage).toBeCloseTo(0.130, 2);
    expect(analyze(four).issues.map((i) => i.code)).toEqual(expect.arrayContaining(['over-terminated', 'idle-undefined']));
    const p = poll(four, 200);
    const failures = ['TC1', 'PM1', 'VFD1'].reduce((n, id) => n + p.stats[id].timeout + p.stats[id].error, 0);
    expect(failures).toBeGreaterThan(10); // sporadic, not dead
    expect(failures).toBeLessThan(300);
  });
});

describe('bias step', () => {
  const start = initialInstall('bias');
  it('without bias the idle line is undefined and frames get lost now and then', () => {
    expect(analyze(start).idleVoltage).toBeCloseTo(0, 3);
    expect(installOk('bias', start)).toBe(false);
    const p = poll(start, 100);
    expect(p.stats.TC1.ok).toBeGreaterThan(30);
    expect(p.stats.TC1.ok).toBeLessThan(95);
  });
  it('weak resistors are not enough against two terminators', () => {
    const weak = set(start, 'bias', ['GW1']);
    expect(weak.biasOhm).toBe(4700);
    expect(analyze(weak).idleVoltage).toBeLessThan(0.05);
    expect(installOk('bias', weak)).toBe(false);
    const k1 = { ...weak, biasOhm: 1000 };
    expect(analyze(k1).idleVoltage).toBeGreaterThan(0.12);
    expect(analyze(k1).idleVoltage).toBeLessThan(0.2);
    expect(installOk('bias', k1)).toBe(false);
  });
  it('560 ohm at one place holds the line above 200 mV', () => {
    const ok = { ...set(start, 'bias', ['GW1']), biasOhm: 560 };
    expect(analyze(ok).idleVoltage).toBeCloseTo(0.252, 2);
    expect(installOk('bias', ok)).toBe(true);
    expect(poll(ok, 100).cleanStreak).toBe(100);
    expect(installOk('bias', { ...set(start, 'bias', ['PM1']), biasOhm: 560 })).toBe(true); // any one place
  });
  it('bias at several places is flagged', () => {
    const two = { ...set(start, 'bias', ['GW1', 'TC1']), biasOhm: 560 };
    expect(analyze(two).issues.map((i) => i.code)).toContain('multiple-bias');
    expect(installOk('bias', two)).toBe(false);
    expect(installOk('bias', { ...set(start, 'bias', ['GW1', 'TC1']), biasOhm: 1000 })).toBe(false);
  });
});

describe('distance step', () => {
  const start = initialInstall('distance');
  it('rule of thumb', () => {
    expect(ruleOfThumbLengthM(9600)).toBe(1200);
    expect(ruleOfThumbLengthM(57600)).toBe(1200); // 1736 m by the product, capped
    expect(ruleOfThumbLengthM(115200)).toBeCloseTo(868, 0);
  });
  it('at 900 m the highest baud rate inside the rule is 57600', () => {
    expect(start).toMatchObject({ lengthM: 900, baud: 9600 });
    const ok = [9600, 19200, 38400, 57600, 115200, 230400, 460800].filter((baud) => installOk('distance', { ...start, baud }));
    expect(ok).toEqual([57600]);
    expect(analyze({ ...start, baud: 115200 }).issues.map((i) => `${i.severity}:${i.code}`)).toEqual(['warn:too-long-for-baud']);
  });
  it('115200 still talks at 900 m (no margin), 460800 does not', () => {
    expect(poll({ ...start, baud: 115200 }, 50).cleanStreak).toBe(50);
    expect(everStable({ ...start, baud: 460800 }, 200)).toBe(false);
  });
  it('another length does not count for the task', () => {
    expect(installOk('distance', { ...start, lengthM: 850, baud: 115200 })).toBe(false);
  });
});

describe('step 1 comparison', () => {
  it('noise breaks the single-ended line but cancels on the pair', () => {
    expect(noiseDemo(0).singleBits).toEqual(DEMO_BITS);
    expect(noiseDemo(1.5).singleBits).toEqual(DEMO_BITS);
    expect(noiseDemo(6).singleBits).not.toEqual(DEMO_BITS);
    for (let v = 0; v <= 6; v += 0.5) expect(noiseDemo(v).diffBits).toEqual(DEMO_BITS);
  });
  it('stays inside the common-mode range of an RS-485 receiver (-7 to +12 V)', () => {
    const d = noiseDemo(6);
    expect(Math.min(...d.a, ...d.b)).toBeGreaterThan(-7);
    expect(Math.max(...d.a, ...d.b)).toBeLessThan(12);
  });
});

it('finds the two ends of a line', () => {
  expect(lineEnds(checkDaisyChain(GOOD).nets.A.links).sort()).toEqual(['GW1', 'VFD1']);
});
