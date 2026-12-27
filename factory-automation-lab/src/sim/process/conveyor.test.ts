import { describe, it, expect } from 'vitest';
import { Conveyor, beltMetersPerMotorRev, type ConveyorEvent } from './conveyor';

/** Step until `line.time` reaches `until`, collecting all events. */
function runTo(line: Conveyor, until: number, dt: number, log: ConveyorEvent[] = []): ConveyorEvent[] {
  while (line.time < until - 1e-9) log.push(...line.step(Math.min(dt, until - line.time)));
  return log;
}
const sensorEdges = (log: ConveyorEvent[], id: string) =>
  log.filter((e) => e.type === 'sensor' && e.sensorId === id).map((e) => [e.type === 'sensor' && e.blocked, +e.time.toFixed(9)]);

describe('Conveyor: sensors', () => {
  it('places the edges of a pulse at their exact instants, whatever the step size', () => {
    for (const dt of [0.03, 0.05, 0.25, 0.7]) {
      const line = new Conveyor({ lengthM: 3, speed: 0.5, sensors: [{ id: 'PE', x: 1.0 }] });
      line.addItem({ lengthM: 0.2 });                 // covers 0…0.2 m
      const log = runTo(line, 3, dt);
      // Front edge at the beam after (1.0 − 0.2) / 0.5 = 1.6 s, rear edge past it after 1.0 / 0.5 = 2.0 s.
      expect(sensorEdges(log, 'PE')).toEqual([[true, 1.6], [false, 2.0]]);
      const pe = line.sensor('PE');
      expect(pe.pulses).toBe(1);
      expect(pe.lastOnAt).toBeCloseTo(1.6, 9);
      expect(pe.lastOffAt).toBeCloseTo(2.0, 9);
      expect(pe.lastPulseS).toBeCloseTo(0.4, 9);      // item length / belt speed
      expect(pe.blocked).toBe(false);
    }
  });

  it('reports a pulse that begins and ends inside one step', () => {
    // 50 mm item at 2 m/s: a 25 ms pulse. Stepping at 100 ms, the beam is never found blocked
    // at the end of a step, but both edges are in the event list.
    const line = new Conveyor({ lengthM: 3, speed: 2, sensors: [{ id: 'PE', x: 0.93 }] });
    line.addItem({ lengthM: 0.05 });
    const seenAtStepEnd: boolean[] = [];
    const log: ConveyorEvent[] = [];
    for (let k = 0; k < 10; k++) { log.push(...line.step(0.1)); seenAtStepEnd.push(line.sensor('PE').blocked); }
    expect(seenAtStepEnd.includes(true)).toBe(false);
    expect(sensorEdges(log, 'PE')).toEqual([[true, 0.44], [false, 0.465]]);
    expect(line.sensor('PE').pulses).toBe(1);
    expect(line.sensor('PE').lastPulseS).toBeCloseTo(0.025, 9);
  });

  it('is blocked exactly while an item is in the beam (state at the end of each step)', () => {
    // Beam at 1.01 m: blocked from 1.62 s to 2.02 s (kept off the step instants on purpose, so that
    // the comparison does not hinge on the last bit of a floating-point sum).
    const line = new Conveyor({ lengthM: 3, speed: 0.5, sensors: [{ id: 'PE', x: 1.01 }] });
    line.addItem({ lengthM: 0.2 });
    for (let k = 1; k <= 60; k++) {
      line.step(0.05);
      const t = k * 0.05;
      expect(line.sensor('PE').blocked).toBe(t > 1.62 && t < 2.02);
    }
    expect(line.sensor('PE').lastOnAt).toBeCloseTo(1.62, 9);
    expect(line.sensor('PE').lastOffAt).toBeCloseTo(2.02, 9);
  });

  it('sees two touching items as one long pulse and two items 10 mm apart as two pulses', () => {
    const touching = new Conveyor({ lengthM: 3, speed: 0.5, sensors: [{ id: 'PE', x: 1.0 }] });
    touching.addItem({ x: 0.2, lengthM: 0.2 });
    touching.addItem({ x: 0, lengthM: 0.2 });
    expect(sensorEdges(runTo(touching, 3, 0.07), 'PE')).toEqual([[true, 1.2], [false, 2.0]]);
    expect(touching.sensor('PE').pulses).toBe(1);

    const apart = new Conveyor({ lengthM: 3, speed: 0.5, sensors: [{ id: 'PE', x: 1.0 }] });
    apart.addItem({ x: 0.21, lengthM: 0.2 });
    apart.addItem({ x: 0, lengthM: 0.2 });
    // The 10 mm gap is a 20 ms pause at 0.5 m/s.
    expect(sensorEdges(runTo(apart, 3, 0.07), 'PE')).toEqual([[true, 1.18], [false, 1.58], [true, 1.6], [false, 2.0]]);
    expect(apart.sensor('PE').pulses).toBe(2);
  });

  it('height sensors only see tall items; a kinds filter only the listed kinds', () => {
    const line = new Conveyor({
      lengthM: 4, speed: 1,
      sensors: [{ id: 'PE', x: 2 }, { id: 'HIGH', x: 2, type: 'height' }, { id: 'IND', x: 2, kinds: ['metal'] }],
    });
    line.addItem({ x: 1.0, kind: 'box' });
    line.addItem({ x: 0.5, kind: 'box', tall: true });
    line.addItem({ x: 0, kind: 'metal' });
    runTo(line, 3, 0.05);
    expect(line.sensor('PE').pulses).toBe(3);
    expect(line.sensor('HIGH').pulses).toBe(1);
    expect(line.sensor('IND').pulses).toBe(1);
    expect(line.sensor('HIGH').type).toBe('height');
  });

  it('runs backwards too', () => {
    const line = new Conveyor({ lengthM: 3, speed: -0.5, sensors: [{ id: 'PE', x: 0.5 }] });
    line.addItem({ x: 1, lengthM: 0.2 });
    const log = runTo(line, 3, 0.06);
    // Rear edge reaches the beam after 0.5 / 0.5 = 1.0 s, front edge has left after 0.7 / 0.5 = 1.4 s;
    // the centre passes the infeed end after 1.1 / 0.5 = 2.2 s.
    expect(sensorEdges(log, 'PE')).toEqual([[true, 1.0], [false, 1.4]]);
    const fell = log.find((e) => e.type === 'fell-off')!;
    expect(fell.time).toBeCloseTo(2.2, 9);
    expect(line.counts.fellOff).toBe(1);
    expect(line.items).toHaveLength(0);
    expect(line.travel).toBeCloseTo(-1.5, 9);
  });
});

describe('Conveyor: transport', () => {
  it('delivers an item when its centre passes the end of the belt', () => {
    const line = new Conveyor({ lengthM: 2, speed: 0.5 });
    line.addItem({ lengthM: 0.2, kind: 'bottle' });
    const log = runTo(line, 5, 0.07);
    const d = log.filter((e) => e.type === 'delivered');
    expect(d).toHaveLength(1);
    expect(d[0].time).toBeCloseTo(3.8, 9);            // (2 − 0.1) / 0.5
    expect(line.items).toHaveLength(0);
    expect(line.counts.delivered).toBe(1);
    expect(line.counts.byKind).toEqual({ bottle: { delivered: 1, pushed: 0 } });
    expect(line.travel).toBeCloseTo(2.5, 9);
    expect(line.time).toBeCloseTo(5, 9);
  });

  it('follows the motor through the gearbox and the drive drum', () => {
    const mPerRev = beltMetersPerMotorRev(0.1, 20);    // Ø100 mm drum behind a 20:1 gearbox
    expect(mPerRev).toBeCloseTo(0.015708, 6);
    const line = new Conveyor({ lengthM: 2, metersPerRev: mPerRev });
    line.setMotorRpm(1720);
    expect(line.speed).toBeCloseTo(0.45029, 5);        // 1720/60 rev/s × 15.708 mm
    line.setMotorRpm(0);
    expect(line.speed).toBe(0);
  });

  it('stopper: holds the first item at the gate and queues the next one behind it', () => {
    const line = new Conveyor({ lengthM: 3, speed: 0.5, stoppers: [{ id: 'S1', x: 1.5, closed: true }], sensors: [{ id: 'PE', x: 1.4 }] });
    const a = line.addItem({ x: 1.0, lengthM: 0.2 });
    const b = line.addItem({ x: 0.5, lengthM: 0.2 });
    runTo(line, 0.5, 0.05);
    expect(a.held).toBe(false);
    runTo(line, 2, 0.05);
    expect(a.x).toBeCloseTo(1.3, 9);                   // front edge at the gate
    expect(b.x).toBeCloseTo(1.1, 9);                   // front edge against the rear of the first
    expect(a.held && b.held).toBe(true);
    expect(line.sensor('PE').blocked).toBe(true);
    expect(line.sensor('PE').pulses).toBe(1);
    line.stopper('S1').closed = false;
    runTo(line, 3, 0.05);
    expect(a.x).toBeCloseTo(1.8, 9);
    expect(b.x).toBeCloseTo(1.6, 9);
    expect(a.held || b.held).toBe(false);
  });

  it('keeps time-ordered events, and can be emptied and reset by hand', () => {
    const line = new Conveyor({ lengthM: 1, speed: 1, sensors: [{ id: 'A', x: 0.3 }, { id: 'B', x: 0.6 }] });
    const it1 = line.addItem({ lengthM: 0.1 });
    const ev = line.step(2);
    expect(ev.map((e) => e.type)).toEqual(['sensor', 'sensor', 'sensor', 'sensor', 'delivered']);
    expect(ev.map((e) => +e.time.toFixed(6))).toEqual([0.2, 0.3, 0.5, 0.6, 0.95]);
    expect(line.events).toBe(ev);
    expect(line.removeItem(it1.id)).toBe(false);       // already gone
    line.addItem({ x: 0.25, lengthM: 0.1 });
    line.step(0.001);
    expect(line.sensor('A').blocked).toBe(true);
    line.clearItems();
    line.step(0.001);
    expect(line.sensor('A').blocked).toBe(false);      // the beam is free again
    line.resetCounts();
    expect(line.counts).toEqual({ spawned: 0, delivered: 0, pushed: 0, fellOff: 0, byKind: {} });
    expect(line.sensor('A').pulses).toBe(0);
    expect(() => line.sensor('nope')).toThrow(/unknown sensor/);
    expect(() => new Conveyor({ lengthM: 0 })).toThrow();
  });
});

describe('Conveyor: spawning', () => {
  it('interval rule: one item per period, each exactly where it should be', () => {
    for (const dt of [0.05, 0.3, 2.2]) {
      const line = new Conveyor({ lengthM: 4, speed: 0.5, spawn: { type: 'interval', everyS: 1, item: { lengthM: 0.2 } } });
      const log = runTo(line, 5.5, dt);
      expect(log.filter((e) => e.type === 'spawn').map((e) => +e.time.toFixed(9))).toEqual([0, 1, 2, 3, 4, 5]);
      const xs = line.items.map((i) => +i.x.toFixed(9)).sort((a, b) => b - a);
      expect(xs).toEqual([2.75, 2.25, 1.75, 1.25, 0.75, 0.25]);    // 0.5 m/s × (5.5 s − spawn time)
      expect(line.counts.spawned).toBe(6);
    }
  });

  it('interval rule: waits for room at the infeed', () => {
    const line = new Conveyor({ lengthM: 4, speed: 0, spawn: { type: 'interval', everyS: 1, item: { lengthM: 0.2 } } });
    const log = runTo(line, 3, 0.05);
    expect(line.items).toHaveLength(1);                // the belt stands: the first item blocks the infeed
    line.speed = 0.5;
    runTo(line, 6, 0.05, log);
    // Room after 0.2 m / 0.5 m/s = 0.4 s; from then on one per second again.
    expect(log.filter((e) => e.type === 'spawn').map((e) => +e.time.toFixed(9))).toEqual([0, 3.4, 4.4, 5.4]);
  });

  it('interval rule: honours firstAtS and pausing', () => {
    const line = new Conveyor({ lengthM: 4, speed: 1, spawn: { type: 'interval', everyS: 1, firstAtS: 0.5 } });
    const log = runTo(line, 2, 0.05);
    line.spawnPaused = true;
    runTo(line, 4, 0.05, log);
    line.spawnPaused = false;
    runTo(line, 5.2, 0.05, log);
    expect(log.filter((e) => e.type === 'spawn').map((e) => +e.time.toFixed(9))).toEqual([0.5, 1.5, 4, 5]);
  });

  it('random rule: clear gaps within the limits, reproducible from the seed', () => {
    const make = (seed: number) => new Conveyor({
      lengthM: 50, speed: 0.4, seed,
      spawn: { type: 'random', minGapM: 0.1, maxGapM: 0.5, item: { lengthM: 0.2 } },
    });
    const a = make(1), b = make(1), c = make(2);
    for (const l of [a, b, c]) runTo(l, 30, 0.07);
    const xs = a.items.map((i) => i.x).sort((p, q) => q - p);
    expect(xs.length).toBeGreaterThan(15);
    for (let k = 1; k < xs.length; k++) {
      const gap = xs[k - 1] - (xs[k] + 0.2);
      expect(gap).toBeGreaterThanOrEqual(0.1 - 1e-9);
      expect(gap).toBeLessThanOrEqual(0.5 + 1e-9);
    }
    expect(b.items.map((i) => i.x)).toEqual(a.items.map((i) => i.x));
    expect(c.items.map((i) => i.x)).not.toEqual(a.items.map((i) => i.x));
  });

  it('builds items from a function and never exceeds maxItems', () => {
    const line = new Conveyor({
      lengthM: 100, speed: 1, maxItems: 5,
      spawn: { type: 'interval', everyS: 0.5, item: (i) => ({ lengthM: 0.1, kind: i % 2 ? 'red' : 'blue', tall: i % 2 === 1 }) },
    });
    runTo(line, 10, 0.05);
    expect(line.items).toHaveLength(5);
    expect(line.items.map((i) => i.kind)).toEqual(['blue', 'red', 'blue', 'red', 'blue']);
    expect(line.items.map((i) => i.tall)).toEqual([false, true, false, true, false]);
  });
});

describe('Conveyor: pusher', () => {
  // Item centre: 0.1 + 0.5·t. Pusher at 2.0 m, plate 0.3 m wide (1.85…2.15 m), 0.2 s stroke.
  const make = () => {
    const line = new Conveyor({ lengthM: 3, speed: 0.5, pushers: [{ id: 'P1', x: 2.0, widthM: 0.3, extendS: 0.2 }] });
    line.addItem({ lengthM: 0.2, kind: 'box' });
    return line;
  };

  it('hit: the item is in front of the plate when the stroke completes', () => {
    for (const dt of [0.016, 0.05, 0.1]) {
      const line = make();
      const log = runTo(line, 3.6, dt);
      line.pusher('P1').command = true;                // full extension at 3.8 s: centre at 2.0 m
      runTo(line, 4.0, dt, log);
      const hit = log.find((e) => e.type === 'pushed')!;
      expect(hit.time).toBeCloseTo(3.8, 9);
      expect(line.pusher('P1').pushed).toBe(1);
      expect(line.pusher('P1').extended).toBe(true);
      expect(line.items).toHaveLength(0);
      expect(line.counts.pushed).toBe(1);
      expect(line.counts.byKind.box).toEqual({ delivered: 0, pushed: 1 });
      line.pusher('P1').command = false;
      runTo(line, 4.3, dt, log);
      expect(line.pusher('P1').retracted).toBe(true);
    }
  });

  it('miss: fired too late, the item has passed and is delivered', () => {
    const line = make();
    const log = runTo(line, 4.0, 0.05);
    line.pusher('P1').command = true;                  // full extension at 4.2 s: centre at 2.2 m
    runTo(line, 4.3, 0.05, log);
    line.pusher('P1').command = false;
    runTo(line, 7, 0.05, log);
    expect(log.find((e) => e.type === 'push-miss')!.time).toBeCloseTo(4.2, 9);
    expect(line.pusher('P1').misses).toBe(1);
    expect(line.pusher('P1').pushed).toBe(0);
    expect(log.find((e) => e.type === 'delivered')!.time).toBeCloseTo(5.8, 9);
  });

  it('too early: the plate misses and then blocks the lane until it is back', () => {
    const line = make();
    const item = line.items[0];
    const log = runTo(line, 3.0, 0.05);
    line.pusher('P1').command = true;                  // full extension at 3.2 s: centre at 1.7 m
    runTo(line, 4.0, 0.05, log);
    expect(line.pusher('P1').misses).toBe(1);
    expect(item.held).toBe(true);
    expect(item.x + item.lengthM).toBeCloseTo(1.85, 9);    // waiting at the edge of the plate
    line.pusher('P1').command = false;                 // home again at 4.2 s
    runTo(line, 4.1, 0.05, log);
    expect(item.held).toBe(true);
    runTo(line, 5, 0.05, log);
    expect(item.held).toBe(false);
    expect(item.x).toBeCloseTo(1.65 + 0.5 * 0.8, 9);
  });

  it('a stuck pusher neither pushes nor completes its stroke', () => {
    const line = make();
    line.pusher('P1').cylinder.stuck = true;
    runTo(line, 3.6, 0.05);
    line.pusher('P1').command = true;
    const log = runTo(line, 7, 0.05);
    expect(line.pusher('P1').extended).toBe(false);
    expect(line.pusher('P1').pushed + line.pusher('P1').misses).toBe(0);
    expect(log.some((e) => e.type === 'delivered')).toBe(true);
  });

  it('example: push every third box', () => {
    // Boxes 0.2 m long every 1.5 s on a 0.4 m/s belt. PE2 at 1.8 m, pusher at 2.0 m.
    const line = new Conveyor({
      lengthM: 3, speed: 0.4,
      spawn: { type: 'interval', everyS: 1.5, item: { lengthM: 0.2 } },
      sensors: [{ id: 'PE2', x: 1.8 }],
      pushers: [{ id: 'P1', x: 2.0, widthM: 0.3, extendS: 0.2 }],
    });
    const dt = 0.02;
    let count = 0, last = false, fireAt = Infinity, releaseAt = Infinity;
    for (let k = 0; k < 6000 && (line.counts.spawned < 20 || line.items.length); k++) {
      if (line.counts.spawned >= 20) line.spawnPaused = true;
      line.step(dt);
      // "PLC program", executed once per step:
      const pe = line.sensor('PE2').blocked;
      if (pe && !last && ++count % 3 === 0) fireAt = line.time + 0.55;   // centre reaches 2.0 m 0.75 s after the edge; the stroke takes 0.2 s
      last = pe;
      if (line.time >= fireAt) { line.pusher('P1').command = true; fireAt = Infinity; releaseAt = line.time + 0.3; }
      if (line.time >= releaseAt) { line.pusher('P1').command = false; releaseAt = Infinity; }
    }
    expect(line.counts.spawned).toBe(20);
    expect(count).toBe(20);
    expect(line.counts.pushed).toBe(6);                // boxes 3, 6, 9, 12, 15, 18
    expect(line.counts.delivered).toBe(14);
    expect(line.pusher('P1').misses).toBe(0);
  });
});
