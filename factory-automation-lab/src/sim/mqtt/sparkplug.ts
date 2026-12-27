/**
 * Sparkplug B on top of the MQTT broker simulation: the topic namespace, birth and death
 * certificates, report by exception with sequence numbers, and a host application that tracks
 * which edge nodes and devices are alive.
 *
 *   spBv1.0/<group_id>/<message_type>/<edge_node_id>[/<device_id>]
 *
 * Real Sparkplug B payloads are Google Protocol Buffers (binary). Here a payload is JSON text
 * with the same fields (timestamp, metrics[name, timestamp, dataType, value], seq), so that it
 * can be read in a log. Aliases, templates, data sets and metric properties are not modelled.
 */
import type { MqttBroker, MqttClient, MqttConnectResult, MqttWill } from './broker';

export const SPARKPLUG_NAMESPACE = 'spBv1.0';

/** N… = about the edge node itself, D… = about a device behind it. BIRTH/DEATH = online/offline, DATA = values, CMD = commands to it. */
export type SparkplugMessageType = 'NBIRTH' | 'NDEATH' | 'DBIRTH' | 'DDEATH' | 'NDATA' | 'DDATA' | 'NCMD' | 'DCMD';
export const SPARKPLUG_MESSAGE_TYPES: readonly SparkplugMessageType[] = ['NBIRTH', 'NDEATH', 'DBIRTH', 'DDEATH', 'NDATA', 'DDATA', 'NCMD', 'DCMD'];

export interface SparkplugTopic {
  groupId: string;
  messageType: SparkplugMessageType;
  edgeNodeId: string;
  /** Required for D… messages, not allowed for N… messages. */
  deviceId?: string;
}

export type SparkplugTopicIssueCode = 'wrong-namespace' | 'wrong-level-count' | 'unknown-message-type' | 'empty-id' | 'reserved-character' | 'device-id-missing' | 'device-id-not-allowed';

export type SparkplugParsedTopic =
  | ({ ok: true; kind: 'message' } & SparkplugTopic)
  | { ok: true; kind: 'state'; hostId: string }
  | { ok: false; code: SparkplugTopicIssueCode; detail: string };

/** Check the parts of a topic: ids may not be empty or contain `/`, `+` or `#`; only D… messages carry a device id. */
export function checkSparkplugTopic(t: SparkplugTopic): { ok: true } | { ok: false; code: SparkplugTopicIssueCode; detail: string } {
  if (!SPARKPLUG_MESSAGE_TYPES.includes(t.messageType)) return { ok: false, code: 'unknown-message-type', detail: `"${t.messageType}" is not a Sparkplug message type.` };
  for (const [name, id] of [['group_id', t.groupId], ['edge_node_id', t.edgeNodeId], ['device_id', t.deviceId]] as const) {
    if (id === undefined) continue;
    if (id === '') return { ok: false, code: 'empty-id', detail: `${name} is empty.` };
    if (/[/+#]/.test(id)) return { ok: false, code: 'reserved-character', detail: `${name} "${id}" contains one of the reserved characters / + #.` };
  }
  const device = t.messageType.startsWith('D');
  if (device && t.deviceId === undefined) return { ok: false, code: 'device-id-missing', detail: `${t.messageType} is about a device and needs a device_id.` };
  if (!device && t.deviceId !== undefined) return { ok: false, code: 'device-id-not-allowed', detail: `${t.messageType} is about the edge node itself and has no device_id.` };
  return { ok: true };
}

/** `spBv1.0/Plant1/DDATA/Line1/Filler`. Does not validate; see `checkSparkplugTopic`. */
export function sparkplugTopic(t: SparkplugTopic): string {
  return [SPARKPLUG_NAMESPACE, t.groupId, t.messageType, t.edgeNodeId, ...(t.deviceId !== undefined ? [t.deviceId] : [])].join('/');
}

/**
 * Topic on which a host application announces whether it is online (Sparkplug 3.0):
 * `spBv1.0/STATE/<host_id>`, retained, payload `{"online":true,"timestamp":…}`. (Sparkplug 2.2
 * used `STATE/<host_id>` with the text `ONLINE` / `OFFLINE`.)
 */
export function sparkplugStateTopic(hostId: string): string { return `${SPARKPLUG_NAMESPACE}/STATE/${hostId}`; }

export function parseSparkplugTopic(topic: string): SparkplugParsedTopic {
  const parts = topic.split('/');
  if (parts[0] !== SPARKPLUG_NAMESPACE) return { ok: false, code: 'wrong-namespace', detail: `A Sparkplug B topic starts with ${SPARKPLUG_NAMESPACE}, not "${parts[0]}".` };
  if (parts[1] === 'STATE') return parts.length === 3 && parts[2] !== '' ? { ok: true, kind: 'state', hostId: parts[2] } : { ok: false, code: 'wrong-level-count', detail: 'A STATE topic is spBv1.0/STATE/<host_id>.' };
  if (parts.length < 4 || parts.length > 5) return { ok: false, code: 'wrong-level-count', detail: `Expected ${SPARKPLUG_NAMESPACE}/<group_id>/<message_type>/<edge_node_id>[/<device_id>], got ${parts.length} levels.` };
  const t: SparkplugTopic = { groupId: parts[1], messageType: parts[2] as SparkplugMessageType, edgeNodeId: parts[3] };
  if (parts.length === 5) t.deviceId = parts[4];
  const check = checkSparkplugTopic(t);
  return check.ok ? { ok: true, kind: 'message', ...t } : check;
}

export type SparkplugDataType = 'Int8' | 'Int16' | 'Int32' | 'Int64' | 'UInt8' | 'UInt16' | 'UInt32' | 'UInt64' | 'Float' | 'Double' | 'Boolean' | 'String' | 'DateTime' | 'Text';

/** Numeric data-type codes of the Sparkplug B payload definition. */
export const SPARKPLUG_DATA_TYPE_CODES: Record<SparkplugDataType, number> = {
  Int8: 1, Int16: 2, Int32: 3, Int64: 4, UInt8: 5, UInt16: 6, UInt32: 7, UInt64: 8, Float: 9, Double: 10, Boolean: 11, String: 12, DateTime: 13, Text: 14,
};

export type SparkplugValue = number | boolean | string | null;

export interface SparkplugMetric {
  name: string;
  /** Epoch ms of the value. */
  timestamp: number;
  dataType: SparkplugDataType;
  value: SparkplugValue;
}

export interface SparkplugPayload {
  /** Epoch ms at which the message was sent. */
  timestamp: number;
  metrics: SparkplugMetric[];
  /** 0–255, in every message of an edge node except NDEATH. */
  seq?: number;
}

export function encodeSparkplugPayload(p: SparkplugPayload): string {
  return JSON.stringify(p.seq === undefined ? { timestamp: p.timestamp, metrics: p.metrics } : { timestamp: p.timestamp, metrics: p.metrics, seq: p.seq });
}

/** Null when the text is not a payload. */
export function decodeSparkplugPayload(text: string): SparkplugPayload | null {
  try {
    const p = JSON.parse(text) as SparkplugPayload;
    return p && typeof p.timestamp === 'number' && Array.isArray(p.metrics) ? p : null;
  } catch { return null; }
}

/** Name of the node-control metric a host writes (NCMD, value true) to ask an edge node to send its births again. */
export const REBIRTH_METRIC = 'Node Control/Rebirth';

export interface SparkplugMetricDef { name: string; dataType: SparkplugDataType; value: SparkplugValue }
export interface SparkplugDeviceDef { deviceId: string; metrics: SparkplugMetricDef[] }

export interface SparkplugEdgeNodeOptions {
  groupId: string;
  edgeNodeId: string;
  /** Default `<groupId>-<edgeNodeId>`. */
  clientId?: string;
  /** Metrics of the edge node itself. */
  metrics?: SparkplugMetricDef[];
  devices?: SparkplugDeviceDef[];
  /** Default 30. */
  keepAliveS?: number;
  /** When set, the node waits for this host's STATE "online" before it publishes its births, and goes offline when the host does. */
  primaryHostId?: string;
  /** Wall-clock time of simulation time 0. Default 2025-01-06T08:00:00Z. */
  epochMs?: number;
}

interface LocalMetric extends SparkplugMetricDef { dirty: boolean; timestamp: number }
interface LocalDevice { deviceId: string; online: boolean; metrics: Map<string, LocalMetric> }

const DEFAULT_EPOCH = Date.UTC(2025, 0, 6, 8, 0, 0);

/** An edge node (gateway) that speaks Sparkplug B for itself and the devices behind it. */
export class SparkplugEdgeNode {
  readonly groupId: string;
  readonly edgeNodeId: string;
  private readonly o: SparkplugEdgeNodeOptions;
  private mqtt: MqttClient | null = null;
  private born = false;
  private nextSeq = 0;
  private bd = -1;
  private readonly nodeMetrics = new Map<string, LocalMetric>();
  private readonly devices = new Map<string, LocalDevice>();
  private readonly commandListeners = new Set<(c: { deviceId?: string; name: string; value: SparkplugValue }) => void>();

  constructor(private readonly broker: MqttBroker, options: SparkplugEdgeNodeOptions) {
    this.o = options;
    this.groupId = options.groupId;
    this.edgeNodeId = options.edgeNodeId;
    const local = (m: SparkplugMetricDef): LocalMetric => ({ ...m, dirty: false, timestamp: this.wall() });
    for (const m of options.metrics ?? []) this.nodeMetrics.set(m.name, local(m));
    for (const d of options.devices ?? []) this.devices.set(d.deviceId, { deviceId: d.deviceId, online: true, metrics: new Map(d.metrics.map((m) => [m.name, local(m)])) });
  }

  /** The underlying MQTT client (null before the first connect), e.g. to impair its link. */
  get client(): MqttClient | null { return this.mqtt; }
  /** Connected and NBIRTH published. */
  get online(): boolean { return this.born && !!this.mqtt?.connected; }
  /** Sequence number the next message will carry (0–255). */
  get seq(): number { return this.nextSeq; }
  /** Birth/death sequence number of the current MQTT session; it ties an NDEATH to its NBIRTH. */
  get bdSeq(): number { return Math.max(0, this.bd); }

  private wall(): number { return (this.o.epochMs ?? DEFAULT_EPOCH) + this.broker.nowMs; }
  private topic(messageType: SparkplugMessageType, deviceId?: string): string { return sparkplugTopic({ groupId: this.groupId, messageType, edgeNodeId: this.edgeNodeId, deviceId }); }
  private takeSeq(): number { const s = this.nextSeq; this.nextSeq = (s + 1) % 256; return s; }
  private deathPayload(bdSeq = this.bd): string {
    return encodeSparkplugPayload({ timestamp: this.wall(), metrics: [{ name: 'bdSeq', timestamp: this.wall(), dataType: 'Int64', value: bdSeq }] });
  }

  /**
   * MQTT CONNECT with the NDEATH registered as last will (QoS 1, not retained), subscribe to the
   * command topics, then publish NBIRTH and one DBIRTH per device. Every connect uses the next bdSeq.
   */
  connect(): MqttConnectResult {
    const bdSeq = (this.bd + 1) % 256;
    this.born = false;
    const will: MqttWill = { topic: this.topic('NDEATH'), payload: this.deathPayload(bdSeq), qos: 1, retain: false };
    const first = !this.mqtt;
    const r = this.mqtt
      ? this.mqtt.reconnect({ will, cleanSession: true })
      : this.broker.connect({ clientId: this.o.clientId ?? `${this.groupId}-${this.edgeNodeId}`, cleanSession: true, keepAliveS: this.o.keepAliveS ?? 30, will });
    if (!r.ok) return r; // a refused attempt does not use up a bdSeq
    this.bd = bdSeq;
    this.mqtt = r.client;
    if (first) r.client.onMessage((m) => this.receive(m.topic, m.payload));
    r.client.subscribe(`${SPARKPLUG_NAMESPACE}/${this.groupId}/NCMD/${this.edgeNodeId}/#`, 1);
    r.client.subscribe(`${SPARKPLUG_NAMESPACE}/${this.groupId}/DCMD/${this.edgeNodeId}/#`, 1);
    if (this.o.primaryHostId) r.client.subscribe(sparkplugStateTopic(this.o.primaryHostId), 1); // the retained STATE decides whether to give birth
    else this.birth();
    return r;
  }

  /** Publish NBIRTH (sequence number 0, all node metrics) and a DBIRTH for every online device. */
  rebirth(): void { if (this.mqtt?.connected) this.birth(); }

  private birth(): void {
    if (!this.mqtt) return;
    const now = this.wall();
    this.nextSeq = 0;
    this.born = true;
    const metrics: SparkplugMetric[] = [
      { name: 'bdSeq', timestamp: now, dataType: 'Int64', value: this.bd },
      { name: REBIRTH_METRIC, timestamp: now, dataType: 'Boolean', value: false },
      ...[...this.nodeMetrics.values()].map((m) => ({ name: m.name, timestamp: m.timestamp, dataType: m.dataType, value: m.value })),
    ];
    for (const m of this.nodeMetrics.values()) m.dirty = false;
    this.mqtt.publish(this.topic('NBIRTH'), encodeSparkplugPayload({ timestamp: now, metrics, seq: this.takeSeq() }), { qos: 0 });
    for (const d of this.devices.values()) if (d.online) this.deviceBirth(d);
  }

  private deviceBirth(d: LocalDevice): void {
    const metrics = [...d.metrics.values()].map((m) => ({ name: m.name, timestamp: m.timestamp, dataType: m.dataType, value: m.value }));
    for (const m of d.metrics.values()) m.dirty = false;
    this.mqtt?.publish(this.topic('DBIRTH', d.deviceId), encodeSparkplugPayload({ timestamp: this.wall(), metrics, seq: this.takeSeq() }), { qos: 0 });
  }

  /** Change a metric locally; it is sent with the next `publishChanges()`. Without `deviceId` a metric of the node itself. False when unknown. */
  setMetric(name: string, value: SparkplugValue, deviceId?: string): boolean {
    const m = (deviceId === undefined ? this.nodeMetrics : this.devices.get(deviceId)?.metrics)?.get(name);
    if (!m) return false;
    if (m.value !== value) { m.value = value; m.dirty = true; m.timestamp = this.wall(); }
    return true;
  }

  /** Report by exception: NDATA / DDATA with only the metrics that changed. Returns the topics published to. */
  publishChanges(): string[] {
    if (!this.online || !this.mqtt) return [];
    const out: string[] = [];
    const flush = (messageType: 'NDATA' | 'DDATA', metrics: Map<string, LocalMetric>, deviceId?: string): void => {
      const changed = [...metrics.values()].filter((m) => m.dirty);
      if (!changed.length) return;
      for (const m of changed) m.dirty = false;
      const topic = this.topic(messageType, deviceId);
      this.mqtt!.publish(topic, encodeSparkplugPayload({ timestamp: this.wall(), metrics: changed.map((m) => ({ name: m.name, timestamp: m.timestamp, dataType: m.dataType, value: m.value })), seq: this.takeSeq() }), { qos: 0 });
      out.push(topic);
    };
    flush('NDATA', this.nodeMetrics);
    for (const d of this.devices.values()) if (d.online) flush('DDATA', d.metrics, d.deviceId);
    return out;
  }

  /** The node lost contact with a device (e.g. a Modbus time-out): publish DDEATH. */
  deviceOffline(deviceId: string): void {
    const d = this.devices.get(deviceId);
    if (!d || !d.online) return;
    d.online = false;
    if (this.online) this.mqtt!.publish(this.topic('DDEATH', deviceId), encodeSparkplugPayload({ timestamp: this.wall(), metrics: [], seq: this.takeSeq() }), { qos: 0 });
  }

  /** The device answers again: publish a new DBIRTH with all its metrics. */
  deviceOnline(deviceId: string): void {
    const d = this.devices.get(deviceId);
    if (!d || d.online) return;
    d.online = true;
    if (this.online) this.deviceBirth(d);
  }

  /** Intentional disconnect: the will would not fire, so the node publishes its NDEATH itself, then sends DISCONNECT. */
  disconnect(): void {
    if (!this.mqtt?.connected) return;
    if (this.born) this.mqtt.publish(this.topic('NDEATH'), this.deathPayload(), { qos: 1 });
    this.born = false;
    this.mqtt.disconnect();
  }

  /** The cable is pulled. The broker notices after 1.5 × keep-alive and publishes the NDEATH will. */
  dropConnection(): void {
    this.mqtt?.dropConnection();
    this.born = false;
  }

  /** Called for every metric written by an NCMD / DCMD (the value has already been applied to the local metric). */
  onCommand(cb: (c: { deviceId?: string; name: string; value: SparkplugValue }) => void): () => void {
    this.commandListeners.add(cb);
    return () => { this.commandListeners.delete(cb); };
  }

  private receive(topic: string, payload: string): void {
    const t = parseSparkplugTopic(topic);
    if (!t.ok) return;
    if (t.kind === 'state') {
      if (t.hostId !== this.o.primaryHostId) return;
      let online = false;
      try { online = (JSON.parse(payload) as { online?: boolean }).online === true; } catch { /* treated as offline */ }
      if (online && !this.born) this.birth();
      else if (!online && this.born) this.disconnect(); // without its primary host the node must not keep publishing
      return;
    }
    const p = decodeSparkplugPayload(payload);
    if (!p || (t.messageType !== 'NCMD' && t.messageType !== 'DCMD')) return;
    for (const m of p.metrics) {
      if (t.messageType === 'NCMD' && m.name === REBIRTH_METRIC) { if (m.value === true) this.birth(); continue; }
      if (this.setMetric(m.name, m.value, t.deviceId)) for (const cb of [...this.commandListeners]) cb({ deviceId: t.deviceId, name: m.name, value: m.value });
    }
  }
}

export interface SparkplugMetricState extends SparkplugMetric {
  /** True after the node or device died: the value is the last known one and must not be trusted. */
  stale: boolean;
}

export interface SparkplugDeviceState { deviceId: string; online: boolean; metrics: Map<string, SparkplugMetricState> }

export interface SparkplugNodeState {
  groupId: string;
  edgeNodeId: string;
  online: boolean;
  /** bdSeq of the last NBIRTH. */
  bdSeq: number | null;
  /** Sequence number of the last message accepted. */
  lastSeq: number | null;
  metrics: Map<string, SparkplugMetricState>;
  devices: Map<string, SparkplugDeviceState>;
  births: number;
  deaths: number;
}

export type SparkplugHostIssueCode = 'sequence-gap' | 'data-before-birth' | 'stale-death' | 'bad-payload';

export interface SparkplugHostIssue {
  tMs: number;
  code: SparkplugHostIssueCode;
  /** `<group_id>/<edge_node_id>`. */
  node: string;
  detail: string;
}

export interface SparkplugHostOptions {
  hostId: string;
  /** Default `<hostId>`. */
  clientId?: string;
  /** Ask a node for a rebirth when a sequence number is missing or data arrives before a birth. Default true. */
  autoRebirth?: boolean;
  keepAliveS?: number;
  epochMs?: number;
}

/** A Sparkplug host application (SCADA, historian): knows at any moment which nodes, devices and values are alive. */
export class SparkplugHost {
  readonly hostId: string;
  /** Key `<group_id>/<edge_node_id>`. */
  readonly nodes = new Map<string, SparkplugNodeState>();
  readonly issues: SparkplugHostIssue[] = [];
  private mqtt: MqttClient | null = null;
  private readonly o: SparkplugHostOptions;

  constructor(private readonly broker: MqttBroker, options: SparkplugHostOptions) {
    this.o = options;
    this.hostId = options.hostId;
  }

  get client(): MqttClient | null { return this.mqtt; }
  get online(): boolean { return !!this.mqtt?.connected; }
  node(groupId: string, edgeNodeId: string): SparkplugNodeState | undefined { return this.nodes.get(`${groupId}/${edgeNodeId}`); }

  private wall(): number { return (this.o.epochMs ?? DEFAULT_EPOCH) + this.broker.nowMs; }
  private state(online: boolean, timestamp: number): string { return JSON.stringify({ online, timestamp }); }

  /** CONNECT with a retained "offline" STATE as last will, subscribe to `spBv1.0/#`, then publish the retained "online" STATE. */
  connect(): MqttConnectResult {
    const topic = sparkplugStateTopic(this.hostId);
    const t = this.wall();
    const will: MqttWill = { topic, payload: this.state(false, t), qos: 1, retain: true };
    const first = !this.mqtt;
    const r = this.mqtt ? this.mqtt.reconnect({ will, cleanSession: true }) : this.broker.connect({ clientId: this.o.clientId ?? this.hostId, cleanSession: true, keepAliveS: this.o.keepAliveS ?? 30, will });
    if (!r.ok) return r;
    this.mqtt = r.client;
    if (first) r.client.onMessage((m) => this.receive(m.topic, m.payload));
    r.client.subscribe(`${SPARKPLUG_NAMESPACE}/#`, 1);
    r.client.publish(topic, this.state(true, t), { qos: 1, retain: true });
    return r;
  }

  /** Intentional shutdown: publish the retained "offline" STATE, then DISCONNECT. */
  disconnect(): void {
    if (!this.mqtt?.connected) return;
    this.mqtt.publish(sparkplugStateTopic(this.hostId), this.state(false, this.wall()), { qos: 1, retain: true });
    this.mqtt.disconnect();
  }

  /** NCMD with `Node Control/Rebirth` = true. */
  requestRebirth(groupId: string, edgeNodeId: string): void {
    this.command(groupId, edgeNodeId, undefined, REBIRTH_METRIC, 'Boolean', true);
  }

  /** Write a metric: NCMD for a node metric, DCMD (with `deviceId`) for a device metric. */
  command(groupId: string, edgeNodeId: string, deviceId: string | undefined, name: string, dataType: SparkplugDataType, value: SparkplugValue): void {
    const t = this.wall();
    this.mqtt?.publish(sparkplugTopic({ groupId, messageType: deviceId === undefined ? 'NCMD' : 'DCMD', edgeNodeId, deviceId }), encodeSparkplugPayload({ timestamp: t, metrics: [{ name, timestamp: t, dataType, value }] }), { qos: 0 });
  }

  private issue(code: SparkplugHostIssueCode, node: string, detail: string): void {
    this.issues.push({ tMs: this.broker.nowMs, code, node, detail });
    if (this.issues.length > 200) this.issues.shift();
  }

  private receive(topic: string, text: string): void {
    const t = parseSparkplugTopic(topic);
    if (!t.ok || t.kind !== 'message' || t.messageType === 'NCMD' || t.messageType === 'DCMD') return;
    const key = `${t.groupId}/${t.edgeNodeId}`;
    const p = decodeSparkplugPayload(text);
    if (!p) { this.issue('bad-payload', key, `${t.messageType} with a payload that cannot be decoded.`); return; }
    let node = this.nodes.get(key);
    const apply = (target: Map<string, SparkplugMetricState>, replace: boolean): void => {
      if (replace) target.clear();
      for (const m of p.metrics) target.set(m.name, { ...m, stale: false });
    };

    if (t.messageType === 'NBIRTH') {
      if (!node) { node = { groupId: t.groupId, edgeNodeId: t.edgeNodeId, online: false, bdSeq: null, lastSeq: null, metrics: new Map(), devices: new Map(), births: 0, deaths: 0 }; this.nodes.set(key, node); }
      node.online = true;
      node.births++;
      node.bdSeq = Number(p.metrics.find((m) => m.name === 'bdSeq')?.value ?? 0);
      node.lastSeq = p.seq ?? 0;
      apply(node.metrics, true);
      for (const d of node.devices.values()) { d.online = false; for (const m of d.metrics.values()) m.stale = true; } // devices come back with their own DBIRTH
      return;
    }
    if (t.messageType === 'NDEATH') {
      const bdSeq = Number(p.metrics.find((m) => m.name === 'bdSeq')?.value ?? -1);
      if (!node || !node.online) return;
      if (bdSeq !== node.bdSeq) { this.issue('stale-death', key, `NDEATH with bdSeq ${bdSeq} ignored: the node's current session was born with bdSeq ${node.bdSeq}.`); return; }
      node.online = false;
      node.deaths++;
      for (const m of node.metrics.values()) m.stale = true;
      for (const d of node.devices.values()) { d.online = false; for (const m of d.metrics.values()) m.stale = true; }
      return;
    }
    if (!node || !node.online) {
      this.issue('data-before-birth', key, `${t.messageType} from a node that has not announced itself with an NBIRTH.`);
      if (this.o.autoRebirth ?? true) this.requestRebirth(t.groupId, t.edgeNodeId);
      return;
    }
    const expected = ((node.lastSeq ?? -1) + 1) % 256;
    if (p.seq !== expected) {
      this.issue('sequence-gap', key, `${t.messageType} arrived with sequence number ${p.seq}, expected ${expected}: a message is missing, the picture of this node may be wrong.`);
      for (const m of node.metrics.values()) m.stale = true;
      for (const d of node.devices.values()) for (const m of d.metrics.values()) m.stale = true;
      node.online = false; // nothing is trusted until the node is born again
      if (this.o.autoRebirth ?? true) this.requestRebirth(t.groupId, t.edgeNodeId);
      return;
    }
    node.lastSeq = expected;
    if (t.messageType === 'NDATA') { apply(node.metrics, false); return; }
    const id = t.deviceId!;
    let device = node.devices.get(id);
    if (!device) { device = { deviceId: id, online: false, metrics: new Map() }; node.devices.set(id, device); }
    if (t.messageType === 'DBIRTH') { device.online = true; apply(device.metrics, true); }
    else if (t.messageType === 'DDATA') apply(device.metrics, false);
    else { device.online = false; for (const m of device.metrics.values()) m.stale = true; } // DDEATH
  }
}

/** Learner-facing (zh-TW) meaning of a message type. */
export function describeSparkplugMessageType(type: SparkplugMessageType): string {
  switch (type) {
    case 'NBIRTH': return 'NBIRTH（節點出生證明）：Edge Node 上線後的第一則訊息，列出它全部的 metric 與目前的值；序號從 0 開始。';
    case 'NDEATH': return 'NDEATH（節點死亡證明）：連線時就登記成 MQTT 遺囑（Last Will）。斷線時由 Broker 代為發布，主機端據此把該節點全部資料標成過期。';
    case 'DBIRTH': return 'DBIRTH（設備出生證明）：Edge Node 底下的一台設備上線，列出該設備全部的 metric。';
    case 'DDEATH': return 'DDEATH（設備死亡證明）：Edge Node 發現底下某台設備失聯（例如 Modbus 逾時）時發布。';
    case 'NDATA': return 'NDATA：Edge Node 自身的 metric 有變化時才送（Report by Exception），只帶有變化的項目。';
    case 'DDATA': return 'DDATA：設備的 metric 有變化時才送，只帶有變化的項目。';
    case 'NCMD': return 'NCMD：主機對 Edge Node 下的命令，例如要求重送出生證明（Rebirth）。';
    case 'DCMD': return 'DCMD：主機對設備下的命令，例如寫入設定值。';
  }
}

/** Learner-facing (zh-TW) text for a problem a host application noticed. */
export function describeSparkplugHostIssue(code: SparkplugHostIssueCode): string {
  switch (code) {
    case 'sequence-gap': return '序號不連續：中間有訊息沒收到，主機手上的資料可能已經不對。主機把該節點的資料標成過期，並要求它重送出生證明（Rebirth）。';
    case 'data-before-birth': return '還沒收到出生證明（NBIRTH）就先收到資料：主機不知道這個節點有哪些 metric，所以要求它重送出生證明。';
    case 'stale-death': return '收到的死亡證明（NDEATH）bdSeq 和目前這次連線的不一樣：那是上一次連線留下的遺囑，忽略它。';
    case 'bad-payload': return '訊息內容無法解讀，已忽略。';
  }
}

/** Learner-facing (zh-TW) text for a topic problem. */
export function describeSparkplugTopicIssue(code: SparkplugTopicIssueCode): string {
  switch (code) {
    case 'wrong-namespace': return 'Sparkplug B 的 topic 一定以 spBv1.0 開頭。';
    case 'wrong-level-count': return '階層數不對。格式是 spBv1.0/<group_id>/<message_type>/<edge_node_id>[/<device_id>]。';
    case 'unknown-message-type': return '第三層必須是 NBIRTH、NDEATH、DBIRTH、DDEATH、NDATA、DDATA、NCMD、DCMD 其中之一。';
    case 'empty-id': return 'group_id、edge_node_id、device_id 都不能是空的。';
    case 'reserved-character': return 'ID 裡不能有 /、+、# 這三個保留字元。';
    case 'device-id-missing': return 'D 開頭的訊息（DBIRTH、DDATA…）是關於某台設備的，必須有 device_id。';
    case 'device-id-not-allowed': return 'N 開頭的訊息（NBIRTH、NDATA…）是關於 Edge Node 自己的，不能有 device_id。';
  }
}
