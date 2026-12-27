/**
 * DOM-free models behind the six cases. A fault is always injected into the installation (a
 * broken wire, a blown fuse, an open door, a parameter, a baud rate, a tag setting); the symptom
 * is whatever the simulation modules then produce. Nothing here compares "the chosen answer".
 */
import { DiModule, DoModule, Fuse, PowerSupply, Relay, Sensor3Wire, SolenoidValve } from '@/sim/electrical';
import { Conveyor, Vfd, constantTorqueLoad, type ConveyorEvent, type VfdState } from '@/sim/process';
import { PlcRuntime, ld, type LadderProgram, type TagDef } from '@/sim/plc';
import { Host, Network, Switch, describePingResult } from '@/sim/net';
import { daisyChain, parseUartConfig, type UartConfig } from '@/sim/serial';
import { createRng } from '@/sim/util';
import {
  ModbusGateway, ModbusTcpClient, PowerMeter, RtuBus, TemperatureController, VariableFrequencyDrive, buildRequest, decodeRegisters,
  type GatewayResult, type RtuAttachment, type TcpTransaction, type WordOrder,
} from '@/sim/modbus';

// ------------------------------------------------------------------ step 1: splitting in half

export interface TestPoint { name: string; layer: string; tool: string; good: string; bad: string }

/** The signal path of the rejector, first point known good, last point known bad. */
export const PATH: TestPoint[] = [
  { name: '瓶子到達 B3', layer: '現場', tool: '眼睛', good: '瓶子有到位', bad: '' },
  { name: 'B3 的電源', layer: '電氣', tool: '電表：棕線對藍線', good: '24 V', bad: '0 V' },
  { name: 'B3 的輸出', layer: '電氣', tool: '電表：黑線對 0 V', good: '24 V', bad: '0 V' },
  { name: 'DI 模組 I0.0', layer: '控制', tool: '模組上的 LED', good: '亮', bad: '不亮' },
  { name: '程式算出的結果', layer: '控制', tool: 'PLC 線上監看', good: 'Q0.0 = 1', bad: 'Q0.0 = 0' },
  { name: 'DO 模組 Q0.0', layer: '控制', tool: '模組上的 LED、電表', good: '亮，24 V', bad: '不亮' },
  { name: '繼電器與保險絲之後', layer: '電氣', tool: '電表：對 0 V', good: '24 V', bad: '0 V' },
  { name: 'Y2 線圈兩端', layer: '電氣', tool: '電表：線圈兩端', good: '24 V', bad: '0 V' },
  { name: '推桿伸出', layer: '現場', tool: '眼睛', good: '', bad: '沒有動' },
];

/** One hidden break in `PATH`: every point before it is good, every point from it on is bad. */
export class HalfSplit {
  /** Last point known to be good. */
  lo = 0;
  /** First point known to be bad. */
  hi = PATH.length - 1;
  checks = 0;
  readonly seen = new Map<number, boolean>();
  constructor(readonly breakAt: number) {}
  get found(): boolean { return this.hi - this.lo === 1; }
  /** The check that halves the remaining suspects. */
  get middle(): number { return Math.floor((this.lo + this.hi) / 2); }
  check(i: number): boolean {
    const good = i < this.breakAt;
    if (!this.seen.has(i)) this.checks++;
    this.seen.set(i, good);
    if (good) this.lo = Math.max(this.lo, i); else this.hi = Math.min(this.hi, i);
    return good;
  }
}

// ------------------------------------------------------------------ cases 1 and 2: the inspection line

export const BOTTLE_M = 0.16;
const B1_X = 0.5, B3_X = 1.5, PUSH_X = 2.15, BELT_SPEED = 0.35, EXTEND_S = 0.3;

/** Belt with the infeed sensor B1, the inspection sensor B3 and the reject cylinder. */
export class InspectionLine {
  readonly belt = new Conveyor({
    lengthM: 3, speed: BELT_SPEED, spawn: null,
    sensors: [{ id: 'B1', x: B1_X }, { id: 'B3', x: B3_X }],
    pushers: [{ id: 'Y2', x: PUSH_X, widthM: 0.3, extendS: EXTEND_S }],
  });
  private queue: { at: number; kind: string }[] = [];
  private clock = 0;

  /** Queue `n` bottles, one every 1.4 s. */
  feed(n: number, kind = 'bottle'): void {
    for (let i = 0; i < n; i++) this.queue.push({ at: this.clock + i * 1.4, kind });
  }
  clear(): void { this.queue = []; this.belt.clearItems(); }
  /** True while bottles are queued or have not left the belt. */
  get busy(): boolean { return this.queue.length > 0 || this.belt.items.length > 0; }

  step(dt: number, valve = false): ConveyorEvent[] {
    this.clock += dt;
    while (this.queue.length && this.queue[0].at <= this.clock) this.belt.addItem({ x: 0, lengthM: BOTTLE_M, kind: this.queue.shift()!.kind });
    this.belt.pusher('Y2').command = valve;
    return this.belt.step(dt);
  }
}

export type Wire = [a: string, b: string, id?: string];

/** Case 1: two identical sensors on one supply; the 0 V link to B3 is loose inside its terminal. */
export const LOOSE_WIRE = 'b3-0v';
export const SENSOR_WIRES: Wire[] = [
  ['G1.L+', 'B1.BN'], ['B1.BN', 'B3.BN'], ['G1.M', 'B1.BU'], ['B1.BU', 'B3.BU', LOOSE_WIRE],
  ['G1.M', 'DI.COM'], ['B1.BK', 'DI.I1'], ['B3.BK', 'DI.I0'],
];
export function sensorDevices() {
  return {
    g1: new PowerSupply('G1'), b1: new Sensor3Wire('B1', { output: 'PNP' }), b3: new Sensor3Wire('B3', { output: 'PNP' }),
    di: new DiModule('DI', { channels: 2, type: 'sink' }),
  };
}

/** Counts rising edges of the two inputs, as the PLC program does, and judges one test run. */
export class RunCounter {
  b1 = 0;
  b3 = 0;
  private last = [false, false];
  start(): void { this.b1 = this.b3 = 0; }
  scan(i0: boolean, i1: boolean): void {
    if (i0 && !this.last[0]) this.b3++;
    if (i1 && !this.last[1]) this.b1++;
    this.last = [i0, i1];
  }
}

/** Case 2: Q0.0 → K1 coil; the K1 contact feeds Y2 from its own fused branch (F2). */
export const OUTPUT_WIRES: Wire[] = [
  ['G1.L+', 'F1.1'], ['F1.2', 'DQ.L+'], ['G1.M', 'DQ.M'], ['DQ.Q0', 'K1.A1'], ['DQ.M', 'K1.A2'],
  ['G1.L+', 'F2.1'], ['F2.2', 'K1.11'], ['K1.14', 'Y2.1'], ['G1.M', 'Y2.2'],
];
export function outputDevices() {
  return {
    g1: new PowerSupply('G1'), f1: new Fuse('F1', { ratedAmps: 2 }), f2: new Fuse('F2', { ratedAmps: 1 }),
    dq: new DoModule('DQ', { channels: 2, type: 'transistor-source' }), k1: new Relay('K1'), y2: new SolenoidValve('Y2'),
  };
}

export type FuseVerdict = 'unknown' | 'good' | 'open';

/** What the learner's voltage readings say about each fuse. A fuse is only judged from both of its sides. */
export class FuseEvidence {
  private side = new Map<string, number>();
  private across = new Map<string, number>();
  /** `same(a, b)` tells whether two terminals are joined by wires. */
  constructor(private same: (a: string, b: string) => boolean) {}

  record(a: string, b: string, volts: number): void {
    const at = (p: string, q: string) => p === q || this.same(p, q);
    for (const f of ['F1', 'F2']) {
      for (const s of ['1', '2']) {
        const t = `${f}.${s}`;
        if ((at(a, t) && at(b, 'G1.M')) || (at(b, t) && at(a, 'G1.M'))) this.side.set(t, Math.abs(volts));
      }
      if ((at(a, `${f}.1`) && at(b, `${f}.2`)) || (at(b, `${f}.1`) && at(a, `${f}.2`))) this.across.set(f, Math.abs(volts));
    }
  }
  verdict(f: 'F1' | 'F2'): FuseVerdict {
    if ((this.across.get(f) ?? 0) > 20) return 'open';
    const supply = this.side.get(`${f}.1`), load = this.side.get(`${f}.2`);
    if (supply === undefined || load === undefined) return 'unknown';
    return supply > 20 && load < 5 ? 'open' : 'good';
  }
}

/** The reject logic of the PLC: a bad bottle at B3 gives one pulse on Q0.0 when it reaches the pusher. */
export class RejectLogic {
  private due: number[] = [];
  private onUntil = -1;
  private t = 0;
  request(): void {
    // The bottle's front edge is at B3; its centre has to be at the plate when the stroke ends.
    this.due.push(this.t + (PUSH_X - B3_X + BOTTLE_M / 2) / BELT_SPEED - EXTEND_S);
  }
  step(dt: number): boolean {
    this.t += dt;
    if (this.due.length && this.due[0] <= this.t) { this.due.shift(); this.onUntil = this.t + 0.6; }
    return this.t < this.onUntil;
  }
}

// ------------------------------------------------------------------ case 3: the interlock

export const LINE_TAGS: TagDef[] = [
  { name: 'Start', type: 'BOOL', kind: 'input', address: '%I0.1', comment: 'S1 啟動' },
  { name: 'Stop', type: 'BOOL', kind: 'input', address: '%I0.2', comment: 'S2 停止（NC）', initial: true },
  { name: 'EStopOk', type: 'BOOL', kind: 'input', address: '%I0.3', comment: '急停正常', initial: true },
  { name: 'GuardClosed', type: 'BOOL', kind: 'input', address: '%I0.4', comment: '安全門已關' },
  { name: 'DriveReady', type: 'BOOL', kind: 'input', address: '%I0.5', comment: '變頻器就緒', initial: true },
  { name: 'LineReady', type: 'BOOL', address: '%M0.0', comment: '允許運轉' },
  { name: 'ConveyorRun', type: 'BOOL', kind: 'output', address: '%Q0.0', comment: '輸送帶運轉' },
];
export const LINE_PROGRAM = `
// 允許運轉：三個條件都要成立
EStopOk & GuardClosed & DriveReady => LineReady
// 輸送帶啟動／停止自保持
(Start | ConveyorRun) & Stop & LineReady => ConveyorRun
`;
/** The guard switch closes when the gap is smaller than this. */
export const SWITCH_GAP_MM = 5;
/** Continuous running time that proves the repair, s. */
export const RUN_PROOF_S = 3;

export class GuardStation {
  readonly plc = new PlcRuntime({ tags: LINE_TAGS, scanMs: 10 });
  readonly program: LadderProgram;
  startPressed = false;
  stopPressed = false;
  estopPressed = false;
  /** Bottle lying in the door track. */
  obstacle = true;
  private door: 'open' | 'pushed' = 'pushed';
  /** How long the belt has run without a break, without forced tags and with the door shut, s. */
  provenS = 0;

  constructor() {
    this.program = ld(LINE_PROGRAM, { tags: this.plc.tags });
    this.plc.load('main', this.program);
    this.step(0.05);
  }
  get gapMm(): number { return this.door === 'open' ? 600 : this.obstacle ? 60 : 0; }
  get doorOpen(): boolean { return this.door === 'open'; }
  get guardClosed(): boolean { return this.gapMm < SWITCH_GAP_MM; }
  get running(): boolean { return this.plc.getOutput('ConveyorRun') === true; }
  get forced(): boolean { return this.plc.forcedValue('GuardClosed') !== undefined; }

  openDoor(): void { this.door = 'open'; }
  /** Push the door as far as it goes. */
  pushDoor(): void { this.door = 'pushed'; }
  /** The bottle can only be reached with the door open and the belt at rest. */
  removeObstacle(): boolean {
    if (!this.doorOpen || this.running) return false;
    this.obstacle = false;
    return true;
  }
  force(on: boolean): void { this.plc.force('GuardClosed', on ? true : undefined); }

  step(dt: number): void {
    const p = this.plc;
    p.setInput('Start', this.startPressed);
    p.setInput('Stop', !this.stopPressed);
    p.setInput('EStopOk', !this.estopPressed);
    p.setInput('GuardClosed', this.guardClosed);
    p.setInput('DriveReady', true);
    p.advance(dt * 1000);
    this.provenS = this.running && this.guardClosed && !this.forced ? this.provenS + dt : 0;
  }
  get solved(): boolean { return this.provenS >= RUN_PROOF_S; }
}

// ------------------------------------------------------------------ case 4: the drive

/** The line must be at rest within this time after a stop command from full speed. */
export const STOP_LIMIT_S = 8;
export const STOPS_TO_PASS = 2;
/** Values written down at commissioning. */
export const COMMISSIONED: Record<string, number> = { P02: 3.4, P11: 60, P12: 3, P13: 6, P14: 0, P20: 1, P21: 0, P40: 200, P41: 0 };

export interface StopResult { ok: boolean; seconds: number; fault: string | null; peakBus: number; decel: number }

export class DriveCase {
  readonly vfd = new Vfd({
    load: constantTorqueLoad(0.6, 0.03),
    params: { controlSource: 'terminal', referenceSource: 'keypad', accelS: COMMISSIONED.P12, decelS: 1 },
  });
  run = false;
  t = 0;
  readonly stops: StopResult[] = [];
  private stopping: { t: number; peak: number } | null = null;
  private lastRun = false;
  private resetPulse = false;

  constructor() {
    // Three stops since the night shift: each one tripped, somebody pressed RESET, and it happened again.
    for (let i = 0; i < 3; i++) {
      if (i) this.reset();
      this.run = true;
      this.until(() => this.vfd.state.status === 'running');
      this.run = false;
      this.until(() => this.vfd.state.fault !== null && Math.abs(this.vfd.state.motorRpm) < 1);
    }
    this.stops.length = 0;
  }
  private until(done: () => boolean): void { for (let i = 0; i < 1500 && !done(); i++) this.step(0.02); }

  reset(): void { this.resetPulse = true; this.run = false; this.step(0.01); }
  /** The drive refuses to change some parameters while running. */
  setParam(code: string, v: number): { ok: boolean; error?: string } {
    const r = this.vfd.setParam(code, v);
    // Stops made with other settings prove nothing about the new ones.
    if (r.ok) this.stops.length = 0;
    return r;
  }

  step(dt: number): VfdState {
    const before = Math.abs(this.vfd.state.outputHz);
    const s = this.vfd.step({ runFwd: this.run, keypadRef: 60, reset: this.resetPulse }, dt);
    this.resetPulse = false;
    this.t += dt;
    if (this.lastRun && !this.run && before >= 59) this.stopping = { t: 0, peak: 0 };
    this.lastRun = this.run;
    if (this.stopping) {
      this.stopping.t += dt;
      this.stopping.peak = Math.max(this.stopping.peak, s.dcBusVolts);
      if (s.fault || Math.abs(s.motorRpm) < 5) this.finish(s.fault);
      else if (this.run) this.stopping = null;
    }
    if (s.fault) this.run = false;                                // the PLC drops the run command on a fault
    return s;
  }
  private finish(fault: string | null): void {
    const { t, peak } = this.stopping!;
    this.stopping = null;
    this.stops.push({ ok: !fault && t <= STOP_LIMIT_S, seconds: t, fault, peakBus: peak, decel: this.vfd.params.decelS });
  }
  /** Consecutive good stops up to now. */
  get streak(): number {
    let n = 0;
    for (let i = this.stops.length - 1; i >= 0 && this.stops[i].ok; i--) n++;
    return n;
  }
  get solved(): boolean { return this.streak >= STOPS_TO_PASS; }
}

// ------------------------------------------------------------------ cases 5 and 6: SCADA1 → GW1 → RS-485

export const BUS_UART = '19200 8E1';
export const FACTORY_UART = '9600 8N1';
export const POLLS_TO_PASS = 5;
export type DeviceId = 'TC1' | 'PM1' | 'VFD1';
export const UNIT: Record<DeviceId, number> = { TC1: 1, PM1: 2, VFD1: 3 };
export const PING_TARGETS: { name: string; ip: string }[] = [
  { name: 'GW1', ip: '192.168.10.40' }, { name: 'PLC1', ip: '192.168.10.10' }, { name: 'SW1', ip: '192.168.10.2' },
];

const uart = (s: string): UartConfig => parseUartConfig(s)!;
export const uartText = (c: UartConfig): string => `${c.baud} ${c.dataBits}${c.parity}${c.stopBits}`;

export interface ReadOutcome {
  values: number[] | null;
  status: TcpTransaction['status'];
  exceptionCode?: number;
  gateway: GatewayResult | null;
}

export class CommPlant {
  readonly tc1 = new TemperatureController({ unitId: UNIT.TC1 });
  readonly pm1 = new PowerMeter({ unitId: UNIT.PM1, seed: 13 });
  readonly vfd1 = new VariableFrequencyDrive({ unitId: UNIT.VFD1 });
  readonly bus: RtuBus;
  readonly gateway: ModbusGateway;
  readonly attachments: Record<DeviceId, RtuAttachment>;
  private readonly client: ModbusTcpClient;
  private readonly net = new Network();
  private readonly scada: Host;
  private t = 0;
  /** Latest gateway job per device. */
  readonly last = new Map<DeviceId, ReadOutcome>();

  /** `pm1` is the serial format the replacement meter was put in with. */
  constructor(pm1: string = BUS_UART) {
    this.vfd1.slave.store.set('holdingRegisters', 0x2000, 1);
    this.vfd1.slave.store.set('holdingRegisters', 0x2001, 4500);
    for (let i = 0; i < 10; i++) this.vfd1.tick(1);
    this.bus = new RtuBus({
      config: uart(BUS_UART), masterNodeId: 'GW1', rng: createRng(7),
      segment: daisyChain(['GW1', 'TC1', 'PM1', 'VFD1'], { lengthM: 120, baud: 19200 }),
    });
    this.attachments = {
      TC1: this.bus.attach(this.tc1.slave, { nodeId: 'TC1' }),
      PM1: this.bus.attach(this.pm1.slave, { nodeId: 'PM1' }),
      VFD1: this.bus.attach(this.vfd1.slave, { nodeId: 'VFD1' }),
    };
    this.attachments.PM1.config = uart(pm1);
    this.gateway = new ModbusGateway({ ports: { 'RS-485': this.bus }, routes: [{ unitIds: [1, 32], port: 'RS-485' }], timeoutMs: 300, retries: 1 });
    this.client = new ModbusTcpClient(this.gateway);

    this.scada = this.net.addDevice(new Host({ id: 'scada1', name: 'SCADA1', ip: '192.168.10.100', mask: '255.255.255.0' }));
    this.net.addDevice(new Switch({ id: 'sw', name: 'SW1', ports: 8 }));
    this.net.connect('sw:1', 'scada1');
    PING_TARGETS.forEach((p, i) => {
      this.net.addDevice(new Host({ id: p.name.toLowerCase(), name: p.name, ip: p.ip, mask: '255.255.255.0' }));
      this.net.connect(`sw:${i + 2}`, p.name.toLowerCase());
    });
  }

  ping(ip: string): { ok: boolean; text: string } {
    const job = this.scada.ping(ip, { count: 1 });
    this.net.runUntilIdle();
    return { ok: job.ok, text: describePingResult(job.results[0], ip) };
  }

  tick(dtS: number): void {
    this.t += dtS;
    this.pm1.loadKw = 3.3 + 0.8 * Math.sin(this.t / 5);
    this.tc1.tick(dtS); this.pm1.tick(dtS); this.vfd1.tick(dtS);
  }

  uartOf(id: DeviceId | 'GW1'): UartConfig { return id === 'GW1' ? this.bus.config : this.attachments[id].config; }
  setUart(id: DeviceId | 'GW1', c: Partial<UartConfig>): void {
    const next = { ...this.uartOf(id), ...c };
    if (id === 'GW1') {
      this.bus.config = next;
      this.bus.segment = { ...this.bus.segment!, baud: next.baud };
    } else this.attachments[id].config = next;
    this.bus.flush();
  }

  /** The master still runs at the format this bus was planned for. */
  get onPlan(): boolean { return uartText(this.uartOf('GW1')) === BUS_UART; }

  /** One Modbus TCP read from SCADA1 through the gateway. */
  read(id: DeviceId, fc: 3 | 4, address: number, quantity: number): ReadOutcome {
    const tx = this.client.transact(UNIT[id], buildRequest({ fc, address, quantity }), { timeoutMs: 2000 });
    const parsed = tx.status === 'ok' ? tx.response?.parsed : undefined;
    const values = parsed?.kind === 'registers' ? parsed.values : null;
    const out: ReadOutcome = { values, status: tx.status, exceptionCode: tx.exceptionCode, gateway: this.gateway.last ?? null };
    this.last.set(id, out);
    return out;
  }
}

export type NumType = 'float32' | 'uint32' | 'int16' | 'uint16';
export interface ScadaTag { id: string; device: DeviceId; name: string; zh: string; unit: string; digits: number; fc: 3 | 4; address: number; type: NumType; order: WordOrder; scale: number }
export interface TagReading { value: number | null; truth: number; ok: boolean; raw: number[] | null; outcome: ReadOutcome }

export const TAGS: Record<'V' | 'A' | 'kW' | 'PV' | 'Hz', ScadaTag> = {
  V: { id: 'V', device: 'PM1', name: 'PM1_Voltage', zh: '電壓', unit: 'V', digits: 1, fc: 4, address: 0, type: 'float32', order: 'CDAB', scale: 1 },
  A: { id: 'A', device: 'PM1', name: 'PM1_Current', zh: '電流', unit: 'A', digits: 2, fc: 4, address: 2, type: 'float32', order: 'CDAB', scale: 1 },
  kW: { id: 'kW', device: 'PM1', name: 'PM1_Power', zh: '有效功率', unit: 'kW', digits: 2, fc: 4, address: 4, type: 'float32', order: 'CDAB', scale: 1 },
  PV: { id: 'PV', device: 'TC1', name: 'TC1_PV', zh: '現在溫度', unit: '°C', digits: 1, fc: 4, address: 0, type: 'int16', order: 'ABCD', scale: 0.1 },
  Hz: { id: 'Hz', device: 'VFD1', name: 'VFD1_Freq', zh: '輸出頻率', unit: 'Hz', digits: 2, fc: 3, address: 0x2101, type: 'uint16', order: 'ABCD', scale: 0.01 },
};

/** What the device's own display shows for the quantity a tag is meant to carry. */
export function truthOf(p: CommPlant, id: string): number {
  switch (id) {
    case 'V': return p.pm1.voltageV;
    case 'A': return p.pm1.currentA;
    case 'kW': return p.pm1.powerKw;
    case 'PV': return p.tc1.temperatureC;
    default: return p.vfd1.outputHz;
  }
}

export function decodeTag(raw: number[], tag: Pick<ScadaTag, 'type' | 'order' | 'scale'>): number {
  return (decodeRegisters(raw, tag.type, tag.order) as number) * tag.scale;
}

export function readTag(p: CommPlant, tag: ScadaTag): TagReading {
  const outcome = p.read(tag.device, tag.fc, tag.address, tag.type.endsWith('32') ? 2 : 1);
  const value = outcome.values ? decodeTag(outcome.values, tag) : null;
  const truth = truthOf(p, tag.id);
  // Half a display digit of tolerance covers the resolution of the register.
  return { value, truth, raw: outcome.values, outcome, ok: value !== null && Math.abs(value - truth) <= 0.6 * 10 ** -tag.digits };
}

/** SCADA1's screen: polls a set of tags and counts complete rounds that were right. */
export class ScadaScreen {
  readonly tags: ScadaTag[];
  readings = new Map<string, TagReading>();
  streak = 0;
  constructor(readonly plant: CommPlant, ids: (keyof typeof TAGS)[], patch: Partial<Record<keyof typeof TAGS, Partial<ScadaTag>>> = {}) {
    this.tags = ids.map((id) => ({ ...TAGS[id], ...patch[id] }));
  }
  poll(): void {
    this.plant.tick(1);
    for (const t of this.tags) this.readings.set(t.id, readTag(this.plant, t));
    this.streak = [...this.readings.values()].every((r) => r.ok) ? this.streak + 1 : 0;
  }
  /** The installation or a tag was changed: earlier rounds prove nothing any more. */
  changed(): void { this.streak = 0; }
  get solved(): boolean { return this.streak >= POLLS_TO_PASS; }
}

/** A SCADA number field: ordinary numbers plain, absurd ones in scientific notation. */
export function showNumber(v: number, digits: number): string {
  if (!Number.isFinite(v)) return String(v);
  const a = Math.abs(v);
  return a !== 0 && (a < 1e-3 || a >= 1e6) ? v.toExponential(1).replaceAll('-', '−') : v.toFixed(digits);
}

// ------------------------------------------------------------------ work log

export interface WorkLog { title: string; layer: string; symptom: string; evidence: string; cause: string; fix: string; verify: string; prevent: string }

export const LOGS: WorkLog[] = [
  { title: '感測器', layer: '電氣', symptom: '瓶子經過 B3，計數不增加；B1 正常。', evidence: 'B3 棕對藍 0 V；棕線對 G1 的 M 是 24 V。', cause: 'B3 的 0 V 線鬆脫，感測器沒有電。', fix: '重接 B3 藍線。', verify: '3 支瓶子，B1 與 B3 都數到 3。', prevent: '同一排端子全部重新鎖緊，列入年度保養。' },
  { title: '輸出', layer: '電氣', symptom: 'Q0.0 有輸出、K1 吸合，Y2 不動作。', evidence: 'F2 進線端 24 V，出線端 0 V。', cause: 'F2 熔斷；先前電磁閥配線被壓破而短路。', fix: '確認短路已排除，換上同規格 1 A 保險絲。', verify: '連續 2 支不良品都被推出。', prevent: '配線改走線槽，避開推桿行程。' },
  { title: '互鎖', layer: '現場', symptom: '按 S1，輸送帶不啟動。', evidence: '能流停在 GuardClosed；I0.4 不亮。', cause: '瓶子卡在門縫，安全門沒有關到底。', fix: '取出瓶子、關好門。程式沒有改。', verify: '不強制任何點，連續運轉 3 秒。', prevent: '門邊加擋板；HMI 加上「安全門未關」訊息。' },
  { title: '變頻器', layer: '控制', symptom: '按停止就跳 OV。', evidence: '停車瞬間母線衝過 410 V；P13 是 1 s，試車紀錄是 6 s。', cause: '減速時間被改得太短，回生能量來不及消耗。', fix: 'P13 由 1 s 加長（試車值 6 s）。', verify: '連續 2 次從 60 Hz 停車都沒有跳脫。', prevent: '參數備份並上鎖，修改要登記。' },
  { title: '通訊', layer: '通訊', symptom: 'SCADA1 上 PM1 全是問號，TC1、VFD1 正常。', evidence: 'ping GW1 正常；GW1 問站號 2 逾時，其他站正常。', cause: '新電表還是出廠的 9600 8N1。', fix: 'PM1 改成 19200 8E1。', verify: '連續 5 輪全部讀對。', prevent: '更換設備的程序加上「先設通訊參數」。' },
  { title: '資料', layer: '資料', symptom: '電壓是天文數字，每秒都不一樣；電流、功率正常。', evidence: '原始暫存器用 CDAB 解讀等於電表面板。', cause: '重新匯入點位表時，電壓標籤的字組順序設成 ABCD。', fix: '字組順序改成 CDAB。', verify: '連續 5 輪與電表面板一致。', prevent: '匯入後逐點與設備面板核對。' },
];
