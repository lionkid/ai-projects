/**
 * The model behind the troubleshooting lab: one RS-485 segment with the gateway GW1 as Modbus
 * RTU master, the three devices of Line 1 (TC1, PM1, VFD1) and — in one scenario — a newly
 * installed second temperature controller TC2.
 *
 * Nothing here decides a symptom. A fault is injected into the INSTALLATION (a slave address, a
 * UART setting, a terminator switch, a swapped pair, the master's poll list); the symptom is
 * whatever `RtuBus` then produces when the master really sends its requests. The learner repairs
 * the installation through the same setters the scene's settings panels call.
 *
 * A repair counts when `ROUNDS_TO_PASS` consecutive poll rounds are valid: every poll item is
 * answered correctly by the device it is meant for, the value read equals what that device
 * shows on its own display, and the line check (`analyzeSegment`) reports nothing.
 */
import { createRng } from '@/sim/util';
import {
  analyzeSegment, daisyChain, parseUartConfig, rs485Node,
  type Rs485Node, type Rs485Segment, type SegmentAnalysis, type UartConfig,
} from '@/sim/serial';
import {
  PowerMeter, RtuBus, TemperatureController, VariableFrequencyDrive, buildRequest, decodeRegisters,
  type ModbusTable, type RtuAttachment, type RtuTransaction, type SimDevice, type TransactionStatus,
} from '@/sim/modbus';

export type NodeId = 'GW1' | 'TC1' | 'TC2' | 'PM1' | 'VFD1';

/** Consecutive valid poll rounds that prove a repair. */
export const ROUNDS_TO_PASS = 5;
/** Response timeout of the master, ms (a common default of master tools). */
export const TIMEOUT_MS = 1000;
/** Pause of the master between two poll requests, ms (typical; lets a jammed bus settle). */
export const POLL_GAP_MS = 50;
/** Cable length of the segment, m. */
export const CABLE_M = 120;
/** The serial settings the bus is specified for (the Modbus default). */
export const BUS_UART = '19200 8E1';

export interface LabNode {
  id: NodeId;
  /** zh-TW device class shown in the diagram. */
  zh: string;
  master: boolean;
  device?: SimDevice;
  attachment?: RtuAttachment;
}

/** How the HMI decodes the first register(s) of an answer into the value it displays. */
export interface TagDef {
  zh: string;
  table: ModbusTable;
  /** Protocol address of the point in the device, per its manual. */
  address: number;
  type: 'int16' | 'uint16' | 'float32';
  scale: number;
  unit: string;
  digits: number;
}

/** One entry of the master's poll list. The request part is editable (it may be the fault). */
export interface LabPoll {
  id: string;
  /** The device this entry is meant to read. */
  nodeId: NodeId;
  name: string;
  unitId: number;
  fc: 1 | 2 | 3 | 4;
  address: number;
  quantity: number;
  tag: TagDef;
}

export type PollProblem = 'none' | 'comm' | 'exception' | 'wrong-device' | 'wrong-value';

export interface PollOutcome {
  pollId: string;
  tx: RtuTransaction;
  status: TransactionStatus;
  exceptionCode?: number;
  /** The value the HMI would display, or `null` when the answer gives none. */
  reading: number | null;
  /** What the intended device shows on its own display at the same moment. */
  truth: number;
  /** Slaves that transmitted an answer to this request. */
  responders: NodeId[];
  /** Answered correctly, by the intended device, with the intended value. */
  valid: boolean;
  problem: PollProblem;
}

export interface PollCounters {
  polls: number;
  ok: number;
  timeouts: number;
  crcErrors: number;
  frameErrors: number;
  exceptions: number;
  /** Answers that were fine at protocol level but came from the wrong device or the wrong register. */
  wrong: number;
  last: PollOutcome | null;
}

export interface RoundResult {
  /** 1-based number of the round since the lab was built. */
  index: number;
  outcomes: PollOutcome[];
  /** The line check reported nothing. */
  lineOk: boolean;
  valid: boolean;
  /** Consecutive valid rounds including this one. */
  streak: number;
}

export interface NodeSettings {
  /** Slave address; `null` for the master. */
  unitId: number | null;
  serial: UartConfig;
  termination: boolean;
  bias: boolean;
  swapped: boolean;
  powered: boolean;
}

export type FaultId =
  | 'slave-id' | 'serial-format' | 'termination' | 'duplicate-id' | 'address'
  | 'polarity' | 'power' | 'parity' | 'bias' | 'function' | 'master-polarity';

/** One visible action of the model repair. */
export interface FixStep {
  /** The device panel (or poll entry) a technician would open for it. */
  node?: NodeId;
  poll?: string;
  /** zh-TW: what is done and why. */
  text: string;
  apply(lab: ModbusLab): void;
}

export interface FaultDef {
  id: FaultId;
  /** zh-TW one-line cause, revealed once the fault is repaired. */
  cause: string;
  /** Seed of the bus noise source: fixes what the first rounds of an intermittent fault look like. */
  seed: number;
  inject(lab: ModbusLab): void;
  fix: FixStep[];
}

const uart = (text: string): UartConfig => parseUartConfig(text)!;

const TC_TAG: TagDef = { zh: '現在溫度', table: 'inputRegisters', address: 0, type: 'int16', scale: 0.1, unit: '°C', digits: 1 };

export class ModbusLab {
  readonly faultId: FaultId | null;
  readonly nodes: LabNode[];
  readonly polls: LabPoll[];
  readonly bus: RtuBus;
  /** Consecutive valid rounds since the last change of the installation. */
  streak = 0;
  /** Completed rounds since the lab was built. */
  rounds = 0;
  private readonly counters = new Map<string, PollCounters>();
  private cursor = 0;
  private current: PollOutcome[] = [];
  private dirty = false;

  constructor(faultId: FaultId | null = null) {
    this.faultId = faultId;
    const fault = faultId ? FAULTS[faultId] : null;
    const tc1 = new TemperatureController({ unitId: 1 });
    const pm1 = new PowerMeter({ unitId: 2 });
    const vfd1 = new VariableFrequencyDrive({ unitId: 3 });
    // The conveyor is in production: run command and a 45 Hz reference, already at speed.
    vfd1.slave.store.set('holdingRegisters', 0x2000, 1);
    vfd1.slave.store.set('holdingRegisters', 0x2001, 4500);
    vfd1.tick(10);

    let segment: Rs485Segment = daisyChain(['GW1', 'TC1', 'PM1', 'VFD1'], { lengthM: CABLE_M, baud: 19200 });
    this.nodes = [
      { id: 'GW1', zh: '閘道器（主站）', master: true },
      { id: 'TC1', zh: '溫控器', master: false, device: tc1 },
      { id: 'PM1', zh: '電表', master: false, device: pm1 },
      { id: 'VFD1', zh: '變頻器', master: false, device: vfd1 },
    ];
    this.polls = [
      { id: 'tc1', nodeId: 'TC1', name: 'TC1 現在溫度', unitId: 1, fc: 4, address: 0, quantity: 3, tag: TC_TAG },
      { id: 'pm1', nodeId: 'PM1', name: 'PM1 電壓', unitId: 2, fc: 4, address: 0, quantity: 2, tag: { zh: '電壓', table: 'inputRegisters', address: 0, type: 'float32', scale: 1, unit: 'V', digits: 1 } },
      { id: 'vfd1', nodeId: 'VFD1', name: 'VFD1 輸出頻率', unitId: 3, fc: 3, address: 0x2101, quantity: 2, tag: { zh: '輸出頻率', table: 'holdingRegisters', address: 0x2101, type: 'uint16', scale: 0.01, unit: 'Hz', digits: 2 } },
    ];
    if (faultId === 'duplicate-id') {
      // A second controller was added between TC1 and PM1 (the two ends of the cable stay where they were).
      // It still has the factory address 1; the poll list already asks for its planned address 4.
      const tc2 = new TemperatureController({ unitId: 1, ambientC: 22, setpointC: 40 });
      this.nodes.splice(2, 0, { id: 'TC2', zh: '溫控器（新裝）', master: false, device: tc2 });
      segment = { ...segment, nodes: [...segment.nodes.slice(0, 2), rs485Node('TC2', 60), ...segment.nodes.slice(2)] };
      this.polls.push({ id: 'tc2', nodeId: 'TC2', name: 'TC2 現在溫度', unitId: 4, fc: 4, address: 0, quantity: 3, tag: TC_TAG });
    }
    this.bus = new RtuBus({ config: uart(BUS_UART), segment, masterNodeId: 'GW1', rng: createRng(fault?.seed ?? 7) });
    for (const n of this.nodes) if (n.device) n.attachment = this.bus.attach(n.device.slave, { nodeId: n.id });
    for (const p of this.polls) this.counters.set(p.id, emptyCounters());
    fault?.inject(this);
    this.dirty = false;
  }

  // ------------------------------------------------------------------ installation

  get segment(): Rs485Segment { return this.bus.segment!; }

  node(id: NodeId): LabNode {
    const n = this.nodes.find((x) => x.id === id);
    if (!n) throw new Error(`no node ${id}`);
    return n;
  }

  has(id: NodeId): boolean { return this.nodes.some((n) => n.id === id); }

  position(id: NodeId): number { return this.segment.nodes.find((n) => n.id === id)?.positionM ?? 0; }

  settings(id: NodeId): NodeSettings {
    const n = this.node(id);
    const seg = this.segment.nodes.find((x) => x.id === id)!;
    return {
      unitId: n.device ? n.device.slave.unitId : null,
      serial: { ...(n.attachment ? n.attachment.config : this.bus.config) },
      termination: seg.termination, bias: seg.bias, swapped: seg.swapped, powered: seg.powered,
    };
  }

  setUnitId(id: NodeId, unitId: number): void {
    const d = this.node(id).device;
    if (!d) return;
    d.slave.unitId = unitId;
    this.changed();
  }

  setSerial(id: NodeId, patch: Partial<UartConfig>): void {
    const n = this.node(id);
    if (n.attachment) n.attachment.config = { ...n.attachment.config, ...patch };
    else {
      this.bus.config = { ...this.bus.config, ...patch };
      this.bus.segment = { ...this.segment, baud: this.bus.config.baud };
    }
    this.changed();
  }

  setTermination(id: NodeId, on: boolean): void { this.patchNode(id, { termination: on }); }
  setBias(id: NodeId, on: boolean): void { this.patchNode(id, { bias: on }); }
  setSwapped(id: NodeId, on: boolean): void { this.patchNode(id, { swapped: on }); }

  setPowered(id: NodeId, on: boolean): void {
    const n = this.node(id);
    if (n.attachment) n.attachment.online = on;
    this.patchNode(id, { powered: on });
  }

  /** Edit the request of a poll entry (unit address, function, start address, quantity). */
  setPoll(pollId: string, patch: Partial<Pick<LabPoll, 'unitId' | 'fc' | 'address' | 'quantity'>>): void {
    const p = this.poll(pollId);
    Object.assign(p, patch);
    this.changed();
  }

  poll(pollId: string): LabPoll {
    const p = this.polls.find((x) => x.id === pollId);
    if (!p) throw new Error(`no poll ${pollId}`);
    return p;
  }

  private patchNode(id: NodeId, patch: Partial<Rs485Node>): void {
    this.bus.segment = { ...this.segment, nodes: this.segment.nodes.map((n) => (n.id === id ? { ...n, ...patch } : n)) };
    this.changed();
  }

  /** The installation changed: earlier successes prove nothing about the new state. */
  private changed(): void {
    this.streak = 0;
    this.cursor = 0;
    this.current = [];
    this.dirty = true;
    this.bus.flush();
  }

  // ------------------------------------------------------------------ line check

  /** What a technician finds by inspecting and measuring the cable. */
  analysis(): SegmentAnalysis { return analyzeSegment(this.segment); }

  // ------------------------------------------------------------------ communication

  stats(pollId: string): PollCounters { return this.counters.get(pollId)!; }

  /** True while the statistics still describe an installation that has been changed since. */
  get statsStale(): boolean { return this.dirty; }

  get solved(): boolean { return this.streak >= ROUNDS_TO_PASS; }

  /** The value the intended device shows on its own display. */
  truth(poll: LabPoll): number { return decodeTag(poll.tag, this.truthRaw(poll)); }

  /** Send the request of one poll entry once, outside the poll cycle (not counted). */
  sendOnce(pollId: string): PollOutcome { return this.transact(this.poll(pollId)); }

  /** Perform the next transaction of the poll cycle. `round` is set when it completed a round. */
  pollNext(): { outcome: PollOutcome; round?: RoundResult } {
    if (this.cursor === 0) {
      // The statistics restart after a change, and the processes move on one second per round.
      if (this.dirty) { for (const p of this.polls) this.counters.set(p.id, emptyCounters()); this.dirty = false; }
      for (const n of this.nodes) n.device?.tick(1);
      this.current = [];
    }
    const poll = this.polls[this.cursor];
    const outcome = this.transact(poll);
    const c = this.counters.get(poll.id)!;
    c.polls++;
    if (outcome.status === 'ok') { c.ok++; if (!outcome.valid) c.wrong++; }
    else if (outcome.status === 'timeout') c.timeouts++;
    else if (outcome.status === 'crc-error') c.crcErrors++;
    else if (outcome.status === 'frame-error') c.frameErrors++;
    else if (outcome.status === 'exception') c.exceptions++;
    c.last = outcome;
    this.current.push(outcome);
    this.cursor++;
    if (this.cursor < this.polls.length) return { outcome };
    this.cursor = 0;
    const lineOk = this.analysis().issues.length === 0;
    const valid = lineOk && this.current.every((o) => o.valid);
    this.streak = valid ? this.streak + 1 : 0;
    this.rounds++;
    return { outcome, round: { index: this.rounds, outcomes: this.current, lineOk, valid, streak: this.streak } };
  }

  /** Run complete poll rounds at once (no animation). */
  runRounds(n: number): RoundResult[] {
    const out: RoundResult[] = [];
    while (out.length < n) { const r = this.pollNext().round; if (r) out.push(r); }
    return out;
  }

  private truthRaw(poll: LabPoll): number[] {
    const store = this.node(poll.nodeId).device!.slave.store;
    return Array.from({ length: tagLength(poll.tag) }, (_, i) => store.get(poll.tag.table, poll.tag.address + i));
  }

  private transact(poll: LabPoll): PollOutcome {
    const pdu = buildRequest({ fc: poll.fc, address: poll.address, quantity: poll.quantity });
    const tx = this.bus.transact(poll.unitId, pdu, { timeoutMs: TIMEOUT_MS, atMs: this.bus.nowMs + POLL_GAP_MS });
    const len = tagLength(poll.tag);
    const parsed = tx.status === 'ok' ? tx.response?.parsed : undefined;
    let raw: number[] | null = null;
    if (parsed?.kind === 'registers') raw = parsed.values.slice(0, len);
    else if (parsed?.kind === 'bits') raw = parsed.values.slice(0, len).map((b) => (b ? 1 : 0));
    if (raw && raw.length < len) raw = null;
    const truthRaw = this.truthRaw(poll);
    const responders = tx.slaves.filter((s) => s.response !== undefined).map((s) => s.nodeId as NodeId);
    const rightDevice = responders.length === 1 && responders[0] === poll.nodeId;
    const rightValue = raw !== null && raw.every((v, i) => v === truthRaw[i]);
    const problem: PollProblem = tx.status === 'exception' ? 'exception'
      : tx.status !== 'ok' ? 'comm'
        : !rightDevice ? 'wrong-device'
          : !rightValue ? 'wrong-value' : 'none';
    return {
      pollId: poll.id, tx, status: tx.status, exceptionCode: tx.exceptionCode,
      reading: raw ? decodeTag(poll.tag, raw) : null, truth: decodeTag(poll.tag, truthRaw),
      responders, valid: problem === 'none', problem,
    };
  }
}

function emptyCounters(): PollCounters {
  return { polls: 0, ok: 0, timeouts: 0, crcErrors: 0, frameErrors: 0, exceptions: 0, wrong: 0, last: null };
}

/** Registers a tag occupies. */
export function tagLength(tag: TagDef): number { return tag.type === 'float32' ? 2 : 1; }

/** Raw registers → displayed value. 32-bit values use the word order of the power meter (CDAB). */
export function decodeTag(tag: TagDef, raw: ArrayLike<number>): number {
  return (decodeRegisters(raw, tag.type, 'CDAB') as number) * tag.scale;
}

export function formatReading(tag: TagDef, value: number | null): string {
  return value === null || !Number.isFinite(value) ? '----' : `${value.toFixed(tag.digits)} ${tag.unit}`;
}

/**
 * Wording of the course for toolkit texts: a slave is identified by its 「站號」, so that 「位址」
 * always means a register address, and numbers such as 30001 are 「參考編號」.
 */
export function courseWording(text: string): string {
  return text
    .replaceAll('參照編號', '參考編號')
    .replace(/位址 (\d+) 的從站/g, '站號 $1 的從站')
    .replaceAll('從站位址', '站號')
    .replaceAll('位址相符', '站號相符')
    .replaceAll('位址不是自己', '站號不是自己')
    .replaceAll('自己的位址', '自己的站號')
    .replaceAll('這個位址？', '這個站號？')
    .replaceAll('同一個位址', '同一個站號')
    .replace(/位址、功能碼(與 CRC|和請求)/g, '站號、功能碼$1');
}

/** {@link courseWording} applied to the labels and notes of described frame fields. */
export function courseFields<T extends { label: string; note: string }>(fields: T[]): T[] {
  return fields.map((f) => ({ ...f, label: courseWording(f.label), note: courseWording(f.note) }));
}

// ---------------------------------------------------------------------- faults

/**
 * Every fault of the lab: how it is injected into the installation and the model repair.
 * The first five are the lesson's cases A–E; the rest feed the optional random case F.
 */
export const FAULTS: Record<FaultId, FaultDef> = {
  'slave-id': {
    id: 'slave-id', seed: 7,
    cause: 'VFD1 的站號被設成 13，主站問的是站號 3，沒有任何一台認領這個請求。',
    inject: (lab) => lab.setUnitId('VFD1', 13),
    fix: [{ node: 'VFD1', text: 'VFD1 的面板上站號是 13，主站問的是 3 → 把站號改回 3。', apply: (lab) => lab.setUnitId('VFD1', 3) }],
  },
  'serial-format': {
    id: 'serial-format', seed: 7,
    cause: 'PM1 還是出廠值 9600 8N1，匯流排是 19200 8E1：它把請求看成亂碼，所以不回應。',
    inject: (lab) => lab.setSerial('PM1', uart('9600 8N1')),
    fix: [{ node: 'PM1', text: 'PM1 還是出廠值 9600 8N1 → 改成和匯流排一樣的 19200 8E1（鮑率與同位元都要改）。', apply: (lab) => lab.setSerial('PM1', uart(BUS_UART)) }],
  },
  termination: {
    id: 'termination', seed: 4,
    cause: '四台設備的終端電阻開關全都打開了：振幅變小、閒置差動電壓掉到 200 mV 以下，偶爾多出雜訊字元。',
    inject: (lab) => { for (const n of lab.nodes) lab.setTermination(n.id, true); },
    fix: [
      { node: 'TC1', text: 'TC1 在匯流排中間，不該有終端電阻 → 關掉它的終端開關。', apply: (lab) => lab.setTermination('TC1', false) },
      { node: 'PM1', text: 'PM1 也在中間 → 關掉。只留兩端（GW1、VFD1）各一顆 120 Ω。', apply: (lab) => lab.setTermination('PM1', false) },
    ],
  },
  'duplicate-id': {
    id: 'duplicate-id', seed: 7,
    cause: '新裝的 TC2 還是出廠站號 1，和 TC1 重複：問站號 1 時兩台同時回答，訊框撞在一起。',
    inject: () => { /* TC2 is built with its factory address 1 (see the constructor) */ },
    fix: [{ node: 'TC2', text: 'TC2 還是出廠站號 1，和 TC1 重複 → 改成規劃的站號 4。', apply: (lab) => lab.setUnitId('TC2', 4) }],
  },
  address: {
    id: 'address', seed: 7,
    cause: 'TC1 的輪詢把手冊的參考編號 30001 當成位址 1：讀 1–3 會碰到不存在的位址 3，從站回例外碼 02。',
    inject: (lab) => lab.setPoll('tc1', { address: 1 }),
    fix: [{ poll: 'tc1', text: '手冊的 30001 是參考編號，協定位址要減 1 → 把起始位址由 1 改成 0。', apply: (lab) => lab.setPoll('tc1', { address: 0 }) }],
  },
  polarity: {
    id: 'polarity', seed: 7,
    cause: 'PM1 的 A／B 兩條線接反了：它收到的每個位元都是反的。',
    inject: (lab) => lab.setSwapped('PM1', true),
    fix: [{ node: 'PM1', text: 'PM1 的 A／B 接反 → 把兩條線對調回來。', apply: (lab) => lab.setSwapped('PM1', false) }],
  },
  power: {
    id: 'power', seed: 7,
    cause: 'TC1 沒有上電。',
    inject: (lab) => lab.setPowered('TC1', false),
    fix: [{ node: 'TC1', text: 'TC1 的電源沒開 → 送電。', apply: (lab) => lab.setPowered('TC1', true) }],
  },
  parity: {
    id: 'parity', seed: 7,
    cause: 'VFD1 的資料格式是 8N1（鮑率對、同位元不對）：它把同位元當成停止位元，同位元為 0 的字元就變成框架錯誤，整個訊框被丟棄。',
    inject: (lab) => lab.setSerial('VFD1', uart('19200 8N1')),
    fix: [{ node: 'VFD1', text: 'VFD1 的格式是 8N1，匯流排是 8E1 → 改成 8E1。', apply: (lab) => lab.setSerial('VFD1', uart(BUS_UART)) }],
  },
  bias: {
    id: 'bias', seed: 3,
    cause: '主站 GW1 的偏壓電阻被關掉了：沒有人發送時線路浮接，雜訊被當成字元。',
    inject: (lab) => lab.setBias('GW1', false),
    fix: [{ node: 'GW1', text: '閒置差動電壓是 0 V → 打開 GW1 的偏壓電阻。', apply: (lab) => lab.setBias('GW1', true) }],
  },
  function: {
    id: 'function', seed: 7,
    cause: 'VFD1 的輪詢用了 FC 04，但這台變頻器只有保持暫存器（FC 03）：從站回例外碼 01。',
    inject: (lab) => lab.setPoll('vfd1', { fc: 4 }),
    fix: [{ poll: 'vfd1', text: '例外碼 01 = 不支援的功能碼。手冊上輸出頻率在保持暫存器 → 功能碼改成 03。', apply: (lab) => lab.setPoll('vfd1', { fc: 3 }) }],
  },
  'master-polarity': {
    id: 'master-polarity', seed: 7,
    cause: '主站 GW1 這一端的 A／B 接反了：每一台從站看到的都是反相的訊號。',
    inject: (lab) => lab.setSwapped('GW1', true),
    fix: [{ node: 'GW1', text: '全部逾時、而且每台設備的設定都對 → 問題在共用的那一端：把 GW1 的 A／B 對調回來。', apply: (lab) => lab.setSwapped('GW1', false) }],
  },
};

/** Faults of the optional case F (the ones cases A–E do not cover, plus one repeat on another device). */
export const RANDOM_FAULTS: FaultId[] = ['polarity', 'power', 'parity', 'bias', 'function', 'master-polarity'];
