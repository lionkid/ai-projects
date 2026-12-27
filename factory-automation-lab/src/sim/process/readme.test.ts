/**
 * Keeps README.md honest: every number quoted there ("reference results", scenario tables,
 * examples) is recomputed here. If a model changes on purpose, update the README with the test.
 */
import { describe, it, expect } from 'vitest';
import {
  Transmitter, scaleLinear, Tank, BatchTank, checkBatch, HeatedZone, Pid, OnOff, fitFopdt, tuneZieglerNichols, tuneCohenCoon,
  tuneImc, stepMetrics, InductionMotor, MOTOR_400V_50HZ, constantTorqueLoad, fanLoad, DolStarter, Vfd, VFD_PARAMS,
  defaultVfdParams, Conveyor, beltMetersPerMotorRev, Fopdt, type PidTuning,
} from './index';

describe('README section 3: transmitter and NE 43', () => {
  it('0–2 m transmitter: 12 mA at 1 m, 20.5 mA and 125 % at 2.5 m, 3.6 / 21 mA on failure', () => {
    const lt = new Transmitter({ min: 0, max: 2 });
    lt.step(1, 0.1);
    expect(lt.mA).toBeCloseTo(12, 9);
    lt.fail = 'low'; expect(lt.mA).toBe(3.6);
    lt.fail = 'high'; expect(lt.mA).toBe(21);
    lt.fail = 'none';
    lt.step(2.5, 0.1);
    expect(lt.mA).toBe(20.5);
    expect(lt.percent).toBeCloseTo(125, 9);
    expect(scaleLinear(12, 4, 20, 0, 27648)).toBe(13824);
  });
});

describe('README section 4: tanks', () => {
  it('gravity drain reaches 0.5 m after 50 s, almost independent of dt', () => {
    const timeTo = (dt: number): number => {
      const tank = new Tank({ area: 0.5, height: 2, level: 2, outlet: { mode: 'gravity', maxFlow: 0.02, opening: 1 } });
      let t = 0;
      while (tank.level > 0.5) { tank.step(dt); t += dt; }
      return t;
    };
    expect(timeTo(0.001)).toBeCloseTo(50.0, 1);
    expect(timeTo(0.05)).toBeCloseTo(50.05, 1);
  });

  it('default BatchTank: A 0.300 m³ after 15 s, B 0.240 m³ 12 s later, empty about 28 s after the drain opens', () => {
    const b = new BatchTank();
    let t = 0, step = 1, aDone = NaN, bDone = NaN, drainAt = NaN;
    while (b.batches.length < 1 && t < 300) {
      if (step === 1 && b.switchOn('mid')) { step = 2; aDone = t; }
      else if (step === 2 && b.switchOn('high')) { step = 3; bDone = t; }
      else if (step === 3 && b.mixedS >= 5) { step = 4; drainAt = t; }
      b.step({ valveA: step === 1, valveB: step === 2, agitator: step === 3, drain: step === 4 }, 0.02);
      t += 0.02;
    }
    const rec = b.batches[0];
    expect(aDone).toBeCloseTo(15, 1);
    expect(bDone - aDone).toBeCloseTo(12, 1);
    expect(rec.volumeA).toBeCloseTo(0.3, 3);
    expect(rec.volumeB).toBeCloseTo(0.24, 3);
    expect(rec.finishedAt - drainAt).toBeGreaterThan(27);
    expect(rec.finishedAt - drainAt).toBeLessThan(29);
    expect(checkBatch(rec, { volumeA: 0.3, volumeB: 0.24, mixS: 5 })).toEqual({ ok: true, errors: [] });
    expect(checkBatch(rec, { volumeA: 0.3, volumeB: 0.24, mixS: 8 }).errors).toEqual(['mix-time']);
  });
});

describe('README section 5: heated zone reference results', () => {
  const model = { gain: 2.5, tau: 40, deadTime: 3 };      // °C per % of controller output

  /**
   * Closed loop on the default zone; returns the metrics of a setpoint step `from` → `to` °C.
   * The controller is in auto and settled at `from` before the step: a setpoint changed in the
   * same cycle as the manual → auto switch would be absorbed by the bumpless transfer.
   */
  const closedLoop = (tu: PidTuning, from: number, to: number) => {
    const zone = new HeatedZone({ temperature: from });
    const u0 = (from - 25) / 2.5;
    const pid = new Pid({ kp: tu.kp, ti: tu.ti, td: tu.td, mode: 'manual', manualOutput: u0 });
    for (let k = 0; k < 3000; k++) { pid.update(from, zone.measured, 0.1); zone.step(u0 / 100, 0.1); }
    pid.mode = 'auto';
    for (let k = 0; k < 600; k++) zone.step(pid.update(from, zone.measured, 0.1) / 100, 0.1);
    const t: number[] = [], y: number[] = [];
    for (let k = 0; k < 6000; k++) {
      zone.step(pid.update(to, zone.measured, 0.1) / 100, 0.1);
      t.push(k * 0.1); y.push(zone.temperature);
    }
    return stepMetrics(t, y, to, { y0: from });
  };

  it('steady state and step-test fit', () => {
    const z = new HeatedZone();
    expect(z.steadyState(0.5)).toBe(150);
    const t: number[] = [], y: number[] = [];
    for (let k = 0; k <= 6000; k++) { t.push(k * 0.05); y.push(z.temperature); z.step(0.4, 0.05); }
    const fit = fitFopdt(t, y, 40)!;
    expect(fit.gain).toBeCloseTo(2.498, 2);
    expect(fit.tau).toBeCloseTo(39.96, 1);
    expect(fit.deadTime).toBeCloseTo(2.98, 1);
  });

  // [rule, tuning, [Kp, Ti, Td], [overshoot %, settling s] for 25 → 150 °C, the same for 140 → 150 °C]
  it.each([
    ['ZN PI', tuneZieglerNichols(model, 'PI'), [4.8, 10, 0], [0.2, 42], [56, 45]],
    ['ZN PID', tuneZieglerNichols(model, 'PID'), [6.4, 6, 1.5], [1.7, 30], [21, 30]],
    ['Cohen–Coon PID', tuneCohenCoon(model, 'PID'), [7.21, 7.2, 1.08], [0.5, 30], [32, 34]],
    ['IMC PI λ=3', tuneImc(model, 3, 'PI'), [2.67, 40, 0], [0, 98], [4.6, 18]],
    ['IMC PI λ=10', tuneImc(model, 10, 'PI'), [1.23, 40, 0], [0, 107], [0, 40]],
    ['IMC PI λ=40', tuneImc(model, 40, 'PI'), [0.37, 40, 0], [0, 159], [0, 159]],
  ] as const)('%s: large and small setpoint step', (_name, tu, [kp, ti, td], large, small) => {
    expect(tu.kp).toBeCloseTo(kp, 2);
    expect(tu.ti).toBeCloseTo(ti, 1);
    expect(tu.td).toBeCloseTo(td, 2);
    for (const [from, [overshoot, settling]] of [[25, large], [140, small]] as const) {
      const m = closedLoop(tu, from, 150);
      expect(Math.abs(m.overshootPct - overshoot)).toBeLessThan(overshoot > 5 ? 1.5 : 0.4);
      expect(Math.abs(m.settlingTime - settling)).toBeLessThan(2);
    }
  });

  it('a setpoint changed in the same cycle as manual → auto is absorbed (no proportional kick)', () => {
    const zone = new HeatedZone({ temperature: 140 });
    const pid = new Pid({ ...tuneZieglerNichols(model, 'PI'), mode: 'manual', manualOutput: 46 });
    for (let k = 0; k < 3000; k++) { pid.update(140, zone.measured, 0.1); zone.step(0.46, 0.1); }
    pid.mode = 'auto';
    expect(pid.update(150, zone.measured, 0.1)).toBeCloseTo(46, 9);      // output continues, Kp·e = 48 % is swallowed
    let peak = 0;
    for (let k = 0; k < 6000; k++) { zone.step(pid.update(150, zone.measured, 0.1) / 100, 0.1); peak = Math.max(peak, zone.temperature); }
    expect(peak).toBeLessThan(150.5);                                    // against 155.6 °C for the step made in auto
  });

  it('on/off control with a 4 K band swings between about 139 and 161 °C', () => {
    const zone = new HeatedZone(), th = new OnOff({ hysteresis: 4 });
    let lo = Infinity, hi = -Infinity;
    for (let k = 0; k < 12000; k++) {
      zone.step(th.update(150, zone.measured) ? 1 : 0, 0.05);
      if (k > 6000) { lo = Math.min(lo, zone.temperature); hi = Math.max(hi, zone.temperature); }
    }
    expect(lo).toBeCloseTo(139, 0);
    expect(hi).toBeCloseTo(161, 0);
  });
});

describe('README section 6: level loop of the demo', () => {
  const run = (kp: number, ti: number) => {
    const tank = new Tank({
      area: 0.25, height: 1, level: 0.3,
      inlets: [{ id: 'LV', maxFlow: 0.008, opening: 0.5 * Math.sqrt(0.3), strokeS: 1.5 }],
      outlet: { mode: 'gravity', maxFlow: 0.008, opening: 0.5 },
      transmitter: { min: 0, max: 1, tau: 0.5 },
    });
    const pid = new Pid({ kp, ti, mode: 'manual', manualOutput: 50 * Math.sqrt(0.3) });
    pid.update(30, 30, 0.05); pid.mode = 'auto';
    const loop = (sp: number): void => { tank.setInlet('LV', pid.update(sp, tank.transmitter.percent, 0.05) / 100); tank.step(0.05); };
    for (let k = 0; k < 400; k++) loop(30);               // in auto at the old setpoint first
    const t: number[] = [], y: number[] = [];
    for (let k = 0; k < 6000; k++) { loop(50); t.push(k * 0.05); y.push(tank.level * 100); }
    const step = stepMetrics(t, y, 50, { y0: 30 });
    tank.setOutlet(0.9);                                  // the disturbance
    let dip = 100, peak = 0, lastOutside = -1;
    for (let k = 0; k < 8000; k++) {
      loop(50);
      const l = tank.level * 100;
      dip = Math.min(dip, l); peak = Math.max(peak, l);
      if (Math.abs(l - 50) > 1) lastOutside = k;
    }
    return { step, dip, peak, backWithin1Pct: (lastOutside + 1) * 0.05, final: tank.level * 100 };
  };

  it('Kp 4, Ti 30: 6 % overshoot, settles in about 70 s; dips to 45 % and is back within 1 % after about 65 s', () => {
    const r = run(4, 30);
    expect(r.step.overshootPct).toBeCloseTo(6, 0);
    expect(Math.abs(r.step.settlingTime - 70)).toBeLessThan(4);
    expect(r.dip).toBeCloseTo(45.2, 0);
    expect(Math.abs(r.backWithin1Pct - 65)).toBeLessThan(4);
    expect(r.final).toBeCloseTo(50, 1);
  });
  it('Kp 10, Ti 12: 2 % overshoot, about 23 s; dips to 48 %, back after about 16 s', () => {
    const r = run(10, 12);
    expect(r.step.overshootPct).toBeCloseTo(2.4, 0);
    expect(Math.abs(r.step.settlingTime - 23)).toBeLessThan(3);
    expect(r.dip).toBeCloseTo(47.9, 0);
    expect(Math.abs(r.backWithin1Pct - 16)).toBeLessThan(3);
  });
  it('Kp 4, Ti 1.5: about 26 % overshoot, rings for about 60 s; swings past 51 % after the disturbance', () => {
    const r = run(4, 1.5);
    expect(Math.abs(r.step.overshootPct - 26)).toBeLessThan(3);
    expect(Math.abs(r.step.settlingTime - 60)).toBeLessThan(5);
    expect(r.dip).toBeCloseTo(47.6, 0);
    expect(r.peak).toBeGreaterThan(51);
  });
  it('P only (bias 0): stops 8 % short and settles at 36 % after the disturbance', () => {
    const r = run(4, 0);
    expect(r.step.steadyStateError).toBeCloseTo(8.1, 1);
    expect(r.final).toBeCloseTo(36.4, 1);
  });
  it('P-only offset formula (SP − K·bias) / (1 + K·Kp)', () => {
    const plant = new Fopdt({ gain: 2, tau: 5, deadTime: 0 });
    const pid = new Pid({ kp: 2, bias: 1, outMin: -100, outMax: 100 });
    let y = 0;
    for (let k = 0; k < 4000; k++) y = plant.step(pid.update(10, y, 0.05), 0.05);
    expect(10 - y).toBeCloseTo((10 - 2 * 1) / (1 + 2 * 2), 6);
  });
});

describe('README section 7: motor, DOL starter, VFD', () => {
  const conveyorLoad = () => constantTorqueLoad(0.6, 0.03);

  it('nameplate table', () => {
    const m60 = new InductionMotor(), m50 = new InductionMotor(MOTOR_400V_50HZ);
    expect(m60.syncRpm).toBe(1800);
    expect(m60.ratedTorqueNm).toBeCloseTo(4.164, 3);
    expect(m60.ratedSlipHz).toBeCloseTo(2.667, 3);
    expect(m50.syncRpm).toBe(1500);
    expect(m50.ratedTorqueNm).toBeCloseTo(5.044, 3);
  });

  it('DOL start: about 22 A inrush; 0.4 s with a rated load of 0.01 kg·m², 0.6 s with the conveyor load', () => {
    const start = (dol: DolStarter): { t90: number; peak: number } => {
      let t90 = NaN, peak = 0;
      for (let k = 1; k <= 300; k++) {
        dol.step({ run: true }, 0.01);
        peak = Math.max(peak, dol.amps);
        if (Number.isNaN(t90) && dol.motorRpm > 0.9 * 1800) t90 = k * 0.01;
      }
      return { t90, peak };
    };
    const rated = start(new DolStarter({ load: constantTorqueLoad(new InductionMotor().ratedTorqueNm, 0.01) }));
    expect(rated.peak).toBeCloseTo(22.1, 0);
    expect(rated.t90).toBeGreaterThan(0.3);
    expect(rated.t90).toBeLessThan(0.45);
    expect(start(new DolStarter({ load: conveyorLoad() })).t90).toBeCloseTo(0.61, 1);
  });

  it('hardware defaults of the 220 V and 400 V class', () => {
    const a = new Vfd(), b = new Vfd({ motor: MOTOR_400V_50HZ });
    expect(a.nominalBusVolts).toBeCloseTo(297, 6);
    expect(b.nominalBusVolts).toBeCloseTo(540, 6);
    expect([a.hardware.ovTripVolts, a.hardware.chopperOnVolts]).toEqual([410, 380]);
    expect([b.hardware.ovTripVolts, b.hardware.chopperOnVolts]).toEqual([820, 760]);
    expect(a.hardware.busCapacitanceF * 1e6).toBeCloseTo(391, 0);
    expect(a.hardware.brakeOhms).toBeCloseTo(193, 0);
  });

  it('parameter table: codes and factory defaults', () => {
    const defaults = Object.fromEntries(VFD_PARAMS.map((d) => [d.code, d.default]));
    expect(defaults).toEqual({
      P01: 220, P02: 3.4, P03: 60, P04: 1720, P05: 4, P10: 0, P11: 60, P12: 10, P13: 10, P14: 0,
      P20: 0, P21: 0, P22: 0, P23: 60, P30: 15, P31: 30, P32: 45, P33: 60, P40: 200, P41: 0,
    });
    expect(VFD_PARAMS.filter((d) => d.stopOnly).map((d) => d.code)).toEqual(['P01', 'P02', 'P03', 'P04', 'P05', 'P11', 'P20', 'P21', 'P41']);
    const p50 = defaultVfdParams(MOTOR_400V_50HZ);
    expect([p50.ratedVolts, p50.ratedHz, p50.maxHz, p50.analogMaxHz]).toEqual([400, 50, 50, 50]);
  });

  /** Run the conveyor load up to 60 Hz, then stop it with the given deceleration time. */
  const stopTest = (decelS: number, brakingResistor: boolean) => {
    const vfd = new Vfd({ load: conveyorLoad(), params: { controlSource: 'terminal', accelS: 3, decelS, brakingResistor } });
    for (let k = 0; k < 500; k++) vfd.step({ runFwd: true, keypadRef: 60 }, 0.01);
    let peak = 0, standstill = NaN;
    for (let k = 1; k <= 2500; k++) {
      const s = vfd.step({ runFwd: false }, 0.01);
      peak = Math.max(peak, s.dcBusVolts);
      if (Number.isNaN(standstill) && Math.abs(s.motorRpm) < 1) standstill = k * 0.01;
    }
    return { fault: vfd.fault, peak, standstill, tripAfter: vfd.faultLog.length ? vfd.faultLog[0].time - 5 : NaN };
  };

  it('deceleration table without a braking resistor', () => {
    const d10 = stopTest(10, false), d5 = stopTest(5, false);
    expect(d10.fault).toBeNull(); expect(d10.peak).toBeCloseTo(297, 0);
    expect(d5.fault).toBeNull(); expect(Math.abs(d5.peak - 347)).toBeLessThan(4);
    for (const [decel, after] of [[3, 0.22], [2, 0.13], [1, 0.07]] as const) {
      const r = stopTest(decel, false);
      expect(r.fault).toBe('OV');
      expect(Math.abs(r.tripAfter - after)).toBeLessThan(0.02);
      expect(Math.abs(r.standstill - 9.7)).toBeLessThan(0.6);        // coasts for about 10 s
    }
  });

  it('deceleration table with the braking resistor', () => {
    for (const [decel, stops] of [[3, 3.2], [2, 2.3], [1, 1.6]] as const) {
      const r = stopTest(decel, true);
      expect(r.fault).toBeNull();
      expect(Math.abs(r.peak - 380)).toBeLessThan(2);
      expect(Math.abs(r.standstill - stops)).toBeLessThan(0.1);
    }
    expect(stopTest(0.5, true).fault).toBe('OV');
  });

  it('acceleration table', () => {
    const accel = (accelS: number) => {
      const vfd = new Vfd({ load: conveyorLoad(), params: { controlSource: 'terminal', accelS } });
      let peak = 0;
      for (let k = 0; k < 500; k++) peak = Math.max(peak, vfd.step({ runFwd: true, keypadRef: 60 }, 0.01).amps);
      return { fault: vfd.fault, peak, at: vfd.faultLog[0]?.time };
    };
    expect(accel(0.3)).toMatchObject({ fault: 'OC' });
    expect(accel(0.3).at).toBeCloseTo(0.04, 2);
    expect(accel(0.5)).toMatchObject({ fault: 'OC' });
    expect(accel(0.5).at).toBeCloseTo(0.09, 2);
    expect(accel(1).fault).toBeNull();
    expect(accel(1).peak).toBeCloseTo(5.0, 1);
    expect(accel(2).peak).toBeCloseTo(3.1, 1);
    expect(accel(3).peak).toBeCloseTo(2.5, 1);
  });

  it('fan: 938 W at 60 Hz, 162 W at 30 Hz; the bare motor idles at 1.53 A', () => {
    const fan = new Vfd({ load: fanLoad(new InductionMotor().ratedTorqueNm, 1720, 0.02), params: { controlSource: 'terminal', accelS: 5 } });
    for (let k = 0; k < 1000; k++) fan.step({ runFwd: true, keypadRef: 60 }, 0.01);
    expect(Math.abs(fan.motor.electricalW - 938)).toBeLessThan(3);
    for (let k = 0; k < 1500; k++) fan.step({ runFwd: true, keypadRef: 30 }, 0.01);
    expect(Math.abs(fan.motor.electricalW - 162)).toBeLessThan(3);

    const bare = new Vfd({ params: { controlSource: 'terminal', accelS: 2 } });
    for (const hz of [30, 60]) {
      let s = bare.state;
      for (let k = 0; k < 500; k++) s = bare.step({ runFwd: true, keypadRef: hz }, 0.01);
      expect(s.amps).toBeCloseTo(1.53, 2);
    }
  });
});

describe('README section 8: conveyor', () => {
  it('a 0.22 m box at 0.35 m/s blocks a photo-eye for 0.6286 s', () => {
    const line = new Conveyor({ lengthM: 3, speed: 0.35, sensors: [{ id: 'PE', x: 1 }] });
    line.addItem({ lengthM: 0.22 });
    for (let k = 0; k < 200; k++) line.step(0.05);
    expect(line.sensor('PE').lastPulseS).toBeCloseTo(0.22 / 0.35, 9);
  });
  it('0.1 m drum behind a 20 : 1 gearbox: 15.7 mm per motor revolution, 0.45 m/s at 1720 rpm', () => {
    const perRev = beltMetersPerMotorRev(0.1, 20);
    expect(perRev * 1000).toBeCloseTo(15.7, 1);
    const line = new Conveyor({ lengthM: 3, metersPerRev: perRev });
    line.setMotorRpm(1720);
    expect(line.speed).toBeCloseTo(0.45, 2);
  });
});
