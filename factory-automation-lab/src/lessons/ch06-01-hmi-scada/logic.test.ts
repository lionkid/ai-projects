import { describe, expect, it } from 'vitest';
import {
  BIT, FeedbackMonitor, MotorCurrentRecorder, REG, TankStation, commandBindingWorks, compressDeadband, decodeTag,
  evaluateAlarm, feedbackBindingWorks, float32ToWords, judgeAlarm, judgeTrend, levelBindingWorks, readLevel,
  recordHighLevelEvent, spikeWidth, testTrend, type LevelBinding,
} from './logic';

const RIGHT: LevelBinding = { addr: REG.levelRaw, type: 'INT16', rawLo: 0, rawHi: 27648, euLo: 0, euHi: 2 };

describe('tags', () => {
  it('interprets the same words differently per type', () => {
    expect(decodeTag([0xffff], 0, 'INT16')).toBe(-1);
    expect(decodeTag([0xffff], 0, 'UINT16')).toBe(65535);
    expect(float32ToWords(25.5)).toEqual([0x41cc, 0]);
    expect(decodeTag([0x41cc, 0], 0, 'REAL32')).toBe(25.5);
    expect(decodeTag([1], 0, 'REAL32')).toBeNull();
  });
  it('shows the level only with the right address, type and scaling', () => {
    expect(readLevel(new TankStation({ level: 1 }).image(), RIGHT)).toBeCloseTo(1, 1);
    expect(levelBindingWorks(RIGHT)).toBe(true);
    expect(levelBindingWorks({ ...RIGHT, type: 'UINT16' })).toBe(true);     // same value below 32768
    expect(levelBindingWorks({ ...RIGHT, type: 'REAL32' })).toBe(false);
    expect(levelBindingWorks({ ...RIGHT, rawHi: 32767 })).toBe(false);
    expect(levelBindingWorks({ ...RIGHT, euHi: 100 })).toBe(false);
    for (const addr of [null, 0, 2, 3]) expect(levelBindingWorks({ ...RIGHT, addr })).toBe(false);
  });
});

describe('command and feedback', () => {
  it('accepts exactly one bit for each role', () => {
    const bits = [null, BIT.valveOpen, BIT.trip, BIT.cmd, BIT.run];
    expect(bits.filter(commandBindingWorks)).toEqual([BIT.cmd]);
    expect(bits.filter(feedbackBindingWorks)).toEqual([BIT.run]);
  });
  it('keeps the command but drops the feedback on a trip', () => {
    const st = new TankStation();
    st.trip();
    const { bits } = st.image();
    expect([bits[BIT.cmd], bits[BIT.run]]).toEqual([true, false]);
  });
  it('reports a mismatch only after the timeout', () => {
    const m = new FeedbackMonitor(1);
    expect(m.update(true, false, 5)).toBe(false);
    expect(m.update(true, false, 6)).toBe(true);
    expect(m.update(true, true, 6.5)).toBe(false);
  });
  it('keeps the level between the switching points', () => {
    const st = new TankStation();
    for (let k = 0; k < 12000; k++) {
      st.step(0.05);
      expect(st.level).toBeGreaterThan(0.8);
      expect(st.level).toBeLessThan(1.6);
    }
  });
});

describe('alarm', () => {
  const sc = recordHighLevelEvent();
  const judge = (deadband: number, onDelayS: number, offDelayS: number) =>
    judgeAlarm(sc, evaluateAlarm(sc.measured, { limit: sc.limit, deadband, onDelayS, offDelayS }));
  it('chatters without deadband and delay', () => expect(judge(0, 0, 0).count).toBeGreaterThan(10));
  it('accepts deadband, off-delay or a mix', () => {
    expect(judge(0.06, 1, 0).ok).toBe(true);
    expect(judge(0.05, 0, 0).ok).toBe(true);
    expect(judge(0, 0, 5).ok).toBe(true);
  });
  it('rejects settings that are too slow, never clear or never raise', () => {
    expect(judge(0.05, 5, 0).timely).toBe(false);
    expect(judge(0.15, 0, 0).clears).toBe(false);
    expect(judgeAlarm(sc, []).ok).toBe(false);
  });
});

describe('trend', () => {
  const recorder = new MotorCurrentRecorder();
  const starts = Array.from({ length: 40 }, (_, k) => 20 + 3.37 * k);
  it('has a spike of about two seconds', () => {
    const w = spikeWidth(recorder.record(63.4));
    expect(w).toBeGreaterThan(2);
    expect(w).toBeLessThan(2.4);
  });
  it('stores only changes larger than the deadband', () => {
    const pts = [1, 1.05, 1.3, 1.25, 1].map((v, t) => ({ t, v }));
    expect(compressDeadband(pts, 0.1).map((p) => p.t)).toEqual([0, 2, 4]);
  });
  it('accepts 2 s with a sensible deadband', () => expect(testTrend(recorder, starts, 2, 0.4).ok).toBe(true));
  it('rejects a slow or needlessly fast period and a wrong deadband', () => {
    const slow = testTrend(recorder, starts, 5, 0.4);
    expect(slow.caught).toBeGreaterThan(0);
    expect(slow.caught).toBeLessThan(40);
    expect(slow.ok).toBe(false);
    expect(testTrend(recorder, starts, 1, 0.4)).toMatchObject({ caught: 40, longest: false, ok: false });
    expect(testTrend(recorder, starts, 2, 0.02).ok).toBe(false);
    expect(testTrend(recorder, starts, 2, 2.4).kept).toBeLessThan(40);
    expect(judgeTrend(recorder.record(63.4), 10, 0).seenSampled).toBe(false);
  });
});
