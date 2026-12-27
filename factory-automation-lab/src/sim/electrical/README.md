# `@/sim/electrical`: 24 V DC control circuits, and the wiring bench built on them

Three layers, each usable on its own:

| Layer | Import | What it knows |
|---|---|---|
| Solver + device library | `@/sim/electrical` | Circuits. No DOM, no timers; runs in Node (vitest). |
| `WiringBench` | `@/ui/wiring` | Devices, terminals and wires on an SVG bench. Nothing about electricity. |
| `WiringLab` | `@/ui/wiringLab` | Both: bench + circuit + standard device drawings + multimeter + zh-TW messages. |

Lessons normally use `WiringLab` and read device state (`di.channelOn(0)`, `h1.lit`).
Live examples: `#/dev/wiring-bench` (`src/dev/demos/wiring-bench.ts`).

Contents: [1 Model](#1-what-is-modelled) · [2 Quick start](#2-solver-quick-start) ·
[3 Circuit and Solution](#3-circuit-solution-warnings) · [4 Devices](#4-device-library) ·
[5 Custom devices](#5-your-own-device) · [6 WiringLab](#6-wiringlab) · [7 WiringBench](#7-wiringbench-alone) ·
[8 Lesson authors](#8-notes-for-lesson-authors) · [9 Deviations and limits](#9-differences-from-the-brief-known-limitations) ·
[10 Tests](#10-tests)

## 1. What is modelled

A **steady-state DC** network solver (nodal analysis, dense Gaussian elimination) plus a small
state iteration for parts that switch: after each linear solve every device may change its
state (relay pulls in, fuse blows, output protection trips) and the network is solved again
until nothing changes.

Modelled:

- Wires with resistance (0.01 Ω by default; `wireOhms(lengthM, areaMm2)` for real cable), so
  voltage drop, current sharing and short circuits come out of the mathematics.
- Sources with internal resistance and current limit; resistive, constant-current and
  regulating loads; thresholds with hysteresis (IEC 61131-2 inputs, relay pick-up/drop-out).
- Protection with a realistic order of events: electronic output protection acts before a
  fuse, a fuse before the power supply's overload shutdown, all of them before a relay moves.
  A short behind a 2 A fuse blows the fuse and leaves the 5 A supply up; a 4 A breaker behind
  the same supply does not trip, the supply's current limit gets there first.
- Floating nets (no conductive path to a source or to 0 V) and the "ghost voltage" a 10 MΩ
  voltmeter reads on them.
- Open-circuit faults: a broken wire stays in the wiring but carries no current.

Not modelled: time (no inrush, no relay bounce, no fuse I²t curve: "1.5 × rated" simply
blows), AC, inductance (a free-wheeling diode is only checked for polarity), temperature,
EMC, wire ampacity. A circuit that never settles (a relay that interrupts its own coil) is
reported as `converged: false` with a `not-converged` warning instead of buzzing.

Units are SI: volts, amps, ohms. Milliamp getters say so in their name (`milliamps`).

## 2. Solver quick start

```ts
import { Circuit, PowerSupply, Sensor3Wire, DiModule, describeWarnings } from '@/sim/electrical';

const c = new Circuit();
c.addDevice(new PowerSupply('g1'));                         // 24 V, 5 A; g1.M is the 0 V reference
const b1 = c.addDevice(new Sensor3Wire('b1', { output: 'PNP' }));
const di = c.addDevice(new DiModule('di', { type: 'sink' }));
c.connect('g1.L+', 'b1.BN');                                // terminals are 'deviceId.terminal'
c.connect('g1.M', 'b1.BU');
c.connect('b1.BK', 'di.I0');
c.connect('di.COM', 'g1.M');

b1.detecting = true;                                        // change device state…
const sol = c.solve();                                      // …and solve again
di.channelOn(0);                                            // true
sol.voltage('di.I0');                                       // 23.9 (V, relative to g1.M)
sol.wireCurrent(c.wiresAt('b1.BK')[0].id);                  // 0.0051 (A, from the wire's a end to b)
describeWarnings(sol.warnings);                             // [] : zh-TW sentences when something is wrong
```

Device state persists between `solve()` calls, so latching circuits, blown fuses and tripped
supplies stay as they are until the lesson resets them. Every example in this file is executed
by `readme.test.ts`.

## 3. `Circuit`, `Solution`, warnings

```ts
new Circuit({ maxIterations?: number, wireOhms?: number })
circuit.addDevice(dev): typeof dev        circuit.removeDevice(id)       circuit.device<T>(id): T
circuit.devices   circuit.hasDevice(id)   circuit.hasTerminal(ref)       circuit.terminals: string[]
circuit.connect(a, b, { id?, ohms?, broken?, tag? }): Wire      // Wire = { id, a, b, ohms, broken, tag? }
circuit.disconnect(wireId)   circuit.disconnectAll(filter?)   circuit.wires   circuit.wire(id)
circuit.setWireOhms(id, ohms)   circuit.setWireBroken(id, broken)
circuit.wiresAt(ref): Wire[]    circuit.wiredTo(ref): string[]  circuit.isWired(a, b): boolean
circuit.reference                  // get/set the 0 V reference terminal (default: M of the first PowerSupply)
circuit.solve({ meter?: { a, b, ohms? } }): Solution            circuit.last: Solution | null
```

`isWired(a, b)` is pure wiring connectivity: true when the two terminals are on the same net
through any number of wires (daisy chains) and bridged terminal blocks. A switch, fuse or any
other device in between does not count, and a broken wire still counts. It needs no solve.

```ts
sol.converged   sol.iterations   sol.warnings: CircuitWarning[]   sol.hasWarning(code, deviceId?)
sol.voltage(ref)                   // relative to the circuit reference
sol.voltageBetween(a, b)           // what a voltmeter shows, red probe on a
sol.localVoltage(ref)              // relative to the 0 V of the terminal's own island (see below)
sol.wireCurrent(wireId)            // amps, positive from the wire's a end to its b end; 0 when broken
sol.terminalCurrent(ref)           // amps flowing from the wiring into the device at that terminal
sol.isFloating(ref)   sol.nets: { id, terminals, volts, floating }[]   sol.netOf(ref)   sol.has(ref)
```

Islands: a part with its own source but no conductive connection to the reference (a second
power supply whose M is not bonded, the auxiliary supply of a drive) has no defined potential
against the reference, so `voltage()` there is arbitrary. `localVoltage()` measures from that
island's own 0 V terminal (`Device.referenceTerminal`); the lab colours wires with it. Readings
between two terminals of the same island (`voltageBetween`) are always right.

Voltmeter loading: `solve({ meter: { a, b } })` puts 10 MΩ between the probes, so an unloaded
PNP output reads a ghost voltage (≈ 21.8 V through the sensor's off-state leakage) instead of
an ideal number. `WiringLab` does this automatically while the probes are placed.

Warnings are data: `{ code, deviceId?, channel?, detail }` (`detail` is English, for logs).
`describeWarning(w, nameOf?)` / `describeWarnings(list, nameOf?)` give the zh-TW sentence shown
to learners; `isFaultWarning(w)` is false for mere notices.

| Code | Meaning |
|---|---|
| `short-circuit` | A supply shut down because its output was (nearly) shorted. Needs `reset()`. |
| `psu-overload` | A supply shut down on overload. Needs `reset()`. |
| `psu-current-limit` | A supply with `onOverload: 'limit'` is limiting (notice). |
| `fuse-blown`, `breaker-tripped` | Protective device open. `replace()` / `reset()`. |
| `do-overload` | A transistor output switched its channel off on over-current. `resetFaults()`. |
| `contact-overload` | A relay-output contact carries more than its rating (no automatic action). |
| `sensor-overload` | A sensor output switched off on over-current; recovers by itself. |
| `ai-overcurrent` | More than 40 mA through an analog input shunt (24 V wired straight across it). |
| `ao-overload` | A voltage output is current-limited: load resistance too low (notice). |
| `not-converged` | Device states kept changing for 40 passes (oscillating circuit). |

## 4. Device library

All classes: `new X(id, options?)`; ids may contain letters, digits, `_`, `-`. "State" lists
what a lesson reads; **bold** members are meant to be set by lesson code or the learner (call
`circuit.solve()` / `lab.update()` afterwards).

| Class (`kind`) | Terminals | Options (default) | Behaviour and thresholds | State |
|---|---|---|---|---|
| `PowerSupply` (`psu`) | `L+`, `M` | `volts` 24, `maxAmps` 5, `internalOhms` 0.05, `onOverload` `'trip'` \| `'limit'` | Constant voltage up to 1.05 × `maxAmps`, then current limit; with `'trip'` it shuts down (`short-circuit` when the output collapsed below 10 % of nominal, else `psu-overload`) and stays off until `reset()`. | **`on`**, `tripped`, `tripCause`, `limiting`, `amps`, `outputVolts`, `reset()` |
| `Fuse` (`fuse`) | `1`, `2` | `ratedAmps`, `blowFactor` 1.5 | Blows above `blowFactor × ratedAmps`. | `blown`, `amps`, `replace()`, `blow()` |
| `CircuitBreaker` (`breaker`) | `1`, `2` | `ratedAmps`, `tripFactor` 1.45 | Trips above 1.45 × rated; lever can also be opened by hand. | **`open`**, `tripped`, `closed`, `amps`, `reset()`, `trip()` |
| `ContactSwitch` (`switch`) | `13`, `14` (NO) or `11`, `12` (NC); `terminals: [a, b]` overrides | `contact` `'NO'`, `style` `'pushbutton'` \| `'toggle'` \| `'limit'`, `actuated` false | Ideal contact (0.02 Ω closed). | **`actuated`**, `closed`, **`fault`** (`'stuck-open'` \| `'stuck-closed'`) |
| `EStop` (`estop`) | `11`, `12`, `21`, `22` | none | Two NC channels opened together. | **`pressed`**, `ch1Closed`, `ch2Closed`, **`stuckCh1`**, **`stuckCh2`** |
| `Sensor3Wire` (`sensor3`) | `BN` (+), `BU` (−), `BK` (output) | `output` `'PNP'` \| `'NPN'`, `logic` `'NO'` \| `'NC'`, `detecting` false | Needs ≥ 10 V on BN–BU (draws 10 mA). PNP switches BK to BN, NPN switches BK to BU, through 10 Ω. Output limit 200 mA with self-resetting protection. Reverse polarity: dead, no damage. | **`detecting`**, `powered`, `active`, `outputOn`, `outputAmps`, `overload`, `reversed`, **`fault`** (`'stuck-on'` \| `'stuck-off'`) |
| `Sensor2Wire` (`sensor2`) | `BN`, `BU` | `logic`, `detecting` | In series with the load. On: 3.5 V residual + 20 Ω. Off: 40 kΩ leakage (0.6 mA at 24 V), which is enough to hold a high-impedance input above its off threshold. | **`detecting`**, `outputOn`, `amps`, `belowHoldingCurrent` (< 3 mA while on) |
| `Lamp` (`lamp`) | `X1`, `X2` | `ratedVolts` 24, `watts` 2.4 | Resistor (240 Ω). `lit` from 70 % of rated voltage. | `lit`, `brightness` 0–1, `volts`, `ohms`, **`burnedOut`** |
| `Relay` (`relay`) | `A1`, `A2`; per pole `11`, `12` (NC), `14` (NO); second pole `21`, `22`, `24` | `coilVolts` 24, `coilOhms` 650, `poles` 1 | Picks up at ≥ 75 % (18 V), drops out at ≤ 25 % (6 V); coil works in either polarity. | `energized`, `contactsOperated`, **`welded`**, **`coilOpen`** |
| `Contactor` (`contactor`) | `A1`, `A2`, `1`–`6` (three main poles 1-2, 3-4, 5-6), `13`, `14` (NO aux), `21`, `22` (NC mirror contact) | `coilVolts` 24, `coilOhms` 190 | Same thresholds. `welded` keeps the main poles closed after drop-out, and the mirror contact 21–22 then stays open, which is what a feedback loop detects. | `energized`, `mainsClosed`, **`welded`**, **`coilOpen`** |
| `SolenoidValve` (`valve`) | `1`, `2` | `ratedVolts` 24, `watts` 5 | Coil resistor; energized from 19 V, released at 5 V. | `energized`, `volts`, **`coilOpen`** |
| `Load` (`load`) | `+`, `-` | `ohms` **or** `amps`; `minVolts` 19, `label`, `polarized` false, `enabled` true | Resistor, or constant-current consumer (`amps`) that draws exactly that current while ≥ 1 V remains (so a cable exercise matches ΔV = 2·L·I·ρ/A). `enabled = false` draws nothing. | **`enabled`**, `active`, `volts`, `amps`, `starved` |
| `DiModule` (`di`) | `I0`…, `COM` | `channels` 4, `type` `'sink'` \| `'source'` \| `'bidirectional'`, `inputOhms` 4700 | IEC 61131-2 type 1: ON at ≥ 15 V, OFF at ≤ 5 V, unchanged in between. Sink: current flows into the input, COM to 0 V, pairs with PNP. Source: current flows out, COM to +24 V, pairs with NPN. The wrong direction never turns a channel on. | `channelOn(i)`, `channelVolts(i)`, `channelMilliamps(i)`, `image` |
| `DoModule` (`do`) | transistor: `L+`, `M`, `Q0`…; relay: `C0`, `Q0`, `C1`, `Q1`… | `channels` 4, `type` `'transistor-source'` \| `'transistor-sink'` \| `'relay'`, `maxAmps` 0.5 (relay 2) | Transistor types need 19.2 V on L+/M (drop out below 17 V); a channel above `maxAmps` latches off (`do-overload`) until `resetFaults()`. Relay contacts only warn (`contact-overload`). | **`setOutput(i, on)`**, `output(i)`, `conducting(i)`, `channelAmps(i)`, `fault(i)`, `anyFault`, `powered`, `resetFaults()` |
| `AiModule` (`ai`) | `AI0+`, `AI0-`, `AI1+`… | `channels` 2, `mode` `'current'` \| `'voltage'`, `shuntOhms` 250, `rawLo` 0, `rawHi` 27648 | Isolated differential channels. Current: 4–20 mA over the shunt → raw 0–27648; `wireBreak` at ≤ 3.6 mA, `overRange` at ≥ 21 mA (NAMUR NE 43). Voltage: 0–10 V into 100 kΩ. | `milliamps(i)`, `volts(i)`, `raw(i)`, `scaled(i, lo, hi)`, `wireBreak(i)`, `overRange(i)` |
| `AoModule` (`ao`) | `AO0+`, `AO0-`… | `channels` 1, `mode` `'voltage'` \| `'current'` | Voltage: 0–10 V behind 0.5 Ω, limited to 25 mA (`overload`). Current: 0–20 mA with 12 V compliance (`openLoop` when the loop cannot carry it). | **`setVolts(i, v)`**, **`setMilliamps(i, mA)`**, `setpoint(i)`, `volts(i)`, `milliamps(i)`, `overload(i)`, `openLoop(i)` |
| `Transmitter2Wire` (`tx2`) | `+`, `-` | `lo` 0, `hi` 100, `unit` `'%'`, `pv`, `minVolts` 10 | Loop powered: regulates 4 + 16·(pv−lo)/(hi−lo) mA (clamped 3.8–20.5) while it keeps ≥ 10 V across itself; otherwise `starved`. Reverse polarity ≈ 0 mA. | **`pv`**, `targetMilliamps`, `milliamps`, `terminalVolts`, `starved`, `powered`, **`fault`** (`'low'` = 3.6 mA, `'high'` = 21 mA) |
| `Transmitter4Wire` (`tx4`) | `L+`, `M`, `OUT+`, `OUT-` | as above, `isolated` false | Own supply (on at 18 V, off below 16 V), active current output with 12 V compliance (≤ 600 Ω). `OUT-` is tied to `M` unless `isolated`. | **`pv`**, `powered`, `milliamps`, `openLoop`, **`fault`** |
| `Resistor` (`resistor`) | `1`, `2` | `ohms` (number or `{ ohms }`) | | **`ohms`**, `volts`, `amps` |
| `Diode` (`diode`) | `A`, `K` | `forwardVolts` 0.7 | Conducts A → K only. | `conducting`, `amps` |
| `Potentiometer` (`pot`) | `1`, `W`, `2` | `ohms` 10 000, `position` 0.5 | `position` 0 puts the wiper at terminal 1. | **`position`** |
| `TerminalBlock` (`terminal-block`) | `1`…`n` | `ways` 4 | All ways joined by a jumper bar: a +24 V or 0 V rail. `isWired()` looks through it. | |

Also exported: `wireOhms(lengthM, areaMm2)` (copper, 0.0175 Ω·mm²/m, one conductor),
`hysteresis(prev, x, onAt, offAt)`, `ORDER`, `CONTACT_OHMS`, `LEAK_OHMS`, `DEFAULT_WIRE_OHMS`.

Every device supports `getState()` / `setState()` (plain data) for scenes and what-if checks.

## 5. Your own device

Extend `Device`: declare `kind` and `terminals`, add the electrical behaviour in `stamp()`,
and read the solution back in `update()` (state that feeds back into the circuit) or
`settle()` (things you only observe).

```ts
import { Device, hysteresis, type Solution, type Stamper } from '@/sim/electrical';

/** Control terminals of a small inverter: full version in examples/vfdTerminals.ts. */
export class VfdTerminals extends Device {
  readonly kind = 'vfd-io';
  readonly terminals = ['24V', 'MI1', 'MI2', 'DCM', '10V', 'AVI', 'ACM'] as const;
  readonly referenceTerminal = 'DCM';            // 0 V of this island when no power supply defines one
  powered = true;
  private inputs = [false, false];
  private avi = 0;

  get run() { return this.inputs[0] === this.inputs[1] ? 'stop' : this.inputs[0] ? 'fwd' : 'rev'; }
  get refHz() { return this.powered ? 60 * Math.min(1, Math.max(0, this.avi / 10)) : 0; }
  protected stateKeys() { return ['powered', 'inputs']; }   // what snapshots and whatIf() save

  stamp(s: Stamper) {
    if (this.powered) {
      s.source('24V', 'DCM', 24, 2);             // 24 V behind 2 Ω
      s.source('10V', 'ACM', 10, 10);
    }
    s.resistor('24V', 'MI1', 4700);              // pull-ups: an input is ON when wired to DCM
    s.resistor('24V', 'MI2', 4700);
    s.resistor('AVI', 'ACM', 100e3);
    s.resistor('ACM', 'DCM', 0.01);
  }

  settle(sol: Solution) {
    for (let i = 0; i < 2; i++) {
      const pulledDown = 24 - this.v(sol, `MI${i + 1}`, 'DCM');
      this.inputs[i] = this.powered && hysteresis(this.inputs[i], pulledDown, 16, 8);
    }
    this.avi = this.v(sol, 'AVI', 'ACM');
  }
}
```

With a 10 kΩ pot at 50 % between `10V` and `ACM` this reads 4.87 V, not 5 V, because the
100 kΩ input loads the wiper: the kind of detail the solver gives for free.

`Stamper` methods (names are the device's own terminals, or any other string for an internal
node, by convention starting with `_`):

| Method | Use |
|---|---|
| `resistor(a, b, ohms)` | Anything resistive; contacts are 0.02 Ω closed and simply absent when open. |
| `source(plus, minus, volts, seriesOhms)` | Active voltage source. Counts as "powered" for the floating analysis. |
| `current(from, to, amps)` | Active current source (a current-limiting supply, an analog current output). |
| `drop(from, to, volts, seriesOhms)` | Passive forward drop (conducting diode, saturated regulator). Stamp it only while current really flows forward. |
| `sink(from, to, amps)` | Passive current regulation (2-wire transmitter, constant-current load). |

Rules that keep the iteration well behaved:

- `update(sol, later)` returns `true` when it changed state that `stamp()` depends on. Use
  `hysteresis()` for thresholds, otherwise a value sitting on the threshold flips for ever.
- Things that take time in reality do not change state directly: they call
  `later(ORDER.x, () => { … })`. Per pass only the fastest pending action runs
  (`ORDER.protection` < `fuse` < `supply` < `mechanical`), which is what makes a fuse blow
  before the supply trips and a relay move last. Re-issue the request on every pass while it
  still applies.
- `settle(sol)` runs once per solve with the final solution; `beginSolve()` once at the start
  (self-resetting protection retries there); `diagnostics()` returns the device's warnings.
- List every settable or latched property in `stateKeys()`, or scenes and `whatIf()` will not
  restore it.
- A safety relay (ch07) follows the same pattern: test-pulse outputs `S11`/`S21` as
  `source`s behind a resistor, inputs `S12`/`S22`/`S34` as resistors to `A2` read with
  `hysteresis` in `update()`, the latch (both channels closed + reset pressed; lock-out when
  only one channel opened) as private state, and the enabling contacts `13–14`, `23–24`
  switched through `later(ORDER.mechanical, …)`.

## 6. `WiringLab`

```ts
import { WiringLab } from '@/ui/wiringLab';
import { PowerSupply, Sensor3Wire, DiModule } from '@/sim/electrical';

const lab = new WiringLab(host, { width: 760, height: 420, multimeter: true });
lab.add(new PowerSupply('G1'), { x: 236, y: 8, title: 'G1 電源供應器', side: 'bottom' });
const b1 = lab.add(new Sensor3Wire('B1', { output: 'PNP' }), { x: 12, y: 276, title: 'B1 近接開關' });
const di = lab.add(new DiModule('DI', { channels: 2 }), { x: 370, y: 260, title: 'PLC 輸入' });
lab.wire('G1.L+', 'B1.BN', { fixed: true });                // pre-installed; returns the wire id
lab.wire('G1.M', 'B1.BU', { fixed: true });
lab.wire('B1.BU', 'DI.COM', { fixed: true });               // daisy chain: two wires on B1.BU
lab.onSolved = () => { /* check tasks, see section 8 */ };
// …
lab.destroy();                                              // in the scene's teardown
```

### Options

`width` 760, `height` 420 (viewBox units) · `multimeter` false · `editable` true · `legend`
true · `status` true (banner above the bench) · `hint` true (help line below) ·
`showVoltages` true (colours + current animation) · `showBreak` false · `hotVolts` 20 ·
`minWidth` (CSS px below which the bench scrolls sideways; default 0.86 × width) ·
`wireOhms(a, b)` (resistance of the learner's wires) · `canConnect(a, b): true | string` (veto
with a zh-TW reason) · `onSolved(sol)` · `onMeasure(reading)` · `onChange(kind)`.
The three callbacks are also plain properties: `lab.onSolved = …`.

### Devices

`lab.add(device, placement): device` · `lab.remove(id)` · `lab.device<T>(id)` · `lab.circuit` ·
`lab.bench`.

`placement`: `x`, `y` (top-left corner), `title` (shown and used in messages, e.g.
`'B1 近接開關'`), `subtitle` (standard drawings supply one; `''` hides it), `side`, `flip`,
`interactive` (false: the learner cannot press/toggle it), `color` (lamp, pushbutton:
`green` `red` `amber` `blue` `white`), `labels` (`{ I0: 'I0.0' }`), `targetLabel` (sensor
target, default 金屬塊), `switchable` (supply with a mains switch), and for devices without a
standard drawing `terminals` / `w` / `h` / `render` / `visual` (below).

Nominal sizes for laying out a bench (with the automatic subtitle; pitch between terminals
is 28):

| Drawing | w × h | Terminals; options |
|---|---|---|
| `psu` | 144 × 106 | right edge; `side: 'left'`, or `'bottom'` (140 × 128) |
| `sensor3` / `sensor2` | 190 × 130 / 190 × 118 | right edge; `flip` or `side: 'left'` mirrors |
| `switch` | 98 × 102 | one each side (`'inline'`); `side: 'left' \| 'right'` 122 × 112; `'bottom'`; `flip` swaps the two |
| `estop` | 128 × 148 | 11, 21 left; 12, 22 right |
| `lamp` | 94 × 86 | as `switch` (`'left'`/`'right'`: 118 × 92) |
| `fuse` / `breaker` | 94 × 96 / 94 × 108 | inline; click replaces a blown fuse, operates the lever |
| `resistor` / `diode` | 94 × 80 / 94 × 76 | inline |
| `valve` / `load` | 104 × 108 / 110 × 94 | inline |
| `relay` | 144 × 160 (+56 per extra pole) | coil and 11 left, 14 and 12 right; `flip` |
| `contactor` | 156 × 214 | odd numbers left, even right |
| `di` | 132 × (74 + 28·channels) | left edge; `side: 'right'` |
| `do` | 148 × (74 + 28·(channels − 1)) | `L+`, `M` left, outputs right; `flip`; relay type: `C` left, `Q` right |
| `ai` / `ao` | 160 × (46 + 56·channels) | left / right edge |
| `tx2` / `tx4` | 160 × 104 / 196 × 104 | right; supply left, output right |
| `pot` | 140 × 104 | 1, 2 left, W right |
| `terminal-block` | (26 + 30·ways) × 58 | bottom edge; `side: 'top'`, `'left'`, `'right'` |

Standard drawings are interactive: pushbuttons are held (mouse, touch, Space/Enter), selector
and limit switches toggle, the sensor target moves, outputs of a `DoModule` can be forced,
transmitters and analog outputs have − / + steps, a tripped supply, blown fuse or faulted
output is reset by clicking it.

### Wires and injected faults

```ts
lab.wire(a, b, { id?, fixed?, ohms?, broken?, showBreak?, color? }): string   // the wire id
lab.unwire(wireId): boolean                       // any wire, fixed or not, at any time
lab.wires(): { id, a, b, fixed, broken, ohms }[]
lab.findWire(a, b)                                // the wire that directly joins two terminals, either direction
lab.isWired(a, b): boolean                        // same net through wires and bridged blocks (see section 3)
lab.setWireBroken(wireId, broken, { showBreak? }) // electrically open, still drawn; works for fixed wires
lab.setWireOhms(wireId, ohms)                     // e.g. wireOhms(length, area) from a slider
lab.setUserWires(pairs): string[]                 // replace the learner's wires: [['G1.L+', 'S1.13'], …]
lab.userWires(): [string, string][]               lab.clearUserWires()
lab.setEditable(false)                            // read-only step: devices and meter still work
lab.setShowVoltages(false)                        // troubleshooting: no colours, no animation
```

A broken wire looks intact unless `showBreak` is true (per call, per wire, or as the lab
option); `isWired()` still reports it as wired, `wires()` tells the truth in `broken`.
A terminal takes any number of wires; they leave in the terminal's direction and fan out.

Colours: orange-red ≥ 20 V, blue ≈ 0 V, amber in between, grey floating. Moving dots show
the direction of conventional current above about 0.5 mA, faster for larger currents.

### Multimeter

The panel (`multimeter: true`) offers three tools: 接線, 量電壓 (click two terminals: red, then
black) and 量電流 (clamp meter: click a wire). The reading stays live while the learner goes
back to wiring or operates devices. From code:

```ts
lab.measureVolts('G1.L+', 'G1.M'): number | null   // places the probes, returns the reading
lab.measureAmps(wireId): number | null             // amps, signed from the wire's a end to b
lab.clearMeter()                                   // probes away, back to the wiring tool
lab.setTool('wire' | 'volts' | 'amps')             // what a click does; lab.tool reads it
lab.meter   // { mode: 'volts' | 'amps' | 'off', a?, b?, wireId?, value: number | null }
lab.onMeasure = (reading) => { … }                 // new selection, or the live value changed
```

`value` is null while the selection is incomplete (one probe placed, no wire picked). The
programmatic calls work without the panel too.

### Events and when things are solved

- Every mutating call (`add`, `wire`, `unwire`, `setWireBroken`, `setWireOhms`, `setTool`,
  `measure…`) solves and repaints synchronously. `lab.batch(() => { … })` groups several into
  one solve.
- After changing a device yourself (`b1.detecting = true`, `dq.setOutput(0, true)`) call
  `lab.update()`. It is cheap enough to call every animation frame: drawings are only touched
  when they change.
- `onSolved(sol)` fires after every solve, whatever caused it. Calling `lab.update()` inside
  it is allowed (a "PLC program" that copies inputs to outputs) and repeats the solve.
- `onChange(kind)` fires only for things the **learner** did: `'wire'` (added/removed a wire),
  `'device'` (pressed, toggled, reset, stepped), `'meter'` (tool, probes, clamp).
- `lab.solution` is the latest `Solution`.

### Scenes

`lab.snapshot(): LabScene` returns wires (with `fixed`, `ohms`, `broken`) and every device's
state as JSON-safe data; `lab.restore(scene)` puts both back (devices are not added or
removed). `lab.whatIf(mutate, read)` answers a question without disturbing the bench, see
section 8.

### A device without a standard drawing

Any `Device` whose `kind` has no drawing gets a box with terminals on the left and right;
`terminals` chooses the edges, `render` adds artwork after every solve:

```ts
lab.add(new VfdTerminals('U1'), {
  x: 500, y: 40, title: 'U1 變頻器', subtitle: '控制端子', w: 170,
  terminals: { left: ['24V', 'MI1', 'MI2', 'DCM'], right: ['10V', 'AVI', 'ACM'] },
  render(c, d) {
    const u = d as VfdTerminals;
    c.rect(52, c.top + 22, 66, 44, 'd-lcd', 4);
    c.text(85, c.top + 40, u.run.toUpperCase(), 'd-lcd-t', 'middle');
    c.text(85, c.top + 58, `${u.refHz.toFixed(1)} Hz`, 'd-lcd-t', 'middle');
  },
});
```

`c` is a `LabDraw`: `w`, `h`, `top` (first free y under the header), `title`, `interactive`,
`aids` (false when voltages are hidden: do not print live values), `sol`, and the shapes
`line`, `path`, `rect`, `circle`, `text`, `led(cx, cy, color, on, { blink? })`, `el(tag, attrs)`.
Clickable parts: `c.zone(x, y, w, h, { key, label, onClick })`, `c.button(x, y, w, h, caption, hot)`,
`c.hot(element, { key, label, onPress?, onRelease?, onClick? })`; the handlers change the
device, the lab then solves, repaints and reports `onChange('device')`. `label` is the zh-TW
accessible name. `render` on a standard device adds to its drawing; `visual: { w, h, terminals,
bare?, render }` replaces the drawing completely. CSS classes for shapes and text (`d-line`,
`d-thin`, `d-dash`, `d-box`, `d-plate`, `d-on`, `d-bad`, `d-metal`, `d-lcd`, `d-t`, `d-s`, `d-m`,
`d-b`, `d-warn`, `d-ok`) follow the theme; do not hard-code colours.

## 7. `WiringBench` alone

For anything that is wiring but not a DC circuit (an RS-485 daisy chain, Ethernet patching):
the bench only edits and shows connections, the lesson decides what they mean.

```ts
import { WiringBench } from '@/ui/wiring';

const bench = new WiringBench(host, {
  width: 640, height: 300,
  canConnect: (a, b) => (bench.wiresAt(a).length < 2 && bench.wiresAt(b).length < 2) || '一個端子最多接兩條線（進、出）。',
  onChange: (wires, change) => check(),
});
bench.addDevice({
  id: 'gw', title: '閘道器', x: 20, y: 40, w: 120, h: 96,
  terminals: [{ id: 'A', x: 120, y: 44, side: 'right' }, { id: 'B', x: 120, y: 72, side: 'right' }],
});
bench.addWire('gw.A', 'vfd.A', { fixed: true });
bench.isWired('gw.A', 'meter.A');                  // same net through any number of wires
bench.setWireStyle(id, { tone: 'data', flow: 1, label: 'A' });
```

Options: `width`, `height`, `editable` (true), `minWidth`, `hint`, `label`, `onChange(wires,
change)`, `onProbe(a, b)`, `onProbeChange(probes)`, `onPickWire(id)`, `canConnect(a, b)`.
Devices: `addDevice(spec)`, `removeDevice(id)`, `setDeviceText(id, { title?, subtitle? })`,
`refresh(id?)`, `hotspot(target, h)` (inside `render`), `terminalPosition(ref)`,
`terminalName(ref)`. Terminal spec: `{ id, label?, x, y, side, role?, lx?, ly?, anchor? }`
with `x`, `y` relative to the device; `side` is the direction wires leave in.
Wires: `wires`, `addWire(a, b, { id?, fixed?, color? })`, `removeWire(id)`, `setWires(list)`,
`clearWires({ includeFixed? })`, `wire(id)`, `findWire(a, b)`, `wiresAt(ref)`, `netOf(ref)`,
`isWired(a, b)`. Programmatic changes never fire `onChange`.
Looks: `setWireStyle(id, { tone?, flow?, label?, broken? })` (tones `hot` `0v` `mid` `float`
`pe` `data` `none`; `flow` −3…3: sign = direction from a to b, size = speed),
`setTerminalStyle(ref, { tone?, label?, highlight? })`, `highlight(refs, on)` (terminal refs
or device ids), `clearHighlights()`, `setHint(text | null)`, `say(text, tone)`.
Modes: `setMode('wire' | 'probe' | 'clamp')`, `setEditable(v)`, `setProbes(red, black)`,
`setClamp(wireId | null)`, `select(wireId | null)`, `cancel()`, `destroy()`.

Interaction: click a terminal, then another (a dashed preview follows the pointer; Esc, a
click on empty space or the same terminal cancels). Click a wire to select it, then 「✕ 移除」
or Delete/Backspace. Everything is reachable by keyboard (Tab, Enter/Space). Fixed wires
cannot be removed by the learner.

## 8. Notes for lesson authors

**Detect "task done" from the circuit, not from the wire list.** There are always several
correct wirings (which +24 V point the learner used, wire direction, a detour through a
terminal block), and a wiring can look right while a device is in the wrong state.

1. Best: ask whether the circuit *works*, in both states, with `whatIf` (device states are
   restored afterwards, nothing is repainted, no events fire):

   ```ts
   lab.onSolved = () => {
     const works = lab.whatIf(() => { b1.detecting = true; }, () => di.channelOn(0))
                && lab.whatIf(() => { b1.detecting = false; }, () => !di.channelOn(0));
     if (works) ctx.completeTask('wire-pnp');
   };
   ```

   Checking only the ON case would accept an input wired straight to +24 V. `whatIf` solves
   the electrical circuit only: logic that lives in your `onSolved` (a simulated PLC program)
   does not run inside it. Check inputs and outputs separately, as the gallery demo does, or
   apply the logic yourself: `lab.whatIf(() => { s1.actuated = true; }, () => { dq.setOutput(0,
   di.channelOn(0)); lab.circuit.solve(); return h1.lit; })` (device states, forced outputs
   included, are put back afterwards).
2. Good when the learner should *operate* something: remember what was seen.
   `if (h1.lit) seenOn = true; else if (seenOn) seenOff = true;`
3. For "connect X to Y" tasks use `lab.isWired('B1.BK', 'DI.I0')`: it holds whichever
   route the learner took along the same net, including daisy chains and bridged blocks.
   `JSON.stringify(lab.userWires())` only tells you that the wiring changed.
4. Protection events are in the solution: `sol.hasWarning('do-overload', 'DQ')`,
   `sol.hasWarning('fuse-blown')`, `g1.tripped`, `g1.tripCause === 'short-circuit'`.
5. Measurement tasks ("measure about 24 V between L+ and M"): check the reading, not the
   probe positions, unless the positions matter.

   ```ts
   lab.onMeasure = (m) => {
     if (m.mode === 'volts' && m.value !== null && Math.abs(Math.abs(m.value) - 24) < 1) ctx.completeTask('measure-24v');
   };
   ```

   `Math.abs` accepts swapped probes; use `m.a` / `m.b` when the task names the terminals.
   A `solve()` demo can do it for the learner: `lab.setTool('volts'); lab.measureVolts('G1.L+', 'G1.M');`.

**Hidden faults (troubleshooting lessons).** `lab.setWireBroken(id, true)` on any wire, fixed
ones included; it looks intact unless `showBreak` is set. Give the wire an `id` when you
create it, or look it up with `lab.findWire(a, b)`. Usually combined with
`showVoltages: false`, otherwise the colours give the answer away: everything behind a broken
0 V wire turns "hot", which is itself the classic symptom and worth showing once. The
learner finds it with the meter: full voltage across the open spot, 0 V across the dead
device. Device faults: `sensor.fault = 'stuck-off'`, `relay.coilOpen = true`,
`contactor.welded = true`, `lamp.burnedOut = true`, `fuse.blow()`, `estop.stuckCh1 = true`,
followed by `lab.update()`.

**Cable length and cross-section.** `lab.setWireOhms(id, wireOhms(lengthM, areaMm2))` from a
slider; both conductors need it. With a resistive load the current falls as the cable gets
longer; use `new Load(id, { amps: 2 })` when the numbers should match ΔV = 2·L·I·ρ/A
(60 m, 0.75 mm², 2 A → 5.6 V).

**Know what changed.** `onChange('wire' | 'device' | 'meter')` reports learner actions only;
changes your own code makes are silent, so a `solve()` demo does not trigger "the learner did
something" logic. `onSolved` fires for both.

**Read-only steps.** `lab.setEditable(false)` (or the `editable: false` option) locks the
wiring; buttons, sensors and the meter still work. Per device, `interactive: false` stops the
learner from operating it (a PLC output that only the program should drive).

**Several wires on a terminal** are normal (feed-through of +24 V and 0 V). Daisy-chained
power also makes troubleshooting realistic: break the first link and everything behind it
loses its 0 V.

**Layout.** Place devices so wires can leave in the direction their terminals face:
terminals facing each other give short, calm wires. A supply at the top with `side: 'bottom'`
feeds devices on both sides; a lamp under an output module with `flip: true` closes the loop
back towards 0 V. Keep about 30 units between a terminal and the next device. Pre-install
the power wiring as `fixed` (drawn thinner) and leave the signal wires to the learner.
Texts are 12–13.5 units high, so keep the bench at least 0.86 × its `width` wide on screen
(the default `minWidth`); on a phone it scrolls sideways.

**Ids and titles.** Terminal refs are `'<device id>.<terminal>'`; use the equipment tag as id
(`'B1'`, `'K1'`) and put the readable name in `title` (`'B1 近接開關'`), which is what the
banner and the hints print.

## 9. Differences from the brief, known limitations

Deliberate deviations:

- `ContactSwitch` terminals are `13`/`14` (NO) and `11`/`12` (NC) as on real devices, not
  `1`/`2`; pass `terminals` to override.
- `Sensor3Wire` on-resistance is 10 Ω (about 0.5 V drop at 50 mA) rather than 30 Ω.
- `AoModule` voltage output is 0.5 Ω with a 25 mA limit, not a 50 Ω source, so a 1 kΩ load
  still sees 10 V.
- `CircuitBreaker` trips at 1.45 × rated (IEC 60898-1 conventional tripping current); `Fuse`
  at 1.5 ×.
- Digital inputs decide by voltage only (no minimum-current criterion).
- Extras beyond the brief: `Load` constant-current mode and `enabled`, `TerminalBlock`,
  fault-injection flags, `Stamper.drop` / `sink`, `Solution.localVoltage`, bench mode
  `'clamp'`, `WiringLab.batch` / `whatIf` / `setShowVoltages` / `remove`.

Limitations:

- A supply's short-circuit shutdown is decided within one solve; a protective device rated
  at or above (supply limit ÷ 1.5) never opens, the supply shuts down first. That is how a
  small switch-mode supply really behaves, but it surprises people.
- A buzzer circuit (a relay interrupting its own coil) is reported as `not-converged`.
- Wires are drawn as smooth curves that leave each terminal in its `side` direction; there is
  no auto-routing, so layout decides how tidy a bench looks.
- A shown break mark sits at the middle of the wire; the whole wire takes the colour of its
  `a` end.
- Devices cannot be dragged; positions come from the lesson.
- The multimeter has DC volts and a clamp ammeter only: no resistance or continuity range, so
  "find the break" is done by voltage (full voltage across the open spot), as on live plant.

## 10. Tests

```bash
npx vitest run src/sim/electrical          # circuit.test.ts, devices.test.ts, readme.test.ts
node scripts/smoke.mjs --dev wiring-bench  # gallery demo, add --dark --mobile for the other looks
```

The unit tests are hand-checked numbers (dividers, PNP/NPN × sink/source, each missing wire,
protection order, relay hysteresis, 4–20 mA loops, leakage into high-impedance inputs, cable
drop). Add a test next to the device when you add a device or change a threshold.
