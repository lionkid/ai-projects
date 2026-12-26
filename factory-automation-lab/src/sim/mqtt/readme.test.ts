/** The examples of README.md, executed: if one of these fails, the README is wrong. */
import { describe, expect, it } from 'vitest';
import {
  EdgeGateway, MqttBroker, SparkplugEdgeNode, SparkplugHost, describeTopicMatch, explainTopicMatch, packetLabel, topicLevels, topicMatches, validateUnsTopic,
  type MqttPacket,
} from './index';

const line = (p: MqttPacket): string => `${p.tMs} ${p.dir === 'c2b' ? '→' : '←'} ${p.clientId} ${packetLabel(p)}${p.lost ? ' ✕' : ''}`;

describe('README examples', () => {
  it('quick start: connect, subscribe, publish, pull the cable', () => {
    const broker = new MqttBroker();
    const plc = broker.connect({ clientId: 'plc-1', keepAliveS: 10, will: { topic: 'plant/line1/plc-1/status', payload: 'offline', qos: 1, retain: true } });
    const hmi = broker.connect({ clientId: 'hmi-1' });
    if (!plc.ok || !hmi.ok) throw new Error('refused');
    expect(hmi.client.subscribe('plant/line1/#', 1)).toEqual({ ok: true, granted: 1, returnCode: 1 });
    expect(plc.client.publish('plant/line1/filler/speed', '118.4', { qos: 1 })).toMatchObject({ ok: true, packetId: 1 });
    expect(hmi.client.received[0]).toEqual({ topic: 'plant/line1/filler/speed', payload: '118.4', qos: 1, retain: false, dup: false, packetId: 1, tMs: 0 });

    plc.client.dropConnection();
    expect([plc.client.connected, broker.isConnected('plc-1')]).toEqual([false, true]); // the broker does not know yet
    broker.tick(14_999);
    expect(hmi.client.received).toHaveLength(1);
    broker.tick(15_000); // 1.5 × keep-alive
    expect(hmi.client.received[1]).toMatchObject({ topic: 'plant/line1/plc-1/status', payload: 'offline', qos: 1, retain: false });
    expect(broker.retained).toEqual([{ topic: 'plant/line1/plc-1/status', payload: 'offline', qos: 1, tMs: 15000 }]);
    expect(broker.log.map(line)).toEqual([
      '0 → plc-1 CONNECT plc-1',
      '0 ← plc-1 CONNACK',
      '0 → hmi-1 CONNECT hmi-1',
      '0 ← hmi-1 CONNACK',
      '0 → hmi-1 SUBSCRIBE #1 plant/line1/# q1',
      '0 ← hmi-1 SUBACK #1 → QoS 1',
      '0 → plc-1 PUBLISH q1 #1 plant/line1/filler/speed',
      '0 ← plc-1 PUBACK #1',
      '0 ← hmi-1 PUBLISH q1 #1 plant/line1/filler/speed',
      '0 → hmi-1 PUBACK #1',
      '15000 ← hmi-1 PUBLISH q1 #2 plant/line1/plc-1/status',
      '15000 → hmi-1 PUBACK #2',
    ]);
    expect(broker.events.map((e) => e.kind)).toEqual(['client-connected', 'client-connected', 'keepalive-timeout', 'client-disconnected', 'will-published', 'retained-stored']);
  });

  it('QoS flows and a duplicate after a lost PUBACK', () => {
    const broker = new MqttBroker();
    const pub = broker.connect({ clientId: 'pub' });
    const sub = broker.connect({ clientId: 'sub' });
    if (!pub.ok || !sub.ok) throw new Error('refused');
    sub.client.subscribe('t', 2);
    broker.log.length = 0;
    pub.client.publish('t', 'x', { qos: 2 });
    expect(broker.log.map(line)).toEqual([
      '0 → pub PUBLISH q2 #1 t', '0 ← pub PUBREC #1', '0 → pub PUBREL #1', '0 ← pub PUBCOMP #1',
      '0 ← sub PUBLISH q2 #1 t', '0 → sub PUBREC #1', '0 ← sub PUBREL #1', '0 → sub PUBCOMP #1',
    ]);
    broker.log.length = 0;
    pub.client.dropNext({ type: 'PUBACK', dir: 'b2c' }); // the acknowledgement to the publisher gets lost
    pub.client.publish('t', 'y', { qos: 1 });
    broker.tick(2000); // retry interval
    expect(broker.log.map(line)).toEqual([
      '0 → pub PUBLISH q1 #2 t', '0 ← pub PUBACK #2 ✕', '0 ← sub PUBLISH q1 #2 t', '0 → sub PUBACK #2',
      '2000 → pub PUBLISH q1 #2 DUP t', '2000 ← pub PUBACK #2', '2000 ← sub PUBLISH q1 #3 t', '2000 → sub PUBACK #3',
    ]);
    expect(sub.client.received.map((m) => m.payload)).toEqual(['x', 'y', 'y']); // QoS 1 = at least once
  });

  it('misconfigurations give the documented answers', () => {
    const broker = new MqttBroker({ users: [{ username: 'gw', password: 's3cret' }], listeners: [{ port: 1883, tls: false }, { port: 8883, tls: true }], acl: [{ user: 'gw', topic: 'plant/#', access: 'readwrite' }] });
    const reason = (o: Parameters<MqttBroker['connect']>[0]): unknown => { const r = broker.connect(o); return r.ok ? 'ok' : [r.reason, r.returnCode]; };
    expect(reason({ clientId: 'a', username: 'gw', password: 's3cret', port: 1884 })).toEqual(['connection-refused', undefined]);
    expect(reason({ clientId: 'a', username: 'gw', password: 's3cret', port: 8883 })).toEqual(['tls-required', undefined]);
    expect(reason({ clientId: 'a', username: 'gw', password: 's3cret', port: 1883, tls: true })).toEqual(['tls-not-offered', undefined]);
    expect(reason({ clientId: 'a', username: 'gw', password: 's3cret', protocolVersion: '5.0' })).toEqual(['unacceptable-protocol-version', 1]);
    expect(reason({ clientId: '', cleanSession: false, username: 'gw', password: 's3cret' })).toEqual(['identifier-rejected', 2]);
    expect(reason({ clientId: 'a', username: 'gw', password: 'wrong' })).toEqual(['bad-username-or-password', 4]);
    expect(reason({ clientId: 'a' })).toEqual(['not-authorized', 5]);
    expect(reason({ clientId: 'a', username: 'gw', password: 's3cret', keepAliveS: 70000 })).toEqual(['protocol-error', undefined]);
    const r = broker.connect({ clientId: 'a', username: 'gw', password: 's3cret', tls: true });
    if (!r.ok) throw new Error(r.detail);
    expect(r.client.options.port).toBe(8883);
    expect(r.client.publish('plant/+/speed', '1')).toMatchObject({ ok: false, reason: 'invalid-topic', check: { code: 'wildcard-in-topic-name' } });
    expect(r.client.subscribe('plant/#/speed')).toMatchObject({ ok: false, reason: 'invalid-filter', check: { code: 'multi-level-not-last' } });
    expect(r.client.subscribe('office/#')).toMatchObject({ ok: false, reason: 'not-authorized', returnCode: 0x80 });
    expect(r.client.publish('office/printer', 'x', { qos: 1 }).ok).toBe(true); // acknowledged, but dropped by the ACL
    expect(broker.events[broker.events.length - 1]).toMatchObject({ kind: 'publish-denied', topic: 'office/printer' });
    broker.stop();
    expect(r.client.connected).toBe(false);
    expect(reason({ clientId: 'b', username: 'gw', password: 's3cret' })).toEqual(['network-unreachable', undefined]);
    expect(r.client.publish('plant/x', '1')).toEqual({ ok: false, reason: 'not-connected' });
  });

  it('topic helpers', () => {
    expect(topicMatches('plant/+/filler/#', 'plant/line1/filler/speed')).toBe(true);
    expect(topicMatches('plant/+', 'plant/line1/filler')).toBe(false);
    expect(topicMatches('#', '$SYS/broker/version')).toBe(false);
    expect(topicMatches('a/#', 'a')).toBe(true);
    expect(topicLevels('/a/')).toEqual(['', 'a', '']);
    const x = explainTopicMatch('plant/+/filler/#', 'plant/line1/filler/speed');
    expect(x.levels.map((l) => l.result)).toEqual(['equal', 'single', 'equal', 'multi']);
    expect(describeTopicMatch(x).length).toBeGreaterThan(5);
  });

  it('edge gateway', () => {
    const broker = new MqttBroker();
    const scada = broker.connect({ clientId: 'scada' });
    const uplink = broker.connect({ clientId: 'edge-gw-1', keepAliveS: 10, will: EdgeGateway.will('acme/taipei/bottling/line1/gateway/status') });
    if (!scada.ok || !uplink.ok) throw new Error('refused');
    scada.client.subscribe('acme/#', 1);
    const plc: Record<string, number> = { speed: 118.4, count: 1200 };
    const gw = new EdgeGateway({
      uplink: uplink.client,
      read: (tag) => plc[tag],
      mappings: [
        { tag: 'speed', topic: 'acme/taipei/bottling/line1/filler/speed', deadband: 0.5, unit: 'bottles/min' },
        { tag: 'count', topic: 'acme/taipei/bottling/line1/filler/count', mode: 'interval', intervalMs: 5000, qos: 1 },
      ],
      statusTopic: 'acme/taipei/bottling/line1/gateway/status',
    });
    for (let t = 0; t <= 5000; t += 1000) { broker.tick(t); gw.tick(t); }
    expect(scada.client.received.map((m) => `${m.topic.split('/').pop()} ${m.payload}`)).toEqual([
      'status online',
      'speed {"value":118.4,"unit":"bottles/min","quality":"good","timestamp":"2025-01-06T08:00:00.000Z"}',
      'count {"value":1200,"quality":"good","timestamp":"2025-01-06T08:00:00.000Z"}',
      'count {"value":1200,"quality":"good","timestamp":"2025-01-06T08:00:05.000Z"}',
    ]);
    expect(gw.stats).toMatchObject({ scans: 6, published: 3, buffered: 0 });
  });

  it('Sparkplug B', () => {
    const broker = new MqttBroker();
    const host = new SparkplugHost(broker, { hostId: 'scada1' });
    host.connect();
    const edge = new SparkplugEdgeNode(broker, { groupId: 'Plant1', edgeNodeId: 'Line1', devices: [{ deviceId: 'Filler', metrics: [{ name: 'Speed', dataType: 'Double', value: 120 }] }] });
    edge.connect();
    edge.setMetric('Speed', 118.4, 'Filler');
    expect(edge.publishChanges()).toEqual(['spBv1.0/Plant1/DDATA/Line1/Filler']);
    const topics = broker.log.filter((p) => p.type === 'PUBLISH' && p.dir === 'c2b' && p.clientId === 'Plant1-Line1').map((p) => `${p.topic} seq=${JSON.parse(p.payload ?? '{}').seq}`);
    expect(topics).toEqual(['spBv1.0/Plant1/NBIRTH/Line1 seq=0', 'spBv1.0/Plant1/DBIRTH/Line1/Filler seq=1', 'spBv1.0/Plant1/DDATA/Line1/Filler seq=2']);
    const node = host.node('Plant1', 'Line1')!;
    expect(node.devices.get('Filler')!.metrics.get('Speed')).toMatchObject({ value: 118.4, stale: false });
    edge.dropConnection();
    broker.tick(45_000); // default keep-alive 30 s × 1.5
    expect(node.online).toBe(false);
    expect(node.devices.get('Filler')!.metrics.get('Speed')).toMatchObject({ value: 118.4, stale: true });
    expect(validateUnsTopic('acme/taipei/bottling/line1/filler/speed')).toEqual([]);
    expect(validateUnsTopic('Line1/Speed').map((i) => i.code)).toEqual(['uppercase', 'uppercase', 'too-shallow']);
  });
});
