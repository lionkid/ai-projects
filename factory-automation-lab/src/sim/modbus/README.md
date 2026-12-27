# `@/sim/modbus` — Modbus RTU, Modbus TCP, gateway and device models

A DOM-free Modbus stack for the lessons on polling, data interpretation, troubleshooting and
commissioning. Frames are real bytes; on the serial side every frame travels bit by bit through
`@/sim/serial`, so **faults produce the symptom a commissioning engineer sees** — a slave with the
wrong baud rate is silent (timeout), two slaves with the same address collide (CRC / frame error),
a refused request comes back as an exception.

Live example and reference code: `#/dev/modbus-frames` (`src/dev/demos/modbus-frames.ts`) — a
master tool with three devices on an RS-485 bus, fault switches, and the same request through a
Modbus TCP gateway. The widget that draws the frames is `frameView` (`src/ui/frameView.ts`).

```ts
import { parseUartConfig } from '@/sim/serial';
import { RtuBus, TemperatureController, buildRequest, describeRtuFrame, describeRtuEvent, describeStatus } from '@/sim/modbus';
import { frameView } from '@/ui/frameView';

const tc = new TemperatureController({ unitId: 1 });
const bus = new RtuBus({ config: parseUartConfig('19200 8E1')! });   // no segment given = ideal wiring
bus.attach(tc.slave);

const pdu = buildRequest({ fc: 4, address: 0, quantity: 3 });         // read input registers 0–2
const tx = bus.transact(1, pdu);                                      // one request, one answer
tx.status;                // 'ok' | 'exception' | 'timeout' | 'crc-error' | 'frame-error' | 'broadcast'
tx.request.bytes;         // 01 04 00 00 00 03 B0 0B
tx.response?.bytes;       // 01 04 06 00 FA 00 00 00 01 79 47
tx.response?.parsed;      // { kind: 'registers', fc: 4, values: [250, 0, 1] }   → PV 25.0 °C, MV 0 %, status 0x0001
tx.totalMs;               // 18.5 ms: 4.58 request + 7.6 turnaround + 6.30 response

frameView(host, { title: '回應', bytes: tx.response!.bytes, fields: describeRtuFrame(tx.response!.bytes, 'response', { requestPdu: pdu }) });
for (const ev of tx.events) log.log(describeRtuEvent(ev), { t: `${ev.tMs.toFixed(2)} ms` });
statusPill.set(describeStatus(tx.status, tx.exceptionCode).title);
```

Everything is exported from `@/sim/modbus` (`index.ts`). Time is passed in and measured in
milliseconds (`…Ms`); nothing uses timers, the clock or `Math.random`. Diagnostics are codes plus
an English `detail`; zh-TW wording for learners lives only in `describe.ts`.

| File | Contents |
| --- | --- |
| `crc.ts` | CRC-16/Modbus |
| `pdu.ts` | function codes, limits, exceptions, request / response building and parsing |
| `adu.ts` | RTU frame (address + PDU + CRC) and TCP frame (MBAP header + PDU) |
| `codec.ts` | register ↔ value: int16/uint16/int32/uint32/float32/ascii, word order, scaling, reference numbers (40001 …) |
| `datastore.ts`, `slave.ts` | the four tables of a device and its request handling (exceptions in specification order) |
| `rtuBus.ts` | master ↔ slaves on one serial line, bit-accurate, with an event trace |
| `master.ts` | polling master with retries and statistics; cycle-time estimates |
| `tcp.ts`, `gateway.ts` | Modbus TCP client / server, and the TCP → RTU gateway |
| `devices.ts` | four device models with documented register maps |
| `describe.ts` | bytes → labelled fields for `frameView`; zh-TW texts for statuses and events |

## The facts the code is built on

- **CRC-16**: polynomial 0xA001 (reflected 0x8005), initial value 0xFFFF, sent **low byte first**.
  `11 03 00 6B 00 03` → CRC 0x8776 → on the wire `… 76 87`.
- **Data inside a register is big-endian** (high byte first). The order of the two *registers* of
  a 32-bit value is not defined by Modbus — see `WordOrder`.
- **Unit addresses** 1–247; 0 is broadcast (writes only, nobody answers); 248–255 reserved.
- **RTU framing**: frames are separated by ≥ 3.5 character times of silence; characters inside a
  frame follow each other within 1.5. Above 19200 bit/s the fixed values 1.75 ms / 0.75 ms apply.
  A character has 11 bits: 8E1 by default, 8N2 without parity (many devices also accept 8N1).
- **Modbus TCP**: port 502; MBAP header = transaction id (2) + protocol id (2, always 0) + length
  (2, counts unit id + PDU) + unit id (1); no CRC.
- **Addresses in the protocol are 0-based; reference numbers in manuals are 1-based**:
  holding register 40001 is address 0 of function 03.

| FC | Name | Table | Quantity per request |
| --- | --- | --- | --- |
| 01 | Read Coils 讀取線圈 | coils (0xxxx) | 1–2000 |
| 02 | Read Discrete Inputs 讀取離散輸入 | discrete inputs (1xxxx) | 1–2000 |
| 03 | Read Holding Registers 讀取保持暫存器 | holding registers (4xxxx) | 1–125 |
| 04 | Read Input Registers 讀取輸入暫存器 | input registers (3xxxx) | 1–125 |
| 05 | Write Single Coil | coils | value 0xFF00 = ON, 0x0000 = OFF |
| 06 | Write Single Register | holding registers | one 16-bit value |
| 15 (0x0F) | Write Multiple Coils | coils | 1–1968 |
| 16 (0x10) | Write Multiple Registers | holding registers | 1–123 |

Exception response = function code | 0x80, then one code: 01 illegal function, 02 illegal data
address, 03 illegal data value, 04 server device failure, 05 acknowledge, 06 server device busy,
0A gateway path unavailable, 0B gateway target device failed to respond.

## Frames: `crc.ts`, `pdu.ts`, `adu.ts`

```ts
const pdu = buildRequest({ fc: 3, address: 107, quantity: 3 });   // [0x03, 0x00, 0x6B, 0x00, 0x03]
buildRtuFrame(0x11, pdu);                    // 11 03 00 6B 00 03 76 87
buildTcpFrame(1, 0x11, pdu);                 // 00 01 00 00 00 06 11 03 00 6B 00 03
parseRtuFrame(bytes);                        // { unitId, pdu, crc, crcComputed, crcOk } | null (shorter than 4 bytes)
parseTcpFrame(bytes);                        // { transactionId, protocolId, length, unitId, pdu, lengthOk } | null
parseResponse([0x03, 0x06, 0x02, 0x2b, 0, 0, 0, 0x64], { fc: 3, address: 107, quantity: 3 });
                                             // { ok: true, response: { kind: 'registers', fc: 3, values: [555, 0, 100] } }
parseResponse([0x83, 0x02]);                 // { ok: true, response: { kind: 'exception', fc: 3, exceptionCode: 2 } }
validateRequest({ fc: 3, address: 0, quantity: 126 });   // { field: 'quantity', exception: 3, detail: '…' }
```

| Export | Purpose |
| --- | --- |
| `crc16Modbus(bytes, length?)`, `crcBytes(crc)`, `appendCrc(bytes)`, `checkCrc(frame)` | CRC value, its two bytes in wire order, frame with CRC, check |
| `crc16Trace(bytes)` | step-by-step register values (`before`, `afterXor`, `after` per byte) for a lesson on how the CRC builds up |
| `FC`, `FUNCTION_CODES`, `FUNCTIONS[fc]` | codes, and per code `{ name, zh, table, kind: 'read' \| 'write-single' \| 'write-multiple', maxQuantity }` |
| `TABLES[table]`, `LIMITS`, `COIL_ON`, `COIL_OFF` | the four tables (`zh`, reference `prefix`, read / write functions), quantity limits |
| `EXCEPTION`, `EXCEPTIONS[code]`, `exceptionInfo(code)` | exception codes with English and zh-TW names |
| `ModbusRequest` | `{ fc: 1–4, address, quantity }` · `{ fc: 5, address, value: boolean }` · `{ fc: 6, address, value }` · `{ fc: 15, address, values: boolean[] }` · `{ fc: 16, address, values: number[] }` |
| `buildRequest(req)` | request PDU. **Lenient on purpose**: it also encodes requests that break the limits, so a lesson can send them and watch the exception |
| `validateRequest(req)` | `null`, or which field is wrong and the exception a slave answers |
| `parseRequest(pdu)` | what a slave does: `{ ok: true, request }` or `{ ok: false, fc, exception, detail }` |
| `ModbusResponse`, `buildResponse(res)`, `buildException(fc, code)`, `isExceptionPdu(pdu)` | `kind`: `bits`, `registers`, `write-coil`, `write-register`, `write-multiple`, `exception` |
| `parseResponse(pdu, request?)` | decode a response; with the request it also checks the byte count and trims the padding bits of FC 01/02 |
| `buildRtuFrame`, `parseRtuFrame`, `buildTcpFrame`, `parseTcpFrame` | ADU ↔ bytes |
| `expectedResponsePduLength(requestPdu)`, `expectedRtuResponseLength`, `expectedTcpResponseLength` | length of the normal response (for timing estimates) |
| `u16`, `readU16`, `toInt16`, `toUint16`, `packBits`, `unpackBits`, `isSlaveAddress` | small helpers |
| `MODBUS_TCP_PORT`, `BROADCAST_ADDRESS`, `MIN_UNIT_ADDRESS`, `MAX_UNIT_ADDRESS`, `MAX_RTU_FRAME_BYTES` (256), `MAX_TCP_ADU_BYTES` (260), `MBAP_BYTES` (7) | constants |

## Interpreting registers: `codec.ts`

```ts
decodeRegisters([0x4366, 0x8000], 'float32');            // 230.5   (word order 'ABCD', the default)
decodeRegisters([0x8000, 0x4366], 'float32', 'CDAB');    // 230.5   (low word first — common on power meters)
encodeRegisters(-50, 'int16');                           // [0xFFCE]
toInt16(0xffce);                                         // -50
decodeRegisters([0x5443, 0x2d31, 0x3030], 'ascii');      // 'TC-100'
applyScale(253, 0.1);                                    // 25.3
allInterpretations([0x4366, 0x8000]);                    // every type × word order with `value` and `text` — the "which one looks right?" table
parseReference('40108');   // { table: 'holdingRegisters', address: 107, number: 108, readFunction: 3, digits: 5 }
toReference('holdingRegisters', 107);                    // '40108'  (pass 6 for six-digit references)
```

`WordOrder` names the byte sequence of a 32-bit value whose bytes are A B C D from most to least
significant: `ABCD` (big-endian), `CDAB` (word swap), `BADC` (byte swap), `DCBA` (little-endian);
`WORD_ORDER_INFO` has English and zh-TW names. `registerCount(type, textLength?)` tells how many
registers a type occupies. Reading only one half of a 32-bit value is possible and wrong — a
useful exercise.

## A device: `datastore.ts`, `slave.ts`

```ts
const store = new ModbusDataStore()
  .define({ table: 'holdingRegisters', address: 0, name: '設定溫度', unit: '°C', initial: 250, validate: (v) => v <= 4000 })
  .define({ table: 'inputRegisters', address: 0, name: '現在溫度', get: () => Math.round(oven.temperature * 10) })
  .define({ table: 'coils', address: 0, name: '運轉', onWrite: (v) => { oven.running = v === 1; } });
const slave = new ModbusSlave({ unitId: 7, name: '烤箱', store, supportedFunctions: [1, 3, 4, 5, 6] });

slave.process([0x04, 0x00, 0x00, 0x00, 0x01]);   // → [0x04, 0x02, 0x00, 0xFD]   response PDU
slave.process([0x06, 0x00, 0x00, 0x13, 0x88]);   // → [0x86, 0x03]   5000 refused by `validate`
slave.process([0x03, 0x00, 0x05, 0x00, 0x01]);   // → [0x83, 0x02]   no such register
slave.process([0x10, 0, 0, 0, 1, 2, 0, 1]);      // → [0x90, 0x01]   function 16 not supported
```

- `PointDef`: `{ table, address, name, unit?, writable?, initial?, get?, validate?, onWrite?, note? }`.
  `get` supplies a live value on every read; `validate` may return `false` (exception 03) or an
  exception code; `onWrite` runs after a master's write. Only defined addresses exist — a read that
  touches an undefined address is refused with exception 02, as on a real device.
- `ModbusDataStore`: `define`, `defineMany`, `has`, `point`, `points(table?)` (with current
  values, for a register-map table), `get` / `getBit` / `set` (the device's own access, no checks),
  `read` / `write` (a master's access → `{ ok: true, values }` or `{ ok: false, exception }`).
- `ModbusSlave`: `unitId` (writable — re-address a device), `name`, `store`,
  `supportedFunctions` (a `Set`), `forcedException` (set to 4 or 6 to make the device answer every
  request with that exception), `counters` (`requests`, `responses`, `exceptions`, `broadcasts`,
  `byFunction`), `lastRequest`, `lastResponse`, `process(pdu, { broadcast? })`.
- Checks happen in the order of the specification: function supported (01) → quantity / value /
  length (03) → addresses exist and are writable (02) → execution (04).

## The serial line: `RtuBus`

```ts
const bus = new RtuBus({ config, segment, rng: createRng(7) });       // segment: see @/sim/serial (optional)
const att = bus.attach(device.slave, { nodeId: 'S2', responseDelayMs: 5 });
att.config.baud = 9600;          // attachments are live: change settings to inject a fault
att.online = false;              // switched off
const tx = bus.transact(2, pdu, { timeoutMs: 1000 });
```

- `new RtuBus({ config, segment?, masterNodeId = 'master', rng?, broadcastDelayMs = 100 })`.
  Without `segment` the wiring is ideal. With one, the master and every attachment need a node
  with their id (`masterNodeId`, `nodeId`), and each link's bit error rate, polarity and idle
  state come from `linkQuality`.
- `attach(slave, { config?, nodeId?, responseDelayMs = 5, responseJitterMs = 1, online = true })`
  → `RtuAttachment` (default node ids `S1`, `S2` … in attach order); `detach(slave | attachment | nodeId)`.
- `transact(unitId, requestPdu, { timeoutMs = 1000, atMs? })` → `RtuTransaction`. Transactions are
  serialised on the bus clock `nowMs`; a request never starts before the previous one has ended
  plus 3.5 character times (`interFrameMs`). `flush()` forgets late responses that are still pending.

`RtuTransaction`:

| Field | Meaning |
| --- | --- |
| `status` | see below; `exceptionCode` when `exception`; `detail` in English |
| `request { bytes, pdu }` | the frame the master sent |
| `response? { bytes, unitId, pdu, parsed? }` | only for `ok` and `exception` |
| `seenByMaster?` | the bytes the master's UART actually read, whatever they were — show these for `crc-error` / `frame-error` |
| `requestMs`, `turnaroundMs?`, `responseMs?`, `totalMs` | time on the wire, slave reaction, response, sum; `startMs` is the bus time of the first bit |
| `events` | `RtuEvent { tMs, who, type, code?, detail, bytes?, nodes? }`, `tMs` counted from the first bit of the request |
| `slaves` | one `RtuSlaveView` per attached slave: `outcome`, the bytes it `received`, `parityErrors`, `framingErrors`, its `response` |

| `status` | What happened | Typical causes |
| --- | --- | --- |
| `ok` | valid response from the addressed slave | |
| `exception` | valid frame with function \| 0x80 | request refused: wrong address range, value, function |
| `timeout` | no character within `timeoutMs` after the request | wrong address, wrong baud / parity at the slave, swapped wires, power, slave too slow |
| `crc-error` | a frame arrived whose CRC is wrong | collision, noise, reflections |
| `frame-error` | characters with parity / framing errors, a frame that is too short, or an answer from the wrong unit / for the wrong function | collision, undefined idle level, a late answer to an earlier request |
| `broadcast` | unit 0: sent, nobody answers; the master pauses `broadcastDelayMs` | |

Slave outcomes (`RtuSlaveView.outcome`): `accepted`, `not-addressed`, `crc-error`, `char-error`
(parity / framing), `too-short`, `busy` (still working on the previous request), `nothing-received`,
`offline`, `not-connected` (no node with its id in the segment). Event types: `request`,
`request-end`, `slave-accept`, `slave-discard`, `slave-busy`, `response`, `response-end`,
`collision`, `glitch`, `master-rx`, `timeout`, `done`.

## Polling: `ModbusMaster`

```ts
const master = new ModbusMaster(bus, { timeoutMs: 200, retries: 1 });   // any ModbusTransport: RtuBus or ModbusTcpClient
master.addPoll({ id: 'pv', unitId: 1, fc: 4, address: 0, quantity: 3, intervalMs: 100 });
master.addPoll({ id: 'sv', unitId: 1, fc: 3, address: 0, quantity: 3, intervalMs: 500 });

const done = master.tick(simTimeMs);       // runs every poll that is due up to this time → MasterTransaction[]
master.stats('pv');                        // { polls, ok, exceptions, failures, timeouts, crcErrors, frameErrors, retries,
                                           //   consecutiveFailures, lastStatus, lastException, lastValues, lastUpdateMs, actualIntervalMs … }
master.cycleTimeMs;                        // time one pass over all enabled polls takes (null until each has run once)
master.execute(1, { fc: 6, address: 0, value: 800 }, simTimeMs);   // a one-off request, with the same retry rule
```

- Timeouts, CRC errors and frame errors are retried `retries` times (default 2); an exception is
  an answer and is never retried. `interPollDelayMs` adds a pause between transactions.
- When polls cannot keep their `intervalMs` (slow line, timeouts), `actualIntervalMs` shows what
  they really get — one dead slave with a 1 s timeout and 2 retries stalls every other poll for 3 s.
- `estimateRtuTransactionMs(requestPdu, cfg, responseDelayMs = 5)` and `estimatePollCycleMs(items,
  cfg, { responseDelayMs?, interPollDelayMs? })` give the arithmetic without a bus (request +
  3.5 char + delay + response + 3.5 char): reading 10 holding registers takes about 26 ms at
  19200 bit/s and 47 ms at 9600 bit/s. `frameBits(nBytes, cfg)` is bytes × bits per character.

## Modbus TCP and the gateway: `tcp.ts`, `gateway.ts`

```ts
// A device with its own Ethernet port:
const client = new ModbusTcpClient(new ModbusTcpServer(tc.slave));
const t = client.transact(255, pdu);       // TcpTransaction { status, request.bytes, response?.bytes, transactionId, totalMs … }

// Serial devices behind a gateway:
const gateway = new ModbusGateway({ ports: { COM1: bus }, routes: [{ unitIds: [1, 10], port: 'COM1' }], timeoutMs: 300, retries: 1 });
const viaGw = new ModbusTcpClient(gateway);
viaGw.transact(1, pdu);                    // ok — the gateway swaps the MBAP header for address + CRC and back
viaGw.transact(5, pdu, { timeoutMs: 2000 });   // exception 0B after 2 × 300 ms: routed, but nobody answered
viaGw.transact(20, pdu);                   // exception 0A at once: no route for unit 20
gateway.last;                              // GatewayResult { status, events, attempts, rtuRequest, rtuResponse, exceptionSource … }
```

- `ModbusTcpServer(target, { acceptUnitIds = [255, 0, 1], processingMs = 2 })` answers only the
  listed unit ids (`'any'` for all); a request for another unit id is ignored and the client times
  out. `handleTcpAdu(target, adu, opts)` is the same logic as a function; its `status` also covers
  `bad-protocol`, `bad-length` and `too-short`.
- `ModbusTcpClient(endpoint, { latencyMs = 1, firstTransactionId = 1 })`; `transact(unitId, pdu,
  { timeoutMs = 1000, atMs? })`. Statuses are the same `TransactionStatus` values (a TCP client
  never reports `crc-error`). Without `atMs` the request leaves as soon as client and endpoint are
  free; with it, a request that reaches a gateway whose serial port is still busy waits there, and
  the wait counts towards `totalMs` — two SCADA clients sharing one gateway.
- `ModbusGateway({ ports, routes, timeoutMs = 1000, retries = 0, processingMs = 1 })`: first
  matching route wins. No route → exception **0A** immediately. Timeout, CRC error or frame error on
  the serial side → retried, then exception **0B**. An exception from the slave passes through
  unchanged and is not retried (`exceptionSource: 'slave' | 'gateway'` tells them apart). Unit id 0
  → broadcast on every port, no TCP response. Malformed ADUs are discarded.
- The classic configuration trap is built in: the client's timeout must be longer than the
  gateway's `timeoutMs × (1 + retries)`, otherwise the client reports a timeout and never sees 0B.
- `GatewayEvent { tMs, type, code?, detail, bytes?, unitId?, port?, attempt? }` with types
  `tcp-request`, `discard`, `no-route`, `route`, `serial-request`, `serial-result`, `retry`,
  `target-failed`, `tcp-response`, `no-response`; `tMs` counts from the arrival of the TCP request.

## Device models: `devices.ts`

Four `SimDevice`s: `{ kind, model, zh, slave, registers, tick(dtS) }`. Attach `device.slave` to a
bus or wrap it in a `ModbusTcpServer`; call `tick(dtS)` to advance the process. `registers` is the
"data sheet" (`RegisterDoc[]`: `table, address, reference, name, zh, type, length, wordOrder?,
scale?, unit?, access, min?, max?, note?`). `decodeByDoc(doc, rawRegisters)` turns raw values into
the engineering value, `readDocValue(device, doc)` reads it straight from the device (the "truth"
to compare a learner's reading with), `findDoc(device, 'Voltage')` looks a point up by its English
name. Model names are invented; the layouts are typical of each device class.

**`TemperatureController` — TC-100 溫度控制器** (`{ unitId, name?, ambientC = 25, temperatureC?, setpointC = 60 }`;
all eight function codes). On/off control with hysteresis on a first-order oven model
(`heaterRiseC` 250, `timeConstantS` 60); fields `temperatureC`, `ambientC`, `sensorFault`, `heating`;
accessors `setpointC`, `running`, `alarmLimitC`, `hysteresisC`, `alarm`, `statusWord`.

| Reference | Address | Point | Format | Access |
| --- | --- | --- | --- | --- |
| 30001 | IR 0 | 現在溫度 PV | int16 × 0.1 °C (sensor fault: 0x7FFF) | R |
| 30002 | IR 1 | 輸出量 MV | uint16 × 0.1 % | R |
| 30003 | IR 2 | 狀態字 | bit0 running, bit1 heater, bit2 high alarm, bit3 sensor fault | R |
| 40001 | HR 0 | 設定溫度 SV | int16 × 0.1 °C, 0…4000 (else exception 03) | RW |
| 40002 | HR 1 | 高溫警報值 | int16 × 0.1 °C, 0…5000, initially 1500 | RW |
| 40003 | HR 2 | 遲滯 | uint16 × 0.1 °C, 1…200, initially 10 | RW |
| 40101–40103 | HR 100–102 | 機種名稱 | ASCII `TC-100`, two characters per register (write: exception 02) | R |
| 00001 | coil 0 | 運轉／停止 | 1 = run | RW |
| 10001–10003 | DI 0–2 | 加熱輸出、高溫警報、感測器異常 | bits | R |

**`PowerMeter` — PM-210 電力錶** (`{ unitId, name?, wordOrder = 'CDAB', loadKw = 3.3, voltageV = 220,
frequencyHz = 60, seed = 7 }`; FC 03, 04, 06, 16 only → FC 01 gives exception 01). Values carry a
little deterministic measurement noise. `registers` follows the current `wordOrder`.

| Reference | Address | Point | Format | Access |
| --- | --- | --- | --- | --- |
| 30001 | IR 0–1 | 電壓 | float32, V | R |
| 30003 | IR 2–3 | 電流 | float32, A | R |
| 30005 | IR 4–5 | 有效功率 | float32, kW | R |
| 30007 | IR 6–7 | 功率因數 | float32 (0.92) | R |
| 30009 | IR 8–9 | 頻率 | float32, Hz | R |
| 30011 | IR 10–11 | 累積電能 | uint32 × 0.01 kWh | R |
| 40001 | HR 0 | 位元組順序設定 | 0 = ABCD, 1 = CDAB (factory), 2 = BADC, 3 = DCBA; other values exception 03 | RW |

**`VariableFrequencyDrive` — VFD-07 變頻器** (`{ unitId, name?, maxFrequencyHz = 60, ratedCurrentA = 7.5,
commTimeoutS = 0 }`; FC 03, 06, 16 only). The output ramps to the reference with the acceleration /
deceleration times; fields `outputHz`, `load` (0…1), `faultCode`; accessors `referenceHz`, `running`,
`outputCurrentA`, `statusWord`; `trip(code)` forces a fault. With `commTimeoutS > 0` a running
drive trips with fault 3 when no request reaches it for that long. Constants `VFD_CONTROL`,
`VFD_STATUS`, `VFD_FAULT`.

| Reference | Address | Point | Format | Access |
| --- | --- | --- | --- | --- |
| 48193 | HR 0x2000 | 控制字 | bit0 run, bit1 reverse, bit7 fault reset (self-clearing); other bits must be 0 | RW |
| 48194 | HR 0x2001 | 頻率命令 | uint16 × 0.01 Hz, 0…6000 | RW |
| 48195 | HR 0x2002 | 加速時間 | uint16 × 0.1 s, 1…6000, initially 50 | RW |
| 48196 | HR 0x2003 | 減速時間 | uint16 × 0.1 s, 1…6000 | RW |
| 48449 | HR 0x2100 | 狀態字 | bit0 running, bit1 reverse, bit2 at reference, bit3 fault | R |
| 48450 | HR 0x2101 | 輸出頻率 | uint16 × 0.01 Hz | R |
| 48451 | HR 0x2102 | 輸出電流 | uint16 × 0.1 A | R |
| 48452 | HR 0x2103 | 故障碼 | 0 none, 1 overcurrent, 2 overvoltage, 3 communication loss | R |

**`RemoteIo` — RIO-8 遠端 I/O 模組** (`{ unitId, name? }`; FC 01, 02, 04, 05, 15 only). `setInput(i, on)`,
`setAnalog(i, mA)`, `outputs`, `inputs`, `analogMa`.

| Reference | Address | Point | Format | Access |
| --- | --- | --- | --- | --- |
| 00001–00008 | coils 0–7 | 數位輸出 DO0–DO7 | bits | RW |
| 10001–10008 | DI 0–7 | 數位輸入 DI0–DI7 | bits | R |
| 30001–30002 | IR 0–1 | 類比輸入 AI0、AI1 | uint16 in µA (4000 = 4 mA, 20000 = 20 mA; clipped to 0…22000) | R |

## Showing frames: `describe.ts` and `frameView`

```ts
const fields = describeRtuFrame(bytes, 'response', { requestPdu, pointName: (table, address) => myNames.get(`${table}:${address}`) });
const view = frameView(host, { title: '回應（從站 → 主站）', bytes, fields, onSelect: (f) => … });
view.set(nextBytes, describeTcpFrame(nextBytes, 'request'));   // another frame in the same view
view.highlight('crc');                                          // point at a field from the lesson text
view.clear('（逾時：沒有收到任何位元組）');
```

- `describeRtuFrame(bytes, role, context?)`, `describeTcpFrame(bytes, role, context?)` and
  `describePdu(pdu, role, context?, at?)` return `FrameField[]`: `{ key, label, start, length,
  valueText, note, tone, numeric? }`. The fields always cover the frame completely and never throw,
  whatever the bytes are — damaged frames get `malformed` fields in the error tone. (`numeric:
  false` marks checksums and unparsable bytes, for which `frameView` shows no decimal value.)
- Keys: `address`, `function`, `startAddress`, `quantity`, `byteCount`, `value`, `reg0`…, `bits0`…,
  `exceptionCode`, `crc`, `data`, `malformed`; TCP adds `transactionId`, `protocolId`, `length`,
  `unitId`. Tones: `addr`, `fc`, `data`, `crc`, `mbap`, `error` (`FRAME_TONE_LABELS` has the zh-TW
  legend texts).
- Give `requestPdu` when describing a response: the registers are then labelled with their
  addresses (`暫存器 107`) and reference numbers instead of `第 1 個暫存器`. `pointName` adds the
  device's own name for a point to the note.
- A wrong CRC, an illegal quantity, a reserved address, an FC 05 value other than FF00 / 0000 and
  an exception response are marked in the error tone, each with the reason in `note`.
- `describeStatus(status, exceptionCode?)` → `{ title, text, hints[] }`; `describeException(code)` →
  `{ name, zh, hint }`; `describeRtuEvent(ev)`, `describeGatewayEvent(ev)`, `describeSlaveOutcome(outcome)`
  → one zh-TW line each.
- `frameView(parent, { title?, bytes, fields, showIndex?, compact?, onSelect?, emptyText?, hint? })`
  → `{ el, set(bytes, fields, title?), highlight(key | null), clear(emptyText?) }`. It is
  protocol-neutral (any `fields` of that shape work), wraps on narrow screens, and is operated by
  pointer, touch or keyboard (Tab, ← →, Home / End, Enter / Space, Esc). `frameLegend(parent,
  [{ tone, label }])` draws matching colour chips and `FRAME_TONE_COLORS` exposes the CSS colours.
  Import it from `@/ui/frameView`.

## Fault → symptom

What the simulation produces (three or four devices on one bus; "→ TCP" is what a client behind
the gateway gets once the retries are used up).

| Fault | What the slaves do | Master sees | → TCP |
| --- | --- | --- | --- |
| Request to an address nobody has | all: `not-addressed` | `timeout` | exception 0B (0A if the unit id has no route) |
| Slave at another baud rate | that slave: `char-error` on garbage bytes, silent | `timeout` for that address only | 0B |
| Slave with another parity / stop-bit setting | right bytes but parity or framing errors → dropped | `timeout` for that address only | 0B |
| Slave switched off (`online = false`, or its node `powered: false`) | `offline` | `timeout` | 0B |
| Slave missing from the segment's nodes | `not-connected` | `timeout` | 0B |
| D0/D1 swapped at one slave | it reads inverted bits (`3F FF FF …`) → `char-error` | `timeout` for that address | 0B |
| D0/D1 swapped at the master | every slave reads inverted bits and drops the frame | `timeout` for all addresses | 0B |
| Two slaves with the same address | both `accepted`, both answer → `collision` | `frame-error` (mostly) or `crc-error`; with back-to-back polling the next request can run into the tail of the jam and time out | 0B |
| Illegal address / quantity / value, unsupported function | `accepted`, answers an exception | `exception` 02 / 03 / 01 — communication itself is fine | passed through (source `slave`) |
| Slave slower than the master's timeout | `accepted`, answers late; still `busy` when the next request comes, so it misses that one | `timeout`, then the late answer is taken for the answer to the next request: alternating `timeout` / `ok` with values one poll old (`frame-error` when the late answer does not match the new request) | 0B, or stale data |
| No bias resistors (idle level undefined) | stray characters around frames | intermittent `frame-error`, `crc-error`, `timeout` on all addresses (a quarter to a third of the transactions) | sporadic 0B |
| No terminators at ≤ 115200 bit/s | nothing | nothing — the bus works | — |
| No terminators, 100 m at 921600 bit/s | far slaves: `crc-error` / `char-error` on damaged requests | mostly `timeout` for the far addresses, sometimes ok | 0B |
| Broadcast (unit 0) | writes executed, reads ignored, nobody answers | `broadcast` | forwarded to every port, no TCP response |
| TCP client asks a TCP device for a unit id it does not accept | — | — | client `timeout` (no response at all) |
| Gateway timeout × (1 + retries) longer than the client's timeout | — | — | client `timeout` instead of 0B |

`readme.test.ts` pins the serial-line rows of this table (and the examples above), so the table
cannot drift from the code; the physical causes are explained in `src/sim/serial/README.md`.

## What is simplified

- One master per bus; requests are strictly one at a time. A second master is not modelled
  (its effect would be collisions).
- RTU has no transaction number: a response that arrives after the timeout can be taken for the
  answer to the next request if address and function match. This is real behaviour, and the
  simulation shows it (stale values); TCP late responses are not modelled.
- Bit errors on a marginal link are random with the link's average probability. Two frames that
  collide are merged at logic level (see the serial README).
- Slaves check the 3.5 / 1.5 character rules with their own settings; a master frame is always
  sent gapless.
- Function codes other than the eight above are answered with exception 01 (diagnostics, file
  records, FC 23 and device identification are not implemented). FC 16 and FC 15 validate all
  values before writing any.
- Writing a read-only register gives exception 02 here; real devices also use 03 or 04 for it.
- TCP is only a latency: no connection set-up, segmentation, keep-alive or connection limits.
  `ModbusTcpServer` ignores unit ids outside its list; real devices differ (many answer any id).
- A gateway forwards unit id 0 to every port and sends no TCP response; products differ here.
- Device models are plausible, not copies of real products; their physics is first-order.

## Notes for lesson authors: building a master tool

The gallery demo is the template; the essential steps are few.

1. **One clock.** Keep a simulated time in the lesson and pass it in (`master.tick(t)`,
   `transact(…, { atMs: t })`), or simply let each `transact` follow the previous one. Call
   `device.tick(dtS)` with the same time base.
2. **Form → request.** Build a `ModbusRequest` from the form, show `validateRequest(req)` as a
   warning but still allow sending — the exception response is the lesson. Show protocol addresses
   (0-based) next to reference numbers (`toReference`), because the off-by-one is the most common
   real mistake.
3. **Preview the request** with `buildRtuFrame` + `describeRtuFrame(…, 'request')` in a `frameView`
   while the learner types.
4. **Send** with `bus.transact`. Show `describeStatus(tx.status, tx.exceptionCode)`; for the
   response frame use `tx.response?.bytes ?? tx.seenByMaster` so damaged frames are visible too,
   and `view.clear('…')` when nothing arrived.
5. **Explain the outcome with two views**: the event timeline (`tx.events` → `describeRtuEvent`,
   time stamps from `ev.tMs`) and the per-slave table (`tx.slaves` → `describeSlaveOutcome`, plus the
   bytes each slave `received`). The second one is what makes "timeout" understandable: the learner
   sees the garbage a slave at 9600 bit/s made of a 19200 bit/s request.
6. **Inject faults in the installation, never in the result**: change `attachment.config`,
   `attachment.online`, `slave.unitId`, the segment's nodes, `responseDelayMs`, `forcedException`.
   Rebuild the `RtuBus` when the segment or the master's settings change (devices keep their state).
7. **Decode with the data sheet**: `decodeByDoc(doc, values.slice(…))` for documented points,
   `allInterpretations(registers)` when the learner has to find type and word order.
8. **Determinism**: pass `createRng(seed)` to the bus. Without a segment nothing is random except
   the response jitter (0–1 ms).

Troubleshooting exercises work well as "here is the symptom, find the cause": give the learner
the status, the timeline and a settings panel per device, and check the fix by polling every
address a few times (`ModbusMaster` statistics: `ok === polls`).
