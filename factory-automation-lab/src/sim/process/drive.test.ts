import { describe, it, expect } from 'vitest';
import {
  InductionMotor, DolStarter, Vfd, DEFAULT_MOTOR, MOTOR_400V_50HZ, constantTorqueLoad, fanLoad,
  VFD_PARAMS, vfdParamDef, defaultVfdParams, readVfdParam, writeVfdParam, describeVfdFault,
  type VfdInputs, type VfdState, type VfdParams, type MechanicalLoad,
} from './drive';

// Default motor: 0.75 kW, 220 V, 60 Hz, 3.4 A, 1720 rpm, 4 poles.
const TN = 750 / (1720 * 2 * Math.PI / 60);          // rated torque 4.164 N·m
const IN = 3.4;

function runVfd(vfd: Vfd, inputs: Partial<VfdInputs>, seconds: number, dt = 0.01, each?: (s: VfdState, t: number) => void): VfdState {
  let s = vfd.state;
  const n = Math.round(seconds / dt);
  for (let k = 1; k <= n; k++) { s = vfd.step(inputs, dt); each?.(s, k * dt); }
  return s;
}
function runDol(dol: DolStarter, inputs: Parameters<DolStarter['step']>[0], seconds: number, dt = 0.01, each?: (t: number) => void): void {
  const n = Math.round(seconds / dt);
  for (let k = 1; k <= n; k++) { dol.step(inputs, dt); each?.(k * dt); }
}
const terminal = (extra: Partial<VfdParams> = {}): Partial<VfdParams> => ({ controlSource: 'terminal', referenceSource: 'keypad', ...extra });
const frictionless = () => constantTorqueLoad(0, 0);

describe('InductionMotor: static characteristics', () => {
  const m = new InductionMotor();

  it('derives synchronous speed, rated torque and rated slip from the nameplate', () => {
    expect(m.syncRpm).toBe(1800);                           // 120 × 60 / 4
    expect(m.ratedTorqueNm).toBeCloseTo(4.1639, 4);         // 750 W / 180.12 rad/s
    expect(m.ratedSlipHz).toBeCloseTo(2.6667, 4);           // 80 rpm of 1800 → 4.44 % of 60 Hz
    const m50 = new InductionMotor(MOTOR_400V_50HZ);
    expect(m50.syncRpm).toBe(1500);
    expect(m50.ratedTorqueNm).toBeCloseTo(5.0436, 4);       // 750 W / 148.70 rad/s
    expect(() => new InductionMotor({ ratedRpm: 1800 })).toThrow(/synchronous/);
  });

  it('torque is proportional to slip up to breakdown, then falls to the locked-rotor torque', () => {
    expect(m.torqueAt(220, 60, 1800)).toBeCloseTo(0, 9);            // no slip, no torque
    expect(m.torqueAt(220, 60, 1760) / TN).toBeCloseTo(0.5, 9);     // half the rated slip
    expect(m.torqueAt(220, 60, 1720) / TN).toBeCloseTo(1, 9);       // rated point
    expect(m.torqueAt(220, 60, 1592) / TN).toBeCloseTo(2.6, 9);     // breakdown at 2.6 × 80 rpm slip
    expect(m.torqueAt(220, 60, 0) / TN).toBeCloseTo(2.0, 9);        // locked rotor
    expect(m.torqueAt(220, 60, 800) / TN).toBeGreaterThan(2.0);
    expect(m.torqueAt(220, 60, 800) / TN).toBeLessThan(2.6);
    expect(m.torqueAt(220, 60, 1840) / TN).toBeCloseTo(-0.5, 9);    // above synchronous speed: generator
    expect(m.torqueAt(0, 0, 1000)).toBe(0);                         // disconnected
  });

  it('current: 6.5 × rated at standstill, rated at the rated point, magnetising current at no load', () => {
    expect(m.ampsAt(220, 60, 0) / IN).toBeCloseTo(6.5, 6);
    expect(m.ampsAt(220, 60, 900) / IN).toBeGreaterThan(5.5);       // still high at half speed
    expect(m.ampsAt(220, 60, 1720)).toBeCloseTo(3.4, 9);
    expect(m.ampsAt(220, 60, 1800)).toBeCloseTo(1.53, 9);           // 0.45 × 3.4 A
  });

  it('depends on V/f: same torque at the same slip speed, torque ∝ V² on a weak supply', () => {
    expect(m.fluxAt(110, 30)).toBeCloseTo(1, 12);
    expect(m.torqueAt(110, 30, 860) / TN).toBeCloseTo(0.5, 9);      // 900 − 40 rpm
    expect(m.torqueAt(198, 60, 1720) / TN).toBeCloseTo(0.81, 9);    // −10 % voltage → −19 % torque
    expect(m.fluxAt(220, 50)).toBeCloseTo(1.2, 12);                 // 60 Hz motor on 50 Hz: over-fluxed
    expect(m.ampsAt(220, 50, 1500) / m.ampsAt(220, 60, 1800)).toBeGreaterThan(1.6);
  });

  it('settles at the rated point under rated load and draws rated power / efficiency', () => {
    const motor = new InductionMotor({}, constantTorqueLoad(TN, 0.01));
    motor.run(220, 60, 3);
    expect(motor.rpm).toBeCloseTo(1720, 3);
    expect(motor.amps).toBeCloseTo(3.4, 4);
    expect(motor.torqueNm).toBeCloseTo(TN, 4);
    expect(motor.electricalW).toBeCloseTo(937.5, 1);                // 750 W / 0.8
  });

  it('the bare motor coasts to a stop; a frictionless flywheel does not', () => {
    const bare = new InductionMotor();
    bare.run(220, 60, 1);
    expect(bare.rpm).toBeGreaterThan(1798);
    bare.run(0, 0, 20);                                              // 1 % friction on 0.002 kg·m²: about 9 s
    expect(bare.rpm).toBe(0);
    const wheel = new InductionMotor({}, constantTorqueLoad(0, 0.01));
    wheel.run(220, 60, 2);
    wheel.run(0, 0, 20);
    expect(wheel.rpm).toBeGreaterThan(1790);
  });

  it('a hanging (active) load drives the motor above synchronous speed when lowering', () => {
    const hoist: MechanicalLoad = { inertia: 0.01, active: true, loadTorque: () => TN };   // load pulls towards negative rpm
    const motor = new InductionMotor({}, hoist);
    motor.run(220, -60, 3);                                          // lowering: motor runs in the direction of the load
    expect(motor.rpm).toBeCloseTo(-1880, 2);                         // 80 rpm *above* synchronous speed
    expect(motor.electricalW).toBeLessThan(0);                       // regenerating
    motor.run(220, 60, 3);                                           // hoisting
    expect(motor.rpm).toBeCloseTo(1720, 2);
  });
});

describe('DolStarter', () => {
  it('starts with 6.5 × rated current, which falls only when the motor is nearly up to speed', () => {
    const dol = new DolStarter({ load: constantTorqueLoad(TN, 0.01) });
    expect(dol.status).toBe('stopped');
    dol.step({ run: true }, 0.001);
    expect(dol.amps / IN).toBeGreaterThan(6.4);                      // inrush
    expect(dol.contactor).toBe(true);
    expect(dol.status).toBe('starting');
    let tUp = NaN, ampsAtHalfSpeed = NaN;
    runDol(dol, {}, 2, 0.001, (t) => {
      if (Number.isNaN(ampsAtHalfSpeed) && dol.motorRpm >= 900) ampsAtHalfSpeed = dol.amps;
      if (Number.isNaN(tUp) && dol.status === 'running') tUp = t;
    });
    expect(ampsAtHalfSpeed / IN).toBeGreaterThan(5.5);
    // Mean accelerating torque ≈ (2.3 − 1) × 4.16 N·m on 0.012 kg·m² → about 0.4 s to 180 rad/s.
    expect(tUp).toBeGreaterThan(0.3);
    expect(tUp).toBeLessThan(0.5);
    expect(dol.amps).toBeCloseTo(3.4, 3);
    expect(dol.motorRpm).toBeCloseTo(1720, 2);
    expect(dol.torquePct).toBeCloseTo(100, 2);
    runDol(dol, { run: false }, 1);
    expect(dol.status).toBe('stopped');
    expect(dol.amps).toBe(0);
    expect(dol.motorRpm).toBe(0);                                    // the load torque brakes it within 0.5 s
  });

  it('a heavier flywheel takes longer to start', () => {
    const dol = new DolStarter({ load: fanLoad(TN, 1720, 0.05) });
    let tUp = NaN;
    runDol(dol, { run: true }, 3, 0.001, (t) => { if (Number.isNaN(tUp) && dol.status === 'running') tUp = t; });
    expect(tUp).toBeGreaterThan(0.8);
    expect(tUp).toBeLessThan(1.4);
    expect(dol.motorRpm).toBeCloseTo(1720, 1);                       // the fan takes rated torque at 1720 rpm
  });

  it('overload relay trips a stalled motor after about 10 s (class 10) and opens the contactor', () => {
    // The load needs 3 × rated torque, the motor has only 2 × at standstill: it never moves.
    const dol = new DolStarter({ load: constantTorqueLoad(3 * TN, 0.01) });
    runDol(dol, { run: true }, 9.5, 0.05);
    expect(dol.motorRpm).toBe(0);
    expect(dol.amps / IN).toBeCloseTo(6.5, 6);
    expect(dol.tripped).toBe(false);
    runDol(dol, {}, 1, 0.05);
    // τ = 8 s / ln(7.2² / (7.2² − 1.125²)) = 323.7 s;  t = τ·ln(6.5² / (6.5² − 1.125²)) = 9.84 s
    expect(dol.tripped).toBe(true);
    expect(dol.fault).toBe('OL');
    expect(dol.trippedAt).toBeCloseTo(9.84, 1);
    expect(dol.status).toBe('tripped');
    expect(dol.contactor).toBe(false);
    expect(dol.amps).toBe(0);
    expect(dol.thermalPct).toBeGreaterThan(99);
  });

  it('trip class: 8 s at 7.2 × the setting for class 10, 16 s for class 20', () => {
    for (const [tripClass, seconds] of [[10, 8], [20, 16]]) {
      // Locked-rotor current 22.1 A is 7.2 × a setting of 3.069 A.
      const dol = new DolStarter({ load: constantTorqueLoad(3 * TN, 0.01), overloadAmps: 22.1 / 7.2, tripClass });
      runDol(dol, { run: true }, 20, 0.05);
      expect(dol.trippedAt).toBeCloseTo(seconds, 1);
    }
  });

  it('holds at rated load and trips after a few minutes at 150 % current', () => {
    const ok = new DolStarter({ load: constantTorqueLoad(TN, 0.01) });
    runDol(ok, { run: true }, 600, 0.05);
    expect(ok.fault).toBeNull();
    expect(ok.thermalPct).toBeGreaterThan(60);
    expect(ok.thermalPct).toBeLessThan(80);                          // settles at 1 / 1.125² = 79 %

    const over = new DolStarter({ load: constantTorqueLoad(1.6245 * TN, 0.01) });
    runDol(over, { run: true }, 30, 0.05);
    expect(over.amps / IN).toBeCloseTo(1.5, 3);                      // 162 % torque draws 150 % current
    runDol(over, {}, 300, 0.05);
    // 323.7 s × ln(1.5² / (1.5² − 1.125²)) = 268 s from cold; the starting current makes it a little sooner.
    expect(over.fault).toBe('OL');
    expect(over.trippedAt).toBeGreaterThan(240);
    expect(over.trippedAt).toBeLessThan(270);
  });

  it('stays tripped until reset (rising edge); the relay stays warm', () => {
    let jammed = true;
    const dol = new DolStarter({ load: { inertia: 0.01, loadTorque: () => (jammed ? 3 * TN : TN) } });
    runDol(dol, { run: true }, 12, 0.05);
    expect(dol.tripped).toBe(true);
    runDol(dol, { run: true }, 5, 0.05);                             // start signal still on: nothing happens
    expect(dol.contactor).toBe(false);
    jammed = false;
    runDol(dol, { reset: true }, 0.5, 0.05);                         // reset pressed: with run still on it restarts at once
    expect(dol.fault).toBeNull();
    expect(dol.motorRpm).toBeGreaterThan(1600);
    expect(dol.thermalPct).toBeGreaterThan(70);                      // warm, not cold
    expect(dol.thermalPct).toBeLessThan(80);
    runDol(dol, {}, 30, 0.05);                                       // (reset button still held down)
    jammed = true;                                                   // jams again: trips much sooner than the 9.8 s from cold
    const t0 = dol.time;
    runDol(dol, {}, 6, 0.05);
    expect(dol.tripped).toBe(true);
    expect(dol.trippedAt - t0).toBeGreaterThan(1.5);
    expect(dol.trippedAt - t0).toBeLessThan(4.5);
    runDol(dol, {}, 1, 0.05);                                        // reset is still held: no new edge, stays tripped
    expect(dol.tripped).toBe(true);
    runDol(dol, { reset: false }, 0.1, 0.05);
    runDol(dol, { reset: true, run: false }, 0.1, 0.05);
    expect(dol.fault).toBeNull();
    expect(dol.status).toBe('stopped');
  });

  it('reversing starter: runs backwards, and both contactors together are a short circuit', () => {
    const dol = new DolStarter({ load: constantTorqueLoad(TN, 0.01) });
    runDol(dol, { reverse: true }, 2);
    expect(dol.direction).toBe(-1);
    expect(dol.motorRpm).toBeCloseTo(-1720, 2);
    expect(dol.torquePct).toBeCloseTo(-100, 2);
    runDol(dol, { run: true }, 0.01);                                // no interlock: KM1 and KM2 closed together
    expect(dol.fault).toBe('SC');
    expect(dol.status).toBe('tripped');
    expect(dol.tripped).toBe(false);                                 // it was the breaker, not the overload relay
    expect(dol.contactor).toBe(false);
    runDol(dol, { run: false, reverse: false, reset: true }, 0.01);
    expect(dol.fault).toBeNull();
  });

  it('two swapped motor leads reverse the rotation', () => {
    const dol = new DolStarter({ load: constantTorqueLoad(TN, 0.01) });
    dol.phaseSwapped = true;
    runDol(dol, { run: true }, 2);
    expect(dol.direction).toBe(1);
    expect(dol.motorRpm).toBeCloseTo(-1720, 2);
  });

  it('gives the same run-up for any outer step size', () => {
    const rpmAfter = (dt: number) => {
      const dol = new DolStarter({ load: constantTorqueLoad(TN, 0.01) });
      runDol(dol, { run: true }, 0.2, dt);
      return dol.motorRpm;
    };
    const ref = rpmAfter(0.001);
    expect(rpmAfter(0.05)).toBeCloseTo(ref, 6);
    expect(rpmAfter(0.02)).toBeCloseTo(ref, 6);
  });
});

describe('Vfd: ramps and V/f', () => {
  it('reaches the reference after accelS × Δf / maxHz', () => {
    for (const dt of [0.01, 0.016, 0.05]) {
      const vfd = new Vfd({ load: frictionless(), params: terminal({ accelS: 4, decelS: 6 }) });
      expect(vfd.status).toBe('ready');
      /** Run until `status` appears (at most `limit` seconds); returns the time that took. */
      const timeUntil = (inputs: Partial<VfdInputs>, status: VfdState['status'], limit: number): number => {
        const t0 = vfd.time;
        vfd.step(inputs, dt);
        while (vfd.status !== status && vfd.time - t0 < limit) vfd.step({}, dt);
        return vfd.time - t0;
      };
      // 0 → 30 Hz with 4 s for 0 → 60 Hz: 2.0 s
      let t = timeUntil({ runFwd: true, keypadRef: 30 }, 'running', 5);
      expect(t).toBeGreaterThan(2 - 1e-6);
      expect(t).toBeLessThan(2 + dt + 0.002);
      expect(vfd.outputHz).toBe(30);
      // 30 → 10 Hz with 6 s for 60 → 0 Hz: 2.0 s
      t = timeUntil({ keypadRef: 10 }, 'running', 5);
      expect(t).toBeGreaterThan(2 - 1e-6);
      expect(t).toBeLessThan(2 + dt + 0.002);
      expect(vfd.outputHz).toBe(10);
      // Ramp stop: 10 → 0 Hz in 1.0 s, then the output switches off
      t = timeUntil({ runFwd: false }, 'ready', 5);
      expect(t).toBeGreaterThan(1 - 1e-6);
      expect(t).toBeLessThan(1 + dt + 0.002);
      expect(vfd.outputOn).toBe(false);
      expect(vfd.outputVolts).toBe(0);
    }
  });

  it('ramps linearly and names the phase', () => {
    const vfd = new Vfd({ load: frictionless(), params: terminal({ accelS: 4, decelS: 6 }) });
    runVfd(vfd, { runFwd: true, keypadRef: 30 }, 1);
    expect(vfd.outputHz).toBeCloseTo(15, 6);                // 15 Hz/s
    expect(vfd.status).toBe('accelerating');
    runVfd(vfd, {}, 2);
    expect(vfd.status).toBe('running');
    runVfd(vfd, { keypadRef: 10 }, 1);
    expect(vfd.outputHz).toBeCloseTo(20, 6);                // 10 Hz/s
    expect(vfd.status).toBe('decelerating');
    runVfd(vfd, { runFwd: false }, 1.5);
    expect(vfd.outputHz).toBeCloseTo(5, 6);                 // a stop command ramps down as well
    expect(vfd.status).toBe('decelerating');
    expect(vfd.outputOn).toBe(true);
  });

  it('keeps V/f constant up to the rated frequency and the voltage constant above it', () => {
    const vfd = new Vfd({ load: frictionless(), params: terminal({ accelS: 2, maxHz: 90 }) });
    let s = runVfd(vfd, { runFwd: true, keypadRef: 30 }, 3);
    expect(s.outputVolts).toBeCloseTo(110, 9);              // 220 V × 30/60
    expect(s.motorRpm).toBeCloseTo(900, 3);                 // 120 × 30 / 4, no load → no slip
    expect(s.displayRpm).toBeCloseTo(860, 9);               // the keypad shows 30 Hz × 1720 / 60
    expect(s.amps).toBeCloseTo(1.53, 3);                    // magnetising current only
    expect(s.referenceHz).toBe(30);
    s = runVfd(vfd, { keypadRef: 60 }, 3);
    expect(s.outputVolts).toBeCloseTo(220, 9);
    expect(s.motorRpm).toBeCloseTo(1800, 3);
    s = runVfd(vfd, { keypadRef: 90 }, 3);
    expect(s.outputHz).toBe(90);
    expect(s.outputVolts).toBeCloseTo(220, 9);              // field weakening: no more voltage to give
    expect(s.motorRpm).toBeCloseTo(2700, 3);
    expect(vfd.motor.fluxAt(s.outputVolts, s.outputHz)).toBeCloseTo(2 / 3, 9);
  });

  it('slips more under load: rated torque costs 80 rpm at any frequency', () => {
    const vfd = new Vfd({ load: constantTorqueLoad(TN, 0.005), params: terminal({ accelS: 2 }) });
    let s = runVfd(vfd, { runFwd: true, keypadRef: 60 }, 4);
    expect(s.motorRpm).toBeCloseTo(1720, 2);
    expect(s.amps).toBeCloseTo(3.4, 3);
    expect(s.torquePct).toBeCloseTo(100, 2);
    s = runVfd(vfd, { keypadRef: 20 }, 12);
    expect(s.motorRpm).toBeCloseTo(520, 2);                 // 600 − 80
    expect(s.amps).toBeCloseTo(3.4, 3);
  });

  it('limits the reference to minHz … maxHz', () => {
    const vfd = new Vfd({ load: frictionless(), params: terminal({ accelS: 1, decelS: 1, minHz: 10, maxHz: 50 }) });
    expect(runVfd(vfd, { runFwd: true, keypadRef: 80 }, 2).outputHz).toBe(50);
    expect(runVfd(vfd, { keypadRef: 3 }, 2).outputHz).toBe(10);
    expect(runVfd(vfd, { keypadRef: NaN }, 2).outputHz).toBe(10);
    expect(runVfd(vfd, { runFwd: false }, 2).outputHz).toBe(0);
  });

  it('reverses through zero: decelerate, then accelerate the other way', () => {
    const vfd = new Vfd({ load: frictionless(), params: terminal({ accelS: 6, decelS: 6 }) });
    runVfd(vfd, { runFwd: true, keypadRef: 30 }, 4);
    expect(vfd.outputHz).toBe(30);
    runVfd(vfd, { runFwd: false, runRev: true }, 1.5);
    expect(vfd.outputHz).toBeCloseTo(15, 6);                // still forward, on the way down
    expect(vfd.status).toBe('decelerating');
    expect(vfd.referenceHz).toBe(-30);
    runVfd(vfd, {}, 3);
    expect(vfd.outputHz).toBeCloseTo(-15, 6);
    expect(vfd.status).toBe('accelerating');
    const s = runVfd(vfd, {}, 2);
    expect(s.outputHz).toBe(-30);
    expect(s.motorRpm).toBeCloseTo(-900, 2);
    expect(s.displayRpm).toBeCloseTo(-860, 9);
    expect(s.status).toBe('running');
  });

  it('FWD and REV together mean stop', () => {
    const vfd = new Vfd({ load: frictionless(), params: terminal({ accelS: 1, decelS: 1 }) });
    runVfd(vfd, { runFwd: true, keypadRef: 30 }, 2);
    expect(runVfd(vfd, { runRev: true }, 2).status).toBe('ready');
  });

  it('coast stop: the output is off at once and the load runs down by itself', () => {
    // 0.5 N·m of friction on 0.012 kg·m²: 41.7 rad/s² = 398 rpm per second.
    const vfd = new Vfd({ load: constantTorqueLoad(0.5, 0.01), params: terminal({ accelS: 2, stopMode: 'coast' }) });
    runVfd(vfd, { runFwd: true, keypadRef: 60 }, 4);
    const rpm0 = vfd.motorRpm;
    expect(rpm0).toBeGreaterThan(1780);
    const s = runVfd(vfd, { runFwd: false }, 1);
    expect(s.status).toBe('ready');
    expect(s.outputHz).toBe(0);
    expect(s.amps).toBe(0);
    expect(s.motorRpm).toBeCloseTo(rpm0 - 397.9, 0);
    expect(runVfd(vfd, {}, 4).motorRpm).toBe(0);
    expect(vfd.dcBusVolts).toBeCloseTo(297, 6);             // no regeneration, no OV
  });

  it('two swapped motor leads: the drive shows forward, the shaft turns backwards', () => {
    const vfd = new Vfd({ load: frictionless(), params: terminal({ accelS: 1 }) });
    vfd.phaseSwapped = true;
    const s = runVfd(vfd, { runFwd: true, keypadRef: 30 }, 3);
    expect(s.outputHz).toBe(30);
    expect(s.motorRpm).toBeCloseTo(-900, 2);
  });
});

describe('Vfd: command and reference sources', () => {
  it('factory default obeys the keypad only', () => {
    const vfd = new Vfd({ load: frictionless(), params: { accelS: 1, decelS: 1 } });
    expect(vfd.params.controlSource).toBe('keypad');
    expect(vfd.params.referenceSource).toBe('keypad');
    let s = runVfd(vfd, { runFwd: true, fieldbusRun: true, keypadRef: 30, analogVolts: 10, fieldbusRef: 50 }, 1);
    expect(s.status).toBe('ready');                         // wired and commanded, but P20 still says "keypad"
    expect(s.outputHz).toBe(0);
    s = runVfd(vfd, { keypadRun: true }, 2);
    expect(s.outputHz).toBe(30);
    s = runVfd(vfd, { keypadReverse: true }, 2);
    expect(s.outputHz).toBe(-30);
    s = runVfd(vfd, { keypadRun: false }, 2);
    expect(s.status).toBe('ready');
  });

  it('terminal control ignores keypad and fieldbus; fieldbus control ignores the terminals', () => {
    const t = new Vfd({ load: frictionless(), params: terminal({ accelS: 1 }) });
    expect(runVfd(t, { keypadRun: true, fieldbusRun: true, keypadRef: 30 }, 1).status).toBe('ready');
    expect(runVfd(t, { runFwd: true }, 2).outputHz).toBe(30);

    const f = new Vfd({ load: frictionless(), params: { controlSource: 'fieldbus', referenceSource: 'fieldbus', accelS: 1, decelS: 1 } });
    expect(runVfd(f, { runFwd: true, keypadRun: true, fieldbusRef: 40, keypadRef: 20 }, 1).status).toBe('ready');
    expect(runVfd(f, { fieldbusRun: true }, 2).outputHz).toBe(40);
    expect(runVfd(f, { fieldbusReverse: true }, 4).outputHz).toBe(-40);
  });

  it('takes the reference from the selected source only', () => {
    const vfd = new Vfd({ load: frictionless(), params: terminal({ accelS: 0.5, decelS: 0.5, referenceSource: 'analog' }) });
    const all = { runFwd: true, keypadRef: 50, fieldbusRef: 40, analogVolts: 5, presetIndex: 2 };
    expect(runVfd(vfd, all, 2).outputHz).toBeCloseTo(30, 9);           // 5 V of 0–10 V → 0–60 Hz
    vfd.params.analogMinHz = 10; vfd.params.analogMaxHz = 50;
    expect(runVfd(vfd, { analogVolts: 2.5 }, 2).outputHz).toBeCloseTo(20, 9);
    expect(runVfd(vfd, { analogVolts: 12 }, 2).outputHz).toBeCloseTo(50, 9);   // input limited to 10 V
    vfd.params.referenceSource = 'preset';
    expect(runVfd(vfd, {}, 2).outputHz).toBe(45);                      // presets 15 / 30 / 45 / 60
    expect(runVfd(vfd, { presetIndex: 0 }, 2).outputHz).toBe(15);
    expect(runVfd(vfd, { presetIndex: 9 }, 2).outputHz).toBe(0);       // no such preset
    vfd.params.referenceSource = 'fieldbus';
    expect(runVfd(vfd, {}, 2).outputHz).toBe(40);
    vfd.params.referenceSource = 'keypad';
    expect(runVfd(vfd, {}, 2).outputHz).toBe(50);
  });
});

describe('Vfd: trips', () => {
  // Conveyor-like load with a lot of inertia and little friction: 0.6 N·m, 0.03 kg·m² at the shaft.
  // Kinetic energy at 60 Hz: ½ × 0.032 × 188² ≈ 570 J; the DC link takes only
  // ½ × 391 µF × (410² − 297²) ≈ 16 J before it trips.
  const make = (p: Partial<VfdParams>) => new Vfd({ load: constantTorqueLoad(0.6, 0.03), params: terminal({ accelS: 3, ...p }) });

  it('has the DC link of a 200 V class drive', () => {
    const vfd = make({});
    expect(vfd.nominalBusVolts).toBeCloseTo(297, 9);                   // 1.35 × 220 V
    expect(vfd.dcBusVolts).toBeCloseTo(297, 9);
    expect(vfd.hardware.ovTripVolts).toBe(410);
    expect(vfd.hardware.chopperOnVolts).toBe(380);
    expect(vfd.hardware.busCapacitanceF * 1e6).toBeCloseTo(391.1, 1);  // 23 J/kW × 0.75 kW at 297 V
    expect(vfd.hardware.brakeOhms).toBeCloseTo(192.5, 1);              // 380² / 750 W
    const big = new Vfd({ motor: MOTOR_400V_50HZ });
    expect(big.nominalBusVolts).toBeCloseTo(540, 9);
    expect(big.hardware.ovTripVolts).toBe(820);
    expect(big.hardware.chopperOnVolts).toBe(760);
    expect(big.params.ratedHz).toBe(50);
    expect(big.params.maxHz).toBe(50);
    expect(big.params.ratedVolts).toBe(400);
  });

  it('OV: decelerating a high-inertia load quickly pumps up the DC link', () => {
    const vfd = make({ decelS: 2 });
    runVfd(vfd, { runFwd: true, keypadRef: 60 }, 5);
    expect(vfd.status).toBe('running');
    expect(vfd.dcBusVolts).toBeCloseTo(297, 6);
    const s = runVfd(vfd, { runFwd: false }, 1);
    expect(s.fault).toBe('OV');
    expect(s.status).toBe('fault');
    expect(s.outputHz).toBe(0);
    expect(s.amps).toBe(0);
    expect(vfd.faultLog).toHaveLength(1);
    const rec = vfd.faultLog[0];
    expect(rec.fault).toBe('OV');
    expect(rec.time - 5).toBeGreaterThan(0.05);
    expect(rec.time - 5).toBeLessThan(0.4);
    expect(rec.dcBusVolts).toBeGreaterThanOrEqual(410);
    expect(rec.outputHz).toBeGreaterThan(50);
    // The output is off, so the load coasts: 0.6 N·m / 0.032 kg·m² = 179 rpm per second.
    expect(s.motorRpm).toBeGreaterThan(1400);
    expect(runVfd(vfd, {}, 12).motorRpm).toBe(0);                       // instead of the 2 s that were asked for
  });

  it('OV: none with a braking resistor — the chopper holds the bus at 380 V', () => {
    const vfd = make({ decelS: 2, brakingResistor: true });
    runVfd(vfd, { runFwd: true, keypadRef: 60 }, 5);
    let peak = 0, braked = false;
    const s = runVfd(vfd, { runFwd: false }, 3, 0.01, (st) => { peak = Math.max(peak, st.dcBusVolts); braked ||= st.braking; });
    expect(s.fault).toBeNull();
    expect(braked).toBe(true);
    expect(peak).toBeGreaterThan(375);
    expect(peak).toBeLessThan(385);
    expect(s.status).toBe('ready');
    expect(s.motorRpm).toBe(0);                                         // stopped within the ramp (+ a little)
  });

  it('OV: none with a ramp the losses can keep up with', () => {
    const vfd = make({ decelS: 10 });
    runVfd(vfd, { runFwd: true, keypadRef: 60 }, 5);
    let peak = 0;
    const s = runVfd(vfd, { runFwd: false }, 11, 0.01, (st) => { peak = Math.max(peak, st.dcBusVolts); });
    expect(s.fault).toBeNull();
    expect(peak).toBeLessThan(300);
    expect(s.status).toBe('ready');
  });

  it('OV: the bus rises visibly before it becomes a trip', () => {
    const vfd = make({ decelS: 5 });
    runVfd(vfd, { runFwd: true, keypadRef: 60 }, 5);
    let peak = 0;
    const s = runVfd(vfd, { runFwd: false }, 6, 0.01, (st) => { peak = Math.max(peak, st.dcBusVolts); });
    expect(s.fault).toBeNull();
    expect(peak).toBeGreaterThan(320);
    expect(peak).toBeLessThan(410);
  });

  it('OC: an acceleration ramp the motor cannot follow', () => {
    // 0 → 60 Hz in 0.3 s would need 0.032 kg·m² × 188 rad/s / 0.3 s = 20 N·m, almost 5 × rated torque.
    const vfd = make({ accelS: 0.3 });
    const s = runVfd(vfd, { runFwd: true, keypadRef: 60 }, 1);
    expect(s.fault).toBe('OC');
    expect(s.status).toBe('fault');
    expect(vfd.faultLog[0].amps).toBeGreaterThan(2 * IN);               // P40 = 200 %
    expect(vfd.faultLog[0].time).toBeLessThan(0.3);
    expect(vfd.faultLog[0].outputHz).toBeLessThan(60);

    // In 2 s it needs 3.0 N·m + 0.6 N·m of friction = 87 % of rated torque: no problem.
    const ok = make({ accelS: 2 });
    let peak = 0;
    const s2 = runVfd(ok, { runFwd: true, keypadRef: 60 }, 3, 0.01, (st) => { peak = Math.max(peak, st.amps); });
    expect(s2.fault).toBeNull();
    expect(s2.status).toBe('running');
    expect(peak / IN).toBeGreaterThan(0.8);
    expect(peak / IN).toBeLessThan(1.0);
  });

  it('OC: a lower trip level (P40) trips where the default does not', () => {
    const vfd = make({ accelS: 1, currentLimitPct: 120 });
    expect(runVfd(vfd, { runFwd: true, keypadRef: 60 }, 2).fault).toBe('OC');
    expect(runVfd(make({ accelS: 1 }), { runFwd: true, keypadRef: 60 }, 2).fault).toBeNull();
  });

  it('OC: motor voltage set too high over-fluxes the motor', () => {
    // P01 = 380 V on a 220 V motor: V/f is 1.7 times too high, the magnetising current explodes.
    const vfd = new Vfd({ load: frictionless(), params: terminal({ accelS: 5, ratedVolts: 380 }) });
    expect(runVfd(vfd, { runFwd: true, keypadRef: 60 }, 1).fault).toBe('OC');
  });

  it('OL: 150 % current for 60 s', () => {
    const vfd = new Vfd({ load: constantTorqueLoad(1.6245 * TN, 0.005), params: terminal({ accelS: 2 }) });
    const s = runVfd(vfd, { runFwd: true, keypadRef: 60 }, 30, 0.05);
    expect(s.amps / IN).toBeCloseTo(1.5, 3);
    expect(s.fault).toBeNull();
    expect(s.thermalPct).toBeGreaterThan(50);
    runVfd(vfd, {}, 40, 0.05);
    expect(vfd.fault).toBe('OL');
    expect(vfd.faultLog[0].time).toBeGreaterThan(57);
    expect(vfd.faultLog[0].time).toBeLessThan(61);
  });

  it('OL: never at rated load — unless the motor current (P02) was set too low', () => {
    const ok = new Vfd({ load: constantTorqueLoad(TN, 0.005), params: terminal({ accelS: 2 }) });
    const s = runVfd(ok, { runFwd: true, keypadRef: 60 }, 600, 0.05);
    expect(s.fault).toBeNull();
    expect(s.thermalPct).toBeCloseTo(79.0, 0);                          // (100 %)² / 1.125²

    // P02 = 2.4 A for a 3.4 A motor: the drive believes it sees 142 % …
    const wrong = new Vfd({ load: constantTorqueLoad(TN, 0.005), params: terminal({ accelS: 2, ratedAmps: 2.4 }) });
    runVfd(wrong, { runFwd: true, keypadRef: 60 }, 120, 0.05);
    expect(wrong.fault).toBe('OL');
    // … and trips after 72.6 s × ln(2.007 / (2.007 − 1.266)) ≈ 72 s (plus the run-up).
    expect(wrong.faultLog[0].time).toBeGreaterThan(68);
    expect(wrong.faultLog[0].time).toBeLessThan(76);
  });

  it('faults latch; after reset the run command has to be given again', () => {
    const vfd = make({ decelS: 2 });
    runVfd(vfd, { runFwd: true, keypadRef: 60 }, 5);
    runVfd(vfd, { runFwd: false }, 15);                                 // OV, then coast to standstill
    expect(vfd.fault).toBe('OV');
    runVfd(vfd, { runFwd: true }, 1);                                   // RUN without reset: nothing
    expect(vfd.status).toBe('fault');
    expect(vfd.outputHz).toBe(0);
    let s = runVfd(vfd, { reset: true }, 1);                            // reset with RUN still on …
    expect(s.fault).toBeNull();
    expect(s.status).toBe('ready');                                     // … does not restart by itself
    expect(s.outputHz).toBe(0);
    runVfd(vfd, { reset: false, runFwd: false }, 0.1);
    s = runVfd(vfd, { runFwd: true }, 4);
    expect(s.status).toBe('running');
    expect(s.outputHz).toBe(60);
    expect(vfd.faultLog).toHaveLength(1);
  });

  it('a reset with the run command off makes the drive ready for the next start', () => {
    const vfd = make({ accelS: 0.3 });
    runVfd(vfd, { runFwd: true, keypadRef: 60 }, 1);
    expect(vfd.fault).toBe('OC');
    runVfd(vfd, { runFwd: false }, 12);                                 // let the load coast down
    runVfd(vfd, { reset: true }, 0.05);
    runVfd(vfd, { reset: false }, 0.05);
    expect(vfd.status).toBe('ready');
    vfd.setParam('P12', 3);                                             // the cure: a longer ramp
    expect(runVfd(vfd, { runFwd: true }, 4).status).toBe('running');
  });

  it('OL: after a reset the thermal model is warm, so the same overload trips sooner', () => {
    const vfd = new Vfd({ load: constantTorqueLoad(1.6245 * TN, 0.005), params: terminal({ accelS: 2 }) });
    runVfd(vfd, { runFwd: true, keypadRef: 60 }, 70, 0.05);
    expect(vfd.fault).toBe('OL');
    runVfd(vfd, { runFwd: false, reset: true }, 5, 0.05);               // the load stops the motor at once
    expect(vfd.thermalPct).toBeGreaterThan(60);
    expect(vfd.thermalPct).toBeLessThanOrEqual(70);
    const t0 = vfd.time;
    runVfd(vfd, { runFwd: true, reset: false }, 60, 0.05);
    expect(vfd.fault).toBe('OL');
    // From 0.66 × trip level:  72.6 s × ln((2.25 − 0.84) / (2.25 − 1.266)) ≈ 26 s instead of 60 s
    expect(vfd.faultLog[1].time - t0).toBeGreaterThan(20);
    expect(vfd.faultLog[1].time - t0).toBeLessThan(32);
  });

  it('reset needs a rising edge and does nothing without a fault', () => {
    const vfd = make({ accelS: 0.3 });
    runVfd(vfd, { runFwd: true, keypadRef: 60, reset: true }, 1);       // reset held down the whole time
    expect(vfd.fault).toBe('OC');
    runVfd(vfd, {}, 1);
    expect(vfd.fault).toBe('OC');
    runVfd(vfd, { reset: false }, 0.05);
    runVfd(vfd, { reset: true }, 0.05);
    expect(vfd.fault).toBeNull();
  });

  it('describes its faults in zh-TW', () => {
    expect(describeVfdFault('OV').name).toBe('直流母線過電壓');
    expect(describeVfdFault('OC').causes.length).toBeGreaterThan(1);
    expect(describeVfdFault('OL').remedies.length).toBeGreaterThan(1);
  });
});

describe('Vfd: parameter table', () => {
  it('lists every parameter once, with a default inside its limits and zh-TW texts', () => {
    const codes = VFD_PARAMS.map((d) => d.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const d of VFD_PARAMS) {
      expect(d.code).toMatch(/^P\d\d$/);
      expect(d.default).toBeGreaterThanOrEqual(d.min);
      expect(d.default).toBeLessThanOrEqual(d.max);
      expect(d.name.length).toBeGreaterThan(1);
      expect(d.help.length).toBeGreaterThan(8);
      if (d.options) expect(d.options.some((o) => o.value === d.default)).toBe(true);
    }
    // Every field of VfdParams is reachable from the keypad.
    const fields = new Set(VFD_PARAMS.map((d) => d.field));
    for (const f of Object.keys(defaultVfdParams())) expect(fields.has(f as keyof VfdParams)).toBe(true);
    expect(vfdParamDef('P12')!.field).toBe('accelS');
    expect(vfdParamDef('P99')).toBeUndefined();
  });

  it('factory defaults', () => {
    expect(defaultVfdParams()).toEqual({
      ratedVolts: 220, ratedAmps: 3.4, ratedHz: 60, ratedRpm: 1720, poles: 4,
      minHz: 0, maxHz: 60, accelS: 10, decelS: 10, stopMode: 'ramp',
      controlSource: 'keypad', referenceSource: 'keypad', analogMinHz: 0, analogMaxHz: 60,
      presets: [15, 30, 45, 60], currentLimitPct: 200, brakingResistor: false,
    });
    const p = defaultVfdParams(MOTOR_400V_50HZ);
    expect([p.ratedVolts, p.ratedHz, p.ratedAmps, p.ratedRpm, p.maxHz, p.analogMaxHz]).toEqual([400, 50, 1.9, 1420, 50, 50]);
    expect(DEFAULT_MOTOR.ratedAmps).toBe(3.4);
  });

  it('reads and writes by code, selections as their keypad number', () => {
    const p = defaultVfdParams();
    expect(readVfdParam(p, 'P12')).toBe(10);
    expect(readVfdParam(p, 'P20')).toBe(0);
    expect(readVfdParam(p, 'P41')).toBe(0);
    expect(readVfdParam(p, 'P32')).toBe(45);
    expect(Number.isNaN(readVfdParam(p, 'P99'))).toBe(true);

    expect(writeVfdParam(p, 'P20', 1)).toEqual({ ok: true });
    expect(p.controlSource).toBe('terminal');
    expect(readVfdParam(p, 'P20')).toBe(1);
    expect(writeVfdParam(p, 'P21', 3).ok).toBe(true);
    expect(p.referenceSource).toBe('fieldbus');
    expect(writeVfdParam(p, 'P14', 1).ok).toBe(true);
    expect(p.stopMode).toBe('coast');
    expect(writeVfdParam(p, 'P41', 1).ok).toBe(true);
    expect(p.brakingResistor).toBe(true);
    expect(writeVfdParam(p, 'P03', 50).ok).toBe(true);
    expect(p.ratedHz).toBe(50);
    expect(writeVfdParam(p, 'P31', 22.5).ok).toBe(true);
    expect(p.presets).toEqual([15, 22.5, 45, 60]);
    expect(writeVfdParam(p, 'P13', 2.5).ok).toBe(true);
    expect(p.decelS).toBe(2.5);
  });

  it('refuses what a keypad refuses', () => {
    const p = defaultVfdParams();
    expect(writeVfdParam(p, 'P99', 1)).toMatchObject({ ok: false, error: 'unknown-code' });
    expect(writeVfdParam(p, 'P12', 0)).toMatchObject({ ok: false, error: 'out-of-range' });
    expect(writeVfdParam(p, 'P12', NaN)).toMatchObject({ ok: false, error: 'out-of-range' });
    expect(writeVfdParam(p, 'P20', 5)).toMatchObject({ ok: false, error: 'not-an-option' });
    expect(writeVfdParam(p, 'P03', 55)).toMatchObject({ ok: false, error: 'not-an-option' });
    expect(writeVfdParam(p, 'P10', 70)).toMatchObject({ ok: false, error: 'out-of-range' });   // above P11
    expect(writeVfdParam(p, 'P02', 5, true)).toMatchObject({ ok: false, error: 'locked-while-running' });
    expect(writeVfdParam(p, 'P12', 5, true)).toEqual({ ok: true });                            // ramps may change on the fly
    expect(p).toMatchObject({ accelS: 5, controlSource: 'keypad', ratedHz: 60, minHz: 0, ratedAmps: 3.4 });
  });

  it('Vfd.getParam / setParam act on the live drive', () => {
    const vfd = new Vfd({ load: frictionless() });
    expect(vfd.getParam('P12')).toBe(10);
    expect(vfd.setParam('P20', 1).ok).toBe(true);
    expect(vfd.setParam('P12', 2).ok).toBe(true);
    runVfd(vfd, { runFwd: true, keypadRef: 60 }, 1);
    expect(vfd.outputHz).toBeCloseTo(30, 6);                            // 2 s ramp: half way after 1 s
    expect(vfd.setParam('P20', 0)).toMatchObject({ ok: false, error: 'locked-while-running' });
    expect(vfd.setParam('P13', 1).ok).toBe(true);
    runVfd(vfd, { runFwd: false }, 3);
    expect(vfd.setParam('P20', 0).ok).toBe(true);
    expect(vfd.params.controlSource).toBe('keypad');
  });
});
