/**
 * OPC UA client: discovers a server's endpoints and connects through the four steps every real
 * client goes through: GetEndpoints → OpenSecureChannel → CreateSession → ActivateSession. The
 * result tells which step failed and with which StatusCode.
 */
import type { UaServer, UaCallLogEntry, UaService, UaSession, UaUserIdentity } from './server';
import { createCertificate, TrustList, type UaCertificate, type UaEndpoint, type UaSecurityMode, type UaSecurityPolicy } from './security';
import { describeStatus, type UaStatusCode } from './status';
import { UA_HANDSHAKE } from './traffic';

export type UaConnectService = 'GetEndpoints' | 'OpenSecureChannel' | 'CreateSession' | 'ActivateSession';

export const UA_CONNECT_SERVICES: readonly UaConnectService[] = ['GetEndpoints', 'OpenSecureChannel', 'CreateSession', 'ActivateSession'];

export interface UaConnectStep {
  service: UaConnectService;
  /** `ok`, `failed` (the connection attempt ended here) or `skipped` (never reached). */
  outcome: 'ok' | 'failed' | 'skipped';
  /** StatusCode of the step; absent when skipped. */
  status?: UaStatusCode;
  /** English explanation for developers; use `describeConnectStep()` for learner text. */
  detail: string;
}

export interface UaConnectOptions {
  /**
   * Which endpoint to use. Default: the most secure one the server offers (highest
   * `securityLevel`), which is what most clients propose.
   */
  endpoint?: { securityMode: UaSecurityMode; securityPolicy: UaSecurityPolicy };
  /** Default `{ type: 'Anonymous' }`. */
  user?: UaUserIdentity;
  /**
   * Accept the server's certificate and remember it in the client's trust list: the "Trust
   * server certificate" button of a client's connect dialog. Without it an unknown server
   * certificate ends the attempt with `BadCertificateUntrusted`.
   */
  trustServerCertificate?: boolean;
  /**
   * The URL typed into the client. When given it is checked against the server's `endpointUrl`:
   * another host → `BadTimeout`, the right host but another port → `BadConnectionRejected`,
   * not `opc.tcp://…` → `BadTcpEndpointUrlInvalid`. Default: the server's own URL.
   */
  endpointUrl?: string;
  sessionName?: string;
}

export interface UaConnectResult {
  /** `Good`, or the StatusCode of the step that failed. */
  status: UaStatusCode;
  /** Present when status is Good. */
  session?: UaSession;
  /** Always the four steps in order. */
  steps: UaConnectStep[];
  /** The step that failed. */
  failedAt?: UaConnectService;
  /** The endpoint that was used (when the attempt got that far). */
  endpoint?: UaEndpoint;
}

export interface UaClientOptions {
  applicationName: string;
  /** Default `urn:<applicationName without spaces>`. */
  applicationUri?: string;
  /** Default: a self-signed certificate for this application. */
  certificate?: UaCertificate;
}

const URL_SHAPE = /^opc\.tcp:\/\/([^/:]+)(?::(\d{1,5}))?(\/.*)?$/i;

/** Split `opc.tcp://host:4840/path`; the port defaults to 4840. Null when it is not an opc.tcp URL. */
export function parseEndpointUrl(url: string): { host: string; port: number; path: string } | null {
  const m = URL_SHAPE.exec(url.trim());
  if (!m) return null;
  const port = m[2] === undefined ? 4840 : Number(m[2]);
  if (port < 1 || port > 65535) return null;
  return { host: m[1].toLowerCase(), port, path: m[3] ?? '' };
}

export class UaClient {
  readonly applicationName: string;
  readonly applicationUri: string;
  /** The client's own application-instance certificate; servers must trust it for Sign / SignAndEncrypt. */
  certificate: UaCertificate;
  /** Server certificates this client accepts (`trusted`) and has refused (`rejected`). */
  readonly trustList = new TrustList();
  /** Every service call this client made, including those that never reached a server. */
  readonly log: UaCallLogEntry[] = [];
  private seq = 0;
  private lastTMs = 0;

  constructor(o: UaClientOptions) {
    this.applicationName = o.applicationName;
    this.applicationUri = o.applicationUri ?? `urn:${o.applicationName.replace(/\s+/g, '-')}`;
    this.certificate = o.certificate ?? createCertificate({ subject: o.applicationName, applicationUri: this.applicationUri });
  }

  /** Certificates of the servers this client trusts. */
  get trustedServers(): readonly UaCertificate[] { return this.trustList.trusted; }

  /**
   * GetEndpoints: ask a server what it offers. Works without any security set up, which is why
   * it is the first thing to try when commissioning. `server` null = nothing answers.
   */
  getEndpoints(server: UaServer | null, o: { endpointUrl?: string } = {}): { status: UaStatusCode; endpoints: UaEndpoint[]; detail: string } {
    const url = o.endpointUrl ?? server?.endpointUrl ?? 'opc.tcp://localhost:4840';
    const reach = this.reach(server, url);
    const endpoints = reach.status === 'Good' && server ? server.getEndpoints() : [];
    const requestBytes = UA_HANDSHAKE.getEndpointsRequest(url);
    const responseBytes = endpoints.length ? UA_HANDSHAKE.getEndpointsResponse(endpoints.map((e) => ({ secure: e.securityMode !== 'None', url: e.endpointUrl }))) : 0;
    const detail = reach.status === 'Good' ? `The server offers ${endpoints.length} endpoint(s).` : reach.detail;
    this.record(server, { service: 'GetEndpoints', summary: url, status: reach.status, result: reach.status === 'Good' ? `${endpoints.length} endpoints` : undefined, requestBytes, responseBytes, detail }, reach.status === 'Good');
    return { status: reach.status, endpoints, detail };
  }

  /**
   * Connect and log in. Never throws: read `status`, `failedAt` and `steps`.
   *
   *   const r = client.connect(server, { endpoint: { securityMode: 'SignAndEncrypt', securityPolicy: 'Basic256Sha256' },
   *                                      user: { type: 'UserName', name: 'operator', password: 'op123' } });
   *   if (r.status === 'BadSecurityChecksFailed') server.trustList.trust(client.certificate.thumbprint);   // the administrator's job
   */
  connect(server: UaServer | null, o: UaConnectOptions = {}): UaConnectResult {
    const steps: UaConnectStep[] = [];
    const finish = (status: UaStatusCode, session?: UaSession, endpoint?: UaEndpoint): UaConnectResult => {
      const failedAt = status === 'Good' ? undefined : steps[steps.length - 1].service;
      for (const service of UA_CONNECT_SERVICES.slice(steps.length)) steps.push({ service, outcome: 'skipped', detail: 'Not reached.' });
      return { status, session, steps, failedAt, endpoint };
    };
    const step = (service: UaConnectService, status: UaStatusCode, detail: string): boolean => {
      steps.push({ service, outcome: status === 'Good' ? 'ok' : 'failed', status, detail });
      return status === 'Good';
    };
    const user: UaUserIdentity = o.user ?? { type: 'Anonymous' };

    // 1. GetEndpoints
    const discovery = this.getEndpoints(server, { endpointUrl: o.endpointUrl });
    if (!step('GetEndpoints', discovery.status, discovery.detail) || !server) return finish(discovery.status);

    // 2. OpenSecureChannel
    const wanted = o.endpoint ?? discovery.endpoints.slice().sort((a, b) => b.securityLevel - a.securityLevel)[0] ?? { securityMode: 'None' as const, securityPolicy: 'None' as const };
    const mode = wanted.securityMode;
    const policy = wanted.securityPolicy;
    const secure = mode !== 'None';
    const channelBytes = UA_HANDSHAKE.openSecureChannel(secure);
    const summary = `${mode} / ${policy}`;
    if (secure && !this.trustList.isTrusted(server.certificate.thumbprint)) {
      if (o.trustServerCertificate) {
        this.trustList.add(server.certificate);
      } else {
        // The client checks the server's certificate before it sends anything confidential.
        this.trustList.noteRejected(server.certificate);
        const detail = `The client does not trust the server certificate "${server.certificate.subject}" (${server.certificate.thumbprint.slice(0, 8)}…). Check the thumbprint, then trust it.`;
        this.record(server, { service: 'OpenSecureChannel', summary, status: 'BadCertificateUntrusted', requestBytes: 0, responseBytes: 0, detail }, false);
        step('OpenSecureChannel', 'BadCertificateUntrusted', detail);
        return finish('BadCertificateUntrusted');
      }
    }
    if (secure) {
      const wall = server.epochMs + server.nowMs;
      const cert = server.certificate;
      if (wall < cert.validFrom || wall > cert.validTo) {
        const detail = `The server certificate "${cert.subject}" is ${wall < cert.validFrom ? 'not yet valid' : 'expired'}.`;
        this.record(server, { service: 'OpenSecureChannel', summary, status: 'BadCertificateTimeInvalid', requestBytes: 0, responseBytes: 0, detail }, false);
        step('OpenSecureChannel', 'BadCertificateTimeInvalid', detail);
        return finish('BadCertificateTimeInvalid');
      }
    }
    const channel = server._openSecureChannel(this, mode, policy);
    this.record(server, { service: 'OpenSecureChannel', summary, status: channel.status, requestBytes: channelBytes, responseBytes: channel.status === 'Good' ? channelBytes : 60, detail: channel.detail, serverReason: channel.serverReason });
    if (!step('OpenSecureChannel', channel.status, channel.status === 'BadSecurityChecksFailed'
      ? 'The server refused the secure channel without saying why (it never does, for security). Usually the client certificate is not trusted yet: look in the server\'s rejected list.'
      : channel.detail)) return finish(channel.status);
    const endpoint = discovery.endpoints.find((e) => e.securityMode === mode && e.securityPolicy === policy)!;

    // 3. CreateSession
    const sessionName = o.sessionName ?? `${this.applicationName} session`;
    const created = server._createSession(this, endpoint, sessionName, this.log);
    const endpointBytes = UA_HANDSHAKE.getEndpointsResponse(discovery.endpoints.map((e) => ({ secure: e.securityMode !== 'None', url: e.endpointUrl })));
    this.record(server, {
      service: 'CreateSession', summary: sessionName, status: created.status, result: created.session?.sessionId, sessionId: created.session?.sessionId,
      requestBytes: UA_HANDSHAKE.createSessionRequest(secure, endpoint.endpointUrl), responseBytes: created.status === 'Good' ? UA_HANDSHAKE.createSessionResponse(secure, endpointBytes) : 60, detail: created.detail,
    });
    if (!step('CreateSession', created.status, created.detail) || !created.session) return finish(created.status, undefined, endpoint);

    // 4. ActivateSession
    const activated = server._activateSession(created.session, user);
    this.record(server, {
      service: 'ActivateSession', summary: user.type === 'UserName' ? `UserName: ${user.name}` : user.type, status: activated.status, sessionId: created.session.sessionId,
      requestBytes: UA_HANDSHAKE.activateSessionRequest(secure, user.type), responseBytes: activated.status === 'Good' ? UA_HANDSHAKE.activateSessionResponse() : 60, detail: activated.detail,
    });
    if (!step('ActivateSession', activated.status, activated.detail)) return finish(activated.status, undefined, endpoint);
    return finish('Good', created.session, endpoint);
  }

  /** Can a TCP connection be made with this URL? */
  private reach(server: UaServer | null, url: string): { status: UaStatusCode; detail: string } {
    const typed = parseEndpointUrl(url);
    if (!typed) return { status: 'BadTcpEndpointUrlInvalid', detail: `"${url}" is not an OPC UA TCP endpoint URL; it has to look like opc.tcp://host:4840.` };
    if (!server || !server.running) return { status: 'BadTimeout', detail: `No answer from ${url}: the server is switched off or not reachable over the network.` };
    const real = parseEndpointUrl(server.endpointUrl);
    if (real && typed.host !== real.host) return { status: 'BadTimeout', detail: `No answer from host ${typed.host}. The server listens at ${server.endpointUrl}.` };
    if (real && typed.port !== real.port) return { status: 'BadConnectionRejected', detail: `Host ${typed.host} answers, but nothing listens on TCP port ${typed.port} (the server uses ${real.port}).` };
    return { status: 'Good', detail: 'Reachable.' };
  }

  /** Log on the client and, when the request reached it, on the server. */
  private record(server: UaServer | null, e: { service: UaService; summary: string; status: UaStatusCode; result?: string; sessionId?: string; requestBytes: number; responseBytes: number; detail?: string; serverReason?: UaStatusCode }, reached = !!server): void {
    if (server) this.lastTMs = server.nowMs;
    if (server && reached) {
      this.log.push(server._record({ ...e, client: this.applicationName, reachedServer: true }));
    } else {
      // Entries the server never saw get negative sequence numbers so they cannot clash with the server's.
      this.log.push({ ...e, seq: --this.seq, tMs: this.lastTMs, client: this.applicationName, reachedServer: false });
    }
  }
}

const STEP_PURPOSE: Record<UaConnectService, string> = {
  GetEndpoints: '向 Server 詢問它提供哪些 Endpoint（安全模式、加密演算法、可用的登入方式）。這一步不需要任何安全設定。',
  OpenSecureChannel: '依選定的 Security Mode／Policy 建立安全通道；雙方在這裡互相檢查對方的應用程式憑證。',
  CreateSession: '在安全通道上建立 Session；Server 會檢查自己還有沒有空的 session 名額。',
  ActivateSession: '送出使用者身分（Anonymous／帳號密碼／使用者憑證）啟用 Session；登入後的角色決定能不能寫入。',
};

/** Learner-facing (zh-TW) explanation of one connect step: what the step is for and how it went. */
export function describeConnectStep(step: UaConnectStep): string {
  const purpose = STEP_PURPOSE[step.service];
  if (step.outcome === 'skipped') return `${purpose}（前面的步驟失敗，沒有執行到這裡。）`;
  if (step.outcome === 'ok') return `${purpose} → 成功。`;
  let why = describeStatus(step.status ?? 'Bad');
  if (step.service === 'OpenSecureChannel' && step.status === 'BadCertificateUntrusted') why = 'Client 還不信任這台 Server 的憑證。核對憑證指紋無誤後，在 Client 端按「信任」再連一次。';
  if (step.service === 'ActivateSession' && step.status === 'BadUserAccessDenied') why = '帳號或密碼不正確。';
  return `${purpose} → 失敗：${step.status}。${why}`;
}
