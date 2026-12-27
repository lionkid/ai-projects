/**
 * OPC UA security configuration: endpoints (message security mode + security policy + accepted
 * user tokens), application-instance certificates and trust lists.
 *
 * Nothing is really encrypted here. What is modelled is the part people configure and get wrong:
 * which endpoints exist, who trusts whose certificate, and which user tokens are accepted.
 */

/** How the messages of a secure channel are protected. */
export type UaSecurityMode = 'None' | 'Sign' | 'SignAndEncrypt';

/** Algorithm suite of a secure channel. `None` goes with mode `None` only. */
export type UaSecurityPolicy = 'None' | 'Basic128Rsa15' | 'Basic256' | 'Basic256Sha256' | 'Aes128_Sha256_RsaOaep' | 'Aes256_Sha256_RsaPss';

export const SECURITY_POLICY_URI_PREFIX = 'http://opcfoundation.org/UA/SecurityPolicy#';

/** Policies the OPC Foundation has deprecated (SHA-1, short keys). Still seen on old devices; do not enable them on new ones. */
export const DEPRECATED_SECURITY_POLICIES: readonly UaSecurityPolicy[] = ['Basic128Rsa15', 'Basic256'];

/** Full URI of a policy as it appears in an EndpointDescription. */
export function securityPolicyUri(policy: UaSecurityPolicy): string { return SECURITY_POLICY_URI_PREFIX + policy; }

/** How a user proves who they are when the session is activated. */
export type UaUserTokenType = 'Anonymous' | 'UserName' | 'Certificate';

/** What an administrator configures per endpoint. */
export interface UaEndpointConfig {
  securityMode: UaSecurityMode;
  securityPolicy: UaSecurityPolicy;
  /** User identity tokens accepted on this endpoint. */
  userTokens: UaUserTokenType[];
}

/** An EndpointDescription as GetEndpoints returns it. */
export interface UaEndpoint extends UaEndpointConfig {
  /** `opc.tcp://host:4840` */
  endpointUrl: string;
  /** Relative strength, higher is better; clients use it to propose the most secure endpoint. 0 for None. */
  securityLevel: number;
  /** The server's application-instance certificate. */
  serverCertificate: UaCertificate;
}

export type EndpointIssueCode = 'mode-policy-mismatch' | 'deprecated-policy' | 'no-user-token' | 'anonymous-without-security';

export interface EndpointIssue {
  code: EndpointIssueCode;
  severity: 'error' | 'warning';
  detail: string;
}

/** Review one endpoint configuration the way a commissioning checklist would. */
export function checkEndpointConfig(e: UaEndpointConfig): EndpointIssue[] {
  const issues: EndpointIssue[] = [];
  if ((e.securityMode === 'None') !== (e.securityPolicy === 'None')) {
    issues.push({ code: 'mode-policy-mismatch', severity: 'error', detail: `Mode ${e.securityMode} cannot be combined with policy ${e.securityPolicy}: None goes with None only.` });
  }
  if (DEPRECATED_SECURITY_POLICIES.includes(e.securityPolicy)) {
    issues.push({ code: 'deprecated-policy', severity: 'warning', detail: `${e.securityPolicy} is deprecated; use Basic256Sha256 or an Aes* policy.` });
  }
  if (e.userTokens.length === 0) issues.push({ code: 'no-user-token', severity: 'error', detail: 'No user token type is accepted, so nobody can activate a session.' });
  if (e.securityMode === 'None' && e.userTokens.includes('Anonymous')) {
    issues.push({ code: 'anonymous-without-security', severity: 'warning', detail: 'Anyone on the network can connect without certificate or password. Acceptable on a lab bench only.' });
  }
  return issues;
}

/** Learner-facing (zh-TW) text for an endpoint issue. */
export function describeEndpointIssue(issue: EndpointIssue): string {
  switch (issue.code) {
    case 'mode-policy-mismatch': return 'Security Mode 與 Security Policy 的組合不合法：None 只能配 None，Sign／SignAndEncrypt 一定要選一個加密演算法組合。';
    case 'deprecated-policy': return '這個 Security Policy（Basic128Rsa15／Basic256）已被淘汰，只有為了相容舊設備才會開啟；新系統請用 Basic256Sha256 或 Aes 系列。';
    case 'no-user-token': return '這個 Endpoint 沒有接受任何 user token，沒有人能登入。';
    case 'anonymous-without-security': return '不加密又允許匿名：網路上任何人都能連進來。只適合實驗桌上測試，正式上線前要關掉。';
  }
}

const POLICY_RANK: Record<UaSecurityPolicy, number> = { None: 0, Basic128Rsa15: 1, Basic256: 2, Basic256Sha256: 3, Aes128_Sha256_RsaOaep: 4, Aes256_Sha256_RsaPss: 5 };

/** Ranking used for `securityLevel`: SignAndEncrypt beats Sign, newer policies beat older ones. Vendors choose their own numbers. */
export function securityLevelOf(e: Pick<UaEndpointConfig, 'securityMode' | 'securityPolicy'>): number {
  if (e.securityMode === 'None') return 0;
  return (e.securityMode === 'SignAndEncrypt' ? 100 : 50) + POLICY_RANK[e.securityPolicy];
}

/**
 * An application-instance certificate (X.509 in reality). Every OPC UA client and server has
 * one; it identifies the application, not the person using it.
 */
export interface UaCertificate {
  /** Common name, usually the application name. */
  subject: string;
  /** Application URI; must match the one the application announces. */
  applicationUri: string;
  /** 40 hex digits identifying the certificate (a SHA-1 thumbprint in reality; here a deterministic stand-in hash). */
  thumbprint: string;
  /** Validity period, epoch ms. */
  validFrom: number;
  validTo: number;
}

function fnv(text: string, seed: number): number {
  let h = (0x811c9dc5 ^ seed) >>> 0;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  // extra avalanche so similar inputs give unrelated words
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b) >>> 0; h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35) >>> 0; h ^= h >>> 16;
  return h >>> 0;
}

export interface CertificateOptions {
  subject: string;
  applicationUri: string;
  /** Default 2024-01-01T00:00:00Z. */
  validFrom?: number;
  /** Default 2034-01-01T00:00:00Z. */
  validTo?: number;
  /** Change it to get a different certificate (thumbprint) for the same application, e.g. after renewal. */
  serial?: number;
}

/** Create a self-signed application-instance certificate. Deterministic: same options, same thumbprint. */
export function createCertificate(o: CertificateOptions): UaCertificate {
  const validFrom = o.validFrom ?? Date.UTC(2024, 0, 1);
  const validTo = o.validTo ?? Date.UTC(2034, 0, 1);
  const text = `${o.subject}|${o.applicationUri}|${validFrom}|${validTo}|${o.serial ?? 1}`;
  let thumbprint = '';
  for (let k = 0; k < 5; k++) thumbprint += fnv(text, k * 0x9e3779b1).toString(16).padStart(8, '0');
  return { subject: o.subject, applicationUri: o.applicationUri, thumbprint: thumbprint.toUpperCase(), validFrom, validTo };
}

/** `A1B2…` → `A1:B2:…` shortened to the first `bytes` bytes, as certificate dialogs show it. */
export function formatThumbprint(thumbprint: string, bytes = 20): string {
  return (thumbprint.match(/.{2}/g) ?? []).slice(0, bytes).join(':') + (bytes < 20 ? '…' : '');
}

/**
 * Trust list of an application: the certificates it accepts and the ones it has seen and
 * refused. In a real product these are two folders of certificate files (`trusted/certs` and
 * `rejected/certs`); "trusting a client" means moving its file from one to the other.
 */
export class TrustList {
  trusted: UaCertificate[] = [];
  rejected: UaCertificate[] = [];

  isTrusted(thumbprint: string): boolean { return this.trusted.some((c) => c.thumbprint === thumbprint); }
  isRejected(thumbprint: string): boolean { return this.rejected.some((c) => c.thumbprint === thumbprint); }

  /** Put a certificate straight into the trusted list (e.g. imported from a USB stick). */
  add(cert: UaCertificate): void {
    this.rejected = this.rejected.filter((c) => c.thumbprint !== cert.thumbprint);
    if (!this.isTrusted(cert.thumbprint)) this.trusted.push(cert);
  }

  /** Move a certificate from the rejected list to the trusted list. False when it is not in the rejected list. */
  trust(thumbprint: string): boolean {
    const cert = this.rejected.find((c) => c.thumbprint === thumbprint);
    if (!cert) return this.isTrusted(thumbprint);
    this.add(cert);
    return true;
  }

  /** Move a certificate from the trusted list to the rejected list. False when it is not trusted. */
  reject(thumbprint: string): boolean {
    const cert = this.trusted.find((c) => c.thumbprint === thumbprint);
    if (!cert) return false;
    this.trusted = this.trusted.filter((c) => c.thumbprint !== thumbprint);
    this.noteRejected(cert);
    return true;
  }

  /** Forget a certificate completely. */
  remove(thumbprint: string): void {
    this.trusted = this.trusted.filter((c) => c.thumbprint !== thumbprint);
    this.rejected = this.rejected.filter((c) => c.thumbprint !== thumbprint);
  }

  /** Record a certificate that failed validation (applications do this so an administrator can review it). */
  noteRejected(cert: UaCertificate): void {
    if (!this.isRejected(cert.thumbprint)) this.rejected.push(cert);
  }
}
