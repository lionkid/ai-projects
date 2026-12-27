import { describe, expect, it } from 'vitest';
import { Circuit, type Wire } from '@/sim/electrical';
import { DUAL, FEEDBACK, FIXED, makeBench, monitoringWorks, redundancyWorks, RESET_DIRECT, type Pair, type SafetyBench } from './safetyCircuit';

function build(user: readonly Pair[]) {
  const c = new Circuit();
  const b = makeBench();
  for (const d of Object.values(b)) c.addDevice(d);
  const wires: Wire[] = [...FIXED, ...user].map(([x, y]) => c.connect(x, y));
  const solve = () => { c.solve(); };
  solve();
  const wire = (x: string, y: string): Wire => wires.find((w) => w.a === x && w.b === y)!;
  return { c, b, solve, wire };
}
const pressReset = (b: SafetyBench, solve: () => void): void => { b.s3.actuated = true; solve(); b.s3.actuated = false; solve(); };
const MONITORED = [...DUAL, ...FEEDBACK];
const without = (list: readonly Pair[], a: string): Pair[] => list.filter(([x]) => x !== a);

describe('SafetyRelay', () => {
  it('needs a reset, releases on the E-stop and does not come back by itself', () => {
    const { b, solve } = build(MONITORED);
    expect(b.ks.ch1Closed && b.ks.ch2Closed).toBe(true);
    expect(b.ks.enabled).toBe(false);
    pressReset(b, solve);
    expect(b.ks.enabled).toBe(true);
    b.s0.pressed = true; solve();
    expect(b.ks.enabled).toBe(false);
    pressReset(b, solve);
    expect(b.ks.enabled, 'reset while pressed').toBe(false);
    b.s0.pressed = false; solve();
    expect(b.ks.enabled).toBe(false);
    expect(b.ks.fault).toBeNull();
  });

  it('ignores a jammed reset button', () => {
    const { b, solve } = build(MONITORED);
    b.s0.pressed = true; b.s3.actuated = true; solve();
    b.s0.pressed = false; solve();
    expect(b.ks.enabled).toBe(false);
  });

  it.each(['stuckCh1', 'stuckCh2'] as const)('%s: releases, locks out, and wants both channels opened again', (stuck) => {
    const { b, solve } = build(MONITORED);
    pressReset(b, solve);
    b.s0[stuck] = true;
    b.s0.pressed = true; solve();
    expect(b.ks.enabled).toBe(false);
    expect(b.ks.fault).toBe('mismatch');
    b.s0.pressed = false; solve();
    pressReset(b, solve);
    expect(b.ks.enabled).toBe(false);
    b.s0[stuck] = false;
    b.s0.pressed = true; solve();
    b.s0.pressed = false; solve();
    pressReset(b, solve);
    expect(b.ks.enabled).toBe(true);
  });

  it('one broken channel wire releases the relay', () => {
    const { c, b, solve, wire } = build(MONITORED);
    pressReset(b, solve);
    c.setWireBroken(wire('KS1.S11', 'S0.11').id, true); solve();
    expect(b.ks.enabled).toBe(false);
    expect(b.ks.fault).toBe('mismatch');
  });

  it('a short between the channels releases it and stays latched until re-tested', () => {
    const { c, b, solve } = build(MONITORED);
    pressReset(b, solve);
    const short = c.connect('S0.11', 'S0.21'); solve();
    expect(b.ks.enabled).toBe(false);
    expect(b.ks.fault).toBe('cross-fault');
    expect(b.g1.tripped).toBe(false);
    c.disconnect(short.id); solve();
    pressReset(b, solve);
    expect(b.ks.enabled).toBe(false);
    b.s0.pressed = true; solve(); b.s0.pressed = false; solve();
    pressReset(b, solve);
    expect(b.ks.enabled).toBe(true);
  });

  it('releases without supply and stays off when it returns', () => {
    const { b, solve } = build(MONITORED);
    pressReset(b, solve);
    b.g1.on = false; solve();
    expect(b.ks.enabled).toBe(false);
    b.g1.on = true; solve();
    expect(b.ks.enabled).toBe(false);
  });

  it('refuses the reset while a contactor is welded', () => {
    const { b, solve } = build(MONITORED);
    pressReset(b, solve);
    b.plc.setOutput(0, true); solve();
    expect(b.m1.running).toBe(true);
    b.q1.welded = true; b.s0.pressed = true; solve();
    expect(b.m1.running).toBe(false);
    b.s0.pressed = false; solve();
    pressReset(b, solve);
    expect(b.ks.enabled).toBe(false);
  });
});

describe('functional checks', () => {
  const run = (user: readonly Pair[]) => {
    const { b, solve } = build(user);
    return [redundancyWorks(b, solve), monitoringWorks(b, solve)];
  };
  it('accept the taught wirings', () => {
    expect(run([...DUAL, RESET_DIRECT])).toEqual([true, false]);
    expect(run(MONITORED)).toEqual([true, true]);
    expect(run([])).toEqual([false, false]);
  });
  it('reject wirings that only look right', () => {
    // Q2 bypassed in the power circuit
    expect(run([...DUAL, RESET_DIRECT, ['Q1.2', 'M1.U']])).toEqual([false, false]);
    // channel 2 bridged instead of taken through the E-stop
    expect(run([...without(without(DUAL, 'KS1.S21'), 'S0.22'), ['KS1.S21', 'KS1.S22'], RESET_DIRECT])).toEqual([false, false]);
    // Q2 not in the feedback loop
    expect(run([...DUAL, ['S3.14', 'Q1.21'], ['Q1.22', 'KS1.S34']])).toEqual([true, false]);
    // feedback loop bypassed by the old direct wire
    expect(run([...MONITORED, RESET_DIRECT])).toEqual([true, false]);
    // reset button bypassed: nothing to press
    expect(run([...DUAL, ['KS1.S33', 'Q1.21'], ['Q1.22', 'Q2.21'], ['Q2.22', 'KS1.S34']])).toEqual([false, false]);
  });
});
