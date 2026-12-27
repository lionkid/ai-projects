# `@/sim/opcua` — OPC UA server and client

A behavioural simulation of an OPC UA server and a client: endpoints and security settings,
certificate trust on both sides, user identity and roles, the address space, Browse / Read /
Write / Call, and subscriptions with monitored items. Nothing is encrypted and no UA Binary is
produced; what a learner configures decides which service fails and with which StatusCode, as it
would against a real server.

No DOM, no timers, no `Math.random`. Time is passed in with `server.tick(nowMs)`.

| File | Contents |
|---|---|
| `status.ts` | `UA_STATUS_CODES` (name → numeric code), `formatStatus`, `isGood` / `isBad` / `isUncertain`, `describeStatus` (zh-TW) |
| `nodeId.ts` | `parseNodeId`, `formatNodeId`, `nodeId(ns, id)`, `UA_IDS` (well-known ids of namespace 0) |
| `addressSpace.ts` | `AddressSpace`, node and reference types, `createStandardAddressSpace` |
| `security.ts` | endpoints, security modes and policies, `createCertificate`, `TrustList`, `checkEndpointConfig` |
| `server.ts` | `UaServer`, sessions, subscriptions, the call log |
| `client.ts` | `UaClient`, `connect()` with its four steps, `describeConnectStep` |
| `traffic.ts` | message-size estimates, `estimateReadBytes` (polling vs subscription) |
| `sample.ts` | `createFillingLineServer()`: a ready-made server for lessons |
| `describe.ts` | zh-TW text for node classes, reference types, attributes, modes, policies, tokens, services |

Every example below is executed by `readme.test.ts`.

## Quick start: connect to the sample server

```ts
import { UaClient, createFillingLineServer, FILLING_LINE_NODES as N } from '@/sim/opcua';

const server = createFillingLineServer({ seed: 7 });      // opc.tcp://192.168.10.10:4840
const client = new UaClient({ applicationName: 'Lab Client' });

client.getEndpoints(server).endpoints;
// None/None [Anonymous] · Sign/Basic256Sha256 [UserName] · SignAndEncrypt/Basic256Sha256 [UserName] · SignAndEncrypt/Aes256_Sha256_RsaPss [UserName]

const secure = { securityMode: 'SignAndEncrypt', securityPolicy: 'Basic256Sha256' } as const;
const operator = { type: 'UserName', name: 'operator', password: 'op123' } as const;

client.connect(server, { endpoint: secure, user: operator });
// status BadCertificateUntrusted, failedAt 'OpenSecureChannel': the client does not know the server's certificate

client.connect(server, { endpoint: secure, user: operator, trustServerCertificate: true });
// status BadSecurityChecksFailed: now the server does not know the client. The certificate is in
// server.trustList.rejected; server.log shows serverReason 'BadCertificateUntrusted'.

server.trustList.trust(client.certificate.thumbprint);    // the administrator moves it to "trusted"
const { session } = client.connect(server, { endpoint: secure, user: operator });   // Good

session.browse('i=85').references;        // Server (i=2253), Line1 (ns=2;s=Line1, browse name 2:Line1)
session.read(N.Speed);                    // { value: 120, status: 'Good', sourceTimestamp: 1736150400000, serverTimestamp: 1736150400000 }
session.write(N.SetSpeed, 150);           // 'Good'
session.write(N.SetSpeed, 999);           // 'BadOutOfRange'
session.call(N.Filler, N.Stop);           // { status: 'Good', outputs: [] }
```

`connect()` always returns four steps (`GetEndpoints`, `OpenSecureChannel`, `CreateSession`,
`ActivateSession`), each `ok`, `failed` or `skipped`, with a StatusCode and an English `detail`;
`describeConnectStep(step)` gives the zh-TW explanation a lesson can show.

## Time and timestamps

- `server.tick(nowMs)`: absolute simulation time in ms. Sampling and publishing of subscriptions
  happen inside it. `server.nowMs` is the current time.
- Timestamps in a `UaDataValue` are epoch milliseconds: `server.epochMs` (default
  2025-01-06T08:00:00Z) + simulation time. The **source timestamp** changes only when the value or
  its status changes; the **server timestamp** is the time of the Read or of the sample.
- Certificates are checked against the same clock (`epochMs + nowMs`).

## Client

```ts
new UaClient({ applicationName, applicationUri?, certificate? })
client.getEndpoints(server | null, { endpointUrl? })   // { status, endpoints, detail }
client.connect(server | null, {
  endpointUrl?,                  // what the learner typed; default: the server's own URL
  endpoint?: { securityMode, securityPolicy },   // default: the most secure endpoint offered
  user?: { type: 'Anonymous' } | { type: 'UserName', name, password } | { type: 'Certificate', certificate },
  trustServerCertificate?,       // the "trust" button of a client's connect dialog
  sessionName?,
})   // → { status, session?, steps, failedAt?, endpoint? }
client.trustList, client.trustedServers, client.certificate, client.log
```

Pass `null` as server for "nothing at that address".

### What each connection mistake gives

Checks run in this order; the first failure ends the attempt.

| What the learner did | Step | StatusCode |
|---|---|---|
| URL does not start with `opc.tcp://` | GetEndpoints | `BadTcpEndpointUrlInvalid` |
| wrong host, server switched off, no server | GetEndpoints | `BadTimeout` |
| right host, wrong port | GetEndpoints | `BadConnectionRejected` |
| Sign / SignAndEncrypt and the client has not trusted the server certificate | OpenSecureChannel | `BadCertificateUntrusted` (decided by the client; the server is not contacted, the certificate lands in `client.trustList.rejected`) |
| server certificate expired or not yet valid | OpenSecureChannel | `BadCertificateTimeInvalid` (client side) |
| security policy the server does not offer (e.g. the deprecated `Basic256`) | OpenSecureChannel | `BadSecurityPolicyRejected` |
| policy offered, but not with that mode | OpenSecureChannel | `BadSecurityModeRejected` |
| the server does not trust the client certificate | OpenSecureChannel | `BadSecurityChecksFailed`; the certificate appears in `server.trustList.rejected` and the log entry has `serverReason: 'BadCertificateUntrusted'` |
| client certificate trusted but expired | OpenSecureChannel | `BadSecurityChecksFailed`, `serverReason: 'BadCertificateTimeInvalid'` |
| application URI of the client differs from the URI in its certificate | CreateSession | `BadCertificateUriInvalid` |
| the server has no free session (`limits.maxSessions`) | CreateSession | `BadTooManySessions` |
| a user token type the endpoint does not accept (Anonymous on a secured endpoint, UserName on `None` in the sample) | ActivateSession | `BadIdentityTokenRejected` |
| unknown user name or wrong password | ActivateSession | `BadUserAccessDenied` |
| unknown user certificate | ActivateSession | `BadIdentityTokenRejected` |

The server deliberately answers every certificate problem with the same `BadSecurityChecksFailed`:
the real reason is only in its own log (`UaCallLogEntry.serverReason`), which is where an engineer
has to look in practice too.

## Session

| Member | Result |
|---|---|
| `browse(nodeId, { direction = 'forward', hierarchicalOnly = true })` | `{ status, references: [{ referenceType, isForward, nodeId, browseName, displayName, nodeClass, typeDefinition? }] }` |
| `read(nodeId, attribute = 'Value')` | `UaDataValue { value, status, sourceTimestamp, serverTimestamp }` |
| `readValues(nodeIds)` | one Read request with several nodes → `UaDataValue[]` |
| `readAttributes(nodeId)` | `{ status, rows: [{ attribute, attributeId, value, text }] }` for an attribute table |
| `write(nodeId, value)` | StatusCode |
| `call(objectId, methodId, inputs?)` | `{ status, outputs }` |
| `translateBrowsePath(path, startNodeId = Root)` | `{ status, nodeId?, matched, failedElement? }` for `/Objects/2:Line1/2:Filler/2:Speed` |
| `createSubscription({ publishingIntervalMs = 500, keepAliveCount = 10, publishingEnabled = true })` | `UaSubscription` |
| `close()` | CloseSession; later calls give `BadSessionClosed` |
| `stats`, `resetStats()` | requests, bytes sent/received, read requests, values read, publish responses, keep-alives, value notifications |
| `active`, `user`, `role`, `endpoint`, `sessionId`, `subscriptions` | state |

| What the learner did | StatusCode |
|---|---|
| NodeId text that cannot be parsed (`Line1.Speed`) | `BadNodeIdInvalid` |
| NodeId that does not exist (wrong namespace index is the classic) | `BadNodeIdUnknown` |
| Value attribute of something that is not a Variable; an attribute the node class does not have | `BadAttributeIdInvalid` |
| write to a read-only variable | `BadNotWritable` |
| write without the required role (Anonymous is `observer`) | `BadUserAccessDenied` |
| write a string into a Double, 3.7 into an Int32, 70000 into a UInt16 | `BadTypeMismatch` (no implicit conversion) |
| write outside the variable's `writeRange` | `BadOutOfRange` |
| call something that is not a method of that object | `BadMethodInvalid` |
| call a method without the required role | `BadUserAccessDenied` |
| browse path with an element that does not exist | `BadNoMatch` (`failedElement` says which) |
| any call after `close()` | `BadSessionClosed` |
| any call while the server is stopped | `BadConnectionClosed` |
| any call after the server restarted | `BadSessionIdInvalid`: connect again |
| read a value whose sensor failed | value `null` with status `BadSensorFailure` (a DataValue, not an exception) |

Write checks run in the order of the table rows 1–7.

## Subscriptions

```ts
const sub = session.createSubscription({ publishingIntervalMs: 1000 });
const speed = sub.createMonitoredItem(N.Speed, { samplingIntervalMs: 250, queueSize: 10 });
sub.createMonitoredItem(N.State, { samplingIntervalMs: 250 });
sub.onNotification((m) => { /* m: { subscriptionId, sequenceNumber, publishTimeMs, keepAlive, notifications, bytes } */ });
server.tick(3000);
// #1 at 1000 ms: Speed 120, 120.2, 119.8 and State 'Running'   (initial values, then what changed)
// #2 at 2000 ms: Speed 119.7, 120.4, 119.9, 120.2
// #3 at 3000 ms: Speed 120.3, 120
```

- The server **samples** each item every `samplingIntervalMs` and queues a value when it differs
  from the last reported one (value or status). Every `publishingIntervalMs` it sends one
  NotificationMessage with everything queued. Twelve samples above, nine Speed notifications.
- The value at creation is always reported first.
- Nothing changed for `keepAliveCount` publishing cycles → a **keep-alive** message
  (`keepAlive: true`, no notifications). It carries the next sequence number without using it up.
- `queueSize` (default 1) with `discardOldest` (default true): when more values arrive between two
  publishes than fit, the oldest are dropped and the oldest remaining one is flagged `overflow`;
  with `discardOldest: false` the newest is overwritten instead. No flag with queue size 1.
- `deadband: { type: 'absolute', value }` or `{ type: 'percent', value }` (percent of the node's
  EURange): changes smaller than that, measured from the last reported value, are not reported. A
  status change is always reported.
- Revised values: publishing and sampling intervals below 50 ms become 50 ms, queue size above 100
  becomes 100, `samplingIntervalMs: -1` (the default) means "same as the publishing interval",
  `0` means "as fast as the server can". Read the revised values from the returned objects.
- `sub.setPublishingMode(false)` pauses reporting (sampling continues), `sub.delete()`,
  `item.delete()`; `sub.stats`, `item.stats`, `item.queued`.

| What the learner did | StatusCode (in `.status` of the returned object) |
|---|---|
| more subscriptions than `limits.maxSubscriptionsPerSession` (5) | `BadTooManySubscriptions`; items created on it give `BadSubscriptionIdInvalid` |
| more items than `limits.maxMonitoredItemsPerSubscription` (100) | `BadTooManyMonitoredItems` |
| monitored item on an unknown node | `BadNodeIdUnknown` |
| percent deadband on a variable without EURange | `BadMonitoredItemFilterUnsupported` |
| deadband on a non-numeric variable | `BadFilterNotAllowed` |
| negative deadband, or more than 100 % | `BadDeadbandFilterInvalid` |

`estimateReadBytes(mode, nodeIds)` gives the size of one polling round (`{ request, response,
total }`), to set against `sub.stats.bytes`.

## Server

```ts
const server = new UaServer({
  applicationName: 'Mixer OPC UA Server',
  endpointUrl: 'opc.tcp://192.168.10.30:4840',             // default opc.tcp://localhost:4840
  endpoints: [{ securityMode: 'None', securityPolicy: 'None', userTokens: ['Anonymous'] }],
  users: [{ name: 'operator', password: 'op123', role: 'operator' }],
  anonymousRole: 'observer', limits: { maxSessions: 10 },
});
const ns = server.space.registerNamespace('urn:acme:mixer');          // 2 (0 = OPC UA, 1 = the server itself)
const mixer = server.space.addObject('i=85', { browseName: 'Mixer1', ns });            // ns=2;s=Mixer1
const level = server.space.addVariable(mixer.nodeId, { browseName: 'Level', dataType: 'Double', value: 42,
  engineeringUnits: '%', euRange: { low: 0, high: 100 } });                             // ns=2;s=Mixer1.Level
const setpoint = server.space.addVariable(mixer.nodeId, { browseName: 'Setpoint', dataType: 'Double', value: 50,
  accessLevel: 'readwrite', writeRoles: ['operator', 'engineer'], writeRange: { min: 0, max: 100 } });
const reset = server.space.addMethod(mixer.nodeId, { browseName: 'Reset' });

server.setMethod(reset.nodeId, () => 'Good');          // or { status, outputs }
server.onWrite((nodeId, value, session) => { /* hand the new setpoint to the process model */ });
server.setValue(level.nodeId, 43.5);                   // the process side; { status: 'BadSensorFailure' } for a fault
server.tick(nowMs);
```

Also: `server.getValue(id)`, `server.log` / `onService(cb)` (every service call and publish
response with `status`, estimated `requestBytes` / `responseBytes`, `reachedServer`,
`serverReason`), `server.sessions`, `server.trustList`, `server.certificate`, `server.endpoints`,
`server.users`, `server.limits`, `server.stop()` / `start()`.

`AddressSpace`: `addFolder`, `addObject`, `addVariable`, `addProperty`, `addMethod` (NodeIds are
generated as `<parent>.<browseName>` unless `nodeId` is given), `add`, `addReference`, `remove`,
`get`, `browse`, `parentOf`, `browsePathOf`, `resolvePath`, `registerNamespace`, `namespaceArray`.
`createStandardAddressSpace()` builds the skeleton every server has: Root `i=84`, Objects `i=85`,
Types `i=86`, Views `i=87`, Server `i=2253` with NamespaceArray and ServerStatus.

`checkEndpointConfig(endpoint)` reviews a server-side endpoint setting: `mode-policy-mismatch`,
`deprecated-policy` (Basic128Rsa15, Basic256), `no-user-token`, `anonymous-without-security`
(`describeEndpointIssue` for zh-TW).

## The sample server

`createFillingLineServer({ seed, endpointUrl, secureOnly, limits, scanMs, setSpeed })` returns a
`FillingLineServer` (a `UaServer` with a small process behind it):

- `Objects / Line1 / Filler`: `Speed` (Double, shown as 瓶/分, noisy), `Count` (UInt32), `State`
  (String: Running, Stopped, Fault), `Temperature` (Double, °C), `SetSpeed` (writable by operator
  and engineer, 0–200), `FillVolume` (writable by engineer only, 100–1000 ml), methods `Start`,
  `Stop`, `Reset`. `Objects / Line1 / Capper`: `Torque`, `State`. NodeIds are in
  `FILLING_LINE_NODES` (`ns=2;s=Line1.Filler.Speed`, …).
- Users (`FILLING_LINE_USERS`): `guest` / `guest` (observer), `operator` / `op123`, `engineer` /
  `eng123`. Anonymous sessions are observers.
- Process controls for a lesson: `injectFault()` (State becomes Fault, speed falls to 0, `Start`
  answers `BadInvalidState` until `Reset`), `setSensorFailure(true)` (Temperature reports
  `BadSensorFailure`), `setRunning()`, `resetLine()`, `line` (the true state).
- `secureOnly: true` removes the None endpoint, for "why can I not connect anonymously" exercises.

## What is modelled, what is not

Modelled: the four connection steps and where each mistake surfaces; both trust lists with their
rejected folders; certificate validity and application-URI check; roles; NodeId syntax
(`ns=<index>;i=…` / `s=…` / `g=…` / `b=…`, namespace 0 written without prefix); browse names as
`<ns>:<name>`; hierarchical references Organizes, HasComponent, HasProperty plus HasTypeDefinition
and HasSubtype; DataValue with status and two timestamps; subscriptions as described above.

Simplifications to be honest about in a lesson:

- **No cryptography.** Certificates are records with a deterministic stand-in thumbprint; signing
  and encryption only exist as message-size overhead.
- **Message sizes are estimates** of UA Binary (documented in `traffic.ts`): right in magnitude and
  in how they scale, not byte-exact.
- Wrong user name or password gives `BadUserAccessDenied`. Some stacks answer
  `BadIdentityTokenInvalid` or `BadIdentityTokenRejected` instead.
- The browse name's namespace is always the NodeId's namespace.
- The client is assumed to keep Publish requests outstanding, so a notification is never late for
  lack of one. Subscription lifetime, session time-out, Republish and TransferSubscriptions are
  not simulated; neither is the hostname check of the server certificate.
- Structures have no fields (`ServerStatus` reads as `null`); arrays exist only as string arrays.
- No events, alarms & conditions, history, Views, or type model beyond a few base types; no
  discovery server, reverse connect or PubSub.
- Resource limits (`DEFAULT_UA_LIMITS`: 10 sessions, 5 subscriptions per session, 100 items per
  subscription, 50 ms fastest interval, queue 100) are typical of a small embedded server, not
  values from the standard.

## Notes for lesson authors

- **Address-space browser**: `treeView` (`@/ui/treeView`) with `lazy: () => session.browse(id)…`
  children and `readAttributes()` for the attribute table; update a node's badge from
  `sub.onNotification` and call `tree.flash(id)`. The gallery page `#/dev/data-widgets` shows the
  whole client panel.
- **The trust walkthrough** is three connects (see Quick start). Show `server.trustList.rejected`
  as "the rejected folder on the server" and let the learner press the administrator's button.
- **Namespace index pitfalls**: `ns=1;s=Line1.Filler.Speed` instead of `ns=2;…` gives
  `BadNodeIdUnknown`; the index belongs to this server's NamespaceArray (`i=2255`), so resolve the
  namespace URI rather than hard-coding the index.
- **Polling vs subscription**: compare `sub.stats` with `estimateReadBytes()` × number of polls,
  and show a keep-alive by choosing an item that does not change (`State`).
- **Checks for exercises**: use the returned StatusCodes and `session.stats`, not log text.
  `describeStatus(code)` gives the zh-TW meaning of every code in `UA_STATUS_CODES`.
- The registered port is 4840; endpoint URLs are `opc.tcp://host:4840`.
