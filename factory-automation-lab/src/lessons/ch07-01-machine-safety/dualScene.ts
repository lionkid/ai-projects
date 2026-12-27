import type { LessonContext } from '@/types';
import type { Contactor } from '@/sim/electrical';
import { button, controlPanel, row, simTitle, statusPill, type Scene } from '@/ui';
import { WiringLab } from '@/ui/wiringLab';
import { contactorVisual, estopVisual, keepCircuitsApart, labMinWidth, messageLine, motorVisual, plcVisual, pressFor, relayVisual, timers } from './kit';
import { DUAL, FEEDBACK, FIXED, makeBench, monitoringWorks, redundancyWorks, RESET_DIRECT, type Pair } from './safetyCircuit';

/** Lesson step indexes of this scene. */
const STEP_WIRE = 2, STEP_MONITOR = 3;

/** Steps 3–5: dual-channel E-stop, safety relay, two contactors in series, feedback loop. */
export function dualScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, '雙通道急停＋安全繼電器', '原理模型');
  const lab = new WiringLab(host, { width: 664, height: 470, minWidth: labMinWidth(host, 560), canConnect: keepCircuitsApart });
  const b = makeBench();
  const { plc, s0, s3, ks, q1, q2, m1 } = b;
  lab.batch(() => {
    lab.add(b.g1, { x: 302, y: 8, title: 'G1 電源供應器', side: 'left' });
    lab.add(plc, { x: 160, y: 8, title: 'PLC1 輸出', subtitle: '一般 PLC', visual: plcVisual });
    lab.add(s0, { x: 4, y: 142, title: 'S0 急停', subtitle: '雙通道 NC', visual: estopVisual });
    lab.add(ks, { x: 160, y: 142, title: 'KS1', subtitle: '安全繼電器', visual: relayVisual });
    lab.add(s3, { x: 186, y: 362, title: 'S3 復歸', color: 'blue' });
    lab.add(q1, { x: 458, y: 34, title: 'Q1', subtitle: '接觸器', visual: contactorVisual });
    lab.add(q2, { x: 458, y: 240, title: 'Q2', subtitle: '接觸器', visual: contactorVisual });
    lab.add(m1, { x: 576, y: 138, title: 'M1 馬達', subtitle: '', visual: motorVisual });
    for (const [x, y] of FIXED) lab.wire(x, y, { fixed: true });
    lab.setUserWires([RESET_DIRECT]);
  });

  const panel = controlPanel(host);
  const ops = row(panel);
  button(ops, { label: 'S1 啟動', small: true, variant: 'primary', onClick: () => operate(start) });
  button(ops, { label: 'S2 停止', small: true, onClick: () => operate(() => setRun(false)) });
  const ksPill = statusPill(ops, { text: '' });
  const motorPill = statusPill(ops, { text: '' });
  const faults = row(panel);
  const weldBtns = [q1, q2].map((q) => button(faults, { label: '', small: true, onClick: () => operate(() => toggleWeld(q)) }));
  const say = messageLine(host);
  const t = timers();

  let step = STEP_WIRE;
  let run = false;
  let demo = false;
  /** Shown instead of the state message until the learner does something. */
  let notice: string | null = null;

  // Verdicts about the present wiring; they only change when a wire changes.
  let wiringKey = '';
  let redundant = false;
  let monitored = false;

  // What has been seen since the last wiring change.
  let enabledBefore = false;
  let ranHealthy = false;
  let weldRan = false;
  let weldStopped = false;
  let refused = false;
  /** reset-not-start: 1 ran, 2 stopped by S0, 3 S0 released and still stopped, 4 reset and still stopped. */
  let restart = 0;

  function operate(fn: () => void): void { t.clear(); demo = false; notice = null; fn(); }
  function setRun(on: boolean): void { run = on; plc.setOutput(0, on); lab.update(); }
  function start(): void {
    if (!ks.enabled) { say('按了啟動也沒有用：安全繼電器 KS1 的輸出沒有接通。急停拉起來之後，要先按 S3 復歸。', 'warn'); return; }
    setRun(true);
  }
  function toggleWeld(q: Contactor): void {
    if (!q.welded && !m1.running) { say(`主接點要在通電時才會熔接在一起。先讓馬達運轉，再注入 ${q.id} 的故障。`, 'warn'); return; }
    q.welded = !q.welded;
    lab.update();
  }
  const noWeld = (): boolean => !q1.welded && !q2.welded;

  function judgeWiring(): void {
    const key = lab.wires().map((w) => `${w.a}>${w.b}`).join();
    if (key === wiringKey) return;
    wiringKey = key;
    const solve = (): void => { lab.circuit.solve(); };
    redundant = lab.whatIf(() => {}, () => redundancyWorks(b, solve));
    monitored = redundant && lab.whatIf(() => {}, () => monitoringWorks(b, solve));
    ranHealthy = weldRan = weldStopped = refused = false;
    enabledBefore = ks.enabled;
    restart = 0;
  }

  function track(): void {
    const stopped = !m1.running;
    if (redundant && noWeld() && m1.running) ranHealthy = true;
    if (ranHealthy && noWeld() && s0.pressed && stopped) ctx.completeTask('wire-dual-channel');

    if (monitored && ks.enabled && !enabledBefore) ctx.completeTask('wire-feedback-loop');
    enabledBefore = ks.enabled;

    if (noWeld()) weldRan = weldStopped = refused = false;
    else if (m1.running) weldRan = true;
    if (weldRan && s0.pressed && stopped) weldStopped = true;
    if (weldStopped && !s0.pressed && s3.actuated && !ks.enabled) refused = true;
    if (refused && monitored) ctx.completeTask('detect-weld');

    if (!monitored || !noWeld()) restart = 0;
    else if (m1.running && !s0.pressed) {
      if (restart === 4) ctx.completeTask('reset-not-start');
      restart = 1;
    } else if (restart === 1 && s0.pressed) restart = 2;
    else if (restart === 2 && !s0.pressed && !ks.enabled) restart = 3;
    else if (restart === 3 && s0.pressed) restart = 2;
    else if (restart === 3 && ks.enabled) restart = 4;
    else if (restart === 4 && s0.pressed) restart = 2;
  }

  function describe(): void {
    const weld = q1.welded ? 'Q1' : 'Q2';
    if (ks.fault === 'cross-fault') say('KS1 鎖定：兩個通道的線互相短路，或 S11、S21 接到了別的電位。改好接線，再把急停按下、拉起一次重新測試。', 'warn');
    else if (ks.fault) say('KS1 鎖定：只有一個通道斷開，兩個通道不一致。檢查 S11–S12 與 S21–S22 的接線，再把急停按下、拉起一次重新測試。', 'warn');
    else if (refused) {
      say(monitored
        ? `按了復歸，KS1 不接受。${weld} 熔接，它的鏡像接點 21-22 無法回到閉合，回授迴路是斷的。故障被發現了：更換 ${weld} 之前，機器無法再啟動。`
        : `${weld} 熔接時按復歸，KS1 沒有接通，但回授迴路還沒有完整接好。`, monitored ? 'ok' : 'warn');
    } else if (!noWeld() && m1.running && s0.pressed) say('按了急停，馬達還在轉：電流沒有經過另一個可以斷開的接觸器。檢查主回路是不是兩個接觸器串聯。', 'warn');
    else if (!noWeld() && s0.pressed) say(`${weld} 黏住了，另一個接觸器還是把馬達停下來：這就是冗餘。接著拉起急停，按 S3 復歸，看 KS1 接不接受。`, 'ok');
    else if (!noWeld() && ks.enabled && !m1.running) say(`KS1 接受了復歸，完全沒發現 ${weld} 已經熔接。把 Q1、Q2 的 21-22 都串進 S3 到 S34 之間，它才看得到。`, 'warn');
    else if (!noWeld() && m1.running) say(`${weld} 的主接點已經熔接，馬達看起來一切正常。現在按下急停 S0。`, 'warn');
    else if (!noWeld()) say(`急停已拉起，${weld} 仍然熔接。按住 S3 復歸，看 KS1 的「輸出」燈會不會亮。`);
    else if (s0.pressed) say(m1.running ? '按了急停，馬達還在轉：主回路或控制回路繞過了安全繼電器。' : '急停按下：兩個通道都斷開，KS1 釋放，Q1 和 Q2 都斷電。', m1.running ? 'warn' : 'ok');
    else if (m1.running) say(redundant ? '馬達運轉中。急停、KS1、Q1、Q2 任何一處斷開都會停下它。' : '馬達會轉，但保護還不完整：有一個通道或一個接觸器沒有真正發揮作用。檢查兩個通道是否都經過 S0，主回路是否先經 Q1 再經 Q2。', redundant ? 'ok' : 'warn');
    else if (run) say('PLC 已送出運轉命令，馬達卻沒有轉。檢查 24 到 Q2 線圈，以及主回路 Q1 → Q2 → M1。', 'warn');
    else if (ks.enabled) say(restart === 4 ? '復歸完成，馬達仍然停著。復歸只是「允許啟動」，要再按 S1 才會運轉。' : 'KS1 輸出接通，馬達還沒有轉。按 S1 啟動。');
    else if (ks.ch1Closed && ks.ch2Closed) {
      if (s3.actuated && !ks.resetLoopClosed) say('按著 S3，S34 卻沒有收到訊號。檢查 S3 到 S34 之間的線：回授迴路要一路接通。', 'warn');
      else say(restart === 3 ? '急停拉起來了，馬達沒有自己動。接著按 S3 復歸。' : '兩個通道都閉合，KS1 正在等待復歸。按住 S3，「輸出」燈亮了再放開。');
    } else say(ks.ch1Closed || ks.ch2Closed ? '一個通道接好了。另一個通道也要經過 S0 的另一組接點。' : '接兩個通道：S11 → S0 的 11、12 → S12，以及 S21 → S0 的 21、22 → S22。');
  }

  lab.onChange = () => { t.clear(); demo = false; notice = null; };
  lab.onSolved = () => {
    judgeWiring();
    // Demo program: the run command needs the safety relay; it is not restored by a reset.
    if (run && !ks.enabled) { setRun(false); return; }
    [q1, q2].forEach((q, i) => { weldBtns[i].textContent = q.welded ? `更換 ${q.id}（排除故障）` : `⚡ 注入故障：${q.id} 熔接`; });
    ksPill.set(ks.fault ? 'KS1：鎖定' : ks.enabled ? 'KS1：輸出接通' : 'KS1：輸出斷開', ks.fault ? 'danger' : ks.enabled ? 'ok' : 'muted');
    motorPill.set(m1.running ? 'M1：運轉中' : 'M1：停止', m1.running ? 'ok' : 'muted');
    track();
    if (demo) return;
    if (notice) say(notice); else describe();
  };

  /** Everything released and healthy, both channels re-tested. Leaves S0 pressed. */
  function makeSafe(): void {
    run = false;
    lab.batch(() => {
      plc.setOutput(0, false);
      s3.actuated = false;
      q1.welded = q2.welded = false;
      b.g1.reset();
      s0.pressed = true;
    });
    lab.update();
  }

  function setWiring(pairs: readonly Pair[]): void {
    makeSafe();
    lab.setUserWires(pairs);
    s0.pressed = false;
    lab.update();
  }

  const update = (): void => { lab.update(); };
  /** Reset and start; returns when the motor runs (ms). */
  function resetAndStart(at: number): number {
    pressFor(t, at, s3, update);
    t.later(at + 700, start);
    return at + 700;
  }
  const at = (ms: number, text: string, fn: () => void): void => t.later(ms, () => { say(text); fn(); update(); });
  const finish = (ms: number): void => t.later(ms, () => { demo = false; update(); });

  return {
    destroy() { t.clear(); lab.destroy(); },
    onStep(i) {
      if (i === step) { if (i === STEP_WIRE) { faults.style.display = 'none'; update(); } return; }
      step = i;
      t.clear();
      demo = false;
      notice = null;
      faults.style.display = i >= STEP_MONITOR ? '' : 'none';
      if (i === STEP_MONITOR && !redundant) {
        notice = '上一步的接線已經替你補好。這一步先移除 S3 到 S34 的直接連線（點導線再按「✕ 移除」），把 Q1、Q2 的 21-22 串進去。';
        setWiring([...DUAL, RESET_DIRECT]);
      } else if (i > STEP_MONITOR && !monitored) {
        notice = '回授迴路已經替你接好。先按 S3 復歸，再按 S1 讓馬達運轉。';
        setWiring([...DUAL, ...FEEDBACK]);
      } else if (!noWeld()) setWiring(lab.userWires());
      else update();
    },
    solve(taskId) {
      t.clear();
      notice = null;
      demo = true;
      if (taskId === 'wire-dual-channel') {
        makeSafe();
        lab.clearUserWires();
        say('示範：兩個通道各走 S0 的一組接點，24 推動 Q2 的線圈，主回路依序經過 Q1、Q2 再到馬達。');
        [RESET_DIRECT, ...DUAL].forEach(([x, y], i) => t.later(160 * (i + 1), () => { lab.wire(x, y); }));
        at(1500, '接好了。拉起急停，按 S3 復歸，再按 S1 啟動。', () => { s0.pressed = false; });
        const on = resetAndStart(1900);
        t.later(on + 900, () => { s0.pressed = true; update(); });
        finish(on + 950);
      } else if (taskId === 'wire-feedback-loop') {
        setWiring([...DUAL, RESET_DIRECT]);
        say('示範：移除 S3 到 S34 的直接連線，改成 S3 → Q1 的 21-22 → Q2 的 21-22 → S34，再按復歸。');
        t.later(700, () => { const w = lab.findWire(...RESET_DIRECT); if (w) lab.unwire(w.id); });
        FEEDBACK.forEach(([x, y], i) => t.later(1000 + 300 * i, () => { lab.wire(x, y); }));
        pressFor(t, 2200, s3, update);
        finish(2750);
      } else if (taskId === 'detect-weld') {
        setWiring([...DUAL, ...FEEDBACK]);
        say('示範：讓馬達運轉，然後讓 Q1 的主接點熔接。');
        const on = resetAndStart(200);
        t.later(on + 500, () => toggleWeld(q1));
        at(on + 1100, '按下急停：Q1 拉不開，Q2 仍然斷開，馬達停止。', () => { s0.pressed = true; });
        at(on + 2100, '拉起急停，按 S3 復歸。', () => { s0.pressed = false; });
        // The button stays pressed for a moment, then the state message explains the refusal.
        pressFor(t, on + 2500, s3, update);
        finish(on + 3000);
      } else if (taskId === 'reset-not-start') {
        setWiring([...DUAL, ...FEEDBACK]);
        say('示範：讓馬達運轉，再按下急停。');
        const on = resetAndStart(200);
        t.later(on + 400, () => { s0.pressed = true; update(); });
        at(on + 1000, '拉起急停：馬達沒有自己動。', () => { s0.pressed = false; });
        at(on + 1900, '按 S3 復歸：KS1 輸出接通，馬達仍然停著。', () => {});
        pressFor(t, on + 1900, s3, update);
        t.later(on + 3000, () => { say('再按 S1，馬達才運轉。復歸和啟動是兩個分開的動作。', 'ok'); start(); });
      }
    },
  };
}
