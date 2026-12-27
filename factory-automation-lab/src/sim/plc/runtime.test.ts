import { describe, it, expect } from 'vitest';
import { PlcRuntime, runScenario, describePlcFault } from './runtime';
import type { PlcCallback, ScenarioStep } from './runtime';
import { ld } from './ladderText';
import { TagTable } from './tags';
import type { TagDef } from './tags';

const TAGS: TagDef[] = [
  { name: 'Start', type: 'BOOL', kind: 'input', address: '%I0.0' },
  { name: 'StopPB', type: 'BOOL', kind: 'input', address: '%I0.1', initial: true }, // NC button: TRUE while released
  { name: 'Sensor', type: 'BOOL', kind: 'input', address: '%I0.2' },
  { name: 'Level', type: 'INT', kind: 'input', address: '%IW2' },
  { name: 'Motor', type: 'BOOL', kind: 'output', address: '%Q0.0' },
  { name: 'Lamp', type: 'BOOL', kind: 'output', address: '%Q0.1' },
  { name: 'Speed', type: 'INT', kind: 'output', address: '%QW2' },
  { name: 'Count', type: 'INT' },
  { name: 'Total', type: 'DINT', retain: true },
];
const SEAL_IN = '(Start | Motor) & StopPB => Motor';
const make = (text = SEAL_IN, opts: { scanMs?: number; watchdogMs?: number } = {}): PlcRuntime => {
  const plc = new PlcRuntime({ tags: TAGS, scanMs: 10, ...opts });
  plc.load('main', ld(text));
  return plc;
};

describe('process image', () => {
  it('the program sees an input only after the next input read', () => {
    const plc = make();
    plc.setInput('Start', true);
    expect(plc.getInput('Start')).toBe(true); // physical input
    expect(plc.tags.bool('Start')).toBe(false); // input image: not read yet
    plc.readInputs();
    expect(plc.tags.bool('Start')).toBe(true);
  });

  it('outputs change only when the scan writes them at its end', () => {
    const plc = make();
    plc.setInput('Start', true);
    plc.readInputs();
    plc.execute();
    expect(plc.tags.bool('Motor')).toBe(true); // output image already TRUE
    expect(plc.getOutput('Motor')).toBe(false); // physical output still off
    expect(plc.scanCount).toBe(0);
    plc.writeOutputs();
    expect(plc.getOutput('Motor')).toBe(true);
    expect([plc.scanCount, plc.timeMs]).toEqual([1, 10]);
  });

  it('an input pulse that falls between two input reads is never seen', () => {
    const plc = make('Start => S Lamp');
    plc.scan(); // reads Start = FALSE
    plc.setInput('Start', true); // the pulse starts …
    plc.setInput('Start', false); // … and ends before the next scan
    plc.scan();
    expect(plc.getOutput('Lamp')).toBe(false);

    // The same with time: 10 ms scans, a 4 ms pulse from t = 3 ms to t = 7 ms.
    const p2 = make('Start => S Lamp');
    expect(p2.advance(3)).toBe(0);
    p2.setInput('Start', true);
    expect(p2.advance(4)).toBe(0);
    p2.setInput('Start', false);
    expect(p2.advance(3)).toBe(1); // the scan at t = 10 ms samples FALSE
    p2.advance(50);
    expect(p2.getOutput('Lamp')).toBe(false);

    // A pulse that is still there when a scan samples the inputs is latched.
    const p3 = make('Start => S Lamp');
    p3.advance(8);
    p3.setInput('Start', true);
    p3.advance(4); // scan at t = 10 ms
    p3.setInput('Start', false);
    p3.advance(20);
    expect(p3.getOutput('Lamp')).toBe(true);
  });

  it('an input change during execution does not disturb the running scan', () => {
    const seen: boolean[] = [];
    const plc = new PlcRuntime({ tags: TAGS });
    const flipInput: PlcCallback = () => { plc.setInput('Start', true); };
    plc.load('a', flipInput);
    plc.load('b', (ctx) => { seen.push(ctx.tags.bool('Start')); });
    plc.scan();
    plc.scan();
    expect(seen).toEqual([false, true]);
  });

  it('numeric inputs and outputs go through the image as well', () => {
    const plc = make('Level > 100 => MOV Level Speed');
    plc.setInput('Level', 250);
    plc.scan();
    expect(plc.getOutput('Speed')).toBe(250);
    expect(plc.inputs()).toEqual({ Start: false, StopPB: true, Sensor: false, Level: 250 });
    expect(plc.outputs()).toEqual({ Motor: false, Lamp: false, Speed: 250 });
  });

  it('setInput / getOutput insist on the right kind of tag', () => {
    const plc = make();
    expect(() => plc.setInput('Motor', true)).toThrow(/not an input/);
    expect(() => plc.getOutput('Start')).toThrow(/not an output/);
    expect(() => plc.setInput('Nope', true)).toThrow(/Unknown PLC tag/);
    plc.setInput('%I0.0', 1); // by address, coerced to BOOL
    expect(plc.getInput('start')).toBe(true);
  });
});

describe('scan cycle', () => {
  it('stepPhase walks read → execute → write and scan() completes a started cycle', () => {
    const plc = make();
    expect(plc.phase).toBe('read-inputs');
    expect(plc.stepPhase()).toBe('read-inputs');
    expect(plc.phase).toBe('execute');
    expect(plc.stepPhase()).toBe('execute');
    expect(plc.stepPhase()).toBe('write-outputs');
    expect([plc.phase, plc.scanCount]).toEqual(['read-inputs', 1]);
    plc.stepPhase(); // a new scan has read its inputs …
    plc.setInput('Start', true); // … so this press is too late for it
    expect(plc.scan()).toBe(true);
    expect([plc.scanCount, plc.getOutput('Motor')]).toEqual([2, false]);
    plc.scan();
    expect(plc.getOutput('Motor')).toBe(true);
  });

  it('advance() runs whole scans and carries the remainder', () => {
    const plc = make();
    expect(plc.advance(25)).toBe(2);
    expect(plc.advance(4)).toBe(0);
    expect(plc.advance(1)).toBe(1);
    expect([plc.scanCount, plc.timeMs]).toEqual([3, 30]);
    let n = 0;
    for (let k = 0; k < 60; k++) n += plc.advance(1000 / 60); // one second of 60 Hz frames
    expect(n).toBe(100);
    expect(plc.advance(-5)).toBe(0);
    expect(plc.advance(NaN)).toBe(0);
  });

  it('advance() does not replay a long pause scan by scan', () => {
    const plc = new PlcRuntime({ tags: TAGS, scanMs: 1, maxScansPerAdvance: 50 });
    expect(plc.advance(60_000)).toBe(50);
    expect(plc.advance(1)).toBe(1);
  });

  it('timers advance by the scan time', () => {
    const plc = make('Start => TON T1 100ms ; T1.Q => Lamp', { scanMs: 20 });
    plc.setInput('Start', true);
    const lamp: boolean[] = [];
    for (let k = 0; k < 7; k++) { plc.scan(); lamp.push(plc.getOutput('Lamp') as boolean); }
    // ET: 0, 20, 40, 60, 80, 100 → Q in the 6th scan
    expect(lamp).toEqual([false, false, false, false, false, true, true]);
    expect(plc.tags.num('T1.ET')).toBe(100);
  });

  it('units run in load order; replacing one keeps its position and its ladder memory', () => {
    const order: string[] = [];
    const plc = new PlcRuntime({ tags: TAGS });
    plc.load('first', () => { order.push('first'); });
    plc.load('ladder', ld('Start => TON T1 1s'));
    plc.load('last', () => { order.push('last'); });
    plc.setInput('Start', true);
    plc.advance(50);
    expect(plc.tags.num('T1.ET')).toBe(40);
    plc.load('ladder', ld('Start => TON T1 1s ; T1.Q => Lamp')); // an online edit
    plc.load('first', () => { order.push('FIRST'); });
    plc.scan();
    expect(plc.tags.num('T1.ET')).toBe(50); // the timer kept running
    expect(order.slice(-2)).toEqual(['FIRST', 'last']);
    expect(plc.unitList()).toEqual([{ name: 'first', kind: 'callback' }, { name: 'ladder', kind: 'ladder' }, { name: 'last', kind: 'callback' }]);
    expect(plc.unload('first')).toBe(true);
    expect(plc.unload('first')).toBe(false);
    expect(plc.program('ladder')).toEqual(ld('Start => TON T1 1s ; T1.Q => Lamp'));
  });

  it('lastTrace is the power flow of the latest scan', () => {
    const plc = make();
    expect(plc.lastTrace).toBeNull();
    plc.setInput('Start', true);
    plc.scan();
    expect(plc.lastTrace?.rungs).toEqual([true]);
    expect(plc.trace('main')?.inputs['r0.in.0.0']).toEqual({ in: true, out: true });
    expect(plc.trace('nope')).toBeNull();
  });

  it('callbacks get the scan context; FirstScan is TRUE for one scan after a restart', () => {
    const tags = new TagTable([...TAGS, { name: 'FirstScan', type: 'BOOL' }]);
    const plc = new PlcRuntime({ tags, scanMs: 5 });
    const log: string[] = [];
    plc.load('cb', (ctx) => { log.push(`${ctx.scanCount}/${ctx.timeMs}/${ctx.dtMs}/${ctx.firstScan}`); });
    plc.load('main', ld('FirstScan => ADD Count 1 Count'));
    plc.scan(); plc.scan(); plc.scan();
    expect(log).toEqual(['0/0/5/true', '1/5/5/false', '2/10/5/false']);
    expect(tags.num('Count')).toBe(1);
  });

  it('rejects a scan time that is not positive', () => {
    expect(() => new PlcRuntime({ scanMs: 0 })).toThrow(RangeError);
    const plc = make();
    expect(() => { plc.scanMs = -1; }).toThrow(RangeError);
    plc.scanMs = 2.5;
    expect(plc.scanMs).toBe(2.5);
  });
});

describe('RUN / STOP and restarts', () => {
  it('STOP switches the outputs off and nothing executes', () => {
    const plc = make();
    plc.setInput('Start', true);
    plc.scan();
    expect(plc.getOutput('Motor')).toBe(true);
    plc.mode = 'STOP';
    expect(plc.getOutput('Motor')).toBe(false);
    expect(plc.scan()).toBe(false);
    expect(plc.advance(100)).toBe(0);
    expect(plc.stepPhase()).toBeNull();
    expect(plc.scanCount).toBe(1);
  });

  it('STOP → RUN is a warm restart: the seal-in does not come back by itself, retentive tags survive', () => {
    const plc = make(`${SEAL_IN} ; P(Sensor) => CTU C1 10, ADD Total 1 Total ; Motor => TON T1 1s`);
    plc.setInput('Start', true); plc.setInput('Sensor', true);
    plc.scan();
    plc.setInput('Start', false);
    plc.advance(100);
    expect([plc.getOutput('Motor'), plc.tags.num('C1.CV'), plc.tags.num('Total'), plc.tags.num('T1.ET')]).toEqual([true, 1, 1, 100]);
    plc.setMode('STOP');
    plc.setMode('RUN');
    expect(plc.tags.bool('Motor')).toBe(false);
    plc.setInput('Sensor', false);
    plc.scan();
    expect([plc.getOutput('Motor'), plc.tags.num('C1.CV'), plc.tags.num('T1.ET')]).toEqual([false, 0, 0]);
    expect(plc.tags.num('Total')).toBe(1); // retain
    expect(plc.scanCount).toBe(12); // the counter of completed scans keeps running over a warm restart
  });

  it('restart("cold") clears everything but leaves the physical inputs alone; reset() also restores those', () => {
    const plc = make(`${SEAL_IN} ; Motor => ADD Total 1 Total`);
    plc.setInput('Start', true);
    plc.force('Lamp', true);
    plc.advance(30);
    expect(plc.tags.num('Total')).toBe(3);
    plc.restart('cold');
    expect([plc.tags.num('Total'), plc.scanCount, plc.timeMs, plc.getOutput('Motor')]).toEqual([0, 0, 0, false]);
    expect(plc.getInput('Start')).toBe(true); // the button is still held
    plc.scan();
    expect(plc.getOutput('Motor')).toBe(true);
    expect(plc.getOutput('Lamp')).toBe(true); // still forced
    plc.reset();
    expect([plc.getInput('Start'), plc.getInput('StopPB'), plc.forces()]).toEqual([false, true, {}]);
    plc.scan();
    expect([plc.getOutput('Motor'), plc.getOutput('Lamp')]).toEqual([false, false]);
  });

  it('a runtime constructed in STOP returns to STOP on reset()', () => {
    const plc = new PlcRuntime({ tags: TAGS, mode: 'STOP' });
    expect(plc.mode).toBe('STOP');
    plc.mode = 'RUN';
    plc.reset();
    expect(plc.mode).toBe('STOP');
  });
});

describe('force', () => {
  it('a forced input replaces the physical input in the image', () => {
    const plc = make();
    plc.force('Start', true);
    plc.scan();
    expect([plc.getInput('Start'), plc.tags.bool('Start'), plc.getOutput('Motor')]).toEqual([false, true, true]);
    expect(plc.forcedValue('Start')).toBe(true);
    expect(plc.forces()).toEqual({ Start: true });
    plc.force('Start', undefined);
    plc.force('StopPB', false);
    plc.scan();
    expect(plc.getOutput('Motor')).toBe(false);
  });

  it('a forced output drives the terminal while the program keeps its own result', () => {
    const plc = make();
    plc.force('Motor', true);
    plc.scan();
    expect([plc.tags.bool('Motor'), plc.getOutput('Motor')]).toEqual([false, true]);
    plc.setMode('STOP');
    expect(plc.getOutput('Motor')).toBe(false); // forces do not drive outputs in STOP
    plc.setMode('RUN');
    plc.scan();
    expect(plc.getOutput('Motor')).toBe(true);
    plc.force('Motor', undefined);
    plc.scan();
    expect(plc.getOutput('Motor')).toBe(false);
  });

  it('a forced memory tag is rewritten around every execution', () => {
    const plc = make('Start => ADD Count 1 Count ; Count > 5 => Lamp');
    plc.setInput('Start', true);
    plc.force('Count', 9);
    plc.scan();
    expect(plc.tags.num('Count')).toBe(9); // the program added 1, the force wrote 9 back
    expect(plc.getOutput('Lamp')).toBe(true);
    expect(() => plc.force('Nope', 1)).toThrow(/Unknown/);
  });
});

describe('faults', () => {
  it('a unit that reports a fault stops the controller and switches the outputs off', () => {
    const plc = make();
    plc.load('bad', (ctx) => (ctx.tags.bool('Sensor') ? { fault: { code: 'div-by-zero', line: 7, detail: 'division by zero' } } : undefined));
    plc.load('after', (ctx) => { ctx.tags.set('Count', ctx.tags.num('Count') + 1); });
    plc.setInput('Start', true);
    plc.scan();
    expect([plc.getOutput('Motor'), plc.tags.num('Count')]).toEqual([true, 1]);
    plc.setInput('Sensor', true);
    expect(plc.scan()).toBe(false);
    expect(plc.fault).toEqual({ code: 'program-fault', unit: 'bad', cause: 'div-by-zero', line: 7, detail: 'division by zero', scan: 1 });
    expect([plc.mode, plc.getOutput('Motor')]).toEqual(['STOP', false]);
    expect(plc.tags.num('Count')).toBe(1); // units after the faulty one did not run
    expect(describePlcFault(plc.fault!)).toContain('第 7 行');
    plc.setInput('Sensor', false);
    plc.mode = 'RUN'; // acknowledges the fault
    expect(plc.fault).toBeNull();
    expect(plc.scan()).toBe(true);
  });

  it('a loop that does not end is a watchdog fault', () => {
    const plc = make();
    plc.load('loop', () => ({ fault: { code: 'loop-limit', line: 3, detail: 'loop limit exceeded' } }));
    expect(plc.advance(100)).toBe(1);
    expect(plc.fault).toMatchObject({ code: 'watchdog', cause: 'loop-limit', unit: 'loop', line: 3 });
    expect(describePlcFault(plc.fault!)).toContain('Watchdog');
  });

  it('a scan time above the watchdog limit trips the watchdog', () => {
    const plc = make(SEAL_IN, { scanMs: 10, watchdogMs: 150 });
    plc.setInput('Start', true);
    expect(plc.scan()).toBe(true);
    plc.scanMs = 200;
    expect(plc.scan()).toBe(false);
    expect(plc.fault).toMatchObject({ code: 'watchdog', cause: 'cycle-time', unit: '' });
    expect(plc.getOutput('Motor')).toBe(false);
    plc.scanMs = 100;
    plc.restart('warm');
    expect(plc.scan()).toBe(true);
  });
});

describe('runScenario', () => {
  const steps: ScenarioStep[] = [
    { label: 'idle', expect: { Motor: false } },
    { label: 'press start', set: { Start: true }, expect: { Motor: true } },
    { label: 'release start', set: { Start: false }, scans: 5, expect: { Motor: true } },
    { label: 'press stop', set: { StopPB: false }, expect: { Motor: false } },
    { label: 'release stop', set: { StopPB: true }, ms: 35, expect: { Motor: false } },
  ];

  it('passes for a correct seal-in program', () => {
    const plc = make();
    expect(runScenario(plc, steps)).toEqual({ ok: true, mismatches: [], fault: null });
    expect(plc.scanCount).toBe(1 + 1 + 5 + 1 + 4);
  });

  it('pinpoints what a wrong program does differently', () => {
    const r = runScenario(make('Start & StopPB => Motor'), steps); // no seal-in branch
    expect(r.ok).toBe(false);
    expect(r.mismatches).toEqual([{ step: 2, label: 'release start', tag: 'Motor', expected: true, actual: false }]);
  });

  it('can preset and check memory tags, and reports faults', () => {
    const plc = make('Start => ADD Count 1 Count');
    expect(runScenario(plc, [{ set: { Count: 40, Start: true }, scans: 2, expect: { Count: 42 } }]).ok).toBe(true);
    plc.load('bad', () => ({ fault: { code: 'x', detail: 'boom' } }));
    const r = runScenario(plc, [{ expect: { Count: 0 } }]);
    expect(r.ok).toBe(false);
    expect(r.fault?.cause).toBe('x');
  });
});
