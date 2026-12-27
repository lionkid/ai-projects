/**
 * Lesson model for ch05-03 (DOM-free).
 *
 * The control network of the demo plant, reduced to what this lesson needs:
 *
 *   SCADA1 ─┐
 *   PLC1  ──┤ SW1          PLC1 has a native Modbus TCP server (port 502)
 *   HMI1  ──┤              HMI1 listens on nothing (a decoy: "connection refused")
 *   GW1   ──┘── RS-485 ── TC1 (unit 1) ── PM1 (unit 2) ── VFD1 (unit 3)
 *
 * Requests travel through `@/sim/net` hop by hop; GW1 hands them to a `ModbusGateway`, which is
 * the RTU master of a bit-accurate `RtuBus`. Nothing here decides an outcome by comparing
 * settings: a wrong IP address, unit id, baud rate or timeout produces its real symptom.
 */
import { Host, Network, Switch, isValidIp, type HostConfigIssue, type PingResult, type RequestJob, type TraceEvent } from '@/sim/net';
import type { Parity, UartConfig } from '@/sim/serial';
import { createRng } from '@/sim/util';
import {
  MODBUS_TCP_PORT, ModbusDataStore, ModbusGateway, ModbusMaster, ModbusSlave, ModbusTcpClient, ModbusTcpServer, PowerMeter, RtuBus,
  TemperatureController, VariableFrequencyDrive, buildRequest, buildRtuFrame, buildTcpFrame, decodeByDoc, parseResponse, parseTcpFrame, toReference,
  type GatewayResult, type ModbusTable, type RegisterDoc, type RtuAttachment, type RtuTransaction, type SimDevice, type TcpAduResult,
  type TransactionStatus,
} from '@/sim/modbus';

// ------------------------------------------------------------------ addresses and settings

export const MASK = '255.255.255.0';
/** Addresses of the demo plant (docs/curriculum/README.md). */
export const ADDR = { scada: '192.168.10.100', plc: '192.168.10.10', hmi: '192.168.10.20', gw: '192.168.10.40', router: '192.168.10.1' } as const;
/** Serial format every device on the RS-485 bus is set to: the Modbus default. */
export const BUS_CONFIG: Readonly<UartConfig> = Object.freeze({ baud: 19200, dataBits: 8, parity: 'E', stopBits: 1 });
/** Name of the gateway's serial port in routes and events. */
export const SERIAL_PORT = 'RS-485';

export interface GatewaySettings {
  ip: string;
  mask: string;
  gateway: string;
  baud: number;
  parity: Parity;
  stopBits: 1 | 2;
  /** Unit ids `unitFirst…unitLast` are forwarded to the serial port; others have no path (exception 0A). */
  unitFirst: number;
  unitLast: number;
  /** Serial response timeout per attempt, ms. */
  timeoutMs: number;
  /** Extra attempts after a failed one. */
  retries: number;
}

/** GW1 as it comes out of the box: a foreign subnet and 9600 8N1 (the trap of the curriculum). */
export const GATEWAY_FACTORY: Readonly<GatewaySettings> = Object.freeze({
  ip: '192.168.0.254', mask: MASK, gateway: '', baud: 9600, parity: 'N', stopBits: 1, unitFirst: 1, unitLast: 32, timeoutMs: 1000, retries: 2,
});
/** GW1 after commissioning. */
export const GATEWAY_READY: Readonly<GatewaySettings> = Object.freeze({
  ...GATEWAY_FACTORY, ip: ADDR.gw, gateway: ADDR.router, baud: BUS_CONFIG.baud, parity: BUS_CONFIG.parity, stopBits: BUS_CONFIG.stopBits,
});

/** Worst-case time the gateway spends on a slave that never answers, ms (without frame times). */
export function gatewayWorstCaseMs(s: Pick<GatewaySettings, 'timeoutMs' | 'retries'>): number {
  return s.timeoutMs * (1 + s.retries);
}

/**
 * Does the SCADA timeout outlast the gateway? `tight` = longer than the formula, but without a
 * comfortable margin for the frame times that the formula leaves out.
 */
export function timeoutFit(scadaTimeoutMs: number, s: Pick<GatewaySettings, 'timeoutMs' | 'retries'>): 'short' | 'tight' | 'ok' {
  const worst = gatewayWorstCaseMs(s);
  if (scadaTimeoutMs <= worst) return 'short';
  return scadaTimeoutMs < worst + 25 * (1 + s.retries) ? 'tight' : 'ok';
}

// ------------------------------------------------------------------ PLC1 as a Modbus TCP device

/** Address of the conveyor bottle counter in PLC1's holding registers (reference 40011). */
export const BOTTLE_COUNT_ADDRESS = 10;

/**
 * PLC1's Modbus TCP interface: a handful of holding registers. The line keeps running, so the
 * counters move while the learner reads them.
 */
export class LinePlc {
  readonly slave: ModbusSlave;
  readonly registers: RegisterDoc[];
  state = 1;
  speedHz = 45;
  bottleCount = 1280;
  rejectCount = 12;
  private acc = 0;

  constructor() {
    const store = new ModbusDataStore()
      .define({ table: 'holdingRegisters', address: 0, name: 'LineState', get: () => this.state })
      .define({ table: 'holdingRegisters', address: 1, name: 'ConveyorSpeed', get: () => Math.round(this.speedHz * 10) })
      .define({ table: 'holdingRegisters', address: BOTTLE_COUNT_ADDRESS, name: 'BottleCount', get: () => this.bottleCount })
      .define({ table: 'holdingRegisters', address: BOTTLE_COUNT_ADDRESS + 1, name: 'RejectCount', get: () => this.rejectCount });
    // Only holding registers are published: FC 04 is answered with exception 01.
    this.slave = new ModbusSlave({ unitId: 1, name: 'PLC1', store, supportedFunctions: [3] });
    const doc = (address: number, name: string, zh: string, extra: Partial<RegisterDoc> = {}): RegisterDoc => ({
      table: 'holdingRegisters', address, reference: toReference('holdingRegisters', address), name, zh, type: 'uint16', length: 1, access: 'R', ...extra,
    });
    this.registers = [
      doc(0, 'LineState', '產線狀態', { note: '0 = 停止、1 = 運轉、2 = 故障' }),
      doc(1, 'ConveyorSpeed', '輸送帶頻率', { scale: 0.1, unit: 'Hz' }),
      doc(BOTTLE_COUNT_ADDRESS, 'BottleCount', '輸送帶瓶數計數', { unit: '瓶' }),
      doc(BOTTLE_COUNT_ADDRESS + 1, 'RejectCount', '剔除數', { unit: '瓶' }),
    ];
  }

  /** One bottle every 1.5 s; every 17th is rejected. */
  tick(dtS: number): void {
    this.acc += dtS;
    while (this.acc >= 1.5) {
      this.acc -= 1.5;
      this.bottleCount = (this.bottleCount + 1) & 0xffff;
      if (this.bottleCount % 17 === 0) this.rejectCount = (this.rejectCount + 1) & 0xffff;
    }
  }
}

// ------------------------------------------------------------------ a Modbus TCP read through the network

export interface ReadQuery {
  /** Where the TCP connection goes (dotted quad). */
  ip: string;
  unitId: number;
  fc: 3 | 4;
  /** 0-based protocol address. */
  address: number;
  quantity: number;
  /** Client timeout, ms. Default 1000. */
  timeoutMs?: number;
}

/**
 * - `ok` / `exception`: a Modbus response came back
 * - `timeout`: the connection was there (or at least the first packet left) but no Modbus response arrived in time
 * - `refused`: the host exists but nothing listens on port 502
 * - `unreachable`: nobody answers for that address
 * - `no-route`: the address is in another subnet and SCADA1 has no gateway for it
 * - `bad-response`: something came back that is not the answer to this request
 */
export type ReadStatus = 'ok' | 'exception' | 'timeout' | 'refused' | 'unreachable' | 'no-route' | 'bad-response';

export type StationId = 'tc1' | 'pm1' | 'vfd1';

export interface ReadResult {
  query: ReadQuery;
  status: ReadStatus;
  exceptionCode?: number;
  /** Register values of an `ok` response. */
  values?: number[];
  transactionId: number;
  requestPdu: number[];
  requestAdu: number[];
  responseAdu?: number[];
  /** How long SCADA1 waited before it had the result (response, error or timeout), ms. */
  waitedMs: number;
  /** For `timeout`: how far the request got (see `RequestJob.stage`). */
  stage?: RequestJob['stage'];
  /** Which Modbus endpoint received the request, if any. */
  target: 'plc' | 'gateway' | null;
  /** Time from sending until the Modbus request reached that endpoint (ARP and TCP handshake included), ms. */
  arrivalMs?: number;
  /** What the gateway did with it (`target === 'gateway'`). */
  gateway?: GatewayResult;
  /** What PLC1's server did with it (`target === 'plc'`). */
  plc?: TcpAduResult;
  /** The serial device the unit id belongs to, when the request went through the gateway. */
  station?: StationId;
  /** Everything that happened on the network, for `NetDiagram.playTrace`. */
  trace: TraceEvent[];
  /** Network time at which the request was started, ms. */
  t0: number;
}

export interface SerialProbe {
  station: StationId;
  unitId: number;
  /** `ok` and `exception` both prove that the device understood the request. */
  status: TransactionStatus;
  alive: boolean;
  tx: RtuTransaction;
}

export interface PlantOptions {
  /** Settings GW1 starts with. Default: commissioned (`GATEWAY_READY`). */
  gateway?: GatewaySettings;
  /** Plug GW1 into this SW1 port. Default 4; `null` leaves the Ethernet cable unplugged. */
  gatewayPort?: number | null;
  /** Switch VFD1 off (its bus interface stays silent). Default: on. */
  vfdPowered?: boolean;
}

export const STATIONS: { id: StationId; name: string; unitId: number; zh: string }[] = [
  { id: 'tc1', name: 'TC1', unitId: 1, zh: '溫控器' },
  { id: 'pm1', name: 'PM1', unitId: 2, zh: '電表' },
  { id: 'vfd1', name: 'VFD1', unitId: 3, zh: '變頻器' },
];

/** Cable id of GW1's Ethernet connection. */
export const GW_LINK = 'c-gw';

export class ModbusPlant {
  readonly net = new Network();
  readonly scada: Host;
  readonly plc: Host;
  readonly hmi: Host;
  readonly gw: Host;
  readonly sw: Switch;
  readonly linePlc = new LinePlc();
  readonly plcServer: ModbusTcpServer;
  readonly devices: Record<StationId, SimDevice>;
  private readonly pm1: PowerMeter;
  readonly attachments: Record<StationId, RtuAttachment>;
  readonly bus: RtuBus;
  readonly gateway: ModbusGateway;
  settings: GatewaySettings;
  private nextTransactionId = 1;
  private hit: { who: 'plc' | 'gateway'; tMs: number; plc?: TcpAduResult; gateway?: GatewayResult } | null = null;

  constructor(opts: PlantOptions = {}) {
    const net = this.net;
    this.settings = { ...(opts.gateway ?? GATEWAY_READY) };
    const host = (id: string, ip: string): Host => net.addDevice(new Host({ id, name: id.toUpperCase(), ip, mask: MASK }));
    this.scada = host('scada1', ADDR.scada);
    this.plc = host('plc1', ADDR.plc);
    this.hmi = host('hmi1', ADDR.hmi);
    this.gw = host('gw1', this.settings.ip);
    this.sw = net.addDevice(new Switch({ id: 'sw1', name: 'SW1', ports: 5 }));
    net.connect('sw1:1', 'scada1', { id: 'c-scada' });
    net.connect('sw1:2', 'plc1', { id: 'c-plc' });
    net.connect('sw1:3', 'hmi1', { id: 'c-hmi' });

    // PLC1: a device with its own Modbus TCP interface.
    this.plcServer = new ModbusTcpServer(this.linePlc.slave);
    this.plc.listen('tcp', MODBUS_TCP_PORT, (req) => {
      const r = this.plcServer.handleTcpAdu(req.data as number[]);
      this.hit = { who: 'plc', tMs: req.tMs, plc: this.plcServer.last ?? undefined };
      if (r.response) net.schedule(r.totalMs, () => req.reply(r.response));
      return undefined;   // an ignored unit id is never answered: the client runs into its timeout
    });

    // The serial side: three devices, all at 19200 8E1, with GW1 as the RTU master.
    this.pm1 = new PowerMeter({ unitId: 2, name: 'PM1' });
    this.devices = {
      tc1: new TemperatureController({ unitId: 1, name: 'TC1', temperatureC: 58.4, setpointC: 60 }),
      pm1: this.pm1,
      vfd1: new VariableFrequencyDrive({ unitId: 3, name: 'VFD1' }),
    };
    this.bus = new RtuBus({ config: serialConfigOf(this.settings), rng: createRng(5) });
    const attach = (id: StationId): RtuAttachment => this.bus.attach(this.devices[id].slave, { nodeId: id.toUpperCase(), config: { ...BUS_CONFIG } });
    this.attachments = { tc1: attach('tc1'), pm1: attach('pm1'), vfd1: attach('vfd1') };
    this.attachments.vfd1.online = opts.vfdPowered ?? true;
    for (const d of Object.values(this.devices)) d.tick(1);

    this.gateway = new ModbusGateway({ ports: { [SERIAL_PORT]: this.bus }, routes: [], timeoutMs: 1000, retries: 0 });
    this.gw.listen('tcp', MODBUS_TCP_PORT, (req) => {
      // The serial port runs on the network's clock: a request that arrives while the port is
      // still busy with an earlier one waits its turn inside the gateway.
      const r = this.gateway.handleTcpAdu(req.data as number[], net.timeMs);
      this.hit = { who: 'gateway', tMs: req.tMs, gateway: r };
      if (r.response) net.schedule(r.totalMs, () => req.reply(r.response));
      return undefined;
    });
    this.applySerialAndModbus();
    const port = opts.gatewayPort === undefined ? 4 : opts.gatewayPort;
    if (port !== null) this.plugGateway(port);
    net.runUntilIdle();
    net.clearTrace();
  }

  /** What PM1's own front panel shows, V. */
  get meterVoltage(): number { return this.pm1.voltageV; }

  /** The switch port GW1 is plugged into, or `null`. */
  get gatewayPort(): number | null {
    const link = this.net.link(GW_LINK);
    if (!link) return null;
    return link.a.device === 'sw1' ? link.a.port : link.b.port;
  }

  /** Plug GW1's Ethernet cable into a free port of SW1. Returns false when the port is taken. */
  plugGateway(port: number): boolean {
    if (this.net.link(GW_LINK) || this.net.linkAt(`sw1:${port}`)) return false;
    this.net.connect(`sw1:${port}`, 'gw1', { id: GW_LINK });
    this.net.runUntilIdle();
    return true;
  }

  unplugGateway(): void {
    if (this.net.link(GW_LINK)) this.net.disconnect(GW_LINK);
    this.net.runUntilIdle();
  }

  /**
   * "Apply" on the gateway's configuration page. Malformed network values are rejected and leave
   * the old address in place (the issues say why); everything else takes effect.
   */
  applyGateway(next: GatewaySettings): HostConfigIssue[] {
    const issues = this.gw.configure({ ip: next.ip, mask: next.mask, gateway: next.gateway });
    const rejected = issues.some((i) => i.code.startsWith('invalid'));
    this.settings = { ...next, ...(rejected ? { ip: this.gw.ip, mask: this.gw.mask, gateway: this.gw.gateway } : {}) };
    this.applySerialAndModbus();
    this.net.runUntilIdle();
    return issues;
  }

  private applySerialAndModbus(): void {
    const s = this.settings;
    this.bus.config = serialConfigOf(s);
    this.gateway.routes = [{ unitIds: [s.unitFirst, s.unitLast], port: SERIAL_PORT }];
    this.gateway.timeoutMs = s.timeoutMs;
    this.gateway.retries = Math.max(0, Math.floor(s.retries));
  }

  setPower(station: StationId, on: boolean): void { this.attachments[station].online = on; }
  isPowered(station: StationId): boolean { return this.attachments[station].online; }

  /** Advance the processes behind the registers (PLC counters, oven, meter, drive). */
  tick(dtS: number): void {
    this.linePlc.tick(dtS);
    for (const d of Object.values(this.devices)) d.tick(dtS);
  }

  /** Let the network clock catch up with the serial port (after the gateway worked on its own). */
  private syncClock(): void {
    const behind = this.bus.nowMs - this.net.timeMs;
    if (behind > 0) { this.net.schedule(behind + 1, () => { /* just pass the time */ }); this.net.runUntilIdle(); }
  }

  /** One ping from SCADA1. */
  ping(ip: string): { result: PingResult; ok: boolean; trace: TraceEvent[]; t0: number } {
    this.syncClock();
    const mark = this.net.traceMark;
    const t0 = this.net.timeMs;
    const job = this.scada.ping(ip, { count: 1 });
    this.net.runUntilIdle();
    return { result: job.results[0], ok: job.ok, trace: this.net.traceSince(mark), t0 };
  }

  /**
   * The gateway's own serial test: ask every station for holding register 0 and see who answers.
   * An exception response counts as "alive": the device understood the frame and replied.
   */
  scanSerial(timeoutMs = 300): SerialProbe[] {
    this.syncClock();
    const pdu = buildRequest({ fc: 3, address: 0, quantity: 1 });
    const out = STATIONS.map((st) => {
      const tx = this.bus.transact(st.unitId, pdu, { timeoutMs, atMs: this.net.timeMs });
      return { station: st.id, unitId: st.unitId, status: tx.status, alive: tx.status === 'ok' || tx.status === 'exception', tx };
    });
    this.syncClock();
    return out;
  }

  /** Send one Modbus TCP read from SCADA1 and report everything that came of it. */
  read(query: ReadQuery): ReadResult {
    if (!isValidIp(query.ip)) throw new TypeError(`read: "${query.ip}" is not an IPv4 address`);
    this.syncClock();
    const net = this.net;
    const timeoutMs = query.timeoutMs ?? 1000;
    const requestPdu = buildRequest({ fc: query.fc, address: query.address, quantity: query.quantity });
    const transactionId = this.nextTransactionId;
    this.nextTransactionId = (transactionId + 1) & 0xffff || 1;
    const requestAdu = buildTcpFrame(transactionId, query.unitId, requestPdu);
    this.hit = null;
    const mark = net.traceMark;
    const t0 = net.timeMs;
    let doneAt = t0;
    const job = this.scada.request(query.ip, MODBUS_TCP_PORT, requestAdu, {
      label: `Modbus FC${String(query.fc).padStart(2, '0')}`, timeoutMs, onDone: () => { doneAt = net.timeMs; },
    });
    net.runUntilIdle();   // also lets a late answer of the gateway (after the client gave up) happen
    const hit = this.hit as ModbusPlant['hit'];
    const result: ReadResult = {
      query: { ...query, timeoutMs }, status: 'timeout', transactionId, requestPdu, requestAdu, waitedMs: Math.max(0, doneAt - t0),
      target: hit?.who ?? null, trace: net.traceSince(mark), t0,
    };
    if (hit) {
      result.arrivalMs = hit.tMs - t0;
      result.gateway = hit.gateway;
      result.plc = hit.plc;
      if (hit.who === 'gateway') result.station = STATIONS.find((s) => s.unitId === query.unitId)?.id;
    }
    if (job.status === 'ok') {
      const bytes = Array.from(job.response as ArrayLike<number>);
      result.responseAdu = bytes;
      const frame = parseTcpFrame(bytes);
      const parsed = frame && frame.protocolId === 0 && frame.lengthOk && frame.transactionId === transactionId
        ? parseResponse(frame.pdu, { fc: query.fc, address: query.address, quantity: query.quantity }) : null;
      if (!parsed || !parsed.ok) result.status = 'bad-response';
      else if (parsed.response.kind === 'exception') { result.status = 'exception'; result.exceptionCode = parsed.response.exceptionCode; }
      else if (parsed.response.kind === 'registers') { result.status = 'ok'; result.values = [...parsed.response.values]; }
      else result.status = 'bad-response';
    } else if (job.status === 'pending') {
      result.status = 'timeout';
    } else {
      result.status = job.status;
      result.stage = job.stage;
    }
    return result;
  }

  /** Register documentation of whoever answers at this endpoint / unit id (for decoding and tables). */
  docsFor(target: ReadResult['target'], station?: StationId): RegisterDoc[] {
    if (target === 'plc') return this.linePlc.registers;
    if (target === 'gateway' && station) return this.devices[station].registers;
    return [];
  }
}

export function serialConfigOf(s: Pick<GatewaySettings, 'baud' | 'parity' | 'stopBits'>): UartConfig {
  return { baud: s.baud, dataBits: 8, parity: s.parity, stopBits: s.stopBits };
}

// ------------------------------------------------------------------ decoding with the data sheet

const TABLE_OF_FC: Record<3 | 4, ModbusTable> = { 3: 'holdingRegisters', 4: 'inputRegisters' };

export interface DecodedPoint { doc: RegisterDoc; value: number | string | boolean; text: string }

/** Print a decoded value the way the device's manual would. */
export function formatDocValue(doc: RegisterDoc, v: number | string | boolean): string {
  if (typeof v === 'boolean') return v ? 'ON' : 'OFF';
  if (typeof v === 'string') return `"${v}"`;
  if (doc.type === 'bitfield') return `0x${v.toString(16).toUpperCase().padStart(4, '0')}`;
  const decimals = doc.scale && doc.scale < 1 ? Math.round(-Math.log10(doc.scale)) : String(doc.type).startsWith('float') ? 1 : 0;
  return `${v.toFixed(decimals)}${doc.unit ? ` ${doc.unit}` : ''}`;
}

/**
 * The documented points that lie completely inside a block of registers that was read.
 * A 32-bit value of which only one register was read is *not* decoded: half a float is not a number.
 */
export function decodePoints(docs: RegisterDoc[], fc: 3 | 4, address: number, values: readonly number[]): DecodedPoint[] {
  const out: DecodedPoint[] = [];
  for (const doc of docs) {
    const offset = doc.address - address;
    if (doc.table !== TABLE_OF_FC[fc] || offset < 0 || offset + doc.length > values.length) continue;
    const value = decodeByDoc(doc, values.slice(offset, offset + doc.length));
    out.push({ doc, value, text: `${doc.zh} = ${formatDocValue(doc, value)}` });
  }
  return out;
}

/** Documented points that the block only touches in part (the classic "read one register of a float32"). */
export function partialPoints(docs: RegisterDoc[], fc: 3 | 4, address: number, quantity: number): RegisterDoc[] {
  return docs.filter((doc) => {
    if (doc.table !== TABLE_OF_FC[fc]) return false;
    const overlap = Math.min(address + quantity, doc.address + doc.length) - Math.max(address, doc.address);
    return overlap > 0 && overlap < doc.length;
  });
}

/** Did this read fetch PLC1's bottle counter? (task `read-tcp`) */
export function readsBottleCount(r: ReadResult): boolean {
  if (r.status !== 'ok' || r.target !== 'plc' || r.query.fc !== 3 || !r.values) return false;
  const offset = BOTTLE_COUNT_ADDRESS - r.query.address;
  return offset >= 0 && offset < r.values.length;
}

/** The voltage of PM1 if this read fetched it through the gateway, else `null`. (task `read-via-gateway`) */
export function voltageViaGateway(r: ReadResult, plant: ModbusPlant): number | null {
  if (r.status !== 'ok' || r.target !== 'gateway' || r.station !== 'pm1' || !r.values) return null;
  const point = decodePoints(plant.devices.pm1.registers, r.query.fc, r.query.address, r.values).find((p) => p.doc.name === 'Voltage');
  return point && typeof point.value === 'number' ? point.value : null;
}

/** Was this read answered by the gateway itself with "target device failed to respond"? (task `see-0b`) */
export function isGatewayTargetFailure(r: ReadResult, station: StationId): boolean {
  return r.status === 'exception' && r.exceptionCode === 0x0b && r.target === 'gateway' && r.station === station && r.gateway?.exceptionSource === 'gateway';
}

// ------------------------------------------------------------------ step 2: the same request in two wrappers

/** The request shown in the comparison: read PM1's voltage (unit 2, FC 04, address 0, two registers). */
export const COMPARE_REQUEST = { unitId: 2, transactionId: 1, fc: 4 as const, address: 0, quantity: 2 };

export function compareFrames(): { pdu: number[]; rtu: number[]; tcp: number[] } {
  const pdu = buildRequest({ fc: COMPARE_REQUEST.fc, address: COMPARE_REQUEST.address, quantity: COMPARE_REQUEST.quantity });
  return { pdu, rtu: buildRtuFrame(COMPARE_REQUEST.unitId, pdu), tcp: buildTcpFrame(COMPARE_REQUEST.transactionId, COMPARE_REQUEST.unitId, pdu) };
}

/** Fields (keys of `describeTcpFrame` / `describeRtuFrame`) that exist in only one of the two frames. */
export const TCP_ONLY_FIELDS: readonly string[] = ['transactionId', 'protocolId', 'length'];
export const RTU_ONLY_FIELDS: readonly string[] = ['crc'];

export interface MarkJudgement {
  done: boolean;
  /** Marked fields that do have a counterpart in the other frame. */
  wrongTcp: string[];
  wrongRtu: string[];
  /** How many one-sided fields are still unmarked. */
  missing: number;
}

export function judgeMarks(tcp: ReadonlySet<string>, rtu: ReadonlySet<string>): MarkJudgement {
  const wrongTcp = [...tcp].filter((k) => !TCP_ONLY_FIELDS.includes(k));
  const wrongRtu = [...rtu].filter((k) => !RTU_ONLY_FIELDS.includes(k));
  const missing = TCP_ONLY_FIELDS.filter((k) => !tcp.has(k)).length + RTU_ONLY_FIELDS.filter((k) => !rtu.has(k)).length;
  return { done: missing === 0 && !wrongTcp.length && !wrongRtu.length, wrongTcp, wrongRtu, missing };
}

// ------------------------------------------------------------------ step 5: polling three stations through the gateway

export interface PollSettings {
  /** Response timeout of the SCADA driver, ms. */
  scadaTimeoutMs: number;
  /** Serial timeout and retries of the gateway. */
  gatewayTimeoutMs: number;
  gatewayRetries: number;
  vfdPowered: boolean;
  /** Simulated time, ms. Default 10 000. */
  durationMs?: number;
  /** Desired poll interval per station, ms. Default 500. */
  intervalMs?: number;
}

export interface PollSegment {
  station: StationId;
  /** Start and end, ms from the start of the test. */
  t0: number;
  t1: number;
  status: TransactionStatus;
  exceptionCode?: number;
}

export interface StationPollStats {
  station: StationId;
  polls: number;
  ok: number;
  /** Polls answered with exception 0B by the gateway. */
  gatewayFailures: number;
  timeouts: number;
  lastStatus: TransactionStatus | null;
  lastException: number | null;
  /** Times at which fresh data arrived, ms. */
  updates: number[];
  /** Longest time without fresh data inside the test window, ms (the whole window when there was none). */
  maxGapMs: number;
  /** Typical time between two updates, ms (`null` with fewer than two). */
  meanGapMs: number | null;
}

/**
 * - `ok`: the healthy stations keep updating in time and SCADA is told 0B for the dead one
 * - `vfd-online`: nothing is offline, so there is nothing to tune
 * - `healthy-timeouts`: SCADA gave up on stations that are fine (its requests queue up inside the gateway)
 * - `no-0b`: the healthy stations are fine, but SCADA only sees a timeout for the dead one
 * - `too-slow`: everything is consistent, but the dead station costs too much time per round
 */
export type PollVerdict = 'ok' | 'vfd-online' | 'healthy-timeouts' | 'no-0b' | 'too-slow';

export interface PollingResult {
  settings: Required<PollSettings>;
  stations: Record<StationId, StationPollStats>;
  /** What SCADA1 was waiting for, and what the gateway did on the serial line, as time segments. */
  scada: PollSegment[];
  serial: PollSegment[];
  verdict: PollVerdict;
  /** Longest update gap of the two healthy stations, ms. */
  healthyMaxGapMs: number;
}

/** Update period the HMI needs from the stations that are alive, ms. */
export const UPDATE_LIMIT_MS = 1000;

/** What SCADA1 reads from each station, in polling order. */
export const POLL_ITEMS: { station: StationId; unitId: number; fc: 3 | 4; address: number; quantity: number }[] = [
  { station: 'tc1', unitId: 1, fc: 4, address: 0, quantity: 3 },
  { station: 'pm1', unitId: 2, fc: 4, address: 0, quantity: 6 },
  { station: 'vfd1', unitId: 3, fc: 3, address: 0x2100, quantity: 4 },
];

/**
 * SCADA1 polls TC1, PM1 and VFD1 in turn through the gateway for `durationMs` (one request at a
 * time, no retries of its own). A fresh installation is built for every run, so the result
 * depends on the settings only.
 */
export function simulatePolling(input: PollSettings): PollingResult {
  const settings: Required<PollSettings> = { durationMs: 10000, intervalMs: 500, ...input };
  const bus = new RtuBus({ config: { ...BUS_CONFIG }, rng: createRng(5) });
  const devices: Record<StationId, SimDevice> = {
    tc1: new TemperatureController({ unitId: 1 }), pm1: new PowerMeter({ unitId: 2 }), vfd1: new VariableFrequencyDrive({ unitId: 3 }),
  };
  for (const st of STATIONS) {
    const att = bus.attach(devices[st.id].slave, { nodeId: st.name, config: { ...BUS_CONFIG } });
    if (st.id === 'vfd1') att.online = settings.vfdPowered;
  }
  const gateway = new ModbusGateway({
    ports: { [SERIAL_PORT]: bus }, routes: [{ unitIds: [1, 32], port: SERIAL_PORT }],
    timeoutMs: settings.gatewayTimeoutMs, retries: settings.gatewayRetries,
  });
  const stationOf = (unitId: number): StationId => STATIONS.find((s) => s.unitId === unitId)?.id ?? 'vfd1';
  const serial: PollSegment[] = [];
  // Record every serial attempt the gateway makes, whether or not SCADA is still waiting for it.
  const client = new ModbusTcpClient({
    get nowMs() { return gateway.nowMs; },
    handleTcpAdu: (adu: number[], atMs?: number) => {
      const r = gateway.handleTcpAdu(adu, atMs);
      for (const tx of r.attempts) serial.push({ station: stationOf(tx.unitId), t0: tx.startMs, t1: tx.startMs + tx.totalMs, status: tx.status, exceptionCode: tx.exceptionCode });
      return r;
    },
  });
  const master = new ModbusMaster(client, { timeoutMs: settings.scadaTimeoutMs, retries: 0 });
  for (const it of POLL_ITEMS) master.addPoll({ id: it.station, unitId: it.unitId, fc: it.fc, address: it.address, quantity: it.quantity, intervalMs: settings.intervalMs });

  const scada: PollSegment[] = [];
  const stations = {} as Record<StationId, StationPollStats>;
  for (const st of STATIONS) {
    stations[st.id] = { station: st.id, polls: 0, ok: 0, gatewayFailures: 0, timeouts: 0, lastStatus: null, lastException: null, updates: [], maxGapMs: settings.durationMs, meanGapMs: null };
  }
  for (const tx of master.tick(settings.durationMs)) {
    const id = tx.itemId as StationId;
    const r = tx.result;
    const s = stations[id];
    scada.push({ station: id, t0: r.startMs, t1: r.startMs + r.totalMs, status: r.status, exceptionCode: r.exceptionCode });
    s.polls++;
    s.lastStatus = r.status;
    s.lastException = r.status === 'exception' ? r.exceptionCode ?? null : null;
    if (r.status === 'ok') { s.ok++; s.updates.push(r.startMs + r.totalMs); }
    else if (r.status === 'exception' && r.exceptionCode === 0x0b) s.gatewayFailures++;
    else if (r.status === 'timeout') s.timeouts++;
  }
  for (const s of Object.values(stations)) {
    const inWindow = s.updates.filter((t) => t <= settings.durationMs);
    const marks = [0, ...inWindow, settings.durationMs];
    s.maxGapMs = Math.max(...marks.slice(1).map((t, i) => t - marks[i]));
    s.meanGapMs = inWindow.length >= 2 ? (inWindow[inWindow.length - 1] - inWindow[0]) / (inWindow.length - 1) : null;
  }
  const healthy = [stations.tc1, stations.pm1];
  const healthyMaxGapMs = Math.max(...healthy.map((s) => s.maxGapMs));
  const vfd = stations.vfd1;
  let verdict: PollVerdict;
  if (settings.vfdPowered) verdict = 'vfd-online';
  else if (healthy.some((s) => s.timeouts > 0 || s.ok < s.polls)) verdict = 'healthy-timeouts';
  else if (vfd.polls === 0 || vfd.gatewayFailures < vfd.polls) verdict = 'no-0b';
  else if (healthyMaxGapMs >= UPDATE_LIMIT_MS) verdict = 'too-slow';
  else verdict = 'ok';
  return { settings, stations, scada, serial, verdict, healthyMaxGapMs };
}
