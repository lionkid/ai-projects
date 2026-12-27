import { describe, expect, it } from 'vitest';
import {
  COMMON_SPEED_PATH, DEFAULT_SETTINGS, MODEL_SETTINGS, N, SubscriptionLab, UaBench, VENDOR_A_SPEED_PATH, createModelPair, parseEndpointKey, readByPath, type SubSettings,
} from './logic';

const NONE = parseEndpointKey('None|None');
const SECURE = parseEndpointKey('SignAndEncrypt|Basic256Sha256');
const SIGN = parseEndpointKey('Sign|Basic256Sha256');

describe('UaBench: browse, write', () => {
  it('counts Speed only after browsing the path to it', () => {
    const b = new UaBench({ preTrusted: true });
    expect(b.connect({ endpoint: NONE, user: 'anonymous' }).status).toBe('Good');
    b.readAttributes(N.Speed);
    expect(b.browsedToSpeed).toBe(false);
    b.browse('i=85'); b.browse(N.Line1); b.browse(N.Filler, false);
    expect(b.browsedToSpeed).toBe(false);
    b.browse(N.Filler);
    expect(b.browsedToSpeed).toBe(true);
    b.readAttributes(N.Count);
    expect(b.browsedToSpeed).toBe(false);
  });

  it('refuses an anonymous write to SetSpeed, and only that counts as denied', () => {
    const b = new UaBench({ preTrusted: true });
    expect(b.write(N.SetSpeed, 150)).toBeNull();
    b.connect({ endpoint: NONE, user: 'anonymous' });
    expect(b.write(N.Speed, 150)).toBe('BadNotWritable');
    expect(b.deniedAsObserver).toBe(false);
    expect(b.write(N.SetSpeed, 150)).toBe('BadUserAccessDenied');
    expect(b.deniedAsObserver).toBe(true);
    b.advance(20_000);
    expect(b.setpointFollowed).toBe(false);
  });

  it('operator needs a secured endpoint; then the machine follows the setpoint', () => {
    const b = new UaBench({ preTrusted: true });
    expect(b.connect({ endpoint: NONE, user: 'operator' }).status).toBe('BadIdentityTokenRejected');
    expect(b.connect({ endpoint: SECURE, user: 'operator' }).status).toBe('Good');
    expect(b.write(N.SetSpeed, 999)).toBe('BadOutOfRange');
    expect(b.write(N.SetSpeed, b.server.line.setSpeed)).toBe('Good');
    for (let i = 0; i < 300; i++) b.advance(100);
    expect(b.setpointFollowed).toBe(false); // same value: nothing followed anything
    expect(b.write(N.SetSpeed, 150)).toBe('Good');
    b.advance(100);
    expect(b.setpointFollowed).toBe(false);
    for (let i = 0; i < 600; i++) b.advance(100);
    expect(b.setpointFollowed).toBe(true);
  });
});

describe('UaBench: secure connection', () => {
  it('needs trust on both sides, client first', () => {
    const b = new UaBench({ secureOnly: true });
    expect(b.server.endpoints.some((e) => e.securityMode === 'None')).toBe(false);
    const go = () => b.connect({ endpoint: SECURE, user: 'operator' }).status;
    expect(go()).toBe('BadCertificateUntrusted');
    b.client.trustList.trust(b.server.certificate.thumbprint);
    expect(go()).toBe('BadSecurityChecksFailed');
    expect(b.server.trustList.isRejected(b.client.certificate.thumbprint)).toBe(true);
    expect(b.secureSession).toBe(false);
    b.server.trustList.trust(b.client.certificate.thumbprint);
    expect(b.connect({ endpoint: SECURE, user: 'anonymous' }).status).toBe('BadIdentityTokenRejected');
    expect(b.connect({ endpoint: SIGN, user: 'operator' }).status).toBe('Good');
    expect(b.secureSession).toBe(false);
    expect(go()).toBe('Good');
    expect(b.secureSession).toBe(true);
  });
});

describe('SubscriptionLab', () => {
  const run = (s: SubSettings) => {
    const lab = new SubscriptionLab();
    lab.apply(s);
    lab.advance(80_000);
    return { w: lab.window(), v: lab.verdict() };
  };
  it('starts with a flood and is solved by a deadband between noise and signal', () => {
    expect(run(DEFAULT_SETTINGS).v).toMatchObject({ ready: true, fewEnough: false, accurate: true, pass: false });
    const { w, v } = run(MODEL_SETTINGS);
    expect(v.pass).toBe(true);
    expect(w.keepAlives).toBeGreaterThan(0);
    expect(w.bytes).toBeLessThan(w.pollBytes);
  });
  it('rejects settings that hide the change', () => {
    for (const s of [{ ...MODEL_SETTINGS, deadband: 2 }, { ...MODEL_SETTINGS, publishingMs: 10_000 }, { samplingMs: 20_000, publishingMs: 1000, deadband: 0 }]) {
      expect(run(s).v).toMatchObject({ fewEnough: true, accurate: false, pass: false });
    }
  });
  it('does not pass before a full window has been measured', () => {
    const lab = new SubscriptionLab();
    lab.apply(MODEL_SETTINGS);
    lab.advance(30_000);
    expect(lab.verdict().pass).toBe(false);
  });
});

describe('information models', () => {
  it('a path written for machine A fails on B; the shared model works on both', () => {
    const [a, b] = createModelPair(false);
    expect(readByPath(a.session, VENDOR_A_SPEED_PATH).status).toBe('Good');
    expect(readByPath(b.session, VENDOR_A_SPEED_PATH)).toMatchObject({ status: 'BadNoMatch' });
    for (const m of createModelPair(true)) expect(readByPath(m.session, COMMON_SPEED_PATH).status).toBe('Good');
  });
});
