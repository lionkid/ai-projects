/**
 * Edge gateway: the box between the machine network and the IT network. It polls tags on the OT
 * side (a PLC, an OPC UA server, a Modbus device: anything behind the `read` callback), maps
 * each tag to an MQTT topic and publishes it on change (with a deadband) or at a fixed interval.
 * While the uplink is down it stores messages and forwards them, oldest first, when the link
 * returns (store and forward).
 *
 *   const gw = new EdgeGateway({
 *     uplink: client,                                   // an MqttClient, or anything with `connected` and `publish`
 *     read: (tag) => plc.read(tag),
 *     mappings: [{ tag: 'DB1.Speed', topic: 'acme/taipei/bottling/line1/filler/speed', deadband: 0.5, unit: 'bottles/min' }],
 *     statusTopic: 'acme/taipei/bottling/line1/gateway/status',
 *   });
 *   loop: gw.tick(nowMs);
 */
import type { QoS } from './broker';
import { validateTopicName } from './topic';

/** What the gateway publishes to. An `MqttClient` fits as it is. */
export interface GatewayUplink {
  readonly connected: boolean;
  publish(topic: string, payload: string, options?: { qos?: QoS; retain?: boolean }): { ok: boolean; reason?: string };
}

export type TagValue = number | boolean | string | null;
export type TagQuality = 'good' | 'uncertain' | 'bad';

export interface TagSample {
  value: TagValue;
  /** Default `good`. */
  quality?: TagQuality;
  /** When the value was measured, on the simulation clock (ms). Default: the time of the scan. */
  timestampMs?: number;
}

export interface TagMapping {
  /** Address on the OT side, passed to `read`: `DB1.Speed`, `40001`, an OPC UA NodeId… */
  tag: string;
  /** MQTT topic to publish to (no wildcards). */
  topic: string;
  /** `on-change` (default): report by exception. `interval`: report every `intervalMs` whether it changed or not. */
  mode?: 'on-change' | 'interval';
  /** `on-change`: a number is reported when it moved more than this from the last reported value. Default 0 (any change). */
  deadband?: number;
  /** `interval` mode: the period in ms. Default 10 000. */
  intervalMs?: number;
  /** Default 0. Use 1 for values that must arrive (counters, alarms). */
  qos?: QoS;
  /** Default false. Retain states and slow values so that a new subscriber gets the last one immediately. */
  retain?: boolean;
  /**
   * `json` (default): `{"value":118.4,"unit":"bottles/min","quality":"good","timestamp":"2025-01-06T08:00:01.000Z"}`.
   * `raw`: only the value as text, e.g. `118.4`: small, but without unit, quality and time.
   */
  format?: 'json' | 'raw';
  unit?: string;
  /** Linear conversion from raw counts to engineering units: published value = raw × scale + offset. */
  scale?: number;
  offset?: number;
  /** Round numbers to this many decimals. */
  decimals?: number;
}

export interface EdgeGatewayOptions {
  uplink: GatewayUplink;
  /** Read one tag from the OT side. Return undefined when the device does not answer or the tag does not exist. */
  read: (tag: string) => TagSample | TagValue | undefined;
  mappings: TagMapping[];
  /** How often the tags are polled, ms. Default 1000. */
  scanIntervalMs?: number;
  /** Messages kept while the uplink is down; when full the oldest is dropped. 0 switches store-and-forward off. Default 1000. */
  bufferSize?: number;
  /** How many stored messages are forwarded per tick once the link is back (0 = all at once). Default 0. */
  replayPerTick?: number;
  /**
   * Topic for the gateway's own state: `online` is published (retained, QoS 1) whenever the
   * uplink comes up. Pair it with a last will on the same topic: `EdgeGateway.will(statusTopic)`.
   */
  statusTopic?: string;
  /** Wall-clock time of simulation time 0, for payload timestamps. Default 2025-01-06T08:00:00Z. */
  epochMs?: number;
}

export interface StoredMessage {
  topic: string;
  payload: string;
  qos: QoS;
  retain: boolean;
  tag: string;
  /** Time of the scan that produced it. */
  tMs: number;
}

export interface GatewayStats {
  scans: number;
  /** Messages handed to the uplink, live and replayed. */
  published: number;
  /** Of those, messages that waited in the buffer first. */
  replayed: number;
  /** Messages currently waiting in the buffer. */
  buffered: number;
  /** Messages lost: buffer overflow, or offline with store-and-forward switched off. */
  dropped: number;
  /** Changes not reported because they stayed inside the deadband. */
  suppressed: number;
  /** Reads that returned nothing. */
  readErrors: number;
}

export type GatewayEventKind = 'published' | 'stored' | 'replayed' | 'dropped' | 'read-error' | 'uplink-up' | 'uplink-down' | 'publish-failed';

export interface GatewayEvent {
  tMs: number;
  kind: GatewayEventKind;
  tag?: string;
  topic?: string;
  detail: string;
}

export type MappingIssueCode = 'invalid-topic' | 'duplicate-topic' | 'duplicate-tag' | 'negative-deadband' | 'interval-too-short';

export interface MappingIssue {
  code: MappingIssueCode;
  /** Index into `mappings`. */
  index: number;
  detail: string;
}

interface TagState {
  reported: boolean;
  value: TagValue;
  quality: TagQuality;
  lastReportMs: number;
}

const round = (v: number, decimals: number | undefined): number => (decimals === undefined ? v : Number(v.toFixed(decimals)));

/** Payload text for a sample, in the mapping's format. */
export function formatTagPayload(m: Pick<TagMapping, 'format' | 'unit'>, value: TagValue, quality: TagQuality, isoTime: string): string {
  if ((m.format ?? 'json') === 'raw') return value === null ? '' : String(value);
  const body: Record<string, unknown> = { value };
  if (m.unit !== undefined) body.unit = m.unit;
  body.quality = quality;
  body.timestamp = isoTime;
  return JSON.stringify(body);
}

/** Check a mapping table the way a gateway's configuration page would. */
export function checkMappings(mappings: TagMapping[], scanIntervalMs = 1000): MappingIssue[] {
  const issues: MappingIssue[] = [];
  const topics = new Map<string, number>();
  const tags = new Map<string, number>();
  mappings.forEach((m, index) => {
    const check = validateTopicName(m.topic);
    if (!check.ok) issues.push({ code: 'invalid-topic', index, detail: `"${m.topic}" is not a valid topic name: ${check.detail ?? check.code}.` });
    if (topics.has(m.topic)) issues.push({ code: 'duplicate-topic', index, detail: `Topic "${m.topic}" is already used by mapping ${topics.get(m.topic)}; the two tags would overwrite each other.` });
    else topics.set(m.topic, index);
    if (tags.has(m.tag)) issues.push({ code: 'duplicate-tag', index, detail: `Tag "${m.tag}" is already mapped by mapping ${tags.get(m.tag)}.` });
    else tags.set(m.tag, index);
    if ((m.deadband ?? 0) < 0) issues.push({ code: 'negative-deadband', index, detail: 'A deadband cannot be negative.' });
    if (m.mode === 'interval' && (m.intervalMs ?? 10000) < scanIntervalMs) issues.push({ code: 'interval-too-short', index, detail: `Interval ${m.intervalMs} ms is shorter than the scan interval ${scanIntervalMs} ms; values cannot be reported faster than they are read.` });
  });
  return issues;
}

/** Learner-facing (zh-TW) text for a mapping issue. */
export function describeMappingIssue(issue: MappingIssue): string {
  switch (issue.code) {
    case 'invalid-topic': return 'Topic 名稱不合法：發佈用的 topic 不能是空的，也不能含有萬用字元 + 或 #。';
    case 'duplicate-topic': return '兩個 tag 對應到同一個 topic，訂閱端會分不出是誰的值。';
    case 'duplicate-tag': return '同一個 tag 被對應了兩次。';
    case 'negative-deadband': return 'Deadband 不能是負數。';
    case 'interval-too-short': return '回報週期比閘道的掃描週期還短：閘道讀得沒那麼快，設了也沒用。';
  }
}

/** Learner-facing (zh-TW) line for a gateway event, for a log panel. */
export function describeGatewayEvent(e: GatewayEvent): string {
  const where = e.topic ? `（${e.topic}）` : '';
  switch (e.kind) {
    case 'published': return `已發佈${where}`;
    case 'stored': return `上行連線中斷，先存在閘道裡${where}`;
    case 'replayed': return `連線恢復，補送先前暫存的資料${where}`;
    case 'dropped': return `資料遺失${where}：暫存區已滿，或沒有啟用 Store and Forward`;
    case 'read-error': return `讀不到 tag ${e.tag ?? ''}：以 quality = bad 回報`;
    case 'uplink-up': return '上行連線（到 Broker）已建立';
    case 'uplink-down': return '上行連線（到 Broker）中斷：之後的資料會先暫存';
    case 'publish-failed': return `Broker 介面拒絕了這筆訊息${where}`;
  }
}

export class EdgeGateway {
  /** The last will that goes with `statusTopic`: put it in the MQTT client's CONNECT options. */
  static will(statusTopic: string): { topic: string; payload: string; qos: QoS; retain: boolean } {
    return { topic: statusTopic, payload: 'offline', qos: 1, retain: true };
  }

  readonly stats: GatewayStats = { scans: 0, published: 0, replayed: 0, buffered: 0, dropped: 0, suppressed: 0, readErrors: 0 };
  /** Recent events, oldest first (at most 500). */
  readonly events: GatewayEvent[] = [];
  mappings: TagMapping[];
  private readonly o: EdgeGatewayOptions;
  private readonly scanMs: number;
  private readonly states = new Map<string, TagState>();
  private queue: StoredMessage[] = [];
  private nextScanMs: number | null = null;
  private now = 0;
  private wasUp: boolean | null = null;
  private readonly listeners = new Set<(e: GatewayEvent) => void>();

  constructor(options: EdgeGatewayOptions) {
    this.o = options;
    this.mappings = options.mappings.map((m) => ({ ...m }));
    this.scanMs = Math.max(1, options.scanIntervalMs ?? 1000);
  }

  get nowMs(): number { return this.now; }
  /** Messages waiting for the uplink, oldest first. */
  get buffer(): readonly StoredMessage[] { return this.queue; }
  /** Problems in the mapping table. */
  check(): MappingIssue[] { return checkMappings(this.mappings, this.scanMs); }
  onEvent(cb: (e: GatewayEvent) => void): () => void {
    this.listeners.add(cb);
    return () => { this.listeners.delete(cb); };
  }

  /**
   * Advance to `nowMs`: forward stored messages if the uplink is up, then run every scan that
   * is due. `read` returns the value "now", so call this at least once per scan interval.
   */
  tick(nowMs: number): void {
    if (nowMs < this.now) return;
    if (this.nextScanMs === null) this.nextScanMs = nowMs;
    this.linkState(nowMs);
    this.forward(nowMs);
    while (this.nextScanMs <= nowMs) {
      this.now = this.nextScanMs;
      this.nextScanMs += this.scanMs;
      this.scan(this.now);
    }
    this.now = nowMs;
  }

  private emit(tMs: number, kind: GatewayEventKind, detail: string, tag?: string, topic?: string): void {
    const e: GatewayEvent = { tMs, kind, tag, topic, detail };
    this.events.push(e);
    if (this.events.length > 500) this.events.splice(0, this.events.length - 500);
    for (const cb of [...this.listeners]) cb(e);
  }

  private linkState(tMs: number): void {
    const up = this.o.uplink.connected;
    if (up === this.wasUp) return;
    const first = this.wasUp === null;
    this.wasUp = up;
    if (up) {
      this.emit(tMs, 'uplink-up', first ? 'Uplink connected.' : `Uplink is back; ${this.queue.length} stored message(s) to forward.`);
      if (this.o.statusTopic) this.o.uplink.publish(this.o.statusTopic, 'online', { qos: 1, retain: true });
    } else {
      this.emit(tMs, 'uplink-down', first ? 'No uplink yet; messages are stored.' : 'Uplink lost; messages are stored until it returns.');
    }
  }

  /** Forward stored messages, oldest first. */
  private forward(tMs: number): void {
    if (!this.queue.length || !this.o.uplink.connected) return;
    const limit = this.o.replayPerTick && this.o.replayPerTick > 0 ? this.o.replayPerTick : Infinity;
    let sent = 0;
    while (this.queue.length && sent < limit) {
      const m = this.queue[0];
      const r = this.o.uplink.publish(m.topic, m.payload, { qos: m.qos, retain: m.retain });
      if (!r.ok && r.reason === 'not-connected') break; // lost again: keep it for the next attempt
      this.queue.shift();
      if (r.ok) { sent++; this.stats.published++; this.stats.replayed++; this.emit(tMs, 'replayed', `Forwarded a value measured at ${m.tMs} ms.`, m.tag, m.topic); }
      else { this.stats.dropped++; this.emit(tMs, 'publish-failed', `The broker interface refused the message (${r.reason ?? 'unknown'}).`, m.tag, m.topic); }
    }
    this.stats.buffered = this.queue.length;
  }

  private scan(tMs: number): void {
    this.stats.scans++;
    this.linkState(tMs);
    for (const m of this.mappings) {
      const raw = this.o.read(m.tag);
      let sample: TagSample;
      if (raw === undefined) {
        this.stats.readErrors++;
        sample = { value: null, quality: 'bad' };
      } else {
        sample = raw !== null && typeof raw === 'object' ? raw : { value: raw };
      }
      let value = sample.value;
      if (typeof value === 'number') value = round(value * (m.scale ?? 1) + (m.offset ?? 0), m.decimals);
      const quality = sample.quality ?? 'good';
      let st = this.states.get(m.tag);
      if (!st) { st = { reported: false, value: null, quality: 'good', lastReportMs: 0 }; this.states.set(m.tag, st); }

      let report: boolean;
      if ((m.mode ?? 'on-change') === 'interval') {
        report = !st.reported || tMs - st.lastReportMs >= (m.intervalMs ?? 10000);
      } else if (!st.reported || st.quality !== quality) {
        report = true;
      } else if (typeof value === 'number' && typeof st.value === 'number') {
        report = Math.abs(value - st.value) > (m.deadband ?? 0);
        if (!report && value !== st.value) this.stats.suppressed++;
      } else {
        report = value !== st.value;
      }
      if (!report) continue;
      if (raw === undefined) this.emit(tMs, 'read-error', `No answer for tag ${m.tag}; reported with quality "bad".`, m.tag, m.topic);
      // A raw payload cannot say "bad": nothing is published, the consumer keeps seeing the old value.
      if (raw === undefined && (m.format ?? 'json') === 'raw') { st.reported = true; st.value = value; st.quality = quality; st.lastReportMs = tMs; continue; }
      st.reported = true;
      st.value = value;
      st.quality = quality;
      st.lastReportMs = tMs;
      const iso = new Date((this.o.epochMs ?? Date.UTC(2025, 0, 6, 8, 0, 0)) + (sample.timestampMs ?? tMs)).toISOString();
      this.send({ topic: m.topic, payload: formatTagPayload(m, value, quality, iso), qos: m.qos ?? 0, retain: m.retain ?? false, tag: m.tag, tMs });
    }
  }

  private send(m: StoredMessage): void {
    // Anything already waiting goes first, so the order of values is never mixed up.
    if (this.o.uplink.connected && !this.queue.length) {
      const r = this.o.uplink.publish(m.topic, m.payload, { qos: m.qos, retain: m.retain });
      if (r.ok) { this.stats.published++; this.emit(m.tMs, 'published', m.payload, m.tag, m.topic); return; }
      if (r.reason !== 'not-connected') { this.stats.dropped++; this.emit(m.tMs, 'publish-failed', `The broker interface refused the message (${r.reason ?? 'unknown'}).`, m.tag, m.topic); return; }
    }
    const size = this.o.bufferSize ?? 1000;
    if (size <= 0) { this.stats.dropped++; this.emit(m.tMs, 'dropped', 'Uplink is down and store-and-forward is off: the value is lost.', m.tag, m.topic); return; }
    this.queue.push(m);
    this.emit(m.tMs, 'stored', `Stored (${this.queue.length} waiting).`, m.tag, m.topic);
    while (this.queue.length > size) {
      const lost = this.queue.shift()!;
      this.stats.dropped++;
      this.emit(m.tMs, 'dropped', `Buffer full (${size}): the oldest stored value, measured at ${lost.tMs} ms, is lost.`, lost.tag, lost.topic);
    }
    this.stats.buffered = this.queue.length;
  }
}
