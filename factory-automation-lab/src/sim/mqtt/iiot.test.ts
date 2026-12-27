import { describe, expect, it } from 'vitest';
import {
  EdgeGateway, MqttBroker, REBIRTH_METRIC, describeGatewayEvent, describeSparkplugHostIssue, SPARKPLUG_DATA_TYPE_CODES, SparkplugEdgeNode, SparkplugHost, UNS_LEVELS,
  buildUnsTopic, checkMappings, checkSparkplugTopic, decodeSparkplugPayload, describeMappingIssue, describeSparkplugMessageType, describeSparkplugTopicIssue, describeUnsIssue,
  encodeSparkplugPayload, formatTagPayload, parseSparkplugTopic, parseUnsTopic, sparkplugStateTopic, sparkplugTopic, validateUnsTopic,
  SPARKPLUG_MESSAGE_TYPES, type MqttClient, type SparkplugPayload, type TagMapping,
} from './index';

const BASE = 'acme/taipei/bottling/line1/filler';
const STATUS = 'acme/taipei/bottling/line1/gateway/status';

function connect(broker: MqttBroker, clientId: string, extra: object = {}): MqttClient {
  const r = broker.connect({ clientId, ...extra });
  if (!r.ok) throw new Error(r.detail);
  return r.client;
}
/** A subscriber that records `[topic, payload]` of everything matching the filter. */
function listen(broker: MqttBroker, filter: string, clientId = 'listener'): [string, string][] {
  const seen: [string, string][] = [];
  const c = connect(broker, clientId);
  c.onMessage((m) => seen.push([m.topic, m.payload]));
  c.subscribe(filter, 1);
  return seen;
}

describe('edge gateway: tag → topic mapping', () => {
  const mappings: TagMapping[] = [
    { tag: 'speed', topic: `${BASE}/speed`, deadband: 0.5, unit: 'bottles/min', decimals: 1 },
    { tag: 'running', topic: `${BASE}/running`, format: 'raw', retain: true },
    { tag: 'count', topic: `${BASE}/count`, mode: 'interval', intervalMs: 5000, qos: 1 },
  ];
  it('publishes on change with a deadband, or at an interval, as JSON or raw text', () => {
    const broker = new MqttBroker();
    const seen = listen(broker, 'acme/#');
    const plc: Record<string, number | boolean> = { speed: 100, running: true, count: 0 };
    const gw = new EdgeGateway({ uplink: connect(broker, 'gw'), read: (tag) => plc[tag], mappings });
    expect(gw.check()).toEqual([]);
    gw.tick(0); // the first scan reports everything
    expect(seen).toEqual([
      [`${BASE}/speed`, '{"value":100,"unit":"bottles/min","quality":"good","timestamp":"2025-01-06T08:00:00.000Z"}'],
      [`${BASE}/running`, 'true'],
      [`${BASE}/count`, '{"value":0,"quality":"good","timestamp":"2025-01-06T08:00:00.000Z"}'],
    ]);
    plc.speed = 100.3; // inside the deadband of 0.5
    gw.tick(1000);
    expect(seen).toHaveLength(3);
    plc.speed = 100.64; // 0.64 away from the last reported value; rounded to one decimal
    gw.tick(2000);
    expect(seen[3]).toEqual([`${BASE}/speed`, '{"value":100.6,"unit":"bottles/min","quality":"good","timestamp":"2025-01-06T08:00:02.000Z"}']);
    plc.running = false;
    gw.tick(3000);
    expect(seen[4]).toEqual([`${BASE}/running`, 'false']);
    gw.tick(4000);
    expect(seen).toHaveLength(5);
    gw.tick(5000); // the interval tag is sent again although it did not change
    expect(seen[5]).toEqual([`${BASE}/count`, '{"value":0,"quality":"good","timestamp":"2025-01-06T08:00:05.000Z"}']);
    expect(gw.stats).toEqual({ scans: 6, published: 6, replayed: 0, buffered: 0, dropped: 0, suppressed: 1, readErrors: 0 });
    expect(broker.retained.map((r) => [r.topic, r.payload])).toEqual([[`${BASE}/running`, 'false']]);
    gw.tick(4000); // time does not run backwards
    expect(gw.nowMs).toBe(5000);
  });
  it('runs every scan that is due and converts raw counts to engineering units', () => {
    const broker = new MqttBroker();
    const seen = listen(broker, 'acme/#');
    let raw = 456;
    const gw = new EdgeGateway({ uplink: connect(broker, 'gw'), read: () => raw, scanIntervalMs: 500, mappings: [{ tag: 'AI0', topic: `${BASE}/temperature`, format: 'raw', scale: 0.1, offset: -20, decimals: 1, mode: 'interval', intervalMs: 1000 }] });
    gw.tick(100); // the first tick starts the scan cycle
    raw = 460;
    gw.tick(2300); // scans at 600, 1100, 1600, 2100; the 1 s interval lets 1100 and 2100 through
    expect(seen.map((m) => m[1])).toEqual(['25.6', '26', '26']);
    expect(gw.stats.scans).toBe(5);
    expect(formatTagPayload({ format: 'raw' }, null, 'bad', '')).toBe('');
    expect(formatTagPayload({ unit: '°C' }, 21.5, 'uncertain', '2025-01-06T08:00:00.000Z')).toBe('{"value":21.5,"unit":"°C","quality":"uncertain","timestamp":"2025-01-06T08:00:00.000Z"}');
  });
  it('reports a tag that cannot be read as quality "bad", once', () => {
    const broker = new MqttBroker();
    const seen = listen(broker, 'acme/#');
    let answer: number | undefined = 7;
    const gw = new EdgeGateway({ uplink: connect(broker, 'gw'), read: () => answer, mappings: [{ tag: 'level', topic: `${BASE}/level` }, { tag: 'level-raw', topic: `${BASE}/level-raw`, format: 'raw' }] });
    gw.tick(0);
    answer = undefined; // the device stops answering
    gw.tick(1000);
    gw.tick(2000);
    answer = 7;
    gw.tick(3000);
    expect(seen.map((m) => m[1])).toEqual([
      '{"value":7,"quality":"good","timestamp":"2025-01-06T08:00:00.000Z"}', '7',
      '{"value":null,"quality":"bad","timestamp":"2025-01-06T08:00:01.000Z"}', // the raw topic cannot express this and stays silent
      '{"value":7,"quality":"good","timestamp":"2025-01-06T08:00:03.000Z"}', '7',
    ]);
    expect(gw.stats.readErrors).toBe(4);
    expect(gw.events.filter((e) => e.kind === 'read-error')).toHaveLength(2);
  });
  it('passes on the quality and time stamp of the source', () => {
    const broker = new MqttBroker();
    const seen = listen(broker, 'acme/#');
    const gw = new EdgeGateway({ uplink: connect(broker, 'gw'), read: () => ({ value: 3, quality: 'uncertain', timestampMs: 250 }), mappings: [{ tag: 't', topic: `${BASE}/t` }] });
    gw.tick(1000);
    expect(seen[0][1]).toBe('{"value":3,"quality":"uncertain","timestamp":"2025-01-06T08:00:00.250Z"}');
  });
  it('checks the mapping table', () => {
    const issues = checkMappings([
      { tag: 'a', topic: 'plant/a' }, { tag: 'b', topic: 'plant/a' }, { tag: 'a', topic: 'plant/c' }, { tag: 'd', topic: 'plant/+/d' },
      { tag: 'e', topic: 'plant/e', deadband: -1 }, { tag: 'f', topic: 'plant/f', mode: 'interval', intervalMs: 200 },
    ]);
    expect(issues.map((i) => [i.index, i.code])).toEqual([[1, 'duplicate-topic'], [2, 'duplicate-tag'], [3, 'invalid-topic'], [4, 'negative-deadband'], [5, 'interval-too-short']]);
    for (const i of issues) expect(describeMappingIssue(i).length).toBeGreaterThan(8);
  });
});

describe('edge gateway: store and forward', () => {
  function rig(options: { bufferSize?: number; replayPerTick?: number } = {}) {
    const broker = new MqttBroker();
    const seen = listen(broker, 'acme/#');
    const uplink = connect(broker, 'gw', { keepAliveS: 2, will: EdgeGateway.will(STATUS) });
    const plc = { count: 0 };
    const gw = new EdgeGateway({ uplink, read: () => plc.count, mappings: [{ tag: 'count', topic: `${BASE}/count`, qos: 1 }], statusTopic: STATUS, ...options });
    const step = (tMs: number, count?: number): void => { if (count !== undefined) plc.count = count; broker.tick(tMs); gw.tick(tMs); };
    const values = (): unknown[] => seen.filter((m) => m[0].endsWith('/count')).map((m) => [JSON.parse(m[1]).value, JSON.parse(m[1]).timestamp.slice(17, 19)]);
    return { broker, seen, uplink, gw, step, values };
  }
  it('replays what was measured during an outage, oldest first, with the original time stamps', () => {
    const { seen, uplink, gw, step, values } = rig();
    step(0, 0);
    uplink.dropConnection(); // the cable is pulled
    step(1000, 1);
    step(2000, 2);
    step(3000, 3);
    expect(values()).toEqual([[0, '00']]);
    expect(gw.buffer.map((m) => [m.tMs, m.payload.includes('"value":' + m.tMs / 1000)])).toEqual([[1000, true], [2000, true], [3000, true]]);
    expect(gw.stats).toMatchObject({ published: 1, buffered: 3, replayed: 0, dropped: 0 });
    expect(uplink.reconnect().ok).toBe(true);
    step(4000, 4);
    // 1, 2, 3 arrive late but in order, each with the second it was measured in; then the live value.
    expect(values()).toEqual([[0, '00'], [1, '01'], [2, '02'], [3, '03'], [4, '04']]);
    expect(gw.stats).toMatchObject({ published: 5, buffered: 0, replayed: 3, dropped: 0 });
    expect(gw.buffer).toEqual([]);
    // The status topic tells the story: online, offline (the broker's last will after 1.5 × keep-alive = 3 s), online again.
    expect(seen.filter((m) => m[0] === STATUS).map((m) => m[1])).toEqual(['online', 'offline', 'online']);
    expect(seen.findIndex((m) => m[1] === 'offline')).toBeLessThan(seen.findIndex((m) => m[1].includes('"value":1')));
    expect(gw.events.map((e) => e.kind).filter((k) => k !== 'published')).toEqual(['uplink-up', 'uplink-down', 'stored', 'stored', 'stored', 'uplink-up', 'replayed', 'replayed', 'replayed']);
    for (const e of gw.events) expect(describeGatewayEvent(e).length).toBeGreaterThan(3);
    expect(describeGatewayEvent(gw.events.find((e) => e.kind === 'stored')!)).toContain(`${BASE}/count`);
  });
  it('tells listeners what it does', () => {
    const { uplink, gw, step } = rig({ bufferSize: 1 });
    const kinds: string[] = [];
    const off = gw.onEvent((e) => kinds.push(e.kind));
    step(0, 0);
    uplink.dropConnection();
    step(1000, 1);
    step(2000, 2); // the buffer holds one value: the older one is dropped
    off();
    step(3000, 3);
    expect(kinds).toEqual(['uplink-up', 'published', 'uplink-down', 'stored', 'stored', 'dropped']);
    expect(describeGatewayEvent(gw.events.find((e) => e.kind === 'dropped')!)).toContain('遺失');
  });
  it('drops the oldest values when the buffer is full', () => {
    const { uplink, gw, step, values } = rig({ bufferSize: 2 });
    step(0, 0);
    uplink.dropConnection();
    for (let k = 1; k <= 4; k++) step(1000 * k, k);
    expect(gw.buffer.map((m) => m.tMs)).toEqual([3000, 4000]);
    expect(gw.stats).toMatchObject({ buffered: 2, dropped: 2 });
    uplink.reconnect();
    step(5000);
    expect(values()).toEqual([[0, '00'], [3, '03'], [4, '04']]);
  });
  it('loses everything measured offline when store-and-forward is off', () => {
    const { uplink, gw, step, values } = rig({ bufferSize: 0 });
    step(0, 0);
    uplink.dropConnection();
    step(1000, 1);
    step(2000, 2);
    uplink.reconnect();
    step(3000, 3);
    expect(values()).toEqual([[0, '00'], [3, '03']]);
    expect(gw.stats).toMatchObject({ dropped: 2, replayed: 0 });
  });
  it('can forward a few messages per tick and still keeps the order', () => {
    const { uplink, gw, step, values } = rig({ replayPerTick: 2 });
    step(0, 0);
    uplink.dropConnection();
    for (let k = 1; k <= 3; k++) step(1000 * k, k);
    uplink.reconnect();
    step(4000, 4); // forwards 1 and 2; the new value 4 has to queue behind 3
    expect(values()).toEqual([[0, '00'], [1, '01'], [2, '02']]);
    expect(gw.buffer.map((m) => m.tMs)).toEqual([3000, 4000]);
    step(5000);
    expect(values()).toEqual([[0, '00'], [1, '01'], [2, '02'], [3, '03'], [4, '04']]);
  });
});

describe('unified namespace naming', () => {
  it('builds and parses topics along the ISA-95 hierarchy', () => {
    expect(UNS_LEVELS).toEqual(['enterprise', 'site', 'area', 'line', 'cell']);
    const path = { enterprise: 'acme', site: 'taipei', area: 'bottling', line: 'line1', cell: 'filler', tag: ['speed'] };
    expect(buildUnsTopic(path)).toBe('acme/taipei/bottling/line1/filler/speed');
    expect(parseUnsTopic('acme/taipei/bottling/line1/filler/speed')).toEqual(path);
    expect(buildUnsTopic({ enterprise: 'acme', site: 'taipei', area: 'bottling', line: 'line1' })).toBe('acme/taipei/bottling/line1');
    expect(parseUnsTopic('acme/taipei/bottling/line1')).toEqual({ enterprise: 'acme', site: 'taipei', area: 'bottling', line: 'line1' });
    expect(parseUnsTopic('acme/taipei/bottling/line1/filler/state/alarm')?.tag).toEqual(['state', 'alarm']);
    expect(parseUnsTopic('line1/speed')).toBeNull();
  });
  it('checks the naming convention', () => {
    const codes = (topic: string, rules = {}): string[] => validateUnsTopic(topic, rules).map((i) => i.code);
    expect(codes('acme/taipei/bottling/line1/filler/speed')).toEqual([]);
    expect(codes('acme/taipei/bottling/line1/filler_2/fill-volume')).toEqual([]);
    expect(codes('Acme/taipei/bottling/line1/filler/speed')).toEqual(['uppercase']);
    expect(codes('acme/taipei plant/bottling/line1/filler/speed')).toEqual(['space']);
    expect(codes('acme/台北/bottling/line1/filler/speed')).toEqual(['special-character']);
    expect(codes('/acme/taipei/bottling/line1/filler/speed')).toEqual(['leading-slash']);
    expect(codes('acme/taipei/bottling/line1/filler/speed/')).toEqual(['trailing-slash']);
    expect(codes('acme/taipei//line1/filler/speed')).toEqual(['empty-level']);
    expect(codes('line1/speed')).toEqual(['too-shallow']);
    expect(codes('line1/speed', { minLevels: 2 })).toEqual([]);
    expect(codes('a/b/c/d/e/f/g/h/i')).toEqual(['too-deep']);
    expect(codes('$SYS/broker/clients/connected/x')).toEqual(['system-topic', 'uppercase', 'special-character']);
    expect(codes('acme/taipei/+/line1/filler/speed')).toEqual(['invalid-topic']);
    expect(codes('')).toEqual(['invalid-topic']);
    const issues = validateUnsTopic('Acme/Taipei Plant/line1');
    expect(issues.map((i) => [i.code, i.severity, i.level])).toEqual([['uppercase', 'warning', 0], ['space', 'warning', 1], ['uppercase', 'warning', 1], ['too-shallow', 'warning', undefined]]);
    for (const i of [...issues, ...validateUnsTopic('/a//b/'), ...validateUnsTopic('a/#'), ...validateUnsTopic('$x/é/1/2/3/4/5/6/7')]) expect(describeUnsIssue(i).length).toBeGreaterThan(8);
  });
});

describe('Sparkplug B topics and payloads', () => {
  it('builds and parses spBv1.0/<group>/<type>/<node>[/<device>]', () => {
    expect(sparkplugTopic({ groupId: 'Plant1', messageType: 'NBIRTH', edgeNodeId: 'Line1' })).toBe('spBv1.0/Plant1/NBIRTH/Line1');
    expect(sparkplugTopic({ groupId: 'Plant1', messageType: 'DDATA', edgeNodeId: 'Line1', deviceId: 'Filler' })).toBe('spBv1.0/Plant1/DDATA/Line1/Filler');
    expect(parseSparkplugTopic('spBv1.0/Plant1/DDATA/Line1/Filler')).toEqual({ ok: true, kind: 'message', groupId: 'Plant1', messageType: 'DDATA', edgeNodeId: 'Line1', deviceId: 'Filler' });
    expect(parseSparkplugTopic('spBv1.0/Plant1/NDEATH/Line1')).toEqual({ ok: true, kind: 'message', groupId: 'Plant1', messageType: 'NDEATH', edgeNodeId: 'Line1' });
    expect(sparkplugStateTopic('scada1')).toBe('spBv1.0/STATE/scada1');
    expect(parseSparkplugTopic('spBv1.0/STATE/scada1')).toEqual({ ok: true, kind: 'state', hostId: 'scada1' });
    const code = (topic: string): unknown => { const r = parseSparkplugTopic(topic); return r.ok ? 'ok' : r.code; };
    expect(code('spAv1.0/Plant1/NDATA/Line1')).toBe('wrong-namespace');
    expect(code('plant1/line1/speed')).toBe('wrong-namespace');
    expect(code('spBv1.0/Plant1/NDATA')).toBe('wrong-level-count');
    expect(code('spBv1.0/Plant1/DDATA/Line1/Filler/Speed')).toBe('wrong-level-count'); // metric names live in the payload, not in the topic
    expect(code('spBv1.0/Plant1/DATA/Line1')).toBe('unknown-message-type');
    expect(code('spBv1.0/Plant1/NDATA/Line1/Filler')).toBe('device-id-not-allowed');
    expect(code('spBv1.0/Plant1/DBIRTH/Line1')).toBe('device-id-missing');
    expect(code('spBv1.0//NDATA/Line1')).toBe('empty-id');
    expect(checkSparkplugTopic({ groupId: 'Plant/1', messageType: 'NDATA', edgeNodeId: 'Line1' })).toMatchObject({ ok: false, code: 'reserved-character' });
    expect(checkSparkplugTopic({ groupId: 'Plant1', messageType: 'DCMD', edgeNodeId: 'Line#1', deviceId: 'x' })).toMatchObject({ ok: false, code: 'reserved-character' });
    expect(SPARKPLUG_MESSAGE_TYPES).toHaveLength(8);
    for (const t of SPARKPLUG_MESSAGE_TYPES) expect(describeSparkplugMessageType(t)).toContain(t);
    for (const c of ['wrong-namespace', 'wrong-level-count', 'unknown-message-type', 'empty-id', 'reserved-character', 'device-id-missing', 'device-id-not-allowed'] as const) expect(describeSparkplugTopicIssue(c).length).toBeGreaterThan(8);
  });
  it('encodes payloads as JSON with the Sparkplug fields', () => {
    const p: SparkplugPayload = { timestamp: 1736150400000, metrics: [{ name: 'Speed', timestamp: 1736150400000, dataType: 'Double', value: 118.4 }], seq: 7 };
    expect(encodeSparkplugPayload(p)).toBe('{"timestamp":1736150400000,"metrics":[{"name":"Speed","timestamp":1736150400000,"dataType":"Double","value":118.4}],"seq":7}');
    expect(decodeSparkplugPayload(encodeSparkplugPayload(p))).toEqual(p);
    expect(decodeSparkplugPayload('ONLINE')).toBeNull();
    expect(decodeSparkplugPayload('{"value":1}')).toBeNull();
    expect(SPARKPLUG_DATA_TYPE_CODES).toMatchObject({ Int8: 1, Int32: 3, Int64: 4, UInt64: 8, Float: 9, Double: 10, Boolean: 11, String: 12, DateTime: 13 });
  });
});

describe('Sparkplug B edge node and host', () => {
  /** An edge node "Line1" in group "Plant1" with one node metric and a device "Filler"; a raw listener on spBv1.0/#. */
  function rig(nodeOptions: object = {}) {
    const broker = new MqttBroker();
    const raw: { type: string; device?: string; seq?: number; names: string[]; payload: SparkplugPayload }[] = [];
    const tap = connect(broker, 'tap');
    tap.onMessage((m) => {
      const t = parseSparkplugTopic(m.topic);
      const payload = decodeSparkplugPayload(m.payload);
      if (t.ok && t.kind === 'message' && payload) raw.push({ type: t.messageType, device: t.deviceId, seq: payload.seq, names: payload.metrics.map((x) => x.name), payload });
    });
    tap.subscribe('spBv1.0/#', 1);
    const edge = new SparkplugEdgeNode(broker, {
      groupId: 'Plant1', edgeNodeId: 'Line1', keepAliveS: 10,
      metrics: [{ name: 'Uptime', dataType: 'Int64', value: 0 }],
      devices: [{ deviceId: 'Filler', metrics: [{ name: 'Speed', dataType: 'Double', value: 120 }, { name: 'State', dataType: 'String', value: 'Running' }, { name: 'SetSpeed', dataType: 'Double', value: 120 }] }],
      ...nodeOptions,
    });
    const trace = (): unknown[] => raw.map((m) => [m.type, m.seq]);
    return { broker, raw, edge, trace };
  }

  it('announces itself with NBIRTH and DBIRTH and registers NDEATH as the last will', () => {
    const { broker, raw, edge, trace } = rig();
    expect(edge.connect().ok).toBe(true);
    expect(trace()).toEqual([['NBIRTH', 0], ['DBIRTH', 1]]); // births first, in this order, sequence numbers from 0
    expect(raw[0].names).toEqual(['bdSeq', REBIRTH_METRIC, 'Uptime']);
    expect(raw[0].payload.metrics.slice(0, 2).map((m) => [m.dataType, m.value])).toEqual([['Int64', 0], ['Boolean', false]]);
    expect(raw[1]).toMatchObject({ device: 'Filler', names: ['Speed', 'State', 'SetSpeed'] }); // a birth lists every metric
    expect([edge.online, edge.seq, edge.bdSeq]).toEqual([true, 2, 0]);
    const connectPacket = broker.log.find((p) => p.type === 'CONNECT' && p.clientId === 'Plant1-Line1')!;
    expect(connectPacket.connect).toMatchObject({ cleanSession: true, keepAliveS: 10, will: { topic: 'spBv1.0/Plant1/NDEATH/Line1', qos: 1, retain: false } });
    expect(decodeSparkplugPayload(connectPacket.connect!.will!.payload)?.metrics).toMatchObject([{ name: 'bdSeq', value: 0 }]);
    expect(broker.sessionInfo().find((s) => s.clientId === 'Plant1-Line1')?.subscriptions.map((s) => s.filter)).toEqual(['spBv1.0/Plant1/NCMD/Line1/#', 'spBv1.0/Plant1/DCMD/Line1/#']);
  });
  it('reports by exception: only what changed, nothing when nothing changed', () => {
    const { raw, edge, trace } = rig();
    edge.connect();
    expect(edge.publishChanges()).toEqual([]);
    expect(edge.setMetric('Speed', 118.4, 'Filler')).toBe(true);
    expect(edge.setMetric('Speed', 118.4, 'Filler')).toBe(true); // the same value again is no change
    expect(edge.setMetric('Torque', 1, 'Filler')).toBe(false);
    expect(edge.publishChanges()).toEqual(['spBv1.0/Plant1/DDATA/Line1/Filler']);
    expect(raw[2]).toMatchObject({ type: 'DDATA', device: 'Filler', seq: 2, names: ['Speed'] });
    expect(raw[2].payload.metrics[0]).toMatchObject({ dataType: 'Double', value: 118.4 });
    edge.setMetric('Uptime', 60);
    edge.setMetric('State', 'Stopped', 'Filler');
    expect(edge.publishChanges()).toEqual(['spBv1.0/Plant1/NDATA/Line1', 'spBv1.0/Plant1/DDATA/Line1/Filler']);
    expect(trace().slice(3)).toEqual([['NDATA', 3], ['DDATA', 4]]);
    expect(edge.publishChanges()).toEqual([]);
  });
  it('wraps the sequence number from 255 to 0', () => {
    const { broker, raw, edge } = rig();
    const host = new SparkplugHost(broker, { hostId: 'scada1' });
    host.connect();
    edge.connect();
    for (let k = 1; k <= 300; k++) { edge.setMetric('Speed', 100 + k / 10, 'Filler'); edge.publishChanges(); }
    const seqs = raw.map((m) => m.seq!);
    expect(seqs).toHaveLength(302);
    expect(seqs.slice(0, 3)).toEqual([0, 1, 2]);
    expect(seqs.slice(254, 259)).toEqual([254, 255, 0, 1, 2]);
    expect(seqs.every((s, i) => i === 0 || s === (seqs[i - 1] + 1) % 256)).toBe(true);
    expect(Math.max(...seqs)).toBe(255);
    expect([edge.seq, seqs[301]]).toEqual([46, 45]); // 302 messages: 302 mod 256 = 46
    expect(host.issues).toEqual([]); // the host follows the wrap without complaint
    expect(host.node('Plant1', 'Line1')).toMatchObject({ online: true, lastSeq: 45 });
    expect(host.node('Plant1', 'Line1')!.devices.get('Filler')!.metrics.get('Speed')).toMatchObject({ value: 130, stale: false });
  });
  it('dies by last will when the cable is pulled, and is reborn with the next bdSeq', () => {
    const { broker, raw, edge, trace } = rig();
    const host = new SparkplugHost(broker, { hostId: 'scada1' });
    host.connect();
    edge.connect();
    edge.setMetric('Speed', 90, 'Filler');
    edge.publishChanges();
    const node = host.node('Plant1', 'Line1')!;
    expect([node.online, node.bdSeq, node.births, node.devices.get('Filler')!.online]).toEqual([true, 0, 1, true]);

    edge.dropConnection();
    broker.tick(14000);
    expect(node.online).toBe(true); // nobody knows yet
    broker.tick(15000); // 1.5 × keep-alive after the last packet: the broker publishes the will
    expect(trace()).toEqual([['NBIRTH', 0], ['DBIRTH', 1], ['DDATA', 2], ['NDEATH', undefined]]); // a death has no sequence number
    expect(raw[3].payload.metrics).toMatchObject([{ name: 'bdSeq', value: 0 }]);
    expect([node.online, node.deaths, node.devices.get('Filler')!.online]).toEqual([false, 1, false]);
    expect(node.devices.get('Filler')!.metrics.get('Speed')).toMatchObject({ value: 90, stale: true }); // last known value, not to be trusted
    expect(edge.online).toBe(false);
    expect(edge.publishChanges()).toEqual([]);

    edge.setMetric('Speed', 95, 'Filler'); // changes while offline are covered by the next birth
    expect(edge.connect().ok).toBe(true);
    expect(trace().slice(4)).toEqual([['NBIRTH', 0], ['DBIRTH', 1]]);
    expect(raw[4].payload.metrics[0]).toMatchObject({ name: 'bdSeq', value: 1 });
    expect([node.online, node.bdSeq, node.births, edge.bdSeq]).toEqual([true, 1, 2, 1]);
    expect(node.devices.get('Filler')!.metrics.get('Speed')).toMatchObject({ value: 95, stale: false });
  });
  it('publishes NDEATH itself before an intentional DISCONNECT', () => {
    const { broker, edge, trace } = rig();
    edge.connect();
    edge.disconnect();
    expect(trace()).toEqual([['NBIRTH', 0], ['DBIRTH', 1], ['NDEATH', undefined]]);
    broker.tick(60000);
    expect(trace()).toHaveLength(3); // a clean disconnect discards the will: no second death
  });
  it('reports device loss with DDEATH and return with DBIRTH', () => {
    const { broker, edge, trace } = rig();
    const host = new SparkplugHost(broker, { hostId: 'scada1' });
    host.connect();
    edge.connect();
    edge.deviceOffline('Filler');
    edge.deviceOffline('Filler');
    const filler = host.node('Plant1', 'Line1')!.devices.get('Filler')!;
    expect([filler.online, filler.metrics.get('Speed')!.stale, host.node('Plant1', 'Line1')!.online]).toEqual([false, true, true]);
    edge.setMetric('Speed', 80, 'Filler');
    expect(edge.publishChanges()).toEqual([]); // nothing is sent for a dead device
    edge.deviceOnline('Filler');
    expect(trace()).toEqual([['NBIRTH', 0], ['DBIRTH', 1], ['DDEATH', 2], ['DBIRTH', 3]]);
    expect([filler.online, filler.metrics.get('Speed')!.value, filler.metrics.get('Speed')!.stale]).toEqual([true, 80, false]);
  });
  it('lets the host detect a missing message and ask for a rebirth', () => {
    const { broker, edge, trace } = rig();
    const host = new SparkplugHost(broker, { hostId: 'scada1' });
    host.connect();
    edge.connect();
    edge.client!.dropNext({ type: 'PUBLISH', dir: 'c2b' }); // QoS 0: lost for good
    edge.setMetric('Speed', 50, 'Filler');
    edge.publishChanges(); // seq 2 never arrives
    edge.setMetric('State', 'Stopped', 'Filler');
    edge.publishChanges(); // seq 3 arrives; the host expected 2
    expect(host.issues.map((i) => [i.code, i.node])).toEqual([['sequence-gap', 'Plant1/Line1']]);
    expect(host.issues[0].detail).toContain('sequence number 3, expected 2');
    // The host wrote Node Control/Rebirth = true (NCMD); the node answered with fresh births.
    expect(trace().slice(-4)).toEqual([['DDATA', 3], ['NCMD', undefined], ['NBIRTH', 0], ['DBIRTH', 1]]);
    const node = host.node('Plant1', 'Line1')!;
    expect([node.online, node.births, node.bdSeq]).toEqual([true, 2, 0]); // same MQTT session, same bdSeq
    expect(node.devices.get('Filler')!.metrics.get('Speed')).toMatchObject({ value: 50, stale: false });
    expect(broker.log.some((p) => p.type === 'PUBLISH' && p.topic === 'spBv1.0/Plant1/NCMD/Line1' && p.dir === 'c2b')).toBe(true);
  });
  it('asks a node it has never seen born for a rebirth', () => {
    const { broker, edge } = rig();
    edge.connect(); // born before the host existed
    const host = new SparkplugHost(broker, { hostId: 'scada1' });
    host.connect();
    expect(host.nodes.size).toBe(0);
    edge.setMetric('Speed', 77, 'Filler');
    edge.publishChanges();
    expect(host.issues.map((i) => i.code)).toEqual(['data-before-birth']);
    expect(host.node('Plant1', 'Line1')).toMatchObject({ online: true, births: 1 });
    expect(host.node('Plant1', 'Line1')!.devices.get('Filler')!.metrics.get('Speed')!.value).toBe(77);
    const quiet = new SparkplugHost(broker, { hostId: 'historian', autoRebirth: false });
    quiet.connect();
    edge.setMetric('Speed', 78, 'Filler');
    edge.publishChanges();
    expect([quiet.issues.length, quiet.nodes.size]).toEqual([1, 0]);
  });
  it('writes to a device with DCMD', () => {
    const { broker, edge, raw } = rig();
    const host = new SparkplugHost(broker, { hostId: 'scada1' });
    host.connect();
    edge.connect();
    const commands: unknown[] = [];
    edge.onCommand((c) => commands.push(c));
    host.command('Plant1', 'Line1', 'Filler', 'SetSpeed', 'Double', 150);
    expect(commands).toEqual([{ deviceId: 'Filler', name: 'SetSpeed', value: 150 }]);
    expect(edge.publishChanges()).toEqual(['spBv1.0/Plant1/DDATA/Line1/Filler']); // the new setpoint is reported back
    expect(host.node('Plant1', 'Line1')!.devices.get('Filler')!.metrics.get('SetSpeed')!.value).toBe(150);
    expect(raw.map((m) => m.type)).toEqual(['NBIRTH', 'DBIRTH', 'DCMD', 'DDATA']);
  });
  it('ignores a death certificate from an earlier session', () => {
    const { broker, edge } = rig();
    const host = new SparkplugHost(broker, { hostId: 'scada1' });
    host.connect();
    edge.connect();
    edge.disconnect();
    edge.connect(); // bdSeq 1
    const stray = connect(broker, 'stray');
    stray.publish('spBv1.0/Plant1/NDEATH/Line1', encodeSparkplugPayload({ timestamp: 0, metrics: [{ name: 'bdSeq', timestamp: 0, dataType: 'Int64', value: 0 }] }), { qos: 1 });
    expect(host.node('Plant1', 'Line1')!.online).toBe(true);
    expect(host.issues.map((i) => i.code)).toEqual(['stale-death']);
    stray.publish('spBv1.0/Plant1/NDATA/Line1', 'not a payload');
    expect(host.issues.map((i) => i.code)).toEqual(['stale-death', 'bad-payload']);
    for (const c of ['sequence-gap', 'data-before-birth', 'stale-death', 'bad-payload'] as const) expect(describeSparkplugHostIssue(c).length).toBeGreaterThan(8);
  });
  it('does not use up a bdSeq when the broker refuses the connection', () => {
    const { broker, edge, raw } = rig();
    broker.stop();
    expect(edge.connect()).toMatchObject({ ok: false, reason: 'network-unreachable' });
    expect([edge.online, edge.bdSeq]).toEqual([false, 0]);
    broker.start();
    expect(edge.connect().ok).toBe(true);
    expect(edge.bdSeq).toBe(0);
    expect(raw).toHaveLength(0); // the tap was disconnected by the stop: nobody is listening
    expect(broker.log.filter((p) => p.type === 'PUBLISH' && p.dir === 'c2b').map((p) => p.topic)).toEqual(['spBv1.0/Plant1/NBIRTH/Line1', 'spBv1.0/Plant1/DBIRTH/Line1/Filler']);
  });
  it('announces the host with a retained STATE and lets edge nodes wait for it', () => {
    const { broker, edge, trace } = rig({ primaryHostId: 'scada1' });
    edge.connect();
    expect([edge.online, trace()]).toEqual([false, []]); // connected, but silent until its primary host is there
    const host = new SparkplugHost(broker, { hostId: 'scada1', keepAliveS: 10 });
    host.connect();
    expect(broker.retained.map((r) => [r.topic, r.payload])).toEqual([['spBv1.0/STATE/scada1', '{"online":true,"timestamp":1736150400000}']]);
    expect([edge.online, trace()]).toEqual([true, [['NBIRTH', 0], ['DBIRTH', 1]]]);
    expect(host.node('Plant1', 'Line1')?.online).toBe(true);

    host.client!.dropConnection(); // the host crashes
    broker.tick(15000);
    expect(broker.retained[0].payload).toBe('{"online":false,"timestamp":1736150400000}'); // its last will, retained
    expect(trace()).toEqual([['NBIRTH', 0], ['DBIRTH', 1], ['NDEATH', undefined]]); // the node goes offline too
    expect([edge.online, edge.client!.connected]).toEqual([false, false]);

    edge.connect(); // reconnects and finds the retained "offline": it waits
    expect(edge.online).toBe(false);
    host.connect();
    expect(edge.online).toBe(true);
    expect(trace().slice(3)).toEqual([['NBIRTH', 0], ['DBIRTH', 1]]);
    host.disconnect();
    expect(JSON.parse(broker.retained[0].payload).online).toBe(false);
    expect(host.online).toBe(false);
  });
});
