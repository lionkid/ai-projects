/**
 * Physical-layer model of one RS-485 segment (TIA/EIA-485-A, Modbus over Serial Line V1.02 §3).
 *
 * The model is qualitative but physically motivated:
 *
 * - DC figures come from a lumped resistor network: terminations, receiver input resistances
 *   (unit loads) and the bias (polarisation) resistors.
 * - Waveforms come from a lattice (bounce) diagram computed numerically: the cable is cut into
 *   short cells, a wave travels one cell per time step, and every junction scatters it according
 *   to what is connected there (an open end reflects +1, a matched terminator absorbs, a
 *   T-junction or a mid-line resistor reflects partly). A unit step is simulated once; any bit
 *   pattern is then a superposition of shifted step responses.
 * - Link quality is the worst-case eye opening of that step response at the receiver's sampling
 *   instants, compared with the 200 mV receiver threshold.
 *
 * Sign convention (Modbus serial line specification): the differential voltage is
 * V(D1) − V(D0), also written V(B) − V(A) or V(+) − V(−). It is POSITIVE while the line is idle
 * or a 1 bit is sent and negative for a 0 bit. Beware that many transceiver data sheets print
 * the letters A and B the other way round — which is exactly how wires get swapped in practice.
 */

/** Electrical constants. Values marked "typical" are not requirements of the standard. */
export const RS485 = {
  /** Characteristic impedance of RS-485 twisted pair, Ω (typical; cables range 100–130 Ω). */
  Z0: 120,
  /** A receiver must read |Vdiff| ≥ 200 mV correctly; between −200 mV and +200 mV its output is undefined. */
  RECEIVER_THRESHOLD_V: 0.2,
  /** A "true fail-safe" receiver has its threshold between −200 mV and −50 mV, so 0 V reads as idle (1). */
  FAILSAFE_THRESHOLD_V: -0.05,
  /** One unit load is about 12 kΩ from each line to common (1 mA at +12 V). */
  UNIT_LOAD_OHM: 12000,
  /** A standard driver can serve 32 unit loads. */
  MAX_UNIT_LOADS: 32,
  /** A polarisation (bias) pair costs the equivalent of 4 devices (Modbus over Serial Line §3.4.6). */
  BIAS_PAIR_UNIT_LOADS: 4,
  /** A driver must deliver at least 1.5 V into the 54 Ω test load (two 120 Ω terminators plus 32 unit loads). */
  MIN_DRIVER_VOLTAGE: 1.5,
  /** Open-circuit differential voltage of the modelled driver, V (typical for a 5 V transceiver). */
  DRIVER_OPEN_VOLTAGE: 3.3,
  /** Source resistance of the modelled driver, Ω (typical; gives about 2.1 V into 54 Ω). */
  DRIVER_SOURCE_OHM: 30,
  /** Supply of the bias network, V. */
  BIAS_SUPPLY_V: 5,
  /** Default pull-up / pull-down value, Ω (the Modbus specification asks for 450–650 Ω). */
  BIAS_OHM: 560,
  /** Signal speed in the cable: about 5 ns per metre (typical, velocity factor ≈ 0.66). */
  PROPAGATION_S_PER_M: 5e-9,
  /** Loop resistance of the pair, Ω per metre (typical 24 AWG: 2 × 78.7 Ω/km). */
  LOOP_OHM_PER_M: 0.157,
  /** Edge rounding added per metre of cable, s/m; chosen so that the 10–90 % rise time is half a bit at the rule-of-thumb limit. */
  DISPERSION_S_PER_M: 2.27e-9,
  /** Rise time of the modelled driver, s (typical for a transceiver without slew-rate limiting). */
  DRIVER_RISE_TIME_S: 50e-9,
  /** Rule of thumb: up to 1200 m at low bit rates … */
  MAX_LENGTH_M: 1200,
  /** … and length × bit rate ≲ 10^8 m·bit/s above roughly 100 kbit/s. */
  LENGTH_BAUD_PRODUCT: 1e8,
  /** Modbus over Serial Line: a derivation (stub) must never exceed 20 m. */
  MODBUS_MAX_STUB_M: 20,
  /** Differential noise assumed at a receiver, V rms (typical quiet installation). */
  NOISE_V: 0.02,
} as const;

export interface Rs485Node {
  id: string;
  /**
   * Bus topology: position of the tap along the trunk cable, 0 … `lengthM`.
   * Star topology: length of this node's own cable from the common junction.
   */
  positionM: number;
  /** A termination resistor is fitted (or switched on) across the pair at this node. */
  termination: boolean;
  /** A pull-up / pull-down pair (line polarisation) is active at this node. */
  bias: boolean;
  /** The two signal wires are swapped at this node. */
  swapped: boolean;
  /** Length of the stub (drop cable) between the trunk and the node, in metres. */
  stubM: number;
  /** Receiver input load: 1, 1/2, 1/4 or 1/8 unit load. */
  unitLoads: number;
  /** The receiver is a "true fail-safe" type that reads an undriven, unbiased line as idle. */
  failsafeReceiver: boolean;
  /** The node has supply voltage. An unpowered node neither sends, receives nor biases, but still loads the bus. */
  powered: boolean;
}

export interface Rs485Segment {
  /** Length of the trunk cable in metres (bus topology). */
  lengthM: number;
  /** Bit rate used for timing-related checks. */
  baud: number;
  /** Characteristic impedance of the cable, Ω. Default 120. */
  z0?: number;
  nodes: Rs485Node[];
  /** `bus`: one trunk with taps (daisy chain). `star`: every node on its own cable from one junction. */
  topology: 'bus' | 'star';
  /** Value of each termination resistor, Ω. Default: equal to `z0`. */
  terminationOhm?: number;
  /** Value of each bias resistor, Ω. Default 560. */
  biasOhm?: number;
  /** Differential noise at the receivers, V rms. Default 0.02; raise it to model a noisy plant. */
  noiseV?: number;
}

/** Create a node with sensible defaults: no termination, no bias, not swapped, no stub, 1 unit load, classic (non-fail-safe) receiver, powered. */
export function rs485Node(id: string, positionM: number, overrides: Partial<Omit<Rs485Node, 'id' | 'positionM'>> = {}): Rs485Node {
  return { id, positionM, termination: false, bias: false, swapped: false, stubM: 0, unitLoads: 1, failsafeReceiver: false, powered: true, ...overrides };
}

/**
 * A correctly installed daisy chain: nodes evenly spaced from 0 to `lengthM`, a terminator at
 * both ends and one bias pair at the first node. A convenient healthy starting point that a
 * lesson then breaks on purpose.
 */
export function daisyChain(ids: string[], opts: { lengthM: number; baud: number; z0?: number }): Rs485Segment {
  const last = ids.length - 1;
  return {
    lengthM: opts.lengthM,
    baud: opts.baud,
    z0: opts.z0 ?? RS485.Z0,
    topology: 'bus',
    nodes: ids.map((id, i) => rs485Node(id, last > 0 ? (opts.lengthM * i) / last : 0, { termination: i === 0 || i === last, bias: i === 0 })),
  };
}

// ------------------------------------------------------------------------------ DC network

interface DcFigures {
  terminationCount: number;
  biasCount: number;
  unitLoads: number;
  loadOhm: number;
  driveVoltage: number;
  idleVoltage: number;
}

function dcFigures(seg: Rs485Segment): DcFigures {
  const rt = seg.terminationOhm ?? seg.z0 ?? RS485.Z0;
  const rb = seg.biasOhm ?? RS485.BIAS_OHM;
  let terminationCount = 0, biasCount = 0, unitLoads = 0;
  // Conductances of the two-node network: line P (D1, positive at idle) and line N (D0).
  let gUpP = 0, gUpN = 0, gDownP = 0, gDownN = 0;
  for (const n of seg.nodes) {
    if (n.termination) terminationCount++;
    unitLoads += n.unitLoads;
    if (n.bias) {
      biasCount++;
      if (!n.powered) { gDownP += 1 / rb; gDownN += 1 / rb; } // dead supply rail: both resistors only load the lines
      else if (n.swapped) { gUpN += 1 / rb; gDownP += 1 / rb; } // pull-up landed on the wrong wire
      else { gUpP += 1 / rb; gDownN += 1 / rb; }
    }
  }
  const gT = terminationCount / rt;
  const gCm = unitLoads / RS485.UNIT_LOAD_OHM; // every receiver input to common, on each line
  // Differential load seen by a driver: terminators ‖ receiver inputs (2 × 12 kΩ per unit load) ‖ bias pairs (2 × Rb each).
  const gLoad = gT + unitLoads / (2 * RS485.UNIT_LOAD_OHM) + biasCount / (2 * rb);
  const loadOhm = gLoad > 0 ? 1 / gLoad : Infinity;
  const driveVoltage = gLoad > 0
    ? (RS485.DRIVER_OPEN_VOLTAGE * loadOhm) / (loadOhm + RS485.DRIVER_SOURCE_OHM)
    : RS485.DRIVER_OPEN_VOLTAGE;
  // Idle voltage: solve the 2 × 2 node equations with nobody driving.
  const a11 = gUpP + gDownP + gCm + gT, a22 = gUpN + gDownN + gCm + gT;
  const det = a11 * a22 - gT * gT;
  let idleVoltage = 0;
  if (det > 1e-18) {
    const b1 = RS485.BIAS_SUPPLY_V * gUpP, b2 = RS485.BIAS_SUPPLY_V * gUpN;
    const vP = (b1 * a22 + gT * b2) / det;
    const vN = (a11 * b2 + gT * b1) / det;
    idleVoltage = vP - vN;
  }
  return { terminationCount, biasCount, unitLoads, loadOhm, driveVoltage, idleVoltage };
}

// ------------------------------------------------------------------------------ lattice network

interface Net {
  nJ: number;
  /** Shunt conductance at each junction, S. */
  g: Float64Array;
  /** CSR lists of the directed edges arriving at each junction. */
  inStart: Int32Array;
  inEdge: Int32Array;
  nE: number;
  /** Time step = travel time of one cell, s. */
  tau: number;
  /** Half the series resistance of one cell, Ω (lumped at each end of every cell). */
  rHalf: number;
  junctionOf: Map<string, number>;
  /** Cells on the longest end-to-end path (for the settling window). */
  spanCells: number;
}

function buildNet(seg: Rs485Segment): Net {
  const rt = seg.terminationOhm ?? seg.z0 ?? RS485.Z0;
  const rb = seg.biasOhm ?? RS485.BIAS_OHM;
  const links: [number, number][] = [];
  let nJ = 0;
  const junctionOf = new Map<string, number>();
  let dx: number;
  let spanCells: number;
  const chain = (from: number, cells: number): number => {
    let j = from;
    for (let s = 0; s < cells; s++) { const nj = nJ++; links.push([j, nj]); j = nj; }
    return j;
  };
  if (seg.topology === 'star') {
    const branch = seg.nodes.map((n) => Math.max(0, n.positionM) + Math.max(0, n.stubM));
    const longest = Math.max(0.1, ...branch);
    dx = longest / 32;
    const hub = nJ++;
    const cells = branch.map((b) => (b < dx / 2 ? 0 : Math.max(1, Math.round(b / dx))));
    seg.nodes.forEach((n, i) => junctionOf.set(n.id, chain(hub, cells[i])));
    const sorted = [...cells].sort((a, b) => b - a);
    spanCells = Math.max(1, (sorted[0] ?? 0) + (sorted[1] ?? 0));
  } else {
    const length = Math.max(0.1, seg.lengthM);
    // 48 cells along the trunk; finer when a stub would otherwise vanish (down to 1/240 of the trunk).
    dx = length / 48;
    const stubs = seg.nodes.map((n) => n.stubM).filter((s) => s >= length / 480);
    if (stubs.length) dx = Math.min(dx, Math.max(Math.min(...stubs), length / 240));
    const nTrunk = Math.max(8, Math.min(240, Math.round(length / dx)));
    dx = length / nTrunk;
    nJ = nTrunk + 1;
    for (let k = 0; k < nTrunk; k++) links.push([k, k + 1]);
    let longestStub = 0;
    for (const n of seg.nodes) {
      const k = Math.round(Math.min(length, Math.max(0, n.positionM)) / dx);
      const stubCells = n.stubM < dx / 2 ? 0 : Math.max(1, Math.round(n.stubM / dx));
      longestStub = Math.max(longestStub, stubCells);
      junctionOf.set(n.id, chain(k, stubCells));
    }
    spanCells = nTrunk + longestStub;
  }
  const g = new Float64Array(nJ);
  for (const n of seg.nodes) {
    const j = junctionOf.get(n.id)!;
    if (n.termination) g[j] += 1 / rt;
    g[j] += n.unitLoads / (2 * RS485.UNIT_LOAD_OHM);
    if (n.bias) g[j] += 1 / (2 * rb);
  }
  // Directed edges: link k = (a, b); edge 2k travels a → b, edge 2k + 1 travels b → a.
  const nE = links.length * 2;
  const count = new Int32Array(nJ + 1);
  for (const [a, b] of links) { count[b + 1]++; count[a + 1]++; }
  const inStart = new Int32Array(nJ + 1);
  for (let j = 0; j < nJ; j++) inStart[j + 1] = inStart[j] + count[j + 1];
  const fill = inStart.slice(0, nJ);
  const inEdge = new Int32Array(nE);
  links.forEach(([a, b], k) => { inEdge[fill[b]++] = 2 * k; inEdge[fill[a]++] = 2 * k + 1; });
  return { nJ, g, inStart, inEdge, nE, tau: dx * RS485.PROPAGATION_S_PER_M, rHalf: (RS485.LOOP_OHM_PER_M * dx) / 2, junctionOf, spanCells };
}

interface StepResponse {
  /** Sample interval, s. */
  dt: number;
  /** Probe voltage for a unit step of the driver's open-circuit voltage, sampled every `dt` from t = 0. */
  h: Float64Array;
  /** Settled value (DC gain from the driver's open-circuit voltage to the probe). */
  final: number;
}

const stepCache = new Map<string, StepResponse>();

function pathLengthM(seg: Rs485Segment, a: Rs485Node, b: Rs485Node): number {
  if (a === b) return 0;
  if (seg.topology === 'star') return Math.max(0, a.positionM) + a.stubM + Math.max(0, b.positionM) + b.stubM;
  return Math.abs(a.positionM - b.positionM) + a.stubM + b.stubM;
}

/** Unit-step response from the driver's source to the probe node (cached per electrical configuration). */
function stepResponse(seg: Rs485Segment, driver: Rs485Node, probe: Rs485Node): StepResponse {
  const key = JSON.stringify([seg.lengthM, seg.z0, seg.topology, seg.terminationOhm, seg.biasOhm, driver.id, probe.id,
    seg.nodes.map((n) => [n.id, n.positionM, n.termination, n.bias, n.stubM, n.unitLoads])]);
  const hit = stepCache.get(key);
  if (hit) return hit;
  const net = buildNet(seg);
  const z0 = seg.z0 ?? RS485.Z0;
  const zr = z0 + net.rHalf;
  const jd = net.junctionOf.get(driver.id)!;
  const jp = net.junctionOf.get(probe.id)!;
  const gs = 1 / RS485.DRIVER_SOURCE_OHM;
  const den = new Float64Array(net.nJ);
  for (let j = 0; j < net.nJ; j++) den[j] = (net.inStart[j + 1] - net.inStart[j]) / zr + net.g[j] + (j === jd ? gs : 0);
  const window = 2 * net.spanCells + 4; // one end-to-end round trip
  const maxSteps = Math.min(40000, 24 * window);
  const rise = Math.max(RS485.DRIVER_RISE_TIME_S, net.tau);
  let cur = new Float64Array(net.nE), nxt = new Float64Array(net.nE);
  const h: number[] = [];
  for (let k = 0; k < maxSteps; k++) {
    const vs = Math.min(1, ((k + 1) * net.tau) / rise);
    for (let j = 0; j < net.nJ; j++) {
      const s0 = net.inStart[j], s1 = net.inStart[j + 1];
      let sum = 0;
      for (let p = s0; p < s1; p++) sum += cur[net.inEdge[p]];
      const v = ((2 * sum) / zr + (j === jd ? vs * gs : 0)) / den[j];
      if (j === jp) h.push(v);
      for (let p = s0; p < s1; p++) {
        const e = net.inEdge[p];
        nxt[e ^ 1] = (v * z0 + cur[e] * (net.rHalf - z0)) / zr;
      }
    }
    const t = cur; cur = nxt; nxt = t;
    // Settled when the last round trip stayed within 0.05 % (checked once per round trip).
    if (k >= 3 * window && (k + 1) % window === 0) {
      let lo = Infinity, hi = -Infinity;
      for (let i = h.length - window; i < h.length; i++) { if (h[i] < lo) lo = h[i]; if (h[i] > hi) hi = h[i]; }
      if (hi - lo < 5e-4) break;
    }
  }
  let final = 0;
  const tail = Math.min(window, h.length);
  for (let i = h.length - tail; i < h.length; i++) final += h[i] / tail;
  // Cable dispersion: a single-pole low-pass whose time constant grows with the direct path length.
  const tauC = RS485.DISPERSION_S_PER_M * pathLengthM(seg, driver, probe);
  const out = Float64Array.from(h);
  if (tauC > net.tau / 4) {
    const alpha = 1 - Math.exp(-net.tau / tauC);
    let y = 0;
    for (let i = 0; i < out.length; i++) { y += alpha * (out[i] - y); out[i] = y; }
  }
  const res: StepResponse = { dt: net.tau, h: out, final };
  if (stepCache.size > 300) stepCache.clear();
  stepCache.set(key, res);
  return res;
}

/** Step response value at time `t` (0 before the step, the settled value after the simulated span). */
function hAt(sr: StepResponse, t: number): number {
  if (t < 0) return 0;
  const x = t / sr.dt;
  const i = Math.floor(x);
  if (i + 1 >= sr.h.length) return sr.final;
  return sr.h[i] + (sr.h[i + 1] - sr.h[i]) * (x - i);
}

// ------------------------------------------------------------------------------ link quality

export type LinkReason =
  /** One of the two nodes is not part of the segment. */
  | 'not-connected'
  /** The sender or the receiver has no supply voltage. */
  | 'unpowered'
  /** Exactly one of the two nodes has its wires swapped. */
  | 'polarity-swapped'
  /**
   * The signal has not settled when the receiver samples it: reflections (missing or misplaced
   * termination, stubs, star wiring) or edges slowed down by too much cable for the bit rate.
   * `analyzeSegment` names the cause.
   */
  | 'signal-distorted'
  /** Even the settled signal is too small for the receiver: far too many terminators or loads, or a very long cable. */
  | 'low-signal'
  /** With nobody driving, the receiver input is inside the undefined ±200 mV band. */
  | 'idle-undefined'
  /** With nobody driving, the receiver reads a constant 0 (bias fitted on swapped wires). */
  | 'idle-inverted';

export interface LinkQuality {
  /** True when frames from `fromId` arrive intact at `toId`. */
  ok: boolean;
  /** Worst-case differential voltage at the receiver's sampling instant minus the 200 mV threshold, V. Negative = some bit patterns are misread. */
  margin: number;
  /** Probability that a sampled bit is wrong, averaged over random data (0 … 0.5). */
  bitErrorRate: number;
  /** Why the link is not ok (empty when it is). */
  reasons: LinkReason[];
  /** False when no signal can pass at all (node missing or unpowered). */
  connected: boolean;
  /** The receiver sees every bit inverted. */
  inverted: boolean;
  /** Settled differential amplitude at the receiver, V. */
  amplitudeV: number;
  /**
   * Worst-case eye opening as a fraction of the settled amplitude (1 = clean, ≤ 0 = closed), taken
   * over all bit patterns and over the middle 40 % of the bit, where a UART may sample.
   */
  eyeOpening: number;
  /** Signal travel time from sender to receiver, s. */
  delayS: number;
  /** What the receiver reads while nobody drives: 1 = proper idle, 0 = constant break, `null` = undefined. */
  idleLevel: 0 | 1 | null;
  /** Chance of a spurious character at this receiver each time the bus is released (0 when the idle state is defined). */
  idleGlitchProbability: number;
}

/** Chance of a false start bit per bus release when the idle differential voltage is exactly 0 V (qualitative figure). */
const IDLE_GLITCH_AT_0V = 0.08;

export interface IdleState {
  /** Differential voltage at this node's receiver while nobody drives, in the node's own terminal convention, V. */
  voltage: number;
  /** What the receiver reads: 1 = proper idle (mark), 0 = constant break, `null` = undefined. */
  level: 0 | 1 | null;
  /** Chance of a spurious character each time a driver releases the bus (0 when the level is defined). */
  glitchProbability: number;
}

/**
 * The idle state of the bus as one node's receiver sees it. A classic receiver needs at least
 * +200 mV to be sure of an idle line; a fail-safe receiver accepts anything above −50 mV. Bias
 * resistors fitted on swapped wires pull the line the wrong way and can make every other node
 * read a permanent 0.
 */
export function idleState(seg: Rs485Segment, nodeId: string): IdleState {
  const node = seg.nodes.find((n) => n.id === nodeId);
  if (!node) return { voltage: 0, level: null, glitchProbability: 0 };
  const voltage = dcFigures(seg).idleVoltage * (node.swapped ? -1 : 1);
  const defined = node.failsafeReceiver ? RS485.FAILSAFE_THRESHOLD_V : RS485.RECEIVER_THRESHOLD_V;
  if (voltage >= defined) return { voltage, level: 1, glitchProbability: 0 };
  if (voltage <= -RS485.RECEIVER_THRESHOLD_V) return { voltage, level: 0, glitchProbability: 0 };
  const noise = seg.noiseV ?? RS485.NOISE_V;
  const glitchProbability = Math.min(1, IDLE_GLITCH_AT_0V * (1 + (noise - voltage) / RS485.RECEIVER_THRESHOLD_V));
  return { voltage, level: null, glitchProbability };
}

const linkCache = new Map<string, LinkQuality>();

/**
 * How well frames sent by `fromId` are received by `toId` at the segment's bit rate.
 *
 * The result is what the Modbus bus simulation uses to decide whether a frame survives:
 * `inverted` flips every bit, `bitErrorRate` flips individual bits, an undefined idle state adds
 * spurious characters next to frames.
 */
export function linkQuality(seg: Rs485Segment, fromId: string, toId: string): LinkQuality {
  const key = `${fromId}\u0000${toId}\u0000${JSON.stringify(seg)}`;
  const hit = linkCache.get(key);
  if (hit) return hit;
  const res = computeLink(seg, fromId, toId);
  if (linkCache.size > 300) linkCache.clear();
  linkCache.set(key, res);
  return res;
}

function computeLink(seg: Rs485Segment, fromId: string, toId: string): LinkQuality {
  const from = seg.nodes.find((n) => n.id === fromId);
  const to = seg.nodes.find((n) => n.id === toId);
  const dead = (reason: LinkReason): LinkQuality => ({
    ok: false, margin: -RS485.RECEIVER_THRESHOLD_V, bitErrorRate: 0.5, reasons: [reason], connected: false, inverted: false,
    amplitudeV: 0, eyeOpening: 0, delayS: 0, idleLevel: null, idleGlitchProbability: 0,
  });
  if (!from || !to) return dead('not-connected');
  if (!from.powered || !to.powered) return dead('unpowered');

  const reasons: LinkReason[] = [];
  const inverted = from.swapped !== to.swapped;
  if (inverted) reasons.push('polarity-swapped');

  const T = 1 / seg.baud;
  const sr = stepResponse(seg, from, to);
  const amplitudeV = RS485.DRIVER_OPEN_VOLTAGE * Math.abs(sr.final);
  const delayS = pathLengthM(seg, from, to) * RS485.PROPAGATION_S_PER_M;
  const sigma = Math.max(1e-6, seg.noiseV ?? RS485.NOISE_V);
  const eye = eyeAnalysis(sr, T, amplitudeV, sigma);
  const eyeOpening = eye.opening;
  const margin = amplitudeV * eyeOpening - RS485.RECEIVER_THRESHOLD_V;
  const bitErrorRate = eye.bitErrorRate < 1e-9 ? 0 : Math.min(0.5, eye.bitErrorRate);
  if (bitErrorRate > 0) {
    // Would a perfectly settled signal of this amplitude already be too small?
    const tooSmall = gaussianTail((amplitudeV - RS485.RECEIVER_THRESHOLD_V) / sigma) >= 1e-9;
    if (tooSmall) reasons.push('low-signal');
    if (!tooSmall || eyeOpening < 0.75) reasons.push('signal-distorted');
  }

  const idle = idleState(seg, toId);
  const idleLevel = idle.level;
  const idleGlitchProbability = idle.glitchProbability;
  if (idleLevel === 0) reasons.push('idle-inverted');
  else if (idleLevel === null) reasons.push('idle-undefined');
  return { ok: reasons.length === 0, margin, bitErrorRate, reasons, connected: true, inverted, amplitudeV, eyeOpening, delayS, idleLevel, idleGlitchProbability };
}

/** Sampling phases examined, as fractions of a bit after the start edge: a UART samples near the middle, give or take clock tolerance. */
const SAMPLE_PHASES = [0.3, 0.4, 0.5, 0.6, 0.7];
/** Number of strongest interfering bits whose every combination is examined; weaker ones are treated as noise. */
const ISI_TAPS = 10;

/**
 * Eye opening and bit error rate at the receiver.
 *
 * The receiver synchronises on the edge of the start bit (when the signal crosses its threshold)
 * and samples about half a bit later, then once per bit. With the normalised step response n(t)
 * the response to one isolated bit is p(t) = n(t) − n(t − T). The sampled voltage is
 * A · [p(t0) ± p(t0 ± T) ± p(t0 ± 2T) …]: the bit itself plus the left-overs of its neighbours,
 * each with the sign of that neighbour.
 *
 * - `opening` is the worst case: every neighbour pulling the wrong way, at the least favourable
 *   sampling phase.
 * - `bitErrorRate` is the average over random data and over the sampling phases, with Gaussian
 *   noise `sigma` and the 200 mV threshold a receiver is guaranteed to respect.
 */
function eyeAnalysis(sr: StepResponse, T: number, amplitudeV: number, sigma: number): { opening: number; bitErrorRate: number } {
  if (!(sr.final > 1e-9) || amplitudeV < 1e-6) return { opening: 0, bitErrorRate: 0.5 };
  const n = (t: number) => hAt(sr, t) / sr.final;
  // A full swing from −A to +A crosses the +200 mV threshold when n = 0.5 + 0.1 V / A.
  const level = Math.min(0.95, 0.5 + (0.5 * RS485.RECEIVER_THRESHOLD_V) / amplitudeV);
  let tCross = -1;
  for (let i = 0; i < sr.h.length; i++) if (sr.h[i] / sr.final >= level) { tCross = i * sr.dt; break; }
  if (tCross < 0) return { opening: 0, bitErrorRate: 0.5 };
  const p = (t: number) => n(t) - n(t - T);
  const span = sr.h.length * sr.dt;
  const later = Math.min(4000, Math.ceil(span / T) + 2);
  let opening = Infinity;
  let berSum = 0;
  for (const phase of SAMPLE_PHASES) {
    const t0 = tCross + phase * T;
    const main = p(t0);
    const taps: number[] = [p(t0 - T), p(t0 - 2 * T)];
    for (let j = 1; j <= later; j++) taps.push(p(t0 + j * T));
    let worst = main;
    for (const x of taps) worst -= Math.abs(x);
    if (worst < opening) opening = worst;
    // Average error probability: all sign combinations of the strongest taps, the rest as extra noise.
    taps.sort((x, y) => Math.abs(y) - Math.abs(x));
    const strong = taps.slice(0, ISI_TAPS).filter((x) => Math.abs(x) > 1e-6);
    let restSq = 0;
    for (let i = ISI_TAPS; i < taps.length; i++) restSq += taps[i] * taps[i];
    const sd = Math.sqrt(sigma * sigma + amplitudeV * amplitudeV * restSq);
    const combos = 1 << strong.length;
    let sum = 0;
    for (let mask = 0; mask < combos; mask++) {
      let x = main;
      for (let i = 0; i < strong.length; i++) x += mask & (1 << i) ? strong[i] : -strong[i];
      sum += gaussianTail((amplitudeV * x - RS485.RECEIVER_THRESHOLD_V) / sd);
    }
    berSum += sum / combos;
  }
  return { opening, bitErrorRate: berSum / SAMPLE_PHASES.length };
}

/** Q(x): probability that a standard normal variable exceeds x. */
function gaussianTail(x: number): number {
  // erfc via Abramowitz & Stegun 7.1.26 (|error| < 1.5e-7), Q(x) = erfc(x / √2) / 2.
  const z = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * z);
  const erfc = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429)))) * Math.exp(-z * z);
  return x >= 0 ? erfc / 2 : 1 - erfc / 2;
}

// ------------------------------------------------------------------------------ analysis

export type Rs485IssueCode =
  | 'no-termination'
  | 'single-termination'
  | 'over-terminated'
  | 'termination-not-at-ends'
  | 'idle-undefined'
  | 'multiple-bias'
  | 'too-many-unit-loads'
  | 'stub-too-long'
  | 'too-long-for-baud'
  | 'star-topology'
  | 'polarity-swapped';

export interface Rs485Issue {
  code: Rs485IssueCode;
  /** `error`: communication is expected to fail or be unreliable; `warn`: outside good practice, may still work. */
  severity: 'warn' | 'error';
  /** The node concerned, for per-node issues. */
  nodeId?: string;
  /** Numbers behind the finding (lengths in m, voltages in V, counts). */
  data: Record<string, number | string | boolean>;
}

export interface SegmentAnalysis {
  terminationCount: number;
  biasCount: number;
  /** Sum of the receivers' unit loads (bias pairs not included). */
  unitLoads: number;
  /** Differential DC load a driver sees: terminators ‖ receiver inputs ‖ bias network, Ω. */
  loadOhm: number;
  /** Estimated differential voltage at the terminals of a driving node, V (cable resistance ignored). */
  driveVoltage: number;
  /** Differential voltage with nobody driving, V. At least +0.2 V is a defined idle (mark) state. */
  idleVoltage: number;
  /** One-way signal travel time between the two farthest points, s. */
  propagationDelayS: number;
  /** Duration of one bit at the segment's bit rate, s. */
  bitTimeS: number;
  /** Longest cable the rule of thumb allows at this bit rate, m. */
  maxLengthM: number;
  /** Worst eye opening between the two outermost nodes (both directions), 0 … 1; 1 when fewer than two nodes are powered. */
  eyeOpening: number;
  issues: Rs485Issue[];
}

/**
 * Check a segment the way a commissioning engineer would: count terminators, look at the idle
 * voltage, add up unit loads, measure stubs and cable length against the bit rate.
 */
export function analyzeSegment(seg: Rs485Segment): SegmentAnalysis {
  const dc = dcFigures(seg);
  const issues: Rs485Issue[] = [];
  const T = 1 / seg.baud;
  const isStar = seg.topology === 'star' && seg.nodes.length >= 3;
  const branches = seg.nodes.map((n) => Math.max(0, n.positionM) + n.stubM).sort((a, b) => b - a);
  const spanM = seg.topology === 'star' ? (branches[0] ?? 0) + (branches[1] ?? 0) : Math.max(0, seg.lengthM);
  const propagationDelayS = spanM * RS485.PROPAGATION_S_PER_M;
  const maxLengthM = Math.min(RS485.MAX_LENGTH_M, RS485.LENGTH_BAUD_PRODUCT / seg.baud);

  // Signal quality between the two outermost powered nodes decides how serious wiring faults are.
  const powered = seg.nodes.filter((n) => n.powered);
  let eyeOpening = 1;
  if (powered.length >= 2) {
    const byPos = [...powered].sort((a, b) => a.positionM - b.positionM);
    const [a, b] = seg.topology === 'star' ? [byPos[byPos.length - 1], byPos[byPos.length - 2]] : [byPos[0], byPos[byPos.length - 1]];
    eyeOpening = Math.min(linkQuality(seg, a.id, b.id).eyeOpening, linkQuality(seg, b.id, a.id).eyeOpening);
  }
  const signalSeverity: 'warn' | 'error' = eyeOpening < 0.5 ? 'error' : 'warn';
  const roundTripOverBit = (2 * propagationDelayS) / T;

  if (!isStar) {
    if (dc.terminationCount === 0) issues.push({ code: 'no-termination', severity: signalSeverity, data: { roundTripOverBit, eyeOpening } });
    else if (dc.terminationCount === 1) issues.push({ code: 'single-termination', severity: signalSeverity, data: { roundTripOverBit, eyeOpening } });
  }
  if (dc.terminationCount > 2) {
    issues.push({
      code: 'over-terminated', severity: dc.driveVoltage < RS485.MIN_DRIVER_VOLTAGE ? 'error' : 'warn',
      data: { count: dc.terminationCount, loadOhm: dc.loadOhm, driveVoltage: dc.driveVoltage },
    });
  }
  if (seg.topology === 'bus') {
    const tolerance = Math.max(1, 0.01 * seg.lengthM);
    for (const n of seg.nodes) {
      if (!n.termination) continue;
      const fromEnd = Math.min(Math.abs(n.positionM), Math.abs(seg.lengthM - n.positionM));
      if (fromEnd > tolerance) issues.push({ code: 'termination-not-at-ends', severity: signalSeverity, nodeId: n.id, data: { positionM: n.positionM, distanceFromEndM: fromEnd } });
    }
  }

  // Idle state: every powered receiver must read a mark while nobody drives.
  const affected = powered.filter((n) => {
    const v = dc.idleVoltage * (n.swapped ? -1 : 1);
    return v < (n.failsafeReceiver ? RS485.FAILSAFE_THRESHOLD_V : RS485.RECEIVER_THRESHOLD_V);
  });
  if (affected.length) {
    issues.push({ code: 'idle-undefined', severity: 'error', data: { idleVoltage: dc.idleVoltage, biasCount: dc.biasCount, nodes: affected.map((n) => n.id).join(',') } });
  }
  if (dc.biasCount > 1) issues.push({ code: 'multiple-bias', severity: 'warn', data: { count: dc.biasCount, loadOhm: dc.loadOhm } });

  const equivalentLoads = dc.unitLoads + RS485.BIAS_PAIR_UNIT_LOADS * dc.biasCount;
  if (equivalentLoads > RS485.MAX_UNIT_LOADS) {
    issues.push({ code: 'too-many-unit-loads', severity: 'error', data: { unitLoads: dc.unitLoads, biasPairs: dc.biasCount, equivalentLoads, limit: RS485.MAX_UNIT_LOADS } });
  }

  // Stub rule of thumb: shorter than 1/10 of the distance the signal travels during its rise time,
  // assuming a driver whose rise time is a tenth of the bit; never more than the Modbus limit of 20 m.
  const stubLimitM = Math.min(RS485.MODBUS_MAX_STUB_M, (0.01 * T) / RS485.PROPAGATION_S_PER_M);
  if (seg.topology === 'bus') {
    for (const n of seg.nodes) {
      if (n.stubM > stubLimitM) issues.push({ code: 'stub-too-long', severity: n.stubM > RS485.MODBUS_MAX_STUB_M ? 'error' : 'warn', nodeId: n.id, data: { stubM: n.stubM, limitM: stubLimitM } });
    }
  }
  if (spanM > maxLengthM) issues.push({ code: 'too-long-for-baud', severity: spanM > 3 * maxLengthM ? 'error' : 'warn', data: { lengthM: spanM, maxLengthM, baud: seg.baud } });
  if (isStar) issues.push({ code: 'star-topology', severity: signalSeverity, data: { branches: seg.nodes.length, eyeOpening } });
  for (const n of seg.nodes) if (n.swapped) issues.push({ code: 'polarity-swapped', severity: 'error', nodeId: n.id, data: {} });

  return {
    terminationCount: dc.terminationCount, biasCount: dc.biasCount, unitLoads: dc.unitLoads, loadOhm: dc.loadOhm,
    driveVoltage: dc.driveVoltage, idleVoltage: dc.idleVoltage, propagationDelayS, bitTimeS: T, maxLengthM, eyeOpening, issues,
  };
}

// ------------------------------------------------------------------------------ scope view

export interface AnalogWaveform {
  /** Sample times in seconds, ascending (denser right after each edge). t = 0 is the start of the first bit at the driver. */
  t: number[];
  /** Differential voltage at the probe node, in the probe's own terminal convention (a swapped probe sees the mirror image). */
  v: number[];
  /** Duration of one bit, s. */
  bitTimeS: number;
  /** Travel time from the driver to the probe, s. */
  delayS: number;
  /** Receiver threshold: |v| below this value is the undefined band. */
  thresholdV: number;
}

export interface WaveformOptions {
  /** Regular samples per bit (default 40). Extra samples are added after every edge to resolve reflections. */
  samplesPerBit?: number;
  /** Bit times shown before the pattern with the bus released (driver off), default 0. */
  idleBefore?: number;
  /** Bit times shown after the pattern with the bus released, default 0. */
  idleAfter?: number;
}

/**
 * The differential voltage a scope would show at `probeId` while `driverId` sends `bits`
 * (1 = mark / idle level, 0 = space) at the segment's bit rate.
 *
 * Expect clean edges on a properly terminated bus, and overshoot, ringing or staircase edges
 * when terminators are missing or the wiring branches; the disturbance lasts a few cable round
 * trips, so it matters more the longer the cable and the shorter the bit.
 * While the bus is released (`idleBefore` / `idleAfter`) the trace sits at the bias voltage;
 * the hand-over between driven and released is approximated with the same step response.
 */
export function simulateWaveform(seg: Rs485Segment, driverId: string, probeId: string, bits: ArrayLike<number | boolean>, opts: WaveformOptions = {}): AnalogWaveform {
  const T = 1 / seg.baud;
  const empty: AnalogWaveform = { t: [], v: [], bitTimeS: T, delayS: 0, thresholdV: RS485.RECEIVER_THRESHOLD_V };
  const driver = seg.nodes.find((n) => n.id === driverId);
  const probe = seg.nodes.find((n) => n.id === probeId);
  if (!driver || !probe || !bits.length) return empty;
  const sr = stepResponse(seg, driver, probe);
  const sign = (driver.swapped ? -1 : 1) * (probe.swapped ? -1 : 1);
  const probeSign = probe.swapped ? -1 : 1;
  const vIdle = dcFigures(seg).idleVoltage * probeSign;
  const amp = driver.powered ? RS485.DRIVER_OPEN_VOLTAGE * sign : 0;
  const idleBefore = Math.max(0, opts.idleBefore ?? 0);
  const idleAfter = Math.max(0, opts.idleAfter ?? 0);
  const n = bits.length;
  const level = (k: number) => (bits[k] ? 1 : -1);
  const settled = sr.final || 1;
  // Events: a source step of `dv` (in units of the settled gain) at time `at`.
  const events: { at: number; dv: number }[] = [];
  const tEnd = n * T;
  const released = idleBefore > 0;
  // Start level: driven at bits[0] long before t = 0, or released at the bias voltage.
  const v0 = released ? vIdle : amp * settled * level(0);
  if (released) events.push({ at: 0, dv: (amp * settled * level(0) - vIdle) / settled });
  for (let k = 1; k < n; k++) if (level(k) !== level(k - 1)) events.push({ at: k * T, dv: amp * (level(k) - level(k - 1)) });
  if (idleAfter > 0) events.push({ at: tEnd, dv: (vIdle - amp * settled * level(n - 1)) / settled });

  // Sample times: a regular grid plus a dense burst after every event.
  const spb = Math.max(4, Math.round(opts.samplesPerBit ?? 40));
  const tStart = -idleBefore * T;
  const tStop = tEnd + idleAfter * T;
  const times: number[] = [];
  const total = Math.round(((tStop - tStart) / T) * spb);
  for (let i = 0; i <= total; i++) times.push(tStart + (i * (tStop - tStart)) / total);
  const span = sr.h.length * sr.dt;
  const stride = Math.max(1, Math.ceil(sr.h.length / 160));
  for (const ev of events) {
    for (let i = 0; i < sr.h.length; i += stride) {
      const t = ev.at + i * sr.dt;
      if (t > tStop || t > ev.at + Math.min(span, 4 * T)) break;
      times.push(t);
    }
  }
  times.sort((a, b) => a - b);
  const t: number[] = [];
  const v: number[] = [];
  for (const ti of times) {
    if (t.length && ti - t[t.length - 1] < 1e-12) continue;
    let sum = v0;
    for (const ev of events) if (ti >= ev.at) sum += ev.dv * hAt(sr, ti - ev.at);
    t.push(ti);
    v.push(sum);
  }
  return { t, v, bitTimeS: T, delayS: pathLengthM(seg, driver, probe) * RS485.PROPAGATION_S_PER_M, thresholdV: RS485.RECEIVER_THRESHOLD_V };
}

// ------------------------------------------------------------------------------ zh-TW texts

export interface IssueText {
  /** Short heading. */
  title: string;
  /** What is wrong and what it does to the signal. */
  text: string;
  /** What to do about it. */
  fix: string;
}

const num = (x: unknown, digits = 0): string => (typeof x === 'number' && Number.isFinite(x) ? x.toFixed(digits) : String(x ?? ''));

/**
 * Traditional-Chinese explanation of an issue for learners. Pass the issue object to get its
 * numbers woven into the text, or just the code for the generic wording.
 */
export function describeIssue(issue: Rs485Issue | Rs485IssueCode): IssueText {
  const code = typeof issue === 'string' ? issue : issue.code;
  const d: Record<string, number | string | boolean> = typeof issue === 'string' ? {} : issue.data;
  const who = typeof issue === 'string' || !issue.nodeId ? '' : `「${issue.nodeId}」`;
  switch (code) {
    case 'no-termination': return {
      title: '沒有終端電阻',
      text: '匯流排兩端都沒有終端電阻，訊號到了電纜盡頭會整個反射回來，在示波器上看到過衝與振鈴。電纜越長、鮑率越高，反射越可能在取樣點還沒平息。',
      fix: '在電纜的兩個實體端點各接一顆與特性阻抗相同（約 120 Ω）的終端電阻。',
    };
    case 'single-termination': return {
      title: '只有一端有終端電阻',
      text: '只有一端接了終端電阻，另一端仍是開路，往那一端傳的訊號還是會反射。',
      fix: '在另一個端點也接上終端電阻，兩端各一顆。',
    };
    case 'over-terminated': return {
      title: '終端電阻太多',
      text: `匯流排上有 ${num(d.count)} 顆終端電阻，並聯後負載只剩約 ${num(d.loadOhm)} Ω，驅動器的差動電壓被拉低到約 ${num(d.driveVoltage, 2)} V（標準要求至少 1.5 V），雜訊餘裕變小。`,
      fix: '只保留電纜兩端的兩顆，把中間設備上的終端電阻開關關掉。',
    };
    case 'termination-not-at-ends': return {
      title: '終端電阻不在端點',
      text: `設備${who}上的終端電阻不在電纜端點（離端點約 ${num(d.distanceFromEndM)} m）。它在線路中間造成阻抗不連續，而真正的端點仍然開路，反射並沒有被吸收。`,
      fix: '把終端電阻移到電纜最遠的兩個端點。',
    };
    case 'idle-undefined': return {
      title: '閒置狀態不確定',
      text: `沒有設備發送時，線上的差動電壓只有 ${num(Number(d.idleVoltage) * 1000)} mV，達不到接收器需要的 +200 mV。接收器輸出可能亂跳，被誤認成起始位元，在訊框前後多出雜訊字元，造成偶發的逾時與 CRC 錯誤。`,
      fix: Number(d.biasCount) > 0
        ? '偏壓已經啟用但仍然不足：先檢查終端電阻是不是裝太多（只要線路兩端各一個），多出來的終端會把閒置電壓拉低；再確認偏壓不是接在 A/B 對調的設備上。'
        : '在一個位置（通常是主站）啟用偏壓電阻：D1(B/+) 上拉、D0(A/−) 下拉；或改用具 fail-safe 功能的收發器。若偏壓接在 A/B 對調的設備上，先把線對調回來。',
    };
    case 'multiple-bias': return {
      title: '偏壓電阻重複',
      text: `有 ${num(d.count)} 台設備同時啟用偏壓電阻。它們並聯後加重驅動器負擔；Modbus 規範要求整條匯流排只在一個位置加偏壓。`,
      fix: '只保留一組偏壓（通常在主站），其餘關閉。',
    };
    case 'too-many-unit-loads': return {
      title: '設備負載超過 32 個單位負載',
      text: `接收器合計 ${num(d.unitLoads, 2)} 個單位負載，加上偏壓電阻折算後為 ${num(d.equivalentLoads, 2)}，超過標準驅動器能推動的 32 個。訊號振幅與共模範圍都會不足。`,
      fix: '改用 1/2、1/4 或 1/8 單位負載的收發器，或用中繼器（repeater）把匯流排分成兩段。',
    };
    case 'stub-too-long': return {
      title: '支線太長',
      text: `設備${who}的支線長 ${num(d.stubM, 1)} m，超過建議的 ${num(d.limitM, 1)} m。支線是一段沒有終端的分岔，會把訊號反射回主幹。`,
      fix: '把主幹電纜直接拉到設備端子再接往下一台（菊鏈），讓支線盡量短。',
    };
    case 'too-long-for-baud': return {
      title: '電纜對這個鮑率來說太長',
      text: `電纜長 ${num(d.lengthM)} m，但在 ${num(d.baud)} bit/s 下經驗上限約 ${num(d.maxLengthM)} m（低速最長 1200 m，之後長度 × 鮑率 ≲ 10⁸）。訊號邊緣被電纜拖慢、振幅衰減，位元開始互相干擾。`,
      fix: '降低鮑率、縮短電纜，或在中途加中繼器。',
    };
    case 'star-topology': return {
      title: '星狀接線',
      text: '多條電纜從同一點分出去，每一條的盡頭都會反射，而且無法用兩顆終端電阻同時匹配所有分支。',
      fix: '改成一條主幹、設備一台接一台的菊鏈接法；確實需要分支時使用 RS-485 集線器或中繼器。',
    };
    case 'polarity-swapped': return {
      title: 'A/B 線接反',
      text: `設備${who}的兩條訊號線對調了。它收到的每個位元都是反的，自己送出的也是反的，所以完全無法通訊（主站只會看到逾時）。`,
      fix: '把這台設備的 A 與 B（D0 與 D1）對調。注意各廠牌的 A/B 標示可能相反，以 +／− 或 D1／D0 為準。',
    };
  }
}
