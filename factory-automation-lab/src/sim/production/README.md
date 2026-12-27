# `@/sim/production` — OEE, a production line, and the order flow from ERP to machine

What the data collected by PLCs, OPC UA and MQTT is *for*: overall equipment effectiveness of a
line, where the lost time went, and how an order travels down the automation pyramid and comes
back as a report.

No DOM, no timers, no `Math.random`. The line simulator is a pure function of its configuration,
its seed and the time.

| File | Contents |
|---|---|
| `oee.ts` | `computeOee`, `computeTeep`, the six big losses, reference values |
| `line.ts` | `ProductionLine`: one shift of a line, deterministic for a seed, with improvement scenarios |
| `orders.ts` | ISA-95 levels and `simulateOrderFlow`: ERP → MES → SCADA → PLC → machine and back |

Every example below is executed by `readme.test.ts`.

## OEE

```
Availability = run time ÷ planned production time
Performance  = (ideal cycle time × total count) ÷ run time
Quality      = good count ÷ total count
OEE          = Availability × Performance × Quality
```

Worked example (checked by hand): an 8 h shift (28 800 s) with 60 min of breaks has 25 200 s of
planned production time. The line stood still for 47 min (2 820 s), so it ran 22 380 s. The ideal
cycle time is 1 s per bottle; 19 271 bottles were made, 18 848 of them good.

```ts
import { computeOee } from '@/sim/production';

const r = computeOee({ plannedProductionTimeS: 25200, runTimeS: 22380, idealCycleTimeS: 1, totalCount: 19271, goodCount: 18848 });
r.availability   // 22380 / 25200 = 0.8881
r.performance    // 19271 / 22380 = 0.8611
r.quality        // 18848 / 19271 = 0.9780
r.oee            // 0.7479  = 18848 × 1 s / 25200 s
r.losses         // { availabilityLossS: 2820, performanceLossS: 3109, qualityLossS: 423, fullyProductiveTimeS: 18848 }
r.netRunTimeS    // 19271 (run time at ideal speed), r.rejectCount 423
```

The four numbers in `losses` add up to the planned production time: 2 820 + 3 109 + 423 + 18 848 =
25 200. That is the picture to teach: OEE is the share of the planned time that produced good
parts at full speed.

Inputs that cannot be right are not silently "fixed": `issues` says what is wrong, and except
for `invalid-input` the factors are still computed from the numbers as given.

| Input | `issues[].code` |
|---|---|
| negative or non-numeric values | `invalid-input` (every factor is returned as 0) |
| run time longer than planned production time | `run-time-exceeds-planned` (availability above 100 %) |
| more good parts than total parts | `good-exceeds-total` |
| performance above 100 % | `performance-above-100`: the ideal cycle time is set too long, the classic way to flatter an OEE figure |

A planned production time, run time or total count of 0 gives factors of 0, not NaN.
`describeOeeIssue(issue)` gives zh-TW.

Also in `oee.ts`:

- `computeTeep(oee, plannedProductionTimeS, allTimeS)` → `{ utilization, teep }`: for the example
  and a 24 h day, utilization 0.2917 and TEEP 0.2181.
- `OEE_WORLD_CLASS` = `{ availability: 0.9, performance: 0.95, quality: 0.999, oee: 0.85 }`: the
  figures usually quoted for discrete manufacturing. A reference, not a standard and not a target
  for every plant.
- `SIX_BIG_LOSSES` (`equipment-failure`, `setup-and-adjustments` → Availability;
  `idling-and-minor-stops`, `reduced-speed` → Performance; `process-defects`, `reduced-yield` →
  Quality), `lossFactor(loss)`, `describeBigLoss`, `describeOeeFactor` (zh-TW).

## A simulated shift

```ts
import { ProductionLine } from '@/sim/production';

const line = new ProductionLine({ seed: 1 });    // defaults: see DEFAULT_LINE_CONFIG
line.step(3600);                                 // one hour later
line.state;         // 'running' | 'down' | 'micro-stop' | 'idle'      line.reason: 'breakdown' | 'changeover' | 'starved' | 'blocked'
line.counters;      // { totalCount: 3150, goodCount, rejectCount, startupRejectCount, breakdowns, changeovers, microStops: 10, starved, blocked }
line.runToEnd();
line.oeeInput();    // { plannedProductionTimeS: 25200, runTimeS: 20502.6, idealCycleTimeS: 1, totalCount: 18071, goodCount: 17628 }
line.oee();         // A 0.8136, P 0.8814, Q 0.9755, OEE 0.6995
line.durationsS;    // { running: 19432, 'micro-stop': 1071, breakdown: 2984, changeover: 1200, starved: 513, blocked: 0, idle: 3600 }
line.bigLossesS();  // equipment-failure 3497, setup-and-adjustments 1200, idling-and-minor-stops 1071, reduced-speed 1361, process-defects 413, reduced-yield 30
```

| Member | Purpose |
|---|---|
| `step(dtS)`, `seek(tS)`, `runToEnd()`, `reset()`, `timeS`, `finished` | the clock; results do not depend on how time is sliced, and `seek` can go backwards |
| `state`, `reason`, `current` | what the line is doing now |
| `timeline`, `fullTimeline` | gapless `LineSegment[]` (`{ startS, endS, state, reason?, continued? }`) up to now / for the whole shift, for a Gantt strip |
| `durationsS` | seconds so far per `LineTimeKind` (`LINE_TIME_KINDS`, `describeLineTime` for zh-TW) |
| `counters` | parts and events so far |
| `oeeInput()`, `oee()`, `bigLossesS()` | the figures so far |
| `withImprovement(kind)` | a new line with the same seed and one thing improved |
| `config` | the resolved configuration |

Default configuration (`DEFAULT_LINE_CONFIG`; plausible classroom values, not data from a real
plant): 8 h shift; breaks of 15, 30 and 15 min at 2 h, 4 h and 6 h 15 min; ideal cycle time 1 s;
actual speed 93 % of ideal; MTBF 45 min, MTTR 6 min; one changeover at 3 h taking 20 min; 12
micro-stops per hour of about 15 s; starved once an hour for about 60 s; blocked every two hours
for about 90 s; 2 % rejects; 30 startup rejects after each changeover. Every field can be
overridden: `new ProductionLine({ seed: 4, mtbfS: 3600, changeovers: [] })`.

How time is classified (this decides which OEE factor a problem hurts):

| Kind | State | Counts as | Hurts |
|---|---|---|---|
| planned break | `idle` | not planned production time | nothing (only TEEP) |
| breakdown, changeover, starved (waiting for material), blocked (downstream full) | `down` + reason | stop time | Availability |
| micro-stop (a jam cleared in seconds) | `micro-stop` | run time without output | Performance |
| running below ideal speed | `running` | run time | Performance |
| rejected part, startup reject | `running` | run time and output | Quality |

### Improvement scenarios

`IMPROVEMENTS` lists six, each with the factor it is meant to raise. Because the improved line
uses the same seed and every kind of stop has its own random stream, the two shifts are the same
except for the thing that was improved: in the quick-changeover scenario the same breakdowns
happen at the same times (unless one was waiting for the changeover to finish).

| `kind` | Change | Seed 1: factor before → after |
|---|---|---|
| `preventive-maintenance` | MTBF × 2, MTTR × 0.7 | A 0.8136 → 0.8919 |
| `quick-changeover` | changeover duration × 0.5 | A 0.8136 → 0.8374 |
| `material-flow` | starved and blocked events × 0.5 | A 0.8136 → 0.8201 |
| `minor-stops` | micro-stops × 0.5 | P 0.8814 → 0.9037 |
| `speed` | half of the gap to ideal speed closed | P 0.8814 → 0.9146 |
| `quality` | reject rate × 0.5, startup rejects × 0.5 | Q 0.9755 → 0.9872 |

`describeImprovement(kind)` gives the zh-TW sentence. The other two factors move by less than one
point (they are not exactly constant: a line that stops less also makes more parts).

## Order flow

```ts
import { simulateOrderFlow } from '@/sim/production';

const flow = simulateOrderFlow(
  { orderId: 'PO-1001', material: 'Cola 330 ml', quantity: 18000, dueDate: '2025-01-07' },
  { line: 'Line1', recipe: 'COLA-330', recipeNumber: 12, setpoints: { fillVolumeMl: 330, speedBpm: 120 },
    expectedScrapRate: 0.02, actual: line.oeeInput() },
);
flow.workOrder   // { workOrderId: 'WO-1001-1', targetQuantity: 18368, idealRunTimeS: 18368, … }   18000 / (1 − 0.02), rounded up
flow.job         // { jobId: 1, recipeNumber: 12, targetCount: 18368, setpoints: { fillVolumeMl: 330, speedBpm: 120 } }
flow.report      // { producedQuantity: 18071, goodQuantity: 17628, scrapQuantity: 443, completed: false, shortfall: 372, runTimeS, downTimeS, oee }
flow.messages    // nine OrderFlowMessage, in order:
```

| # | From → to | ISA-95 levels | Message | Typical transport |
|---|---|---|---|---|
| 1 | ERP → MES | 4 → 3 | Production order | web service / message queue (e.g. B2MML over REST) |
| 2 | MES (internal) | 3 | Schedule work order | inside the MES |
| 3 | MES → SCADA | 3 → 2 | Job order | OPC UA (Write / Call) |
| 4 | SCADA → PLC | 2 → 1 | Recipe download | PLC protocol (OPC UA, S7, EtherNet/IP, Modbus TCP) |
| 5 | PLC → Machine | 1 → 0 | Control outputs | I/O wiring / fieldbus, every scan |
| 6 | Machine → PLC | 0 → 1 | Sensor inputs | I/O wiring / fieldbus, every scan |
| 7 | PLC → SCADA | 1 → 2 | Process data | OPC UA subscription or polling |
| 8 | SCADA → MES | 2 → 3 | Production data | OPC UA / MQTT |
| 9 | MES → ERP | 3 → 4 | Production report | web service / message queue |

Each message has `step`, `from`, `to`, `fromLevel`, `toLevel`, `direction` (`down`, `up`,
`internal`), `name`, `isa95Object?`, `transport`, `summary` (one line for a diagram label) and
`payload`. `describeOrderFlowMessage(m)` gives zh-TW; `ISA95_LEVELS`, `describeIsa95Level(level)`
and `ORDER_SYSTEM_LEVEL` describe the levels 0–4.

`actual` is any `OeeInput`: the result of a `ProductionLine`, or hand-made numbers. The order is
`completed` when the good quantity reaches the ordered quantity; otherwise `shortfall` says how
many are missing, which is what the MES reports upward.

## What is modelled, what is not

- OEE follows the usual definition (run time ÷ planned production time, and so on) with planned
  breaks excluded and changeovers counted as availability loss. Plants differ on this: some
  exclude changeovers, some count short stops as downtime. State the convention when comparing
  figures.
- **Starved and blocked time is reported under `equipment-failure`** in the six big losses (there
  is no separate category for it in that scheme); `durationsS` keeps them apart.
- The line is one machine with stochastic stops: no buffers, no upstream or downstream machine, no
  operators, no maintenance crew, no wear. Starved and blocked stops are random events, not the
  result of a simulated neighbour.
- Breakdowns: exponential time from the end of one repair to the next failure (mean `mtbfS`);
  repair and other stop lengths uniform between 50 % and 150 % of their mean. Each kind of stop
  runs on its own clock; a stop that falls due while another one is in progress starts right after
  it. Micro-stops that fall inside another stop do not happen. During a planned break everything
  pauses, repairs included (a stop that a break interrupts continues afterwards, flagged
  `continued`).
- Parts: one every `idealCycleTimeS / speedFactor` seconds of running time; each is a reject with
  probability `rejectRate`; the first `startupRejects` parts after a changeover are rejects.
- `simulateOrderFlow` is a data-flow illustration: one order, one work order, one job. No
  scheduling, no material management, no genealogy, and the transports named are typical examples,
  not requirements of ISA-95.

## Notes for lesson authors

- **OEE bars and time waterfall**: `meter` (from `@/ui`) for A / P / Q / OEE and the four rows
  planned production time → run time → net run time → fully productive time from `oeeInput()` and
  `oee().losses`. The gallery page `#/dev/data-widgets` shows both plus a shift strip built from
  `timeline`.
- **Animating a shift**: call `line.step(dt × speed)` in a loop and re-read the getters; at 600×
  an 8 h shift takes 48 s. Use `seek(t)` for a scrubber.
- **Before/after comparisons**: build the improved line with `withImprovement()` and `seek` both
  lines to the same time.
- **Exercises**: let the learner compute A, P and Q from `oeeInput()` and check against `oee()`;
  or give `durationsS` and ask which factor a loss belongs to (`lossFactor`).
- **Signal journey**: the count in message 7 is the PLC counter a lesson can read through
  `@/sim/opcua` or publish through `@/sim/mqtt`'s `EdgeGateway`; message 8 is where that data
  becomes OEE.
- All `detail` texts are English; zh-TW comes from the `describe…` functions.
