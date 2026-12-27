import { describe, expect, it } from 'vitest';
import { PlcRuntime, ld } from '@/sim/plc';
import { createRng } from '@/sim/util';
import {
  ALARM_TAGS, DOUBLE_COIL, DelayMeter, FAST_SPEED, MERGED_ANSWER, MERGED_TEMPLATE, PulseLine, SCAN_PROGRAM, SCAN_TAGS, STREAK_GOAL, ScanClock,
  allCaught, delayMeasured, hasDoubleCoil, lampFollowsEither, pulseAlwaysSeen,
} from './logic';
import type { PhaseEvent } from './logic';

function station(scanMs: number): { plc: PlcRuntime; clock: ScanClock } {
  const plc = new PlcRuntime({ tags: SCAN_TAGS, scanMs });
  plc.load('main', ld(SCAN_PROGRAM));
  return { plc, clock: new ScanClock(plc) };
}

describe('ScanClock', () => {
  it('reads at the start, executes mid-scan and writes at the end of every scan', () => {
    const { clock } = station(100);
    const seen: PhaseEvent[] = [];
    clock.advanceTo(0.25, (e) => seen.push(e));
    expect(seen.map((e) => `${e.phase}@${Math.round(e.t * 1000)}#${e.scan}`)).toEqual([
      'read-inputs@0#1', 'execute@50#1', 'write-outputs@100#1', 'read-inputs@100#2', 'execute@150#2', 'write-outputs@200#2', 'read-inputs@200#3', 'execute@250#3',
    ]);
    expect(clock.t).toBeCloseTo(0.25);
  });

  it('shows the two moments of the process image when stepped by hand', () => {
    const { plc, clock } = station(100);
    plc.setInput('Start', true);
    expect(plc.tags.bool('Start')).toBe(false);                 // input changed, image not yet
    expect(clock.stepPhase()?.phase).toBe('read-inputs');
    expect(plc.tags.bool('Start')).toBe(true);
    expect(clock.stepPhase()?.phase).toBe('execute');
    expect(plc.tags.bool('Lamp')).toBe(true);                   // output image changed …
    expect(plc.getOutput('Lamp')).toBe(false);                  // … the terminal not yet
    expect(clock.stepPhase()?.phase).toBe('write-outputs');
    expect(plc.getOutput('Lamp')).toBe(true);
    expect(clock.t).toBeCloseTo(0.1);
    expect(clock.stepPhase()?.phase).toBe('read-inputs');       // the next scan starts at the same instant
    expect(clock.t).toBeCloseTo(0.1);
  });

  it('makes the output follow an input change after one to two scan times', () => {
    for (const phase of [0.02, 0.3, 0.5, 0.75, 0.98]) {
      const { plc, clock } = station(100);
      const press = 0.3 + phase * 0.1;                          // `phase` of a scan after the read at 300 ms
      clock.advanceTo(press);
      plc.setInput('Start', true);
      let on = NaN;
      clock.advanceTo(1, (e) => { if (e.phase === 'write-outputs' && Number.isNaN(on) && plc.getOutput('Lamp') === true) on = e.t; });
      expect((on - press) * 1000).toBeCloseTo((2 - phase) * 100, 6);
    }
  });

  it('keeps the elapsed share of the scan when the scan time changes', () => {
    const { clock } = station(100);
    clock.advanceTo(0.125);                                     // a quarter into scan 2
    clock.setScanMs(40);
    expect(clock.nextAt).toBeCloseTo(0.125 + 0.25 * 0.04);      // execute is due at half of the new scan time
    const seen: PhaseEvent[] = [];
    clock.advanceTo(0.2, (e) => seen.push(e));
    expect(seen[0].phase).toBe('execute');
    expect(seen[1].phase).toBe('write-outputs');
    expect(seen[1].t - seen[0].t).toBeCloseTo(0.02);
  });

  it('does nothing in STOP and starts a fresh scan when the CPU returns to RUN', () => {
    const { plc, clock } = station(50);
    clock.advanceTo(0.06);
    plc.mode = 'STOP';
    const seen: PhaseEvent[] = [];
    clock.advanceTo(0.5, (e) => seen.push(e));
    expect(seen).toEqual([]);
    expect(clock.stepPhase()).toBeNull();
    plc.mode = 'RUN';
    clock.advanceTo(0.56, (e) => seen.push(e));
    expect(seen.map((e) => `${e.phase}@${Math.round(e.t * 1000)}`)).toEqual(['read-inputs@500', 'execute@525', 'write-outputs@550', 'read-inputs@550']);
  });
});

describe('DelayMeter', () => {
  /** Toggle the input at the given times and collect the delays the meter reports. */
  function run(scanMs: number, toggles: number[], until: number): DelayMeter {
    const { plc, clock } = station(scanMs);
    const meter = new DelayMeter();
    let level = false;
    let out = false;
    const onPhase = (e: PhaseEvent): void => {
      const now = plc.getOutput('Lamp') === true;
      if (now !== out) { out = now; meter.outputChanged(e.t, now); }
      meter.settle(plc.getInput('Start') === true, plc.tags.bool('Start'), now);
    };
    for (const t of toggles) {
      clock.advanceTo(t, onPhase);
      level = !level;
      plc.setInput('Start', level);
      meter.inputChanged(t, level);
    }
    clock.advanceTo(until, onPhase);
    return meter;
  }

  it('reports one sample per input edge, between one and two scan times', () => {
    const meter = run(100, [0.33, 1.02, 1.999, 2.7], 4);
    expect(meter.samples.map((s) => Math.round(s.ms))).toEqual([170, 180, 101, 200]);
    expect(meter.minMs).toBeCloseTo(101, 3);
    expect(meter.maxMs).toBeCloseTo(200, 3);
  });

  it('never reports a delay outside (T, 2T], however fast the input is toggled', () => {
    const rng = createRng(42);
    for (const scanMs of [10, 40, 100, 200]) {
      const toggles: number[] = [];
      let t = 0.05;
      for (let i = 0; i < 400; i++) { t += rng.chance(0.4) ? rng.range(0.001, 0.08) : rng.range(0.1, 0.9); toggles.push(t); }
      const meter = run(scanMs, toggles, t + 2);
      expect(meter.count).toBeGreaterThan(40);
      for (const s of meter.samples) {
        expect(s.ms).toBeGreaterThan(scanMs - 1e-6);
        expect(s.ms).toBeLessThanOrEqual(2 * scanMs + 1e-6);
      }
    }
  });

  it('drops the measurement when the input changes back before the output answered', () => {
    const meter = run(100, [0.31, 0.36], 2);                    // a 50 ms tap between two reads: the PLC never saw it
    expect(meter.count).toBe(0);
    const again = run(100, [0.31, 0.36, 1.05], 2);              // … and the next press is measured normally
    expect(again.samples.map((s) => Math.round(s.ms))).toEqual([150]);
  });

  it('decides the measure-delay task', () => {
    const meter = run(100, [0.33, 1.01, 1.999], 3);             // 170, 190, 101 ms
    expect(delayMeasured(100, meter)).toBe(true);
    expect(delayMeasured(50, meter)).toBe(false);               // other scan time
    expect(delayMeasured(100, run(100, [0.33, 1.02], 3))).toBe(false);          // too few samples
    expect(delayMeasured(100, run(100, [0.35, 1.05, 1.95], 3))).toBe(false);    // 150, 150, 150 ms: no near-worst case
  });
});

describe('PulseLine', () => {
  function runFor(p: PulseLine, seconds: number): void {
    for (let t = 0; t < seconds; t += 1 / 60) p.step(1 / 60);
  }
  /** Run on until no bottle is in the beam and the count has had a scan to settle. */
  function settle(p: PulseLine): void {
    for (let guard = 0; guard < 600 && p.beamBlocked; guard++) p.step(1 / 60);
    p.line.spawnPaused = true;
    for (let guard = 0; guard < 600 && p.line.items.length > 0; guard++) p.step(1 / 60);
    p.step(0.5);
  }

  it('counts every bottle while the pulse is longer than the scan', () => {
    const p = new PulseLine();                                   // 0.5 m/s → 100 ms pulses, 40 ms scan
    expect(p.pulseMs).toBeCloseTo(100);
    runFor(p, 60);
    settle(p);
    expect(p.passed).toBeGreaterThan(50);
    expect(p.missed).toBe(0);
    expect(p.counted).toBe(p.passed);
    expect(p.fastStreak).toBe(0);                                // slow bottles do not count for the fast streak
  });

  it('loses bottles when the pulse is shorter than the scan, and its bookkeeping matches the counter', () => {
    for (const [speed, scanMs] of [[2.0, 40], [1.5, 100], [0.5, 100], [1.0, 60], [2.0, 30]] as const) {
      const p = new PulseLine({ speed, scanMs, seed: 11 });
      runFor(p, 40);
      settle(p);
      expect(p.passed).toBeGreaterThan(20);
      expect(p.counted).toBe(p.passed - p.missed);
      if (p.pulseMs < scanMs) expect(p.missed).toBeGreaterThan(0); else expect(p.missed).toBe(0);
    }
  });

  it('misses roughly the share of pulses that the scan time predicts', () => {
    const p = new PulseLine({ speed: 2.0, scanMs: 50 });         // 25 ms pulse, 50 ms scan: half of them fall between two reads
    runFor(p, 120);
    const share = p.missed / p.passed;
    expect(share).toBeGreaterThan(0.38);
    expect(share).toBeLessThan(0.62);
  });

  it('knows the worst case: a pulse is always seen only if it is at least one scan long', () => {
    expect(pulseAlwaysSeen(30, 50)).toBe(false);
    expect(pulseAlwaysSeen(49, 50)).toBe(false);
    expect(pulseAlwaysSeen(50, 50)).toBe(true);
    expect(pulseAlwaysSeen(100, 40)).toBe(true);
    expect(pulseAlwaysSeen(25, 20)).toBe(true);
  });

  it('completes catch-all only for a fast line whose pulses cannot be missed', () => {
    const good = new PulseLine({ speed: 1.6, scanMs: 20 });      // 31 ms pulses, 20 ms scan
    runFor(good, 12);
    expect(good.fastStreak).toBeGreaterThanOrEqual(STREAK_GOAL);
    expect(allCaught(good)).toBe(true);

    const slow = new PulseLine({ speed: 1.0, scanMs: 20 });      // nothing is missed, but the line is too slow
    runFor(slow, 30);
    expect(slow.missed).toBe(0);
    expect(allCaught(slow)).toBe(false);

    const lucky = new PulseLine({ speed: FAST_SPEED, scanMs: 34 }); // 33.3 ms pulses, 34 ms scan: nearly always seen
    lucky.fastStreak = STREAK_GOAL;                               // even after a lucky streak …
    expect(allCaught(lucky)).toBe(false);                         // … the worst case still loses a bottle
    lucky.scanMs = 20;                                            // a safe scan time has to prove itself with new bottles
    expect(allCaught(lucky)).toBe(false);
    runFor(lucky, 12);
    expect(allCaught(lucky)).toBe(true);
  });
});

describe('double coil', () => {
  it('lets the last rung decide', () => {
    const plc = new PlcRuntime({ tags: ALARM_TAGS });
    const program = ld(DOUBLE_COIL, { tags: plc.tags });
    plc.load('main', program);
    expect(hasDoubleCoil(program)).toBe(true);
    plc.setInput('LowLevel', true);
    plc.scan();
    expect(plc.lastTrace?.rungs).toEqual([true, false]);         // rung 1 conducts …
    expect(plc.getOutput('Lamp')).toBe(false);                   // … and the lamp stays dark
    plc.setInput('LowLevel', false);
    plc.setInput('Jam', true);
    plc.scan();
    expect(plc.getOutput('Lamp')).toBe(true);
  });

  it('accepts the merged rung and rejects the usual wrong answers', () => {
    expect(lampFollowsEither(ld(MERGED_ANSWER))).toEqual({ ok: true, reason: '' });
    expect(lampFollowsEither(ld('(?Jam | ?LowLevel) => Lamp')).ok).toBe(true);
    expect(lampFollowsEither(ld(MERGED_TEMPLATE)).ok).toBe(false);
    expect(lampFollowsEither(ld(DOUBLE_COIL)).ok).toBe(false);
    for (const wrong of ['(?LowLevel | ?LowLevel) => Lamp', '(?LowLevel | ?Lamp) => Lamp', '(?!LowLevel | ?Jam) => Lamp', '(?P(LowLevel) | ?Jam) => Lamp', '(?LowLevel | ?) => Lamp']) {
      const r = lampFollowsEither(ld(wrong));
      expect(r.ok, wrong).toBe(false);
      expect(r.reason.length).toBeGreaterThan(3);
    }
  });
});
