/**
 * A Modbus RTU serial bus with one master and any number of slaves, simulated one transaction
 * at a time with real timing.
 *
 * Nothing here is a lookup table of symptoms. The request is turned into a waveform with the
 * MASTER's serial settings; each slave samples that waveform with ITS OWN settings, assembles
 * characters into a frame using the 3.5-character silence rule, checks parity, framing and CRC
 * and only then looks at the address. A slave that answers transmits a waveform of its own after
 * its turnaround time, and the master samples whatever is on the line — including two slaves
 * talking at once. So:
 *
 *   wrong baud rate / parity at a slave   → the slave cannot validate the frame, stays silent → timeout
 *   address nobody has, slave switched off → silence → timeout
 *   two slaves with the same address       → both answer, the frames collide → CRC or frame error
 *   A/B swapped at a slave                 → every bit inverted at that slave → timeout
 *   unsettled reflections, weak signal     → random bit errors → CRC errors and timeouts
 *   undefined idle state (no bias)         → stray characters next to frames → sporadic timeouts and CRC errors
 *   slave slower than the master's timeout → timeout, and the late answer disturbs the next request
 *   valid request the slave cannot fulfil  → exception response (a successful exchange at link level)
 */
import { createRng, hex4, hexBytes, type Rng } from '../util';
import {
  bitTime, charTime, encodeUart, formatUartConfig, invertWaveform, modbusRtuGaps, sampleUart, shiftWaveform, superposeWaveforms,
  type DrivenWaveform, type UartChar, type UartConfig, type Waveform,
} from '../serial/uart';
import { idleState, linkQuality, type LinkQuality, type Rs485Segment } from '../serial/rs485';
import { buildRtuFrame, parseRtuFrame } from './adu';
import { parseRequest, parseResponse, type ModbusResponse } from './pdu';
import type { ModbusSlave } from './slave';

export type TransactionStatus =
  /** A normal response arrived. */
  | 'ok'
  /** The slave answered with an exception response (see `exceptionCode`). */
  | 'exception'
  /** Nothing arrived within the timeout. */
  | 'timeout'
  /** A frame arrived but its CRC is wrong. */
  | 'crc-error'
  /** A frame arrived that is not a usable answer: parity/framing errors, too short, wrong address, wrong function or wrong length. */
  | 'frame-error'
  /** The request went to address 0; nobody answers a broadcast. */
  | 'broadcast';

export type RtuEventType =
  | 'request' | 'request-end'
  | 'slave-accept' | 'slave-discard' | 'slave-busy'
  | 'response' | 'response-end'
  | 'collision' | 'glitch'
  | 'master-rx' | 'timeout' | 'done';

export interface RtuEvent {
  /** Milliseconds since the first bit of the request. */
  tMs: number;
  /** `master`, `bus`, or the node id of a slave. */
  who: string;
  type: RtuEventType;
  /** Machine-readable reason where one applies (`crc-error`, `parity-error`, `framing-error`, `too-short`, `gap`, a status …). */
  code?: string;
  /** English description. */
  detail: string;
  /** Bytes involved, when applicable. */
  bytes?: number[];
  /** Node ids involved in a `collision`. */
  nodes?: string[];
}

/** What one slave made of the request (the view of a bus analyser clipped to that device). */
export interface RtuSlaveView {
  nodeId: string;
  unitId: number;
  /**
   * - `accepted`: frame valid and addressed to this slave (or broadcast)
   * - `not-addressed`: frame valid, meant for another address
   * - `crc-error` / `char-error` / `too-short`: the frame was unusable and silently dropped
   * - `busy`: still working on an earlier request, so this one was lost
   * - `nothing-received`: no character was recognised at all
   * - `offline`: the slave is switched off;  `not-connected`: it is not wired to the segment
   */
  outcome: 'accepted' | 'not-addressed' | 'crc-error' | 'char-error' | 'too-short' | 'busy' | 'nothing-received' | 'offline' | 'not-connected';
  /** The request as this slave's UART read it. */
  received: number[];
  parityErrors: number;
  framingErrors: number;
  /** The response frame it transmitted, if any. */
  response?: number[];
  /** When it started transmitting, ms after the request started. */
  responseStartMs?: number;
}

export interface RtuTransaction {
  unitId: number;
  /** Bus time at which the request started, ms. */
  startMs: number;
  request: { bytes: number[]; pdu: number[] };
  /** The frame the master accepted (present for `ok` and `exception`). */
  response?: { bytes: number[]; unitId: number; pdu: number[]; parsed?: ModbusResponse };
  status: TransactionStatus;
  /** Exception code for status `exception`. */
  exceptionCode?: number;
  /** One-line English explanation of the status from the master's point of view. */
  detail: string;
  /** Time-ordered trace of what happened on the bus. */
  events: RtuEvent[];
  /** Duration of the request frame, ms. */
  requestMs: number;
  /** Silence between the end of the request and the first response character, ms. */
  turnaroundMs?: number;
  /** Duration of what the master received, ms. */
  responseMs?: number;
  /** From the first request bit until the master is done: last response character, or timeout expiry, ms. */
  totalMs: number;
  /** The bytes the master's UART read after its request, whatever they were. */
  seenByMaster?: number[];
  /** Per-slave view of the request. */
  slaves: RtuSlaveView[];
}

export interface RtuBusOptions {
  /** Serial settings of the master. */
  config: UartConfig;
  /** Physical layer. Without it the wiring is ideal. With it, every device needs a node whose id matches. */
  segment?: Rs485Segment;
  /** Node id of the master in `segment` (default `master`). */
  masterNodeId?: string;
  /** Random source for jitter, noise and glitches (default: seed 1). */
  rng?: Rng;
  /** Pause the master observes after a broadcast so slaves can process it, ms. Default 100 (typical turnaround delay). */
  broadcastDelayMs?: number;
}

export interface AttachOptions {
  /** The slave's own serial settings. Default: a copy of the master's settings at the time of attaching. */
  config?: UartConfig;
  /** Node id in the segment and in events. Default `S1`, `S2` … in attach order. */
  nodeId?: string;
  /** Processing time between the end of the request (plus the 3.5-character silence) and the response, ms. Default 5 (typical). */
  responseDelayMs?: number;
  /** Extra random delay 0 … this value per response, ms. Default 1 (typical firmware scheduling jitter). */
  responseJitterMs?: number;
  /** False = switched off. Default true. */
  online?: boolean;
}

/** A slave on the bus. The fields are live: change `config.baud`, `online` or `responseDelayMs` to inject faults. */
export interface RtuAttachment {
  slave: ModbusSlave;
  config: UartConfig;
  nodeId: string;
  responseDelayMs: number;
  responseJitterMs: number;
  online: boolean;
  /** Bus time until which the slave is processing or transmitting and deaf to new requests, ms. */
  busyUntilMs: number;
}

export interface TransactOptions {
  /** How long the master waits for the FIRST response character after its request, ms. Default 1000. */
  timeoutMs?: number;
  /** Earliest bus time for the request, ms. It is never sent before the previous transaction has ended and 3.5 character times have passed. */
  atMs?: number;
}

interface Transmission { att: RtuAttachment; wave: Waveform; from: number; to: number }

/** Characters a receiver grouped into one frame. Times in seconds. */
export interface RtuRxFrame {
  chars: UartChar[];
  /** Start of the first character. */
  start: number;
  /** End of the last character (by the receiver's own character time). */
  end: number;
  /** A silence of more than 1.5 (but less than 3.5) character times occurred inside the frame. */
  gapError: boolean;
}

export class RtuBus {
  /** Serial settings of the master (live). */
  config: UartConfig;
  /** Physical layer, or `null` for ideal wiring (live). */
  segment: Rs485Segment | null;
  masterNodeId: string;
  broadcastDelayMs: number;
  readonly attachments: RtuAttachment[] = [];
  /** Bus time at which the last transaction ended, ms. */
  nowMs = 0;
  private readonly rng: Rng;
  private used = false;
  /** Responses still on the wire after the master gave up (absolute seconds). */
  private pending: Transmission[] = [];

  constructor(opts: RtuBusOptions) {
    this.config = { ...opts.config };
    this.segment = opts.segment ?? null;
    this.masterNodeId = opts.masterNodeId ?? 'master';
    this.broadcastDelayMs = opts.broadcastDelayMs ?? 100;
    this.rng = opts.rng ?? createRng(1);
  }

  /** Connect a slave. Returns the live attachment record. */
  attach(slave: ModbusSlave, opts: AttachOptions = {}): RtuAttachment {
    const att: RtuAttachment = {
      slave,
      config: { ...(opts.config ?? this.config) },
      nodeId: opts.nodeId ?? `S${this.attachments.length + 1}`,
      responseDelayMs: opts.responseDelayMs ?? 5,
      responseJitterMs: opts.responseJitterMs ?? 1,
      online: opts.online ?? true,
      busyUntilMs: 0,
    };
    this.attachments.push(att);
    return att;
  }

  /** Disconnect a slave (by slave object, attachment or node id). */
  detach(target: ModbusSlave | RtuAttachment | string): void {
    const i = this.attachments.findIndex((a) => a === target || a.slave === target || a.nodeId === target);
    if (i >= 0) this.attachments.splice(i, 1);
  }

  /** The silent interval the master keeps between frames (3.5 character times of its own settings), ms. */
  get interFrameMs(): number {
    return modbusRtuGaps(this.config).t35Ms;
  }

  /** Forget late responses and busy states (e.g. after the learner pressed "reset"). The clock keeps running. */
  flush(): void {
    this.pending = [];
    for (const a of this.attachments) a.busyUntilMs = 0;
  }

  private link(fromId: string, toId: string, baud: number): LinkQuality | null {
    return this.segment ? linkQuality({ ...this.segment, baud }, fromId, toId) : null;
  }

  /** A stray character caused by the line drifting through the receiver threshold right after a driver lets go. */
  private glitch(at: number, cfg: UartConfig): DrivenWaveform {
    const from = at + 0.5 * bitTime(cfg);
    const wave = encodeUart([this.rng.int(0, 255)], cfg, { startTime: from });
    return { wave, from, to: wave.endTime };
  }

  /**
   * Send one request and wait for the answer.
   *
   * @param unitId     slave address 1..247, or 0 for a broadcast
   * @param requestPdu function code + data (see `buildRequest`)
   */
  transact(unitId: number, requestPdu: ArrayLike<number>, opts: TransactOptions = {}): RtuTransaction {
    const timeoutMs = opts.timeoutMs ?? 1000;
    const startMs = Math.max(opts.atMs ?? 0, this.used ? this.nowMs + this.interFrameMs : 0);
    this.used = true;
    const S = startMs / 1000;
    const rng = this.rng;
    const master = this.masterNodeId;
    const pdu = Array.from(requestPdu, (b) => b & 0xff);
    const frame = buildRtuFrame(unitId, pdu);
    const reqWave = encodeUart(frame, this.config);
    const reqEnd = reqWave.endTime;
    const requestMs = reqEnd * 1000;
    const events: RtuEvent[] = [
      { tMs: 0, who: 'master', type: 'request', detail: `request to unit ${unitId} at ${formatUartConfig(this.config)}: ${hexBytes(frame)}`, bytes: frame },
      { tMs: requestMs, who: 'master', type: 'request-end', detail: `request sent (${frame.length} bytes)` },
    ];
    // Late responses from earlier transactions that are still (or not yet) on the wire, in this transaction's time base.
    const late: Transmission[] = this.pending.filter((p) => p.to > S).map((p) => ({ att: p.att, wave: shiftWaveform(p.wave, -S), from: p.from - S, to: p.to - S }));

    // ---- every slave listens with its own UART ---------------------------------------------
    const views: RtuSlaveView[] = [];
    const responders: Transmission[] = [];
    for (const att of this.attachments) {
      const view: RtuSlaveView = { nodeId: att.nodeId, unitId: att.slave.unitId, outcome: 'nothing-received', received: [], parityErrors: 0, framingErrors: 0 };
      views.push(view);
      if (!att.online) { view.outcome = 'offline'; continue; }
      const link = this.link(master, att.nodeId, this.config.baud);
      if (link && !link.connected) {
        // The slave is missing from the segment, has no supply, or the master itself is not on the line.
        const node = this.segment!.nodes.find((n) => n.id === att.nodeId);
        view.outcome = !node ? 'not-connected' : !node.powered ? 'offline' : 'nothing-received';
        continue;
      }
      const sources: DrivenWaveform[] = [{ wave: link?.inverted ? invertWaveform(reqWave) : reqWave, from: 0, to: reqEnd }];
      for (const p of late) {
        if (p.att === att) continue; // its own transmission: handled by the busy rule
        const l2 = this.link(p.att.nodeId, att.nodeId, p.att.config.baud);
        if (l2 && !l2.connected) continue;
        sources.push({ wave: l2?.inverted ? invertWaveform(p.wave) : p.wave, from: p.from, to: p.to });
      }
      if (link && link.idleGlitchProbability > 0 && rng.chance(link.idleGlitchProbability)) {
        sources.push(this.glitch(reqEnd, this.config));
        events.push({ tMs: requestMs, who: att.nodeId, type: 'glitch', code: 'idle-undefined', detail: 'idle line undefined: the receiver saw a stray character after the request' });
      }
      const seen = superposeWaveforms(sources, link?.idleLevel === 0 ? 0 : 1);
      // What this slave's UART makes of the line until the request (plus its own 3.5-character silence) is over.
      const horizon = reqEnd + modbusRtuGaps(att.config).t35Ms / 1000;
      const chars = sampleUart(seen, att.config, { bitErrorRate: link?.bitErrorRate ?? 0, rng }).chars.filter((c) => c.startTime < horizon);
      // The frame that covers the request (earlier frames are left-overs of late responses).
      const f = splitFrames(chars, att.config).find((fr) => fr.end > 0);
      const mine = f ? f.chars : chars;
      view.received = mine.map((c) => c.value);
      view.parityErrors = mine.filter((c) => c.parityError).length;
      view.framingErrors = mine.filter((c) => c.framingError).length;
      if (!f) continue;
      const bytes = f.chars.map((c) => c.value);
      const tMs = f.end * 1000;
      const drop = (outcome: RtuSlaveView['outcome'], code: string, detail: string) => {
        view.outcome = outcome;
        events.push({ tMs, who: att.nodeId, type: 'slave-discard', code, detail, bytes });
      };
      if (f.chars.some((c) => c.framingError)) { drop('char-error', 'framing-error', `framing error (settings ${formatUartConfig(att.config)}): frame dropped`); continue; }
      if (f.chars.some((c) => c.parityError)) { drop('char-error', 'parity-error', `parity error (settings ${formatUartConfig(att.config)}): frame dropped`); continue; }
      if (f.gapError) { drop('char-error', 'gap', 'gap of more than 1.5 character times inside the frame: frame dropped'); continue; }
      const parsed = parseRtuFrame(bytes);
      if (!parsed) { drop('too-short', 'too-short', `only ${bytes.length} byte(s) received: frame dropped`); continue; }
      if (!parsed.crcOk) { drop('crc-error', 'crc-error', 'CRC mismatch: frame dropped'); continue; }
      if (parsed.unitId !== att.slave.unitId && parsed.unitId !== 0) { view.outcome = 'not-addressed'; continue; }
      if (startMs + f.start * 1000 < att.busyUntilMs) {
        view.outcome = 'busy';
        events.push({ tMs, who: att.nodeId, type: 'slave-busy', code: 'busy', detail: 'still busy with the previous request: this one is lost' });
        continue;
      }
      view.outcome = 'accepted';
      const broadcast = parsed.unitId === 0;
      const parsedReq = parseRequest(parsed.pdu);
      events.push({
        tMs, who: att.nodeId, type: 'slave-accept', ...(broadcast ? { code: 'broadcast' } : {}),
        detail: `${broadcast ? 'broadcast' : 'request'} accepted${parsedReq.ok ? '' : ` (${parsedReq.detail})`}`, bytes,
      });
      const respPdu = att.slave.process(parsed.pdu, { broadcast });
      if (broadcast || !respPdu.length) continue;
      const respFrame = buildRtuFrame(att.slave.unitId, respPdu);
      const from = f.end + modbusRtuGaps(att.config).t35Ms / 1000 + (att.responseDelayMs + rng.range(0, Math.max(0, att.responseJitterMs))) / 1000;
      const wave = encodeUart(respFrame, att.config, { startTime: from });
      responders.push({ att, wave, from, to: wave.endTime });
      att.busyUntilMs = startMs + wave.endTime * 1000;
      view.response = respFrame;
      view.responseStartMs = from * 1000;
      const isException = (respPdu[0] & 0x80) !== 0;
      events.push({
        tMs: from * 1000, who: att.nodeId, type: 'response', ...(isException ? { code: 'exception' } : {}),
        detail: `${isException ? 'exception response' : 'response'} at ${formatUartConfig(att.config)}: ${hexBytes(respFrame)}`, bytes: respFrame,
      });
      events.push({ tMs: wave.endTime * 1000, who: att.nodeId, type: 'response-end', detail: `response sent (${respFrame.length} bytes)` });
    }

    const tx: RtuTransaction = {
      unitId, startMs, request: { bytes: frame, pdu }, status: 'timeout', detail: '', events, requestMs, totalMs: requestMs + timeoutMs, slaves: views,
    };
    const transmissions = [...late, ...responders];

    if (unitId === 0) {
      tx.status = 'broadcast';
      tx.detail = 'broadcast: no response expected';
      tx.totalMs = requestMs + this.broadcastDelayMs;
      events.push({ tMs: tx.totalMs, who: 'master', type: 'done', code: 'broadcast', detail: tx.detail });
    } else {
      this.listen(tx, transmissions, reqEnd, timeoutMs);
    }

    // Two drivers active at once (the request counts too): tell the observer, the devices cannot know.
    const drivers = [{ id: master, from: 0, to: reqEnd }, ...transmissions.map((t) => ({ id: t.att.nodeId, from: t.from, to: t.to }))];
    const clashing = drivers.filter((a) => drivers.some((b) => b !== a && a.from < b.to && b.from < a.to));
    if (clashing.length) {
      const ids = [...new Set(clashing.map((d) => d.id))];
      events.push({ tMs: Math.max(0, ...clashing.map((d) => d.from)) * 1000, who: 'bus', type: 'collision', detail: `${ids.join(' and ')} are transmitting at the same time`, nodes: ids });
    }
    events.sort((a, b) => a.tMs - b.tMs);

    const endS = S + tx.totalMs / 1000;
    this.pending = transmissions.filter((t) => S + t.to > endS).map((t) => ({ att: t.att, wave: shiftWaveform(t.wave, S), from: t.from + S, to: t.to + S }));
    this.nowMs = startMs + tx.totalMs;
    return tx;
  }

  /** The master's side of a transaction: sample the line after the request and judge the first frame. */
  private listen(tx: RtuTransaction, transmissions: Transmission[], reqEnd: number, timeoutMs: number): void {
    const rng = this.rng;
    const master = this.masterNodeId;
    const events = tx.events;
    const sources: DrivenWaveform[] = [];
    let ber = 0;
    let lastEnd = -Infinity;
    for (const t of transmissions) {
      const link = this.link(t.att.nodeId, master, t.att.config.baud);
      if (link && !link.connected) continue;
      sources.push({ wave: link?.inverted ? invertWaveform(t.wave) : t.wave, from: t.from, to: t.to });
      if (link) ber = Math.max(ber, link.bitErrorRate);
      lastEnd = Math.max(lastEnd, t.to);
    }
    const idle = this.segment ? idleState(this.segment, master) : { level: 1 as const, glitchProbability: 0 };
    if (idle.glitchProbability > 0) {
      // The line may drift through the threshold whenever a driver lets go: after the master's own request …
      if (rng.chance(idle.glitchProbability)) {
        sources.push(this.glitch(reqEnd, this.config));
        events.push({ tMs: reqEnd * 1000, who: 'master', type: 'glitch', code: 'idle-undefined', detail: 'idle line undefined: the master read a stray character after its own request' });
      }
      // … and after the last response.
      if (lastEnd > reqEnd && rng.chance(idle.glitchProbability)) {
        sources.push(this.glitch(lastEnd, this.config));
        events.push({ tMs: lastEnd * 1000, who: 'master', type: 'glitch', code: 'idle-undefined', detail: 'idle line undefined: the master read a stray character after the response' });
      }
    }
    const seen = superposeWaveforms(sources, idle.level === 0 ? 0 : 1);
    const chars = sampleUart(seen, this.config, { from: reqEnd, bitErrorRate: ber, rng }).chars;
    const deadline = reqEnd + timeoutMs / 1000;
    const finish = (status: TransactionStatus, detail: string) => {
      tx.status = status;
      tx.detail = detail;
      events.push({ tMs: tx.totalMs, who: 'master', type: status === 'timeout' ? 'timeout' : 'done', code: status, detail });
    };
    if (!chars.length || chars[0].startTime > deadline) {
      tx.totalMs = tx.requestMs + timeoutMs;
      finish('timeout', `no response within ${timeoutMs} ms`);
      return;
    }
    const f = splitFrames(chars, this.config)[0];
    const bytes = f.chars.map((c) => c.value);
    tx.seenByMaster = bytes;
    tx.turnaroundMs = (f.start - reqEnd) * 1000;
    tx.responseMs = (f.end - f.start) * 1000;
    tx.totalMs = f.end * 1000;
    events.push({ tMs: tx.totalMs, who: 'master', type: 'master-rx', detail: `received ${bytes.length} byte(s): ${hexBytes(bytes)}`, bytes });
    const framing = f.chars.filter((c) => c.framingError).length;
    const parity = f.chars.filter((c) => c.parityError).length;
    if (framing || parity) { finish('frame-error', `${framing} framing and ${parity} parity error(s) in the received characters`); return; }
    const parsed = parseRtuFrame(bytes);
    if (!parsed) { finish('frame-error', `frame too short (${bytes.length} byte(s))`); return; }
    if (!parsed.crcOk) { finish('crc-error', `CRC mismatch: received 0x${hex4(parsed.crc)}, calculated 0x${hex4(parsed.crcComputed)}`); return; }
    if (parsed.unitId !== tx.unitId) { finish('frame-error', `answer from unit ${parsed.unitId}, expected unit ${tx.unitId}`); return; }
    const req = parseRequest(tx.request.pdu);
    const res = parseResponse(parsed.pdu, req.ok ? req.request : undefined);
    const reqFc = tx.request.pdu[0] ?? 0;
    if ((parsed.pdu[0] & 0x7f) !== (reqFc & 0x7f)) { finish('frame-error', `answer for function ${parsed.pdu[0] & 0x7f}, expected function ${reqFc}`); return; }
    if (!res.ok) { finish('frame-error', res.detail); return; }
    tx.response = { bytes, unitId: parsed.unitId, pdu: parsed.pdu, parsed: res.response };
    if (res.response.kind === 'exception') {
      tx.exceptionCode = res.response.exceptionCode;
      finish('exception', `exception ${res.response.exceptionCode} from unit ${parsed.unitId}`);
    } else {
      finish('ok', `response from unit ${parsed.unitId}`);
    }
  }
}

/**
 * Group received characters into frames the way an RTU receiver does: a silence of at least
 * 3.5 character times ends a frame; a silence between 1.5 and 3.5 character times inside a frame
 * makes it invalid (`gapError`). Times are measured with the receiver's own settings.
 */
export function splitFrames(chars: UartChar[], cfg: UartConfig): RtuRxFrame[] {
  const gaps = modbusRtuGaps(cfg);
  const t15 = gaps.t15Ms / 1000, t35 = gaps.t35Ms / 1000;
  const slack = 0.05 * charTime(cfg); // tolerance for sampling latency
  const frames: RtuRxFrame[] = [];
  let cur: RtuRxFrame | null = null;
  for (const c of chars) {
    if (cur) {
      const gap = c.startTime - cur.end;
      if (gap >= t35 - slack) { frames.push(cur); cur = null; }
      else if (gap > t15 + slack) cur.gapError = true;
    }
    if (!cur) cur = { chars: [], start: c.startTime, end: c.endTime, gapError: false };
    cur.chars.push(c);
    cur.end = Math.max(cur.end, c.endTime);
  }
  if (cur) frames.push(cur);
  return frames;
}
