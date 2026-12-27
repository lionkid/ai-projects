/**
 * Behavioural model of an MQTT 3.1.1 broker and the clients connected to it.
 *
 * It reproduces the packet exchanges a learner sees in a protocol analyser (CONNECT/CONNACK,
 * SUBSCRIBE/SUBACK, the QoS 0/1/2 PUBLISH flows, PINGREQ/PINGRESP, DISCONNECT) and the broker
 * state behind them (sessions, subscriptions, retained messages, wills). It does not encode
 * packets to bytes; sizes are computed from the 3.1.1 wire format. See README.md for the
 * simplifications.
 */
import { createRng, EventQueue, type Rng } from '@/sim/util';
import { filterCovers, topicMatches, utf8Length, validateTopicFilter, validateTopicName, type TopicCheck } from './topic';

// ------------------------------------------------------------------------------------ types

export type QoS = 0 | 1 | 2;

/** Default TCP ports registered for MQTT: 1883 plain, 8883 over TLS. */
export const MQTT_PORT = 1883;
export const MQTT_TLS_PORT = 8883;

export type MqttPacketType =
  | 'CONNECT' | 'CONNACK' | 'PUBLISH' | 'PUBACK' | 'PUBREC' | 'PUBREL' | 'PUBCOMP'
  | 'SUBSCRIBE' | 'SUBACK' | 'UNSUBSCRIBE' | 'UNSUBACK' | 'PINGREQ' | 'PINGRESP' | 'DISCONNECT';

export type PacketDirection = 'c2b' | 'b2c';

/** One control packet between a client and the broker, as recorded in `MqttBroker.log`. */
export interface MqttPacket {
  /** Running number, unique per broker (stable identity for UI selection). */
  seq: number;
  /** Time the packet was sent. */
  tMs: number;
  /** `c2b` = client → broker, `b2c` = broker → client. */
  dir: PacketDirection;
  /** The client end of the connection the packet travels on. */
  clientId: string;
  type: MqttPacketType;
  /** PUBLISH: topic name. SUBSCRIBE / UNSUBSCRIBE: topic filter. */
  topic?: string;
  /** PUBLISH: QoS of this delivery. SUBSCRIBE: requested maximum QoS. */
  qos?: QoS;
  /** PUBLISH: RETAIN flag. */
  retain?: boolean;
  /** PUBLISH: DUP flag (a retransmission of an earlier attempt). */
  dup?: boolean;
  /** Packet identifier (QoS 1/2 PUBLISH and its acknowledgements, SUBSCRIBE, UNSUBSCRIBE and their acks). */
  packetId?: number;
  /** PUBLISH: application payload. */
  payload?: string;
  /** CONNACK: 0 accepted, 1–5 refused. SUBACK: granted QoS 0/1/2 or 0x80 (failure). */
  returnCode?: number;
  /** CONNACK: the broker resumed a stored session. */
  sessionPresent?: boolean;
  /** CONNECT: the fields of the variable header and payload (never the password itself). */
  connect?: { cleanSession: boolean; keepAliveS: number; username?: string; hasPassword: boolean; will?: Required<MqttWill>; protocolVersion: string };
  /** Size on the wire in bytes according to the MQTT 3.1.1 packet layout (without TCP/IP/TLS overhead). */
  bytes: number;
  /** True when the packet never reached the other end (link loss, or the connection died while it was in flight). */
  lost?: boolean;
  /** Time the receiver processed the packet. Undefined while it is in flight and for lost packets. */
  arrivedAtMs?: number;
}

/** A will ("last will and testament") registered in CONNECT. */
export interface MqttWill {
  topic: string;
  payload: string;
  /** Default 0. */
  qos?: QoS;
  /** Default false. */
  retain?: boolean;
}

/** Impairment of one client's link to the broker. */
export interface LinkImpairment {
  /** Probability 0…1 that a PUBLISH, PUBACK, PUBREC, PUBREL or PUBCOMP on this link is lost. */
  lossRate: number;
  /** One-way delay of those packets in milliseconds. */
  latencyMs: number;
}

export interface MqttConnectOptions {
  /**
   * Client identifier; it names the session. An empty string asks the broker to assign one,
   * which is only allowed together with `cleanSession: true` [MQTT-3.1.3-7].
   */
  clientId: string;
  /** Default true: start without stored state and discard the session on disconnect. */
  cleanSession?: boolean;
  /** Keep-alive interval in seconds (0–65535, 0 disables the mechanism). Default 60. */
  keepAliveS?: number;
  will?: MqttWill;
  username?: string;
  password?: string;
  /** TCP port. Default 1883, or 8883 when `tls` is set. */
  port?: number;
  /** Open a TLS connection (the listener on that port must offer TLS). */
  tls?: boolean;
  /** Protocol version requested in CONNECT. The simulated broker speaks 3.1.1 only. Default '3.1.1'. */
  protocolVersion?: '3.1' | '3.1.1' | '5.0';
  /** Initial link impairment (default: no loss, no delay). */
  link?: Partial<LinkImpairment>;
}

/** CONNACK return codes of MQTT 3.1.1 (Table 3.1). */
export const CONNACK_RETURN_CODES = {
  0: 'accepted',
  1: 'unacceptable-protocol-version',
  2: 'identifier-rejected',
  3: 'server-unavailable',
  4: 'bad-username-or-password',
  5: 'not-authorized',
} as const;

/**
 * Why a connection attempt failed. The first five are CONNACK return codes 1–5; the others are
 * failures below MQTT (no CONNACK is ever sent):
 * - `network-unreachable`: the broker is stopped / nothing answers.
 * - `connection-refused`: no listener on that TCP port.
 * - `tls-required`: plain TCP to a TLS listener. `tls-not-offered`: TLS to a plain listener.
 * - `protocol-error`: malformed CONNECT (e.g. wildcard in the will topic); the broker closes the socket.
 */
export type ConnectRefusal =
  | 'unacceptable-protocol-version' | 'identifier-rejected' | 'server-unavailable' | 'bad-username-or-password' | 'not-authorized'
  | 'network-unreachable' | 'connection-refused' | 'tls-required' | 'tls-not-offered' | 'protocol-error';

export type MqttConnectResult =
  | { ok: true; client: MqttClient; returnCode: 0; sessionPresent: boolean }
  | { ok: false; reason: ConnectRefusal; /** CONNACK return code 1–5, absent when no CONNACK was sent. */ returnCode?: 1 | 2 | 3 | 4 | 5; detail: string };

/** An application message as delivered to a subscriber. */
export interface MqttMessage {
  topic: string;
  payload: string;
  /** QoS of this delivery = min(publish QoS, subscription QoS). */
  qos: QoS;
  /** True only for a retained message delivered because of a new subscription. */
  retain: boolean;
  /** DUP flag of the PUBLISH that carried it (a retransmission; with QoS 1 the application may have seen it before). */
  dup: boolean;
  packetId?: number;
  /** Time the application received it. */
  tMs: number;
}

export type MqttPublishResult =
  | { ok: true; /** Present for QoS 1/2. */ packetId?: number; packet: MqttPacket }
  | { ok: false; reason: 'not-connected' | 'invalid-topic'; check?: TopicCheck };

export type MqttSubscribeResult =
  | { ok: true; granted: QoS; returnCode: 0 | 1 | 2 }
  | { ok: false; reason: 'not-connected' | 'invalid-filter' | 'not-authorized'; /** 0x80 when the broker answered with a failure SUBACK. */ returnCode?: 0x80; check?: TopicCheck };

export type MqttUnsubscribeResult =
  | { ok: true; /** Whether the broker had such a subscription. */ existed: boolean }
  | { ok: false; reason: 'not-connected' | 'invalid-filter'; check?: TopicCheck };

/** Why a client's connection ended (argument of `MqttClient.onClose`). */
export type CloseReason =
  /** The client sent DISCONNECT. */
  | 'client-disconnect'
  /** `dropConnection()`: the link died without DISCONNECT. */
  | 'connection-lost'
  /** Another connection used the same client id. */
  | 'session-taken-over'
  /** The broker closed the connection after 1.5 × keep-alive of silence. */
  | 'keepalive-timeout'
  /** The broker was stopped. */
  | 'server-shutdown';

export interface MqttClientStats {
  /** PUBLISH packets sent, including retransmissions. */
  publishesSent: number;
  /** Retransmissions among them (DUP PUBLISH or repeated PUBREL). */
  retransmissions: number;
  /** QoS 1/2 publications whose handshake completed. */
  publishesCompleted: number;
  /** Application messages handed to `onMessage`. */
  messagesReceived: number;
  bytesSent: number;
  bytesReceived: number;
}

/** A client and its connection to the broker, as returned by `MqttBroker.connect()`. */
export interface MqttClient {
  readonly clientId: string;
  /** The options of the last CONNECT. */
  readonly options: Readonly<Required<Omit<MqttConnectOptions, 'will' | 'username' | 'password' | 'link'>> & Pick<MqttConnectOptions, 'will' | 'username' | 'password'>>;
  /** The client's own view: true between a successful CONNECT and disconnect / drop / takeover. */
  readonly connected: boolean;
  /** Link impairment; change it with `setLink()`. */
  readonly link: Readonly<LinkImpairment>;
  /** Messages received so far (oldest first, capped at 500). */
  readonly received: MqttMessage[];
  /** Number of QoS 1/2 publications of this client that are not acknowledged yet. */
  readonly inflight: number;
  readonly stats: Readonly<MqttClientStats>;

  /** Publish an application message. `qos` defaults to 0, `retain` to false. */
  publish(topic: string, payload: string, o?: { qos?: QoS; retain?: boolean }): MqttPublishResult;
  /** Subscribe to a topic filter with a maximum QoS (default 0). Re-subscribing replaces the old QoS. */
  subscribe(filter: string, qos?: QoS): MqttSubscribeResult;
  unsubscribe(filter: string): MqttUnsubscribeResult;
  /** Clean shutdown: sends DISCONNECT, so the broker discards the will. */
  disconnect(): void;
  /** "Pull the cable": the link dies silently. The broker notices after 1.5 × keep-alive and then publishes the will. */
  dropConnection(): void;
  /** Connect again with the same options (optionally changed), e.g. after `dropConnection()`. */
  reconnect(changes?: Partial<MqttConnectOptions>): MqttConnectResult;
  setLink(link: Partial<LinkImpairment>): void;
  /**
   * Deterministically lose the next `count` packets on this link that match (regardless of
   * `lossRate`), e.g. `dropNext({ type: 'PUBACK' })` to provoke a QoS 1 retransmission.
   */
  dropNext(match: { type?: MqttPacketType; dir?: PacketDirection }, count?: number): void;
  /** Called for every application message received. Returns a function that removes the listener. */
  onMessage(cb: (msg: MqttMessage) => void): () => void;
  /** Called when the connection ends, from the client's point of view. Returns a remover. */
  onClose(cb: (reason: CloseReason) => void): () => void;
  /** Forget the messages in `received`. */
  clearReceived(): void;
}

export interface MqttUser { username: string; password: string }

/**
 * Topic access rule. When a broker has an ACL, everything not allowed by a rule is denied and a
 * matching `deny` rule wins over any allow rule.
 */
export interface MqttAclRule {
  /** User name the rule applies to; `'*'` (default) applies to everyone including anonymous clients. */
  user?: string;
  /** Topic filter; `%c` is replaced by the client id and `%u` by the user name (as in Mosquitto pattern ACLs). */
  topic: string;
  /** `read` = may receive / subscribe, `write` = may publish. */
  access: 'read' | 'write' | 'readwrite' | 'deny';
}

export interface MqttListener { port: number; tls: boolean }

export interface MqttBrokerOptions {
  /** Seed of the link-loss random generators. Default 1. */
  seed?: number;
  /** Default: one plain listener on 1883. */
  listeners?: MqttListener[];
  /** Accounts. When present, anonymous access is off unless `allowAnonymous` says otherwise. */
  users?: MqttUser[];
  /** Default: true when there are no `users`, false otherwise. */
  allowAnonymous?: boolean;
  acl?: MqttAclRule[];
  /** Highest QoS the broker grants to a subscription. Default 2. */
  maxQos?: QoS;
  /**
   * Retransmission timer for unacknowledged QoS 1/2 packets in milliseconds; 0 disables it so
   * that retransmission only happens when a session is resumed. Default 2000 (a classroom
   * value, not from the standard; see README).
   */
  retryIntervalMs?: number;
  /** QoS 1/2 messages kept per offline persistent session before new ones are dropped. Default 100. */
  maxQueuedMessages?: number;
  /** Simultaneous connections before CONNACK 3 (server unavailable). Default unlimited. */
  maxConnections?: number;
  /** Oldest packets are dropped from `log` beyond this size. Default 5000. */
  maxLogEntries?: number;
  /** Publish retained `$SYS/broker/version` and `$SYS/broker/clients/connected`. Default false. */
  sysTopics?: boolean;
}

export type BrokerEventKind =
  | 'client-connected' | 'client-disconnected' | 'connect-refused'
  | 'keepalive-timeout' | 'session-taken-over' | 'session-resumed' | 'session-discarded'
  | 'will-published' | 'retained-stored' | 'retained-cleared'
  | 'message-queued' | 'queue-overflow' | 'publish-denied' | 'subscribe-denied' | 'event-storm';

/** Something that happened inside the broker (not a packet): for notes in a diagram and for task checks. */
export interface BrokerEvent {
  tMs: number;
  kind: BrokerEventKind;
  clientId?: string;
  topic?: string;
  /** English one-liner. Use `describeBrokerEvent()` for zh-TW. */
  detail: string;
}

export interface RetainedMessage { topic: string; payload: string; qos: QoS; tMs: number }

/** Read-only snapshot of a session, for status tables. */
export interface SessionInfo {
  clientId: string;
  /** The broker's view. It lags behind reality after `dropConnection()` until the keep-alive expires. */
  connected: boolean;
  /** True when the session was created with cleanSession = false (survives disconnects). */
  persistent: boolean;
  username?: string;
  keepAliveS: number;
  subscriptions: { filter: string; qos: QoS }[];
  /** QoS 1/2 messages waiting for the client to come back. */
  queued: number;
  /** QoS 1/2 messages sent to the client and not acknowledged yet. */
  inflight: number;
  will?: Required<MqttWill>;
}

export interface TopicInfo { topic: string; count: number; lastPayload: string; lastTMs: number; retained: boolean }

export interface MqttBrokerStats {
  connectsAccepted: number;
  connectsRefused: number;
  /** PUBLISH packets that arrived from clients. */
  publishesReceived: number;
  /** PUBLISH packets sent to clients, including retransmissions. */
  publishesSent: number;
  retransmissions: number;
  willsPublished: number;
  /** Messages not stored for an offline session (QoS 0, or the queue was full). */
  droppedForOfflineClients: number;
  bytesReceived: number;
  bytesSent: number;
}

// ------------------------------------------------------------------------------- internals

interface AppMessage { topic: string; payload: string; qos: QoS; retain: boolean }

/** Sender-side state of one QoS 1/2 publication. */
interface OutEntry {
  packetId: number;
  msg: AppMessage;
  state: 'wait-puback' | 'wait-pubrec' | 'wait-pubcomp';
  /** Bumped on every (re)transmission so that older retry timers recognise they are stale. */
  gen: number;
}

interface Session {
  clientId: string;
  username: string | null;
  persistent: boolean;
  subscriptions: Map<string, QoS>;
  conn: Connection | null;
  out: Map<number, OutEntry>;
  queue: AppMessage[];
  nextId: number;
  /** QoS 2 publications received from the client and not yet released by PUBREL. */
  inQos2: Map<number, { msg: AppMessage; allowed: boolean }>;
}

interface Connection {
  session: Session;
  client: ClientImpl;
  /** The broker's view of the network connection. */
  open: boolean;
  keepAliveMs: number;
  cleanSession: boolean;
  will: Required<MqttWill> | null;
  username: string | null;
  lastRxMs: number;
  /** FIFO guards: a later packet never overtakes an earlier one on the same connection. */
  arriveC2b: number;
  arriveB2c: number;
  /** PUBLISH / acknowledgement packets from the client that have not reached the broker yet. */
  c2bInFlight: number;
  /** The client has sent DISCONNECT, but packets it sent before are still on their way. */
  closing: boolean;
}

type SimEvent =
  | { kind: 'arrive'; conn: Connection; packet: MqttPacket; msg?: AppMessage }
  | { kind: 'disconnect'; conn: Connection; packet: MqttPacket }
  | { kind: 'keepalive'; conn: Connection }
  | { kind: 'ping'; conn: Connection }
  | { kind: 'retry'; side: 'client' | 'broker'; conn: Connection; packetId: number; gen: number };

type PacketInit = Omit<MqttPacket, 'seq' | 'tMs' | 'dir' | 'clientId' | 'bytes' | 'lost' | 'arrivedAtMs'>;

const FLOW_PACKETS: ReadonlySet<MqttPacketType> = new Set<MqttPacketType>(['PUBLISH', 'PUBACK', 'PUBREC', 'PUBREL', 'PUBCOMP']);
const MAX_INBOX = 500;
/**
 * Upper bound of events handled at one instant of simulated time. Only a publish loop without
 * any delay (a client republishing to a topic it is subscribed to) gets there.
 */
const MAX_EVENTS_PER_INSTANT = 20000;

function remainingLengthFieldBytes(n: number): number { return n < 128 ? 1 : n < 16384 ? 2 : n < 2097152 ? 3 : 4; }

/**
 * Size of a control packet on the wire according to MQTT 3.1.1 §2–3: fixed header (1 byte +
 * 1–4 bytes remaining length) + variable header + payload. `password` is only needed for CONNECT.
 */
export function mqttPacketBytes(p: Pick<MqttPacket, 'type' | 'topic' | 'qos' | 'payload' | 'connect' | 'clientId'>, password?: string): number {
  let rem = 0;
  switch (p.type) {
    case 'CONNECT':
      // Protocol name "MQTT" (2 + 4), level (1), connect flags (1), keep-alive (2), then the payload fields.
      rem = 10 + 2 + utf8Length(p.clientId);
      if (p.connect?.will) rem += 2 + utf8Length(p.connect.will.topic) + 2 + utf8Length(p.connect.will.payload);
      if (p.connect?.username != null) rem += 2 + utf8Length(p.connect.username);
      if (password != null) rem += 2 + utf8Length(password);
      break;
    case 'CONNACK': rem = 2; break;
    case 'PUBLISH': rem = 2 + utf8Length(p.topic ?? '') + ((p.qos ?? 0) > 0 ? 2 : 0) + utf8Length(p.payload ?? ''); break;
    case 'PUBACK': case 'PUBREC': case 'PUBREL': case 'PUBCOMP': case 'UNSUBACK': rem = 2; break;
    case 'SUBSCRIBE': rem = 2 + 2 + utf8Length(p.topic ?? '') + 1; break;
    case 'SUBACK': rem = 2 + 1; break;
    case 'UNSUBSCRIBE': rem = 2 + 2 + utf8Length(p.topic ?? ''); break;
    case 'PINGREQ': case 'PINGRESP': case 'DISCONNECT': rem = 0; break;
  }
  return 1 + remainingLengthFieldBytes(rem) + rem;
}

function hashString(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

function normalizeWill(w: MqttWill | undefined): Required<MqttWill> | null {
  return w ? { topic: w.topic, payload: w.payload, qos: w.qos ?? 0, retain: w.retain ?? false } : null;
}

function clampLink(l: Partial<LinkImpairment> | undefined, base: LinkImpairment): LinkImpairment {
  const lossRate = l?.lossRate ?? base.lossRate;
  const latencyMs = l?.latencyMs ?? base.latencyMs;
  return {
    lossRate: Number.isFinite(lossRate) ? Math.min(1, Math.max(0, lossRate)) : 0,
    latencyMs: Number.isFinite(latencyMs) ? Math.max(0, latencyMs) : 0,
  };
}

type ResolvedOptions = MqttClient['options'];

class ClientImpl implements MqttClient {
  clientId: string;
  options: ResolvedOptions;
  link: LinkImpairment;
  received: MqttMessage[] = [];
  stats: MqttClientStats = { publishesSent: 0, retransmissions: 0, publishesCompleted: 0, messagesReceived: 0, bytesSent: 0, bytesReceived: 0 };

  conn: Connection | null = null;
  /** False after `dropConnection()` until the next successful connect. */
  linkUp = true;
  out = new Map<number, OutEntry>();
  inQos2 = new Map<number, AppMessage & { dup: boolean }>();
  nextId = 1;
  lastTxMs = 0;
  rng: Rng;
  forcedDrops: { type?: MqttPacketType; dir?: PacketDirection; count: number }[] = [];
  messageListeners = new Set<(msg: MqttMessage) => void>();
  closeListeners = new Set<(reason: CloseReason) => void>();

  constructor(private broker: MqttBroker, options: ResolvedOptions, link: LinkImpairment, seed: number) {
    this.clientId = options.clientId;
    this.options = options;
    this.link = link;
    this.rng = createRng(seed);
  }

  get connected(): boolean { return this.conn !== null && this.linkUp && !this.conn.closing; }
  get inflight(): number { return this.out.size; }

  publish(topic: string, payload: string, o: { qos?: QoS; retain?: boolean } = {}): MqttPublishResult { return this.broker._clientPublish(this, topic, payload, o.qos ?? 0, o.retain ?? false); }
  subscribe(filter: string, qos: QoS = 0): MqttSubscribeResult { return this.broker._clientSubscribe(this, filter, qos); }
  unsubscribe(filter: string): MqttUnsubscribeResult { return this.broker._clientUnsubscribe(this, filter); }
  disconnect(): void { this.broker._clientDisconnect(this); }
  dropConnection(): void { this.broker._clientDrop(this); }
  reconnect(changes: Partial<MqttConnectOptions> = {}): MqttConnectResult { return this.broker._connect({ ...this.options, link: this.link, ...changes }, this); }
  setLink(link: Partial<LinkImpairment>): void { this.link = clampLink(link, this.link); }
  dropNext(match: { type?: MqttPacketType; dir?: PacketDirection }, count = 1): void {
    if (count > 0) this.forcedDrops.push({ type: match.type, dir: match.dir, count: Math.floor(count) });
  }
  onMessage(cb: (msg: MqttMessage) => void): () => void { this.messageListeners.add(cb); return () => { this.messageListeners.delete(cb); }; }
  onClose(cb: (reason: CloseReason) => void): () => void { this.closeListeners.add(cb); return () => { this.closeListeners.delete(cb); }; }
  clearReceived(): void { this.received.length = 0; }

  allocId(): number {
    for (let tries = 0; tries < 65535; tries++) {
      const id = this.nextId;
      this.nextId = id >= 65535 ? 1 : id + 1;
      if (!this.out.has(id)) return id;
    }
    return this.nextId; // 65 535 publications in flight: reuse (cannot happen in a lesson)
  }

  takeForcedDrop(type: MqttPacketType, dir: PacketDirection): boolean {
    for (let i = 0; i < this.forcedDrops.length; i++) {
      const f = this.forcedDrops[i];
      if ((f.type && f.type !== type) || (f.dir && f.dir !== dir)) continue;
      if (--f.count <= 0) this.forcedDrops.splice(i, 1);
      return true;
    }
    return false;
  }
}

// ---------------------------------------------------------------------------------- broker

export class MqttBroker {
  /** Every packet sent by any party, oldest first (bounded by `maxLogEntries`). */
  readonly log: MqttPacket[] = [];
  /** Broker-internal events (will published, session discarded…), oldest first (bounded like `log`). */
  readonly events: BrokerEvent[] = [];
  readonly stats: MqttBrokerStats = {
    connectsAccepted: 0, connectsRefused: 0, publishesReceived: 0, publishesSent: 0, retransmissions: 0,
    willsPublished: 0, droppedForOfflineClients: 0, bytesReceived: 0, bytesSent: 0,
  };
  /** Mutable configuration: lessons may change accounts, ACL and listeners while running. */
  listeners: MqttListener[];
  users: MqttUser[];
  allowAnonymous: boolean;
  acl: MqttAclRule[] | undefined;
  maxQos: QoS;
  retryIntervalMs: number;
  maxQueuedMessages: number;
  maxConnections: number;

  private now = 0;
  private running = true;
  private seq = 0;
  private autoId = 0;
  private readonly seed: number;
  private readonly maxLog: number;
  private readonly sysTopics: boolean;
  private readonly queue = new EventQueue<SimEvent>();
  private readonly sessions = new Map<string, Session>();
  private readonly retainedStore = new Map<string, RetainedMessage>();
  private readonly topicStats = new Map<string, TopicInfo>();
  private readonly packetListeners = new Set<(p: MqttPacket) => void>();
  private readonly eventListeners = new Set<(e: BrokerEvent) => void>();
  private pumping = false;

  constructor(o: MqttBrokerOptions = {}) {
    this.seed = o.seed ?? 1;
    this.listeners = o.listeners ? o.listeners.map((l) => ({ ...l })) : [{ port: MQTT_PORT, tls: false }];
    this.users = o.users ? o.users.map((u) => ({ ...u })) : [];
    this.allowAnonymous = o.allowAnonymous ?? this.users.length === 0;
    this.acl = o.acl ? o.acl.map((r) => ({ ...r })) : undefined;
    this.maxQos = o.maxQos ?? 2;
    this.retryIntervalMs = o.retryIntervalMs ?? 2000;
    this.maxQueuedMessages = o.maxQueuedMessages ?? 100;
    this.maxConnections = o.maxConnections ?? Infinity;
    this.maxLog = o.maxLogEntries ?? 5000;
    this.sysTopics = o.sysTopics ?? false;
    if (this.sysTopics) {
      this.retainedStore.set('$SYS/broker/version', { topic: '$SYS/broker/version', payload: 'falab-sim MQTT 3.1.1', qos: 0, tMs: 0 });
      this.retainedStore.set('$SYS/broker/clients/connected', { topic: '$SYS/broker/clients/connected', payload: '0', qos: 0, tMs: 0 });
    }
  }

  // ------------------------------------------------------------------------- time

  /** Current simulation time in milliseconds. */
  get nowMs(): number { return this.now; }
  /** False after `stop()`. */
  get isRunning(): boolean { return this.running; }

  /**
   * Advance the simulation to `nowMs`: deliver delayed packets, fire keep-alive pings and
   * time-outs (→ will) and retransmit unacknowledged QoS 1/2 packets. Calls with a time in the
   * past are ignored.
   */
  tick(nowMs: number): void {
    if (!(nowMs >= this.now)) return;
    this.pump(nowMs);
    this.now = nowMs;
  }

  /** `tick(nowMs + dtMs)`. */
  advance(dtMs: number): void { this.tick(this.now + Math.max(0, dtMs)); }

  // ------------------------------------------------------------------ observation

  /** Called once for every packet when it is sent. Returns a function that removes the listener. */
  onPacket(cb: (p: MqttPacket) => void): () => void { this.packetListeners.add(cb); return () => { this.packetListeners.delete(cb); }; }
  /** Called for every broker event. Returns a function that removes the listener. */
  onEvent(cb: (e: BrokerEvent) => void): () => void { this.eventListeners.add(cb); return () => { this.eventListeners.delete(cb); }; }

  /** The retained messages, in the order their topics were first retained. */
  get retained(): RetainedMessage[] { return Array.from(this.retainedStore.values(), (r) => ({ ...r })); }

  /** Snapshot of all sessions the broker knows (connected ones and stored persistent ones). */
  sessionInfo(): SessionInfo[] {
    return Array.from(this.sessions.values(), (s) => ({
      clientId: s.clientId,
      connected: !!s.conn?.open,
      persistent: s.persistent,
      username: s.username ?? undefined,
      keepAliveS: s.conn ? s.conn.keepAliveMs / 1000 : 0,
      subscriptions: Array.from(s.subscriptions, ([filter, qos]) => ({ filter, qos })),
      queued: s.queue.length,
      inflight: s.out.size,
      will: s.conn?.will ?? undefined,
    }));
  }

  /** The broker's view of one client: is its network connection open? */
  isConnected(clientId: string): boolean { return !!this.sessions.get(clientId)?.conn?.open; }

  /** Every topic that had a message routed through the broker, with its latest payload. */
  topics(): TopicInfo[] {
    return Array.from(this.topicStats.values(), (t) => ({ ...t, retained: this.retainedStore.has(t.topic) }));
  }

  // --------------------------------------------------------------------- control

  /**
   * Stop the broker process: every connection is cut without a will being published (a dead
   * broker publishes nothing) and new connection attempts fail with `network-unreachable`.
   * Retained messages and persistent sessions survive, as with persistence enabled.
   */
  stop(): void {
    if (!this.running) return;
    this.running = false;
    for (const s of Array.from(this.sessions.values())) if (s.conn?.open) this.closeConnection(s.conn, 'server-shutdown', false);
    this.queue.clear();
  }

  start(): void { this.running = true; }

  /** Open a connection: the CONNECT / CONNACK exchange. */
  connect(options: MqttConnectOptions): MqttConnectResult { return this._connect(options, null); }

  /**
   * Publish a message that originates in the broker itself (a bridge, a plug-in, `$SYS`).
   * It is routed like any other message but bypasses the ACL.
   */
  publishInternal(topic: string, payload: string, o: { qos?: QoS; retain?: boolean } = {}): boolean {
    if (!this.running || !validateTopicName(topic).ok) return false;
    this.route({ topic, payload, qos: o.qos ?? 0, retain: o.retain ?? false });
    this.flush();
    return true;
  }

  // ------------------------------------------------- client entry points (internal)

  /** @internal */
  _connect(options: MqttConnectOptions, reuse: MqttClient | null): MqttConnectResult {
    const refuse = (reason: ConnectRefusal, detail: string, returnCode?: 1 | 2 | 3 | 4 | 5): MqttConnectResult => {
      this.stats.connectsRefused++;
      this.emit({ kind: 'connect-refused', clientId: options.clientId || undefined, detail: `${reason}: ${detail}` });
      return { ok: false, reason, returnCode, detail };
    };
    const tls = options.tls ?? false;
    const port = options.port ?? (tls ? MQTT_TLS_PORT : MQTT_PORT);
    const cleanSession = options.cleanSession ?? true;
    const keepAliveS = options.keepAliveS ?? 60;
    const protocolVersion = options.protocolVersion ?? '3.1.1';
    const will = normalizeWill(options.will);

    // --- below MQTT: TCP / TLS
    if (!this.running) return refuse('network-unreachable', 'No answer from the broker address.');
    const listener = this.listeners.find((l) => l.port === port);
    if (!listener) return refuse('connection-refused', `Nothing is listening on TCP port ${port}.`);
    if (listener.tls && !tls) return refuse('tls-required', `Port ${port} expects a TLS handshake but the client spoke plain MQTT.`);
    if (!listener.tls && tls) return refuse('tls-not-offered', `Port ${port} is a plain MQTT listener; the TLS handshake failed.`);

    // --- CONNECT
    let clientId = options.clientId;
    const assignId = clientId === '' && cleanSession;
    if (assignId) clientId = `auto-${(++this.autoId).toString(16).padStart(4, '0')}`;
    const connectInfo: NonNullable<MqttPacket['connect']> = { cleanSession, keepAliveS, username: options.username, hasPassword: options.password != null, will: will ?? undefined, protocolVersion };
    const logId = clientId || '(empty)';
    const connectPacket = this.record('c2b', logId, { type: 'CONNECT', connect: connectInfo });
    connectPacket.bytes = mqttPacketBytes({ ...connectPacket, clientId: options.clientId }, options.password);
    connectPacket.arrivedAtMs = this.now;
    const connack = (returnCode: number, sessionPresent: boolean) => {
      this.record('b2c', logId, { type: 'CONNACK', returnCode, sessionPresent }).arrivedAtMs = this.now;
    };

    if (!Number.isInteger(keepAliveS) || keepAliveS < 0 || keepAliveS > 65535) return refuse('protocol-error', 'Keep-alive must be an integer between 0 and 65535 seconds.');
    if (will && !validateTopicName(will.topic).ok) return refuse('protocol-error', 'The will topic is not a valid topic name (wildcards are not allowed).');
    if (protocolVersion !== '3.1.1') { connack(1, false); return refuse('unacceptable-protocol-version', `The broker does not support MQTT ${protocolVersion}.`, 1); }
    if (clientId === '') { connack(2, false); return refuse('identifier-rejected', 'An empty client id is only allowed together with cleanSession = true.', 2); }
    if (options.username == null) {
      if (!this.allowAnonymous) { connack(5, false); return refuse('not-authorized', 'Anonymous clients are not allowed; a user name and password are required.', 5); }
    } else {
      const user = this.users.find((u) => u.username === options.username);
      const acceptAny = this.users.length === 0 && this.allowAnonymous; // an open broker ignores credentials
      if (!acceptAny && (!user || user.password !== (options.password ?? ''))) { connack(4, false); return refuse('bad-username-or-password', 'Unknown user name or wrong password.', 4); }
    }
    let open = 0;
    for (const s of this.sessions.values()) if (s.conn?.open && s.clientId !== clientId) open++;
    if (open >= this.maxConnections) { connack(3, false); return refuse('server-unavailable', 'The broker has reached its connection limit.', 3); }

    // --- accepted: an existing connection with the same client id is taken over [MQTT-3.1.4-2]
    let session = this.sessions.get(clientId);
    if (session?.conn?.open) {
      const old = session.conn;
      this.emit({ kind: 'session-taken-over', clientId, detail: 'A new connection used the same client id; the broker closed the existing one.' });
      this.closeConnection(old, 'session-taken-over', true);
      session = this.sessions.get(clientId);
    }
    let sessionPresent = false;
    if (session && (cleanSession || !session.persistent)) {
      this.sessions.delete(clientId);
      if (session.persistent) this.emit({ kind: 'session-discarded', clientId, detail: 'cleanSession = 1: the stored session (subscriptions and queued messages) was discarded.' });
      session = undefined;
    }
    if (session) sessionPresent = true;
    else {
      session = { clientId, username: null, persistent: !cleanSession, subscriptions: new Map(), conn: null, out: new Map(), queue: [], nextId: 1, inQos2: new Map() };
      this.sessions.set(clientId, session);
    }
    session.persistent = !cleanSession;
    session.username = options.username ?? null;

    const resolved: ResolvedOptions = { clientId, cleanSession, keepAliveS, port, tls, protocolVersion, will: options.will, username: options.username, password: options.password };
    let client: ClientImpl;
    if (reuse) {
      client = reuse as ClientImpl;
      // Reconnecting under another client id while the old socket is still healthy: the client
      // closes that socket without DISCONNECT, which the broker treats like any connection loss.
      if (client.conn?.closing && client.linkUp) this.closeConnection(client.conn, 'client-disconnect', false); // its DISCONNECT was already on the way
      if (client.conn && client.conn.open && client.linkUp && client.conn.session !== session) this.closeConnection(client.conn, 'connection-lost', true);
      client.clientId = clientId;
      client.options = resolved;
      client.link = clampLink(options.link, client.link);
    } else {
      client = new ClientImpl(this, resolved, clampLink(options.link, { lossRate: 0, latencyMs: 0 }), (this.seed ^ hashString(clientId)) >>> 0);
    }
    if (cleanSession) { client.out.clear(); client.inQos2.clear(); }

    const conn: Connection = {
      session, client, open: true, keepAliveMs: keepAliveS * 1000, cleanSession, will, username: options.username ?? null,
      lastRxMs: this.now, arriveC2b: this.now, arriveB2c: this.now, c2bInFlight: 0, closing: false,
    };
    session.conn = conn;
    client.conn = conn;
    client.linkUp = true;
    client.lastTxMs = this.now;
    connack(0, sessionPresent);
    this.stats.connectsAccepted++;
    this.emit({ kind: 'client-connected', clientId, detail: `Connected (cleanSession=${cleanSession ? 1 : 0}, keep-alive ${keepAliveS} s${will ? `, will on "${will.topic}"` : ''}).` });
    if (sessionPresent) this.emit({ kind: 'session-resumed', clientId, detail: `Session resumed: ${session.subscriptions.size} subscription(s), ${session.out.size + session.queue.length} message(s) waiting.` });
    if (conn.keepAliveMs > 0) {
      this.queue.push(this.now + 1.5 * conn.keepAliveMs, { kind: 'keepalive', conn });
      this.queue.push(this.now + conn.keepAliveMs, { kind: 'ping', conn });
    }
    this.publishSys();

    // --- both ends re-send what was not acknowledged before the connection broke [MQTT-4.4.0-1]
    for (const e of Array.from(client.out.values())) this.transmitEntry('client', conn, e, true);
    if (sessionPresent) {
      for (const e of Array.from(session.out.values())) this.transmitEntry('broker', conn, e, true);
      const queued = session.queue.splice(0);
      for (const m of queued) this.deliver(session, m);
    }
    this.flush();
    return { ok: true, client, returnCode: 0, sessionPresent };
  }

  /** @internal */
  _clientPublish(c: MqttClient, topic: string, payload: string, qos: QoS, retain: boolean): MqttPublishResult {
    const client = c as ClientImpl;
    const check = validateTopicName(topic);
    if (!check.ok) return { ok: false, reason: 'invalid-topic', check };
    const conn = client.conn;
    if (!conn || !client.linkUp || conn.closing) return { ok: false, reason: 'not-connected' };
    const msg: AppMessage = { topic, payload, qos, retain };
    let packet: MqttPacket;
    let packetId: number | undefined;
    if (qos === 0) packet = this.send(conn, 'c2b', { type: 'PUBLISH', topic, payload, qos, retain, dup: false }, msg);
    else {
      packetId = client.allocId();
      const entry: OutEntry = { packetId, msg, state: qos === 1 ? 'wait-puback' : 'wait-pubrec', gen: 0 };
      client.out.set(packetId, entry);
      packet = this.transmitEntry('client', conn, entry, false);
    }
    this.flush();
    return { ok: true, packetId, packet };
  }

  /** @internal */
  _clientSubscribe(c: MqttClient, filter: string, qos: QoS): MqttSubscribeResult {
    const client = c as ClientImpl;
    const check = validateTopicFilter(filter);
    if (!check.ok) return { ok: false, reason: 'invalid-filter', check };
    const conn = client.conn;
    if (!conn || !client.linkUp || !conn.open || conn.closing) return { ok: false, reason: 'not-connected' };
    const packetId = client.allocId();
    this.send(conn, 'c2b', { type: 'SUBSCRIBE', topic: filter, qos, packetId });
    conn.lastRxMs = this.now;
    const session = conn.session;
    if (!this.aclAllowsSubscribe(conn.username, client.clientId, filter)) {
      this.send(conn, 'b2c', { type: 'SUBACK', packetId, returnCode: 0x80 });
      this.emit({ kind: 'subscribe-denied', clientId: client.clientId, topic: filter, detail: `SUBSCRIBE "${filter}" denied by the ACL (SUBACK 0x80).` });
      this.flush();
      return { ok: false, reason: 'not-authorized', returnCode: 0x80 };
    }
    const granted = Math.min(qos, this.maxQos) as QoS;
    session.subscriptions.set(filter, granted);
    this.send(conn, 'b2c', { type: 'SUBACK', packetId, returnCode: granted, qos: granted });
    // Retained messages that match are sent with RETAIN = 1, also when the subscription already existed [MQTT-3.8.4-3].
    for (const r of Array.from(this.retainedStore.values())) {
      if (!topicMatches(filter, r.topic)) continue;
      if (!this.aclAllows(conn.username, client.clientId, r.topic, 'read')) continue;
      this.deliver(session, { topic: r.topic, payload: r.payload, qos: Math.min(r.qos, granted) as QoS, retain: true });
    }
    this.flush();
    return { ok: true, granted, returnCode: granted };
  }

  /** @internal */
  _clientUnsubscribe(c: MqttClient, filter: string): MqttUnsubscribeResult {
    const client = c as ClientImpl;
    const check = validateTopicFilter(filter);
    if (!check.ok) return { ok: false, reason: 'invalid-filter', check };
    const conn = client.conn;
    if (!conn || !client.linkUp || !conn.open || conn.closing) return { ok: false, reason: 'not-connected' };
    const packetId = client.allocId();
    this.send(conn, 'c2b', { type: 'UNSUBSCRIBE', topic: filter, packetId });
    conn.lastRxMs = this.now;
    const existed = conn.session.subscriptions.delete(filter);
    this.send(conn, 'b2c', { type: 'UNSUBACK', packetId });
    this.flush();
    return { ok: true, existed };
  }

  /** @internal */
  _clientDisconnect(c: MqttClient): void {
    const client = c as ClientImpl;
    const conn = client.conn;
    if (!conn) return;
    if (conn.closing) return;
    if (client.linkUp && conn.open) {
      const p = this.send(conn, 'c2b', { type: 'DISCONNECT' });
      if (conn.c2bInFlight > 0) {
        // TCP keeps the order: what the client sent before the DISCONNECT is handled before it.
        const at = Math.max(this.now, conn.arriveC2b);
        conn.closing = true;
        p.arrivedAtMs = at;
        this.queue.push(at, { kind: 'disconnect', conn, packet: p });
      } else {
        // DISCONNECT tells the broker to discard the will [MQTT-3.14.4-3].
        this.closeConnection(conn, 'client-disconnect', false);
      }
    } else {
      // The link is already dead: nothing can be sent; the broker keeps waiting for the keep-alive.
      if (client.conn === conn) client.conn = null;
    }
    this.flush();
  }

  /** @internal */
  _clientDrop(c: MqttClient): void {
    const client = c as ClientImpl;
    if (!client.conn || !client.linkUp) return;
    client.linkUp = false;
    if (client.conn.cleanSession) { client.out.clear(); client.inQos2.clear(); }
    for (const cb of Array.from(client.closeListeners)) cb('connection-lost');
    this.flush();
  }

  // ------------------------------------------------------------------- event loop

  private flush(): void { this.pump(this.now); }

  private pump(until: number): void {
    if (this.pumping) return; // called from a listener: the outer loop picks the new events up
    this.pumping = true;
    try {
      let sameInstant = 0;
      while (this.queue.size && this.queue.nextTime <= until) {
        const ev = this.queue.pop()!;
        if (ev.time > this.now) { this.now = ev.time; sameInstant = 0; }
        this.handle(ev.item);
        if (++sameInstant >= MAX_EVENTS_PER_INSTANT) {
          this.queue.clear();
          for (const session of Array.from(this.sessions.values())) {
            const conn = session.conn;
            if (!conn) continue;
            conn.c2bInFlight = 0;
            if (conn.closing) this.closeConnection(conn, 'client-disconnect', false); // its DISCONNECT was among the discarded events
          }
          this.emit({ kind: 'event-storm', detail: `More than ${MAX_EVENTS_PER_INSTANT} events without time advancing: probably a publish loop. Packets in flight were discarded.` });
          this.rearmTimers();
          break;
        }
      }
    } finally {
      this.pumping = false;
    }
  }

  private rearmTimers(): void {
    for (const s of this.sessions.values()) {
      const conn = s.conn;
      if (!conn?.open || conn.keepAliveMs <= 0) continue;
      this.queue.push(conn.lastRxMs + 1.5 * conn.keepAliveMs, { kind: 'keepalive', conn });
      this.queue.push(Math.max(this.now, conn.client.lastTxMs + conn.keepAliveMs), { kind: 'ping', conn });
    }
  }

  private handle(ev: SimEvent): void {
    switch (ev.kind) {
      case 'arrive': {
        const { conn, packet } = ev;
        const client = conn.client;
        if (packet.dir === 'c2b') conn.c2bInFlight--;
        // The connection may have ended while the packet was in flight.
        if (!conn.open || client.conn !== conn || !client.linkUp) { packet.lost = true; return; }
        packet.arrivedAtMs = this.now;
        if (packet.dir === 'c2b') { conn.lastRxMs = this.now; this.stats.bytesReceived += packet.bytes; this.brokerReceive(conn, packet, ev.msg); }
        else { client.stats.bytesReceived += packet.bytes; this.clientReceive(conn, packet, ev.msg); }
        return;
      }
      case 'disconnect': {
        const { conn, packet } = ev;
        if (!conn.open || conn.client.conn !== conn || !conn.client.linkUp) { packet.lost = true; delete packet.arrivedAtMs; return; }
        this.closeConnection(conn, 'client-disconnect', false);
        return;
      }
      case 'keepalive': {
        const conn = ev.conn;
        if (!conn.open) return;
        const deadline = conn.lastRxMs + 1.5 * conn.keepAliveMs;
        if (this.now < deadline) { this.queue.push(deadline, { kind: 'keepalive', conn }); return; }
        this.emit({ kind: 'keepalive-timeout', clientId: conn.session.clientId, detail: `Nothing received for ${(1.5 * conn.keepAliveMs) / 1000} s (1.5 × keep-alive): the broker closes the connection.` });
        this.closeConnection(conn, 'keepalive-timeout', true);
        return;
      }
      case 'ping': {
        const conn = ev.conn;
        const client = conn.client;
        if (!conn.open || client.conn !== conn || !client.linkUp || conn.closing) return;
        const due = client.lastTxMs + conn.keepAliveMs;
        if (this.now < due) { this.queue.push(due, { kind: 'ping', conn }); return; }
        this.send(conn, 'c2b', { type: 'PINGREQ' });
        conn.lastRxMs = this.now;
        this.send(conn, 'b2c', { type: 'PINGRESP' });
        this.queue.push(this.now + conn.keepAliveMs, { kind: 'ping', conn });
        return;
      }
      case 'retry': {
        const { conn, side } = ev;
        const owner = side === 'client' ? conn.client : conn.session;
        const entry = owner.out.get(ev.packetId);
        if (!entry || entry.gen !== ev.gen) return;
        const alive = side === 'client' ? conn.client.conn === conn && conn.client.linkUp && !conn.closing : conn.open && conn.session.conn === conn;
        if (!alive) return; // re-sent when the session is resumed
        this.transmitEntry(side, conn, entry, true);
        return;
      }
    }
  }

  // --------------------------------------------------------------- packet transport

  private record(dir: PacketDirection, clientId: string, init: PacketInit): MqttPacket {
    const p: MqttPacket = { seq: ++this.seq, tMs: this.now, dir, clientId, ...init, bytes: 0 };
    p.bytes = mqttPacketBytes(p);
    this.log.push(p);
    if (this.log.length > this.maxLog) this.log.splice(0, this.log.length - this.maxLog);
    for (const cb of Array.from(this.packetListeners)) cb(p);
    return p;
  }

  /**
   * Send a packet over a connection. PUBLISH and its acknowledgements are subject to the link's
   * loss and delay and are handled when they arrive; all other packets are exchanged instantly
   * and reliably (the caller applies their effect right away).
   */
  private send(conn: Connection, dir: PacketDirection, init: PacketInit, msg?: AppMessage): MqttPacket {
    const client = conn.client;
    const p = this.record(dir, conn.session.clientId, init);
    if (dir === 'c2b') { client.lastTxMs = this.now; client.stats.bytesSent += p.bytes; } else this.stats.bytesSent += p.bytes;
    if (p.type === 'PUBLISH') {
      if (dir === 'c2b') { client.stats.publishesSent++; if (p.dup) client.stats.retransmissions++; }
      else { this.stats.publishesSent++; if (p.dup) this.stats.retransmissions++; }
    }
    const flow = FLOW_PACKETS.has(p.type);
    if (!client.linkUp || client.conn !== conn) { p.lost = true; return p; } // dead link the broker has not noticed yet
    if (!flow) {
      p.arrivedAtMs = this.now;
      if (dir === 'c2b') this.stats.bytesReceived += p.bytes; else client.stats.bytesReceived += p.bytes;
      return p;
    }
    if (client.takeForcedDrop(p.type, dir) || (client.link.lossRate > 0 && client.rng.next() < client.link.lossRate)) { p.lost = true; return p; }
    let at = this.now + client.link.latencyMs;
    if (dir === 'c2b') { at = Math.max(at, conn.arriveC2b); conn.arriveC2b = at; conn.c2bInFlight++; } else { at = Math.max(at, conn.arriveB2c); conn.arriveB2c = at; }
    this.queue.push(at, { kind: 'arrive', conn, packet: p, msg });
    return p;
  }

  /** (Re)transmit the current step of a QoS 1/2 publication and arm its retry timer. */
  private transmitEntry(side: 'client' | 'broker', conn: Connection, e: OutEntry, dup: boolean): MqttPacket {
    e.gen++;
    const dir: PacketDirection = side === 'client' ? 'c2b' : 'b2c';
    let p: MqttPacket;
    if (e.state === 'wait-pubcomp') {
      p = this.send(conn, dir, { type: 'PUBREL', packetId: e.packetId });
      if (dup) { if (side === 'client') conn.client.stats.retransmissions++; else this.stats.retransmissions++; }
    } else {
      p = this.send(conn, dir, { type: 'PUBLISH', topic: e.msg.topic, payload: e.msg.payload, qos: e.msg.qos, retain: e.msg.retain, dup, packetId: e.packetId }, e.msg);
    }
    if (this.retryIntervalMs > 0) this.queue.push(this.now + this.retryIntervalMs, { kind: 'retry', side, conn, packetId: e.packetId, gen: e.gen });
    return p;
  }

  // ---------------------------------------------------------------- protocol logic

  private brokerReceive(conn: Connection, p: MqttPacket, msg: AppMessage | undefined): void {
    const session = conn.session;
    const id = p.packetId ?? 0;
    switch (p.type) {
      case 'PUBLISH': {
        if (!msg) return;
        this.stats.publishesReceived++;
        const allowed = this.aclAllows(conn.username, session.clientId, msg.topic, 'write');
        // MQTT 3.1.1 has no negative acknowledgement: a denied publish is acknowledged and silently dropped.
        if (!allowed && !(msg.qos === 2 && session.inQos2.has(id))) this.emit({ kind: 'publish-denied', clientId: session.clientId, topic: msg.topic, detail: `PUBLISH to "${msg.topic}" denied by the ACL; the message is dropped (the publisher is not told).` });
        if (msg.qos === 0) { if (allowed) this.route(msg); return; }
        if (msg.qos === 1) {
          // At least once: every arrival is forwarded, also a DUP retransmission.
          this.send(conn, 'b2c', { type: 'PUBACK', packetId: id });
          if (allowed) this.route(msg);
          return;
        }
        // Exactly once: remember the packet id; a retransmission of the same id is not stored again.
        if (!session.inQos2.has(id)) session.inQos2.set(id, { msg, allowed });
        this.send(conn, 'b2c', { type: 'PUBREC', packetId: id });
        return;
      }
      case 'PUBREL': {
        const held = session.inQos2.get(id);
        session.inQos2.delete(id);
        this.send(conn, 'b2c', { type: 'PUBCOMP', packetId: id });
        if (held?.allowed) this.route(held.msg);
        return;
      }
      case 'PUBACK': {
        const e = session.out.get(id);
        if (e && e.state === 'wait-puback') session.out.delete(id);
        return;
      }
      case 'PUBREC': {
        const e = session.out.get(id);
        if (e && e.state !== 'wait-puback') { e.state = 'wait-pubcomp'; this.transmitEntry('broker', conn, e, false); }
        else this.send(conn, 'b2c', { type: 'PUBREL', packetId: id });
        return;
      }
      case 'PUBCOMP': {
        const e = session.out.get(id);
        if (e && e.state === 'wait-pubcomp') session.out.delete(id);
        return;
      }
      default: return;
    }
  }

  private clientReceive(conn: Connection, p: MqttPacket, msg: AppMessage | undefined): void {
    const client = conn.client;
    const id = p.packetId ?? 0;
    switch (p.type) {
      case 'PUBLISH': {
        if (!msg) return;
        const dup = !!p.dup;
        if (msg.qos === 0) { this.handToApplication(client, msg, dup, undefined); return; }
        if (msg.qos === 1) {
          this.send(conn, 'c2b', { type: 'PUBACK', packetId: id });
          this.handToApplication(client, msg, dup, id);
          return;
        }
        if (!client.inQos2.has(id)) client.inQos2.set(id, { ...msg, dup });
        this.send(conn, 'c2b', { type: 'PUBREC', packetId: id });
        return;
      }
      case 'PUBREL': {
        const held = client.inQos2.get(id);
        client.inQos2.delete(id);
        this.send(conn, 'c2b', { type: 'PUBCOMP', packetId: id });
        if (held) this.handToApplication(client, held, held.dup, id);
        return;
      }
      case 'PUBACK': {
        const e = client.out.get(id);
        if (e && e.state === 'wait-puback') { client.out.delete(id); client.stats.publishesCompleted++; }
        return;
      }
      case 'PUBREC': {
        const e = client.out.get(id);
        if (e && e.state !== 'wait-puback') { e.state = 'wait-pubcomp'; this.transmitEntry('client', conn, e, false); }
        else this.send(conn, 'c2b', { type: 'PUBREL', packetId: id });
        return;
      }
      case 'PUBCOMP': {
        const e = client.out.get(id);
        if (e && e.state === 'wait-pubcomp') { client.out.delete(id); client.stats.publishesCompleted++; }
        return;
      }
      default: return;
    }
  }

  private handToApplication(client: ClientImpl, msg: AppMessage, dup: boolean, packetId: number | undefined): void {
    const m: MqttMessage = { topic: msg.topic, payload: msg.payload, qos: msg.qos, retain: msg.retain, dup, packetId, tMs: this.now };
    client.stats.messagesReceived++;
    client.received.push(m);
    if (client.received.length > MAX_INBOX) client.received.splice(0, client.received.length - MAX_INBOX);
    for (const cb of Array.from(client.messageListeners)) cb(m);
  }

  /** Store / clear the retained message and forward to every matching subscription. */
  private route(msg: AppMessage): void {
    const stat = this.topicStats.get(msg.topic);
    if (stat) { stat.count++; stat.lastPayload = msg.payload; stat.lastTMs = this.now; }
    else this.topicStats.set(msg.topic, { topic: msg.topic, count: 1, lastPayload: msg.payload, lastTMs: this.now, retained: false });
    if (msg.retain) {
      if (msg.payload === '') {
        // A zero-length retained payload removes the retained message [MQTT-3.3.1-10].
        if (this.retainedStore.delete(msg.topic)) this.emit({ kind: 'retained-cleared', topic: msg.topic, detail: `Retained message on "${msg.topic}" cleared by an empty retained payload.` });
      } else {
        this.retainedStore.set(msg.topic, { topic: msg.topic, payload: msg.payload, qos: msg.qos, tMs: this.now });
        this.emit({ kind: 'retained-stored', topic: msg.topic, detail: `Retained message stored for "${msg.topic}".` });
      }
    }
    for (const session of Array.from(this.sessions.values())) {
      // Overlapping subscriptions: one copy at the highest matching QoS [MQTT-3.3.5-1].
      let granted = -1;
      for (const [filter, q] of session.subscriptions) if (q > granted && topicMatches(filter, msg.topic)) granted = q;
      if (granted < 0) continue;
      if (!this.aclAllows(session.username, session.clientId, msg.topic, 'read')) continue;
      // Forwarded to an existing subscription the RETAIN flag is always 0 [MQTT-3.3.1-9].
      this.deliver(session, { topic: msg.topic, payload: msg.payload, qos: Math.min(msg.qos, granted) as QoS, retain: false });
    }
  }

  /** Send one message to a session's client, or keep it for later when the client is away. */
  private deliver(session: Session, msg: AppMessage): void {
    const conn = session.conn;
    if (conn?.open) {
      if (msg.qos === 0) { this.send(conn, 'b2c', { type: 'PUBLISH', topic: msg.topic, payload: msg.payload, qos: 0, retain: msg.retain, dup: false }, msg); return; }
      let id = session.nextId;
      for (let tries = 0; tries < 65535 && session.out.has(id); tries++) id = id >= 65535 ? 1 : id + 1;
      session.nextId = id >= 65535 ? 1 : id + 1;
      const entry: OutEntry = { packetId: id, msg, state: msg.qos === 1 ? 'wait-puback' : 'wait-pubrec', gen: 0 };
      session.out.set(id, entry);
      this.transmitEntry('broker', conn, entry, false);
      return;
    }
    // Offline persistent session: QoS 1/2 messages are queued, QoS 0 messages are not.
    if (msg.qos === 0) { this.stats.droppedForOfflineClients++; return; }
    if (session.queue.length >= this.maxQueuedMessages) {
      this.stats.droppedForOfflineClients++;
      this.emit({ kind: 'queue-overflow', clientId: session.clientId, topic: msg.topic, detail: `Queue of offline client "${session.clientId}" is full (${this.maxQueuedMessages}); the message is dropped.` });
      return;
    }
    session.queue.push(msg);
    this.emit({ kind: 'message-queued', clientId: session.clientId, topic: msg.topic, detail: `QoS ${msg.qos} message queued for offline client "${session.clientId}" (${session.queue.length} waiting).` });
  }

  private closeConnection(conn: Connection, reason: CloseReason, publishWill: boolean): void {
    if (!conn.open) return;
    conn.open = false;
    const session = conn.session;
    const client = conn.client;
    if (session.conn === conn) session.conn = null;
    const clientKnew = client.conn !== conn || !client.linkUp; // already dropped or moved on
    if (client.conn === conn) {
      client.conn = null;
      // With cleanSession = 1 the client's own in-flight state ends with the connection too.
      if (conn.cleanSession) { client.out.clear(); client.inQos2.clear(); }
    }
    this.emit({ kind: 'client-disconnected', clientId: session.clientId, detail: `Connection closed (${reason}).` });
    // cleanSession = 1: the session lasts only as long as the network connection. A persistent
    // session stays: its unacknowledged QoS 1/2 messages remain in `out` and are re-sent on resume.
    if (!session.persistent && this.sessions.get(session.clientId) === session) this.sessions.delete(session.clientId);
    if (!clientKnew) for (const cb of Array.from(client.closeListeners)) cb(reason);
    if (publishWill && conn.will) {
      this.stats.willsPublished++;
      this.emit({ kind: 'will-published', clientId: session.clientId, topic: conn.will.topic, detail: `Will of "${session.clientId}" published on "${conn.will.topic}".` });
      this.route({ topic: conn.will.topic, payload: conn.will.payload, qos: conn.will.qos, retain: conn.will.retain });
    }
    this.publishSys();
  }

  private publishSys(): void {
    if (!this.sysTopics) return;
    let n = 0;
    for (const s of this.sessions.values()) if (s.conn?.open) n++;
    const topic = '$SYS/broker/clients/connected';
    if (this.retainedStore.get(topic)?.payload === String(n)) return;
    this.route({ topic, payload: String(n), qos: 0, retain: true });
  }

  // --------------------------------------------------------------------------- ACL

  private aclRulesFor(username: string | null): MqttAclRule[] {
    return (this.acl ?? []).filter((r) => (r.user ?? '*') === '*' || r.user === username);
  }

  private aclAllows(username: string | null, clientId: string, topic: string, access: 'read' | 'write'): boolean {
    if (!this.acl) return true;
    let allowed = false;
    for (const r of this.aclRulesFor(username)) {
      const pattern = r.topic.replace(/%c/g, clientId).replace(/%u/g, username ?? '');
      if (!topicMatches(pattern, topic)) continue;
      if (r.access === 'deny') return false;
      if (r.access === 'readwrite' || r.access === access) allowed = true;
    }
    return allowed;
  }

  private aclAllowsSubscribe(username: string | null, clientId: string, filter: string): boolean {
    if (!this.acl) return true;
    let allowed = false;
    for (const r of this.aclRulesFor(username)) {
      const pattern = r.topic.replace(/%c/g, clientId).replace(/%u/g, username ?? '');
      if (!filterCovers(pattern, filter)) continue;
      if (r.access === 'deny') return false;
      if (r.access === 'readwrite' || r.access === 'read') allowed = true;
    }
    return allowed;
  }

  private emit(e: Omit<BrokerEvent, 'tMs'>): void {
    const ev: BrokerEvent = { tMs: this.now, ...e };
    this.events.push(ev);
    if (this.events.length > this.maxLog) this.events.splice(0, this.events.length - this.maxLog);
    for (const cb of Array.from(this.eventListeners)) cb(ev);
  }
}
