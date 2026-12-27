import { describe, expect, it } from 'vitest';
import { buildRequest, buildRtuFrame, parseTcpFrame, readDocValue, findDoc } from '@/sim/modbus';
import {
  ADDR, BOTTLE_COUNT_ADDRESS, GATEWAY_FACTORY, GATEWAY_READY, ModbusPlant, RTU_ONLY_FIELDS, TCP_ONLY_FIELDS, UPDATE_LIMIT_MS,
  compareFrames, decodePoints, gatewayWorstCaseMs, isGatewayTargetFailure, judgeMarks, partialPoints, readsBottleCount, simulatePolling, timeoutFit,
  voltageViaGateway,
} from './logic';

const plcRead = { ip: ADDR.plc, unitId: 1, fc: 3 as const, address: BOTTLE_COUNT_ADDRESS, quantity: 1 };
const pmRead = { ip: ADDR.gw, unitId: 2, fc: 4 as const, address: 0, quantity: 2 };

describe('reading PLC1 directly (Modbus TCP)', () => {
  it('returns the bottle counter and a frame without CRC', () => {
    const plant = new ModbusPlant();
    const r = plant.read(plcRead);
    expect(r.status).toBe('ok');
    expect(r.target).toBe('plc');
    expect(r.values).toEqual([plant.linePlc.bottleCount]);
    expect(readsBottleCount(r)).toBe(true);
    // MBAP: transaction id 1, protocol 0, length 6 (unit id + 5 PDU bytes), unit id 1; then the PDU.
    expect(r.requestAdu).toEqual([0x00, 0x01, 0x00, 0x00, 0x00, 0x06, 0x01, 0x03, 0x00, 0x0a, 0x00, 0x01]);
    expect(parseTcpFrame(r.responseAdu!)?.transactionId).toBe(1);
    expect(r.waitedMs).toBeGreaterThan(0);
    expect(r.waitedMs).toBeLessThan(20);
    expect(r.trace.some((e) => e.kind === 'deliver')).toBe(true);
    expect(decodePoints(plant.docsFor(r.target), 3, r.query.address, r.values!).map((p) => p.doc.name)).toEqual(['BottleCount']);
  });

  it('the counter keeps running between reads', () => {
    const plant = new ModbusPlant();
    const a = plant.read(plcRead).values![0];
    plant.tick(3);
    expect(plant.read(plcRead).values![0]).toBe(a + 2);
  });

  it('a block that covers the counter also counts; the off-by-one address does not', () => {
    const plant = new ModbusPlant();
    expect(readsBottleCount(plant.read({ ...plcRead, address: 10, quantity: 2 }))).toBe(true);
    const off = plant.read({ ...plcRead, address: 11 });
    expect(off.status).toBe('ok');
    expect(off.values).toEqual([plant.linePlc.rejectCount]);
    expect(readsBottleCount(off)).toBe(false);
  });

  it('wrong settings give the symptom a commissioning engineer sees', () => {
    const plant = new ModbusPlant();
    // A unit id the device does not serve: the request arrives, nothing comes back.
    const unit = plant.read({ ...plcRead, unitId: 7 });
    expect(unit.status).toBe('timeout');
    expect(unit.target).toBe('plc');
    expect(unit.plc?.status).toBe('ignored-unit');
    expect(unit.waitedMs).toBeCloseTo(1000, 0);
    // 255 is the value the Modbus TCP guide recommends for a directly addressed device.
    expect(plant.read({ ...plcRead, unitId: 255 }).status).toBe('ok');
    // A host without a Modbus server: connection refused, at once.
    const hmi = plant.read({ ...plcRead, ip: ADDR.hmi });
    expect(hmi.status).toBe('refused');
    expect(hmi.target).toBeNull();
    expect(hmi.waitedMs).toBeLessThan(20);
    // An address nobody uses: no ARP answer.
    const nobody = plant.read({ ...plcRead, ip: '192.168.10.77' });
    expect(['unreachable', 'timeout']).toContain(nobody.status);
    expect(nobody.target).toBeNull();
    // Another subnet without a default gateway.
    expect(plant.read({ ...plcRead, ip: '10.20.0.50' }).status).toBe('no-route');
    // Requests the PLC refuses: communication works, the content is wrong.
    expect(plant.read({ ...plcRead, fc: 4 })).toMatchObject({ status: 'exception', exceptionCode: 1 });
    expect(plant.read({ ...plcRead, address: 5 })).toMatchObject({ status: 'exception', exceptionCode: 2 });
    expect(readsBottleCount(plant.read({ ...plcRead, address: 5 }))).toBe(false);
  });
});

describe('GW1: commissioning', () => {
  it('out of the box it is neither reachable nor able to talk to the bus', () => {
    const plant = new ModbusPlant({ gateway: { ...GATEWAY_FACTORY }, gatewayPort: null });
    expect(plant.gatewayPort).toBeNull();
    expect(plant.ping(ADDR.gw).ok).toBe(false);
    expect(plant.scanSerial().map((p) => p.alive)).toEqual([false, false, false]);
    // Cable only: still the factory address.
    expect(plant.plugGateway(1)).toBe(false);   // port 1 is SCADA1's
    expect(plant.plugGateway(5)).toBe(true);
    expect(plant.gatewayPort).toBe(5);
    expect(plant.ping(ADDR.gw).ok).toBe(false);
    // Address only: ping works, the serial side is still 9600 8N1.
    plant.applyGateway({ ...GATEWAY_FACTORY, ip: ADDR.gw });
    expect(plant.ping(ADDR.gw).ok).toBe(true);
    expect(plant.scanSerial().map((p) => p.status)).toEqual(['timeout', 'timeout', 'timeout']);
    expect(plant.read(pmRead)).toMatchObject({ status: 'timeout' });   // 3 × 1 s on the serial side > the client's 1 s
    // The right baud rate with the wrong parity is just as silent.
    plant.applyGateway({ ...GATEWAY_FACTORY, ip: ADDR.gw, baud: 19200 });
    expect(plant.scanSerial().map((p) => p.alive)).toEqual([false, false, false]);
    plant.applyGateway({ ...GATEWAY_READY });
    const scan = plant.scanSerial();
    expect(scan.map((p) => p.alive)).toEqual([true, true, true]);
    expect(scan.map((p) => p.status)).toEqual(['ok', 'ok', 'exception']);   // VFD1 has no holding register 0, but it answers
    expect(plant.ping(ADDR.gw).ok).toBe(true);
    plant.unplugGateway();
    expect(plant.ping(ADDR.gw).ok).toBe(false);
  });

  it('rejects a malformed address and keeps the old one', () => {
    const plant = new ModbusPlant();
    const issues = plant.applyGateway({ ...GATEWAY_READY, ip: '192.168.10.400' });
    expect(issues.some((i) => i.code === 'invalid-ip')).toBe(true);
    expect(plant.settings.ip).toBe(ADDR.gw);
    expect(plant.ping(ADDR.gw).ok).toBe(true);
  });
});

describe('reading through the gateway', () => {
  it('the unit id selects the station; MBAP is swapped for address + CRC', () => {
    const plant = new ModbusPlant();
    const r = plant.read(pmRead);
    expect(r.status).toBe('ok');
    expect(r.target).toBe('gateway');
    expect(r.station).toBe('pm1');
    expect(r.gateway?.rtuRequest).toEqual(buildRtuFrame(2, buildRequest({ fc: 4, address: 0, quantity: 2 })));
    expect(r.gateway?.rtuResponse?.slice(0, 3)).toEqual([0x02, 0x04, 0x04]);
    const truth = readDocValue(plant.devices.pm1, findDoc(plant.devices.pm1, 'Voltage')!) as number;
    expect(voltageViaGateway(r, plant)).toBeCloseTo(truth, 3);
    expect(truth).toBeGreaterThan(200);
    // The same PDU bytes on both sides.
    expect(r.requestAdu.slice(7)).toEqual(r.gateway!.rtuRequest!.slice(1, -2));
  });

  it('half a float32, another station or the PLC do not give the voltage', () => {
    const plant = new ModbusPlant();
    const half = plant.read({ ...pmRead, quantity: 1 });
    expect(half.status).toBe('ok');
    expect(voltageViaGateway(half, plant)).toBeNull();
    expect(partialPoints(plant.devices.pm1.registers, 4, 0, 1).map((d) => d.name)).toEqual(['Voltage']);
    expect(voltageViaGateway(plant.read({ ...pmRead, unitId: 1 }), plant)).toBeNull();
    // The gateway's address with the PLC's habits (unit id 255): no path.
    expect(plant.read({ ...pmRead, unitId: 255 })).toMatchObject({ status: 'exception', exceptionCode: 0x0a });
    // The PLC's address with a station number: the PLC ignores it.
    expect(plant.read({ ...pmRead, ip: ADDR.plc })).toMatchObject({ status: 'timeout', target: 'plc' });
  });

  it('a dead station costs timeout × (1 + retries) and ends in exception 0B', () => {
    const plant = new ModbusPlant({ vfdPowered: false });
    const q = { ip: ADDR.gw, unitId: 3, fc: 3 as const, address: 0x2101, quantity: 1 };
    const r = plant.read({ ...q, timeoutMs: 5000 });
    expect(r).toMatchObject({ status: 'exception', exceptionCode: 0x0b, station: 'vfd1' });
    expect(isGatewayTargetFailure(r, 'vfd1')).toBe(true);
    expect(r.gateway?.attempts.length).toBe(3);
    expect(r.waitedMs).toBeGreaterThan(gatewayWorstCaseMs(GATEWAY_READY));
    expect(r.waitedMs).toBeLessThan(gatewayWorstCaseMs(GATEWAY_READY) + 60);
    // A client that is less patient than the gateway never sees the 0B …
    const hasty = plant.read({ ...q, timeoutMs: 1000 });
    expect(hasty).toMatchObject({ status: 'timeout', stage: 'response', target: 'gateway' });
    expect(hasty.waitedMs).toBeCloseTo(1000, 0);
    expect(isGatewayTargetFailure(hasty, 'vfd1')).toBe(false);
    // … and the next request finds the serial port free again (the clocks stay in step).
    const next = plant.read(pmRead);
    expect(next.status).toBe('ok');
    expect(next.waitedMs).toBeLessThan(60);
    // No path for the unit id: 0A at once, nothing is sent on the serial line.
    const noPath = plant.read({ ...q, unitId: 40 });
    expect(noPath).toMatchObject({ status: 'exception', exceptionCode: 0x0a });
    expect(noPath.gateway?.attempts.length).toBe(0);
    expect(noPath.waitedMs).toBeLessThan(20);
    expect(isGatewayTargetFailure(noPath, 'vfd1')).toBe(false);
    // An exception of the device itself is passed on and is not a gateway failure.
    plant.setPower('vfd1', true);
    const refused = plant.read({ ...q, address: 0 });
    expect(refused).toMatchObject({ status: 'exception', exceptionCode: 2 });
    expect(isGatewayTargetFailure(refused, 'vfd1')).toBe(false);
  });
});

describe('polling three stations with one of them dead', () => {
  const base = { vfdPowered: false };

  it('SCADA less patient than the gateway: the healthy stations time out too', () => {
    const r = simulatePolling({ ...base, scadaTimeoutMs: 500, gatewayTimeoutMs: 1000, gatewayRetries: 2 });
    expect(r.verdict).toBe('healthy-timeouts');
    expect(r.stations.tc1.timeouts).toBeGreaterThan(0);
    expect(r.stations.pm1.timeouts).toBeGreaterThan(0);
    expect(r.stations.vfd1.gatewayFailures).toBe(0);
    expect(r.healthyMaxGapMs).toBeGreaterThan(UPDATE_LIMIT_MS);
    // The gateway keeps working through requests SCADA has long given up on.
    expect(r.serial.filter((s) => s.station === 'vfd1' && s.status === 'timeout').length).toBeGreaterThanOrEqual(3);
  });

  it('patient SCADA, slow gateway: consistent but 3 s per round', () => {
    const r = simulatePolling({ ...base, scadaTimeoutMs: 4000, gatewayTimeoutMs: 1000, gatewayRetries: 2 });
    expect(r.verdict).toBe('too-slow');
    expect(r.stations.vfd1.gatewayFailures).toBe(r.stations.vfd1.polls);
    expect(r.stations.tc1.timeouts).toBe(0);
    expect(r.stations.tc1.meanGapMs).toBeGreaterThan(3000);
    expect(r.stations.tc1.meanGapMs).toBeLessThan(3200);
  });

  it('gateway budget below one second and SCADA above it: everybody is served', () => {
    const r = simulatePolling({ ...base, scadaTimeoutMs: 800, gatewayTimeoutMs: 300, gatewayRetries: 1 });
    expect(r.verdict).toBe('ok');
    expect(r.healthyMaxGapMs).toBeLessThan(UPDATE_LIMIT_MS);
    expect(r.stations.tc1.meanGapMs).toBeGreaterThan(600);
    expect(r.stations.tc1.meanGapMs).toBeLessThan(720);
    expect(r.stations.vfd1.lastException).toBe(0x0b);
    expect(r.stations.vfd1.ok).toBe(0);
    // The alternative fix works as well: make the gateway quicker than the SCADA timeout that is already there.
    expect(simulatePolling({ ...base, scadaTimeoutMs: 500, gatewayTimeoutMs: 200, gatewayRetries: 1 }).verdict).toBe('ok');
  });

  it('SCADA slightly too hasty: data flows, but the diagnosis is lost', () => {
    const r = simulatePolling({ ...base, scadaTimeoutMs: 500, gatewayTimeoutMs: 300, gatewayRetries: 1 });
    expect(r.verdict).toBe('no-0b');
    expect(r.stations.vfd1.timeouts).toBe(r.stations.vfd1.polls);
    expect(r.stations.tc1.ok).toBe(r.stations.tc1.polls);
  });

  it('a gateway budget of one second or more is too slow whatever SCADA does', () => {
    expect(simulatePolling({ ...base, scadaTimeoutMs: 2000, gatewayTimeoutMs: 500, gatewayRetries: 1 }).verdict).toBe('too-slow');
    expect(simulatePolling({ ...base, scadaTimeoutMs: 5000, gatewayTimeoutMs: 1000, gatewayRetries: 0 }).verdict).toBe('too-slow');
  });

  it('with every station alive there is nothing to tune, and each one keeps its 500 ms', () => {
    const r = simulatePolling({ vfdPowered: true, scadaTimeoutMs: 500, gatewayTimeoutMs: 1000, gatewayRetries: 2 });
    expect(r.verdict).toBe('vfd-online');
    for (const s of Object.values(r.stations)) {
      expect(s.ok).toBe(s.polls);
      expect(s.meanGapMs).toBeCloseTo(500, 0);
    }
  });

  it('is deterministic', () => {
    const s = { ...base, scadaTimeoutMs: 800, gatewayTimeoutMs: 300, gatewayRetries: 1 };
    expect(simulatePolling(s)).toEqual(simulatePolling(s));
  });
});

describe('frame comparison', () => {
  it('the two frames carry the same PDU', () => {
    const f = compareFrames();
    expect(f.rtu).toEqual([0x02, 0x04, 0x00, 0x00, 0x00, 0x02, 0x71, 0xf8]);
    expect(f.tcp).toEqual([0x00, 0x01, 0x00, 0x00, 0x00, 0x06, 0x02, 0x04, 0x00, 0x00, 0x00, 0x02]);
    expect(f.tcp.slice(7)).toEqual(f.pdu);
    expect(f.rtu.slice(1, -2)).toEqual(f.pdu);
  });

  it('only the exact set of one-sided fields completes the exercise', () => {
    expect(judgeMarks(new Set(TCP_ONLY_FIELDS), new Set(RTU_ONLY_FIELDS)).done).toBe(true);
    expect(judgeMarks(new Set(), new Set())).toMatchObject({ done: false, missing: 4 });
    expect(judgeMarks(new Set(['transactionId', 'protocolId']), new Set(['crc']))).toMatchObject({ done: false, missing: 1 });
    // Marking everything is not a solution: the unit id is the RTU address, and the PDU is shared.
    const all = judgeMarks(new Set(['transactionId', 'protocolId', 'length', 'unitId', 'function', 'startAddress', 'quantity']), new Set(['address', 'function', 'startAddress', 'quantity', 'crc']));
    expect(all.done).toBe(false);
    expect(all.wrongTcp).toEqual(['unitId', 'function', 'startAddress', 'quantity']);
    expect(all.wrongRtu).toEqual(['address', 'function', 'startAddress', 'quantity']);
  });
});

describe('timeoutFit', () => {
  it('only says "ok" when exception 0B really arrives before SCADA gives up', () => {
    for (const timeoutMs of [50, 100, 300, 450]) for (const retries of [0, 1, 3, 5]) {
      const worst = gatewayWorstCaseMs({ timeoutMs, retries });
      expect(timeoutFit(worst, { timeoutMs, retries })).toBe('short');
      expect(timeoutFit(worst + 1, { timeoutMs, retries })).toBe('tight');
      const scadaTimeoutMs = worst + 25 * (1 + retries);
      expect(timeoutFit(scadaTimeoutMs, { timeoutMs, retries })).toBe('ok');
      const r = simulatePolling({ scadaTimeoutMs, gatewayTimeoutMs: timeoutMs, gatewayRetries: retries, vfdPowered: false });
      expect(r.stations.vfd1.timeouts).toBe(0);
      expect(r.stations.vfd1.gatewayFailures).toBe(r.stations.vfd1.polls);
    }
  });
});
