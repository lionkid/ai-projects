/** The examples of README.md, executed: if one of these fails, the README is wrong. */
import { describe, expect, it } from 'vitest';
import {
  FILLING_LINE_NODES as N, UaClient, UaServer, createFillingLineServer, estimateReadBytes, formatStatus, nodeId, parseNodeId,
  type UaNotificationMessage,
} from './index';

const secure = { securityMode: 'SignAndEncrypt', securityPolicy: 'Basic256Sha256' } as const;
const operator = { type: 'UserName', name: 'operator', password: 'op123' } as const;

describe('README examples', () => {
  it('quick start: endpoints, mutual trust, session', () => {
    const server = createFillingLineServer({ seed: 7 });
    const client = new UaClient({ applicationName: 'Lab Client' });
    expect(server.endpointUrl).toBe('opc.tcp://192.168.10.20:4840');
    expect(client.getEndpoints(server).endpoints.map((e) => `${e.securityMode}/${e.securityPolicy}/${e.userTokens.join('+')}`)).toEqual([
      'None/None/Anonymous', 'Sign/Basic256Sha256/UserName', 'SignAndEncrypt/Basic256Sha256/UserName', 'SignAndEncrypt/Aes256_Sha256_RsaPss/UserName',
    ]);

    // 1. The client does not know the server's certificate.
    const r1 = client.connect(server, { endpoint: secure, user: operator });
    expect([r1.status, r1.failedAt]).toEqual(['BadCertificateUntrusted', 'OpenSecureChannel']);
    expect(r1.steps.map((s) => s.outcome)).toEqual(['ok', 'failed', 'skipped', 'skipped']);

    // 2. The client trusts the server, but the server does not know the client.
    const r2 = client.connect(server, { endpoint: secure, user: operator, trustServerCertificate: true });
    expect([r2.status, r2.failedAt]).toEqual(['BadSecurityChecksFailed', 'OpenSecureChannel']);
    expect(server.trustList.rejected.map((c) => c.subject)).toEqual(['Lab Client']);
    expect(server.log[server.log.length - 1]).toMatchObject({ service: 'OpenSecureChannel', status: 'BadSecurityChecksFailed', serverReason: 'BadCertificateUntrusted' });

    // 3. The administrator moves the certificate from rejected to trusted.
    expect(server.trustList.trust(client.certificate.thumbprint)).toBe(true);
    const r3 = client.connect(server, { endpoint: secure, user: operator });
    expect(r3.status).toBe('Good');
    const session = r3.session!;
    expect([session.user, session.role, session.sessionId]).toEqual(['operator', 'operator', 'ns=1;i=1']);

    expect(session.browse('i=85').references.map((r) => [r.displayName, r.nodeId, r.nodeClass, r.browseName])).toEqual([
      ['Server', 'i=2253', 'Object', 'Server'], ['Line1', 'ns=2;s=Line1', 'Object', '2:Line1'],
    ]);
    expect(session.read(N.Speed)).toEqual({ value: 120, status: 'Good', sourceTimestamp: 1736150400000, serverTimestamp: 1736150400000 });
    expect(session.read(N.Speed, 'DataType').value).toBe('i=11');
    expect(session.translateBrowsePath('/Objects/2:Line1/2:Filler/2:Speed')).toMatchObject({ status: 'Good', nodeId: 'ns=2;s=Line1.Filler.Speed' });
    expect(session.translateBrowsePath('/Objects/2:Line1/2:Pump')).toMatchObject({ status: 'BadNoMatch', failedElement: '2:Pump' });

    expect(session.write(N.SetSpeed, 150)).toBe('Good');
    expect(session.write(N.SetSpeed, 999)).toBe('BadOutOfRange');
    expect(session.write(N.SetSpeed, 'fast')).toBe('BadTypeMismatch');
    expect(session.write(N.FillVolume, 500)).toBe('BadUserAccessDenied'); // engineers only
    expect(session.write(N.Speed, 1)).toBe('BadNotWritable');
    expect(session.write('ns=2;s=Nope', 1)).toBe('BadNodeIdUnknown');
    expect(session.write('Line1.Speed', 1)).toBe('BadNodeIdInvalid');
    expect(session.call(N.Filler, N.Stop)).toEqual({ status: 'Good', outputs: [] });
    expect(session.call(N.Filler, N.Speed).status).toBe('BadMethodInvalid');
    expect(formatStatus('BadNodeIdUnknown')).toBe('BadNodeIdUnknown (0x80340000)');
  });

  it('subscription: sampled every 250 ms, reported every second', () => {
    const server = createFillingLineServer({ seed: 7 });
    const session = new UaClient({ applicationName: 'Lab Client' }).connect(server, { endpoint: { securityMode: 'None', securityPolicy: 'None' } }).session!;
    const sub = session.createSubscription({ publishingIntervalMs: 1000 });
    const speed = sub.createMonitoredItem(N.Speed, { samplingIntervalMs: 250, queueSize: 10 });
    sub.createMonitoredItem(N.State, { samplingIntervalMs: 250 });
    expect([sub.status, sub.keepAliveCount, speed.status, speed.queueSize]).toEqual(['Good', 10, 'Good', 10]);
    const got: UaNotificationMessage[] = [];
    sub.onNotification((m) => got.push(m));
    server.tick(3000);
    // 12 samples were taken per item; only values that differ from the last reported one are sent.
    expect(got.map((m) => [m.sequenceNumber, m.publishTimeMs, m.notifications.map((n) => n.value.value)])).toEqual([
      [1, 1000, [120, 120.2, 119.8, 'Running']], // the initial values, then what changed
      [2, 2000, [119.7, 120.4, 119.9, 120.2]],
      [3, 3000, [120.3, 120]],
    ]);
    expect(got[0].notifications[0]).toEqual({ monitoredItemId: 1, nodeId: N.Speed, overflow: false, value: { value: 120, status: 'Good', sourceTimestamp: 1736150400000, serverTimestamp: 1736150400000 } });
    expect(sub.stats).toMatchObject({ publishResponses: 3, keepAlives: 0, valueNotifications: 10 });
    // Polling the same node every 250 ms would have been 12 Read calls of this size:
    expect(estimateReadBytes('None', [N.Speed])).toEqual({ request: 129, response: 86, total: 215 });
    // A sensor failure travels as a status code, not as a fake number.
    server.setSensorFailure(true);
    server.tick(4000);
    expect(session.read(N.Temperature)).toMatchObject({ value: null, status: 'BadSensorFailure' });
  });

  it('every misconfiguration gives the documented status', () => {
    const server = createFillingLineServer({ seed: 7 });
    const client = new UaClient({ applicationName: 'Lab Client' });
    const none = { securityMode: 'None', securityPolicy: 'None' } as const;
    const at = (o: Parameters<UaClient['connect']>[1], s: UaServer | null = server): string => { const r = client.connect(s, o); return `${r.status} @ ${r.failedAt ?? '-'}`; };
    expect(at({ endpointUrl: 'opc.tcp://192.168.10.21:4840' })).toBe('BadTimeout @ GetEndpoints');
    expect(at({ endpointUrl: 'opc.tcp://192.168.10.20:4841' })).toBe('BadConnectionRejected @ GetEndpoints');
    expect(at({ endpointUrl: 'http://192.168.10.20:4840' })).toBe('BadTcpEndpointUrlInvalid @ GetEndpoints');
    expect(at({}, null)).toBe('BadTimeout @ GetEndpoints');
    expect(at({ endpoint: secure, user: operator })).toBe('BadCertificateUntrusted @ OpenSecureChannel');
    expect(at({ endpoint: secure, user: operator, trustServerCertificate: true })).toBe('BadSecurityChecksFailed @ OpenSecureChannel');
    expect(at({ endpoint: { securityMode: 'Sign', securityPolicy: 'Basic256' } })).toBe('BadSecurityPolicyRejected @ OpenSecureChannel');
    expect(at({ endpoint: { securityMode: 'Sign', securityPolicy: 'Aes256_Sha256_RsaPss' }, user: operator })).toBe('BadSecurityModeRejected @ OpenSecureChannel');
    server.trustList.trust(client.certificate.thumbprint);
    expect(at({ endpoint: secure })).toBe('BadIdentityTokenRejected @ ActivateSession'); // Anonymous is not offered on this endpoint
    expect(at({ endpoint: none, user: operator })).toBe('BadIdentityTokenRejected @ ActivateSession'); // UserName is not offered on None
    expect(at({ endpoint: secure, user: { type: 'UserName', name: 'operator', password: 'x' } })).toBe('BadUserAccessDenied @ ActivateSession');
    const ok = client.connect(server, { endpoint: none });
    expect([ok.status, ok.session!.role, ok.session!.write(N.SetSpeed, 100)]).toEqual(['Good', 'observer', 'BadUserAccessDenied']);
    server.stop();
    expect([ok.session!.read(N.Speed).status, at({ endpoint: none })]).toEqual(['BadConnectionClosed', 'BadTimeout @ GetEndpoints']);
    server.start();
    expect([ok.session!.read(N.Speed).status, ok.session!.active]).toEqual(['BadSessionIdInvalid', false]);
  });

  it('subscription mistakes, keep-alive and the sample line', () => {
    const server = createFillingLineServer({ seed: 7 });
    const session = new UaClient({ applicationName: 'Lab Client' }).connect(server, { endpoint: { securityMode: 'None', securityPolicy: 'None' } }).session!;
    const sub = session.createSubscription({ publishingIntervalMs: 1000, keepAliveCount: 3 });
    expect(sub.createMonitoredItem('ns=2;s=Nope').status).toBe('BadNodeIdUnknown');
    expect(sub.createMonitoredItem(N.State, { deadband: { type: 'absolute', value: 1 } }).status).toBe('BadFilterNotAllowed');
    expect(sub.createMonitoredItem(N.Count, { deadband: { type: 'percent', value: 5 } }).status).toBe('BadMonitoredItemFilterUnsupported');
    expect(sub.createMonitoredItem(N.Speed, { deadband: { type: 'absolute', value: -1 } }).status).toBe('BadDeadbandFilterInvalid');
    expect(sub.createMonitoredItem(N.Speed, { deadband: { type: 'percent', value: 120 } }).status).toBe('BadDeadbandFilterInvalid');
    const state = sub.createMonitoredItem(N.State, { samplingIntervalMs: 10, queueSize: 500 });
    expect([state.status, state.samplingIntervalMs, state.queueSize]).toEqual(['Good', 50, 100]); // revised by the server
    const got: UaNotificationMessage[] = [];
    sub.onNotification((m) => got.push(m));
    server.tick(5000);
    // The initial value, then silence: a keep-alive after 3 empty publishing cycles.
    expect(got.map((m) => [m.publishTimeMs, m.keepAlive, m.sequenceNumber])).toEqual([[1000, false, 1], [4000, true, 2]]);
    for (let k = 0; k < 5; k++) session.createSubscription();
    expect(session.createSubscription().status).toBe('BadTooManySubscriptions');

    server.injectFault();
    server.tick(6000);
    expect(session.read(N.State).value).toBe('Fault');
    expect(got[got.length - 1].notifications.map((n) => n.value.value)).toEqual(['Fault']);
    const operator = new UaClient({ applicationName: 'Panel' });
    server.trustList.add(operator.certificate);
    const op = operator.connect(server, { user: { type: 'UserName', name: 'operator', password: 'op123' }, trustServerCertificate: true }).session!;
    expect(op.endpoint.securityPolicy).toBe('Aes256_Sha256_RsaPss'); // the most secure endpoint is the default
    expect(op.call(N.Filler, N.Start).status).toBe('BadInvalidState');
    expect(op.call(N.Filler, N.Reset).status).toBe('Good');
    expect(op.call(N.Filler, N.Start).status).toBe('Good');
    expect(createFillingLineServer({ secureOnly: true }).endpoints.map((e) => e.securityMode)).toEqual(['Sign', 'SignAndEncrypt', 'SignAndEncrypt']);
  });

  it('building a server of your own', () => {
    const server = new UaServer({
      applicationName: 'Mixer OPC UA Server',
      endpointUrl: 'opc.tcp://192.168.10.30:4840',
      endpoints: [{ securityMode: 'None', securityPolicy: 'None', userTokens: ['Anonymous'] }],
      anonymousRole: 'operator',
    });
    const ns = server.space.registerNamespace('urn:acme:mixer');
    const mixer = server.space.addObject('i=85', { browseName: 'Mixer1', ns });
    const level = server.space.addVariable(mixer.nodeId, { browseName: 'Level', dataType: 'Double', value: 42, engineeringUnits: '%', euRange: { low: 0, high: 100 } });
    const setpoint = server.space.addVariable(mixer.nodeId, { browseName: 'Setpoint', dataType: 'Double', value: 50, accessLevel: 'readwrite', writeRange: { min: 0, max: 100 } });
    const reset = server.space.addMethod(mixer.nodeId, { browseName: 'Reset' });
    expect([ns, mixer.nodeId, level.nodeId, reset.nodeId]).toEqual([2, 'ns=2;s=Mixer1', 'ns=2;s=Mixer1.Level', 'ns=2;s=Mixer1.Reset']);
    expect(server.space.namespaceArray).toEqual(['http://opcfoundation.org/UA/', 'urn:Mixer-OPC-UA-Server', 'urn:acme:mixer']);
    let resets = 0;
    server.setMethod(reset.nodeId, () => { resets++; return 'Good'; });
    const written: unknown[] = [];
    server.onWrite((id, value, session) => written.push([id, value, session.role]));

    const session = new UaClient({ applicationName: 'HMI' }).connect(server).session!;
    server.tick(500);
    server.setValue(level.nodeId, 43.5); // the process side updates the value
    expect(session.read(level.nodeId)).toMatchObject({ value: 43.5, status: 'Good', sourceTimestamp: server.epochMs + 500 });
    expect(session.write(setpoint.nodeId, 60)).toBe('Good');
    expect(written).toEqual([['ns=2;s=Mixer1.Setpoint', 60, 'operator']]);
    expect(session.call(mixer.nodeId, reset.nodeId).status).toBe('Good');
    expect(resets).toBe(1);
    expect(parseNodeId('ns=2;s=Mixer1.Level')).toMatchObject({ namespaceIndex: 2, identifier: 'Mixer1.Level' });
    expect([nodeId(3, 1001), nodeId(0, 85)]).toEqual(['ns=3;i=1001', 'i=85']);
  });
});
