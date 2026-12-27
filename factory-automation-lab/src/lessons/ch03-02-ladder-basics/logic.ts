/**
 * DOM-free part of lesson ch03-02 (ladder basics): tag tables, the rungs the learner completes
 * and behaviour checks. Every check loads the learner's program into a fresh controller and
 * plays a scenario, so a task is judged by what the program does, not by how it is written.
 */
import { PlcRuntime, runScenario } from '@/sim/plc';
import type { LadderProgram, LdInput, ScenarioStep, TagDef } from '@/sim/plc';
import { createRng } from '@/sim/util';

export interface BehaviourCheck { ok: boolean; reason: string }
const PASS: BehaviourCheck = { ok: true, reason: '' };
const EMPTY: BehaviourCheck = { ok: false, reason: '還有空格沒有填。' };

const bool = (name: string, kind: 'input' | 'output', address: string, comment: string): TagDef => ({ name, type: 'BOOL', kind, address, comment });

/** True when the input network still contains an unfilled exercise slot. */
export function hasEmptySlot(n: LdInput): boolean {
  if (n.t === 'contact') return n.tag === '';
  if (n.t === 'series') return n.items.some(hasEmptySlot);
  if (n.t === 'parallel') return n.branches.some(hasEmptySlot);
  return false;
}

function play(tags: TagDef[], program: LadderProgram, steps: ScenarioStep[]): BehaviourCheck {
  const plc = new PlcRuntime({ tags });
  plc.load('main', program);
  const r = runScenario(plc, steps);
  if (r.fault) return { ok: false, reason: '程式執行時發生錯誤。' };
  return r.ok ? PASS : { ok: false, reason: `${r.mismatches[0].label ?? '行為不符合要求'}。` };
}

// ---------------------------------------------------------------- step 1: what a contact looks at

export const CONTACT_TAGS: TagDef[] = [
  bool('Start', 'input', '%I0.0', 'S1 按鈕'),
  bool('RunLamp', 'output', '%Q0.1', 'H1 綠燈'),
  bool('IdleLamp', 'output', '%Q0.2', 'H3 黃燈'),
];
export const CONTACT_PROGRAM = `
// 常開接點：Start 是 1 才導通
Start => RunLamp
// 常閉接點：Start 是 0 才導通
!Start => IdleLamp
`;

// ---------------------------------------------------------------- step 2: AND and OR

export const GATE_TAGS: TagDef[] = [
  bool('LeftBtn', 'input', '%I0.2', '左手按鈕'),
  bool('RightBtn', 'input', '%I0.3', '右手按鈕'),
  bool('CallA', 'input', '%I0.4', '呼叫鈕 A'),
  bool('CallB', 'input', '%I0.5', '呼叫鈕 B'),
  bool('Press', 'output', '%Q0.2', '沖壓缸'),
  bool('CallLamp', 'output', '%Q0.3', '呼叫燈'),
];
export const GATE_TEMPLATE = `
// 雙手啟動：兩顆按鈕都按著，沖壓缸才動作
? & ? => Press
// 呼叫燈：任何一顆呼叫鈕按下就亮
? | ? => CallLamp
`;
/** Element ids of the four slots of GATE_TEMPLATE. */
export const GATE_SLOTS = { and: ['r0.in.0', 'r0.in.1'], or: ['r1.in.0', 'r1.in.1'] } as const;

/** Every combination of the four buttons, the plain cases first; ends with everything released. */
function gateSteps(out: 'Press' | 'CallLamp'): ScenarioStep[] {
  const steps: ScenarioStep[] = [];
  for (let other = 0; other < 4; other++) {
    for (const own of [0, 1, 2, 3, 0]) {
      const a = (own & 1) === 1, b = (own & 2) === 2, x = (other & 1) === 1, y = (other & 2) === 2;
      const set = out === 'Press' ? { LeftBtn: a, RightBtn: b, CallA: x, CallB: y } : { CallA: a, CallB: b, LeftBtn: x, RightBtn: y };
      const want = out === 'Press' ? a && b : a || b;
      let label: string;
      if (out === 'Press') {
        label = other ? '呼叫鈕不應該影響沖壓缸' : a && b ? '兩顆按鈕都按著時，沖壓缸應該動作' : a || b ? `只按${a ? '左' : '右'}手按鈕時，沖壓缸不應該動作` : '兩顆按鈕都放開時，沖壓缸不應該動作';
      } else {
        label = other ? '左右手按鈕不應該影響呼叫燈' : a && b ? '兩顆呼叫鈕都按著時，呼叫燈應該亮' : a || b ? `只按呼叫鈕 ${a ? 'A' : 'B'} 時，呼叫燈應該亮` : '兩顆呼叫鈕都放開時，呼叫燈不應該亮';
      }
      steps.push({ label, set, scans: 3, expect: { [out]: want } });
    }
  }
  return steps;
}

/** `build-and`: Press = LeftBtn AND RightBtn, whatever the call buttons do. */
export function checkAnd(program: LadderProgram): BehaviourCheck {
  if (!program.rungs[0] || hasEmptySlot(program.rungs[0].in)) return EMPTY;
  return play(GATE_TAGS, program, gateSteps('Press'));
}
/** `build-or`: CallLamp = CallA OR CallB, whatever the two-hand buttons do. */
export function checkOr(program: LadderProgram): BehaviourCheck {
  if (!program.rungs[1] || hasEmptySlot(program.rungs[1].in)) return EMPTY;
  return play(GATE_TAGS, program, gateSteps('CallLamp'));
}

// ---------------------------------------------------------------- steps 3–4: seal-in and the stop button

export const MOTOR_TAGS: TagDef[] = [
  bool('Start', 'input', '%I0.0', 'S1 啟動鈕'),
  bool('Stop', 'input', '%I0.1', 'S2 停止鈕'),
  bool('ConveyorRun', 'output', '%Q0.0', 'Q1 接觸器'),
];
export const MOTOR_TEMPLATE = `
// 輸送帶：按 S1 啟動，按 S2 停止
(Start | ?) & Stop => ConveyorRun
`;
/** Element ids in MOTOR_TEMPLATE: the slot parallel to Start, and the Stop contact. */
export const SEAL_ID = 'r0.in.0.1';
export const STOP_ID = 'r0.in.1';

/** How the stop button S2 is wired to input I0.1: through its normally-closed or its normally-open contact. */
export type StopWiring = 'NC' | 'NO';

/**
 * What input I0.1 sees. A normally-closed button passes 24 V until it is pressed, a
 * normally-open one only while it is pressed; a broken wire passes nothing in either case.
 */
export function stopSignal(wiring: StopWiring, pressed: boolean, wireOk = true): boolean {
  return wireOk && (wiring === 'NC' ? !pressed : pressed);
}

/** Start, seal-in, stop, no restart, stop wins: with S2 wired as given. */
export function checkStartStop(program: LadderProgram, wiring: StopWiring): BehaviourCheck {
  if (!program.rungs[0] || hasEmptySlot(program.rungs[0].in)) return EMPTY;
  const at = (s1: boolean, s2: boolean): Record<string, boolean> => ({ Start: s1, Stop: stopSignal(wiring, s2) });
  return play(MOTOR_TAGS, program, [
    { label: '還沒按 S1 時，輸送帶不應該運轉', set: at(false, false), scans: 3, expect: { ConveyorRun: false } },
    { label: '按下 S1 時，輸送帶應該運轉', set: at(true, false), scans: 3, expect: { ConveyorRun: true } },
    { label: '放開 S1 之後，輸送帶應該繼續運轉', set: at(false, false), scans: 5, expect: { ConveyorRun: true } },
    { label: '按下 S2 時，輸送帶應該停止', set: at(false, true), scans: 3, expect: { ConveyorRun: false } },
    { label: '放開 S2 之後，輸送帶不應該自己再啟動', set: at(false, false), scans: 5, expect: { ConveyorRun: false } },
    { label: 'S1 與 S2 同時按著時，輸送帶不應該運轉', set: at(true, true), scans: 3, expect: { ConveyorRun: false } },
    { label: '兩顆都放開之後，輸送帶應該保持停止', set: at(false, false), scans: 3, expect: { ConveyorRun: false } },
  ]);
}

/** The wire from S2 to I0.1 breaks while the conveyor runs: it has to stop and must not start again. */
export function checkWireBreak(program: LadderProgram, wiring: StopWiring): BehaviourCheck {
  if (!program.rungs[0] || hasEmptySlot(program.rungs[0].in)) return EMPTY;
  const ok = stopSignal(wiring, false, true);
  return play(MOTOR_TAGS, program, [
    { label: '按下 S1 時，輸送帶應該運轉', set: { Start: true, Stop: ok }, scans: 3, expect: { ConveyorRun: true } },
    { label: '放開 S1 之後，輸送帶應該繼續運轉', set: { Start: false, Stop: ok }, scans: 3, expect: { ConveyorRun: true } },
    { label: 'S2 的線斷掉時，輸送帶應該自己停下來', set: { Stop: stopSignal(wiring, false, false) }, scans: 3, expect: { ConveyorRun: false } },
    { label: '線還沒修好時，按 S1 不應該能啟動', set: { Start: true }, scans: 3, expect: { ConveyorRun: false } },
  ]);
}

// ---------------------------------------------------------------- step 5: interlock

export const REV_TAGS: TagDef[] = [
  bool('Fwd', 'input', '%I0.0', 'S1 正轉鈕'),
  bool('Stop', 'input', '%I0.1', 'S2 停止鈕'),
  bool('Rev', 'input', '%I0.2', 'S3 反轉鈕'),
  bool('FwdRun', 'output', '%Q0.0', 'Q1 正轉'),
  bool('RevRun', 'output', '%Q0.1', 'Q2 反轉'),
];
export const REV_TEMPLATE = `
// 正轉：自保持，再串上一個互鎖條件
(Fwd | FwdRun) & Stop & ? => FwdRun
// 反轉：自保持，再串上一個互鎖條件
(Rev | RevRun) & Stop & ? => RevRun
`;
/** Element ids of the two interlock slots of REV_TEMPLATE. */
export const REV_SLOTS = ['r0.in.2', 'r1.in.2'] as const;

export interface InterlockResult extends BehaviourCheck {
  /** Random button combinations tried. */
  tried: number;
}

/** Number of random button combinations of the automatic test. */
export const RANDOM_PRESSES = 500;

/**
 * `build-interlock`: each direction still starts, holds and stops, a running direction ignores the
 * other button (so a contact on the other *button* instead of its output fails), and no sequence of button
 * presses ever energises both contactors. The second part is a seeded random test: every step
 * presses or releases the three buttons at random and looks at the outputs after every scan.
 */
export function checkInterlock(program: LadderProgram, seed = 20260101): InterlockResult {
  if (program.rungs.length < 2 || program.rungs.some((r) => hasEmptySlot(r.in))) return { ...EMPTY, tried: 0 };
  const basic = play(REV_TAGS, program, [
    { label: '還沒按任何按鈕時，兩個接觸器都不應該吸合', set: { Fwd: false, Rev: false, Stop: true }, scans: 3, expect: { FwdRun: false, RevRun: false } },
    { label: '按下正轉鈕時，Q1 應該吸合', set: { Fwd: true }, scans: 3, expect: { FwdRun: true, RevRun: false } },
    { label: '放開正轉鈕之後，Q1 應該保持吸合', set: { Fwd: false }, scans: 5, expect: { FwdRun: true, RevRun: false } },
    { label: '按下停止鈕時，Q1 應該釋放', set: { Stop: false }, scans: 3, expect: { FwdRun: false, RevRun: false } },
    { label: '按下反轉鈕時，Q2 應該吸合', set: { Stop: true, Rev: true }, scans: 3, expect: { FwdRun: false, RevRun: true } },
    { label: '放開反轉鈕之後，Q2 應該保持吸合', set: { Rev: false }, scans: 5, expect: { FwdRun: false, RevRun: true } },
    { label: '按下停止鈕時，Q2 應該釋放', set: { Stop: false }, scans: 3, expect: { FwdRun: false, RevRun: false } },
  ]);
  if (!basic.ok) return { ...basic, tried: 0 };

  const plc = new PlcRuntime({ tags: REV_TAGS });
  plc.load('main', program);
  const rng = createRng(seed);
  for (let i = 1; i <= RANDOM_PRESSES; i++) {
    const fwd = rng.chance(0.45), rev = rng.chance(0.45), stop = rng.chance(0.12);
    plc.setInput('Fwd', fwd);
    plc.setInput('Rev', rev);
    plc.setInput('Stop', !stop);                                  // S2 is wired normally closed
    for (let n = rng.int(1, 3); n > 0; n--) {
      plc.scan();
      if (plc.getOutput('FwdRun') === true && plc.getOutput('RevRun') === true) {
        const held = [fwd ? '正轉鈕' : '', rev ? '反轉鈕' : '', stop ? '停止鈕' : ''].filter(Boolean).join('＋') || '沒有按鈕';
        return { ok: false, tried: i, reason: `隨機測試第 ${i} 步（按著：${held}）Q1 與 Q2 同時吸合。` };
      }
    }
  }
  // Contacts on the opposite *button* pass the random test, but let a running conveyor swap direction at once.
  const swap = play(REV_TAGS, program, [
    { set: { Fwd: true, Rev: false, Stop: true }, scans: 3 },
    { set: { Fwd: false }, scans: 3 },
    { label: '正轉中按反轉鈕，應該沒有反應（要先停止才能換向）', set: { Rev: true }, scans: 3, expect: { FwdRun: true, RevRun: false } },
    { set: { Rev: false, Stop: false }, scans: 3 },
    { set: { Rev: true, Stop: true }, scans: 3 },
    { set: { Rev: false }, scans: 3 },
    { label: '反轉中按正轉鈕，應該沒有反應（要先停止才能換向）', set: { Fwd: true }, scans: 3, expect: { FwdRun: false, RevRun: true } },
  ]);
  return { ...swap, tried: RANDOM_PRESSES };
}

// ---------------------------------------------------------------- step 6: Set / Reset

/** S2 stays wired normally closed: Stop is 0 while the button is pressed. The last rung wins, so here Set does. */
export const SR_START_WINS = `
// 按下 S2（Stop 變成 0）就復歸
!Stop => R ConveyorRun
// 按下 S1 就設定
Start => S ConveyorRun
`;

/** `sr-priority`: Set and Reset still work, and with both buttons pressed the conveyor is off. */
export function checkStopPriority(program: LadderProgram): BehaviourCheck {
  return play(MOTOR_TAGS, program, [
    { label: '還沒按 S1 時，輸送帶不應該運轉', set: { Start: false, Stop: true }, scans: 3, expect: { ConveyorRun: false } },
    { label: '按下 S1 時，輸送帶應該運轉', set: { Start: true }, scans: 3, expect: { ConveyorRun: true } },
    { label: '放開 S1 之後，輸送帶應該繼續運轉', set: { Start: false }, scans: 5, expect: { ConveyorRun: true } },
    { label: 'S1 與 S2 同時按著時，停止應該優先', set: { Start: true, Stop: false }, scans: 3, expect: { ConveyorRun: false } },
    { label: '兩顆都放開之後，輸送帶應該保持停止', set: { Start: false, Stop: true }, scans: 5, expect: { ConveyorRun: false } },
    { label: '按下 S1 時，輸送帶應該運轉', set: { Start: true }, scans: 3, expect: { ConveyorRun: true } },
    { label: '按下 S2 時，輸送帶應該停止', set: { Start: false, Stop: false }, scans: 3, expect: { ConveyorRun: false } },
  ]);
}
