/**
 * Modbus TCP ↔ RTU gateway.
 *
 * A gateway is a protocol converter with one foot in each world: a Modbus TCP server towards
 * the network and a Modbus RTU master towards one or more serial ports. For every TCP request it
 *
 *   1. strips the MBAP header and keeps transaction id and unit id,
 *   2. looks up the unit id in its routing table to find the serial port,
 *   3. sends "unit id + PDU + CRC" on that port and waits like any RTU master (timeout, retries),
 *   4. wraps the slave's PDU in a new MBAP header with the SAME transaction id.
 *
 * Two exception codes exist only for gateways:
 *
 *   0x0A Gateway Path Unavailable                 — no route for this unit id
 *   0x0B Gateway Target Device Failed to Respond  — routed, but the slave never gave a valid answer
 */
import { buildRtuFrame, buildTcpFrame, parseTcpFrame } from './adu';
import { buildException, EXCEPTION } from './pdu';
import type { RtuBus, RtuTransaction } from './rtuBus';
import type { TcpEndpoint } from './tcp';

export interface GatewayRoute {
  /** One unit id, or an inclusive range `[first, last]`. */
  unitIds: number | [number, number];
  /** Name of the serial port (a key of `ports`). */
  port: string;
}

export interface GatewayOptions {
  /** Serial ports by name; each is an RTU bus on which the gateway is the master. */
  ports: Record<string, RtuBus>;
  /** Routing table, first match wins. */
  routes: GatewayRoute[];
  /** How long the gateway waits for a slave on the serial side, ms. Default 1000. */
  timeoutMs?: number;
  /** Extra attempts after a failed one. Default 0. */
  retries?: number;
  /** Internal processing time per request, ms. Default 1 (typical). */
  processingMs?: number;
}

export type GatewayEventType =
  | 'tcp-request' | 'discard' | 'no-route' | 'route'
  | 'serial-request' | 'serial-result' | 'retry' | 'target-failed'
  | 'tcp-response' | 'no-response';

export interface GatewayEvent {
  /** Milliseconds since the TCP request arrived at the gateway. */
  tMs: number;
  type: GatewayEventType;
  /** Machine-readable detail: for `serial-result` the status of the serial transaction. */
  code?: string;
  /** English description. */
  detail: string;
  bytes?: number[];
  unitId?: number;
  port?: string;
  /** Attempt number on the serial side, starting at 1. */
  attempt?: number;
}

export interface GatewayResult {
  /** The TCP response ADU, or `null` when the gateway sends nothing (malformed request, broadcast). */
  response: number[] | null;
  /**
   * - `ok` / `exception`: the slave's answer was passed on (an exception from the slave is passed on unchanged)
   * - `no-route`: answered with exception 0A
   * - `target-failed`: answered with exception 0B
   * - `broadcast`: forwarded to every port, no response
   * - `discarded`: the TCP frame was malformed
   */
  status: 'ok' | 'exception' | 'no-route' | 'target-failed' | 'broadcast' | 'discarded';
  /** Exception code carried by the response, whoever produced it. */
  exceptionCode?: number;
  /** Who produced that exception. */
  exceptionSource?: 'slave' | 'gateway';
  events: GatewayEvent[];
  /** From receiving the TCP request to sending the response, ms. */
  totalMs: number;
  transactionId?: number;
  unitId?: number;
  /** The serial port the request was routed to. */
  port?: string;
  /** The converted request as sent on the serial line: unit id + PDU + CRC. */
  rtuRequest?: number[];
  /** The RTU frame received from the slave (last attempt), if any. */
  rtuResponse?: number[];
  /** Every serial transaction made for this request, in order. */
  attempts: RtuTransaction[];
}

export class ModbusGateway implements TcpEndpoint {
  readonly ports: Record<string, RtuBus>;
  routes: GatewayRoute[];
  timeoutMs: number;
  retries: number;
  processingMs: number;
  /** The result of the most recent request. */
  last: GatewayResult | null = null;

  constructor(opts: GatewayOptions) {
    this.ports = opts.ports;
    this.routes = opts.routes;
    this.timeoutMs = opts.timeoutMs ?? 1000;
    this.retries = Math.max(0, Math.floor(opts.retries ?? 0));
    this.processingMs = opts.processingMs ?? 1;
  }

  /** The latest clock of the serial ports, ms (see `TcpEndpoint.nowMs`). */
  get nowMs(): number {
    return Math.max(0, ...Object.values(this.ports).map((p) => p.nowMs));
  }

  /** The route that serves a unit id, or `null`. */
  routeFor(unitId: number): GatewayRoute | null {
    for (const r of this.routes) {
      const [lo, hi] = typeof r.unitIds === 'number' ? [r.unitIds, r.unitIds] : r.unitIds;
      if (unitId >= lo && unitId <= hi && this.ports[r.port]) return r;
    }
    return null;
  }

  /**
   * Handle one Modbus TCP request.
   *
   * @param adu  MBAP header + PDU as received from the TCP client
   * @param atMs arrival time on the serial ports' clock (default: as soon as the port is free)
   */
  handleTcpAdu(adu: ArrayLike<number>, atMs?: number): GatewayResult {
    const bytes = Array.from(adu, (b) => b & 0xff);
    const events: GatewayEvent[] = [{ tMs: 0, type: 'tcp-request', detail: `TCP request, ${bytes.length} bytes`, bytes }];
    const result: GatewayResult = { response: null, status: 'discarded', events, totalMs: this.processingMs, attempts: [] };
    this.last = result;
    const frame = parseTcpFrame(bytes);
    if (!frame || frame.protocolId !== 0 || !frame.lengthOk) {
      events.push({ tMs: this.processingMs, type: 'discard', detail: !frame ? 'too short for an MBAP header' : frame.protocolId !== 0 ? 'protocol identifier is not 0' : 'length field does not match' });
      return result;
    }
    const { transactionId, unitId, pdu } = frame;
    result.transactionId = transactionId;
    result.unitId = unitId;
    const reply = (responsePdu: number[], tMs: number) => {
      result.response = buildTcpFrame(transactionId, unitId, responsePdu);
      result.totalMs = tMs;
      events.push({ tMs, type: 'tcp-response', detail: `TCP response, ${result.response.length} bytes`, bytes: result.response, unitId });
    };

    // ---- broadcast: every port, no answer
    if (unitId === 0) {
      result.status = 'broadcast';
      result.rtuRequest = buildRtuFrame(0, pdu);
      let end = this.processingMs;
      for (const [port, bus] of Object.entries(this.ports)) {
        const arrive = atMs ?? bus.nowMs;
        events.push({ tMs: end, type: 'serial-request', detail: `broadcast on port ${port}`, bytes: result.rtuRequest, unitId, port, attempt: 1 });
        const tx = bus.transact(0, pdu, { timeoutMs: this.timeoutMs, atMs: arrive + end });
        result.attempts.push(tx);
        end = tx.startMs + tx.totalMs - arrive;
        events.push({ tMs: end, type: 'serial-result', code: tx.status, detail: tx.detail, port });
      }
      result.totalMs = end;
      events.push({ tMs: end, type: 'no-response', detail: 'a broadcast is not answered', unitId });
      return result;
    }

    // ---- routing
    const route = this.routeFor(unitId);
    if (!route) {
      result.status = 'no-route';
      result.exceptionCode = EXCEPTION.GATEWAY_PATH_UNAVAILABLE;
      result.exceptionSource = 'gateway';
      events.push({ tMs: this.processingMs, type: 'no-route', detail: `no route for unit ${unitId}`, unitId });
      reply(buildException(pdu[0] ?? 0, EXCEPTION.GATEWAY_PATH_UNAVAILABLE), this.processingMs);
      return result;
    }
    const bus = this.ports[route.port];
    const arrive = atMs ?? bus.nowMs;
    result.port = route.port;
    result.rtuRequest = buildRtuFrame(unitId, pdu);
    events.push({ tMs: this.processingMs, type: 'route', detail: `unit ${unitId} is reached through port ${route.port}`, unitId, port: route.port });

    // ---- serial side: behave like any RTU master
    let t = this.processingMs;
    for (let attempt = 1; attempt <= 1 + this.retries; attempt++) {
      if (attempt > 1) events.push({ tMs: t, type: 'retry', detail: `attempt ${attempt}`, attempt, port: route.port });
      const tx = bus.transact(unitId, pdu, { timeoutMs: this.timeoutMs, atMs: arrive + t });
      result.attempts.push(tx);
      events.push({ tMs: tx.startMs - arrive, type: 'serial-request', detail: `RTU request on port ${route.port}`, bytes: tx.request.bytes, unitId, port: route.port, attempt });
      t = tx.startMs + tx.totalMs - arrive;
      events.push({ tMs: t, type: 'serial-result', code: tx.status, detail: tx.detail, bytes: tx.response?.bytes ?? tx.seenByMaster, port: route.port, attempt });
      if (tx.response) result.rtuResponse = tx.response.bytes;
      else if (tx.seenByMaster) result.rtuResponse = tx.seenByMaster;
      if (tx.status === 'ok' || tx.status === 'exception') {
        result.status = tx.status;
        if (tx.status === 'exception') {
          result.exceptionCode = tx.exceptionCode;
          result.exceptionSource = 'slave';
        }
        reply(tx.response!.pdu, t + this.processingMs);
        return result;
      }
    }
    result.status = 'target-failed';
    result.exceptionCode = EXCEPTION.GATEWAY_TARGET_FAILED_TO_RESPOND;
    result.exceptionSource = 'gateway';
    events.push({ tMs: t, type: 'target-failed', detail: `no valid answer from unit ${unitId} after ${1 + this.retries} attempt(s)`, unitId, port: route.port });
    reply(buildException(pdu[0] ?? 0, EXCEPTION.GATEWAY_TARGET_FAILED_TO_RESPOND), t + this.processingMs);
    return result;
  }
}
