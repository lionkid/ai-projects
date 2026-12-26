# `@/sim/net`: Ethernet / IP network simulation, and the `NetDiagram` that shows it

A DOM-free, deterministic model of a small plant network for the lessons on addressing, switching,
VLANs, routing, firewalls, NAT, redundancy and cyclic I/O. **Faults produce the symptom a
commissioning engineer sees**: a host without a gateway reports "no route" at once, a wrong mask
lets the request through but not the answer, a duplicate address makes ARP caches flip, a loop
is harmless until the first broadcast and then saturates the switches.

| Layer | Import | What it is |
|---|---|---|
| Simulation | `@/sim/net` | Hosts, switches, routers, cables, redundancy, cyclic I/O. No DOM, no timers, no randomness; runs in Node (vitest). |
| zh-TW wording | `@/sim/net` (`describe…`) | Turns results and trace events into sentences for the learner. The simulation itself only produces data and English one-liners. |
| `NetDiagram` | `@/ui/netDiagram` | SVG diagram: devices with port boxes, cables with link states, zones, frames that travel along the cables. Plays a trace. |

Live example and reference code: `#/dev/net-diagram` (`src/dev/demos/net-diagram.ts`), with three views:
star network with IP settings, Ping and unpluggable cables; a ring with blocked port, storm and
failover; cabling mode.

Contents: [1 Quick start](#1-quick-start) · [2 Time, jobs and the trace](#2-time-jobs-and-the-trace) ·
[3 API](#3-api) · [4 NetDiagram](#4-netdiagram) · [5 Recipes for lesson authors](#5-recipes-for-lesson-authors) ·
[6 Misconfiguration → symptom](#6-misconfiguration--symptom) · [7 What is modelled, what is not](#7-what-is-modelled-and-what-is-not) ·
[8 Tests](#8-tests)

## 1 Quick start

```ts
import { Host, Network, Router, Switch, describePingResult } from '@/sim/net';

const net = new Network();
const eng = net.addDevice(new Host({ id: 'eng1', name: 'ENG1', ip: '192.168.10.200', mask: '255.255.255.0', gateway: '192.168.10.1' }));
const plc = net.addDevice(new Host({ id: 'plc1', name: 'PLC1', ip: '192.168.10.10', mask: '255.255.255.0', gateway: '192.168.10.1' }));
const mes = net.addDevice(new Host({ id: 'mes1', name: 'MES1', ip: '10.20.0.50', mask: '255.255.255.0', gateway: '10.20.0.1' }));
const sw = net.addDevice(new Switch({ id: 'sw1', name: 'SW1', ports: 8 }));
const r1 = net.addDevice(new Router({ id: 'r1', name: 'R1', interfaces: [
  { name: 'ot', ip: '192.168.10.1', mask: '255.255.255.0' }, { name: 'it', ip: '10.20.0.1', mask: '255.255.255.0' },
] }));
net.connect('sw1:1', 'eng1', { id: 'L1' });      // 'eng1' = 'eng1:1'
net.connect('sw1:2', 'plc1', { id: 'L2' });
net.connect('sw1:8', 'r1:ot', { id: 'UP' });      // router ports by interface name
net.connect('r1:it', 'mes1', { id: 'IT' });

const job = eng.ping('10.20.0.50', { count: 1 }); // nothing happens yet: this only queues work
net.runUntilIdle();                               // now it has happened, in simulated time
job.ok;                                           // true
job.results[0];                                   // { seq: 1, status: 'reply', rttMs: 1.2, ttl: 63, hops: 1, from: '10.20.0.50' }
describePingResult(job.results[0], '10.20.0.50'); // '回覆自 10.20.0.50：時間=1.2 ms TTL=63'
net.trace;                                        // every hop of every frame, see section 2
```

Conventions: addresses and masks are dotted-quad strings; MAC addresses are assigned in the order
of `addDevice` from the locally administered example range (`02:00:00:00:00:01`, `…:02`, …); device
ids must not contain `:`; ports are 1-based; an endpoint is `'device:port'`, or just `'device'` for
port 1. Curriculum addresses: control network `192.168.10.0/24` (PLC1 .10, HMI1 .20, RIO1 .30,
ENG1 .200, gateway .1), office network `10.20.0.0/24` (MES1 .50, gateway .1). No real brands.

## 2 Time, jobs and the trace

**Nothing runs by itself.** The network has an event queue and a clock (`net.timeMs`). A call such
as `ping()`, `request()` or `setLinkUp()` only queues work; the lesson then advances time:

| Call | Use it for |
|---|---|
| `net.runUntilIdle()` | Jobs that end: ping, request, the connection set-up of cyclic I/O, a recovery timer. Returns when no *foreground* work is left (time jumps to the last event, e.g. +1000 ms for a ping that times out). |
| `net.runFor(ms)` / `net.run(untilMs)` | Things that never end: cyclic I/O data, watchdogs. Background traffic does not keep `runUntilIdle()` busy and is not traced (set `net.traceBackground = true` to see it). |
| `net.schedule(delayMs, fn, { background? })` | Your own timed events (returns `{ cancel(), pending }`). |

All three `run…` calls return `{ events, idle, aborted }` and stop at an event cap instead of hanging.
A lesson never needs `setTimeout` for the network: do the action, run, read the result, then let the
diagram *replay* what happened at a speed a human can follow (section 5.2).

**The trace** (`net.trace`, newest last, capped at 20 000) is the record of everything. One `TraceEvent`:

| Field | Meaning |
|---|---|
| `kind` | `send` `forward` `flood` `mirror` (a frame is put on a link: these carry `linkId`), `receive`, `deliver`, `drop` (something is wrong: see `reason`), `ignore` (normal: not for this device), `learn`, `arp-update`, `ip-conflict`, `nat`, `link`, `storm` |
| `device`, `port` | Where it happened (device id, 1-based port) |
| `frameId` | One id per message from origin to destination: flooded copies and the frame a router sends on keep it. `0` for `link` / `storm` events |
| `wave` | Hop depth: the origin sends at wave 0, the next device receives and forwards at wave 1, … |
| `frame` | The frame on this hop (`type` `arp` \| `ipv4` \| `rt` …, `src`, `dst`, `vlan?`, `bytes`, `payload`) |
| `reason` | For `drop` / `ignore`: `no-link` `link-down` `powered-off` `port-blocked` `vlan-mismatch` `no-egress` `same-port` `mirror-port` `storm` `not-my-mac` `not-for-me` `not-my-ip` `no-ip` `ttl-expired` `no-route` `acl-deny` `arp-timeout` `no-listener` `unexpected` |
| `summary` | English one-liner. For the learner use `describeTrace(e, { network })` |
| `info` | Structured details (`learn` { mac, movedFrom? }, `arp-update` { ip, mac, oldMac? }, `ip-conflict` { ip, mac }, `nat` { field, from, to }, `link` { state, a, b }, drops: `nextHop`, `dst`, `rule`, `cause`, …) |
| `seq`, `tMs`, `vlan` | Sequence number, simulated time, VLAN the switch placed the frame in |

```ts
const mark = net.traceMark;
eng.ping('192.168.10.10', { count: 1 });
net.runUntilIdle();
const events = net.traceSince(mark);            // only what this ping caused
events.filter((e) => e.kind === 'drop');        // where did it die, and why (e.reason)
net.onTrace = (e) => { /* live feed */ };
```

## 3 API

Everything is exported from `@/sim/net`. Source files carry the full doc comments.

### 3.1 Addresses (`ipv4.ts`): pure functions

Parsers return `null` and predicates return `false` for bad input, so they can be fed straight from a text field.

| Function | Example |
|---|---|
| `parseIp(text)` → number \| null, `formatIp(n)`, `isValidIp(text)` | `isValidIp('192.168.1.256')` → false; leading zeros are rejected |
| `maskToPrefix(mask)`, `prefixToMask(prefix)`, `isValidMask(mask)`, `toPrefix(maskOrPrefix)` | `maskToPrefix('255.255.255.252')` → 30; `isValidMask('255.0.255.0')` → false |
| `networkOf(ip, mask)`, `broadcastOf(ip, mask)`, `sameSubnet(a, b, mask)` | `networkOf('192.168.10.37', 24)` → `'192.168.10.0'` |
| `hostRange(ip, mask)` → `{ network, broadcast, first, last, count, prefix }` | /24 → count 254; /30 → 2; /31 → 2 (RFC 3021); /32 → 1 |
| `parseCidr('10.20.0.0/24')` → `{ ip, network, prefix, mask }`, `cidrContains(cidr, ip)` | a bare address is a /32 |
| `isPrivate(ip)`, `isLinkLocal(ip)` | RFC 1918 / 169.254.0.0/16 |
| `validateHostConfig(ip, mask, gateway?)` → `HostConfigIssue[]` | codes: `invalid-ip` `invalid-mask` `invalid-gateway` `ip-reserved` `ip-is-network-address` `ip-is-broadcast-address` `gateway-outside-subnet` `gateway-equals-ip`; each has `field: 'ip' \| 'mask' \| 'gateway'` |
| `makeMac(n)`, `parseMac(text)`, `formatMac(mac, 'colon' \| 'dash' \| 'dot')`, `isBroadcastMac`, `isMulticastMac`, `isLocallyAdministeredMac`, `BROADCAST_MAC` | `parseMac('02-00-00-00-00-0a')` → `'02:00:00:00:00:0A'` |

### 3.2 `Network`

```ts
new Network({ stormThreshold?, maxTrace? })
```

| Member | Notes |
|---|---|
| `addDevice(dev)` → dev, `removeDevice(id)`, `device<T>(id)`, `devices` | |
| `connect(a, b, { id?, kind?: 'copper' \| 'fiber' \| 'wireless', latencyMs?, speedMbps? })` → `Link` | Throws for an unknown device / port or a port already in use: check `linkAt(ref)` first when the learner picks the ports |
| `disconnect(linkId)` | Removes the cable |
| `setLinkUp(linkId, up)` | Unplug / replug but keep the cable in the topology. Frames in flight are lost |
| `link(id)`, `links`, `linkAt('sw1:3')`, `peerOf('sw1:3')`, `endpoint(ref)` | A `Link` has `a`, `b`, `kind`, `up` (plugged in) and `operational` (plugged in, both devices powered, both ports enabled) |
| `timeMs`, `run(untilMs)`, `runFor(ms)`, `runUntilIdle()`, `idle`, `schedule(…)` | Section 2 |
| `trace`, `traceMark`, `traceSince(mark)`, `clearTrace()`, `onTrace`, `traceBackground` | Section 2 |
| `stats` | `framesSent`, `transmissions`, `framesDelivered`, `framesDropped`, `events`, `storm`, `stormCopies`, `stormsDetected`, `traceTrimmed` |
| `probeBroadcast(from, { vlan? })` → `{ reached, switches, loop, copies }` | Follows a broadcast **without sending anything**: which hosts and routers would it reach, is there a loop. The cheapest task check for cabling and VLAN exercises |
| `onTopologyChange(cb)` → unsubscribe | Cable, power or port-state changes |

Every device (`NetDevice`) has `id`, `name` (display name), `type` (`'host' \| 'switch' \| 'router'`),
`ports` (`{ index, name, mac, linkId }`), `powered` (set `false`: it drops everything and its links
go down) and `linkUp(port = 1)` (the link LED).

### 3.3 `Host`: PC, PLC, HMI, remote I/O, server

```ts
new Host({ id, name?, ip?, mask?, gateway?, mac?, role?, interfaces?, gratuitousArp? })
```

**Settings**

| Member | Notes |
|---|---|
| `ip`, `mask`, `gateway` (read) · `configure({ ip?, mask?, gateway? }, port = 1)` → `HostConfigIssue[]` | Malformed values (`invalid-…`) are rejected and nothing changes. Well-formed mistakes (gateway outside the subnet, the broadcast address…) **are applied** and reported, because that is the situation the lesson wants to show. An empty `ip` unconfigures the interface. Changing the address announces it (gratuitous ARP) |
| `configIssues(port = 1)` | The issues of the present settings |
| `routeTo(dst)` → `{ port, nextHop, direct } \| null` | The host's own decision: neighbour or gateway |
| `ipConflict` → `{ ip, mac, tMs } \| null` | Another MAC address uses this host's address |
| `iface(ref = 1)` | `{ ip, mask, gateway, mac, name, configured }`; hosts may have several `interfaces` (they do not route between them) |

**Ping**

```ts
const job = host.ping('192.168.10.10', { count: 4, timeoutMs: 1000, intervalMs: 1000, ttl: 64, onResult, onDone });
net.runUntilIdle();
job.results;   // PingResult[]: { seq, status, rttMs?, ttl?, hops?, from?, code? }
job.ok;        // done and every echo answered;  also: done, sent, received, lossPercent, avgRttMs, cancel()
```

`status`: `reply` · `timeout` (the request left, nothing came back) · `unreachable` (the next hop
did not answer ARP: `from` is this host; or a router reported it: `from` is the router, `code`
`net-unreachable` / `host-unreachable`) · `no-route` (other subnet and no usable gateway: no frame
leaves the host) · `ttl-exceeded`.

**Services: request / response with an opaque payload** (Modbus TCP, OPC UA, HTTP… the caller defines the bytes)

```ts
plc.listen('tcp', 502, (req) => {                // req: { proto, src, sport, dst, dport, data, label?, tMs, reply() }
  return handleModbus(req.data);                 // return the response payload …
});                                              // … or return undefined and call req.reply(data, label?) later (a gateway)
const job = eng.request('192.168.10.10', 502, adu, { label: 'Modbus FC03', timeoutMs: 1000, proto: 'tcp', onDone });
net.runUntilIdle();
job.status;    // 'ok' | 'timeout' | 'refused' | 'unreachable' | 'no-route'   ('pending' before the run)
job.response;  // whatever the handler returned, unchanged
job.rttMs; job.detail; job.stage;                // stage of a timeout: 'arp' | 'connect' | 'response'
```

`data` travels unchanged in both directions; `label` names the message in trace summaries, packet
captures and on the moving frame in `NetDiagram` (`TCP 192.168.10.200:49152 → 192.168.10.10:502 Modbus FC03`).
`refused` = the host is there but nothing listens on the port (TCP reset; UDP: ICMP port unreachable);
`timeout` = nobody there, a firewall dropped it, or the answer could not get back.
`unlisten(proto, port)`, `listening` (`['tcp:502']`).

**Packet capture** (promiscuous: everything that reaches the host, whoever it is addressed to)

```ts
laptop.startCapture();                           // { clear?: boolean }
// … traffic …
laptop.capture.frames;                           // CapturedFrame[]: { tMs, port, src, dst, vlan?, type, bytes, summary, frame }
laptop.capture.frames.some((f) => f.summary.includes(':502 Modbus'));   // port-mirroring task: the laptop saw Modbus TCP
laptop.stopCapture(); laptop.clearCapture();     // capture.enabled, capture.limit (2000)
```

`summary` is `describeFrame(frame)` (English); `describeFrameZh(frame)` gives the zh-TW sentence.
On an ordinary switch port a host only captures broadcasts and its own traffic; on a mirror
destination port it sees the mirrored conversation.

**ARP and raw frames**: `arpTable()` → `{ ip, mac, ageS, port, static }[]`, `arpLookup(ip)`,
`clearArp()`, `setStaticArp(ip, mac)`, `announce()` (gratuitous ARP), `arpTimeoutMs` (60 000),
`arpWaitMs` (1000), `ttl` (64); `sendFrame(dstMac, 'rt', payload)` and `onFrame(handler)` for
layer-2 real-time frames (used by `CyclicConnection`).

### 3.4 `Switch`

```ts
new Switch({ id, name?, ports = 8, managed = true, agingMs = 300000 })
```

| Member | Notes |
|---|---|
| `portConfig(port)` → `{ enabled, mode: 'access' \| 'trunk', pvid, allowed: number[] \| 'all', native }` · `setPortConfig(port, patch)` | Access port: untagged, VLAN = `pvid`. Trunk: carries `allowed` tagged, `native` untagged. Throws for invalid VLAN ids and on an unmanaged switch. `enabled: false` takes the link down |
| `vlans()`, `vlanMembers(vlan)` → `{ port, tagged }[]` | |
| `macTable(vlan?)` → `{ mac, port, vlan, ageS }[]`, `lookup(mac, vlan = 1)`, `clearMacTable(port?)`, `macMoves` | Learned from source addresses, aged out after `agingMs`, flushed when a link goes down or a port changes state |
| `setMirror({ source: number \| number[], destination, direction?: 'rx' \| 'tx' \| 'both' } \| null)`, `mirror` | The destination port carries the copies and nothing else |
| `portState(port)` → `'forwarding' \| 'blocking' \| 'disabled'`, `setPortState(port, state)` | Normally set by the redundancy classes; `disabled` = no link or switched off |
| `counters(port)` → `{ rx, tx, drops }`, `resetCounters()` | |
| `managed`, `congested` | An unmanaged switch forwards and learns, passes VLAN tags through, and has nothing to configure. `congested` is true during a broadcast storm: the switch then drops all traffic |

Behaviour: the first frame to an unknown address is flooded, the reply is forwarded to one port; a
frame is never sent back out of its ingress port; VLANs are isolated on one switch and across
trunks; broadcasts go to all ports of the VLAN.

### 3.5 `Router` (also the firewall and NAT device)

```ts
new Router({ id, name?, interfaces: [{ name, ip, mask }], routes?: [{ dst: '10.30.0.0/24', via: '10.20.0.2' }],
             firewall?: { defaultPolicy?: 'allow' | 'deny', rules?: FirewallRule[] }, nat?: NatRule[] })
```

| Member | Notes |
|---|---|
| `configure(iface, { ip?, mask? })`, `iface(name)`, `interfaces` | Interface names double as port names: `'r1:ot'` |
| `routes()` → `{ dst, via, iface, kind: 'connected' \| 'static', usable }[]`, `setRoutes`, `addRoute`, `removeRoute(dst)`, `lookupRoute(dst)` | Longest prefix wins; a connected route disappears while its interface has no link |
| `firewall` → `{ defaultPolicy, rules: (FirewallRule & { hits })[], defaultHits, log }`, `setFirewall({ defaultPolicy?, rules? })`, `addRule(rule, index?)`, `removeRule(index)` | `FirewallRule`: `{ action: 'allow' \| 'deny', src, dst, proto: 'any' \| 'icmp' \| 'tcp' \| 'udp', dport?: number \| [from, to], comment? }`; `src` / `dst` are a CIDR block, one address or `'any'`. Invalid rules throw (`checkFirewallRule(rule)` gives the reason as text) |
| `evaluate({ src, dst, proto, dport? })` → `{ action, ruleIndex: number \| 'default', rule? }` | Tests a packet against the rules **without sending anything and without counting a hit**. Free functions: `evaluateRules(rules, defaultPolicy, packet)`, `ruleMatches(rule, packet)` |
| `resetHits()`, `clearFirewallLog()` | `rules[i].hits` / `defaultHits` count the new connections each rule decided; `log` lists denied packets `{ tMs, src, dst, proto, sport?, dport?, ruleIndex, inIf, outIf }` |
| `setNat(rules)`, `nat` | `{ type: 'static', inside, outside }` (1:1, single address or equal-sized blocks), `{ type: 'port-forward', proto, outsidePort, toIp, toPort?, outsideIp? }`, `{ type: 'masquerade', outIf }` |
| `connections()` → `{ proto, src, sport, dst, dport, natSrc, natSport, natDst, natDport, idleS }[]`, `flushConnections()`, `connTimeoutMs` | Stateful: the first packet of a connection is checked against the rules, its answers are let back in |

The firewall filters **forwarded** traffic only (the router itself still answers pings), is first-match,
and with port forwarding or 1:1 NAT it matches the *translated* destination. TTL is decremented;
an expired TTL or a missing route is reported to the sender by ICMP. Broadcasts and layer-2
real-time frames are not forwarded.

### 3.6 Redundancy (`redundancy.ts`)

| Export | Notes |
|---|---|
| `RECOVERY_PROFILES[protocol]` → `{ name, standard, topology, minMs, maxMs, typicalMs, guaranteed, options?, note }` | `stp` 30–50 s, `rstp` typically 1 s (not guaranteed), `mrp` 500 / 200 / 30 / 10 ms classes (default 200, guaranteed by IEC 62439-2), `ring-proprietary` 20–50 ms, `dlr` < 3 ms, `prp` / `hsr` 0 ms. Only the MRP classes and the zero of PRP/HSR are limits from a standard |
| `computeSpanningTree(net, { priorities?, portPriorities?, pathCosts? })` → `{ root, roots, bridges, blocked, converged }` | The tree RSTP converges to: lowest priority (then MAC) is root; `bridges[id]` has `isRoot`, `rootPort`, `rootPathCost`, `ports[]` with `role` (`root` `designated` `alternate` `backup` `disabled`) and `state`. `stpPort(tree, 'sw3:7')` looks one port up |
| `applySpanningTree(net, tree?)`, `clearRedundancy(net)` | Put a tree into effect once / make every port forward again |
| `new SpanningTreeProtocol(net, { protocol?: 'rstp' \| 'stp', recoveryMs?, priorities?, onChange? })` | Keeps the tree current: after a topology change, ports that must block do so at once, ports that take over forward `recoveryMs` later. `tree`, `converging`, `recoveries`, `enabled`, `priority(id)`, `setPriority(id, p)`, `reconverge()`, `destroy()` |
| `new RingRedundancy(net, { members, protocol?: 'mrp' \| 'ring-proprietary' \| 'dlr', recoveryMs?, onChange? })` | `members: { sw1: { role: 'manager', ports: [8, 7] }, sw2: { role: 'client', ports: [7, 8] }, … }`. While the ring is closed the manager blocks its **second** ring port; after a ring link fails it opens that port `recoveryMs` later. `status` (`valid`, `issues`, `closed`, `order`, `links`, `brokenLinks`), `blocked`, `recovering`, `recoveries`, `lastFailureMs`, `lastRecoveredMs`, `enabled`, `setMembers()`, `destroy()` |
| `validateRing(net, members)`, `ringStatus(net, members)` | Issue codes: `too-few-members` `no-manager` `multiple-managers` `unknown-switch` `not-managed` `invalid-port` `port-not-connected` `port-leaves-ring` `not-one-ring` |
| `findForwardingLoop(net)` → switch ids \| null | Is there a loop among forwarding ports right now |
| `simulateFailover(net, { linkId, protocol, cyclic: { periodMs, watchdogFactor }, recoveryMs? })` → `{ recovered, standby, recoveryMs, lostCycles, watchdogMs, watchdogTripped, minWatchdogFactor }` | A calculation, nothing changes: "would the I/O connection survive this cable failing?" |
| `rstpPathCost(speedMbps)`, `isValidBridgePriority(p)` | 100 Mbit/s → 200 000; priorities 0…61440 in steps of 4096 |

### 3.7 `CyclicConnection`: cyclic I/O between a controller and a device

The abstraction behind PROFINET IO / EtherNet/IP implicit messaging: find the device by **name**,
compare the **modules**, then exchange data every `periodMs`; each side gives up after
`watchdogFactor` missing cycles in a row.

```ts
const io = new CyclicConnection(net, {
  controller: plc, device: rio, periodMs: 8, watchdogFactor: 3,
  expected: { name: 'rio1', modules: ['DI8', 'DO8'] },     // the controller's project
  actual: { name: 'rio1', modules: ['DI8', 'DO8'] },       // the real device (default: a copy of expected)
});
io.start();
net.runUntilIdle();      // the handshake (traced): io.state === 'running'
io.outputs = [1, 0, 1];  // any value; sent every cycle
net.runFor(100);         // cyclic data needs run()/runFor()
io.deviceOutputs;        // [1, 0, 1]   (null once the device is in its safe state)
```

| Member | Notes |
|---|---|
| `state` | `stopped` · `connecting` · `running` · `failed` (the controller keeps retrying every `retryMs`, default 1000) |
| `failure`, `failureDetail`, `moduleDiff` | `no-response` (off, unplugged, other VLAN, behind a router: layer 2 only) · `name-mismatch` · `module-mismatch` (`moduleDiff`: `{ slot, expected, actual }[]`) · `watchdog` |
| `deviceState` | `idle` · `running` · `safe` (its own watchdog expired: outputs at substitute values) |
| `outputs` / `deviceOutputs`, `inputs` / `controllerInputs` | What one side sends / what the other last received |
| `periodMs`, `watchdogFactor`, `watchdogMs`, `missed`, `expected`, `actual` | Writable while running; `expected` / `actual` apply to the next attempt (`restart()`) |
| `stats`, `history` | `connects`, `watchdogTrips`, `sent` / `received` / `lost` per side; `history`: `{ tMs, state, failure }[]` |
| `start()`, `restart()`, `stop()`, `destroy()`, `onChange` | `onChange` fires when `state`, `failure` or `deviceState` changes |

Timing: with factor 3 a gap of one or two cycles is survived; the third missing cycle trips the
watchdog (3.5 periods after the last frame that arrived).

### 3.8 zh-TW wording (`describe.ts`) and playback steps (`playback.ts`)

| Function | Result |
|---|---|
| `describeTrace(e, { network? })` | One sentence for one event: `SW1 學到 02:00:00:00:00:01 在 port 1（VLAN 1）` |
| `traceSteps(events)` → `TraceStep[]` | Groups a trace into steps `{ moving, frameId, wave, events }`: the frames that travel together (the copies of a flood) form one *moving* step, what happens on arrival forms the next step |
| `describeStep(step, { network?, verbose? })` → `{ text, event }[]` | The log lines of one step; the copies of a flood become one sentence (`SW1：這是廣播訊框，從 port 2、3 泛洪 (flood) 出去…`), plain arrivals are left out unless `verbose` |
| `describeFrameZh(frame)`, `shortFrameLabel(frame)` | Sentence / a few characters for a packet label (`ARP 請求`, `Ping`, the request's `label`) |
| `describePingResult(result, target)`, `describePingSummary(job)` | `回覆自 192.168.10.10：時間=0.8 ms TTL=64`; packet statistics |
| `describeRequest(job)`, `describeHostConfigIssue(issue)`, `describeVerdict(verdict)`, `describeCyclic(conn)`, `describeRingIssue(issue, { network? })` | |
| `REASON_ZH`, `PORT_STATE_ZH`, `STP_ROLE_ZH`, `CYCLIC_FAILURE_ZH` | Lookup tables for legends and table cells |

Pass `{ network: net }` so that sentences use display names (`SW1`) and router interface names
instead of ids and port numbers.

## 4 `NetDiagram`

```ts
import { NetDiagram } from '@/ui/netDiagram';     // not re-exported from '@/ui' yet

const d = new NetDiagram(parent, { width: 640, height: 330, onSelectNode: (id) => …, onSelectLink: (id) => … });
d.addZone({ id: 'ot', label: '控制網路 192.168.10.0/24', x: 8, y: 8, w: 430, h: 314, tone: 'accent' })
 .addNode({ id: 'sw1', kind: 'switch', label: 'SW1', x: 215, y: 160, ports: 8 })
 .addNode({ id: 'plc1', kind: 'plc', label: 'PLC1', sublabel: '192.168.10.10', x: 170, y: 258, size: 44 })
 .addLink({ id: 'L2', a: 'sw1:2', b: 'plc1' });
```

**Use the ids of the simulation** for nodes (device ids) and links (link ids): then `playTrace`
and `syncFromNetwork` need no mapping.

| Method | Notes |
|---|---|
| `new NetDiagram(parent, { width, height, onSelectNode?, onSelectLink?, connectable?, onConnect?, minScale?, maxScale?, ariaLabel? })` | `width` × `height` are viewBox units, about 1 unit = 1 CSS px. The drawing scales with its container between `minScale` (0.8) and `maxScale` (1.3); below that the container scrolls horizontally. `el` (container), `svg` |
| `addNode({ id, kind, label, sublabel?, x, y, ports?, size?, layout?, portSide?, labelSide? })` | `kind` is a `DeviceKind` icon. `x`, `y` = centre. `ports`: a count (`8` → ports `1`…`8`) or names (`['ot', 'it']`). See layout rules below |
| `updateNode(id, patch)`, `removeNode(id)`, `hasNode(id)`, `nodeIds` | Cables follow a moved node; removing a node removes its cables |
| `setNodeBadge(id, { text, tone? } \| null)` | Small pill at the corner (`IP 衝突`, `ROOT`, `VLAN 10`) |
| `setNodeStatus(id, 'ok' \| 'warn' \| 'error' \| 'off' \| null)` | Status dot; `off` also dims the device |
| `addLink({ id, a, b, kind?, label?, aSide?, bSide?, lane? })` | `a` / `b`: `'sw1:3'` plugs into that port box, `'plc1'` ends at the icon (or at its first port box). `kind`: `ethernet` (default) `fiber` `serial` `wireless` |
| `setLinkState(id, 'up' \| 'down' \| 'blocked' \| 'active', { blockedAt? })` | `down`: red, dashed, break mark. `blocked`: amber, dashed, ⊘ next to the blocked end (`blockedAt`: `'a'`, `'b'`, an endpoint or a node id; default: the middle). `active`: accent colour with flowing dashes |
| `setLinkLabel(id, text \| null)`, `removeLink(id)`, `hasLink(id)`, `linkIds`, `linkState(id)`, `linkEnds(id)` | |
| `addZone({ id, label, x, y, w, h, tone? })`, `removeZone(id)` | Dashed frame behind the devices. Tones: `ok` `warn` `danger` `muted` `accent` `data` |
| `syncFromNetwork(net)` | Sets every link that exists in both to `down` (not operational), `blocked` (a switch port at one end is blocking: ⊘ at that end) or `up`, and dims devices without power. Call it after anything that changes cabling, power or port states |
| `animate(linkId, { from, label?, tone?, durationMs? })` → `Promise<void>` | One frame along one cable; `from` is a node id, an endpoint or `'a'` / `'b'` |
| `playTrace(events, { speed?, filter?, onStep?, onEvent?, label?, tone?, hopMs?, maxSteps? })` → `Promise<void>` | Section 5.2. `playStep(step, opts)` plays a single step |
| `stop()`, `clearMarks()` | `stop()` ends all animations at once (their promises resolve); `clearMarks()` removes the ✕ marks |
| `select(id \| null, type?)`, `selected`, `pendingEndpoint`, `cancelConnect()` | `select()` highlights without calling the callbacks |
| `clear()`, `resize(width, height)`, `destroy()` | |

**Layout rules**

- A node with three or more ports, or a switch / router / firewall / gateway / serial server / AP
  with ports, is a **chassis**: small icon, label, and a row of port boxes with a link LED each
  (green: link up; amber: this end is blocked; dark: no link). Other nodes are an **icon** with the
  label underneath; an icon node may have one or two port boxes (`ports: 2`), by default on top
  (`portSide: 'bottom'` when its cables arrive from below).
- A cable leaves a chassis port upwards or downwards, towards its other end (`aSide` / `bSide`
  override). Cables between chassis in one row run parallel to the row; those that would lie on top
  of each other get their own lane automatically (`lane` overrides).
- Text widths are estimated, not measured: leave about 105 units between icons that show an IP
  address as sublabel, and check the result at 420 px and 1400 px (`node scripts/smoke.mjs --dev … --mobile`).
- Unknown ids in setters and `animate` log `console.warn('[falab] NetDiagram: unknown …')`, which
  makes the smoke test fail on a typo; duplicate ids and links to unknown nodes throw.

**Interaction and accessibility**: nodes and cables are buttons (`tabindex="0"`, Enter / Space,
`aria-label` with the link state in zh-TW, `aria-pressed` for the selection); hit targets are at
least 22 CSS px at the smallest scale (cables have a 28-unit wide invisible hit area). Animations
follow `prefers-reduced-motion`: with reduced motion (or a hidden / detached diagram) `animate` and
`playTrace` complete instantly and still report every event, so task logic never depends on animation.

**Selectors for Playwright / smoke checks** (scope them to one diagram: `page.locator('.fa-netdiag').nth(0).locator(…)`)

| Selector | What |
|---|---|
| `.fa-netdiag-box` / `svg.fa-netdiag.fa-surface` | Scroll container / the drawing (`role="group"`, `aria-label` = `ariaLabel`) |
| `[data-node="plc1"]` | A device (`.fa-netdiag__node`, `.is-icon` or `.is-chassis`). State classes: `.is-selected`, `.is-off`, `.is-pending`. Click it, or `focus()` + Enter |
| `[data-node="sw1"] [data-port="3"]` | A port box. `.is-on` = link LED lit, `.is-blocked` = amber LED, `.is-free` = no cable, `.is-pending` = first end of a cable being plugged |
| `[data-link="L2"]` | A cable. `.is-ethernet` `.is-fiber` `.is-serial` `.is-wireless`; `.is-up` `.is-down` `.is-blocked` `.is-active`; `.is-selected`. Click the middle of `[data-link="L2"] .fa-netdiag__linkline`, or `focus()` + Space |
| `[data-link="ring3"] .fa-netdiag__block`, `.fa-netdiag__break`, `.fa-netdiag__linklabel` | The ⊘ marker, the break mark, the label of a cable |
| `.fa-netdiag__pkt` | A frame in flight (count them mid-animation; none are left when `playTrace` has resolved) |
| `.fa-netdiag__drop`, `.fa-netdiag__pulse` | ✕ marks of dropped frames; the pulse on a device that accepted a frame |
| `.fa-netdiag__badge`, `.fa-netdiag__status.is-st-ok` (`-warn` `-error` `-off`) | Badges and status dots (drawn in a layer above the cables, not inside the node group) |
| `.fa-netdiag__zone`, `.fa-netdiag__rubber` | Zones; the rubber-band line while a cable is being plugged |

**Cabling mode** (`connectable: true`): free port boxes get a dashed outline and become buttons. The
learner clicks a free port, then another free port or a device without port boxes; Escape cancels.
`onConnect(a, b)` receives the two endpoints; **the diagram does not add the cable**. The lesson
decides:

```ts
onConnect: (a, b) => {
  if (net.linkAt(a) || net.linkAt(b)) return log.log('這個網路孔已經接了線', { level: 'warn' });
  const link = net.connect(a, b);                 // simulation first
  diagram.addLink({ id: link.id, a, b });         // then the drawing, with the same id
  checkTask();
},
onSelectLink: (id) => { net.disconnect(id); diagram.removeLink(id); checkTask(); },
```

## 5 Recipes for lesson authors

### 5.1 Driving the simulation from UI events

```ts
button(row, { label: 'Ping', onClick: () => { void ping(); } });
field.onChange → const issues = host.configure({ ip, mask, gateway });   // show with describeHostConfigIssue(issue), by issue.field
               → net.runUntilIdle();                                       // lets the gratuitous ARP (duplicate-address check) happen
               → refresh();                                                // diagram.syncFromNetwork(net), badges from host.ipConflict, …
link click     → net.setLinkUp(id, !net.link(id).up); diagram.syncFromNetwork(net);
```

Keep one `refresh()` that derives everything shown (link states, badges, pills, tables) from the
simulation; call it after every action. For cyclic I/O call `net.runFor(ms)` after each action (the
demo uses 1.5–2.5 s) and read `io.state`, `io.history`, `ring.lastRecoveredMs`.

### 5.2 Turning a trace into an animation and a log

```ts
async function ping(): Promise<void> {
  const run = ++runId;                              // a newer click supersedes this playback
  const mark = net.traceMark;
  const t0 = net.timeMs;
  const job = eng.ping(targetIp, { count: 1 });
  net.runUntilIdle();                               // the result exists now; what follows is presentation
  await diagram.playTrace(net.traceSince(mark), {
    speed: 1,
    onStep: (step) => {
      for (const line of describeStep(step, { network: net })) log.log(line.text, { t: `${(line.event.tMs - t0).toFixed(1)} ms` });
    },
  });
  if (run !== runId) return;                        // stopped or superseded: do not print a stale result
  log.log(describePingResult(job.results[0], targetIp), { level: job.ok ? 'ok' : 'error' });
}
```

What `playTrace` does: it stops a playback that is still running, removes old ✕ marks, groups the
events with `traceSteps()` and plays the steps in order. All transmissions of a *moving* step travel
at the same time (a flood fans out; overlapping labels are hidden until the copies separate). For
the other events: `drop` leaves a ✕ at the dropping device's end of the cable (tooltip: the reason
in zh-TW), `deliver` pulses the receiving device. `onStep` is called when a step begins, `onEvent`
for every event. `filter` selects events (e.g. only one `frameId`, or no ARP); `label` / `tone`
override the text and colour of the moving frame (default: `shortFrameLabel`, ARP amber, ICMP
accent, TCP/UDP green, real-time purple); `maxSteps` (default 120) caps the animated hops, the rest
is reported without animation, which keeps a broadcast storm from playing for minutes.

A step-by-step lesson keeps the steps and plays them on demand:

```ts
const steps = traceSteps(net.traceSince(mark));
button(row, { label: '下一步', onClick: async () => { const s = steps[i++]; if (s) { await diagram.playStep(s); show(describeStep(s, { network: net })); } } });
```

When the network changes while a playback runs (the learner unplugs a cable), call `diagram.stop()`
and `diagram.clearMarks()`: the trace on screen no longer describes the network.

### 5.3 Checking task conditions

Check the **simulation**, never the drawing.

| Task | Condition |
|---|---|
| "Give the PLC a valid address in the control network" | `validateHostConfig(h.ip, h.mask, h.gateway).length === 0 && sameSubnet(h.ip, '192.168.10.1', h.mask)` and `!h.ipConflict` |
| "Make ENG1 reach PLC1" | `const j = eng.ping(plc.ip, { count: 1 }); net.runUntilIdle(); j.ok` (do this inside the check: it costs nothing) |
| "Make ENG1 reach MES1 through the router" | same, plus `j.results[0].hops === 1` if the path matters |
| "Cable the devices to the switch" | `net.probeBroadcast('eng1').reached.includes('plc1')` (no frames, no time) |
| "Put the cameras in VLAN 20, separate from the PLCs" | `!net.probeBroadcast('cam1').reached.includes('plc1')` and `sw.portConfig(5).pvid === 20` |
| "Configure the trunk" | `sw.portConfig(8).mode === 'trunk'` and a ping between two hosts of the same VLAN on different switches is `ok` |
| "Mirror the PLC port to the laptop" | `sw.mirror?.destination === 8`; after some traffic `laptop.capture.frames.some((f) => f.frame.type === 'ipv4' && f.frame.payload.dport === 502)` |
| "Allow Modbus TCP from the office, block the rest" | `r.evaluate({ src: '10.20.0.50', dst: '192.168.10.10', proto: 'tcp', dport: 502 }).action === 'allow'` and `r.evaluate({ …, dport: 80 }).action === 'deny'`; or really send: `request(…).status` is `ok` / `timeout`, `r.firewall.rules[i].hits` |
| "Open the service" | `job.status === 'ok'`; `refused` means the port is closed, `timeout` that nothing came back |
| "No loop" / "there is a loop" | `findForwardingLoop(net) === null`, `net.probeBroadcast('sw1').loop`, after traffic `net.stats.storm` |
| "Make SW1 the root bridge" | `computeSpanningTree(net, { priorities }).root === 'sw1'` or `stp.tree.root`; blocked ports: `tree.blocked` |
| "Configure the ring" | `ring.status.valid && ring.status.closed`; `ring.blocked` → `[{ device, port }]` |
| "Choose a watchdog that survives a ring failure" | `!simulateFailover(net, { linkId, protocol: 'mrp', cyclic: { periodMs, watchdogFactor } }).watchdogTripped` |
| "Bring the I/O connection up" | `io.state === 'running'`; otherwise `io.failure` says what is wrong |

For 「看解答」 apply the configuration through the same public calls (`configure`, `connect`,
`setPortConfig`, `setFirewall`…) and call your `refresh()`.

## 6 Misconfiguration → symptom

All rows are covered by unit tests.

| Mistake | What the learner observes | In the data |
|---|---|---|
| No default gateway, target in another subnet | Ping fails immediately, no frame leaves the host | `status: 'no-route'`; drop `reason: 'no-route'`, `info.cause: 'no-gateway'` |
| Gateway address outside the own subnet | Same; the settings are flagged | `configure()` → `gateway-outside-subnet`; `info.cause: 'gateway-unusable'` |
| Gateway address in the subnet, but no router there | Other subnets: "host unreachable" from the PC itself after 1 s; neighbours still answer | `status: 'unreachable'`, `from` = own address; drop `arp-timeout` |
| Mask too wide on one side (A `/16`, B `/24` in another `/24`) | A → B: the request arrives, B cannot answer: timeout. B → A: no route | A: `timeout`; at B a drop `no-route`; B: `no-route` |
| Mask too narrow on one side (`/25`) | That side: no route to neighbours in the other half. The other side: timeout | `no-route` / `timeout` |
| Target address not in use (same subnet) | "Host unreachable" after the ARP wait (1 s) | `unreachable`, `code: 'host-unreachable'`, `from` = own address |
| Duplicate IP address | Both devices notice at once; other devices reach sometimes one, sometimes the other | `host.ipConflict` on both; `ip-conflict` trace events; ARP caches of others flip (`arp-update` with `oldMac`) |
| Host without an IP address | Does not answer ARP (others: unreachable), cannot ping (`no-route`) | `iface().configured === false`; `ignore` with `no-ip` |
| Far host has no gateway (path through a router) | Request arrives, the answer cannot return: timeout | `timeout`; drop `no-route` at the far host |
| Router has no route / no route back | "Network unreachable" from the router / timeout | `unreachable`, `code: 'net-unreachable'`, `from` = router; or `timeout` |
| Absent host behind a router | Timeout (the router's ARP stays unanswered) | drop `arp-timeout` at the router; `request` → `timeout`, `stage: 'connect'` |
| Cable unplugged | Link LEDs off, "host unreachable" | `host.linkUp()` false, `link.operational` false, drop `link-down` |
| Device without power | Its link goes down; a sender with a cached MAC address sees timeouts | `powered = false`; `link.up` true but `operational` false |
| Access ports in different VLANs | ARP is never answered: unreachable | `probeBroadcast().reached` does not contain the peer |
| VLAN missing from the trunk's allowed list | That VLAN is cut between the switches, the others work: unreachable | drop `no-egress` at the switch that cannot pass the VLAN on |
| Native VLAN differs at the two ends of a trunk | Two VLANs are joined: devices that should be separate see each other | `probeBroadcast` reaches the other VLAN |
| One end trunk, other end access | Tagged frames are discarded at the access port: unreachable | drop `vlan-mismatch` at the access port |
| Host plugged into a trunk port | Cannot use the tagged VLANs | — |
| Laptop on the mirror destination port tries to communicate | Nothing gets through: the port only carries copies | drop `mirror-port` at the switch; the laptop's ping is `unreachable` |
| Loop without redundancy protocol | Works until the first broadcast, then everything stops | `net.stats.storm`, `storm` trace event, switches `congested`, cyclic connections trip |
| Ring without a manager / with two managers | Loop (storm) / a stretch of the ring is cut off | `ring.status.issues`: `no-manager` / `multiple-managers` |
| Watchdog shorter than the redundancy recovery time | I/O connection drops at every ring failure, outputs go to the safe state, reconnects about 1 s later | `io.failure === 'watchdog'`, `io.deviceState === 'safe'`, `simulateFailover().watchdogTripped` |
| Wrong device name in the controller's project | Connection never comes up, although ping works | `io.failure === 'name-mismatch'` |
| Wrong module in a slot | Device answers but refuses | `module-mismatch`, `io.moduleDiff` |
| Controller and I/O device in different VLANs or behind a router | No response (the real-time protocol is layer 2) | `no-response` |
| Firewall rules in the wrong order | A broad deny (or allow) in front decides | `evaluate()` → `ruleIndex`; `rules[i].hits` |
| Service port closed vs. host absent | "Connection refused" immediately vs. timeout | `status: 'refused'` vs `'timeout'` (`stage`) |

## 7 What is modelled and what is not

**Modelled**: Ethernet frames with source / destination MAC, optional 802.1Q tag and size; ARP
(requests, replies, cache with ageing, gratuitous ARP, conflict detection); IPv4 forwarding
decisions on hosts and routers (same subnet vs. gateway, longest prefix, TTL, ICMP echo /
unreachable / time exceeded); switch learning, flooding, ageing, VLAN access and trunk ports,
port mirroring; stateful firewall with first-match rules; static NAT, port forwarding,
masquerading; broadcast storms; spanning tree and ring redundancy with recovery times; cyclic
real-time I/O with name and module check and watchdog; per-link latency (0.1 ms copper / fibre,
2 ms wireless), so round-trip times are plausible.

**Simplified**

- **TCP** is a handshake plus one request and one response: SYN, SYN-ACK, data, data (a closed port
  answers with RST). No ACK numbers, windows, retransmission, segmentation or connection teardown.
  UDP is one datagram each way.
- **Spanning tree is the converged result**, calculated from the topology (no BPDUs travel, no
  port-state machine). Recovery after a change is a single delay (`recoveryMs`): ports that must
  block do so at once, ports that take over wait. Real RSTP timing depends on the network.
- **Ring redundancy** follows MRP's behaviour (manager blocks one ring port, opens it after a
  failure) with the recovery time as a parameter; test frames and the MRP state machines are not
  simulated. DLR and vendor rings only differ by their recovery time. **PRP and HSR** exist as
  figures in `RECOVERY_PROFILES` and in `simulateFailover` only.
- **Cyclic I/O** is one generic protocol (identify by name → connect with module list → cyclic
  data), not PROFINET or EtherNet/IP byte for byte. Both sides use the same period.
- **Storms**: when one frame has been copied more often than a threshold (`max(200, 10 × links)`),
  the simulator declares a storm, stops multiplying the frame and marks the switches congested
  until the loop is broken. It does not simulate the bandwidth exhaustion itself.
- **Timing** is latency per hop only: no bandwidth, queues, collisions, duplex or cable length.
- A broadcast `ping`, IP fragmentation, DHCP, DNS, IPv6, IGMP, LLDP neighbours, QoS / priorities,
  link aggregation and port security are not modelled. Switches have no management IP address:
  model a "ping the switch" exercise with a host if needed.
- A router's firewall does not filter traffic to the router itself. `hops` in a ping result assumes
  the reply started with TTL 64. `findForwardingLoop` ignores VLANs (a loop in any VLAN counts).

**Deterministic**: no randomness, no wall-clock time. The same calls give the same trace, which
makes lessons reproducible and lets the 「看解答」 path be tested.

## 8 Tests

`npx vitest run src/sim/net`: 166 tests in 7 files (`ipv4`, `network`, `switch`, `router`,
`redundancy`, `cyclic`, `playback`), all with hand-checked expectations. They double as examples:
`network.test.ts` (ping trace, addressing mistakes, duplicate IP, services, capture),
`switch.test.ts` (learning, VLAN, trunk, mirroring, storms), `router.test.ts` (routing, firewall,
NAT), `redundancy.test.ts` (spanning tree, ring manager, failover), `cyclic.test.ts` (handshake,
watchdog). The diagram is exercised by `node scripts/smoke.mjs --dev net-diagram`.
