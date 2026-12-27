/**
 * A Modbus slave (server): takes a request PDU, executes it against its data store and returns
 * the response PDU. It knows nothing about serial lines or TCP — `RtuBus`, `handleTcpAdu` and
 * `ModbusGateway` wrap it.
 */
import { ModbusDataStore } from './datastore';
import { EXCEPTION, FUNCTIONS, FUNCTION_CODES, buildException, buildResponse, parseRequest, type ModbusRequest } from './pdu';

export interface SlaveCounters {
  /** Requests that reached the application layer (address and CRC were fine), broadcasts included. */
  requests: number;
  /** Normal responses produced. */
  responses: number;
  /** Exception responses produced. */
  exceptions: number;
  /** Broadcast requests executed (no response is sent for those). */
  broadcasts: number;
  /** Requests per function code. */
  byFunction: Record<number, number>;
}

export interface ModbusSlaveOptions {
  /** Unit address 1..247 on a serial line. */
  unitId: number;
  /** Display name, e.g. `溫控器 TC-1`. */
  name?: string;
  /** Data store; a new empty one is created when omitted. */
  store?: ModbusDataStore;
  /** Function codes the device implements. Default: all eight. Anything else is answered with exception 01. */
  supportedFunctions?: number[];
}

export class ModbusSlave {
  /** Unit address. Change it to simulate a re-addressed (or wrongly addressed) device. */
  unitId: number;
  name: string;
  readonly store: ModbusDataStore;
  /** Function codes the device implements. */
  supportedFunctions: Set<number>;
  /**
   * When set, every request with a supported function code is answered with this exception code
   * instead of being executed: 04 models an internal device failure, 06 a busy device.
   */
  forcedException: number | null = null;
  readonly counters: SlaveCounters = { requests: 0, responses: 0, exceptions: 0, broadcasts: 0, byFunction: {} };
  /** The most recent request PDU that reached the application layer. */
  lastRequest: number[] | null = null;
  /** The response PDU produced for it (empty for a broadcast read, which is ignored). */
  lastResponse: number[] | null = null;

  constructor(opts: ModbusSlaveOptions) {
    this.unitId = opts.unitId;
    this.name = opts.name ?? `slave ${opts.unitId}`;
    this.store = opts.store ?? new ModbusDataStore();
    this.supportedFunctions = new Set(opts.supportedFunctions ?? FUNCTION_CODES);
  }

  /**
   * Execute a request PDU and return the response PDU (normal or exception).
   *
   * Checks happen in the order the specification prescribes:
   * function supported (else 01) → quantity / value / length valid (else 03) → every address
   * exists and is writable (else 02) → execution (04 when the device reports a failure).
   *
   * With `broadcast: true` (unit address 0) writes are executed and reads are ignored; the caller
   * must not transmit the returned PDU, because nobody answers a broadcast.
   */
  process(requestPdu: ArrayLike<number>, opts: { broadcast?: boolean } = {}): number[] {
    const pdu = Array.from(requestPdu, (b) => b & 0xff);
    const fc = pdu.length ? pdu[0] : 0;
    this.counters.requests++;
    this.counters.byFunction[fc] = (this.counters.byFunction[fc] ?? 0) + 1;
    if (opts.broadcast) this.counters.broadcasts++;
    this.lastRequest = pdu;
    const response = this.execute(pdu, fc, !!opts.broadcast);
    this.lastResponse = response;
    if (response.length) {
      if (response[0] & 0x80) this.counters.exceptions++;
      else this.counters.responses++;
    }
    return response;
  }

  private execute(pdu: number[], fc: number, broadcast: boolean): number[] {
    if (!this.supportedFunctions.has(fc)) return buildException(fc, EXCEPTION.ILLEGAL_FUNCTION);
    if (this.forcedException !== null) return buildException(fc, this.forcedException);
    const parsed = parseRequest(pdu);
    if (!parsed.ok) return buildException(fc, parsed.exception);
    const req: ModbusRequest = parsed.request;
    const table = FUNCTIONS[req.fc].table;
    switch (req.fc) {
      case 1: case 2: case 3: case 4: {
        if (broadcast) return []; // a read cannot be broadcast: there would be nobody to answer
        const r = this.store.read(table, req.address, req.quantity);
        if (!r.ok) return buildException(fc, r.exception);
        return req.fc <= 2
          ? buildResponse({ kind: 'bits', fc: req.fc as 1 | 2, values: r.values.map((v) => v !== 0) })
          : buildResponse({ kind: 'registers', fc: req.fc as 3 | 4, values: r.values });
      }
      case 5: {
        const r = this.store.write(table, req.address, [req.value]);
        return r.ok ? buildResponse({ kind: 'write-coil', fc: 5, address: req.address, value: req.value }) : buildException(fc, r.exception);
      }
      case 6: {
        const r = this.store.write(table, req.address, [req.value]);
        return r.ok ? buildResponse({ kind: 'write-register', fc: 6, address: req.address, value: req.value }) : buildException(fc, r.exception);
      }
      default: {
        const r = this.store.write(table, req.address, req.values);
        return r.ok ? buildResponse({ kind: 'write-multiple', fc: req.fc, address: req.address, quantity: req.values.length }) : buildException(fc, r.exception);
      }
    }
  }
}
