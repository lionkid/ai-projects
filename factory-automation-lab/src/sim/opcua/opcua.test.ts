import { describe, expect, it } from 'vitest';
import {
  ATTRIBUTE_IDS, AddressSpace, FILLING_LINE_NODES as N, UA_IDS, UA_STATUS_CODES, UaClient, UaServer, TrustList,
  checkEndpointConfig, createCertificate, createFillingLineServer, createStandardAddressSpace, describeAccessLevel, describeAttribute, describeConnectStep,
  describeEndpointIssue, describeNodeClass, describeReferenceType, describeSecurityMode, describeSecurityPolicy, describeService, describeStatus, describeUserToken,
  estimateReadBytes, formatNodeId, formatStatus, formatThumbprint, formatUaTime, formatUaValue, isBad, isGood, isUncertain, messageBytes, namespaceOf, nodeId, nodeIdBytes,
  normalizeNodeId, parseEndpointUrl, parseNodeId, qualifiedName, securityLevelOf, securityPolicyUri, statusCodeHex, statusSeverity, valueMatchesDataType, variantBytes,
  type UaNotificationMessage, type UaSession, type UaStatusCode,
} from './index';

const SECURE = { securityMode: 'SignAndEncrypt', securityPolicy: 'Basic256Sha256' } as const;
const NONE = { securityMode: 'None', securityPolicy: 'None' } as const;
const LEVEL = 'ns=2;s=Plant.Level';
const NAME = 'ns=2;s=Plant.Name';
const COUNT = 'ns=2;s=Plant.Count';

/** A small server with predictable values: Plant/Level (Double 10, EURange 0–200), Plant/Name (String), Plant/Count (UInt16, writable). */
function plantServer(limits = {}): UaServer {
  const server = new UaServer({
    applicationName: 'Plant Server', endpointUrl: 'opc.tcp://10.0.0.5:4840', limits,
    endpoints: [{ ...NONE, userTokens: ['Anonymous'] }, { ...SECURE, userTokens: ['UserName', 'Certificate'] }],
    users: [{ name: 'op', password: 'pw', role: 'operator' }, { name: 'eng', password: 'pw2', role: 'engineer' }],
  });
  const ns = server.space.registerNamespace('urn:test:plant');
  server.space.addFolder(UA_IDS.ObjectsFolder, { browseName: 'Plant', ns });
  server.space.addVariable('ns=2;s=Plant', { browseName: 'Level', dataType: 'Double', value: 10, euRange: { low: 0, high: 200 }, engineeringUnits: 'mm' });
  server.space.addVariable('ns=2;s=Plant', { browseName: 'Name', dataType: 'String', value: 'tank' });
  server.space.addVariable('ns=2;s=Plant', { browseName: 'Count', dataType: 'UInt16', value: 0, accessLevel: 'readwrite' });
  return server;
}
function anonymous(server: UaServer): UaSession {
  const r = new UaClient({ applicationName: 'Test Client' }).connect(server, { endpoint: NONE });
  expect(r.status).toBe('Good');
  return r.session!;
}
/** Connected over the secure endpoint as the given user, with both certificates trusted. */
function login(server: UaServer, name: string, password: string): UaSession {
  const client = new UaClient({ applicationName: `Client of ${name}` });
  server.trustList.add(client.certificate);
  const r = client.connect(server, { endpoint: SECURE, user: { type: 'UserName', name, password }, trustServerCertificate: true });
  expect(r.status).toBe('Good');
  return r.session!;
}
/** Set Level to each value in turn, one every 100 ms starting at `fromMs + 100`. */
function ramp(server: UaServer, fromMs: number, values: number[]): void {
  values.forEach((v, k) => { server.setValue(LEVEL, v); server.tick(fromMs + 100 * (k + 1)); });
}
const valuesOf = (m: UaNotificationMessage): unknown[] => m.notifications.map((n) => n.value.value);

describe('status codes', () => {
  it('has the numeric values of the standard and derives the severity from the top bits', () => {
    expect(statusCodeHex('Good')).toBe('0x00000000');
    expect(statusCodeHex('BadSecurityChecksFailed')).toBe('0x80130000');
    expect(statusCodeHex('BadCertificateUntrusted')).toBe('0x801A0000');
    expect(statusCodeHex('BadUserAccessDenied')).toBe('0x801F0000');
    expect(statusCodeHex('BadIdentityTokenRejected')).toBe('0x80210000');
    expect(statusCodeHex('BadNodeIdUnknown')).toBe('0x80340000');
    expect(statusCodeHex('BadNotWritable')).toBe('0x803B0000');
    expect(statusCodeHex('BadSecurityPolicyRejected')).toBe('0x80550000');
    expect(statusCodeHex('BadTooManySessions')).toBe('0x80560000');
    expect(statusCodeHex('BadTypeMismatch')).toBe('0x80740000');
    expect(statusCodeHex('BadTimeout')).toBe('0x800A0000');
    expect(statusCodeHex('UncertainLastUsableValue')).toBe('0x40900000');
    expect(formatStatus('BadNodeIdUnknown')).toBe('BadNodeIdUnknown (0x80340000)');
    expect([statusSeverity('Good'), statusSeverity('UncertainSubNormal'), statusSeverity('BadTimeout')]).toEqual(['good', 'uncertain', 'bad']);
    expect([isGood('Good'), isBad('BadNotWritable'), isUncertain('Uncertain'), isGood('Bad')]).toEqual([true, true, true, false]);
  });
  it('explains every code in zh-TW', () => {
    for (const code of Object.keys(UA_STATUS_CODES) as UaStatusCode[]) expect(describeStatus(code).length).toBeGreaterThan(3);
    expect(describeStatus('BadSecurityChecksFailed')).toContain('rejected');
  });
});

describe('NodeId', () => {
  it('parses and formats the string notation', () => {
    expect(parseNodeId('ns=2;s=Line1.Filler.Speed')).toEqual({ namespaceIndex: 2, kind: 'string', identifier: 'Line1.Filler.Speed' });
    expect(parseNodeId('ns=3;i=1001')).toEqual({ namespaceIndex: 3, kind: 'numeric', identifier: 1001 });
    expect(parseNodeId('i=84')).toEqual({ namespaceIndex: 0, kind: 'numeric', identifier: 84 });
    expect(parseNodeId('ns=1;g=09087e75-8e5e-499b-954f-f2a9603db28a')?.kind).toBe('guid');
    expect(parseNodeId('ns=1;b=M/RbKBsRVkePCePcx24oRA==')?.kind).toBe('opaque');
    expect(nodeId(2, 'Line1.Filler.Speed')).toBe('ns=2;s=Line1.Filler.Speed');
    expect(nodeId(3, 1001)).toBe('ns=3;i=1001');
    expect(nodeId(0, 85)).toBe('i=85');
    expect(normalizeNodeId('ns=0;i=85')).toBe('i=85');
    expect(formatNodeId({ namespaceIndex: 0, kind: 'string', identifier: 'x' })).toBe('s=x');
    expect(namespaceOf('ns=2;s=a')).toBe(2);
    expect([UA_IDS.RootFolder, UA_IDS.ObjectsFolder, UA_IDS.TypesFolder, UA_IDS.ViewsFolder, UA_IDS.Server]).toEqual(['i=84', 'i=85', 'i=86', 'i=87', 'i=2253']);
  });
  it('rejects malformed ids', () => {
    for (const bad of ['', 'Line1.Filler.Speed', 'ns=2;Line1', 'ns=2;i=abc', 'ns=2;i=-1', 'ns=2;s=', 'ns=70000;i=1', 'i=4294967296', 'ns=2; s=x', 'ns=1;g=1234', 'x=1']) {
      expect(parseNodeId(bad), bad).toBeNull();
      expect(normalizeNodeId(bad)).toBeNull();
    }
  });
  it('knows the binary sizes', () => {
    expect(nodeIdBytes('i=85')).toBe(2); // two-byte form
    expect(nodeIdBytes('i=2253')).toBe(4); // four-byte form
    expect(nodeIdBytes('ns=2;i=70000')).toBe(7);
    expect(nodeIdBytes('ns=2;s=Line1.Filler.Speed')).toBe(7 + 18);
    expect(nodeIdBytes('ns=1;g=09087e75-8e5e-499b-954f-f2a9603db28a')).toBe(19);
  });
});

describe('address space', () => {
  it('builds the standard skeleton', () => {
    const space = createStandardAddressSpace({ applicationUri: 'urn:x:server' });
    expect(space.namespaceArray).toEqual(['http://opcfoundation.org/UA/', 'urn:x:server']);
    expect(space.browse('i=84').map((r) => [r.nodeId, r.browseName, r.referenceType])).toEqual([['i=85', 'Objects', 'Organizes'], ['i=86', 'Types', 'Organizes'], ['i=87', 'Views', 'Organizes']]);
    expect(space.browse('i=85').map((r) => r.nodeId)).toEqual(['i=2253']);
    expect(space.browse('i=2253').map((r) => [r.browseName, r.referenceType])).toEqual([['ServerArray', 'HasProperty'], ['NamespaceArray', 'HasProperty'], ['ServiceLevel', 'HasProperty'], ['ServerStatus', 'HasComponent']]);
    expect(space.browse('i=2256').map((r) => r.nodeId)).toEqual(['i=2257', 'i=2258', 'i=2259', 'i=2260']);
    expect(space.get('i=2255')?.value).toEqual(['http://opcfoundation.org/UA/', 'urn:x:server']);
    expect(space.browse('i=86').map((r) => r.browseName)).toEqual(['ObjectTypes', 'VariableTypes', 'DataTypes', 'ReferenceTypes']);
    expect(space.browse('i=58').map((r) => [r.browseName, r.referenceType, r.nodeClass])).toEqual([['FolderType', 'HasSubtype', 'ObjectType'], ['ServerType', 'HasSubtype', 'ObjectType']]);
    expect(space.browsePathOf('i=11')).toBe('/Types/DataTypes/BaseDataType/Number/Double');
    expect(space.get('ns=0;i=84')?.browseName).toBe('Root');
  });
  it('adds namespaces, folders, objects, variables and methods with generated or explicit NodeIds', () => {
    const space = createStandardAddressSpace({ applicationUri: 'urn:x:server' });
    expect(space.registerNamespace('urn:x:line')).toBe(2);
    expect(space.registerNamespace('urn:x:line')).toBe(2);
    expect(space.namespaceIndex('urn:x:line')).toBe(2);
    expect(space.get('i=2255')?.value).toEqual(['http://opcfoundation.org/UA/', 'urn:x:server', 'urn:x:line']);
    const line = space.addFolder('i=85', { browseName: 'Line1' });
    expect(line.nodeId).toBe('ns=2;s=Line1');
    const filler = space.addObject(line.nodeId, { browseName: 'Filler' });
    expect(filler.nodeId).toBe('ns=2;s=Line1.Filler');
    const speed = space.addVariable(filler.nodeId, { browseName: 'Speed', dataType: 'Double', value: 1.5 });
    expect(speed).toMatchObject({ nodeId: 'ns=2;s=Line1.Filler.Speed', nodeClass: 'Variable', accessLevel: 'read', status: 'Good', displayName: 'Speed' });
    expect(qualifiedName(speed)).toBe('2:Speed');
    space.addProperty(speed.nodeId, { browseName: 'EURange', dataType: 'String', value: '0..200' });
    space.addMethod(filler.nodeId, { browseName: 'Reset', roles: ['engineer'] });
    expect(space.registerNamespace('urn:x:other')).toBe(3);
    expect(space.addVariable(filler.nodeId, { browseName: 'Raw', dataType: 'Int16', value: 0, nodeId: 'ns=3;i=1001' }).nodeId).toBe('ns=3;i=1001');
    // folder → object is Organizes, object → variable HasComponent, variable → property HasProperty
    expect(space.browse('ns=2;s=Line1').map((r) => r.referenceType)).toEqual(['Organizes']);
    expect(space.browse(filler.nodeId).map((r) => [r.browseName, r.referenceType, r.nodeClass])).toEqual([['2:Speed', 'HasComponent', 'Variable'], ['2:Reset', 'HasComponent', 'Method'], ['3:Raw', 'HasComponent', 'Variable']]);
    expect(space.browse(speed.nodeId).map((r) => r.referenceType)).toEqual(['HasProperty']);
    expect(space.browse(speed.nodeId, { hierarchicalOnly: false }).map((r) => r.nodeId)).toEqual(['i=63', 'ns=2;s=Line1.Filler.Speed.EURange']);
    expect(space.browse(speed.nodeId, { direction: 'inverse' })).toMatchObject([{ nodeId: 'ns=2;s=Line1.Filler', isForward: false, referenceType: 'HasComponent' }]);
    expect(space.parentOf(speed.nodeId)?.nodeId).toBe('ns=2;s=Line1.Filler');
    expect(space.browsePathOf(speed.nodeId)).toBe('/Objects/2:Line1/2:Filler/2:Speed');
  });
  it('refuses programming errors and can remove nodes', () => {
    const space = new AddressSpace();
    space.add({ nodeId: 'i=84', browseName: 'Root', displayName: 'Root', nodeClass: 'Object' });
    expect(() => space.add({ nodeId: 'i=84', browseName: 'Again', displayName: 'Again', nodeClass: 'Object' })).toThrow(/already exists/);
    expect(() => space.add({ nodeId: 'nonsense', browseName: 'x', displayName: 'x', nodeClass: 'Object' })).toThrow(/Malformed/);
    expect(() => space.add({ nodeId: 'ns=5;s=x', browseName: 'x', displayName: 'x', nodeClass: 'Object' })).toThrow(/namespace/);
    expect(() => space.addFolder('i=999', { browseName: 'x' })).toThrow(/does not exist/);
    space.add({ nodeId: 'i=85', browseName: 'Objects', displayName: 'Objects', nodeClass: 'Object' }, { nodeId: 'i=84', reference: 'Organizes' });
    expect(space.size).toBe(2);
    expect(space.remove('i=85')).toBe(true);
    expect(space.remove('i=85')).toBe(false);
    expect(space.browse('i=84')).toEqual([]);
    expect(space.browse('i=12345')).toEqual([]);
  });
  it('resolves browse paths; a name without prefix is in namespace 0', () => {
    const space = createFillingLineServer().space;
    expect(space.resolvePath('/Objects/2:Line1/2:Filler/2:Speed')).toEqual({ status: 'Good', nodeId: N.Speed, matched: ['i=84', 'i=85', N.Line1, N.Filler, N.Speed] });
    expect(space.resolvePath('2:Filler/2:Count', N.Line1).nodeId).toBe(N.Count);
    expect(space.resolvePath('Objects/Server/ServerStatus/CurrentTime').nodeId).toBe('i=2258');
    expect(space.resolvePath('/Objects/Line1/Filler/Speed')).toEqual({ status: 'BadNoMatch', matched: ['i=84', 'i=85'], failedElement: 'Line1' });
    expect(space.resolvePath('/Objects/2:Line1/2:Filler/2:speed').status).toBe('BadNoMatch'); // case-sensitive
    expect(space.resolvePath('').status).toBe('BadNothingToDo');
    expect(space.resolvePath('/Objects//2:Line1').status).toBe('BadBrowseNameInvalid');
    expect(space.resolvePath('/Objects', 'i=4242').status).toBe('BadNodeIdUnknown');
  });
  it('checks values against data types without converting', () => {
    const cases: [Parameters<typeof valueMatchesDataType>[0], unknown, boolean][] = [
      ['Double', 1.5, true], ['Double', '1.5', false], ['Float', 3, true], ['Boolean', true, true], ['Boolean', 1, false], ['String', 'x', true], ['String', 5, false],
      ['Int16', 32767, true], ['Int16', 32768, false], ['Int16', -32768, true], ['Int16', 1.5, false], ['UInt16', 65535, true], ['UInt16', 70000, false], ['UInt16', -1, false],
      ['Byte', 255, true], ['Byte', 256, false], ['SByte', -128, true], ['Int32', 2147483647, true], ['Int32', 2147483648, false], ['UInt32', 4294967295, true], ['UInt32', 4294967296, false],
      ['DateTime', '2025-01-06T08:00:00.000Z', true], ['DateTime', 'yesterday', false], ['Double', null, false], ['Structure', 1, false],
    ];
    for (const [type, value, ok] of cases) expect(valueMatchesDataType(type, value as never), `${type} ${String(value)}`).toBe(ok);
    expect([variantBytes('Boolean', true), variantBytes('Int16', 1), variantBytes('Float', 1), variantBytes('Double', 1), variantBytes('String', 'abc'), variantBytes('Double', null), variantBytes('String', ['ab', 'c'])]).toEqual([2, 3, 5, 9, 8, 1, 16]);
  });
});

describe('security configuration', () => {
  it('creates deterministic certificates and manages a trust list', () => {
    const a = createCertificate({ subject: 'Client A', applicationUri: 'urn:a' });
    const again = createCertificate({ subject: 'Client A', applicationUri: 'urn:a' });
    const b = createCertificate({ subject: 'Client B', applicationUri: 'urn:b' });
    const renewed = createCertificate({ subject: 'Client A', applicationUri: 'urn:a', serial: 2 });
    expect(a.thumbprint).toMatch(/^[0-9A-F]{40}$/);
    expect(a.thumbprint).toBe(again.thumbprint);
    expect(new Set([a.thumbprint, b.thumbprint, renewed.thumbprint]).size).toBe(3);
    expect(a.validFrom).toBe(Date.UTC(2024, 0, 1));
    expect(formatThumbprint('A1B2C3D4E5', 3)).toBe('A1:B2:C3…');
    const list = new TrustList();
    expect(list.trust(a.thumbprint)).toBe(false); // never seen
    list.noteRejected(a);
    list.noteRejected(a);
    expect(list.rejected).toHaveLength(1);
    expect(list.isRejected(a.thumbprint)).toBe(true);
    expect(list.trust(a.thumbprint)).toBe(true);
    expect([list.trusted.length, list.rejected.length, list.isTrusted(a.thumbprint)]).toEqual([1, 0, true]);
    expect(list.trust(a.thumbprint)).toBe(true); // already trusted
    expect(list.reject(a.thumbprint)).toBe(true);
    expect([list.trusted.length, list.rejected.length]).toEqual([0, 1]);
    expect(list.reject(b.thumbprint)).toBe(false);
    list.add(b);
    list.remove(a.thumbprint);
    expect([list.trusted.map((c) => c.subject), list.rejected]).toEqual([['Client B'], []]);
  });
  it('reviews endpoint configurations', () => {
    expect(checkEndpointConfig({ ...SECURE, userTokens: ['UserName'] })).toEqual([]);
    expect(checkEndpointConfig({ ...NONE, userTokens: ['Anonymous'] }).map((i) => [i.code, i.severity])).toEqual([['anonymous-without-security', 'warning']]);
    expect(checkEndpointConfig({ securityMode: 'Sign', securityPolicy: 'None', userTokens: [] }).map((i) => i.code)).toEqual(['mode-policy-mismatch', 'no-user-token']);
    expect(checkEndpointConfig({ securityMode: 'None', securityPolicy: 'Basic256Sha256', userTokens: ['UserName'] }).map((i) => i.code)).toEqual(['mode-policy-mismatch']);
    const deprecated = checkEndpointConfig({ securityMode: 'Sign', securityPolicy: 'Basic128Rsa15', userTokens: ['UserName'] });
    expect(deprecated.map((i) => i.code)).toEqual(['deprecated-policy']);
    expect(describeEndpointIssue(deprecated[0])).toContain('淘汰');
    expect(securityPolicyUri('Basic256Sha256')).toBe('http://opcfoundation.org/UA/SecurityPolicy#Basic256Sha256');
    expect(securityLevelOf(NONE)).toBe(0);
    expect(securityLevelOf({ securityMode: 'Sign', securityPolicy: 'Aes256_Sha256_RsaPss' })).toBeLessThan(securityLevelOf(SECURE));
    expect(securityLevelOf(SECURE)).toBeLessThan(securityLevelOf({ securityMode: 'SignAndEncrypt', securityPolicy: 'Aes256_Sha256_RsaPss' }));
  });
  it('parses endpoint URLs; the port defaults to 4840', () => {
    expect(parseEndpointUrl('opc.tcp://192.168.0.10:4840')).toEqual({ host: '192.168.0.10', port: 4840, path: '' });
    expect(parseEndpointUrl('opc.tcp://PLC-1/server')).toEqual({ host: 'plc-1', port: 4840, path: '/server' });
    expect(parseEndpointUrl('http://192.168.0.10:4840')).toBeNull();
    expect(parseEndpointUrl('opc.tcp://host:99999')).toBeNull();
    expect(parseEndpointUrl('192.168.0.10')).toBeNull();
  });
});

describe('connecting: GetEndpoints → OpenSecureChannel → CreateSession → ActivateSession', () => {
  it('lists the endpoints with URL, security level and server certificate', () => {
    const server = createFillingLineServer();
    const r = new UaClient({ applicationName: 'UA Browser' }).getEndpoints(server);
    expect(r.status).toBe('Good');
    expect(r.endpoints.map((e) => [e.securityMode, e.securityPolicy, e.userTokens.join()])).toEqual([
      ['None', 'None', 'Anonymous'], ['Sign', 'Basic256Sha256', 'UserName'], ['SignAndEncrypt', 'Basic256Sha256', 'UserName'], ['SignAndEncrypt', 'Aes256_Sha256_RsaPss', 'UserName'],
    ]);
    expect(r.endpoints[0]).toMatchObject({ endpointUrl: 'opc.tcp://192.168.10.20:4840', securityLevel: 0, serverCertificate: server.certificate });
  });
  it('connects anonymously over the None endpoint as an observer', () => {
    const server = createFillingLineServer();
    const client = new UaClient({ applicationName: 'UA Browser' });
    const r = client.connect(server, { endpoint: NONE });
    expect(r.status).toBe('Good');
    expect(r.failedAt).toBeUndefined();
    expect(r.steps.map((s) => [s.service, s.outcome, s.status])).toEqual([['GetEndpoints', 'ok', 'Good'], ['OpenSecureChannel', 'ok', 'Good'], ['CreateSession', 'ok', 'Good'], ['ActivateSession', 'ok', 'Good']]);
    expect(r.session).toMatchObject({ user: null, role: 'observer', active: true, sessionId: 'ns=1;i=1' });
    expect(r.endpoint?.securityMode).toBe('None');
    expect(server.sessions).toMatchObject([{ clientName: 'UA Browser', user: null, role: 'observer', securityMode: 'None', subscriptions: 0 }]);
    expect(server.trustList.rejected).toEqual([]); // no certificate check without security
    expect(client.log.map((e) => e.service)).toEqual(['GetEndpoints', 'OpenSecureChannel', 'CreateSession', 'ActivateSession']);
    expect(server.log.map((e) => e.seq)).toEqual([1, 2, 3, 4]);
  });
  it('rejects the None policy when the None endpoint is disabled', () => {
    const server = createFillingLineServer({ secureOnly: true });
    const r = new UaClient({ applicationName: 'UA Browser' }).connect(server, { endpoint: NONE });
    expect(r.status).toBe('BadSecurityPolicyRejected');
    expect(r.failedAt).toBe('OpenSecureChannel');
    expect(r.session).toBeUndefined();
    expect(r.steps.map((s) => s.outcome)).toEqual(['ok', 'failed', 'skipped', 'skipped']);
    expect(r.steps[2].status).toBeUndefined();
    expect(server.sessions).toEqual([]);
  });
  it('rejects a mode the policy is not offered with', () => {
    const server = plantServer();
    const r = new UaClient({ applicationName: 'c' }).connect(server, { endpoint: { securityMode: 'Sign', securityPolicy: 'Basic256Sha256' }, trustServerCertificate: true });
    expect([r.status, r.failedAt]).toEqual(['BadSecurityModeRejected', 'OpenSecureChannel']);
    const other = new UaClient({ applicationName: 'c' }).connect(server, { endpoint: { securityMode: 'SignAndEncrypt', securityPolicy: 'Aes128_Sha256_RsaOaep' }, trustServerCertificate: true });
    expect(other.status).toBe('BadSecurityPolicyRejected');
  });
  it('walks through the trust steps: client trusts server, administrator trusts client, then Good', () => {
    const server = createFillingLineServer();
    const client = new UaClient({ applicationName: 'HMI Panel' });
    const user = { type: 'UserName', name: 'operator', password: 'op123' } as const;

    // 1. The client does not know the server's certificate: it stops by itself.
    const first = client.connect(server, { endpoint: SECURE, user });
    expect([first.status, first.failedAt]).toEqual(['BadCertificateUntrusted', 'OpenSecureChannel']);
    expect(client.trustList.rejected).toEqual([server.certificate]);
    expect(server.log.map((e) => e.service)).toEqual(['GetEndpoints']); // the server never saw an OpenSecureChannel
    expect(client.log[1]).toMatchObject({ service: 'OpenSecureChannel', status: 'BadCertificateUntrusted', reachedServer: false });

    // 2. The user accepts the server certificate; now the server turns the unknown client away.
    const second = client.connect(server, { endpoint: SECURE, user, trustServerCertificate: true });
    expect([second.status, second.failedAt]).toEqual(['BadSecurityChecksFailed', 'OpenSecureChannel']);
    expect(client.trustedServers).toEqual([server.certificate]);
    expect(client.trustList.rejected).toEqual([]);
    expect(server.trustList.rejected).toEqual([client.certificate]);
    expect(server.trustList.trusted).toEqual([]);
    // The client is not told why; the server's log knows.
    expect(server.log[server.log.length - 1]).toMatchObject({ service: 'OpenSecureChannel', status: 'BadSecurityChecksFailed', serverReason: 'BadCertificateUntrusted', reachedServer: true });
    expect(second.steps[1].detail).not.toContain('trust list;');
    expect(client.connect(server, { endpoint: SECURE, user }).status).toBe('BadSecurityChecksFailed'); // trying again changes nothing
    expect(server.trustList.rejected).toHaveLength(1);

    // 3. The administrator moves the client certificate from rejected to trusted.
    expect(server.trustList.trust(client.certificate.thumbprint)).toBe(true);
    const third = client.connect(server, { endpoint: SECURE, user });
    expect(third.status).toBe('Good');
    expect(third.session).toMatchObject({ user: 'operator', role: 'operator' });
    expect(third.endpoint).toMatchObject({ securityMode: 'SignAndEncrypt', securityPolicy: 'Basic256Sha256' });
    expect([server.trustList.trusted, server.trustList.rejected]).toEqual([[client.certificate], []]);

    // Removing the trust again locks the client out.
    third.session!.close();
    server.trustList.reject(client.certificate.thumbprint);
    expect(client.connect(server, { endpoint: SECURE, user }).status).toBe('BadSecurityChecksFailed');
  });
  it('checks the user identity when the session is activated', () => {
    const server = createFillingLineServer();
    const client = new UaClient({ applicationName: 'HMI Panel' });
    server.trustList.add(client.certificate);
    const attempt = (endpoint: typeof SECURE | typeof NONE, user?: Parameters<UaClient['connect']>[1] extends infer O ? O extends { user?: infer U } ? U : never : never) =>
      client.connect(server, { endpoint, user, trustServerCertificate: true });
    const wrong = attempt(SECURE, { type: 'UserName', name: 'operator', password: 'guess' });
    expect([wrong.status, wrong.failedAt]).toEqual(['BadUserAccessDenied', 'ActivateSession']);
    expect(wrong.steps.map((s) => s.outcome)).toEqual(['ok', 'ok', 'ok', 'failed']);
    expect(server.sessions).toEqual([]); // the half-open session was closed again
    expect(attempt(SECURE, { type: 'UserName', name: 'nobody', password: 'x' }).status).toBe('BadUserAccessDenied');
    // Anonymous is not offered on the secure endpoints, UserName not on the None endpoint.
    const anon = attempt(SECURE);
    expect([anon.status, anon.failedAt]).toEqual(['BadIdentityTokenRejected', 'ActivateSession']);
    expect(attempt(NONE, { type: 'UserName', name: 'operator', password: 'op123' }).status).toBe('BadIdentityTokenRejected');
    expect(attempt(SECURE, { type: 'UserName', name: 'engineer', password: 'eng123' }).session?.role).toBe('engineer');
    expect(attempt(SECURE, { type: 'UserName', name: 'guest', password: 'guest' }).session?.role).toBe('observer');
  });
  it('accepts a user certificate that is registered for a user', () => {
    const server = plantServer();
    const badge = createCertificate({ subject: 'Badge of Eng', applicationUri: 'urn:user:eng' });
    server.users[1].certificateThumbprint = badge.thumbprint;
    const client = new UaClient({ applicationName: 'c' });
    server.trustList.add(client.certificate);
    const ok = client.connect(server, { endpoint: SECURE, user: { type: 'Certificate', certificate: badge }, trustServerCertificate: true });
    expect(ok.session).toMatchObject({ user: 'eng', role: 'engineer' });
    const other = createCertificate({ subject: 'Someone', applicationUri: 'urn:user:x' });
    expect(client.connect(server, { endpoint: SECURE, user: { type: 'Certificate', certificate: other } }).status).toBe('BadIdentityTokenRejected');
  });
  it('proposes the most secure endpoint by default', () => {
    const server = createFillingLineServer();
    const client = new UaClient({ applicationName: 'c' });
    server.trustList.add(client.certificate);
    const r = client.connect(server, { user: { type: 'UserName', name: 'guest', password: 'guest' }, trustServerCertificate: true });
    expect(r.status).toBe('Good');
    expect(r.endpoint).toMatchObject({ securityMode: 'SignAndEncrypt', securityPolicy: 'Aes256_Sha256_RsaPss' });
  });
  it('limits the number of sessions', () => {
    const server = plantServer({ maxSessions: 1 });
    const first = anonymous(server);
    const r = new UaClient({ applicationName: 'second' }).connect(server, { endpoint: NONE });
    expect([r.status, r.failedAt]).toEqual(['BadTooManySessions', 'CreateSession']);
    expect(r.steps.map((s) => s.outcome)).toEqual(['ok', 'ok', 'failed', 'skipped']);
    expect(first.close()).toBe('Good');
    expect(first.active).toBe(false);
    expect(first.read(LEVEL).status).toBe('BadSessionClosed');
    expect(new UaClient({ applicationName: 'second' }).connect(server, { endpoint: NONE }).status).toBe('Good');
  });
  it('reports an unreachable server as BadTimeout and a wrong port as BadConnectionRejected', () => {
    const client = new UaClient({ applicationName: 'c' });
    const nothing = client.connect(null, { endpointUrl: 'opc.tcp://10.0.0.99:4840' });
    expect([nothing.status, nothing.failedAt]).toEqual(['BadTimeout', 'GetEndpoints']);
    expect(nothing.steps.map((s) => s.outcome)).toEqual(['failed', 'skipped', 'skipped', 'skipped']);
    expect(client.log[0]).toMatchObject({ service: 'GetEndpoints', status: 'BadTimeout', reachedServer: false, responseBytes: 0 });
    const server = plantServer(); // listens at opc.tcp://10.0.0.5:4840
    expect(client.connect(server, { endpoint: NONE, endpointUrl: 'opc.tcp://10.0.0.6:4840' }).status).toBe('BadTimeout');
    expect(client.connect(server, { endpoint: NONE, endpointUrl: 'opc.tcp://10.0.0.5:48400' }).status).toBe('BadConnectionRejected');
    expect(client.connect(server, { endpoint: NONE, endpointUrl: 'http://10.0.0.5:4840' }).status).toBe('BadTcpEndpointUrlInvalid');
    expect(client.connect(server, { endpoint: NONE, endpointUrl: 'opc.tcp://10.0.0.5' }).status).toBe('Good'); // 4840 is the default port
    expect(server.log.filter((e) => e.service === 'GetEndpoints')).toHaveLength(1);
    server.stop();
    expect(client.connect(server, { endpoint: NONE }).status).toBe('BadTimeout');
    expect(client.getEndpoints(server)).toMatchObject({ status: 'BadTimeout', endpoints: [] });
  });
  it('checks certificate validity periods and the application URI', () => {
    const server = plantServer(); // server clock: 2025-01-06
    const expired = new UaClient({ applicationName: 'old', certificate: createCertificate({ subject: 'old', applicationUri: 'urn:old', validFrom: Date.UTC(2015, 0, 1), validTo: Date.UTC(2020, 0, 1) }) });
    server.trustList.add(expired.certificate);
    const r = expired.connect(server, { endpoint: SECURE, user: { type: 'UserName', name: 'op', password: 'pw' }, trustServerCertificate: true });
    expect([r.status, r.failedAt]).toEqual(['BadSecurityChecksFailed', 'OpenSecureChannel']);
    expect(server.log[server.log.length - 1].serverReason).toBe('BadCertificateTimeInvalid');

    // A device whose clock was never set sees every certificate as "not yet valid".
    const future = new UaServer({ applicationName: 'S', certificate: createCertificate({ subject: 'S', applicationUri: 'urn:S', validFrom: Date.UTC(2030, 0, 1), validTo: Date.UTC(2040, 0, 1) }) });
    const client = new UaClient({ applicationName: 'c' });
    future.trustList.add(client.certificate);
    expect(client.connect(future, { trustServerCertificate: true, user: { type: 'UserName', name: 'x', password: 'y' } }).status).toBe('BadCertificateTimeInvalid');

    const mismatch = new UaClient({ applicationName: 'm', applicationUri: 'urn:configured', certificate: createCertificate({ subject: 'm', applicationUri: 'urn:in-certificate' }) });
    server.trustList.add(mismatch.certificate);
    const m = mismatch.connect(server, { endpoint: SECURE, user: { type: 'UserName', name: 'op', password: 'pw' }, trustServerCertificate: true });
    expect([m.status, m.failedAt]).toEqual(['BadCertificateUriInvalid', 'CreateSession']);
  });
  it('loses its sessions when the server restarts', () => {
    const server = plantServer();
    const session = anonymous(server);
    session.createSubscription();
    server.stop();
    expect(session.active).toBe(false);
    expect(session.read(LEVEL)).toMatchObject({ status: 'BadConnectionClosed', value: null });
    expect(session.subscriptions).toHaveLength(0);
    server.start();
    expect(session.read(LEVEL).status).toBe('BadSessionIdInvalid');
    expect(session.browse('i=85').status).toBe('BadSessionIdInvalid');
    expect(server.sessions).toEqual([]);
    expect(anonymous(server).read(LEVEL).status).toBe('Good');
  });
  it('explains the steps in zh-TW', () => {
    const server = createFillingLineServer({ secureOnly: true });
    const r = new UaClient({ applicationName: 'c' }).connect(server, { endpoint: SECURE });
    expect(describeConnectStep(r.steps[0])).toContain('成功');
    expect(describeConnectStep(r.steps[1])).toContain('BadCertificateUntrusted');
    expect(describeConnectStep(r.steps[3])).toContain('沒有執行');
  });
});

describe('browse and read', () => {
  it('browses from Root down to a variable', () => {
    const session = anonymous(createFillingLineServer());
    const names = (id: string): string[] => session.browse(id).references.map((r) => r.browseName);
    expect(names('i=84')).toEqual(['Objects', 'Types', 'Views']);
    expect(session.browse('i=85').references.map((r) => [r.nodeId, r.browseName, r.nodeClass, r.typeDefinition])).toEqual([['i=2253', 'Server', 'Object', 'i=2004'], [N.Line1, '2:Line1', 'Object', 'i=61']]);
    expect(names(N.Line1)).toEqual(['2:Filler', '2:Capper']);
    const filler = session.browse(N.Filler);
    expect(filler.status).toBe('Good');
    expect(filler.references.map((r) => [r.browseName, r.nodeClass])).toEqual([
      ['2:Speed', 'Variable'], ['2:Count', 'Variable'], ['2:State', 'Variable'], ['2:Temperature', 'Variable'], ['2:SetSpeed', 'Variable'], ['2:FillVolume', 'Variable'],
      ['2:Start', 'Method'], ['2:Stop', 'Method'], ['2:Reset', 'Method'],
    ]);
    expect(filler.references.every((r) => r.referenceType === 'HasComponent' && r.isForward)).toBe(true);
    expect(filler.references[0].nodeId).toBe('ns=2;s=Line1.Filler.Speed');
    expect(names(N.Speed)).toEqual([]);
    expect(session.browse('ns=2;s=Line1.Mixer')).toEqual({ status: 'BadNodeIdUnknown', references: [] });
    expect(session.browse('Line1').status).toBe('BadNodeIdInvalid');
    expect(session.read('i=2255').value).toEqual(['http://opcfoundation.org/UA/', 'urn:factory-automation-lab:filling-line:server', 'urn:factory-automation-lab:filling-line']);
  });
  it('translates a browse path to a NodeId', () => {
    const session = anonymous(createFillingLineServer());
    expect(session.translateBrowsePath('/Objects/2:Line1/2:Filler/2:Speed')).toMatchObject({ status: 'Good', nodeId: N.Speed });
    expect(session.translateBrowsePath('2:Capper/2:Torque', N.Line1).nodeId).toBe(N.CapperTorque);
    expect(session.translateBrowsePath('/Objects/Line1/Filler/Speed')).toMatchObject({ status: 'BadNoMatch', failedElement: 'Line1' });
    expect(session.translateBrowsePath('/Objects', 'bogus').status).toBe('BadNodeIdInvalid');
  });
  it('reads the attributes of a variable', () => {
    const server = createFillingLineServer();
    const session = anonymous(server);
    server.tick(250);
    expect(session.read(N.Speed, 'NodeId').value).toBe('ns=2;s=Line1.Filler.Speed');
    expect(session.read(N.Speed, 'NodeClass').value).toBe(2);
    expect(session.read(N.Speed, 'BrowseName').value).toBe('2:Speed');
    expect(session.read(N.Speed, 'DisplayName').value).toBe('Speed');
    expect(session.read(N.Speed, 'Description').value).toBe('Measured speed.');
    expect(session.read(N.Speed, 'DataType').value).toBe('i=11');
    expect(session.read(N.Count, 'DataType').value).toBe('i=7');
    expect(session.read(N.Speed, 'AccessLevel').value).toBe(1);
    expect(session.read(N.SetSpeed, 'AccessLevel').value).toBe(3);
    expect(session.read(N.SetSpeed, 'UserAccessLevel').value).toBe(1); // observer
    expect(describeAccessLevel(3)).toBe('CurrentRead | CurrentWrite');
    expect(describeAccessLevel(1)).toBe('CurrentRead');
    expect(session.read(N.Speed, 'NodeId')).toMatchObject({ status: 'Good', sourceTimestamp: null, serverTimestamp: server.epochMs + 250 });
    expect(session.read(N.Reset, 'Executable').value).toBe(true);
    expect(session.read(N.Reset, 'UserExecutable').value).toBe(false);
    expect(session.read(N.Filler, 'NodeClass').value).toBe(1);
    expect(ATTRIBUTE_IDS).toMatchObject({ NodeId: 1, NodeClass: 2, BrowseName: 3, DisplayName: 4, Value: 13, DataType: 14, AccessLevel: 17, UserAccessLevel: 18 });
    const table = session.readAttributes(N.SetSpeed);
    expect(table.status).toBe('Good');
    expect(table.rows.map((r) => [r.attribute, r.attributeId, r.text])).toEqual([
      ['NodeId', 1, 'ns=2;s=Line1.Filler.SetSpeed'], ['NodeClass', 2, 'Variable'], ['BrowseName', 3, '2:SetSpeed'], ['DisplayName', 4, 'SetSpeed'], ['Description', 5, 'Speed setpoint.'],
      ['Value', 13, '120 bottles/min'], ['DataType', 14, 'Double (i=11)'], ['AccessLevel', 17, 'CurrentRead | CurrentWrite'], ['UserAccessLevel', 18, 'CurrentRead'],
    ]);
    expect(session.readAttributes(N.Filler).rows.map((r) => r.attribute)).toEqual(['NodeId', 'NodeClass', 'BrowseName', 'DisplayName', 'Description']);
    expect(session.readAttributes('ns=2;s=Nope')).toEqual({ status: 'BadNodeIdUnknown', rows: [] });
  });
  it('returns a DataValue: value, StatusCode, source and server timestamp', () => {
    const server = plantServer();
    const session = anonymous(server);
    server.tick(1000);
    server.setValue(LEVEL, 42.5); // changes at t = 1 s
    server.tick(4000);
    expect(session.read(LEVEL)).toEqual({ value: 42.5, status: 'Good', sourceTimestamp: server.epochMs + 1000, serverTimestamp: server.epochMs + 4000 });
    expect(formatUaTime(server.epochMs + 1000)).toBe('2025-01-06T08:00:01.000Z');
    expect(session.read('ns=0;i=2258').value).toBe('2025-01-06T08:00:04.000Z'); // Server.ServerStatus.CurrentTime
    server.setValue(LEVEL, 42.5); // same value: the source timestamp stays
    expect(session.read(LEVEL).sourceTimestamp).toBe(server.epochMs + 1000);
    server.setValue(LEVEL, null, { status: 'BadSensorFailure' });
    expect(session.read(LEVEL)).toMatchObject({ value: null, status: 'BadSensorFailure', sourceTimestamp: server.epochMs + 4000 });
    server.setValue(LEVEL, 40, { status: 'UncertainLastUsableValue', sourceTimestamp: 123 });
    expect(session.read(LEVEL)).toMatchObject({ value: 40, status: 'UncertainLastUsableValue', sourceTimestamp: 123 });
    expect(server.setValue('ns=2;s=Nope', 1)).toBe('BadNodeIdUnknown');
    expect(server.getValue('ns=2;s=Plant').status).toBe('BadAttributeIdInvalid');
    expect(server.getValue('ns=2;s=Nope').status).toBe('BadNodeIdUnknown');
  });
  it('answers bad reads with the right status', () => {
    const session = anonymous(plantServer());
    expect(session.read('ns=2;s=Plant.Missing')).toMatchObject({ value: null, status: 'BadNodeIdUnknown' });
    expect(session.read('ns=3;s=Plant.Level').status).toBe('BadNodeIdUnknown'); // wrong namespace index
    expect(session.read('ns=2;s=plant.level').status).toBe('BadNodeIdUnknown'); // identifiers are case-sensitive
    expect(session.read('Plant.Level').status).toBe('BadNodeIdInvalid');
    expect(session.read('ns=2;s=Plant').status).toBe('BadAttributeIdInvalid'); // an Object has no Value
    expect(session.read(LEVEL, 'Executable').status).toBe('BadAttributeIdInvalid');
    expect(session.readValues([LEVEL, 'ns=2;s=Nope', NAME]).map((v) => [v.value, v.status])).toEqual([[10, 'Good'], [null, 'BadNodeIdUnknown'], ['tank', 'Good']]);
  });
});

describe('write and call: access level, user role, data type', () => {
  it('lets only the right roles write', () => {
    const server = createFillingLineServer();
    const observer = anonymous(server);
    const operator = login(server, 'operator', 'op123');
    const engineer = login(server, 'engineer', 'eng123');
    const written: unknown[] = [];
    server.onWrite((id, value, s) => written.push([id, value, s.user]));

    expect(observer.write(N.SetSpeed, 150)).toBe('BadUserAccessDenied');
    expect(server.getValue(N.SetSpeed).value).toBe(120);
    expect(operator.read(N.SetSpeed, 'UserAccessLevel').value).toBe(3);
    expect(operator.write(N.SetSpeed, 150)).toBe('Good');
    expect(server.getValue(N.SetSpeed).value).toBe(150);
    expect(operator.write(N.FillVolume, 500)).toBe('BadUserAccessDenied'); // engineers only
    expect(operator.read(N.FillVolume, 'UserAccessLevel').value).toBe(1);
    expect(engineer.write(N.FillVolume, 500)).toBe('Good');
    expect(engineer.write(N.SetSpeed, 90)).toBe('Good');
    expect(written).toEqual([[N.SetSpeed, 150, 'operator'], [N.FillVolume, 500, 'engineer'], [N.SetSpeed, 90, 'engineer']]);
  });
  it('explains every refused write with a status code', () => {
    const server = createFillingLineServer();
    const operator = login(server, 'operator', 'op123');
    expect(operator.write(N.Speed, 100)).toBe('BadNotWritable'); // a measurement is read-only
    expect(operator.write(N.SetSpeed, '150')).toBe('BadTypeMismatch'); // no implicit conversion
    expect(operator.write(N.SetSpeed, true)).toBe('BadTypeMismatch');
    expect(operator.write(N.SetSpeed, 250)).toBe('BadOutOfRange');
    expect(operator.write(N.SetSpeed, -1)).toBe('BadOutOfRange');
    expect(operator.write('ns=2;s=Line1.Filler.Setspeed', 100)).toBe('BadNodeIdUnknown');
    expect(operator.write('SetSpeed', 100)).toBe('BadNodeIdInvalid');
    expect(operator.write(N.Filler, 1)).toBe('BadAttributeIdInvalid');
    expect(operator.write('i=2258', '2025-01-01T00:00:00Z')).toBe('BadNotWritable');
    expect(server.getValue(N.SetSpeed).value).toBe(120);
    const plant = plantServer();
    const op = login(plant, 'op', 'pw');
    expect([op.write(COUNT, 65535), op.write(COUNT, 65536), op.write(COUNT, 1.5), op.write(COUNT, -1)]).toEqual(['Good', 'BadTypeMismatch', 'BadTypeMismatch', 'BadTypeMismatch']);
    expect(anonymous(plant).write(COUNT, 1)).toBe('BadUserAccessDenied'); // default write roles: operator and engineer
  });
  it('stamps a written value with a new source timestamp and follows the setpoint', () => {
    const server = createFillingLineServer();
    const operator = login(server, 'operator', 'op123');
    server.tick(2000);
    expect(operator.write(N.SetSpeed, 60)).toBe('Good');
    expect(operator.read(N.SetSpeed)).toMatchObject({ value: 60, status: 'Good', sourceTimestamp: server.epochMs + 2000 });
    server.tick(3500); // one time constant (1.5 s) later: 63 % of the way from 120 to 60
    expect(server.line.speed).toBeGreaterThan(80);
    expect(server.line.speed).toBeLessThan(84);
    server.tick(20000);
    expect(server.line.speed).toBe(60);
    expect(Math.abs((operator.read(N.Speed).value as number) - 60)).toBeLessThanOrEqual(0.4);
  });
  it('calls methods with role and object checks', () => {
    const server = createFillingLineServer();
    const observer = anonymous(server);
    const operator = login(server, 'operator', 'op123');
    server.tick(10000); // 120 bottles/min for 10 s
    expect(operator.read(N.Count).value).toBeGreaterThanOrEqual(19);
    expect(operator.read(N.Count).value).toBeLessThanOrEqual(20);
    expect(observer.call(N.Filler, N.Reset)).toEqual({ status: 'BadUserAccessDenied', outputs: [] });
    expect(operator.call(N.Capper, N.Reset).status).toBe('BadMethodInvalid'); // Reset belongs to the Filler
    expect(operator.call(N.Filler, N.Speed).status).toBe('BadMethodInvalid'); // not a method
    expect(operator.call('ns=2;s=Line1.Mixer', N.Reset).status).toBe('BadNodeIdUnknown');
    expect(operator.call(N.Filler, N.Reset).status).toBe('Good');
    expect(operator.read(N.Count).value).toBe(0);
    expect(operator.read(N.Reset, 'UserExecutable').value).toBe(true);

    expect(operator.call(N.Filler, N.Stop).status).toBe('Good');
    expect(operator.read(N.State).value).toBe('Stopped');
    server.injectFault();
    expect(operator.read(N.State).value).toBe('Fault');
    expect(operator.call(N.Filler, N.Start).status).toBe('BadInvalidState');
    expect(operator.call(N.Filler, N.Reset).status).toBe('Good');
    expect(operator.read(N.State).value).toBe('Stopped');
    expect(operator.call(N.Filler, N.Start).status).toBe('Good');
    expect(server.line.state).toBe('Running');
  });
  it('supports custom methods with outputs', () => {
    const server = plantServer();
    server.space.addMethod('ns=2;s=Plant', { browseName: 'Add', roles: ['observer', 'operator', 'engineer'] });
    server.space.addMethod('ns=2;s=Plant', { browseName: 'Noop' });
    server.setMethod('ns=2;s=Plant.Add', (inputs, ctx) => ({ status: 'Good', outputs: [(inputs[0] as number) + (inputs[1] as number), ctx.session.role] }));
    expect(() => server.setMethod(LEVEL, () => 'Good')).toThrow(/not a Method/);
    const session = anonymous(server);
    expect(session.call('ns=2;s=Plant', 'ns=2;s=Plant.Add', [2, 3])).toEqual({ status: 'Good', outputs: [5, 'observer'] });
    expect(login(server, 'op', 'pw').call('ns=2;s=Plant', 'ns=2;s=Plant.Noop')).toEqual({ status: 'Good', outputs: [] });
  });
});

describe('subscriptions', () => {
  it('samples every 100 ms and publishes every 500 ms: changes arrive in batches of five', () => {
    const server = plantServer();
    const session = anonymous(server);
    const sub = session.createSubscription({ publishingIntervalMs: 500, keepAliveCount: 3 });
    const item = sub.createMonitoredItem(LEVEL, { samplingIntervalMs: 100, queueSize: 10 });
    expect([sub.status, sub.subscriptionId, sub.publishingIntervalMs, sub.keepAliveCount]).toEqual(['Good', 1, 500, 3]);
    expect([item.status, item.monitoredItemId, item.samplingIntervalMs, item.queueSize, item.discardOldest, item.queued]).toEqual(['Good', 1, 100, 10, true, 1]);
    const messages: UaNotificationMessage[] = [];
    sub.onNotification((m) => messages.push(m));

    ramp(server, 0, [11, 12, 13, 14]); // t = 100 … 400
    expect(messages).toEqual([]); // nothing is sent between publishing intervals
    expect(item.queued).toBe(5);
    ramp(server, 400, [15]); // t = 500: publish first, then the sample of t = 500
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ subscriptionId: 1, sequenceNumber: 1, publishTimeMs: 500, keepAlive: false });
    expect(valuesOf(messages[0])).toEqual([10, 11, 12, 13, 14]); // the initial value, then one per sample
    expect(messages[0].notifications.map((n) => n.value.serverTimestamp! - server.epochMs)).toEqual([0, 100, 200, 300, 400]);
    expect(messages[0].notifications.every((n) => n.nodeId === LEVEL && n.monitoredItemId === 1 && !n.overflow && n.value.status === 'Good')).toBe(true);
    ramp(server, 500, [16, 17, 18, 19, 20]); // t = 600 … 1000
    expect(messages).toHaveLength(2);
    expect(messages[1].sequenceNumber).toBe(2);
    expect(valuesOf(messages[1])).toEqual([15, 16, 17, 18, 19]);
    expect(item.stats).toEqual({ samples: 11, queued: 11, deadbandSuppressed: 0, discarded: 0 });
    expect(sub.stats).toMatchObject({ publishResponses: 2, keepAlives: 0, valueNotifications: 10 });
  });
  it('gives the same result when the clock jumps in one big tick', () => {
    const server = plantServer();
    const sub = anonymous(server).createSubscription({ publishingIntervalMs: 500 });
    sub.createMonitoredItem('i=2258', { samplingIntervalMs: 100, queueSize: 10 }); // the server clock changes at every sample
    const messages: UaNotificationMessage[] = [];
    sub.onNotification((m) => messages.push(m));
    server.tick(1700);
    expect(messages.map((m) => [m.publishTimeMs, m.notifications.length])).toEqual([[500, 5], [1000, 5], [1500, 5]]);
    expect(valuesOf(messages[1])).toEqual(['2025-01-06T08:00:00.500Z', '2025-01-06T08:00:00.600Z', '2025-01-06T08:00:00.700Z', '2025-01-06T08:00:00.800Z', '2025-01-06T08:00:00.900Z']);
    server.tick(1700);
    server.tick(100); // time never runs backwards
    expect(server.nowMs).toBe(1700);
  });
  it('keeps only the latest value with the default queue size 1', () => {
    const server = plantServer();
    const sub = anonymous(server).createSubscription({ publishingIntervalMs: 500 });
    const item = sub.createMonitoredItem(LEVEL, { samplingIntervalMs: 100 });
    const messages: UaNotificationMessage[] = [];
    sub.onNotification((m) => messages.push(m));
    ramp(server, 0, [11, 12, 13, 14, 15]);
    expect(valuesOf(messages[0])).toEqual([14]);
    expect(messages[0].notifications[0].overflow).toBe(false); // the overflow bit is not used with queue size 1
    expect(item.stats.discarded).toBe(4);
  });
  it('discards the oldest values when the queue overflows, and flags the gap', () => {
    const server = plantServer();
    const sub = anonymous(server).createSubscription({ publishingIntervalMs: 500 });
    const item = sub.createMonitoredItem(LEVEL, { samplingIntervalMs: 100, queueSize: 3, discardOldest: true });
    const messages: UaNotificationMessage[] = [];
    sub.onNotification((m) => messages.push(m));
    ramp(server, 0, [11, 12, 13, 14, 15]);
    expect(valuesOf(messages[0])).toEqual([12, 13, 14]); // 10 and 11 were pushed out
    expect(messages[0].notifications.map((n) => n.overflow)).toEqual([true, false, false]);
    expect(item.stats).toMatchObject({ queued: 6, discarded: 2 });
  });
  it('overwrites the newest value instead when discardOldest is false', () => {
    const server = plantServer();
    const sub = anonymous(server).createSubscription({ publishingIntervalMs: 500 });
    sub.createMonitoredItem(LEVEL, { samplingIntervalMs: 100, queueSize: 3, discardOldest: false });
    const messages: UaNotificationMessage[] = [];
    sub.onNotification((m) => messages.push(m));
    ramp(server, 0, [11, 12, 13, 14, 15]);
    expect(valuesOf(messages[0])).toEqual([10, 11, 14]);
    expect(messages[0].notifications.map((n) => n.overflow)).toEqual([false, false, true]);
  });
  it('suppresses changes inside an absolute deadband, measured from the last reported value', () => {
    const server = plantServer();
    const sub = anonymous(server).createSubscription({ publishingIntervalMs: 500 });
    const item = sub.createMonitoredItem(LEVEL, { samplingIntervalMs: 100, queueSize: 10, deadband: { type: 'absolute', value: 0.5 } });
    const messages: UaNotificationMessage[] = [];
    sub.onNotification((m) => messages.push(m));
    ramp(server, 0, [10.2, 10.4, 10.6, 10.9]); // +0.2 and +0.4 stay inside ±0.5 of 10; 10.6 is reported; 10.9 is within 0.5 of 10.6
    ramp(server, 400, [11.2]);
    expect(valuesOf(messages[0])).toEqual([10, 10.6]);
    ramp(server, 500, [11.2, 11.2, 11.2, 11.2, 11.2]);
    expect(valuesOf(messages[1])).toEqual([11.2]);
    expect(item.stats).toEqual({ samples: 11, queued: 3, deadbandSuppressed: 3, discarded: 0 });
    // A change of quality is always reported, deadband or not.
    server.setValue(LEVEL, 11.2, { status: 'BadSensorFailure' });
    server.tick(1500);
    expect(messages[2].notifications.map((n) => [n.value.value, n.value.status])).toEqual([[11.2, 'BadSensorFailure']]);
  });
  it('applies a percent deadband to the EURange', () => {
    const server = plantServer(); // Level has EURange 0–200, so 1 % = 2 mm
    const sub = anonymous(server).createSubscription({ publishingIntervalMs: 500 });
    sub.createMonitoredItem(LEVEL, { samplingIntervalMs: 100, queueSize: 10, deadband: { type: 'percent', value: 1 } });
    const messages: UaNotificationMessage[] = [];
    sub.onNotification((m) => messages.push(m));
    ramp(server, 0, [11.5, 12, 12.1, 13, 13]);
    expect(valuesOf(messages[0])).toEqual([10, 12.1]);
  });
  it('refuses filters that cannot work', () => {
    const server = plantServer();
    server.space.addVariable('ns=2;s=Plant', { browseName: 'NoRange', dataType: 'Double', value: 1 });
    const session = anonymous(server);
    const sub = session.createSubscription();
    expect(sub.createMonitoredItem(NAME, { deadband: { type: 'absolute', value: 1 } }).status).toBe('BadFilterNotAllowed'); // a String has no deadband
    expect(sub.createMonitoredItem('ns=2;s=Plant.NoRange', { deadband: { type: 'percent', value: 1 } }).status).toBe('BadMonitoredItemFilterUnsupported');
    expect(sub.createMonitoredItem(LEVEL, { deadband: { type: 'absolute', value: -1 } }).status).toBe('BadDeadbandFilterInvalid');
    expect(sub.createMonitoredItem(LEVEL, { deadband: { type: 'percent', value: 150 } }).status).toBe('BadDeadbandFilterInvalid');
    expect(sub.createMonitoredItem('ns=2;s=Plant.Missing').status).toBe('BadNodeIdUnknown');
    expect(sub.createMonitoredItem('nonsense').status).toBe('BadNodeIdInvalid');
    expect(sub.createMonitoredItem('ns=2;s=Plant').status).toBe('BadAttributeIdInvalid');
    expect(sub.items).toHaveLength(0);
    expect(sub.createMonitoredItem(NAME).delete()).toBe('Good');
    expect(sub.createMonitoredItem('nonsense').delete()).toBe('BadMonitoredItemIdInvalid');
  });
  it('sends keep-alives when nothing changes', () => {
    const server = plantServer();
    const session = anonymous(server);
    const sub = session.createSubscription({ publishingIntervalMs: 500, keepAliveCount: 3 });
    sub.createMonitoredItem(LEVEL, { samplingIntervalMs: 100 });
    const seen: [number, boolean, number][] = [];
    sub.onNotification((m) => seen.push([m.publishTimeMs, m.keepAlive, m.sequenceNumber]));
    server.tick(5200);
    // The initial value at the first publish; then silence, broken every 3 intervals by a keep-alive that
    // announces the sequence number of the next data message.
    expect(seen).toEqual([[500, false, 1], [2000, true, 2], [3500, true, 2], [5000, true, 2]]);
    server.setValue(LEVEL, 11);
    server.tick(5600);
    expect(seen[4]).toEqual([5500, false, 2]);
    server.tick(7100);
    expect(seen[5]).toEqual([7000, true, 3]); // counted from the last message
    expect(sub.stats).toMatchObject({ publishResponses: 6, keepAlives: 4, valueNotifications: 2 });
    expect(session.stats).toMatchObject({ publishResponses: 6, keepAlives: 4, valueNotifications: 2 });
  });
  it('answers the first publishing interval with a keep-alive when there is nothing to report', () => {
    const server = plantServer();
    const sub = anonymous(server).createSubscription({ publishingIntervalMs: 200, keepAliveCount: 5 });
    const seen: [number, boolean, number][] = [];
    sub.onNotification((m) => seen.push([m.publishTimeMs, m.keepAlive, m.sequenceNumber]));
    server.tick(2500);
    expect(seen).toEqual([[200, true, 1], [1200, true, 1], [2200, true, 1]]);
  });
  it('revises intervals and sizes to the server limits', () => {
    const server = plantServer();
    const session = anonymous(server);
    const fast = session.createSubscription({ publishingIntervalMs: 10, keepAliveCount: 0 });
    expect([fast.publishingIntervalMs, fast.keepAliveCount]).toEqual([50, 1]);
    const sub = session.createSubscription({ publishingIntervalMs: 1000 });
    expect(sub.keepAliveCount).toBe(10);
    expect(sub.createMonitoredItem(LEVEL, { samplingIntervalMs: 1 }).samplingIntervalMs).toBe(50);
    expect(sub.createMonitoredItem(LEVEL, { samplingIntervalMs: 0 }).samplingIntervalMs).toBe(50); // 0 = as fast as possible
    expect(sub.createMonitoredItem(LEVEL, { samplingIntervalMs: -1 }).samplingIntervalMs).toBe(1000); // -1 = the publishing interval
    expect(sub.createMonitoredItem(LEVEL).samplingIntervalMs).toBe(1000);
    expect(sub.createMonitoredItem(LEVEL, { queueSize: 5000 }).queueSize).toBe(100);
    expect(sub.createMonitoredItem(LEVEL, { queueSize: 0 }).queueSize).toBe(1);
    expect(server.log[server.log.length - 1]).toMatchObject({ service: 'CreateMonitoredItems', status: 'Good' });
  });
  it('enforces the subscription and monitored-item limits', () => {
    const server = plantServer({ maxSubscriptionsPerSession: 2, maxMonitoredItemsPerSubscription: 2 });
    const session = anonymous(server);
    const a = session.createSubscription();
    session.createSubscription();
    const third = session.createSubscription();
    expect(third.status).toBe('BadTooManySubscriptions');
    expect(third.createMonitoredItem(LEVEL).status).toBe('BadSubscriptionIdInvalid');
    expect(third.delete()).toBe('BadSubscriptionIdInvalid');
    expect(third.setPublishingMode(false)).toBe('BadSubscriptionIdInvalid');
    a.createMonitoredItem(LEVEL);
    a.createMonitoredItem(NAME);
    expect(a.createMonitoredItem(COUNT).status).toBe('BadTooManyMonitoredItems');
    expect(server.sessions[0]).toMatchObject({ subscriptions: 2, monitoredItems: 2 });
  });
  it('stops reporting when items, subscriptions or the session are deleted', () => {
    const server = plantServer();
    const session = anonymous(server);
    const sub = session.createSubscription({ publishingIntervalMs: 500, keepAliveCount: 100 });
    const level = sub.createMonitoredItem(LEVEL, { samplingIntervalMs: 100 });
    sub.createMonitoredItem(NAME, { samplingIntervalMs: 100 });
    const seen: unknown[][] = [];
    sub.onNotification((m) => seen.push(valuesOf(m)));
    server.tick(500);
    expect(seen).toEqual([[10, 'tank']]);
    expect(level.delete()).toBe('Good');
    expect(level.delete()).toBe('BadMonitoredItemIdInvalid');
    server.setValue(LEVEL, 99);
    server.setValue(NAME, 'silo');
    server.tick(1000);
    expect(seen[1]).toEqual(['silo']);
    expect(sub.delete()).toBe('Good');
    expect(sub.delete()).toBe('BadSubscriptionIdInvalid');
    server.setValue(NAME, 'bin');
    server.tick(3000);
    expect(seen).toHaveLength(2);
    const other = session.createSubscription();
    other.createMonitoredItem(LEVEL);
    expect(session.close()).toBe('Good');
    expect([session.subscriptions.length, server.sessions.length, other.createMonitoredItem(LEVEL).status]).toEqual([0, 0, 'BadSubscriptionIdInvalid']);
  });
  it('can pause publishing: values queue up, keep-alives continue', () => {
    const server = plantServer();
    const sub = anonymous(server).createSubscription({ publishingIntervalMs: 500, keepAliveCount: 2, publishingEnabled: false });
    sub.createMonitoredItem(LEVEL, { samplingIntervalMs: 100, queueSize: 2 });
    const seen: [number, boolean, unknown[]][] = [];
    sub.onNotification((m) => seen.push([m.publishTimeMs, m.keepAlive, valuesOf(m)]));
    ramp(server, 0, [11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
    expect(seen).toEqual([[500, true, []]]);
    expect(sub.publishingEnabled).toBe(false);
    expect(sub.setPublishingMode(true)).toBe('Good');
    ramp(server, 1000, [21, 22, 23, 24, 25]);
    expect(seen[1]).toEqual([1500, false, [23, 24]]);
  });
  it('reports a node that disappears', () => {
    const server = plantServer();
    const sub = anonymous(server).createSubscription({ publishingIntervalMs: 500 });
    sub.createMonitoredItem(LEVEL, { samplingIntervalMs: 100 });
    const seen: unknown[] = [];
    sub.onNotification((m) => seen.push(...m.notifications.map((n) => n.value.status)));
    server.tick(500);
    server.space.remove(LEVEL);
    server.tick(1000);
    expect(seen).toEqual(['Good', 'BadNodeIdUnknown']);
  });
  it('monitors the sample line: a deadband thins out the noisy speed signal', () => {
    const run = (deadband?: number): { queued: number; publishResponses: number; keepAlives: number } => {
      const server = createFillingLineServer({ seed: 7 });
      const sub = anonymous(server).createSubscription({ publishingIntervalMs: 500 });
      const item = sub.createMonitoredItem(N.Speed, { samplingIntervalMs: 100, queueSize: 10, deadband: deadband === undefined ? undefined : { type: 'absolute', value: deadband } });
      server.tick(30000); // 60 publishing intervals
      return { queued: item.stats.queued, publishResponses: sub.stats.publishResponses, keepAlives: sub.stats.keepAlives };
    };
    const raw = run();
    const filtered = run(1); // the noise is ±0.4 bottles/min, so a deadband of 1 hides all of it
    expect(raw.queued).toBeGreaterThan(200);
    expect(raw).toMatchObject({ publishResponses: 60, keepAlives: 0 }); // something to report in every interval
    // Only the initial value gets through; after that one keep-alive per 10 quiet intervals (at 5.5 s, 10.5 s … 25.5 s).
    expect(filtered).toEqual({ queued: 1, publishResponses: 6, keepAlives: 5 });
    expect(run()).toEqual(raw); // same seed, same signal
  });
});

describe('statistics and call log', () => {
  it('estimates bytes so that subscribing can be compared with polling', () => {
    // Subscription: 10 changes in 1 s arrive in 2 publish responses.
    const server = plantServer();
    const session = anonymous(server);
    const sub = session.createSubscription({ publishingIntervalMs: 500 });
    sub.createMonitoredItem(LEVEL, { samplingIntervalMs: 100, queueSize: 10 });
    session.resetStats();
    const sizes: number[] = [];
    sub.onNotification((m) => sizes.push(m.bytes));
    ramp(server, 0, [11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
    // Response: 52 header bytes + 13 + 16 + (17 + 5 × (4 + 26)) + 8 = 256; the second one acknowledges the first (+4).
    expect(sizes).toEqual([256, 260]);
    // Requests: 74 header bytes + 4 (+ 8 for one acknowledgement) = 78 and 86.
    expect(sub.stats).toEqual({ publishResponses: 2, keepAlives: 0, valueNotifications: 10, bytes: 78 + 256 + 86 + 260 });
    expect(session.stats).toEqual({ requests: 2, bytesSent: 164, bytesReceived: 516, readRequests: 0, valuesRead: 0, publishResponses: 2, keepAlives: 0, valueNotifications: 10 });

    // Polling the same value every 100 ms: 10 Read requests of 122 bytes and 10 responses of 86 bytes.
    const polled = plantServer();
    const poller = anonymous(polled);
    for (let k = 1; k <= 10; k++) { polled.setValue(LEVEL, 10 + k); polled.tick(100 * k); expect(poller.readValues([LEVEL])[0].value).toBe(10 + k); }
    expect(poller.stats).toEqual({ requests: 10, bytesSent: 1220, bytesReceived: 860, readRequests: 10, valuesRead: 10, publishResponses: 0, keepAlives: 0, valueNotifications: 0 });
    expect(estimateReadBytes('None', [LEVEL])).toEqual({ request: 122, response: 86, total: 208 });
    expect(poller.stats.bytesSent + poller.stats.bytesReceived).toBeGreaterThan(3 * sub.stats.bytes);

    // When nothing changes the difference is larger still: polling costs the same, the subscription only sends keep-alives.
    server.tick(1500); // the last change (sampled at t = 1 s) goes out with the publish at 1.5 s
    expect(session.stats).toMatchObject({ publishResponses: 3, valueNotifications: 11 });
    session.resetStats();
    server.tick(11500); // 10 quiet seconds
    expect(session.stats).toMatchObject({ publishResponses: 2, keepAlives: 2, valueNotifications: 0 }); // at 6.5 s and 11.5 s (keep-alive count 10)
    // Keep-alive: request 78 (+8 while it acknowledges the last data message), response 89 (+4 for the acknowledgement result).
    expect(session.stats.bytesSent + session.stats.bytesReceived).toBe(86 + 93 + 78 + 89);
  });
  it('adds signature and padding overhead on secure channels', () => {
    expect([messageBytes('None', 'request', 0), messageBytes('Sign', 'request', 0), messageBytes('SignAndEncrypt', 'request', 0)]).toEqual([74, 106, 122]);
    expect(messageBytes('None', 'response', 10)).toBe(62);
    const server = plantServer();
    const secure = login(server, 'op', 'pw');
    secure.read(LEVEL);
    expect(secure.stats).toMatchObject({ requests: 1, bytesSent: 122 + 48, bytesReceived: 86 + 48, valuesRead: 1 });
  });
  it('logs every service call for a sequence diagram', () => {
    const server = plantServer();
    const client = new UaClient({ applicationName: 'Logger' });
    const seen: string[] = [];
    const off = server.onService((e) => seen.push(e.service));
    const session = client.connect(server, { endpoint: NONE }).session!;
    server.tick(1200);
    session.browse('i=85');
    session.read(LEVEL);
    session.write(COUNT, 5);
    session.read('ns=2;s=Nope');
    off();
    session.read(NAME);
    expect(seen).toEqual(['GetEndpoints', 'OpenSecureChannel', 'CreateSession', 'ActivateSession', 'Browse', 'Read', 'Write', 'Read']);
    expect(client.log).toEqual(server.log);
    expect(server.log.slice(4).map((e) => [e.tMs, e.service, e.summary, e.status, e.result])).toEqual([
      [1200, 'Browse', 'i=85', 'Good', '2 references'],
      [1200, 'Read', 'ns=2;s=Plant.Level (Value)', 'Good', '10'],
      [1200, 'Write', 'ns=2;s=Plant.Count = 5', 'BadUserAccessDenied', undefined],
      [1200, 'Read', 'ns=2;s=Nope (Value)', 'BadNodeIdUnknown', undefined],
      [1200, 'Read', 'ns=2;s=Plant.Name (Value)', 'Good', 'tank'],
    ]);
    expect(server.log[6]).toMatchObject({ client: 'Logger', sessionId: 'ns=1;i=1', reachedServer: true });
    expect(server.log[6].detail).toContain('observer');
    expect(server.log.every((e) => e.requestBytes > 0 && e.responseBytes > 0)).toBe(true);
    const sub = session.createSubscription({ publishingIntervalMs: 500 });
    sub.createMonitoredItem(LEVEL);
    server.tick(1700);
    expect(server.log.slice(-3).map((e) => [e.tMs, e.service, e.result])).toEqual([
      [1200, 'CreateSubscription', 'id 1, revised 500 ms / 10'], [1200, 'CreateMonitoredItems', 'id 1, revised 500 ms / queue 1'], [1700, 'Publish', '#1: 1 value'],
    ]);
    server.maxLogEntries = 3;
    session.read(LEVEL);
    expect(server.log).toHaveLength(3);
  });
});

describe('sample filling line', () => {
  it('is reproducible for a seed and different between seeds', () => {
    const trace = (seed: number): unknown[] => {
      const server = createFillingLineServer({ seed });
      const out: unknown[] = [];
      for (let t = 500; t <= 5000; t += 500) { server.tick(t); out.push(server.getValue(N.Temperature).value, server.getValue(N.Speed).value, server.getValue(N.CapperTorque).value); }
      return out;
    };
    expect(trace(3)).toEqual(trace(3));
    expect(trace(3)).not.toEqual(trace(4));
  });
  it('does not depend on how the time is sliced', () => {
    const a = createFillingLineServer({ seed: 5 });
    const b = createFillingLineServer({ seed: 5 });
    a.tick(3000);
    for (let t = 16; t <= 3000; t += 16) b.tick(t);
    b.tick(3000);
    for (const id of [N.Speed, N.Count, N.Temperature, N.CapperTorque]) expect(b.getValue(id).value).toBe(a.getValue(id).value);
  });
  it('shows a failed sensor as a Bad status, not as a wrong number', () => {
    const server = createFillingLineServer();
    const session = anonymous(server);
    server.tick(1000);
    expect(session.read(N.Temperature)).toMatchObject({ status: 'Good' });
    expect(Math.abs((session.read(N.Temperature).value as number) - 21.5)).toBeLessThan(1.3);
    server.setSensorFailure(true);
    server.tick(1200);
    expect(session.read(N.Temperature)).toMatchObject({ value: null, status: 'BadSensorFailure' });
    server.setSensorFailure(false);
    server.tick(1400);
    expect(session.read(N.Temperature).status).toBe('Good');
  });
  it('stops in a fault until it is reset', () => {
    const server = createFillingLineServer();
    server.tick(1000);
    server.injectFault();
    server.tick(15000);
    expect(server.line).toMatchObject({ state: 'Fault', speed: 0 });
    expect(server.getValue(N.Speed).value).toBe(0);
    expect(server.getValue(N.CapperTorque).value).toBe(0);
    server.setRunning(true); // ignored while in Fault
    expect(server.line.state).toBe('Fault');
    server.resetLine();
    expect(server.line).toMatchObject({ state: 'Stopped', count: 0 });
    server.setRunning(true);
    server.tick(30000);
    expect(server.line.speed).toBe(120);
  });
});

describe('zh-TW term explanations', () => {
  it('covers node classes, references, attributes, security settings and services', () => {
    expect(describeNodeClass('Variable')).toContain('Value');
    expect(describeReferenceType('HasComponent')).toContain('HasComponent');
    expect(describeAttribute('UserAccessLevel')).toContain('登入');
    expect(describeSecurityMode('SignAndEncrypt')).toContain('加密');
    expect(describeSecurityPolicy('Basic128Rsa15')).toContain('淘汰');
    expect(describeSecurityPolicy('Basic256Sha256')).toContain('Basic256Sha256');
    expect(describeSecurityPolicy('None')).toContain('None');
    expect(describeUserToken('Anonymous')).toContain('Anonymous');
    expect(describeService('Publish')).toContain('keep-alive');
    expect(formatUaValue(1.23456)).toBe('1.235');
    expect([formatUaValue(null), formatUaValue(['a', 'b']), formatUaValue(true), formatUaValue(7), formatUaTime(null)]).toEqual(['null', '[a, b]', 'true', '7', '—']);
  });
});
