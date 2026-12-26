import { describe, it, expect } from 'vitest';
import { MqttBroker, mqttPacketBytes, type MqttClient, type MqttConnectOptions, type MqttPacket, type MqttBrokerOptions } from './broker';
import { packetLabel, describePacket, describeConnectRefusal, describeBrokerEvent, describeCloseReason, describeConnackCode } from './describe';

/** Connect and insist that it worked. */
function join(broker: MqttBroker, options: MqttConnectOptions): MqttClient {
  const r = broker.connect(options);
  if (!r.ok) throw new Error(`connect refused: ${r.reason}`);
  return r.client;
}

/** `→ pub PUBLISH q1 #1` (client → broker) / `← pub PUBACK #1` (broker → client), `✕` marks a lost packet. */
function trace(packets: MqttPacket[]): string[] {
  return packets.map((p) => `${p.dir === 'c2b' ? '→' : '←'} ${p.clientId} ${packetLabel(p)}${p.lost ? ' ✕' : ''}`);
}

function setup(options: MqttBrokerOptions = {}, subQos: 0 | 1 | 2 = 2) {
  const broker = new MqttBroker(options);
  const pub = join(broker, { clientId: 'pub' });
  const sub = join(broker, { clientId: 'sub' });
  sub.subscribe('t', subQos);
  broker.log.length = 0;
  return { broker, pub, sub };
}

describe('CONNECT / CONNACK', () => {
  it('logs the handshake and keeps the connection alive with PINGREQ every keep-alive interval', () => {
    const broker = new MqttBroker();
    const r = broker.connect({ clientId: 'c1' });
    expect(r).toMatchObject({ ok: true, returnCode: 0, sessionPresent: false });
    expect(broker.log).toMatchObject([
      { tMs: 0, dir: 'c2b', clientId: 'c1', type: 'CONNECT', bytes: 16, connect: { cleanSession: true, keepAliveS: 60, hasPassword: false, protocolVersion: '3.1.1' } },
      { tMs: 0, dir: 'b2c', clientId: 'c1', type: 'CONNACK', returnCode: 0, sessionPresent: false, bytes: 4 },
    ]);
    broker.tick(59999);
    expect(broker.log).toHaveLength(2);
    broker.tick(120000);
    expect(broker.log.slice(2).map((p) => [p.tMs, p.dir, p.type, p.bytes])).toEqual([
      [60000, 'c2b', 'PINGREQ', 2], [60000, 'b2c', 'PINGRESP', 2],
      [120000, 'c2b', 'PINGREQ', 2], [120000, 'b2c', 'PINGRESP', 2],
    ]);
    expect(broker.isConnected('c1')).toBe(true);
  });

  it('only pings when the client has been silent for a whole keep-alive interval', () => {
    const broker = new MqttBroker();
    const c = join(broker, { clientId: 'c1', keepAliveS: 10 });
    broker.tick(6000);
    c.publish('a', '1'); // traffic at t = 6 s postpones the ping to t = 16 s
    broker.tick(15999);
    expect(broker.log.filter((p) => p.type === 'PINGREQ')).toHaveLength(0);
    broker.tick(16000);
    expect(broker.log.filter((p) => p.type === 'PINGREQ').map((p) => p.tMs)).toEqual([16000]);
  });

  it('refuses with the CONNACK return codes of MQTT 3.1.1', () => {
    const broker = new MqttBroker({ users: [{ username: 'plc', password: 's3cret' }], maxConnections: 1 });
    expect(broker.connect({ clientId: 'a', protocolVersion: '5.0', username: 'plc', password: 's3cret' })).toMatchObject({ ok: false, reason: 'unacceptable-protocol-version', returnCode: 1 });
    expect(broker.connect({ clientId: '', cleanSession: false, username: 'plc', password: 's3cret' })).toMatchObject({ ok: false, reason: 'identifier-rejected', returnCode: 2 });
    expect(broker.connect({ clientId: 'a', username: 'plc', password: 'wrong' })).toMatchObject({ ok: false, reason: 'bad-username-or-password', returnCode: 4 });
    expect(broker.connect({ clientId: 'a', username: 'nobody', password: 's3cret' })).toMatchObject({ ok: false, reason: 'bad-username-or-password', returnCode: 4 });
    expect(broker.connect({ clientId: 'a' })).toMatchObject({ ok: false, reason: 'not-authorized', returnCode: 5 });
    expect(broker.log.filter((p) => p.type === 'CONNACK').map((p) => p.returnCode)).toEqual([1, 2, 4, 4, 5]);
    expect(broker.sessionInfo()).toEqual([]);

    expect(broker.connect({ clientId: 'a', username: 'plc', password: 's3cret' }).ok).toBe(true);
    expect(broker.connect({ clientId: 'b', username: 'plc', password: 's3cret' })).toMatchObject({ ok: false, reason: 'server-unavailable', returnCode: 3 });
    expect(broker.stats).toMatchObject({ connectsAccepted: 1, connectsRefused: 6 });
  });

  it('assigns a client id when an empty one comes with cleanSession = 1', () => {
    const broker = new MqttBroker();
    const r = broker.connect({ clientId: '' });
    expect(r.ok && r.client.clientId).toBe('auto-0001');
    // On the wire the client id was empty: 10 bytes variable header + 2 bytes length prefix.
    expect(broker.log[0].bytes).toBe(14);
  });

  it('fails below MQTT when the port or TLS setting is wrong, or the broker is down', () => {
    const broker = new MqttBroker({ listeners: [{ port: 1883, tls: false }, { port: 8883, tls: true }] });
    expect(broker.connect({ clientId: 'a', port: 1884 })).toMatchObject({ ok: false, reason: 'connection-refused' });
    expect(broker.connect({ clientId: 'a', port: 8883 })).toMatchObject({ ok: false, reason: 'tls-required' });
    expect(broker.connect({ clientId: 'a', port: 1883, tls: true })).toMatchObject({ ok: false, reason: 'tls-not-offered' });
    expect(broker.log).toHaveLength(0); // no MQTT packet was ever exchanged
    expect(broker.connect({ clientId: 'a', tls: true }).ok).toBe(true); // tls defaults the port to 8883
    expect(broker.connect({ clientId: 'b' }).ok).toBe(true); // plain defaults to 1883
    broker.stop();
    const down = broker.connect({ clientId: 'c' });
    expect(down).toMatchObject({ ok: false, reason: 'network-unreachable' });
    expect(down.ok ? '' : down.returnCode).toBeUndefined();
    broker.start();
    expect(broker.connect({ clientId: 'c' }).ok).toBe(true);
  });

  it('closes the socket without CONNACK on a malformed CONNECT', () => {
    const broker = new MqttBroker();
    expect(broker.connect({ clientId: 'a', will: { topic: 'plant/+/status', payload: 'x' } })).toMatchObject({ ok: false, reason: 'protocol-error' });
    expect(broker.connect({ clientId: 'a', keepAliveS: 70000 })).toMatchObject({ ok: false, reason: 'protocol-error' });
    expect(broker.log.map((p) => p.type)).toEqual(['CONNECT', 'CONNECT']);
  });

  it('computes packet sizes from the 3.1.1 wire format', () => {
    const base = { clientId: 'c1' };
    // 30 07 00 03 'a/b' 'hi'
    expect(mqttPacketBytes({ ...base, type: 'PUBLISH', topic: 'a/b', qos: 0, payload: 'hi' })).toBe(9);
    // QoS 1 adds the 2-byte packet identifier.
    expect(mqttPacketBytes({ ...base, type: 'PUBLISH', topic: 'a/b', qos: 1, payload: 'hi' })).toBe(11);
    // A remaining length of 128 or more needs a second length byte: 2 + 1 + 200 = 203.
    expect(mqttPacketBytes({ ...base, type: 'PUBLISH', topic: 'a', qos: 0, payload: 'x'.repeat(200) })).toBe(206);
    expect(mqttPacketBytes({ ...base, type: 'PUBACK' })).toBe(4);
    expect(mqttPacketBytes({ ...base, type: 'CONNACK' })).toBe(4);
    // 82 08 00 01 00 03 'a/b' 01
    expect(mqttPacketBytes({ ...base, type: 'SUBSCRIBE', topic: 'a/b', qos: 1 })).toBe(10);
    expect(mqttPacketBytes({ ...base, type: 'SUBACK' })).toBe(5);
    expect(mqttPacketBytes({ ...base, type: 'UNSUBSCRIBE', topic: 'a/b' })).toBe(9);
    expect(mqttPacketBytes({ ...base, type: 'UNSUBACK' })).toBe(4);
    expect(mqttPacketBytes({ ...base, type: 'PINGREQ' })).toBe(2);
    expect(mqttPacketBytes({ ...base, type: 'DISCONNECT' })).toBe(2);
    // 10 0E 00 04 'MQTT' 04 02 00 3C 00 02 'c1'
    expect(mqttPacketBytes({ ...base, type: 'CONNECT' })).toBe(16);
    const connect = { cleanSession: true, keepAliveS: 60, hasPassword: true, protocolVersion: '3.1.1', username: 'u', will: { topic: 'w', payload: 'x', qos: 0 as const, retain: false } };
    // + will topic (2+1) + will payload (2+1) + user name (2+1) + password (2+1)
    expect(mqttPacketBytes({ ...base, type: 'CONNECT', connect }, 'p')).toBe(28);
  });
});

describe('publish / subscribe', () => {
  it('delivers to matching subscriptions only, including the publisher itself when it subscribed', () => {
    const broker = new MqttBroker();
    const a = join(broker, { clientId: 'a' });
    const b = join(broker, { clientId: 'b' });
    const c = join(broker, { clientId: 'c' });
    expect(a.subscribe('plant/line1/#')).toEqual({ ok: true, granted: 0, returnCode: 0 });
    b.subscribe('plant/+/temp');
    c.subscribe('plant/line2/#');
    const heard: string[] = [];
    b.onMessage((m) => heard.push(`${m.topic}=${m.payload}`));
    expect(a.publish('plant/line1/temp', '21.5')).toMatchObject({ ok: true, packet: { type: 'PUBLISH', qos: 0 } });
    expect(a.received.map((m) => m.payload)).toEqual(['21.5']);
    expect(heard).toEqual(['plant/line1/temp=21.5']);
    expect(c.received).toEqual([]);
    expect(b.received[0]).toEqual({ topic: 'plant/line1/temp', payload: '21.5', qos: 0, retain: false, dup: false, packetId: undefined, tMs: 0 });
    expect(broker.topics()).toEqual([{ topic: 'plant/line1/temp', count: 1, lastPayload: '21.5', lastTMs: 0, retained: false }]);
  });

  it('rejects wildcards in a publish topic and invalid filters before anything is sent', () => {
    const { broker, pub } = setup();
    expect(pub.publish('plant/+/temp', '1')).toMatchObject({ ok: false, reason: 'invalid-topic', check: { code: 'wildcard-in-topic-name' } });
    expect(pub.publish('', '1')).toMatchObject({ ok: false, reason: 'invalid-topic', check: { code: 'empty' } });
    expect(pub.subscribe('plant/#/temp')).toMatchObject({ ok: false, reason: 'invalid-filter', check: { code: 'multi-level-not-last' } });
    expect(pub.unsubscribe('plant#')).toMatchObject({ ok: false, reason: 'invalid-filter' });
    expect(broker.log).toHaveLength(0);
  });

  it('delivers at min(publish QoS, subscription QoS)', () => {
    for (const [pubQos, subQos, expected] of [[0, 2, 0], [1, 0, 0], [1, 2, 1], [2, 1, 1], [2, 2, 2], [2, 0, 0]] as const) {
      const { pub, sub } = setup({}, subQos);
      pub.publish('t', 'x', { qos: pubQos });
      expect(sub.received.map((m) => m.qos), `pub ${pubQos} / sub ${subQos}`).toEqual([expected]);
    }
  });

  it('grants at most the broker maximum QoS in SUBACK', () => {
    const broker = new MqttBroker({ maxQos: 1 });
    const c = join(broker, { clientId: 'c' });
    expect(c.subscribe('t', 2)).toEqual({ ok: true, granted: 1, returnCode: 1 });
    expect(trace(broker.log.slice(2))).toEqual(['→ c SUBSCRIBE #1 t q2', '← c SUBACK #1 → QoS 1']);
  });

  it('sends one copy at the highest QoS when several subscriptions of a client overlap', () => {
    const broker = new MqttBroker();
    const pub = join(broker, { clientId: 'pub' });
    const sub = join(broker, { clientId: 'sub' });
    sub.subscribe('plant/#', 0);
    sub.subscribe('plant/line1/+', 2);
    sub.subscribe('plant/line1/temp', 1);
    pub.publish('plant/line1/temp', 'x', { qos: 2 });
    expect(sub.received.map((m) => m.qos)).toEqual([2]);
  });

  it('stops delivering after UNSUBSCRIBE', () => {
    const { broker, pub, sub } = setup();
    expect(sub.unsubscribe('t')).toEqual({ ok: true, existed: true });
    expect(sub.unsubscribe('t')).toEqual({ ok: true, existed: false });
    expect(trace(broker.log)).toEqual(['→ sub UNSUBSCRIBE #2 t', '← sub UNSUBACK #2', '→ sub UNSUBSCRIBE #3 t', '← sub UNSUBACK #3']);
    pub.publish('t', 'x');
    expect(sub.received).toEqual([]);
  });

  it('delays by the latency of both links and keeps packets of a connection in order', () => {
    const broker = new MqttBroker();
    const pub = join(broker, { clientId: 'pub', link: { latencyMs: 30 } });
    const sub = join(broker, { clientId: 'sub', link: { latencyMs: 50 } });
    sub.subscribe('t');
    pub.publish('t', 'first');
    broker.tick(10);
    pub.setLink({ latencyMs: 5 }); // the second message is faster but must not overtake the first
    pub.publish('t', 'second');
    broker.tick(79);
    expect(sub.received).toEqual([]);
    broker.tick(80);
    expect(sub.received.map((m) => [m.payload, m.tMs])).toEqual([['first', 80], ['second', 80]]);
    expect(broker.log.filter((p) => p.type === 'PUBLISH').map((p) => [p.clientId, p.tMs, p.arrivedAtMs])).toEqual([
      ['pub', 0, 30], ['pub', 10, 30], ['sub', 30, 80], ['sub', 30, 80],
    ]);
  });

  it('reports not-connected instead of sending on a closed connection', () => {
    const { pub } = setup();
    pub.disconnect();
    expect(pub.connected).toBe(false);
    expect(pub.publish('t', 'x')).toEqual({ ok: false, reason: 'not-connected' });
    expect(pub.subscribe('t')).toEqual({ ok: false, reason: 'not-connected' });
    expect(pub.unsubscribe('t')).toEqual({ ok: false, reason: 'not-connected' });
  });
});

describe('retained messages', () => {
  it('keeps the last retained message per topic for future subscribers', () => {
    const broker = new MqttBroker();
    const pub = join(broker, { clientId: 'pub' });
    const early = join(broker, { clientId: 'early' });
    early.subscribe('plant/#', 1);
    pub.publish('plant/line1/state', 'RUN', { retain: true, qos: 1 });
    pub.publish('plant/line1/state', 'STOP', { retain: true, qos: 1 });
    pub.publish('plant/line1/count', '17'); // not retained
    // An existing subscription sees live messages with RETAIN = 0.
    expect(early.received.map((m) => [m.payload, m.retain])).toEqual([['RUN', false], ['STOP', false], ['17', false]]);
    expect(broker.retained).toEqual([{ topic: 'plant/line1/state', payload: 'STOP', qos: 1, tMs: 0 }]);

    broker.tick(5000);
    const late = join(broker, { clientId: 'late' });
    late.subscribe('plant/+/state', 0);
    // A new subscription gets the stored message at once, flagged RETAIN = 1, at min(QoS).
    expect(late.received).toEqual([{ topic: 'plant/line1/state', payload: 'STOP', qos: 0, retain: true, dup: false, packetId: undefined, tMs: 5000 }]);
    // Subscribing again re-sends it [MQTT-3.8.4-3].
    late.subscribe('plant/+/state', 1);
    expect(late.received.map((m) => [m.payload, m.retain, m.qos])).toEqual([['STOP', true, 0], ['STOP', true, 1]]);
    expect(broker.topics().find((t) => t.topic === 'plant/line1/state')).toMatchObject({ count: 2, lastPayload: 'STOP', retained: true });
  });

  it('clears the retained message with an empty retained payload', () => {
    const broker = new MqttBroker();
    const pub = join(broker, { clientId: 'pub' });
    pub.publish('plant/line1/state', 'RUN', { retain: true });
    const live = join(broker, { clientId: 'live' });
    live.subscribe('plant/#');
    live.clearReceived();
    pub.publish('plant/line1/state', '', { retain: true });
    expect(broker.retained).toEqual([]);
    // The empty message itself is still forwarded to current subscribers.
    expect(live.received.map((m) => [m.payload, m.retain])).toEqual([['', false]]);
    const late = join(broker, { clientId: 'late' });
    late.subscribe('plant/#');
    expect(late.received).toEqual([]);
    expect(broker.events.filter((e) => e.kind.startsWith('retained')).map((e) => e.kind)).toEqual(['retained-stored', 'retained-cleared']);
  });
});

describe('last will', () => {
  const will = { topic: 'plant/line1/status', payload: 'offline', qos: 1 as const, retain: true };

  it('is published 1.5 × keep-alive after the link died without DISCONNECT', () => {
    const broker = new MqttBroker();
    const plc = join(broker, { clientId: 'plc', keepAliveS: 10, will });
    const watcher = join(broker, { clientId: 'watcher' });
    watcher.subscribe('plant/+/status', 1);
    const closed: string[] = [];
    plc.onClose((r) => closed.push(r));

    broker.tick(4000);
    plc.dropConnection();
    expect(plc.connected).toBe(false);
    expect(closed).toEqual(['connection-lost']);
    // The broker has not noticed anything yet.
    expect(broker.isConnected('plc')).toBe(true);
    broker.tick(14999);
    expect(watcher.received).toEqual([]);
    expect(broker.log.some((p) => p.type === 'PINGREQ')).toBe(false); // a dead client sends no ping

    // Last packet from the PLC was its CONNECT at t = 0, so the deadline is 0 + 1.5 × 10 s.
    broker.tick(15000);
    expect(broker.isConnected('plc')).toBe(false);
    expect(watcher.received).toEqual([{ topic: 'plant/line1/status', payload: 'offline', qos: 1, retain: false, dup: false, packetId: 1, tMs: 15000 }]);
    expect(broker.events.filter((e) => e.clientId === 'plc').map((e) => [e.tMs, e.kind])).toEqual([
      [0, 'client-connected'], [15000, 'keepalive-timeout'], [15000, 'client-disconnected'], [15000, 'will-published'],
    ]);
    // retain = true: whoever subscribes later still learns that the PLC is offline.
    const late = join(broker, { clientId: 'late' });
    late.subscribe('plant/line1/status');
    expect(late.received.map((m) => [m.payload, m.retain])).toEqual([['offline', true]]);
    expect(closed).toEqual(['connection-lost']); // no second notification
    expect(broker.stats.willsPublished).toBe(1);
  });

  it('counts the 1.5 × keep-alive from the last packet the broker received', () => {
    const broker = new MqttBroker();
    const plc = join(broker, { clientId: 'plc', keepAliveS: 10, will });
    const watcher = join(broker, { clientId: 'watcher' });
    watcher.subscribe('#');
    broker.tick(12000); // PINGREQ at t = 10 s
    plc.dropConnection();
    broker.tick(24999);
    expect(watcher.received).toEqual([]);
    broker.tick(25000);
    expect(watcher.received.map((m) => m.payload)).toEqual(['offline']);
  });

  it('is discarded by a clean DISCONNECT', () => {
    const broker = new MqttBroker();
    const plc = join(broker, { clientId: 'plc', keepAliveS: 10, will });
    const watcher = join(broker, { clientId: 'watcher' });
    watcher.subscribe('#');
    plc.disconnect();
    broker.tick(600000);
    expect(watcher.received).toEqual([]);
    expect(broker.retained).toEqual([]);
    expect(trace(broker.log.filter((p) => p.clientId === 'plc'))).toEqual(['→ plc CONNECT plc', '← plc CONNACK', '→ plc DISCONNECT']);
  });

  it('is never published with keep-alive 0, because the broker cannot detect the dead link', () => {
    const broker = new MqttBroker();
    const plc = join(broker, { clientId: 'plc', keepAliveS: 0, will });
    const watcher = join(broker, { clientId: 'watcher' });
    watcher.subscribe('#');
    plc.dropConnection();
    broker.tick(3600000);
    expect(watcher.received).toEqual([]);
    expect(broker.isConnected('plc')).toBe(true);
  });
});

describe('QoS 1: at least once', () => {
  it('acknowledges every PUBLISH with PUBACK on both hops', () => {
    const { broker, pub, sub } = setup();
    const r = pub.publish('t', 'hello', { qos: 1 });
    expect(r).toMatchObject({ ok: true, packetId: 1 });
    expect(trace(broker.log)).toEqual([
      '→ pub PUBLISH q1 #1 t',
      '← pub PUBACK #1',
      '← sub PUBLISH q1 #1 t',
      '→ sub PUBACK #1',
    ]);
    expect(pub.inflight).toBe(0);
    expect(pub.stats).toMatchObject({ publishesSent: 1, retransmissions: 0, publishesCompleted: 1 });
    expect(sub.received).toHaveLength(1);
  });

  it('duplicates the message when the PUBACK to the publisher is lost', () => {
    const { broker, pub, sub } = setup();
    pub.dropNext({ type: 'PUBACK' });
    pub.publish('t', 'hello', { qos: 1 });
    expect(pub.inflight).toBe(1);
    broker.tick(1999);
    expect(sub.received).toHaveLength(1);
    broker.tick(2000); // retry timer
    expect(trace(broker.log)).toEqual([
      '→ pub PUBLISH q1 #1 t',
      '← pub PUBACK #1 ✕',
      '← sub PUBLISH q1 #1 t',
      '→ sub PUBACK #1',
      '→ pub PUBLISH q1 #1 DUP t',
      '← pub PUBACK #1',
      '← sub PUBLISH q1 #2 t',
      '→ sub PUBACK #2',
    ]);
    // The subscriber got it twice, and the second copy does NOT carry DUP: the broker cannot
    // know the retransmission was one, and the DUP flag is per hop [MQTT-3.3.1-3].
    expect(sub.received.map((m) => [m.payload, m.dup])).toEqual([['hello', false], ['hello', false]]);
    expect(pub.inflight).toBe(0);
    expect(pub.stats).toMatchObject({ publishesSent: 2, retransmissions: 1, publishesCompleted: 1 });
  });

  it('marks the copy DUP when the subscriber-side PUBACK is lost', () => {
    const { broker, pub, sub } = setup();
    sub.dropNext({ type: 'PUBACK' });
    pub.publish('t', 'hello', { qos: 1 });
    broker.tick(2000);
    expect(trace(broker.log).slice(2)).toEqual([
      '← sub PUBLISH q1 #1 t',
      '→ sub PUBACK #1 ✕',
      '← sub PUBLISH q1 #1 DUP t',
      '→ sub PUBACK #1',
    ]);
    expect(sub.received.map((m) => m.dup)).toEqual([false, true]);
    expect(broker.stats.retransmissions).toBe(1);
  });

  it('delivers once when the PUBLISH itself is lost and retransmitted', () => {
    const { broker, pub, sub } = setup();
    pub.dropNext({ type: 'PUBLISH', dir: 'c2b' });
    pub.publish('t', 'hello', { qos: 1 });
    expect(sub.received).toHaveLength(0);
    broker.tick(2000);
    expect(sub.received.map((m) => m.payload)).toEqual(['hello']);
  });

  it('does not retransmit on a timer when retryIntervalMs is 0', () => {
    const { broker, pub, sub } = setup({ retryIntervalMs: 0 });
    pub.dropNext({ type: 'PUBLISH' });
    pub.publish('t', 'hello', { qos: 1 });
    broker.tick(60000);
    expect(sub.received).toHaveLength(0);
    expect(pub.inflight).toBe(1);
  });
});

describe('QoS 2: exactly once', () => {
  it('runs the four-step handshake on both hops and forwards on PUBREL', () => {
    const { broker, pub, sub } = setup();
    const seen: number[] = [];
    sub.onMessage(() => seen.push(broker.log.length));
    pub.publish('t', 'hello', { qos: 2 });
    expect(trace(broker.log)).toEqual([
      '→ pub PUBLISH q2 #1 t',
      '← pub PUBREC #1',
      '→ pub PUBREL #1',
      '← pub PUBCOMP #1',
      '← sub PUBLISH q2 #1 t',
      '→ sub PUBREC #1',
      '← sub PUBREL #1',
      '→ sub PUBCOMP #1',
    ]);
    // The application gets the message when PUBREL arrives (PUBCOMP is sent just before the hand-over).
    expect(seen).toEqual([8]);
    expect(sub.received).toHaveLength(1);
    expect(pub.inflight).toBe(0);
  });

  it('delivers exactly once whichever single packet of the handshake is lost', () => {
    for (const who of ['pub', 'sub'] as const) {
      for (const type of ['PUBLISH', 'PUBREC', 'PUBREL', 'PUBCOMP'] as const) {
        const { broker, pub, sub } = setup();
        (who === 'pub' ? pub : sub).dropNext({ type });
        pub.publish('t', 'hello', { qos: 2 });
        broker.tick(10000);
        expect(sub.received.map((m) => m.payload), `${type} lost on the ${who} link`).toEqual(['hello']);
        expect(pub.inflight, `${type} lost on the ${who} link`).toBe(0);
        expect(broker.sessionInfo().every((s) => s.inflight === 0)).toBe(true);
      }
    }
  });

  it('shows the retransmissions when PUBREC is lost', () => {
    const { broker, pub } = setup();
    pub.dropNext({ type: 'PUBREC' });
    pub.publish('t', 'hello', { qos: 2 });
    broker.tick(2000);
    expect(trace(broker.log.filter((p) => p.clientId === 'pub'))).toEqual([
      '→ pub PUBLISH q2 #1 t',
      '← pub PUBREC #1 ✕',
      '→ pub PUBLISH q2 #1 DUP t',
      '← pub PUBREC #1',
      '→ pub PUBREL #1',
      '← pub PUBCOMP #1',
    ]);
  });
});

describe('lossy links (seeded)', () => {
  function run(qos: 0 | 1 | 2, seed: number) {
    const broker = new MqttBroker({ seed });
    const pub = join(broker, { clientId: 'pub', link: { lossRate: 0.3 } });
    const sub = join(broker, { clientId: 'sub', link: { lossRate: 0.3 } });
    sub.subscribe('t', 2);
    for (let i = 0; i < 200; i++) { pub.publish('t', String(i), { qos }); broker.advance(100); }
    for (let i = 0; i < 200 && (pub.inflight > 0 || broker.sessionInfo().some((s) => s.inflight > 0)); i++) broker.advance(2000);
    const counts = new Map<string, number>();
    for (const m of sub.received) counts.set(m.payload, (counts.get(m.payload) ?? 0) + 1);
    return { broker, pub, sub, counts, payloads: sub.received.map((m) => m.payload) };
  }

  it('QoS 0 loses messages', () => {
    const { counts, payloads, broker } = run(0, 7);
    // Each message survives two independent 30 % losses: about 0.7 × 0.7 × 200 = 98 arrive.
    expect(payloads.length).toBeGreaterThan(70);
    expect(payloads.length).toBeLessThan(130);
    expect(Math.max(...counts.values())).toBe(1); // never duplicated
    expect(payloads.length).toBe(broker.log.filter((p) => p.type === 'PUBLISH' && p.dir === 'b2c' && !p.lost).length);
    expect(broker.log.some((p) => p.type === 'PUBACK')).toBe(false);
  });

  it('QoS 1 delivers everything at least once, some of it twice', () => {
    const { counts, payloads, pub } = run(1, 7);
    expect(counts.size).toBe(200);
    expect(payloads.length).toBeGreaterThan(200);
    expect(pub.inflight).toBe(0);
    expect(pub.stats.retransmissions).toBeGreaterThan(0);
  });

  it('QoS 2 delivers everything exactly once', () => {
    const { counts, payloads, pub, broker } = run(2, 7);
    expect(counts.size).toBe(200);
    expect(payloads.length).toBe(200);
    expect(pub.inflight).toBe(0);
    expect(broker.stats.retransmissions).toBeGreaterThan(0);
  });

  it('is reproducible for a seed and differs between seeds', () => {
    expect(run(0, 7).payloads).toEqual(run(0, 7).payloads);
    expect(run(1, 3).payloads).toEqual(run(1, 3).payloads);
    expect(run(0, 7).payloads).not.toEqual(run(0, 8).payloads);
  });
});

describe('sessions', () => {
  it('queues QoS 1/2 messages for an offline client with cleanSession = 0', () => {
    const broker = new MqttBroker();
    const pub = join(broker, { clientId: 'pub' });
    const first = broker.connect({ clientId: 'hist', cleanSession: false });
    expect(first.ok && first.sessionPresent).toBe(false);
    const hist = first.ok ? first.client : null!;
    hist.subscribe('line/#', 1);
    hist.disconnect();
    expect(broker.sessionInfo().find((s) => s.clientId === 'hist')).toMatchObject({ connected: false, persistent: true, subscriptions: [{ filter: 'line/#', qos: 1 }], queued: 0 });

    pub.publish('line/a', '1', { qos: 1 });
    pub.publish('line/b', '2', { qos: 0 }); // QoS 0 is not stored for offline clients
    pub.publish('line/c', '3', { qos: 2 }); // stored at the subscription QoS 1
    expect(broker.sessionInfo().find((s) => s.clientId === 'hist')).toMatchObject({ queued: 2 });
    expect(broker.stats.droppedForOfflineClients).toBe(1);

    broker.tick(60000);
    broker.log.length = 0;
    const again = hist.reconnect();
    expect(again).toMatchObject({ ok: true, sessionPresent: true });
    expect(hist.received.map((m) => [m.topic, m.payload, m.qos, m.tMs])).toEqual([['line/a', '1', 1, 60000], ['line/c', '3', 1, 60000]]);
    expect(trace(broker.log)).toEqual([
      '→ hist CONNECT hist',
      '← hist CONNACK SP=1',
      '← hist PUBLISH q1 #1 line/a',
      '← hist PUBLISH q1 #2 line/c',
      '→ hist PUBACK #1',
      '→ hist PUBACK #2',
    ]);
    // No SUBSCRIBE was needed: the subscription survived.
    pub.publish('line/d', '4', { qos: 1 });
    expect(hist.received).toHaveLength(3);
  });

  it('forgets everything for cleanSession = 1', () => {
    const broker = new MqttBroker();
    const pub = join(broker, { clientId: 'pub' });
    const live = join(broker, { clientId: 'live' });
    live.subscribe('line/#', 1);
    live.disconnect();
    expect(broker.sessionInfo().map((s) => s.clientId)).toEqual(['pub']);
    pub.publish('line/a', '1', { qos: 1 });
    expect(live.reconnect()).toMatchObject({ ok: true, sessionPresent: false });
    pub.publish('line/a', '2', { qos: 1 });
    expect(live.received).toEqual([]); // not even the subscription is left
  });

  it('discards a stored session when the client comes back with cleanSession = 1', () => {
    const broker = new MqttBroker();
    const pub = join(broker, { clientId: 'pub' });
    const hist = join(broker, { clientId: 'hist', cleanSession: false });
    hist.subscribe('line/#', 1);
    hist.disconnect();
    pub.publish('line/a', '1', { qos: 1 });
    expect(hist.reconnect({ cleanSession: true })).toMatchObject({ ok: true, sessionPresent: false });
    expect(hist.received).toEqual([]);
    expect(broker.events.some((e) => e.kind === 'session-discarded' && e.clientId === 'hist')).toBe(true);
    expect(broker.sessionInfo().find((s) => s.clientId === 'hist')).toMatchObject({ persistent: false, subscriptions: [], queued: 0 });
  });

  it('drops new messages when the offline queue is full', () => {
    const broker = new MqttBroker({ maxQueuedMessages: 3 });
    const pub = join(broker, { clientId: 'pub' });
    const hist = join(broker, { clientId: 'hist', cleanSession: false });
    hist.subscribe('line/#', 1);
    hist.disconnect();
    for (let i = 1; i <= 5; i++) pub.publish('line/a', String(i), { qos: 1 });
    hist.reconnect();
    expect(hist.received.map((m) => m.payload)).toEqual(['1', '2', '3']);
    expect(broker.events.filter((e) => e.kind === 'queue-overflow')).toHaveLength(2);
  });

  it('re-sends unacknowledged messages with DUP when a session is resumed', () => {
    const broker = new MqttBroker();
    const pub = join(broker, { clientId: 'pub' });
    const hist = join(broker, { clientId: 'hist', cleanSession: false, keepAliveS: 10, link: { latencyMs: 100 } });
    hist.subscribe('t', 1);
    pub.publish('t', 'x', { qos: 1 }); // broker → hist PUBLISH is in flight until t = 100 ms
    broker.tick(50);
    hist.dropConnection(); // cable pulled while it is in flight
    broker.tick(2000); // the retry timer fires into the dead link
    expect(hist.received).toEqual([]);
    expect(trace(broker.log.filter((p) => p.clientId === 'hist' && p.type === 'PUBLISH'))).toEqual(['← hist PUBLISH q1 #1 t ✕', '← hist PUBLISH q1 #1 DUP t ✕']);

    broker.tick(3000);
    expect(hist.reconnect()).toMatchObject({ ok: true, sessionPresent: true });
    broker.tick(3100);
    expect(hist.received).toEqual([{ topic: 't', payload: 'x', qos: 1, retain: false, dup: true, packetId: 1, tMs: 3100 }]);
    broker.tick(3200);
    expect(broker.sessionInfo().find((s) => s.clientId === 'hist')).toMatchObject({ inflight: 0, connected: true });
  });

  it('lets the publisher re-send its own unacknowledged QoS 1 message after reconnecting', () => {
    const broker = new MqttBroker({ retryIntervalMs: 0 });
    const sub = join(broker, { clientId: 'sub' });
    sub.subscribe('t', 1);
    const plc = join(broker, { clientId: 'plc', cleanSession: false, keepAliveS: 10 });
    plc.dropNext({ type: 'PUBLISH' });
    plc.publish('t', 'count=5', { qos: 1 });
    plc.dropConnection();
    expect(plc.inflight).toBe(1);
    broker.tick(20000); // keep-alive expired in between
    plc.reconnect();
    expect(sub.received.map((m) => m.payload)).toEqual(['count=5']);
    expect(plc.inflight).toBe(0);
    expect(broker.log.filter((p) => p.clientId === 'plc' && p.type === 'PUBLISH').map((p) => !!p.dup)).toEqual([false, true]);
  });

  it('gives the session to a second connection with the same client id and drops the first', () => {
    const broker = new MqttBroker();
    const watcher = join(broker, { clientId: 'watcher' });
    watcher.subscribe('#');
    const first = join(broker, { clientId: 'plc-1', will: { topic: 'plant/plc-1/status', payload: 'offline' } });
    const closed: string[] = [];
    first.onClose((r) => closed.push(r));
    const second = join(broker, { clientId: 'plc-1' });
    expect(first.connected).toBe(false);
    expect(second.connected).toBe(true);
    expect(closed).toEqual(['session-taken-over']);
    expect(first.publish('x', '1')).toEqual({ ok: false, reason: 'not-connected' });
    // The first connection ended without DISCONNECT, so its will is published.
    expect(watcher.received.map((m) => [m.topic, m.payload])).toEqual([['plant/plc-1/status', 'offline']]);
    expect(broker.sessionInfo().filter((s) => s.clientId === 'plc-1')).toHaveLength(1);
    expect(broker.events.map((e) => e.kind)).toContain('session-taken-over');
    // Two devices configured with the same id keep kicking each other out.
    first.reconnect();
    expect(second.connected).toBe(false);
    expect(first.connected).toBe(true);
  });
});

describe('access control', () => {
  const options: MqttBrokerOptions = {
    users: [{ username: 'plc', password: 'p1' }, { username: 'dash', password: 'd1' }],
    acl: [
      { user: 'plc', topic: 'plant/line1/#', access: 'write' },
      { user: 'dash', topic: 'plant/#', access: 'read' },
      { topic: 'devices/%c/#', access: 'readwrite' },
      { topic: 'plant/line1/recipe', access: 'deny' },
    ],
  };

  it('answers a forbidden SUBSCRIBE with SUBACK 0x80', () => {
    const broker = new MqttBroker(options);
    const dash = join(broker, { clientId: 'dash-1', username: 'dash', password: 'd1' });
    const plc = join(broker, { clientId: 'plc-1', username: 'plc', password: 'p1' });
    expect(dash.subscribe('plant/#', 1)).toEqual({ ok: true, granted: 1, returnCode: 1 });
    expect(dash.subscribe('plant/+/temp')).toMatchObject({ ok: true });
    expect(dash.subscribe('other/#')).toEqual({ ok: false, reason: 'not-authorized', returnCode: 0x80 });
    expect(dash.subscribe('#')).toMatchObject({ ok: false, reason: 'not-authorized' });
    expect(plc.subscribe('plant/line1/#')).toMatchObject({ ok: false, reason: 'not-authorized' }); // write-only account
    expect(broker.log.filter((p) => p.type === 'SUBACK').map((p) => p.returnCode)).toEqual([1, 0, 0x80, 0x80, 0x80]);
    expect(broker.sessionInfo().find((s) => s.clientId === 'dash-1')?.subscriptions).toEqual([{ filter: 'plant/#', qos: 1 }, { filter: 'plant/+/temp', qos: 0 }]);
  });

  it('acknowledges but silently drops a forbidden PUBLISH', () => {
    const broker = new MqttBroker(options);
    const dash = join(broker, { clientId: 'dash-1', username: 'dash', password: 'd1' });
    const plc = join(broker, { clientId: 'plc-1', username: 'plc', password: 'p1' });
    dash.subscribe('plant/#', 1);
    broker.log.length = 0;
    plc.publish('plant/line1/temp', '21', { qos: 1 });
    plc.publish('plant/line2/temp', '22', { qos: 1 }); // outside the PLC's write rule
    plc.publish('plant/line1/recipe', 'secret', { qos: 2 }); // matched by the deny rule
    dash.publish('plant/line1/temp', 'spoofed', { qos: 1 }); // read-only account
    expect(dash.received.map((m) => m.payload)).toEqual(['21']);
    // The publisher cannot tell: every handshake completes normally.
    expect(trace(broker.log.filter((p) => p.clientId === 'plc-1'))).toEqual([
      '→ plc-1 PUBLISH q1 #1 plant/line1/temp', '← plc-1 PUBACK #1',
      '→ plc-1 PUBLISH q1 #2 plant/line2/temp', '← plc-1 PUBACK #2',
      '→ plc-1 PUBLISH q2 #3 plant/line1/recipe', '← plc-1 PUBREC #3', '→ plc-1 PUBREL #3', '← plc-1 PUBCOMP #3',
    ]);
    expect(broker.events.filter((e) => e.kind === 'publish-denied').map((e) => [e.clientId, e.topic])).toEqual([
      ['plc-1', 'plant/line2/temp'], ['plc-1', 'plant/line1/recipe'], ['dash-1', 'plant/line1/temp'],
    ]);
  });

  it('substitutes %c with the client id in rule topics', () => {
    const broker = new MqttBroker(options);
    const a = join(broker, { clientId: 'dev7', username: 'dash', password: 'd1' });
    const b = join(broker, { clientId: 'dev8', username: 'dash', password: 'd1' });
    expect(a.subscribe('devices/dev7/#')).toMatchObject({ ok: true });
    expect(a.subscribe('devices/dev8/#')).toMatchObject({ ok: false });
    b.publish('devices/dev7/cmd', 'not mine'); // dev8 may only write below devices/dev8
    a.publish('devices/dev7/cmd', 'mine');
    expect(a.received.map((m) => m.payload)).toEqual(['mine']);
  });
});

describe('$SYS topics', () => {
  it('are not matched by "#" and need an explicit subscription', () => {
    const broker = new MqttBroker({ sysTopics: true });
    const a = join(broker, { clientId: 'a' });
    a.subscribe('#');
    const b = join(broker, { clientId: 'b' });
    expect(a.received).toEqual([]);
    b.subscribe('$SYS/#');
    expect(b.received.map((m) => [m.topic, m.payload, m.retain])).toEqual([
      ['$SYS/broker/version', 'falab-sim MQTT 3.1.1', true],
      ['$SYS/broker/clients/connected', '2', true],
    ]);
    join(broker, { clientId: 'c' });
    expect(b.received[2]).toMatchObject({ topic: '$SYS/broker/clients/connected', payload: '3', retain: false });
    expect(a.received).toEqual([]);
  });
});

describe('broker control', () => {
  it('publishes its own messages without a client', () => {
    const { broker, sub } = setup();
    expect(broker.publishInternal('t', 'from the broker')).toBe(true);
    expect(broker.publishInternal('t/#', 'bad')).toBe(false);
    expect(sub.received.map((m) => m.payload)).toEqual(['from the broker']);
  });

  it('cuts every connection without wills when it stops, and keeps retained data and persistent sessions', () => {
    const broker = new MqttBroker();
    const a = join(broker, { clientId: 'a', cleanSession: false, will: { topic: 'w', payload: 'a died' } });
    const b = join(broker, { clientId: 'b' });
    a.subscribe('t', 1);
    b.subscribe('#');
    b.publish('state', 'RUN', { retain: true });
    const closed: string[] = [];
    a.onClose((r) => closed.push(r));
    broker.stop();
    expect(broker.isRunning).toBe(false);
    expect(a.connected || b.connected).toBe(false);
    expect(closed).toEqual(['server-shutdown']);
    expect(b.received.map((m) => m.topic)).toEqual(['state']); // no will
    expect(a.reconnect()).toMatchObject({ ok: false, reason: 'network-unreachable' });
    broker.start();
    expect(a.reconnect()).toMatchObject({ ok: true, sessionPresent: true });
    expect(broker.retained.map((r) => r.topic)).toEqual(['state']);
    expect(broker.sessionInfo().map((s) => s.clientId)).toEqual(['a']);
  });

  it('survives a publish loop', () => {
    const broker = new MqttBroker();
    const echo = join(broker, { clientId: 'echo' });
    echo.subscribe('loop');
    echo.onMessage((m) => { echo.publish('loop', m.payload); });
    echo.publish('loop', 'x');
    expect(broker.events.some((e) => e.kind === 'event-storm')).toBe(true);
    // The broker still works afterwards.
    broker.tick(60000);
    expect(broker.isConnected('echo')).toBe(true);
    expect(broker.log.filter((p) => p.type === 'PINGREQ').length).toBe(1);
  });

  it('ignores a tick into the past and caps the packet log', () => {
    const broker = new MqttBroker({ maxLogEntries: 10 });
    const c = join(broker, { clientId: 'c' });
    broker.tick(500);
    broker.tick(100);
    expect(broker.nowMs).toBe(500);
    for (let i = 0; i < 30; i++) c.publish('t', String(i));
    expect(broker.log).toHaveLength(10);
    expect(broker.log[9]).toMatchObject({ type: 'PUBLISH', payload: '29', seq: 32 });
  });

  it('notifies packet and event listeners until they are removed', () => {
    const broker = new MqttBroker();
    const packets: string[] = [];
    const events: string[] = [];
    const offP = broker.onPacket((p) => packets.push(p.type));
    const offE = broker.onEvent((e) => events.push(e.kind));
    const c = join(broker, { clientId: 'c' });
    expect(packets).toEqual(['CONNECT', 'CONNACK']);
    expect(events).toEqual(['client-connected']);
    offP(); offE();
    c.disconnect();
    expect(packets).toHaveLength(2);
    expect(events).toHaveLength(1);
  });
});

describe('zh-TW descriptions', () => {
  it('cover packets, refusals, close reasons and broker events', () => {
    const broker = new MqttBroker({ users: [{ username: 'u', password: 'p' }] });
    const refused = broker.connect({ clientId: 'x' });
    expect(refused.ok ? '' : describeConnectRefusal(refused.reason)).toContain('CONNACK 5');
    expect(describeConnackCode(4)).toContain('密碼');
    const c = join(broker, { clientId: 'c', username: 'u', password: 'p', will: { topic: 'w', payload: 'bye', qos: 1 } });
    c.subscribe('t', 1);
    c.publish('t', 'v', { qos: 1, retain: true });
    c.disconnect();
    for (const p of broker.log) expect(describePacket(p).length, p.type).toBeGreaterThan(5);
    for (const e of broker.events) expect(describeBrokerEvent(e).length, e.kind).toBeGreaterThan(3);
    expect(describePacket(broker.log.find((p) => p.type === 'CONNECT' && p.clientId === 'c')!)).toContain('遺囑');
    expect(describeCloseReason('keepalive-timeout')).toContain('1.5');
    expect(packetLabel(broker.log.find((p) => p.type === 'PUBLISH')!)).toBe('PUBLISH q1 #2 R t');
  });
});

describe('DISCONNECT keeps the order of the TCP stream', () => {
  it('handles a PUBLISH sent just before the DISCONNECT first, even on a slow link', () => {
    const broker = new MqttBroker();
    const pub = join(broker, { clientId: 'pub', link: { latencyMs: 200 }, will: { topic: 'status', payload: 'gone' } });
    const sub = join(broker, { clientId: 'sub' });
    sub.subscribe('#');
    broker.log.length = 0;
    expect(pub.publish('t', 'last words').ok).toBe(true);
    pub.disconnect(); // the PUBLISH is still 200 ms away from the broker
    expect(pub.connected).toBe(false);
    expect(pub.publish('t', 'too late')).toMatchObject({ ok: false, reason: 'not-connected' });
    expect(broker.isConnected('pub')).toBe(true); // the broker has not seen the DISCONNECT yet
    broker.tick(199);
    expect(sub.received).toHaveLength(0);
    broker.tick(200);
    expect(sub.received.map((m) => [m.topic, m.payload])).toEqual([['t', 'last words']]);
    expect(broker.isConnected('pub')).toBe(false);
    expect(trace(broker.log)).toEqual(['→ pub PUBLISH q0 t', '→ pub DISCONNECT', '← sub PUBLISH q0 t']);
    expect(broker.log.map((p) => [p.tMs, p.arrivedAtMs])).toEqual([[0, 200], [0, 200], [200, 200]]);
    broker.tick(60000);
    expect(sub.received).toHaveLength(1); // a DISCONNECT discards the will
    expect(broker.stats.willsPublished).toBe(0);
  });
  it('loses the DISCONNECT too when the cable is pulled while it is on its way', () => {
    const broker = new MqttBroker();
    const pub = join(broker, { clientId: 'pub', keepAliveS: 10, link: { latencyMs: 200 }, will: { topic: 'status', payload: 'gone' } });
    const sub = join(broker, { clientId: 'sub' });
    sub.subscribe('#');
    pub.publish('t', 'x');
    pub.disconnect();
    pub.dropConnection();
    broker.tick(14999);
    expect(sub.received).toHaveLength(0);
    broker.tick(15000); // the broker never saw the DISCONNECT: keep-alive time-out, will published
    expect(sub.received.map((m) => m.payload)).toEqual(['gone']);
    expect(broker.log.find((p) => p.type === 'DISCONNECT')).toMatchObject({ lost: true });
  });
  it('lets a client disconnect from inside its own message handler', () => {
    const broker = new MqttBroker();
    const a = join(broker, { clientId: 'a' });
    const b = join(broker, { clientId: 'b' });
    const seen: string[] = [];
    b.subscribe('#', 1);
    b.onMessage((m) => seen.push(m.payload));
    a.subscribe('cmd');
    a.onMessage(() => { a.publish('status', 'bye', { qos: 1 }); a.disconnect(); });
    b.publish('cmd', 'stop');
    expect(seen).toEqual(['stop', 'bye']);
    expect([a.connected, broker.isConnected('a')]).toEqual([false, false]);
  });
});
