import { describe, it, expect } from 'vitest';
import { Network, Host, Switch, Router, CyclicConnection, diffModules, RT_IDENTIFY_MAC } from './index';
import type { CyclicOptions } from './index';

const RIO = { name: 'rio1', modules: ['DI8', 'DO8'] };

/**
 * PLC1 and RIO1 on one cable (link `L1`, 0.1 ms each way), cycle 10 ms, watchdog factor 3.
 *
 * Hand-calculated timeline of a successful start:
 *   0.0 identify →  0.1 device answers  → 0.2 connect → 0.3 device starts → 0.4 controller starts
 * so the device sends at 10.3, 20.3, … (arriving 10.4, 20.4, …) and the controller at 10.4, 20.4, …
 * (arriving 10.5, 20.5, …).
 */
function pair(o: Partial<CyclicOptions> = {}) {
  const net = new Network();
  const plc = net.addDevice(new Host({ id: 'plc1', ip: '192.168.10.10', mask: '255.255.255.0' }));
  const rio = net.addDevice(new Host({ id: 'rio1', ip: '192.168.10.30', mask: '255.255.255.0' }));
  net.connect('plc1', 'rio1');
  net.clearTrace();
  const io = new CyclicConnection(net, { controller: plc, device: rio, periodMs: 10, expected: RIO, ...o });
  return { net, plc, rio, io };
}

function started(o: Partial<CyclicOptions> = {}) {
  const p = pair(o);
  p.io.start();
  p.net.runUntilIdle();
  return p;
}

describe('diffModules', () => {
  it('lists the slots that differ', () => {
    expect(diffModules(['DI8', 'DO8'], ['DI8', 'DO8'])).toEqual([]);
    expect(diffModules(['DI8', 'DO8', 'AI4'], ['DI8', 'DO4'])).toEqual([
      { slot: 2, expected: 'DO8', actual: 'DO4' },
      { slot: 3, expected: 'AI4', actual: null },
    ]);
    expect(diffModules([], ['DI8'])).toEqual([{ slot: 1, expected: null, actual: 'DI8' }]);
  });
});

describe('connecting', () => {
  it('finds the device by name, checks the modules and starts the cyclic exchange', () => {
    const { net, plc, rio, io } = pair();
    expect(io).toMatchObject({ state: 'stopped', deviceState: 'idle', failure: null, watchdogFactor: 3, watchdogMs: 30, id: 1 });
    io.start();
    expect(io.state).toBe('connecting');
    const run = net.runUntilIdle();
    expect(run.aborted).toBe(false);
    expect(io).toMatchObject({ state: 'running', deviceState: 'running', failure: null });
    expect(net.timeMs).toBe(0.4);
    expect(io.stats.connects).toBe(1);
    expect(io.history).toEqual([{ tMs: 0, state: 'connecting', failure: null }, { tMs: 0.4, state: 'running', failure: null }]);
    // The four handshake frames are ordinary traffic and show in the trace.
    expect(net.trace.filter((e) => e.kind === 'send').map((e) => [e.device, e.summary])).toEqual([
      ['plc1', 'RT identify "rio1"'],
      ['rio1', 'RT identify response "rio1"'],
      ['plc1', 'RT connect (2 modules)'],
      ['rio1', 'RT connect ok'],
    ]);
    const identify = net.trace.find((e) => e.kind === 'send')!.frame!;
    expect(identify).toMatchObject({ type: 'rt', src: plc.mac, dst: RT_IDENTIFY_MAC, bytes: 64 });
    expect(net.trace.find((e) => e.summary === 'RT connect (2 modules)')!.frame!.dst).toBe(rio.mac);
  });

  it('exchanges data every cycle without keeping runUntilIdle() busy or filling the trace', () => {
    const { net, io } = started();
    const mark = net.traceMark;
    io.outputs = { q0: true, speed: 1200 };
    io.inputs = [1, 0, 1, 1];
    expect(net.runUntilIdle().events).toBe(0);
    net.run(100);
    // Device frames arrive at 10.4 … 90.4 (9), controller frames at 10.5 … 90.5 (9).
    expect(io.stats).toMatchObject({ sent: { controller: 9, device: 9 }, received: { controller: 9, device: 9 }, lost: { controller: 0, device: 0 }, watchdogTrips: 0 });
    expect(io.deviceOutputs).toEqual({ q0: true, speed: 1200 });
    expect(io.controllerInputs).toEqual([1, 0, 1, 1]);
    expect(io.missed).toEqual({ controller: 0, device: 0 });
    expect(net.traceSince(mark)).toEqual([]);
    expect(net.idle).toBe(true);
    // New values travel with the next cycle.
    io.outputs = { q0: false, speed: 0 };
    net.run(110);
    expect(io.deviceOutputs).toEqual({ q0: false, speed: 0 });
  });

  it('can show the cyclic frames in the trace on request', () => {
    const { net, io } = started();
    net.clearTrace();
    net.traceBackground = true;
    net.run(25);
    expect(net.trace.filter((e) => e.kind === 'send').map((e) => [e.tMs, e.device, e.summary])).toEqual([
      [10.3, 'rio1', 'RT cyclic data'], [10.4, 'plc1', 'RT cyclic data'], [20.3, 'rio1', 'RT cyclic data'], [20.4, 'plc1', 'RT cyclic data'],
    ]);
    expect(net.trace.find((e) => e.kind === 'send')!.frame).toMatchObject({ background: true, bytes: 64 });
    expect(io.state).toBe('running');
  });

  it('name mismatch: the request arrives, but the device is called something else', () => {
    const { net, io } = pair({ actual: { name: 'rio-1', modules: RIO.modules } });
    io.start();
    net.runUntilIdle();
    expect(io).toMatchObject({ state: 'failed', failure: 'name-mismatch', deviceState: 'idle' });
    expect(io.failureDetail).toBe('no device is called "rio1"; the device that was reached is called "rio-1"');
    // The controller waits for the answer for 100 ms.
    expect(net.timeMs).toBe(100);
    expect(io.stats.connects).toBe(0);
    // Names are compared exactly.
    io.actual.name = 'RIO1';
    io.restart();
    net.runUntilIdle();
    expect(io.failure).toBe('name-mismatch');
    io.actual.name = 'rio1';
    io.restart();
    net.runUntilIdle();
    expect(io).toMatchObject({ state: 'running', failure: null, failureDetail: '' });
  });

  it('module mismatch: the device answers and says which slots differ', () => {
    const { net, io } = pair({ expected: { name: 'rio1', modules: ['DI8', 'DO8', 'AI4'] }, actual: { name: 'rio1', modules: ['DI8', 'DO4'] } });
    io.start();
    net.runUntilIdle();
    expect(io).toMatchObject({ state: 'failed', failure: 'module-mismatch', deviceState: 'idle' });
    expect(io.moduleDiff).toEqual([{ slot: 2, expected: 'DO8', actual: 'DO4' }, { slot: 3, expected: 'AI4', actual: null }]);
    expect(io.failureDetail).toBe('the modules of "rio1" differ from the project in slot 2, 3');
    // The refusal comes back at once (0.4 ms), not after a timeout.
    expect(io.history[io.history.length - 1]).toEqual({ tMs: 0.4, state: 'failed', failure: 'module-mismatch' });
    expect(net.trace.some((e) => e.summary === 'RT connect rejected: modules differ')).toBe(true);
    // Correct the project and the next automatic retry (1 s later) succeeds.
    io.expected.modules = ['DI8', 'DO4'];
    net.run(1100);
    expect(io).toMatchObject({ state: 'running', failure: null, moduleDiff: [] });
    expect(io.history[io.history.length - 1]).toEqual({ tMs: 1000.8, state: 'running', failure: null });
  });

  it('no response: device without power, cable unplugged', () => {
    const off = pair();
    off.rio.powered = false;
    off.io.start();
    off.net.runUntilIdle();
    expect(off.io).toMatchObject({ state: 'failed', failure: 'no-response' });
    expect(off.io.failureDetail).toBe('no answer to the search for "rio1"');
    expect(off.net.timeMs).toBe(100);

    const cut = pair();
    cut.net.setLinkUp('L1', false);
    cut.io.start();
    cut.net.runUntilIdle();
    expect(cut.io.failure).toBe('no-response');
    // The controller keeps trying in the background; the visible state stays "failed" meanwhile.
    const states: string[] = [];
    cut.io.onChange = (c) => states.push(`${c.state}/${c.deviceState}`);
    cut.net.run(5000);
    expect(states).toEqual([]);
    expect(cut.io.history.filter((h) => h.state === 'failed')).toHaveLength(1);
    cut.net.setLinkUp('L1', true);
    cut.net.run(6200);
    expect(cut.io.state).toBe('running');
    // The device side comes up first (it accepts the connect request), the controller one hop later.
    expect(states).toEqual(['failed/running', 'running/running']);
  });

  it('no response: controller and device in different VLANs, or behind a router', () => {
    const net = new Network();
    const plc = net.addDevice(new Host({ id: 'plc1', ip: '192.168.10.10', mask: '255.255.255.0', gateway: '192.168.10.1' }));
    const rio = net.addDevice(new Host({ id: 'rio1', ip: '192.168.10.30', mask: '255.255.255.0' }));
    const far = net.addDevice(new Host({ id: 'rio2', ip: '192.168.20.30', mask: '255.255.255.0', gateway: '192.168.20.1' }));
    const sw = net.addDevice(new Switch({ id: 'sw1', ports: 8 }));
    net.addDevice(new Router({ id: 'r1', interfaces: [{ name: 'a', ip: '192.168.10.1', mask: '255.255.255.0' }, { name: 'b', ip: '192.168.20.1', mask: '255.255.255.0' }] }));
    net.connect('sw1:1', 'plc1');
    net.connect('sw1:2', 'rio1');
    net.connect('sw1:8', 'r1:a');
    net.connect('r1:b', 'rio2');
    sw.setPortConfig(2, { pvid: 20 });
    const vlan = new CyclicConnection(net, { controller: plc, device: rio, periodMs: 10, expected: RIO });
    const routed = new CyclicConnection(net, { controller: plc, device: far, periodMs: 10, expected: { name: 'rio2', modules: [] } });
    expect([vlan.id, routed.id]).toEqual([1, 2]);
    vlan.start();
    routed.start();
    net.runUntilIdle();
    expect(vlan.failure).toBe('no-response');
    expect(routed.failure).toBe('no-response');
    // IP connectivity through the router is fine all the same.
    const ping = plc.ping('192.168.20.30', { count: 1 });
    net.runUntilIdle();
    expect(ping.results[0].status).toBe('reply');
    // Same VLAN: the next retry connects.
    sw.setPortConfig(2, { pvid: 1 });
    net.runFor(1200);
    expect(vlan.state).toBe('running');
    expect(routed.state).toBe('failed');
  });

  it('validates its options', () => {
    const { net, plc, rio } = pair();
    const base = { controller: plc, device: rio, expected: RIO };
    expect(() => new CyclicConnection(net, { ...base, periodMs: 0 })).toThrow(RangeError);
    expect(() => new CyclicConnection(net, { ...base, periodMs: 10, watchdogFactor: 0 })).toThrow(RangeError);
    expect(() => new CyclicConnection(net, { ...base, periodMs: 10, watchdogFactor: 2.5 })).toThrow(RangeError);
    expect(() => new CyclicConnection(net, { ...base, device: plc, periodMs: 10 })).toThrow(/two different hosts/);
  });
});

describe('watchdog', () => {
  it('survives a gap of one cycle', () => {
    const { net, io } = started();
    net.run(25);
    // Down from 25 to 35 ms: the frames of cycle 3 (sent at 30.3 / 30.4) are lost, cycle 4 arrives.
    net.setLinkUp('L1', false);
    net.run(35);
    net.setLinkUp('L1', true);
    net.run(38);
    // Half a period after the frame was due each side has noticed one missing cycle.
    expect(io.missed).toEqual({ controller: 1, device: 1 });
    net.run(100);
    expect(io).toMatchObject({ state: 'running', deviceState: 'running' });
    expect(io.missed).toEqual({ controller: 0, device: 0 });
    expect(io.stats).toMatchObject({ lost: { controller: 1, device: 1 }, watchdogTrips: 0, connects: 1 });
    expect(io.stats.received).toEqual({ controller: 8, device: 8 });
  });

  it('survives a gap of two cycles (factor 3)', () => {
    const { net, io } = started();
    net.run(25);
    net.setLinkUp('L1', false);
    net.run(45);
    net.setLinkUp('L1', true);
    net.run(48);
    expect(io.missed).toEqual({ controller: 2, device: 2 });
    net.run(100);
    expect(io).toMatchObject({ state: 'running', deviceState: 'running' });
    expect(io.stats).toMatchObject({ lost: { controller: 2, device: 2 }, watchdogTrips: 0 });
  });

  it('trips after three missing cycles: device goes to the safe state, controller reports the failure', () => {
    const { net, io } = started();
    io.outputs = 'RUN';
    io.inputs = 'DATA';
    const seen: string[] = [];
    io.onChange = (c) => seen.push(`${net.timeMs} ${c.state}/${c.failure ?? '-'}/${c.deviceState}`);
    net.run(25);
    expect([io.deviceOutputs, io.controllerInputs]).toEqual(['RUN', 'DATA']);
    net.setLinkUp('L1', false);
    // Last frames arrived at 20.4 (controller) and 20.5 (device). Missing cycles are noticed at
    // +15, +25 and +35 ms, so the third one, and with it the trip, comes at 55.4 and 55.5 ms.
    net.run(55.3);
    expect(io.missed).toEqual({ controller: 2, device: 2 });
    expect(io).toMatchObject({ state: 'running', deviceState: 'running' });
    net.run(55.45);
    expect(io).toMatchObject({ state: 'failed', failure: 'watchdog', deviceState: 'running' });
    net.run(55.6);
    expect(io.deviceState).toBe('safe');
    expect(seen).toEqual(['55.4 failed/watchdog/running', '55.5 failed/watchdog/safe']);
    expect(io.failureDetail).toBe('3 cycles in a row without data from "rio1" (watchdog time 30 ms)');
    expect(io.stats).toMatchObject({ watchdogTrips: 1, lost: { controller: 3, device: 3 } });
    // Outputs fall back to their substitute values; the controller no longer has valid inputs.
    expect([io.deviceOutputs, io.controllerInputs]).toEqual([null, null]);
    expect(io.history[io.history.length - 1]).toEqual({ tMs: 55.4, state: 'failed', failure: 'watchdog' });
  });

  it('a larger factor tolerates the same gap', () => {
    const { net, io } = started({ watchdogFactor: 5 });
    expect(io.watchdogMs).toBe(50);
    net.run(25);
    net.setLinkUp('L1', false);
    net.run(62);
    net.setLinkUp('L1', true);
    net.run(120);
    expect(io.state).toBe('running');
    expect(io.stats).toMatchObject({ lost: { controller: 4, device: 4 }, watchdogTrips: 0 });
  });

  it('reconnects by itself once the path is back', () => {
    const { net, io } = started();
    net.run(25);
    net.setLinkUp('L1', false);
    net.run(500);
    expect(io).toMatchObject({ state: 'failed', failure: 'watchdog', deviceState: 'safe' });
    // First retry at 55.4 + 1000 ms finds nobody (and waits 100 ms for the answer).
    net.run(1200);
    expect(io).toMatchObject({ state: 'failed', failure: 'no-response' });
    net.setLinkUp('L1', true);
    // Retries follow every 1000 + 100 ms: 1055.4, 2155.4, … The one at 2155.4 succeeds 0.4 ms later.
    net.run(2155.7);
    expect(io.state).toBe('failed');
    net.run(2156);
    expect(io).toMatchObject({ state: 'running', failure: null, deviceState: 'running' });
    expect(io.stats).toMatchObject({ connects: 2, watchdogTrips: 1 });
    expect(io.history.map((h) => [h.tMs, h.state, h.failure])).toEqual([
      [0, 'connecting', null], [0.4, 'running', null], [55.4, 'failed', 'watchdog'], [1155.4, 'failed', 'no-response'], [2155.8, 'running', null],
    ]);
    net.run(2300);
    expect(io.missed).toEqual({ controller: 0, device: 0 });
  });

  it('a device that loses power stops answering; it comes back idle and is reconnected', () => {
    const { net, rio, io } = started();
    net.run(25);
    rio.powered = false;
    net.run(100);
    expect(io).toMatchObject({ state: 'failed', failure: 'watchdog', deviceState: 'idle' });
    rio.powered = true;
    net.run(1300);
    expect(io).toMatchObject({ state: 'running', deviceState: 'running' });
  });

  it('does not retry when retryMs is 0', () => {
    const { net, io } = started({ retryMs: 0 });
    net.run(25);
    net.setLinkUp('L1', false);
    net.run(100);
    net.setLinkUp('L1', true);
    net.run(10000);
    expect(io).toMatchObject({ state: 'failed', failure: 'watchdog' });
    io.restart();
    net.runUntilIdle();
    expect(io.state).toBe('running');
  });
});

describe('stopping', () => {
  it('stop() ends the exchange on both sides; start() connects again', () => {
    const { net, io } = started();
    net.run(50);
    const sent = { ...io.stats.sent };
    io.stop();
    expect(io).toMatchObject({ state: 'stopped', deviceState: 'idle', failure: null, deviceOutputs: null, controllerInputs: null });
    net.run(500);
    expect(io.stats.sent).toEqual(sent);
    expect(io.stats.watchdogTrips).toBe(0);
    io.start();
    io.start();
    net.runUntilIdle();
    expect(io.state).toBe('running');
    expect(io.stats.connects).toBe(2);
  });

  it('destroy() detaches from the hosts', () => {
    const { net, io } = started();
    io.destroy();
    expect(io.state).toBe('stopped');
    io.start();
    net.runUntilIdle();
    // Nobody listens for the answers any more.
    expect(io).toMatchObject({ state: 'failed', failure: 'no-response' });
  });

  it('two connections of one controller are independent', () => {
    const net = new Network();
    const plc = net.addDevice(new Host({ id: 'plc1', ip: '192.168.10.10', mask: '255.255.255.0' }));
    const a = net.addDevice(new Host({ id: 'rio1', ip: '192.168.10.30', mask: '255.255.255.0' }));
    const b = net.addDevice(new Host({ id: 'rio2', ip: '192.168.10.31', mask: '255.255.255.0' }));
    net.addDevice(new Switch({ id: 'sw1', ports: 8 }));
    net.connect('sw1:1', 'plc1');
    net.connect('sw1:2', 'rio1', { id: 'A' });
    net.connect('sw1:3', 'rio2', { id: 'B' });
    const ioA = new CyclicConnection(net, { controller: plc, device: a, periodMs: 8, expected: { name: 'rio1', modules: ['DI8'] } });
    const ioB = new CyclicConnection(net, { controller: plc, device: b, periodMs: 4, expected: { name: 'rio2', modules: ['DO8'] } });
    ioA.start();
    ioB.start();
    net.runUntilIdle();
    expect([ioA.state, ioB.state]).toEqual(['running', 'running']);
    ioA.outputs = 'for A';
    ioB.outputs = 'for B';
    net.runFor(50);
    expect([ioA.deviceOutputs, ioB.deviceOutputs]).toEqual(['for A', 'for B']);
    net.setLinkUp('A', false);
    net.runFor(200);
    expect([ioA.state, ioB.state]).toEqual(['failed', 'running']);
    expect(ioB.stats.lost).toEqual({ controller: 0, device: 0 });
    expect(net.stats.storm).toBe(false);
  });
});
