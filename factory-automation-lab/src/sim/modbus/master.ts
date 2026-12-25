/**
 * A polling Modbus master (client), the way a PLC or SCADA driver works: a list of read
 * requests, each with its own interval, executed strictly one after the other because a serial
 * bus carries only one conversation at a time.
 *
 * The master owns no clock. Call `tick(nowMs)` with the simulated time; it performs every poll
 * that would have fitted in the time up to `nowMs`. The transport (an `RtuBus`, or a
 * `ModbusTcpClient` towards a device or gateway) decides how long each transaction takes.
 */
import { charBits, frameTimeMs, modbusRtuGaps, type UartConfig } from '../serial/uart';
import { expectedRtuResponseLength } from './adu';
import { buildRequest, type ModbusRequest, type ModbusResponse } from './pdu';
import type { TransactionStatus } from './rtuBus';

/** The part of a transaction result the master needs. `RtuTransaction` and `TcpTransaction` both fit. */
export interface TransportTransaction {
  /** Time at which the request went out, ms. */
  startMs: number;
  /** From the first request bit until the master is done with it, ms. */
  totalMs: number;
  status: TransactionStatus;
  exceptionCode?: number;
  detail: string;
  response?: { pdu: number[]; parsed?: ModbusResponse };
}

/** Something that can carry a request to a unit and bring back the result. `RtuBus` and `ModbusTcpClient` fit. */
export interface ModbusTransport {
  transact(unitId: number, requestPdu: ArrayLike<number>, opts?: { timeoutMs?: number; atMs?: number }): TransportTransaction;
  /** Silent interval the transport needs between two frames, ms (3.5 character times on RTU, 0 on TCP). */
  readonly interFrameMs: number;
}

export interface PollItem {
  /** Your name for this poll, unique within the master. */
  id: string;
  unitId: number;
  /** Read function: 1 coils, 2 discrete inputs, 3 holding registers, 4 input registers. */
  fc: 1 | 2 | 3 | 4;
  /** 0-based protocol address of the first item. */
  address: number;
  quantity: number;
  /** Desired time between two polls of this item, ms. 0 = as fast as the bus allows. */
  intervalMs: number;
  /** Set false to skip the item without removing it. Default true. */
  enabled?: boolean;
}

export interface PollStats {
  /** Polls started (retries not counted). */
  polls: number;
  /** Polls that ended with a normal response. */
  ok: number;
  /** Polls answered with an exception response. */
  exceptions: number;
  /** Polls that failed even after all retries. */
  failures: number;
  /** Attempts that timed out / had a CRC error / were otherwise unusable (every attempt counts). */
  timeouts: number;
  crcErrors: number;
  frameErrors: number;
  /** Extra attempts made. */
  retries: number;
  /** Failed polls in a row; 0 after a success or an exception. */
  consecutiveFailures: number;
  lastStatus: TransactionStatus | null;
  /** Exception code of the last poll, if it ended with one. */
  lastException: number | null;
  /** Values of the last successful poll: registers as 0…65535, bits as 0/1. They go stale when polls fail! */
  lastValues: number[] | null;
  /** Time at which `lastValues` was received, ms. */
  lastUpdateMs: number | null;
  /** Time at which the last poll started, ms. */
  lastStartMs: number | null;
  /** Duration of the last poll including retries, ms. */
  lastDurationMs: number | null;
  /** Time between the starts of the last two polls, ms: compare with `intervalMs` to see whether the bus keeps up. */
  actualIntervalMs: number | null;
}

export interface MasterTransaction {
  /** The poll item this belongs to, or `null` for a one-off request. */
  itemId: string | null;
  /** 1 for the first attempt, 2 for the first retry … */
  attempt: number;
  unitId: number;
  requestPdu: number[];
  result: TransportTransaction;
}

export interface ModbusMasterOptions {
  /** Response timeout per attempt, ms. Default 1000. */
  timeoutMs?: number;
  /** Extra attempts after a timeout, CRC error or frame error. Default 2. An exception response is never retried. */
  retries?: number;
  /** Additional pause between two transactions on top of the transport's own silent interval, ms. Default 0. */
  interPollDelayMs?: number;
}

const emptyStats = (): PollStats => ({
  polls: 0, ok: 0, exceptions: 0, failures: 0, timeouts: 0, crcErrors: 0, frameErrors: 0, retries: 0, consecutiveFailures: 0,
  lastStatus: null, lastException: null, lastValues: null, lastUpdateMs: null, lastStartMs: null, lastDurationMs: null, actualIntervalMs: null,
});

interface Entry { item: PollItem; stats: PollStats; dueMs: number; seq: number }

export class ModbusMaster {
  timeoutMs: number;
  retries: number;
  interPollDelayMs: number;
  /** Time at which the master can send its next request, ms. */
  freeAtMs = 0;
  private entries: Entry[] = [];
  private seq = 0;

  constructor(readonly transport: ModbusTransport, opts: ModbusMasterOptions = {}) {
    this.timeoutMs = opts.timeoutMs ?? 1000;
    this.retries = Math.max(0, Math.floor(opts.retries ?? 2));
    this.interPollDelayMs = opts.interPollDelayMs ?? 0;
  }

  /** Add a poll item (replaces an item with the same id). It becomes due immediately. */
  addPoll(item: PollItem): void {
    this.removePoll(item.id);
    this.entries.push({ item: { ...item }, stats: emptyStats(), dueMs: this.freeAtMs, seq: this.seq++ });
  }

  removePoll(id: string): void {
    this.entries = this.entries.filter((e) => e.item.id !== id);
  }

  /** Replace the whole poll list. */
  setPolls(items: PollItem[]): void {
    this.entries = [];
    for (const it of items) this.addPoll(it);
  }

  /** The poll list in the order it was added. */
  get polls(): PollItem[] {
    return this.entries.map((e) => e.item);
  }

  /** Statistics of one poll item. */
  stats(id: string): PollStats | undefined {
    return this.entries.find((e) => e.item.id === id)?.stats;
  }

  /** Forget all statistics (the poll list stays). */
  resetStats(): void {
    for (const e of this.entries) e.stats = emptyStats();
  }

  /**
   * Time one complete scan of all enabled items took most recently, ms: the sum of each item's
   * last duration (request + turnaround + response, or timeouts and retries) plus the pauses
   * between transactions. `null` until every enabled item has been polled once.
   *
   * If this is longer than an item's `intervalMs`, that item cannot be polled as often as asked.
   */
  get cycleTimeMs(): number | null {
    let sum = 0;
    for (const e of this.entries) {
      if (e.item.enabled === false) continue;
      if (e.stats.lastDurationMs === null) return null;
      sum += e.stats.lastDurationMs + this.gapMs;
    }
    return sum;
  }

  /** Pause between the end of one transaction and the start of the next, ms. */
  get gapMs(): number {
    return this.transport.interFrameMs + this.interPollDelayMs;
  }

  /**
   * Run the poll schedule up to `nowMs` and return the transactions performed, in order.
   * Items are served in the order they became due; an overloaded bus degrades into a
   * round-robin scan that is as fast as the devices allow.
   */
  tick(nowMs: number): MasterTransaction[] {
    const done: MasterTransaction[] = [];
    for (let guard = 0; guard < 100000; guard++) {
      let next: Entry | null = null;
      for (const e of this.entries) {
        if (e.item.enabled === false) continue;
        if (!next || e.dueMs < next.dueMs || (e.dueMs === next.dueMs && e.seq < next.seq)) next = e;
      }
      if (!next) break;
      const start = Math.max(next.dueMs, this.freeAtMs);
      if (start > nowMs) break;
      this.pollOnce(next, start, done);
    }
    return done;
  }

  private pollOnce(e: Entry, startMs: number, done: MasterTransaction[]): void {
    const { item, stats } = e;
    const pdu = buildRequest({ fc: item.fc, address: item.address, quantity: item.quantity });
    const outcome = this.run(item.unitId, pdu, startMs, item.id, done);
    const first = outcome.first, last = outcome.last;
    stats.polls++;
    stats.retries += outcome.attempts - 1;
    stats.timeouts += outcome.timeouts;
    stats.crcErrors += outcome.crcErrors;
    stats.frameErrors += outcome.frameErrors;
    stats.actualIntervalMs = stats.lastStartMs === null ? null : first.startMs - stats.lastStartMs;
    stats.lastStartMs = first.startMs;
    stats.lastDurationMs = last.startMs + last.totalMs - first.startMs;
    stats.lastStatus = last.status;
    stats.lastException = last.status === 'exception' ? last.exceptionCode ?? null : null;
    if (last.status === 'ok') {
      stats.ok++;
      stats.consecutiveFailures = 0;
      const parsed = last.response?.parsed;
      if (parsed && parsed.kind === 'registers') stats.lastValues = [...parsed.values];
      else if (parsed && parsed.kind === 'bits') stats.lastValues = parsed.values.slice(0, item.quantity).map((b) => (b ? 1 : 0));
      stats.lastUpdateMs = last.startMs + last.totalMs;
    } else if (last.status === 'exception') {
      stats.exceptions++;
      stats.consecutiveFailures = 0;
    } else {
      stats.failures++;
      stats.consecutiveFailures++;
    }
    // Next due time: keep the rhythm if possible, otherwise queue up behind the others.
    e.dueMs = Math.max(e.dueMs + Math.max(0, item.intervalMs), this.freeAtMs);
    e.seq = this.seq++;
  }

  /** One request with retries, starting no earlier than `startMs`. */
  private run(unitId: number, pdu: number[], startMs: number, itemId: string | null, done: MasterTransaction[]) {
    let attempts = 0, timeouts = 0, crcErrors = 0, frameErrors = 0;
    let first: TransportTransaction | null = null;
    let last!: TransportTransaction;
    let at = Math.max(startMs, this.freeAtMs);
    for (;;) {
      attempts++;
      last = this.transport.transact(unitId, pdu, { timeoutMs: this.timeoutMs, atMs: at });
      first ??= last;
      done.push({ itemId, attempt: attempts, unitId, requestPdu: pdu, result: last });
      at = last.startMs + last.totalMs + this.gapMs;
      this.freeAtMs = at;
      if (last.status === 'timeout') timeouts++;
      else if (last.status === 'crc-error') crcErrors++;
      else if (last.status === 'frame-error') frameErrors++;
      else break;
      if (attempts > this.retries) break;
    }
    return { attempts, timeouts, crcErrors, frameErrors, first: first!, last };
  }

  /**
   * Send a one-off request (typically a write) between polls, with the same timeout and retry
   * rules. It starts when the master is free, but not before `nowMs`.
   * Returns every attempt; the last one carries the final result.
   */
  execute(unitId: number, request: ModbusRequest | ArrayLike<number>, nowMs = 0): MasterTransaction[] {
    const pdu = 'fc' in request ? buildRequest(request) : Array.from(request, (b) => b & 0xff);
    const done: MasterTransaction[] = [];
    this.run(unitId, pdu, nowMs, null, done);
    return done;
  }
}

/**
 * Predicted duration of one healthy RTU transaction, ms:
 * request frame + 3.5 character times + the slave's processing time + response frame.
 * Add `modbusRtuGaps(cfg).t35Ms` for the silence before the next request.
 *
 * At 9600 8E1, reading 10 holding registers from a slave that needs 5 ms:
 * 8 bytes (9.17 ms) + 4.01 ms + 5 ms + 25 bytes (28.65 ms) = 46.8 ms.
 */
export function estimateRtuTransactionMs(requestPdu: ArrayLike<number>, cfg: UartConfig, responseDelayMs = 5): number {
  const requestBytes = requestPdu.length + 3;
  const responseBytes = expectedRtuResponseLength(requestPdu) ?? 5;
  return frameTimeMs(requestBytes, cfg) + modbusRtuGaps(cfg).t35Ms + responseDelayMs + frameTimeMs(responseBytes, cfg);
}

/**
 * Predicted time for one scan of a poll list on a healthy RTU bus, ms: the sum of all
 * transactions plus the 3.5-character silence (and any extra pause) after each of them.
 */
export function estimatePollCycleMs(items: PollItem[], cfg: UartConfig, opts: { responseDelayMs?: number; interPollDelayMs?: number } = {}): number {
  let sum = 0;
  for (const it of items) {
    if (it.enabled === false) continue;
    sum += estimateRtuTransactionMs(buildRequest({ fc: it.fc, address: it.address, quantity: it.quantity }), cfg, opts.responseDelayMs ?? 5)
      + modbusRtuGaps(cfg).t35Ms + (opts.interPollDelayMs ?? 0);
  }
  return sum;
}

/** Bits on the wire for a frame of `nBytes` — handy when explaining why 8E1 costs 11 bits per byte. */
export function frameBits(nBytes: number, cfg: UartConfig): number {
  return nBytes * charBits(cfg);
}
