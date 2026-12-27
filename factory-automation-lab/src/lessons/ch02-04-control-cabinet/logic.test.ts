import { describe, expect, it } from 'vitest';
import { Circuit, Fuse, Load, PowerSupply, TerminalBlock, wireOhms } from '@/sim/electrical';
import { BRANCHES, StrikeRound, minArea, shuffled, sizedWithMargin, supplyCanBlow, totalAmps, voltageDrop, loadFactor } from './logic';

describe('24 V supply sizing', () => {
  it('adds up the branch currents of the demo cabinet', () => {
    expect(totalAmps(BRANCHES.map((b) => b.amps))).toBe(3);
  });

  it('applies the 80 % rule', () => {
    expect(sizedWithMargin(3, 2.5)).toBe(false);   // overloaded
    expect(sizedWithMargin(3, 3)).toBe(false);     // runs, but with no margin at all
    expect(sizedWithMargin(3, 5)).toBe(true);
    expect(loadFactor(3, 5)).toBeCloseTo(0.6, 9);
    expect(sizedWithMargin(4, 5)).toBe(true);      // exactly 80 %
  });
});

describe('voltage drop', () => {
  it('reproduces the worked example: 60 m, 2 A', () => {
    expect(voltageDrop(60, 2, 0.75)).toBeCloseTo(5.6, 6);    // 18.4 V left: too low
    expect(voltageDrop(60, 2, 2.5)).toBeCloseTo(1.68, 6);    // 22.3 V left: fine
    expect(24 - voltageDrop(60, 2, 1.5)).toBeCloseTo(21.2, 6);
    expect(minArea(60, 2, 2.4)).toBeCloseTo(1.75, 6);        // next standard size up is 2.5 mm²
  });

  it('agrees with the circuit solver', () => {
    const run = (area: number): number => {
      const c = new Circuit();
      c.addDevice(new PowerSupply('G1', { internalOhms: 0.001 }));
      const x = c.addDevice(new Load('X2', { amps: 2, minVolts: 20.4 }));
      c.connect('G1.L+', 'X2.+', { ohms: wireOhms(60, area) });
      c.connect('X2.-', 'G1.M', { ohms: wireOhms(60, area) });
      c.solve();
      return x.volts;
    };
    expect(run(0.75)).toBeCloseTo(24 - voltageDrop(60, 2, 0.75), 1);
    expect(run(2.5)).toBeCloseTo(24 - voltageDrop(60, 2, 2.5), 1);
  });
});

describe('branch protection', () => {
  it('knows which fuses a current-limited supply can blow', () => {
    expect(supplyCanBlow(2, 5)).toBe(true);     // 3 A needed, 5.25 A available
    expect(supplyCanBlow(4, 5)).toBe(false);    // 6 A needed: the supply folds back first
    expect(supplyCanBlow(6, 10)).toBe(true);
    expect(supplyCanBlow(2, 2.5)).toBe(false);
  });

  it('matches the circuit solver: a short on one branch', () => {
    const run = (supplyAmps: number, fuseAmps: number | null): { tripped: boolean; blown: boolean; plcOn: boolean } => {
      const c = new Circuit();
      const g = c.addDevice(new PowerSupply('G1', { maxAmps: supplyAmps, internalOhms: 0.001 }));
      c.addDevice(new TerminalBlock('XP', { ways: 3 }));
      c.addDevice(new TerminalBlock('XM', { ways: 3 }));
      c.connect('G1.L+', 'XP.1');
      c.connect('XM.1', 'G1.M');
      const plc = c.addDevice(new Load('PLC', { ohms: 48 }));
      const f1 = c.addDevice(new Fuse('F1', { ratedAmps: fuseAmps ?? 1000 }));
      const f3 = c.addDevice(new Fuse('F3', { ratedAmps: fuseAmps ?? 1000 }));
      c.addDevice(new Load('Y', { ohms: 0.02 }));               // the shorted branch
      c.connect('XP.2', 'F1.1'); c.connect('F1.2', 'PLC.+'); c.connect('PLC.-', 'XM.2');
      c.connect('XP.3', 'F3.1'); c.connect('F3.2', 'Y.+'); c.connect('Y.-', 'XM.3');
      c.solve();
      return { tripped: g.tripped, blown: f3.blown && !f1.blown, plcOn: plc.active };
    };
    expect(run(5, null)).toEqual({ tripped: true, blown: false, plcOn: false });   // everything goes dark
    expect(run(5, 2)).toEqual({ tripped: false, blown: true, plcOn: true });       // selective
    expect(run(5, 4)).toEqual({ tripped: true, blown: false, plcOn: false });      // fuse too big for this supply
    expect(run(10, 4)).toEqual({ tripped: false, blown: true, plcOn: true });
  });
});

describe('the distribution bench (constant-current branches, as in the scene)', () => {
  const run = (supplyAmps: number, fuseAmps: number | null, shorted: boolean) => {
    const c = new Circuit();
    const g = c.addDevice(new PowerSupply('G1', { maxAmps: supplyAmps }));
    c.addDevice(new TerminalBlock('XP', { ways: 6 }));
    c.addDevice(new TerminalBlock('XM', { ways: 6 }));
    c.connect('G1.L+', 'XP.1');
    c.connect('XM.1', 'G1.M');
    const rows = BRANCHES.map((b, i) => {
      const fuse = c.addDevice(new Fuse(b.fuse, { ratedAmps: b.id === 'Y' && fuseAmps ? fuseAmps : 1000 }));
      const load = c.addDevice(new Load(b.id, { amps: b.amps, minVolts: 20.4 }));
      c.connect(`XP.${i + 2}`, `${b.fuse}.1`);
      c.connect(`${b.fuse}.2`, `${b.id}.+`);
      c.connect(`${b.id}.-`, `XM.${i + 2}`);
      return { id: b.id, fuse, load };
    });
    c.solve();
    const y = rows.find((r) => r.id === 'Y')!;
    if (shorted) { y.load.constantAmps = null; y.load.ohms = 0.02; c.solve(); }
    return { tripped: g.tripped, blown: rows.filter((r) => r.fuse.blown).map((r) => r.id), active: rows.filter((r) => r.load.active).length };
  };

  it('needs a supply above 3 A for all five branches', () => {
    expect(run(2.5, null, false).tripped).toBe(true);
    expect(run(5, null, false)).toEqual({ tripped: false, blown: [], active: 5 });
    expect(run(5, 2, false)).toEqual({ tripped: false, blown: [], active: 5 });
  });

  it('is selective only with a fuse the supply can blow', () => {
    expect(run(5, null, true)).toEqual({ tripped: true, blown: [], active: 0 });
    expect(run(5, 2, true)).toEqual({ tripped: false, blown: ['Y'], active: 4 });
    expect(run(5, 4, true).tripped).toBe(true);
    expect(run(10, 4, true)).toEqual({ tripped: false, blown: ['Y'], active: 4 });
  });
});

describe('judgement rounds', () => {
  it('clears everything on the third mistake', () => {
    const r = new StrikeRound(2);
    expect(r.answer('a', true)).toBe('right');
    expect(r.answer('b', false)).toBe('wrong');
    expect(r.answer('b', false)).toBe('wrong');
    expect(r.solved.size).toBe(1);
    expect(r.answer('b', false)).toBe('restart');
    expect(r.solved.size).toBe(0);
    expect(r.strikes).toBe(0);
  });

  it('shuffles without losing items', () => {
    expect(shuffled([1, 2, 3, 4], () => 0).sort()).toEqual([1, 2, 3, 4]);
  });
});
