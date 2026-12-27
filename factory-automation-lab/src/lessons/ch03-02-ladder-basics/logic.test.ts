import { describe, expect, it } from 'vitest';
import { PlcRuntime, ld, moveRung, replaceElement } from '@/sim/plc';
import {
  CONTACT_PROGRAM, CONTACT_TAGS, GATE_SLOTS, GATE_TEMPLATE, MOTOR_TEMPLATE, REV_SLOTS, REV_TEMPLATE, SEAL_ID, SR_START_WINS, STOP_ID,
  checkAnd, checkInterlock, checkOr, checkStartStop, checkStopPriority, checkWireBreak, hasEmptySlot, stopSignal,
} from './logic';

const contact = (tag: string, mode: 'NO' | 'NC' | 'P' = 'NO') => ({ t: 'contact' as const, tag, mode, slot: true });

describe('contacts look at the bit', () => {
  it('NO conducts on 1, NC on 0', () => {
    const plc = new PlcRuntime({ tags: CONTACT_TAGS });
    plc.load('main', ld(CONTACT_PROGRAM));
    plc.scan();
    expect([plc.getOutput('RunLamp'), plc.getOutput('IdleLamp')]).toEqual([false, true]);
    plc.setInput('Start', true);
    plc.scan();
    expect([plc.getOutput('RunLamp'), plc.getOutput('IdleLamp')]).toEqual([true, false]);
  });
});

describe('AND / OR rungs', () => {
  const fill = (and: [string, string] | null, or: [string, string] | null) => {
    let p = ld(GATE_TEMPLATE);
    and?.forEach((tag, i) => { p = replaceElement(p, GATE_SLOTS.and[i], contact(tag)); });
    or?.forEach((tag, i) => { p = replaceElement(p, GATE_SLOTS.or[i], contact(tag)); });
    return p;
  };
  it('starts with empty slots', () => {
    const p = ld(GATE_TEMPLATE);
    expect(p.rungs.map((r) => hasEmptySlot(r.in))).toEqual([true, true]);
    expect(checkAnd(p)).toEqual({ ok: false, reason: '還有空格沒有填。' });
    expect(checkOr(p).ok).toBe(false);
  });
  it('judges each rung on its own', () => {
    const p = fill(['LeftBtn', 'RightBtn'], null);
    expect(checkAnd(p).ok).toBe(true);
    expect(checkOr(p).ok).toBe(false);
    const q = fill(null, ['CallB', 'CallA']);
    expect(checkAnd(q).ok).toBe(false);
    expect(checkOr(q).ok).toBe(true);
    expect(checkAnd(fill(['RightBtn', 'LeftBtn'], ['CallA', 'CallB'])).ok).toBe(true);
  });
  it('rejects wrong tags and tells why', () => {
    expect(checkAnd(fill(['LeftBtn', 'LeftBtn'], null)).reason).toContain('只按左手按鈕');
    expect(checkAnd(fill(['LeftBtn', 'CallA'], null)).ok).toBe(false);
    expect(checkOr(fill(null, ['CallA', 'CallA'])).reason).toContain('只按呼叫鈕 B');
    expect(checkOr(fill(null, ['CallA', 'LeftBtn'])).ok).toBe(false);
    let edge = fill(['LeftBtn', 'RightBtn'], null);
    edge = replaceElement(edge, GATE_SLOTS.and[1], contact('RightBtn', 'P'));    // an edge contact is on for one scan only
    expect(checkAnd(edge).ok).toBe(false);
    let nc = fill(null, ['CallA', 'CallB']);
    nc = replaceElement(nc, GATE_SLOTS.or[0], contact('CallA', 'NC'));
    expect(checkOr(nc).ok).toBe(false);
  });
});

describe('seal-in and the stop button', () => {
  const design = (seal: string | null, stopMode: 'NO' | 'NC' = 'NO') => {
    let p = ld(MOTOR_TEMPLATE);
    if (seal) p = replaceElement(p, SEAL_ID, contact(seal));
    return replaceElement(p, STOP_ID, contact('Stop', stopMode));
  };
  it('models what the input sees', () => {
    expect([stopSignal('NC', false), stopSignal('NC', true), stopSignal('NC', false, false)]).toEqual([true, false, false]);
    expect([stopSignal('NO', false), stopSignal('NO', true), stopSignal('NO', true, false)]).toEqual([false, true, false]);
  });
  it('needs the output in parallel with the start button', () => {
    expect(checkStartStop(ld(MOTOR_TEMPLATE), 'NC').reason).toBe('還有空格沒有填。');
    expect(checkStartStop(design('ConveyorRun'), 'NC').ok).toBe(true);
    expect(checkStartStop(design('Start'), 'NC').reason).toContain('放開 S1 之後');
    expect(checkStartStop(design('Stop'), 'NC').reason).toContain('還沒按 S1');
  });
  it('works with either wiring as long as the contact type matches …', () => {
    expect(checkStartStop(design('ConveyorRun', 'NO'), 'NC').ok).toBe(true);
    expect(checkStartStop(design('ConveyorRun', 'NC'), 'NO').ok).toBe(true);
    expect(checkStartStop(design('ConveyorRun', 'NC'), 'NC').ok).toBe(false);
    expect(checkStartStop(design('ConveyorRun', 'NO'), 'NO').ok).toBe(false);
  });
  it('… but only the normally-closed wiring survives a broken wire', () => {
    expect(checkWireBreak(design('ConveyorRun', 'NO'), 'NC').ok).toBe(true);
    expect(checkWireBreak(design('ConveyorRun', 'NC'), 'NO').reason).toContain('S2 的線斷掉時');
  });
});

describe('interlock', () => {
  const fill = (a: [string, 'NO' | 'NC'] | null, b: [string, 'NO' | 'NC'] | null) => {
    let p = ld(REV_TEMPLATE);
    if (a) p = replaceElement(p, REV_SLOTS[0], contact(a[0], a[1]));
    if (b) p = replaceElement(p, REV_SLOTS[1], contact(b[0], b[1]));
    return p;
  };
  it('accepts the opposite output as a normally-closed contact', () => {
    const r = checkInterlock(fill(['RevRun', 'NC'], ['FwdRun', 'NC']));
    expect(r).toEqual({ ok: true, reason: '', tried: 500 });
  });
  it('rejects contacts on the opposite button: a running conveyor would swap direction at once', () => {
    const r = checkInterlock(fill(['Rev', 'NC'], ['Fwd', 'NC']));
    expect(r.ok).toBe(false);
    expect(r.reason).toContain('正轉中按反轉鈕');
  });
  it('finds the press sequence that closes both contactors', () => {
    const none = checkInterlock(fill(['Stop', 'NO'], ['Stop', 'NO']));     // filled, but no interlock at all
    expect(none.ok).toBe(false);
    expect(none.reason).toContain('同時吸合');
    expect(none.tried).toBeGreaterThan(0);
    const half = checkInterlock(fill(['RevRun', 'NC'], ['Stop', 'NO']));   // only one direction is protected
    expect(half.ok).toBe(false);
    expect(half.reason).toContain('同時吸合');
  });
  it('rejects slots that break the function, and empty slots', () => {
    expect(checkInterlock(ld(REV_TEMPLATE))).toEqual({ ok: false, reason: '還有空格沒有填。', tried: 0 });
    expect(checkInterlock(fill(['RevRun', 'NO'], ['FwdRun', 'NC'])).reason).toContain('按下正轉鈕時');
    expect(checkInterlock(fill(['FwdRun', 'NC'], ['RevRun', 'NC'])).ok).toBe(false);
  });
});

describe('Set / Reset priority', () => {
  it('lets the last rung win', () => {
    const startWins = ld(SR_START_WINS);
    expect(checkStopPriority(startWins).reason).toContain('停止應該優先');
    expect(checkStopPriority(moveRung(startWins, 0, 1)).ok).toBe(true);
    expect(checkStopPriority(moveRung(moveRung(startWins, 0, 1), 0, 1)).ok).toBe(false);
  });
});
