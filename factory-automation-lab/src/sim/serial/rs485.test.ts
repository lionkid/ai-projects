import { describe, it, expect } from 'vitest';
import {
  RS485, analyzeSegment, daisyChain, describeIssue, idleState, linkQuality, rs485Node, simulateWaveform,
  type Rs485IssueCode, type Rs485Node, type Rs485Segment,
} from './rs485';

const IDS = ['master', 'S1', 'S2', 'S3'];
/** The healthy reference bus: 4 nodes on 300 m, terminated at both ends, biased at the master. */
const healthy = (lengthM = 300, baud = 19200): Rs485Segment => daisyChain(IDS, { lengthM, baud });
const change = (seg: Rs485Segment, fn: (n: Rs485Node, i: number) => Partial<Rs485Node>): Rs485Segment =>
  ({ ...seg, nodes: seg.nodes.map((n, i) => ({ ...n, ...fn(n, i) })) });
const codes = (seg: Rs485Segment): Rs485IssueCode[] => analyzeSegment(seg).issues.map((i) => i.code);
const issue = (seg: Rs485Segment, code: Rs485IssueCode) => analyzeSegment(seg).issues.find((i) => i.code === code);

describe('daisyChain / rs485Node', () => {
  it('builds a correctly installed bus', () => {
    const seg = healthy();
    expect(seg.nodes.map((n) => n.positionM)).toEqual([0, 100, 200, 300]);
    expect(seg.nodes.map((n) => n.termination)).toEqual([true, false, false, true]);
    expect(seg.nodes.map((n) => n.bias)).toEqual([true, false, false, false]);
    expect(seg).toMatchObject({ topology: 'bus', lengthM: 300, baud: 19200, z0: 120 });
    expect(rs485Node('x', 5)).toEqual({ id: 'x', positionM: 5, termination: false, bias: false, swapped: false, stubM: 0, unitLoads: 1, failsafeReceiver: false, powered: true });
    expect(rs485Node('x', 5, { stubM: 2, unitLoads: 0.125 })).toMatchObject({ stubM: 2, unitLoads: 0.125 });
  });
});

describe('analyzeSegment: DC figures', () => {
  it('finds nothing wrong with the healthy bus', () => {
    const a = analyzeSegment(healthy());
    expect(a.issues).toEqual([]);
    expect(a).toMatchObject({ terminationCount: 2, biasCount: 1, unitLoads: 4, maxLengthM: 1200 });
    // Load seen by a driver: 60 Ω (two terminators) ‖ 6 kΩ (four receivers of 24 kΩ) ‖ 1120 Ω (bias pair) = 56.4 Ω.
    expect(a.loadOhm).toBeCloseTo(56.41, 1);
    // Driver: 3.3 V behind 30 Ω → 3.3 × 56.4 / 86.4 = 2.15 V, comfortably above the 1.5 V minimum.
    expect(a.driveVoltage).toBeCloseTo(2.154, 2);
    // Idle: 5 V across 560 Ω + (60 Ω ‖ receivers) + 560 Ω leaves about 0.25 V on the pair — just above the 0.2 V needed.
    expect(a.idleVoltage).toBeCloseTo(0.252, 2);
    expect(a.propagationDelayS).toBeCloseTo(1.5e-6, 12); // 300 m × 5 ns/m
    expect(a.bitTimeS).toBeCloseTo(52.08e-6, 8);
    expect(a.eyeOpening).toBeGreaterThan(0.99);
  });
});

describe('analyzeSegment: termination', () => {
  it('no terminator: a warning while the cable is short for the bit rate, an error when it is not', () => {
    const open = change(healthy(300, 19200), () => ({ termination: false }));
    expect(issue(open, 'no-termination')).toMatchObject({ severity: 'warn' });
    expect(analyzeSegment(open).eyeOpening).toBeGreaterThan(0.95); // reflections die out long before the bit is sampled
    const fast = { ...open, baud: 921600 };
    expect(issue(fast, 'no-termination')).toMatchObject({ severity: 'error' });
    expect(analyzeSegment(fast).eyeOpening).toBeLessThan(0.5);
    // Round trip 3 µs against a bit of 1.085 µs.
    expect(issue(fast, 'no-termination')!.data.roundTripOverBit).toBeCloseTo(2.765, 2);
  });

  it('one terminator only', () => {
    const one = change(healthy(), (_n, i) => ({ termination: i === 0 }));
    expect(codes(one)).toEqual(['single-termination']);
    expect(analyzeSegment(one).terminationCount).toBe(1);
  });

  it('a terminator on every device: low drive voltage, and the bias no longer holds the idle state', () => {
    const four = change(healthy(), () => ({ termination: true }));
    const a = analyzeSegment(four);
    // 30 Ω (four terminators) ‖ 6 kΩ ‖ 1120 Ω = 29.1 Ω → 3.3 × 29.1 / 59.1 = 1.62 V.
    expect(a.loadOhm).toBeCloseTo(29.08, 1);
    expect(a.driveVoltage).toBeCloseTo(1.624, 2);
    expect(a.idleVoltage).toBeCloseTo(0.13, 2);
    expect(codes(four)).toEqual(['over-terminated', 'termination-not-at-ends', 'termination-not-at-ends', 'idle-undefined']);
    expect(issue(four, 'over-terminated')).toMatchObject({ severity: 'warn', data: { count: 4 } });
    expect(a.issues.filter((i) => i.code === 'termination-not-at-ends').map((i) => i.nodeId)).toEqual(['S1', 'S2']);
    // Eight terminated devices pull the driver below the 1.5 V the standard guarantees.
    const eight = daisyChain(['master', 'S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7'], { lengthM: 300, baud: 19200 });
    const all = change(eight, () => ({ termination: true }));
    expect(analyzeSegment(all).driveVoltage).toBeLessThan(1.5);
    expect(issue(all, 'over-terminated')!.severity).toBe('error');
  });

  it('a terminator in the middle instead of at the end', () => {
    const moved = change(healthy(), (n) => ({ termination: n.id === 'master' || n.id === 'S2' }));
    expect(codes(moved)).toEqual(['termination-not-at-ends']);
    expect(issue(moved, 'termination-not-at-ends')).toMatchObject({ nodeId: 'S2', data: { positionM: 200, distanceFromEndM: 100 } });
  });
});

describe('analyzeSegment: idle state and loading', () => {
  it('no bias → undefined idle state, unless every receiver is fail-safe', () => {
    const none = change(healthy(), () => ({ bias: false }));
    const a = analyzeSegment(none);
    expect(a.idleVoltage).toBe(0);
    expect(codes(none)).toEqual(['idle-undefined']);
    expect(issue(none, 'idle-undefined')).toMatchObject({ severity: 'error', data: { nodes: 'master,S1,S2,S3', biasCount: 0 } });
    expect(codes(change(none, () => ({ failsafeReceiver: true })))).toEqual([]);
    // Only the classic receivers are at risk on a mixed bus.
    const mixed = change(none, (n) => ({ failsafeReceiver: n.id !== 'S2' }));
    expect(issue(mixed, 'idle-undefined')!.data.nodes).toBe('S2');
  });

  it('bias on an unterminated bus gives a large idle voltage', () => {
    const a = analyzeSegment(change(healthy(), () => ({ termination: false })));
    expect(a.idleVoltage).toBeGreaterThan(3);
    expect(a.loadOhm).toBeCloseTo(943.8, 0); // 6 kΩ ‖ 1120 Ω
  });

  it('two bias networks', () => {
    const two = change(healthy(), (n) => ({ bias: n.id === 'master' || n.id === 'S3' }));
    expect(codes(two)).toEqual(['multiple-bias']);
    expect(issue(two, 'multiple-bias')).toMatchObject({ severity: 'warn', data: { count: 2 } });
    expect(analyzeSegment(two).idleVoltage).toBeGreaterThan(0.45); // twice the pull, twice the idle voltage
  });

  it('more than 32 unit loads', () => {
    const ids = Array.from({ length: 40 }, (_, i) => (i === 0 ? 'master' : `S${i}`));
    const many = daisyChain(ids, { lengthM: 500, baud: 19200 });
    expect(codes(many)).toEqual(['too-many-unit-loads']);
    // 40 receivers + 4 for the bias pair = 44.
    expect(issue(many, 'too-many-unit-loads')).toMatchObject({ severity: 'error', data: { unitLoads: 40, equivalentLoads: 44, limit: 32 } });
    // The same 40 devices with 1/8-unit-load transceivers are no problem: 5 + 4 = 9.
    expect(codes(change(many, () => ({ unitLoads: 0.125 })))).toEqual([]);
  });
});

describe('analyzeSegment: topology and length', () => {
  it('stubs', () => {
    const stub = (m: number, baud = 19200) => change(healthy(300, baud), (n) => ({ stubM: n.id === 'S1' ? m : 0 }));
    expect(codes(stub(5))).toEqual([]);
    expect(issue(stub(30), 'stub-too-long')).toMatchObject({ severity: 'error', nodeId: 'S1', data: { stubM: 30, limitM: 20 } }); // Modbus: never over 20 m
    // At 921600 bit/s a bit lasts 1.085 µs; 1 % of that is 2.17 m of cable.
    const fast = issue(stub(5, 921600), 'stub-too-long')!;
    expect(fast.severity).toBe('warn');
    expect(fast.data.limitM).toBeCloseTo(2.17, 2);
  });

  it('cable length against bit rate', () => {
    expect(analyzeSegment(healthy(1200, 9600)).issues).toEqual([]);
    expect(issue(healthy(1500, 9600), 'too-long-for-baud')).toMatchObject({ severity: 'warn', data: { lengthM: 1500, maxLengthM: 1200 } });
    // 115200 bit/s: 10^8 / 115200 = 868 m.
    const a = analyzeSegment(healthy(1200, 115200));
    expect(a.maxLengthM).toBeCloseTo(868.06, 1);
    expect(a.issues.map((i) => [i.code, i.severity])).toEqual([['too-long-for-baud', 'warn']]);
    // 1 Mbit/s allows 100 m; 400 m is four times that.
    expect(issue(healthy(400, 1_000_000), 'too-long-for-baud')!.severity).toBe('error');
    expect(analyzeSegment(healthy(100, 1_000_000)).issues).toEqual([]);
  });

  it('star wiring', () => {
    const star: Rs485Segment = {
      lengthM: 0, baud: 19200, topology: 'star',
      nodes: [rs485Node('master', 50, { bias: true, termination: true }), rs485Node('S1', 80, { termination: true }), rs485Node('S2', 120), rs485Node('S3', 200)],
    };
    const a = analyzeSegment(star);
    expect(a.issues.map((i) => i.code)).toEqual(['star-topology']);
    expect(a.issues[0]).toMatchObject({ severity: 'warn', data: { branches: 4 } });
    expect(a.propagationDelayS).toBeCloseTo((200 + 120) * 5e-9, 12); // the two longest branches
    expect(issue({ ...star, baud: 1_000_000 }, 'star-topology')!.severity).toBe('error');
    // Two nodes on a "star" are simply a point-to-point line.
    expect(codes({ ...star, nodes: [star.nodes[0], star.nodes[1]] })).toEqual([]);
  });

  it('swapped wires', () => {
    const swapped = change(healthy(), (n) => ({ swapped: n.id === 'S2' }));
    const a = analyzeSegment(swapped);
    expect(a.issues.map((i) => [i.code, i.nodeId])).toEqual([['idle-undefined', undefined], ['polarity-swapped', 'S2']]);
    expect(issue(swapped, 'idle-undefined')!.data.nodes).toBe('S2'); // it sees the bias upside down
    // When the device that provides the bias is the swapped one, everybody else sees a permanent 0.
    const atMaster = change(healthy(), (n) => ({ swapped: n.id === 'master' }));
    expect(analyzeSegment(atMaster).idleVoltage).toBeCloseTo(-0.252, 2);
    expect(issue(atMaster, 'idle-undefined')!.data.nodes).toBe('S1,S2,S3');
  });
});

describe('idleState', () => {
  it('tells what a receiver reads while nobody drives', () => {
    expect(idleState(healthy(), 'S2')).toMatchObject({ level: 1, glitchProbability: 0 });
    const none = change(healthy(), () => ({ bias: false }));
    const undefinedIdle = idleState(none, 'S2');
    expect(undefinedIdle.level).toBeNull();
    expect(undefinedIdle.voltage).toBe(0);
    expect(undefinedIdle.glitchProbability).toBeGreaterThan(0.05);
    expect(undefinedIdle.glitchProbability).toBeLessThan(0.15);
    expect(idleState(change(none, () => ({ failsafeReceiver: true })), 'S2')).toMatchObject({ level: 1, glitchProbability: 0 });
    const swapped = change(healthy(), (n) => ({ swapped: n.id === 'S2' }));
    expect(idleState(swapped, 'S2').level).toBe(0);
    expect(idleState(swapped, 'S2').voltage).toBeCloseTo(-0.252, 2);
    expect(idleState(swapped, 'S1').level).toBe(1);
    expect(idleState(healthy(), 'nobody')).toEqual({ voltage: 0, level: null, glitchProbability: 0 });
  });
});

describe('linkQuality', () => {
  it('is clean on the healthy bus', () => {
    const q = linkQuality(healthy(), 'master', 'S2');
    expect(q).toMatchObject({ ok: true, bitErrorRate: 0, reasons: [], connected: true, inverted: false, idleLevel: 1, idleGlitchProbability: 0 });
    expect(q.delayS).toBeCloseTo(1e-6, 12); // 200 m
    expect(q.amplitudeV).toBeGreaterThan(1.6); // 2.15 V at the driver, a little less after 200 m of copper
    expect(q.amplitudeV).toBeLessThan(2.15);
    expect(q.margin).toBeCloseTo(q.amplitudeV * q.eyeOpening - 0.2, 9);
    expect(q.eyeOpening).toBeGreaterThan(0.99);
    // The far end loses more voltage in the cable than the near end.
    expect(linkQuality(healthy(), 'master', 'S3').amplitudeV).toBeLessThan(linkQuality(healthy(), 'master', 'S1').amplitudeV);
  });

  it('reports dead links', () => {
    const seg = healthy();
    expect(linkQuality(seg, 'master', 'nobody')).toMatchObject({ ok: false, connected: false, reasons: ['not-connected'], bitErrorRate: 0.5 });
    const off = change(seg, (n) => ({ powered: n.id !== 'S1' }));
    expect(linkQuality(off, 'master', 'S1')).toMatchObject({ ok: false, connected: false, reasons: ['unpowered'] });
    expect(linkQuality(off, 'master', 'S2').ok).toBe(true); // an unpowered node does not block the others
  });

  it('inverts every bit when exactly one side is swapped', () => {
    const swapped = change(healthy(), (n) => ({ swapped: n.id === 'S2' }));
    expect(linkQuality(swapped, 'master', 'S2')).toMatchObject({ ok: false, inverted: true, idleLevel: 0 });
    expect(linkQuality(swapped, 'master', 'S2').reasons).toEqual(['polarity-swapped', 'idle-inverted']);
    expect(linkQuality(swapped, 'S2', 'master').inverted).toBe(true);
    expect(linkQuality(swapped, 'master', 'S1')).toMatchObject({ ok: true, inverted: false });
    // Two wrongs make a right — for the data. (The bias is still the wrong way round for them.)
    const both = change(healthy(), (n) => ({ swapped: n.id === 'S1' || n.id === 'S2' }));
    expect(linkQuality(both, 'S1', 'S2').inverted).toBe(false);
  });

  it('flags the undefined idle state without touching the bit error rate', () => {
    const q = linkQuality(change(healthy(), () => ({ bias: false })), 'master', 'S1');
    expect(q).toMatchObject({ ok: false, reasons: ['idle-undefined'], bitErrorRate: 0, idleLevel: null });
    expect(q.idleGlitchProbability).toBeGreaterThan(0);
  });

  it('missing termination: fine while the bit is long, broken when the bit is as short as the echo', () => {
    const open = (baud: number) => change(healthy(100, baud), () => ({ termination: false }));
    for (const id of ['S1', 'S2', 'S3']) expect(linkQuality(open(19200), 'master', id).bitErrorRate).toBe(0);
    const bad = linkQuality(open(921600), 'master', 'S2');
    expect(bad.ok).toBe(false);
    expect(bad.reasons).toEqual(['signal-distorted']);
    expect(bad.eyeOpening).toBeLessThan(0.1);
    expect(bad.bitErrorRate).toBeGreaterThan(1e-3);
    expect(bad.bitErrorRate).toBeLessThan(0.2);
    // The unloaded line carries MORE voltage than the terminated one: the problem is the shape, not the size.
    expect(bad.amplitudeV).toBeGreaterThan(3);
    // Same cable, same speed, terminators fitted: clean.
    for (const id of ['S1', 'S2', 'S3']) expect(linkQuality(healthy(100, 921600), 'master', id)).toMatchObject({ ok: true, bitErrorRate: 0 });
  });

  it('too much cable for the bit rate fails even when everything is installed correctly', () => {
    expect(linkQuality(healthy(1200, 115200), 'master', 'S3').bitErrorRate).toBe(0); // 1.4 × the rule of thumb still works
    const q = linkQuality(healthy(1200, 460800), 'master', 'S3'); // 5.5 × the rule of thumb
    expect(q.eyeOpening).toBeLessThan(0);
    expect(q.bitErrorRate).toBeGreaterThan(0.1);
    expect(q.reasons).toContain('signal-distorted');
  });

  it('a small signal in a noisy plant: low-signal', () => {
    const eight = daisyChain(['master', 'S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7'], { lengthM: 300, baud: 19200 });
    const all = change(eight, () => ({ termination: true }));
    const quiet = linkQuality(all, 'master', 'S7');
    expect(quiet.amplitudeV).toBeLessThan(0.7); // eight terminators leave about half a volt at the far end
    expect(quiet.bitErrorRate).toBe(0);         // … which is still enough in a quiet environment
    const noisy = linkQuality({ ...all, noiseV: 0.1 }, 'master', 'S7');
    expect(noisy.bitErrorRate).toBeGreaterThan(1e-4);
    expect(noisy.reasons).toContain('low-signal');
    // The healthy bus shrugs the same noise off.
    expect(linkQuality({ ...healthy(), noiseV: 0.1 }, 'master', 'S3').bitErrorRate).toBe(0);
  });

  it('is deterministic and uses the bit rate of the segment', () => {
    const seg = change(healthy(300, 460800), () => ({ termination: false }));
    expect(linkQuality(seg, 'master', 'S1')).toEqual(linkQuality({ ...seg }, 'master', 'S1'));
    expect(linkQuality({ ...seg, baud: 9600 }, 'master', 'S1').bitErrorRate).toBe(0);
    expect(linkQuality(seg, 'master', 'S1').bitErrorRate).toBeGreaterThan(0.01);
  });
});

describe('simulateWaveform', () => {
  /** Two nodes on a short, practically loss-free cable. */
  const pair = (terminated: boolean): Rs485Segment => ({
    lengthM: 10, baud: 9600, topology: 'bus',
    nodes: [rs485Node('A', 0, { termination: terminated }), rs485Node('B', 10, { termination: terminated })],
  });

  it('settles at ± the DC amplitude on a terminated line, without overshoot', () => {
    const w = simulateWaveform(pair(true), 'A', 'B', [0, 1, 1, 0]);
    // 60 Ω ‖ 12 kΩ = 59.7 Ω; 3.3 V × 59.7 / 89.7 = 2.2 V at the driver, a hair less behind 10 m of cable.
    const amp = linkQuality(pair(true), 'A', 'B').amplitudeV;
    expect(amp).toBeGreaterThan(2.1);
    expect(amp).toBeLessThan(2.2);
    expect(w.bitTimeS).toBeCloseTo(1 / 9600, 12);
    expect(w.delayS).toBeCloseTo(50e-9, 12);
    expect(w.thresholdV).toBe(0.2);
    expect(w.t.length).toBe(w.v.length);
    for (let i = 1; i < w.t.length; i++) expect(w.t[i]).toBeGreaterThan(w.t[i - 1]);
    const at = (bit: number) => w.v[w.t.findIndex((t) => t >= (bit + 0.5) / 9600)];
    expect(at(0)).toBeCloseTo(-amp, 2);
    expect(at(1)).toBeCloseTo(amp, 2);
    expect(at(2)).toBeCloseTo(amp, 2);
    expect(at(3)).toBeCloseTo(-amp, 2);
    expect(Math.max(...w.v)).toBeLessThan(amp * 1.02);
    expect(Math.min(...w.v)).toBeGreaterThan(-amp * 1.02);
  });

  it('overshoots on an open line by what the bounce diagram predicts', () => {
    // The 30 Ω driver launches 120 / 150 = 80 % of its step into the 120 Ω cable; the open end
    // (two 24 kΩ receivers are almost no load) doubles it: 1.6 × the 6.6 V swing, starting from −3.3 V → +7.2 V
    // for ideal edges. The driver's 50 ns rise time and the cable's edge rounding take a few percent off the
    // peak, because on 10 m the echo is back after only 100 ns.
    const w = simulateWaveform(pair(false), 'A', 'B', [0, 1, 1]);
    const peak = Math.max(...w.v);
    expect(peak).toBeGreaterThan(6.4);
    expect(peak).toBeLessThan(7.25);
    // The ringing dies out within the bit: by mid-bit the level is the open-circuit voltage.
    const mid = w.v[w.t.findIndex((t) => t >= 1.5 / 9600)];
    expect(mid).toBeCloseTo(3.29, 1);
    // At the driver itself the first step is only 80 % and there is no overshoot above that until the echo returns.
    const near = simulateWaveform(pair(false), 'A', 'A', [0, 1, 1]);
    expect(Math.max(...near.v)).toBeLessThan(peak);
  });

  it('shows the released bus at the bias voltage, and the mirror image at a swapped node', () => {
    const seg = healthy();
    const w = simulateWaveform(seg, 'master', 'S3', [0, 1, 0], { idleBefore: 2, idleAfter: 2 });
    expect(w.t[0]).toBeCloseTo(-2 / 19200, 12);
    expect(w.t[w.t.length - 1]).toBeCloseTo(5 / 19200, 12);
    expect(w.v[0]).toBeCloseTo(0.252, 2);
    expect(w.v[w.v.length - 1]).toBeCloseTo(0.252, 2);
    expect(w.delayS).toBeCloseTo(1.5e-6, 12);
    const swapped = change(seg, (n) => ({ swapped: n.id === 'S3' }));
    const m = simulateWaveform(swapped, 'master', 'S3', [0, 1, 0], { idleBefore: 2, idleAfter: 2 });
    expect(m.v.length).toBe(w.v.length);
    for (let i = 0; i < w.v.length; i += 7) expect(m.v[i]).toBeCloseTo(-w.v[i], 9);
  });

  it('returns an empty trace for unknown nodes or no bits', () => {
    expect(simulateWaveform(healthy(), 'master', 'nobody', [1, 0]).t).toEqual([]);
    expect(simulateWaveform(healthy(), 'master', 'S1', []).v).toEqual([]);
    expect(simulateWaveform(healthy(), 'master', 'S1', [1, 0], { samplesPerBit: 10 }).t.length).toBeGreaterThan(20);
  });
});

describe('describeIssue', () => {
  it('has zh-TW wording for every code, with the numbers of the finding', () => {
    const all: Rs485IssueCode[] = [
      'no-termination', 'single-termination', 'over-terminated', 'termination-not-at-ends', 'idle-undefined', 'multiple-bias',
      'too-many-unit-loads', 'stub-too-long', 'too-long-for-baud', 'star-topology', 'polarity-swapped',
    ];
    for (const code of all) {
      const d = describeIssue(code);
      expect(d.title.length).toBeGreaterThan(2);
      expect(d.text.length).toBeGreaterThan(10);
      expect(d.fix.length).toBeGreaterThan(5);
    }
    const four = change(healthy(), () => ({ termination: true }));
    expect(describeIssue(issue(four, 'over-terminated')!).text).toContain('4 顆');
    expect(describeIssue(issue(four, 'over-terminated')!).text).toContain('1.62 V');
    expect(describeIssue(issue(four, 'termination-not-at-ends')!).text).toContain('「S1」');
    expect(describeIssue(issue(healthy(1200, 115200), 'too-long-for-baud')!).text).toContain('868 m');
    expect(describeIssue(issue(change(healthy(), () => ({ bias: false })), 'idle-undefined')!).text).toContain('0 mV');
    expect(RS485.Z0).toBe(120);
  });
});
