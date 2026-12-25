/**
 * Heated zone (oven chamber, extruder barrel zone, hot plate): heater duty → temperature.
 *
 * Model: a single thermal mass with a transport delay in front of it,
 *
 *   τ · dT/dt = gain · u(t − θ) − loss · (T − ambient) − load
 *
 * where `u` is the heater duty 0…1, `loss` is 1 with the door closed and `doorLossFactor` with it
 * open, and `load` is the heat taken up by cold product, expressed in kelvin of steady-state
 * temperature drop. With the door closed and no product this is exactly a first-order-plus-dead-
 * time process with gain `gain`, time constant `tau` and dead time `deadTime`.
 *
 * Simplifications: one lumped temperature (no gradients), heater power proportional to duty (as
 * with a solid-state relay and time-proportioning), heat loss proportional to the temperature
 * difference (no radiation term), product modelled as a heat sink that fades exponentially.
 */
import { createRng, type Rng } from '@/sim/util';
import { clamp, DeadTime, gaussianNoise, type FopdtParams } from './dynamics';

export interface HeatedZoneOptions {
  /** Steady-state temperature rise above ambient at 100 % duty, in K. Default 250. */
  gain?: number;
  /** Time constant in s. Default 40. */
  tau?: number;
  /** Dead time between the heater and the sensor in s. Default 3. */
  deadTime?: number;
  /** Ambient temperature in °C. Default 25. */
  ambient?: number;
  /** Initial temperature in °C. Default: ambient. */
  temperature?: number;
  /** Time constant of the temperature sensor (thermocouple in its sheath) in s. Default 0. */
  sensorTau?: number;
  /** Standard deviation of the measurement noise in K. Default 0. */
  noiseSd?: number;
  /** Seed of the noise generator. Default 1. */
  seed?: number;
  /** Factor by which the heat loss grows while the door is open. Default 2. */
  doorLossFactor?: number;
}

/**
 * ```ts
 * const zone = new HeatedZone({ gain: 250, tau: 40, deadTime: 3 });
 * const pv = zone.step(pid.update(sp, zone.measured, dt) / 100, dt);   // duty 0…1
 * zone.doorOpen = true;            // disturbance: losses double
 * zone.addProduct(40, 20);         // disturbance: cold product worth 40 K, fading with τ = 20 s
 * ```
 */
export class HeatedZone {
  gain: number;
  tau: number;
  ambient: number;
  sensorTau: number;
  noiseSd: number;
  doorLossFactor: number;
  /** Disturbance: an open door multiplies the heat loss by `doorLossFactor`. */
  doorOpen = false;
  /** Disturbance: constant extra heat load in K of steady-state drop (e.g. an air draught). */
  loadK = 0;
  /** True zone temperature in °C. */
  temperature: number;
  /** Temperature reported by the sensor in °C (lagged, with noise). */
  measured: number;
  /** Heater duty applied in the last step, 0…1. */
  duty = 0;
  private delay: DeadTime;
  private sensor: number;
  private products: { load: number; tau: number }[] = [];
  private rng: Rng;

  constructor(o: HeatedZoneOptions = {}) {
    this.gain = o.gain ?? 250;
    this.tau = o.tau ?? 40;
    this.ambient = o.ambient ?? 25;
    this.sensorTau = o.sensorTau ?? 0;
    this.noiseSd = o.noiseSd ?? 0;
    this.doorLossFactor = o.doorLossFactor ?? 2;
    this.temperature = o.temperature ?? this.ambient;
    this.sensor = this.temperature;
    this.measured = this.temperature;
    this.delay = new DeadTime(o.deadTime ?? 3, 0);
    this.rng = createRng(o.seed ?? 1);
  }

  get deadTime(): number { return this.delay.delayS; }
  set deadTime(v: number) { this.delay.delayS = Math.max(0, v); }

  /** Heat presently taken up by product, in K of steady-state drop. */
  get productLoadK(): number { return this.products.reduce((s, p) => s + p.load, 0); }

  /**
   * Put cold product into the zone: a heat sink of `loadK` kelvin (steady-state equivalent) that
   * fades with time constant `tauS` as the product warms up.
   */
  addProduct(loadK: number, tauS = 20): void {
    if (loadK > 0) this.products.push({ load: loadK, tau: Math.max(1e-3, tauS) });
  }

  /** Temperature the zone settles at for a constant duty (door and constant load as they are now). */
  steadyState(duty: number): number {
    const loss = this.doorOpen ? this.doorLossFactor : 1;
    return this.ambient + (this.gain * clamp(duty, 0, 1) - this.loadK) / loss;
  }

  /** The equivalent FOPDT model with the door closed (duty 0…1 → °C), e.g. for the tuning rules. */
  toFopdt(): FopdtParams {
    return { gain: this.gain, tau: this.tau, deadTime: this.deadTime, y0: this.ambient, u0: 0 };
  }

  /** Advance by `dt` seconds with the heater at `duty` (0…1). Returns the measured temperature. */
  step(duty: number, dt: number): number {
    if (!(dt > 0)) return this.measured;
    this.duty = clamp(Number.isFinite(duty) ? duty : 0, 0, 1);
    const u = this.delay.step(this.duty, dt);
    const loss = this.doorOpen ? this.doorLossFactor : 1;
    // Product load averaged over the step (each decays exponentially), then dropped when spent.
    let load = this.loadK;
    for (const p of this.products) {
      const decay = Math.exp(-dt / p.tau);
      load += (p.load * p.tau * (1 - decay)) / dt;
      p.load *= decay;
    }
    if (this.products.length) this.products = this.products.filter((p) => p.load > 1e-3);
    // Inputs are constant over the step, so the linear ODE has an exact solution.
    const tInf = this.ambient + (this.gain * u - load) / loss;
    this.temperature = this.tau > 0 ? tInf + (this.temperature - tInf) * Math.exp((-loss * dt) / this.tau) : tInf;
    this.sensor = this.sensorTau > 0
      ? this.temperature + (this.sensor - this.temperature) * Math.exp(-dt / this.sensorTau)
      : this.temperature;
    this.measured = this.sensor + gaussianNoise(this.rng, this.noiseSd);
    return this.measured;
  }
}
