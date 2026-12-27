/**
 * The sorting station of the capstone lesson: one DOM-free model from the sensor wire to the
 * MQTT dashboard. Every scene is a view on the same `Station`, so later stages really depend on
 * earlier ones: a bottle blocks B3 → the circuit turns I0.0 on → the ladder program counts →
 * Q0.0 drives Y2 through the wiring → the pusher moves; the PLC runs the belt over Modbus RTU,
 * SCADA1 reads the count over Modbus TCP and EDGE1 publishes it to BROKER1 through the router.
 */
import {
  Circuit, ContactSwitch, DiModule, DoModule, Lamp, PowerSupply, Sensor3Wire, SolenoidValve, type Device,
} from '@/sim/electrical';
import { PlcRuntime, ld, type LadderProgram, type TagDef } from '@/sim/plc';
import { Conveyor, Vfd, beltMetersPerMotorRev, constantTorqueLoad } from '@/sim/process';
import {
  ModbusDataStore, ModbusMaster, ModbusSlave, PowerMeter, RtuBus, TemperatureController, VariableFrequencyDrive,
  buildRequest, buildTcpFrame, describeStatus, handleTcpAdu, parseResponse, parseTcpFrame,
  type RtuAttachment, type TransactionStatus,
} from '@/sim/modbus';
import { parseUartConfig } from '@/sim/serial';
import { Host, Network, Router, Switch, type HostConfigIssue, type TraceEvent } from '@/sim/net';
import { EdgeGateway, MqttBroker, type MqttClient } from '@/sim/mqtt';
import { createRng } from '@/sim/util';

// ------------------------------------------------------------------ stages

export type Stage = 1 | 2 | 3 | 4 | 5 | 6 | 7;
/** The stages that leave a result behind (stage 2 only checks the result of stage 1). */
export type BuildStage = 1 | 3 | 4 | 5 | 6;
export const STAGE_NAME: Record<BuildStage, string> = {
  1: '接線', 3: '控制程式', 4: '變頻器通訊', 5: '網路與 SCADA', 6: '資料上報',
};

// ------------------------------------------------------------------ stage 1: wiring

export type Pair = [string, string];
/** Installed by the panel builder before the lesson starts. */
export const FIXED_WIRES: Pair[] = [
  ['G1.L+', 'DQ.L+'], ['G1.M', 'DQ.M'], ['G1.M', 'DI.COM'],
  ['G1.L+', 'S1.13'], ['S1.14', 'DI.I1'],
  ['S1.13', 'S2.11'], ['S2.12', 'DI.I2'],
  ['DQ.Q1', 'H1.X1'], ['H1.X2', 'G1.M'],
];
export const REF_WIRES: Pair[] = [
  ['G1.L+', 'B3.BN'], ['G1.M', 'B3.BU'], ['B3.BK', 'DI.I0'], ['DQ.Q0', 'Y2.1'], ['Y2.2', 'G1.M'],
];

export interface FieldDevices {
  g1: PowerSupply; b3: Sensor3Wire; s1: ContactSwitch; s2: ContactSwitch;
  di: DiModule; dq: DoModule; y2: SolenoidValve; h1: Lamp;
}
export function fieldDevices(): FieldDevices {
  return {
    g1: new PowerSupply('G1'),
    b3: new Sensor3Wire('B3', { output: 'PNP' }),
    s1: new ContactSwitch('S1', { contact: 'NO' }),
    s2: new ContactSwitch('S2', { contact: 'NC' }),
    di: new DiModule('DI', { channels: 3, type: 'sink' }),
    dq: new DoModule('DQ', { channels: 2, type: 'transistor-source' }),
    y2: new SolenoidValve('Y2'),
    h1: new Lamp('H1'),
  };
}

function buildCircuit(user: Pair[]): { circuit: Circuit; dev: FieldDevices } {
  const circuit = new Circuit();
  const dev = fieldDevices();
  for (const d of Object.values(dev) as Device[]) circuit.addDevice(d);
  for (const [a, b] of [...FIXED_WIRES, ...user]) circuit.connect(a, b);
  return { circuit, dev };
}

/** Function test of the wiring: I0.0 must follow the sensor and Y2 must follow Q0.0, independently. */
export function verifyWiring(user: Pair[]): boolean {
  const { circuit, dev } = buildCircuit(user);
  for (const [sensor, out] of [[false, false], [true, false], [false, true], [true, true], [false, false]]) {
    dev.b3.detecting = sensor;
    dev.dq.setOutput(0, out);
    circuit.solve();
    if (dev.g1.tripped || dev.dq.anyFault) return false;
    if (dev.di.channelOn(0) !== sensor || dev.y2.energized !== out) return false;
    if (dev.di.channelOn(1) || !dev.di.channelOn(2) || dev.h1.lit) return false;
  }
  return true;
}

// ------------------------------------------------------------------ stage 3: program

export const TAGS: TagDef[] = [
  { name: 'BottleAtCheck', type: 'BOOL', kind: 'input', address: '%I0.0', comment: 'B3 檢查位' },
  { name: 'Start', type: 'BOOL', kind: 'input', address: '%I0.1', comment: 'S1 啟動' },
  { name: 'Stop', type: 'BOOL', kind: 'input', address: '%I0.2', comment: 'S2 停止 (NC)', initial: true },
  { name: 'RejectValve', type: 'BOOL', kind: 'output', address: '%Q0.0', comment: 'Y2 推桿' },
  { name: 'RunLamp', type: 'BOOL', kind: 'output', address: '%Q0.1', comment: 'H1 運轉燈' },
  { name: 'LineRun', type: 'BOOL', comment: '運轉要求' },
  { name: 'InspectCount', type: 'INT', comment: '已檢查數量' },
  { name: 'RejectCount', type: 'INT', comment: '剔除數量' },
];
const programText = (count: string, valve: string, reset: string): string => `
  // 啟動／停止自保持
  (Start | LineRun) & Stop => LineRun, RunLamp
  // ① 每支瓶子加 1
  ?${count} => ADD InspectCount 1 InspectCount
  // 數到 3
  BottleAtCheck => CTU C3 3
  // 第 3 支到位：產生 0.4 s 脈波
  C3.Q => TP T1 400ms
  // ② 推桿輸出
  ?${valve} => RejectValve
  // ③ 計數器歸零
  ?${reset} => R C3
  // 剔除數量
  P(RejectValve) => ADD RejectCount 1 RejectCount
`;
export const startProgram = (): LadderProgram => ld(programText('', '', ''));
export const refProgram = (): LadderProgram => ld(programText('P(BottleAtCheck)', 'T1.Q', 'T1.Q'));

/** Bench test in a fresh controller: 12 pulses on I0.0, the valve pulses on every third. */
export function verifyProgram(program: LadderProgram): boolean {
  const plc = new PlcRuntime({ tags: TAGS, scanMs: 10 });
  plc.load('main', program);
  plc.advance(50);
  for (let n = 1; n <= 12; n++) {
    plc.setInput('BottleAtCheck', true);
    let on = 0;
    for (let k = 0; k < 100; k++) {
      if (k === 30) plc.setInput('BottleAtCheck', false);
      plc.scan();
      if (plc.getOutput('RejectValve') === true) on++;
    }
    if (n % 3 === 0 ? on < 25 || on > 60 : on > 0) return false;
  }
  return plc.tags.num('InspectCount') === 12;
}

// ------------------------------------------------------------------ stage 4: drive

export interface DriveComm { station: number; baud: number; format: '8N1' | '8E1' | '8O1' }
export interface PlcMasterCfg { unit: number; ctrlAddr: number; refAddr: number; refRaw: number }
/** Project standard of the RS-485 line; TC1 (1) and PM1 (2) are already running on it. */
export const BUS_CONFIG = '19200 8E1';
export const COMM_FACTORY: DriveComm = { station: 1, baud: 9600, format: '8N1' };
export const COMM_REF: DriveComm = { station: 3, baud: 19200, format: '8E1' };
export const MASTER_START: PlcMasterCfg = { unit: 3, ctrlAddr: 0, refAddr: 1, refRaw: 40 };
export const MASTER_REF: PlcMasterCfg = { unit: 3, ctrlAddr: 0x2000, refAddr: 0x2001, refRaw: 4000 };
/** Speed of the local (keypad) run used while the bus is not there yet, Hz. */
export const LOCAL_HZ = 25;

export interface CommState { status: TransactionStatus | null; exception?: number | null; streak: number }

// ------------------------------------------------------------------ stage 5: network

export const PLC_FACTORY_NET = { ip: '192.168.0.10', mask: '255.255.255.0', gateway: '' };
export const PLC_REF_NET = { ip: '192.168.10.10', mask: '255.255.255.0', gateway: '192.168.10.1' };
export interface ScadaTag { ip: string; address: number }
export const SCADA_START: ScadaTag = { ip: '192.168.0.10', address: 0 };
export const SCADA_REF: ScadaTag = { ip: '192.168.10.10', address: 10 };
/** Modbus TCP map that PLC1 publishes (holding registers, protocol addresses). */
export const PLC_MAP = [
  { address: 0, tag: 'LineRun', zh: '運轉狀態（1 = 運轉）' },
  { address: 1, tag: 'SpeedHz', zh: '輸出頻率 × 100' },
  { address: 10, tag: 'InspectCount', zh: '已檢查數量' },
  { address: 11, tag: 'RejectCount', zh: '剔除數量' },
] as const;
export type SourceTag = (typeof PLC_MAP)[number]['tag'];

export interface Reading { value: number | null; good: boolean; text: string; polls: number }

// ------------------------------------------------------------------ stage 6: publishing

export const COUNT_TOPIC = 'demo/plant1/filling/line1/sorter/count';
export interface PublishCfg { tag: SourceTag; topic: string; format: 'json' | 'raw' }
export const PUBLISH_START: PublishCfg = { tag: 'LineRun', topic: 'line1/count', format: 'json' };
export const PUBLISH_REF: PublishCfg = { tag: 'InspectCount', topic: COUNT_TOPIC, format: 'json' };

// ------------------------------------------------------------------ judging and acceptance

export interface Bottle { n: number; id: number; fate: 'pushed' | 'delivered' | null }
export const shouldReject = (n: number): boolean => n % 3 === 0;
export const bottleOk = (b: Bottle): boolean => b.fate !== null && (b.fate === 'pushed') === shouldReject(b.n);

export const ACCEPT_BOTTLES = 30;
export interface AcceptanceResult {
  sortOk: boolean; bottles: number; pushed: number;
  plc: number; plcReject: number; scada: number | null; dash: number | null; commOk: boolean;
  pass: boolean; reason: string;
}
export type FaultKey = 'b3' | 'rs485' | 'scada' | 'wan';

const DT = 0.01;                      // plant step = PLC scan, s
const SCADA_MS = 500, EDGE_MS = 1000;

export class Station {
  // configuration, stage by stage
  wires: Pair[] = [];
  program: LadderProgram = startProgram();
  comm: DriveComm = { ...COMM_FACTORY };
  masterCfg: PlcMasterCfg = { ...MASTER_START };
  scadaTag: ScadaTag = { ...SCADA_START };
  publishCfg: PublishCfg = { ...PUBLISH_START };
  /** Stages that were completed for the learner because they jumped ahead. */
  readonly auto = new Set<BuildStage>();
  stage: Stage = 1;

  // field and controller
  circuit!: Circuit;
  dev!: FieldDevices;
  readonly plc = new PlcRuntime({ tags: TAGS, scanMs: 10 });
  line!: Conveyor;
  vfd!: Vfd;
  timeS = 0;
  /** Local run from the drive keypad (stage 3, before the bus exists). */
  keypadRun = false;
  private startPulse = 0;
  private stopPulse = 0;
  private solvedKey = '';

  // RS-485
  readonly bus = new RtuBus({ config: parseUartConfig(BUS_CONFIG)!, rng: createRng(7) });
  readonly drive = new VariableFrequencyDrive({ unitId: COMM_FACTORY.station, ratedCurrentA: 3.4 });
  private readonly driveNode: RtuAttachment;
  private master!: ModbusMaster;
  private nextWriteMs = 0;
  poll: CommState = { status: null, streak: 0 };
  ctrlWrite: CommState = { status: null, streak: 0 };
  refWrite: CommState = { status: null, streak: 0 };
  speedHz = 0;
  /** How long the belt has been at the 40 Hz setpoint under fieldbus control, s. */
  atSpeedS = 0;

  // network
  readonly net = new Network();
  readonly plcHost: Host; readonly scadaHost: Host; readonly edgeHost: Host; readonly brokerHost: Host;
  private tid = 1;
  private nextScadaMs = 0;
  scada: Reading = { value: null, good: false, text: '尚未讀取', polls: 0 };
  /** Distinct counts for which SCADA and PLC agreed, in a row. */
  scadaMatches: number[] = [];

  // MQTT
  readonly broker = new MqttBroker();
  private readonly edgeClient: MqttClient;
  private readonly dashClient: MqttClient;
  edge!: EdgeGateway;
  dash: Reading = { value: null, good: false, text: '尚未收到訊息', polls: 0 };
  dashMatches: number[] = [];

  bottles: Bottle[] = [];
  readonly faults: Record<FaultKey, boolean> = { b3: false, rs485: false, scada: false, wan: false };
  acceptance: { running: boolean; settleS: number; idleS: number; result: AcceptanceResult | null } = { running: false, settleS: 0, idleS: 0, result: null };

  constructor() {
    // Serial line: two devices that already work, plus the new drive with its factory settings.
    this.bus.attach(new TemperatureController({ unitId: 1, name: 'TC1' }).slave, { nodeId: 'TC1' });
    this.bus.attach(new PowerMeter({ unitId: 2, name: 'PM1' }).slave, { nodeId: 'PM1' });
    this.driveNode = this.bus.attach(this.drive.slave, { nodeId: 'VFD1' });
    this.setComm({});
    this.setMaster({});

    // Network
    const host = (id: string, name: string, ip: string, gateway: string) => this.net.addDevice(new Host({ id, name, ip, mask: '255.255.255.0', gateway }));
    this.plcHost = host('plc1', 'PLC1', PLC_FACTORY_NET.ip, '');
    this.scadaHost = host('scada1', 'SCADA1', '192.168.10.100', '192.168.10.1');
    this.edgeHost = host('edge1', 'EDGE1', '192.168.10.110', '192.168.10.1');
    this.brokerHost = host('broker1', 'BROKER1', '10.20.0.60', '10.20.0.1');
    this.net.addDevice(new Switch({ id: 'sw1', name: 'SW1', ports: 8 }));
    this.net.addDevice(new Router({ id: 'r1', name: 'R1', interfaces: [
      { name: 'ot', ip: '192.168.10.1', mask: '255.255.255.0' }, { name: 'it', ip: '10.20.0.1', mask: '255.255.255.0' },
    ] }));
    this.net.connect('sw1:1', 'plc1', { id: 'l-plc' });
    this.net.connect('sw1:2', 'scada1', { id: 'l-scada' });
    this.net.connect('sw1:3', 'edge1', { id: 'l-edge' });
    this.net.connect('sw1:8', 'r1:ot', { id: 'l-up' });
    this.net.connect('r1:it', 'broker1', { id: 'l-broker' });

    // PLC1 as Modbus TCP server
    const store = new ModbusDataStore().defineMany(PLC_MAP.map((m) => ({
      table: 'holdingRegisters' as const, address: m.address, name: m.tag, writable: false, get: () => this.plcValue(m.tag) & 0xffff,
    })));
    const server = new ModbusSlave({ unitId: 1, name: 'PLC1', store, supportedFunctions: [3] });
    this.plcHost.listen('tcp', 502, (req) => handleTcpAdu(server, req.data as number[]).response ?? undefined);

    // Broker, gateway client, dashboard client. A publish travels as a TCP request through R1.
    const edge = this.broker.connect({ clientId: 'edge1' });
    const dash = this.broker.connect({ clientId: 'dashboard' });
    if (!edge.ok || !dash.ok) throw new Error('broker refused the lesson clients');
    this.edgeClient = edge.client;
    this.dashClient = dash.client;
    this.brokerHost.listen('tcp', 1883, (req) => {
      const m = req.data as { topic: string; payload: string };
      return this.edgeClient.publish(m.topic, m.payload, { qos: 0 });
    });
    this.dashClient.subscribe(COUNT_TOPIC, 0);
    this.dashClient.onMessage((m) => this.onDashboard(m.payload));
    this.setPublish({});

    this.rebuildField();
    this.restartLine();
  }

  // ---------------------------------------------------------------- configuration

  /** Prepare the model for a stage: everything before it must work, whoever did it. */
  enter(stage: Stage): BuildStage[] {
    this.stage = stage;
    const done: BuildStage[] = [];
    // A stage that was filled in automatically is handed back in its original state.
    if (this.auto.has(stage as BuildStage)) { this.resetStage(stage as BuildStage); this.auto.delete(stage as BuildStage); }
    for (const s of [1, 3, 4, 5, 6] as BuildStage[]) {
      if (s >= stage || this.stageOk(s)) continue;
      this.applyReference(s);
      this.auto.add(s);
      done.push(s);
    }
    this.clearFaults();
    this.acceptance = { running: false, settleS: 0, idleS: 0, result: null };
    this.rebuildField();
    if (stage < 4) this.setDriveSource(false);
    this.restartLine();
    return done;
  }

  stageOk(s: BuildStage): boolean {
    switch (s) {
      case 1: return verifyWiring(this.wires);
      case 3: return verifyProgram(this.program);
      case 4: {
        const c = this.comm, m = this.masterCfg, p = this.vfd.params;
        return c.station === m.unit && c.station > 2 && `${c.baud} ${c.format}` === BUS_CONFIG
          && m.ctrlAddr === MASTER_REF.ctrlAddr && m.refAddr === MASTER_REF.refAddr && m.refRaw === MASTER_REF.refRaw
          && p.controlSource === 'fieldbus' && p.referenceSource === 'fieldbus';
      }
      // EDGE1 looks for the PLC at its planned address, so any other address would strand stage 6.
      case 5: return this.plcAtPlannedIp && this.scadaTag.address === SCADA_REF.address
        && this.readFromPlc(this.scadaHost, this.scadaTag.ip, SCADA_REF.address).value !== null
        && this.readFromPlc(this.edgeHost, PLC_REF_NET.ip, SCADA_REF.address).value !== null;
      case 6: return this.publishCfg.tag === 'InspectCount' && this.publishCfg.topic === COUNT_TOPIC && this.publishCfg.format === 'json';
    }
  }

  applyReference(s: BuildStage): void {
    if (s === 1) this.setWires(REF_WIRES);
    else if (s === 3) this.setProgram(refProgram());
    else if (s === 4) { this.setDriveSource(true); this.setComm(COMM_REF); this.setMaster(MASTER_REF); }
    else if (s === 5) { this.setPlcNet(PLC_REF_NET); this.setScada(SCADA_REF); }
    else this.setPublish(PUBLISH_REF);
  }

  resetStage(s: BuildStage): void {
    if (s === 1) this.setWires([]);
    else if (s === 3) this.setProgram(startProgram());
    else if (s === 4) { this.setDriveSource(false); this.setComm(COMM_FACTORY); this.setMaster(MASTER_START); }
    else if (s === 5) { this.setPlcNet(PLC_FACTORY_NET); this.setScada(SCADA_START); }
    else this.setPublish(PUBLISH_START);
  }

  setWires(pairs: Pair[]): void { this.wires = pairs.map(([a, b]) => [a, b]); this.rebuildField(); }

  setProgram(p: LadderProgram): void { this.program = p; this.restartLine(); }

  /** P20 / P21: both on fieldbus, or both on the keypad. Stops the drive first (stop-only parameters). */
  setDriveSource(fieldbus: boolean): void {
    if (this.vfd.params.controlSource === (fieldbus ? 'fieldbus' : 'keypad') && this.vfd.params.referenceSource === (fieldbus ? 'fieldbus' : 'keypad')) return;
    this.vfd = makeVfd(fieldbus);
  }

  setComm(c: Partial<DriveComm>): void {
    Object.assign(this.comm, c);
    this.drive.slave.unitId = this.comm.station;
    this.driveNode.config = parseUartConfig(`${this.comm.baud} ${this.comm.format}`)!;
    this.poll.streak = 0;
  }

  setMaster(c: Partial<PlcMasterCfg>): void {
    Object.assign(this.masterCfg, c);
    this.master = new ModbusMaster(this.bus, { timeoutMs: 100, retries: 0 });
    this.master.freeAtMs = this.timeS * 1000;
    this.master.addPoll({ id: 'status', unitId: this.masterCfg.unit, fc: 3, address: 0x2100, quantity: 4, intervalMs: 250 });
    this.poll = { status: null, streak: 0 };
    this.ctrlWrite = { status: null, streak: 0 };
    this.refWrite = { status: null, streak: 0 };
    this.nextWriteMs = this.timeS * 1000;
  }

  setPlcNet(c: { ip?: string; mask?: string; gateway?: string }): HostConfigIssue[] {
    const issues = this.plcHost.configure(c);
    this.net.runUntilIdle();
    this.scadaMatches = [];
    return issues;
  }

  get plcAtPlannedIp(): boolean { return this.plcHost.ip === PLC_REF_NET.ip; }

  setScada(t: Partial<ScadaTag>): void {
    Object.assign(this.scadaTag, t);
    this.scadaMatches = [];
    this.scada = { value: null, good: false, text: '等待下一次輪詢', polls: 0 };
  }

  setPublish(c: Partial<PublishCfg>): void {
    Object.assign(this.publishCfg, c);
    this.dashMatches = [];
    this.dash = { value: null, good: false, text: '尚未收到訊息', polls: 0 };
    const uplinkUp = () => this.net.link('l-broker')?.operational === true && this.edgeClient.connected;
    this.edge = new EdgeGateway({
      uplink: {
        get connected() { return uplinkUp(); },
        publish: (topic, payload) => {
          const mark = this.net.traceMark;
          const job = this.edgeHost.request(this.brokerHost.ip, 1883, { topic, payload }, { label: 'MQTT PUBLISH' });
          this.net.runUntilIdle();
          this.lastPublish = this.net.traceSince(mark);
          return job.status === 'ok' ? job.response as ReturnType<MqttClient['publish']> : { ok: false, reason: 'not-connected' };
        },
      },
      read: (tag) => {
        const m = PLC_MAP.find((x) => x.tag === tag);
        const r = m ? this.readFromPlc(this.edgeHost, PLC_REF_NET.ip, m.address) : null;
        return r?.value ?? undefined;
      },
      mappings: [{ tag: this.publishCfg.tag, topic: this.publishCfg.topic, format: this.publishCfg.format }],
      scanIntervalMs: EDGE_MS,
    });
  }

  setFault(k: FaultKey, on: boolean): void {
    this.faults[k] = on;
    if (k === 'b3') this.rebuildField();
    else if (k === 'rs485') this.driveNode.online = !on;
    else { this.net.setLinkUp(k === 'scada' ? 'l-scada' : 'l-broker', !on); this.net.runUntilIdle(); }
  }
  clearFaults(): void { for (const k of Object.keys(this.faults) as FaultKey[]) if (this.faults[k]) this.setFault(k, false); }

  // ---------------------------------------------------------------- operation

  pressStart(): void { this.startPulse = 0.2; }
  pressStop(): void { this.stopPulse = 0.2; }

  /** Empty the belt and restart the PLC: counters at zero, bottle 1 is the next one at B3. */
  restartLine(): void {
    this.vfd ??= makeVfd(false);
    this.vfd = makeVfd(this.vfd.params.controlSource === 'fieldbus', this.vfd.params.referenceSource === 'fieldbus');
    this.line = new Conveyor({
      lengthM: 2.4, metersPerRev: beltMetersPerMotorRev(0.1, 20), seed: 11,
      spawn: { type: 'random', minGapM: 0.26, maxGapM: 0.42, item: { lengthM: 0.1, kind: 'bottle', tall: true } },
      sensors: [{ id: 'B3', x: 1.3 }],
      pushers: [{ id: 'Y2', x: 1.31, widthM: 0.17, extendS: 0.2 }],
    });
    this.plc.load('main', this.program);
    this.plc.restart('cold');
    // Power cycle of the drive: the last run command written over the bus is gone too.
    this.drive.slave.store.set('holdingRegisters', 0x2000, 0);
    this.drive.slave.store.set('holdingRegisters', 0x2001, 0);
    this.keypadRun = false;
    this.startPulse = this.stopPulse = 0;
    this.bottles = [];
    this.scadaMatches = [];
    this.dashMatches = [];
    this.atSpeedS = 0;
    this.solvedKey = '';
  }

  startAcceptance(): void {
    this.restartLine();
    this.acceptance = { running: true, settleS: 0, idleS: 0, result: null };
    this.pressStart();
  }

  /** Advance the whole station by `seconds` (in 10 ms steps). */
  run(seconds: number): void { for (let k = Math.round(seconds / DT); k > 0; k--) this.tick(); }
  private rest = 0;
  /** Same for a frame time; the remainder is carried over. */
  advance(seconds: number): void {
    this.rest += seconds;
    while (this.rest >= DT) { this.rest -= DT; this.tick(); }
  }

  private tick(): void {
    this.timeS += DT;
    const ms = this.timeS * 1000;
    // 1. plant
    const d = this.drive;
    const s = this.vfd.step({
      keypadRun: this.keypadRun, keypadRef: LOCAL_HZ,
      fieldbusRun: this.stage >= 4 && d.running, fieldbusRef: d.referenceHz,
    }, DT);
    d.outputHz = s.outputHz;
    this.line.setMotorRpm(s.motorRpm);
    for (const ev of this.line.step(DT)) {
      if (ev.type === 'sensor' && ev.blocked && !this.bottles.some((b) => b.id === ev.itemId)) this.bottles.push({ n: this.bottles.length + 1, id: ev.itemId, fate: null });
      else if (ev.type === 'pushed' || ev.type === 'delivered') { const b = this.bottles.find((x) => x.id === ev.itemId); if (b) b.fate = ev.type; }
    }
    // 2. sensors → circuit → PLC → circuit → actuators
    const f = this.dev;
    this.startPulse = Math.max(0, this.startPulse - DT);
    this.stopPulse = Math.max(0, this.stopPulse - DT);
    f.b3.detecting = this.line.sensor('B3').blocked;
    f.s1.actuated = this.startPulse > 0;
    f.s2.actuated = this.stopPulse > 0;
    this.solveIfChanged();
    this.plc.setInput('BottleAtCheck', f.di.channelOn(0));
    this.plc.setInput('Start', f.di.channelOn(1));
    this.plc.setInput('Stop', f.di.channelOn(2));
    this.plc.scan();
    f.dq.setOutput(0, this.plc.getOutput('RejectValve') === true);
    f.dq.setOutput(1, this.plc.getOutput('RunLamp') === true);
    this.solveIfChanged();
    this.line.pusher('Y2').command = f.y2.energized;
    // 3. communication, slowest last
    if (this.stage >= 4) this.tickBus(ms);
    if (this.stage >= 5 && ms >= this.nextScadaMs) { this.nextScadaMs = ms + SCADA_MS; this.pollScada(); }
    if (this.stage >= 6) { this.broker.tick(ms); this.edge.tick(ms); }
    const commanded = this.vfd.params.controlSource === 'fieldbus' && this.vfd.params.referenceSource === 'fieldbus';
    this.atSpeedS = commanded && s.status === 'running' && Math.abs(s.outputHz - 40) < 0.3 && this.poll.status === 'ok' ? this.atSpeedS + DT : 0;
    if (this.acceptance.running) this.tickAcceptance();
  }

  private tickBus(ms: number): void {
    const note = (old: CommState, status: TransactionStatus, exception?: number | null): CommState => ({ status, exception, streak: status === 'ok' ? old.streak + 1 : 0 });
    // One status poll at most is due per 10 ms step (interval 250 ms, no retries).
    const st = this.master.tick(ms).length ? this.master.stats('status') : undefined;
    if (st?.lastStatus) {
      this.poll = note(this.poll, st.lastStatus, st.lastException);
      if (st.lastStatus === 'ok' && st.lastValues) this.speedHz = Number(st.lastValues[1]) / 100;
    }
    if (this.poll.status !== 'ok') this.speedHz = 0;
    if (ms < this.nextWriteMs) return;
    this.nextWriteMs = ms + 500;
    const m = this.masterCfg;
    const write = (old: CommState, address: number, value: number): CommState => {
      const t = this.master.execute(m.unit, { fc: 6, address, value }, ms).at(-1)!.result;
      return note(old, t.status, t.exceptionCode);
    };
    // Reference first, then the run command: the drive never starts with an old speed.
    this.refWrite = write(this.refWrite, m.refAddr, m.refRaw);
    this.ctrlWrite = write(this.ctrlWrite, m.ctrlAddr, this.plc.tags.bool('LineRun') ? 1 : 0);
  }

  plcValue(tag: SourceTag): number {
    if (tag === 'SpeedHz') return Math.round(this.speedHz * 100);
    return tag === 'LineRun' ? Number(this.plc.tags.bool('LineRun')) : this.plc.tags.num(tag);
  }
  get count(): number { return this.plc.tags.num('InspectCount'); }

  /** One Modbus TCP read of a holding register of the PLC, over the simulated network. */
  readFromPlc(from: Host, ip: string, address: number): { value: number | null; text: string } {
    const pdu = buildRequest({ fc: 3, address, quantity: 1 });
    const job = from.request(ip, 502, buildTcpFrame(this.tid = (this.tid % 65535) + 1, 1, pdu), { label: `Modbus FC03 @${address}`, timeoutMs: 400 });
    this.net.runUntilIdle();
    if (job.status !== 'ok') {
      const text: Record<string, string> = {
        timeout: job.stage === 'arp' ? '找不到主機：ARP 沒有人回答' : '逾時：請求送出但沒有回應', refused: '連線被拒：502 埠沒有服務',
        unreachable: '無法到達：路由器沒有通往這個網段的路由', 'no-route': '沒有路由可到這個網段',
      };
      return { value: null, text: text[job.status] ?? job.status };
    }
    const frame = parseTcpFrame(job.response as number[]);
    const parsed = frame ? parseResponse(frame.pdu) : null;
    const res = parsed?.ok ? parsed.response : null;
    if (res?.kind === 'registers') return { value: res.values[0], text: '讀取成功' };
    return { value: null, text: res?.kind === 'exception' ? describeStatus('exception', res.exceptionCode).title : '回應無法解讀' };
  }

  /** Frames of the latest SCADA poll / MQTT publish, for the network drawing. */
  lastPoll: TraceEvent[] = [];
  lastPublish: TraceEvent[] = [];

  private pollScada(): void {
    const mark = this.net.traceMark;
    const r = this.readFromPlc(this.scadaHost, this.scadaTag.ip, this.scadaTag.address);
    this.scada = { value: r.value ?? this.scada.value, good: r.value !== null, text: r.text, polls: this.scada.polls + 1 };
    this.scadaMatches = nextMatches(this.scadaMatches, r.value, this.count);
    this.lastPoll = this.net.traceSince(mark);
  }

  private onDashboard(payload: string): void {
    let value: number | null = null;
    try {
      const v = (JSON.parse(payload) as { value?: unknown } | null)?.value;
      if (typeof v === 'number') value = v;
    } catch { /* not JSON: shown as unreadable */ }
    this.dash = { value: value ?? this.dash.value, good: value !== null, text: value !== null ? '收到 JSON 訊息' : '內容沒有 value 欄位，無法解讀', polls: this.dash.polls + 1 };
    this.dashMatches = nextMatches(this.dashMatches, value, this.count);
  }

  /** Longest run of correctly handled bottles that ends at the newest decided one. */
  get sortStreak(): number {
    let n = 0;
    for (const b of this.bottles) { if (b.fate === null) break; n = bottleOk(b) ? n + 1 : 0; }
    return n;
  }
  /** Did the program count every bottle that passed B3 exactly once? (One may still be entering.) */
  get countOk(): boolean { return this.count === this.bottles.length; }

  // ---------------------------------------------------------------- acceptance

  private tickAcceptance(): void {
    const a = this.acceptance, c = this.line.counts;
    if (c.spawned >= ACCEPT_BOTTLES) this.line.spawnPaused = true;
    a.idleS = this.line.speed < 0.02 ? a.idleS + DT : 0;
    const allOut = this.line.spawnPaused && this.line.items.length === 0;
    if (allOut) a.settleS += DT;
    if (a.settleS < 3 && a.idleS < 6) return;
    a.running = false;
    const pushed = this.bottles.filter((b) => b.fate === 'pushed').length;
    const sortOk = this.bottles.length === ACCEPT_BOTTLES && this.bottles.every(bottleOk);
    const r = {
      sortOk, bottles: this.bottles.length, pushed, plc: this.count, plcReject: this.plc.tags.num('RejectCount'),
      scada: this.scada.good ? this.scada.value : null, dash: this.edgeOnline ? this.dash.value : null, commOk: this.poll.status === 'ok',
    };
    const reason = !allOut ? '輸送帶沒有動，驗收中止'
      : !sortOk ? '剔除位置不正確'
      : r.plc !== ACCEPT_BOTTLES ? 'PLC 計數與實際支數不同'
      : !r.commOk ? '變頻器通訊中斷'
      : r.scada !== r.plc ? 'SCADA1 的數量與 PLC 不同'
      : r.dash !== r.plc ? '儀表板的數量與 PLC 不同' : '';
    a.result = { ...r, reason, pass: reason === '' };
    this.pressStop();
  }
  get edgeOnline(): boolean { return this.net.link('l-broker')?.operational === true; }

  // ---------------------------------------------------------------- circuit

  private rebuildField(): void {
    const { circuit, dev } = buildCircuit(this.wires);
    this.circuit = circuit;
    this.dev = dev;
    if (this.faults.b3) for (const w of circuit.wiresAt('B3.BK')) circuit.setWireBroken(w.id, true);
    this.vfd ??= makeVfd(false);
    this.solvedKey = '';
  }
  private solveIfChanged(): void {
    const f = this.dev;
    const key = [f.b3.detecting, f.s1.actuated, f.s2.actuated, f.dq.output(0), f.dq.output(1)].join();
    if (key === this.solvedKey) return;
    this.solvedKey = key;
    this.circuit.solve();
  }
}

/** Distinct values on which a remote reading agreed with the PLC; one disagreement starts over. */
function nextMatches(list: number[], value: number | null, truth: number): number[] {
  if (value === null || value !== truth) return [];
  return value > 0 && !list.includes(value) ? [...list, value] : list;
}

function makeVfd(ctrlBus: boolean, refBus = ctrlBus): Vfd {
  return new Vfd({
    load: constantTorqueLoad(0.6, 0.03),
    params: { controlSource: ctrlBus ? 'fieldbus' : 'keypad', referenceSource: refBus ? 'fieldbus' : 'keypad', accelS: 3, decelS: 5 },
  });
}
