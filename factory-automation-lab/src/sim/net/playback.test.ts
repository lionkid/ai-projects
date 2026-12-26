import { describe, expect, it } from 'vitest';
import { Host, Network, Switch, describeStep, isMovement, traceSteps } from './index';
import type { TraceEvent } from './index';

const MASK = '255.255.255.0';

/** ENG1, PLC1 and HMI1 on ports 1–3 of SW1; caches empty, trace cleared. */
function star(): { net: Network; eng: Host } {
  const net = new Network();
  const eng = net.addDevice(new Host({ id: 'eng1', name: 'ENG1', ip: '192.168.10.200', mask: MASK }));
  net.addDevice(new Host({ id: 'plc1', name: 'PLC1', ip: '192.168.10.10', mask: MASK }));
  net.addDevice(new Host({ id: 'hmi1', name: 'HMI1', ip: '192.168.10.20', mask: MASK }));
  net.addDevice(new Switch({ id: 'sw1', name: 'SW1', ports: 4 }));
  net.connect('sw1:1', 'eng1', { id: 'L1' });
  net.connect('sw1:2', 'plc1', { id: 'L2' });
  net.connect('sw1:3', 'hmi1', { id: 'L3' });
  net.runUntilIdle();
  net.clearTrace();
  return { net, eng };
}

function pingOnce(): { net: Network; events: TraceEvent[] } {
  const { net, eng } = star();
  const mark = net.traceMark;
  eng.ping('192.168.10.10', { count: 1 });
  net.runUntilIdle();
  return { net, events: net.traceSince(mark) };
}

describe('traceSteps', () => {
  it('returns nothing for an empty trace', () => {
    expect(traceSteps([])).toEqual([]);
  });

  it('splits a ping into what happens at a device and what travels on the cables', () => {
    const { events } = pingOnce();
    const steps = traceSteps(events);
    // Four frames (ARP request, ARP reply, echo request, echo reply), each: leaves the sender,
    // arrives at the switch, leaves the switch, arrives at the receiver.
    expect(steps.map((s) => `${s.frameId}/${s.wave}/${s.moving ? 'move' : 'at'}`)).toEqual([
      '1/0/move', '1/1/at', '1/1/move', '1/2/at',
      '2/0/move', '2/1/at', '2/1/move', '2/2/at',
      '3/0/move', '3/1/at', '3/1/move', '3/2/at',
      '4/0/move', '4/1/at', '4/1/move', '4/2/at',
    ]);
    // Moving steps hold transmissions only (each names its cable), the others none.
    for (const s of steps) {
      expect(s.events.every((e) => isMovement(e) === s.moving)).toBe(true);
      if (s.moving) expect(s.events.every((e) => typeof e.linkId === 'string')).toBe(true);
    }
    // Nothing is lost or duplicated.
    expect(steps.flatMap((s) => s.events)).toHaveLength(events.length);
    expect(new Set(steps.flatMap((s) => s.events)).size).toBe(events.length);
  });

  it('keeps the copies of a flooded frame in one step so that they can be animated together', () => {
    const steps = traceSteps(pingOnce().events);
    const flood = steps[2];
    expect(flood.events.map((e) => [e.kind, e.device, e.port, e.linkId])).toEqual([['flood', 'sw1', 2, 'L2'], ['flood', 'sw1', 3, 'L3']]);
    // Both receivers are handled in the step that follows: PLC1 answers, HMI1 ignores the request.
    expect(steps[3].events.map((e) => `${e.kind}@${e.device}`)).toEqual(['receive@plc1', 'deliver@plc1', 'arp-update@plc1', 'receive@hmi1', 'ignore@hmi1']);
    // The known unicast frames leave the switch through one port only.
    expect(steps[6].events.map((e) => [e.kind, e.port])).toEqual([['forward', 1]]);
    expect(steps[10].events.map((e) => [e.kind, e.port])).toEqual([['forward', 2]]);
  });

  it('makes a step of its own for an event without a frame', () => {
    const { net } = star();
    const mark = net.traceMark;
    net.setLinkUp('L2', false);
    net.setLinkUp('L2', true);
    const events = net.traceSince(mark).filter((e) => e.kind === 'link');
    expect(events).toHaveLength(2);
    expect(events.every((e) => e.frameId === 0)).toBe(true);
    const steps = traceSteps(events);
    expect(steps).toHaveLength(2);
    expect(steps.every((s) => !s.moving && s.events.length === 1)).toBe(true);
  });

  it('accepts a filtered trace', () => {
    const { events } = pingOnce();
    const icmp = events.filter((e) => e.frame?.type === 'ipv4');
    expect(traceSteps(icmp).map((s) => s.frameId)).toEqual([3, 3, 3, 3, 4, 4, 4, 4]);
  });
});

describe('describeStep', () => {
  it('writes one line per event and names devices as the learner sees them', () => {
    const { net, events } = pingOnce();
    const steps = traceSteps(events);
    const send = describeStep(steps[0], { network: net });
    expect(send).toHaveLength(1);
    expect(send[0].text).toBe('ENG1 送出　ARP 請求：誰是 192.168.10.10？請回覆 192.168.10.200');
    expect(send[0].event).toBe(steps[0].events[0]);
  });

  it('merges the copies of a flood into one sentence', () => {
    const { net, events } = pingOnce();
    const lines = describeStep(traceSteps(events)[2], { network: net });
    expect(lines).toHaveLength(1);
    expect(lines[0].text).toContain('SW1：這是廣播訊框，從 port 2、3 泛洪 (flood) 出去');
    // Without the network the device id is used.
    expect(describeStep(traceSteps(events)[2])[0].text).toContain('sw1：這是廣播訊框，從 port 2、3 泛洪');
  });

  it('leaves out plain arrivals unless asked', () => {
    const { net, events } = pingOnce();
    const atSwitch = traceSteps(events)[1];
    expect(atSwitch.events.map((e) => e.kind)).toEqual(['receive', 'learn']);
    expect(describeStep(atSwitch, { network: net }).map((l) => l.event.kind)).toEqual(['learn']);
    expect(describeStep(atSwitch, { network: net, verbose: true }).map((l) => l.event.kind)).toEqual(['receive', 'learn']);
    // An arrival with nothing else to report gives no line at all.
    expect(describeStep(traceSteps(events)[9], { network: net })).toEqual([]);
  });

  it('describes the whole ping in the order a learner would tell it', () => {
    const { net, events } = pingOnce();
    const text = traceSteps(events).flatMap((s) => describeStep(s, { network: net })).map((l) => l.text);
    // 4 sends, 2 MAC addresses learned, 1 flood, 3 forwards, 4 deliveries, 2 ARP cache entries, 1 ignored request.
    expect(text).toHaveLength(17);
    expect(text[1]).toBe('SW1 學到 02:00:00:00:00:01 在 port 1（VLAN 1）');
    expect(text[5]).toBe('HMI1 不是 192.168.10.10，不回應');
    expect(text[16]).toBe('ENG1 接收並處理　ICMP echo reply（Ping 回應）192.168.10.10 → 192.168.10.200，seq 1，TTL 64');
  });
});
