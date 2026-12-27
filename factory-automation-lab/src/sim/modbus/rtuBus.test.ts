import { describe, it, expect } from 'vitest';
import { createRng, parseHexBytes } from '../util';
import { daisyChain, type Rs485Node, type Rs485Segment } from '../serial/rs485';
import { encodeUart, parseUartConfig, sampleUart, type UartConfig } from '../serial/uart';
import { ModbusDataStore } from './datastore';
import { buildRequest } from './pdu';
import { RtuBus, splitFrames, type RtuTransaction, type TransactionStatus } from './rtuBus';
import { ModbusSlave } from './slave';

const hex = (text: string): number[] => parseHexBytes(text)!;
const cfg = (text: string): UartConfig => parseUartConfig(text)!;

/** A slave with holding registers 0–19 holding unitId × 100 + address. */
function device(unitId: number): ModbusSlave {
  const store = new ModbusDataStore();
  for (let a = 0; a < 20; a++) store.define({ table: 'holdingRegisters', address: a, name: `R${a}`, initial: unitId * 100 + a });
  return new ModbusSlave({ unitId, store });
}

/** A bus with slaves 1, 2 and 3 and no response jitter, so that every time can be checked by hand. */
function makeBus(settings = '9600 8E1', segment?: Rs485Segment) {
  const bus = new RtuBus({ config: cfg(settings), segment, rng: createRng(3) });
  const atts = [1, 2, 3].map((id) => bus.attach(device(id), { responseJitterMs: 0 }));
  return { bus, atts };
}

const READ2 = buildRequest({ fc: 3, address: 0, quantity: 2 });
const tally = (bus: RtuBus, unitId: number, n: number, timeoutMs = 100): Partial<Record<TransactionStatus, number>> => {
  const out: Partial<Record<TransactionStatus, number>> = {};
  for (let i = 0; i < n; i++) {
    const s = bus.transact(unitId, READ2, { timeoutMs }).status;
    out[s] = (out[s] ?? 0) + 1;
  }
  return out;
};

describe('RtuBus: a healthy exchange', () => {
  it('returns the response and the exact timing', () => {
    const { bus } = makeBus('9600 8E1');
    const tx = bus.transact(1, buildRequest({ fc: 3, address: 0, quantity: 10 }));
    expect(tx.status).toBe('ok');
    expect(tx.request.bytes).toEqual(hex('01 03 00 00 00 0A C5 CD'));
    expect(tx.response!.bytes).toHaveLength(25);
    expect(tx.response!.parsed).toEqual({ kind: 'registers', fc: 3, values: [100, 101, 102, 103, 104, 105, 106, 107, 108, 109] });
    // 9600 8E1: 11 bits per byte → 1.1458 ms per byte.
    expect(tx.requestMs).toBeCloseTo(9.1667, 3);      // 8 bytes
    expect(tx.turnaroundMs).toBeCloseTo(9.0104, 3);   // 3.5 characters (4.0104 ms) + 5 ms processing
    expect(tx.responseMs).toBeCloseTo(28.6458, 3);    // 25 bytes
    expect(tx.totalMs).toBeCloseTo(46.8229, 3);
    expect(bus.nowMs).toBeCloseTo(46.8229, 3);
    expect(tx.slaves.map((s) => s.outcome)).toEqual(['accepted', 'not-addressed', 'not-addressed']);
    expect(tx.slaves[1].received).toEqual(tx.request.bytes); // everybody hears everything
    expect(tx.events.map((e) => e.type)).toEqual(['request', 'request-end', 'slave-accept', 'response', 'response-end', 'master-rx', 'done']);
    expect(tx.events.map((e) => e.who)).toEqual(['master', 'master', 'S1', 'S1', 'S1', 'master', 'master']);
  });

  it('keeps 3.5 character times between transactions', () => {
    const { bus } = makeBus('9600 8E1');
    const a = bus.transact(1, READ2);
    const b = bus.transact(2, READ2);
    expect(bus.interFrameMs).toBeCloseTo(4.0104, 3);
    expect(b.startMs).toBeCloseTo(a.startMs + a.totalMs + 4.0104, 3);
    expect(b.response!.parsed).toEqual({ kind: 'registers', fc: 3, values: [200, 201] });
    const c = bus.transact(3, READ2, { atMs: 500 });
    expect(c.startMs).toBe(500);
  });

  it('uses the fixed 1.75 ms gap above 19200 bit/s', () => {
    const { bus } = makeBus('115200 8E1');
    const tx = bus.transact(1, READ2);
    expect(tx.status).toBe('ok');
    expect(tx.turnaroundMs).toBeCloseTo(1.75 + 5, 3);
    expect(bus.interFrameMs).toBe(1.75);
  });

  it('works with 8N1, 8N2 and 8O1 as long as both sides agree', () => {
    for (const s of ['19200 8N1', '19200 8N2', '38400 8O1']) {
      const { bus } = makeBus(s);
      expect(bus.transact(2, READ2).status).toBe('ok');
    }
  });
});

describe('RtuBus: exceptions are successful exchanges', () => {
  it('bad address → exception 02', () => {
    const { bus } = makeBus();
    const tx = bus.transact(1, buildRequest({ fc: 3, address: 18, quantity: 4 }));
    expect(tx.status).toBe('exception');
    expect(tx.exceptionCode).toBe(2);
    expect(tx.response!.bytes).toEqual(hex('01 83 02 C0 F1'));
    expect(tx.totalMs).toBeLessThan(30); // it comes back as fast as a normal answer
  });

  it('unsupported function → exception 01, illegal quantity → exception 03', () => {
    const { bus } = makeBus();
    expect(bus.transact(1, buildRequest({ fc: 4, address: 0, quantity: 1 })).exceptionCode).toBe(2); // no input registers defined
    expect(bus.transact(1, [0x2b, 0x0e, 0x01, 0x00]).status).toBe('exception');
    expect(bus.transact(1, [0x2b, 0x0e, 0x01, 0x00]).exceptionCode).toBe(1);
    expect(bus.transact(1, buildRequest({ fc: 3, address: 0, quantity: 126 })).exceptionCode).toBe(3);
  });
});

describe('RtuBus: silence', () => {
  it('unknown address → timeout after exactly the timeout', () => {
    const { bus } = makeBus('9600 8E1');
    const tx = bus.transact(9, READ2, { timeoutMs: 300 });
    expect(tx.status).toBe('timeout');
    expect(tx.response).toBeUndefined();
    expect(tx.totalMs).toBeCloseTo(9.1667 + 300, 3);
    expect(tx.slaves.every((s) => s.outcome === 'not-addressed')).toBe(true);
    expect(tx.events[tx.events.length - 1]).toMatchObject({ who: 'master', type: 'timeout' });
  });

  it('switched-off slave → timeout', () => {
    const { bus, atts } = makeBus();
    atts[1].online = false;
    const tx = bus.transact(2, READ2, { timeoutMs: 100 });
    expect(tx.status).toBe('timeout');
    expect(tx.slaves[1].outcome).toBe('offline');
    expect(bus.transact(1, READ2).status).toBe('ok');
  });

  it('wrong baud rate at one slave → that slave sees garbage and stays silent', () => {
    for (const wrong of [9600, 38400]) {
      const { bus, atts } = makeBus('19200 8E1');
      atts[0].config.baud = wrong;
      const tx = bus.transact(1, READ2, { timeoutMs: 100 });
      expect(tx.status).toBe('timeout');
      expect(tx.slaves[0].outcome).toBe('char-error');
      expect(tx.slaves[0].received).not.toEqual(tx.request.bytes);
      expect(tx.slaves[0].parityErrors + tx.slaves[0].framingErrors).toBeGreaterThan(0);
      expect(tx.events.some((e) => e.who === 'S1' && e.type === 'slave-discard')).toBe(true);
      // The other slaves are not affected.
      expect(bus.transact(2, READ2, { timeoutMs: 100 }).status).toBe('ok');
      expect(bus.transact(3, READ2, { timeoutMs: 100 }).status).toBe('ok');
    }
  });

  it('wrong parity at one slave → parity or framing errors there → timeout', () => {
    const { bus, atts } = makeBus('19200 8E1');
    atts[0].config.parity = 'O';
    let tx = bus.transact(1, READ2, { timeoutMs: 100 });
    expect(tx.status).toBe('timeout');
    expect(tx.slaves[0]).toMatchObject({ outcome: 'char-error', parityErrors: 8, framingErrors: 0 });
    expect(tx.slaves[0].received).toEqual(tx.request.bytes); // the data bits are right, the check fails
    atts[0].config.parity = 'N'; // 8N1 against the master's 8E1
    tx = bus.transact(1, READ2, { timeoutMs: 100 });
    expect(tx.status).toBe('timeout');
    expect(tx.slaves[0].outcome).toBe('char-error');
    expect(tx.slaves[0].framingErrors).toBeGreaterThan(0);
  });

  it('wrong baud rate at the master → nobody answers anybody', () => {
    const { bus } = makeBus('19200 8E1');
    bus.config.baud = 9600;
    for (const id of [1, 2, 3]) expect(bus.transact(id, READ2, { timeoutMs: 100 }).status).toBe('timeout');
  });

  it('a slave that needs longer than the timeout → timeout; its late answer disturbs what follows', () => {
    const { bus, atts } = makeBus('19200 8E1');
    atts[0].responseDelayMs = 150;
    const first = bus.transact(1, READ2, { timeoutMs: 100 });
    expect(first.status).toBe('timeout');
    expect(first.slaves[0].outcome).toBe('accepted'); // the slave did get it and is working on the answer
    expect(first.events.some((e) => e.who === 'S1' && e.type === 'response' && e.tMs > first.totalMs)).toBe(true);
    // The retry goes out while the slave is still busy with the first request …
    const retry = bus.transact(1, READ2, { timeoutMs: 100 });
    expect(retry.slaves[0].outcome).toBe('busy');
    // … and what the master receives is the answer to the FIRST request, arriving about 50 ms late.
    expect(retry.status).toBe('ok');
    expect(retry.turnaroundMs).toBeGreaterThan(30);
    expect(retry.turnaroundMs).toBeLessThan(60);
    // With a timeout that fits the device everything is fine.
    bus.flush();
    expect(bus.transact(1, READ2, { timeoutMs: 300 }).status).toBe('ok');
  });

  it('a late answer is taken for the answer of the next request to ANOTHER slave → frame error', () => {
    const { bus, atts } = makeBus('19200 8E1');
    atts[0].responseDelayMs = 110;
    expect(bus.transact(1, READ2, { timeoutMs: 100 }).status).toBe('timeout');
    atts[1].responseDelayMs = 60; // slave 2 answers later than the stray frame from slave 1
    const tx = bus.transact(2, READ2, { timeoutMs: 100 });
    expect(tx.status).toBe('frame-error');
    expect(tx.detail).toMatch(/answer from unit 1, expected unit 2/);
  });
});

describe('RtuBus: broadcast', () => {
  it('is executed by every slave and answered by none', () => {
    const { bus, atts } = makeBus('9600 8E1');
    const tx = bus.transact(0, buildRequest({ fc: 6, address: 5, value: 4242 }));
    expect(tx.status).toBe('broadcast');
    expect(tx.response).toBeUndefined();
    expect(tx.slaves.map((s) => s.outcome)).toEqual(['accepted', 'accepted', 'accepted']);
    for (const a of atts) expect(a.slave.store.get('holdingRegisters', 5)).toBe(4242);
    expect(tx.totalMs).toBeCloseTo(9.1667 + 100, 3); // request + the turnaround delay the master grants
    // A broadcast read makes no sense: nothing happens, nobody answers.
    expect(bus.transact(0, READ2).status).toBe('broadcast');
  });
});

describe('RtuBus: duplicate address', () => {
  it('both slaves answer at once and the master receives a damaged frame', () => {
    const bus = new RtuBus({ config: cfg('19200 8E1'), rng: createRng(11) });
    bus.attach(device(1));
    const twin = device(1);
    twin.store.set('holdingRegisters', 0, 999); // different content, same address
    bus.attach(twin);
    bus.attach(device(2));
    const seen: Partial<Record<TransactionStatus, number>> = {};
    let collisions = 0;
    for (let i = 0; i < 50; i++) {
      const tx = bus.transact(1, READ2, { timeoutMs: 100 });
      seen[tx.status] = (seen[tx.status] ?? 0) + 1;
      if (tx.events.some((e) => e.type === 'collision' && e.nodes?.includes('S1') && e.nodes.includes('S2'))) collisions++;
      expect(tx.slaves.slice(0, 2).map((s) => s.outcome)).toEqual(['accepted', 'accepted']);
    }
    expect(collisions).toBe(50);
    expect(seen.ok ?? 0).toBe(0);
    expect((seen['crc-error'] ?? 0) + (seen['frame-error'] ?? 0)).toBe(50);
    // The unique address next to them works perfectly.
    expect(tally(bus, 2, 20)).toEqual({ ok: 20 });
  });

  it('without parity the damage is caught by the CRC', () => {
    const bus = new RtuBus({ config: cfg('19200 8N1'), rng: createRng(5) });
    bus.attach(device(1));
    const twin = device(1);
    twin.store.set('holdingRegisters', 1, 0x5555);
    bus.attach(twin);
    const t = tally(bus, 1, 60);
    expect(t.ok ?? 0).toBe(0);
    expect(t['crc-error'] ?? 0).toBeGreaterThan(5);
  });
});

describe('RtuBus on an RS-485 segment', () => {
  const ids = ['master', 'S1', 'S2', 'S3'];
  const chain = (lengthM: number, baud: number, change: (n: Rs485Node, i: number) => Partial<Rs485Node> = () => ({})): Rs485Segment => {
    const seg = daisyChain(ids, { lengthM, baud });
    return { ...seg, nodes: seg.nodes.map((n, i) => ({ ...n, ...change(n, i) })) };
  };

  it('a correctly installed bus is error-free', () => {
    const { bus } = makeBus('19200 8E1', chain(300, 19200));
    for (const id of [1, 2, 3]) expect(tally(bus, id, 40)).toEqual({ ok: 40 });
  });

  it('A/B swapped at one slave → only that slave times out', () => {
    const { bus } = makeBus('19200 8E1', chain(300, 19200, (n) => ({ swapped: n.id === 'S2' })));
    expect(tally(bus, 1, 10)).toEqual({ ok: 10 });
    expect(tally(bus, 2, 10)).toEqual({ timeout: 10 });
    expect(tally(bus, 3, 10)).toEqual({ ok: 10 });
    const tx = bus.transact(2, READ2, { timeoutMs: 100 });
    expect(tx.slaves[1].outcome).not.toBe('accepted');
    expect(tx.slaves[1].received).not.toEqual(tx.request.bytes);
  });

  it('a slave without supply or without a node on the segment → timeout', () => {
    const { bus } = makeBus('19200 8E1', chain(300, 19200, (n) => ({ powered: n.id !== 'S3' })));
    const tx = bus.transact(3, READ2, { timeoutMs: 100 });
    expect(tx.status).toBe('timeout');
    expect(tx.slaves[2].outcome).toBe('offline');
    const seg = chain(300, 19200);
    const partial = makeBus('19200 8E1', { ...seg, nodes: seg.nodes.filter((n) => n.id !== 'S1') }).bus;
    const tx2 = partial.transact(1, READ2, { timeoutMs: 100 });
    expect(tx2.status).toBe('timeout');
    expect(tx2.slaves[0].outcome).toBe('not-connected');
  });

  it('no bias resistors → sporadic stray characters: a mix of timeouts, CRC and frame errors', () => {
    const { bus } = makeBus('19200 8E1', chain(300, 19200, () => ({ bias: false })));
    const t = tally(bus, 1, 400);
    expect(t.ok ?? 0).toBeGreaterThan(240);  // most exchanges still work …
    expect(t.ok ?? 0).toBeLessThan(360);     // … but far from all
    expect(t.timeout ?? 0).toBeGreaterThan(5);
    expect(t['crc-error'] ?? 0).toBeGreaterThan(5);
    expect(t['frame-error'] ?? 0).toBeGreaterThan(5);
    // Fail-safe receivers do not need the bias.
    const failsafe = makeBus('19200 8E1', chain(300, 19200, () => ({ bias: false, failsafeReceiver: true }))).bus;
    expect(tally(failsafe, 1, 100)).toEqual({ ok: 100 });
  });

  it('missing termination: harmless at 19200 bit/s, unreliable at 921600 bit/s on the same cable', () => {
    const open = (baud: number) => chain(100, baud, () => ({ termination: false }));
    const slow = makeBus('19200 8E1', open(19200)).bus;
    for (const id of [1, 2, 3]) expect(tally(slow, id, 40)).toEqual({ ok: 40 });
    const fast = makeBus('921600 8E1', open(921600)).bus;
    const t2 = tally(fast, 2, 200), t3 = tally(fast, 3, 200);
    expect(t2.timeout ?? 0).toBeGreaterThan(60);
    expect(t2.ok ?? 0).toBeGreaterThan(10);
    expect(t3.timeout ?? 0).toBeGreaterThan(60);
    expect(t3.ok ?? 0).toBeGreaterThan(10);
    // With both terminators fitted the same cable carries 921600 bit/s cleanly.
    const terminated = makeBus('921600 8E1', chain(100, 921600)).bus;
    for (const id of [1, 2, 3]) expect(tally(terminated, id, 40)).toEqual({ ok: 40 });
  });

  it('a corrupted request makes the slave drop the frame (CRC or character error) rather than answer', () => {
    const { bus } = makeBus('921600 8E1', chain(100, 921600, () => ({ termination: false })));
    const outcomes = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const tx = bus.transact(2, READ2, { timeoutMs: 20 });
      outcomes.add(tx.slaves[1].outcome);
      if (tx.slaves[1].outcome !== 'accepted') expect(tx.status).toBe('timeout');
    }
    expect(outcomes.has('accepted')).toBe(true);
    expect(outcomes.has('char-error') || outcomes.has('crc-error')).toBe(true);
  });

  it('heavy electrical noise → errors on every link', () => {
    const { bus } = makeBus('19200 8E1', { ...chain(300, 19200), noiseV: 0.6 });
    const t = tally(bus, 3, 150);
    expect(t.ok ?? 0).toBeLessThan(140);
    expect((t.timeout ?? 0) + (t['crc-error'] ?? 0) + (t['frame-error'] ?? 0)).toBeGreaterThan(10);
  });

  it('is reproducible for a given seed', () => {
    const run = (): string => {
      const { bus } = makeBus('19200 8E1', chain(300, 19200, () => ({ bias: false })));
      const out: RtuTransaction[] = [];
      for (let i = 0; i < 60; i++) out.push(bus.transact(1 + (i % 3), READ2, { timeoutMs: 50 }));
      return out.map((t) => `${t.status}@${t.totalMs.toFixed(4)}`).join(',');
    };
    expect(run()).toBe(run());
  });
});

describe('splitFrames', () => {
  it('cuts at 3.5 character times and flags gaps over 1.5', () => {
    const c = cfg('9600 8E1');
    const charMs = 11 / 9.6;
    // Three characters back to back, 2 character times of silence, one character, 4 character times, two characters.
    const gaps = [0, 0, 2 * 11, 4 * 11, 0, 0];
    const wave = encodeUart([1, 2, 3, 4, 5, 6], c, { idleBits: (i) => gaps[i] });
    const frames = splitFrames(sampleUart(wave, c).chars, c);
    expect(frames.map((f) => f.chars.map((ch) => ch.value))).toEqual([[1, 2, 3, 4], [5, 6]]);
    expect(frames.map((f) => f.gapError)).toEqual([true, false]);
    expect(frames[0].start).toBeCloseTo(0, 9);
    expect(frames[0].end * 1000).toBeCloseTo(6 * charMs, 6);
    expect(splitFrames([], c)).toEqual([]);
  });
});
