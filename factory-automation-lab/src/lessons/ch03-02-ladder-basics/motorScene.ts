/**
 * Scene "motor" (steps 3–4): the start/stop circuit of conveyor M1.
 *
 *  Step 3: the learner completes the seal-in branch and tries it with the two push buttons.
 *  Step 4: the wiring of stop button S2 (normally open or normally closed) and the contact type
 *          in the program become changeable, and the wire to input I0.1 can be cut.
 *
 * Input I0.1 is modelled physically (`stopSignal`): 24 V reaches it only through an intact wire
 * and a closed button contact. The program runs in a real `PlcRuntime`.
 */
import type { LessonContext } from '@/types';
import { PlcRuntime, ld, replaceElement } from '@/sim/plc';
import type { LadderProgram, LdContact } from '@/sim/plc';
import { button, controlPanel, el, row, select, simTitle, taskChecker, type Scene } from '@/ui';
import { LadderView } from '@/ui/ladder';
import { beltView } from './beltView';
import { MOTOR_TAGS, MOTOR_TEMPLATE, SEAL_ID, STOP_ID, checkStartStop, checkWireBreak, hasEmptySlot, stopSignal } from './logic';
import type { BehaviourCheck, StopWiring } from './logic';
import { demoTimers, indicator, message, pushButton } from './widgets';

/** The conveyor has to keep running this long with S1 released before the seal-in counts as seen, s. */
const HOLD_S = 0.8;
/** … and this long before the wire is cut, s. */
const RUN_BEFORE_CUT_S = 1;
const POWER_OFF_S = 1.2;

const SEAL: LdContact = { t: 'contact', tag: 'ConveyorRun', mode: 'NO', slot: true };

export function motorScene(host: HTMLElement, ctx: LessonContext): Scene {
  const plc = new PlcRuntime({ tags: MOTOR_TAGS, scanMs: 10 });
  let program: LadderProgram = ld(MOTOR_TEMPLATE, { tags: plc.tags });
  plc.load('main', program);
  let stage: 3 | 4 = 3;
  let wiring: StopWiring = 'NC';
  let wireOk = true;
  let running = false, wasRunning = false;
  let powerOffS = 0;
  /** Power is back, S1 has not been pressed yet: keep the explanation on screen. */
  let restored = false;
  let frame = 0;
  // What the learner has demonstrated with the present program and wiring.
  let runS = 0, holdS = 0;
  let sawHold = false, sawStop = false, cutArmed = false, sawSafeStop = false;
  let startStop: BehaviourCheck = checkStartStop(program, wiring);
  let wireBreak: BehaviourCheck = checkWireBreak(program, wiring);

  simTitle(host, '輸送帶 M1：啟動、保持、停止', 'S1・S2 → Q1');
  const belt = beltView(host, {
    onFrame: tick,
    state: () => (powerOffS > 0 ? { velocity: 0, tag: '停電', tone: 'warn' } : running ? { velocity: 0.5, tag: '運轉中', tone: 'ok' } : { velocity: 0, tag: '停止' }),
  });

  const panel = el('div', { class: 'l32-panel' });
  host.appendChild(panel);
  const s1 = pushButton(panel, { label: 'S1', caption: '啟動', color: 'green' });
  const s2 = pushButton(panel, { label: 'S2', caption: '停止', color: 'red' });
  panel.appendChild(el('span', { class: 'grow' }));
  const outs = el('span', { class: 'l32-outs' });
  panel.appendChild(outs);
  const q1 = indicator(outs, 'Q1 接觸器', 'green');

  // ---- step 4: how S2 reaches input I0.1
  const seg = (): HTMLSpanElement => el('span', { class: 'l32-seg' });
  const seg1 = seg(), seg2 = seg(), seg3 = seg();
  const nodeS2 = el('span', { class: 'l32-node s2' });
  const inBit = el('span', { class: 'l32-bit' }, '0');
  const nodeIn = el('span', { class: 'l32-node' }, el('b', {}, 'I0.1'), inBit);
  const chain = el('div', { class: 'l32-chain' }, el('span', { class: 'l32-node hot' }, el('b', {}, '+24 V')), seg1, nodeS2, seg2);
  const circuit = el('div', { class: 'l32-circuit' }, el('span', { class: 'ttl' }, 'S2 到輸入端子 I0.1 的回路'), chain);
  const cutBtn = button(chain, { label: '✂ 剪斷', small: true, title: '模擬這條線被拉斷，或端子鬆脫', onClick: () => setWire(!wireOk) });
  cutBtn.classList.add('l32-cut');
  chain.append(seg3, nodeIn);
  host.appendChild(circuit);

  const view = new LadderView(host, {
    program, tags: plc.tags, trace: plc.lastTrace, editable: 'slots', label: '輸送帶的啟動／停止程式',
    tagChoices: { contacts: ['Start', 'Stop', 'ConveyorRun'] },
    onEdit: (p) => apply(p, wiring, false),
  });
  const msg = message(host);

  const panel2 = controlPanel(host);
  const wiringSel = select<StopWiring>(panel2, {
    label: 'S2 接到 PLC 用的接點', value: wiring,
    options: [{ value: 'NC', label: '常閉 NC（沒按時導通）' }, { value: 'NO', label: '常開 NO（按下才導通）' }],
    onChange: (v) => apply(program, v, false),
  });
  const powerRow = row(panel2);
  button(powerRow, { label: '⏻ 斷電再復電', small: true, variant: 'ghost', title: '模擬停電大約 1 秒', onClick: () => { powerOffS = POWER_OFF_S; plc.mode = 'STOP'; } });

  /** Use a program and a wiring; what was demonstrated before no longer counts. */
  function apply(p: LadderProgram, w: StopWiring, redraw: boolean): void {
    program = p;
    wiring = w;
    plc.load('main', p);
    if (redraw) view.setProgram(p);
    if (wiringSel.value !== w) wiringSel.set(w, { silent: true });
    sawHold = false; sawStop = false; cutArmed = false; sawSafeStop = false;
    runS = 0; holdS = 0; restored = false;
    startStop = checkStartStop(p, w);
    wireBreak = checkWireBreak(p, w);
    paint();
  }

  function setWire(ok: boolean): void {
    if (ok === wireOk) return;
    wireOk = ok;
    cutArmed = !ok && running && runS >= RUN_BEFORE_CUT_S && !s1.pressed && !s2.pressed;
    paint();
  }

  const stopContact = (mode: 'NO' | 'NC', slot: boolean): LdContact => (slot ? { t: 'contact', tag: 'Stop', mode, slot: true } : { t: 'contact', tag: 'Stop', mode });

  function setStage(next: 3 | 4): void {
    stage = next;
    circuit.style.display = next === 4 ? '' : 'none';
    wiringSel.el.style.display = next === 4 ? '' : 'none';
    powerRow.style.display = next === 3 ? '' : 'none';
    wireOk = true;
    if (next === 3) {
      // Plant convention: S2 is wired normally closed, the program looks at it with a NO contact.
      apply(replaceElement(program, STOP_ID, stopContact('NO', false)), 'NC', true);
    } else {
      // Always start from design A, as the text says: a normally-open button and a normally-closed contact.
      let p = program;
      if (!checkStartStop(p, 'NC').ok) p = replaceElement(p, SEAL_ID, SEAL);
      apply(replaceElement(p, STOP_ID, stopContact('NC', true)), 'NO', true);
    }
  }

  function tick(dt: number): void {
    plc.setInput('Start', s1.pressed);
    plc.setInput('Stop', stopSignal(wiring, s2.pressed, wireOk));
    if (powerOffS > 0) {
      powerOffS -= dt;
      if (powerOffS <= 0) { plc.mode = 'RUN'; restored = true; }
    }
    plc.advance(dt * 1000);
    running = plc.getOutput('ConveyorRun') === true;
    if (s1.pressed || running) restored = false;
    if (running) {
      runS += dt;
      holdS = s1.pressed ? 0 : holdS + dt;
      if (holdS >= HOLD_S) sawHold = true;
    } else {
      if (wasRunning && sawHold && s2.pressed && wireOk && powerOffS <= 0) sawStop = true;
      if (wasRunning && cutArmed && !wireOk) sawSafeStop = true;
      runS = 0; holdS = 0;
    }
    wasRunning = running;
    view.setTrace(plc.lastTrace);
    if (++frame % 3 === 0) paint();
    check();
  }

  function paint(): void {
    const closed = wiring === 'NC' ? !s2.pressed : s2.pressed;
    const sig = stopSignal(wiring, s2.pressed, wireOk);
    q1.set(running);
    nodeS2.textContent = `S2 的${wiring === 'NC' ? '常閉' : '常開'}接點：${closed ? '閉合' : '斷開'}`;
    nodeS2.classList.toggle('hot', closed);
    seg1.classList.toggle('hot', true);
    seg2.classList.toggle('hot', closed);
    seg3.className = `l32-seg${!wireOk ? ' cut' : closed ? ' hot' : ''}`;
    nodeIn.classList.toggle('hot', sig);
    inBit.textContent = sig ? '1' : '0';
    inBit.classList.toggle('on', sig);
    cutBtn.textContent = wireOk ? '✂ 剪斷' : '🔧 接回';

    if (powerOffS > 0) {
      msg.say('**停電**：PLC 停止，接觸器釋放。', 'warn');
    } else if (restored) {
      msg.say('**復電了**：`ConveyorRun` 是 0，沒有任何一條路導通，所以輸送帶不會自己動，要有人再按一次 S1。', 'warn');
    } else if (!wireOk && running) {
      msg.say('**線斷了，輸送帶還在跑。** PLC 看到的 `Stop` 是 0，和「沒有人按停止」一模一樣——現在按 S2 也停不下來。先按「接回」，再想想該怎麼改。', 'danger');
    } else if (!wireOk && wiring === 'NC' && startStop.ok) {
      msg.say('線一斷，`I0.1` 失去 24 V，`Stop` 變成 0，和按下 S2 的效果相同：輸送帶自己停下來，修好之前也無法啟動。這就是**失效安全**。', 'ok');
    } else if (!wireOk) {
      msg.say('線是斷的，但 PLC 察覺不到任何異狀。', 'warn');
    } else if (stage === 3) {
      if (hasEmptySlot(program.rungs[0].in)) msg.say('空格還沒填。先按住 S1 試試：輸送帶只在你按住的時候才動。要讓程式「記住」已經啟動，空格該放哪一個 Tag？');
      else if (!startStop.ok) msg.say(`還不對：${startStop.reason}`, 'warn');
      else if (running) msg.say('放開 S1 之後，`ConveyorRun` 自己的接點讓這一階繼續導通——這就是**自保持**。按 S2 讓它停下來。', 'ok');
      else msg.say('`ConveyorRun` 並聯在 `Start` 旁邊：按一下 S1 再放開，看輸送帶會不會繼續運轉。', 'ok');
    } else if (!startStop.ok) {
      msg.say(`接線和程式對不上：${startStop.reason}S2 沒按時 \`I0.1\` 是 ${stopSignal(wiring, false) ? 1 : 0}，程式裡看 \`Stop\` 的接點在這個時候必須導通。`, 'warn');
    } else if (wiring === 'NO') {
      msg.say('現在是**做法 A**：S2 用常開接點，程式用常閉接點看 `Stop`。啟動、停止都正常。啟動輸送帶之後按「✂ 剪斷」，看看會發生什麼事。');
    } else if (!wireBreak.ok) {
      msg.say(`${wireBreak.reason}`, 'warn');
    } else {
      msg.say('現在是**做法 B**：S2 用常閉接點，平常 `Stop` 是 1，程式用常開接點看它。啟動輸送帶，跑 1 秒以上再按「✂ 剪斷」。', 'ok');
    }
  }

  const check = taskChecker(ctx, {
    'build-seal-in': () => sawHold && sawStop && wiring === 'NC' && startStop.ok,
    'wire-break-safe': () => sawSafeStop && wiring === 'NC' && startStop.ok && wireBreak.ok,
  });

  const demo = demoTimers();
  const release = (): void => { s1.set(false); s2.set(false); };
  paint();

  return {
    destroy() {
      demo.cancel();
      belt.destroy();
      view.destroy();
      s1.destroy();
      s2.destroy();
    },
    onStep(i) {
      demo.cancel();
      release();
      setStage(i <= 2 ? 3 : 4);
    },
    solve(taskId) {
      demo.cancel();
      release();
      if (taskId === 'build-seal-in') {
        if (stage !== 3) setStage(3);
        apply(replaceElement(program, SEAL_ID, SEAL), 'NC', true);
        demo.later(500, () => s1.set(true));
        demo.later(900, () => s1.set(false));           // released: the conveyor keeps running
        demo.later(2200, () => s2.set(true));
        demo.later(2600, () => s2.set(false));
      } else if (taskId === 'wire-break-safe') {
        if (stage !== 4) setStage(4);
        setWire(true);
        apply(replaceElement(replaceElement(program, SEAL_ID, SEAL), STOP_ID, stopContact('NO', true)), 'NC', true);
        demo.later(500, () => s1.set(true));
        demo.later(900, () => s1.set(false));
        demo.later(2400, () => setWire(false));          // the wire breaks: the conveyor stops by itself
      }
    },
  };
}
