/**
 * Modbus TCP: the same PDU as on a serial line, wrapped in an MBAP header instead of
 * "address + CRC", carried over a TCP connection to port 502.
 *
 * Only the application layer is modelled. The TCP connection itself (handshake, segmentation,
 * retransmission, keep-alive) is the job of `src/sim/net`; here a request simply takes
 * `latencyMs` to travel there and back.
 */
import { buildTcpFrame, parseTcpFrame, type TcpFrame } from './adu';
import { buildException, parseRequest, parseResponse, EXCEPTION, type ModbusResponse } from './pdu';
import type { TransactionStatus } from './rtuBus';

/** Anything that turns a request PDU into a response PDU. `ModbusSlave` fits. */
export interface PduTarget {
  process(requestPdu: ArrayLike<number>, opts?: { broadcast?: boolean }): number[];
}

export interface TcpServerOptions {
  /**
   * Unit identifiers the device answers to. Default `[255, 0, 1]`: 0xFF is what the Modbus TCP
   * guide recommends for a device addressed by its IP address, 0 is explicitly allowed, and 1 is
   * what most client tools send by default. `'any'` answers every unit id, as many devices do.
   * Requests for other unit ids are ignored (the client runs into its timeout).
   */
  acceptUnitIds?: number[] | 'any';
}

export interface TcpAduResult {
  /** The response ADU, or `null` when the server sends nothing back. */
  response: number[] | null;
  /**
   * - `ok` / `exception`: a response was produced
   * - `ignored-unit`: the unit id is not one of the accepted ones
   * - `bad-protocol`: protocol identifier ≠ 0
   * - `bad-length`: the length field does not match the bytes received
   * - `too-short`: fewer than 8 bytes
   */
  status: 'ok' | 'exception' | 'ignored-unit' | 'bad-protocol' | 'bad-length' | 'too-short';
  /** The parsed request header (absent for `too-short`). */
  request?: TcpFrame;
  /** The response PDU inside `response`. */
  responsePdu?: number[];
  /** Exception code when `status` is `exception`. */
  exceptionCode?: number;
  /** English explanation. */
  detail: string;
}

const DEFAULT_UNIT_IDS = [0xff, 0, 1];

/**
 * What a Modbus TCP server does with one request ADU: check the MBAP header, hand the PDU to
 * the device, and wrap the answer in a header that echoes transaction id and unit id.
 *
 * ```ts
 * const res = handleTcpAdu(slave, buildTcpFrame(7, 255, buildRequest({ fc: 3, address: 0, quantity: 2 })));
 * res.response; // [0x00, 0x07, 0x00, 0x00, 0x00, 0x07, 0xFF, 0x03, 0x04, …]
 * ```
 */
export function handleTcpAdu(target: PduTarget, adu: ArrayLike<number>, opts: TcpServerOptions = {}): TcpAduResult {
  const frame = parseTcpFrame(adu);
  if (!frame) return { response: null, status: 'too-short', detail: `only ${adu.length} byte(s): not a Modbus TCP frame` };
  if (frame.protocolId !== 0) return { response: null, status: 'bad-protocol', request: frame, detail: `protocol identifier ${frame.protocolId} is not Modbus (0)` };
  if (!frame.lengthOk) return { response: null, status: 'bad-length', request: frame, detail: `length field says ${frame.length}, but ${adu.length - 6} byte(s) follow` };
  const accept = opts.acceptUnitIds ?? DEFAULT_UNIT_IDS;
  if (accept !== 'any' && !accept.includes(frame.unitId)) {
    return { response: null, status: 'ignored-unit', request: frame, detail: `unit identifier ${frame.unitId} is not served by this device` };
  }
  let responsePdu = target.process(frame.pdu);
  // A TCP client always expects an answer; a target that stays silent is reported as a device failure.
  if (!responsePdu.length) responsePdu = buildException(frame.pdu[0] ?? 0, EXCEPTION.SERVER_DEVICE_FAILURE);
  const isException = (responsePdu[0] & 0x80) !== 0;
  return {
    response: buildTcpFrame(frame.transactionId, frame.unitId, responsePdu),
    status: isException ? 'exception' : 'ok',
    request: frame,
    responsePdu,
    ...(isException ? { exceptionCode: responsePdu[1] } : {}),
    detail: isException ? `exception ${responsePdu[1]}` : 'response sent',
  };
}

/** What a Modbus TCP client talks to: a device (`ModbusTcpServer`) or a `ModbusGateway`. */
export interface TcpEndpoint {
  /**
   * @param adu  request ADU (MBAP header + PDU)
   * @param atMs time at which the request arrives, on the endpoint's clock
   * @returns the response ADU (or `null` for none) and how long the endpoint took, ms
   */
  handleTcpAdu(adu: number[], atMs?: number): { response: number[] | null; totalMs: number };
  /**
   * The endpoint's clock, ms: the time up to which it is known to have been busy (for a gateway,
   * the clock of its serial ports). A client that is given no explicit send time starts no earlier
   * than this, so a newly created client is in step with a bus that has already been running.
   */
  readonly nowMs?: number;
}

/** A device with a native Modbus TCP interface. */
export class ModbusTcpServer implements TcpEndpoint {
  /** Time the device needs to answer, ms. Default 2 (typical). */
  processingMs: number;
  /** The result of the most recent request, for inspection. */
  last: TcpAduResult | null = null;

  constructor(readonly target: PduTarget, readonly options: TcpServerOptions & { processingMs?: number } = {}) {
    this.processingMs = options.processingMs ?? 2;
  }

  handleTcpAdu(adu: number[]): { response: number[] | null; totalMs: number } {
    this.last = handleTcpAdu(this.target, adu, this.options);
    return { response: this.last.response, totalMs: this.processingMs };
  }
}

/** Result of one request sent by `ModbusTcpClient`; the shape matches an RTU transaction where it can. */
export interface TcpTransaction {
  unitId: number;
  transactionId: number;
  /** Client time at which the request was sent, ms. */
  startMs: number;
  request: { bytes: number[]; pdu: number[] };
  response?: { bytes: number[]; unitId: number; pdu: number[]; parsed?: ModbusResponse };
  /** `ok`, `exception`, `timeout` or `frame-error` (a response that does not match the request). */
  status: TransactionStatus;
  exceptionCode?: number;
  /** English explanation. */
  detail: string;
  /** From sending the request to having the response (or giving up), ms. */
  totalMs: number;
}

export interface TcpClientOptions {
  /** Network round-trip time added to every exchange, ms. Default 1 (typical switched LAN). */
  latencyMs?: number;
  /** First transaction identifier. Default 1. */
  firstTransactionId?: number;
}

/**
 * A Modbus TCP client. It can serve as the transport of a `ModbusMaster`:
 *
 * ```ts
 * const client = new ModbusTcpClient(new ModbusTcpServer(device.slave));
 * const tx = client.transact(255, buildRequest({ fc: 4, address: 0, quantity: 2 }));
 * ```
 */
export class ModbusTcpClient {
  latencyMs: number;
  /** Client clock: end of the most recent transaction, ms. */
  nowMs = 0;
  /** A TCP client needs no silent interval between requests. */
  readonly interFrameMs = 0;
  private nextId: number;

  constructor(public endpoint: TcpEndpoint, opts: TcpClientOptions = {}) {
    this.latencyMs = opts.latencyMs ?? 1;
    this.nextId = (opts.firstTransactionId ?? 1) & 0xffff;
  }

  /**
   * Send one request and wait for the matching response.
   * A response that would arrive after `timeoutMs` counts as a timeout — remember that a gateway
   * needs its serial timeout × (1 + retries) before it reports exception 0B.
   *
   * `atMs` is the send time. Without it the request goes out as soon as this client and the
   * endpoint are free. With it the time is taken literally (but never before this client's
   * previous transaction ended): a request that reaches a gateway while its serial port is still
   * busy waits there, and the wait counts towards `totalMs` and the timeout.
   */
  transact(unitId: number, requestPdu: ArrayLike<number>, opts: { timeoutMs?: number; atMs?: number } = {}): TcpTransaction {
    const timeoutMs = opts.timeoutMs ?? 1000;
    const startMs = opts.atMs !== undefined ? Math.max(opts.atMs, this.nowMs) : Math.max(this.nowMs, this.endpoint.nowMs ?? 0);
    const transactionId = this.nextId;
    this.nextId = (this.nextId + 1) & 0xffff;
    const pdu = Array.from(requestPdu, (b) => b & 0xff);
    const bytes = buildTcpFrame(transactionId, unitId, pdu);
    const tx: TcpTransaction = { unitId, transactionId, startMs, request: { bytes, pdu }, status: 'timeout', detail: '', totalMs: timeoutMs };
    const reply = this.endpoint.handleTcpAdu(bytes, startMs + this.latencyMs / 2);
    const elapsed = reply.totalMs + this.latencyMs;
    if (!reply.response || elapsed > timeoutMs) {
      tx.detail = reply.response ? `the response took ${elapsed.toFixed(0)} ms, longer than the ${timeoutMs} ms timeout` : `no response within ${timeoutMs} ms`;
    } else {
      tx.totalMs = elapsed;
      const frame = parseTcpFrame(reply.response);
      const req = parseRequest(pdu);
      if (!frame || frame.protocolId !== 0 || !frame.lengthOk) {
        tx.status = 'frame-error';
        tx.detail = 'malformed MBAP header in the response';
      } else if (frame.transactionId !== transactionId) {
        tx.status = 'frame-error';
        tx.detail = `response carries transaction id ${frame.transactionId}, expected ${transactionId}`;
      } else {
        const res = parseResponse(frame.pdu, req.ok ? req.request : undefined);
        if ((frame.pdu[0] & 0x7f) !== (pdu[0] & 0x7f) || !res.ok) {
          tx.status = 'frame-error';
          tx.detail = res.ok ? `answer for function ${frame.pdu[0] & 0x7f}, expected function ${pdu[0]}` : res.detail;
        } else {
          tx.response = { bytes: reply.response, unitId: frame.unitId, pdu: frame.pdu, parsed: res.response };
          if (res.response.kind === 'exception') {
            tx.status = 'exception';
            tx.exceptionCode = res.response.exceptionCode;
            tx.detail = `exception ${res.response.exceptionCode}`;
          } else {
            tx.status = 'ok';
            tx.detail = 'response received';
          }
        }
      }
    }
    this.nowMs = startMs + tx.totalMs;
    return tx;
  }
}
