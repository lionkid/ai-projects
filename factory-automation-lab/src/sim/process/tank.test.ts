import { describe, it, expect } from 'vitest';
import { Tank, BatchTank, LevelSwitch, checkBatch, describeBatchError, type BatchInputs } from './tank';

const DT = 0.05;
function run(tank: { step(dt: number): void }, seconds: number, dt = DT): void {
  const n = Math.round(seconds / dt);
  for (let k = 0; k < n; k++) tank.step(dt);
}

describe('Tank: mass balance', () => {
  it('fills at inflow / area', () => {
    const tank = new Tank({ area: 0.5, height: 2, inlets: [{ id: 'V1', maxFlow: 0.01, opening: 1 }] });
    run(tank, 10);
    expect(tank.volume).toBeCloseTo(0.1, 9);          // 0.01 m³/s × 10 s
    expect(tank.level).toBeCloseTo(0.2, 9);           // 0.1 m³ / 0.5 m²
    expect(tank.fill).toBeCloseTo(0.1, 9);
    expect(tank.capacity).toBe(1);
    expect(tank.inflow).toBe(0.01);
    expect(tank.outflow).toBe(0);
    expect(tank.time).toBeCloseTo(10, 9);
  });

  it('adds up several inlets and treats booleans as fully open / closed', () => {
    const tank = new Tank({ area: 1, height: 3, inlets: [{ id: 'A', maxFlow: 0.02 }, { id: 'PUMP', maxFlow: 0.03 }] });
    tank.setInlet('A', 0.5);
    tank.setInlet('PUMP', true);
    run(tank, 10);
    expect(tank.level).toBeCloseTo(0.4, 9);           // (0.01 + 0.03) × 10 / 1
    expect(tank.inlet('A').flow).toBeCloseTo(0.01, 12);
    tank.setInlet('PUMP', false);
    tank.setInlet('A', 7);                            // openings are limited to 0…1
    run(tank, 10);
    expect(tank.level).toBeCloseTo(0.6, 9);
  });

  it('spills what does not fit and keeps the books straight', () => {
    const tank = new Tank({ area: 0.5, height: 2, inlets: [{ id: 'V1', maxFlow: 0.02, opening: 1 }] });
    run(tank, 40);
    expect(tank.overflow).toBe(false);
    run(tank, 60);                                    // full after 50 s
    expect(tank.level).toBe(2);
    expect(tank.overflow).toBe(true);
    expect(tank.overflowFlow).toBeCloseTo(0.02, 9);
    expect(tank.spilled).toBeCloseTo(1, 6);           // 2 m³ in − 1 m³ capacity
    expect(tank.totalIn - tank.totalOut - tank.spilled).toBeCloseTo(tank.volume, 9);
    tank.setInlet('V1', false);
    tank.step(DT);
    expect(tank.overflow).toBe(false);
    tank.resetTotals();
    expect(tank.spilled).toBe(0);
  });

  it('rejects unknown ids and impossible geometry', () => {
    const tank = new Tank({ area: 1, height: 1 });
    expect(() => tank.setInlet('nope', 1)).toThrow(/unknown inlet/);
    expect(() => tank.switchOn('nope')).toThrow(/unknown level switch/);
    expect(() => new Tank({ area: 0, height: 1 })).toThrow();
  });
});

describe('Tank: gravity outflow', () => {
  const make = (level = 0) => new Tank({
    area: 0.5, height: 2, level,
    inlets: [{ id: 'V1', maxFlow: 0.004, opening: 1 }],
    outlet: { mode: 'gravity', maxFlow: 0.008, opening: 1 },
  });

  it('settles where the outflow equals the inflow: h = H·(q_in / q_max)²', () => {
    const tank = make();
    expect(tank.equilibriumLevel(0.004)).toBeCloseTo(0.5, 12);     // 2 × (0.004/0.008)²
    run(tank, 3000);
    expect(tank.level).toBeCloseTo(0.5, 6);
    expect(tank.outflow).toBeCloseTo(0.004, 8);
    tank.setOutlet(0.8);                                             // 2 × (0.004/0.0064)² = 0.78125
    run(tank, 4000);
    expect(tank.level).toBeCloseTo(0.78125, 5);
    expect(tank.equilibriumLevel(0.004, 0)).toBe(Infinity);
  });

  it('reaches the same equilibrium from above and with a huge time step, never going negative', () => {
    for (const dt of [0.05, 1, 20]) {
      const tank = make(2);
      for (let k = 0; k < 8000 / dt; k++) { tank.step(dt); expect(tank.level).toBeGreaterThanOrEqual(0); }
      expect(tank.level).toBeCloseTo(0.5, 5);
    }
  });

  it('drains like Torricelli: √h falls linearly, a quarter of the level is left at half the emptying time', () => {
    const tank = make(2);
    tank.setInlet('V1', false);
    // Emptying time = 2·A·H / q_max = 2 × 0.5 × 2 / 0.008 = 250 s
    run(tank, 125);
    expect(tank.level).toBeCloseTo(0.5, 2);
    expect(tank.empty).toBe(false);
    run(tank, 119);                                                  // t = 244 s: √h = √2·(1 − 244/250) → h = 1.15 mm
    expect(tank.empty).toBe(false);
    run(tank, 1);                                                    // the 1 mm "empty" threshold is crossed at 244.4 s
    expect(tank.empty).toBe(true);
    run(tank, 10);
    expect(tank.level).toBeLessThan(1e-6);
    expect(tank.totalOut).toBeCloseTo(1, 4);                         // everything that was in went out
  });

  it('takes the valve stroke time into account', () => {
    const tank = new Tank({ area: 1, height: 1, inlets: [{ id: 'CV', maxFlow: 0.1, strokeS: 4 }] });
    tank.setInlet('CV', 1);
    run(tank, 1);
    expect(tank.inlet('CV').opening).toBeCloseTo(0.25, 9);
    expect(tank.inlet('CV').command).toBe(1);
    expect(tank.inflow).toBeCloseTo(0.025, 9);
    run(tank, 3);
    expect(tank.inlet('CV').opening).toBeCloseTo(1, 9);
  });
});

describe('Tank: demand outflow', () => {
  it('delivers the demand until the tank is empty, then only what comes in', () => {
    const tank = new Tank({ area: 0.5, height: 2, level: 1, outlet: { mode: 'demand', flow: 0.01 }, inlets: [{ id: 'V1', maxFlow: 0.004 }] });
    run(tank, 25);
    expect(tank.level).toBeCloseTo(0.5, 9);            // 0.5 m³ − 0.25 m³ left
    expect(tank.outflow).toBe(0.01);
    run(tank, 30);                                     // empty after 50 s
    expect(tank.level).toBe(0);
    expect(tank.empty).toBe(true);
    expect(tank.outflow).toBe(0);
    expect(tank.totalOut).toBeCloseTo(0.5, 9);
    tank.setInlet('V1', true);
    run(tank, 5);
    expect(tank.level).toBe(0);
    expect(tank.outflow).toBeCloseTo(0.004, 12);       // the consumer gets no more than the feed
    tank.setDemand(0.001);
    run(tank, 10);
    expect(tank.level).toBeCloseTo(0.06, 9);           // (0.004 − 0.001) × 10 / 0.5
  });
});

describe('Tank: instruments', () => {
  it('level switches switch with hysteresis', () => {
    const sw = new LevelSwitch({ id: 'LSH', at: 1, hysteresis: 0.1 });
    expect(sw.update(0.99)).toBe(false);
    expect(sw.update(1.0)).toBe(true);
    expect(sw.update(0.95)).toBe(true);                // still inside the differential
    expect(sw.update(0.9)).toBe(true);
    expect(sw.update(0.89)).toBe(false);
    expect(sw.update(0.95)).toBe(false);
  });

  it('reports switch states and the transmitter signal', () => {
    const tank = new Tank({
      area: 0.5, height: 2, level: 1,
      inlets: [{ id: 'V1', maxFlow: 0.05, opening: 1 }],
      switches: [{ id: 'LSL', at: 0.2 }, { id: 'LSH', at: 1.75 }],
    });
    expect(tank.switchOn('LSL')).toBe(true);
    expect(tank.switchOn('LSH')).toBe(false);
    expect(tank.transmitter.value).toBe(1);
    expect(tank.transmitter.percent).toBe(50);
    expect(tank.transmitter.mA).toBe(12);
    run(tank, 8);                                      // +0.8 m
    expect(tank.switchOn('LSH')).toBe(true);
    expect(tank.transmitter.value).toBeCloseTo(1.8, 9);
    expect(tank.transmitter.mA).toBeCloseTo(18.4, 9);
  });

  it('accepts a custom transmitter range, damping and noise', () => {
    const tank = new Tank({ area: 1, height: 2, level: 0.5, transmitter: { min: 0.5, max: 1.5, tau: 1, noiseSd: 0.001, seed: 3 } });
    tank.step(DT);
    expect(tank.transmitter.percent).toBeGreaterThan(-1);
    expect(tank.transmitter.percent).toBeLessThan(1);
  });
});

describe('BatchTank', () => {
  // 0.5 m² × 1.2 m; A and B at 0.02 m³/s; switches low 0.12 m, mid 0.6 m, high 1.08 m.
  function phase(mixer: BatchTank, inputs: Partial<BatchInputs>, seconds: number): void {
    const off: BatchInputs = { valveA: false, valveB: false, agitator: false, drain: false, heater: false };
    const n = Math.round(seconds / DT);
    for (let k = 0; k < n; k++) mixer.step({ ...off, ...inputs }, DT);
  }
  function drainOut(mixer: BatchTank): void {
    for (let k = 0; k < 20000 && (mixer.draining || !mixer.empty); k++) mixer.step({ valveA: false, valveB: false, agitator: false, drain: true }, DT);
    mixer.step({ drain: false }, DT);
  }

  it('records what a correct batch contained', () => {
    const mixer = new BatchTank();
    phase(mixer, { valveA: true }, 15);                 // 0.30 m³ of A → level 0.6 m
    expect(mixer.volumeA).toBeCloseTo(0.3, 9);
    expect(mixer.switchOn('mid')).toBe(true);
    phase(mixer, { valveB: true }, 12);                 // 0.24 m³ of B → level 1.08 m
    expect(mixer.volumeB).toBeCloseTo(0.24, 9);
    expect(mixer.level).toBeCloseTo(1.08, 9);
    expect(mixer.ratioA).toBeCloseTo(0.3 / 0.54, 9);
    phase(mixer, { agitator: true }, 8);
    expect(mixer.mixedS).toBeCloseTo(8, 9);
    expect(mixer.mixing).toBe(true);
    expect(mixer.batches).toHaveLength(0);
    drainOut(mixer);
    expect(mixer.batches).toHaveLength(1);
    const b = mixer.batches[0];
    expect(b.index).toBe(1);
    expect(b.volumeA).toBeCloseTo(0.3, 9);
    expect(b.volumeB).toBeCloseTo(0.24, 9);
    expect(b.mixedS).toBeCloseTo(8, 9);
    expect(b.startedAt).toBe(0);
    expect(b.drainStartedAt).toBeCloseTo(35, 9);
    expect(b.finishedAt).toBeGreaterThan(b.drainStartedAt);
    expect(checkBatch(b, { volumeA: 0.3, volumeB: 0.24, mixS: 8 })).toEqual({ ok: true, errors: [] });
    // The tank is ready for the next batch.
    expect(mixer.volumeA).toBe(0);
    expect(mixer.volumeB).toBe(0);
    expect(mixer.mixedS).toBe(0);
    expect(mixer.draining).toBe(false);
    expect(mixer.empty).toBe(true);
  });

  it('flags wrong amounts and too little mixing', () => {
    const mixer = new BatchTank();
    phase(mixer, { valveA: true }, 12);                 // 0.24 m³ instead of 0.30: −20 %
    phase(mixer, { valveB: true }, 12.5);               // 0.25 m³ instead of 0.24: +4.2 %, within ±5 %
    phase(mixer, { agitator: true }, 3);
    drainOut(mixer);
    const r = checkBatch(mixer.batches[0], { volumeA: 0.3, volumeB: 0.24, mixS: 8 });
    expect(r.ok).toBe(false);
    expect(r.errors).toEqual(['volume-a', 'mix-time']);
    expect(checkBatch(mixer.batches[0], { volumeA: 0.3, volumeB: 0.24, mixS: 3, tolerance: 0.25 }).ok).toBe(true);
    expect(describeBatchError('mix-time')).toMatch(/攪拌/);
  });

  it('mixing only counts on the complete mixture and with liquid over the agitator', () => {
    const mixer = new BatchTank();
    phase(mixer, { agitator: true }, 5);                // empty tank: nothing to mix
    expect(mixer.mixedS).toBe(0);
    expect(mixer.mixing).toBe(false);
    phase(mixer, { valveA: true, agitator: true }, 10); // stirring while filling does not count either
    expect(mixer.mixedS).toBe(0);
    phase(mixer, { agitator: true }, 4);
    expect(mixer.mixedS).toBeCloseTo(4, 9);
    phase(mixer, { valveB: true, agitator: true }, 2);  // a late addition restarts the clock
    expect(mixer.mixedS).toBe(0);
    phase(mixer, { agitator: true }, 6);
    expect(mixer.mixedS).toBeCloseTo(6, 9);
  });

  it('notices feeding while draining and an overflow', () => {
    const mixer = new BatchTank();
    phase(mixer, { valveA: true }, 15);
    phase(mixer, { drain: true, valveB: true }, 2);     // interlock missing: B runs straight to the drain
    drainOut(mixer);
    expect(mixer.batches[0].fedWhileDraining).toBe(true);
    expect(checkBatch(mixer.batches[0], { volumeA: 0.3, volumeB: 0, mixS: 0 }).errors).toContain('fed-while-draining');

    phase(mixer, { valveA: true, valveB: true }, 20);   // 0.8 m³ into a 0.6 m³ tank
    expect(mixer.overflow).toBe(true);
    expect(mixer.volume).toBeCloseTo(0.6, 9);
    expect(mixer.volumeA).toBeCloseTo(0.3, 6);          // spilled in proportion
    drainOut(mixer);
    expect(mixer.batches[1].overflowed).toBe(true);
    expect(checkBatch(mixer.batches[1], { volumeA: 0.3, volumeB: 0.3, mixS: 0 }).errors).toEqual(['overflow']);
  });

  it('heats the contents: 41.86 kW warm 0.2 m³ of water by 0.05 K/s', () => {
    const mixer = new BatchTank({ heaterKw: 41.86, lossWPerK: 0, tempA: 20, tempB: 60, ambientC: 20 });
    phase(mixer, { heater: true }, 2);                  // empty: the heater would burn out
    expect(mixer.dryFire).toBe(true);
    expect(mixer.temperatureC).toBe(20);
    phase(mixer, { valveA: true }, 5);                  // 0.1 m³ at 20 °C
    phase(mixer, { valveB: true }, 5);                  // + 0.1 m³ at 60 °C
    expect(mixer.temperatureC).toBeCloseTo(40, 6);      // mixing temperature
    phase(mixer, { heater: true }, 100);
    expect(mixer.dryFire).toBe(false);
    expect(mixer.temperatureC).toBeCloseTo(45, 4);      // 41 860 W / (0.2 m³ × 4.186 MJ/m³K) × 100 s
    expect(checkBatch({ ...mixer.batches[0] ?? { index: 1, volumeA: 0.1, volumeB: 0.1, mixedS: 0, fedWhileDraining: false, overflowed: false, startedAt: 0, drainStartedAt: 0, finishedAt: 0 }, temperatureC: mixer.temperatureC },
      { volumeA: 0.1, volumeB: 0.1, mixS: 0, minTempC: 50 }).errors).toEqual(['temperature']);
  });

  it('loses heat towards ambient with time constant C / UA', () => {
    const mixer = new BatchTank({ lossWPerK: 4186, tempA: 65, ambientC: 25 });
    phase(mixer, { valveA: true }, 5);                  // 0.1 m³ → C = 418 600 J/K, τ = 100 s
    const t0 = mixer.temperatureC;
    phase(mixer, {}, 100);
    expect(mixer.temperatureC - 25).toBeCloseTo((t0 - 25) * Math.exp(-1), 4);
  });
});
