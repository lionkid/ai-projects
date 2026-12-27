import { describe, expect, it } from 'vitest';
import { topicMatches, type QoS } from '@/sim/mqtt';
import {
  ALARM_TOPIC, ENERGY_TOPIC, EdgeBench, PLANT_TOPICS, QosBench, STATUS_TOPIC, StatusBench, VOLTAGE_TOPIC,
  batchDuplicates, batchMissing, isExactlyOnce, judgeSubscription, sawDuplicate, sawLoss, type EdgeConfig, type QosBatch, type StatusConfig,
} from './logic';

describe('judgeSubscription', () => {
  const all = new Set(PLANT_TOPICS.map((t) => t.topic));
  const verdict = (filter: string) => judgeSubscription(all, new Set([...all].filter((t) => topicMatches(filter, t))));
  it('accepts any filter that yields exactly the temperatures', () => {
    expect(verdict('demo/plant1/filling/+/filler/temperature').ok).toBe(true);
    expect(verdict('+/+/+/+/+/temperature').ok).toBe(true);
  });
  it('rejects too wide, too narrow and undecided', () => {
    for (const f of ['#', 'demo/plant1/filling/#', 'demo/plant1/filling/line1/filler/temperature', '+/temperature']) expect(verdict(f).ok, f).toBe(false);
    expect(judgeSubscription(new Set(), new Set()).ok).toBe(false);
  });
});

describe('QosBench', () => {
  const run = (bench: QosBench, p: QoS, s: QoS, loss: number): QosBatch => {
    expect(bench.start(p, s, loss)).toBe(true);
    for (let i = 0; i < 1200 && bench.busy; i++) bench.advance(50);
    expect(bench.busy).toBe(false);
    return bench.batch!;
  };
  it('loses with QoS 0, duplicates with QoS 1, is exact with QoS 2, for many seeds', () => {
    for (let seed = 1; seed <= 15; seed++) {
      const b = new QosBench(seed);
      expect(sawLoss(run(b, 0, 0, 0.3))).toBe(true);
      const one = run(b, 1, 1, 0.3);
      expect(batchMissing(one)).toBe(0);
      expect(sawDuplicate(one)).toBe(true);
      expect(isExactlyOnce(run(b, 2, 2, 0.5))).toBe(true);
    }
  });
  it('uses the lower of the two QoS values', () => {
    const b = new QosBench();
    const r = run(b, 2, 0, 0.3);
    expect(r.effective).toBe(0);
    expect(batchMissing(r)).toBeGreaterThan(0);
    expect(isExactlyOnce(r)).toBe(false);
  });
  it('a perfect link proves nothing', () => {
    const b = new QosBench();
    const r = run(b, 0, 0, 0);
    expect(batchMissing(r) + batchDuplicates(r)).toBe(0);
    expect(sawLoss(r) || isExactlyOnce(r)).toBe(false);
    expect(isExactlyOnce(run(b, 2, 2, 0))).toBe(false);
  });
});

describe('StatusBench', () => {
  const good: StatusConfig = { retainBirth: true, willTopic: STATUS_TOPIC, willPayload: 'offline', willRetain: true, keepAliveS: 10 };
  const story = (c: StatusConfig): StatusBench => {
    const b = new StatusBench();
    b.apply(c); b.advance(1000); b.openViewer(); b.unplug(); b.advance(15_200); b.openViewer();
    return b;
  };
  it('completes only when birth and will are retained on the status topic', () => {
    expect(story(good).checksDone).toBe(true);
    expect(story({ ...good, retainBirth: false }).checks).toEqual({ freshOnline: false, detectsOffline: true, freshOffline: true });
    const stale = story({ ...good, willRetain: false });
    expect(stale.checks.freshOffline).toBe(false);
    expect(stale.shownB).toBe('online');
    expect(story({ ...good, willTopic: ALARM_TOPIC }).checks.detectsOffline).toBe(false);
    expect(story({ ...good, willTopic: '' }).checks.detectsOffline).toBe(false);
    expect(story({ ...good, willPayload: 'dead' }).checksDone).toBe(false);
  });
  it('does not publish the will after an orderly DISCONNECT, and clears old retained states', () => {
    const b = new StatusBench();
    b.apply(good); b.shutdown(); b.advance(60_000);
    expect(b.shownA).toBe('online');
    b.apply({ ...good, retainBirth: false });
    expect(b.broker.retained).toHaveLength(0);
    b.openViewer();
    expect(b.checks.freshOnline).toBe(false);
  });
  it('re-applying while the broker still believes in the dead link ends up online', () => {
    const b = new StatusBench();
    b.apply(good); b.unplug(); b.apply(good);
    expect(b.shownA).toBe('online');
    expect(b.broker.retained.map((r) => r.payload)).toEqual(['online']);
  });
});

describe('EdgeBench', () => {
  const good: EdgeConfig = { voltageTopic: VOLTAGE_TOPIC, voltageDeadband: 1, energyTopic: ENERGY_TOPIC, energyDeadband: 0, format: 'json', bufferSize: 500 };
  const story = (c: EdgeConfig, before = 12_000) => {
    const b = new EdgeBench();
    b.advance(3000);
    expect(b.apply(c)).toBeNull();
    b.advance(before); expect(b.startOutage()).toBe(true); b.advance(33_000);
    return b.verdict();
  };
  it('accepts a sound configuration whatever the moment of the outage', () => {
    for (const before of [9000, 14_000, 23_000, 31_000, 44_000]) {
      for (const voltageDeadband of [0.5, 1, 2]) expect(story({ ...good, voltageDeadband }, before), `${before}/${voltageDeadband}`).toEqual({ values: true, quiet: true, backfilled: true, ordered: true, ok: true });
    }
  });
  it('tolerates time stamps rounded up to the next millisecond', () => {
    const b = new EdgeBench();
    b.advance(1683.9999999);
    b.apply(good); b.advance(12_000);
    expect(b.verdict().values).toBe(true);
  });
  it('rejects each single mistake', () => {
    expect(story({ ...good, voltageTopic: ENERGY_TOPIC, energyTopic: VOLTAGE_TOPIC }).values).toBe(false);
    expect(story({ ...good, voltageTopic: 'Voltage' }).ok).toBe(false);
    expect(story({ ...good, voltageDeadband: 0 }).quiet).toBe(false);
    expect(story({ ...good, voltageDeadband: 10 }).ok).toBe(false);
    expect(story({ ...good, bufferSize: 0 }).backfilled).toBe(false);
    expect(story({ ...good, bufferSize: 10 }).backfilled).toBe(false);
    expect(story({ ...good, format: 'raw' }).backfilled).toBe(false);
  });
  it('explains an unusable topic', () => {
    expect(new EdgeBench().apply({ ...good, voltageTopic: 'demo/+/voltage' })).toBeTruthy();
    expect(new EdgeBench().apply({ ...good, energyTopic: VOLTAGE_TOPIC })).toBeTruthy();
  });
});
