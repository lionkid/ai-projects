/**
 * Cyclic I/O between a controller and an I/O device over Ethernet: the idea behind PROFINET IO
 * real-time data and EtherNet/IP implicit messaging, reduced to what a commissioning engineer
 * has to get right.
 *
 * 1. The controller looks for the device by its *name* (multicast `identify`).
 * 2. It sends the module list from its project (`connect`); the device compares it with what is
 *    really plugged in.
 * 3. Both sides then send a real-time frame every `periodMs`, and each side watches the other:
 *    after `watchdogFactor` consecutive missing cycles it declares the connection failed. The
 *    device then puts its outputs into the safe state; the controller keeps trying to reconnect.
 *
 * The frames are layer-2 frames (type `rt`), so controller and device must be in the same VLAN
 * and cannot be separated by a router.
 */
import type { Mac } from './ipv4';
import type { Host } from './host';
import type { Frame, Network, Timer } from './network';

/** Multicast address of the identify request (the one PROFINET DCP uses). */
export const RT_IDENTIFY_MAC: Mac = '01:0E:CF:00:00:00';

export type CyclicState =
  /** Not started, or stopped by the lesson. */
  | 'stopped'
  /** Looking for the device or waiting for its answer. */
  | 'connecting'
  /** Cyclic data is being exchanged. */
  | 'running'
  /** The last attempt or the running connection failed; see `failure`. The controller keeps retrying in the background. */
  | 'failed';

export type CyclicFailure =
  /** Nobody answered: device off, cable out, wrong VLAN, a router in between… */
  | 'no-response'
  /** The request reached the device, but the device has a different name. */
  | 'name-mismatch'
  /** The device answered, but its modules differ from the controller's project; see `moduleDiff`. */
  | 'module-mismatch'
  /**
   * The connection was running and `watchdogFactor` cycles in a row went missing. Once the first
   * retry has failed, `failure` shows what that retry found instead (usually `no-response`);
   * `stats.watchdogTrips` and `history` keep the event.
   */
  | 'watchdog';

export interface DeviceIdentity {
  /** Device name (PROFINET: station name). Compared exactly, so `rio1` ≠ `RIO1` ≠ `rio-1`. */
  name: string;
  /** Modules in slot order, e.g. `['DI8', 'DO8', 'AI4']`. */
  modules: string[];
}

export interface ModuleDifference {
  /** 1-based position in the module list. */
  slot: number;
  /** Module in the controller's project (`null`: none configured in this slot). */
  expected: string | null;
  /** Module really present (`null`: slot empty). */
  actual: string | null;
}

/** Slots in which the configured and the real module list differ. */
export function diffModules(expected: readonly string[], actual: readonly string[]): ModuleDifference[] {
  const out: ModuleDifference[] = [];
  for (let i = 0; i < Math.max(expected.length, actual.length); i++) {
    const e = expected[i] ?? null;
    const a = actual[i] ?? null;
    if (e !== a) out.push({ slot: i + 1, expected: e, actual: a });
  }
  return out;
}

export interface CyclicOptions {
  controller: Host;
  device: Host;
  /** Send interval of both sides in ms (PROFINET: update time; EtherNet/IP: RPI). */
  periodMs: number;
  /** Consecutive missing cycles after which a side gives up (default 3). Watchdog time = `periodMs × watchdogFactor`. */
  watchdogFactor?: number;
  /** What the controller's project says: the name it looks for and the modules it expects. */
  expected: DeviceIdentity;
  /** What the device really is. Defaults to a copy of `expected`. */
  actual?: DeviceIdentity;
  /** Pause before the controller tries again after a failure, in ms (default 1000; 0 = no retry). */
  retryMs?: number;
  /** How long the controller waits for the answers while connecting, in ms (default 100). */
  responseTimeoutMs?: number;
  /** Size of a data frame on the wire in bytes (default 64, the Ethernet minimum). */
  bytes?: number;
  /** Called whenever `state`, `failure` or `deviceState` changes. */
  onChange?: (conn: CyclicConnection) => void;
}

export interface CyclicStats {
  /** Successful connection set-ups. */
  connects: number;
  /** Times a running connection was declared failed by the controller. */
  watchdogTrips: number;
  /** Data frames sent / received / found missing, per side. */
  sent: { controller: number; device: number };
  received: { controller: number; device: number };
  lost: { controller: number; device: number };
}

type Side = 'controller' | 'device';

interface SideState {
  active: boolean;
  peerMac: Mac;
  cycle: number;
  /** Consecutive cycles without a frame from the other side. */
  missed: number;
  lastRxMs: number | null;
  sendTimer: Timer | null;
  watchTimer: Timer | null;
}

const counters = new WeakMap<Network, number>();

/**
 * ```ts
 * const io = new CyclicConnection(net, {
 *   controller: plc, device: rio, periodMs: 8, watchdogFactor: 3,
 *   expected: { name: 'rio1', modules: ['DI8', 'DO8'] },
 *   actual: { name: 'rio1', modules: ['DI8', 'DO8'] },
 * });
 * io.start();
 * net.runUntilIdle();          // the handshake: io.state === 'running'
 * net.runFor(1000);            // cyclic traffic needs run()/runFor(): it does not keep runUntilIdle() busy
 * net.setLinkUp('L3', false);
 * net.runFor(100);             // io.state === 'failed', io.failure === 'watchdog', io.deviceState === 'safe'
 * ```
 */
export class CyclicConnection {
  /** Connection number, unique within the network. */
  readonly id: number;
  readonly network: Network;
  readonly controller: Host;
  readonly device: Host;
  periodMs: number;
  watchdogFactor: number;
  retryMs: number;
  responseTimeoutMs: number;
  /** The controller's project. Changes apply to the next connection attempt (`restart()` forces one). */
  expected: DeviceIdentity;
  /** The real device. Changes apply to the next connection attempt. */
  actual: DeviceIdentity;

  state: CyclicState = 'stopped';
  /** Why the connection is not running (updated by every failed retry; `null` once it runs). */
  failure: CyclicFailure | null = null;
  /** English one-liner for the failure. */
  failureDetail = '';
  /** For `module-mismatch`: the slots that differ. */
  moduleDiff: ModuleDifference[] = [];
  /**
   * State of the device side: `idle` before a connection, `running` while it receives data,
   * `safe` after its own watchdog expired (outputs at their substitute values).
   */
  deviceState: 'idle' | 'running' | 'safe' = 'idle';

  /** Output data the controller sends every cycle; any value, set it whenever the program changes it. */
  outputs: unknown = null;
  /** Input data the device sends every cycle. */
  inputs: unknown = null;
  /** The outputs as the device last received them; `null` in the safe state. */
  deviceOutputs: unknown = null;
  /** The inputs as the controller last received them; `null` while the connection is down. */
  controllerInputs: unknown = null;

  readonly stats: CyclicStats = {
    connects: 0, watchdogTrips: 0,
    sent: { controller: 0, device: 0 }, received: { controller: 0, device: 0 }, lost: { controller: 0, device: 0 },
  };
  /** Changes of `state` / `failure` with their simulated time, newest last (the latest 200). */
  readonly history: { tMs: number; state: CyclicState; failure: CyclicFailure | null }[] = [];
  onChange: ((conn: CyclicConnection) => void) | null;

  private readonly bytes: number;
  private readonly sides: Record<Side, SideState> = {
    controller: { active: false, peerMac: '', cycle: 0, missed: 0, lastRxMs: null, sendTimer: null, watchTimer: null },
    device: { active: false, peerMac: '', cycle: 0, missed: 0, lastRxMs: null, sendTimer: null, watchTimer: null },
  };
  private attemptTimer: Timer | null = null;
  private retryTimer: Timer | null = null;
  /** Name of the device as noticed during the current attempt, when it did not match. */
  private otherName: string | null = null;
  private attemptBackground = false;
  /** True while an attempt (first or retry) waits for the device's answers. */
  private connecting = false;
  private unsubscribe: (() => void)[] = [];

  constructor(network: Network, o: CyclicOptions) {
    if (!(o.periodMs > 0)) throw new RangeError(`periodMs must be positive, got ${o.periodMs}`);
    const factor = o.watchdogFactor ?? 3;
    if (!Number.isInteger(factor) || factor < 1) throw new RangeError(`watchdogFactor must be a whole number ≥ 1, got ${factor}`);
    if (o.controller === o.device) throw new Error('controller and device must be two different hosts');
    this.network = network;
    this.id = (counters.get(network) ?? 0) + 1;
    counters.set(network, this.id);
    this.controller = o.controller;
    this.device = o.device;
    this.periodMs = o.periodMs;
    this.watchdogFactor = factor;
    this.retryMs = Math.max(0, o.retryMs ?? 1000);
    this.responseTimeoutMs = Math.max(0, o.responseTimeoutMs ?? 100);
    this.bytes = o.bytes ?? 64;
    this.expected = { name: o.expected.name, modules: [...o.expected.modules] };
    this.actual = o.actual ? { name: o.actual.name, modules: [...o.actual.modules] } : { name: o.expected.name, modules: [...o.expected.modules] };
    this.onChange = o.onChange ?? null;
    this.unsubscribe.push(
      this.controller.onFrame((f) => this.atController(f)),
      this.device.onFrame((f) => this.atDevice(f)),
    );
  }

  /** Watchdog time in ms: `periodMs × watchdogFactor`. */
  get watchdogMs(): number { return this.periodMs * this.watchdogFactor; }

  /** Cycles in a row that each side is currently missing (0 while all is well). */
  get missed(): { controller: number; device: number } {
    return { controller: this.sides.controller.missed, device: this.sides.device.missed };
  }

  /**
   * Start connecting. The handshake is ordinary foreground traffic: `net.runUntilIdle()` returns
   * once the connection runs or the attempt has failed, and the frames appear in the trace.
   */
  start(): void {
    if (this.state !== 'stopped') return;
    this.attempt(false);
  }

  /** Drop the connection (if any) and connect again with the current `expected` / `actual` settings. */
  restart(): void {
    this.stop();
    this.start();
  }

  /** Stop exchanging data and stop retrying, on both sides at once. The device falls back to `idle`. */
  stop(): void {
    this.cancelAttempt();
    this.retryTimer?.cancel();
    this.retryTimer = null;
    this.stopSide('controller');
    this.stopSide('device');
    this.controllerInputs = null;
    this.deviceOutputs = null;
    this.failure = null;
    this.failureDetail = '';
    this.moduleDiff = [];
    const changed = this.state !== 'stopped' || this.deviceState !== 'idle';
    this.deviceState = 'idle';
    if (changed) this.setState('stopped', true);
  }

  /** Stop and detach from both hosts. */
  destroy(): void {
    this.stop();
    for (const u of this.unsubscribe) u();
    this.unsubscribe = [];
    this.onChange = null;
  }

  // ---------------------------------------------------------------- connecting

  /** The first attempt is foreground traffic; retries run in the background and leave `state` at `failed`. */
  private attempt(background: boolean): void {
    this.cancelAttempt();
    this.attemptBackground = background;
    this.connecting = true;
    this.otherName = null;
    if (!background) this.setState('connecting');
    this.controller.sendFrame(RT_IDENTIFY_MAC, 'rt', { kind: 'identify', conn: this.id, name: this.expected.name, label: `identify "${this.expected.name}"` }, { background, bytes: 64 });
    this.attemptTimer = this.network.schedule(this.responseTimeoutMs, () => {
      this.attemptTimer = null;
      if (!this.connecting) return;
      if (this.otherName !== null) this.fail('name-mismatch', `no device is called "${this.expected.name}"; the device that was reached is called "${this.otherName}"`);
      else this.fail('no-response', `no answer to the search for "${this.expected.name}"`);
    }, { background });
  }

  private cancelAttempt(): void {
    this.attemptTimer?.cancel();
    this.attemptTimer = null;
    this.connecting = false;
  }

  private fail(failure: CyclicFailure, detail: string, diff: ModuleDifference[] = []): void {
    this.cancelAttempt();
    this.stopSide('controller');
    this.controllerInputs = null;
    this.failure = failure;
    this.failureDetail = detail;
    this.moduleDiff = diff;
    this.setState('failed');
    this.retryTimer?.cancel();
    this.retryTimer = this.retryMs > 0
      ? this.network.schedule(this.retryMs, () => { this.retryTimer = null; if (this.state === 'failed') this.attempt(true); }, { background: true })
      : null;
  }

  /** Record and announce a change of state or failure cause; a retry that fails the same way stays quiet. */
  private setState(state: CyclicState, force = false): void {
    const failure = state === 'failed' ? this.failure : null;
    const last = this.history[this.history.length - 1];
    const same = this.state === state && last !== undefined && last.state === state && last.failure === failure;
    this.state = state;
    if (same && !force) return;
    this.history.push({ tMs: this.network.timeMs, state, failure });
    if (this.history.length > 200) this.history.shift();
    this.onChange?.(this);
  }

  // ---------------------------------------------------------------- frame handlers

  private mine(frame: Frame & { type: 'rt' }): boolean {
    return frame.payload.conn === this.id;
  }

  private atController(frame: Frame & { type: 'rt' }): boolean {
    if (!this.mine(frame)) return false;
    const p = frame.payload;
    const bg = this.attemptBackground;
    if (p.kind === 'identify-response') {
      if (!this.connecting) return true;
      this.sides.controller.peerMac = frame.src;
      this.controller.sendFrame(frame.src, 'rt', {
        kind: 'connect', conn: this.id, modules: [...this.expected.modules], periodMs: this.periodMs, watchdogFactor: this.watchdogFactor,
        label: `connect (${this.expected.modules.length} modules)`,
      }, { background: bg, bytes: 64 });
      return true;
    }
    if (p.kind === 'connect-response') {
      if (!this.connecting) return true;
      if (p.ok === true) {
        this.cancelAttempt();
        this.failure = null;
        this.failureDetail = '';
        this.moduleDiff = [];
        this.stats.connects++;
        this.startSide('controller', frame.src);
        this.setState('running');
      } else {
        const diff = (p.diff as ModuleDifference[] | undefined) ?? [];
        this.fail('module-mismatch', `the modules of "${this.expected.name}" differ from the project in slot ${diff.map((d) => d.slot).join(', ')}`, diff);
      }
      return true;
    }
    if (p.kind === 'data' && p.from === 'device') {
      if (!this.sides.controller.active) return true;
      this.controllerInputs = p.data;
      this.arrived('controller');
      return true;
    }
    return false;
  }

  private atDevice(frame: Frame & { type: 'rt' }): boolean {
    if (!this.mine(frame)) return false;
    const p = frame.payload;
    if (p.kind === 'identify') {
      if (p.name !== this.actual.name) {
        // A real device stays silent here. The simulation remembers that the request did arrive.
        this.otherName = this.actual.name;
        return false;
      }
      this.device.sendFrame(frame.src, 'rt', { kind: 'identify-response', conn: this.id, name: this.actual.name, label: `identify response "${this.actual.name}"` }, { background: frame.background, bytes: 64 });
      return true;
    }
    if (p.kind === 'connect') {
      const diff = diffModules((p.modules as string[] | undefined) ?? [], this.actual.modules);
      if (diff.length) {
        this.device.sendFrame(frame.src, 'rt', { kind: 'connect-response', conn: this.id, ok: false, diff, label: 'connect rejected: modules differ' }, { background: frame.background, bytes: 64 });
        return true;
      }
      this.stopSide('device');
      this.startSide('device', frame.src);
      this.deviceOutputs = null;
      if (this.deviceState !== 'running') { this.deviceState = 'running'; this.onChange?.(this); }
      this.device.sendFrame(frame.src, 'rt', { kind: 'connect-response', conn: this.id, ok: true, label: 'connect ok' }, { background: frame.background, bytes: 64 });
      return true;
    }
    if (p.kind === 'data' && p.from === 'controller') {
      if (!this.sides.device.active) return true;
      this.deviceOutputs = p.data;
      this.arrived('device');
      return true;
    }
    return false;
  }

  // ---------------------------------------------------------------- cyclic exchange and watchdog

  private host(side: Side): Host { return side === 'controller' ? this.controller : this.device; }

  private startSide(side: Side, peerMac: Mac): void {
    const s = this.sides[side];
    s.active = true;
    s.peerMac = peerMac;
    s.cycle = 0;
    s.missed = 0;
    s.lastRxMs = null;
    s.sendTimer = this.network.schedule(this.periodMs, () => this.tick(side), { background: true });
    // The first frame is due one period after set-up; half a period of slack keeps the check off the edge.
    s.watchTimer = this.network.schedule(1.5 * this.periodMs, () => this.cycleMissed(side), { background: true });
  }

  private stopSide(side: Side): void {
    const s = this.sides[side];
    s.active = false;
    s.sendTimer?.cancel();
    s.watchTimer?.cancel();
    s.sendTimer = null;
    s.watchTimer = null;
    s.missed = 0;
  }

  private tick(side: Side): void {
    const s = this.sides[side];
    if (!s.active) return;
    const sent = this.host(side).sendFrame(s.peerMac, 'rt', {
      kind: 'data', conn: this.id, from: side, cycle: s.cycle++, data: side === 'controller' ? this.outputs : this.inputs, label: 'cyclic data',
    }, { background: true, bytes: this.bytes });
    if (sent) this.stats.sent[side]++;
    s.sendTimer = this.network.schedule(this.periodMs, () => this.tick(side), { background: true });
  }

  private arrived(side: Side): void {
    const s = this.sides[side];
    s.missed = 0;
    s.lastRxMs = this.network.timeMs;
    this.stats.received[side]++;
    s.watchTimer?.cancel();
    s.watchTimer = this.network.schedule(1.5 * this.periodMs, () => this.cycleMissed(side), { background: true });
  }

  /** Runs half a period after a frame was due and did not come. */
  private cycleMissed(side: Side): void {
    const s = this.sides[side];
    if (!s.active) return;
    s.missed++;
    this.stats.lost[side]++;
    if (s.missed < this.watchdogFactor) {
      s.watchTimer = this.network.schedule(this.periodMs, () => this.cycleMissed(side), { background: true });
      return;
    }
    const missed = s.missed;
    if (side === 'device') {
      // The device cannot do anything about it: outputs go to their substitute values and it waits.
      this.stopSide('device');
      this.deviceOutputs = null;
      this.deviceState = this.device.powered ? 'safe' : 'idle';
      this.onChange?.(this);
      return;
    }
    this.stats.watchdogTrips++;
    this.fail('watchdog', `${missed} cycles in a row without data from "${this.expected.name}" (watchdog time ${this.watchdogMs} ms)`);
  }
}
