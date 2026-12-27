/**
 * DOM-free helpers of the UART lesson: the decode challenge, noise on one character and a
 * receiver whose settings do not match the sender. All waveforms and all receiving go through
 * `@/sim/serial`, so what the scenes show is what a real UART would do.
 */
import {
  bitTime, describeUartChar, encodeUart, frameTimeMs, sampleUart,
  type UartBitCell, type UartChar, type UartConfig, type Waveform, type WaveformEdge,
} from '@/sim/serial';

export const CFG_9600_8N1: Readonly<UartConfig> = Object.freeze({ baud: 9600, dataBits: 8, parity: 'N', stopBits: 1 });

/** The service port of TC1 in the mismatch scene: somebody changed it from the factory default. */
export const TC1_PORT: Readonly<UartConfig> = Object.freeze({ baud: 19200, dataBits: 8, parity: 'E', stopBits: 1 });
export const FACTORY_DEFAULT: Readonly<UartConfig> = CFG_9600_8N1;
export const TC1_LINE = 'TEMP=25.3\r\n';

/** Size and deadline of the transfer in the `fast-enough` task. */
export const TRANSFER_BYTES = 256;
export const TRANSFER_LIMIT_MS = 200;

/** Reverse the bit order of a byte: what you get when a waveform is copied left to right. */
export function reverseBits(byte: number): number {
  let r = 0;
  for (let i = 0; i < 8; i++) if (byte & (1 << i)) r |= 0x80 >> i;
  return r;
}

/**
 * Bytes of the decode challenge: printable, not symmetric (so reading the waveform MSB-first
 * gives a different value) and not reachable by switching the answer bits on one after another.
 */
export const MYSTERY_BYTES: readonly number[] = [0x4b, 0x65, 0x37, 0x52, 0x6d];

export function isPrintable(byte: number): boolean { return byte >= 0x20 && byte <= 0x7e; }

/** `'K'` for printable bytes, `''` otherwise. */
export function charLabel(byte: number): string { return isPrintable(byte) ? `'${String.fromCharCode(byte)}'` : ''; }

/** Short cell labels that still fit into a 20 px wide bit cell. */
export function shortLabel(cell: UartBitCell): string {
  if (cell.kind === 'start') return '起';
  if (cell.kind === 'stop') return '停';
  return cell.label;
}

/** What the learner's answer to the decode challenge means. */
export type DecodeVerdict = 'correct' | 'reversed' | 'inverted' | 'wrong';
export function judgeDecode(answer: number, mystery: number): DecodeVerdict {
  if (answer === mystery) return 'correct';
  if (answer === reverseBits(mystery)) return 'reversed';
  if (answer === (~mystery & 0xff) || answer === (~reverseBits(mystery) & 0xff)) return 'inverted';
  return 'wrong';
}

/** True when the settings meet the `fast-enough` task: 8E1 and the transfer fits the deadline. */
export function fastEnough(cfg: UartConfig): boolean {
  return cfg.dataBits === 8 && cfg.parity === 'E' && cfg.stopBits === 1 && frameTimeMs(TRANSFER_BYTES, cfg) < TRANSFER_LIMIT_MS;
}

// ------------------------------------------------------------------ noise on one character

/** Bit cells of one character as they appear on the line when noise inverts the cells in `flips`. */
export function noisyCells(byte: number, cfg: UartConfig, flips: ReadonlySet<number>): UartBitCell[] {
  return describeUartChar(byte, cfg).map((c, i) => (flips.has(i) ? { ...c, level: (c.level ? 0 : 1) as 0 | 1 } : c));
}

/** Line waveform (idle high) of a row of bit cells. */
export function cellsToWaveform(cells: readonly UartBitCell[], idleAfter: number): Waveform {
  const edges: WaveformEdge[] = [];
  let level: 0 | 1 = 1;
  for (const c of cells) {
    if (c.level !== level) { level = c.level; edges.push({ t: c.t0, level }); }
  }
  const end = cells.length ? cells[cells.length - 1].t1 : 0;
  if (level !== 1) edges.push({ t: end, level: 1 });
  return { initial: 1, edges, endTime: end + idleAfter };
}

export interface NoiseResult {
  sent: number;
  /** Data bits as the receiver read them; null when it did not see a character at all. */
  received: number | null;
  /** Number of bit cells the noise inverted. */
  flips: number;
  parityEnabled: boolean;
  parityError: boolean;
  framingError: boolean;
  /** The receiver knows that something is wrong. */
  detected: boolean;
  /** The data the receiver holds differs from what was sent. */
  corrupted: boolean;
}

/** Send one character through a line where noise inverts the given bit cells; a real UART receives it. */
export function sendWithNoise(byte: number, cfg: UartConfig, flips: ReadonlySet<number>): NoiseResult {
  const wave = cellsToWaveform(noisyCells(byte, cfg, flips), 3 * bitTime(cfg));
  const c: UartChar | undefined = sampleUart(wave, cfg).chars[0];
  const parityError = !!c?.parityError;
  const framingError = !!c?.framingError;
  const received = c ? c.value : null;
  return {
    sent: byte, received, flips: flips.size, parityEnabled: cfg.parity !== 'N',
    parityError, framingError, detected: parityError || framingError || !c, corrupted: received !== byte,
  };
}

/** Task rule: one inverted bit, and the parity check caught it. */
export function caughtByParity(r: NoiseResult | null): boolean {
  return !!r && r.parityEnabled && r.flips === 1 && r.parityError;
}

/** Task rule: several inverted bits, the receiver noticed nothing and holds wrong data. */
export function slippedThrough(r: NoiseResult | null): boolean {
  return !!r && r.parityEnabled && r.flips >= 2 && !r.detected && r.corrupted;
}

// ------------------------------------------------------------------ mismatched receiver

export interface LineResult {
  chars: UartChar[];
  /** Received characters as a terminal would show them (non-printable bytes as `<0F>`). */
  text: string;
  parityErrors: number;
  framingErrors: number;
  /** Every byte arrived unchanged, in the right number. */
  sameBytes: boolean;
  /** Same bytes and no error flags: this line was really received correctly. */
  ok: boolean;
}

export function lineBytes(text: string): number[] { return [...text].map((ch) => ch.charCodeAt(0) & 0xff); }

export function lineWaveform(tx: UartConfig = TC1_PORT, text: string = TC1_LINE): Waveform {
  return encodeUart(lineBytes(text), tx);
}

export function renderReceived(values: readonly number[]): string {
  return values.map((v) => {
    if (v === 0x0d) return '\\r';
    if (v === 0x0a) return '\\n';
    return isPrintable(v) ? String.fromCharCode(v) : `<${v.toString(16).toUpperCase().padStart(2, '0')}>`;
  }).join('');
}

/** Receive one line of the sender with the receiver's own settings. */
export function receiveLine(rx: UartConfig, tx: UartConfig = TC1_PORT, text: string = TC1_LINE): LineResult {
  const bytes = lineBytes(text);
  const { chars } = sampleUart(lineWaveform(tx, text), rx);
  const parityErrors = chars.filter((c) => c.parityError).length;
  const framingErrors = chars.filter((c) => c.framingError).length;
  const sameBytes = chars.length === bytes.length && chars.every((c, i) => c.value === bytes[i]);
  return {
    chars, text: renderReceived(chars.map((c) => c.value)), parityErrors, framingErrors, sameBytes,
    ok: sameBytes && parityErrors === 0 && framingErrors === 0,
  };
}

/** Times of the level changes of a waveform inside a window, in ascending order. */
export function edgeTimes(wave: Waveform, from: number, to: number): number[] {
  return wave.edges.map((e) => e.t).filter((t) => t >= from && t <= to);
}

/** The standard baud rate whose bit time is within 3 % of `dt` seconds, or null. */
export function baudFromPulse(dt: number, rates: readonly number[]): number | null {
  if (!(dt > 0)) return null;
  const f = 1 / dt;
  for (const r of rates) if (Math.abs(f - r) / r < 0.03) return r;
  return null;
}
