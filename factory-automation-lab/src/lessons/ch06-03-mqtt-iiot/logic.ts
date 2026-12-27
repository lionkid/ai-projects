/**
 * DOM-free models behind the scenes of the MQTT lesson. All of them run on the real broker
 * simulation; the task checks look at what the subscribers actually received.
 */
import {
  EdgeGateway, MqttBroker, describeMappingIssue, describeTopicIssue, validateTopicName,
  type MqttClient, type QoS,
} from '@/sim/mqtt';

export const AREA = 'demo/plant1/filling';

function connectOrThrow(broker: MqttBroker, options: Parameters<MqttBroker['connect']>[0]): MqttClient {
  const r = broker.connect(options);
  if (!r.ok) throw new Error(`connect refused: ${r.detail}`);
  return r.client;
}

// ---------------------------------------------------------------- step 1–2: topics
export interface PlantTopic { topic: string; unit: string; base: number; digits: number; temperature: boolean }

export const PLANT_TOPICS: PlantTopic[] = [
  ...[1, 2, 3].flatMap((n): PlantTopic[] => [
    { topic: `${AREA}/line${n}/filler/temperature`, unit: '°C', base: 21 + n, digits: 1, temperature: true },
    { topic: `${AREA}/line${n}/filler/speed`, unit: 'bpm', base: 110 + 5 * n, digits: 0, temperature: false },
    { topic: `${AREA}/line${n}/filler/count`, unit: '瓶', base: 4000 * n, digits: 0, temperature: false },
  ]),
  { topic: 'demo/plant1/packing/line1/packer/speed', unit: '箱/min', base: 9, digits: 0, temperature: false },
];

export interface SubscriptionVerdict { complete: boolean; missing: string[]; extra: string[]; ok: boolean }

/**
 * Did one subscription deliver every temperature and nothing else? `published` and `received`
 * hold the topics seen since the subscription was made; without a full round nothing is decided.
 */
export function judgeSubscription(published: ReadonlySet<string>, received: ReadonlySet<string>): SubscriptionVerdict {
  const complete = PLANT_TOPICS.every((t) => published.has(t.topic));
  const missing = PLANT_TOPICS.filter((t) => t.temperature && !received.has(t.topic)).map((t) => t.topic);
  const extra = PLANT_TOPICS.filter((t) => !t.temperature && received.has(t.topic)).map((t) => t.topic);
  return { complete, missing, extra, ok: complete && !missing.length && !extra.length };
}

// ---------------------------------------------------------------- step 3: QoS
export const BATCH = 20;
const SEND_EVERY_MS = 120;
const RETRY_MS = 600;
export const COUNT_TOPIC = `${AREA}/line1/filler/count-increment`;

export interface QosBatch {
  pubQos: QoS;
  subQos: QoS;
  /** min(publish QoS, subscription QoS): what the subscriber really gets. */
  effective: QoS;
  loss: number;
  sent: number;
  /** How often each of the 20 messages reached the dashboard application. */
  counts: number[];
  packets: number;
  done: boolean;
}

export const batchTotal = (b: QosBatch): number => b.counts.reduce((a, c) => a + c, 0);
export const batchMissing = (b: QosBatch): number => b.counts.filter((c) => c === 0).length;
export const batchDuplicates = (b: QosBatch): number => b.counts.reduce((a, c) => a + Math.max(0, c - 1), 0);

/** Gateway → broker → dashboard with a lossy link on both hops; sends "+1" messages in batches. */
export class QosBench {
  readonly broker: MqttBroker;
  readonly gateway: MqttClient;
  readonly dashboard: MqttClient;
  batch: QosBatch | null = null;
  private nextSendMs = 0;
  private lastPacketMs = 0;

  constructor(seed = 5) {
    this.broker = new MqttBroker({ seed, retryIntervalMs: RETRY_MS, maxLogEntries: 500 });
    this.gateway = connectOrThrow(this.broker, { clientId: 'gateway', keepAliveS: 0 });
    this.dashboard = connectOrThrow(this.broker, { clientId: 'dashboard', keepAliveS: 0 });
    this.broker.onPacket(() => { this.lastPacketMs = this.broker.nowMs; if (this.batch && !this.batch.done) this.batch.packets++; });
    this.dashboard.onMessage((m) => {
      const seq = (JSON.parse(m.payload) as { seq: number }).seq;
      if (this.batch && !this.batch.done) this.batch.counts[seq - 1]++;
    });
  }

  get busy(): boolean { return !!this.batch && !this.batch.done; }

  start(pubQos: QoS, subQos: QoS, loss: number): boolean {
    if (this.busy) return false;
    this.gateway.setLink({ lossRate: loss, latencyMs: 20 });
    this.dashboard.setLink({ lossRate: loss, latencyMs: 20 });
    this.dashboard.subscribe(COUNT_TOPIC, subQos);
    this.batch = { pubQos, subQos, effective: Math.min(pubQos, subQos) as QoS, loss, sent: 0, counts: Array<number>(BATCH).fill(0), packets: 0, done: false };
    this.nextSendMs = this.broker.nowMs;
    return true;
  }

  advance(dtMs: number): void {
    for (let left = dtMs; left > 0; left -= 20) {
      const b = this.batch;
      if (b && !b.done && b.sent < BATCH && this.broker.nowMs >= this.nextSendMs) {
        b.sent++;
        this.nextSendMs += SEND_EVERY_MS;
        this.gateway.publish(COUNT_TOPIC, JSON.stringify({ seq: b.sent, add: 1 }), { qos: b.pubQos });
      }
      this.broker.advance(Math.min(20, left));
      // Quiet for longer than the retry interval: nobody is waiting for an acknowledgement.
      if (b && !b.done && b.sent === BATCH && this.broker.nowMs - this.lastPacketMs > RETRY_MS + 100) b.done = true;
    }
  }
}

export const sawLoss = (b: QosBatch): boolean => b.done && b.effective === 0 && batchMissing(b) > 0;
export const sawDuplicate = (b: QosBatch): boolean => b.done && b.effective === 1 && batchDuplicates(b) > 0;
/** A lucky QoS 1 run on a good link does not count: the setting has to guarantee the result. */
export const isExactlyOnce = (b: QosBatch): boolean =>
  b.done && b.effective === 2 && b.loss >= 0.2 && batchMissing(b) === 0 && batchDuplicates(b) === 0;

// ---------------------------------------------------------------- step 4: retained and will
export const STATUS_TOPIC = `${AREA}/line1/filler/status`;
export const ALARM_TOPIC = `${AREA}/line1/filler/alarm`;

export interface StatusConfig {
  retainBirth: boolean;
  /** '' = no will. */
  willTopic: string;
  willPayload: string;
  willRetain: boolean;
  keepAliveS: number;
}

export interface StatusChecks { freshOnline: boolean; detectsOffline: boolean; freshOffline: boolean }

/** A device that reports its own status, one dashboard that is always open and one opened later. */
export class StatusBench {
  readonly broker = new MqttBroker({ seed: 3, maxLogEntries: 500 });
  config: StatusConfig | null = null;
  checks: StatusChecks = { freshOnline: false, detectsOffline: false, freshOffline: false };
  link: 'none' | 'up' | 'unplugged' | 'stopped' = 'none';
  /** Last status text per dashboard; null = nothing received yet. */
  shownA: string | null = null;
  shownB: string | null = null;
  viewerBOpen = false;
  unpluggedAtMs = 0;
  private device: MqttClient | null = null;
  private viewerB: MqttClient | null = null;
  private readonly viewerA: MqttClient;

  constructor() {
    this.viewerA = connectOrThrow(this.broker, { clientId: 'dash-a', keepAliveS: 0 });
    this.viewerA.subscribe(STATUS_TOPIC, 1);
    this.viewerA.onMessage((m) => { this.shownA = m.payload || null; });
  }

  get checksDone(): boolean { return this.checks.freshOnline && this.checks.detectsOffline && this.checks.freshOffline; }

  /** Connect the device with these settings; earlier retained states are cleared first. */
  apply(config: StatusConfig): void {
    if (this.device?.connected) this.device.disconnect();
    this.config = { ...config };
    this.checks = { freshOnline: false, detectsOffline: false, freshOffline: false };
    this.device = connectOrThrow(this.broker, {
      clientId: 'filler', keepAliveS: config.keepAliveS,
      will: config.willTopic ? { topic: config.willTopic, payload: config.willPayload, qos: 1, retain: config.willRetain } : undefined,
    });
    for (const r of [...this.broker.retained]) this.broker.publishInternal(r.topic, '', { retain: true });
    this.shownA = null;
    this.birth();
  }

  private birth(): void {
    this.link = 'up';
    this.device!.publish(STATUS_TOPIC, 'online', { qos: 1, retain: this.config!.retainBirth });
  }

  unplug(): void {
    if (this.link !== 'up') return;
    this.device!.dropConnection();
    this.link = 'unplugged';
    this.unpluggedAtMs = this.broker.nowMs;
  }

  /** Cable back in, or the device started again: same settings. */
  reconnect(): void {
    if (this.link !== 'unplugged' && this.link !== 'stopped') return;
    this.device!.reconnect();
    this.birth();
  }

  /** Orderly stop: DISCONNECT, so the broker throws the will away. */
  shutdown(): void {
    if (this.link !== 'up') return;
    this.device!.disconnect();
    this.link = 'stopped';
  }

  openViewer(): void {
    if (this.viewerB?.connected) this.viewerB.disconnect();
    this.shownB = null;
    this.viewerBOpen = true;
    const viewer = connectOrThrow(this.broker, { clientId: 'dash-b', keepAliveS: 0 });
    this.viewerB = viewer;
    viewer.onMessage((m) => { this.shownB = m.payload || null; });
    viewer.subscribe(STATUS_TOPIC, 1);
    // Judged at the moment of subscribing: only a retained message can have arrived by now.
    if (this.link === 'up' && this.shownB === 'online') this.checks.freshOnline = true;
    if (this.link === 'unplugged' && this.shownB === 'offline') this.checks.freshOffline = true;
  }

  advance(dtMs: number): void {
    for (let left = dtMs; left > 0; left -= 100) {
      this.broker.advance(Math.min(100, left));
      if (this.link === 'unplugged' && this.shownA === 'offline') this.checks.detectsOffline = true;
    }
  }
}

// ---------------------------------------------------------------- step 5: edge gateway
export const VOLTAGE_TOPIC = `${AREA}/line1/pm1/voltage`;
export const ENERGY_TOPIC = `${AREA}/line1/pm1/energy`;
export const EDGE_STATUS_TOPIC = `${AREA}/line1/edge/status`;
export const OUTAGE_S = 30;
const VOLTAGE_TOLERANCE = 2;
const ENERGY_TOLERANCE = 0.05;
const EPOCH = Date.UTC(2025, 0, 6, 8, 0, 0);

export interface EdgeConfig {
  voltageTopic: string;
  voltageDeadband: number;
  energyTopic: string;
  energyDeadband: number;
  format: 'json' | 'raw';
  bufferSize: number;
}

/** PM1 as the gateway reads it: a slow swing plus jitter, and 36 kW (0.01 kWh every second). */
export function meterAt(tMs: number): { voltage: number; energy: number } {
  const s = tMs / 1000;
  const hash = Math.sin(Math.round(s) * 12.9898) * 43758.5453;
  const jitter = (hash - Math.floor(hash) - 0.5) * 0.6;
  return { voltage: Number((220 + 3 * Math.sin((2 * Math.PI * s) / 40) + jitter).toFixed(1)), energy: Number((12846.5 + s * 0.01).toFixed(2)) };
}

export interface EdgeSample { value: number; /** Measurement time as the dashboard understands it. */ tMs: number }
export interface EdgeVerdict { values: boolean; quiet: boolean; backfilled: boolean; ordered: boolean; ok: boolean }

export class EdgeBench {
  readonly broker = new MqttBroker({ seed: 9, maxLogEntries: 200 });
  readonly voltage: EdgeSample[] = [];
  readonly energy: EdgeSample[] = [];
  /** What the meter really showed at every scan since the settings were applied. */
  readonly truth: { tMs: number; voltage: number; energy: number }[] = [];
  gateway: EdgeGateway | null = null;
  config: EdgeConfig | null = null;
  lastPayload = '';
  edgeStatus = '';
  outage: { startMs: number; endMs: number; over: boolean } | null = null;
  readonly uplink: MqttClient;

  constructor() {
    this.uplink = connectOrThrow(this.broker, { clientId: 'edge-line1', keepAliveS: 10, will: EdgeGateway.will(EDGE_STATUS_TOPIC) });
    const dash = connectOrThrow(this.broker, { clientId: 'dashboard', keepAliveS: 0 });
    dash.onMessage((m) => {
      if (m.topic === EDGE_STATUS_TOPIC) { this.edgeStatus = m.payload; return; }
      if (m.payload === '') return;
      this.lastPayload = m.payload;
      const s = this.decode(m.payload, m.tMs);
      (m.topic === VOLTAGE_TOPIC ? this.voltage : this.energy).push(s);
    });
    for (const t of [VOLTAGE_TOPIC, ENERGY_TOPIC, EDGE_STATUS_TOPIC]) dash.subscribe(t, 1);
  }

  get nowMs(): number { return this.broker.nowMs; }
  get inOutage(): boolean { return !!this.outage && !this.outage.over; }

  /** Bare numbers carry no time, so the dashboard can only use the time of arrival. */
  private decode(payload: string, arrivedMs: number): EdgeSample {
    try {
      const o: unknown = JSON.parse(payload);
      if (o && typeof o === 'object' && 'timestamp' in o && 'value' in o) return { value: Number(o.value), tMs: Date.parse(String(o.timestamp)) - EPOCH };
      return { value: Number(o), tMs: arrivedMs };
    } catch { return { value: Number.NaN, tMs: arrivedMs }; }
  }

  /** Load a mapping table; returns the zh-TW reason when it cannot work. */
  apply(c: EdgeConfig): string | null {
    if (this.inOutage) return '上行連線中斷期間不能改設定，等它恢復。';
    const badTopic = [c.voltageTopic, c.energyTopic].map((t) => validateTopicName(t)).find((r) => !r.ok);
    if (badTopic) return describeTopicIssue(badTopic);
    const gw = new EdgeGateway({
      uplink: this.uplink,
      read: (tag) => {
        const m = meterAt(this.nowMs);
        return tag === 'PM1.Voltage' ? m.voltage : m.energy;
      },
      mappings: [
        { tag: 'PM1.Voltage', topic: c.voltageTopic, deadband: c.voltageDeadband, unit: 'V', qos: 1, retain: true, format: c.format, decimals: 1 },
        { tag: 'PM1.Energy', topic: c.energyTopic, deadband: c.energyDeadband, unit: 'kWh', qos: 1, retain: true, format: c.format, decimals: 2 },
      ],
      statusTopic: EDGE_STATUS_TOPIC, bufferSize: c.bufferSize, epochMs: EPOCH,
    });
    const issue = gw.check()[0];
    if (issue) return describeMappingIssue(issue);
    this.gateway = gw;
    this.config = { ...c };
    this.outage = null;
    this.voltage.length = this.energy.length = this.truth.length = 0;
    this.lastPayload = '';
    return null;
  }

  startOutage(): boolean {
    if (!this.gateway || this.inOutage) return false;
    this.uplink.dropConnection();
    this.outage = { startMs: this.nowMs, endMs: this.nowMs + OUTAGE_S * 1000, over: false };
    return true;
  }

  advance(dtMs: number): void {
    for (let left = dtMs; left > 0; left -= 100) {
      this.broker.advance(Math.min(100, left));
      if (this.outage && !this.outage.over && this.nowMs >= this.outage.endMs) { this.uplink.reconnect(); this.outage.over = true; }
      const gw = this.gateway;
      if (!gw) continue;
      const scans = gw.stats.scans;
      gw.tick(this.nowMs);
      if (gw.stats.scans > scans) this.truth.push({ tMs: this.nowMs, ...meterAt(this.nowMs) });
      if (this.truth.length > 1200) this.truth.shift();
    }
  }

  /** Does the dashboard's record, read by its own time stamps, match what the meter showed? */
  verdict(): EdgeVerdict {
    const follows = (samples: EdgeSample[], key: 'voltage' | 'energy', tol: number, from: number, to: number): boolean => {
      const span = this.truth.filter((t) => t.tMs >= from && t.tMs <= to);
      return span.length > 0 && span.every((t) => {
        let held: EdgeSample | undefined;
        // ISO time stamps are whole milliseconds and may have been rounded up.
        for (const s of samples) if (s.tMs <= t.tMs + 1) held = s;
        return !!held && Math.abs(held.value - t[key]) <= tol + 1e-6;
      });
    };
    const both = (from: number, to: number): boolean =>
      follows(this.voltage, 'voltage', VOLTAGE_TOLERANCE, from, to) && follows(this.energy, 'energy', ENERGY_TOLERANCE, from, to);
    const start = this.truth[0]?.tMs ?? 0;
    const o = this.outage;
    const liveUntil = o ? o.startMs - 1 : this.nowMs;
    const enough = this.truth.length >= 8;
    const values = enough && both(start, Math.max(start, liveUntil));
    const quiet = enough && this.voltage.length > 0 && this.voltage.length <= this.truth.length / 2;
    const inOrder = (a: EdgeSample[]): boolean => a.every((s, i) => i === 0 || s.tMs >= a[i - 1].tMs);
    const ordered = inOrder(this.voltage) && inOrder(this.energy);
    const backfilled = !!o && o.over && !this.gateway?.buffer.length && both(o.startMs, o.endMs);
    return { values, quiet, backfilled, ordered, ok: values && quiet && backfilled && ordered };
  }
}
