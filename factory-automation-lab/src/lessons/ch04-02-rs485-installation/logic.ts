/**
 * DOM-free model of the RS-485 installation lesson: the wiring check of the daisy-chain task,
 * the four bus scenarios (polarity, termination, bias, distance) and a poller that runs real
 * Modbus RTU transactions over the simulated segment. Electrical results come from
 * `@/sim/serial`, communication results from `@/sim/modbus`.
 */
import { analyzeSegment, daisyChain, RS485, type Rs485Issue, type Rs485Segment, type SegmentAnalysis, type UartConfig } from '@/sim/serial';
import { buildRequest, PowerMeter, RtuBus, TemperatureController, VariableFrequencyDrive, type TransactionStatus } from '@/sim/modbus';
import { createRng } from '@/sim/util';

export const NODE_IDS = ['GW1', 'TC1', 'PM1', 'VFD1'] as const;
export type NodeId = typeof NODE_IDS[number];

export const NODE_INFO: Record<NodeId, { name: string; role: string; unitId: number | null }> = {
  GW1: { name: '閘道器', role: '主站', unitId: null },
  TC1: { name: '溫控器', role: '從站 1', unitId: 1 },
  PM1: { name: '電表', role: '從站 2', unitId: 2 },
  VFD1: { name: '變頻器', role: '從站 3', unitId: 3 },
};
export const SLAVE_IDS: readonly NodeId[] = ['TC1', 'PM1', 'VFD1'];

// ------------------------------------------------------------------ daisy-chain wiring task

export const NETS = ['A', 'B', 'GND'] as const;
export type Net = typeof NETS[number];
export interface WireLike { a: string; b: string }

export interface NetReport {
  /** The net is one line through all devices: no branch, no ring, nobody left out. */
  ok: boolean;
  wires: number;
  /** What is wrong, in the learner's language; null when ok or nothing is wired yet. */
  problem: string | null;
  /** Device pairs joined by this conductor, each as `X|Y` in sorted order. */
  links: string[];
}

export interface ChainReport {
  nets: Record<Net, NetReport>;
  /** Wires that join terminals with different names (A to B, B to GND …). */
  mixed: WireLike[];
  /** All three conductors run between the same devices (they are one cable). */
  samePath: boolean;
  ok: boolean;
}

const splitRef = (ref: string): [string, string] => {
  const i = ref.lastIndexOf('.');
  return [ref.slice(0, i), ref.slice(i + 1)];
};

function checkNet(net: Net, wires: readonly WireLike[], devices: readonly string[]): NetReport {
  const links = new Set<string>();
  const degree = new Map<string, number>(devices.map((d) => [d, 0]));
  const next = new Map<string, string[]>(devices.map((d) => [d, []]));
  let count = 0;
  for (const w of wires) {
    const [da, ta] = splitRef(w.a);
    const [db, tb] = splitRef(w.b);
    if (ta !== net || tb !== net || da === db) continue;
    count++;
    const key = [da, db].sort().join('|');
    if (links.has(key)) continue; // a doubled wire adds nothing
    links.add(key);
    degree.set(da, (degree.get(da) ?? 0) + 1);
    degree.set(db, (degree.get(db) ?? 0) + 1);
    next.get(da)?.push(db);
    next.get(db)?.push(da);
  }
  const report = (ok: boolean, problem: string | null): NetReport => ({ ok, wires: count, problem, links: [...links].sort() });
  if (!count) return report(false, null);
  const branch = devices.find((d) => (degree.get(d) ?? 0) > 2);
  if (branch) return report(false, `${branch} 的 ${net} 端子接了三條以上的線：這是分岔（星狀），不是手拉手`);
  // connected?
  const seen = new Set<string>();
  const start = devices.find((d) => (degree.get(d) ?? 0) > 0);
  const stack = start ? [start] : [];
  while (stack.length) {
    const d = stack.pop()!;
    if (seen.has(d)) continue;
    seen.add(d);
    for (const n of next.get(d) ?? []) stack.push(n);
  }
  const missing = devices.filter((d) => !seen.has(d));
  if (missing.length) return report(false, `${missing.join('、')} 的 ${net} 還沒接到這條線上`);
  if (links.size >= devices.length) return report(false, `${net} 繞成一圈了：匯流排要有兩個端點，才有地方放終端電阻`);
  return report(true, null);
}

/** Check the wiring of the daisy-chain task. Terminal references look like `GW1.A`. */
export function checkDaisyChain(wires: readonly WireLike[], devices: readonly string[] = NODE_IDS): ChainReport {
  const nets = { A: checkNet('A', wires, devices), B: checkNet('B', wires, devices), GND: checkNet('GND', wires, devices) };
  const mixed = wires.filter((w) => splitRef(w.a)[1] !== splitRef(w.b)[1]);
  const path = (n: Net): string => nets[n].links.join(',');
  const samePath = path('A') === path('B') && path('B') === path('GND');
  return { nets, mixed, samePath, ok: nets.A.ok && nets.B.ok && nets.GND.ok && mixed.length === 0 && samePath };
}

/** Which conductor a wire belongs to, or null when it joins two different terminal names. */
export function wireNet(w: WireLike): Net | null {
  const a = splitRef(w.a)[1];
  return a === splitRef(w.b)[1] && (NETS as readonly string[]).includes(a) ? (a as Net) : null;
}

// ------------------------------------------------------------------ bus scenarios

export type ScenarioKey = 'polarity' | 'termination' | 'bias' | 'distance';

/** What the learner can change on the bus. */
export interface Install {
  lengthM: number;
  baud: number;
  /** The two signal wires are swapped at this device's terminals (as seen on the drawing). */
  swapped: Record<NodeId, boolean>;
  termination: Record<NodeId, boolean>;
  bias: Record<NodeId, boolean>;
  /** Value of each of the two bias resistors, ohms. */
  biasOhm: number;
}

/**
 * PM1's manufacturer prints A and B the other way round, a real and common source of trouble:
 * wired "A to A, B to B" by the labels, it is electrically reversed.
 */
export const LABEL_REVERSED: NodeId = 'PM1';

export const BAUD_CHOICES: Record<ScenarioKey, number[]> = {
  polarity: [19200],
  termination: [19200, 115200, 921600],
  bias: [19200],
  distance: [9600, 19200, 38400, 57600, 115200, 230400, 460800],
};
export const BIAS_CHOICES = [4700, 1000, 560];
export const PICK_BAUD_LENGTH_M = 900;

const each = <T>(f: (id: NodeId) => T): Record<NodeId, T> => ({ GW1: f('GW1'), TC1: f('TC1'), PM1: f('PM1'), VFD1: f('VFD1') });

/** Starting point of a scenario. Steps after the polarity step keep PM1's wires swapped (the fix). */
export function initialInstall(key: ScenarioKey): Install {
  const ends = (id: NodeId): boolean => id === 'GW1' || id === 'VFD1';
  const base: Install = {
    lengthM: 300, baud: 19200,
    swapped: each((id) => id === LABEL_REVERSED),
    termination: each(ends),
    bias: each((id) => id === 'GW1'),
    biasOhm: RS485.BIAS_OHM,
  };
  if (key === 'polarity') return { ...base, swapped: each(() => false) };
  if (key === 'termination') return { ...base, lengthM: 100, baud: 921600, termination: each(() => false) };
  if (key === 'bias') return { ...base, bias: each(() => false), biasOhm: 4700 };
  return { ...base, lengthM: PICK_BAUD_LENGTH_M, baud: 9600 };
}

/** True when the device's transceiver is electrically reversed against the trunk. */
export function electricallySwapped(inst: Install, id: NodeId): boolean {
  return inst.swapped[id] !== (id === LABEL_REVERSED);
}

/** Every device has the same polarity. All reversed is just the pair with its names exchanged. */
export function polarityConsistent(inst: Install): boolean {
  const first = electricallySwapped(inst, NODE_IDS[0]);
  return NODE_IDS.every((id) => electricallySwapped(inst, id) === first);
}

/** The simulated segment of an installation. */
export function buildSegment(inst: Install): Rs485Segment {
  const seg = daisyChain([...NODE_IDS], { lengthM: inst.lengthM, baud: inst.baud });
  const allReversed = NODE_IDS.every((id) => electricallySwapped(inst, id));
  for (const node of seg.nodes) {
    const id = node.id as NodeId;
    node.termination = inst.termination[id];
    node.bias = inst.bias[id];
    node.swapped = allReversed ? false : electricallySwapped(inst, id);
  }
  seg.biasOhm = inst.biasOhm;
  return seg;
}

export function analyze(inst: Install): SegmentAnalysis { return analyzeSegment(buildSegment(inst)); }

/** Rule of thumb for the trunk length at a baud rate, metres (capped at the RS-485 figure of 1200 m). */
export function ruleOfThumbLengthM(baud: number): number {
  return Math.min(RS485.MAX_LENGTH_M, RS485.LENGTH_BAUD_PRODUCT / baud);
}

/** Idle differential voltage a standard receiver needs to read a defined level, volts. */
export const IDLE_MIN_V = RS485.RECEIVER_THRESHOLD_V;

/**
 * The installation part of each task (the scenes additionally ask for clean polling rounds):
 * - polarity: every device has the same polarity
 * - termination: nothing left to complain about, i.e. terminators at the two ends only
 * - bias: one bias network that holds the idle line at 200 mV or more, and nothing else wrong
 * - distance: 900 m, no complaint, and the next higher baud rate would get one
 */
export function installOk(key: ScenarioKey, inst: Install): boolean {
  if (key === 'polarity') return polarityConsistent(inst);
  const a = analyze(inst);
  if (a.issues.length) return false;
  if (key === 'termination') return a.terminationCount === 2;
  if (key === 'bias') return a.idleVoltage >= IDLE_MIN_V;
  const rates = BAUD_CHOICES.distance;
  const higher = rates[rates.indexOf(inst.baud) + 1];
  return inst.lengthM === PICK_BAUD_LENGTH_M && (higher === undefined || analyze({ ...inst, baud: higher }).issues.length > 0);
}

/** Issues worth showing in a scenario (the polarity step hides what a real installer cannot see). */
export function visibleIssues(key: ScenarioKey, issues: readonly Rs485Issue[]): Rs485Issue[] {
  return key === 'polarity' ? [] : [...issues];
}

// ------------------------------------------------------------------ polling

export interface SlaveStats { ok: number; timeout: number; error: number; last: TransactionStatus | null }
export interface PollRound { statuses: Record<string, TransactionStatus>; clean: boolean }

/** Rounds without a single failure that count as "communication is stable". */
export const CLEAN_ROUNDS_NEEDED = 4;

/**
 * The gateway polling its three slaves over the segment. Build a new one whenever the
 * installation changes: statistics and the clean-round streak start from zero.
 */
export class BusPoller {
  readonly stats: Record<string, SlaveStats> = {};
  rounds = 0;
  cleanStreak = 0;
  private readonly bus: RtuBus;
  private readonly requests: { id: NodeId; unitId: number; pdu: number[] }[];

  constructor(inst: Install, seed = 11) {
    const config: UartConfig = { baud: inst.baud, dataBits: 8, parity: 'E', stopBits: 1 };
    this.bus = new RtuBus({ config, segment: buildSegment(inst), masterNodeId: 'GW1', rng: createRng(seed) });
    this.bus.attach(new TemperatureController({ unitId: 1 }).slave, { nodeId: 'TC1' });
    this.bus.attach(new PowerMeter({ unitId: 2 }).slave, { nodeId: 'PM1' });
    this.bus.attach(new VariableFrequencyDrive({ unitId: 3 }).slave, { nodeId: 'VFD1' });
    this.requests = [
      { id: 'TC1', unitId: 1, pdu: buildRequest({ fc: 4, address: 0, quantity: 2 }) },
      { id: 'PM1', unitId: 2, pdu: buildRequest({ fc: 4, address: 0, quantity: 2 }) },
      { id: 'VFD1', unitId: 3, pdu: buildRequest({ fc: 3, address: 0x2100, quantity: 2 }) },
    ];
    for (const r of this.requests) this.stats[r.id] = { ok: 0, timeout: 0, error: 0, last: null };
  }

  /** Poll every slave once. */
  round(): PollRound {
    const statuses: Record<string, TransactionStatus> = {};
    let clean = true;
    for (const r of this.requests) {
      const tr = this.bus.transact(r.unitId, r.pdu, { timeoutMs: 100 });
      const s = this.stats[r.id];
      s.last = tr.status;
      if (tr.status === 'ok') s.ok++;
      else { clean = false; if (tr.status === 'timeout') s.timeout++; else s.error++; }
      statuses[r.id] = tr.status;
    }
    this.rounds++;
    this.cleanStreak = clean ? this.cleanStreak + 1 : 0;
    return { statuses, clean };
  }

  get stable(): boolean { return this.cleanStreak >= CLEAN_ROUNDS_NEEDED; }
}

/** The two ends of a finished line: the devices with only one neighbour. */
export function lineEnds(links: readonly string[]): string[] {
  const degree = new Map<string, number>();
  for (const l of links) for (const d of l.split('|')) degree.set(d, (degree.get(d) ?? 0) + 1);
  return [...degree].filter(([, n]) => n === 1).map(([d]) => d);
}

// ------------------------------------------------------------------ single-ended vs differential

export const DEMO_BITS: readonly number[] = [1, 0, 1, 1, 0, 0, 1, 0];
/** Threshold of the single-ended (0 / 5 V) receiver in the comparison, volts. */
export const SINGLE_THRESHOLD_V = 2.5;
/** The two wires of a twisted pair pick up almost, not exactly, the same noise. */
const PICKUP_MISMATCH = 0.03;

export interface NoiseDemo {
  /** Time in bits. */
  t: number[];
  single: number[];
  a: number[];
  b: number[];
  diff: number[];
  /** Received bits; null = inside the undefined band. */
  singleBits: number[];
  diffBits: (number | null)[];
}

const noiseAt = (t: number): number => 0.6 * Math.sin(2 * Math.PI * 0.33 * t + 4) + 0.4 * Math.sin(2 * Math.PI * 1.13 * t + 1.6);

/** The same bits and the same noise on a single-ended line and on a differential pair. */
export function noiseDemo(noiseV: number, bits: readonly number[] = DEMO_BITS, perBit = 40): NoiseDemo {
  const at = (t: number): { s: number; a: number; b: number } => {
    const bit = bits[Math.min(bits.length - 1, Math.floor(t))];
    const n = noiseV * noiseAt(t);
    const half = bit ? 1 : -1; // B − A is +2 V for a 1 and −2 V for a 0, around a 2.5 V common mode
    return { s: (bit ? 5 : 0) + n, a: 2.5 - half + n, b: 2.5 + half + n * (1 + PICKUP_MISMATCH) };
  };
  const out: NoiseDemo = { t: [], single: [], a: [], b: [], diff: [], singleBits: [], diffBits: [] };
  for (let i = 0; i < bits.length * perBit; i++) {
    const t = i / perBit;
    const v = at(t);
    out.t.push(t); out.single.push(v.s); out.a.push(v.a); out.b.push(v.b); out.diff.push(v.b - v.a);
  }
  bits.forEach((_, i) => {
    const v = at(i + 0.5);
    const d = v.b - v.a;
    out.singleBits.push(v.s > SINGLE_THRESHOLD_V ? 1 : 0);
    out.diffBits.push(d >= IDLE_MIN_V ? 1 : d <= -IDLE_MIN_V ? 0 : null);
  });
  return out;
}
