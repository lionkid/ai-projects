# `@/sim/process`: plants, drives and controllers to automate

The things a PLC, a drive or a PID controller is connected to in the lessons: tanks, a heated
zone, a belt conveyor with sensors and a pusher, pneumatic cylinders, an induction motor behind
a contactor or a variable-frequency drive — plus the PID controller, tuning rules and
step-response metrics to close the loop.

| File | Contents |
|---|---|
| `dynamics.ts` | `FirstOrderLag`, `DeadTime`, `Fopdt`, `Integrator`, `RateLimiter`, `Transmitter` (4–20 mA, NE 43), `scaleLinear`, `clamp` |
| `tank.ts` | `Tank` (inlets, gravity / demand outlet, level switches, LT), `BatchTank` + `checkBatch` |
| `thermal.ts` | `HeatedZone` (FOPDT oven / barrel zone with door, load and product disturbances) |
| `pid.ts` | `Pid` (ISA standard form), `OnOff`, `fitFopdt`, `tuneZieglerNichols`, `tuneZieglerNicholsUltimate`, `tuneCohenCoon`, `tuneImc`, `stepMetrics` |
| `drive.ts` | `InductionMotor`, loads, `DolStarter`, `Vfd`, `VFD_PARAMS`, `describeVfdFault` |
| `conveyor.ts` | `Conveyor` with items, photo-eyes, pushers, stopper gates |
| `pneumatic.ts` | `Cylinder` with end switches |

```ts
import { Tank, Pid, Vfd, Conveyor } from '@/sim/process';                       // models (no DOM)
import { ProcessScene, drawTank, drawConveyor } from '@/ui/processGraphics';    // drawing (section 9)
```

Live example with all of it: `#/dev/process` (`src/dev/demos/process.ts`) — a PID level loop,
a VFD-driven conveyor with reproducible `OV` / `OC` trips, a batch sequence and the symbol set.

Contents: [1 Conventions](#1-conventions) · [2 Quick start](#2-quick-start) · [3 dynamics](#3-dynamicsts-building-blocks) ·
[4 Tanks](#4-tankts) · [5 Heated zone](#5-thermalts) · [6 PID and tuning](#6-pidts) · [7 Motor, DOL, VFD](#7-drivets) ·
[8 Conveyor and cylinder](#8-conveyorts-and-pneumaticts) · [9 Drawing](#9-drawing-uiprocessgraphics) ·
[10 Notes for lesson authors](#10-notes-for-lesson-authors) · [11 Limits](#11-limits-of-the-models) · [12 Tests](#12-tests)

## 1. Conventions

* **Units are SI and times are seconds**: m, m², m³/s, °C / K, N·m, kg·m², V, A, Hz. Speeds are
  rpm (motor) and m/s (belt). Openings, duties and fill levels are fractions 0…1; a `Transmitter`
  additionally reports percent of span and mA.
* **Stepping.** Every model advances by an explicit `dt`:
  * single-input blocks: `y = block.step(u, dt)` — the input is held over the step, the result is
    the output at the *end* of the step;
  * devices with several commands take them as a *partial, persistent* inputs object:
    `vfd.step({ runFwd: true }, dt)`, `dol.step({ run }, dt)`, `batch.step({ valveA }, dt)`,
    `cylinder.step(cmd, dt)` — what you do not mention keeps its last value;
  * assemblies are configured through setters / fields, then stepped: `tank.setInlet('V1', 0.4);
    tank.step(dt)`, `line.speed = 0.3; line.step(dt)`.
* **Any `dt` up to 50 ms is fine** (the cap of `createLoop`), and so is a varying `dt`: the blocks
  use exact discretisations where a closed form exists, the conveyor places events at their exact
  instants, and the drive models sub-step internally at 1 ms. See [10.2](#102-time-steps-and-sub-stepping).
* **No hidden randomness.** Noise and random gaps come from `createRng(seed)`; the same seed and
  the same calls give the same run. Nothing here touches the DOM, timers or `Math.random`.
* **Typos fail loudly**: `tank.inlet('V9')`, `line.sensor('PE9')`, `batch.switchOn('hi')` throw.
* Diagnostics are data (`fault: 'OV'`, `errors: ['mix-time']`); zh-TW wording for learners comes
  from the `describe…()` helpers (`describeVfdFault`, `describeBatchError`) and from the `name` /
  `help` fields of `VFD_PARAMS`.
* **Taiwan defaults**: mains is 60 Hz there, so `DEFAULT_MOTOR` is a 0.75 kW, 4-pole, 220 V / 60 Hz
  motor (synchronous speed 120·60/4 = **1800 rpm**, rated 1720 rpm) and the drive's factory
  settings are 60 Hz. For 50 Hz material use `MOTOR_400V_50HZ` (1500 rpm synchronous).

## 2. Quick start

A level loop, drawn (this is panel ① of the demo, shortened):

```ts
import { Tank, Pid } from '@/sim/process';
import { ProcessScene, drawTank, drawPipe, drawValve, drawTag } from '@/ui/processGraphics';

const tank = new Tank({
  area: 0.25, height: 1, level: 0.3,                                   // 1 % of span = 1 cm
  inlets: [{ id: 'LV', maxFlow: 0.008, strokeS: 1.5 }],                // control valve, 8 L/s
  outlet: { mode: 'gravity', maxFlow: 0.008, opening: 0.5 },
  transmitter: { min: 0, max: 1, tau: 0.5, noiseSd: 0.0015 },          // LT: 0–1 m → 4–20 mA
});
const pid = new Pid({ kp: 4, ti: 30 });                                // output 0…100 %
const H = 0.05; let acc = 0, sp = 50;

const scene = new ProcessScene(host, {
  height: 280, world: { xmin: 0, xmax: 100, ymin: 0, ymax: 57 },
  onFrame(dt) {
    acc += dt;
    while (acc >= H) {                                                 // controller at a fixed 50 ms
      acc -= H;
      tank.setInlet('LV', pid.update(sp, tank.transmitter.percent, H) / 100);
      tank.step(H);
    }
  },
  draw(cv) {
    drawPipe(cv, [[3, 47], [43, 47], [43, 38.5]], { flowing: tank.inflow > 0 });
    drawValve(cv, { x: 16, y: 47, open: tank.inlet('LV').opening, label: 'LV-101' });
    drawTank(cv, { x: 30, y: 6, w: 26, h: 32, level: tank.fill, label: 'T-101', setpoint: sp / 100 });
    drawTag(cv, { x: 81, y: 24, label: 'LT-101', text: `${tank.transmitter.percent.toFixed(1)} %` });
  },
});
// teardown: scene.destroy();
```

## 3. `dynamics.ts`: building blocks

| Block | Equation | Notes |
|---|---|---|
| `new FirstOrderLag(gain = 1, tau = 1, y0 = 0)` | τ·dy/dt + y = K·u | exact: `y ← K·u + (y − K·u)·e^(−dt/τ)`; 63.2 % after one τ for any `dt`. `tau = 0` = pure gain. |
| `new DeadTime(delayS, initial = 0)` | y(t) = u(t − θ) | time-stamped ring buffer, works with varying `dt`; exactly an n-sample delay when θ = n·dt, otherwise the output changes at the first step that ends at or after the true instant. `delayS` may change while running. |
| `new Fopdt({ gain, tau, deadTime, y0?, u0? })` | K·e^(−θs)/(τs + 1); steady state y = y0 + K·(u − u0) | dead time followed by the lag. `reset(u)` puts it in steady state. |
| `new Integrator({ gain?, y0?, min?, max? })` | dy/dt = K·u, limited | `.saturated` is `'low' \| 'high' \| null`. |
| `new RateLimiter({ risePerS, fallPerS?, y0? })` | \|dy/dt\| ≤ rate | valve stroke time, ramps. |
| `new Transmitter({ min, max, noiseSd?, tau?, seed? })` | damping lag + Gaussian noise | `.step(trueValue, dt)`, then `.value` (engineering units), `.percent`, `.mA`. |

`scaleLinear(x, inLo, inHi, outLo, outHi, clampOutput = false)` is the PLC "SCALE" block:
`scaleLinear(12, 4, 20, 0, 27648)` → 13824. `clamp(x, lo, hi)`, `gaussianNoise(rng, sd)`.

**Transmitter and NE 43.** The loop current follows the measurement but is limited to
3.8…20.5 mA (`NE43.satLow` / `satHigh`); `lt.fail = 'low' | 'high'` drives it to the failure levels
3.6 / 21.0 mA, which is how a broken sensor is told apart from "tank empty". Example: a 0–2 m
transmitter reads 12 mA at 1 m, 20.5 mA at 2.5 m (while `.percent` says 125). `classifyLoopCurrent(mA)`
returns `'failure-low' | 'under-range' | 'normal' | 'over-range' | 'failure-high'` the way an NE 43
input card does; `lt.fromMilliamps(mA)` is the receiver-side scaling.

## 4. `tank.ts`

### `Tank`

```ts
const tank = new Tank({
  area: 0.5, height: 2, level: 0,                       // m², m, m
  inlets: [{ id: 'V1', maxFlow: 0.01, strokeS: 0 }],    // valve or pump; several allowed
  outlet: { mode: 'gravity', maxFlow: 0.006, opening: 1 },   // or { mode: 'demand', flow: 0.004 }
  switches: [{ id: 'LSL', at: 0.2 }, { id: 'LSH', at: 1.8 }],
  transmitter: { noiseSd: 0.002, tau: 0.5 },            // range defaults to 0…height
});
tank.setInlet('V1', true);       // boolean or 0…1 (the actuator follows with strokeS)
tank.setOutlet(0.5);             // gravity mode;  tank.setDemand(0.004) in demand mode
tank.step(dt);
tank.level; tank.fill; tank.volume; tank.inflow; tank.outflow;
tank.switchOn('LSH'); tank.transmitter.mA; tank.overflow; tank.empty; tank.spilled; tank.totalIn; tank.totalOut;
```

Model: `A·dh/dt = Σ q_in − q_out`, with

* inlet flow = `maxFlow · opening` (independent of the level);
* **gravity outlet**: `q_out = maxFlow · opening · √(h / height)` (Torricelli). A constant inflow
  settles at `tank.equilibriumLevel(inflow) = height · (inflow / (maxFlow · opening))²` — a
  self-regulating process whose local time constant is `2·A·h / q_out`;
* **demand outlet**: a consumer takes `demand` m³/s whatever the level, until the tank is empty —
  an integrating process (no equilibrium), the harder one to control;
* liquid above `height` spills (`overflow`, `overflowFlow`, `spilled`); below `emptyLevel`
  (1 mm) the tank is `empty`.

The mass balance is exact for constant flows; the gravity outflow is integrated implicitly
(a quadratic in √h), so it is stable and non-negative for any `dt`. Step size barely matters: a
0.5 m² × 2 m tank draining through a 20 L/s outlet reaches 0.5 m after 50.00 s at `dt` = 1 ms and
50.05 s at 50 ms (analytic: 50 s).

`LevelSwitch` (`{ id, at, hysteresis? }`): on when the level rises to `at`, off below
`at − hysteresis` (default 1 % of the tank height).

Good teaching ranges: area 0.25–1 m², height 1–2 m, flows 2–20 L/s (0.002–0.02 m³/s) — filling
takes 10–100 s. For a gravity tank keep `inflow / (maxFlow · opening)` between 0.3 and 0.95 so
that the equilibrium lies at 10–90 %. Transmitter noise 0.1–0.3 % of span with 0.2–1 s damping
looks real without drowning the signal.

### `BatchTank`: feed A, feed B, mix, (heat,) drain

```ts
const mixer = new BatchTank();                    // 0.5 m² × 1.2 m, feeds 20 L/s, drain 40 L/s
mixer.step({ valveA, valveB, agitator, drain, heater }, dt);
mixer.switchOn('low' | 'mid' | 'high');           // 10 %, 50 %, 90 % of the height
mixer.volumeA; mixer.volumeB; mixer.mixedS; mixer.temperatureC; mixer.fill; mixer.ratioA;
mixer.draining; mixer.mixing; mixer.dryFire; mixer.tank /* the underlying Tank */;

const last = mixer.batches.at(-1);                // BatchRecord, appended when the tank is empty again
checkBatch(last, { volumeA: 0.3, volumeB: 0.24, mixS: 5, tolerance: 0.05, minTempC: undefined });
// → { ok: false, errors: ['mix-time'] };  describeBatchError('mix-time') → zh-TW sentence
```

What is recorded: the volumes of A and B and the temperature at the moment the drain valve
opens, the seconds the agitator ran **on the complete mixture** (the count restarts whenever a
feed valve is open, and only runs with the agitator on, enough liquid and the drain closed),
whether anything was fed after draining began (`fedWhileDraining`) and whether the tank ran
over. `BatchError` is `'volume-a' | 'volume-b' | 'mix-time' | 'temperature' | 'fed-while-draining' | 'overflow'`.

With the defaults, "A until `mid`, B until `high`, mix 5 s, drain" gives A = 0.300 m³ after
15 s, B = 0.240 m³ after another 12 s and an empty tank about 28 s after the drain opens
(gravity drain, ∝ √level). Feed valves act instantly; the contents are water (4186 J/kg·K) and
perfectly mixed on the way out; the optional heater (`heaterKw`) heats the whole contents and
sets `dryFire` when switched on with less than `heaterMinLevel` of liquid.

## 5. `thermal.ts`

```ts
const zone = new HeatedZone({ gain: 250, tau: 40, deadTime: 3, ambient: 25, sensorTau: 0, noiseSd: 0 });
const pv = zone.step(duty, dt);        // duty 0…1 → measured °C (also zone.measured; true value: zone.temperature)
zone.doorOpen = true;                  // heat loss × doorLossFactor (default 2)
zone.loadK = 20;                       // constant extra load, in K of steady-state drop
zone.addProduct(40, 20);               // cold product: a 40 K sink that fades with τ = 20 s
zone.steadyState(0.5);                 // 150 °C with the defaults;  zone.toFopdt() → { gain, tau, deadTime, y0 }
```

Model: one thermal mass behind a transport delay,

    τ · dT/dt = gain · u(t − θ) − loss · (T − ambient) − load

With the door closed and no product this is exactly FOPDT (K = `gain` per unit duty, τ, θ), so
the tuning rules of section 6 apply directly and `fitFopdt` recovers the parameters from a step
test (K 2.498 °C/%, τ 39.96 s, θ 2.98 s for the defaults). Heater power is proportional to the
duty, as with an SSR and time-proportioning; for a contactor-switched heater call
`zone.step(on ? 1 : 0, dt)`.

Reference results for the default zone, PID output 0…100 % → `duty = out / 100` (so K = 2.5 °C/%),
sample time 0.1 s, controller in auto and settled before the setpoint is stepped. Each cell is
overshoot (in % of the step) and 2 % settling time:

| Rule | Kp | Ti (s) | Td (s) | 25 → 150 °C | 140 → 150 °C |
|---|---|---|---|---|---|
| `tuneZieglerNichols(m, 'PI')` | 4.80 | 10 | – | 0.2 %, 42 s | 56 %, 45 s |
| `tuneZieglerNichols(m, 'PID')` | 6.40 | 6 | 1.5 | 1.7 %, 30 s | 21 %, 30 s |
| `tuneCohenCoon(m, 'PID')` | 7.21 | 7.2 | 1.08 | 0.5 %, 30 s | 32 %, 34 s |
| `tuneImc(m, 3, 'PI')` | 2.67 | 40 | – | 0 %, 98 s | 5 %, 18 s |
| `tuneImc(m, 10, 'PI')` | 1.23 | 40 | – | 0 %, 107 s | 0 %, 40 s |
| `tuneImc(m, 40, 'PI')` | 0.37 | 40 | – | 0 %, 159 s | 0 %, 159 s |

Read the two columns together. On the large step the heater sits at 100 % for 20–25 s, so the
plant sets the pace and anti-windup keeps the overshoot small — the tuning hardly shows. (The
IMC settings then creep in over the last degrees: the integral has to build up the 50 % holding
power with Ti = 40 s.) The small step shows the character of each rule: Ziegler–Nichols and
Cohen–Coon are tuned for fast disturbance rejection and overshoot a setpoint change by a fifth to
a half of the step; IMC with λ between θ and τ is the calm choice. Without output limits the ZN PI
loop would overshoot by 78 %.

An `OnOff` thermostat with a 4 K band around 150 °C swings between 139 and 161 °C: the dead time
carries the temperature far beyond the switching points.

## 6. `pid.ts`

### `Pid` — ISA standard form

    u = bias + Kp · ( e + (1/Ti)·∫e dt + Td·de/dt )        Kp: gain,  Ti, Td: seconds

(the parallel form of many drives and PLC blocks uses Ki = Kp/Ti and Kd = Kp·Td).

```ts
const pid = new Pid({
  kp: 4, ti: 30, td: 0,            // ti = 0 (or Infinity): no I term;  td = 0: no D term
  outMin: 0, outMax: 100,          // default 0…100
  action: 'reverse',               // 'reverse': e = SP − PV (heating, filling);  'direct': e = PV − SP (cooling, draining)
  antiWindup: 'clamp',             // 'none' | 'clamp' | 'back-calculation' (tracking time `tt`)
  derivativeFilterN: 10,           // D filter Tf = Td / N
  bias: 0, mode: 'auto', manualOutput: 0,
});
const out = pid.update(sp, pv, dt);           // call at a fixed sample time
pid.p; pid.i; pid.d; pid.error; pid.output; pid.saturated;   // 'low' | 'high' | null
pid.mode = 'manual'; pid.manualOutput = 35;   // bumpless in both directions
pid.reset();                                  // clear integral and derivative memory
```

Behaviour worth knowing:

* The derivative acts on the **measurement**, so a setpoint step causes no derivative kick; with
  a constant setpoint it equals Kp·Td·de/dt.
* The integral is accumulated in output units, so changing Kp or Ti while running does not bump
  the output.
* **Anti-windup**: `'none'` keeps integrating at a limit (use it to *show* wind-up), `'clamp'` stops
  integrating while the error pushes further into the limit, `'back-calculation'` bleeds the
  integral off with time constant `tt` (default Ti, or √(Ti·Td) with a D term).
* **Manual → auto** preloads the integral so the output continues from the manual value. A
  controller without I term cannot do that and jumps to `bias + Kp·e`. The preload happens in the
  first `update()` after the switch and uses that call's error — so a setpoint changed in the
  same cycle is absorbed too (no proportional kick; the loop then closes in on integral action
  alone, much more slowly). To record a setpoint *step response*, switch to auto first, let at
  least one `update()` pass, then change the setpoint.
* **Switching the I term off** (`ti = 0`) drops the integral, so the output jumps. To show "P-only
  leaves an offset" without that jump, park the integral in the bias first — the classic *manual
  reset*: `pid.bias += pid.i; pid.ti = 0;` (the demo does this).
* A P-only loop on a self-regulating process y = K·u settles at an error of
  `(SP − K·bias) / (1 + K·Kp)`: more gain shrinks the offset, only the right bias (or an I term)
  removes it.

`OnOff({ hysteresis = 1, action = 'reverse', initial = false })`: `update(sp, pv)` → boolean; on below
SP − h/2 and off above SP + h/2 for reverse action (the band is centred on the setpoint).

### Step test, tuning rules, metrics

```ts
const fit = fitFopdt(t, y, stepSize, { stepTime: 5 });   // two-point method → { gain, tau, deadTime, t283, t632, yFinal } | null
const tuning = tuneImc(fit, fit.deadTime * 3, 'PI');     // → { kp, ti, td, action }
Object.assign(pid, tuning);                              // the fields have the same names
const m = stepMetrics(t, y, sp, { y0, bandPct: 2 });     // overshootPct, riseTime, settlingTime, steadyStateError, iae, peak, peakTime, yFinal
```

* `fitFopdt`: τ = 1.5·(t₆₃.₂ − t₂₈.₃), θ = t₆₃.₂ − τ, K = Δy/Δu. Give it a response that has settled
  (or pass `yFinal`).
* `tuneZieglerNichols(model, 'P' | 'PI' | 'PID')` (reaction curve): P τ/(Kθ); PI 0.9·τ/(Kθ), θ/0.3;
  PID 1.2·τ/(Kθ), 2θ, 0.5θ. Needs θ > 0.
* `tuneZieglerNicholsUltimate(ku, pu, type)`: P 0.5·Ku; PI 0.45·Ku, Pu/1.2; PID 0.6·Ku, Pu/2, Pu/8.
* `tuneCohenCoon(model, type)`: as ZN with corrections in r = θ/τ (formulas in the TSDoc).
* `tuneImc(model, lambda, 'PI' | 'PID')`: PI Kp = τ/(K(λ + θ)), Ti = τ; PID Kp = (τ + θ/2)/(K(λ + θ/2)),
  Ti = τ + θ/2, Td = τθ/(2τ + θ). λ ≈ τ is calm, λ ≈ θ about as tight as the model allows.
* A rule returns `ti: Infinity` for a P controller (`Pid` reads that as "no I term", like 0) and
  the `action` that matches the sign of the process gain.
* `stepMetrics`: rise time is 10 → 90 %, the settling band is ±`bandPct` % of the step around the
  final value, `settlingTime` is NaN when the record ends before the response settles.

Level loop of the demo (process around 50 %: K ≈ 2.8 %/%, τ ≈ 88 s, valve stroke 1.5 s, LT
damping 0.5 s), setpoint 30 → 50 %, then the outlet valve opened from 50 to 90 %:

| Kp | Ti (s) | Setpoint step | After the disturbance |
|---|---|---|---|
| 4 | 30 | 6 % overshoot, settles (2 %) in ≈ 70 s | dips to 45 %, within 1 % again after ≈ 65 s |
| 10 | 12 | 2 % overshoot, ≈ 23 s | dips to 48 %, ≈ 16 s |
| 4 | 1.5 | 26 % overshoot, rings for ≈ 60 s | dips to 48 %, swings back past 51 % |
| 4 | off | stops 8 % short (bias 0) | settles at 36 % |

(The valve is fully open for the first seconds of these setpoint steps: Kp·e = 80 %.)

## 7. `drive.ts`

### Motor and load

```ts
const motor = new InductionMotor(DEFAULT_MOTOR, constantTorqueLoad(2, 0.01));   // both arguments optional
motor.ratedTorqueNm;  // 4.164 N·m  (750 W at 1720 rpm)
motor.syncRpm;        // 1800       (120 · 60 Hz / 4 poles)
motor.ratedSlipHz;    // 2.667 Hz   (80 rpm of slip)
motor.torqueAt(volts, hz, rpm); motor.ampsAt(volts, hz, rpm);                   // static characteristics, e.g. for a plot
motor.run(volts, hz, dt);   // advance (1 ms sub-steps);  motor.rpm, .torqueNm, .amps, .electricalW
```

| Nameplate | 0.75 kW | 4 poles | V | Hz | A | rpm | sync rpm | rated torque |
|---|---|---|---|---|---|---|---|---|
| `DEFAULT_MOTOR` | (1 HP) | | 220 | 60 | 3.4 | 1720 | 1800 | 4.164 N·m |
| `MOTOR_400V_50HZ` | | | 400 | 50 | 1.9 | 1420 | 1500 | 5.044 N·m |

Both: rotor inertia 0.002 kg·m², locked-rotor current 6.5 ×, locked-rotor torque 2.0 ×, breakdown
torque 2.6 ×, no-load current 0.45 ×, efficiency 0.80 — typical catalogue figures for this size,
not one maker's data. Pass any subset of `MotorNameplate` to change them; a rated speed at or
above the synchronous speed throws.

Loads (`MechanicalLoad { inertia, loadTorque(rpm), active? }`, all referred to the motor shaft):
`constantTorqueLoad(torqueNm, inertia)` — conveyor, extruder; `fanLoad(torqueAtRatedNm, ratedRpm,
inertia)` — torque ∝ speed². A passive load only opposes motion and holds the shaft at standstill;
`active: true` makes it a hanging load that pulls the shaft backwards. Without a load argument the
motor has 1 % friction and no extra inertia.

Model (quasi-static, from nameplate ratios — not an equivalent circuit):

* flux φ = (V/f) / (V_rated/f_rated); slip frequency f_s = f − rpm·poles/120, x = f_s / f_s,rated;
* torque T = T_rated · φ² · g(x): g = x up to the breakdown torque, then a straight line down to
  the locked-rotor torque at standstill; the same curve mirrored for negative slip (generating);
* current I = √(I_m² + I_r²): magnetising part (rises steeply when over-fluxed: +30 % at 110 %
  flux) and a rotor part ∝ φ·x that saturates towards the locked-rotor current;
* shaft: J·dω/dt = T − T_load, with J = rotor + load inertia;
* input power = shaft power + losses (30 % of the rated losses scale with φ²·f, 70 % with I²);
  it is negative while the motor brakes the load — that is what charges the DC bus.

### `DolStarter`: contactor + thermal overload relay

```ts
const dol = new DolStarter({ load: constantTorqueLoad(3, 0.01), overloadAmps: 3.4, tripClass: 10 });
dol.step({ run: km1Coil, reverse: km2Coil, reset: resetButton }, dt);
dol.contactor;        // main contacts closed (aux contact 13–14)
dol.tripped;          // overload relay tripped: its NC contact 95–96 is open → use `!dol.tripped` as the input
dol.status;           // 'stopped' | 'starting' | 'running' | 'tripped'
dol.motorRpm; dol.amps; dol.torquePct; dol.thermalPct; dol.fault /* null | 'OL' | 'SC' */; dol.trippedAt;
```

* Starting current ≈ 6.5 × rated (22 A for the default motor) until the motor is nearly up to
  speed: 0.4 s with a rated-torque load of 0.01 kg·m², 0.6 s with the demo's conveyor load.
* Overload relay: thermal image dθ/dt = ((I/I_set)² − θ)/τ, trip at θ = 1.125². Class 10 trips
  after 8 s at 7.2 × (9.8 s with the default motor stalled at 6.5 ×), 49 s at 3 ×, 123 s at 2 ×,
  ≈ 4.5 min at 1.5 ×; never at rated current (θ settles at 79 %). `tripClass: 20` doubles the times.
* `run` and `reverse` are the two contactor **coils**. Both on at once = phase-to-phase short:
  `fault: 'SC'` — the reason for the electrical interlock. Whether the motor restarts after a
  reset is up to your control circuit: a maintained `run` restarts it at once.
* `reset` acts on its rising edge. Simplification: a real bimetal needs minutes to cool before it
  can be reset; here a reset always works and leaves the relay warm (70 % of the trip level).
* `dol.phaseSwapped = true`: two motor leads swapped, the motor turns backwards.
* `lineVolts` / `lineHz` default to the motor's rating; a 50 Hz motor on 60 Hz (or the reverse) can
  be shown by setting them.

### `Vfd`: V/f drive

```ts
const vfd = new Vfd({
  motor: DEFAULT_MOTOR,                            // the motor really on the shaft
  load: constantTorqueLoad(0.6, 0.03),
  params: { controlSource: 'terminal', referenceSource: 'analog', accelS: 3, decelS: 3 },
  hardware: {},                                    // supply, DC link, braking resistor (defaults below)
});
const s = vfd.step({ runFwd: true, analogVolts: 7.5 }, dt);     // → VfdState; inputs persist
s.outputHz; s.referenceHz; s.outputVolts; s.motorRpm; s.displayRpm; s.amps; s.torquePct;
s.dcBusVolts; s.status; s.fault; s.thermalPct; s.braking;
vfd.setParam('P13', 10);  vfd.getParam('P13');  vfd.faultLog;  vfd.phaseSwapped = true;
```

`VfdInputs` (all persistent): `runFwd`, `runRev` (terminals; both together = stop), `reset` (rising
edge), `analogVolts` (0…10 V), `keypadRef` (Hz), `keypadRun`, `keypadReverse`, `fieldbusRef` (Hz),
`fieldbusRun`, `fieldbusReverse`, `presetIndex` (0-based). `VfdStatus`: `'ready' | 'accelerating' |
'running' | 'decelerating' | 'fault'`.

What it does:

* **Sources.** Only the selected sources are obeyed: with `controlSource: 'keypad'` (the factory
  setting) the terminals do nothing — the classic commissioning mistake, ready for a lesson.
  The reference comes from the keypad, the analog input (`P22`…`P23` for 0…10 V), a preset
  (`P30`–`P33`) or the fieldbus, and is limited to `minHz`…`maxHz`.
* **Ramps.** The ramp rate is `maxHz / accelS` (resp. `decelS`): 0 → 30 Hz with `accelS` 10 and
  `maxHz` 60 takes 5 s. Reversing ramps through zero. `stopMode: 'coast'` switches the output off.
* **V/f.** Output voltage = `ratedVolts · min(1, f / ratedHz)`, at most the supply voltage; above
  the base frequency the flux and the available torque fall (field weakening).
* **Trips** latch and switch the output off (the motor coasts); each is appended to `faultLog`
  (`{ fault, time, outputHz, amps, dcBusVolts }`, time-stamped to the millisecond):
  * `OC` — output current above `P40` % (default 200 %) of `P02`. Caused by a ramp too short for
    the inertia, a jammed load, or motor data that do not fit the motor.
  * `OV` — DC bus at `ovTripVolts`. While the motor brakes the load its input power is negative;
    the diode rectifier cannot return it, so the bus capacitors charge:
    ½·C·dV²/dt = −P_motor − P_standby − V²/R_brake (chopper on). The bus never falls below
    1.35 × the supply voltage (the rectifier holds it up).
  * `OL` — electronic motor protection: the same thermal image as the relay, 150 % of `P02` for
    60 s from cold (200 %: 28 s, 120 %: 2.5 min).
* **Reset**: rising edge of `reset`. A run command that is still on is ignored until it has been
  removed and given again; the thermal model is left at 70 %.
* **Braking resistor** (`P41` = 1): the chopper switches the resistor on at `chopperOnVolts` and off
  3 % below; the bus then hovers just under that level instead of tripping.
* `displayRpm` is what the keypad shows: computed from the output frequency and the *parameters*
  (`P03`, `P04`) — not the true shaft speed `motorRpm`.

`VfdHardware` defaults for the 220 V class (400 V class in brackets): `supplyVolts` 220 (400),
nominal bus 297 V (540 V), `ovTripVolts` 410 (820), `chopperOnVolts` 380 (760), `busCapacitanceF`
≈ 23 J stored per kW (391 µF for 0.75 kW / 220 V), `brakeOhms` sized for a peak braking power equal
to the motor rating (193 Ω), `overloadSecondsAt150` 60, `standbyW` 15. These are typical values,
not a standard.

### `VFD_PARAMS`: the keypad parameter list

A generic numbering (not copied from one maker); every entry has `code`, `field`, `group`, zh-TW
`name` and `help`, `unit`, `min`, `max`, `default`, `step`, optional `options` and `stopOnly`.

| Code | `VfdParams` field | Name | Range / options | Default | Stop only |
|---|---|---|---|---|---|
| P01 | `ratedVolts` | 馬達額定電壓 | 100–480 V | 220 | yes |
| P02 | `ratedAmps` | 馬達額定電流 | 0.1–100 A | 3.4 | yes |
| P03 | `ratedHz` | 馬達額定頻率 | 50 / 60 Hz | 60 | yes |
| P04 | `ratedRpm` | 馬達額定轉速 | 100–3600 rpm | 1720 | yes |
| P05 | `poles` | 馬達極數 | 2–12 | 4 | yes |
| P10 | `minHz` | 下限頻率 | 0–120 Hz | 0 | |
| P11 | `maxHz` | 上限頻率 | 1–120 Hz | 60 | yes |
| P12 | `accelS` | 加速時間 | 0.1–600 s | 10 | |
| P13 | `decelS` | 減速時間 | 0.1–600 s | 10 | |
| P14 | `stopMode` | 停止方式 | 0 = 減速停止 (`'ramp'`), 1 = 自由運轉停止 (`'coast'`) | 0 | |
| P20 | `controlSource` | 運轉指令來源 | 0 = 操作面板 (`'keypad'`), 1 = 外部端子 FWD／REV (`'terminal'`), 2 = 通訊 (`'fieldbus'`) | 0 | yes |
| P21 | `referenceSource` | 頻率指令來源 | 0 = 操作面板 (`'keypad'`), 1 = 類比輸入 0–10 V (`'analog'`), 2 = 多段速端子 (`'preset'`), 3 = 通訊 (`'fieldbus'`) | 0 | yes |
| P22 | `analogMinHz` | 類比輸入 0 V 對應頻率 | 0–120 Hz | 0 | |
| P23 | `analogMaxHz` | 類比輸入 10 V 對應頻率 | 0–120 Hz | 60 | |
| P30–P33 | `presets[0…3]` | 多段速 1–4 | 0–120 Hz | 15 / 30 / 45 / 60 | |
| P40 | `currentLimitPct` | 過電流跳脫準位 | 50–250 % | 200 | |
| P41 | `brakingResistor` | 煞車電阻 | 0 = 未安裝, 1 = 已安裝 | 0 | yes |

```ts
defaultVfdParams();                       // factory settings (220 V / 60 Hz motor data)
defaultVfdParams(MOTOR_400V_50HZ);        // P01–P05 from that nameplate, maxHz and analogMaxHz 50
vfd.setParam('P20', 1);                   // → { ok: true }  or  { ok: false, error, detail }
// error: 'unknown-code' | 'out-of-range' | 'not-an-option' | 'locked-while-running' (stop-only parameter, output on)
readVfdParam(params, 'P20');  writeVfdParam(params, 'P20', 1, running);   // the same on a bare VfdParams object
vfdParamDef('P12');                       // the table row
describeVfdFault('OV');                   // { code, name, meaning, causes[], remedies[] } in zh-TW
```

`new Vfd({ motor })` starts "commissioned": P01–P05 are taken from the motor you pass. To teach
commissioning, hand over wrong parameters on purpose — `params: defaultVfdParams()` with a
400 V / 50 Hz motor, or `ratedAmps` twice too high (the motor is then no longer protected), or
`ratedVolts: 380` on the 220 V motor (over-fluxed at low speed: high current, `OC`).

### Scenarios that behave well

Conveyor-like load on the default drive: `load: constantTorqueLoad(0.6, 0.03)` (0.6 N·m of
friction, 0.03 kg·m² at the shaft — 15 × the rotor inertia), run at 60 Hz, then stop:

| `decelS` | No braking resistor | With `P41` = 1 |
|---|---|---|
| 10 s | stops, bus stays at 297 V | – |
| 5 s | stops, bus rises to 347 V | – |
| 3 s | **OV** 0.22 s after the stop command; coasts ≈ 10 s | stops in 3.2 s, bus 380 V |
| 2 s | **OV** after 0.13 s | stops in 2.3 s |
| 1 s | **OV** after 0.07 s | stops in 1.6 s |
| 0.5 s | **OV** | **OV** (the resistor cannot take that much) |

| `accelS` (0 → 60 Hz) | Result |
|---|---|
| 0.3 s, 0.5 s | **OC** after 0.04 s / 0.09 s |
| 1 s | peak 5.0 A (147 %) — fine |
| 2 s, 3 s | peak 3.1 A / 2.5 A |

Further: a constant load of 1.62 × rated torque draws 150 % current → **OL** after 60 s; a fan
(`fanLoad(4.16, 1720, 0.02)`) takes 938 W at 60 Hz and 162 W at 30 Hz — the energy-saving argument
for drives on fans and pumps; the bare motor idles at 1.53 A at any frequency up to 60 Hz
(constant flux).

## 8. `conveyor.ts` and `pneumatic.ts`

```ts
const line = new Conveyor({
  lengthM: 3, speed: 0.3,                                   // or metersPerRev + setMotorRpm()
  spawn: { type: 'interval', everyS: 2, item: { lengthM: 0.25, kind: 'box' } },
  sensors: [{ id: 'PE1', x: 1.0 }, { id: 'H1', x: 1.2, type: 'height' }, { id: 'IND', x: 1.4, kinds: ['metal'] }],
  pushers: [{ id: 'P1', x: 2.15, widthM: 0.3, extendS: 0.3 }],
  stoppers: [{ id: 'S1', x: 0.8 }],
  seed: 1,
});
line.setMotorRpm(vfd.motorRpm);                 // belt speed = rpm / 60 · metersPerRev (negative = backwards)
line.pusher('P1').command = pushOutput;         // solenoid; .extended / .retracted are its reed switches
line.stopper('S1').closed = gateOutput;
for (const ev of line.step(dt)) { /* 'sensor' | 'spawn' | 'delivered' | 'pushed' | 'push-miss' | 'fell-off', each with its exact time */ }
line.sensor('PE1').blocked;                     // state at the end of the step
line.items; line.travel; line.counts;           // counts: spawned, delivered, pushed, fellOff, byKind[kind]
```

* Geometry is one-dimensional: `x` in metres from the infeed; an item covers `[x, x + lengthM]`
  (`x` is its **rear** edge). Items never overlap: they queue behind a closed stopper, behind a
  pusher that is not fully retracted, and behind each other.
* **Exact timing.** Within a step the speed is constant and every edge is computed at its true
  instant, so results do not depend on `dt`: a 0.22 m box at 0.35 m/s blocks a photo-eye for
  0.6286 s whatever the frame rate. `sensor.pulses`, `lastOnAt`, `lastOffAt` and `lastPulseS`
  also catch pulses that begin and end inside one step — which a slow PLC scan would miss, and
  that is a lesson in itself (compare `lastPulseS` with the scan time).
* **Sensors**: `'photo'` sees every item, `'height'` only `tall` ones, `kinds` restricts detection
  (inductive sensor → `['metal']`).
* **Spawning**: `{ type: 'interval', everyS, firstAtS?, item? }` (upstream machine with a fixed cycle)
  or `{ type: 'random', minGapM, maxGapM, item? }` (random clear gap); `item` is an `ItemSpec`
  (`lengthM` 0.2, `kind` 'box', `tall` false) or a function `(index, rng) => ItemSpec` for mixed
  products. `spawn: null` + `line.addItem({ x?, lengthM?, kind?, tall? })` for scripted scenes;
  `line.spawnPaused`, `removeItem(id)`, `clearItems()`, `resetCounts()`.
* **Pusher**: an item whose *centre* is within the plate (`x ± widthM/2`) at the moment the plate
  reaches full extension is removed (`'pushed'`); a full stroke with nothing there counts as
  `misses` (`'push-miss'`). So the valve must switch `extendS` before the item centre arrives:
  trigger from an upstream photo-eye plus belt travel (`line.travel` is the encoder), as the
  demo does. `pusher.cylinder.stuck = true` injects a jam.
* `beltMetersPerMotorRev(drumDiameterM, gearRatio)`: a 0.1 m drum behind a 20 : 1 gearbox moves
  15.7 mm per motor revolution → 0.45 m/s at 1720 rpm.

Good ranges: belt 2–5 m, 0.1–0.5 m/s, items 0.1–0.4 m with gaps ≥ 0.1 m, pusher plate about 0.1 m
wider than the item, strokes 0.2–0.5 s.

```ts
const cyl = new Cylinder({ extendS: 0.5, retractS: 0.5, valve: 'single' });   // 'double' = bistable valve
cyl.step(solenoid, dt);                 // 'double': cyl.step({ extend: y1, retract: y2 }, dt)
cyl.position;                           // 0 retracted … 1 extended, linear in time
cyl.extended; cyl.retracted;            // reed switches (within 2 % of the stroke end)
cyl.moving; cyl.extending; cyl.timeToEnd(); cyl.stuck = true;   // fault injection
```

## 9. Drawing: `@/ui/processGraphics`

Stateless draw helpers for `Canvas2D` (world coordinates, y up) and `ProcessScene`, a canvas with
its animation loop. HMI-style grey line-art; colour only for state (running / open / on = `--ok`,
fault = `--danger`, liquid = `--series-6`); theme-aware; cheap enough to call every frame. Import
by path — the module is not (yet) re-exported from `@/ui`.

| Helper | Anchor | Options |
|---|---|---|
| `drawTank(cv, o)` | bottom-left | `x, y, w, h, level` (0…1), `label?`, `labelPos?: 'top' \| 'bottom'`, `liquid?`, `switches?: { at, on, label? }[]`, `agitator?: { on, angle }`, `setpoint?` (0…1), `alarm?` |
| `drawPipe(cv, points, o?)` | polyline | `flowing?`, `phase?` (dashes move first → last point, one period per unit), `width?`, `color?`, `filled?` |
| `drawValve(cv, o)` | centre | `x, y, open` (boolean or 0…1), `label?`, `size?`, `vertical?`, `fault?`, `actuator?: 'solenoid' \| 'pneumatic' \| 'hand' \| 'none'` |
| `drawPump(cv, o)` | centre | `x, y, running`, `angle?`, `fault?`, `label?`, `size?`, `outlet?: 'right' \| 'left'` |
| `drawMotor(cv, o)` | centre | `x, y, running`, `angle?`, `fault?`, `label?`, `size?`, `shaft?: 'left' \| 'right' \| 'none'` |
| `drawCylinder(cv, o)` | rear end cap | `x, y, length, position` (0…1), `label?`, `thickness?`, `direction?: 'right' \| 'left' \| 'up' \| 'down'`, `switches?: boolean \| { retracted, extended }`, `fault?` |
| `drawStackLight(cv, o)` | foot of the pole | `x, y, red, amber, green` (`boolean \| 'blink'`), `flash?`, `size?`, `label?` |
| `drawLamp(cv, o)` | centre | `x, y, on` (`boolean \| 'blink'`), `color?` ('green', 'red', 'amber', 'blue' or CSS), `label?`, `r?`, `labelPos?`, `flash?` |
| `drawHeater(cv, o)` | left end | `x, y, w, duty` (0…1), `label?`, `height?` |
| `drawGauge(cv, o)` | centre | `x, y, r, value, min, max`, `unit?`, `label?`, `zones?: { from, to, color }[]`, `digits?` |
| `drawSensorBeam(cv, o)` | – | `from, to, blocked`, `blockedAt?` (0…1 along the beam), `label?` |
| `drawTag(cv, o)` | centre / side | `x, y, text`, `label?` (caption above), `tone?: 'neutral' \| 'ok' \| 'warn' \| 'danger' \| 'accent'`, `align?` |
| `drawConveyor(cv, o)` | near-left corner of the belt surface | `x, y, length, beltPhase, items`, `width?` (belt width), `height?` (frame depth), `sensors?`, `pusher?`, `stopper?`, `kindColors?`, `running?`, `legs?`, `label?` |

Positions and the required sizes (`w`, `h`, `length`, `r` of a gauge) are **world units**. The
optional sizes (`size`, `width`, `r` of a lamp, `thickness`, `height`) are world units too — but
leave them out and the symbol gets its standard size in screen pixels (valve 24 px, pump and motor
30 px, cylinder barrel and stack-light segment 16 px, lamp radius 7 px, pipe 6 px), which is
what you normally want: symbols then look the same in every scene and at every zoom.

`drawConveyor` takes the model's own arrays: `items: line.items, sensors: line.sensors, pusher:
line.pushers, stopper: line.stoppers, beltPhase: line.travel`, with `length: line.lengthM` in world
units (make the world metres). It is an oblique view: the belt runs to the right, pushers stand
behind it and push towards the viewer into a bin; `tall` items are drawn twice as high;
`kindColors: { reject: '--danger' }` colours items by kind.

```ts
const scene = new ProcessScene(host, {
  height: 260, world: { xmin: 0, xmax: 10, ymin: 0, ymax: 6 },   // plus any Canvas2D option
  onFrame(dt, time) { /* advance the models; runs every animation frame, also off-screen */ },
  draw(cv) { /* paint; skipped while the canvas is scrolled out of view */ },
  autoStart: true, maxDt: 0.05,
});
scene.speed = 4;            // time lapse: dt handed to onFrame is multiplied (after the maxDt cap)
scene.stop(); scene.start(); scene.running; scene.time; scene.redraw(); scene.cv; scene.loop;
scene.destroy();            // in the lesson's teardown
```

Layout advice: symbols, tags and labels keep their pixel size while the world scales, so on a
phone they take a larger share of the canvas. Leave room around them and look at the scene at
360 px width. Where something must sit a fixed number of pixels from a scaled object, convert
with the scale inside `draw`: `const px = 1 / cv.scale; drawTag(cv, { x: 0, y: -60 * px, … })`
(panel ② of the demo is laid out this way). Drive the animation yourself: let `phase` / `angle` /
`beltPhase` grow with flow, speed or belt travel.

## 10. Notes for lesson authors

### 10.1 Binding a PLC (or switches) to a model

Follow the order of `@/sim/plc`: plant → inputs → scan → outputs.

```ts
const scene = new ProcessScene(host, {
  ...,
  onFrame(dt) {
    line.step(dt); tank.step(dt);                                        // 1. the plant moves
    plc.setInput('PE1', line.sensor('PE1').blocked);                     // 2. sensors → inputs
    plc.setInput('OverloadOK', !dol.tripped);                            //    NC contact 95–96
    plc.setInput('LevelRaw', Math.round(scaleLinear(tank.transmitter.mA, 4, 20, 0, 27648)));
    plc.advance(dt * 1000);                                              // 3. the controller scans
    dol.step({ run: plc.getOutput('KM1') === true }, dt);                // 4. outputs → actuators
    line.speed = dol.motorRpm / 60 * line.metersPerRev;                  //    or line.setMotorRpm(dol.motorRpm)
    line.pusher('P1').command = plc.getOutput('Y1') === true;
    tank.setInlet('V1', plc.getOutput('FillValve') === true);
  },
});
```

| Device | Outputs → model | Model → inputs |
|---|---|---|
| `DolStarter` | `step({ run, reverse, reset })` | `contactor`, `!tripped`, `motorRpm`, `amps` |
| `Vfd`, terminals | `step({ runFwd, runRev, reset, analogVolts, presetIndex })` (AO 0–10 V → `analogVolts`) | `state.status === 'running'` (RUN relay), `state.fault !== null` (fault relay), `outputHz`, `amps` |
| `Vfd`, fieldbus | `step({ fieldbusRun, fieldbusReverse, fieldbusRef, reset })` — map your Modbus registers / control word onto these | `state` fields → status word and registers; `setParam` / `getParam` for parameter access |
| `Tank` | `setInlet(id, bool \| 0…1)`, `setOutlet(…)`, `setDemand(q)` | `switchOn(id)`, `transmitter.mA` / `.percent` / `.value` |
| `BatchTank` | `step({ valveA, valveB, agitator, drain, heater })` | `switchOn('low' \| 'mid' \| 'high')`, `tank.transmitter`, `temperatureC` |
| `HeatedZone` | `step(duty)` (0…1, or 0 / 1 for a contactor) | `measured` |
| `Conveyor` | `speed` / `setMotorRpm()`, `pusher(id).command`, `stopper(id).closed` | `sensor(id).blocked`, `pusher(id).extended` / `.retracted`, `travel` (encoder) |
| `Cylinder` | `step(bool)` or `step({ extend, retract })` | `extended`, `retracted` |

Remember the wiring conventions the lessons teach: stop buttons and the overload contact are NC,
so the *healthy* state is TRUE (`!dol.tripped`).

### 10.2 Time steps and sub-stepping

* Pass the frame's `dt` straight to the models; nothing here needs a smaller step for stability.
  `FirstOrderLag`, `Fopdt`, `HeatedZone`, `Transmitter`, `Cylinder` and the thermal images are
  exact; `Conveyor` is event-exact; `Tank` is implicit; `DolStarter` and `Vfd` cut the step into
  1 ms pieces themselves (a 50 ms frame costs 50 cheap sub-steps) and time-stamp their trips to
  the millisecond.
* **Controllers are sampled systems**: call `Pid.update` at a *fixed* sample time, as in the quick
  start (`acc += dt; while (acc >= H) …`) or with `substep(dt, H, fn)` from `@/ui`. The loop then
  behaves the same at 30 and 144 fps. 20–100 ms suits the tank, 0.1–1 s the heated zone.
* When a PLC with a 10 ms scan must not miss a short pulse, step plant and PLC together:
  `substep(dt, 0.01, (h) => { line.step(h); plc.setInput(…); plc.advance(h * 1000); … })`.
* **Time lapse**: `scene.speed = 5` hands `onFrame` up to 0.25 s per frame. All models take
  that; keep the PID on its fixed sample time, and remember that a pusher or a PLC scan runs
  5 × faster too.
* A hidden browser tab pauses the animation; `dt` is capped at `maxDt`, so time simply stops.

### 10.3 Checking task conditions

| Task | Condition |
|---|---|
| Level / temperature held | `Math.abs(tank.transmitter.percent - sp) < 1` continuously for N seconds (keep your own timer); or record `(t, pv)` and use `stepMetrics(t, pv, sp)`: `overshootPct < 10`, `Number.isFinite(settlingTime)` |
| No spill, no dry run | `tank.spilled === 0`, `!tank.empty`, `!mixer.dryFire` |
| Tuned from a step test | `fitFopdt(...)` close to the plant's values; the learner's `kp` / `ti` within a band around `tuneImc(...)` |
| Good batch | `checkBatch(mixer.batches.at(-1), recipe).ok`; show `errors.map(describeBatchError)` otherwise |
| Counting / sorting | `line.counts.pushed`, `line.counts.byKind.reject?.pushed`, `byKind.good?.delivered`, `line.pusher('P1').misses === 0` |
| "Every third box" | compare `line.counts.pushed` with `Math.floor(line.sensor('PE2').pulses / 3)` |
| Pulse vs. scan time | `line.sensor('PE1').lastPulseS` against the PLC scan time |
| Drive commissioned | `vfd.params.controlSource === 'terminal'`, `vfd.getParam('P12') >= 2`, `vfd.params.ratedAmps === 3.4` |
| Runs at the reference | `s.status === 'running' && Math.abs(s.outputHz - 45) < 0.1` |
| Stop without a trip | after the stop: `vfd.status === 'ready' && vfd.faultLog.length === 0` |
| Reproduce / explain a trip | `vfd.faultLog.some((f) => f.fault === 'OV')`, then cured: no new entry after the change |
| Direction of rotation | `vfd.motorRpm > 0` while FWD is commanded (inject `phaseSwapped`) |
| Interlock present | `dol.fault !== 'SC'` after pressing both direction buttons |
| Overload handled | `dol.tripped` seen, then reset and running again: `dol.status === 'running'` |
| Sequence with end switches | `cyl.extended` reached; with `cyl.stuck = true` the learner's timeout alarm must come up |

### 10.4 Faults and disturbances you can inject

`transmitter.fail = 'low' | 'high'` (3.6 / 21 mA) · `tank.setOutlet()` / `setDemand()` (load change) ·
`zone.doorOpen`, `zone.loadK`, `zone.addProduct()` · `cylinder.stuck`, `pusher.cylinder.stuck` ·
`vfd.phaseSwapped`, `dol.phaseSwapped` · wrong `P01`–`P05`, `P20`, `P21` · a short `P12` / `P13` on a
high-inertia load · `constantTorqueLoad(1.7 * motor.ratedTorqueNm, …)` (overload) · on a
`DolStarter`, a load above the locked-rotor torque (2 × rated: the motor stalls and the relay trips
after ≈ 10 s) · `tripClass`, `overloadAmps` set wrongly.

## 11. Limits of the models

Stated plainly, so a lesson does not promise more than the model shows:

* **Motor**: quasi-static characteristic from nameplate ratios. No stator resistance (full torque
  down to 0 Hz without voltage boost), no electrical transients, no saturation other than the
  magnetising-current curve, no temperature effects, no single-phasing. Efficiency and power
  factor are not outputs; `electricalW` is good for energy comparisons, not for billing.
* **Vfd**: plain V/f. No slip compensation, vector control, torque / current limiting ("stall
  prevention"), auto-restart, flying start, DC injection braking, S-curves, skip frequencies or
  PID function. OC is an instantaneous threshold; OV comes from a capacitor energy balance with
  an ideal rectifier (no bus sag, no ripple, no mains over-voltage); the braking resistor never
  overheats. The parameter numbers are generic — real drives differ, which is worth one sentence
  in a lesson.
* **DolStarter**: ideal contactor (no bounce, no welding, no coil drop-out voltage), the supply
  does not sag during a start, star-delta and soft starters are not modelled. Reset needs no
  cooling time (the relay is left at 70 %).
* **Tank**: constant cross-section, inlet flow independent of level and pressure, valves are
  linear, no pipe dead time (add a `DeadTime` yourself if a lesson needs it).
* **BatchTank**: water-like contents, perfect mixing at the outlet, instant feed valves.
* **HeatedZone**: one lumped temperature; cooling only by loss to ambient (no active cooling).
* **Conveyor**: one lane, no item width or mass, no slip, no jams; a pusher removes an item
  instantly at full extension; the belt speed is whatever you set — couple it to a motor model for
  run-up and coasting.
* **Cylinder**: constant speed, no pressure, cushioning or load dependence.
* **Pid**: no setpoint weighting, feed-forward, gain scheduling or auto-tuning; the D filter is a
  first-order lag (N = 10).

## 12. Tests

`npx vitest run src/sim/process` — 179 tests in 8 files. `readme.test.ts` recomputes the reference
tables and worked examples of sections 3–8 of this README (the overload trip times are checked in
`drive.test.ts`), so the document cannot silently drift from the models.
The module tests use hand-checked numbers: 63.2 % at
one time constant for `dt` from 1 ms to 5 s; exact dead time; tank mass balance, equilibrium and
Torricelli drain time; P-only offset, wind-up with each anti-windup mode, bumpless transfer,
direct / reverse action; FOPDT fit and every tuning table; step metrics against analytic first-
and second-order responses; VFD ramp times for several `dt`, V/f and field weakening, source
selection, OV / OC / OL trip and no-trip cases, latching, reset and start inhibit, the parameter
table; DOL inrush, class 10 / 20 trip times, reversing, short circuit; conveyor sensor edges for
several `dt`, sub-step pulses, queueing, spawning, pusher hits and misses; cylinder switches.
