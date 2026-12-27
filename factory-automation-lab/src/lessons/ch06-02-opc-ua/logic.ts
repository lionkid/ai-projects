/**
 * DOM-free models behind the OPC UA lesson.
 *
 *  - `UaBench`: one client (the engineering laptop ENG1) and the filling-line server (PLC1). It
 *    forwards connect / browse / read / write / call to `@/sim/opcua` and remembers what the
 *    learner achieved, so the scenes can judge tasks from what the server really answered.
 *  - `SubscriptionLab`: a subscription on `Temperature` whose settings can be changed. It steps
 *    the server in scan-sized steps and compares what the client shows with the true value.
 *  - `createModelPair`: two machines of the same kind, each with its vendor's own model or both
 *    with one shared model, for the information-model comparison.
 */
import {
  FILLING_LINE_NODES, UaClient, UaServer, createFillingLineServer, estimateReadBytes,
  type FillingLineServer, type UaAttributeRow, type UaConnectResult, type UaMonitoredItem, type UaNotificationMessage, type UaReferenceDescription,
  type UaSecurityMode, type UaSecurityPolicy, type UaSession, type UaStatusCode, type UaSubscription, type UaUserIdentity, type UaValue,
} from '@/sim/opcua';

export const N = FILLING_LINE_NODES;

// ------------------------------------------------------------------ endpoints and users
export interface EndpointChoice { securityMode: UaSecurityMode; securityPolicy: UaSecurityPolicy }

export const endpointKey = (e: EndpointChoice): string => `${e.securityMode}|${e.securityPolicy}`;

export function parseEndpointKey(key: string): EndpointChoice {
  const [securityMode, securityPolicy] = key.split('|') as [UaSecurityMode, UaSecurityPolicy];
  return { securityMode, securityPolicy };
}

export type UserKey = 'anonymous' | 'guest' | 'operator' | 'engineer';

/** Identities the client can present. The passwords are those of the sample server's accounts. */
export const USER_IDENTITIES: Record<UserKey, UaUserIdentity> = {
  anonymous: { type: 'Anonymous' },
  guest: { type: 'UserName', name: 'guest', password: 'guest' },
  operator: { type: 'UserName', name: 'operator', password: 'op123' },
  engineer: { type: 'UserName', name: 'engineer', password: 'eng123' },
};

// ------------------------------------------------------------------------------ bench
/** A written setpoint counts as "changed" when it differs from the old one by at least this much (bottles/min). */
export const MIN_SETPOINT_STEP = 5;
/** The machine "followed" once its true speed is this close to the new setpoint (bottles/min). */
export const FOLLOW_BAND = 2;

export interface BenchOptions {
  /** The server offers no None endpoint (step "secure connection"). */
  secureOnly?: boolean;
  /** Both applications already trust each other's certificate (steps 1–3, where trust is not the topic yet). */
  preTrusted?: boolean;
  seed?: number;
}

export class UaBench {
  readonly server: FillingLineServer;
  readonly client: UaClient;
  session: UaSession | null = null;
  /** Result of the last connection attempt. */
  lastConnect: UaConnectResult | null = null;
  /** Nodes whose children the learner fetched with Browse (programmatic refreshes are not counted). */
  readonly browsed = new Set<string>();
  /** The attribute table currently on screen: the answer to the last Read of all attributes. */
  shown: { nodeId: string; status: UaStatusCode; rows: UaAttributeRow[] } | null = null;
  /** A write to SetSpeed by an observer (Anonymous or guest) was refused with BadUserAccessDenied. */
  deniedAsObserver = false;
  /** After an authorised write changed SetSpeed, the true machine speed settled at the new setpoint. */
  setpointFollowed = false;
  /** SetSpeed before the first authorised write. */
  private setpointBefore: number | null = null;
  private ms = 0;

  constructor(o: BenchOptions = {}) {
    this.server = createFillingLineServer({ seed: o.seed ?? 7, secureOnly: o.secureOnly });
    this.client = new UaClient({ applicationName: 'ENG1 UA Client' });
    if (o.preTrusted) {
      this.client.trustList.add(this.server.certificate);
      this.server.trustList.add(this.client.certificate);
    }
  }

  get nowMs(): number { return this.ms; }
  get connected(): boolean { return !!this.session?.active; }

  connect(o: { endpoint: EndpointChoice; user: UserKey; endpointUrl?: string }): UaConnectResult {
    this.disconnect();
    const r = this.client.connect(this.server, { endpointUrl: o.endpointUrl, endpoint: o.endpoint, user: USER_IDENTITIES[o.user] });
    this.lastConnect = r;
    this.session = r.session ?? null;
    return r;
  }

  disconnect(): void {
    if (this.session?.active) this.session.close();
    this.session = null;
    this.shown = null;
  }

  /** Browse the children of a node. `byLearner` false = the client refreshing its own tree. */
  browse(nodeId: string, byLearner = true): UaReferenceDescription[] {
    if (!this.session?.active) return [];
    const r = this.session.browse(nodeId);
    if (r.status === 'Good' && byLearner) this.browsed.add(nodeId);
    return r.references;
  }

  /** Read every attribute of a node: what an attribute pane shows after a click on the node. */
  readAttributes(nodeId: string): { status: UaStatusCode; rows: UaAttributeRow[] } | null {
    if (!this.session?.active) { this.shown = null; return null; }
    const r = this.session.readAttributes(nodeId);
    this.shown = { nodeId, status: r.status, rows: r.rows };
    return r;
  }

  /** Write the Value of a node; null when there is no session. */
  write(nodeId: string, value: UaValue): UaStatusCode | null {
    const s = this.session;
    if (!s?.active) return null;
    const before = this.server.line.setSpeed;
    const status = s.write(nodeId, value);
    if (nodeId === N.SetSpeed) {
      if (status === 'BadUserAccessDenied' && s.role === 'observer') this.deniedAsObserver = true;
      if (status === 'Good' && this.setpointBefore === null) this.setpointBefore = before;
    }
    return status;
  }

  /** Call a method of the Filler object; null when there is no session. */
  call(methodId: string): UaStatusCode | null {
    if (!this.session?.active) return null;
    return this.session.call(N.Filler, methodId).status;
  }

  /** Advance the plant and the server by `dtMs`. */
  advance(dtMs: number): void {
    this.ms += dtMs;
    this.server.tick(this.ms);
    const line = this.server.line;
    if (this.setpointBefore !== null && line.state === 'Running'
      && Math.abs(line.setSpeed - this.setpointBefore) >= MIN_SETPOINT_STEP && Math.abs(line.speed - line.setSpeed) < FOLLOW_BAND) this.setpointFollowed = true;
  }

  /** Task "browse-to-node": walked Objects → Line1 → Filler with Browse and has Speed's attributes on screen. */
  get browsedToSpeed(): boolean {
    const s = this.shown;
    if (!s || s.nodeId !== N.Speed || s.status !== 'Good') return false;
    const value = s.rows.find((r) => r.attribute === 'Value');
    const id = s.rows.find((r) => r.attribute === 'NodeId');
    return this.browsed.has('i=85') && this.browsed.has(N.Line1) && this.browsed.has(N.Filler) && id?.text === N.Speed && value?.value.status === 'Good';
  }

  /** Task "connect-secure": an active session over a signed and encrypted channel. */
  get secureSession(): boolean {
    return !!this.session?.active && this.session.endpoint.securityMode === 'SignAndEncrypt';
  }
}

// ---------------------------------------------------------------------- subscription lab
export interface SubSettings {
  /** MonitoredItem: how often the server looks at the value. */
  samplingMs: number;
  /** Subscription: how often the server sends what it has queued. */
  publishingMs: number;
  /** MonitoredItem: absolute deadband in °C; 0 = none. */
  deadband: number;
}

export const SAMPLING_OPTIONS_MS = [100, 250, 1000, 5000, 20000] as const;
export const PUBLISHING_OPTIONS_MS = [250, 1000, 10000] as const;
export const DEADBAND_OPTIONS = [0, 0.1, 0.5, 1, 2] as const;

/** Where the scene starts: fast sampling, no filter — a flood of notifications. */
export const DEFAULT_SETTINGS: SubSettings = { samplingMs: 250, publishingMs: 1000, deadband: 0 };
/** The solution `solve` demonstrates. */
export const MODEL_SETTINGS: SubSettings = { samplingMs: 250, publishingMs: 1000, deadband: 0.5 };

/** Length of the measurement window: one period of the temperature swing of the sample server. */
export const WINDOW_MS = 60_000;
/** Goal: at most this many data-change notifications in the window. */
export const NOTIFY_LIMIT = 20;
/** Goal: what the client shows is never this far (°C) from the true temperature. */
export const ERROR_LIMIT = 1;
/** Queue size of the monitored item (the sample server's maximum): nothing is overwritten between two publishes. */
export const QUEUE_SIZE = 100;
/** Publishing cycles without data after which the server sends a keep-alive. */
export const KEEP_ALIVE_COUNT = 5;
/** Step of the lab: the scan time of the process model behind the server. */
export const SCAN_MS = 100;

export interface SubWindow {
  /** Time measured so far, at most `WINDOW_MS`. */
  measuredMs: number;
  /** A full window has been measured with the present settings. */
  complete: boolean;
  /** Data-change notifications received in the window. */
  notifications: number;
  publishResponses: number;
  keepAlives: number;
  /** Bytes of the publish requests and responses in the window (estimate). */
  bytes: number;
  /** Bytes the same sampling rate would cost with polling (one Read per sampling interval). */
  pollBytes: number;
  /** Largest difference between the true temperature and what the client shows; null before the first notification. */
  maxError: number | null;
}

export interface SubVerdict { ready: boolean; fewEnough: boolean; accurate: boolean; pass: boolean }

interface PublishEvent { tMs: number; keepAlive: boolean; count: number; bytes: number }

export class SubscriptionLab {
  readonly server: FillingLineServer;
  readonly session: UaSession;
  settings: SubSettings = { ...DEFAULT_SETTINGS };
  sub!: UaSubscription;
  item!: UaMonitoredItem;
  /** Value of the latest notification: what a client screen would show right now. */
  shown: number | null = null;
  /** Called for every publish response, after the lab has accounted for it. */
  onPublish: ((m: UaNotificationMessage) => void) | null = null;
  private ms = 0;
  /** Time asked for so far; the part that is not a whole scan yet is carried to the next call. */
  private target = 0;
  private off: (() => void) | null = null;
  /** Time of the first data notification after `apply()`; the measurement starts there. */
  private startMs: number | null = null;
  private events: PublishEvent[] = [];
  private errors: { tMs: number; err: number }[] = [];

  constructor(seed = 7) {
    this.server = createFillingLineServer({ seed });
    const r = new UaClient({ applicationName: 'ENG1 UA Client' }).connect(this.server, { endpoint: { securityMode: 'None', securityPolicy: 'None' } });
    if (!r.session) throw new Error(`subscription lab: connect failed with ${r.status}`);
    this.session = r.session;
    this.apply(this.settings);
  }

  get nowMs(): number { return this.ms; }
  /** The true temperature at the machine (not through OPC UA). */
  get actual(): number { return Number(this.server.getValue(N.Temperature).value); }

  /** Delete the subscription and create a new one with these settings; the measurement starts over. */
  apply(settings: SubSettings): UaStatusCode {
    this.off?.();
    if (this.sub) this.sub.delete();
    this.settings = { ...settings };
    this.sub = this.session.createSubscription({ publishingIntervalMs: settings.publishingMs, keepAliveCount: KEEP_ALIVE_COUNT });
    this.item = this.sub.createMonitoredItem(N.Temperature, {
      samplingIntervalMs: settings.samplingMs, queueSize: QUEUE_SIZE,
      deadband: settings.deadband > 0 ? { type: 'absolute', value: settings.deadband } : undefined,
    });
    this.shown = null;
    this.startMs = null;
    this.events = [];
    this.errors = [];
    this.off = this.sub.onNotification((m) => this.receive(m));
    return this.item.status === 'Good' ? this.sub.status : this.item.status;
  }

  private receive(m: UaNotificationMessage): void {
    for (const n of m.notifications) if (typeof n.value.value === 'number') this.shown = n.value.value;
    if (this.startMs === null && m.notifications.length) this.startMs = m.publishTimeMs;
    if (this.startMs !== null) this.events.push({ tMs: m.publishTimeMs, keepAlive: m.keepAlive, count: m.notifications.length, bytes: this.sub.stats.bytes });
    this.onPublish?.(m);
  }

  /** Advance by `dtMs` in scan-sized steps, comparing the client's view with the truth after each. */
  advance(dtMs: number, onStep?: (tMs: number, actual: number, shown: number | null) => void): void {
    this.target += dtMs;
    while (this.ms + SCAN_MS <= this.target + 1e-6) {
      this.ms += SCAN_MS;
      this.server.tick(this.ms);
      const actual = this.actual;
      if (this.startMs !== null && this.shown !== null) this.errors.push({ tMs: this.ms, err: Math.abs(actual - this.shown) });
      onStep?.(this.ms, actual, this.shown);
    }
    const from = this.ms - WINDOW_MS;
    while (this.events.length > 1 && this.events[1].tMs <= from) this.events.shift();
    while (this.errors.length && this.errors[0].tMs <= from) this.errors.shift();
  }

  /** What happened in the last `WINDOW_MS` (or since the measurement started, if that is shorter). */
  window(): SubWindow {
    const from = this.ms - WINDOW_MS;
    const measuredMs = this.startMs === null ? 0 : Math.min(WINDOW_MS, this.ms - this.startMs);
    const inWindow = this.events.filter((e) => e.tMs > from);
    // Bytes are cumulative per event: the difference to the last event before the window.
    const before = this.events.find((e) => e.tMs <= from);
    const lastBytes = this.events.length ? this.events[this.events.length - 1].bytes : 0;
    const firstBytes = before ? before.bytes : 0;
    const poll = estimateReadBytes(this.session.endpoint.securityMode, [N.Temperature]).total;
    return {
      measuredMs,
      complete: measuredMs >= WINDOW_MS,
      notifications: inWindow.reduce((n, e) => n + e.count, 0),
      publishResponses: inWindow.length,
      keepAlives: inWindow.filter((e) => e.keepAlive).length,
      bytes: lastBytes - firstBytes,
      pollBytes: Math.round(measuredMs / this.item.samplingIntervalMs) * poll,
      maxError: this.errors.length ? this.errors.reduce((m, e) => Math.max(m, e.err), 0) : null,
    };
  }

  /** Task "tune-subscription": over a full window, few notifications and still an accurate picture. */
  verdict(w: SubWindow = this.window()): SubVerdict {
    const fewEnough = w.notifications <= NOTIFY_LIMIT;
    const accurate = w.maxError !== null && w.maxError < ERROR_LIMIT;
    return { ready: w.complete, fewEnough, accurate, pass: w.complete && fewEnough && accurate };
  }
}

// ------------------------------------------------------------------ information models
export interface ModelMachine {
  id: 'A' | 'B';
  server: UaServer;
  session: UaSession;
}

/** The browse path a generic program uses when both machines follow the shared model. */
export const COMMON_SPEED_PATH = '/Objects/2:FillingMachine/2:ProductionRate';
/** The browse path of machine A's own model (the program was first written for machine A). */
export const VENDOR_A_SPEED_PATH = '/Objects/2:Line1/2:Filler/2:Speed';

/**
 * Two filling machines from different makers. With `common` false each one exposes its own
 * model: other names, another structure, another unit, a state as text or as a number. With
 * `common` true both expose the same (made-up) "filling machine" model in the same namespace.
 */
export function createModelPair(common: boolean): ModelMachine[] {
  const open = (id: 'A' | 'B', host: string, build: (server: UaServer) => void): ModelMachine => {
    const server = new UaServer({
      applicationName: `Filler ${id}`, endpointUrl: `opc.tcp://${host}:4840`,
      endpoints: [{ securityMode: 'None', securityPolicy: 'None', userTokens: ['Anonymous'] }],
    });
    build(server);
    const r = new UaClient({ applicationName: 'Generic program' }).connect(server, { endpoint: { securityMode: 'None', securityPolicy: 'None' } });
    if (!r.session) throw new Error(`model pair: connect failed with ${r.status}`);
    return { id, server, session: r.session };
  };
  const shared = (rate: number, state: string, count: number) => (server: UaServer): void => {
    const ns = server.space.registerNamespace('urn:example:companion:filling-machine');
    const m = server.space.addObject('i=85', { browseName: 'FillingMachine', ns });
    server.space.addVariable(m.nodeId, { browseName: 'ProductionRate', dataType: 'Double', value: rate, engineeringUnits: 'bottles/min' });
    server.space.addVariable(m.nodeId, { browseName: 'MachineState', dataType: 'String', value: state });
    server.space.addVariable(m.nodeId, { browseName: 'ProducedCount', dataType: 'UInt32', value: count });
  };
  if (common) return [open('A', '192.168.10.10', shared(120.3, 'Running', 1843)), open('B', '192.168.10.11', shared(118, 'Running', 960))];
  return [
    open('A', '192.168.10.10', (server) => {
      const ns = server.space.registerNamespace('urn:example:vendor-a:line');
      const line = server.space.addFolder('i=85', { browseName: 'Line1', ns });
      const filler = server.space.addObject(line.nodeId, { browseName: 'Filler' });
      server.space.addVariable(filler.nodeId, { browseName: 'Speed', dataType: 'Double', value: 120.3, engineeringUnits: 'bottles/min' });
      server.space.addVariable(filler.nodeId, { browseName: 'State', dataType: 'String', value: 'Running' });
      server.space.addVariable(filler.nodeId, { browseName: 'Count', dataType: 'UInt32', value: 1843 });
    }),
    open('B', '192.168.10.11', (server) => {
      const ns = server.space.registerNamespace('urn:example:vendor-b:plc');
      const plc = server.space.addFolder('i=85', { browseName: 'PLC', ns });
      const db = server.space.addObject(plc.nodeId, { browseName: 'DB_Filler' });
      server.space.addVariable(db.nodeId, { browseName: 'rSpdAct', dataType: 'Float', value: 7080, engineeringUnits: 'bottles/h' });
      server.space.addVariable(db.nodeId, { browseName: 'iStatus', dataType: 'Int16', value: 3 });
      server.space.addVariable(db.nodeId, { browseName: 'diCounter', dataType: 'Int32', value: 960 });
    }),
  ];
}

export interface PathRead {
  status: UaStatusCode;
  /** NodeId the path resolved to. */
  nodeId?: string;
  /** Value with unit, as an attribute pane shows it. */
  text?: string;
  /** The path element that does not exist on this machine. */
  failedElement?: string;
}

/** What a generic program does: resolve a browse path, then read the value it leads to. */
export function readByPath(session: UaSession, path: string): PathRead {
  const t = session.translateBrowsePath(path);
  if (t.status !== 'Good' || !t.nodeId) return { status: t.status, failedElement: t.failedElement };
  const value = session.readAttributes(t.nodeId).rows.find((r) => r.attribute === 'Value');
  return { status: value?.value.status ?? 'BadAttributeIdInvalid', nodeId: t.nodeId, text: value?.text };
}
