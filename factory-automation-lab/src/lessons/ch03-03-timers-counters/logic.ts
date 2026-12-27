/**
 * Programs, behavioural judges and the conveyor co-simulation of the lesson on timers, counters
 * and edge detection. No DOM in here, so that everything a task depends on can be unit-tested.
 */
import { Conveyor } from '@/sim/process';
import { PlcRuntime, ld, runScenario, formatDuration } from '@/sim/plc';
import type { ContactMode, LadderProgram, LdContact, ScenarioStep, TagDef, TimerFb } from '@/sim/plc';

/** Scan time of every controller in this lesson, ms. */
export const SCAN_MS = 10;

export interface Verdict { ok: boolean; reason: string }

function judge(tags: readonly TagDef[], program: LadderProgram, steps: readonly ScenarioStep[]): Verdict {
  const plc = new PlcRuntime({ tags, scanMs: SCAN_MS });
  plc.load('main', program);
  const r = runScenario(plc, steps);
  if (r.fault) return { ok: false, reason: 'PLC 發生故障，程式沒有跑完。' };
  if (r.ok) return { ok: true, reason: '' };
  return { ok: false, reason: r.mismatches[0].label ?? '行為不符合要求。' };
}

// ------------------------------------------------------------------ steps 1–2: timers

export const TIMER_TAGS: TagDef[] = [
  { name: 'Start', type: 'BOOL', kind: 'input', address: '%I0.0', comment: 'S1 啟動' },
  { name: 'StopPB', type: 'BOOL', kind: 'input', address: '%I0.1', comment: 'S2 停止 (NC)', initial: true },
  { name: 'ConveyorRun', type: 'BOOL', kind: 'output', address: '%Q0.0', comment: 'M1 輸送帶' },
  { name: 'Fan', type: 'BOOL', kind: 'output', address: '%Q0.1', comment: 'M2 風扇' },
];

/** Step 1: S1 has to be held for PT before the conveyor starts; then it seals in. */
export function holdStartProgram(ptMs: number): LadderProgram {
  return ld(`
// S1 按住多久，由 T1 計時
Start => TON T1 ${formatDuration(ptMs)}
// 時間到才啟動，之後自保持；S2 停止
(T1.Q | ConveyorRun) & StopPB => ConveyorRun
`);
}

/** Required hold time of the task in step 1, ms. */
export const HOLD_TARGET_MS = 3000;

export function judgeHoldStart(program: LadderProgram): Verdict {
  return judge(TIMER_TAGS, program, [
    { set: { Start: true }, ms: 2900, expect: { ConveyorRun: false }, label: '按住還不到 3 s，輸送帶就啟動了：PT 太短。' },
    { ms: 200, expect: { ConveyorRun: true }, label: '按住超過 3 s 還沒有啟動：PT 太長。' },
    { set: { Start: false }, ms: 500, expect: { ConveyorRun: true }, label: '放開 S1 後輸送帶沒有保持運轉。' },
    { set: { StopPB: false }, scans: 2, expect: { ConveyorRun: false }, label: '按 S2 停不下來。' },
    { set: { StopPB: true }, scans: 2, expect: { ConveyorRun: false }, label: '放開 S2 後輸送帶自己又啟動了。' },
    { set: { Start: true }, ms: 2000, expect: { ConveyorRun: false }, label: '只按 2 s 就啟動了。' },
    { set: { Start: false }, ms: 100 },
    { set: { Start: true }, ms: 2000, expect: { ConveyorRun: false }, label: '放開再按，時間應該從頭算起。' },
  ]);
}

/** Step 2: the cooling fan follows the motor through a timer the learner configures. */
export function fanProgram(fb: TimerFb, ptMs: number): LadderProgram {
  return ld(`
// 輸送帶啟動／停止（自保持）
(Start | ConveyorRun) & StopPB => ConveyorRun
// 風扇由計時器 T2 控制：選哪一種？PT 多少？
ConveyorRun => ${fb} T2 ${formatDuration(ptMs)}
T2.Q => Fan
`);
}

/** Required overrun of the fan after the motor stopped, ms. */
export const FAN_OVERRUN_MS = 5000;

export function judgeFan(program: LadderProgram): Verdict {
  return judge(TIMER_TAGS, program, [
    { set: { Start: true }, scans: 2, expect: { ConveyorRun: true, Fan: true }, label: '馬達啟動時，風扇要馬上跟著轉。' },
    { set: { Start: false }, ms: 12_000, expect: { ConveyorRun: true, Fan: true }, label: '馬達還在運轉，風扇卻停了。' },
    { set: { StopPB: false }, scans: 2, expect: { ConveyorRun: false, Fan: true }, label: '馬達一停，風扇就跟著停了：沒有延後。' },
    { set: { StopPB: true }, ms: 4780, expect: { Fan: true }, label: '馬達停止後，風扇不到 5 s 就停了：PT 太短。' },
    { ms: 400, expect: { Fan: false }, label: '馬達停止超過 5 s，風扇還在轉：PT 太長。' },
  ]);
}

/** Read the type and preset of a timer instance from a program (for the parameter panel). */
export function timerOf(program: LadderProgram, inst: string): { fb: TimerFb; ptMs: number } | null {
  for (const rung of program.rungs) for (const o of rung.out) if (o.t === 'timer' && o.inst === inst) return { fb: o.fb, ptMs: o.ptMs };
  return null;
}

// ------------------------------------------------------------------ step 3: edge detection

export const EDGE_TAGS: TagDef[] = [
  { name: 'RejectBtn', type: 'BOOL', kind: 'input', address: '%I0.2', comment: 'S3 不良品' },
  { name: 'ResetBtn', type: 'BOOL', kind: 'input', address: '%I0.3', comment: 'S4 歸零' },
  { name: 'RejectCount', type: 'INT', address: '%MW10', comment: '不良品數' },
];

const CONTACT_TEXT: Record<ContactMode, string> = { NO: 'RejectBtn', NC: '!RejectBtn', P: 'P(RejectBtn)', N: 'N(RejectBtn)' };

/** Step 3: an ADD instruction behind a contact the learner can change (the slot). */
export function edgeProgram(mode: ContactMode = 'NO'): LadderProgram {
  return ld(`
// 每按一下 S3，不良品數加 1？
?${CONTACT_TEXT[mode]} => ADD RejectCount 1 RejectCount
// S4 歸零
ResetBtn => MOV 0 RejectCount
`);
}

/** The contact in front of the ADD instruction. */
export function edgeContact(program: LadderProgram): LdContact | null {
  const el = program.rungs[0]?.in;
  return el && el.t === 'contact' ? el : null;
}

/** Five presses of 300 ms each must add exactly five. */
export function judgeEdge(program: LadderProgram): Verdict {
  const steps: ScenarioStep[] = [];
  for (let i = 1; i <= 5; i++) {
    steps.push({ set: { RejectBtn: true }, ms: 300 });
    steps.push({ set: { RejectBtn: false }, ms: 200, expect: { RejectCount: i }, label: `按了 ${i} 下，計數卻不是 ${i}。` });
  }
  return judge(EDGE_TAGS, program, steps);
}

// ------------------------------------------------------------------ steps 4–5: the conveyor line

export const LINE_TAGS: TagDef[] = [
  { name: 'BoxAtB1', type: 'BOOL', kind: 'input', address: '%I0.2', comment: 'B1 光電' },
  { name: 'FullLamp', type: 'BOOL', kind: 'output', address: '%Q0.2', comment: '滿箱燈' },
  { name: 'Pusher', type: 'BOOL', kind: 'output', address: '%Q0.3', comment: 'Y2 推桿' },
];

/** Geometry of the line, metres and seconds. */
export const LINE = {
  lengthM: 1.7,
  speed: 0.25,
  boxM: 0.2,
  sensorX: 0.6,
  pusherX: 1.0,
  plateM: 0.15,
  strokeS: 0.25,
} as const;

export const COUNT_TARGET = 6;
export const COUNT_TEST_BOXES = 12;
export const KICK_EVERY = 3;
export const KICK_TEST_BOXES = 12;

/** Step 4: count boxes, flash the lamp when the batch is full. The reset condition is the slot. */
export function countProgram(pv: number, reset: { tag: string; mode?: ContactMode } | null = null): LadderProgram {
  const mode = reset?.mode ?? 'NO';
  const tag = reset?.tag ?? '';
  const contact = !tag ? '?' : mode === 'NC' ? `?!${tag}` : mode === 'P' ? `?P(${tag})` : mode === 'N' ? `?N(${tag})` : `?${tag}`;
  return ld(`
// B1 每看到一箱，C1 加 1
BoxAtB1 => CTU C1 ${pv}
// 數滿了：滿箱燈亮 0.5 s
C1.Q => TP T1 500ms
T1.Q => FullLamp
// 什麼時候把 C1 歸零？
${contact} => R C1
`);
}

/** The learner's choice in the reset slot of {@link countProgram}. */
export function resetContact(program: LadderProgram): LdContact | null {
  const el = program.rungs[3]?.in;
  return el && el.t === 'contact' ? el : null;
}

/** Preset of a counter instance. */
export function counterPv(program: LadderProgram, inst: string): number | null {
  for (const rung of program.rungs) for (const o of rung.out) if (o.t === 'counter' && o.inst === inst) return o.pv;
  return null;
}

/** Step 5: every third box is pushed off after a delay, by a pulse of a given length. */
export function kickProgram(delayMs: number, pulseMs: number): LadderProgram {
  return ld(`
// 數箱子：每 3 箱一次
BoxAtB1 => CTU C1 ${KICK_EVERY}
// 第 3 箱到 B1 了：等它走到推桿前面
C1.Q => TON T1 ${formatDuration(delayMs)}
// 時間到：推桿出一個脈波，同時把 C1 歸零
T1.Q => TP T2 ${formatDuration(pulseMs)}, R C1
T2.Q => Pusher
`);
}

export type BoxFate = 'delivered' | 'pushed';

export interface LineOptions {
  program: LadderProgram;
  /** Seconds between boxes at the infeed. */
  everyS: number;
  /** Mount the pusher (step 5). */
  pusher?: boolean;
}

/**
 * The conveyor with its controller, advanced in fixed steps of one scan so that a run gives the
 * same result at any playback speed (and in the tests). Box numbers are the item ids: 1, 2, 3 …
 */
export class LineSim {
  readonly conveyor: Conveyor;
  readonly plc: PlcRuntime;
  readonly hasPusher: boolean;
  /** Seconds since the line was started. */
  time = 0;
  /** Boxes that have reached B1 so far. */
  seen = 0;
  /** `seen` at every rising edge of the lamp. */
  readonly lampRises: number[] = [];
  /** How each box left the belt. */
  readonly fates = new Map<number, BoxFate>();
  /** Boxes that were stopped by the pusher plate (or by a box that was). */
  readonly held = new Set<number>();
  /** Full strokes that found no box in front of the plate. */
  misses = 0;
  /** Where the target box was at the latest miss. */
  lastMiss: 'early' | 'late' | null = null;
  /** Pusher commands that ended before the plate was fully out. */
  shortStrokes = 0;
  private lampWas = false;
  private cmdWas = false;
  private peak = 0;
  private lastTarget = 0;

  constructor(o: LineOptions) {
    this.hasPusher = !!o.pusher;
    this.conveyor = new Conveyor({
      lengthM: LINE.lengthM,
      speed: LINE.speed,
      spawn: { type: 'interval', everyS: o.everyS, firstAtS: 0, item: { lengthM: LINE.boxM } },
      sensors: [{ id: 'B1', x: LINE.sensorX }],
      pushers: o.pusher ? [{ id: 'Y2', x: LINE.pusherX, widthM: LINE.plateM, extendS: LINE.strokeS, retractS: LINE.strokeS }] : [],
    });
    this.plc = new PlcRuntime({ tags: LINE_TAGS, scanMs: SCAN_MS });
    this.plc.load('main', o.program);
  }

  /** Replace the program without restarting (timers and counters keep their state). */
  setProgram(program: LadderProgram): void { this.plc.load('main', program); }

  /** Advance by exactly one scan (10 ms): plant → inputs → scan → outputs. */
  step(): void {
    const dt = SCAN_MS / 1000;
    const line = this.conveyor;
    for (const e of line.step(dt)) {
      if (e.type === 'sensor' && e.blocked) {
        this.seen++;
        if (this.seen % KICK_EVERY === 0) this.lastTarget = e.itemId;
      } else if (e.type === 'delivered') this.fates.set(e.itemId, 'delivered');
      else if (e.type === 'pushed') this.fates.set(e.itemId, 'pushed');
      else if (e.type === 'push-miss') {
        this.misses++;
        const target = line.items.find((it) => it.id === this.lastTarget);
        this.lastMiss = target && target.x + target.lengthM / 2 < LINE.pusherX ? 'early' : 'late';
      }
    }
    for (const it of line.items) if (it.held) this.held.add(it.id);
    this.plc.setInput('BoxAtB1', line.sensor('B1').blocked);
    this.plc.scan();
    const lamp = this.plc.getOutput('FullLamp') === true;
    if (lamp && !this.lampWas) this.lampRises.push(this.seen);
    this.lampWas = lamp;
    if (this.hasPusher) {
      const pusher = line.pusher('Y2');
      const cmd = this.plc.getOutput('Pusher') === true;
      if (cmd) this.peak = Math.max(this.peak, pusher.extension);
      if (!cmd && this.cmdWas) {
        // The command lasted long enough when the plate got (almost) all the way out.
        if (Math.max(this.peak, pusher.extension) < 1 - 1e-9) this.shortStrokes++;
        this.peak = 0;
      }
      pusher.command = cmd;
      this.cmdWas = cmd;
    }
    this.time += dt;
  }

  /** Run for `seconds` of simulated time. */
  run(seconds: number): void {
    const n = Math.round((seconds * 1000) / SCAN_MS);
    for (let i = 0; i < n; i++) this.step();
  }

  get cv(): number { return this.plc.tags.num('C1.CV'); }
}

export interface LineVerdict {
  /** The test is over (passed, or failed for good until the line is restarted). */
  done: boolean;
  ok: boolean;
  /** Learner-facing explanation of a failure (zh-TW), empty while everything is fine. */
  reason: string;
}

/** Step 4: the lamp must come on with the 6th and with the 12th box, and at no other time. */
export function countVerdict(sim: LineSim): LineVerdict {
  const rises = sim.lampRises;
  for (let k = 0; k < rises.length; k++) {
    const want = COUNT_TARGET * (k + 1);
    if (rises[k] !== want) {
      return { done: true, ok: false, reason: `滿箱燈在第 ${rises[k]} 箱時亮了，應該是第 ${want} 箱。` };
    }
  }
  const due = Math.floor((sim.seen - 1) / COUNT_TARGET);   // lamp flashes that must have happened one box ago
  if (rises.length < Math.min(due, COUNT_TEST_BOXES / COUNT_TARGET)) {
    const want = COUNT_TARGET * (rises.length + 1);
    const why = rises.length === 0
      ? (sim.cv === 0 ? 'C1 一直被歸零，數不上去。'
        : sim.cv < COUNT_TARGET ? 'C1 還沒數到 6 就被歸零了，換一個歸零條件。' : 'C1 的 PV 不是 6。')
      : 'C1 沒有歸零重數，Q 一直是 TRUE，TP 等不到下一個上升緣。';
    return { done: true, ok: false, reason: `第 ${want} 箱過了，滿箱燈沒有亮：${why}` };
  }
  if (rises.length >= COUNT_TEST_BOXES / COUNT_TARGET) return { done: true, ok: true, reason: '' };
  return { done: false, ok: false, reason: '' };
}

/** Step 5: of the first 12 boxes exactly numbers 3, 6, 9 and 12 are pushed off; nobody else is disturbed. */
export function kickVerdict(sim: LineSim): LineVerdict {
  const fail = (reason: string): LineVerdict => ({ done: true, ok: false, reason });
  if (sim.shortStrokes > 0) {
    return fail(`推桿還沒伸到底就縮回去了：脈波要比氣缸的行程時間（${LINE.strokeS} s）長。`);
  }
  for (const id of sim.held) {
    if (id > KICK_TEST_BOXES) continue;
    if (id % KICK_EVERY === 0) return fail(`推桿伸出時第 ${id} 箱還沒走到推板前面，被擋在外面：延遲太短。`);
    return fail(`第 ${id} 箱被還沒縮回的推桿擋住了：脈波太長。`);
  }
  let resolved = 0;
  for (let id = 1; id <= KICK_TEST_BOXES; id++) {
    const fate = sim.fates.get(id);
    if (!fate) break;
    const want: BoxFate = id % KICK_EVERY === 0 ? 'pushed' : 'delivered';
    if (fate !== want) {
      if (want === 'pushed') {
        const when = sim.lastMiss === 'early' ? '推桿伸到底時箱子還沒到：延遲太短。'
          : sim.lastMiss === 'late' ? '推桿伸到底時箱子已經過去了：延遲太長。' : '推桿沒有在它經過時動作。';
        return fail(`第 ${id} 箱應該被推出，卻留在輸送帶上。${when}`);
      }
      return fail(`第 ${id} 箱不該被推出。延遲長到下一箱已經到 B1，計數就亂了。`);
    }
    resolved++;
  }
  if (sim.misses > 0) {
    return fail(sim.lastMiss === 'early' ? '推桿打空了：伸到底時箱子還沒到，延遲太短。' : '推桿打空了：伸到底時箱子已經過去，延遲太長。');
  }
  if (resolved >= KICK_TEST_BOXES) return { done: true, ok: true, reason: '' };
  return { done: false, ok: false, reason: '' };
}

/** Headless run of a whole test, for the unit tests and for checking a setting in advance. */
export function runLineTest(o: LineOptions, verdict: (sim: LineSim) => LineVerdict, maxS = 80): LineVerdict {
  const sim = new LineSim(o);
  for (let t = 0; t < maxS * 100; t++) {
    sim.step();
    const v = verdict(sim);
    if (v.done) return v;
  }
  return { done: false, ok: false, reason: '測試沒有結束。' };
}

/** Seconds between boxes in step 4 and in step 5. */
export const COUNT_EVERY_S = 1;
export const KICK_EVERY_S = 2.4;

// ------------------------------------------------------------------ step 6: scan time and timing

export const RES_TAGS: TagDef[] = [
  { name: 'In', type: 'BOOL', kind: 'input', address: '%I0.0', comment: '輸入' },
  { name: 'Out', type: 'BOOL', kind: 'output', address: '%Q0.0', comment: '輸出' },
];

export interface DelayTrial {
  /** Instant the input changed, ms (0 ≤ phase < scan). */
  inAtMs: number;
  /** Start of the scan that first read the input as TRUE, ms. */
  seenAtMs: number;
  /** Instant the output was written, ms. */
  outAtMs: number;
  /** `outAtMs − inAtMs`. */
  delayMs: number;
}

/**
 * How long a TON of `ptMs` really takes from the input edge to the output with a scan time of
 * `scanMs`. Scans start at 0, scanMs, 2·scanMs …; a scan reads its inputs when it starts and
 * writes its outputs when it ends. The input rises `phaseMs` after the start of scan 0.
 */
export function tonDelayTrial(scanMs: number, ptMs: number, phaseMs: number): DelayTrial {
  const plc = new PlcRuntime({ tags: RES_TAGS, scanMs });
  plc.load('main', ld(`In => TON T1 ${formatDuration(ptMs)}\nT1.Q => Out`));
  plc.scan();                                   // scan 0 started before the edge
  plc.setInput('In', true);
  const seenAtMs = scanMs;
  for (let k = 1; k < 100_000; k++) {
    plc.scan();                                 // scan k runs from k·scanMs to (k+1)·scanMs
    if (plc.getOutput('Out') === true) {
      const outAtMs = (k + 1) * scanMs;
      return { inAtMs: phaseMs, seenAtMs, outAtMs, delayMs: outAtMs - phaseMs };
    }
  }
  return { inAtMs: phaseMs, seenAtMs, outAtMs: NaN, delayMs: NaN };
}

/** Smallest and largest real delay over all phases of the input edge within a scan. */
export function tonDelayRange(scanMs: number, ptMs: number): { minMs: number; maxMs: number } {
  const late = tonDelayTrial(scanMs, ptMs, 0);             // just after a scan started: waits longest
  return { minMs: late.delayMs - scanMs, maxMs: late.delayMs };
}

/**
 * Count `pulses` sensor pulses of `widthMs` (pause = width) with a CTU scanned every `scanMs`.
 * `phaseMs` shifts the pulse train against the scans. Returns what the counter saw.
 */
export function countPulses(scanMs: number, widthMs: number, pulses: number, phaseMs = 0): number {
  const plc = new PlcRuntime({ tags: RES_TAGS, scanMs });
  plc.load('main', ld('In => CTU C1 9999'));
  const period = 2 * widthMs;
  const end = phaseMs + pulses * period + scanMs;
  for (let t = 0; t <= end; t += scanMs) {
    const u = t - phaseMs;
    const inPulse = u >= 0 && u < pulses * period && u % period < widthMs;
    plc.setInput('In', inPulse);
    plc.scan();
  }
  return plc.tags.num('C1.CV');
}

// ------------------------------------------------------------------ step 7: the three timers side by side

export const COMPARE_TAGS: TagDef[] = [
  { name: 'In', type: 'BOOL', kind: 'input', address: '%I0.0', comment: 'S1' },
];
export const COMPARE_PT_MS = 2000;

export function compareProgram(): LadderProgram {
  const pt = formatDuration(COMPARE_PT_MS);
  return ld(`In => TON T1 ${pt}\nIn => TOF T2 ${pt}\nIn => TP T3 ${pt}`);
}
