/**
 * Asynchronous serial characters (UART) as logic-level waveforms.
 *
 * A transmitter turns bytes into level changes on a line that idles high (mark): start bit 0,
 * data bits least-significant first, an optional parity bit, then 1 or 2 stop bits at 1.
 * A receiver knows nothing but its own settings: it waits for a falling edge, checks half a bit
 * later that the line is still low, then samples once per bit time. `sampleUart` does exactly
 * that, so a baud-rate, parity or data-length mismatch produces the same garbage and error
 * flags a real device shows — nothing is looked up.
 *
 * Times are in seconds; the `…Ms` helpers return milliseconds.
 */
import { createRng, type Rng } from '../util';

export type Parity = 'N' | 'E' | 'O';

export interface UartConfig {
  /** Bits per second. */
  baud: number;
  dataBits: 7 | 8;
  /** N = none, E = even, O = odd. */
  parity: Parity;
  stopBits: 1 | 2;
}

/** Baud rates offered by most serial devices. Modbus requires 9600 and 19200 to be supported. */
export const STANDARD_BAUD_RATES = [1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200] as const;

/**
 * Default serial settings of Modbus RTU (Modbus over Serial Line V1.02 §2.5.1): 19200 bit/s,
 * 8 data bits, even parity, 1 stop bit. An RTU character is always 11 bits, so "no parity"
 * officially means two stop bits (8N2); many devices nevertheless offer the 10-bit 8N1.
 */
export const MODBUS_DEFAULT_UART: Readonly<UartConfig> = Object.freeze({ baud: 19200, dataBits: 8, parity: 'E', stopBits: 1 });

/** `{ baud: 19200, dataBits: 8, parity: 'E', stopBits: 1 }` → `"19200 8E1"`. */
export function formatUartConfig(cfg: UartConfig): string {
  return `${cfg.baud} ${cfg.dataBits}${cfg.parity}${cfg.stopBits}`;
}

/**
 * Parse `"19200 8E1"`, `"9600,8,N,1"`, `"9600-8-n-2"`, `"115200/8O1"` …
 * Returns `null` when the text is not a valid setting (data bits 7 or 8, parity N/E/O, stop bits 1 or 2).
 */
export function parseUartConfig(text: string): UartConfig | null {
  const m = /^\s*(\d+)[\s,/-]+([78])[\s,/-]*([NEOneo])[\s,/-]*([12])\s*$/.exec(text);
  if (!m) return null;
  const baud = Number(m[1]);
  if (!(baud > 0)) return null;
  return { baud, dataBits: Number(m[2]) as 7 | 8, parity: m[3].toUpperCase() as Parity, stopBits: Number(m[4]) as 1 | 2 };
}

/** Bits on the wire per character: start + data + parity (if any) + stop. 8E1 → 11, 8N1 → 10. */
export function charBits(cfg: UartConfig): number {
  return 1 + cfg.dataBits + (cfg.parity === 'N' ? 0 : 1) + cfg.stopBits;
}

/** Duration of one bit in seconds. 9600 bit/s → 104.17 µs. */
export function bitTime(cfg: UartConfig): number {
  return 1 / cfg.baud;
}

/** Duration of one character in seconds. 9600 8E1 → 1.1458 ms. */
export function charTime(cfg: UartConfig): number {
  return charBits(cfg) / cfg.baud;
}

/** Time to send `nBytes` characters back to back, in milliseconds. */
export function frameTimeMs(nBytes: number, cfg: UartConfig): number {
  return (nBytes * charBits(cfg) * 1000) / cfg.baud;
}

/**
 * The two silent intervals of Modbus RTU framing, in milliseconds.
 *
 * - `t35Ms`: frames are separated by at least 3.5 character times of silence.
 * - `t15Ms`: inside a frame, the gap between two characters must stay below 1.5 character times.
 *
 * Above 19200 bit/s the specification recommends fixed values instead (1.750 ms and 0.750 ms),
 * because the per-character interrupts would otherwise load the CPU too heavily.
 * The character time used here is that of the given settings (11 bits for 8E1 / 8O1 / 8N2).
 */
export function modbusRtuGaps(cfg: UartConfig): { t15Ms: number; t35Ms: number } {
  if (cfg.baud > 19200) return { t15Ms: 0.75, t35Ms: 1.75 };
  const charMs = charTime(cfg) * 1000;
  return { t15Ms: 1.5 * charMs, t35Ms: 3.5 * charMs };
}

/** Names of the settings in which two configurations differ (empty when they match). */
export function uartMismatch(a: UartConfig, b: UartConfig): (keyof UartConfig)[] {
  return (['baud', 'dataBits', 'parity', 'stopBits'] as const).filter((k) => a[k] !== b[k]);
}

/** The parity bit a transmitter appends to `value` (`null` for no parity). Even parity makes the number of 1s even. */
export function parityBit(value: number, cfg: UartConfig): 0 | 1 | null {
  if (cfg.parity === 'N') return null;
  let ones = 0;
  for (let i = 0; i < cfg.dataBits; i++) ones += (value >> i) & 1;
  const even = (ones & 1) as 0 | 1;
  return cfg.parity === 'E' ? even : ((even ^ 1) as 0 | 1);
}

// ------------------------------------------------------------------------------- waveforms

export interface WaveformEdge {
  /** Time of the level change in seconds. */
  t: number;
  /** Level from this time on. */
  level: 0 | 1;
}

/** A logic-level line as a list of level changes. Idle (mark) is 1. */
export interface Waveform {
  /** Level before the first edge. */
  initial: 0 | 1;
  /** Level changes in ascending time order. */
  edges: WaveformEdge[];
  /** End of the described time span; the line keeps its last level until then. */
  endTime: number;
}

export interface EncodeOptions {
  /** Time of the first start bit in seconds (default 0). The line idles before it. */
  startTime?: number;
  /**
   * Idle bit times inserted after each character (default 0: characters back to back, as inside a
   * Modbus RTU frame). A function receives the character index, to shape individual gaps.
   */
  idleBits?: number | ((index: number) => number);
  /** Invert every level, as a receiver sees a differential pair whose A and B wires are swapped. */
  invert?: boolean;
}

/**
 * Encode bytes into a waveform using the transmitter's settings.
 * With 7 data bits only the low seven bits of each byte are sent.
 */
export function encodeUart(bytes: ArrayLike<number>, cfg: UartConfig, opts: EncodeOptions = {}): Waveform {
  const T = bitTime(cfg);
  const t0 = opts.startTime ?? 0;
  const edges: WaveformEdge[] = [];
  let level: 0 | 1 = 1;
  let bitPos = 0; // position of the next bit in bit times from t0
  const put = (lv: 0 | 1, nBits: number) => {
    if (lv !== level) { edges.push({ t: t0 + bitPos * T, level: lv }); level = lv; }
    bitPos += nBits;
  };
  for (let i = 0; i < bytes.length; i++) {
    const value = bytes[i] & (cfg.dataBits === 7 ? 0x7f : 0xff);
    put(0, 1);
    for (let b = 0; b < cfg.dataBits; b++) put(((value >> b) & 1) as 0 | 1, 1);
    const p = parityBit(value, cfg);
    if (p !== null) put(p, 1);
    const gap = typeof opts.idleBits === 'function' ? opts.idleBits(i) : opts.idleBits ?? 0;
    put(1, cfg.stopBits + Math.max(0, gap));
  }
  const wave: Waveform = { initial: 1, edges, endTime: t0 + bitPos * T };
  return opts.invert ? invertWaveform(wave) : wave;
}

/** The same waveform with every level inverted (what swapped A/B wires do to a differential signal). */
export function invertWaveform(w: Waveform): Waveform {
  return { initial: (1 - w.initial) as 0 | 1, edges: w.edges.map((e) => ({ t: e.t, level: (1 - e.level) as 0 | 1 })), endTime: w.endTime };
}

/** Level of the line at time `t` (an edge exactly at `t` has already taken effect). */
export function levelAt(w: Waveform, t: number): 0 | 1 {
  let lo = 0, hi = w.edges.length; // first edge with edge.t > t
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (w.edges[mid].t <= t) lo = mid + 1; else hi = mid;
  }
  return lo === 0 ? w.initial : w.edges[lo - 1].level;
}

/** Points of a step plot: `[time, level]` pairs with both corners of every edge, from `from` to `to`. */
export function waveformSteps(w: Waveform, from = 0, to: number = w.endTime): [number, number][] {
  const pts: [number, number][] = [[from, levelAt(w, from)]];
  for (const e of w.edges) {
    if (e.t <= from || e.t > to) continue;
    const prev = pts[pts.length - 1][1];
    if (e.level === prev) continue;
    pts.push([e.t, prev], [e.t, e.level]);
  }
  pts.push([to, pts[pts.length - 1][1]]);
  return pts;
}

/** The same waveform moved by `dt` seconds (positive = later). */
export function shiftWaveform(w: Waveform, dt: number): Waveform {
  return { initial: w.initial, edges: w.edges.map((e) => ({ t: e.t + dt, level: e.level })), endTime: w.endTime + dt };
}

/** A transmitter that drives a shared half-duplex line from `from` to `to` (seconds) and releases it otherwise. */
export interface DrivenWaveform {
  wave: Waveform;
  from: number;
  to: number;
}

/**
 * What a receiver sees on a shared line (RS-485) when several transmitters are active.
 *
 * While nobody drives, the line shows `idle` (1 on a correctly biased bus). While all active
 * drivers agree, the line follows them. While two drivers fight (one sends 1, the other 0) the
 * differential voltage collapses towards zero and the receiver, which has hysteresis, keeps its
 * previous output — so the result is a mixture of both frames that fails its CRC. This is the
 * mechanism behind the "two slaves with the same address" symptom.
 */
export function superposeWaveforms(sources: DrivenWaveform[], idle: 0 | 1 = 1): Waveform {
  const times = new Set<number>();
  let endTime = 0;
  for (const s of sources) {
    times.add(s.from); times.add(s.to);
    for (const e of s.wave.edges) if (e.t > s.from && e.t < s.to) times.add(e.t);
    endTime = Math.max(endTime, s.to);
  }
  const edges: WaveformEdge[] = [];
  let level: 0 | 1 = idle;
  for (const t of [...times].sort((a, b) => a - b)) {
    let ones = 0, zeros = 0;
    for (const s of sources) {
      if (t < s.from || t >= s.to) continue;
      if (levelAt(s.wave, t)) ones++; else zeros++;
    }
    const next: 0 | 1 = ones + zeros === 0 ? idle : zeros === 0 ? 1 : ones === 0 ? 0 : level;
    if (next !== level) { edges.push({ t, level: next }); level = next; }
  }
  return { initial: idle, edges, endTime };
}

// ------------------------------------------------------------------------------- receiver

/**
 * A real UART finds the start edge on a clock of 16 samples per bit, so it notices the edge up
 * to 1/16 bit late. We use the mean, 1/32 bit: every sampling instant sits that much after the
 * exact centre of its bit. (It also keeps the simulation away from knife-edge cases such as a
 * receiver at exactly half the transmitter's baud rate, whose samples would otherwise fall
 * exactly on bit boundaries.)
 */
export const RX_EDGE_LATENCY_BITS = 1 / 32;

export interface UartChar {
  /** The data bits as the receiver read them (least-significant bit first on the wire). */
  value: number;
  /** Time of the falling edge the receiver took for the start bit. */
  startTime: number;
  /** Nominal end of the character by the receiver's own settings (`startTime` + one character time). */
  endTime: number;
  /** Sampled levels in wire order: start, data bits, parity (if configured), first stop bit. */
  bits: (0 | 1)[];
  /** Instants at which those bits were sampled. */
  sampleTimes: number[];
  /** The parity bit does not match the data bits. */
  parityError: boolean;
  /** The line was not high where the stop bit should be. */
  framingError: boolean;
}

export interface SampleOptions {
  /** Ignore everything before this time (default: start of the waveform). */
  from?: number;
  /** Probability that a sampled bit is read wrong (line noise, unsettled reflections). Default 0. */
  bitErrorRate?: number;
  /** Random source for `bitErrorRate`; a fixed-seed generator is used when omitted. */
  rng?: Rng;
}

/**
 * Receive a waveform with the receiver's own settings.
 *
 * For every falling edge found while hunting: confirm the start bit half a bit later (a line
 * that is high again was only a glitch), sample each data bit at its centre, then the parity bit
 * and the first stop bit. Hunting resumes right after the stop-bit sample, so after a framing
 * error the receiver may lock onto a data edge of the same or the next character — the cascade
 * of garbage a wrong baud rate causes.
 *
 * Like most UART chips, the receiver checks only the first stop bit even when two are configured.
 */
export function sampleUart(waveform: Waveform, cfg: UartConfig, opts: SampleOptions = {}): { chars: UartChar[] } {
  const T = bitTime(cfg);
  const latency = RX_EDGE_LATENCY_BITS * T;
  const ber = opts.bitErrorRate ?? 0;
  const rng = ber > 0 ? opts.rng ?? createRng(0x5eed) : null;
  const hasParity = cfg.parity !== 'N';
  const nSamples = 1 + cfg.dataBits + (hasParity ? 1 : 0) + 1;
  const edges = waveform.edges;
  const chars: UartChar[] = [];
  let huntFrom = opts.from ?? -Infinity;
  let i = 0;
  while (i < edges.length) {
    const e = edges[i];
    const before = i === 0 ? waveform.initial : edges[i - 1].level;
    if (e.t < huntFrom || e.level !== 0 || before !== 1) { i++; continue; }
    // Candidate start bit: sample start, data, parity and stop at their (slightly late) centres.
    const bits: (0 | 1)[] = [];
    const sampleTimes: number[] = [];
    let j = i; // moving pointer: last edge at or before the sampling instant
    for (let k = 0; k < nSamples; k++) {
      const ts = e.t + latency + (k + 0.5) * T;
      while (j + 1 < edges.length && edges[j + 1].t <= ts) j++;
      let lv = edges[j].level;
      if (rng && rng.chance(ber)) lv = (1 - lv) as 0 | 1;
      bits.push(lv);
      sampleTimes.push(ts);
      if (k === 0 && lv !== 0) break; // not a start bit after all
    }
    if (bits[0] !== 0) { i++; continue; }
    let value = 0, ones = 0;
    for (let b = 0; b < cfg.dataBits; b++) { value |= bits[1 + b] << b; ones += bits[1 + b]; }
    let parityError = false;
    if (hasParity) {
      const total = ones + bits[1 + cfg.dataBits];
      parityError = (total & 1) !== (cfg.parity === 'E' ? 0 : 1);
    }
    const framingError = bits[nSamples - 1] !== 1;
    chars.push({ value, startTime: e.t, endTime: e.t + charBits(cfg) * T, bits, sampleTimes, parityError, framingError });
    huntFrom = sampleTimes[nSamples - 1];
    i++;
  }
  return { chars };
}

// ------------------------------------------------------------------------------- annotation

export interface UartBitCell {
  kind: 'start' | 'data' | 'parity' | 'stop';
  /** `Start`, `D0` … `D7`, `P`, `Stop` (or `Stop 1` / `Stop 2`). */
  label: string;
  level: 0 | 1;
  /** Start and end of the bit cell in seconds. */
  t0: number;
  t1: number;
  /** Data bit number (0 = least significant) for `kind: 'data'`. */
  index?: number;
}

/**
 * The bit cells of one character with labels and times, for an annotated diagram.
 * `describeUartChar(0x41, { baud: 9600, dataBits: 8, parity: 'E', stopBits: 1 })` gives
 * Start(0) D0(1) D1(0) D2(0) D3(0) D4(0) D5(0) D6(1) D7(0) P(0) Stop(1).
 */
export function describeUartChar(byte: number, cfg: UartConfig, startTime = 0): UartBitCell[] {
  const T = bitTime(cfg);
  const value = byte & (cfg.dataBits === 7 ? 0x7f : 0xff);
  const cells: UartBitCell[] = [];
  const add = (kind: UartBitCell['kind'], label: string, level: 0 | 1, index?: number) => {
    const t0 = startTime + cells.length * T;
    cells.push({ kind, label, level, t0, t1: t0 + T, ...(index === undefined ? {} : { index }) });
  };
  add('start', 'Start', 0);
  for (let b = 0; b < cfg.dataBits; b++) add('data', `D${b}`, ((value >> b) & 1) as 0 | 1, b);
  const p = parityBit(value, cfg);
  if (p !== null) add('parity', 'P', p);
  for (let s = 0; s < cfg.stopBits; s++) add('stop', cfg.stopBits === 1 ? 'Stop' : `Stop ${s + 1}`, 1);
  return cells;
}
