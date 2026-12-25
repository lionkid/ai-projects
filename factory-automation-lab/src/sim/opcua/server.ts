/**
 * Behavioural OPC UA server: address space, endpoints with security checks, sessions with the
 * Browse / Read / Write / Call / TranslateBrowsePathsToNodeIds services, and subscriptions with
 * sampling, queues, deadband and keep-alives.
 *
 * Time is passed in: call `tick(nowMs)` from your loop. Service calls happen "now", i.e. at the
 * time of the last tick, and answer immediately (network latency is not modelled).
 */
import {
  createStandardAddressSpace, DATA_TYPE_IDS, NODE_CLASS_VALUES, qualifiedName, valueMatchesDataType, variantBytes,
  type AddressSpace, type BrowseOptions, type UaDataType, type UaNode, type UaReferenceDescription, type UaRole, type UaValue,
} from './addressSpace';
import { UA_IDS, normalizeNodeId } from './nodeId';
import {
  createCertificate, DEPRECATED_SECURITY_POLICIES, securityLevelOf, TrustList,
  type UaCertificate, type UaEndpoint, type UaEndpointConfig, type UaSecurityMode, type UaSecurityPolicy, type UaUserTokenType,
} from './security';
import type { UaStatusCode } from './status';
import { dataValueBytes, messageBytes, UA_BODY } from './traffic';

/** A value with its quality and time stamps, as Read and data-change notifications deliver it. */
export interface UaDataValue {
  value: UaValue;
  /** Quality of the value: Good, Uncertain… or the reason there is none (Bad…). */
  status: UaStatusCode;
  /** When the value last changed at its source (epoch ms); null for attributes other than Value. */
  sourceTimestamp: number | null;
  /** When the server read or sampled it (epoch ms). */
  serverTimestamp: number | null;
}

export type UaAttribute = 'NodeId' | 'NodeClass' | 'BrowseName' | 'DisplayName' | 'Description' | 'Value' | 'DataType' | 'AccessLevel' | 'UserAccessLevel' | 'Executable' | 'UserExecutable';

/** Numeric attribute ids of the standard. */
export const ATTRIBUTE_IDS: Record<UaAttribute, number> = {
  NodeId: 1, NodeClass: 2, BrowseName: 3, DisplayName: 4, Description: 5, Value: 13, DataType: 14, AccessLevel: 17, UserAccessLevel: 18, Executable: 21, UserExecutable: 22,
};

/** AccessLevel bits. */
export const ACCESS_LEVEL = { CurrentRead: 1, CurrentWrite: 2 } as const;

export type UaService =
  | 'GetEndpoints' | 'OpenSecureChannel' | 'CreateSession' | 'ActivateSession' | 'CloseSession'
  | 'Browse' | 'Read' | 'Write' | 'Call' | 'TranslateBrowsePathsToNodeIds'
  | 'CreateSubscription' | 'SetPublishingMode' | 'DeleteSubscriptions' | 'CreateMonitoredItems' | 'DeleteMonitoredItems' | 'Publish';

/** One service call, for a log or a sequence diagram: draw the request with `summary`, the response with `status`/`result`. */
export interface UaCallLogEntry {
  seq: number;
  /** Simulation time of the call (ms, the clock of `tick`). */
  tMs: number;
  service: UaService;
  /** The request in a few words, e.g. `ns=2;s=Line1.Filler.Speed (Value)`. */
  summary: string;
  /** What the client got back. */
  status: UaStatusCode;
  /** The answer in a few words, e.g. `118.4` or `6 references`. */
  result?: string;
  /** Application name of the client. */
  client: string;
  sessionId?: string;
  /** Estimated sizes on the wire (see traffic.ts). */
  requestBytes: number;
  responseBytes: number;
  /** False when no server answered (unreachable, stopped) or the client refused to continue by itself. */
  reachedServer: boolean;
  /** What the server knows but does not tell the client, e.g. `BadCertificateUntrusted` behind `BadSecurityChecksFailed`. Look here like you would look in the server's own log. */
  serverReason?: UaStatusCode;
  /** English explanation for developers. */
  detail?: string;
}

export interface UaUser {
  name: string;
  password: string;
  role: UaRole;
  /** Thumbprint of a user certificate that also logs this user in (Certificate token). */
  certificateThumbprint?: string;
}

/** How a session identifies its user. */
export type UaUserIdentity =
  | { type: 'Anonymous' }
  | { type: 'UserName'; name: string; password: string }
  | { type: 'Certificate'; certificate: UaCertificate };

/** Resource limits. The defaults are typical for a small embedded server, not taken from the standard. */
export interface UaServerLimits {
  maxSessions: number;
  maxSubscriptionsPerSession: number;
  maxMonitoredItemsPerSubscription: number;
  /** Requests for a faster publishing interval are revised up to this. */
  minPublishingIntervalMs: number;
  /** Requests for a faster sampling interval are revised up to this (the server's fastest scan). */
  minSamplingIntervalMs: number;
  maxQueueSize: number;
  maxKeepAliveCount: number;
}

export const DEFAULT_UA_LIMITS: UaServerLimits = {
  maxSessions: 10, maxSubscriptionsPerSession: 5, maxMonitoredItemsPerSubscription: 100,
  minPublishingIntervalMs: 50, minSamplingIntervalMs: 50, maxQueueSize: 100, maxKeepAliveCount: 1000,
};

export interface UaServerOptions {
  applicationName: string;
  /** Default `urn:<applicationName without spaces>`. */
  applicationUri?: string;
  /** Default `opc.tcp://localhost:4840` (4840 is the registered OPC UA port). */
  endpointUrl?: string;
  /** Default: one endpoint, SignAndEncrypt / Basic256Sha256 with UserName. */
  endpoints?: UaEndpointConfig[];
  users?: UaUser[];
  limits?: Partial<UaServerLimits>;
  /** Role of anonymous sessions. Default `observer`. */
  anonymousRole?: UaRole;
  /** Wall-clock time that corresponds to simulation time 0 (epoch ms). Default 2025-01-06T08:00:00Z. */
  epochMs?: number;
  certificate?: UaCertificate;
  /** Use an existing address space instead of the standard skeleton. */
  addressSpace?: AddressSpace;
  productName?: string;
  manufacturerName?: string;
  softwareVersion?: string;
  /** Oldest call-log entries are dropped beyond this. Default 2000. */
  maxLogEntries?: number;
}

export interface UaSessionInfo {
  sessionId: string;
  sessionName: string;
  clientName: string;
  /** Null for Anonymous. */
  user: string | null;
  role: UaRole;
  securityMode: UaSecurityMode;
  securityPolicy: UaSecurityPolicy;
  subscriptions: number;
  monitoredItems: number;
  createdAtMs: number;
}

export interface UaBrowseResult { status: UaStatusCode; references: UaReferenceDescription[] }
export interface UaCallResult { status: UaStatusCode; outputs: UaValue[] }
export interface UaTranslateResult { status: UaStatusCode; nodeId?: string; matched: string[]; failedElement?: string }
export interface UaAttributeRow { attribute: UaAttribute; attributeId: number; value: UaDataValue; /** Value as a client would display it. */ text: string }

/** Behaviour of a method node. Return a status, or outputs as well. */
export type UaMethodHandler = (inputs: UaValue[], ctx: { session: UaSessionInfo; server: UaServer }) => UaStatusCode | { status: UaStatusCode; outputs?: UaValue[] } | void;

export interface UaTrafficStats {
  /** Requests sent by the client, including the Publish requests behind every publish response. */
  requests: number;
  /** Estimated bytes client → server. */
  bytesSent: number;
  /** Estimated bytes server → client. */
  bytesReceived: number;
  readRequests: number;
  /** Values returned by Read (polling fetches every value every time, changed or not). */
  valuesRead: number;
  /** Publish responses received: notification messages plus keep-alives. */
  publishResponses: number;
  keepAlives: number;
  /** Data-change notifications received (only values that changed and passed the deadband). */
  valueNotifications: number;
}

export interface UaSubscriptionOptions {
  /** How often the server sends what has been queued. Default 500; revised up to the server's minimum. */
  publishingIntervalMs?: number;
  /** After this many publishing intervals with nothing to report the server sends an empty keep-alive. Default 10. */
  keepAliveCount?: number;
  /** Start with publishing switched on. Default true. */
  publishingEnabled?: boolean;
}

export interface UaDeadband {
  /** `absolute`: in the value's own unit. `percent`: percent of the node's EURange. */
  type: 'absolute' | 'percent';
  value: number;
}

export interface UaMonitoredItemOptions {
  /** How often the server looks at the value. Default: the publishing interval (-1 means the same); 0 = as fast as the server can. */
  samplingIntervalMs?: number;
  /** How many changes are kept between two publishes. Default 1 (only the latest). */
  queueSize?: number;
  /** When the queue is full: true drops the oldest entry, false overwrites the newest. Default true. */
  discardOldest?: boolean;
  /** Report a numeric value only when it moved more than this since the last reported value. */
  deadband?: UaDeadband;
}

export interface UaDataChangeNotification {
  monitoredItemId: number;
  nodeId: string;
  value: UaDataValue;
  /** The queue overflowed next to this value: changes were lost. Never set with queue size 1. */
  overflow: boolean;
}

/** One publish response. */
export interface UaNotificationMessage {
  subscriptionId: number;
  /** 1, 2, 3… for messages with data. A keep-alive carries the number the next data message will have. */
  sequenceNumber: number;
  /** Simulation time (ms) at which it was sent. */
  publishTimeMs: number;
  /** True for an empty message that only says "the subscription is alive". */
  keepAlive: boolean;
  notifications: UaDataChangeNotification[];
  /** Estimated size of the publish response. */
  bytes: number;
}

export interface UaMonitoredItemStats {
  /** Times the server looked at the value. */
  samples: number;
  /** Changes put in the queue. */
  queued: number;
  /** Changes that stayed inside the deadband and were not reported. */
  deadbandSuppressed: number;
  /** Queued changes lost to queue overflow. */
  discarded: number;
}

export interface UaMonitoredItem {
  /** `Good`, or why the item was not created. */
  readonly status: UaStatusCode;
  readonly monitoredItemId: number;
  readonly nodeId: string;
  /** Revised by the server. */
  readonly samplingIntervalMs: number;
  /** Revised by the server. */
  readonly queueSize: number;
  readonly discardOldest: boolean;
  readonly deadband?: UaDeadband;
  readonly stats: UaMonitoredItemStats;
  /** Values waiting for the next publish. */
  readonly queued: number;
  delete(): UaStatusCode;
}

export interface UaSubscriptionStats {
  publishResponses: number;
  keepAlives: number;
  valueNotifications: number;
  /** Estimated bytes of all publish requests and responses. */
  bytes: number;
}

export interface UaSubscription {
  /** `Good`, or why the subscription was not created. */
  readonly status: UaStatusCode;
  readonly subscriptionId: number;
  /** Revised by the server. */
  readonly publishingIntervalMs: number;
  /** Revised by the server. */
  readonly keepAliveCount: number;
  readonly publishingEnabled: boolean;
  readonly items: readonly UaMonitoredItem[];
  readonly stats: UaSubscriptionStats;
  createMonitoredItem(nodeId: string, options?: UaMonitoredItemOptions): UaMonitoredItem;
  /** Called for every publish response (data or keep-alive). Returns a function that removes the listener. */
  onNotification(cb: (message: UaNotificationMessage) => void): () => void;
  /** Pause or resume reporting; sampling and queueing continue, keep-alives are still sent. */
  setPublishingMode(enabled: boolean): UaStatusCode;
  delete(): UaStatusCode;
}

export interface UaSession {
  readonly sessionId: string;
  readonly sessionName: string;
  /** Logged-in user name, null for Anonymous. */
  readonly user: string | null;
  readonly role: UaRole;
  readonly endpoint: UaEndpoint;
  /** False after `close()`, or when the server was stopped or restarted. */
  readonly active: boolean;
  readonly subscriptions: readonly UaSubscription[];
  readonly stats: UaTrafficStats;
  resetStats(): void;
  /** Browse: the references of a node (default: forward, hierarchical). */
  browse(nodeId: string, options?: BrowseOptions): UaBrowseResult;
  /** Read one attribute (default `Value`). */
  read(nodeId: string, attribute?: UaAttribute): UaDataValue;
  /** Read the Value of several nodes in one request, as a polling client does. */
  readValues(nodeIds: string[]): UaDataValue[];
  /** Read every attribute the node has in one request, with display text: the content of an attribute pane. */
  readAttributes(nodeId: string): { status: UaStatusCode; rows: UaAttributeRow[] };
  /** Write the Value attribute. The returned status says why it was refused. */
  write(nodeId: string, value: UaValue): UaStatusCode;
  /** Call a method of an object. */
  call(objectId: string, methodId: string, inputs?: UaValue[]): UaCallResult;
  /** TranslateBrowsePathsToNodeIds for one path such as `/Objects/2:Line1/2:Filler/2:Speed` (default start: Root). */
  translateBrowsePath(path: string, startNodeId?: string): UaTranslateResult;
  createSubscription(options?: UaSubscriptionOptions): UaSubscription;
  /** CloseSession: also deletes the session's subscriptions. */
  close(): UaStatusCode;
}

/** @internal What the server needs to know about a connecting client. */
export interface UaClientIdentity {
  applicationName: string;
  applicationUri: string;
  certificate: UaCertificate;
}

/** Value as a client displays it: numbers with at most 3 decimals, arrays in brackets. */
export function formatUaValue(value: UaValue): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return `[${value.join(', ')}]`;
  if (typeof value === 'number') return Number.isInteger(value) ? String(value) : String(Math.round(value * 1000) / 1000);
  return String(value);
}

/** Epoch ms → ISO 8601 UTC, the usual display of a UA DateTime. */
export function formatUaTime(epochMs: number | null): string {
  return epochMs === null ? '—' : new Date(epochMs).toISOString();
}

/** `3` → `CurrentRead | CurrentWrite`. */
export function describeAccessLevel(level: number): string {
  const parts: string[] = [];
  if (level & ACCESS_LEVEL.CurrentRead) parts.push('CurrentRead');
  if (level & ACCESS_LEVEL.CurrentWrite) parts.push('CurrentWrite');
  return parts.join(' | ') || 'None';
}

const DEFAULT_WRITE_ROLES: UaRole[] = ['operator', 'engineer'];
const emptyStats = (): UaTrafficStats => ({ requests: 0, bytesSent: 0, bytesReceived: 0, readRequests: 0, valuesRead: 0, publishResponses: 0, keepAlives: 0, valueNotifications: 0 });
const sameValue = (a: UaValue, b: UaValue): boolean =>
  Array.isArray(a) && Array.isArray(b) ? a.length === b.length && a.every((x, i) => x === b[i]) : Object.is(a, b);
const isNumericType = (t: UaDataType | undefined): boolean => t !== undefined && t !== 'Boolean' && t !== 'String' && t !== 'DateTime' && t !== 'Structure';

interface QueuedValue { value: UaDataValue; overflow: boolean; bytes: number }

class MonitoredItemImpl implements UaMonitoredItem {
  readonly stats: UaMonitoredItemStats = { samples: 0, queued: 0, deadbandSuppressed: 0, discarded: 0 };
  queue: QueuedValue[] = [];
  nextSampleMs = 0;
  last: UaDataValue | null = null;
  deleted = false;
  constructor(
    private readonly sub: SubscriptionImpl | null, readonly status: UaStatusCode, readonly monitoredItemId: number, readonly nodeId: string,
    readonly samplingIntervalMs: number, readonly queueSize: number, readonly discardOldest: boolean, readonly deadband: UaDeadband | undefined,
    /** Deadband in the value's unit (percent already converted). */
    readonly threshold: number,
  ) {}
  get queued(): number { return this.queue.length; }
  delete(): UaStatusCode { return this.sub ? this.sub.deleteItem(this) : 'BadMonitoredItemIdInvalid'; }
}

class SubscriptionImpl implements UaSubscription {
  readonly stats: UaSubscriptionStats = { publishResponses: 0, keepAlives: 0, valueNotifications: 0, bytes: 0 };
  itemList: MonitoredItemImpl[] = [];
  listeners = new Set<(m: UaNotificationMessage) => void>();
  nextPublishMs = 0;
  nextSequence = 1;
  emptyCycles = 0;
  firstCycle = true;
  lastWasData = false;
  enabled: boolean;
  deleted = false;
  constructor(
    private readonly session: SessionImpl | null, readonly status: UaStatusCode, readonly subscriptionId: number,
    readonly publishingIntervalMs: number, readonly keepAliveCount: number, enabled: boolean,
  ) { this.enabled = enabled; }
  get items(): readonly UaMonitoredItem[] { return this.itemList; }
  get publishingEnabled(): boolean { return this.enabled; }
  private get usable(): boolean { return !!this.session && this.status === 'Good' && !this.deleted; }

  createMonitoredItem(nodeId: string, o: UaMonitoredItemOptions = {}): UaMonitoredItem {
    if (!this.usable || !this.session) return new MonitoredItemImpl(null, 'BadSubscriptionIdInvalid', 0, nodeId, 0, 0, true, o.deadband, 0);
    return this.session.createItem(this, nodeId, o);
  }
  onNotification(cb: (m: UaNotificationMessage) => void): () => void {
    this.listeners.add(cb);
    return () => { this.listeners.delete(cb); };
  }
  setPublishingMode(enabled: boolean): UaStatusCode {
    if (!this.usable || !this.session) return 'BadSubscriptionIdInvalid';
    return this.session.setPublishing(this, enabled);
  }
  delete(): UaStatusCode {
    if (!this.usable || !this.session) return 'BadSubscriptionIdInvalid';
    return this.session.deleteSubscription(this);
  }
  deleteItem(item: MonitoredItemImpl): UaStatusCode {
    if (!this.usable || !this.session || item.deleted) return 'BadMonitoredItemIdInvalid';
    return this.session.deleteItem(this, item);
  }
}

class SessionImpl implements UaSession {
  stats: UaTrafficStats = emptyStats();
  subs: SubscriptionImpl[] = [];
  user: string | null = null;
  role: UaRole = 'observer';
  activated = false;
  closed = false;
  /** Set when the server stopped: the session no longer exists on the server. */
  lost = false;
  constructor(
    private readonly server: UaServer, readonly sessionId: string, readonly sessionName: string, readonly client: UaClientIdentity,
    readonly endpoint: UaEndpoint, readonly createdAtMs: number, private readonly clientLog: UaCallLogEntry[] | undefined,
  ) {}

  get active(): boolean { return this.activated && !this.closed && !this.lost && this.server.running; }
  get subscriptions(): readonly UaSubscription[] { return this.subs; }
  get mode(): UaSecurityMode { return this.endpoint.securityMode; }
  resetStats(): void { this.stats = emptyStats(); }

  info(): UaSessionInfo {
    return {
      sessionId: this.sessionId, sessionName: this.sessionName, clientName: this.client.applicationName, user: this.user, role: this.role,
      securityMode: this.endpoint.securityMode, securityPolicy: this.endpoint.securityPolicy,
      subscriptions: this.subs.length, monitoredItems: this.subs.reduce((n, s) => n + s.itemList.length, 0), createdAtMs: this.createdAtMs,
    };
  }

  /** Why a request cannot be served, or null. */
  private blocked(): UaStatusCode | null {
    if (this.closed) return 'BadSessionClosed';
    if (!this.server.running) return 'BadConnectionClosed';
    if (this.lost) return 'BadSessionIdInvalid';
    if (!this.activated) return 'BadSessionNotActivated';
    return null;
  }

  /** Log one service call and account for its bytes. Body sizes are without headers. */
  private done(service: UaService, summary: string, status: UaStatusCode, result: string | undefined, requestBody: number, responseBody: number, extra: Partial<UaCallLogEntry> = {}): void {
    const reached = status !== 'BadConnectionClosed' && status !== 'BadSessionClosed';
    const requestBytes = messageBytes(this.mode, 'request', requestBody);
    const responseBytes = reached ? messageBytes(this.mode, 'response', responseBody) : 0;
    this.stats.requests++;
    this.stats.bytesSent += requestBytes;
    this.stats.bytesReceived += responseBytes;
    const entry = this.server._record({ service, summary, status, result, client: this.client.applicationName, sessionId: this.sessionId, requestBytes, responseBytes, reachedServer: reached, ...extra });
    this.clientLog?.push(entry);
  }

  browse(nodeId: string, options?: BrowseOptions): UaBrowseResult {
    const id = normalizeNodeId(nodeId);
    const status: UaStatusCode = this.blocked() ?? (!id ? 'BadNodeIdInvalid' : !this.server.space.get(id) ? 'BadNodeIdUnknown' : 'Good');
    const references = status === 'Good' ? this.server.space.browse(id!, options) : [];
    this.done('Browse', nodeId, status, status === 'Good' ? `${references.length} references` : undefined, UA_BODY.browseRequest(id ?? 'i=0'), UA_BODY.browseResponse(references));
    return { status, references };
  }

  /** Read one attribute without logging; `size` is the DataValue's encoded size. */
  private attribute(nodeId: string, attribute: UaAttribute): { dv: UaDataValue; size: number } {
    const now = this.server.epochMs + this.server.nowMs;
    const bad = (status: UaStatusCode): { dv: UaDataValue; size: number } => ({ dv: { value: null, status, sourceTimestamp: null, serverTimestamp: now }, size: dataValueBytes(0, false, false) - 1 });
    const id = normalizeNodeId(nodeId);
    if (!id) return bad('BadNodeIdInvalid');
    const node = this.server.space.get(id);
    if (!node) return bad('BadNodeIdUnknown');
    const plain = (value: UaValue, type: UaDataType): { dv: UaDataValue; size: number } => ({ dv: { value, status: 'Good', sourceTimestamp: null, serverTimestamp: now }, size: dataValueBytes(variantBytes(type, value), true, false) });
    const mayWrite = (node.writeRoles ?? DEFAULT_WRITE_ROLES).includes(this.role);
    switch (attribute) {
      case 'NodeId': return plain(node.nodeId, 'String');
      case 'NodeClass': return plain(NODE_CLASS_VALUES[node.nodeClass], 'Int32');
      case 'BrowseName': return plain(qualifiedName(node), 'String');
      case 'DisplayName': return plain(node.displayName, 'String');
      case 'Description': return plain(node.description ?? '', 'String');
      default: break;
    }
    if (node.nodeClass === 'Variable') {
      const writable = node.accessLevel === 'readwrite';
      switch (attribute) {
        case 'Value': {
          const dv = this.server.getValue(id);
          return { dv, size: dataValueBytes(variantBytes(node.dataType, dv.value), dv.status === 'Good', true) };
        }
        case 'DataType': return plain(DATA_TYPE_IDS[node.dataType ?? 'Structure'], 'String');
        case 'AccessLevel': return plain(ACCESS_LEVEL.CurrentRead | (writable ? ACCESS_LEVEL.CurrentWrite : 0), 'Byte');
        case 'UserAccessLevel': return plain(ACCESS_LEVEL.CurrentRead | (writable && mayWrite ? ACCESS_LEVEL.CurrentWrite : 0), 'Byte');
        default: break;
      }
    }
    if (node.nodeClass === 'Method') {
      if (attribute === 'Executable') return plain(true, 'Boolean');
      if (attribute === 'UserExecutable') return plain(mayWrite, 'Boolean');
    }
    return bad('BadAttributeIdInvalid');
  }

  read(nodeId: string, attribute: UaAttribute = 'Value'): UaDataValue {
    const blocked = this.blocked();
    const { dv, size } = blocked ? { dv: { value: null, status: blocked, sourceTimestamp: null, serverTimestamp: null } as UaDataValue, size: 0 } : this.attribute(nodeId, attribute);
    this.stats.readRequests++;
    if (!blocked) this.stats.valuesRead++;
    this.done('Read', `${nodeId} (${attribute})`, dv.status, dv.status === 'Good' ? formatUaValue(dv.value) : undefined, UA_BODY.readRequest([normalizeNodeId(nodeId) ?? 'i=0']), UA_BODY.readResponse([size]));
    return dv;
  }

  readValues(nodeIds: string[]): UaDataValue[] {
    const blocked = this.blocked();
    const rows = nodeIds.map((id) => (blocked ? { dv: { value: null, status: blocked, sourceTimestamp: null, serverTimestamp: null } as UaDataValue, size: 0 } : this.attribute(id, 'Value')));
    this.stats.readRequests++;
    if (!blocked) this.stats.valuesRead += rows.length;
    const bad = rows.filter((r) => r.dv.status !== 'Good').length;
    // The service itself succeeds; each value carries its own status.
    this.done('Read', `${nodeIds.length} nodes (Value)`, blocked ?? (nodeIds.length ? 'Good' : 'BadNothingToDo'), blocked ? undefined : `${rows.length - bad} Good${bad ? `, ${bad} not Good` : ''}`,
      UA_BODY.readRequest(nodeIds.map((id) => normalizeNodeId(id) ?? 'i=0')), UA_BODY.readResponse(rows.map((r) => r.size)));
    return rows.map((r) => r.dv);
  }

  readAttributes(nodeId: string): { status: UaStatusCode; rows: UaAttributeRow[] } {
    const blocked = this.blocked();
    const id = normalizeNodeId(nodeId);
    const node = id ? this.server.space.get(id) : undefined;
    const status: UaStatusCode = blocked ?? (!id ? 'BadNodeIdInvalid' : !node ? 'BadNodeIdUnknown' : 'Good');
    const rows: UaAttributeRow[] = [];
    let bytes = 0;
    if (status === 'Good' && node) {
      const names: UaAttribute[] = ['NodeId', 'NodeClass', 'BrowseName', 'DisplayName', 'Description'];
      if (node.nodeClass === 'Variable') names.push('Value', 'DataType', 'AccessLevel', 'UserAccessLevel');
      if (node.nodeClass === 'Method') names.push('Executable', 'UserExecutable');
      for (const attribute of names) {
        const { dv, size } = this.attribute(node.nodeId, attribute);
        bytes += size;
        let text = formatUaValue(dv.value);
        if (attribute === 'NodeClass') text = node.nodeClass;
        else if (attribute === 'DataType') text = `${node.dataType} (${dv.value})`;
        else if (attribute === 'AccessLevel' || attribute === 'UserAccessLevel') text = describeAccessLevel(dv.value as number);
        else if (attribute === 'Value' && node.engineeringUnits && typeof dv.value === 'number') text += ` ${node.engineeringUnits}`;
        rows.push({ attribute, attributeId: ATTRIBUTE_IDS[attribute], value: dv, text });
      }
      this.stats.valuesRead += rows.length;
    }
    this.stats.readRequests++;
    this.done('Read', `${nodeId} (all attributes)`, status, status === 'Good' ? `${rows.length} attributes` : undefined,
      UA_BODY.readRequest(rows.map(() => id ?? 'i=0')), UA_BODY.readResponse([bytes]));
    return { status, rows };
  }

  write(nodeId: string, value: UaValue): UaStatusCode {
    const id = normalizeNodeId(nodeId);
    const node = id ? this.server.space.get(id) : undefined;
    let status: UaStatusCode = this.blocked() ?? 'Good';
    if (status === 'Good') {
      if (!id) status = 'BadNodeIdInvalid';
      else if (!node) status = 'BadNodeIdUnknown';
      else if (node.nodeClass !== 'Variable') status = 'BadAttributeIdInvalid';
      else if (node.accessLevel !== 'readwrite') status = 'BadNotWritable';
      else if (!(node.writeRoles ?? DEFAULT_WRITE_ROLES).includes(this.role)) status = 'BadUserAccessDenied';
      else if (!node.dataType || !valueMatchesDataType(node.dataType, value)) status = 'BadTypeMismatch';
      else if (node.writeRange && typeof value === 'number' && (value < node.writeRange.min || value > node.writeRange.max)) status = 'BadOutOfRange';
    }
    if (status === 'Good' && node) this.server._applyWrite(node, value, this.info());
    this.done('Write', `${nodeId} = ${formatUaValue(value)}`, status, undefined, UA_BODY.writeRequest(id ?? 'i=0', variantBytes(node?.dataType ?? 'Double', value)), UA_BODY.writeResponse(),
      status === 'BadUserAccessDenied' ? { detail: `Role ${this.role} may not write this node (allowed: ${(node?.writeRoles ?? DEFAULT_WRITE_ROLES).join(', ')}).` } : {});
    return status;
  }

  call(objectId: string, methodId: string, inputs: UaValue[] = []): UaCallResult {
    const oid = normalizeNodeId(objectId);
    const mid = normalizeNodeId(methodId);
    const object = oid ? this.server.space.get(oid) : undefined;
    const method = mid ? this.server.space.get(mid) : undefined;
    let status: UaStatusCode = this.blocked() ?? 'Good';
    let outputs: UaValue[] = [];
    if (status === 'Good') {
      if (!oid) status = 'BadNodeIdInvalid';
      else if (!object) status = 'BadNodeIdUnknown';
      else if (!method || method.nodeClass !== 'Method' || !object.references.some((r) => r.type === 'HasComponent' && r.target === method.nodeId)) status = 'BadMethodInvalid';
      else if (!(method.writeRoles ?? DEFAULT_WRITE_ROLES).includes(this.role)) status = 'BadUserAccessDenied';
      else {
        const r = this.server._runMethod(method.nodeId, inputs, this.info());
        status = r.status;
        outputs = r.outputs;
      }
    }
    this.done('Call', `${methodId} on ${objectId}`, status, outputs.length ? outputs.map(formatUaValue).join(', ') : undefined,
      UA_BODY.callRequest(oid ?? 'i=0', mid ?? 'i=0', inputs.reduce<number>((n, v) => n + variantBytes(typeof v === 'number' ? 'Double' : typeof v === 'boolean' ? 'Boolean' : 'String', v), 0)),
      UA_BODY.callResponse(outputs.length * 9));
    return { status, outputs };
  }

  translateBrowsePath(path: string, startNodeId: string = UA_IDS.RootFolder): UaTranslateResult {
    const blocked = this.blocked();
    const start = normalizeNodeId(startNodeId);
    const r: UaTranslateResult = blocked ? { status: blocked, matched: [] } : !start ? { status: 'BadNodeIdInvalid', matched: [] } : this.server.space.resolvePath(path, start);
    this.done('TranslateBrowsePathsToNodeIds', path, r.status, r.nodeId, UA_BODY.translateRequest(start ?? 'i=0', path.split('/').filter(Boolean)), UA_BODY.translateResponse(r.nodeId),
      r.failedElement ? { detail: `No child named "${r.failedElement}" below ${r.matched[r.matched.length - 1]}. A name without "ns:" prefix is looked up in namespace 0.` } : {});
    return r;
  }

  createSubscription(o: UaSubscriptionOptions = {}): UaSubscription {
    const limits = this.server.limits;
    let status: UaStatusCode = this.blocked() ?? 'Good';
    if (status === 'Good' && this.subs.length >= limits.maxSubscriptionsPerSession) status = 'BadTooManySubscriptions';
    const requested = o.publishingIntervalMs ?? 500;
    const interval = Math.max(limits.minPublishingIntervalMs, Number.isFinite(requested) ? requested : 0);
    const keepAlive = Math.min(limits.maxKeepAliveCount, Math.max(1, Math.round(o.keepAliveCount ?? 10) || 1));
    const sub = new SubscriptionImpl(status === 'Good' ? this : null, status, status === 'Good' ? this.server._nextId('subscription') : 0, interval, keepAlive, o.publishingEnabled ?? true);
    if (status === 'Good') {
      sub.nextPublishMs = this.server.nowMs + interval;
      this.subs.push(sub);
    }
    this.done('CreateSubscription', `publishing ${requested} ms, keep-alive ${o.keepAliveCount ?? 10}`, status, status === 'Good' ? `id ${sub.subscriptionId}, revised ${interval} ms / ${keepAlive}` : undefined,
      UA_BODY.createSubscriptionRequest(), UA_BODY.createSubscriptionResponse());
    return sub;
  }

  createItem(sub: SubscriptionImpl, nodeId: string, o: UaMonitoredItemOptions): MonitoredItemImpl {
    const limits = this.server.limits;
    const id = normalizeNodeId(nodeId);
    const node = id ? this.server.space.get(id) : undefined;
    let status: UaStatusCode = this.blocked() ?? 'Good';
    let threshold = 0;
    if (status === 'Good') {
      if (sub.itemList.length >= limits.maxMonitoredItemsPerSubscription) status = 'BadTooManyMonitoredItems';
      else if (!id) status = 'BadNodeIdInvalid';
      else if (!node) status = 'BadNodeIdUnknown';
      else if (node.nodeClass !== 'Variable') status = 'BadAttributeIdInvalid';
      else if (o.deadband) {
        const d = o.deadband;
        if (!isNumericType(node.dataType)) status = 'BadFilterNotAllowed';
        else if (!(d.value >= 0) || (d.type === 'percent' && d.value > 100)) status = 'BadDeadbandFilterInvalid';
        else if (d.type === 'percent' && !node.euRange) status = 'BadMonitoredItemFilterUnsupported';
        else threshold = d.type === 'percent' ? (d.value / 100) * (node.euRange!.high - node.euRange!.low) : d.value;
      }
    }
    const requested = o.samplingIntervalMs ?? -1;
    const sampling = requested < 0 || !Number.isFinite(requested) ? Math.max(limits.minSamplingIntervalMs, sub.publishingIntervalMs) : Math.max(limits.minSamplingIntervalMs, requested);
    const queueSize = Math.min(limits.maxQueueSize, Math.max(1, Math.floor(o.queueSize ?? 1) || 1));
    const item = new MonitoredItemImpl(status === 'Good' ? sub : null, status, status === 'Good' ? this.server._nextId('item') : 0, id ?? nodeId, sampling, queueSize, o.discardOldest ?? true, o.deadband, threshold);
    if (status === 'Good') {
      sub.itemList.push(item);
      // The current value is reported straight away, whatever the filter.
      this.server._sample(item, this.server.nowMs);
      item.nextSampleMs = this.server.nowMs + sampling;
    }
    this.done('CreateMonitoredItems', `${nodeId}: sampling ${requested} ms, queue ${o.queueSize ?? 1}${o.deadband ? `, deadband ${o.deadband.value}${o.deadband.type === 'percent' ? ' %' : ''}` : ''}`, status,
      status === 'Good' ? `id ${item.monitoredItemId}, revised ${sampling} ms / queue ${queueSize}` : undefined, UA_BODY.createMonitoredItemsRequest(id ?? 'i=0', !!o.deadband), UA_BODY.createMonitoredItemsResponse());
    return item;
  }

  deleteItem(sub: SubscriptionImpl, item: MonitoredItemImpl): UaStatusCode {
    const status: UaStatusCode = this.blocked() ?? 'Good';
    item.deleted = true;
    sub.itemList = sub.itemList.filter((x) => x !== item);
    this.done('DeleteMonitoredItems', `item ${item.monitoredItemId}`, status, undefined, UA_BODY.deleteRequest(), UA_BODY.deleteResponse());
    return status;
  }

  setPublishing(sub: SubscriptionImpl, enabled: boolean): UaStatusCode {
    const status: UaStatusCode = this.blocked() ?? 'Good';
    if (status === 'Good') sub.enabled = enabled;
    this.done('SetPublishingMode', `subscription ${sub.subscriptionId}: ${enabled ? 'enabled' : 'disabled'}`, status, undefined, UA_BODY.deleteRequest() + 1, UA_BODY.deleteResponse());
    return status;
  }

  deleteSubscription(sub: SubscriptionImpl): UaStatusCode {
    const status: UaStatusCode = this.blocked() ?? 'Good';
    this.dropSubscription(sub);
    this.done('DeleteSubscriptions', `subscription ${sub.subscriptionId}`, status, undefined, UA_BODY.deleteRequest(), UA_BODY.deleteResponse());
    return status;
  }

  private dropSubscription(sub: SubscriptionImpl): void {
    sub.deleted = true;
    for (const item of sub.itemList) item.deleted = true;
    sub.itemList = [];
    sub.listeners.clear();
    this.subs = this.subs.filter((s) => s !== sub);
  }

  /** Server side clean-up without a service call. */
  dropAll(): void { for (const sub of this.subs.slice()) this.dropSubscription(sub); }

  close(): UaStatusCode {
    const status: UaStatusCode = this.blocked() ?? 'Good';
    this.done('CloseSession', this.sessionId, status, undefined, 5, 0);
    this.dropAll();
    this.closed = true;
    this.server._forget(this);
    return status;
  }

  /** Deliver a publish response and account for it (the Publish request that it answers included). */
  deliver(sub: SubscriptionImpl, message: UaNotificationMessage, requestBody: number, responseBody: number): void {
    const requestBytes = messageBytes(this.mode, 'request', requestBody);
    message.bytes = messageBytes(this.mode, 'response', responseBody);
    this.stats.requests++;
    this.stats.bytesSent += requestBytes;
    this.stats.bytesReceived += message.bytes;
    this.stats.publishResponses++;
    sub.stats.publishResponses++;
    sub.stats.bytes += requestBytes + message.bytes;
    if (message.keepAlive) { this.stats.keepAlives++; sub.stats.keepAlives++; }
    this.stats.valueNotifications += message.notifications.length;
    sub.stats.valueNotifications += message.notifications.length;
    const entry = this.server._record({
      service: 'Publish', summary: `subscription ${sub.subscriptionId}`, status: 'Good',
      result: message.keepAlive ? `keep-alive (next sequence number ${message.sequenceNumber})` : `#${message.sequenceNumber}: ${message.notifications.length} value${message.notifications.length === 1 ? '' : 's'}`,
      client: this.client.applicationName, sessionId: this.sessionId, requestBytes, responseBytes: message.bytes, reachedServer: true,
    });
    this.clientLog?.push(entry);
    for (const cb of [...sub.listeners]) cb(message);
  }
}

export class UaServer {
  readonly applicationName: string;
  readonly applicationUri: string;
  /** `opc.tcp://host:4840` — what a client types to reach this server. */
  endpointUrl: string;
  /** Configured endpoints; edit freely (e.g. remove the None endpoint to harden the server). */
  endpoints: UaEndpointConfig[];
  /** The server's application-instance certificate. */
  certificate: UaCertificate;
  /** Client certificates this server accepts (`trusted`) and has turned away (`rejected`). */
  readonly trustList = new TrustList();
  users: UaUser[];
  limits: UaServerLimits;
  anonymousRole: UaRole;
  /** The address space; add nodes with `space.addFolder/addObject/addVariable/addMethod`. */
  readonly space: AddressSpace;
  /** Wall-clock time of simulation time 0 (epoch ms). */
  readonly epochMs: number;
  /** Every service call the server saw, oldest first. */
  readonly log: UaCallLogEntry[] = [];
  maxLogEntries: number;

  private now = 0;
  private up = true;
  private sessionList: SessionImpl[] = [];
  private ids = { session: 0, subscription: 0, item: 0 };
  private logSeq = 0;
  private readonly methods = new Map<string, UaMethodHandler>();
  private readonly writeListeners = new Set<(nodeId: string, value: UaValue, session: UaSessionInfo) => void>();
  private readonly serviceListeners = new Set<(entry: UaCallLogEntry) => void>();

  constructor(o: UaServerOptions) {
    this.applicationName = o.applicationName;
    this.applicationUri = o.applicationUri ?? `urn:${o.applicationName.replace(/\s+/g, '-')}`;
    this.endpointUrl = o.endpointUrl ?? 'opc.tcp://localhost:4840';
    this.endpoints = (o.endpoints ?? [{ securityMode: 'SignAndEncrypt', securityPolicy: 'Basic256Sha256', userTokens: ['UserName'] }]).map((e) => ({ ...e, userTokens: e.userTokens.slice() }));
    this.users = (o.users ?? []).map((u) => ({ ...u }));
    this.limits = { ...DEFAULT_UA_LIMITS, ...o.limits };
    this.anonymousRole = o.anonymousRole ?? 'observer';
    this.epochMs = o.epochMs ?? Date.UTC(2025, 0, 6, 8, 0, 0);
    this.certificate = o.certificate ?? createCertificate({ subject: o.applicationName, applicationUri: this.applicationUri });
    this.space = o.addressSpace ?? createStandardAddressSpace({
      applicationUri: this.applicationUri, productName: o.productName ?? o.applicationName, manufacturerName: o.manufacturerName, softwareVersion: o.softwareVersion, startTimeMs: this.epochMs,
    });
    this.maxLogEntries = o.maxLogEntries ?? 2000;
  }

  /** Simulation time of the last `tick` (ms). */
  get nowMs(): number { return this.now; }
  get running(): boolean { return this.up; }
  /** Sessions as the server's diagnostics show them. */
  get sessions(): UaSessionInfo[] { return this.sessionList.map((s) => s.info()); }

  /** EndpointDescriptions as GetEndpoints returns them. */
  getEndpoints(): UaEndpoint[] {
    return this.endpoints.map((e) => ({ ...e, userTokens: e.userTokens.slice(), endpointUrl: this.endpointUrl, securityLevel: securityLevelOf(e), serverCertificate: this.certificate }));
  }

  /**
   * Process side: set a variable's value (and optionally its quality), as the machine behind the
   * server would. No access checks. Returns `BadNodeIdUnknown` when there is no such variable.
   */
  setValue(nodeId: string, value: UaValue, o: { status?: UaStatusCode; sourceTimestamp?: number } = {}): UaStatusCode {
    const node = this.space.get(nodeId);
    if (!node || node.nodeClass !== 'Variable') return 'BadNodeIdUnknown';
    const status = o.status ?? 'Good';
    if (!sameValue(node.value ?? null, value) || (node.status ?? 'Good') !== status || o.sourceTimestamp !== undefined) {
      node.sourceTimestamp = o.sourceTimestamp ?? this.epochMs + this.now;
    }
    node.value = value;
    node.status = status;
    return 'Good';
  }

  /** Current DataValue of a variable, without a session (for the process side and for displays of "the truth"). */
  getValue(nodeId: string): UaDataValue {
    const node = this.space.get(nodeId);
    const serverTimestamp = this.epochMs + this.now;
    if (!node) return { value: null, status: 'BadNodeIdUnknown', sourceTimestamp: null, serverTimestamp };
    if (node.nodeClass !== 'Variable') return { value: null, status: 'BadAttributeIdInvalid', sourceTimestamp: null, serverTimestamp };
    const value = node.value ?? null;
    return { value: Array.isArray(value) ? value.slice() : value, status: node.status ?? 'Good', sourceTimestamp: node.sourceTimestamp ?? this.epochMs, serverTimestamp };
  }

  /** Give a method node its behaviour. Without a handler a call succeeds and does nothing. */
  setMethod(methodNodeId: string, handler: UaMethodHandler): void {
    const id = normalizeNodeId(methodNodeId);
    if (!id || this.space.get(id)?.nodeClass !== 'Method') throw new Error(`${methodNodeId} is not a Method node`);
    this.methods.set(id, handler);
  }

  /** Called after a client wrote a value. Returns a function that removes the listener. */
  onWrite(cb: (nodeId: string, value: UaValue, session: UaSessionInfo) => void): () => void {
    this.writeListeners.add(cb);
    return () => { this.writeListeners.delete(cb); };
  }

  /** Called for every call-log entry (service calls and publish responses). Returns a function that removes the listener. */
  onService(cb: (entry: UaCallLogEntry) => void): () => void {
    this.serviceListeners.add(cb);
    return () => { this.serviceListeners.delete(cb); };
  }

  /**
   * Advance the server clock: take the samples and send the publish responses that fall due up
   * to `nowMs`, in time order. At the same instant a publish goes before a sample, so a change
   * is reported with the first publish after the sample that saw it.
   */
  tick(nowMs: number): void {
    if (!(nowMs > this.now)) return;
    if (this.up) {
      for (;;) {
        let publish: SubscriptionImpl | null = null;
        let publishOwner: SessionImpl | null = null;
        let sample: MonitoredItemImpl | null = null;
        for (const session of this.sessionList) {
          for (const sub of session.subs) {
            if (!publish || sub.nextPublishMs < publish.nextPublishMs) { publish = sub; publishOwner = session; }
            for (const item of sub.itemList) if (!sample || item.nextSampleMs < sample.nextSampleMs) sample = item;
          }
        }
        const tp = publish ? publish.nextPublishMs : Infinity;
        const ts = sample ? sample.nextSampleMs : Infinity;
        if (Math.min(tp, ts) > nowMs) break;
        if (tp <= ts && publish && publishOwner) {
          this.setClock(tp);
          publish.nextPublishMs += publish.publishingIntervalMs;
          this.publish(publishOwner, publish, tp);
        } else if (sample) {
          this.setClock(ts);
          sample.nextSampleMs += sample.samplingIntervalMs;
          this._sample(sample, ts);
        }
      }
    }
    this.setClock(nowMs);
  }

  /** Power off: every session and subscription is gone; clients get `BadConnectionClosed`. */
  stop(): void {
    if (!this.up) return;
    this.up = false;
    for (const s of this.sessionList) { s.lost = true; s.dropAll(); }
    this.sessionList = [];
  }

  /** Power on again. Old sessions stay invalid (`BadSessionIdInvalid`): clients have to connect anew. */
  start(): void {
    if (this.up) return;
    this.up = true;
    const start = this.space.get(UA_IDS.Server_ServerStatus_StartTime);
    if (start) { start.value = new Date(this.epochMs + this.now).toISOString(); start.sourceTimestamp = this.epochMs + this.now; }
  }

  // ----------------------------------------------------------------- internals (used by UaClient and the session)

  /** @internal */
  _record(e: Omit<UaCallLogEntry, 'seq' | 'tMs'>): UaCallLogEntry {
    const entry: UaCallLogEntry = { seq: ++this.logSeq, tMs: this.now, ...e };
    this.log.push(entry);
    if (this.log.length > this.maxLogEntries) this.log.splice(0, this.log.length - this.maxLogEntries);
    for (const cb of [...this.serviceListeners]) cb(entry);
    return entry;
  }

  /** @internal */
  _nextId(kind: 'session' | 'subscription' | 'item'): number { return ++this.ids[kind]; }

  /** @internal OpenSecureChannel: does the endpoint exist, and is the client's certificate acceptable? */
  _openSecureChannel(client: UaClientIdentity, mode: UaSecurityMode, policy: UaSecurityPolicy): { status: UaStatusCode; serverReason?: UaStatusCode; detail: string } {
    const withPolicy = this.endpoints.filter((e) => e.securityPolicy === policy);
    if (!withPolicy.length) return { status: 'BadSecurityPolicyRejected', detail: `The server has no endpoint with security policy ${policy}.` };
    if (!withPolicy.some((e) => e.securityMode === mode)) return { status: 'BadSecurityModeRejected', detail: `The server offers ${policy} only with mode ${withPolicy.map((e) => e.securityMode).join(' / ')}, not ${mode}.` };
    if (mode === 'None') return { status: 'Good', detail: 'Secure channel opened without security: messages are neither signed nor encrypted, certificates are not checked.' };
    const cert = client.certificate;
    if (!this.trustList.isTrusted(cert.thumbprint)) {
      this.trustList.noteRejected(cert);
      return { status: 'BadSecurityChecksFailed', serverReason: 'BadCertificateUntrusted', detail: `Client certificate "${cert.subject}" (${cert.thumbprint.slice(0, 8)}…) is not in the server's trust list; it was stored in the rejected list.` };
    }
    const wall = this.epochMs + this.now;
    if (wall < cert.validFrom || wall > cert.validTo) {
      return { status: 'BadSecurityChecksFailed', serverReason: 'BadCertificateTimeInvalid', detail: `Client certificate "${cert.subject}" is ${wall < cert.validFrom ? 'not yet valid' : 'expired'} according to the server clock.` };
    }
    return { status: 'Good', detail: `Secure channel opened with ${mode} / ${policy}.${DEPRECATED_SECURITY_POLICIES.includes(policy) ? ` Warning: ${policy} is deprecated.` : ''}` };
  }

  /** @internal CreateSession. */
  _createSession(client: UaClientIdentity, endpoint: UaEndpoint, sessionName: string, clientLog?: UaCallLogEntry[]): { status: UaStatusCode; session?: UaSession; detail: string } {
    if (endpoint.securityMode !== 'None' && client.applicationUri !== client.certificate.applicationUri) {
      return { status: 'BadCertificateUriInvalid', detail: `The client says its application URI is ${client.applicationUri}, but its certificate says ${client.certificate.applicationUri}.` };
    }
    if (this.sessionList.length >= this.limits.maxSessions) {
      return { status: 'BadTooManySessions', detail: `The server already has ${this.sessionList.length} session(s); its limit is ${this.limits.maxSessions}.` };
    }
    const session = new SessionImpl(this, `ns=1;i=${this._nextId('session')}`, sessionName, client, endpoint, this.now, clientLog);
    this.sessionList.push(session);
    return { status: 'Good', session, detail: `Session ${session.sessionId} created; it still has to be activated with a user identity.` };
  }

  /** @internal ActivateSession: is the user token acceptable? A failed activation closes the session. */
  _activateSession(session: UaSession, identity: UaUserIdentity): { status: UaStatusCode; detail: string } {
    const s = session as SessionImpl;
    const fail = (status: UaStatusCode, detail: string): { status: UaStatusCode; detail: string } => {
      s.closed = true;
      this._forget(s);
      return { status, detail };
    };
    const offered: UaUserTokenType[] = s.endpoint.userTokens;
    if (!offered.includes(identity.type)) return fail('BadIdentityTokenRejected', `This endpoint accepts ${offered.join(' / ') || 'no'} user tokens, not ${identity.type}.`);
    if (identity.type === 'Anonymous') {
      s.user = null;
      s.role = this.anonymousRole;
    } else if (identity.type === 'UserName') {
      const user = this.users.find((u) => u.name === identity.name);
      if (!user || user.password !== identity.password) return fail('BadUserAccessDenied', user ? `Wrong password for user ${identity.name}.` : `Unknown user ${identity.name}.`);
      s.user = user.name;
      s.role = user.role;
    } else {
      const user = this.users.find((u) => u.certificateThumbprint === identity.certificate.thumbprint);
      if (!user) return fail('BadIdentityTokenRejected', 'No user is registered for this user certificate.');
      s.user = user.name;
      s.role = user.role;
    }
    s.activated = true;
    return { status: 'Good', detail: `Session activated for ${s.user ?? 'Anonymous'} with role ${s.role}.` };
  }

  /** @internal */
  _forget(session: UaSession): void { this.sessionList = this.sessionList.filter((s) => s !== session); }

  /** @internal */
  _applyWrite(node: UaNode, value: UaValue, session: UaSessionInfo): void {
    node.value = value;
    node.status = 'Good';
    node.sourceTimestamp = this.epochMs + this.now;
    for (const cb of [...this.writeListeners]) cb(node.nodeId, value, session);
  }

  /** @internal */
  _runMethod(methodId: string, inputs: UaValue[], session: UaSessionInfo): UaCallResult {
    const r = this.methods.get(methodId)?.(inputs, { session, server: this });
    if (!r) return { status: 'Good', outputs: [] };
    return typeof r === 'string' ? { status: r, outputs: [] } : { status: r.status, outputs: r.outputs ?? [] };
  }

  /** @internal Look at the value of a monitored item at time `tMs` and queue it when it changed. */
  _sample(item: UaMonitoredItem, tMs: number): void {
    const it = item as MonitoredItemImpl;
    const node = this.space.get(it.nodeId);
    const dv: UaDataValue = node && node.nodeClass === 'Variable'
      ? { value: Array.isArray(node.value) ? node.value.slice() : node.value ?? null, status: node.status ?? 'Good', sourceTimestamp: node.sourceTimestamp ?? this.epochMs, serverTimestamp: this.epochMs + tMs }
      : { value: null, status: 'BadNodeIdUnknown', sourceTimestamp: null, serverTimestamp: this.epochMs + tMs };
    it.stats.samples++;
    const last = it.last;
    if (last) {
      if (last.status === dv.status) {
        if (sameValue(last.value, dv.value)) return;
        if (it.deadband && typeof last.value === 'number' && typeof dv.value === 'number' && !(Math.abs(dv.value - last.value) > it.threshold)) {
          it.stats.deadbandSuppressed++;
          return;
        }
      }
    }
    it.last = dv;
    it.stats.queued++;
    const entry: QueuedValue = { value: dv, overflow: false, bytes: dataValueBytes(variantBytes(node?.dataType, dv.value), dv.status === 'Good', dv.sourceTimestamp !== null) };
    if (it.queue.length < it.queueSize) { it.queue.push(entry); return; }
    it.stats.discarded++;
    if (it.discardOldest) {
      it.queue.shift();
      it.queue.push(entry);
      if (it.queueSize > 1) it.queue[0].overflow = true;
    } else {
      it.queue[it.queue.length - 1] = entry;
      if (it.queueSize > 1) entry.overflow = true;
    }
  }

  private publish(session: SessionImpl, sub: SubscriptionImpl, tMs: number): void {
    const notifications: UaDataChangeNotification[] = [];
    const sizes: number[] = [];
    if (sub.enabled) {
      for (const item of sub.itemList) {
        for (const q of item.queue) {
          notifications.push({ monitoredItemId: item.monitoredItemId, nodeId: item.nodeId, value: q.value, overflow: q.overflow });
          sizes.push(q.bytes);
        }
        item.queue = [];
      }
    }
    const first = sub.firstCycle;
    sub.firstCycle = false;
    const acks = sub.lastWasData ? 1 : 0;
    if (notifications.length) {
      sub.emptyCycles = 0;
      sub.lastWasData = true;
      session.deliver(sub, { subscriptionId: sub.subscriptionId, sequenceNumber: sub.nextSequence++, publishTimeMs: tMs, keepAlive: false, notifications, bytes: 0 }, UA_BODY.publishRequest(acks), UA_BODY.publishResponse(sizes, acks));
      return;
    }
    sub.emptyCycles++;
    // The first cycle always answers, so the client knows the subscription works.
    if (!first && sub.emptyCycles < sub.keepAliveCount) return;
    sub.emptyCycles = 0;
    sub.lastWasData = false;
    session.deliver(sub, { subscriptionId: sub.subscriptionId, sequenceNumber: sub.nextSequence, publishTimeMs: tMs, keepAlive: true, notifications: [], bytes: 0 }, UA_BODY.publishRequest(acks), UA_BODY.publishResponse([], acks));
  }

  private setClock(tMs: number): void {
    this.now = tMs;
    const clock = this.space.get(UA_IDS.Server_ServerStatus_CurrentTime);
    if (clock) { clock.value = new Date(this.epochMs + tMs).toISOString(); clock.sourceTimestamp = this.epochMs + tMs; }
  }
}
