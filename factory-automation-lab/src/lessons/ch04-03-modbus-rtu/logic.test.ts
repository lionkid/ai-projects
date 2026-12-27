import { describe, expect, it } from 'vitest';
import { buildRequest, buildRtuFrame, describeRtuFrame } from '@/sim/modbus';
import { hexBytes } from '@/sim/util';
import {
  CYCLE_TARGET_MS, INSPECT_PROMPTS, POINTS, courseFields, courseWording, createCycleDevices, formRequest,
  initialPolls, mergePolls, pointsOf, runCycle, type PollDef,
} from './logic';

const form = { fc: 3 as const, address: 0, quantity: 10, value: 450, coil: true };

function merged(polls: PollDef[], ids: string[]): PollDef[] {
  const r = mergePolls(polls, ids);
  if (!r.ok) throw new Error(r.reason);
  return r.polls;
}

const PM_IDS = ['pm-v', 'pm-i', 'pm-p', 'pm-f', 'pm-e'];
const TC_IDS = ['tc-pv', 'tc-mv', 'tc-st'];
const VFD_IDS = ['vfd-sw', 'vfd-hz', 'vfd-a'];

describe('formRequest', () => {
  it('builds the frame the lesson text quotes, CRC low byte first', () => {
    const frame = buildRtuFrame(1, buildRequest(formRequest(form)));
    expect(hexBytes(frame)).toBe('01 03 00 00 00 0A C5 CD');
  });

  it('uses only the fields of the chosen function code', () => {
    expect(hexBytes(buildRequest(formRequest({ ...form, fc: 4, address: 0, quantity: 1 })))).toBe('04 00 00 00 01');
    expect(hexBytes(buildRequest(formRequest({ ...form, fc: 6 })))).toBe('06 00 00 01 C2');
    expect(hexBytes(buildRequest(formRequest({ ...form, fc: 5, coil: true })))).toBe('05 00 00 FF 00');
    expect(hexBytes(buildRequest(formRequest({ ...form, fc: 5, coil: false })))).toBe('05 00 00 00 00');
  });

  it('sends a negative write value as two\'s complement', () => {
    expect(hexBytes(buildRequest(formRequest({ ...form, fc: 6, value: -50 })))).toBe('06 00 00 FF CE');
  });
});

describe('course wording', () => {
  it('replaces the toolkit word for reference numbers', () => {
    expect(courseWording('參照編號 40001')).toBe('參考編號 40001');
    expect(courseFields([{ key: 'a', label: '從站位址', note: '參照編號 30001' }])).toEqual([{ key: 'a', label: '站號', note: '參考編號 30001' }]);
  });

  it('calls the address of a slave its station number, and leaves register addresses alone', () => {
    const fields = courseFields(describeRtuFrame(buildRtuFrame(1, buildRequest(formRequest(form))), 'request'));
    const station = fields.find((f) => f.key === 'address');
    expect(station?.label).toBe('站號');
    expect(station?.note).toContain('站號 1 的從站');
    expect(station?.note).toContain('只有站號相符的那一台處理');
    expect(fields.find((f) => f.key === 'startAddress')?.note).toContain('位址 0 對應的參考編號是 40001');
    expect(fields.map((f) => f.label + f.note).join('')).not.toContain('參照');
  });

  it('asks about fields that exist in a read exchange', () => {
    expect(INSPECT_PROMPTS).toHaveLength(5);
    expect(INSPECT_PROMPTS.filter((p) => p.frame === 'response')).toHaveLength(1);
  });
});

describe('poll list', () => {
  it('starts with one request per point', () => {
    const polls = initialPolls();
    expect(polls).toHaveLength(POINTS.length);
    for (const p of polls) expect(pointsOf(p).map((x) => x.id)).toEqual([p.id]);
  });

  it('merges polls of one device and one table into a block', () => {
    const r = mergePolls(initialPolls(), PM_IDS);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.merged).toMatchObject({ device: 'PM1', fc: 4, address: 0, quantity: 12 });
    expect(r.polls).toHaveLength(POINTS.length - 4);
    expect(pointsOf(r.merged).map((p) => p.id)).toEqual(PM_IDS);
  });

  it('refuses merges that one request cannot express', () => {
    const polls = initialPolls();
    expect(mergePolls(polls, ['tc-pv'])).toEqual({ ok: false, reason: 'need-two' });
    expect(mergePolls(polls, ['tc-pv', 'pm-v'])).toEqual({ ok: false, reason: 'different-device' });
    expect(mergePolls(polls, ['tc-pv', 'tc-sv'])).toEqual({ ok: false, reason: 'different-table' });
  });
});

describe('runCycle', () => {
  const devices = createCycleDevices();

  it('reads every point with the naive list, far above the target', () => {
    const r = runCycle(devices, initialPolls(), 19200);
    expect(r.allCovered).toBe(true);
    expect(r.txs).toHaveLength(13);
    expect(r.cycleMs).toBeGreaterThan(320);
    expect(r.cycleMs).toBeLessThan(340);
    const b = r.breakdown;
    expect(b.request + b.silence + b.processing + b.response).toBeCloseTo(r.cycleMs, 6);
    // 4 × 10 ms + 5 × 20 ms + 4 × 5 ms of slave processing.
    expect(b.processing).toBeCloseTo(160, 6);
  });

  it('cannot reach the target by raising the baud rate alone', () => {
    for (const baud of [9600, 19200, 38400, 57600, 115200]) {
      expect(runCycle(devices, initialPolls(), baud).cycleMs).toBeGreaterThan(CYCLE_TARGET_MS);
    }
  });

  it('gets below the target once enough requests are merged', () => {
    const pm = merged(initialPolls(), PM_IDS);
    expect(runCycle(devices, pm, 19200).cycleMs).toBeGreaterThan(CYCLE_TARGET_MS);
    const pmTc = merged(pm, TC_IDS);
    const r = runCycle(devices, pmTc, 19200);
    expect(r.cycleMs).toBeLessThan(CYCLE_TARGET_MS);
    expect(r.allCovered).toBe(true);
    const full = merged(pmTc, VFD_IDS);
    expect(full).toHaveLength(5);
    expect(runCycle(devices, full, 19200).cycleMs).toBeLessThan(140);
    // A slow line eats the gain again.
    expect(runCycle(devices, full, 9600).cycleMs).toBeGreaterThan(CYCLE_TARGET_MS);
  });

  it('loses the points of a block the device refuses', () => {
    const over = merged(initialPolls(), ['vfd-ref', ...VFD_IDS]);
    const r = runCycle(devices, over, 19200);
    const tx = r.txs.find((t) => t.poll.device === 'VFD1');
    expect(tx?.status).toBe('exception');
    expect(tx?.exceptionCode).toBe(3);
    expect(r.allCovered).toBe(false);
    expect(Object.keys(r.covered).filter((id) => !r.covered[id])).toEqual(['vfd-ref', ...VFD_IDS]);
  });

  it('reports times in order on one time axis', () => {
    const r = runCycle(devices, initialPolls(), 19200);
    let t = 0;
    for (const tx of r.txs) {
      expect(tx.startMs).toBeCloseTo(t, 6);
      expect(tx.requestEndMs).toBeGreaterThan(tx.startMs);
      expect(tx.responseStartMs).not.toBeNull();
      expect(tx.endMs).toBeGreaterThan(tx.responseStartMs ?? 0);
      t += tx.slotMs;
    }
  });
});
