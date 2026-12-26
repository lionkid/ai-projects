# `@/sim/mqtt` — MQTT 3.1.1, edge gateway, Sparkplug B, UNS naming

A behavioural simulation of an MQTT 3.1.1 broker and its clients, plus the IIoT layers that sit
on top of it. It does not open sockets or encode bytes: what a learner configures (client id,
keep-alive, clean session, QoS, retain, will, credentials, port, topic filters) produces the
packets, return codes and deliveries a real broker would produce.

No DOM, no timers, no `Math.random`. Time is passed in; loss is drawn from a seeded generator.

| File | Contents |
|---|---|
| `topic.ts` | topic names and filters: validation, matching, explanations |
| `broker.ts` | `MqttBroker`, `MqttClient`, the packet log |
| `describe.ts` | zh-TW text for packets, return codes, refusals, broker events |
| `edgeGateway.ts` | `EdgeGateway`: tag → topic mapping, report by exception, store and forward |
| `uns.ts` | Unified Namespace topic naming along the ISA-95 hierarchy |
| `sparkplug.ts` | Sparkplug B topics, birth/death certificates, `SparkplugEdgeNode`, `SparkplugHost` |

Every example below is executed by `readme.test.ts`.

## Quick start

```ts
import { MqttBroker } from '@/sim/mqtt';

const broker = new MqttBroker();
const plc = broker.connect({ clientId: 'plc-1', keepAliveS: 10,
  will: { topic: 'plant/line1/plc-1/status', payload: 'offline', qos: 1, retain: true } });
const hmi = broker.connect({ clientId: 'hmi-1' });
if (!plc.ok || !hmi.ok) throw new Error('refused');

hmi.client.subscribe('plant/line1/#', 1);          // { ok: true, granted: 1, returnCode: 1 }
plc.client.publish('plant/line1/filler/speed', '118.4', { qos: 1 });
hmi.client.received[0];   // { topic: 'plant/line1/filler/speed', payload: '118.4', qos: 1, retain: false, dup: false, packetId: 1, tMs: 0 }

plc.client.dropConnection();   // pull the cable: no DISCONNECT is sent
broker.tick(15_000);           // 1.5 × keep-alive later the broker gives up and publishes the will
hmi.client.received[1];        // { topic: 'plant/line1/plc-1/status', payload: 'offline', qos: 1, retain: false, … }
```

`broker.log` then holds (time, direction, client, `packetLabel(p)`):

```
0 → plc-1 CONNECT plc-1                          0 → plc-1 PUBLISH q1 #1 plant/line1/filler/speed
0 ← plc-1 CONNACK                                0 ← plc-1 PUBACK #1
0 → hmi-1 CONNECT hmi-1                          0 ← hmi-1 PUBLISH q1 #1 plant/line1/filler/speed
0 ← hmi-1 CONNACK                                0 → hmi-1 PUBACK #1
0 → hmi-1 SUBSCRIBE #1 plant/line1/# q1      15000 ← hmi-1 PUBLISH q1 #2 plant/line1/plc-1/status
0 ← hmi-1 SUBACK #1 → QoS 1                  15000 → hmi-1 PUBACK #2
```

## Time

- `broker.tick(nowMs)` advances to an absolute time in ms (never backwards); `broker.advance(dtMs)`
  is the relative form. Keep-alive pings, time-outs, delayed packets and retransmissions happen
  inside these calls. `broker.nowMs` is the current time.
- With no link delay everything a call causes has happened when the call returns (`publish()`
  returns after the PUBACK has arrived and the subscribers have the message).
- Same options + same seed + same calls = same log. Each client draws packet loss from its own
  generator, so adding a client does not change what another one loses.

## Broker

```ts
new MqttBroker({
  seed: 1,
  listeners: [{ port: 1883, tls: false }],     // default; add { port: 8883, tls: true } for TLS
  users: [{ username: 'gw', password: 's3cret' }],   // when present, anonymous access is off…
  allowAnonymous: false,                             // …unless this says otherwise
  acl: [{ user: 'gw', topic: 'plant/#', access: 'readwrite' }],
  maxQos: 2, retryIntervalMs: 2000, maxQueuedMessages: 100, maxConnections: Infinity,
  maxLogEntries: 5000, sysTopics: false,
});
```

| Member | Purpose |
|---|---|
| `connect(options): MqttConnectResult` | open a connection; see "Connecting" |
| `tick(nowMs)`, `advance(dtMs)`, `nowMs` | time |
| `log: MqttPacket[]`, `onPacket(cb)` → unsubscribe fn | every packet in both directions |
| `events: BrokerEvent[]`, `onEvent(cb)` | what the broker decided: `client-connected`, `client-disconnected`, `connect-refused`, `keepalive-timeout`, `session-taken-over`, `session-resumed`, `session-discarded`, `will-published`, `retained-stored`, `retained-cleared`, `message-queued`, `queue-overflow`, `publish-denied`, `subscribe-denied`, `event-storm` |
| `retained: RetainedMessage[]` | the retained store |
| `sessionInfo(): SessionInfo[]` | per session: `connected` (the broker's view), `persistent`, `subscriptions`, `queued`, `inflight`, `will`, … |
| `topics(): TopicInfo[]` | every topic seen: `count`, `lastPayload`, `retained` (feeds a topic tree) |
| `isConnected(clientId)` | the broker's view of one client |
| `stats` | connects, publishes in/out, retransmissions, wills, messages dropped for offline clients, bytes |
| `stop()` / `start()`, `isRunning` | power cut: every connection closes (`server-shutdown`, no wills); retained messages and persistent sessions are kept |
| `publishInternal(topic, payload, { qos, retain })` | a message that originates in the broker (bridge, plug-in) |
| `listeners`, `users`, `allowAnonymous`, `acl` | mutable while running |

`MqttPacket`: `{ seq, tMs, dir: 'c2b' | 'b2c', clientId, type, topic?, qos?, retain?, dup?, packetId?, payload?, returnCode?, sessionPresent?, connect?, bytes, lost?, arrivedAtMs? }`.
`bytes` is the exact MQTT 3.1.1 packet length (`mqttPacketBytes`). `lost: true` marks a packet that
never arrived; `arrivedAtMs` is set when it did.

ACL: without `acl` everything is allowed. With `acl`, a matching `deny` rule always wins, otherwise
one matching rule must grant the access; no match means denied. `%c` and `%u` in a rule's topic
stand for the client id and the user name. A subscription is allowed when a rule covers the whole
filter; each delivery is checked again against the topic.

## Connecting

```ts
broker.connect({ clientId, cleanSession: true, keepAliveS: 60, will, username, password,
                 port, tls: false, protocolVersion: '3.1.1', link: { lossRate: 0, latencyMs: 0 } })
// → { ok: true, client, returnCode: 0, sessionPresent } | { ok: false, reason, returnCode?, detail }
```

`port` defaults to 1883, or 8883 with `tls: true`. `detail` is English; use
`describeConnectRefusal(reason)` and `describeConnackCode(code)` for zh-TW.

| What the learner did | Result |
|---|---|
| broker switched off (`broker.stop()`) | `network-unreachable`, no packet at all |
| port nobody listens on | `connection-refused`, no packet |
| plain MQTT to the TLS port (8883) | `tls-required` |
| TLS to the plain port (1883) | `tls-not-offered` |
| keep-alive outside 0…65535, wildcard in the will topic | `protocol-error` (the broker drops the connection without CONNACK) |
| `protocolVersion` other than `'3.1.1'` | CONNACK 1 `unacceptable-protocol-version` |
| empty client id with `cleanSession: false` | CONNACK 2 `identifier-rejected` (with `cleanSession: true` the broker assigns `auto-0001`, …) |
| more than `maxConnections` | CONNACK 3 `server-unavailable` |
| unknown user or wrong password | CONNACK 4 `bad-username-or-password` |
| no user name while anonymous access is off | CONNACK 5 `not-authorized` |
| client id already connected | accepted; the older connection is closed (`session-taken-over`) and its will is published |
| `cleanSession: false`, second connect | accepted with `sessionPresent: true`; subscriptions are still there and queued QoS 1/2 messages arrive |

## Client

| Member | Purpose |
|---|---|
| `publish(topic, payload, { qos = 0, retain = false })` | `{ ok: true, packetId?, packet }` or `{ ok: false, reason: 'not-connected' | 'invalid-topic', check? }` |
| `subscribe(filter, qos = 0)` | `{ ok: true, granted, returnCode }` or `{ ok: false, reason: 'not-connected' | 'invalid-filter' | 'not-authorized', returnCode?: 0x80, check? }` |
| `unsubscribe(filter)` | `{ ok: true, existed }` or a failure as above |
| `disconnect()` | DISCONNECT: the will is discarded; a clean session ends |
| `dropConnection()` | the link dies silently; the broker notices after 1.5 × keep-alive |
| `reconnect(changes?)` | CONNECT again with the same options (or changed ones) |
| `setLink({ lossRate, latencyMs })`, `link` | impair PUBLISH / PUBACK / PUBREC / PUBREL / PUBCOMP on this client's link |
| `dropNext({ type?, dir? }, count = 1)` | lose exactly the next matching packet(s): deterministic "what if this PUBACK is lost" |
| `received: MqttMessage[]`, `onMessage(cb)`, `clearReceived()` | what the application got: `{ topic, payload, qos, retain, dup, packetId?, tMs }` |
| `onClose(cb(reason))` | `client-disconnect`, `connection-lost`, `session-taken-over`, `keepalive-timeout`, `server-shutdown` |
| `connected`, `inflight`, `stats`, `options`, `clientId` | state; `connected` is the client's own view |

What a publish or subscribe mistake gives:

| What the learner did | Result |
|---|---|
| `+` or `#` in a publish topic, empty topic | `invalid-topic`, `check.code` = `wildcard-in-topic-name` / `empty` … (nothing is sent) |
| `sport/#/x`, `sport/tennis#`, `sport+` as filter | `invalid-filter`, `check.code` = `multi-level-not-last` / `multi-level-not-alone` / `single-level-not-alone` |
| subscribe to a filter the ACL does not cover | SUBACK with return code 0x80 → `not-authorized` |
| publish to a topic the ACL forbids | the publish is acknowledged as usual and silently dropped (as MQTT 3.1.1 brokers do); `publish-denied` event |
| subscribe with QoS above `maxQos` | granted QoS is lowered (`granted`) |
| publish while offline | `not-connected`; the client does not buffer (see `EdgeGateway` for store and forward) |
| subscribe to `#` and expect `$SYS/…` | never delivered: a filter starting with a wildcard does not match `$` topics |
| two publishers on one client id | they keep kicking each other out (`session-taken-over` every time) |

## What is modelled

- **QoS**: 0 = PUBLISH; 1 = PUBLISH → PUBACK; 2 = PUBLISH → PUBREC → PUBREL → PUBCOMP, forwarded
  once on PUBREL (the standard's "method A"). A subscriber receives with
  min(publish QoS, granted QoS). With QoS 1 a lost PUBACK leads to a DUP retransmission and the
  subscriber's application gets the message twice (the broker forwards it as a new message, DUP is
  per hop); with QoS 2 it never does.
- **Retained messages**: one per topic, replaced by the next retained publish, cleared by a
  retained publish with an empty payload. Delivered with `retain: true` only to a new subscription;
  live forwards have `retain: false`.
- **Last will**: published when the connection ends without DISCONNECT (keep-alive time-out,
  take-over). A DISCONNECT discards it.
- **Keep-alive**: an idle client sends PINGREQ every keep-alive interval; the broker closes the
  connection 1.5 × keep-alive after the last packet it received. `keepAliveS: 0` switches the
  mechanism off (a dead link is then never noticed).
- **Persistent sessions** (`cleanSession: false`): subscriptions and unacknowledged or queued
  QoS 1/2 messages survive; QoS 0 messages are not queued; at most `maxQueuedMessages` per session,
  further ones are dropped (`queue-overflow`). On resume, unacknowledged packets are sent again
  with DUP.
- **Ordering**: packets on one connection never overtake each other. A DISCONNECT sent right after
  a PUBLISH on a slow link is handled after that PUBLISH.
- **Authentication, ACL, listeners/TLS port**, `$SYS` topics (two of them, opt-in), exact packet
  sizes.

## What is not modelled (say so in a lesson when it matters)

- **Control packets are instant and never lost.** `lossRate` and `latencyMs` apply to PUBLISH and
  its acknowledgements only; CONNECT, SUBSCRIBE, PING and DISCONNECT always get through.
- **Loss on a live connection.** Real MQTT runs on TCP, which does not lose packets while the
  connection lives; messages get lost when the connection breaks. `lossRate` and `dropNext` are a
  classroom device to show the acknowledgement logic without staging a disconnect each time, and
  the retry timer (`retryIntervalMs`, default 2000 ms; 0 = retransmit only on session resume) is a
  classroom value. MQTT 3.1.1 only requires retransmission on reconnect, and many client libraries
  do exactly that.
- TLS itself (certificates, handshake): only "this port speaks TLS, that client does not".
- MQTT 5: reason codes, session expiry, shared subscriptions, will delay, topic aliases, user
  properties. A v5 CONNECT is answered with return code 1.
- Payloads are strings; binary payloads, maximum packet size and flow control are not simulated.
- CONNACK 4 vs 5: this broker answers 4 for a wrong password and 5 for a missing user name.
  Mosquitto answers 5 in both cases.
- Take-over: the will of the displaced connection is published, as the 3.1.1 text requires. Some
  brokers can be configured not to.
- A storm guard stops a publish loop (two clients answering each other without any delay) after
  20 000 events at one instant and reports `event-storm`.

## Topics (`topic.ts`)

```ts
topicMatches('plant/+/filler/#', 'plant/line1/filler/speed')   // true
topicMatches('plant/+', 'plant/line1/filler')                  // false: + is exactly one level
topicMatches('#', '$SYS/broker/version')                       // false
explainTopicMatch(filter, topic)   // { matches, reason?, levels: [{ filter, topic, result: 'equal' | 'single' | 'multi' | … }] }
validateTopicName(topic), validateTopicFilter(filter)   // { ok, code?, level?, detail? }
filterCovers(outer, inner)         // does every topic matched by `inner` also match `outer`?
describeTopicIssue(check), describeTopicMatch(explanation)     // zh-TW
```

Rules implemented: levels are separated by `/` (a leading or trailing slash makes an empty
level); `+` matches exactly one level and must fill it; `#` matches the rest including the parent
level (`a/#` matches `a`) and must be last; names are case-sensitive; at most 65 535 UTF-8 bytes.

## Edge gateway (`edgeGateway.ts`)

```ts
const uplink = broker.connect({ clientId: 'edge-gw-1', keepAliveS: 10,
  will: EdgeGateway.will('acme/taipei/bottling/line1/gateway/status') });   // retained "offline"
const gw = new EdgeGateway({
  uplink: uplink.client,                 // anything with `connected` and `publish(topic, payload, opts)`
  read: (tag) => plc[tag],               // TagValue | { value, quality?, timestampMs? } | undefined
  mappings: [
    { tag: 'speed', topic: 'acme/taipei/bottling/line1/filler/speed', deadband: 0.5, unit: 'bottles/min' },
    { tag: 'count', topic: 'acme/taipei/bottling/line1/filler/count', mode: 'interval', intervalMs: 5000, qos: 1 },
  ],
  statusTopic: 'acme/taipei/bottling/line1/gateway/status',   // retained "online" on every (re)connect
  scanIntervalMs: 1000, bufferSize: 1000, replayPerTick: 0,
});
// every frame, broker first:
broker.tick(nowMs); gw.tick(nowMs);
```

- Mapping: `mode: 'on-change'` (default; a number is reported when it moved more than `deadband`
  from the last *reported* value, anything else when it differs) or `'interval'` (every
  `intervalMs`). `scale`/`offset`/`decimals` convert raw counts, `format: 'json'` (default) gives
  `{"value":118.4,"unit":"bottles/min","quality":"good","timestamp":"2025-01-06T08:00:00.000Z"}`,
  `'raw'` gives `118.4`. The first scan reports every tag.
- A tag that cannot be read (`read` returns `undefined`) is reported once as
  `{"value":null,"quality":"bad",…}`; a `raw` mapping stays silent, which is exactly why raw
  payloads are a poor choice.
- Store and forward: while `uplink.connected` is false, messages go to a FIFO of `bufferSize`
  (oldest dropped when full; `0` = no buffering, values are lost). When the link is back they are
  forwarded oldest first, with their original time stamps, before any new value.
- `gw.stats`: `{ scans, published, replayed, buffered, dropped, suppressed, readErrors }`;
  `gw.buffer`, `gw.events` / `onEvent` (`published`, `stored`, `replayed`, `dropped`, `read-error`,
  `uplink-up`, `uplink-down`, `publish-failed`; `describeGatewayEvent` for zh-TW); `gw.check()` / `checkMappings()` report
  `invalid-topic`, `duplicate-topic`, `duplicate-tag`, `negative-deadband`, `interval-too-short`
  (`describeMappingIssue` for zh-TW).
- The gateway does not reconnect by itself: the lesson decides when (`uplink.client.reconnect()`).
  It notices the link state at its next `tick`.

## Unified Namespace naming (`uns.ts`)

```ts
buildUnsTopic({ enterprise: 'acme', site: 'taipei', area: 'bottling', line: 'line1', cell: 'filler', tag: ['speed'] })
// 'acme/taipei/bottling/line1/filler/speed'
parseUnsTopic(topic)          // the same object, or null with fewer than four levels
validateUnsTopic('Line1/Speed').map((i) => i.code)   // ['uppercase', 'uppercase', 'too-shallow']
```

Issue codes: errors `invalid-topic`, `leading-slash`, `trailing-slash`, `empty-level`,
`system-topic`; warnings `space`, `uppercase`, `special-character`, `too-shallow` (fewer than 5
levels), `too-deep` (more than 8). `describeUnsIssue` gives zh-TW. UNS is a convention, not a
standard: these checks are common practice and the limits are options (`minLevels`, `maxLevels`).

## Sparkplug B (`sparkplug.ts`)

```ts
const host = new SparkplugHost(broker, { hostId: 'scada1' });
host.connect();     // retained spBv1.0/STATE/scada1 = {"online":true,…}; the will is the same topic with online:false
const edge = new SparkplugEdgeNode(broker, { groupId: 'Plant1', edgeNodeId: 'Line1',
  devices: [{ deviceId: 'Filler', metrics: [{ name: 'Speed', dataType: 'Double', value: 120 }] }] });
edge.connect();                           // spBv1.0/Plant1/NBIRTH/Line1 (seq 0), …/DBIRTH/Line1/Filler (seq 1)
edge.setMetric('Speed', 118.4, 'Filler');
edge.publishChanges();                    // …/DDATA/Line1/Filler (seq 2), only the changed metric
edge.dropConnection(); broker.tick(45_000);   // NDEATH arrives as the last will (keep-alive 30 s)
host.node('Plant1', 'Line1');             // { online: false, bdSeq, lastSeq, metrics, devices, births, deaths }; every metric is `stale`
```

- Topics: `sparkplugTopic()`, `parseSparkplugTopic()`, `checkSparkplugTopic()`,
  `sparkplugStateTopic(hostId)`. Format `spBv1.0/<group_id>/<message_type>/<edge_node_id>[/<device_id>]`
  with `NBIRTH NDEATH DBIRTH DDEATH NDATA DDATA NCMD DCMD`. Problems: `wrong-namespace`,
  `wrong-level-count`, `unknown-message-type`, `empty-id`, `reserved-character` (`/ + #` in an id),
  `device-id-missing`, `device-id-not-allowed`.
- `SparkplugEdgeNode`: `connect()` (clean session, NDEATH with the current `bdSeq` registered as
  will with QoS 1 and no retain, subscribes to its NCMD/DCMD topics, then births), `setMetric`,
  `publishChanges()`, `deviceOffline(id)` → DDEATH, `deviceOnline(id)` → DBIRTH, `rebirth()`,
  `disconnect()` (publishes NDEATH itself, then DISCONNECT), `dropConnection()`, `onCommand(cb)`,
  `seq`, `bdSeq`, `online`, `client`. `seq` runs 0…255 and wraps to 0; every NBIRTH restarts it at
  0; `bdSeq` increases with every MQTT connect and ties an NDEATH to its NBIRTH. With
  `primaryHostId` the node waits for that host's STATE before it gives birth and goes offline when
  the host does.
- `SparkplugHost`: `connect()`, `disconnect()`, `node(group, edgeNode)`, `nodes`,
  `requestRebirth()`, `command()` (NCMD/DCMD), `issues` (`sequence-gap`, `data-before-birth`,
  `stale-death`, `bad-payload`; `describeSparkplugHostIssue` for zh-TW). After a sequence gap or
  data from an unknown node it marks the node's metrics stale and sends `Node Control/Rebirth`
  (switch off with `autoRebirth: false`).
- zh-TW: `describeSparkplugMessageType(type)`, `describeSparkplugTopicIssue(code)`.

Not modelled: payloads are JSON text with the Sparkplug field names, not Protocol Buffers; metric
aliases, templates, data sets, properties and historical flags are absent; births are QoS 0 and
NDEATH QoS 1 as in the specification, but message expiry and the host's reorder time-out are not
simulated, and STATE timestamps are not compared (the latest STATE message wins). The STATE topic follows Sparkplug 3.0 (`spBv1.0/STATE/<host_id>`, JSON); 2.2 used
`STATE/<host_id>` with the text `ONLINE` / `OFFLINE`.

## Notes for lesson authors

- **Showing packets**: feed `broker.onPacket` into `SequenceDiagram` (`@/ui/sequenceDiagram`) with
  `packetLabel(p)` as label and `describePacket(p)` as the explanation; `p.lost` → tone `lost`.
  Feed `broker.topics()` into `treeView` (`@/ui/treeView`). The gallery page `#/dev/data-widgets`
  does both.
- **The cable-pull story**: `dropConnection()` → `client.connected` is false at once, but
  `broker.isConnected(id)` stays true until 1.5 × keep-alive has passed; only then is the will
  published. Use a short keep-alive (5–10 s) so that learners do not wait a minute.
- **Deterministic failures**: prefer `dropNext({ type: 'PUBACK', dir: 'b2c' })` to a loss rate
  when a step of a lesson depends on one particular packet being lost.
- **Checks for exercises**: look at `client.received`, `broker.retained`, `broker.sessionInfo()`
  and `broker.events` rather than at the log text.
- Everything in `detail` fields is English; learner-facing zh-TW comes from the `describe…`
  functions.
- Default ports: 1883 plain, 8883 TLS (`MQTT_PORT`, `MQTT_TLS_PORT`).
