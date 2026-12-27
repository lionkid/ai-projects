import { describe, expect, it } from 'vitest';
import {
  CUT_AT, CUT_S, CUT_TEST_S, LEVEL_FROM, LEVEL_H, LEVEL_TO, LevelLoop, STEP_AT, STEP_TEST_S, STEP_TO, SwitchMeter, TEMP_H,
  TEMP_TEST_S, TempLoop, Trace, cutResult, identify, levelResult, levelTestDone, offsetRemoved, offsetSeen, onOffOk, tempOk,
  tempResult, windupSeen,
} from './logic';

function onOff(hysteresis: number) {
  const loop = new LevelLoop(LEVEL_FROM), meter = new SwitchMeter();
  loop.setMode('onoff');
  loop.onoff.hysteresis = hysteresis;
  for (let k = 1; k <= 3000; k++) { loop.step(); meter.add(k * LEVEL_H, loop.out > 0, loop.pv); }
  expect(meter.full).toBe(true);
  return { perMinute: meter.count, swing: meter.swing };
}

function levelTest(kp: number, ti: number) {
  const loop = new LevelLoop(LEVEL_FROM);
  loop.setMode('pid');
  Object.assign(loop.pid, { kp, ti });
  loop.settleAt(LEVEL_FROM);
  loop.sp = LEVEL_TO;
  const tr = new Trace();
  for (let k = 1; !levelTestDone(tr, ti); k++) { loop.step(); tr.add(k * LEVEL_H, loop.level); }
  return levelResult(tr, loop.pid);
}

function tempTest(kp: number, ti: number) {
  const loop = new TempLoop();
  Object.assign(loop.pid, { kp, ti });
  loop.startSetpointStep();
  const tr = new Trace();
  for (let k = 1; k * TEMP_H <= TEMP_TEST_S; k++) { loop.step(); tr.add(k * TEMP_H, loop.pv); }
  return tempResult(tr, loop.pid);
}

describe('ON-OFF control', () => {
  it('trades switching frequency against swing', () => {
    expect(onOffOk(onOff(2))).toBe(false);          // factory setting: too many switches
    expect(onOffOk(onOff(16))).toBe(true);
    expect(onOffOk(onOff(40))).toBe(false);         // too much swing
  });
});

describe('P and PI on the level loop', () => {
  const p2 = levelTest(2, 0), p6 = levelTest(6, 0);
  it('P only leaves an offset that shrinks with Kp', () => {
    expect(p2.settled && p6.settled).toBe(true);
    expect(p2.offset).toBeGreaterThan(2);
    expect(p6.offset).toBeLessThan(p2.offset);
    expect(offsetSeen([p2])).toBe(false);
    expect(offsetSeen([p2, levelTest(3, 0)])).toBe(false);
    expect(offsetSeen([p2, p6])).toBe(true);
    // The largest gains leave a small offset, which still counts.
    expect(offsetSeen([levelTest(10, 0), levelTest(20, 0)])).toBe(true);
  });
  it('integral action removes it, but not when it is too strong', () => {
    expect(offsetRemoved(p6)).toBe(false);
    expect(offsetRemoved(levelTest(4, 30))).toBe(true);
    expect(offsetRemoved(levelTest(2, 3))).toBe(false);
  });
});

describe('tuning the temperature loop', () => {
  it('recovers K, tau and theta from the step test', () => {
    const loop = new TempLoop(), tr = new Trace();
    for (let t = 0; t < STEP_TEST_S;) { if (t >= STEP_AT) loop.pid.manualOutput = STEP_TO; loop.step(); t += TEMP_H; tr.add(t, loop.pv); }
    const f = identify(tr)!;
    expect(f.gain).toBeCloseTo(0.8, 1);
    expect(Math.abs(f.tau - 60)).toBeLessThan(2);
    expect(Math.abs(f.deadTime - 10)).toBeLessThan(0.5);
  });
  it('accepts lambda tuning and rejects factory values, Ziegler–Nichols and sluggish settings', () => {
    expect(tempOk(tempTest(3.8, 60))).toBe(true);
    expect(tempOk(tempTest(8, 15))).toBe(false);
    expect(tempOk(tempTest(6.75, 33))).toBe(false);
    expect(tempOk(tempTest(1, 60))).toBe(false);
  });
});

describe('faults', () => {
  it('wrong action runs away, the right one converges', () => {
    const loop = new LevelLoop(55);
    loop.setMode('pid');
    Object.assign(loop.pid, { kp: 4, ti: 20, action: 'direct' });
    loop.settleAt(55);
    loop.sp = 50;
    for (let k = 0; k < 60 / LEVEL_H; k++) loop.step();
    expect(loop.tank.overflow).toBe(true);
    loop.pid.action = 'reverse';
    for (let k = 0; k < 120 / LEVEL_H; k++) loop.step();
    expect(Math.abs(loop.pv - 50)).toBeLessThan(1);
  });
  it('without anti-windup the level overshoots badly after a supply failure', () => {
    const rows = [true, false].map((aw) => {
      const loop = new LevelLoop(LEVEL_TO), tr = new Trace();
      loop.setMode('pid');
      Object.assign(loop.pid, { kp: 4, ti: 20, antiWindup: aw ? 'clamp' : 'none' });
      loop.settleAt(LEVEL_TO);
      loop.sp = LEVEL_TO;
      for (let k = 1; k * LEVEL_H <= CUT_TEST_S; k++) {
        const t = k * LEVEL_H;
        loop.supply = t >= CUT_AT && t < CUT_AT + CUT_S ? 0 : 1;
        loop.step();
        tr.add(t, loop.level);
      }
      return cutResult(tr, aw);
    });
    expect(rows[0].peak).toBeLessThan(60);
    expect(windupSeen(rows)).toBe(true);
    expect(windupSeen([rows[1]])).toBe(false);
  });
});
