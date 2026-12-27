import { describe, expect, it } from 'vitest';
import { FAULTS, ModbusLab, RANDOM_FAULTS, ROUNDS_TO_PASS, type FaultId } from './logic';

/** Totals of one poll entry as a compact string, e.g. `ok 20 to 0 bad 0 ex 0`. */
function totals(lab: ModbusLab, id: string): string {
  const c = lab.stats(id);
  return `ok ${c.ok} to ${c.timeouts} bad ${c.crcErrors + c.frameErrors} ex ${c.exceptions}`;
}

/** Apply the model repair of the lab's fault. */
function repair(lab: ModbusLab): void {
  for (const step of FAULTS[lab.faultId!].fix) step.apply(lab);
}

describe('healthy installation', () => {
  it('answers every poll and passes the line check', () => {
    const lab = new ModbusLab();
    const rounds = lab.runRounds(20);
    expect(rounds.every((r) => r.valid)).toBe(true);
    expect(lab.streak).toBe(20);
    for (const id of ['tc1', 'pm1', 'vfd1']) expect(totals(lab, id)).toBe('ok 20 to 0 bad 0 ex 0');
    const a = lab.analysis();
    expect(a.issues).toEqual([]);
    expect(a.terminationCount).toBe(2);
    expect(a.idleVoltage).toBeGreaterThan(0.2);
    expect(a.driveVoltage).toBeGreaterThan(1.5);
  });

  it('reads what the devices display', () => {
    const lab = new ModbusLab();
    const [round] = lab.runRounds(1);
    const [tc1, pm1, vfd1] = round.outcomes;
    expect(tc1.reading).toBeCloseTo(tc1.truth, 6);
    expect(pm1.reading!).toBeGreaterThan(215);
    expect(pm1.reading!).toBeLessThan(225);
    expect(vfd1.reading).toBeCloseTo(45, 2);
    expect(round.outcomes.map((o) => o.responders)).toEqual([['TC1'], ['PM1'], ['VFD1']]);
  });

  it('restarts the statistics and the streak when the installation changes', () => {
    const lab = new ModbusLab();
    lab.runRounds(6);
    expect(lab.solved).toBe(true);
    lab.setTermination('TC1', true);
    expect(lab.streak).toBe(0);
    expect(lab.statsStale).toBe(true);
    lab.runRounds(1);
    expect(lab.stats('tc1').polls).toBe(1);
  });
});

describe('case A: wrong slave address', () => {
  it('times out for VFD1 only, because nobody owns address 3', () => {
    const lab = new ModbusLab('slave-id');
    lab.runRounds(20);
    expect(totals(lab, 'tc1')).toBe('ok 20 to 0 bad 0 ex 0');
    expect(totals(lab, 'pm1')).toBe('ok 20 to 0 bad 0 ex 0');
    expect(totals(lab, 'vfd1')).toBe('ok 0 to 20 bad 0 ex 0');
    expect(lab.solved).toBe(false);
    const once = lab.sendOnce('vfd1');
    expect(once.tx.slaves.map((s) => s.outcome)).toEqual(['not-addressed', 'not-addressed', 'not-addressed']);
  });

  it('is repaired at the drive, or by asking for address 13; touching another device does not help', () => {
    const wrong = new ModbusLab('slave-id');
    wrong.setUnitId('PM1', 3); // now the power meter answers for the drive
    wrong.runRounds(ROUNDS_TO_PASS);
    expect(wrong.solved).toBe(false);
    expect(wrong.stats('vfd1').last!.problem).toBe('exception'); // PM1 has no holding register 0x2101

    const lab = new ModbusLab('slave-id');
    repair(lab);
    lab.runRounds(ROUNDS_TO_PASS);
    expect(lab.solved).toBe(true);

    const other = new ModbusLab('slave-id');
    other.setPoll('vfd1', { unitId: 13 });
    other.runRounds(ROUNDS_TO_PASS);
    expect(other.solved).toBe(true);
  });
});

describe('case B: factory serial settings', () => {
  it('times out for PM1 only; PM1 sees garbage with framing errors', () => {
    const lab = new ModbusLab('serial-format');
    lab.runRounds(20);
    expect(totals(lab, 'pm1')).toBe('ok 0 to 20 bad 0 ex 0');
    expect(totals(lab, 'tc1')).toBe('ok 20 to 0 bad 0 ex 0');
    expect(totals(lab, 'vfd1')).toBe('ok 20 to 0 bad 0 ex 0');
    const view = lab.sendOnce('pm1').tx.slaves.find((s) => s.nodeId === 'PM1')!;
    expect(view.outcome).toBe('char-error');
    expect(view.received).not.toEqual(lab.sendOnce('pm1').tx.request.bytes);
  });

  it('needs both the baud rate and the parity', () => {
    const lab = new ModbusLab('serial-format');
    lab.setSerial('PM1', { baud: 19200 }); // still 8N1
    lab.runRounds(ROUNDS_TO_PASS);
    expect(lab.solved).toBe(false);
    expect(lab.stats('pm1').timeouts).toBe(ROUNDS_TO_PASS);
    lab.setSerial('PM1', { parity: 'E' });
    lab.runRounds(ROUNDS_TO_PASS);
    expect(lab.solved).toBe(true);
  });

  it('changing the master instead breaks the other two devices', () => {
    const lab = new ModbusLab('serial-format');
    lab.setSerial('GW1', { baud: 9600, parity: 'N' });
    lab.runRounds(ROUNDS_TO_PASS);
    expect(lab.stats('pm1').ok).toBe(ROUNDS_TO_PASS);
    expect(lab.stats('tc1').timeouts).toBe(ROUNDS_TO_PASS);
    expect(lab.solved).toBe(false);
  });
});

describe('case C: a terminator at every device', () => {
  it('fails now and then on every address, with frame / CRC errors and timeouts', () => {
    const lab = new ModbusLab('termination');
    const a = lab.analysis();
    expect(a.terminationCount).toBe(4);
    expect(a.idleVoltage).toBeLessThan(0.2);
    expect(a.driveVoltage).toBeLessThan(1.7);
    lab.runRounds(20);
    const all = ['tc1', 'pm1', 'vfd1'].map((id) => lab.stats(id));
    for (const c of all) {
      expect(c.ok).toBeLessThan(20); // every address is hit …
      expect(c.ok).toBeGreaterThanOrEqual(14); // … but most polls still work
    }
    expect(all.reduce((s, c) => s + c.timeouts, 0)).toBeGreaterThan(0);
    expect(all.reduce((s, c) => s + c.crcErrors + c.frameErrors, 0)).toBeGreaterThan(0);
    expect(all.reduce((s, c) => s + c.exceptions, 0)).toBe(0);
  });

  it('never passes by luck: a lucky streak does not count while the line check complains', () => {
    const lab = new ModbusLab('termination');
    const rounds = lab.runRounds(200);
    expect(rounds.some((r) => r.outcomes.every((o) => o.valid))).toBe(true); // lucky rounds do happen
    expect(rounds.some((r) => r.valid)).toBe(false);
    expect(lab.solved).toBe(false);
  });

  it('is repaired only by leaving exactly the two end terminators', () => {
    const ends = new ModbusLab('termination');
    ends.setTermination('GW1', false);
    ends.setTermination('VFD1', false); // two terminators, but in the middle
    const r = ends.runRounds(ROUNDS_TO_PASS);
    expect(r.every((x) => x.outcomes.every((o) => o.valid))).toBe(true); // it communicates …
    expect(ends.solved).toBe(false); // … but it is not installed correctly
    expect(ends.analysis().issues.map((i) => i.code)).toContain('termination-not-at-ends');

    const none = new ModbusLab('termination');
    for (const n of none.nodes) none.setTermination(n.id, false);
    none.runRounds(ROUNDS_TO_PASS);
    expect(none.solved).toBe(false);

    const lab = new ModbusLab('termination');
    repair(lab);
    expect(lab.analysis().issues).toEqual([]);
    lab.runRounds(ROUNDS_TO_PASS);
    expect(lab.solved).toBe(true);
  });
});

describe('case D: duplicate slave address', () => {
  it('damages the answers of address 1, leaves 2 and 3 alone, and address 4 is silent', () => {
    const lab = new ModbusLab('duplicate-id');
    expect(lab.nodes.map((n) => n.id)).toEqual(['GW1', 'TC1', 'TC2', 'PM1', 'VFD1']);
    lab.runRounds(20);
    const tc1 = lab.stats('tc1');
    expect(tc1.ok).toBe(0);
    expect(tc1.crcErrors + tc1.frameErrors).toBe(20); // somebody answers, but the frame is damaged: not a timeout
    expect(totals(lab, 'pm1')).toBe('ok 20 to 0 bad 0 ex 0');
    expect(totals(lab, 'vfd1')).toBe('ok 20 to 0 bad 0 ex 0');
    expect(totals(lab, 'tc2')).toBe('ok 0 to 20 bad 0 ex 0');
    const once = lab.sendOnce('tc1');
    expect(once.responders).toEqual(['TC1', 'TC2']);
    expect(once.tx.events.some((e) => e.type === 'collision')).toBe(true);
    expect(lab.analysis().issues).toEqual([]);
  });

  it('is repaired by giving TC2 its own address; switching TC2 off or renumbering TC1 is not a repair', () => {
    const off = new ModbusLab('duplicate-id');
    off.setPowered('TC2', false);
    off.runRounds(ROUNDS_TO_PASS);
    expect(off.stats('tc1').ok).toBe(ROUNDS_TO_PASS);
    expect(off.solved).toBe(false);

    const swapped = new ModbusLab('duplicate-id');
    swapped.setUnitId('TC1', 4); // every poll is answered — by the wrong controller
    swapped.runRounds(ROUNDS_TO_PASS);
    expect(swapped.stats('tc1').ok).toBe(ROUNDS_TO_PASS);
    expect(swapped.stats('tc1').last!.problem).toBe('wrong-device');
    expect(swapped.solved).toBe(false);

    const lab = new ModbusLab('duplicate-id');
    repair(lab);
    lab.runRounds(ROUNDS_TO_PASS);
    expect(lab.solved).toBe(true);
  });
});

describe('case E: reference number used as address', () => {
  it('is answered with exception 02 — the line itself is fine', () => {
    const lab = new ModbusLab('address');
    lab.runRounds(20);
    expect(totals(lab, 'tc1')).toBe('ok 0 to 0 bad 0 ex 20');
    expect(lab.stats('tc1').last!.exceptionCode).toBe(2);
    expect(lab.stats('tc1').last!.tx.response!.bytes.slice(0, 3)).toEqual([0x01, 0x84, 0x02]);
    expect(totals(lab, 'pm1')).toBe('ok 20 to 0 bad 0 ex 0');
    expect(lab.solved).toBe(false);
  });

  it('shrinking the block silences the exception but reads the neighbour; address 0 is the repair', () => {
    const lab = new ModbusLab('address');
    lab.setPoll('tc1', { quantity: 2 }); // addresses 1–2 exist: no exception any more
    lab.runRounds(ROUNDS_TO_PASS);
    const last = lab.stats('tc1').last!;
    expect(last.status).toBe('ok');
    expect(last.problem).toBe('wrong-value');
    expect(last.reading).not.toBeCloseTo(last.truth, 1);
    expect(lab.solved).toBe(false);

    lab.setPoll('tc1', { address: 0 });
    lab.runRounds(ROUNDS_TO_PASS);
    expect(lab.solved).toBe(true);
  });
});

describe('faults of the optional case F', () => {
  const expected: Record<string, (lab: ModbusLab) => void> = {
    polarity: (lab) => { expect(totals(lab, 'pm1')).toBe('ok 0 to 10 bad 0 ex 0'); expect(totals(lab, 'tc1')).toBe('ok 10 to 0 bad 0 ex 0'); },
    power: (lab) => expect(totals(lab, 'tc1')).toBe('ok 0 to 10 bad 0 ex 0'),
    parity: (lab) => expect(totals(lab, 'vfd1')).toBe('ok 0 to 10 bad 0 ex 0'),
    bias: (lab) => {
      expect(lab.analysis().idleVoltage).toBeLessThan(0.2);
      expect(['tc1', 'pm1', 'vfd1'].reduce((s, id) => s + lab.stats(id).ok, 0)).toBeLessThan(30);
    },
    function: (lab) => { expect(totals(lab, 'vfd1')).toBe('ok 0 to 0 bad 0 ex 10'); expect(lab.stats('vfd1').last!.exceptionCode).toBe(1); },
    'master-polarity': (lab) => { for (const id of ['tc1', 'pm1', 'vfd1']) expect(totals(lab, id)).toBe('ok 0 to 10 bad 0 ex 0'); },
  };

  it.each(RANDOM_FAULTS)('%s shows its symptom and its model repair works', (id) => {
    const lab = new ModbusLab(id as FaultId);
    lab.runRounds(10);
    expected[id](lab);
    expect(lab.solved).toBe(false);
    repair(lab);
    lab.runRounds(ROUNDS_TO_PASS);
    expect(lab.solved).toBe(true);
    expect(lab.analysis().issues).toEqual([]);
  });

  it('every fault has a cause text and at least one repair step', () => {
    for (const f of Object.values(FAULTS)) {
      expect(f.cause.length).toBeGreaterThan(8);
      expect(f.fix.length).toBeGreaterThan(0);
      for (const s of f.fix) expect(s.node ?? s.poll).toBeTruthy();
    }
  });
});
