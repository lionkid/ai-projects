# `@/sim/serial` — UART characters and the RS-485 segment

The physical layer under Modbus RTU, DOM-free and deterministic:

- `uart.ts` — asynchronous characters as logic-level waveforms: encode bytes with the
  transmitter's settings, sample them with the receiver's (possibly different) settings, and see
  the garbage, parity errors and framing errors a mismatch really produces.
- `rs485.ts` — one RS-485 segment: nodes on a cable with terminators, bias resistors, stubs and
  swapped wires. It answers "is this installation correct?" (`analyzeSegment`), "does node A hear
  node B?" (`linkQuality`), "what does the idle bus look like?" (`idleState`) and "what would an
  oscilloscope show?" (`simulateWaveform`).

`@/sim/modbus` builds on both (`RtuBus` puts every frame through `encodeUart` → `linkQuality` →
`sampleUart`). Live example: `#/dev/modbus-frames` (source `src/dev/demos/modbus-frames.ts`).

```ts
import {
  parseUartConfig, formatUartConfig, charBits, frameTimeMs, modbusRtuGaps, encodeUart, sampleUart,
  daisyChain, analyzeSegment, linkQuality, simulateWaveform, describeIssue,
} from '@/sim/serial';
```

Everything is exported from `@/sim/serial` (`index.ts`). Times are in **seconds** unless a name
ends in `Ms`; voltages in volts, lengths in metres. Nothing uses timers, the clock or
`Math.random`; where bit errors are drawn, pass an `Rng` from `@/sim/util`.

## UART (`uart.ts`)

```ts
const cfg = parseUartConfig('19200 8E1')!;        // also '9600-8-N-1', '9600 8n1'; null if not understood
formatUartConfig(cfg);                             // '19200 8E1'
charBits(cfg);                                     // 11  (start + 8 data + parity + stop)
frameTimeMs(8, cfg);                               // 4.583 ms for an 8-byte frame
modbusRtuGaps(cfg);                                // { t15Ms: 0.859, t35Ms: 2.005 }
modbusRtuGaps({ ...cfg, baud: 38400 });            // { t15Ms: 0.75, t35Ms: 1.75 }  fixed above 19200 bit/s
uartMismatch(cfg, parseUartConfig('9600 8N1')!);   // ['baud', 'parity']
```

| Function | Returns |
| --- | --- |
| `parseUartConfig(text)` / `formatUartConfig(cfg)` | `UartConfig { baud, dataBits: 7 \| 8, parity: 'N' \| 'E' \| 'O', stopBits: 1 \| 2 }` ↔ `'9600 8N1'` |
| `MODBUS_DEFAULT_UART`, `STANDARD_BAUD_RATES` | 19200 8E1 (the Modbus default), `[1200 … 115200]` |
| `charBits(cfg)` | bits per character: 8E1 = 11, 8N2 = 11, 8N1 = 10, 7E1 = 10 |
| `bitTime(cfg)`, `charTime(cfg)` | seconds |
| `frameTimeMs(nBytes, cfg)` | time on the wire of a gapless frame, ms |
| `modbusRtuGaps(cfg)` | `{ t15Ms, t35Ms }`: 1.5 and 3.5 character times, or the fixed 0.75 / 1.75 ms above 19200 bit/s |
| `uartMismatch(a, b)` | the settings that differ, e.g. `['baud']` |
| `parityBit(value, cfg)` | `0 \| 1`, or `null` without parity |
| `describeUartChar(byte, cfg, startTime?)` | labelled bit cells (`Start`, `D0`…`D7`, `P`, `Stop`) with times, for an annotated diagram |

### Waveforms

A `Waveform` is `{ initial, edges: [{ t, level }], endTime }` — logic levels, idle = 1.

```ts
const tx = parseUartConfig('19200 8E1')!;
const wave = encodeUart([0x01, 0x03, 0x00, 0x00, 0x00, 0x01, 0x84, 0x0a], tx);   // characters back to back
const rx = sampleUart(wave, parseUartConfig('9600 8E1')!);                       // receiver set to the wrong baud rate
rx.chars.map((c) => c.value);          // [0x14, 0x00, 0x84, 0xFE]  — garbage, and fewer characters than were sent
rx.chars.filter((c) => c.framingError).length;                                   // 2
```

| Function | Purpose |
| --- | --- |
| `encodeUart(bytes, cfg, { startTime?, idleBits?, invert? })` | bytes → waveform. `idleBits` (number or `(index) => number`) inserts gaps after characters; `invert` gives the view of a receiver whose A/B wires are swapped |
| `sampleUart(wave, cfg, { from?, bitErrorRate?, rng? })` | waveform → `{ chars: UartChar[] }`; each `UartChar` has `value`, `startTime`, `endTime`, the sampled `bits`, `sampleTimes`, `parityError`, `framingError` |
| `levelAt(wave, t)`, `waveformSteps(wave, from?, to?)` | level at a time; `[t, level]` points for a step plot |
| `invertWaveform(w)`, `shiftWaveform(w, dt)` | polarity swap, propagation delay |
| `superposeWaveforms([{ wave, from, to }], idle?)` | what the line carries when several transmitters drive it during their `[from, to]` windows (collisions) |

The receiver works like a real UART: it hunts for a falling edge, confirms the start bit half a
bit later, samples every bit at its centre, checks parity and the first stop bit, then hunts
again. What a mismatch looks like, for the frame `01 03 00 00 00 01 84 0A` sent at 19200 8E1:

| Receiver set to | It reads | Errors flagged |
| --- | --- | --- |
| 19200 8E1 | `01 03 00 00 00 01 84 0A` | none |
| 9600 8E1 | `14 00 84 FE` | 2 parity, 2 framing |
| 38400 8E1 | `06 1E 00 00 00 06 60 86 00` | 8 framing |
| 19200 8O1 | the right bytes | parity error on all 8 |
| 19200 8N1 | the right bytes | framing error on 6 of 8 (the parity bit sits where the stop bit is expected; it is wrong whenever that bit is 0) |

So a slave with the wrong baud rate or parity never sees a valid frame, stays silent, and the
master reports a **timeout** — not a CRC error.

## RS-485 segment (`rs485.ts`)

```ts
const seg = daisyChain(['master', 'S1', 'S2', 'S3'], { lengthM: 300, baud: 19200 });
// nodes at 0 / 100 / 200 / 300 m, 120 Ω terminators at both ends, bias (560 Ω pair) at the first node

const a = analyzeSegment(seg);
a.issues;            // [] — correctly installed
a.loadOhm;           // 56.4 Ω seen by a driver (two terminators ‖ four receivers ‖ bias pair)
a.driveVoltage;      // 2.15 V differential while a node transmits (≥ 1.5 V required)
a.idleVoltage;       // 0.25 V while nobody transmits (≥ 0.2 V needed for a defined idle state)

// The classic mistake: no terminators.
const open = { ...seg, nodes: seg.nodes.map((n) => ({ ...n, termination: false })) };
analyzeSegment(open).issues.map((i) => `${i.severity}: ${i.code}`);     // ['warn: no-termination']
linkQuality(open, 'master', 'S3').bitErrorRate;                         // 0 at 19200 bit/s — it still works!
describeIssue(analyzeSegment(open).issues[0]);                          // { title: '沒有終端電阻', text: '…', fix: '…' }
```

A segment is plain data: `Rs485Segment { lengthM, baud, nodes, topology: 'bus' | 'star', z0?,
terminationOhm?, biasOhm?, noiseV? }` with `Rs485Node { id, positionM, termination, bias, swapped,
stubM, unitLoads, failsafeReceiver, powered }`. Build nodes with `rs485Node(id, positionM,
overrides?)` (everything off, 1 unit load, powered) or a whole bus with `daisyChain(ids, { lengthM,
baud, z0? })`, then change what the lesson is about by copying:
`{ ...seg, nodes: seg.nodes.map((n) => (n.id === 'S2' ? { ...n, swapped: true } : n)) }`. The
expensive part (the reflection simulation) is cached by segment content, so calling these
functions on every redraw is cheap. In a `star`, `positionM` is the length of each node's own
branch from the common junction.

| Function | Returns |
| --- | --- |
| `analyzeSegment(seg)` | `SegmentAnalysis { terminationCount, biasCount, unitLoads, loadOhm, driveVoltage, idleVoltage, propagationDelayS, bitTimeS, maxLengthM, eyeOpening, issues }` |
| `linkQuality(seg, fromId, toId)` | `LinkQuality { ok, bitErrorRate, reasons, connected, inverted, amplitudeV, eyeOpening, margin, delayS, idleLevel, idleGlitchProbability }` |
| `idleState(seg, nodeId)` | `{ voltage, level: 1 \| 0 \| null, glitchProbability }` — what this receiver reads while the bus is released |
| `simulateWaveform(seg, driverId, probeId, bits, { samplesPerBit?, idleBefore?, idleAfter? })` | `AnalogWaveform { t, v, bitTimeS, delayS, thresholdV }`: differential voltage at the probe for a bit pattern — feed `t`/`v` to `Plot2D` |
| `describeIssue(issue \| code)` | zh-TW `{ title, text, fix }` with the numbers of the finding |
| `RS485` | the constants used (Z0 120 Ω, thresholds ±200 mV, unit load 12 kΩ, 32 unit loads, 5 ns/m …); values marked *typical* in the source are not requirements of the standard |

Sign convention (Modbus serial line specification): the differential voltage is V(D1) − V(D0),
also written V(B) − V(A); it is **positive** for idle and for a 1 bit. Many transceiver data sheets
label A and B the other way round, which is how wires get swapped in practice.

### Issues reported by `analyzeSegment`

| Code | Severity | Reported when |
| --- | --- | --- |
| `no-termination` | warn, **error** when the eye is less than half open | no terminator on a bus |
| `single-termination` | same rule | exactly one terminator |
| `over-terminated` | warn, **error** below 1.5 V drive voltage | more than two terminators |
| `termination-not-at-ends` | same rule as `no-termination` | a terminator more than 1 m (or 1 % of the length) from an end; one issue per node |
| `idle-undefined` | error | a powered receiver sees less than +200 mV on the released bus (−50 mV for `failsafeReceiver`); `data.nodes` lists them |
| `multiple-bias` | warn | more than one bias network |
| `too-many-unit-loads` | error | receivers + 4 unit loads per bias pair exceed 32 |
| `stub-too-long` | warn, **error** above 20 m | stub longer than the rule of thumb for the bit rate (never more than the Modbus limit of 20 m) |
| `too-long-for-baud` | warn, **error** beyond 3× | cable longer than min(1200 m, 10⁸ / baud) |
| `star-topology` | warn, **error** when the eye is less than half open | three or more nodes wired as a star |
| `polarity-swapped` | error | a node has D0/D1 (A/B) exchanged; one issue per node |

`LinkQuality.reasons` uses: `not-connected`, `unpowered`, `polarity-swapped`, `idle-inverted`,
`idle-undefined`, `signal-distorted` (reflections or cable roll-off close the eye), `low-signal`
(too little voltage for the noise level).

## What is modelled — and what is not

Modelled:

- Character framing bit by bit, with the receiver's own bit timing; parity and (first) stop bit
  checks; resynchronisation after an error.
- DC loading as a resistor network: terminators, receiver input resistance (unit loads), bias
  resistors → drive voltage and idle voltage.
- Reflections by a numerical lattice (bounce) diagram: open ends, terminators anywhere on the
  cable, stubs, star junctions; plus cable loss (DC resistance) and edge rounding that grows with
  length.
- Link quality from the eye opening at the instants a UART may sample (30–70 % of the bit),
  with a fixed noise level (`noiseV`, default 20 mV rms).
- Polarity: a swapped node receives and sends inverted bits; a swapped bias source idles the
  whole bus the wrong way.

Simplified — say so when a lesson depends on it:

- Bit errors are drawn at random with the average probability; in reality reflection errors
  depend on the bit pattern, so the same frame fails every time or never.
- The driver is a linear 3.3 V source behind 30 Ω without clamping, so overshoot on an
  unterminated short line is an upper bound (a real transceiver's protection diodes clip it).
- `too-long-for-baud` is the usual rule of thumb (10⁸ bit·m/s, at most 1200 m). The model itself
  keeps a correctly terminated bus error-free to roughly three times that length.
- When two drivers fight, the logic-level superposition holds the previous level; the analogue
  voltages of a collision are not computed.
- A receiver takes 1/32 bit to recognise an edge (`RX_EDGE_LATENCY_BITS`); clock tolerance between
  devices is not modelled, so two devices with the same settings always agree.
- Only the first stop bit is checked, as in most UART chips.
- Not modelled: common-mode voltage and missing signal ground, shield and grounding practice,
  EMC bursts, isolation, driver enable timing, slew-rate-limited transceivers.

## Fault → what the model shows

Numbers are for the four-node daisy chain above unless noted (ok = error-free link).

| Installation fault | Physical effect in the model | Seen at the protocol level (`RtuBus`) |
| --- | --- | --- |
| Wrong baud rate / parity / data bits at one node | that node samples garbage with framing or parity errors | it drops every frame → **timeout** for its address only |
| D0/D1 swapped at one slave | every bit inverted at that node (`inverted`, `idle-inverted`) | **timeout** for that slave only |
| D0/D1 swapped at the master (or at the node that supplies the bias) | everyone else sees the mirror image | **timeout** for every address |
| No bias, classic receivers | idle voltage 0 V → `idleLevel: null`, spurious characters when the bus is released (`glitchProbability` ≈ 0.09 per release) | intermittent **frame errors, CRC errors and timeouts** on all addresses (≈ 25–30 % of transactions) |
| No bias, fail-safe receivers | idle reads as 1 | none |
| No terminators, 9600–115200 bit/s | ringing right after each edge, settled long before the bit centre | none (up to 1200 m) — which is why the mistake survives commissioning |
| No terminators, 100 m at 921600 bit/s | eye closed at the middle and far nodes, bit error rate ≈ 1.5 % | far slaves mostly **timeout** (requests arrive damaged and are dropped), a few get through |
| Terminator at every node (4) | drive voltage 1.62 V, idle voltage 0.13 V → `idle-undefined` | ≈ 10 % of transactions fail (frame / CRC errors, timeouts) |
| Terminator at every node (8) | drive voltage 1.09 V (< 1.5 V): `over-terminated` is an error | as above, and little margin against noise (`low-signal` at 0.1 V rms noise) |
| Cable far too long for the bit rate (1200 m at 230400 bit/s) | eye closed at the far end | far slave **timeout** |
| Node without power | no signal to or from it | **timeout** for that slave; the others are unaffected |
| 40 one-unit-load devices | `too-many-unit-loads` (44 > 32 with the bias pair); the extra load is part of `loadOhm` (52 Ω, 2.09 V drive) | flagged by `analyzeSegment` only — the model does not make such a bus fail |
| Stub of 30 m | `stub-too-long` (error); the reflection appears in `simulateWaveform` | none at low bit rates |

## Notes for lesson authors

- Show the installation check with `analyzeSegment(seg).issues.map(describeIssue)`: it gives the
  learner the same wording everywhere, and the numbers in the text come from the segment.
- For "why does it still work without a terminator?" plot `simulateWaveform(seg, 'master', 'S3',
  [0, 1, 0, 1, 1, 0])` at two bit rates: the ringing lasts the same few microseconds, only the bit
  gets shorter. Draw `thresholdV` (and its negative) as horizontal lines.
- `idleBefore` / `idleAfter` show the released bus: with bias the trace sits at `idleVoltage`,
  without it at 0 V between the thresholds.
- For a UART timing picture combine `describeUartChar` (labels) with `encodeUart` +
  `waveformSteps` (the trace); `sampleUart(...).chars[i].sampleTimes` marks where the receiver
  looked.
- To let learners *hear* a wrong setting, feed `sampleUart` output into `hexBytes` from
  `@/sim/util`: the "wrong baud" table above is produced exactly this way.
- Typical values (bias 560 Ω to 5 V, 30 Ω driver, 20 mV noise) are stated as typical in the
  source; override `biasOhm`, `terminationOhm` and `noiseV` per segment when a lesson needs other
  values.
